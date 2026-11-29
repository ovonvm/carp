import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteUserAccount } from "../src/admin-users.js";
import { createUser, findUserById } from "../src/auth/users.js";
import type { AppDeps } from "../src/context.js";
import { openDatabase } from "../src/db/index.js";
import { HttpError } from "../src/http/respond.js";

let dir: string;
let db: DatabaseSync;
let deps: AppDeps;
let adminId: number;
let victimId: number;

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
  dir = await mkdtemp(path.join(tmpdir(), "carp2-admin-users-"));
  db = openDatabase(path.join(dir, "test.db"));
  adminId = createUser(db, {
    username: "admin",
    passwordHash: "x",
    role: "admin",
    rootPath: "admin",
    isSuper: true,
  });
  victimId = createUser(db, {
    username: "alice",
    passwordHash: "x",
    role: "standard",
    rootPath: "alice",
  });
  const fileRoot = path.join(dir, "files");
  await mkdir(path.join(fileRoot, "alice", "sub"), { recursive: true });
  await writeFile(path.join(fileRoot, "alice", "sub", "a.txt"), "hello");
  const tmpDir = path.join(dir, "tmp");
  await mkdir(path.join(tmpDir, "upload-1"), { recursive: true });
  await writeFile(path.join(tmpDir, "upload-1", "0.part"), "part");
  db.prepare(
    `INSERT INTO upload_sessions (id, user_id, target_path, size, chunk_size, received)
     VALUES ('upload-1', ?, 'a.bin', 4, 8, 4)`,
  ).run(victimId);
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

describe("deleteUserAccount", () => {
  it("删除普通用户：文件、上传临时目录、会话与关联行一起清掉", async () => {
    const result = await deleteUserAccount(deps, victimId, "alice", adminId);
    expect(result).toEqual({ id: victimId, username: "alice" });
    expect(findUserById(db, victimId)).toBeNull();
    await expect(readdir(path.join(deps.fileRoot, "alice"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(path.join(deps.tmpDir, "upload-1"))).rejects.toMatchObject({ code: "ENOENT" });
    const uploads = db.prepare("SELECT COUNT(*) AS n FROM upload_sessions WHERE user_id = ?").get(victimId);
    expect(Number((uploads as { n: number }).n)).toBe(0);
    const audit = db.prepare("SELECT action, target FROM audit_log ORDER BY id DESC LIMIT 1").get() as {
      action: string;
      target: string;
    };
    expect(audit).toMatchObject({ action: "admin.user.delete", target: "alice" });
  });

  it("不能删除当前登录账号", async () => {
    await expectHttpError(deleteUserAccount(deps, adminId, "admin", adminId), 400, "bad_request");
    expect(findUserById(db, adminId)).not.toBeNull();
  });

  it("不能删除唯一超管（即便操作者不是他）", async () => {
    await expectHttpError(deleteUserAccount(deps, adminId, "admin", victimId), 403, "forbidden");
  });

  it("确认用户名不一致时拒绝", async () => {
    await expectHttpError(deleteUserAccount(deps, victimId, "alic", adminId), 400, "bad_request");
    await expectHttpError(deleteUserAccount(deps, victimId, "", adminId), 400, "bad_request");
    expect(findUserById(db, victimId)).not.toBeNull();
  });

  it("用户不存在返回 404", async () => {
    await expectHttpError(deleteUserAccount(deps, 9999, "nobody", adminId), 404, "not_found");
  });

  it("root_path 被写坏时拒绝删除，避免误删工作区外目录", async () => {
    db.prepare("UPDATE users SET root_path = ? WHERE id = ?").run("../outside", victimId);
    await expectHttpError(deleteUserAccount(deps, victimId, "alice", adminId), 500, "internal_error");
    expect(findUserById(db, victimId)).not.toBeNull();
  });
});
