import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { JobRow, JobStatus, JobType, JobView } from "./types.js";

const COLUMNS =
  "id, type, status, progress, payload, result, error, actor_id, title, created_at, started_at, finished_at, updated_at";

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function parseJson(text: string | null): unknown {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function toJobView(row: JobRow): JobView {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    progress: row.progress,
    title: row.title ?? "",
    actorId: row.actor_id,
    payload: parseJson(row.payload),
    result: parseJson(row.result),
    error: row.error,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    updatedAt: row.updated_at,
  };
}

export interface NewJobInput {
  type: JobType;
  title: string;
  payload?: unknown;
  actorId?: number | null;
}

export function createJob(db: DatabaseSync, input: NewJobInput): JobRow {
  const id = randomUUID();
  const payload = input.payload === undefined ? null : JSON.stringify(input.payload);
  db.prepare(
    `INSERT INTO jobs (${COLUMNS})
     VALUES (?, ?, 'pending', 0, ?, NULL, NULL, ?, ?, ${NOW}, NULL, NULL, ${NOW})`,
  ).run(id, input.type, payload, input.actorId ?? null, input.title);
  const row = getJob(db, id);
  if (!row) throw new Error("创建任务失败");
  return row;
}

export function getJob(db: DatabaseSync, id: string): JobRow | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM jobs WHERE id = ?`).get(id) as JobRow | undefined;
  return row ?? null;
}

export function deleteJobRow(db: DatabaseSync, id: string): boolean {
  const result = db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

/** 批量删除已结束任务（完成/失败/取消）。 */
export function deleteFinishedJobs(db: DatabaseSync): number {
  const result = db
    .prepare("DELETE FROM jobs WHERE status IN ('done', 'failed', 'canceled')")
    .run();
  return Number(result.changes);
}

export interface ListJobsOptions {
  type?: JobType;
  status?: JobStatus;
  limit?: number;
  offset?: number;
}

function listClause(options: ListJobsOptions): { where: string; params: (string | number)[] } {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (options.type) {
    clauses.push("type = ?");
    params.push(options.type);
  }
  if (options.status) {
    clauses.push("status = ?");
    params.push(options.status);
  }
  return { where: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

export function listJobs(db: DatabaseSync, options: ListJobsOptions = {}): JobRow[] {
  const { where, params } = listClause(options);
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const offset = Math.max(Math.floor(options.offset ?? 0), 0);
  return db
    .prepare(`SELECT ${COLUMNS} FROM jobs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as unknown as JobRow[];
}

/** 统计符合条件的任务总数，供分页使用。 */
export function countJobs(db: DatabaseSync, options: ListJobsOptions = {}): number {
  const { where, params } = listClause(options);
  const row = db
    .prepare(`SELECT COUNT(*) AS total FROM jobs ${where}`)
    .get(...params) as { total: number };
  return Number(row.total);
}

/** 抢占一条 pending 任务；做条件更新，避免并发重复执行。 */
export function claimNextPending(db: DatabaseSync): string | null {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const row = db
      .prepare("SELECT id FROM jobs WHERE status = 'pending' ORDER BY created_at ASC LIMIT 1")
      .get() as { id: string } | undefined;
    if (!row) return null;
    const claimed = claimJob(db, row.id);
    if (claimed) return row.id;
  }
  return null;
}

export function claimJob(db: DatabaseSync, id: string): boolean {
  const result = db
    .prepare(
      `UPDATE jobs SET status = 'running', started_at = COALESCE(started_at, ${NOW}), updated_at = ${NOW}
       WHERE id = ? AND status = 'pending'`,
    )
    .run(id);
  return result.changes > 0;
}

export function setJobProgress(db: DatabaseSync, id: string, progress: number): void {
  const clamped = Math.min(Math.max(progress, 0), 1);
  db.prepare(`UPDATE jobs SET progress = ?, updated_at = ${NOW} WHERE id = ?`).run(clamped, id);
}

export function finishJob(
  db: DatabaseSync,
  id: string,
  status: JobStatus,
  outcome: { result?: unknown; error?: string | null } = {},
): void {
  const result = outcome.result === undefined ? null : JSON.stringify(outcome.result);
  db.prepare(
    `UPDATE jobs
     SET status = ?, progress = ?, result = ?, error = ?, finished_at = ${NOW}, updated_at = ${NOW}
     WHERE id = ?`,
  ).run(status, status === "done" ? 1 : 0, result, outcome.error ?? null, id);
}

/** 取消 pending/running 任务；返回是否真的改了状态。 */
export function cancelJobRow(db: DatabaseSync, id: string): boolean {
  const result = db
    .prepare(
      `UPDATE jobs SET status = 'canceled', finished_at = COALESCE(finished_at, ${NOW}), updated_at = ${NOW}
       WHERE id = ? AND status IN ('pending', 'running')`,
    )
    .run(id);
  return result.changes > 0;
}

/** 启动时把上次残留的 running 标成 failed，返回处理数量。 */
export function reclaimRunningJobs(db: DatabaseSync): number {
  const result = db
    .prepare(
      `UPDATE jobs SET status = 'failed', error = '服务重启导致任务中断',
         finished_at = ${NOW}, updated_at = ${NOW}
       WHERE status = 'running'`,
    )
    .run();
  return Number(result.changes);
}

export interface JobSummaryItem {
  type: JobType;
  running: number;
  pending: number;
  failed: number;
  lastSuccessAt: string | null;
}

export function jobSummary(db: DatabaseSync): JobSummaryItem[] {
  const types: JobType[] = ["upload", "transcode", "convert", "backup", "patrol", "cleanup"];
  return types.map((type) => {
    const counts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running,
           SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM jobs WHERE type = ?`,
      )
      .get(type) as { running: number | null; pending: number | null; failed: number | null };
    const last = db
      .prepare(
        "SELECT finished_at FROM jobs WHERE type = ? AND status = 'done' ORDER BY finished_at DESC LIMIT 1",
      )
      .get(type) as { finished_at: string | null } | undefined;
    return {
      type,
      running: counts.running ?? 0,
      pending: counts.pending ?? 0,
      failed: counts.failed ?? 0,
      lastSuccessAt: last?.finished_at ?? null,
    };
  });
}

/** 上传会话作为只读任务行展示（不进 jobs 表，避免双写）。 */
export interface UploadTaskView {
  id: string;
  type: "upload";
  status: JobStatus;
  progress: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  readOnly: true;
}

export function listUploadTasks(db: DatabaseSync, limit = 50): UploadTaskView[] {
  const rows = db
    .prepare(
      `SELECT id, target_path, size, received, created_at, updated_at
       FROM upload_sessions ORDER BY updated_at DESC LIMIT ?`,
    )
    .all(limit) as unknown as {
    id: string;
    target_path: string;
    size: number;
    received: number;
    created_at: string;
    updated_at: string;
  }[];
  return rows.map((row) => {
    const done = row.size > 0 && row.received >= row.size;
    return {
      id: `upload-${row.id}`,
      type: "upload",
      status: done ? "done" : "running",
      progress: row.size > 0 ? Math.min(row.received / row.size, 1) : 0,
      title: row.target_path,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      readOnly: true,
    };
  });
}
