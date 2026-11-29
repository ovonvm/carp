export const MIGRATION_5_SQL = `
CREATE TABLE media_cache (
  cache_key    TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path         TEXT NOT NULL,
  source_size  INTEGER NOT NULL,
  source_mtime INTEGER NOT NULL,
  mode         TEXT NOT NULL,
  profile      TEXT NOT NULL,
  dir          TEXT NOT NULL,
  bytes        INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL CHECK (status IN ('building', 'ready', 'failed')),
  error        TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX media_cache_user ON media_cache (user_id, path);
CREATE INDEX media_cache_used ON media_cache (last_used_at);
`;
