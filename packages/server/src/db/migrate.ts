import type { DatabaseSync } from "node:sqlite";
import { INITIAL_SCHEMA_SQL } from "./schema.js";
import { MIGRATION_2_SQL } from "./schema2.js";
import { MIGRATION_3_SQL } from "./schema3.js";
import { MIGRATION_4_SQL } from "./schema4.js";
import { MIGRATION_5_SQL } from "./schema5.js";
import { MIGRATION_6_SQL } from "./schema6.js";
import { MIGRATION_7_SQL } from "./schema7.js";
import { MIGRATION_8_SQL } from "./schema8.js";
import { MIGRATION_9_SQL } from "./schema9.js";
import { MIGRATION_10_SQL } from "./schema10.js";
import { MIGRATION_11_SQL } from "./schema11.js";
import { MIGRATION_12_SQL } from "./schema12.js";
import { MIGRATION_13_SQL } from "./schema13.js";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** 迁移只增不改：已发布的迁移永远不要编辑，改结构请追加新版本。 */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "init", sql: INITIAL_SCHEMA_SQL },
  { version: 2, name: "files", sql: MIGRATION_2_SQL },
  { version: 3, name: "shares", sql: MIGRATION_3_SQL },
  { version: 4, name: "jobs", sql: MIGRATION_4_SQL },
  { version: 5, name: "media", sql: MIGRATION_5_SQL },
  { version: 6, name: "quota", sql: MIGRATION_6_SQL },
  { version: 7, name: "jobs-convert", sql: MIGRATION_7_SQL },
  { version: 8, name: "recent", sql: MIGRATION_8_SQL },
  { version: 9, name: "identity", sql: MIGRATION_9_SQL },
  { version: 10, name: "security", sql: MIGRATION_10_SQL },
  { version: 11, name: "file-identity", sql: MIGRATION_11_SQL },
  { version: 12, name: "action-idempotency", sql: MIGRATION_12_SQL },
  { version: 13, name: "profile", sql: MIGRATION_13_SQL },
];

const MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  applied_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
`;

/** 顺序执行未应用的迁移，返回本次实际执行到的版本号。 */
export function migrate(db: DatabaseSync): number[] {
  db.exec(MIGRATIONS_TABLE_SQL);
  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map(
      (row) => row.version,
    ),
  );

  const executed: number[] = [];
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations (version, name) VALUES (?, ?)").run(
        migration.version,
        migration.name,
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    executed.push(migration.version);
  }
  return executed;
}
