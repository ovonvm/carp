import type { BootPayload } from "@carp2/shared";
import type { IncomingMessage } from "node:http";
import type { AppDeps } from "./context.js";
import { loadAuth } from "./http/auth.js";
import { Router } from "./http/router.js";
import { registerAccountRoutes } from "./routes/account.js";
import { registerAuditRoutes } from "./routes/audit.js";
import { registerUsageRoutes } from "./routes/usage.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerBrandRoutes } from "./routes/brand.js";
import { registerHomeRoutes } from "./routes/home.js";
import { registerDownloadRoutes } from "./routes/downloads.js";
import { registerFavoriteRoutes } from "./routes/favorites.js";
import { registerRecentRoutes } from "./routes/recents.js";
import { registerSearchRoutes } from "./routes/search.js";
import { registerFsRoutes } from "./routes/fs.js";
import { registerFileRoutes } from "./routes/files.js";
import { registerEditRoutes } from "./routes/edit.js";
import { registerFsOpsRoutes } from "./routes/fs-ops.js";
import { buildBoot, registerMetaRoutes } from "./routes/meta.js";
import { registerPluginRoutes } from "./routes/plugins.js";
import { registerJobRoutes } from "./routes/jobs.js";
import { registerBackupRoutes } from "./routes/backups.js";
import { registerQuotaRoutes } from "./routes/quota.js";
import { registerSetupRoutes } from "./routes/setup.js";
import { registerShareRoutes } from "./routes/shares.js";
import { registerUploadRoutes } from "./routes/uploads.js";
import { registerProfileRoutes } from "./routes/profile.js";

export interface App {
  deps: AppDeps;
  router: Router;
  /** 每次 HTML 请求现算的启动数据（品牌、登录态、CSRF）。 */
  boot(req: IncomingMessage): Promise<BootPayload>;
}

export function createApp(deps: AppDeps): App {
  const router = new Router();
  registerMetaRoutes(router, deps);
  registerSetupRoutes(router, deps);
  registerAuthRoutes(router, deps);
  registerBrandRoutes(router, deps);
  registerHomeRoutes(router, deps);
  registerAccountRoutes(router, deps);
  registerProfileRoutes(router, deps);
  registerAuditRoutes(router, deps);
  registerUsageRoutes(router, deps);
  registerAdminRoutes(router, deps);
  registerFsRoutes(router, deps);
  registerFileRoutes(router, deps);
  registerEditRoutes(router, deps);
  registerFsOpsRoutes(router, deps);
  registerUploadRoutes(router, deps);
  registerDownloadRoutes(router, deps);
  registerSearchRoutes(router, deps);
  registerFavoriteRoutes(router, deps);
  registerRecentRoutes(router, deps);
  registerShareRoutes(router, deps);
  registerPluginRoutes(router, deps);
  registerJobRoutes(router, deps);
  registerBackupRoutes(router, deps);
  registerQuotaRoutes(router, deps);

  return {
    deps,
    router,
    boot: (req) => buildBoot(deps, loadAuth(deps.db, req, deps.config.security.sessionIdleMs)),
  };
}
