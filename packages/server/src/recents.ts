import type { DatabaseSync } from "node:sqlite";

/** 「最近」列表上限：每个用户只保留最近打开的 200 条。 */
export const RECENT_LIMIT = 200;

export interface RecentView {
  uid: string | null;
  path: string;
  name: string;
  kind: "dir" | "file";
  size: number;
  openedAt: string;
  /** 索引里还能找到该文件；false 表示可能已在外部被删掉。 */
  exists: boolean;
}

interface RecentRow {
  path: string;
  uid: string | null;
  name: string;
  is_dir: number;
  size: number;
  opened_at: string;
  idx_path: string | null;
}

export function recordRecent(
  db: DatabaseSync,
  userId: number,
  input: { path: string; uid?: string | null; name: string; isDir: boolean; size: number },
): void {
  const uid = input.uid ?? null;
  // 同一稳定身份只保留一条；文件改名后旧 path 记录被替换，而不是并列堆积。
  if (uid) {
    db.prepare("DELETE FROM recent_files WHERE user_id = ? AND uid = ? AND path <> ?").run(
      userId,
      uid,
      input.path,
    );
  }
  db.prepare(
    `INSERT INTO recent_files (user_id, path, uid, name, is_dir, size, opened_at)
     VALUES (?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT (user_id, path) DO UPDATE SET
       uid = excluded.uid,
       name = excluded.name,
       is_dir = excluded.is_dir,
       size = excluded.size,
       opened_at = excluded.opened_at`,
  ).run(userId, input.path, uid, input.name, input.isDir ? 1 : 0, input.size);

  // 超出上限时删除最旧的记录。
  db.prepare(
    `DELETE FROM recent_files
      WHERE user_id = ? AND id NOT IN (
        SELECT id FROM recent_files WHERE user_id = ? ORDER BY opened_at DESC LIMIT ?
      )`,
  ).run(userId, userId, RECENT_LIMIT);
}

export function listRecent(db: DatabaseSync, userId: number): RecentView[] {
  const rows = db
    .prepare(
      `SELECT r.path, r.uid, r.name, r.is_dir, r.size, r.opened_at, i.path AS idx_path
         FROM recent_files r
         LEFT JOIN fs_index i ON i.user_id = r.user_id
           AND ((r.uid IS NOT NULL AND i.uid = r.uid) OR (r.uid IS NULL AND i.path = r.path))
        WHERE r.user_id = ?
        ORDER BY r.opened_at DESC`,
    )
    .all(userId) as unknown as RecentRow[];
  return rows.map((row) => {
    const exists = row.idx_path !== null;
    const display = row.idx_path ?? row.path;
    return {
      uid: row.uid,
      path: display,
      name: row.idx_path ? (display.split("/").pop() ?? row.name) : row.name,
      kind: row.is_dir ? "dir" : "file",
      size: row.size,
      openedAt: row.opened_at,
      exists,
    };
  });
}

/** 清空最近记录；传 path/uid 时只删除单条。 */
export function clearRecent(
  db: DatabaseSync,
  userId: number,
  target?: { path?: string; uid?: string | null },
): number {
  if (target?.uid) {
    return Number(
      db.prepare("DELETE FROM recent_files WHERE user_id = ? AND uid = ?").run(userId, target.uid)
        .changes,
    );
  }
  if (target?.path !== undefined) {
    return Number(
      db.prepare("DELETE FROM recent_files WHERE user_id = ? AND path = ?").run(userId, target.path)
        .changes,
    );
  }
  return Number(db.prepare("DELETE FROM recent_files WHERE user_id = ?").run(userId).changes);
}
