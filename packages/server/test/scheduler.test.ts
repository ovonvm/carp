import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { createJobScheduler } from "../src/jobs/scheduler.js";
import type { JobQueue } from "../src/jobs/queue.js";
import type { JobType, JobView } from "../src/jobs/types.js";
import type { Logger } from "../src/logger.js";

const log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
} as unknown as Logger;

function stubQueue(existing: JobView[] = []) {
  const created: { type: JobType; title?: string }[] = [];
  const queue = {
    supports: () => true,
    list: () => existing,
    enqueue: (input: { type: JobType; title?: string }) => {
      created.push(input);
      return {
        id: `job-${created.length}`,
        type: input.type,
        status: "pending",
        progress: 0,
        title: input.title ?? "",
        actorId: null,
        payload: null,
        result: null,
        error: null,
        createdAt: new Date().toISOString(),
        startedAt: null,
        finishedAt: null,
        updatedAt: null,
      } satisfies JobView;
    },
  } as unknown as JobQueue;
  return { queue, created };
}

function at(iso: string): Date {
  return new Date(iso);
}

describe("任务调度器", () => {
  it("03:00 触发备份，同一分钟不重复", () => {
    const { queue, created } = stubQueue();
    const scheduler = createJobScheduler({ config: defaultConfig(), queue, log });
    expect(scheduler.tick(at("2026-11-24T03:00:10"))).toHaveLength(1);
    expect(created.map((item) => item.type)).toEqual(["backup"]);
    expect(scheduler.tick(at("2026-11-24T03:00:40"))).toHaveLength(0);
  });

  it("03:30 触发巡检，06:00 触发清理", () => {
    const { queue, created } = stubQueue();
    const scheduler = createJobScheduler({ config: defaultConfig(), queue, log });
    expect(scheduler.tick(at("2026-11-24T03:30:05"))).toHaveLength(1);
    expect(scheduler.tick(at("2026-11-24T06:00:00"))).toHaveLength(1);
    expect(created.map((item) => item.type)).toEqual(["patrol", "cleanup"]);
  });

  it("近期已有成功任务时不重复触发", () => {
    const existing: JobView = {
      id: "old",
      type: "backup",
      status: "done",
      progress: 1,
      title: "每日备份",
      actorId: null,
      payload: null,
      result: null,
      error: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: new Date().toISOString(),
      updatedAt: null,
    };
    const { queue, created } = stubQueue([existing]);
    const scheduler = createJobScheduler({ config: defaultConfig(), queue, log });
    expect(scheduler.tick(at("2026-11-24T03:00:10"))).toHaveLength(0);
    expect(created).toHaveLength(0);
  });

  it("手动触发的近期任务不会抑制定时任务", () => {
    const existing: JobView = {
      id: "manual",
      type: "backup",
      status: "done",
      progress: 1,
      title: "手动备份",
      actorId: 1,
      payload: { trigger: "manual" },
      result: null,
      error: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: new Date().toISOString(),
      updatedAt: null,
    };
    const { queue, created } = stubQueue([existing]);
    const scheduler = createJobScheduler({ config: defaultConfig(), queue, log });
    expect(scheduler.tick(at("2026-11-24T03:00:10"))).toHaveLength(1);
    expect(created.map((item) => item.type)).toEqual(["backup"]);
  });

  it("关闭开关后不触发", () => {
    const config = defaultConfig();
    config.backup.enabled = false;
    config.inspection.enabled = false;
    const { queue, created } = stubQueue();
    const scheduler = createJobScheduler({ config, queue, log });
    expect(scheduler.tick(at("2026-11-24T03:30:05"))).toHaveLength(0);
    expect(created).toHaveLength(0);
  });
});
