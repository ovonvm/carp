import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { createJobQueue, type JobHandler } from "../src/jobs/queue.js";
import { countJobs, createJob, getJob, listJobs } from "../src/jobs/store.js";
import type { Logger } from "../src/logger.js";

const log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
} as unknown as Logger;

function makeQueue(handlers: Partial<Record<"backup" | "patrol" | "cleanup", JobHandler>>) {
  const db = openDatabase(":memory:");
  const queue = createJobQueue({ db, log, handlers, pollMs: 20, concurrency: 2 });
  return { db, queue };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("等待条件超时");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("任务队列", () => {
  it("执行处理器并写入结果与进度", async () => {
    const { db, queue } = makeQueue({
      backup: async (payload, ctx) => {
        ctx.progress(0.5);
        return { ok: true, payload };
      },
    });
    queue.start();
    const view = queue.enqueue({ type: "backup", title: "手动备份", payload: { scope: "data" } });
    await waitFor(() => queue.get(view.id)?.status === "done");

    const done = queue.get(view.id);
    expect(done?.result).toEqual({ ok: true, payload: { scope: "data" } });
    expect(done?.progress).toBe(1);
    expect(done?.finishedAt).not.toBeNull();
    await queue.stop();
    db.close();
  });

  it("处理器抛错时任务标为 failed 并保留错误信息", async () => {
    const { db, queue } = makeQueue({
      backup: () => {
        throw new Error("磁盘已满");
      },
    });
    queue.start();
    const view = queue.enqueue({ type: "backup", title: "会失败" });
    await waitFor(() => queue.get(view.id)?.status === "failed");
    expect(queue.get(view.id)?.error).toContain("磁盘已满");
    await queue.stop();
    db.close();
  });

  it("未启动时可取消 pending 任务，启动后不会再执行", async () => {
    let calls = 0;
    const { db, queue } = makeQueue({
      cleanup: () => {
        calls += 1;
        return null;
      },
    });
    const view = queue.enqueue({ type: "cleanup", title: "取消我" });
    expect(queue.get(view.id)?.status).toBe("pending");
    expect(queue.cancel(view.id)).toBe(true);
    expect(queue.get(view.id)?.status).toBe("canceled");

    queue.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls).toBe(0);
    await queue.stop();
    db.close();
  });

  it("运行中取消会把任务改成 canceled", async () => {
    const { db, queue } = makeQueue({
      backup: (_payload, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });
    queue.start();
    const view = queue.enqueue({ type: "backup", title: "长任务" });
    await waitFor(() => queue.get(view.id)?.status === "running");
    expect(queue.cancel(view.id)).toBe(true);
    await waitFor(() => queue.get(view.id)?.status === "canceled");
    await queue.stop();
    db.close();
  });

  it("启动时把遗留的 running 任务标成失败", async () => {
    const { db, queue } = makeQueue({});
    const row = createJob(db, { type: "cleanup", title: "上次没跑完" });
    db.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(row.id);

    queue.start();
    await waitFor(() => getJob(db, row.id)?.status === "failed");
    expect(getJob(db, row.id)?.error).toContain("服务重启导致任务中断");
    await queue.stop();
    db.close();
  });

  it("失败的任务可以重试为新任务", async () => {
    let attempt = 0;
    const { db, queue } = makeQueue({
      patrol: () => {
        attempt += 1;
        if (attempt === 1) throw new Error("第一次失败");
        return { users: 2 };
      },
    });
    queue.start();
    const first = queue.enqueue({ type: "patrol", title: "巡检" });
    await waitFor(() => queue.get(first.id)?.status === "failed");

    const second = queue.retry(first.id, null);
    expect(second.id).not.toBe(first.id);
    await waitFor(() => queue.get(second.id)?.status === "done");
    expect(queue.get(second.id)?.result).toEqual({ users: 2 });
    await queue.stop();
    db.close();
  });

  it("未注册处理器的类型不可手动触发，但可进入汇总", async () => {
    const { db, queue } = makeQueue({});
    expect(queue.supports("backup")).toBe(false);
    expect(() => queue.enqueue({ type: "backup", title: "x" })).toThrow("暂未接入处理器");

    const summary = queue.summary().find((item) => item.type === "backup");
    expect(summary?.lastSuccessAt).toBeNull();
    await queue.stop();
    db.close();
  });

  it("列表支持按类型过滤", async () => {
    const { db, queue } = makeQueue({
      backup: () => ({ ok: true }),
      cleanup: () => ({ ok: true }),
    });
    queue.start();
    const backup = queue.enqueue({ type: "backup", title: "备份" });
    const cleanup = queue.enqueue({ type: "cleanup", title: "清理" });
    await waitFor(
      () => queue.get(backup.id)?.status === "done" && queue.get(cleanup.id)?.status === "done",
    );

    const backups = queue.list({ type: "backup" });
    expect(backups).toHaveLength(1);
    expect(backups[0]?.id).toBe(backup.id);
    await queue.stop();
    db.close();
  });

  it("删除已结束任务并批量清理，拒绝运行中任务", async () => {
    const { db, queue } = makeQueue({
      backup: () => ({ ok: true }),
      cleanup: () => ({ ok: true }),
    });
    queue.start();
    const first = queue.enqueue({ type: "backup", title: "备份" });
    const second = queue.enqueue({ type: "cleanup", title: "清理" });
    await waitFor(() => queue.get(first.id)?.status === "done");
    await waitFor(() => queue.get(second.id)?.status === "done");

    expect(queue.delete(first.id)).toBe(true);
    expect(queue.get(first.id)).toBeNull();
    expect(queue.deleteFinished()).toBeGreaterThanOrEqual(1);
    expect(queue.list()).toHaveLength(0);

    const pending = createJob(db, { type: "backup", title: "运行中" });
    db.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(pending.id);
    expect(() => queue.delete(pending.id)).toThrow("尚未结束");
    await queue.stop();
    db.close();
  });

  it("countJobs 与 listJobs 支持 offset 分页", () => {
    const db = openDatabase(":memory:");
    for (let i = 0; i < 5; i += 1) {
      createJob(db, { type: "cleanup", title: `清理 ${i}` });
    }
    createJob(db, { type: "backup", title: "备份" });

    expect(countJobs(db, { type: "cleanup" })).toBe(5);
    expect(countJobs(db)).toBe(6);
    expect(listJobs(db, { type: "cleanup", limit: 2, offset: 2 })).toHaveLength(2);
    expect(listJobs(db, { type: "cleanup", limit: 2, offset: 10 })).toHaveLength(0);
    db.close();
  });
});
