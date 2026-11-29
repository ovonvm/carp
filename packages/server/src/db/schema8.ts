/**
 * 迁移 v8：最近访问。记录用户最近打开的文件/文件夹，供「最近」页复用。
 * 同一用户同一路径只保留一条，打开时间按倒序排列。
 */
export const MIGRATION_8_SQL = `
CREATE TABLE recent_files (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path      TEXT    NOT NULL,
  name      TEXT    NOT NULL,
  is_dir    INTEGER NOT NULL DEFAULT 0,
  size      INTEGER NOT NULL DEFAULT 0,
  opened_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (user_id, path)
);

CREATE INDEX recent_files_user ON recent_files (user_id, opened_at DESC);
`;
