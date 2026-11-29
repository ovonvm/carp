/**
 * 迁移 0012：文件动作幂等键。
 *
 * 客户端可用 requestId 重试同一批文件动作；同用户、同 key 的重试直接返回
 * 第一次的结果，避免网络超时后重复创建/移动/删除。input_hash 保证同一个
 * key 不会被不同参数复用。
 */
export const MIGRATION_12_SQL = `
CREATE TABLE IF NOT EXISTS file_action_requests (
  user_id    INTEGER NOT NULL,
  request_id TEXT    NOT NULL,
  op         TEXT    NOT NULL,
  input_hash TEXT    NOT NULL,
  result     TEXT    NOT NULL,
  created_at TEXT    NOT NULL,
  PRIMARY KEY (user_id, request_id)
);

CREATE INDEX IF NOT EXISTS file_action_requests_created
  ON file_action_requests (created_at);
`;
