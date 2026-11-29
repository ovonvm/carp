import type { AppDeps } from "../context.js";
import { requireAuth, requireCsrf, requirePermission, type AuthContext } from "../http/auth.js";
import { HttpError, sendOk } from "../http/respond.js";
import { writeAudit } from "../audit.js";
import type { RequestContext, Router } from "../http/router.js";
import { withUserLock } from "../locks.js";
import {
  activeUploads,
  getUpload,
  cancelUpload,
  completeUpload,
  initUpload,
  writeChunk,
  type UploadCtx,
  type UploadMode,
} from "../uploads.js";
import { userFileRoot } from "./fs.js";

function uploadCtx(deps: AppDeps, auth: AuthContext): UploadCtx {
  return {
    db: deps.db,
    userId: auth.user.id,
    userRoot: userFileRoot(deps, auth.user.root_path),
    tmpDir: deps.tmpDir,
    maxUploadSize: deps.config.limits.maxUploadSize,
    quotaPerUser: auth.user.quota_bytes > 0 ? auth.user.quota_bytes : deps.config.limits.quotaPerUser,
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

function precondition(deps: AppDeps, ctx: RequestContext): AuthContext {
  const auth = requireAuth(deps.db, ctx.req, deps.config.security.sessionIdleMs);
  requireCsrf(ctx.req, auth);
  requirePermission(auth, "upload");
  return auth;
}

export function registerUploadRoutes(router: Router, deps: AppDeps): void {
  router.post("/api/upload/init", async (ctx) => {
    const auth = precondition(deps, ctx);
    const body = bodyOf(ctx.body);
    const size = body.size;
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) {
      throw new HttpError(400, "bad_request", "文件大小不合法");
    }
    const rawMode = typeof body.mode === "string" ? body.mode : body.overwrite === true ? "overwrite" : "reject";
    if (rawMode !== "reject" && rawMode !== "overwrite" && rawMode !== "keep-both") {
      throw new HttpError(400, "bad_request", "冲突策略不合法");
    }
    const mode: UploadMode = rawMode;
    const fingerprint = body.fingerprint;
    if (fingerprint !== undefined && typeof fingerprint !== "string") {
      throw new HttpError(400, "bad_request", "fingerprint 必须是字符串");
    }
    const checksum = body.checksum;
    if (checksum !== undefined && (typeof checksum !== "string" || !/^[a-fA-F0-9]{64}$/.test(checksum))) {
      throw new HttpError(400, "bad_request", "checksum 必须是 64 位十六进制 SHA-256");
    }
    const result = await initUpload(
      uploadCtx(deps, auth),
      typeof body.path === "string" ? body.path : "",
      stringField(body, "name"),
      size,
      mode,
      { fingerprint, checksum },
    );
    sendOk(ctx.res, result, 201);
  });

  router.put("/api/upload/chunk", async (ctx) => {
    const auth = precondition(deps, ctx);
    const uploadId = ctx.url.searchParams.get("uploadId");
    const index = Number(ctx.url.searchParams.get("index"));
    if (!uploadId || !Number.isInteger(index) || index < 0) {
      throw new HttpError(400, "bad_request", "缺少 uploadId 或 index");
    }
    const chunkHash = ctx.req.headers["x-chunk-sha256"];
    const result = await writeChunk(
      uploadCtx(deps, auth),
      uploadId,
      index,
      ctx.req,
      typeof chunkHash === "string" ? chunkHash : undefined,
    );
    sendOk(ctx.res, result);
  });

  router.post("/api/upload/complete", async (ctx) => {
    const auth = precondition(deps, ctx);
    const body = bodyOf(ctx.body);
    const uploadId = stringField(body, "uploadId");
    const result = await withUserLock(auth.user.id, () =>
      completeUpload(uploadCtx(deps, auth), uploadId),
    );
    writeAudit(deps.db, { action: "upload.complete", userId: auth.user.id, target: (result as { path?: string }).path ?? uploadId, detail: { size: (result as { size?: number }).size } });
    // 插件钩子：上传完成（失败不影响上传结果）。
    void deps.pluginHost
      .emit("fs.afterUpload", {
        user: { id: auth.user.id, username: auth.user.username },
        path: (result as { path?: string }).path,
        size: (result as { size?: number }).size,
      })
      .catch(() => undefined);
    sendOk(ctx.res, result);
  });

  router.post("/api/upload/cancel", async (ctx) => {
    const auth = precondition(deps, ctx);
    const uploadId = stringField(bodyOf(ctx.body), "uploadId");
    await cancelUpload(uploadCtx(deps, auth), uploadId);
    sendOk(ctx.res, { canceled: true });
  });

  router.get("/api/upload/active", ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "upload");
    sendOk(res, { items: activeUploads(uploadCtx(deps, auth)) });
  });

  router.get("/api/upload/:id", ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "upload");
    const view = getUpload(uploadCtx(deps, auth), params.id);
    if (!view) throw new HttpError(404, "not_found", "上传不存在或已结束");
    sendOk(res, view);
  });
}
