/**
 * 迁移 0002：M2 文件管理所需表。
 * - fs_index 重建：增加 parent，便于按目录聚合；索引只是搜索/配额的派生数据，可随时重建。
 * - trash / favorites / upload_sessions / user_usage。
 */
export const MIGRATION_2_SQL = `
DROP TABLE IF EXISTS fs_index;

CREATE TABLE fs_index (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path       TEXT    NOT NULL,
  parent     TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  is_dir     INTEGER NOT NULL CHECK (is_dir IN (0, 1)),
  size       INTEGER NOT NULL DEFAULT 0,
  mtime_ms   INTEGER NOT NULL DEFAULT 0,
  indexed_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (user_id, path)
);
CREATE INDEX fs_index_parent ON fs_index (user_id, parent);
CREATE INDEX fs_index_name ON fs_index (user_id, name);

CREATE TABLE trash (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  origin_path   TEXT    NOT NULL,
  recycled_name TEXT    NOT NULL,
  size          INTEGER NOT NULL DEFAULT 0,
  is_dir        INTEGER NOT NULL CHECK (is_dir IN (0, 1)),
  deleted_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (user_id, recycled_name)
);
CREATE INDEX trash_user ON trash (user_id, deleted_at);

CREATE TABLE favorites (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path       TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (user_id, path)
);

CREATE TABLE upload_sessions (
  id          TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_path TEXT    NOT NULL,
  size        INTEGER NOT NULL,
  chunk_size  INTEGER NOT NULL,
  received    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX upload_sessions_user ON upload_sessions (user_id, updated_at);

CREATE TABLE user_usage (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  bytes      INTEGER NOT NULL DEFAULT 0,
  files      INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`;
