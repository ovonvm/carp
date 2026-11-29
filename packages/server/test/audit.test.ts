import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { pruneAuditLog, writeAudit } from "../src/audit.js";

const dirs: string[] = [];
async function makeDb() {
  const dir = await mkdtemp(path.join(tmpdir(), "carp2-audit-"));
  dirs.push(dir);
  return openDatabase(path.join(dir, "audit.db"));
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("audit", () => {
  it("写入审计行并保留 detail", async () => {
    const db = await makeDb();
    writeAudit(db, { action: "auth.login", target: "admin", ip: "127.0.0.1", detail: { ok: true } });
    const row = db.prepare("SELECT action, target, ip, detail FROM audit_log").get() as
      | { action: string; target: string; ip: string; detail: string }
      | undefined;
    expect(row).toMatchObject({ action: "auth.login", target: "admin", ip: "127.0.0.1" });
    expect(JSON.parse(row?.detail ?? "{}")).toEqual({ ok: true });
    db.close();
  });

  it("审计写入失败不抛错", async () => {
    const db = await makeDb();
    db.close();
    expect(() => writeAudit(db, { action: "x" })).not.toThrow();
  });

  it("清理超过 7 天的审计", async () => {
    const db = await makeDb();
    db.prepare("INSERT INTO audit_log (at, action) VALUES (?, ?)").run("2020-01-01T00:00:00.000Z", "old");
    writeAudit(db, { action: "new" });
    expect(pruneAuditLog(db)).toBe(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as { n: number }).n).toBe(1);
    db.close();
  });
});
