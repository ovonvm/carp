import { purgeUserAccount, type DeletedUser } from "./admin-users.js";
import { verifyPassword } from "./auth/password.js";
import { findUserById, setDeletionRequestedAt } from "./auth/users.js";
import type { AppDeps } from "./context.js";
import { HttpError } from "./http/respond.js";

/**
 * 用户自助注销：校验当前密码与用户名后，连同文件彻底删除自己的账号。
 * 超管账号不可自助注销（避免全站失去管理员）；禁用账号不可注销。
 */
export async function cancelOwnAccount(
  deps: AppDeps,
  userId: number,
  password: string,
  confirmUsername: string,
): Promise<DeletedUser> {
  const user = findUserById(deps.db, userId);
  if (!user) throw new HttpError(401, "unauthorized", "会话已失效，请重新登录");
  if (user.is_super === 1) {
    throw new HttpError(403, "forbidden", "超管账号不能注销，请先把超管身份移交出去");
  }
  if (user.status !== "active") {
    throw new HttpError(403, "account_disabled", "账号已被禁用，无法注销");
  }
  if (confirmUsername !== user.username) {
    throw new HttpError(400, "bad_request", "两次输入的用户名不一致，已取消注销");
  }
  if (!(await verifyPassword(user.password_hash, password))) {
    throw new HttpError(401, "invalid_credentials", "密码错误");
  }

  return purgeUserAccount(deps, user, user.id, "account.cancel");
}

/** 注销冷静期（毫秒）：3 天。 */
export const DELETION_COOLING_MS = 3 * 24 * 60 * 60 * 1000;

/** 申请注销：校验密码与用户名，记录申请时间，3 天后由清理任务真正删除。 */
export async function requestOwnDeletion(
  deps: AppDeps,
  userId: number,
  password: string,
  confirmUsername: string,
): Promise<{ deletionRequestedAt: string }> {
  const user = findUserById(deps.db, userId);
  if (!user) throw new HttpError(401, "unauthorized", "会话已失效，请重新登录");
  if (user.is_super === 1) {
    throw new HttpError(403, "forbidden", "超管账号不能注销，请先把超管身份移交出去");
  }
  if (user.status !== "active") {
    throw new HttpError(403, "account_disabled", "账号已被禁用，无法注销");
  }
  if (confirmUsername !== user.username) {
    throw new HttpError(400, "bad_request", "两次输入的用户名不一致，已取消注销");
  }
  if (!(await verifyPassword(user.password_hash, password))) {
    throw new HttpError(401, "invalid_credentials", "密码错误");
  }
  const at = new Date().toISOString();
  setDeletionRequestedAt(deps.db, user.id, at);
  return { deletionRequestedAt: at };
}

/** 取消注销申请。 */
export function cancelOwnDeletion(deps: AppDeps, userId: number): void {
  setDeletionRequestedAt(deps.db, userId, null);
}
