import { randomBytes } from "node:crypto";

export interface PreviewSession {
  id: string;
  userId: number;
  /** 分享页预览时绑定的分享 id；普通预览为 null。 */
  shareId?: string;
  /** 相对用户根目录的 POSIX 路径；分享页预览时相对分享根。 */
  path: string;
  viewerId: string;
  pluginId: string;
  page: string;
  file: {
    name: string;
    ext: string | null;
    size: number;
    mtime: string;
  };
  createdAt: number;
  expiresAt: number;
}

export const PREVIEW_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** 内存预览会话：短期授权，不复制文件；重启即失效。 */
export class PreviewSessionStore {
  private readonly sessions = new Map<string, PreviewSession>();

  create(input: Omit<PreviewSession, "id" | "createdAt" | "expiresAt">): PreviewSession {
    this.sweep();
    const now = Date.now();
    const session: PreviewSession = {
      ...input,
      id: randomBytes(18).toString("base64url"),
      createdAt: now,
      expiresAt: now + PREVIEW_SESSION_TTL_MS,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string): PreviewSession | null {
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(id);
      return null;
    }
    return session;
  }

  close(id: string, userId?: number): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    if (userId !== undefined && session.userId !== userId) return false;
    this.sessions.delete(id);
    return true;
  }

  clearUser(userId: number): void {
    for (const [id, session] of this.sessions) {
      if (session.userId === userId) this.sessions.delete(id);
    }
  }

  private sweep(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id);
    }
  }
}

export const previewSessions = new PreviewSessionStore();
