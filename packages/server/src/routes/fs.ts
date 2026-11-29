import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { FsListing } from "@carp2/shared";
import type { AppDeps } from "../context.js";
import { sendDownload } from "../downloads.js";
import { requireAuth, requirePermission } from "../http/auth.js";
import { HttpError, sendOk } from "../http/respond.js";
import type { Router } from "../http/router.js";
import { listDirectoryPage, resolveRealWithin, resolveWithin, statEntry } from "../storage.js";
import { createZipStore } from "../zip-store.js";

/** 用户文件根：file/<root_path>。 */
export function userFileRoot(deps: AppDeps, rootPath: string): string {
  return path.join(deps.fileRoot, rootPath);
}

/** 把 URL 里的 path 参数规整成相对路径（空串表示根）。 */
export function readPath(url: URL): string {
  const raw = url.searchParams.get("path") ?? "";
  return raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

export function registerFsRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/fs/list", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "browse");

    const relPath = readPath(url);
    const root = userFileRoot(deps, auth.user.root_path);
    if (resolveWithin(root, relPath) === null) {
      throw new HttpError(400, "bad_request", "路径不合法");
    }
    const sortParam = url.searchParams.get("sort");
    const sort = sortParam === "size" || sortParam === "mtime" ? sortParam : "name";
    const order = url.searchParams.get("order") === "desc" ? "desc" : "asc";
    const limitRaw = Number(url.searchParams.get("limit"));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 200;
    const offsetRaw = Number(url.searchParams.get("offset"));
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
    const result = await listDirectoryPage(root, relPath, { sort, order, offset, limit });
    if (!result) throw new HttpError(404, "not_found", "目录不存在或无法读取");
    const { entries: page, total } = result;
    const listing: FsListing = {
      path: relPath,
      entries: page,
      total,
      offset,
      limit,
      hasMore: offset + page.length < total,
    };
    sendOk(res, listing);
  });

  router.get("/api/fs/stat", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "browse");

    const relPath = readPath(url);
    const root = userFileRoot(deps, auth.user.root_path);
    if (resolveWithin(root, relPath) === null) {
      throw new HttpError(400, "bad_request", "路径不合法");
    }
    const entry = await statEntry(root, relPath);
    if (!entry) throw new HttpError(404, "not_found", "文件或目录不存在");
    sendOk(res, entry);
  });

  router.get("/api/fs/archive", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "download");

    const relPath = readPath(url);
    const root = userFileRoot(deps, auth.user.root_path);
    if (resolveWithin(root, relPath) === null) {
      throw new HttpError(400, "bad_request", "路径不合法");
    }
    const entry = await statEntry(root, relPath);
    if (!entry) throw new HttpError(404, "not_found", "目录不存在");
    if (entry.kind !== "dir") throw new HttpError(400, "bad_request", "只能打包下载文件夹");

    const selected = await resolveRealWithin(root, relPath);
    if (!selected) throw new HttpError(404, "not_found", "目录不存在或无法读取");

    const prefix = path.posix.basename(relPath) || "carp2-files";
    const tmpPath = path.join(deps.tmpDir, `archive-${randomBytes(6).toString("hex")}.zip`);
    try {
      await createZipStore(selected, prefix, tmpPath);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      const message = error instanceof Error ? error.message : "打包失败";
      throw new HttpError(400, "archive_failed", message);
    }
    const cleanup = (): void => {
      void rm(tmpPath, { force: true }).catch(() => undefined);
    };
    res.once("finish", cleanup);
    res.once("close", cleanup);
    await sendDownload(req, res, tmpPath, `${prefix}.zip`);
  });
}
