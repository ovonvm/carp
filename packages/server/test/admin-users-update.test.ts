import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { createUser, findUserById, resetUserPassword, updateUserAccount } from "../src/auth/users.js";

const dirs: string[] = [];

function makeDb() {
  const dir = join(".carp2-dev", `admin-update-test-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  const db = openDatabase(join(dir, "test.db"));
  const userId = createUser(db, {
    username: "someone",
    passwordHash: "hash-1",
    role: "standard",
    rootPath: "someone",
  });
  return { db, userId };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("updateUserAccount", () => {
  it("更新角色、状态与配额并保留未提供的字段", () => {
    const { db, userId } = makeDb();
    updateUserAccount(db, userId, { role: "readonly" });
    expect(findUserById(db, userId)?.role_key).toBe("readonly");
    updateUserAccount(db, userId, { status: "disabled", quotaBytes: 1024 });
    const row = findUserById(db, userId);
    expect(row?.status).toBe("disabled");
    expect(row?.quota_bytes).toBe(1024);
    expect(row?.role_key).toBe("readonly");
    db.close();
  });

  it("配额 0 表示沿用默认值", () => {
    const { db, userId } = makeDb();
    updateUserAccount(db, userId, { quotaBytes: 0 });
    expect(findUserById(db, userId)?.quota_bytes).toBe(0);
    db.close();
  });
});

describe("resetUserPassword", () => {
  it("写入新哈希并强制下次改密", () => {
    const { db, userId } = makeDb();
    resetUserPassword(db, userId, "hash-2");
    const row = findUserById(db, userId);
    expect(row?.password_hash).toBe("hash-2");
    expect(row?.must_change_password).toBe(1);
    db.close();
  });
});
