import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { createUser } from "../src/auth/users.js";
import { createPatrolHandler } from "../src/jobs/handlers/patrol.js";
import { createCleanupHandler } from "../src/jobs/handlers/cleanup.js";
import type { Logger } from "../src/logger.js";

const log = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return log;
  },
} as unknown as Logger;

const context = {
  signal: new AbortController().signal,
  log,
  progress() {},
};

let root = "";

async function setup() {
  const base = path.join(process.cwd(), ".carp2-dev");
  await mkdir(base, { recursive: true });
  root = await mkdtemp(path.join(base, "handler-test-"));
  const dataDir = path.join(root, "data");
  const fileRoot = path.join(root, "file");
  const tmpDir = path.join(root, "tmp");
  await mkdir(dataDir, { recursive: true });
  await mkdir(fileRoot, { recursive: true });
  await mkdir(tmpDir, { recursive: true });
  const db = openDatabase(path.join(dataDir, "carp2.db"));
  return { db, dataDir, fileRoot, tmpDir };
}

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("巡检处理器", () => {
  it("重建用户索引并把外部新增文件纳入统计", async () => {
    const ctx = await setup();
    try {
      const userId = createUser(ctx.db, {
        username: "alice",
        passwordHash: "hash",
        role: "standard",
        rootPath: "alice",
      });
      const aliceRoot = path.join(ctx.fileRoot, "alice");
      await mkdir(path.join(aliceRoot, "docs"), { recursive: true });
      await writeFile(path.join(aliceRoot, "a.txt"), "abc");
      await writeFile(path.join(aliceRoot, "docs", "b.txt"), "de");

      const handler = createPatrolHandler({ db: ctx.db, fileRoot: ctx.fileRoot, log });
      const first = (await handler(null, context)) as {
        users: number;
        files: number;
        bytes: number;
      };
      expect(first.users).toBe(1);
      expect(first.files).toBe(2);
      expect(first.bytes).toBe(5);

      await writeFile(path.join(aliceRoot, "c.txt"), "fghi");
      const second = (await handler(null, context)) as { files: number };
      expect(second.files).toBe(3);

      const usage = ctx.db
        .prepare("SELECT bytes, files FROM user_usage WHERE user_id = ?")
        .get(userId) as { bytes: number; files: number };
      expect(usage.files).toBe(3);
      expect(usage.bytes).toBe(9);
    } finally {
      ctx.db.close();
    }
  });
});

describe("清理处理器", () => {
  it("回收站过期与上传临时目录都会被清理", async () => {
    const ctx = await setup();
    try {
      const userId = createUser(ctx.db, {
        username: "bob",
        passwordHash: "hash",
        role: "standard",
        rootPath: "bob",
      });
      const bobRoot = path.join(ctx.fileRoot, "bob");
      const recycle = path.join(bobRoot, ".carp2-recycle");
      await mkdir(recycle, { recursive: true });
      await writeFile(path.join(recycle, "old.txt"), "old");
      ctx.db
        .prepare(
          "INSERT INTO trash (user_id, origin_path, recycled_name, size, is_dir, deleted_at) VALUES (?, ?, ?, ?, 0, ?)",
        )
        .run(userId, "old.txt", "old.txt", 3, "2020-01-01T00:00:00.000Z");

      const tmpId = "tmp-upload-1";
      await mkdir(path.join(ctx.tmpDir, tmpId), { recursive: true });
      await writeFile(path.join(ctx.tmpDir, tmpId, "0.part"), "x");
      ctx.db
        .prepare(
          "INSERT INTO upload_sessions (id, user_id, target_path, size, chunk_size, received, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(tmpId, userId, "big.bin", 10, 5, 1, "2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z");

      const handler = createCleanupHandler({
        db: ctx.db,
        fileRoot: ctx.fileRoot,
        tmpDir: ctx.tmpDir,
        trashRetentionDays: 3,
        log,
      });
      const result = (await handler(null, context)) as {
        trashRemoved: number;
        tmpRemoved: number;
      };
      expect(result.trashRemoved).toBe(1);
      expect(result.tmpRemoved).toBe(1);
    } finally {
      ctx.db.close();
    }
  });
});
