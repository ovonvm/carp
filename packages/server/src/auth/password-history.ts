import type { DatabaseSync } from "node:sqlite";
import { verifyPassword } from "./password.js";

/** 只保留最近 5 个旧密码哈希。 */
export function recordPasswordHistory(db: DatabaseSync, userId: number, passwordHash: string): void {
  db.prepare("INSERT INTO password_history (user_id, password_hash) VALUES (?, ?)").run(
    userId,
    passwordHash,
  );
  db.prepare(
    `DELETE FROM password_history
     WHERE user_id = ?
       AND id NOT IN (
         SELECT id FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT 5
       )`,
  ).run(userId, userId);
}

/** 新密码不能命中最近 5 个旧密码。 */
export async function isPasswordReused(
  db: DatabaseSync,
  userId: number,
  password: string,
): Promise<boolean> {
  const rows = db
    .prepare("SELECT password_hash FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT 5")
    .all(userId) as unknown as { password_hash: string }[];
  for (const row of rows) {
    if (await verifyPassword(row.password_hash, password)) return true;
  }
  return false;
}
