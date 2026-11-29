import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cancelOwnAccount } from "../src/account.js";
import { hashPassword } from "../src/auth/password.js";
import { createUser, findUserById } from "../src/auth/users.js";
import type { AppDeps } from "../src/context.js";
import { openDatabase } from "../src/db/index.js";
import { HttpError } from "../src/http/respond.js";

let dir: string;
let db: DatabaseSync;
let deps: AppDeps;
let bobId: number;
let adminId: number;
const PASSWORD = "bob12345";

const silentLog = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

async function expectHttpError(promise: Promise<unknown>, status: number, code: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(HttpError);
  await promise.catch((err: HttpError) => {
    expect(err.status).toBe(status);
    expect(err.code).toBe(code);
  });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "carp2-account-"));
  db = openDatabase(path.join(dir, "test.db"));
  adminId = createUser(db, {
    username: "admin",
    passwordHash: await hashPassword("admin12345"),
    role: "admin",
    rootPath: "admin",
    isSuper: true,
  });
  bobId = createUser(db, {
    username: "bob",
    passwordHash: await hashPassword(PASSWORD),
    role: "standard",
    rootPath: "bob",
  });
  const fileRoot = path.join(dir, "files");
  await mkdir(path.join(fileRoot, "bob", "sub"), { recursive: true });
  await writeFile(path.join(fileRoot, "bob", "sub", "a.txt"), "hello");
  const tmpDir = path.join(dir, "tmp");
  await mkdir(path.join(tmpDir, "upload-9"), { recursive: true });
  db.prepare(
    `INSERT INTO upload_sessions (id, user_id, target_path, size, chunk_size, received)
     VALUES ('upload-9', ?, 'a.bin', 4, 8, 4)`,
  ).run(bobId);
  deps = {
    config: {},
    db,
    startedAt: Date.now(),
    log: silentLog,
    fileRoot,
    tmpDir,
    limiter: {},
  } as unknown as AppDeps;
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe("cancelOwnAccount", () => {
  it("密码与用户名正确时，连同文件、上传临时目录、数据库记录一起删除", async () => {
    const result = await cancelOwnAccount(deps, bobId, PASSWORD, "bob");
    expect(result).toEqual({ id: bobId, username: "bob" });
    expect(findUserById(db, bobId)).toBeNull();
    await expect(readdir(path.join(deps.fileRoot, "bob"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(path.join(deps.tmpDir, "upload-9"))).rejects.toMatchObject({ code: "ENOENT" });
    const audit = db.prepare("SELECT action, target FROM audit_log ORDER BY id DESC LIMIT 1").get() as {
      action: string;
      target: string;
    };
    expect(audit).toMatchObject({ action: "account.cancel", target: "bob" });
  });

  it("密码错误时拒绝且不删除", async () => {
    await expectHttpError(cancelOwnAccount(deps, bobId, "wrong-pass", "bob"), 401, "invalid_credentials");
    expect(findUserById(db, bobId)).not.toBeNull();
  });

  it("用户名不一致时拒绝", async () => {
    await expectHttpError(cancelOwnAccount(deps, bobId, PASSWORD, "bo"), 400, "bad_request");
    expect(findUserById(db, bobId)).not.toBeNull();
  });

  it("超管账号不能自助注销", async () => {
    await expectHttpError(cancelOwnAccount(deps, adminId, "admin12345", "admin"), 403, "forbidden");
    expect(findUserById(db, adminId)).not.toBeNull();
  });

  it("禁用账号不能注销", async () => {
    db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(bobId);
    await expectHttpError(cancelOwnAccount(deps, bobId, PASSWORD, "bob"), 403, "account_disabled");
  });

  it("用户不存在时返回 401", async () => {
    await expectHttpError(cancelOwnAccount(deps, 9999, PASSWORD, "nobody"), 401, "unauthorized");
  });
});
