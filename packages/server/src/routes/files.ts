import path from "node:path";
import { createHash } from "node:crypto";
import { open as openFile, stat } from "node:fs/promises";
import type {
  FileActionName,
  FileActionResults,
  FileCapabilities,
  FileOpenPlan,
  Permission,
} from "@carp2/shared";
import type { AppDeps } from "../context.js";
import { requireAuth, requireCsrf, requirePermission, type AuthContext } from "../http/auth.js";
import type { Router } from "../http/router.js";
import { HttpError, sendOk } from "../http/respond.js";
import { withUserLock } from "../locks.js";
import { writeAudit } from "../audit.js";
import { userFileRoot, readPath } from "./fs.js";
import { statEntry, resolveRealWithin } from "../storage.js";
import {
  copyPaths,
  deletePaths,
  mkdirAt,
  movePaths,
  purgeTrash,
  renameAt,
  restoreTrash,
  unpackZip,
  type FsCtx,
} from "../fs-ops.js";
import { listZipEntries, UNPACK_ZIP_LIMITS } from "../safe-zip.js";
import { createDownloadToken, sendDownload } from "../downloads.js";
import { PREVIEW_TOKEN_TTL_MS, signPreviewToken, verifyPreviewToken } from "../preview/token.js";
import { findUserById, permissionsOfUser } from "../auth/users.js";
import { capabilitiesFor, normalizeRelPath, viewerKindOf } from "../preview/registry.js";
import { previewSessions } from "../preview/session.js";

const TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;

function fsCtx(deps: AppDeps, auth: AuthContext): FsCtx {
  return {
    db: deps.db,
    userId: auth.user.id,
    userRoot: userFileRoot(deps, auth.user.root_path),
    retentionDays: deps.config.storage.trashRetentionDays,
    quotaBytes: auth.user.quota_bytes > 0 ? auth.user.quota_bytes : deps.config.limits.quotaPerUser,
  };
}

function bodyOf(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "bad_request", "请求体必须是 JSON 对象");
  }
  return body as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") throw new HttpError(400, "bad_request", `缺少参数 ${key}`);
  return value;
}

function optionalStringField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}

const ACTION_REQUEST_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function actionRequestId(body: Record<string, unknown>): string {
  const value = optionalStringField(body, "requestId");
  if (!value) return "";
  if (!ACTION_REQUEST_ID.test(value)) {
    throw new HttpError(400, "bad_request", "requestId 不合法");
  }
  return value;
}

/** requestId 之外的动作参数哈希：同一个 key 复用于不同参数时返回 409，而不是误回放旧结果。 */
function actionInputHash(input: Record<string, unknown>): string {
  const { requestId: _requestId, ...rest } = input;
  return createHash("sha256").update(JSON.stringify(rest)).digest("hex");
}

function pathList(body: Record<string, unknown>): string[] {
  const value = body.paths;
  if (!Array.isArray(value) || value.length === 0 || !value.every((p) => typeof p === "string")) {
    throw new HttpError(400, "bad_request", "缺少参数 paths");
  }
  return value as string[];
}

function idList(body: Record<string, unknown>, allowEmpty = false): number[] {
  const value = body.ids;
  if (!Array.isArray(value) || !value.every((id) => Number.isInteger(id) && (id as number) > 0)) {
    throw new HttpError(400, "bad_request", "缺少参数 ids");
  }
  if (!allowEmpty && value.length === 0) throw new HttpError(400, "bad_request", "ids 不能为空");
  return value as number[];
}

function actionError(error: unknown): { code: string; message: string } {
  if (error instanceof HttpError) return { code: error.code, message: error.message };
  return { code: "internal_error", message: error instanceof Error ? error.message : "操作失败" };
}

async function batchByPath(
  paths: string[],
  run: (path: string) => Promise<number>,
): Promise<{ count: number; results: FileActionResults["results"]; partial: boolean }> {
  const results: NonNullable<FileActionResults["results"]> = [];
  let count = 0;
  for (const path of paths) {
    try {
      count += await run(path);
      results.push({ path, ok: true });
    } catch (error) {
      results.push({ path, ok: false, error: actionError(error) });
    }
  }
  return { count, results, partial: results.some((result) => !result.ok) };
}

async function batchById(
  ids: number[],
  run: (id: number) => Promise<number>,
): Promise<{ count: number; results: FileActionResults["results"]; partial: boolean }> {
  const results: NonNullable<FileActionResults["results"]> = [];
  let count = 0;
  for (const id of ids) {
    try {
      count += await run(id);
      results.push({ id, ok: true });
    } catch (error) {
      results.push({ id, ok: false, error: actionError(error) });
    }
  }
  return { count, results, partial: results.some((result) => !result.ok) };
}

function actionsFor(kind: "file" | "dir", ext: string | null, auth: AuthContext): FileActionName[] {
  const can = (p: Permission): boolean =>
    auth.user.is_super === 1 || auth.permissions.has(p);
  const actions: FileActionName[] = [];
  if (kind === "file" && can("download")) actions.push("download");
  if (can("rename")) actions.push("rename");
  if (can("move")) actions.push("move");
  if (can("create")) actions.push("copy");
  if (can("delete")) actions.push("delete");
  if (kind === "dir" && can("create")) actions.push("mkdir");
  if (kind === "file" && ext === "zip") {
    if (can("browse")) actions.push("archive-list");
    if (can("upload")) actions.push("unpack");
  }
  return actions;
}

async function requireEntry(
  deps: AppDeps,
  auth: AuthContext,
  relPath: string,
): Promise<NonNullable<Awaited<ReturnType<typeof statEntry>>>> {
  const root = userFileRoot(deps, auth.user.root_path);
  if ((await resolveRealWithin(root, relPath)) === null) {
    throw new HttpError(400, "bad_request", "路径不合法");
  }
  const entry = await statEntry(root, normalizeRelPath(relPath));
  if (!entry) throw new HttpError(404, "not_found", "文件或目录不存在");
  return entry;
}

export function registerFileRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/files/capabilities", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "browse");
    const relPath = normalizeRelPath(readPath(url));
    const entry = await requireEntry(deps, auth, relPath);
    const capabilities: FileCapabilities = capabilitiesFor(
      entry,
      actionsFor(entry.kind, entry.ext, auth),
      deps.plugins.enabledViewers(),
    );
    sendOk(res, capabilities);
  });

  router.post("/api/files/open", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "browse");
    const input = bodyOf(body);
    const relPath = normalizeRelPath(stringField(input, "path"));
    const entry = await requireEntry(deps, auth, relPath);

    if (entry.kind === "dir") {
      const plan: FileOpenPlan = { mode: "route", url: `/files/${entry.path}` };
      sendOk(res, plan);
      return;
    }

    const kind = viewerKindOf(entry.ext);
    const requestedViewer = typeof input.viewerId === "string" ? input.viewerId : "";
    const capabilities = capabilitiesFor(entry, actionsFor(entry.kind, entry.ext, auth), deps.plugins.enabledViewers());
    const chosen = requestedViewer
      ? capabilities.viewers.find((viewer) => viewer.id === requestedViewer)
      : capabilities.viewers.find((viewer) => viewer.default);

    if (chosen?.source === "plugin") {
      requirePermission(auth, "preview");
      if (!chosen.pluginId || !chosen.entry) {
        throw new HttpError(500, "internal_error", "插件 viewer 缺少入口");
      }
      const session = previewSessions.create({
        userId: auth.user.id,
        path: entry.path,
        viewerId: chosen.id,
        pluginId: chosen.pluginId,
        page: chosen.entry,
        file: {
          name: entry.name,
          ext: entry.ext,
          size: entry.size,
          mtime: entry.mtime,
        },
      });
      if (chosen.surface === "float") {
        const plan: FileOpenPlan = {
          mode: "iframe",
          url: `/plugin-client/${session.pluginId}/${session.page}?session=${encodeURIComponent(session.id)}&surface=float`,
          viewerId: chosen.id,
          surface: "float",
          pluginId: chosen.pluginId,
          sessionId: session.id,
          title: entry.name,
          float: chosen.float ?? { width: 360, height: 190, expandedHeight: 324, dockSlot: "audio" },
        };
        sendOk(res, plan);
        return;
      }
      const plan: FileOpenPlan = {
        mode: "iframe",
        url: `/preview/session/${session.id}`,
        viewerId: chosen.id,
        surface: "page",
        pluginId: chosen.pluginId,
        sessionId: session.id,
        title: entry.name,
      };
      sendOk(res, plan);
      return;
    }

    if (kind === "pdf" || kind === "text") {
      requirePermission(auth, "preview");
      const plan: FileOpenPlan = {
        mode: "route",
        url: `/preview?path=${encodeURIComponent(entry.path)}`,
        viewerId: `core.${kind}`,
      };
      sendOk(res, plan);
      return;
    }

    if (auth.user.is_super !== 1 && !auth.permissions.has("download")) {
      throw new HttpError(403, "forbidden", "没有可用的预览方式，且无下载权限");
    }
    const ticket = createDownloadToken(deps.config.security.secretKey, auth.user.id, entry.path);
    const plan: FileOpenPlan = {
      mode: "download",
      url: `/api/fs/raw?token=${encodeURIComponent(ticket.token)}`,
      reason: "no_viewer",
    };
    sendOk(res, plan);
  });

  router.get("/api/preview/ticket", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "preview");
    const relPath = normalizeRelPath(readPath(url));
    const entry = await requireEntry(deps, auth, relPath);
    if (entry.kind !== "file") throw new HttpError(400, "bad_request", "只能预览文件");
    const token = signPreviewToken(deps.config.security.secretKey, {
      u: auth.user.id,
      p: entry.path,
      k: "",
      m: "file",
    });
    sendOk(res, {
      token,
      url: `/api/preview/raw?token=${encodeURIComponent(token)}`,
      expiresAt: Date.now() + PREVIEW_TOKEN_TTL_MS,
    });
  });

  router.get("/api/preview/raw", async ({ req, res, url }) => {
    const token = url.searchParams.get("token");
    if (!token) throw new HttpError(400, "bad_request", "缺少 token");
    const payload = verifyPreviewToken(deps.config.security.secretKey, token);
    if (!payload || payload.m !== "file") {
      throw new HttpError(403, "forbidden", "预览链接无效或已过期");
    }
    const user = findUserById(deps.db, payload.u);
    if (!user || user.status !== "active") throw new HttpError(403, "forbidden", "账号不可用");
    if (user.is_super !== 1 && !permissionsOfUser(deps.db, user.id).has("preview")) {
      throw new HttpError(403, "forbidden", "没有预览权限");
    }
    const root = path.join(deps.fileRoot, user.root_path);
    const abs = await resolveRealWithin(root, payload.p);
    if (!abs) throw new HttpError(404, "not_found", "文件不存在");
    const info = await stat(abs).catch(() => null);
    if (!info || !info.isFile()) throw new HttpError(404, "not_found", "文件不存在");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    await sendDownload(req, res, abs, path.basename(abs), true);
  });

  router.get("/api/preview/text", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "preview");
    const relPath = normalizeRelPath(readPath(url));
    const entry = await requireEntry(deps, auth, relPath);
    if (entry.kind !== "file") throw new HttpError(400, "bad_request", "只能预览文件");
    if (viewerKindOf(entry.ext) !== "text" && entry.ext !== null) {
      throw new HttpError(415, "bad_request", "该格式不支持文本预览");
    }
    const abs = await resolveRealWithin(userFileRoot(deps, auth.user.root_path), entry.path);
    if (!abs) throw new HttpError(404, "not_found", "文件不存在");

    const length = Math.min(entry.size, TEXT_PREVIEW_MAX_BYTES);
    const handle = await openFile(abs, "r");
    const buffer = Buffer.alloc(length);
    try {
      await handle.read(buffer, 0, length, 0);
    } finally {
      await handle.close();
    }
    if (buffer.includes(0)) {
      throw new HttpError(415, "bad_request", "二进制文件不能按文本预览");
    }
    let text = buffer.toString("utf8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    sendOk(res, {
      path: entry.path,
      name: entry.name,
      text,
      truncated: entry.size > length,
      size: entry.size,
      encoding: "utf-8",
      maxBytes: TEXT_PREVIEW_MAX_BYTES,
    });
  });

  router.post("/api/files/actions", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    const input = bodyOf(body);
    const requestedId = actionRequestId(input);
    const op = stringField(input, "op") as FileActionName;
    // download 返回的是 5 分钟票据，不能缓存 24h 后重放旧 URL；其余动作可安全回放。
    const requestId = op === "download" ? "" : requestedId;
    const inputHash = requestId ? actionInputHash(input) : "";
    const kind = op === "restore" || op === "purge" ? "recycle" : op;
    const permission: Permission =
      kind === "mkdir" || kind === "copy"
        ? "create"
        : kind === "download"
          ? "download"
          : kind === "delete"
            ? "delete"
            : kind === "unpack"
              ? "upload"
              : kind === "archive-list"
                ? "browse"
                : (kind as Permission);
    requirePermission(auth, permission);

    const ctx = fsCtx(deps, auth);
    let replayed = false;
    const results = await withUserLock(auth.user.id, async (): Promise<FileActionResults> => {
      if (requestId) {
        const row = deps.db
          .prepare("SELECT op, input_hash, result FROM file_action_requests WHERE user_id = ? AND request_id = ?")
          .get(auth.user.id, requestId) as
          | { op: string; input_hash: string; result: string }
          | undefined;
        if (row) {
          if (row.op !== op || row.input_hash !== inputHash) {
            throw new HttpError(409, "idempotency_conflict", "requestId 已用于不同的文件动作");
          }
          replayed = true;
          return JSON.parse(row.result) as FileActionResults;
        }
      }
      switch (op) {
        case "mkdir": {
          const entry = await mkdirAt(ctx, optionalStringField(input, "path"), stringField(input, "name"));
          return { op, entry };
        }
        case "rename": {
          const entry = await renameAt(ctx, stringField(input, "path"), stringField(input, "name"));
          return { op, entry };
        }
        case "move": {
          const paths = pathList(input);
          const target = stringField(input, "target");
          if (paths.length === 1) return { op, count: await movePaths(ctx, paths, target) };
          return { op, ...(await batchByPath(paths, (one) => movePaths(ctx, [one], target))) };
        }
        case "copy": {
          const paths = pathList(input);
          const target = stringField(input, "target");
          if (paths.length === 1) return { op, count: await copyPaths(ctx, paths, target) };
          return { op, ...(await batchByPath(paths, (one) => copyPaths(ctx, [one], target))) };
        }
        case "delete": {
          const paths = pathList(input);
          if (paths.length === 1) return { op, count: await deletePaths(ctx, paths) };
          return { op, ...(await batchByPath(paths, (one) => deletePaths(ctx, [one]))) };
        }
        case "restore": {
          const ids = idList(input);
          if (ids.length === 1) return { op, count: await restoreTrash(ctx, ids) };
          return { op, ...(await batchById(ids, (id) => restoreTrash(ctx, [id]))) };
        }
        case "purge": {
          const ids = idList(input);
          if (ids.length === 1) return { op, count: await purgeTrash(ctx, ids) };
          return { op, ...(await batchById(ids, (id) => purgeTrash(ctx, [id]))) };
        }
        case "archive-list": {
          const relPath = normalizeRelPath(stringField(input, "path"));
          const entry = await requireEntry(deps, auth, relPath);
          if (entry.kind !== "file" || entry.ext !== "zip") {
            throw new HttpError(400, "bad_request", "只能列出 .zip 压缩包");
          }
          const abs = await resolveRealWithin(userFileRoot(deps, auth.user.root_path), entry.path);
          if (!abs) throw new HttpError(404, "not_found", "文件不存在");
          let entries;
          try {
            entries = listZipEntries(abs, UNPACK_ZIP_LIMITS, "压缩包");
          } catch (err) {
            throw new HttpError(400, "bad_request", err instanceof Error ? err.message : "压缩包检查失败");
          }
          return { op, entries, count: entries.length };
        }
        case "unpack": {
          const relPath = normalizeRelPath(stringField(input, "path"));
          return { op, ...(await unpackZip(ctx, relPath)) };
        }
        case "download": {
          const relPath = normalizeRelPath(stringField(input, "path"));
          const entry = await requireEntry(deps, auth, relPath);
          if (entry.kind !== "file") throw new HttpError(400, "bad_request", "只能下载文件");
          const ticket = createDownloadToken(deps.config.security.secretKey, auth.user.id, entry.path);
          return { op, url: `/api/fs/raw?token=${encodeURIComponent(ticket.token)}` };
        }
        default:
          throw new HttpError(400, "bad_request", `不支持的动作：${String(op)}`);
      }
    });

    if (requestId && !replayed) {
      // 与业务结果一起持久化；请求重放时不再重复执行副作用。
      deps.db
        .prepare(
          "INSERT OR REPLACE INTO file_action_requests (user_id, request_id, op, input_hash, result, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(auth.user.id, requestId, op, inputHash, JSON.stringify(results), new Date().toISOString());
      deps.db
        .prepare("DELETE FROM file_action_requests WHERE created_at < ?")
        .run(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
    }
    if (!replayed) {
      writeAudit(deps.db, {
        action: `files.${op}`,
        userId: auth.user.id,
        target: String(input.path ?? input.target ?? ""),
      });
      const hook = `fs.after${op.slice(0, 1).toUpperCase()}${op.slice(1)}`;
      void deps.pluginHost.emit(hook, {
        userId: auth.user.id,
        target: String(input.path ?? input.target ?? ""),
        body: input,
      });
    }
    sendOk(res, requestId ? { ...results, requestId } : results);
  });

  router.get("/api/preview/sessions/:id", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "preview");
    const id = url.pathname.split("/").pop() ?? "";
    const session = previewSessions.get(id);
    if (!session || session.userId !== auth.user.id) {
      throw new HttpError(404, "not_found", "预览会话不存在或已过期");
    }
    sendOk(res, {
      session: {
        id: session.id,
        viewerId: session.viewerId,
        pluginId: session.pluginId,
        path: session.path,
        file: session.file,
        expiresAt: session.expiresAt,
      },
      urls: {
        raw: `/api/preview/sessions/${session.id}/raw`,
        page: `/plugin-client/${session.pluginId}/${session.page}?session=${session.id}`,
      },
    });
  });

  router.delete("/api/preview/sessions/:id", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    const id = url.pathname.split("/").pop() ?? "";
    const closed = previewSessions.close(id, auth.user.id);
    sendOk(res, { closed });
  });

  router.get("/api/preview/sessions/:id/raw", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "preview");
    const parts = url.pathname.split("/").filter(Boolean);
    const id = parts[parts.length - 2] ?? "";
    const session = previewSessions.get(id);
    if (!session || session.userId !== auth.user.id) {
      throw new HttpError(404, "not_found", "预览会话不存在或已过期");
    }
    const root = userFileRoot(deps, auth.user.root_path);
    const abs = await resolveRealWithin(root, session.path);
    if (!abs) throw new HttpError(404, "not_found", "文件不存在");
    const info = await stat(abs).catch(() => null);
    if (!info || !info.isFile()) throw new HttpError(404, "not_found", "文件不存在");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    await sendDownload(req, res, abs, path.basename(abs), true);
  });
}
