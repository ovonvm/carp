import type { AppDeps } from "../context.js";
import { addFavorite, listFavorites, removeFavorite } from "../favorites.js";
import { RECYCLE_DIR, uidOfPath } from "../fs-index.js";
import { requireAuth, requireCsrf, requirePermission } from "../http/auth.js";
import { pageSlice, readPage } from "../http/pagination.js";
import type { Router } from "../http/router.js";
import { HttpError, sendOk } from "../http/respond.js";
import { statEntry } from "../storage.js";
import { userFileRoot } from "./fs.js";

/** 收藏只接受相对路径，且不允许指向回收站内部。 */
function normalizeFavoritePath(raw: unknown): string {
  const value = typeof raw === "string" ? raw : "";
  const rel = value.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = rel.split("/").filter(Boolean);
  if (
    !rel ||
    segments.some((segment) => segment === "." || segment === "..") ||
    rel === RECYCLE_DIR ||
    rel.startsWith(`${RECYCLE_DIR}/`)
  ) {
    throw new HttpError(400, "bad_request", "收藏路径不合法");
  }
  return rel;
}

export function registerFavoriteRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/favorites", ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "favorite");
    const page = pageSlice(listFavorites(deps.db, auth.user.id), readPage(url));
    sendOk(res, { favorites: page.items, total: page.total, page: page.page, pageSize: page.pageSize });
  });

  router.post("/api/favorites", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "favorite");
    const rel = normalizeFavoritePath((body as Record<string, unknown> | undefined)?.path);
    const root = userFileRoot(deps, auth.user.root_path);
    const entry = await statEntry(root, rel);
    if (!entry) throw new HttpError(404, "not_found", "要收藏的文件不存在");
    addFavorite(deps.db, auth.user.id, rel, uidOfPath(deps.db, auth.user.id, rel));
    sendOk(res, { favorited: true, path: rel }, 201);
  });

  router.delete("/api/favorites", ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "favorite");
    const payload = (body ?? {}) as Record<string, unknown>;
    const rel = normalizeFavoritePath(payload.path);
    const uid = typeof payload.uid === "string" && payload.uid.length > 0 ? payload.uid : null;
    const removed = removeFavorite(deps.db, auth.user.id, rel, uid);
    sendOk(res, { removed });
  });
}
