/**
 * 迁移 0011：稳定文件身份 + 可靠传输 + 分享生命周期。
 *
 * 设计原则：
 * - fs_index.uid 是文件/目录的稳定身份；path 只是「当前名字」。
 * - 收藏、最近、分享、回收站都引用 uid，重命名/移动后仍能找回。
 * - 分享显式记录 revoked_at；expires_at=0 的历史哨兵迁移为 revoked。
 * - 上传会话记录冲突策略、已收分片位图、校验和与完成结果，使 complete 可幂等重试。
 */
export const MIGRATION_11_SQL = `
ALTER TABLE fs_index ADD COLUMN uid TEXT;
ALTER TABLE shares ADD COLUMN uid TEXT;
ALTER TABLE favorites ADD COLUMN uid TEXT;
ALTER TABLE recent_files ADD COLUMN uid TEXT;
ALTER TABLE trash ADD COLUMN uid TEXT;
ALTER TABLE trash ADD COLUMN uid_map TEXT;

ALTER TABLE shares ADD COLUMN revoked_at INTEGER;

ALTER TABLE upload_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'reject';
ALTER TABLE upload_sessions ADD COLUMN chunks TEXT NOT NULL DEFAULT '[]';
ALTER TABLE upload_sessions ADD COLUMN chunk_hashes TEXT NOT NULL DEFAULT '{}';
ALTER TABLE upload_sessions ADD COLUMN checksum TEXT;
ALTER TABLE upload_sessions ADD COLUMN fingerprint TEXT;
ALTER TABLE upload_sessions ADD COLUMN completed_at TEXT;
ALTER TABLE upload_sessions ADD COLUMN result_path TEXT;

-- 旧分享用 expires_at=0 表示「已撤销」，迁移为显式 revoked_at。
UPDATE shares SET revoked_at = 0, expires_at = NULL WHERE expires_at = 0;

-- 已有索引条目补稳定 uid。
UPDATE fs_index
SET uid = lower(hex(randomblob(16)))
WHERE uid IS NULL;

-- 已有分享/收藏/最近尽量按路径回填 uid；找不到的保持 NULL，读取时再按路径兜底。
UPDATE shares
SET uid = (
  SELECT i.uid FROM fs_index i
  WHERE i.user_id = shares.user_id AND i.path = shares.path
  LIMIT 1
)
WHERE uid IS NULL;

UPDATE favorites
SET uid = (
  SELECT i.uid FROM fs_index i
  WHERE i.user_id = favorites.user_id AND i.path = favorites.path
  LIMIT 1
)
WHERE uid IS NULL;

UPDATE recent_files
SET uid = (
  SELECT i.uid FROM fs_index i
  WHERE i.user_id = recent_files.user_id AND i.path = recent_files.path
  LIMIT 1
)
WHERE uid IS NULL;

-- 回收站条目在索引里的路径已经不存在；uid 保持 NULL，恢复时再分配/恢复。
CREATE UNIQUE INDEX fs_index_uid ON fs_index (user_id, uid) WHERE uid IS NOT NULL;
CREATE INDEX shares_uid ON shares (user_id, uid);
CREATE INDEX favorites_uid ON favorites (user_id, uid);
CREATE INDEX recent_files_uid ON recent_files (user_id, uid);
CREATE INDEX trash_uid ON trash (user_id, uid);
CREATE INDEX upload_sessions_completed ON upload_sessions (user_id, completed_at);
`;
