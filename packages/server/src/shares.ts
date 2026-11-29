import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { hashPassword, verifyPassword } from "./auth/password.js";
import { pathOfUid } from "./fs-index.js";

/** 分享记录（数据库行，snake_case）。 */
export interface ShareRow {
  id: string;
  user_id: number;
  uid: string | null;
  path: string;
  is_dir: number;
  code_hash: string | null;
  expires_at: number | null;
  revoked_at: number | null;
  allow_download: number;
  max_downloads: number | null;
  downloads: number;
  created_at: string;
}

/** 给前端的分享视图。 */
export interface ShareView {
  id: string;
  uid: string | null;
  path: string;
  name: string;
  isDir: boolean;
  hasCode: boolean;
  expiresAt: number | null;
  revokedAt: number | null;
  allowDownload: boolean;
  maxDownloads: number | null;
  downloads: number;
  createdAt: string;
  status: ShareStatus;
  url: string;
}

export type ShareStatus = "ok" | "expired" | "exhausted" | "revoked";
export type ShareViewStatus = ShareStatus | "broken";

const SELECT_SHARE = `SELECT id, user_id, uid, path, is_dir, code_hash, expires_at,
  revoked_at, allow_download, max_downloads, downloads, created_at FROM shares`;

function baseName(relPath: string): string {
  const parts = relPath.split("/").filter(Boolean);
  return parts.length > 0 ? (parts[parts.length - 1] as string) : "";
}

export function toShareView(row: ShareRow, currentPath = row.path): ShareView {
  return {
    id: row.id,
    uid: row.uid,
    path: currentPath,
    name: baseName(currentPath),
    isDir: row.is_dir === 1,
    hasCode: row.code_hash !== null,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    allowDownload: row.allow_download === 1,
    maxDownloads: row.max_downloads,
    downloads: row.downloads,
    createdAt: row.created_at,
    status: shareStatus(row),
    url: `/s/${row.id}`,
  };
}

export function shareStatus(share: ShareRow, now = Date.now()): ShareStatus {
  if (share.revoked_at !== null) return "revoked";
  if (share.expires_at !== null && share.expires_at <= now) return "expired";
  if (share.max_downloads !== null && share.downloads >= share.max_downloads) return "exhausted";
  return "ok";
}

/**
 * 分享当前指向的路径。优先用稳定 uid 解析；旧数据没有 uid 时回退到创建时的 path。
 * 返回 null 表示内容已不在索引里（被删除，或索引尚未重建）。
 */
export function sharePath(db: DatabaseSync, share: ShareRow): string | null {
  if (share.uid) return pathOfUid(db, share.user_id, share.uid);
  return share.path || null;
}

export interface CreateShareInput {
  path: string;
  uid?: string | null;
  isDir: boolean;
  code?: string;
  /** 0 表示永不过期。 */
  expiresDays: number;
  allowDownload: boolean;
  maxDownloads?: number | null;
}

export async function createShare(
  db: DatabaseSync,
  userId: number,
  input: CreateShareInput,
): Promise<ShareRow> {
  const id = randomBytes(24).toString("base64url");
  const codeHash = input.code ? await hashPassword(input.code) : null;
  const expiresAt = input.expiresDays > 0 ? Date.now() + input.expiresDays * 86_400_000 : null;
  db.prepare(
    `INSERT INTO shares (id, user_id, uid, path, is_dir, code_hash, expires_at,
       revoked_at, allow_download, max_downloads, downloads)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0)`,
  ).run(
    id,
    userId,
    input.uid ?? null,
    input.path,
    input.isDir ? 1 : 0,
    codeHash,
    expiresAt,
    input.allowDownload ? 1 : 0,
    input.maxDownloads ?? null,
  );
  const row = findShare(db, id);
  if (!row) throw new Error("创建分享失败");
  return row;
}

export function findShare(db: DatabaseSync, id: string): ShareRow | null {
  const row = db.prepare(`${SELECT_SHARE} WHERE id = ?`).get(id) as unknown as
    | ShareRow
    | undefined;
  return row ?? null;
}

export function listSharesForUser(db: DatabaseSync, userId: number): ShareRow[] {
  return db
    .prepare(`${SELECT_SHARE} WHERE user_id = ? ORDER BY created_at DESC`)
    .all(userId) as unknown as ShareRow[];
}

export function revokeShare(db: DatabaseSync, userId: number, id: string): boolean {
  // 撤销是显式状态，不再改写 expires_at；这样「已撤销」与「已过期」可以区分。
  const result = db
    .prepare("UPDATE shares SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
    .run(Date.now(), id, userId);
  return Number(result.changes) > 0;
}

export interface UpdateShareInput {
  /** 0 表示永不过期。 */
  expiresDays?: number;
  allowDownload?: boolean;
  /** undefined 表示不改；空字符串表示清除提取码。 */
  code?: string;
}

/** 编辑分享：有效期/下载权限/提取码；已撤销或已删除的分享返回 null。 */
export async function updateShare(
  db: DatabaseSync,
  userId: number,
  id: string,
  input: UpdateShareInput,
): Promise<ShareRow | null> {
  const share = db
    .prepare("SELECT * FROM shares WHERE id = ? AND user_id = ?")
    .get(id, userId) as unknown as ShareRow | undefined;
  if (!share || share.revoked_at !== null) return null;
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  if (input.expiresDays !== undefined) {
    fields.push("expires_at = ?");
    values.push(input.expiresDays > 0 ? Date.now() + input.expiresDays * 86_400_000 : null);
  }
  if (input.allowDownload !== undefined) {
    fields.push("allow_download = ?");
    values.push(input.allowDownload ? 1 : 0);
  }
  if (input.code !== undefined) {
    fields.push("code_hash = ?");
    values.push(input.code ? await hashPassword(input.code) : null);
  }
  if (fields.length === 0) return share;
  db.prepare(`UPDATE shares SET ${fields.join(", ")} WHERE id = ? AND user_id = ?`).run(
    ...values,
    id,
    userId,
  );
  return findShare(db, id);
}

/**
 * 续期：从当前时间起延长 days 天。已过期/已撤销/永久分享都可以重新激活；
 * 撤销记录保留在 revoked_at 之外的历史审计里，这里只清空当前撤销标记。
 */
export function renewShare(
  db: DatabaseSync,
  userId: number,
  id: string,
  days: number,
): ShareRow | null {
  if (!Number.isInteger(days) || days <= 0) return null;
  const expiresAt = Date.now() + days * 86_400_000;
  const result = db
    .prepare("UPDATE shares SET expires_at = ?, revoked_at = NULL WHERE id = ? AND user_id = ?")
    .run(expiresAt, id, userId);
  if (Number(result.changes) === 0) return null;
  return findShare(db, id);
}

export function deleteShare(db: DatabaseSync, userId: number, id: string): boolean {
  const result = db.prepare("DELETE FROM shares WHERE id = ? AND user_id = ?").run(id, userId);
  return Number(result.changes) > 0;
}

export function incrementShareDownloads(db: DatabaseSync, id: string): boolean {
  const result = db
    .prepare(
      "UPDATE shares SET downloads = downloads + 1 WHERE id = ? AND (max_downloads IS NULL OR downloads < max_downloads)",
    )
    .run(id);
  return Number(result.changes) > 0;
}

export async function verifyShareCode(share: ShareRow, code: string): Promise<boolean> {
  if (!share.code_hash) return true;
  return verifyPassword(share.code_hash, code);
}

// ---- 分享解锁 Cookie：HMAC 签名，绑定 sid ----

export function shareCookieName(sid: string): string {
  return `carp2_share_${sid}`;
}

function hmac(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export interface ShareCookie {
  value: string;
  maxAgeSeconds: number;
}

export function createShareCookie(secret: string, sid: string, ttlMs = 2 * 3_600_000): ShareCookie {
  const exp = Date.now() + ttlMs;
  const payload = Buffer.from(JSON.stringify({ s: sid, exp })).toString("base64url");
  return { value: `${payload}.${hmac(secret, payload)}`, maxAgeSeconds: Math.floor(ttlMs / 1000) };
}

export function verifyShareCookie(
  secret: string,
  sid: string,
  cookie: string | undefined,
  now = Date.now(),
): boolean {
  if (!cookie) return false;
  const dot = cookie.lastIndexOf(".");
  if (dot <= 0 || dot === cookie.length - 1) return false;
  const payload = cookie.slice(0, dot);
  const signature = cookie.slice(dot + 1);
  const expected = hmac(secret, payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  let claim: unknown;
  try {
    claim = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  if (!claim || typeof claim !== "object") return false;
  const raw = claim as Record<string, unknown>;
  return raw.s === sid && typeof raw.exp === "number" && raw.exp > now;
}
