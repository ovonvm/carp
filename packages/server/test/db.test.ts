import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { countUsers, createUser, findUserByUsername, permissionsOfUser } from "../src/auth/users.js";
import { createSession, deleteSession, findSession } from "../src/auth/sessions.js";
import { hashPassword } from "../src/auth/password.js";

let dir: string;
let db: DatabaseSync;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-db-"));
  db = openDatabase(path.join(dir, "test.db"));
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

async function makeUser(username: string, role: "admin" | "standard" = "standard", isSuper = false) {
  return createUser(db, {
    username,
    passwordHash: await hashPassword("test1234"),
    role,
    rootPath: username,
    isSuper,
  });
}

describe("migrate + seed", () => {
  it("建表并写入 5 个内置角色", () => {
    const rows = db.prepare("SELECT key FROM roles ORDER BY key").all() as { key: string }[];
    expect(rows.map((row) => row.key).sort()).toEqual(
      ["admin", "blocked", "preview", "readonly", "standard"].sort(),
    );
  });

  it("重复打开同一个库不会重复迁移", () => {
    db.close();
    db = openDatabase(path.join(dir, "test.db"));
    const rows = db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[];
    expect(rows.map((row) => row.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  });
});

describe("用户与权限", () => {
  it("创建用户后可按用户名查找并计数", async () => {
    expect(countUsers(db)).toBe(0);
    await makeUser("alice");
    expect(countUsers(db)).toBe(1);
    const user = findUserByUsername(db, "ALICE");
    expect(user?.username).toBe("alice");
    expect(user?.status).toBe("active");
  });

  it("标准用户拥有浏览与下载权限", async () => {
    const id = await makeUser("bob");
    const permissions = permissionsOfUser(db, id);
    expect(permissions.has("browse")).toBe(true);
    expect(permissions.has("upload")).toBe(true);
  });

  it("只允许一个超管（部分唯一索引兜底）", async () => {
    await makeUser("root1", "admin", true);
    await expect(makeUser("root2", "admin", true)).rejects.toThrow();
  });
});

describe("会话", () => {
  it("创建会话后能按 token 找到，注销后失效", async () => {
    const userId = await makeUser("carol");
    const session = createSession(db, userId, 60_000, { ip: "127.0.0.1" });
    const found = findSession(db, session.token);
    expect(found?.user_id).toBe(userId);
    expect(found?.csrf_token).toBe(session.csrfToken);

    deleteSession(db, session.token);
    expect(findSession(db, session.token)).toBeNull();
  });

  it("过期会话视为无效", async () => {
    const userId = await makeUser("dave");
    const session = createSession(db, userId, -1_000, {});
    expect(findSession(db, session.token)).toBeNull();
  });
});
