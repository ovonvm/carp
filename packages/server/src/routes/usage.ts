import type { Router } from "../http/router.js";
import { sendOk } from "../http/respond.js";
import { requireAuth } from "../http/auth.js";
import type { AppDeps } from "../context.js";
import { usageOf } from "../fs-index.js";

export function registerUsageRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/me/usage", (ctx) => {
    const auth = requireAuth(deps.db, ctx.req, deps.config.security.sessionIdleMs);
    const usage = usageOf(deps.db, auth.user.id);
    const quotaBytes = auth.user.quota_bytes > 0 ? auth.user.quota_bytes : deps.config.limits.quotaPerUser;
    const percent = quotaBytes > 0 ? Math.min(100, Math.round((usage.bytes / quotaBytes) * 1000) / 10) : 0;
    sendOk(ctx.res, { usedBytes: usage.bytes, files: usage.files, quotaBytes, percent });
  });
}
