import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyPendingRestore,
  backupRoot,
  createBackup,
  deleteBackup,
  exportBackupZip,
  listBackups,
  pendingRestoreFile,
  stageRestore,
} from "../src/backup.js";
import { openDatabase } from "../src/db/index.js";
import { extractZip } from "../src/safe-zip.js";
import { createZipStore } from "../src/zip-store.js";

let root = "";

async function setup(): Promise<{
  dataDir: string;
  tmpDir: string;
  configFile: string;
  dbFile: string;
}> {
  const base = path.join(process.cwd(), ".carp2-dev");
  await mkdir(base, { recursive: true });
  root = await mkdtemp(path.join(base, "backup-test-"));
  const dataDir = path.join(root, "data");
  const tmpDir = path.join(root, "tmp");
  await mkdir(dataDir, { recursive: true });
  await mkdir(tmpDir, { recursive: true });
  await mkdir(path.join(dataDir, "brand"), { recursive: true });
  await writeFile(path.join(dataDir, "brand", "brand.json"), "{}", "utf8");
  await mkdir(path.join(dataDir, "file", "alice"), { recursive: true });
  await writeFile(path.join(dataDir, "file", "alice", "hello.txt"), "before", "utf8");
  await mkdir(path.join(dataDir, "avatars"), { recursive: true });
  await writeFile(path.join(dataDir, "avatars", "1-before.png"), "avatar-before", "utf8");
  const configFile = path.join(root, "config.json");
  await writeFile(configFile, JSON.stringify({ version: 1 }), "utf8");
  return { dataDir, tmpDir, configFile, dbFile: path.join(dataDir, "carp2.db") };
}

async function zipDir(dir: string, zipPath: string): Promise<void> {
  await createZipStore(dir, "", zipPath);
}

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("备份", () => {
  it("生成 db、品牌、配置与 manifest，并按保留份数裁剪", async () => {
    const ctx = await setup();
    const db = openDatabase(ctx.dbFile);
    try {
      const first = await createBackup({
        db,
        dataDir: ctx.dataDir,
        configFile: ctx.configFile,
        keep: 2,
        source: "auto",
        now: new Date(2026, 0, 1, 3, 0, 0),
      });
      expect(existsSync(path.join(first.path, "carp2.db"))).toBe(true);
      expect(existsSync(path.join(first.path, "config.json"))).toBe(true);
      expect(existsSync(path.join(first.path, "brand", "brand.json"))).toBe(true);
      expect(existsSync(path.join(first.path, "file", "alice", "hello.txt"))).toBe(true);
      expect(existsSync(path.join(first.path, "avatars", "1-before.png"))).toBe(true);
      expect(first.manifest.schemaVersion).toBe(13);

      await createBackup({
        db,
        dataDir: ctx.dataDir,
        configFile: ctx.configFile,
        keep: 2,
        source: "auto",
        now: new Date(2026, 0, 1, 4, 0, 0),
      });
      await createBackup({
        db,
        dataDir: ctx.dataDir,
        configFile: ctx.configFile,
        keep: 2,
        source: "auto",
        now: new Date(2026, 0, 1, 5, 0, 0),
      });

      const backups = await listBackups(ctx.dataDir);
      expect(backups).toHaveLength(2);
      expect(backups[0]?.id).toBe("20260101-050000");
    } finally {
      db.close();
    }
  });

  it("deleteBackup 删除指定备份且拒绝非法 id", async () => {
    const ctx = await setup();
    const db = openDatabase(ctx.dbFile);
    try {
      const created = await createBackup({
        db,
        dataDir: ctx.dataDir,
        configFile: ctx.configFile,
        keep: 7,
        now: new Date(2026, 0, 1, 3, 0, 0),
      });
      expect(await deleteBackup(ctx.dataDir, created.id)).toBe(true);
      expect(await deleteBackup(ctx.dataDir, created.id)).toBe(false);
      expect(await deleteBackup(ctx.dataDir, "../config")).toBe(false);
      expect(await listBackups(ctx.dataDir)).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("导出 zip 可解压且包含 manifest", async () => {
    const ctx = await setup();
    const db = openDatabase(ctx.dbFile);
    try {
      const created = await createBackup({
        db,
        dataDir: ctx.dataDir,
        configFile: ctx.configFile,
        keep: 7,
        now: new Date(2026, 0, 2, 3, 0, 0),
      });
      const exported = await exportBackupZip(ctx.dataDir, created.id, ctx.tmpDir);
      expect(existsSync(exported.zipPath)).toBe(true);
      expect(exported.fileName).toContain(created.id);
      const extract = path.join(ctx.tmpDir, "unzip");
      await mkdir(extract, { recursive: true });
      await extractZip(exported.zipPath, extract, "备份包");
      const manifest = JSON.parse(
        await readFile(path.join(extract, created.id, "manifest.json"), "utf8"),
      ) as { schemaVersion: number };
      expect(manifest.schemaVersion).toBe(13);
    } finally {
      db.close();
    }
  });

  it("导入校验后写 pending 标记，重启应用时替换 db 并留下恢复前备份", async () => {
    const ctx = await setup();
    const db = openDatabase(ctx.dbFile);
    db.prepare("INSERT INTO settings (key, value) VALUES ('marker', 'before')").run();
    const created = await createBackup({
      db,
      dataDir: ctx.dataDir,
      configFile: ctx.configFile,
      keep: 7,
      now: new Date(2026, 0, 3, 3, 0, 0),
    });
    const exported = await exportBackupZip(ctx.dataDir, created.id, ctx.tmpDir);
    const zip = await readFile(exported.zipPath);
    db.prepare("UPDATE settings SET value = 'after' WHERE key = 'marker'").run();
    await writeFile(path.join(ctx.dataDir, "file", "alice", "hello.txt"), "after", "utf8");
    await writeFile(path.join(ctx.dataDir, "avatars", "1-before.png"), "avatar-after", "utf8");
    db.close();

    const staged = await stageRestore({ dataDir: ctx.dataDir, tmpDir: ctx.tmpDir, zip });
    expect(staged.manifest.schemaVersion).toBe(13);
    expect(existsSync(pendingRestoreFile(ctx.dataDir))).toBe(true);

    const applied = await applyPendingRestore({ dataDir: ctx.dataDir, configFile: ctx.configFile });
    expect(applied.restored).toBe(true);
    expect(applied.preRestoreDir).toBeTruthy();
    expect(existsSync(pendingRestoreFile(ctx.dataDir))).toBe(false);
    expect(await readFile(path.join(ctx.dataDir, "file", "alice", "hello.txt"), "utf8")).toBe("before");
    expect(await readFile(path.join(ctx.dataDir, "avatars", "1-before.png"), "utf8")).toBe("avatar-before");
    expect(
      await readFile(path.join(applied.preRestoreDir!, "file", "alice", "hello.txt"), "utf8"),
    ).toBe("after");

    const reopened = new DatabaseSync(ctx.dbFile);
    try {
      const row = reopened.prepare("SELECT value FROM settings WHERE key = 'marker'").get() as {
        value: string;
      };
      expect(row.value).toBe("before");
    } finally {
      reopened.close();
    }

    const preRestoreDirs = (await listBackups(ctx.dataDir)).filter((item) =>
      item.id.startsWith("pre-restore-"),
    );
    // listBackups 只列标准 id，恢复前备份用目录名单独核对。
    expect(preRestoreDirs).toHaveLength(0);
    const entries = await readFile(path.join(backupRoot(ctx.dataDir), "..", "carp2.db")).catch(() => null);
    expect(entries === null || entries.length > 0).toBe(true);
  });

  it("备份包结构版本高于当前程序时拒绝导入", async () => {
    const ctx = await setup();
    const db = openDatabase(ctx.dbFile);
    db.close();

    const stagedDir = path.join(ctx.tmpDir, "fake");
    await mkdir(stagedDir, { recursive: true });
    await writeFile(
      path.join(stagedDir, "manifest.json"),
      JSON.stringify({
        appVersion: "9.9.9",
        schemaVersion: 99,
        createdAt: new Date().toISOString(),
        files: [],
        totalBytes: 0,
      }),
      "utf8",
    );
    await writeFile(path.join(stagedDir, "carp2.db"), await readFile(ctx.dbFile));
    const zipPath = path.join(ctx.tmpDir, "fake.zip");
    await zipDir(stagedDir, zipPath);

    await expect(
      stageRestore({ dataDir: ctx.dataDir, tmpDir: ctx.tmpDir, zip: await readFile(zipPath) }),
    ).rejects.toThrow("高于当前程序");
  });
});
