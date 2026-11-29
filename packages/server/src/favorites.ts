import type { DatabaseSync } from "node:sqlite";

export interface FavoriteView {
  uid: string | null;
  path: string;
  name: string;
  kind: "dir" | "file" | null;
  size: number | null;
  createdAt: string;
  /** 索引里还能找到该文件；false 表示可能在外部被删掉了。 */
  exists: boolean;
}

interface FavoriteRow {
  path: string;
  uid: string | null;
  created_at: string;
  idx_path: string | null;
  is_dir: number | null;
  size: number | null;
}

export function listFavorites(db: DatabaseSync, userId: number): FavoriteView[] {
  const rows = db
    .prepare(
      `SELECT f.path, f.uid, f.created_at,
              i.path AS idx_path, i.is_dir, i.size
         FROM favorites f
         LEFT JOIN fs_index i ON i.user_id = f.user_id
           AND ((f.uid IS NOT NULL AND i.uid = f.uid) OR (f.uid IS NULL AND i.path = f.path))
        WHERE f.user_id = ?
        ORDER BY f.created_at DESC`,
    )
    .all(userId) as unknown as FavoriteRow[];
  return rows.map((row) => {
    // 有 uid 时以索引的当前路径为准；索引不存在时保留旧路径并标记失效。
    const exists = row.idx_path !== null;
    const display = row.idx_path ?? row.path;
    return {
      uid: row.uid,
      path: display,
      name: display.split("/").pop() ?? display,
      kind: row.is_dir === null ? null : row.is_dir === 1 ? "dir" : "file",
      size: row.size,
      createdAt: row.created_at,
      exists,
    };
  });
}

export function addFavorite(
  db: DatabaseSync,
  userId: number,
  relPath: string,
  uid: string | null = null,
): void {
  // 同一 uid 只能收藏一次；兼容旧的「同路径」唯一约束。
  if (uid) {
    db.prepare("DELETE FROM favorites WHERE user_id = ? AND uid = ? AND path <> ?").run(
      userId,
      uid,
      relPath,
    );
  }
  db.prepare("INSERT OR IGNORE INTO favorites (user_id, path, uid) VALUES (?, ?, ?)").run(
    userId,
    relPath,
    uid,
  );
}

export function removeFavorite(
  db: DatabaseSync,
  userId: number,
  relPath: string,
  uid?: string | null,
): boolean {
  const result = uid
    ? db.prepare("DELETE FROM favorites WHERE user_id = ? AND uid = ?").run(userId, uid)
    : db.prepare("DELETE FROM favorites WHERE user_id = ? AND path = ?").run(userId, relPath);
  return Number(result.changes) > 0;
}
