import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "../logger.js";
import {
  cancelJobRow,
  claimNextPending,
  deleteFinishedJobs,
  deleteJobRow,
  createJob,
  finishJob,
  getJob,
  jobSummary,
  listJobs,
  reclaimRunningJobs,
  setJobProgress,
  toJobView,
  type JobSummaryItem,
  type ListJobsOptions,
} from "./store.js";
import { jobTypeLabel, type JobType, type JobView } from "./types.js";

/** 处理器拿到的上下文：取消信号、进度上报、日志。 */
export interface JobContext {
  signal: AbortSignal;
  log: Logger;
  /** 0–1，库内节流写（500ms / 1%）。 */
  progress(value: number): void;
}

export type JobHandler = (payload: unknown, ctx: JobContext) => Promise<unknown> | unknown;

export interface JobQueueOptions {
  db: DatabaseSync;
  log: Logger;
  handlers: Partial<Record<JobType, JobHandler>>;
  /** 同时执行的任务数，默认 2。 */
  concurrency?: number;
  /** 轮询间隔（毫秒），默认 1000。 */
  pollMs?: number;
}

export interface EnqueueInput {
  type: JobType;
  title?: string;
  payload?: unknown;
  actorId?: number | null;
}

export interface JobQueue {
  start(): void;
  stop(): Promise<void>;
  /** 该类型是否有处理器（没有的只能展示，不能手动触发）。 */
  supports(type: JobType): boolean;
  enqueue(input: EnqueueInput): JobView;
  retry(id: string, actorId: number | null): JobView;
  cancel(id: string): boolean;
  delete(id: string): boolean;
  deleteFinished(): number;
  get(id: string): JobView | null;
  list(options?: ListJobsOptions): JobView[];
  summary(): JobSummaryItem[];
  runningCount(): number;
}

interface RunningJob {
  controller: AbortController;
  promise: Promise<void>;
}

export function createJobQueue(options: JobQueueOptions): JobQueue {
  const { db } = options;
  const log = options.log;
  const concurrency = Math.max(1, options.concurrency ?? 2);
  const pollMs = Math.max(100, options.pollMs ?? 1000);
  const handlers = options.handlers;

  const running = new Map<string, RunningJob>();
  let timer: NodeJS.Timeout | null = null;
  let stopping = false;
  let started = false;

  const defaultTitle = (type: JobType): string => {
    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, "0");
    return `${jobTypeLabel(type)} ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  };

  const scheduleTick = (): void => {
    if (!started || stopping) return;
    queueMicrotask(() => void tick());
  };

  const tick = async (): Promise<void> => {
    if (!started || stopping) return;
    while (running.size < concurrency) {
      const id = claimNextPending(db);
      if (!id) break;
      void runJob(id);
    }
  };

  const runJob = async (id: string): Promise<void> => {
    const row = getJob(db, id);
    if (!row) return;
    const handler = handlers[row.type];
    if (!handler) {
      finishJob(db, id, "failed", { error: `未注册「${jobTypeLabel(row.type)}」任务的处理器` });
      scheduleTick();
      return;
    }

    const controller = new AbortController();
    let lastWritten = 0;
    let lastValue = -1;
    const progress = (value: number): void => {
      const now = Date.now();
      if (now - lastWritten < 500 && value - lastValue < 0.01) return;
      lastWritten = now;
      lastValue = value;
      setJobProgress(db, id, value);
    };

    const promise = (async () => {
      try {
        const payload = row.payload == null ? null : (JSON.parse(row.payload) as unknown);
        const result = await handler(payload, { signal: controller.signal, log, progress });
        if (controller.signal.aborted) {
          finishJob(db, id, "canceled");
        } else {
          finishJob(db, id, "done", { result: result ?? null });
        }
      } catch (err) {
        if (controller.signal.aborted) {
          finishJob(db, id, "canceled");
        } else {
          const message = err instanceof Error ? err.message : String(err);
          finishJob(db, id, "failed", { error: message });
          log.warn(`任务 ${id}（${row.type}）失败：${message}`);
        }
      } finally {
        running.delete(id);
        scheduleTick();
      }
    })();

    running.set(id, { controller, promise });
  };

  return {
    start(): void {
      if (started || stopping) return;
      started = true;
      const reclaimed = reclaimRunningJobs(db);
      if (reclaimed > 0) log.warn(`有 ${reclaimed} 个任务因上次退出而中断，已标记为失败`);
      timer = setInterval(() => void tick(), pollMs);
      timer.unref?.();
      void tick();
    },

    async stop(): Promise<void> {
      if (stopping) return;
      stopping = true;
      if (timer) clearInterval(timer);
      timer = null;
      const pending = [...running.values()].map((item) => item.promise);
      if (pending.length === 0) return;
      const timeout = new Promise<void>((resolve) => setTimeout(resolve, 5000));
      await Promise.race([Promise.allSettled(pending).then(() => undefined), timeout]);
      for (const [id, item] of running) {
        item.controller.abort();
        finishJob(db, id, "canceled");
      }
      running.clear();
    },

    supports(type: JobType): boolean {
      return Boolean(handlers[type]);
    },

    enqueue(input: EnqueueInput): JobView {
      if (!handlers[input.type]) {
        throw new Error(`任务类型「${jobTypeLabel(input.type)}」暂未接入处理器`);
      }
      const row = createJob(db, {
        type: input.type,
        title: input.title?.trim() || defaultTitle(input.type),
        payload: input.payload,
        actorId: input.actorId ?? null,
      });
      scheduleTick();
      return toJobView(row);
    },

    retry(id: string, actorId: number | null): JobView {
      const row = getJob(db, id);
      if (!row) throw new Error("任务不存在");
      if (row.status !== "failed" && row.status !== "canceled") {
        throw new Error("只有失败或已取消的任务可以重试");
      }
      const payload = row.payload == null ? undefined : (JSON.parse(row.payload) as unknown);
      return this.enqueue({
        type: row.type,
        title: row.title ?? undefined,
        payload,
        actorId,
      });
    },

    cancel(id: string): boolean {
      const changed = cancelJobRow(db, id);
      const runningJob = running.get(id);
      if (runningJob) runningJob.controller.abort();
      return changed;
    },

    get(id: string): JobView | null {
      const row = getJob(db, id);
      return row ? toJobView(row) : null;
    },

    list(listOptions: ListJobsOptions = {}): JobView[] {
      return listJobs(db, listOptions).map(toJobView);
    },

    delete(id: string): boolean {
      const row = getJob(db, id);
      if (!row) return false;
      if (row.status === "pending" || row.status === "running") {
        throw new Error("任务尚未结束，无法删除");
      }
      return deleteJobRow(db, id);
    },

    deleteFinished(): number {
      return deleteFinishedJobs(db);
    },

    summary(): JobSummaryItem[] {
      return jobSummary(db);
    },

    runningCount(): number {
      return running.size;
    },
  };
}
