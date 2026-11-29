import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { closeSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../src/auth/users.js";
import { openDatabase } from "../src/db/index.js";
import { HttpError } from "../src/http/respond.js";
import {
  activeUploads,
  cancelUpload,
  cleanupStaleUploads,
  completeUpload,
  initUpload,
  writeChunk,
  type UploadCtx,
} from "../src/uploads.js";

let dir: string;
let db: DatabaseSync;
let userId: number;
let root: string;
let tmpDir: string;
let ctx: UploadCtx;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "carp2-upload-"));
  db = openDatabase(path.join(dir, "test.db"));
  userId = createUser(db, {
    username: "alice",
    passwordHash: "x",
    role: "standard",
    rootPath: "alice",
  });
  root = path.join(dir, "files", "alice");
  tmpDir = path.join(dir, "tmp");
  await mkdir(root, { recursive: true });
  await mkdir(tmpDir, { recursive: true });
  ctx = {
    db,
    userId,
    userRoot: root,
    tmpDir,
    maxUploadSize: 10 * 1024 * 1024,
    quotaPerUser: 10 * 1024 * 1024,
    chunkSize: 4,
  };
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

async function rejectsWith(fn: () => Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(HttpError);
  expect((caught as HttpError).code).toBe(code);
}

function streamOf(content: string): Readable {
  return Readable.from([Buffer.from(content)]);
}

describe("uploads", () => {
  it("初始化按分片拆分，并拒绝黑名单与超限", async () => {
    const session = await initUpload(ctx, "", "a.txt", 10, false);
    expect(session.chunks).toBe(3);
    expect(session.chunkSize).toBe(4);
    await rejectsWith(() => initUpload(ctx, "", "evil.exe", 10, false), "extension_blocked");
    await rejectsWith(() => initUpload(ctx, "", "big.bin", 20 * 1024 * 1024, false), "payload_too_large");
  });

  it("分片乱序上传、续传进度与服务端校验", async () => {
    const session = await initUpload(ctx, "", "a.txt", 10, false);
    await writeChunk(ctx, session.id, 2, streamOf("89"));
    expect(activeUploads(ctx)[0]?.received).toBe(2);
    await rejectsWith(() => completeUpload(ctx, session.id, false), "upload_incomplete");
    await writeChunk(ctx, session.id, 0, streamOf("0123"));
    await writeChunk(ctx, session.id, 1, streamOf("4567"));
    const result = await completeUpload(ctx, session.id, false);
    expect(result).toEqual({ path: "a.txt", size: 10 });
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("0123456789");
    expect(activeUploads(ctx)).toHaveLength(0);
  });

  it("重名文件需要明确覆盖，覆盖后内容替换", async () => {
    await writeFile(path.join(root, "a.txt"), "old");
    await rejectsWith(() => initUpload(ctx, "", "a.txt", 3, false), "name_exists");
    const session = await initUpload(ctx, "", "a.txt", 3, true);
    await writeChunk(ctx, session.id, 0, streamOf("new"));
    await completeUpload(ctx, session.id, true);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("new");
  });

  it("keep-both 保留旧文件并生成新名字", async () => {
    await writeFile(path.join(root, "a.txt"), "old");
    const session = await initUpload(ctx, "", "a.txt", 3, "keep-both");
    await writeChunk(ctx, session.id, 0, streamOf("new"));
    const result = await completeUpload(ctx, session.id);
    expect(result.path).toBe("a (1).txt");
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("old");
    expect(await readFile(path.join(root, "a (1).txt"), "utf8")).toBe("new");
  });

  it("complete 幂等重试返回同一路径", async () => {
    const session = await initUpload(ctx, "", "a.txt", 3, false);
    await writeChunk(ctx, session.id, 0, streamOf("new"));
    const first = await completeUpload(ctx, session.id);
    const second = await completeUpload(ctx, session.id);
    expect(second).toEqual(first);
    expect(await readFile(path.join(root, "a.txt"), "utf8")).toBe("new");
  });

  it("超出配额直接拒绝", async () => {
    ctx = { ...ctx, quotaPerUser: 8 };
    await rejectsWith(() => initUpload(ctx, "", "a.txt", 9, false), "quota_exceeded");
  });

  it("complete 时复核配额，超限不落盘", async () => {
    const session = await initUpload(ctx, "", "quota.bin", 4, false);
    await writeChunk(ctx, session.id, 0, streamOf("abcd"));
    ctx.quotaPerUser = 0;
    await rejectsWith(() => completeUpload(ctx, session.id, false), "quota_exceeded");
    await expect(stat(path.join(root, "quota.bin"))).rejects.toThrow();
  });

  it("覆盖目标是目录时报 409", async () => {
    await mkdir(path.join(root, "dir.txt"));
    const session = await initUpload(ctx, "", "dir.txt", 4, true);
    await writeChunk(ctx, session.id, 0, streamOf("abcd"));
    await rejectsWith(() => completeUpload(ctx, session.id, true), "name_exists");
  });

  it("取消上传会清理分片目录", async () => {
    const session = await initUpload(ctx, "", "a.txt", 10, false);
    await writeChunk(ctx, session.id, 0, streamOf("0123"));
    await cancelUpload(ctx, session.id);
    expect(activeUploads(ctx)).toHaveLength(0);
    await expect(stat(path.join(tmpDir, session.id))).rejects.toThrow();
  });

  it("重复取消上传保持幂等", async () => {
    const session = await initUpload(ctx, "", "a.txt", 10, false);
    await cancelUpload(ctx, session.id);
    await expect(cancelUpload(ctx, session.id)).resolves.toBeUndefined();
    await expect(cancelUpload(ctx, "missing-upload")).resolves.toBeUndefined();
  });

  it("取消时临时文件被占用也不返回错误", async () => {
    const session = await initUpload(ctx, "", "a.txt", 10, false);
    await writeChunk(ctx, session.id, 0, streamOf("0123"));
    const handle = openSync(path.join(tmpDir, session.id, "0.part"), "r+");
    try {
      await expect(cancelUpload(ctx, session.id)).resolves.toBeUndefined();
    } finally {
      closeSync(handle);
      await rm(path.join(tmpDir, session.id), { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it("启动清理超时未完成的上传", async () => {
    const session = await initUpload(ctx, "", "a.txt", 10, false);
    db.prepare("UPDATE upload_sessions SET updated_at = ? WHERE id = ?").run(
      "2000-01-01T00:00:00.000Z",
      session.id,
    );
    const count = await cleanupStaleUploads(db, tmpDir);
    expect(count).toBe(1);
    await expect(stat(path.join(tmpDir, session.id))).rejects.toThrow();
  });

  it("未完成上传会占用预留配额", async () => {
    ctx.quotaPerUser = 6;
    ctx.maxUploadSize = 10;
    const first = await initUpload(ctx, "", "a.bin", 4, false);
    expect(first.id).toBeTruthy();
    await rejectsWith(() => initUpload(ctx, "", "b.bin", 4, false), "quota_exceeded");
    await cancelUpload(ctx, first.id);
    const third = await initUpload(ctx, "", "c.bin", 4, false);
    expect(third.id).toBeTruthy();
  });
});
