import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../src/auth/users.js";
import { openDatabase } from "../src/db/index.js";
import {
  copyPaths,
  deletePaths,
  listTrash,
  mkdirAt,
  movePaths,
  purgeTrash,
  renameAt,
  restoreTrash,
  type FsCtx,
} from "../src/fs-ops.js";
import { refreshIndexPath } from "../src/fs-index.js";
import { HttpError } from "../src/http/respond.js";

let dir: string;
let db: DatabaseSync;
let userId: number;
let root: string;
let ctx: FsCtx;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "carp2-ops-"));
  db = openDatabase(path.join(dir, "test.db"));
  userId = createUser(db, {
    username: "alice",
    passwordHash: "x",
    role: "standard",
    rootPath: "alice",
  });
  root = path.join(dir, "files", "alice");
  await mkdir(path.join(root, "sub"), { recursive: true });
  await writeFile(path.join(root, "a.txt"), "0123456789");
  await writeFile(path.join(root, "sub", "b.txt"), "01234");
  ctx = { db, userId, userRoot: root, retentionDays: 3 };
  await refreshIndexPath(db, userId, root, "");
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

describe("fs-ops", () => {
  it("新建文件夹并写入索引，重名与非法名被拒绝", async () => {
    const entry = await mkdirAt(ctx, "", "docs");
    expect(entry).toMatchObject({ name: "docs", kind: "dir", path: "docs" });
    await rejectsWith(() => mkdirAt(ctx, "", "docs"), "name_exists");
    await rejectsWith(() => mkdirAt(ctx, "", "a/b"), "invalid_name");
    await rejectsWith(() => mkdirAt(ctx, "nope", "x"), "not_found");
  });

  it("重命名文件后索引跟着走，目标重名被拒绝", async () => {
    const entry = await renameAt(ctx, "a.txt", "b.txt");
    expect(entry.path).toBe("b.txt");
    const rows = db.prepare("SELECT path FROM fs_index WHERE user_id = ? ORDER BY path").all(userId);
    expect(rows.map((row) => row.path)).toContain("b.txt");
    expect(rows.map((row) => row.path)).not.toContain("a.txt");
    await rejectsWith(() => renameAt(ctx, "b.txt", "sub"), "name_exists");
    await rejectsWith(() => renameAt(ctx, "", "x"), "bad_request");
  });

  it("移动文件到子目录，禁止移动到自身子树", async () => {
    const count = await movePaths(ctx, ["a.txt"], "sub");
    expect(count).toBe(1);
    const listing = await readdir(path.join(root, "sub"));
    expect(listing).toContain("a.txt");
    await rejectsWith(() => movePaths(ctx, ["sub"], "sub/b.txt"), "bad_request");
  });

  it("复制文件与目录，目标同名冲突", async () => {
    const count = await copyPaths(ctx, ["a.txt"], "sub");
    expect(count).toBe(1);
    expect(await readdir(path.join(root, "sub"))).toContain("a.txt");
    await rejectsWith(() => copyPaths(ctx, ["a.txt"], "sub"), "name_exists");
  });

  it("删除进回收站，索引与用量同步，可还原", async () => {
    await deletePaths(ctx, ["a.txt"]);
    const items = listTrash(ctx);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ originPath: "a.txt", size: 10, isDir: false });
    expect(await readdir(path.join(root, ".carp2-recycle"))).toHaveLength(1);

    await restoreTrash(ctx, [items[0]!.id]);
    expect(await readdir(root)).toContain("a.txt");
    expect(listTrash(ctx)).toHaveLength(0);
  });

  it("还原遇到同名文件时明确拒绝", async () => {
    await deletePaths(ctx, ["a.txt"]);
    await writeFile(path.join(root, "a.txt"), "new");
    const items = listTrash(ctx);
    await rejectsWith(() => restoreTrash(ctx, [items[0]!.id]), "name_exists");
  });

  it("彻底删除回收站条目", async () => {
    await deletePaths(ctx, ["a.txt"]);
    const items = listTrash(ctx);
    const count = await purgeTrash(ctx, [items[0]!.id]);
    expect(count).toBe(1);
    expect(await readdir(path.join(root, ".carp2-recycle"))).toHaveLength(0);
    expect(listTrash(ctx)).toHaveLength(0);
  });

  it("删除目录统计递归大小", async () => {
    await deletePaths(ctx, ["sub"]);
    const items = listTrash(ctx);
    expect(items[0]).toMatchObject({ originPath: "sub", size: 5, isDir: true });
  });

  it("路径越界与根目录操作被拒绝", async () => {
    await rejectsWith(() => deletePaths(ctx, ["../etc"]), "bad_request");
    await rejectsWith(() => deletePaths(ctx, [""]), "bad_request");
    await rejectsWith(() => movePaths(ctx, ["a.txt"], "../x"), "bad_request");
  });

  it("不能复制到自身内部", async () => {
    await rejectsWith(() => copyPaths(ctx, ["sub"], "sub"), "bad_request");
  });
});
