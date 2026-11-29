import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { VERSION } from "@carp2/shared";
import type { Logger } from "./logger.js";
import { MIGRATIONS } from "./db/migrate.js";
import { BACKUP_ZIP_LIMITS, extractZip, inspectZipEntries } from "./safe-zip.js";
import { createZipStore } from "./zip-store.js";

/** 导出/导入 zip 的大小上限（流式上传，不整包读入内存）。 */
export const MAX_BACKUP_ZIP_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_RESTORE_FILES = 20000;
const MAX_RESTORE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_RESTORE_DEPTH = 12;

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export type BackupSource = "manual" | "auto" | "pre-restore";

export interface BackupManifest {
  appVersion: string;
  /** 备份来源；旧备份没有该字段，按 manual 处理。 */
  source?: BackupSource;
  schemaVersion: number;
  createdAt: string;
  files: { path: string; bytes: number }[];
  totalBytes: number;
}

export interface BackupInfo {
  id: string;
  source: BackupSource;
  createdAt: string | null;
  files: number;
  bytes: number;
}

export interface CreateBackupOptions {
  db: DatabaseSync;
  dataDir: string;
  configFile: string;
  keep: number;
  source?: BackupSource;
  now?: Date;
  log?: Logger;
}

const pad = (value: number): string => String(value).padStart(2, "0");

function backupId(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function backupRoot(dataDir: string): string {
  return path.join(dataDir, "backup");
}

export function backupDirOf(dataDir: string, id: string): string {
  return path.join(backupRoot(dataDir), id);
}

async function walkFiles(root: string, dir = root, depth = 0): Promise<{ path: string; bytes: number }[]> {
  if (depth > MAX_RESTORE_DEPTH) throw new Error("备份目录层级过深");
  const out: { path: string; bytes: number }[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) throw new Error(`备份不能包含符号链接：${full}`);
    if (info.isDirectory()) {
      out.push(...(await walkFiles(root, full, depth + 1)));
      continue;
    }
    out.push({ path: path.relative(root, full).replaceAll("\\", "/"), bytes: info.size });
  }
  return out;
}

/** 在线备份 data/carp2.db、data/brand/、data/avatars/、data/file/、config.json，写 manifest.json。 */
export async function createBackup(options: CreateBackupOptions): Promise<{
  id: string;
  path: string;
  manifest: BackupManifest;
}> {
  const now = options.now ?? new Date();
  const id = backupId(now);
  const root = backupRoot(options.dataDir);
  const dir = path.join(root, id);
  if (existsSync(path.join(dir, "manifest.json"))) {
    throw new Error(`备份 ${id} 已存在（同一秒内重复触发）`);
  }
  await mkdir(dir, { recursive: true });

  try {
    await backup(options.db, path.join(dir, "carp2.db"));

  const brandDir = path.join(options.dataDir, "brand");
  if (existsSync(brandDir)) {
    await cp(brandDir, path.join(dir, "brand"), { recursive: true });
  }
  // 用户文件是网盘的主体。旧实现只备份数据库/品牌/配置，误删一个目录后
  // 回收站过期就再也找不回来；这里把 file/ 一并纳入快照。
  const fileDir = path.join(options.dataDir, "file");
  if (existsSync(fileDir)) {
    await cp(fileDir, path.join(dir, "file"), { recursive: true });
  }
  const avatarsDir = path.join(options.dataDir, "avatars");
  if (existsSync(avatarsDir)) {
    await cp(avatarsDir, path.join(dir, "avatars"), { recursive: true });
  }
  if (existsSync(options.configFile)) {
    await cp(options.configFile, path.join(dir, "config.json"));
  }

  const files = await walkFiles(dir);
  const manifest: BackupManifest = {
    appVersion: VERSION,
    source: options.source ?? "manual",
    schemaVersion: SCHEMA_VERSION,
    createdAt: now.toISOString(),
    files,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
  };
  await writeFile(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    await pruneBackups(options.dataDir, options.keep);
    options.log?.info(`备份完成：${id}（${files.length} 个文件，${manifest.totalBytes} 字节）`);
    return { id, path: dir, manifest };
  } catch (error) {
    // 半成品备份比没有备份更危险：manifest 缺失会被列表当作 0 字节备份，
    // 恢复时却可能缺文件。失败时整体回滚本次目录。
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/** 列出备份（按 id 倒序），不含 pre-restore-*。 */
export async function listBackups(dataDir: string): Promise<BackupInfo[]> {
  const root = backupRoot(dataDir);
  if (!existsSync(root)) return [];
  const entries = await readdir(root, { withFileTypes: true });
  const ids = entries
    .filter((entry) => entry.isDirectory() && /^\d{8}-\d{6}$/.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const result: BackupInfo[] = [];
  for (const id of ids) {
    const dir = path.join(root, id);
    try {
      const manifest = JSON.parse(
        await readFile(path.join(dir, "manifest.json"), "utf8"),
      ) as BackupManifest;
      result.push({
        id,
        source: manifest.source ?? "manual",
        createdAt: manifest.createdAt ?? null,
        files: manifest.files?.length ?? 0,
        bytes: manifest.totalBytes ?? 0,
      });
    } catch {
      result.push({ id, source: "manual", createdAt: null, files: 0, bytes: 0 });
    }
  }
  return result;
}

/** 删除指定备份目录；不存在或 id 不合法时返回 false。 */
export async function deleteBackup(dataDir: string, id: string): Promise<boolean> {
  if (!/^\d{8}-\d{6}$/.test(id)) return false;
  const dir = backupDirOf(dataDir, id);
  if (!existsSync(path.join(dir, "manifest.json"))) return false;
  await rm(dir, { recursive: true, force: true });
  return true;
}

/** 只裁剪自动备份：保留最近 keep 份；手动备份与 pre-restore-* 不动。 */
export async function pruneBackups(dataDir: string, keep: number): Promise<number> {
  const root = backupRoot(dataDir);
  if (!existsSync(root)) return 0;
  const entries = await readdir(root, { withFileTypes: true });
  const ids = entries
    .filter((entry) => entry.isDirectory() && /^\d{8}-\d{6}$/.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const autoIds: string[] = [];
  for (const id of ids) {
    try {
      const manifest = JSON.parse(
        await readFile(path.join(root, id, "manifest.json"), "utf8"),
      ) as BackupManifest;
      if (manifest.source === "auto") autoIds.push(id);
    } catch {
      // 无法读取的备份不自动删除。
    }
  }
  let removed = 0;
  for (const id of autoIds.slice(Math.max(keep, 1))) {
    await rm(path.join(root, id), { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

/** 把某份备份打成 zip，返回临时 zip 路径。 */
export async function exportBackupZip(
  dataDir: string,
  id: string,
  tmpDir: string,
): Promise<{ zipPath: string; fileName: string }> {
  if (!/^\d{8}-\d{6}$/.test(id)) throw new Error("备份 id 不合法");
  const dir = backupDirOf(dataDir, id);
  if (!existsSync(path.join(dir, "manifest.json"))) throw new Error("备份不存在");
  await mkdir(tmpDir, { recursive: true });
  const zipPath = path.join(tmpDir, `backup-${randomBytes(4).toString("hex")}.zip`);
  try {
    await createZipStore(dir, id, zipPath, {
      maxEntries: BACKUP_ZIP_LIMITS.maxFiles,
      maxBytes: BACKUP_ZIP_LIMITS.maxBytes,
      maxDepth: BACKUP_ZIP_LIMITS.maxDepth,
    });
  } catch (error) {
    await rm(zipPath, { force: true }).catch(() => undefined);
    throw new Error(`备份打包失败：${error instanceof Error ? error.message : String(error)}`);
  }
  return { zipPath, fileName: `backup-${id}.zip` };
}

async function findManifestRoot(extractDir: string): Promise<string> {
  if (existsSync(path.join(extractDir, "manifest.json"))) return extractDir;
  const entries = await readdir(extractDir, { withFileTypes: true });
  const dirs = entries.filter((entry) => entry.isDirectory());
  const loose = entries.filter((entry) => !entry.isDirectory());
  if (dirs.length === 1 && loose.length === 0) {
    const only = path.join(extractDir, dirs[0]!.name);
    if (existsSync(path.join(only, "manifest.json"))) return only;
  }
  throw new Error("备份包缺少 manifest.json");
}

async function validateManifest(root: string, currentSchemaVersion: number): Promise<BackupManifest> {
  const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8")) as BackupManifest;
  if (!manifest || typeof manifest !== "object") throw new Error("manifest.json 结构不合法");
  if (!Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion > currentSchemaVersion) {
    throw new Error(
      `备份结构版本（${String(manifest.schemaVersion)}）高于当前程序（${currentSchemaVersion}），请升级后再恢复`,
    );
  }
  const dbFile = path.join(root, "carp2.db");
  if (!existsSync(dbFile)) throw new Error("备份包缺少数据库文件");
  const check = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const quick = check.prepare("PRAGMA quick_check").get() as { quick_check: string } | undefined;
    if (!quick || quick.quick_check !== "ok") throw new Error("备份数据库完整性校验失败");
    const version = check
      .prepare("SELECT MAX(version) AS version FROM schema_migrations")
      .get() as { version: number | null } | undefined;
    const actual = version?.version ?? 0;
    if (actual > currentSchemaVersion) {
      throw new Error(`备份数据库版本（${actual}）高于当前程序（${currentSchemaVersion}）`);
    }
  } finally {
    check.close();
  }
  return manifest;
}

export interface PendingRestore {
  id: string;
  stagedDir: string;
  createdAt: string;
  schemaVersion: number;
}

export function pendingRestoreFile(dataDir: string): string {
  return path.join(dataDir, "pending-restore.json");
}

export async function readPendingRestore(dataDir: string): Promise<PendingRestore | null> {
  const file = pendingRestoreFile(dataDir);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(await readFile(file, "utf8")) as PendingRestore;
  } catch {
    return null;
  }
}

export interface StageRestoreOptions {
  dataDir: string;
  tmpDir: string;
  zip: Buffer;
  currentSchemaVersion?: number;
}

/** 校验导入包并放到 data/restore-staging/<id>，写 pending 标记；重启时应用。 */
export interface StageRestoreFileOptions {
  dataDir: string;
  tmpDir: string;
  zipPath: string;
  currentSchemaVersion?: number;
}

/** 校验磁盘上的导入包并放到 staging；调用方负责清理 zipPath。 */
export async function stageRestoreFile(
  options: StageRestoreFileOptions,
): Promise<{ id: string; manifest: BackupManifest; pending: PendingRestore }> {
  const { dataDir, tmpDir, zipPath } = options;
  const currentSchemaVersion = options.currentSchemaVersion ?? SCHEMA_VERSION;
  const info = await stat(zipPath);
  if (info.size === 0) throw new Error("备份包为空");
  if (info.size > MAX_BACKUP_ZIP_BYTES) throw new Error("备份包超过 2 GB");

  const work = await mkdtemp(path.join(tmpDir, "restore-"));
  const extractDir = path.join(work, "extract");
  await mkdir(extractDir, { recursive: true });
  try {
    inspectZipEntries(zipPath, BACKUP_ZIP_LIMITS, "备份包");
    await extractZip(zipPath, extractDir, "备份包", BACKUP_ZIP_LIMITS);
    const root = await findManifestRoot(extractDir);
    const files = await walkFiles(root);
    if (files.length > MAX_RESTORE_FILES) throw new Error("备份包文件数超过上限");
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
    if (bytes > MAX_RESTORE_BYTES) throw new Error("备份包解压后超过 2 GB");
    const manifest = await validateManifest(root, currentSchemaVersion);

    const stagingRoot = path.join(dataDir, "restore-staging");
    await mkdir(stagingRoot, { recursive: true });
    // 目录名必须是程序生成、与上传内容无关的随机标识。旧实现用
    // manifest.createdAt 拼路径，既存在同秒覆盖，也让不可信清单参与文件系统路径。
    const stagedName = `restore-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const stagedDir = path.join(stagingRoot, stagedName);
    await rename(root, stagedDir);
    const pending: PendingRestore = {
      id: stagedDir.split(path.sep).pop() ?? "restore",
      stagedDir,
      createdAt: new Date().toISOString(),
      schemaVersion: manifest.schemaVersion,
    };
    await writeFile(pendingRestoreFile(dataDir), `${JSON.stringify(pending, null, 2)}\n`, "utf8");
    return { id: pending.id, manifest, pending };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function stageRestore(
  options: StageRestoreOptions,
): Promise<{ id: string; manifest: BackupManifest; pending: PendingRestore }> {
  if (options.zip.length === 0) throw new Error("备份包为空");
  if (options.zip.length > MAX_BACKUP_ZIP_BYTES) throw new Error("备份包超过 2 GB");
  const work = await mkdtemp(path.join(options.tmpDir, "restore-upload-"));
  const zipPath = path.join(work, "backup.zip");
  try {
    await writeFile(zipPath, options.zip);
    return await stageRestoreFile({ ...options, zipPath });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** 启动时（openDatabase 之前）应用待恢复备份：先备份当前数据，再替换。 */
export async function applyPendingRestore(options: {
  dataDir: string;
  configFile: string;
  log?: Logger;
}): Promise<{ restored: boolean; preRestoreDir?: string }> {
  const pending = await readPendingRestore(options.dataDir);
  if (!pending) return { restored: false };
  const stagingRoot = path.resolve(path.join(options.dataDir, "restore-staging"));
  const stagedDir = path.resolve(pending.stagedDir);
  // pending-restore.json 是本地文件，但仍不能把它的路径当作可信输入：
  // 只允许 restore-staging 下的目录，避免手工改文件后删到任意位置。
  if (stagedDir !== stagingRoot && !stagedDir.startsWith(`${stagingRoot}${path.sep}`)) {
    await rm(pendingRestoreFile(options.dataDir), { force: true });
    throw new Error("待恢复目录不在 restore-staging 内，已拒绝");
  }
  if (!existsSync(stagedDir)) {
    await rm(pendingRestoreFile(options.dataDir), { force: true });
    throw new Error("待恢复数据已丢失，已清除恢复标记");
  }
  const stagedDb = path.join(stagedDir, "carp2.db");
  if (!existsSync(stagedDb)) {
    await rm(pendingRestoreFile(options.dataDir), { force: true });
    throw new Error("待恢复数据缺少数据库文件");
  }

  const preRestoreDir = path.join(
    backupRoot(options.dataDir),
    `pre-restore-${backupId(new Date())}-${randomBytes(2).toString("hex")}`,
  );
  await mkdir(preRestoreDir, { recursive: true });

  const moved: { name: string; original: string; backup: string }[] = [];
  const moveAside = async (name: string): Promise<boolean> => {
    const original = path.join(options.dataDir, name);
    if (!existsSync(original)) return false;
    const backupPath = path.join(preRestoreDir, name);
    await rename(original, backupPath);
    moved.push({ name, original, backup: backupPath });
    return true;
  };

  const stagedExtra = ["file", "brand", "avatars", "config.json"].filter((name) =>
    existsSync(path.join(stagedDir, name)),
  );

  try {
    // 旧数据库的 WAL/SHM 也必须一起移走；只删主库会让旧 WAL 在下一次打开时
    // 被错误地回放到新数据库上。
    await moveAside("carp2.db");
    await moveAside("carp2.db-wal");
    await moveAside("carp2.db-shm");
    for (const name of stagedExtra) await moveAside(name);

    const copyThenRename = async (src: string, name: string): Promise<void> => {
      const dest = path.join(options.dataDir, name);
      const temp = `${dest}.restore-${randomBytes(4).toString("hex")}`;
      try {
        await cp(src, temp, { recursive: true });
        await rename(temp, dest);
      } catch (error) {
        await rm(temp, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    };

    await copyThenRename(stagedDb, "carp2.db");
    for (const name of stagedExtra) {
      await copyThenRename(path.join(stagedDir, name), name);
    }

    await rm(stagedDir, { recursive: true, force: true });
    await rm(pendingRestoreFile(options.dataDir), { force: true });
    options.log?.info(`已从备份恢复数据，恢复前备份：${preRestoreDir}`);
    return { restored: true, preRestoreDir };
  } catch (error) {
    // 升级/恢复失败时回到恢复前状态：先移除已经复制进来的新文件，再把旧文件
    // 从 pre-restore 目录移回。数据库文件必须保持可用，否则服务无法启动。
    for (const name of ["carp2.db", "file", "brand", "avatars", "config.json"]) {
      if (name === "carp2.db" || stagedExtra.includes(name)) {
        await rm(path.join(options.dataDir, name), { recursive: true, force: true }).catch(() => undefined);
      }
    }
    for (const item of moved.slice().reverse()) {
      if (existsSync(item.backup)) {
        await rename(item.backup, item.original).catch(() => undefined);
      }
    }
    throw error;
  }
}
