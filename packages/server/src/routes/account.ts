import { cancelOwnAccount, cancelOwnDeletion, requestOwnDeletion } from "../account.js";
import type { AppDeps } from "../context.js";
import { requireAuth, requireCsrf } from "../http/auth.js";
import { clearSessionCookies } from "../http/cookies.js";
import { HttpError, sendOk } from "../http/respond.js";
import { writeAudit } from "../audit.js";
import type { Router } from "../http/router.js";

interface CancelBody {
  password?: unknown;
  confirmUsername?: unknown;
}

/** 用户自助注销：3 天冷静期，可随时取消；到期由清理任务删除。 */
export function registerAccountRoutes(router: Router, deps: AppDeps): void {
  router.post("/api/account/delete-request", async ({ req, res, body, ip }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    if (!deps.config.security.allowSelfDeletion) {
      throw new HttpError(403, "forbidden", "管理员未开放自助注销");
    }
    const input = (body ?? {}) as CancelBody;
    const password = typeof input.password === "string" ? input.password : "";
    const confirmUsername = typeof input.confirmUsername === "string" ? input.confirmUsername.trim() : "";
    if (!password) throw new HttpError(400, "bad_request", "请输入当前密码");
    if (!confirmUsername) throw new HttpError(400, "bad_request", "请输入用户名以确认注销");
    const key = `account-delete|${ip}|${auth.user.id}`;
    const gate = deps.limiter.check(key);
    if (!gate.allowed) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))));
      throw new HttpError(429, "rate_limited", "密码错误次数过多，请稍后再试");
    }
    let result;
    try {
      result = await requestOwnDeletion(deps, auth.user.id, password, confirmUsername);
    } catch (err) {
      if (err instanceof HttpError && err.code === "invalid_credentials") deps.limiter.fail(key);
      throw err;
    }
    deps.limiter.reset(key);
    writeAudit(deps.db, {
      action: "account.delete_request",
      userId: auth.user.id,
      target: auth.user.username,
      detail: { deletionRequestedAt: result.deletionRequestedAt },
    });
    sendOk(res, result);
  });

  router.post("/api/account/delete-cancel", ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    cancelOwnDeletion(deps, auth.user.id);
    writeAudit(deps.db, {
      action: "account.delete_cancel",
      userId: auth.user.id,
      target: auth.user.username,
    });
    sendOk(res, { canceled: true });
  });

  router.post("/api/account/cancel", async ({ req, res, body, ip }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    if (!deps.config.security.allowSelfDeletion) {
      throw new HttpError(403, "forbidden", "管理员未开放自助注销");
    }

    const input = (body ?? {}) as CancelBody;
    const password = typeof input.password === "string" ? input.password : "";
    const confirmUsername = typeof input.confirmUsername === "string" ? input.confirmUsername.trim() : "";
    if (!password) throw new HttpError(400, "bad_request", "请输入当前密码");
    if (!confirmUsername) throw new HttpError(400, "bad_request", "请输入用户名以确认注销");

    const key = `account-cancel|${ip}|${auth.user.id}`;
    const gate = deps.limiter.check(key);
    if (!gate.allowed) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))));
      throw new HttpError(429, "rate_limited", "密码错误次数过多，请稍后再试");
    }

    try {
      const deleted = await cancelOwnAccount(deps, auth.user.id, password, confirmUsername);
      deps.limiter.reset(key);
      clearSessionCookies(res, req, deps.config);
      sendOk(res, { deleted: true, username: deleted.username });
    } catch (err) {
      if (err instanceof HttpError && err.code === "invalid_credentials") deps.limiter.fail(key);
      throw err;
    }
  });
}
