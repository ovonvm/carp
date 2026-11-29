import { createHash, randomBytes } from "node:crypto";

/** 文本编辑会话上限：只允许小文本，避免把大文件塞进浏览器。 */
export const EDIT_TEXT_MAX_BYTES = 256 * 1024;

export const EDIT_SESSION_TTL_MS = 30 * 60 * 1000;

export interface EditSessionRecord {
  id: string;
  userId: number;
  path: string;
  name: string;
  createdAt: number;
  expiresAt: number;
}

/** 会话只存在内存，重启即失效；文件本身不复制。 */
export class EditSessionStore {
  private readonly sessions = new Map<string, EditSessionRecord>();

  create(userId: number, path: string, name: string, now = Date.now()): EditSessionRecord {
    this.prune(now);
    const record: EditSessionRecord = {
      id: randomBytes(18).toString("base64url"),
      userId,
      path,
      name,
      createdAt: now,
      expiresAt: now + EDIT_SESSION_TTL_MS,
    };
    this.sessions.set(record.id, record);
    return record;
  }

  get(id: string, userId: number, now = Date.now()): EditSessionRecord | null {
    const record = this.sessions.get(id);
    if (!record) return null;
    if (record.expiresAt <= now) {
      this.sessions.delete(id);
      return null;
    }
    return record.userId === userId ? record : null;
  }

  touch(id: string, now = Date.now()): void {
    const record = this.sessions.get(id);
    if (record) record.expiresAt = now + EDIT_SESSION_TTL_MS;
  }

  close(id: string, userId: number): boolean {
    const record = this.sessions.get(id);
    if (!record || record.userId !== userId) return false;
    return this.sessions.delete(id);
  }

  clearUser(userId: number): void {
    for (const [id, record] of this.sessions) {
      if (record.userId === userId) this.sessions.delete(id);
    }
  }

  private prune(now: number): void {
    for (const [id, record] of this.sessions) {
      if (record.expiresAt <= now) this.sessions.delete(id);
    }
  }
}

export const editSessions = new EditSessionStore();

export function sha256Of(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}
