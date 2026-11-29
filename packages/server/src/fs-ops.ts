import { constants, type Stats } from "node:fs";
import { copyFile, cp, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FsEntry } from "@carp2/shared";
import {
  RECYCLE_DIR,
  moveIndexSubtree,
  refreshIndexPath,
  recomputeUsageFromIndex,
  setIndexUid,
  snapshotIndexUids,
  uidOfPath,
  usageOf,
} from "./fs-index.js";
import { HttpError } from "./http/respond.js";
import { resolveWithin, sanitizeName, statEntry } from "./storage.js";
import { extractZip, inspectZipEntries, UNPACK_ZIP_LIMITS } from "./safe-zip.js";

/**
 * 文件操作层（M2）：所有写操作都经过这里。
 * - 路径必须先过 resolveWithin，文件名先过 sanitizeName；
 * - Windows 被占用重试；跨卷自动退化为复制 + 删除；
 * - 删除一律进回收站，还原冲突明确拒绝；
 * - 每次变更后刷新索引与用量。
 */

export interface FsCtx {
  db: DatabaseSync;
  userId: number;
  /** 该用户存储根的绝对路径（file/<root_path>）。 */
  userRoot: string;
  /** 回收站保留天数，0 表示不自动清理。 */
  retentionDays: number;
  /** 用户配额（字节）；不传表示不限制。 */
  quotaBytes?: number;
}

export interface TrashItem {
  id: number;
  originPath: string;
  size: number;
  isDir: boolean;
  deletedAt: string;
}

const MAX_TREE_ENTRIES = 100_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Windows 下 rename/rm 遇到占用时退避重试。 */
async function retryBusy<T>(fn: () => Promise<T>): Promise<T> {
  const delays = [100, 300, 600];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const busy = code === "EBUSY" || code === "EPERM" || code === "EACCES";
      if (!busy) throw err;
      if (attempt >= delays.length) {
        throw new HttpError(409, "file_busy", "文件被其他程序占用，请关闭后重试");
      }
      await sleep(delays[attempt]!);
    }
  }
}

function badPath(): never {
  throw new HttpError(400, "bad_request", "路径不合法");
}

function notFound(what = "文件或目录不存在"): never {
  throw new HttpError(404, "not_found", what);
}

function nameExists(): never {
  throw new HttpError(409, "name_exists", "同名文件或文件夹已存在");
}

/** 相对路径 → 绝对路径；越界直接 400。 */
function absOf(ctx: FsCtx, relative: string): string {
  const abs = resolveWithin(ctx.userRoot, relative);
  if (!abs) return badPath();
  return abs;
}

async function statOrNull(abs: string): Promise<Stats | null> {
  try {
    return await stat(abs);
  } catch {
    return null;
  }
}

/** 目标目录必须已存在。 */
async function existingDir(ctx: FsCtx, relative: string): Promise<string> {
  const abs = absOf(ctx, relative);
  const info = await statOrNull(abs);
  if (!info) notFound("目标目录不存在");
  if (!info.isDirectory()) throw new HttpError(400, "bad_request", "目标不是目录");
  return abs;
}

/** 同目录重名检查（Windows 大小写不敏感）。 */
async function ensureNameFree(parentAbs: string, name: string, ignoreAbs?: string): Promise<void> {
  let dirents;
  try {
    dirents = await readdir(parentAbs, { withFileTypes: true });
  } catch {
    notFound("目标目录不存在");
  }
  const lower = name.toLowerCase();
  const collision = dirents.some((dirent) => {
    const same =
      process.platform === "win32" ? dirent.name.toLowerCase() === lower : dirent.name === name;
    if (!same) return false;
    return ignoreAbs ? path.join(parentAbs, dirent.name) !== ignoreAbs : true;
  });
  if (collision) nameExists();
}

async function refresh(ctx: FsCtx, relative: string): Promise<void> {
  await refreshIndexPath(ctx.db, ctx.userId, ctx.userRoot, relative);
}

/** 递归统计目录大小与条目数（有上限，防误操作卡死）。 */
async function treeSize(abs: string): Promise<{ size: number; entries: number }> {
  let size = 0;
  let entries = 0;
  const stack = [abs];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let dirents;
    try {
      dirents = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      entries += 1;
      if (entries > MAX_TREE_ENTRIES) {
        throw new HttpError(400, "too_many_entries", "目录条目过多，请分批操作");
      }
      if (dirent.isDirectory()) stack.push(path.join(current, dirent.name));
      else if (dirent.isFile()) {
        const info = await statOrNull(path.join(current, dirent.name));
        if (info) size += info.size;
      }
    }
  }
  return { size, entries };
}

export async function mkdirAt(ctx: FsCtx, parentRel: string, rawName: string): Promise<FsEntry> {
  const name = sanitizeName(rawName);
  if (!name) throw new HttpError(400, "invalid_name", "文件夹名不合法");
  const parentAbs = await existingDir(ctx, parentRel);
  await ensureNameFree(parentAbs, name);
  const abs = path.join(parentAbs, name);
  try {
    await mkdir(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") nameExists();
    throw err;
  }
  const rel = parentRel ? `${parentRel}/${name}` : name;
  await refresh(ctx, rel);
  const entry = await statEntry(ctx.userRoot, rel);
  if (!entry) notFound();
  return entry;
}

export async function renameAt(
  ctx: FsCtx,
  relative: string,
  rawNewName: string,
): Promise<FsEntry> {
  if (!relative) throw new HttpError(400, "bad_request", "不能重命名根目录");
  const newName = sanitizeName(rawNewName);
  if (!newName) throw new HttpError(400, "invalid_name", "文件名不合法");
  const abs = absOf(ctx, relative);
  const info = await statOrNull(abs);
  if (!info) notFound();
  const parentAbs = path.dirname(abs);
  const target = path.join(parentAbs, newName);
  await ensureNameFree(parentAbs, newName, abs);
  if (target === abs) {
    const same = await statEntry(ctx.userRoot, relative);
    if (!same) notFound();
    return same;
  }
  await retryBusy(() => rename(abs, target));
  const rel = relative.slice(0, relative.lastIndexOf("/") + 1) + newName;
  moveIndexSubtree(ctx.db, ctx.userId, relative, rel);
  await refresh(ctx, relative);
  await refresh(ctx, rel);
  const entry = await statEntry(ctx.userRoot, rel);
  if (!entry) notFound();
  return entry;
}

async function moveOne(ctx: FsCtx, relative: string, targetDirRel: string): Promise<void> {
  if (!relative) throw new HttpError(400, "bad_request", "不能移动根目录");
  const abs = absOf(ctx, relative);
  const targetDirAbs = await existingDir(ctx, targetDirRel);
  const name = path.basename(abs);
  if (path.dirname(abs) === targetDirAbs) return;
  if (targetDirRel === relative || targetDirRel.startsWith(`${relative}/`)) {
    throw new HttpError(400, "bad_request", "不能移动到自身或子目录");
  }
  await ensureNameFree(targetDirAbs, name);
  const target = path.join(targetDirAbs, name);
  try {
    await retryBusy(() => rename(abs, target));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await cp(abs, target, { recursive: true, errorOnExist: true, force: false });
    await retryBusy(() => rm(abs, { recursive: true, force: true }));
  }
  const targetRel = targetDirRel ? `${targetDirRel}/${name}` : name;
  moveIndexSubtree(ctx.db, ctx.userId, relative, targetRel);
  await refresh(ctx, relative);
  await refresh(ctx, targetRel);
}

export async function movePaths(ctx: FsCtx, paths: string[], targetDirRel: string): Promise<number> {
  for (const relative of paths) await moveOne(ctx, relative, targetDirRel);
  return paths.length;
}

export async function copyPaths(ctx: FsCtx, paths: string[], targetDirRel: string): Promise<number> {
  const targetDirAbs = await existingDir(ctx, targetDirRel);
  let count = 0;
  for (const relative of paths) {
    if (!relative) throw new HttpError(400, "bad_request", "不能复制根目录");
    const abs = absOf(ctx, relative);
    const info = await statOrNull(abs);
    if (!info) notFound();
    const name = path.basename(abs);
    await ensureNameFree(targetDirAbs, name);
    const target = path.join(targetDirAbs, name);
    if (target === abs || target.startsWith(abs + path.sep)) {
      throw new HttpError(400, "bad_request", "不能复制到自身内部");
    }
    if (info.isDirectory()) {
      await cp(abs, target, { recursive: true, errorOnExist: true, force: false });
    } else {
      await copyFile(abs, target, constants.COPYFILE_EXCL);
    }
    await refresh(ctx, targetDirRel ? `${targetDirRel}/${name}` : name);
    count += 1;
  }
  return count;
}

function recycledName(name: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const random = Math.random().toString(36).slice(2, 8);
  return `${stamp}__${random}__${name}`;
}

async function insertTrash(
  ctx: FsCtx,
  originPath: string,
  recycled: string,
  size: number,
  isDir: boolean,
  uid: string | null,
  uidMap: Map<string, string>,
): Promise<void> {
  ctx.db
    .prepare(
      "INSERT INTO trash (user_id, origin_path, recycled_name, size, is_dir, uid, uid_map) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      ctx.userId,
      originPath,
      recycled,
      size,
      isDir ? 1 : 0,
      uid,
      uidMap.size > 0 ? JSON.stringify(Object.fromEntries(uidMap)) : null,
    );
}

export async function deletePaths(ctx: FsCtx, paths: string[]): Promise<number> {
  const recycleAbs = path.join(ctx.userRoot, RECYCLE_DIR);
  await mkdir(recycleAbs, { recursive: true });
  let count = 0;
  for (const relative of paths) {
    if (!relative) throw new HttpError(400, "bad_request", "不能删除根目录");
    const abs = absOf(ctx, relative);
    const info = await statOrNull(abs);
    if (!info) notFound();
    const name = path.basename(abs);
    const recycled = recycledName(name);
    const target = path.join(recycleAbs, recycled);
    const stats = info.isDirectory() ? await treeSize(abs) : { size: info.size };
    const uid = uidOfPath(ctx.db, ctx.userId, relative);
    const uidMap = snapshotIndexUids(ctx.db, ctx.userId, relative);
    try {
      await retryBusy(() => rename(abs, target));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
      await cp(abs, target, { recursive: true, errorOnExist: true, force: false });
      await retryBusy(() => rm(abs, { recursive: true, force: true }));
    }
    await insertTrash(ctx, relative, recycled, stats.size, info.isDirectory(), uid, uidMap);
    await refresh(ctx, relative);
    count += 1;
  }
  recomputeUsageFromIndex(ctx.db, ctx.userId);
  return count;
}

export function listTrash(ctx: FsCtx): TrashItem[] {
  const rows = ctx.db
    .prepare(
      "SELECT id, origin_path, size, is_dir, deleted_at FROM trash WHERE user_id = ? ORDER BY deleted_at DESC, id DESC",
    )
    .all(ctx.userId) as {
    id: number;
    origin_path: string;
    size: number;
    is_dir: number;
    deleted_at: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    originPath: row.origin_path,
    size: row.size,
    isDir: row.is_dir === 1,
    deletedAt: row.deleted_at,
  }));
}

export async function restoreTrash(ctx: FsCtx, ids: number[]): Promise<number> {
  let count = 0;
  for (const id of ids) {
    const row = ctx.db
      .prepare("SELECT * FROM trash WHERE id = ? AND user_id = ?")
      .get(id, ctx.userId) as
      | { origin_path: string; recycled_name: string; uid: string | null; uid_map: string | null }
      | undefined;
    if (!row) throw new HttpError(404, "not_found", "回收站条目不存在");
    const originAbs = absOf(ctx, row.origin_path);
    const parentAbs = path.dirname(originAbs);
    await mkdir(parentAbs, { recursive: true });
    await ensureNameFree(parentAbs, path.basename(originAbs));
    const recycledAbs = path.join(ctx.userRoot, RECYCLE_DIR, row.recycled_name);
    await retryBusy(() => rename(recycledAbs, originAbs));
    ctx.db.prepare("DELETE FROM trash WHERE id = ?").run(id);
    await refresh(ctx, row.origin_path);
    // 恢复稳定身份：目录子树按删除时的 uid 映射重建引用。
    if (row.uid_map) {
      try {
        const saved = JSON.parse(row.uid_map) as Record<string, string>;
        for (const [savedPath, savedUid] of Object.entries(saved)) {
          setIndexUid(ctx.db, ctx.userId, savedPath, savedUid);
        }
      } catch {
        // 旧数据没有映射时保持新 uid
      }
    } else if (row.uid) {
      setIndexUid(ctx.db, ctx.userId, row.origin_path, row.uid);
    }
    count += 1;
  }
  recomputeUsageFromIndex(ctx.db, ctx.userId);
  return count;
}

export async function purgeTrash(ctx: FsCtx, ids: number[]): Promise<number> {
  const rows = ids.length
    ? (ctx.db
        .prepare(
          `SELECT id, recycled_name FROM trash WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")})`,
        )
        .all(ctx.userId, ...ids) as { id: number; recycled_name: string }[])
    : (ctx.db
        .prepare("SELECT id, recycled_name FROM trash WHERE user_id = ?")
        .all(ctx.userId) as { id: number; recycled_name: string }[]);
  let count = 0;
  for (const row of rows) {
    const abs = path.join(ctx.userRoot, RECYCLE_DIR, row.recycled_name);
    await retryBusy(() => rm(abs, { recursive: true, force: true }));
    ctx.db.prepare("DELETE FROM trash WHERE id = ?").run(row.id);
    count += 1;
  }
  recomputeUsageFromIndex(ctx.db, ctx.userId);
  return count;
}

/** 清理超过保留期的回收站条目；返回清理数量。 */
export async function cleanupExpiredTrash(ctx: FsCtx): Promise<number> {
  if (ctx.retentionDays <= 0) return 0;
  const cutoff = new Date(Date.now() - ctx.retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const rows = ctx.db
    .prepare("SELECT id FROM trash WHERE user_id = ? AND deleted_at < ?")
    .all(ctx.userId, cutoff) as { id: number }[];
  if (rows.length === 0) return 0;
  return purgeTrash(
    ctx,
    rows.map((row) => row.id),
  );
}

export async function ensureRecycleDir(ctx: FsCtx): Promise<void> {
  await mkdir(path.join(ctx.userRoot, RECYCLE_DIR), { recursive: true });
}

/** 把 zip 解压到同目录下的同名文件夹；失败清理半成品。 */
export async function unpackZip(
  ctx: FsCtx,
  relative: string,
): Promise<{ entry: FsEntry; files: number; bytes: number }> {
  if (!relative) throw new HttpError(400, "bad_request", "不能解压根目录");
  const abs = absOf(ctx, relative);
  const info = await statOrNull(abs);
  if (!info) notFound();
  if (!info.isFile()) throw new HttpError(400, "bad_request", "只能解压文件");
  if (path.extname(abs).toLowerCase() !== ".zip") {
    throw new HttpError(400, "bad_request", "只支持 .zip 压缩包");
  }
  const parentRel = relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : "";
  const base = path.basename(abs, path.extname(abs));
  const name = sanitizeName(base) || "unpacked";
  const parentAbs = await existingDir(ctx, parentRel);
  await ensureNameFree(parentAbs, name);
  const destRel = parentRel ? `${parentRel}/${name}` : name;
  const destAbs = path.join(parentAbs, name);

  let totals: { files: number; bytes: number };
  try {
    totals = inspectZipEntries(abs, UNPACK_ZIP_LIMITS, "压缩包");
  } catch (err) {
    throw new HttpError(400, "bad_request", err instanceof Error ? err.message : "压缩包检查失败");
  }
  const quota = ctx.quotaBytes ?? Number.POSITIVE_INFINITY;
  const used = usageOf(ctx.db, ctx.userId).bytes;
  if (used + totals.bytes > quota) {
    throw new HttpError(413, "quota_exceeded", "解压后空间不足，请清理文件或调整配额");
  }

  const before = await stat(abs);
  await mkdir(destAbs);
  try {
    await extractZip(abs, destAbs, "压缩包", UNPACK_ZIP_LIMITS);
    const after = await stat(abs);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error("压缩包在解压过程中被修改");
    }
  } catch (err) {
    await rm(destAbs, { recursive: true, force: true }).catch(() => {});
    throw new HttpError(400, "bad_request", err instanceof Error ? err.message : "解压失败");
  }

  await refresh(ctx, destRel);
  const entry = await statEntry(ctx.userRoot, destRel);
  if (!entry) notFound();
  return { entry, files: totals.files, bytes: totals.bytes };
}
