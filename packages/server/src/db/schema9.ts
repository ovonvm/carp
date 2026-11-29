/**
 * 迁移 v9：账号标识与注销冷静期。
 * - email/phone 各自唯一（NULL 允许），用于注册与登录。
 * - deletion_requested_at 记录注销申请时间，满 3 天后由清理任务删除。
 */
export const MIGRATION_9_SQL = `
ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN phone TEXT;
ALTER TABLE users ADD COLUMN deletion_requested_at TEXT;

CREATE UNIQUE INDEX users_email ON users (email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX users_phone ON users (phone) WHERE phone IS NOT NULL;
`;
