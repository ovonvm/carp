import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/**
 * 会话：Cookie 里只放随机 token，库里存它的 SHA-256，泄库也拿不到可用的 token。
 * 会话为绝对有效期（不因访问自动续命），与已确认决策一致。
 */

export interface SessionRow {
  id: string;
  user_id: number;
  csrf_token: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  ip?: string | null;
  user_agent?: string | null;
}

export interface CreatedSession {
  token: string;
  csrfToken: string;
  expiresAt: Date;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createSession(
  db: DatabaseSync,
  userId: number,
  ttlMs: number,
  meta: { ip?: string; userAgent?: string } = {},
): CreatedSession {
  const token = randomBytes(32).toString("base64url");
  const csrfToken = randomBytes(24).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);

  db.prepare(
    `INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at, last_seen_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    hashToken(token),
    userId,
    csrfToken,
    now.toISOString(),
    expiresAt.toISOString(),
    now.toISOString(),
    meta.ip ?? null,
    meta.userAgent ?? null,
  );

  return { token, csrfToken, expiresAt };
}

/** 查会话；过期或闲置超时即删除并返回 null。 */
export function findSession(db: DatabaseSync, token: string, idleMs = 30 * 60 * 1000): SessionRow | null {
  if (!token) return null;
  const id = hashToken(token);
  const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  if (!row) return null;
  const now = Date.now();
  if (new Date(row.expires_at).getTime() <= now) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    return null;
  }
  if (new Date(row.last_seen_at).getTime() + idleMs <= now) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    return null;
  }
  db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  return row;
}

export function deleteSession(db: DatabaseSync, token: string): void {
  if (!token) return;
  db.prepare("DELETE FROM sessions WHERE id = ?").run(hashToken(token));
}

export function deleteSessionsOfUser(db: DatabaseSync, userId: number): void {
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

export interface SessionInfo {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
}

export function listSessionsOfUser(db: DatabaseSync, userId: number): SessionInfo[] {
  const rows = db
    .prepare(
      "SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC",
    )
    .all(userId, new Date().toISOString()) as unknown as SessionRow[];
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    ip: row.ip ?? null,
    userAgent: row.user_agent ?? null,
  }));
}

export function deleteSessionById(db: DatabaseSync, userId: number, id: string): boolean {
  const result = db.prepare("DELETE FROM sessions WHERE id = ? AND user_id = ?").run(id, userId);
  return Number(result.changes) > 0;
}

export function deleteOtherSessions(db: DatabaseSync, userId: number, keepId: string): number {
  const result = db.prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?").run(userId, keepId);
  return Number(result.changes);
}

export function purgeExpiredSessions(db: DatabaseSync): number {
  const result = db
    .prepare("DELETE FROM sessions WHERE expires_at <= ?")
    .run(new Date().toISOString());
  return Number(result.changes);
}
