import type { AppDeps } from "../context.js";
import { clearRecent, listRecent, recordRecent } from "../recents.js";
import { RECYCLE_DIR, uidOfPath } from "../fs-index.js";
import { requireAuth, requireCsrf, requirePermission } from "../http/auth.js";
import { pageSlice, readPage } from "../http/pagination.js";
import type { Router } from "../http/router.js";
import { HttpError, sendOk } from "../http/respond.js";
import { statEntry } from "../storage.js";
import { userFileRoot } from "./fs.js";

/** 最近记录只接受用户目录内的相对路径，且不允许指向回收站内部。 */
function normalizeRecentPath(raw: unknown): string {
  const value = typeof raw === "string" ? raw : "";
  const rel = value.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = rel.split("/").filter(Boolean);
  if (
    segments.some((segment) => segment === "." || segment === "..") ||
    rel === RECYCLE_DIR ||
    rel.startsWith(`${RECYCLE_DIR}/`)
  ) {
    throw new HttpError(400, "bad_request", "该路径不能加入最近");
  }
  return rel;
}

export function registerRecentRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/recent", ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "browse");
    const page = pageSlice(listRecent(deps.db, auth.user.id), readPage(url));
    sendOk(res, { items: page.items, total: page.total, page: page.page, pageSize: page.pageSize });
  });

  router.post("/api/recent", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "browse");
    const input = (body ?? {}) as Record<string, unknown>;
    const rel = normalizeRecentPath(input.path);
    if (!rel) throw new HttpError(400, "bad_request", "路径不能为空");
    const root = userFileRoot(deps, auth.user.root_path);
    const entry = await statEntry(root, rel);
    if (!entry) throw new HttpError(404, "not_found", "打开的文件不存在");
    recordRecent(deps.db, auth.user.id, {
      path: rel,
      uid: uidOfPath(deps.db, auth.user.id, rel),
      name: entry.name,
      isDir: entry.kind === "dir",
      size: entry.size ?? 0,
    });
    sendOk(res, { recorded: true, path: rel }, 201);
  });

  router.delete("/api/recent", ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "browse");
    const input = (body ?? {}) as Record<string, unknown>;
    const path = typeof input.path === "string" ? normalizeRecentPath(input.path) : undefined;
    const uid = typeof input.uid === "string" && input.uid.length > 0 ? input.uid : undefined;
    sendOk(res, { removed: clearRecent(deps.db, auth.user.id, { path, uid }) });
  });
}
