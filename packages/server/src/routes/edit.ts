import path from "node:path";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { AppDeps } from "../context.js";
import { requireAuth, requireCsrf, requirePermission } from "../http/auth.js";
import type { Router } from "../http/router.js";
import { HttpError, sendOk } from "../http/respond.js";
import { writeAudit } from "../audit.js";
import { userFileRoot } from "./fs.js";
import { resolveRealWithin, statEntry } from "../storage.js";
import { viewerKindOf } from "../preview/registry.js";
import { refreshIndexPath } from "../fs-index.js";
import { EDIT_TEXT_MAX_BYTES, editSessions, sha256Of } from "../edit.js";
import { withUserLock } from "../locks.js";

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

function sessionIdFrom(url: URL): string {
  return url.pathname.split("/").pop() ?? "";
}

async function textFileOf(deps: AppDeps, root: string, relPath: string) {
  const entry = await statEntry(root, relPath);
  if (!entry) throw new HttpError(404, "not_found", "文件不存在");
  if (entry.kind !== "file") throw new HttpError(400, "bad_request", "只能编辑文件");
  if (viewerKindOf(entry.ext) !== "text") {
    throw new HttpError(415, "unsupported_media", "该格式不支持文本编辑");
  }
  if (entry.size > EDIT_TEXT_MAX_BYTES) {
    throw new HttpError(413, "payload_too_large", "文件过大，暂不支持在线编辑");
  }
  const abs = await resolveRealWithin(root, entry.path);
  if (!abs) throw new HttpError(404, "not_found", "文件不存在");
  return { entry, abs };
}

export function registerEditRoutes(router: Router, deps: AppDeps): void {
  router.post("/api/edit/session", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "upload");
    const input = bodyOf(body);
    const relPath = stringField(input, "path").replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    const root = userFileRoot(deps, auth.user.root_path);
    const { entry, abs } = await textFileOf(deps, root, relPath);
    const buffer = await readFile(abs);
    if (buffer.includes(0)) {
      throw new HttpError(415, "unsupported_media", "二进制文件不能按文本编辑");
    }
    const session = editSessions.create(auth.user.id, entry.path, entry.name);
    sendOk(
      res,
      {
        session: {
          id: session.id,
          path: entry.path,
          name: entry.name,
          size: entry.size,
          etag: sha256Of(buffer),
          content: buffer.toString("utf8"),
          expiresAt: new Date(session.expiresAt).toISOString(),
        },
      },
      201,
    );
  });

  router.get("/api/edit/session/:id", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "upload");
    const session = editSessions.get(sessionIdFrom(url), auth.user.id);
    if (!session) throw new HttpError(404, "not_found", "编辑会话不存在或已过期");
    const root = userFileRoot(deps, auth.user.root_path);
    const { entry, abs } = await textFileOf(deps, root, session.path);
    const buffer = await readFile(abs);
    editSessions.touch(session.id);
    sendOk(res, {
      session: {
        id: session.id,
        path: entry.path,
        name: entry.name,
        size: entry.size,
        etag: sha256Of(buffer),
        content: buffer.toString("utf8"),
        expiresAt: new Date(session.expiresAt).toISOString(),
      },
    });
  });

  router.put("/api/edit/session/:id", async ({ req, res, url, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, "upload");
    const id = sessionIdFrom(url);
    const input = bodyOf(body);
    const content = stringField(input, "content");
    const etag = stringField(input, "etag");
    const byteLength = Buffer.byteLength(content, "utf8");
    if (byteLength > EDIT_TEXT_MAX_BYTES) {
      throw new HttpError(413, "payload_too_large", "内容过大，暂不支持在线编辑");
    }
    const session = editSessions.get(id, auth.user.id);
    if (!session) throw new HttpError(404, "not_found", "编辑会话不存在或已过期");
    const root = userFileRoot(deps, auth.user.root_path);
    const { entry, abs } = await textFileOf(deps, root, session.path);

    await withUserLock(auth.user.id, async () => {
      const current = await readFile(abs);
      if (sha256Of(current) !== etag) {
        throw new HttpError(409, "edit_conflict", "文件已被其他操作修改，请重新加载后再保存");
      }
      const temp = path.join(path.dirname(abs), `.carp2-edit-${id}.tmp`);
      await writeFile(temp, content, "utf8");
      const now = await stat(temp);
      try {
        await rename(temp, abs);
      } catch (err) {
        await rm(temp, { force: true }).catch(() => undefined);
        throw err;
      }
      await refreshIndexPath(deps.db, auth.user.id, root, entry.path);
      sendOk(res, { etag: sha256Of(Buffer.from(content, "utf8")), size: now.size });
    });
    editSessions.touch(id);
    writeAudit(deps.db, { action: "files.edit", userId: auth.user.id, target: entry.path });
  });

  router.delete("/api/edit/session/:id", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    const ok = editSessions.close(sessionIdFrom(url), auth.user.id);
    sendOk(res, { closed: ok });
  });
}
