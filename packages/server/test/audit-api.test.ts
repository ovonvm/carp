import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { createUser } from "../src/auth/users.js";
import { queryAudit } from "../src/routes/audit.js";
import { deleteAudit } from "../src/audit.js";

const dirs: string[] = [];

function makeDb() {
  const dir = join(".carp2-dev", `audit-api-test-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  const db = openDatabase(join(dir, "test.db"));
  const userId = createUser(db, {
    username: "audituser",
    passwordHash: "x",
    role: "standard",
    rootPath: "audituser",
  });
  return { db, userId, dir };
}

function insert(db: ReturnType<typeof makeDb>["db"], userId: number, action: string, at: string, detail?: string) {
  db.prepare("INSERT INTO audit_log (at, user_id, action, target, ip, detail) VALUES (?, ?, ?, ?, ?, ?)").run(
    at,
    userId,
    action,
    "target-x",
    "127.0.0.1",
    detail ?? null,
  );
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("queryAudit", () => {
  it("按时间倒序返回并带中文标签", () => {
    const { db, userId } = makeDb();
    insert(db, userId, "auth.login", "2026-01-01T00:00:00Z");
    insert(db, userId, "fs.delete", "2026-01-02T00:00:00Z", '{"path":"a.txt"}');
    const page = queryAudit(db, { page: 1, pageSize: 50 });
    expect(page.total).toBe(2);
    expect(page.items[0]?.action).toBe("fs.delete");
    expect(page.items[0]?.label).toBe("删除");
    expect(page.items[0]?.detail).toEqual({ path: "a.txt" });
    expect(page.items[1]?.label).toBe("登录");
    expect(page.items[0]?.username).toBe("audituser");
    db.close();
  });

  it("支持动作、用户与时间筛选", () => {
    const { db, userId } = makeDb();
    insert(db, userId, "auth.login", "2026-01-01T00:00:00Z");
    insert(db, userId, "fs.mkdir", "2026-02-01T00:00:00Z");
    expect(queryAudit(db, { page: 1, pageSize: 10, action: "fs.mkdir" }).items).toHaveLength(1);
    expect(queryAudit(db, { page: 1, pageSize: 10, userId }).items).toHaveLength(2);
    expect(queryAudit(db, { page: 1, pageSize: 10, from: "2026-01-15T00:00:00.000Z" }).items).toHaveLength(1);
    expect(queryAudit(db, { page: 1, pageSize: 10, action: "nope" }).items).toHaveLength(0);
    db.close();
  });

  it("deleteAudit 按筛选删除并返回条数", () => {
    const { db, userId } = makeDb();
    insert(db, userId, "auth.login", "2026-01-01T00:00:00Z");
    insert(db, userId, "fs.mkdir", "2026-02-01T00:00:00Z");
    insert(db, userId, "fs.delete", "2026-03-01T00:00:00Z");

    expect(deleteAudit(db, { action: "fs.mkdir" })).toBe(1);
    expect(queryAudit(db, { page: 1, pageSize: 10 }).total).toBe(2);
    expect(deleteAudit(db, { userId })).toBe(2);
    expect(queryAudit(db, { page: 1, pageSize: 10 }).total).toBe(0);
    db.close();
  });

  it("分页与非法 detail 容错", () => {
    const { db, userId } = makeDb();
    for (let i = 0; i < 5; i += 1) {
      insert(db, userId, "auth.login", `2026-03-0${i + 1}T00:00:00Z`, "not-json");
    }
    const page2 = queryAudit(db, { page: 2, pageSize: 2 });
    expect(page2.items).toHaveLength(2);
    expect(page2.items[0]?.detail).toEqual({ value: "not-json" });
    expect(page2.page).toBe(2);
    db.close();
  });
});
