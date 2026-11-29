import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../src/auth/users.js";
import { openDatabase } from "../src/db/index.js";
import { refreshIndexPath } from "../src/fs-index.js";
import { unpackZip, type FsCtx } from "../src/fs-ops.js";
import { HttpError } from "../src/http/respond.js";
import { listZipEntries, UNPACK_ZIP_LIMITS } from "../src/safe-zip.js";

let dir: string;
let db: DatabaseSync;
let userId: number;
let root: string;
let ctx: FsCtx;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "carp2-unpack-"));
  db = openDatabase(path.join(dir, "test.db"));
  userId = createUser(db, {
    username: "alice",
    passwordHash: "x",
    role: "standard",
    rootPath: "alice",
  });
  root = path.join(dir, "files", "alice");
  await mkdir(root, { recursive: true });
  ctx = { db, userId, userRoot: root, retentionDays: 3, quotaBytes: 1024 * 1024 };
  await refreshIndexPath(db, userId, root, "");
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

async function rejectsWith(fn: () => Promise<unknown>, code: string): Promise<HttpError> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(HttpError);
  expect((caught as HttpError).code).toBe(code);
  return caught as HttpError;
}

describe("unpackZip", () => {
  it("解压成功的 zip 到同名目录并刷新索引", async () => {
    await writeFile(path.join(root, "ball.zip"), craftZip([
      { name: "a.txt", data: "abc" },
      { name: "sub/b.txt", data: "de" },
    ]));
    await refreshIndexPath(db, userId, root, "");
    const result = await unpackZip(ctx, "ball.zip");
    expect(result.files).toBe(2);
    expect(result.bytes).toBe(5);
    expect(result.entry.kind).toBe("dir");
    expect(result.entry.path).toBe("ball");
    expect(await readFile(path.join(root, "ball", "a.txt"), "utf8")).toBe("abc");
    expect(await readFile(path.join(root, "ball", "sub", "b.txt"), "utf8")).toBe("de");
  });

  it("目标目录已存在时返回 409", async () => {
    await writeFile(path.join(root, "ball.zip"), craftZip([{ name: "a.txt", data: "abc" }]));
    await mkdir(path.join(root, "ball"));
    await rejectsWith(() => unpackZip(ctx, "ball.zip"), "name_exists");
  });

  it("解压后体积超过配额时返回 413 并清理目标", async () => {
    ctx = { ...ctx, quotaBytes: 2 };
    await writeFile(path.join(root, "ball.zip"), craftZip([{ name: "a.txt", data: "abc" }]));
    await rejectsWith(() => unpackZip(ctx, "ball.zip"), "quota_exceeded");
    expect(existsSync(path.join(root, "ball"))).toBe(false);
  });

  it("非 zip 文件返回 400", async () => {
    await writeFile(path.join(root, "note.txt"), "hello");
    await rejectsWith(() => unpackZip(ctx, "note.txt"), "bad_request");
  });

  it("包含 ../ 的 zip 被拒绝且不落盘", async () => {
    await writeFile(path.join(root, "evil.zip"), craftZip([{ name: "../evil.txt", data: "x" }]));
    await rejectsWith(() => unpackZip(ctx, "evil.zip"), "bad_request");
    expect(existsSync(path.join(root, "evil"))).toBe(false);
    expect(existsSync(path.join(dir, "files", "evil.txt"))).toBe(false);
  });

  it("损坏的 zip 返回 400", async () => {
    await writeFile(path.join(root, "broken.zip"), "not a zip");
    await rejectsWith(() => unpackZip(ctx, "broken.zip"), "bad_request");
  });
});

describe("listZipEntries", () => {
  it("列出文件名、大小与目录标记", async () => {
    const zipPath = path.join(root, "list.zip");
    await writeFile(zipPath, craftZip([
      { name: "a.txt", data: "abc" },
      { name: "sub/b.txt", data: "de" },
    ]));
    const entries = listZipEntries(zipPath, UNPACK_ZIP_LIMITS, "压缩包");
    expect(entries.map((entry) => (entry.isDir ? `${entry.name}/` : entry.name))).toEqual([
      "a.txt",
      "sub/b.txt",
    ]);
    expect(entries[0]?.size).toBe(3);
  });
});

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function craftZip(entries: Array<{ name: string; data: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data, "utf8");
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}
