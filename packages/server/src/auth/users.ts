import type { DatabaseSync } from "node:sqlite";
import { ROLE_LABELS, type Permission, type Role, type UserPublicView } from "@carp2/shared";

/** 数据库里的用户行（含关联角色 key）。 */
export interface UserRow {
  id: number;
  username: string;
  nickname?: string | null;
  avatar?: string | null;
  avatar_updated_at?: string | null;
  password_hash: string;
  role_id: number;
  role_key: Role;
  root_path: string;
  is_super: number;
  status: "active" | "disabled";
  must_change_password: number;
  quota_bytes: number;
  email?: string | null;
  phone?: string | null;
  deletion_requested_at?: string | null;
  totp_secret?: string | null;
  totp_enabled?: number;
  totp_recovery?: string | null;
  totp_last_counter?: number;
  created_at: string;
}

/** 对外暴露的用户信息（不含哈希）。 */
export type UserPublic = UserPublicView;

const SELECT_USER = `
  SELECT u.id, u.username, u.nickname, u.avatar, u.avatar_updated_at,
         u.password_hash, u.role_id, r.key AS role_key, u.root_path,
         u.is_super, u.status, u.must_change_password, u.quota_bytes,
         u.email, u.phone, u.deletion_requested_at, u.created_at,
         u.totp_secret, u.totp_enabled, u.totp_recovery, u.totp_last_counter
  FROM users u JOIN roles r ON r.id = u.role_id
`;

export function findUserByUsername(db: DatabaseSync, username: string): UserRow | null {
  const row = db.prepare(`${SELECT_USER} WHERE u.username = ?`).get(username) as UserRow | undefined;
  return row ?? null;
}

export function findUserById(db: DatabaseSync, id: number): UserRow | null {
  const row = db.prepare(`${SELECT_USER} WHERE u.id = ?`).get(id) as UserRow | undefined;
  return row ?? null;
}

export function countUsers(db: DatabaseSync): number {
  const row = db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number };
  return row.count;
}

export function avatarUrlOf(row: Pick<UserRow, "id" | "avatar">): string | null {
  if (!row.avatar) return null;
  return `/api/avatar/${row.id}?v=${encodeURIComponent(row.avatar)}`;
}

export function toPublicUser(row: UserRow): UserPublic {
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname ?? null,
    avatarUrl: avatarUrlOf(row),
    role: row.role_key,
    roleLabel: ROLE_LABELS[row.role_key],
    rootPath: row.root_path,
    isSuper: row.is_super === 1,
    status: row.status,
    mustChangePassword: row.must_change_password === 1,
    quotaBytes: Number(row.quota_bytes ?? 0),
    email: row.email ?? null,
    phone: row.phone ?? null,
    deletionRequestedAt: row.deletion_requested_at ?? null,
    createdAt: row.created_at,
  };
}

export interface CreateUserInput {
  username: string;
  passwordHash: string;
  role: Role;
  rootPath: string;
  isSuper?: boolean;
  mustChangePassword?: boolean;
  email?: string | null;
  phone?: string | null;
}

export function createUser(db: DatabaseSync, input: CreateUserInput): number {
  const role = db.prepare("SELECT id FROM roles WHERE key = ?").get(input.role) as
    | { id: number }
    | undefined;
  if (!role) throw new Error(`未知角色：${input.role}`);

  const result = db
    .prepare(
      `INSERT INTO users (username, password_hash, role_id, root_path, is_super, must_change_password, email, phone)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.username,
      input.passwordHash,
      role.id,
      input.rootPath,
      input.isSuper ? 1 : 0,
      input.mustChangePassword ? 1 : 0,
      input.email ?? null,
      input.phone ?? null,
    );
  return Number(result.lastInsertRowid);
}

export function setUserPassword(db: DatabaseSync, userId: number, passwordHash: string): void {
  db.prepare(
    "UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
  ).run(passwordHash, userId);
}

export function setUserNickname(db: DatabaseSync, userId: number, nickname: string | null): void {
  db.prepare(
    "UPDATE users SET nickname = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
  ).run(nickname, userId);
}

export function setUserAvatar(db: DatabaseSync, userId: number, avatar: string): void {
  db.prepare(
    `UPDATE users SET avatar = ?,
       avatar_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?`,
  ).run(avatar, userId);
}

export function clearUserAvatar(db: DatabaseSync, userId: number): void {
  db.prepare(
    `UPDATE users SET avatar = NULL, avatar_updated_at = NULL,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?`,
  ).run(userId);
}

/** 某用户的全部权限（来自角色）。 */
export function permissionsOfUser(db: DatabaseSync, userId: number): Set<Permission> {
  const rows = db
    .prepare(
      `SELECT rp.permission FROM role_permissions rp
       JOIN users u ON u.role_id = rp.role_id
       WHERE u.id = ?`,
    )
    .all(userId) as unknown as { permission: Permission }[];
  return new Set(rows.map((row) => row.permission));
}

export function listUsers(db: DatabaseSync): UserPublic[] {
  const rows = db.prepare(`${SELECT_USER} ORDER BY u.id ASC`).all() as unknown as UserRow[];
  return rows.map(toPublicUser);
}

/** 删除用户行；会话、索引、回收站、收藏、上传会话、用量由外键级联清理。 */
export function deleteUserById(db: DatabaseSync, userId: number): boolean {
  const result = db.prepare("DELETE FROM users WHERE id = ?").run(userId);
  return Number(result.changes) > 0;
}

export interface UpdateUserInput {
  role?: Role;
  status?: "active" | "disabled";
  quotaBytes?: number;
}

/** 更新角色/状态/配额（调用方负责超管与自我保护校验）。 */
export function updateUserAccount(db: DatabaseSync, userId: number, input: UpdateUserInput): void {
  db.prepare(
    `UPDATE users SET
       role_id = COALESCE((SELECT id FROM roles WHERE key = $role), role_id),
       status = COALESCE($status, status),
       quota_bytes = COALESCE($quotaBytes, quota_bytes),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = $id`,
  ).run({
    id: userId,
    role: input.role ?? null,
    status: input.status ?? null,
    quotaBytes: input.quotaBytes ?? null,
  });
}

export function resetUserPassword(db: DatabaseSync, userId: number, passwordHash: string): void {
  db.prepare(
    "UPDATE users SET password_hash = ?, must_change_password = 1, totp_secret = NULL, totp_enabled = 0, totp_recovery = NULL, totp_last_counter = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
  ).run(passwordHash, userId);
}

export function setTotpPending(db: DatabaseSync, userId: number, sealedSecret: string): void {
  db.prepare(
    "UPDATE users SET totp_secret = ?, totp_enabled = 0, totp_recovery = NULL, totp_last_counter = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
  ).run(sealedSecret, userId);
}

export function enableTotp(
  db: DatabaseSync,
  userId: number,
  sealedSecret: string,
  recoveryJson: string,
  lastCounter: number,
): void {
  db.prepare(
    "UPDATE users SET totp_secret = ?, totp_enabled = 1, totp_recovery = ?, totp_last_counter = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
  ).run(sealedSecret, recoveryJson, lastCounter, userId);
}

export function disableTotp(db: DatabaseSync, userId: number): void {
  db.prepare(
    "UPDATE users SET totp_secret = NULL, totp_enabled = 0, totp_recovery = NULL, totp_last_counter = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
  ).run(userId);
}

export function setTotpCounter(db: DatabaseSync, userId: number, counter: number): void {
  db.prepare("UPDATE users SET totp_last_counter = ? WHERE id = ?").run(counter, userId);
}

export function setTotpRecovery(db: DatabaseSync, userId: number, recoveryJson: string): void {
  db.prepare("UPDATE users SET totp_recovery = ? WHERE id = ?").run(recoveryJson, userId);
}

/** 按用户名 / 邮箱 / 手机号查找账号（登录与查重共用）。 */
export function findUserByLogin(db: DatabaseSync, identifier: string): UserRow | null {
  const value = identifier.trim();
  if (!value) return null;
  const row = db
    .prepare(`${SELECT_USER} WHERE u.username = ? OR u.email = ? OR u.phone = ?`)
    .get(value, value, value) as UserRow | undefined;
  return row ?? null;
}

/** 单独更新用户的实际存储目录（注册后按 uid 生成）。 */
export function setUserRootPath(db: DatabaseSync, userId: number, rootPath: string): void {
  db.prepare(
    "UPDATE users SET root_path = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
  ).run(rootPath, userId);
}

/** 记录/取消注销申请。时间传 null 表示取消。 */
export function setDeletionRequestedAt(db: DatabaseSync, userId: number, at: string | null): void {
  db.prepare(
    "UPDATE users SET deletion_requested_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
  ).run(at, userId);
}

/** 已经超过冷静期、可以真正删除的用户。 */
export function listUsersDueForDeletion(db: DatabaseSync, cutoffIso: string): UserRow[] {
  return db
    .prepare(`${SELECT_USER} WHERE u.deletion_requested_at IS NOT NULL AND u.deletion_requested_at <= ?`)
    .all(cutoffIso) as unknown as UserRow[];
}
