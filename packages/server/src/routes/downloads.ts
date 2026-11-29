import { stat } from "node:fs/promises";
import path from "node:path";
import { findUserById, permissionsOfUser } from "../auth/users.js";
import type { AppDeps } from "../context.js";
import { createDownloadToken, sendDownload, verifyDownloadToken } from "../downloads.js";
import { requireAuth, requirePermission } from "../http/auth.js";
import { HttpError, sendOk } from "../http/respond.js";
import type { Router } from "../http/router.js";
import { resolveRealWithin } from "../storage.js";
import { readPath, userFileRoot } from "./fs.js";

export function registerDownloadRoutes(router: Router, deps: AppDeps): void {
  // 前端先换一张 5 分钟票据，再把票据拼进 <a href> 触发浏览器原生下载。
  router.get("/api/fs/ticket", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "browse");
    requirePermission(auth, "download");

    const relPath = readPath(url);
    const root = userFileRoot(deps, auth.user.root_path);
    const abs = await resolveRealWithin(root, relPath);
    if (!abs) throw new HttpError(400, "bad_request", "路径不合法");
    const info = await stat(abs).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, "not_found", "文件不存在");

    const { token, expiresAt } = createDownloadToken(
      deps.config.security.secretKey,
      auth.user.id,
      relPath,
    );
    sendOk(res, { token, expiresAt, name: path.basename(abs), size: info.size });
  });

  router.get("/api/fs/raw", async ({ req, res, url }) => {
    const token = url.searchParams.get("token");
    if (!token) throw new HttpError(400, "bad_request", "缺少下载票据");

    const claim = verifyDownloadToken(deps.config.security.secretKey, token);
    if (!claim) throw new HttpError(403, "forbidden", "下载链接无效或已过期");

    const user = findUserById(deps.db, claim.userId);
    if (!user || user.status !== "active") {
      throw new HttpError(403, "forbidden", "账号不可用");
    }
    if (user.is_super !== 1) {
      const permissions = permissionsOfUser(deps.db, user.id);
      if (!permissions.has("download")) throw new HttpError(403, "forbidden", "没有下载权限");
    }

    const root = userFileRoot(deps, user.root_path);
    const abs = await resolveRealWithin(root, claim.path);
    if (!abs) throw new HttpError(400, "bad_request", "路径不合法");
    await sendDownload(req, res, abs, claim.name);
  });
}
