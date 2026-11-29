import type { AppDeps } from "../context.js";
import {
  copyPaths,
  deletePaths,
  listTrash,
  mkdirAt,
  movePaths,
  purgeTrash,
  renameAt,
  restoreTrash,
  type FsCtx,
} from "../fs-ops.js";
import {
  requireAuth,
  requireCsrf,
  requirePermission,
  type AuthContext,
} from "../http/auth.js";
import { pageSlice, readPage } from "../http/pagination.js";
import { HttpError, sendOk } from "../http/respond.js";
import { writeAudit } from "../audit.js";
import type { RequestContext, Router } from "../http/router.js";
import { withUserLock } from "../locks.js";
import { userFileRoot } from "./fs.js";

function ctxFor(deps: AppDeps, auth: AuthContext): FsCtx {
  return {
    db: deps.db,
    userId: auth.user.id,
    userRoot: userFileRoot(deps, auth.user.root_path),
    retentionDays: deps.config.storage.trashRetentionDays,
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

function pathList(body: Record<string, unknown>): string[] {
  const value = body.paths;
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === "string")) {
    throw new HttpError(400, "bad_request", "paths 必须是非空字符串数组");
  }
  return value as string[];
}

function idList(body: Record<string, unknown>, allowEmpty = false): number[] {
  const value = body.ids;
  if (
    !Array.isArray(value) ||
    (!allowEmpty && value.length === 0) ||
    !value.every((v) => typeof v === "number" && Number.isInteger(v) && v > 0)
  ) {
    throw new HttpError(400, "bad_request", "ids 必须是正整数数组");
  }
  return value as number[];
}

/** 写操作统一入口：鉴权 → CSRF → 权限 → 串行执行。 */
function writeRoute(
  deps: AppDeps,
  ctx: RequestContext,
  permission: Parameters<typeof requirePermission>[1],
  action: (fsCtx: FsCtx, auth: AuthContext) => Promise<void>,
): Promise<void> {
  return (async () => {
    const { req } = ctx;
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requirePermission(auth, permission);
    ctx.res.setHeader("Deprecation", "true");
    ctx.res.setHeader("Link", '</api/files/actions>; rel="successor-version"');
    await withUserLock(auth.user.id, () => action(ctxFor(deps, auth), auth));
    const op = ctx.pathname.split("/").filter(Boolean).pop() ?? "op";
    writeAudit(deps.db, { action: `fs.${op}`, userId: auth.user.id, target: ctx.pathname });
    const hook = `fs.after${op.slice(0, 1).toUpperCase()}${op.slice(1)}`;
    void deps.pluginHost.emit(hook, { userId: auth.user.id, target: ctx.pathname, body: ctx.body ?? null });
  })();
}

export function registerFsOpsRoutes(router: Router, deps: AppDeps): void {
  router.post("/api/fs/mkdir", (ctx) =>
    writeRoute(deps, ctx, "create", async (fsCtx, auth) => {
      const body = bodyOf(ctx.body);
      const entry = await mkdirAt(
        fsCtx,
        optionalStringField(body, "path"),
        stringField(body, "name"),
      );
      sendOk(ctx.res, { entry, permissions: [...auth.permissions] }, 201);
    }),
  );

  router.post("/api/fs/rename", (ctx) =>
    writeRoute(deps, ctx, "rename", async (fsCtx, auth) => {
      const body = bodyOf(ctx.body);
      const entry = await renameAt(fsCtx, stringField(body, "path"), stringField(body, "name"));
      sendOk(ctx.res, { entry, permissions: [...auth.permissions] });
    }),
  );

  router.post("/api/fs/move", (ctx) =>
    writeRoute(deps, ctx, "move", async (fsCtx) => {
      const body = bodyOf(ctx.body);
      const count = await movePaths(fsCtx, pathList(body), stringField(body, "target"));
      sendOk(ctx.res, { count });
    }),
  );

  router.post("/api/fs/copy", (ctx) =>
    writeRoute(deps, ctx, "create", async (fsCtx) => {
      const body = bodyOf(ctx.body);
      const count = await copyPaths(fsCtx, pathList(body), stringField(body, "target"));
      sendOk(ctx.res, { count });
    }),
  );

  router.post("/api/fs/delete", (ctx) =>
    writeRoute(deps, ctx, "delete", async (fsCtx) => {
      const count = await deletePaths(fsCtx, pathList(bodyOf(ctx.body)));
      sendOk(ctx.res, { count });
    }),
  );

  router.get("/api/trash", ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requirePermission(auth, "recycle");
    const page = pageSlice(listTrash(ctxFor(deps, auth)), readPage(url));
    sendOk(res, { items: page.items, total: page.total, page: page.page, pageSize: page.pageSize, retentionDays: deps.config.storage.trashRetentionDays });
  });

  router.post("/api/trash/restore", (ctx) =>
    writeRoute(deps, ctx, "recycle", async (fsCtx) => {
      const count = await restoreTrash(fsCtx, idList(bodyOf(ctx.body)));
      sendOk(ctx.res, { count });
    }),
  );

  router.post("/api/trash/purge", (ctx) =>
    writeRoute(deps, ctx, "recycle", async (fsCtx) => {
      const count = await purgeTrash(fsCtx, idList(bodyOf(ctx.body)));
      sendOk(ctx.res, { count });
    }),
  );

  // 清空回收站是独立的高风险动作，必须显式调用；不接受「空 ids」的隐式全量删除。
  router.post("/api/trash/clear", (ctx) =>
    writeRoute(deps, ctx, "recycle", async (fsCtx) => {
      const count = await purgeTrash(fsCtx, []);
      sendOk(ctx.res, { count });
    }),
  );
}
