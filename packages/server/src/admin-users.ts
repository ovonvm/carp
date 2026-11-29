import { rm } from "node:fs/promises";
import path from "node:path";
import { verifyPassword } from "./auth/password.js";
import { deleteUserById, findUserById } from "./auth/users.js";
import type { UserRow } from "./auth/users.js";
import type { AppDeps } from "./context.js";
import { HttpError } from "./http/respond.js";

const RENAME_RETRY_MS = [100, 300, 600];

function isBusy(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code;
  return code === "EBUSY" || code === "EPERM" || code === "EACCES" || code === "ENOTEMPTY";
}

async function removeWithRetry(target: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(target, { recursive: true, force: true, maxRetries: 0 });
      return;
    } catch (err) {
      if (!isBusy(err) || attempt >= RENAME_RETRY_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_MS[attempt]));
    }
  }
}

/** 确认路径在 fileRoot 内，避免 root_path 被写坏时误删工作区外的目录。 */
function safeUserRoot(fileRoot: string, rootPath: string): string {
  const base = path.resolve(fileRoot);
  const target = path.resolve(base, rootPath);
  if (target === base || !target.startsWith(base + path.sep)) {
    throw new HttpError(500, "internal_error", "用户目录越界，已中止删除");
  }
  return target;
}

/** 删除用户后的返回值。 */
export interface DeletedUser {
  id: number;
  username: string;
}

/**
 * 彻底删除一个普通用户：文件、进行中的上传、数据库记录一起删除。
 * 仅超管可调用；唯一超管与当前登录账号不可删；调用方负责确权与 CSRF。
 */
export async function deleteUserAccount(
  deps: AppDeps,
  targetId: number,
  confirmUsername: string,
  actorId: number,
): Promise<DeletedUser> {
  const target = findUserById(deps.db, targetId);
  if (!target) throw new HttpError(404, "not_found", "用户不存在");
  if (target.id === actorId) {
    throw new HttpError(400, "bad_request", "不能删除当前登录的账号");
  }
  if (target.is_super === 1) {
    throw new HttpError(403, "forbidden", "唯一超管不可删除");
  }
  if (confirmUsername !== target.username) {
    throw new HttpError(400, "bad_request", "两次输入的用户名不一致，已取消删除");
  }

  return purgeUserAccount(deps, target, actorId, "admin.user.delete");
}

/**
 * 真正执行销毁：文件目录 → 未完成上传分片 → 数据库记录 → 审计。
 * 不负责身份与权限判断（管理员删除与用户自助注销各有一套守卫）。
 */
export async function purgeUserAccount(
  deps: AppDeps,
  target: UserRow,
  actorId: number,
  action: string,
): Promise<DeletedUser> {
  const uploads = deps.db
    .prepare("SELECT id FROM upload_sessions WHERE user_id = ?")
    .all(target.id) as { id: string }[];

  const userRoot = safeUserRoot(deps.fileRoot, target.root_path);
  try {
    await removeWithRetry(userRoot);
  } catch (err) {
    deps.log.warn(`删除用户目录失败（${target.username}）：${err instanceof Error ? err.message : String(err)}`);
    throw new HttpError(409, "file_busy", "用户目录被占用，未能删除；请关闭占用该目录的程序后重试");
  }

  for (const upload of uploads) {
    await removeWithRetry(path.join(deps.tmpDir, upload.id));
  }

  deleteUserById(deps.db, target.id);
  deps.db
    .prepare("INSERT INTO audit_log (user_id, action, target, detail) VALUES (NULL, ?, ?, ?)")
    .run(action, target.username, JSON.stringify({ actorId }));

  deps.log.info(`删除用户：${target.username}（id=${target.id}，文件已一并删除，操作者 id=${actorId}）`);
  return { id: target.id, username: target.username };
}

/** 超管移交：旧超管降为系统管理员（保留 admin 角色），目标升为超管。 */
export async function transferSuper(
  deps: AppDeps,
  actorId: number,
  targetUsername: string,
  password: string,
): Promise<{ from: string; to: string }> {
  const actor = findUserById(deps.db, actorId);
  if (!actor || actor.is_super !== 1) throw new HttpError(403, "forbidden", "只有超管可以移交");
  const target = deps.db
    .prepare("SELECT id, username, status FROM users WHERE username = ? COLLATE NOCASE")
    .get(targetUsername) as { id: number; username: string; status: string } | undefined;
  if (!target) throw new HttpError(404, "not_found", "目标用户不存在");
  if (target.id === actorId) throw new HttpError(400, "bad_request", "不能把超管移交给自己");
  if (target.status !== "active") throw new HttpError(400, "bad_request", "目标账号已被禁用");
  if (!(await verifyPassword(actor.password_hash, password))) {
    throw new HttpError(400, "bad_request", "当前超管密码不正确");
  }

  deps.db.exec("BEGIN IMMEDIATE");
  try {
    deps.db
      .prepare(
        "UPDATE users SET is_super = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
      )
      .run(actorId);
    deps.db
      .prepare(
        "UPDATE users SET is_super = 1, role_id = (SELECT id FROM roles WHERE key = 'admin'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
      )
      .run(target.id);
    deps.db
      .prepare("INSERT INTO audit_log (user_id, action, target, detail) VALUES (?, ?, ?, ?)")
      .run(
        actorId,
        "admin.transfer_super",
        target.username,
        JSON.stringify({ from: actor.username, to: target.username }),
      );
    deps.db.exec("COMMIT");
  } catch (err) {
    deps.db.exec("ROLLBACK");
    throw err;
  }

  deps.log.info(`超管移交：${actor.username} → ${target.username}`);
  return { from: actor.username, to: target.username };
}
