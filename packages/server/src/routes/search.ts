import path from "node:path";
import type { FsEntry } from "@carp2/shared";
import type { AppDeps } from "../context.js";
import { RECYCLE_DIR, rebuildUserIndex, searchIndex } from "../fs-index.js";
import { requireAuth, requireCsrf, requirePermission } from "../http/auth.js";
import type { Router } from "../http/router.js";
import { HttpError, sendOk } from "../http/respond.js";
import { withUserLock } from "../locks.js";
import { resolveWithin } from "../storage.js";
import { userFileRoot } from "./fs.js";

/** GET /api/fs/search?q=&path= —— path 不传搜全空间，传（含空串）只搜该目录。 */
export function registerSearchRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/fs/search", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "search");

    const query = (url.searchParams.get("q") ?? "").trim();
    if (!query) throw new HttpError(400, "bad_request", "请输入搜索关键词");

    const root = userFileRoot(deps, auth.user.root_path);
    let parent: string | undefined;
    if (url.searchParams.has("path")) {
      const raw = url.searchParams.get("path") ?? "";
      parent = raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
      if (parent !== "" && (resolveWithin(root, parent) === null || parent.startsWith(RECYCLE_DIR))) {
        throw new HttpError(400, "bad_request", "路径不合法");
      }
    }

    const hits: FsEntry[] = searchIndex(deps.db, auth.user.id, query, {
      parent,
      limit: 100,
    }).map((row) => ({
      path: row.path,
      name: row.name,
      kind: row.isDir ? "dir" : "file",
      size: row.size,
      mtime: new Date(row.mtimeMs).toISOString(),
      ext: row.isDir ? null : path.extname(row.name).slice(1).toLowerCase() || null,
    }));
    sendOk(res, { query, hits });
  });

  router.post("/api/fs/reindex", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "browse");
    const root = userFileRoot(deps, auth.user.root_path);
    const result = await withUserLock(auth.user.id, () =>
      rebuildUserIndex(deps.db, auth.user.id, root),
    );
    sendOk(res, result);
  });
}
