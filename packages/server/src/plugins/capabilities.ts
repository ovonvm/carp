import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, realpath, rename, stat as statFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FsEntry } from "@carp2/shared";
import { refreshIndexPath, usageOf } from "../fs-index.js";
import { deletePaths } from "../fs-ops.js";
import { withUserLock } from "../locks.js";
import { listDirectory, resolveRealWithin, resolveWithin, statEntry } from "../storage.js";
import type { PluginPermission } from "./manifest.js";

/**
 * 插件能力层：插件子进程拿不到用户文件，只能通过 RPC 请宿主代做。
 * 每次调用都带着当前请求的用户上下文，路径必须在用户根目录内。
 */

export class CapabilityError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface CapabilityScope {
  userId: number;
  rootPath: string;
  permissions: readonly PluginPermission[];
  /** 插件自己的数据目录；importFile 的源文件只允许在这里。 */
  pluginDataDir: string;
}

export interface CapabilityDeps {
  db?: DatabaseSync;
  retentionDays: number;
  /** 默认用户配额（字节）；users.quota_bytes>0 时以用户配置为准。 */
  quotaPerUser: number;
}

const READ_OPS = new Set(["list", "stat", "readText", "quota"]);
const WRITE_OPS = new Set(["writeText", "mkdir", "rename", "remove", "importFile"]);
const MAX_READ_BYTES = 4 * 1024 * 1024;

function requirePermission(scope: CapabilityScope, op: string): void {
  const needed: PluginPermission | null = READ_OPS.has(op)
    ? "fs:read"
    : WRITE_OPS.has(op)
      ? "fs:write"
      : null;
  if (!needed || !scope.permissions.includes(needed)) {
    throw new CapabilityError("plugin_permission", `插件未声明 ${needed ?? "该能力"} 权限`);
  }
}

/** 插件可以传绝对路径（必须在用户根内）或相对路径；统一换算成 POSIX 相对路径。 */
function toRelative(scope: CapabilityScope, input: unknown): string {
  if (typeof input !== "string") throw new CapabilityError("bad_request", "路径必须是字符串");
  const raw = input.trim();
  if (raw.includes("\0")) throw new CapabilityError("bad_request", "路径不合法");
  if (raw === "" || raw === "." || raw === "/") return "";
  if (path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)) {
    const rel = path.relative(path.resolve(scope.rootPath), path.resolve(raw));
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new CapabilityError("plugin_path_outside", "路径越出了当前用户的根目录");
    }
    return rel.split(path.sep).join("/");
  }
  return raw.replace(/\\/g, "/");
}

function guardRecycle(rel: string): void {
  const first = rel.split("/")[0] ?? "";
  if (first === ".carp2-recycle") {
    throw new CapabilityError("plugin_permission", "插件不能直接操作回收站");
  }
}

async function realWithin(scope: CapabilityScope, rel: string): Promise<string> {
  const abs = await resolveRealWithin(scope.rootPath, rel);
  if (!abs) throw new CapabilityError("plugin_path_outside", "路径越出了当前用户的根目录");
  return abs;
}

async function listOp(scope: CapabilityScope, args: Record<string, unknown>): Promise<FsEntry[]> {
  const rel = toRelative(scope, args.path ?? "");
  guardRecycle(rel);
  const entries = await listDirectory(scope.rootPath, rel);
  if (!entries) throw new CapabilityError("not_found", "目录不存在或不可读");
  return entries;
}

async function statOp(scope: CapabilityScope, args: Record<string, unknown>): Promise<FsEntry | null> {
  const rel = toRelative(scope, args.path ?? "");
  guardRecycle(rel);
  const abs = resolveWithin(scope.rootPath, rel);
  if (!abs) throw new CapabilityError("plugin_path_outside", "路径越出了当前用户的根目录");
  // statEntry 对不存在/符号链接越界统一返回 null；不要先 realpath，否则“探测目标是否存在”会误报越界。
  return statEntry(scope.rootPath, rel);
}

async function readTextOp(scope: CapabilityScope, args: Record<string, unknown>): Promise<{ text: string; bytes: number; truncated: boolean }> {
  const rel = toRelative(scope, args.path ?? "");
  guardRecycle(rel);
  const abs = await realWithin(scope, rel);
  const info = await statFile(abs);
  if (!info.isFile()) throw new CapabilityError("bad_request", "目标不是文件");
  const maxBytes = Math.min(Number(args.maxBytes ?? MAX_READ_BYTES) || MAX_READ_BYTES, MAX_READ_BYTES);
  const truncated = info.size > maxBytes;
  const handle = await open(abs, "r");
  try {
    const buffer = Buffer.alloc(Math.min(info.size, maxBytes));
    await handle.read(buffer, 0, buffer.length, 0);
    return { text: buffer.toString("utf8"), bytes: info.size, truncated };
  } finally {
    await handle.close();
  }
}

async function writeTextOp(
  scope: CapabilityScope,
  args: Record<string, unknown>,
  deps: CapabilityDeps,
): Promise<{ bytes: number }> {
  const rel = toRelative(scope, args.path ?? "");
  guardRecycle(rel);
  if (!rel) throw new CapabilityError("bad_request", "不能写入用户根目录");
  if (typeof args.text !== "string") throw new CapabilityError("bad_request", "text 必须是字符串");
  const abs = resolveWithin(scope.rootPath, rel);
  if (!abs) throw new CapabilityError("plugin_path_outside", "路径越出了当前用户的根目录");
  await realWithinDir(scope, rel);

  const info = await lstat(abs).catch(() => null);
  if (info?.isSymbolicLink()) {
    throw new CapabilityError("plugin_path_outside", "不能通过符号链接写入文件");
  }
  if (info && !info.isFile()) throw new CapabilityError("bad_request", "目标不是普通文件");
  // 覆盖已有文件时先确认它的真实路径仍在根内；只检查父目录不足以挡住“文件本身是符号链接”。
  if (info) await realWithin(scope, rel);

  const bytes = Buffer.byteLength(args.text, "utf8");
  if (deps.db) {
    const used = usageOf(deps.db, scope.userId).bytes;
    const reserved = reservedBytesFor(deps.db, scope.userId);
    const quota = quotaBytesFor(deps.db, scope.userId, deps.quotaPerUser);
    if (used + reserved + bytes - (info?.size ?? 0) > quota) {
      throw new CapabilityError("quota_exceeded", "空间不足（含未完成上传），无法写入文件");
    }
  }

  await writeFile(abs, args.text, "utf8");
  if (deps.db) await refreshIndexPath(deps.db, scope.userId, scope.rootPath, rel);
  return { bytes };
}

/** 写入前校验父目录的真实路径仍在用户根内（防符号链接把写入引出根外）。 */
async function realWithinDir(scope: CapabilityScope, rel: string): Promise<void> {
  const parentRel = rel.split("/").slice(0, -1).join("/");
  const parentAbs = resolveWithin(scope.rootPath, parentRel);
  if (!parentAbs) throw new CapabilityError("plugin_path_outside", "路径越出了当前用户的根目录");
  const real = await resolveRealWithin(scope.rootPath, parentRel);
  if (!real) throw new CapabilityError("not_found", "父目录不存在");
}

async function mkdirOp(scope: CapabilityScope, args: Record<string, unknown>): Promise<{ path: string }> {
  const rel = toRelative(scope, args.path ?? "");
  guardRecycle(rel);
  if (!rel) throw new CapabilityError("bad_request", "不能创建用户根目录本身");
  const abs = resolveWithin(scope.rootPath, rel);
  if (!abs) throw new CapabilityError("plugin_path_outside", "路径越出了当前用户的根目录");
  await mkdir(abs, { recursive: true });
  return { path: rel };
}

async function renameOp(scope: CapabilityScope, args: Record<string, unknown>): Promise<{ path: string }> {
  const fromRel = toRelative(scope, args.from ?? "");
  const toRel = toRelative(scope, args.to ?? "");
  guardRecycle(fromRel);
  guardRecycle(toRel);
  if (!fromRel || !toRel) throw new CapabilityError("bad_request", "源和目标都必须是非根路径");
  const fromAbs = await realWithin(scope, fromRel);
  const toAbs = resolveWithin(scope.rootPath, toRel);
  if (!toAbs) throw new CapabilityError("plugin_path_outside", "目标路径越出了当前用户的根目录");
  await realWithinDir(scope, toRel);
  const exists = await statFile(toAbs).then(
    () => true,
    () => false,
  );
  if (exists) throw new CapabilityError("name_exists", "目标已存在");
  await rename(fromAbs, toAbs);
  return { path: toRel };
}

async function removeOp(scope: CapabilityScope, args: Record<string, unknown>, deps: CapabilityDeps): Promise<{ recycled: boolean }> {
  const rel = toRelative(scope, args.path ?? "");
  guardRecycle(rel);
  if (!rel) throw new CapabilityError("bad_request", "不能删除用户根目录");
  await realWithin(scope, rel);
  if (deps.db) {
    await deletePaths(
      { db: deps.db, userId: scope.userId, userRoot: scope.rootPath, retentionDays: deps.retentionDays },
      [rel],
    );
    return { recycled: true };
  }
  throw new CapabilityError("plugin_capability_unavailable", "宿主未提供回收站，删除不可用");
}

function quotaBytesFor(db: DatabaseSync, userId: number, fallback: number): number {
  const row = db.prepare("SELECT quota_bytes FROM users WHERE id = ?").get(userId) as { quota_bytes?: number } | undefined;
  const value = Number(row?.quota_bytes ?? 0);
  return value > 0 ? value : fallback;
}

function reservedBytesFor(db: DatabaseSync, userId: number): number {
  const row = db
    .prepare("SELECT COALESCE(SUM(size), 0) AS bytes FROM upload_sessions WHERE user_id = ?")
    .get(userId) as { bytes?: number } | undefined;
  return Number(row?.bytes ?? 0);
}

async function quotaOp(scope: CapabilityScope, deps: CapabilityDeps): Promise<{
  usedBytes: number;
  reservedBytes: number;
  quotaBytes: number;
  remainingBytes: number;
}> {
  if (!deps.db) throw new CapabilityError("plugin_capability_unavailable", "宿主未提供数据库，无法计算配额");
  const usedBytes = usageOf(deps.db, scope.userId).bytes;
  const reservedBytes = reservedBytesFor(deps.db, scope.userId);
  const quotaBytes = quotaBytesFor(deps.db, scope.userId, deps.quotaPerUser);
  return {
    usedBytes,
    reservedBytes,
    quotaBytes,
    remainingBytes: Math.max(0, quotaBytes - usedBytes - reservedBytes),
  };
}

function withinDir(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function importFileOp(
  scope: CapabilityScope,
  args: Record<string, unknown>,
  deps: CapabilityDeps,
): Promise<{ path: string; size: number }> {
  if (!deps.db) throw new CapabilityError("plugin_capability_unavailable", "宿主未提供数据库，无法导入文件");
  const db = deps.db;
  const sourceInput = typeof args.source === "string" ? args.source.trim() : "";
  if (!sourceInput) throw new CapabilityError("bad_request", "source 必须是非空路径");
  const toRel = toRelative(scope, args.to ?? "");
  guardRecycle(toRel);
  if (!toRel) throw new CapabilityError("bad_request", "目标必须是非根路径");

  const pluginDataReal = await realpath(path.resolve(scope.pluginDataDir)).catch(() => null);
  if (!pluginDataReal) throw new CapabilityError("plugin_capability_unavailable", "插件数据目录不存在");
  const sourceReal = await realpath(path.resolve(sourceInput)).catch(() => null);
  if (!sourceReal) throw new CapabilityError("not_found", "源文件不存在");
  if (!withinDir(pluginDataReal, sourceReal)) {
    throw new CapabilityError("plugin_path_outside", "源文件必须位于插件自己的数据目录内");
  }
  const sourceInfo = await statFile(sourceReal);
  if (!sourceInfo.isFile()) throw new CapabilityError("bad_request", "源路径不是文件");

  const destAbs = resolveWithin(scope.rootPath, toRel);
  if (!destAbs) throw new CapabilityError("plugin_path_outside", "目标路径越出了当前用户的根目录");
  await realWithinDir(scope, toRel);

  return withUserLock(scope.userId, async () => {
    await realWithinDir(scope, toRel);
    const exists = await statFile(destAbs).then(
      () => true,
      () => false,
    );
    if (exists) throw new CapabilityError("name_exists", "目标已存在");
    const used = usageOf(db, scope.userId).bytes;
    const reserved = reservedBytesFor(db, scope.userId);
    const quota = quotaBytesFor(db, scope.userId, deps.quotaPerUser);
    if (used + reserved + sourceInfo.size > quota) {
      throw new CapabilityError("quota_exceeded", "空间不足（含未完成上传），无法导入文件");
    }
    try {
      await rename(sourceReal, destAbs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
      await copyFile(sourceReal, destAbs, constants.COPYFILE_EXCL);
      await unlink(sourceReal);
    }
    await refreshIndexPath(db, scope.userId, scope.rootPath, toRel);
    return { path: toRel, size: sourceInfo.size };
  });
}

export async function executeCapability(
  op: string,
  args: Record<string, unknown>,
  scope: CapabilityScope,
  deps: CapabilityDeps,
): Promise<unknown> {
  requirePermission(scope, op);
  switch (op) {
    case "list":
      return listOp(scope, args);
    case "stat":
      return statOp(scope, args);
    case "readText":
      return readTextOp(scope, args);
    case "writeText":
      return writeTextOp(scope, args, deps);
    case "mkdir":
      return mkdirOp(scope, args);
    case "rename":
      return renameOp(scope, args);
    case "remove":
      return removeOp(scope, args, deps);
    case "quota":
      return quotaOp(scope, deps);
    case "importFile":
      return importFileOp(scope, args, deps);
    default:
      throw new CapabilityError("plugin_capability_unknown", `未知能力：${op}`);
  }
}
