import type { DatabaseSync } from "node:sqlite";

export interface AuditInput {
  action: string;
  userId?: number | null;
  target?: string | null;
  ip?: string | null;
  detail?: unknown;
}

/** 写审计日志；审计失败不影响主流程。 */
export function writeAudit(db: DatabaseSync, input: AuditInput): void {
  try {
    db.prepare("INSERT INTO audit_log (user_id, action, target, ip, detail) VALUES (?, ?, ?, ?, ?)").run(
      input.userId ?? null,
      input.action,
      input.target ?? null,
      input.ip ?? null,
      input.detail === undefined || input.detail === null ? null : JSON.stringify(input.detail),
    );
  } catch {
    /* 审计不应阻断业务 */
  }
}

export interface AuditFilter {
  action?: string | null;
  userId?: number | null;
  from?: string | null;
  to?: string | null;
}

/** 按条件删除审计日志，返回删除条数；空条件表示清空全部。 */
export function deleteAudit(db: DatabaseSync, filter: AuditFilter = {}): number {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.action) {
    where.push("action = ?");
    params.push(filter.action);
  }
  if (filter.userId) {
    where.push("user_id = ?");
    params.push(filter.userId);
  }
  if (filter.from) {
    where.push("at >= ?");
    params.push(filter.from);
  }
  if (filter.to) {
    where.push("at <= ?");
    params.push(filter.to);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const result = db.prepare(`DELETE FROM audit_log ${clause}`).run(...params);
  return Number(result.changes ?? 0);
}

/** 清理超过保留期的审计日志（默认 7 天）。 */
export function pruneAuditLog(db: DatabaseSync, retentionDays = 7, now = Date.now()): number {
  const cutoff = new Date(now - retentionDays * 86_400_000).toISOString();
  const result = db.prepare("DELETE FROM audit_log WHERE at < ?").run(cutoff);
  return Number(result.changes ?? 0);
}
