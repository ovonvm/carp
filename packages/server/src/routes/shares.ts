import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { FsEntry } from "@carp2/shared";
import { avatarUrlOf, findUserById } from "../auth/users.js";
import type { AppDeps } from "../context.js";
import { sendDownload } from "../downloads.js";
import { mimeOf } from "../mime.js";
import { RECYCLE_DIR, uidOfPath } from "../fs-index.js";
import { requireAuth, requireCsrf, requirePermission } from "../http/auth.js";
import { readCookie, serializeCookie } from "../http/cookies.js";
import { HttpError, sendOk } from "../http/respond.js";
import { writeAudit } from "../audit.js";
import { pageSlice, readPage } from "../http/pagination.js";
import type { Router } from "../http/router.js";
import {
  createShare,
  createShareCookie,
  deleteShare,
  findShare,
  incrementShareDownloads,
  listSharesForUser,
  renewShare,
  revokeShare,
  sharePath,
  updateShare,
  shareCookieName,
  shareStatus,
  toShareView,
  verifyShareCode,
  verifyShareCookie,
  type ShareRow,
  type ShareViewStatus,
} from "../shares.js";
import { listDirectory, resolveRealWithin, resolveWithin, statEntry } from "../storage.js";
import { createZipStore } from "../zip-store.js";
import { capabilitiesFor, viewerKindOf } from "../preview/registry.js";
import { previewSessions } from "../preview/session.js";
import { readPath, userFileRoot } from "./fs.js";

const CODE_PATTERN = /^[\x21-\x7e]{4,32}$/;

/**
 * “仅预览”分享允许在浏览器里直接看的类型。HTML/SVG/XML 一律不内联：
 * 它们会以分享域执行脚本，等于给未登录访客一个同源 XSS 入口。
 */
function supportsInlinePreview(name: string): boolean {
  const type = mimeOf(name).split(";")[0].trim().toLowerCase();
  if (type === "application/pdf" || type === "text/plain" || type === "text/markdown") return true;
  if (type === "image/svg+xml" || type === "text/html" || type === "application/xhtml+xml") return false;
  return type.startsWith("image/") || type.startsWith("audio/") || type.startsWith("video/");
}

/** 分享内预览路径：相对分享根，拒绝绝对路径和穿越；空串表示分享本身。 */
function normalizeSharePreviewPath(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const rel = raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = rel.split("/").filter(Boolean);
  if (segments.some((segment) => segment === ".." || segment === ".")) {
    throw new HttpError(400, "bad_request", "预览路径不合法");
  }
  return segments.join("/");
}

function sharePreviewApi(shareId: string): string {
  return `/api/s/${encodeURIComponent(shareId)}/preview`;
}

function sharePreviewPageUrl(
  shareId: string,
  pluginId: string,
  page: string,
  sessionId: string,
): string {
  const api = sharePreviewApi(shareId);
  const query = new URLSearchParams({
    session: sessionId,
    surface: "float",
    embed: "1",
    share: "1",
    previewApi: api,
    listApi: `/api/s/${encodeURIComponent(shareId)}/list`,
    openApi: api,
  });
  return `/plugin-client/${pluginId}/${page}?${query.toString()}`;
}

/** 分享路径：相对用户根；拒绝盘符/穿越/回收站。 */
function normalizeSharePath(raw: unknown): string {
  const value = typeof raw === "string" ? raw : "";
  const rel = value.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = rel.split("/").filter(Boolean);
  if (segments.some((segment) => segment === ".." || segment.startsWith("."))) {
    throw new HttpError(400, "bad_request", "分享路径不合法");
  }
  if (segments[0] === RECYCLE_DIR) {
    throw new HttpError(400, "bad_request", "回收站不能分享");
  }
  return segments.join("/");
}

function intInRange(raw: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof raw === "number" ? raw : Number.NaN;
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** 解析分享当前指向的路径 + 磁盘根；内容被移动/删除时给出准确状态。 */
async function loadPublicShare(
  deps: AppDeps,
  sid: string,
): Promise<{ share: ShareRow; rel: string; root: string; ownerRoot: string; ownerName: string; ownerNickname: string | null; ownerAvatar: string | null; entry: NonNullable<Awaited<ReturnType<typeof statEntry>>> }> {
  const share = findShare(deps.db, sid);
  if (!share) throw new HttpError(404, "not_found", "分享不存在");
  const owner = findUserById(deps.db, share.user_id);
  if (!owner || owner.status !== "active") {
    throw new HttpError(410, "share_gone", "该分享已失效");
  }
  const status = shareStatus(share);
  if (status === "revoked") throw new HttpError(410, "share_gone", "分享已撤销");
  if (status === "expired") throw new HttpError(410, "share_gone", "分享已过期");
  if (status === "exhausted") throw new HttpError(410, "share_gone", "分享下载次数已用尽");

  const rel = sharePath(deps.db, share);
  if (!rel) throw new HttpError(410, "share_gone", "分享内容已被移动或删除");
  const ownerRoot = userFileRoot(deps, owner.root_path);
  const entry = await statEntry(ownerRoot, rel);
  if (!entry) throw new HttpError(410, "share_gone", "分享内容已被移动或删除");
  const root = await resolveRealWithin(ownerRoot, rel);
  if (!root) throw new HttpError(410, "share_gone", "分享内容已不可访问");
  return {
    share,
    rel,
    root,
    ownerRoot,
    ownerName: owner.username,
    ownerNickname: owner.nickname ?? null,
    ownerAvatar: avatarUrlOf(owner),
    entry,
  };
}

function shareViewStatus(row: ShareRow, broken: boolean): ShareViewStatus {
  const base = shareStatus(row);
  return base === "ok" && broken ? "broken" : base;
}

function isUnlocked(deps: AppDeps, share: ShareRow, cookie: string | undefined): boolean {
  if (!share.code_hash) return true;
  return verifyShareCookie(deps.config.security.secretKey, share.id, cookie);
}

function requireUnlocked(deps: AppDeps, share: ShareRow, cookie: string | undefined): void {
  if (!isUnlocked(deps, share, cookie)) {
    throw new HttpError(401, "share_locked", "需要提取码");
  }
}

export function registerShareRoutes(router: Router, deps: AppDeps): void {
  // ---- 登录用户：分享管理 ----

  router.post("/api/shares", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "share");

    const payload = (body ?? {}) as Record<string, unknown>;
    const rel = normalizeSharePath(payload.path);
    if (!rel) throw new HttpError(400, "bad_request", "不能分享整个文件空间，请选择文件或文件夹");
    const userRoot = userFileRoot(deps, auth.user.root_path);
    if (resolveWithin(userRoot, rel) === null) {
      throw new HttpError(400, "bad_request", "分享路径不合法");
    }
    const entry = await statEntry(userRoot, rel);
    if (!entry) throw new HttpError(404, "not_found", "要分享的内容不存在");

    const rawCode = typeof payload.code === "string" ? payload.code.trim() : "";
    if (rawCode && !CODE_PATTERN.test(rawCode)) {
      throw new HttpError(400, "bad_request", "提取码需为 4–32 位字母/数字/符号");
    }
    const expiresDays = intInRange(
      payload.expiresDays,
      0,
      3650,
      deps.config.share.defaultExpireDays,
    );
    const allowDownload = payload.allowDownload !== false;
    const maxDownloads =
      payload.maxDownloads === null || payload.maxDownloads === undefined
        ? null
        : intInRange(payload.maxDownloads, 1, 1_000_000, 1);

    const share = await createShare(deps.db, auth.user.id, {
      path: rel,
      uid: uidOfPath(deps.db, auth.user.id, rel),
      isDir: entry.kind === "dir",
      code: rawCode || undefined,
      expiresDays,
      allowDownload,
      maxDownloads,
    });
    writeAudit(deps.db, { action: "share.create", userId: auth.user.id, target: share.id, detail: { path: rel, expiresAt: share.expires_at } });
    deps.log.info(`分享已创建：${auth.user.username} → ${rel || "/"}（${share.id}）`);
    sendOk(res, { share: toShareView(share) }, 201);
  });

  router.get("/api/shares", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "share");
    const userRoot = userFileRoot(deps, auth.user.root_path);
    const all = await Promise.all(
      listSharesForUser(deps.db, auth.user.id).map(async (row) => {
        const current = sharePath(deps.db, row);
        const entry = current ? await statEntry(userRoot, current) : null;
        const broken = entry === null;
        const view = toShareView(row, current ?? row.path);
        return { ...view, status: shareViewStatus(row, broken), broken };
      }),
    );
    const status = (url.searchParams.get("status") ?? "all").trim();
    const matches = (view: (typeof all)[number]): boolean => {
      if (status === "all" || !status) return true;
      if (status === "active") return view.status === "ok";
      if (status === "expired") return view.status === "expired";
      if (status === "revoked") return view.status === "revoked";
      if (status === "exhausted") return view.status === "exhausted";
      if (status === "broken") return view.status === "broken";
      return true;
    };
    const filtered = all.filter(matches);
    const page = pageSlice(filtered, readPage(url));
    sendOk(res, { shares: page.items, total: page.total, page: page.page, pageSize: page.pageSize });
  });

  router.post("/api/shares/:id/revoke", ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "share");
    const id = params.id ?? "";
    if (!revokeShare(deps.db, auth.user.id, id)) {
      throw new HttpError(404, "not_found", "分享不存在");
    }
    writeAudit(deps.db, { action: "share.revoke", userId: auth.user.id, target: id });
    sendOk(res, { revoked: true });
  });

  router.post("/api/shares/:id/renew", ({ req, res, params, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "share");
    const id = params.id ?? "";
    const payload = (body ?? {}) as Record<string, unknown>;
    const days = intInRange(payload.days, 1, 365, 7);
    const row = renewShare(deps.db, auth.user.id, id, days);
    if (!row) throw new HttpError(404, "not_found", "分享不存在、已撤销或永不过期");
    writeAudit(deps.db, { action: "share.renew", userId: auth.user.id, target: id, detail: { days } });
    sendOk(res, { share: toShareView(row) });
  });

  router.patch("/api/shares/:id", async ({ req, res, params, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "share");
    const id = params.id ?? "";
    const payload = (body ?? {}) as Record<string, unknown>;
    const expiresDays =
      payload.expiresDays === undefined ? undefined : intInRange(payload.expiresDays, 0, 3650, 7);
    if (payload.allowDownload !== undefined && typeof payload.allowDownload !== "boolean") {
      throw new HttpError(400, "bad_request", "allowDownload 必须是布尔值");
    }
    const allowDownload = payload.allowDownload as boolean | undefined;
    let code: string | undefined;
    if (payload.code !== undefined) {
      if (payload.code !== null && typeof payload.code !== "string") {
        throw new HttpError(400, "bad_request", "提取码格式不正确");
      }
      const value = typeof payload.code === "string" ? payload.code.trim() : "";
      if (value && (value.length < 4 || value.length > 32)) {
        throw new HttpError(400, "bad_request", "提取码需要 4–32 个字符");
      }
      code = value;
    }
    const row = await updateShare(deps.db, auth.user.id, id, { expiresDays, allowDownload, code });
    if (!row) throw new HttpError(404, "not_found", "分享不存在或已取消");
    writeAudit(deps.db, {
      action: "share.update",
      userId: auth.user.id,
      target: id,
      detail: { expiresDays, allowDownload, codeChanged: code !== undefined },
    });
    sendOk(res, { share: toShareView(row) });
  });

  router.delete("/api/shares/:id", ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "share");
    const id = params.id ?? "";
    if (!deleteShare(deps.db, auth.user.id, id)) {
      throw new HttpError(404, "not_found", "分享不存在");
    }
    writeAudit(deps.db, { action: "share.delete", userId: auth.user.id, target: id });
    sendOk(res, { deleted: true });
  });

  // ---- 公开访问（游客，不需要登录）----

  router.get("/api/s/:sid", async ({ res, params, req }) => {
    const { share, rel, ownerName, ownerNickname, ownerAvatar } = await loadPublicShare(deps, params.sid ?? "");
    const unlocked = isUnlocked(deps, share, readCookie(req.headers.cookie, shareCookieName(share.id)));
    sendOk(res, {
      share: {
        id: share.id,
        name: path.posix.basename(rel),
        owner: ownerName,
        ownerNickname,
        ownerAvatar,
        isDir: share.is_dir === 1,
        hasCode: share.code_hash !== null,
        allowDownload: share.allow_download === 1,
        expiresAt: share.expires_at,
        status: shareStatus(share),
        locked: !unlocked,
      },
    });
  });

  router.post("/api/s/:sid/unlock", async ({ res, params, body, ip }) => {
    const { share } = await loadPublicShare(deps, params.sid ?? "");
    if (!share.code_hash) {
      sendOk(res, { unlocked: true });
      return;
    }

    const key = `share-unlock|${share.id}|${ip}`;
    const gate = deps.limiter.check(key);
    if (!gate.allowed) throw new HttpError(429, "rate_limited", "尝试次数过多，请稍后再试");

    const code = typeof (body as Record<string, unknown> | undefined)?.code === "string"
      ? ((body as Record<string, unknown>).code as string).trim()
      : "";
    const valid = code.length > 0 && (await verifyShareCode(share, code));
    if (!valid) {
      deps.limiter.fail(key);
      writeAudit(deps.db, { action: "share.unlock_failed", target: share.id, ip });
      throw new HttpError(403, "share_locked", "提取码不正确");
    }
    deps.limiter.reset(key);

    const cookie = createShareCookie(deps.config.security.secretKey, share.id);
    res.setHeader(
      "Set-Cookie",
      serializeCookie(shareCookieName(share.id), cookie.value, {
        maxAgeSeconds: cookie.maxAgeSeconds,
        path: `/api/s/${share.id}`,
      }),
    );
    sendOk(res, { unlocked: true });
  });

  router.get("/api/s/:sid/list", async ({ req, res, params, url }) => {
    const { share, root, entry: shareEntry } = await loadPublicShare(deps, params.sid ?? "");
    requireUnlocked(deps, share, readCookie(req.headers.cookie, shareCookieName(share.id)));

    const rel = share.is_dir === 1 ? readPath(url) : "";

    let entries: FsEntry[];
    if (share.is_dir === 1) {
      if (resolveWithin(root, rel) === null) {
        throw new HttpError(400, "bad_request", "路径不合法");
      }
      const listed = await listDirectory(root, rel);
      if (!listed) throw new HttpError(404, "not_found", "目录不存在或无法读取");
      entries = listed;
    } else {
      entries = [shareEntry];
    }
    sendOk(res, { path: rel, entries });
  });

  // ---- 公开分享：插件预览会话（绑定分享范围，不要求登录）----

  router.post("/api/s/:sid/preview", async ({ req, res, params, body }) => {
    const { share, root, entry: shareEntry } = await loadPublicShare(deps, params.sid ?? "");
    requireUnlocked(deps, share, readCookie(req.headers.cookie, shareCookieName(share.id)));

    const rel = share.is_dir === 1
      ? normalizeSharePreviewPath((body as Record<string, unknown> | undefined)?.path)
      : "";
    if (share.is_dir === 1 && !rel) {
      throw new HttpError(400, "bad_request", "请选择要预览的文件");
    }
    const entry = share.is_dir === 1
      ? await statEntry(root, rel)
      : shareEntry;
    if (!entry || entry.kind !== "file") {
      throw new HttpError(404, "not_found", "文件不存在");
    }
    if (!supportsInlinePreview(entry.name)) {
      throw new HttpError(415, "unsupported_media_type", "该文件类型不支持在线预览");
    }
    const kind = viewerKindOf(entry.ext);
    if (kind !== "image" && kind !== "video" && kind !== "audio") {
      throw new HttpError(415, "unsupported_media_type", "该文件没有可用的插件预览");
    }
    const chosen = capabilitiesFor(entry, [], deps.plugins.enabledViewers())
      .viewers.find((viewer) => viewer.default);
    if (!chosen || chosen.source !== "plugin" || !chosen.pluginId || !chosen.entry) {
      throw new HttpError(415, "unsupported_media_type", "该文件没有可用的插件预览");
    }

    const session = previewSessions.create({
      userId: share.user_id,
      shareId: share.id,
      path: rel,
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
    const url = sharePreviewPageUrl(share.id, chosen.pluginId, chosen.entry, session.id);
    sendOk(res, {
      mode: "iframe",
      url,
      sessionId: session.id,
      viewerId: chosen.id,
      title: entry.name,
      surface: "float",
    });
  });

  router.get("/api/s/:sid/preview/sessions/:id", async ({ req, res, params }) => {
    const { share } = await loadPublicShare(deps, params.sid ?? "");
    requireUnlocked(deps, share, readCookie(req.headers.cookie, shareCookieName(share.id)));
    const session = previewSessions.get(params.id ?? "");
    if (!session || session.shareId !== share.id) {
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
        raw: `${sharePreviewApi(share.id)}/sessions/${encodeURIComponent(session.id)}/raw`,
        page: sharePreviewPageUrl(share.id, session.pluginId, session.page, session.id),
      },
    });
  });

  router.get("/api/s/:sid/preview/sessions/:id/raw", async ({ req, res, params }) => {
    const { share, root, entry: shareEntry } = await loadPublicShare(deps, params.sid ?? "");
    requireUnlocked(deps, share, readCookie(req.headers.cookie, shareCookieName(share.id)));
    const session = previewSessions.get(params.id ?? "");
    if (!session || session.shareId !== share.id) {
      throw new HttpError(404, "not_found", "预览会话不存在或已过期");
    }

    let abs: string;
    let name: string;
    if (share.is_dir === 1) {
      const resolved = await resolveRealWithin(root, session.path);
      if (!resolved) throw new HttpError(404, "not_found", "文件不存在");
      const entry = await statEntry(root, session.path);
      if (!entry || entry.kind !== "file") throw new HttpError(404, "not_found", "文件不存在");
      abs = resolved;
      name = entry.name;
    } else {
      if (shareEntry.kind !== "file") throw new HttpError(410, "share_gone", "分享的文件已不存在");
      abs = root;
      name = shareEntry.name;
    }
    if (!supportsInlinePreview(name)) {
      throw new HttpError(415, "unsupported_media_type", "该文件类型不支持在线预览");
    }
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    await sendDownload(req, res, abs, name, true);
  });

  router.get("/api/s/:sid/view", async ({ req, res, params, url }) => {
    const { share, root, entry: shareEntry } = await loadPublicShare(deps, params.sid ?? "");
    requireUnlocked(deps, share, readCookie(req.headers.cookie, shareCookieName(share.id)));

    let abs: string;
    let name: string;
    if (share.is_dir === 1) {
      const rel = readPath(url);
      const resolved = await resolveRealWithin(root, rel);
      if (!resolved || rel === "") throw new HttpError(400, "bad_request", "预览路径不合法");
      const entry = await statEntry(root, rel);
      if (!entry || entry.kind !== "file") throw new HttpError(404, "not_found", "文件不存在");
      abs = resolved;
      name = entry.name;
    } else {
      if (shareEntry.kind !== "file") throw new HttpError(410, "share_gone", "分享的文件已不存在");
      abs = root;
      name = shareEntry.name;
    }
    if (!supportsInlinePreview(name)) {
      throw new HttpError(415, "unsupported_media_type", "该文件类型不支持在线预览，请下载后查看");
    }
    res.setHeader("Content-Security-Policy", "sandbox");
    await sendDownload(req, res, abs, name, true);
  });

  router.get("/api/s/:sid/raw", async ({ req, res, params, url }) => {
    const { share, root, entry: shareEntry } = await loadPublicShare(deps, params.sid ?? "");
    requireUnlocked(deps, share, readCookie(req.headers.cookie, shareCookieName(share.id)));
    if (share.allow_download !== 1) {
      throw new HttpError(403, "forbidden", "该分享未允许下载");
    }

    let abs: string;
    let name: string;
    if (share.is_dir === 1) {
      const rel = readPath(url);
      const resolved = await resolveRealWithin(root, rel);
      if (!resolved || rel === "") throw new HttpError(400, "bad_request", "下载路径不合法");
      const entry = await statEntry(root, rel);
      if (!entry || entry.kind !== "file") throw new HttpError(404, "not_found", "文件不存在");
      abs = resolved;
      name = entry.name;
    } else {
      if (shareEntry.kind !== "file") throw new HttpError(410, "share_gone", "分享的文件已不存在");
      abs = root;
      name = shareEntry.name;
    }

    await sendDownload(req, res, abs, name);
    // 只在真正发送完整文件后计数：HEAD、Range、304、失败都不消耗次数。
    const counts =
      req.method === "GET" &&
      req.headers.range === undefined &&
      req.headers["if-none-match"] === undefined &&
      res.statusCode === 200;
    if (counts) incrementShareDownloads(deps.db, share.id);
  });

  router.get("/api/s/:sid/archive", async ({ req, res, params, url }) => {
    const { share, root, entry: shareEntry } = await loadPublicShare(deps, params.sid ?? "");
    requireUnlocked(deps, share, readCookie(req.headers.cookie, shareCookieName(share.id)));
    if (share.allow_download !== 1) {
      throw new HttpError(403, "forbidden", "该分享未允许下载");
    }
    if (share.is_dir !== 1) {
      throw new HttpError(400, "bad_request", "该分享不是文件夹");
    }

    const rel = readPath(url);
    if (resolveWithin(root, rel) === null) {
      throw new HttpError(400, "bad_request", "打包路径不合法");
    }
    const entry = await statEntry(root, rel);
    if (!entry) throw new HttpError(404, "not_found", "目录不存在");
    if (entry.kind !== "dir") {
      throw new HttpError(400, "bad_request", "只能打包下载文件夹");
    }
    const selected = await resolveRealWithin(root, rel);
    if (!selected) throw new HttpError(404, "not_found", "目录不存在或无法读取");

    const prefix = rel ? path.posix.basename(rel) : shareEntry.name;
    const tmpPath = path.join(deps.tmpDir, `share-${randomBytes(6).toString("hex")}.zip`);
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
    const counts =
      req.method === "GET" &&
      req.headers.range === undefined &&
      req.headers["if-none-match"] === undefined &&
      res.statusCode === 200;
    if (counts) incrementShareDownloads(deps.db, share.id);
  });
}
