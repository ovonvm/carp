/**
 * 迁移 v7：任务中心新增「转换格式」任务。
 * SQLite 不能改 CHECK 约束，按官方做法重建 jobs 表并拷贝数据。
 */
export const MIGRATION_7_SQL = `
CREATE TABLE jobs_new (
  id          TEXT    PRIMARY KEY,
  type        TEXT    NOT NULL CHECK (type IN ('upload', 'transcode', 'convert', 'backup', 'patrol', 'cleanup')),
  status      TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'canceled')),
  progress    REAL    NOT NULL DEFAULT 0,
  payload     TEXT,
  result      TEXT,
  error       TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at  TEXT,
  finished_at TEXT,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title       TEXT,
  updated_at  TEXT
);

INSERT INTO jobs_new (id, type, status, progress, payload, result, error, created_at, started_at, finished_at, actor_id, title, updated_at)
SELECT id, type, status, progress, payload, result, error, created_at, started_at, finished_at, actor_id, title, updated_at FROM jobs;

DROP TABLE jobs;
ALTER TABLE jobs_new RENAME TO jobs;

CREATE INDEX jobs_status ON jobs (status, created_at);
CREATE INDEX jobs_type_status ON jobs (type, status, created_at);
`;
