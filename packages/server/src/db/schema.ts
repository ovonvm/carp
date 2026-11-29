/**
 * 初始 schema（迁移 0001）。
 * 约定：所有时间戳用 ISO8601 UTC 文本；路径用 POSIX 风格的相对路径。
 */
export const INITIAL_SCHEMA_SQL = `
CREATE TABLE roles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  key         TEXT    NOT NULL UNIQUE,
  name        TEXT    NOT NULL,
  is_builtin  INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE role_permissions (
  role_id     INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission  TEXT    NOT NULL,
  PRIMARY KEY (role_id, permission)
);

CREATE TABLE users (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  username             TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash        TEXT    NOT NULL,
  role_id              INTEGER NOT NULL REFERENCES roles(id),
  root_path            TEXT    NOT NULL,
  is_super             INTEGER NOT NULL DEFAULT 0 CHECK (is_super IN (0, 1)),
  status               TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
  created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 超管唯一：部分唯一索引保证全库最多一个 is_super = 1
CREATE UNIQUE INDEX users_single_super ON users (is_super) WHERE is_super = 1;

CREATE TABLE sessions (
  id           TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token   TEXT    NOT NULL,
  created_at   TEXT    NOT NULL,
  expires_at   TEXT    NOT NULL,
  last_seen_at TEXT    NOT NULL,
  ip           TEXT,
  user_agent   TEXT
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expires ON sessions (expires_at);

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE fs_index (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path       TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  is_dir     INTEGER NOT NULL CHECK (is_dir IN (0, 1)),
  size       INTEGER NOT NULL DEFAULT 0,
  mtime_ms   INTEGER NOT NULL DEFAULT 0,
  indexed_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (user_id, path)
);
CREATE INDEX fs_index_parent ON fs_index (user_id, path);

CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT    NOT NULL,
  target     TEXT,
  ip         TEXT,
  detail     TEXT
);
CREATE INDEX audit_log_at ON audit_log (at);

CREATE TABLE jobs (
  id          TEXT    PRIMARY KEY,
  type        TEXT    NOT NULL CHECK (type IN ('upload', 'transcode', 'backup', 'patrol', 'cleanup')),
  status      TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'canceled')),
  progress    REAL    NOT NULL DEFAULT 0,
  payload     TEXT,
  result      TEXT,
  error       TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at  TEXT,
  finished_at TEXT
);
CREATE INDEX jobs_status ON jobs (status, created_at);
`;
