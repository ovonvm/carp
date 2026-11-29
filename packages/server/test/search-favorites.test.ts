import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../src/auth/users.js";
import { seedRoles } from "../src/db/seed.js";
import { migrate } from "../src/db/migrate.js";
import { listFavorites, addFavorite, removeFavorite } from "../src/favorites.js";
import { rebuildUserIndex, searchIndex } from "../src/fs-index.js";

let work: string;
let db: DatabaseSync;
let userId: number;
let userRoot: string;

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "carp2-search-"));
  userRoot = path.join(work, "u1");
  await mkdir(path.join(userRoot, "docs"), { recursive: true });
  await writeFile(path.join(userRoot, "docs", "报告.md"), "hello");
  await writeFile(path.join(userRoot, "docs", "报表.txt"), "hi");
  await writeFile(path.join(userRoot, "readme.txt"), "root");
  db = new DatabaseSync(":memory:");
  migrate(db);
  seedRoles(db);
  userId = createUser(db, { username: "alice", passwordHash: "x", role: "standard", rootPath: "u1" });
  await rebuildUserIndex(db, userId, userRoot);
});

afterEach(async () => {
  db.close();
  await rm(work, { recursive: true, force: true });
});

describe("搜索与收藏", () => {
  it("全空间搜索命中文件名子串", () => {
    const hits = searchIndex(db, userId, "报");
    expect(hits.map((hit) => hit.path).sort()).toEqual(["docs/报告.md", "docs/报表.txt"]);
  });

  it("传 parent 只看该目录，空串只看根目录", () => {
    expect(searchIndex(db, userId, "txt", { parent: "docs" }).map((hit) => hit.path)).toEqual([
      "docs/报表.txt",
    ]);
    expect(searchIndex(db, userId, "txt", { parent: "" }).map((hit) => hit.path)).toEqual([
      "readme.txt",
    ]);
  });

  it("LIKE 通配符按字面匹配", () => {
    expect(searchIndex(db, userId, "%")).toHaveLength(0);
  });

  it("收藏可增删，失效路径标记 exists=false", () => {
    addFavorite(db, userId, "docs/报告.md");
    addFavorite(db, userId, "docs/报告.md");
    let favs = listFavorites(db, userId);
    expect(favs).toHaveLength(1);
    expect(favs[0]).toMatchObject({ path: "docs/报告.md", kind: "file", exists: true });

    addFavorite(db, userId, "gone.txt");
    favs = listFavorites(db, userId);
    expect(favs.find((fav) => fav.path === "gone.txt")?.exists).toBe(false);

    expect(removeFavorite(db, userId, "docs/报告.md")).toBe(true);
    expect(removeFavorite(db, userId, "docs/报告.md")).toBe(false);
    expect(listFavorites(db, userId)).toHaveLength(1);
  });
});
