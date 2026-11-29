/**
 * 迁移 0003：M3 分享。
 * 分享只存元数据，不复制文件；path 是相对分享者用户根的路径。
 */
export const MIGRATION_3_SQL = `
CREATE TABLE shares (
  id             TEXT    PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path           TEXT    NOT NULL,
  is_dir         INTEGER NOT NULL CHECK (is_dir IN (0, 1)),
  code_hash      TEXT,
  expires_at     INTEGER,
  allow_download INTEGER NOT NULL DEFAULT 1 CHECK (allow_download IN (0, 1)),
  max_downloads  INTEGER,
  downloads      INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX shares_user ON shares (user_id, created_at);
CREATE INDEX shares_expires ON shares (expires_at);
`;
