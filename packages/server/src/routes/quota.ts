import { saveConfig } from "../config.js";
import { configFile as defaultConfigFile } from "../paths.js";
import type { AppDeps } from "../context.js";
import { writeAudit } from "../audit.js";
import { requireAuth, requireCsrf, requireSuper } from "../http/auth.js";
import { HttpError, sendOk } from "../http/respond.js";
import type { Router } from "../http/router.js";

interface QuotaInput {
  maxUploadSize?: unknown;
  quotaPerUser?: unknown;
}

const FIELDS = ["maxUploadSize", "quotaPerUser"] as const;

function positiveInt(value: unknown, label: string): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new HttpError(400, "bad_request", `${label}必须是正整数（字节）`);
  }
  return number;
}

function quotaView(deps: AppDeps) {
  return {
    maxUploadSize: deps.config.limits.maxUploadSize,
    quotaPerUser: deps.config.limits.quotaPerUser,
  };
}

/** 管理端「配额」：上传上限与默认用户配额。 */
export function registerQuotaRoutes(router: Router, deps: AppDeps): void {
  const configFilePath = (): string => deps.configFile ?? defaultConfigFile;

  router.get("/api/admin/quota", ({ req, res }) => {
    requireSuper(requireAuth(deps.db, req, deps.config.security.sessionIdleMs));
    sendOk(res, { quota: quotaView(deps) });
  });

  router.put("/api/admin/quota", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);
    const input = (body ?? {}) as QuotaInput;
    const patch: Record<(typeof FIELDS)[number], number | undefined> = {
      maxUploadSize: undefined,
      quotaPerUser: undefined,
    };
    for (const field of FIELDS) {
      if (input[field] !== undefined) patch[field] = positiveInt(input[field], field);
    }

    const next = {
      ...deps.config,
      limits: {
        ...deps.config.limits,
        maxUploadSize: patch.maxUploadSize ?? deps.config.limits.maxUploadSize,
        quotaPerUser: patch.quotaPerUser ?? deps.config.limits.quotaPerUser,
      },
    };
    await saveConfig(next, configFilePath());
    // 采用原地替换，保证已捕获 config 引用的处理器读到新值。
    Object.assign(deps.config.limits, next.limits);

    writeAudit(deps.db, {
      action: "admin.quota.update",
      userId: auth.user.id,
      ip: req.socket.remoteAddress ?? null,
      detail: {
        maxUploadSize: next.limits.maxUploadSize,
        quotaPerUser: next.limits.quotaPerUser,
      },
    });
    deps.log.info(`更新配额：上传 ${next.limits.maxUploadSize}，默认用户 ${next.limits.quotaPerUser}`);
    sendOk(res, { quota: quotaView(deps) });
  });
}
