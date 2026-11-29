/**
 * 迁移 0013：用户昵称与头像。
 *
 * nickname 只用于展示，允许为空、允许重复；登录仍用唯一的 username。
 * avatar 保存 data/avatars/ 下的文件名，头像版本随 avatar_updated_at 变化。
 */
export const MIGRATION_13_SQL = `
ALTER TABLE users ADD COLUMN nickname TEXT;
ALTER TABLE users ADD COLUMN avatar TEXT;
ALTER TABLE users ADD COLUMN avatar_updated_at TEXT;
`;
