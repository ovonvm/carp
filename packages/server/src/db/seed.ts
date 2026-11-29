import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_ROLE_PERMISSIONS, ROLE_LABELS, ROLES } from "@carp2/shared";

/**
 * 内置角色与权限种子：幂等执行（可重复跑）。
 * 权限变更只影响默认值；用户自定义权限不在 M1 范围内。
 */
export function seedRoles(db: DatabaseSync): void {
  const upsertRole = db.prepare(
    "INSERT INTO roles (key, name, is_builtin) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET name = excluded.name",
  );
  const findRole = db.prepare("SELECT id FROM roles WHERE key = ?");
  const insertPermission = db.prepare(
    "INSERT OR IGNORE INTO role_permissions (role_id, permission) VALUES (?, ?)",
  );

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const role of ROLES) {
      upsertRole.run(role, ROLE_LABELS[role]);
      const row = findRole.get(role) as { id: number } | undefined;
      if (!row) throw new Error(`角色种子失败：${role}`);
      for (const permission of DEFAULT_ROLE_PERMISSIONS[role]) {
        insertPermission.run(row.id, permission);
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** 设置项的读取（缺失返回 null）。 */
export function getSetting(db: DatabaseSync, key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
  ).run(key, value);
}

/** 是否已完成初始化（存在任意用户即视为已初始化）。 */
export function isSetupCompleted(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number };
  return row.count > 0;
}
