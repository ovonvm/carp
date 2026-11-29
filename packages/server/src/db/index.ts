import { DatabaseSync } from "node:sqlite";
import { migrate } from "./migrate.js";
import { seedRoles } from "./seed.js";

/**
 * 数据库连接：WAL + 外键 + 5s 忙等；打开后自动迁移与角色种子。
 * 单进程单连接（node:sqlite 是同步 API，M1 不引连接池）。
 */
export function openDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  migrate(db);
  seedRoles(db);
  return db;
}
