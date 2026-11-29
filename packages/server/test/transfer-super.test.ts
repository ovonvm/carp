import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { transferSuper } from "../src/admin-users.js";
import { hashPassword } from "../src/auth/password.js";
import { createUser, findUserById } from "../src/auth/users.js";
import type { AppDeps } from "../src/context.js";
import { openDatabase } from "../src/db/index.js";
import type { Logger } from "../src/logger.js";

const log = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;
let root = "";

async function setup() {
  const base = path.join(process.cwd(), ".carp2-dev");
  await mkdir(base, { recursive: true });
  root = await mkdtemp(path.join(base, "transfer-test-"));
  const dataDir = path.join(root, "data");
  const fileRoot = path.join(root, "file");
  await mkdir(dataDir, { recursive: true });
  await mkdir(fileRoot, { recursive: true });
  const db = openDatabase(path.join(dataDir, "carp2.db"));
  const adminId = createUser(db, {
    username: "root",
    passwordHash: await hashPassword("root-pass-1"),
    role: "admin",
    rootPath: "root",
    isSuper: true,
  });
  const bobId = createUser(db, {
    username: "bob",
    passwordHash: await hashPassword("bob-pass-1"),
    role: "standard",
    rootPath: "bob",
  });
  const deps = { db, log } as unknown as AppDeps;
  return { db, deps, adminId, bobId };
}

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("超管移交", () => {
  it("校验密码、目标与自身后完成移交并写审计", async () => {
    const ctx = await setup();
    try {
      await expect(transferSuper(ctx.deps, ctx.adminId, "bob", "wrong")).rejects.toThrow(
        "当前超管密码不正确",
      );
      await expect(transferSuper(ctx.deps, ctx.adminId, "root", "root-pass-1")).rejects.toThrow(
        "不能把超管移交给自己",
      );
      await expect(transferSuper(ctx.deps, ctx.adminId, "nobody", "root-pass-1")).rejects.toThrow(
        "目标用户不存在",
      );

      const result = await transferSuper(ctx.deps, ctx.adminId, "bob", "root-pass-1");
      expect(result).toEqual({ from: "root", to: "bob" });

      const oldAdmin = findUserById(ctx.db, ctx.adminId);
      const newAdmin = findUserById(ctx.db, ctx.bobId);
      expect(oldAdmin?.is_super).toBe(0);
      expect(oldAdmin?.role_key).toBe("admin");
      expect(newAdmin?.is_super).toBe(1);
      expect(newAdmin?.role_key).toBe("admin");

      const audit = ctx.db
        .prepare("SELECT action, target FROM audit_log WHERE action = 'admin.transfer_super'")
        .get() as { action: string; target: string };
      expect(audit.target).toBe("bob");
    } finally {
      ctx.db.close();
    }
  });
});
