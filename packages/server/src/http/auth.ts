import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Permission } from "@carp2/shared";
import { findSession, type SessionRow } from "../auth/sessions.js";
import { findUserById, permissionsOfUser, type UserRow } from "../auth/users.js";
import { readSessionToken } from "./cookies.js";
import { HttpError } from "./respond.js";

/** 一次请求的登录态：会话 + 用户 + 权限集合。 */
export interface AuthContext {
  session: SessionRow;
  user: UserRow;
  permissions: Set<Permission>;
}

/** 读取 Cookie 里的会话并补齐用户与权限；无效返回 null。 */
export function loadAuth(
  db: DatabaseSync,
  req: IncomingMessage,
  idleMs = 30 * 60 * 1000,
): AuthContext | null {
  const token = readSessionToken(req);
  if (!token) return null;

  const session = findSession(db, token, idleMs);
  if (!session) return null;

  const user = findUserById(db, session.user_id);
  if (!user || user.status !== "active") return null;

  return { session, user, permissions: permissionsOfUser(db, user.id) };
}

/** 首次登录/管理员重置后必须改密；这些端点仍然放行，否则用户无法自救。 */
const PASSWORD_CHANGE_ALLOWED = new Set([
  "/api/auth/me",
  "/api/auth/password",
  "/api/auth/logout",
  "/api/auth/features",
]);

function requestPathname(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  } catch {
    return "/";
  }
}

export function requirePasswordChanged(auth: AuthContext, req: IncomingMessage): void {
  if (auth.user.must_change_password !== 1) return;
  if (PASSWORD_CHANGE_ALLOWED.has(requestPathname(req))) return;
  throw new HttpError(403, "password_change_required", "请先修改初始密码");
}

/** 需要登录的接口调用它；未登录抛 401。 */
export function requireAuth(
  db: DatabaseSync,
  req: IncomingMessage,
  idleMs = 30 * 60 * 1000,
): AuthContext {
  const auth = loadAuth(db, req, idleMs);
  if (!auth) throw new HttpError(401, "unauthorized", "请先登录");
  requirePasswordChanged(auth, req);
  return auth;
}

/** 双提交 CSRF：请求头 X-CSRF-Token 必须等于会话里的 token。 */
export function requireCsrf(req: IncomingMessage, auth: AuthContext): void {
  const header = req.headers["x-csrf-token"];
  const token = Array.isArray(header) ? header[0] : header;
  if (!token || token !== auth.session.csrf_token) {
    throw new HttpError(403, "forbidden", "CSRF 校验失败，请刷新页面后重试");
  }
}

export function requirePermission(auth: AuthContext, permission: Permission): void {
  if (auth.user.is_super === 1) return;
  if (!auth.permissions.has(permission)) {
    throw new HttpError(403, "forbidden", `当前账号没有「${permission}」权限`);
  }
}

export function requireSuper(auth: AuthContext): void {
  if (auth.user.is_super !== 1) {
    throw new HttpError(403, "forbidden", "仅系统管理员可执行此操作");
  }
}
