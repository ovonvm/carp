import { randomBytes } from "node:crypto";
import { opendir, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createLogger } from "./logger.js";

/**
 * 轻量索引（M2 方案 A）：
 * - 列表接口永远 stat 磁盘，外部改动天然可见；
 * - 索引只服务搜索与配额统计，靠「操作增量维护 + 启动后台扫描 + 手动重建」跟上。
 * 索引丢了也没关系：rebuildUserIndex 会重新长出来。
 */

export const RECYCLE_DIR = ".carp2-recycle";

const log = createLogger("index");

export interface IndexedEntry {
  path: string;
  parent: string;
  name: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
  /** 稳定身份；不传时创建新 uid，更新已有行时保留旧 uid。 */
  uid?: string | null;
}

export interface SearchHit {
  uid: string | null;
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
}

/** 32 位十六进制随机 uid；与路径解耦，重命名/移动不变。 */
export function newFileUid(): string {
  return randomBytes(16).toString("hex");
}

/** POSIX 相对路径的父目录；根目录返回 ""。 */
export function parentOf(relativePath: string): string {
  const idx = relativePath.lastIndexOf("/");
  return idx <= 0 ? "" : relativePath.slice(0, idx);
}

export function entryFromStat(
  relativePath: string,
  info: { isDirectory(): boolean; size: number; mtimeMs: number },
): IndexedEntry {
  const isDir = info.isDirectory();
  return {
    path: relativePath,
    parent: parentOf(relativePath),
    name: relativePath.slice(relativePath.lastIndexOf("/") + 1),
    isDir,
    size: isDir ? 0 : info.size,
    mtimeMs: Math.floor(info.mtimeMs),
  };
}

const UPSERT_SQL = `
INSERT INTO fs_index (user_id, path, parent, name, is_dir, size, mtime_ms, uid)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(user_id, path) DO UPDATE SET
  parent = excluded.parent,
  name = excluded.name,
  is_dir = excluded.is_dir,
  size = excluded.size,
  mtime_ms = excluded.mtime_ms,
  uid = COALESCE(fs_index.uid, excluded.uid),
  indexed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
`;

export function upsertIndexEntry(db: DatabaseSync, userId: number, entry: IndexedEntry): void {
  db.prepare(UPSERT_SQL).run(
    userId,
    entry.path,
    entry.parent,
    entry.name,
    entry.isDir ? 1 : 0,
    entry.size,
    entry.mtimeMs,
    entry.uid ?? newFileUid(),
  );
}

/** 当前路径对应的稳定 uid；不存在返回 null。 */
export function uidOfPath(db: DatabaseSync, userId: number, relativePath: string): string | null {
  const row = db
    .prepare("SELECT uid FROM fs_index WHERE user_id = ? AND path = ?")
    .get(userId, relativePath) as { uid: string | null } | undefined;
  return row?.uid ?? null;
}

/** uid 当前所在路径；文件被移动后仍能解析。 */
export function pathOfUid(db: DatabaseSync, userId: number, uid: string): string | null {
  const row = db
    .prepare("SELECT path FROM fs_index WHERE user_id = ? AND uid = ?")
    .get(userId, uid) as { path: string } | undefined;
  return row?.path ?? null;
}

/** 恢复回收站条目时把旧 uid 写回索引。 */
export function setIndexUid(
  db: DatabaseSync,
  userId: number,
  relativePath: string,
  uid: string,
): void {
  db.prepare("UPDATE fs_index SET uid = ? WHERE user_id = ? AND path = ?").run(
    uid,
    userId,
    relativePath,
  );
}

/** 移动/重命名目录时保持整棵子树的 uid，避免收藏/分享/最近断链。 */
export function moveIndexSubtree(
  db: DatabaseSync,
  userId: number,
  fromPath: string,
  toPath: string,
): void {
  if (fromPath === toPath) return;
  const rows = db
    .prepare("SELECT path FROM fs_index WHERE user_id = ? AND (path = ? OR path LIKE ? ESCAPE '\\')")
    .all(userId, fromPath, `${escapeLike(fromPath)}/%`) as { path: string }[];
  if (rows.length === 0) return;
  const update = db.prepare(
    "UPDATE fs_index SET path = ?, parent = ?, name = ? WHERE user_id = ? AND path = ?",
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      const suffix = row.path.slice(fromPath.length);
      const next = `${toPath}${suffix}`;
      update.run(next, parentOf(next), path.posix.basename(next), userId, row.path);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** 某棵子树内「路径 → uid」快照；重建索引时用于保留身份。 */
export function snapshotIndexUids(
  db: DatabaseSync,
  userId: number,
  relativePath: string,
): Map<string, string> {
  const rows = relativePath
    ? (db
        .prepare(
          "SELECT path, uid FROM fs_index WHERE user_id = ? AND uid IS NOT NULL AND (path = ? OR path LIKE ? ESCAPE '\\')",
        )
        .all(userId, relativePath, `${escapeLike(relativePath)}/%`) as { path: string; uid: string }[])
    : (db
        .prepare("SELECT path, uid FROM fs_index WHERE user_id = ? AND uid IS NOT NULL")
        .all(userId) as { path: string; uid: string }[]);
  return new Map(rows.map((row) => [row.path, row.uid]));
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** 删除一条及其整个子树（移动/删除目录时调用）。 */
export function removeIndexSubtree(db: DatabaseSync, userId: number, relativePath: string): void {
  if (relativePath === "") {
    db.prepare("DELETE FROM fs_index WHERE user_id = ?").run(userId);
    return;
  }
  const prefix = `${relativePath}/`;
  db.prepare("DELETE FROM fs_index WHERE user_id = ? AND (path = ? OR path LIKE ? ESCAPE '\\')").run(
    userId,
    relativePath,
    `${escapeLike(prefix)}%`,
  );
}

export function searchIndex(
  db: DatabaseSync,
  userId: number,
  query: string,
  options: { parent?: string; limit?: number } = {},
): SearchHit[] {
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const pattern = `%${escapeLike(query)}%`;
  // 显式传 parent（含空串=根目录）时只看该目录；不传则全空间搜索。
  const scoped = options.parent !== undefined;
  const parent = options.parent ?? "";
  const rows = (
    scoped
      ? db
          .prepare(
            "SELECT uid, path, name, is_dir, size, mtime_ms FROM fs_index WHERE user_id = ? AND parent = ? AND name LIKE ? ESCAPE '\\' ORDER BY is_dir DESC, name LIMIT ?",
          )
          .all(userId, parent, pattern, limit)
      : db
          .prepare(
            "SELECT uid, path, name, is_dir, size, mtime_ms FROM fs_index WHERE user_id = ? AND name LIKE ? ESCAPE '\\' ORDER BY is_dir DESC, path LIMIT ?",
          )
          .all(userId, pattern, limit)
  ) as { uid: string | null; path: string; name: string; is_dir: number; size: number; mtime_ms: number }[];

  return rows.map((row) => ({
    uid: row.uid,
    path: row.path,
    name: row.name,
    isDir: row.is_dir === 1,
    size: row.size,
    mtimeMs: row.mtime_ms,
  }));
}

export function usageOf(db: DatabaseSync, userId: number): { bytes: number; files: number } {
  const row = db
    .prepare("SELECT bytes, files FROM user_usage WHERE user_id = ?")
    .get(userId) as { bytes: number; files: number } | undefined;
  return row ?? { bytes: 0, files: 0 };
}

/** 用索引里的文件求和刷新用量（操作后调用，索引错时也能自愈）。 */
export function recomputeUsageFromIndex(db: DatabaseSync, userId: number): { bytes: number; files: number } {
  const row = db
    .prepare(
      "SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS files FROM fs_index WHERE user_id = ? AND is_dir = 0",
    )
    .get(userId) as { bytes: number; files: number };
  db.prepare(
    "INSERT INTO user_usage (user_id, bytes, files) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET bytes = excluded.bytes, files = excluded.files, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
  ).run(userId, row.bytes, row.files);
  return row;
}

/** 从一个相对目录（或文件）开始递归写入索引，返回文件数与字节数。 */
async function walkIndex(
  db: DatabaseSync,
  userId: number,
  userRootAbs: string,
  startRel: string,
  uidMap: Map<string, string> = new Map(),
): Promise<{ files: number; bytes: number }> {
  const insert = db.prepare(UPSERT_SQL);
  const uidFor = (rel: string): string => uidMap.get(rel) ?? newFileUid();
  let files = 0;
  let bytes = 0;

  const startAbs = startRel ? path.join(userRootAbs, startRel) : userRootAbs;
  let info;
  try {
    info = await stat(startAbs);
  } catch {
    return { files, bytes };
  }
  if (info.isFile()) {
    insert.run(
      userId,
      startRel,
      parentOf(startRel),
      path.basename(startRel),
      0,
      info.size,
      Math.floor(info.mtimeMs),
      uidFor(startRel),
    );
    return { files: 1, bytes: info.size };
  }

  const stack: { abs: string; rel: string }[] = [{ abs: startAbs, rel: startRel }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let dir: AsyncIterable<Dirent>;
    try {
      dir = await opendir(current.abs);
    } catch {
      continue;
    }
    for await (const child of dir) {
      if (current.rel === "" && child.name === RECYCLE_DIR) continue;
      if (child.isSymbolicLink()) continue;
      const rel = current.rel ? `${current.rel}/${child.name}` : child.name;
      if (child.isDirectory()) {
        insert.run(userId, rel, parentOf(rel), child.name, 1, 0, 0, uidFor(rel));
        stack.push({ abs: path.join(current.abs, child.name), rel });
      } else if (child.isFile()) {
        try {
          const fileInfo = await stat(path.join(current.abs, child.name));
          insert.run(
            userId,
            rel,
            parentOf(rel),
            child.name,
            0,
            fileInfo.size,
            Math.floor(fileInfo.mtimeMs),
            uidFor(rel),
          );
          files += 1;
          bytes += fileInfo.size;
        } catch {
          // 单个文件读不到就跳过
        }
      }
    }
  }
  return { files, bytes };
}

/** 重建某个用户的索引与用量；返回扫描结果。 */
export async function rebuildUserIndex(
  db: DatabaseSync,
  userId: number,
  userRootAbs: string,
): Promise<{ files: number; bytes: number }> {
  const uidMap = snapshotIndexUids(db, userId, "");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM fs_index WHERE user_id = ?").run(userId);
    const result = await walkIndex(db, userId, userRootAbs, "", uidMap);
    db.prepare(
      "INSERT INTO user_usage (user_id, bytes, files) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET bytes = excluded.bytes, files = excluded.files, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
    ).run(userId, result.bytes, result.files);
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** 单条路径变化后刷新索引（文件直接 upsert，目录整棵重扫）。 */
export async function refreshIndexPath(
  db: DatabaseSync,
  userId: number,
  userRootAbs: string,
  relativePath: string,
): Promise<void> {
  if (relativePath === "") {
    await rebuildUserIndex(db, userId, userRootAbs);
    return;
  }
  const uidMap = snapshotIndexUids(db, userId, relativePath);
  removeIndexSubtree(db, userId, relativePath);
  await walkIndex(db, userId, userRootAbs, relativePath, uidMap);
  recomputeUsageFromIndex(db, userId);
}

let bootstrapping = false;

/** 启动后后台扫描全部用户；失败只记日志，不阻塞服务。 */
export async function bootstrapIndexes(db: DatabaseSync, fileRoot: string): Promise<void> {
  if (bootstrapping) return;
  bootstrapping = true;
  try {
    const users = db.prepare("SELECT id, username, root_path FROM users").all() as {
      id: number;
      username: string;
      root_path: string;
    }[];
    for (const user of users) {
      try {
        const result = await rebuildUserIndex(db, user.id, path.join(fileRoot, user.root_path));
        log.info(`索引重建完成：${user.username}（${result.files} 个文件，${result.bytes} 字节）`);
      } catch (err) {
        log.warn(`索引重建失败：${user.username}：${(err as Error).message}`);
      }
    }
  } finally {
    bootstrapping = false;
  }
}
