import type { Config } from "../config.js";
import type { Logger } from "../logger.js";
import type { JobQueue } from "./queue.js";
import type { JobType } from "./types.js";

export interface JobSchedulerOptions {
  config: Config;
  queue: JobQueue;
  log: Logger;
  /** 注入时钟，测试用。 */
  now?: () => Date;
  /** 检查间隔，默认 30 秒。 */
  tickMs?: number;
}

export interface JobScheduler {
  start(): void;
  stop(): void;
  /** 立即按给定时间检查一次，返回本次入队的任务 id。 */
  tick(at?: Date): string[];
}

const pad = (value: number): string => String(value).padStart(2, "0");
const dayKey = (date: Date): string =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** 每日备份、每日巡检、每 6 小时清理；已有近期同类任务或本进程已触发则跳过。 */
export function createJobScheduler(options: JobSchedulerOptions): JobScheduler {
  const { queue, config, log } = options;
  const now = options.now ?? (() => new Date());
  const tickMs = options.tickMs ?? 30_000;
  let timer: NodeJS.Timeout | null = null;
  const fired = new Set<string>();

  /** 手动触发的任务不应阻止定时任务。 */
  const isManual = (payload: unknown): boolean =>
    typeof payload === "object" && payload !== null && (payload as { trigger?: unknown }).trigger === "manual";

  /** createdAt 是 UTC ISO，直接按毫秒差判断「近期」。 */
  const hasRecent = (type: JobType, hours: number): boolean => {
    const cutoff = Date.now() - hours * 60 * 60 * 1000;
    return queue.list({ type, limit: 10 }).some((job) => {
      if (job.status === "failed" || job.status === "canceled" || isManual(job.payload)) return false;
      const createdAt = Date.parse(job.createdAt);
      return Number.isFinite(createdAt) && createdAt >= cutoff;
    });
  };

  const trigger = (type: JobType, title: string, key: string): string | null => {
    if (!queue.supports(type)) return null;
    if (fired.has(key)) return null;
    fired.add(key);
    try {
      const job = queue.enqueue({ type, title, payload: { trigger: "schedule" }, actorId: null });
      log.info(`定时触发：${title}（${job.id}）`);
      return job.id;
    } catch (err) {
      log.warn(`定时触发 ${type} 失败：${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };

  return {
    start(): void {
      if (timer) return;
      timer = setInterval(() => void this.tick(), tickMs);
      timer.unref?.();
      void this.tick();
    },
    stop(): void {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    },
    tick(at: Date = now()): string[] {
      const ids: string[] = [];
      const hh = at.getHours();
      const mm = at.getMinutes();
      const day = dayKey(at);

      if (config.backup.enabled && hh === config.backup.hour && mm === 0) {
        if (!hasRecent("backup", 20)) {
          const id = trigger("backup", "每日备份", `${day}:backup`);
          if (id) ids.push(id);
        }
      }

      if (
        config.inspection.enabled &&
        hh === config.inspection.hour &&
        mm === config.inspection.minute
      ) {
        if (!hasRecent("patrol", 20)) {
          const id = trigger("patrol", "每日巡检", `${day}:patrol`);
          if (id) ids.push(id);
        }
      }

      if (mm === 0 && hh % 6 === 0) {
        if (!hasRecent("cleanup", 5)) {
          const id = trigger("cleanup", "定时清理", `${day}:${hh}:cleanup`);
          if (id) ids.push(id);
        }
      }

      return ids;
    },
  };
}
