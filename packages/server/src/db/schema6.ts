/** v6：用户级配额（0 表示沿用全局默认）。 */
export const MIGRATION_6_SQL = `
ALTER TABLE users ADD COLUMN quota_bytes INTEGER NOT NULL DEFAULT 0;
`;
