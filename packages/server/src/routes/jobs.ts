import type { JobType } from "../jobs/types.js";
import { JOB_TYPES } from "../jobs/types.js";
import { countJobs, listUploadTasks } from "../jobs/store.js";
import type { AppDeps } from "../context.js";
import { writeAudit } from "../audit.js";
import { requireAuth, requireCsrf, requireSuper } from "../http/auth.js";
import { HttpError, sendOk } from "../http/respond.js";
import type { Router } from "../http/router.js";

function parseType(value: string | null): JobType | undefined {
  if (!value) return undefined;
  if (!(JOB_TYPES as readonly string[]).includes(value)) {
    throw new HttpError(400, "bad_request", `未知任务类型：${value}`);
  }
  return value as JobType;
}

interface JobQuery {
  type?: JobType;
  status?: "pending" | "running" | "done" | "failed" | "canceled";
  page: number;
  pageSize: number;
}

function parseQuery(url: URL): JobQuery {
  const type = parseType(url.searchParams.get("type"));
  const statusRaw = url.searchParams.get("status") ?? undefined;
  if (statusRaw && !["pending", "running", "done", "failed", "canceled"].includes(statusRaw)) {
    throw new HttpError(400, "bad_request", `未知任务状态：${statusRaw}`);
  }
  const pageRaw = Number(url.searchParams.get("page") ?? 1);
  const page = Number.isFinite(pageRaw) ? Math.max(1, Math.floor(pageRaw)) : 1;
  const pageSizeRaw = Number(
    url.searchParams.get("pageSize") ?? url.searchParams.get("limit") ?? 20,
  );
  const pageSize = Number.isFinite(pageSizeRaw)
    ? Math.min(Math.max(Math.floor(pageSizeRaw), 1), 200)
    : 20;
  return {
    type,
    status: statusRaw as JobQuery["status"],
    page,
    pageSize,
  };
}

function listPayload(deps: AppDeps, query: JobQuery) {
  const total = countJobs(deps.db, { type: query.type, status: query.status });
  const jobs = deps.jobs.list({
    type: query.type,
    status: query.status,
    limit: query.pageSize,
    offset: (query.page - 1) * query.pageSize,
  });
  return {
    jobs,
    uploads: listUploadTasks(deps.db),
    summary: deps.jobs.summary(),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/** 任务中心 API：一律超管可见；写操作带 CSRF。 */
export function registerJobRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/admin/jobs/summary", ({ req, res }) => {
    requireSuper(requireAuth(deps.db, req, deps.config.security.sessionIdleMs));
    sendOk(res, { summary: deps.jobs.summary() });
  });

  router.post("/api/admin/jobs/run", ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);

    const input = (body ?? {}) as { type?: unknown; title?: unknown };
    const type = parseType(typeof input.type === "string" ? input.type : null);
    if (!type || type === "upload" || type === "transcode") {
      throw new HttpError(400, "bad_request", "手动触发只支持备份、巡检、清理");
    }
    if (!deps.jobs.supports(type)) {
      throw new HttpError(400, "not_implemented", "该任务类型尚未接入处理器");
    }
    const job = deps.jobs.enqueue({
      type,
      title: typeof input.title === "string" ? input.title : undefined,
      payload: { trigger: "manual" },
      actorId: auth.user.id,
    });
    deps.log.info(`手动触发任务：${job.title}（${job.id}，操作者 ${auth.user.username}）`);
    sendOk(res, { job }, 202);
  });

  router.get("/api/admin/jobs", ({ req, res, url }) => {
    requireSuper(requireAuth(deps.db, req, deps.config.security.sessionIdleMs));
    sendOk(res, listPayload(deps, parseQuery(url)));
  });

  /** SSE：任务/上传/汇总实时推送；前端断线时回退轮询。 */
  router.get("/api/admin/jobs/events", ({ req, res, url }) => {
    requireSuper(requireAuth(deps.db, req, deps.config.security.sessionIdleMs));
    const query = parseQuery(url);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 3000\n\n");
    const send = (): void => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`event: jobs\ndata: ${JSON.stringify(listPayload(deps, query))}\n\n`);
      } catch {
        // 连接已关闭，等待 close 清理。
      }
    };
    send();
    const timer = setInterval(send, 1000);
    const stop = (): void => {
      clearInterval(timer);
      if (!res.writableEnded) res.end();
    };
    req.on("close", stop);
    res.on("close", () => clearInterval(timer));
  });

  router.delete("/api/admin/jobs", ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);
    const deleted = deps.jobs.deleteFinished();
    writeAudit(deps.db, {
      action: "job.delete",
      userId: auth.user.id,
      ip: req.socket.remoteAddress ?? null,
      detail: { deleted, batch: true },
    });
    deps.log.info(`批量清理已结束任务：${deleted} 条（操作者 ${auth.user.username}）`);
    sendOk(res, { deleted });
  });

  router.get("/api/admin/jobs/:id", ({ req, res, params }) => {
    requireSuper(requireAuth(deps.db, req, deps.config.security.sessionIdleMs));
    const job = deps.jobs.get(params.id ?? "");
    if (!job) throw new HttpError(404, "not_found", "任务不存在");
    sendOk(res, { job });
  });

  router.delete("/api/admin/jobs/:id", ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);
    const id = params.id ?? "";
    try {
      if (!deps.jobs.delete(id)) throw new HttpError(404, "not_found", "任务不存在");
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(409, "conflict", err instanceof Error ? err.message : "任务无法删除");
    }
    writeAudit(deps.db, {
      action: "job.delete",
      userId: auth.user.id,
      target: id,
      ip: req.socket.remoteAddress ?? null,
    });
    sendOk(res, { deleted: true, id });
  });

  router.post("/api/admin/jobs/:id/cancel", ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);
    const id = params.id ?? "";
    const cancelled = deps.jobs.cancel(id);
    if (!cancelled) throw new HttpError(409, "conflict", "任务已结束，无法取消");
    const job = deps.jobs.get(id);
    sendOk(res, { job });
  });

  router.post("/api/admin/jobs/:id/retry", ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);
    try {
      const job = deps.jobs.retry(params.id ?? "", auth.user.id);
      sendOk(res, { job }, 202);
    } catch (err) {
      throw new HttpError(409, "conflict", err instanceof Error ? err.message : "任务无法重试");
    }
  });
}
