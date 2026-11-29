import type { Router } from "../http/router.js";
import type { AuditPage, AuditItem } from "@carp2/shared";
import { auditActionLabel } from "@carp2/shared";
import { HttpError, sendOk } from "../http/respond.js";
import { requireAuth, requireCsrf, requireSuper } from "../http/auth.js";
import { deleteAudit } from "../audit.js";
import type { AppDeps } from "../context.js";

interface AuditRow {
  id: number;
  action: string;
  user_id: number | null;
  username: string | null;
  target: string | null;
  ip: string | null;
  detail: string | null;
  at: string;
}

function parseDetail(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : { value: parsed };
  } catch {
    return { value };
  }
}

function positiveInt(value: string | null, fallback: number, max: number): number {
  const parsed = Number(value ?? "");
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(Math.floor(parsed), max);
}

function isoOrNull(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, "bad_request", "时间格式不正确");
  return date.toISOString();
}

function parseAuditFilters(searchParams: URLSearchParams): Omit<AuditQuery, "page" | "pageSize"> {
  const action = searchParams.get("action")?.trim() || null;
  const userRaw = searchParams.get("userId")?.trim();
  const userId = userRaw ? Number(userRaw) : null;
  if (userRaw && (userId === null || !Number.isInteger(userId) || userId <= 0)) {
    throw new HttpError(400, "bad_request", "用户参数不正确");
  }
  return {
    action,
    userId,
    from: isoOrNull(searchParams.get("from")),
    to: isoOrNull(searchParams.get("to")),
  };
}

function toItem(row: AuditRow): AuditItem {
  return {
    id: row.id,
    action: row.action,
    label: auditActionLabel(row.action),
    userId: row.user_id,
    username: row.username,
    target: row.target,
    ip: row.ip,
    detail: parseDetail(row.detail),
    createdAt: row.at,
  };
}

export interface AuditQuery {
  page: number;
  pageSize: number;
  action?: string | null;
  userId?: number | null;
  from?: string | null;
  to?: string | null;
}

export function queryAudit(db: AppDeps["db"], query: AuditQuery): AuditPage {
  const page = query.page;
  const pageSize = query.pageSize;
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  if (query.action) {
    where.push("a.action = $action");
    params.action = query.action;
  }
  if (query.userId) {
    where.push("a.user_id = $userId");
    params.userId = query.userId;
  }
  if (query.from) {
    where.push("a.at >= $from");
    params.from = query.from;
  }
  if (query.to) {
    where.push("a.at <= $to");
    params.to = query.to;
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const totalRow = db.prepare(`SELECT COUNT(*) AS total FROM audit_log a ${clause}`).get(params) as { total: number };
  const total = Number(totalRow.total);
  const items = db
    .prepare(
      `SELECT a.id, a.action, a.user_id, u.username, a.target, a.ip, a.detail, a.at
       FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
       ${clause}
       ORDER BY a.id DESC LIMIT $limit OFFSET $offset`,
    )
    .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as unknown as AuditRow[];
  return { items: items.map(toItem), total, page, pageSize };
}

export function registerAuditRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/admin/audit", (ctx) => {
    const auth = requireAuth(deps.db, ctx.req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    const page = positiveInt(ctx.url.searchParams.get("page"), 1, 100000);
    const pageSize = positiveInt(ctx.url.searchParams.get("pageSize"), 50, 200);

    const data = queryAudit(deps.db, { page, pageSize, ...parseAuditFilters(ctx.url.searchParams) });
    sendOk(ctx.res, data);
  });

  router.delete("/api/admin/audit", (ctx) => {
    const auth = requireAuth(deps.db, ctx.req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(ctx.req, auth);
    const filters = parseAuditFilters(ctx.url.searchParams);
    let deleted = 0;
    // 删除与“清空审计”留痕必须同一事务：否则删完后写日志失败会没有操作记录。
    deps.db.exec("BEGIN IMMEDIATE");
    try {
      deleted = deleteAudit(deps.db, filters);
      deps.db
        .prepare("INSERT INTO audit_log (user_id, action, target, ip, detail) VALUES (?, ?, ?, ?, ?)")
        .run(
          auth.user.id,
          "audit.clear",
          filters.action ?? null,
          ctx.ip,
          JSON.stringify({ deleted, filters }),
        );
      deps.db.exec("COMMIT");
    } catch (error) {
      deps.db.exec("ROLLBACK");
      throw error;
    }
    deps.log.info(`清空审计日志：${deleted} 条（操作者 ${auth.user.username}）`);
    sendOk(ctx.res, { deleted });
  });
}
