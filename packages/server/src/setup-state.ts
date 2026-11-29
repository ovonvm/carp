import type { DatabaseSync } from "node:sqlite";
import { countUsers } from "./auth/users.js";

/** 初始化完成的持久标记；不能只依赖 users 数量，否则用户被清空后会重新开放 /setup。 */
export const SETUP_COMPLETE_KEY = "setup.completed_at";

function readMarker(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SETUP_COMPLETE_KEY) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

/**
 * 新库首次启动时为 false；已有用户的旧库会自动补写标记，避免升级后重新开放初始化。
 * 标记一旦写入，即使用户被全部删除，/setup 也不会再次开放。
 */
export function isSetupComplete(db: DatabaseSync): boolean {
  if (readMarker(db)) return true;
  if (countUsers(db) === 0) return false;
  markSetupComplete(db);
  return true;
}

export function isSetupRequired(db: DatabaseSync): boolean {
  return !isSetupComplete(db);
}

export function markSetupComplete(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  ).run(SETUP_COMPLETE_KEY, new Date().toISOString());
}
