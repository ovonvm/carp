import type { HomeScheduleDays } from "@carp2/shared";
import type { AppDeps } from "../context.js";
import { homeToday, saveHome, type HomeInput } from "../home.js";
import { requireAuth, requireCsrf, requireSuper } from "../http/auth.js";
import { HttpError, sendOk } from "../http/respond.js";
import type { Router } from "../http/router.js";

function scheduleInput(body: unknown): HomeInput {
  const payload = (body ?? {}) as Record<string, unknown>;
  const days = (payload.days ?? {}) as Record<string, unknown>;
  return {
    version: typeof payload.version === "number" && Number.isSafeInteger(payload.version) ? payload.version : -1,
    enabled: payload.enabled === true,
    timezone: typeof payload.timezone === "string" ? payload.timezone : "",
    days: days as unknown as HomeScheduleDays,
  };
}

export function registerHomeRoutes(router: Router, deps: AppDeps): void {
  /** 公开：今天是星期几、该看哪套首页；后台的“今日预览”也用它。 */
  router.get("/api/home", async ({ res }) => {
    sendOk(res, { home: await homeToday(deps) });
  });

  router.get("/api/admin/home", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    sendOk(res, { home: await homeToday(deps) });
  });

  router.put("/api/admin/home", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    if (!body || typeof body !== "object") {
      throw new HttpError(400, "bad_request", "请求格式不正确");
    }
    const saved = await saveHome(deps, scheduleInput(body));
    deps.log.info(`首页排期已更新（v${saved.version}，${saved.weekday} → ${saved.themeId}）`);
    sendOk(res, { home: saved });
  });
}
