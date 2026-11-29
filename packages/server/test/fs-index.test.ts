import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../src/auth/users.js";
import { openDatabase } from "../src/db/index.js";
import {
  bootstrapIndexes,
  parentOf,
  rebuildUserIndex,
  removeIndexSubtree,
  searchIndex,
  usageOf,
  upsertIndexEntry,
} from "../src/fs-index.js";

let dir: string;
let db: DatabaseSync;
let userId: number;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "carp2-index-"));
  db = openDatabase(path.join(dir, "test.db"));
  const user = createUser(db, {
    username: "alice",
    passwordHash: "x",
    role: "standard",
    rootPath: "alice",
  });
  userId = user;
  const root = path.join(dir, "files", "alice");
  await mkdir(path.join(root, "sub"), { recursive: true });
  await mkdir(path.join(root, ".carp2-recycle"), { recursive: true });
  await writeFile(path.join(root, "a.txt"), "0123456789");
  await writeFile(path.join(root, "sub", "b.txt"), "01234");
  await writeFile(path.join(root, ".carp2-recycle", "old.txt"), "zzz");
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe("fs-index", () => {
  it("parentOf 处理根与多级路径", () => {
    expect(parentOf("a.txt")).toBe("");
    expect(parentOf("a/b.txt")).toBe("a");
    expect(parentOf("a/b/c.txt")).toBe("a/b");
  });

  it("重建索引统计文件与字节，忽略回收站目录", async () => {
    const result = await rebuildUserIndex(db, userId, path.join(dir, "files", "alice"));
    expect(result).toEqual({ files: 2, bytes: 15 });
    expect(usageOf(db, userId)).toEqual({ files: 2, bytes: 15 });

    const rows = db.prepare("SELECT path FROM fs_index WHERE user_id = ? ORDER BY path").all(userId);
    expect(rows).toEqual([{ path: "a.txt" }, { path: "sub" }, { path: "sub/b.txt" }]);
  });

  it("按文件名搜索，支持父目录过滤与通配符转义", async () => {
    await rebuildUserIndex(db, userId, path.join(dir, "files", "alice"));
    expect(searchIndex(db, userId, "b.txt").map((hit) => hit.path)).toEqual(["sub/b.txt"]);
    expect(searchIndex(db, userId, "TXT").map((hit) => hit.path)).toEqual(["a.txt", "sub/b.txt"]);
    expect(searchIndex(db, userId, "b.txt", { parent: "sub" })).toHaveLength(1);
    expect(searchIndex(db, userId, "b.txt", { parent: "" })).toHaveLength(0);
    expect(searchIndex(db, userId, "%")).toHaveLength(0);
  });

  it("增量写入与子树删除", () => {
    upsertIndexEntry(db, userId, {
      path: "a.txt",
      parent: "",
      name: "a.txt",
      isDir: false,
      size: 10,
      mtimeMs: 1,
    });
    removeIndexSubtree(db, userId, "sub");
    const rows = db.prepare("SELECT path FROM fs_index WHERE user_id = ?").all(userId);
    expect(rows).toEqual([{ path: "a.txt" }]);
  });

  it("重建索引可重复执行且不重复计数", async () => {
    await rebuildUserIndex(db, userId, path.join(dir, "files", "alice"));
    const rows = db.prepare("SELECT COUNT(*) AS count FROM fs_index").get() as { count: number };
    expect(rows.count).toBe(3);
    await bootstrapIndexes(db, path.join(dir, "files"));
    expect(usageOf(db, userId)).toEqual({ files: 2, bytes: 15 });
  });
});
