/**
 * 迁移 v4：任务中心扩展。
 * jobs 表在 v1 已建（type/status/progress/payload/result/error/时间戳），
 * 这里只补「谁触发、展示标题、最后更新时间」以及列表查询索引。
 */
export const MIGRATION_4_SQL = `
ALTER TABLE jobs ADD COLUMN actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE jobs ADD COLUMN title TEXT;
ALTER TABLE jobs ADD COLUMN updated_at TEXT;

CREATE INDEX IF NOT EXISTS jobs_type_status ON jobs (type, status, created_at);
`;
