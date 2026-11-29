import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Transform } from "node:stream";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DEFAULT_EXTENSION_BLACKLIST } from "@carp2/shared";
import { refreshIndexPath, recomputeUsageFromIndex, usageOf } from "./fs-index.js";
import { HttpError } from "./http/respond.js";
import { resolveWithin, sanitizeName } from "./storage.js";

/**
 * 分片上传（v2）：8 MiB 一片，乱序到达；服务端维护「已收分片位图 + 每片 SHA-256」。
 *
 * 可靠性约定：
 * - 分片先写临时文件，校验精确大小与可选哈希，再原子改名；同片并发不互相截断。
 * - complete 只接受完整位图；缺片/损坏可重传，不再出现「received 已满但永远缺片」。
 * - complete 成功保留会话 24h 用于幂等重试；重复 complete 返回同一结果。
 * - 覆盖先备份旧文件，改名失败可回滚；keep-both 自动生成不冲突的名字。
 */

export const CHUNK_SIZE = 8 * 1024 * 1024;
const STALE_UPLOAD_MS = 24 * 60 * 60 * 1000;
const COMPLETED_UPLOAD_RETENTION_MS = 24 * 60 * 60 * 1000;

export type UploadMode = "reject" | "overwrite" | "keep-both";

export interface UploadCtx {
  db: DatabaseSync;
  userId: number;
  /** 用户存储根绝对路径。 */
  userRoot: string;
  /** data/tmp 绝对路径。 */
  tmpDir: string;
  maxUploadSize: number;
  quotaPerUser: number;
  /** 仅测试用：覆盖默认分片大小。 */
  chunkSize?: number;
}

interface UploadRow {
  id: string;
  user_id: number;
  target_path: string;
  size: number;
  chunk_size: number;
  received: number;
  created_at: string;
  updated_at: string;
  mode: UploadMode;
  chunks: string;
  chunk_hashes: string;
  checksum: string | null;
  fingerprint: string | null;
  completed_at: string | null;
  result_path: string | null;
}

export interface UploadSessionView {
  id: string;
  targetPath: string;
  size: number;
  chunkSize: number;
  received: number;
  /** 总分片数。 */
  chunks: number;
  /** 已收分片数；与 received 一起用于恢复判断。 */
  receivedChunks: number;
  /** 已收分片序号；断点续传只补缺失片，不受乱序影响。 */
  receivedIndices: number[];
  mode: UploadMode;
  fingerprint: string | null;
  completed: boolean;
  resultPath: string | null;
  createdAt: string;
}

export interface UploadInitResult extends UploadSessionView {
  chunks: number;
}

function sessionDir(ctx: UploadCtx, id: string): string {
  return path.join(ctx.tmpDir, id);
}

function chunkFile(ctx: UploadCtx, id: string, index: number): string {
  return path.join(sessionDir(ctx, id), `${index}.part`);
}

function chunksOf(row: { size: number; chunk_size: number }): number {
  return Math.max(1, Math.ceil(row.size / row.chunk_size));
}

function expectedChunkSize(row: { size: number; chunk_size: number }, index: number): number {
  return Math.max(0, Math.min(row.chunk_size, row.size - index * row.chunk_size));
}

function parseChunkSet(raw: string | null): Set<number> {
  try {
    const value = JSON.parse(raw ?? "[]") as unknown;
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((item): item is number => Number.isInteger(item)));
  } catch {
    return new Set();
  }
}

function parseChunkHashes(raw: string | null): Record<string, string> {
  try {
    const value = JSON.parse(raw ?? "{}") as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return value as Record<string, string>;
  } catch {
    return {};
  }
}

function toView(row: UploadRow): UploadSessionView {
  const received = parseChunkSet(row.chunks);
  return {
    id: row.id,
    targetPath: row.target_path,
    size: row.size,
    chunkSize: row.chunk_size,
    received: row.received,
    chunks: chunksOf(row),
    receivedChunks: received.size,
    receivedIndices: [...received].sort((a, b) => a - b),
    mode: row.mode,
    fingerprint: row.fingerprint,
    completed: row.completed_at !== null,
    resultPath: row.result_path,
    createdAt: row.created_at,
  };
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

function touch(ctx: UploadCtx, id: string, received: number, chunks: Set<number>, hashes: Record<string, string>): void {
  ctx.db
    .prepare(
      "UPDATE upload_sessions SET received = ?, chunks = ?, chunk_hashes = ?, updated_at = ? WHERE id = ?",
    )
    .run(
      received,
      JSON.stringify([...chunks].sort((a, b) => a - b)),
      JSON.stringify(hashes),
      new Date().toISOString(),
      id,
    );
}

/** 同一分片的并发写串行化；不同分片可并行。 */
const chunkLocks = new Map<string, Promise<unknown>>();

async function withChunkLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = chunkLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(
    () => current,
    () => current,
  );
  chunkLocks.set(key, chained);
  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (chunkLocks.get(key) === chained) chunkLocks.delete(key);
  }
}

export interface InitUploadOptions {
  fingerprint?: string;
  checksum?: string;
}

export async function initUpload(
  ctx: UploadCtx,
  dirRel: string,
  rawName: string,
  size: number,
  overwriteOrMode: boolean | UploadMode = false,
  options: InitUploadOptions = {},
): Promise<UploadInitResult> {
  const mode: UploadMode =
    typeof overwriteOrMode === "string"
      ? overwriteOrMode
      : overwriteOrMode
        ? "overwrite"
        : "reject";
  if (!["reject", "overwrite", "keep-both"].includes(mode)) {
    throw new HttpError(400, "bad_request", "冲突策略不合法");
  }

  const name = sanitizeName(rawName);
  if (!name) throw new HttpError(400, "invalid_name", "文件名不合法");
  if (!Number.isInteger(size) || size <= 0) {
    throw new HttpError(400, "bad_request", "文件大小不合法");
  }
  if (size > ctx.maxUploadSize) {
    throw new HttpError(413, "payload_too_large", "超过单文件大小上限");
  }
  const ext = extensionOf(name);
  if (ext && (DEFAULT_EXTENSION_BLACKLIST as readonly string[]).includes(ext)) {
    throw new HttpError(400, "extension_blocked", "出于安全考虑，该类型文件不允许上传");
  }

  const dirAbs = resolveWithin(ctx.userRoot, dirRel);
  if (!dirAbs) throw new HttpError(400, "bad_request", "路径不合法");
  const dirInfo = await stat(dirAbs).catch(() => null);
  if (!dirInfo?.isDirectory()) throw new HttpError(404, "not_found", "目标目录不存在");

  const targetRel = dirRel ? `${dirRel}/${name}` : name;
  const targetAbs = path.join(dirAbs, name);
  const existing = await stat(targetAbs).catch(() => null);
  if (existing?.isDirectory() && mode === "reject") {
    throw new HttpError(409, "name_exists", "同名文件夹已存在，请先改名或删除");
  }
  if (existing && mode === "reject") {
    throw new HttpError(409, "name_exists", "同名文件已存在");
  }

  const usage = usageOf(ctx.db, ctx.userId);
  const freed = mode === "overwrite" && existing?.isFile() ? existing.size : 0;
  const reserved = (
    ctx.db
      .prepare(
        "SELECT COALESCE(SUM(size), 0) AS bytes FROM upload_sessions WHERE user_id = ? AND completed_at IS NULL",
      )
      .get(ctx.userId) as { bytes: number }
  ).bytes;
  if (usage.bytes - freed + reserved + size > ctx.quotaPerUser) {
    throw new HttpError(413, "quota_exceeded", "空间不足（含未完成上传），请先清理文件或取消未完成的上传");
  }

  const id = randomUUID();
  const chunkSize = ctx.chunkSize ?? CHUNK_SIZE;
  const now = new Date().toISOString();
  await mkdir(sessionDir(ctx, id), { recursive: true });
  ctx.db
    .prepare(
      `INSERT INTO upload_sessions
         (id, user_id, target_path, size, chunk_size, received, created_at, updated_at, mode, chunks, chunk_hashes, checksum, fingerprint)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, '[]', '{}', ?, ?)`,
    )
    .run(
      id,
      ctx.userId,
      targetRel,
      size,
      chunkSize,
      now,
      now,
      mode,
      options.checksum?.toLowerCase() ?? null,
      options.fingerprint ?? null,
    );

  return {
    id,
    targetPath: targetRel,
    size,
    chunkSize,
    received: 0,
    chunks: chunksOf({ size, chunk_size: chunkSize }),
    receivedChunks: 0,
    receivedIndices: [],
    mode,
    fingerprint: options.fingerprint ?? null,
    completed: false,
    resultPath: null,
    createdAt: now,
  };
}

function rowOf(ctx: UploadCtx, id: string): UploadRow {
  const row = ctx.db
    .prepare("SELECT * FROM upload_sessions WHERE id = ? AND user_id = ?")
    .get(id, ctx.userId) as UploadRow | undefined;
  if (!row) throw new HttpError(404, "upload_not_found", "上传任务不存在或已过期");
  return row;
}

export async function writeChunk(
  ctx: UploadCtx,
  id: string,
  index: number,
  body: Readable,
  clientHash?: string,
): Promise<{ received: number; receivedChunks: number; chunks: number }> {
  return withChunkLock(`${id}:${index}`, async () => {
    const row = rowOf(ctx, id);
    if (row.completed_at) throw new HttpError(409, "upload_completed", "上传已完成");
    const total = chunksOf(row);
    if (!Number.isInteger(index) || index < 0 || index >= total) {
      throw new HttpError(400, "bad_request", "分片序号不合法");
    }
    const expected = expectedChunkSize(row, index);
    if (expected <= 0) throw new HttpError(400, "bad_request", "分片序号不合法");

    await mkdir(sessionDir(ctx, id), { recursive: true });
    const finalFile = chunkFile(ctx, id, index);
    const tempFile = `${finalFile}.tmp-${randomUUID()}`;
    const digest = createHash("sha256");
    let written = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        written += chunk.length;
        if (written > expected) {
          callback(new HttpError(413, "payload_too_large", "分片大小与声明不一致"));
          return;
        }
        digest.update(chunk);
        callback(null, chunk);
      },
    });

    try {
      await pipeline(body, limiter, createWriteStream(tempFile, { flags: "wx" }));
      if (written !== expected) {
        throw new HttpError(400, "chunk_size_mismatch", "分片大小与声明不一致，请重传该分片");
      }
      const hash = digest.digest("hex");
      if (clientHash && clientHash.toLowerCase() !== hash) {
        throw new HttpError(400, "chunk_checksum_mismatch", "分片校验失败，请重传该分片");
      }
      await rm(finalFile, { force: true });
      await rename(tempFile, finalFile);
      const chunks = parseChunkSet(row.chunks);
      const hashes = parseChunkHashes(row.chunk_hashes);
      const already = chunks.has(index);
      chunks.add(index);
      hashes[String(index)] = hash;
      const received = already ? row.received : row.received + expected;
      touch(ctx, id, received, chunks, hashes);
      return { received, receivedChunks: chunks.size, chunks: total };
    } catch (err) {
      await rm(tempFile, { force: true }).catch(() => undefined);
      throw err;
    }
  });
}

async function appendChunk(source: string, target: string, first: boolean, digest: ReturnType<typeof createHash>): Promise<void> {
  const sink = createWriteStream(target, { flags: first ? "w" : "a" });
  try {
    for await (const chunk of createReadStream(source)) {
      const buffer = chunk as Buffer;
      digest.update(buffer);
      if (!sink.write(buffer)) {
        await new Promise<void>((resolve, reject) => {
          sink.once("drain", resolve);
          sink.once("error", reject);
        });
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      sink.end(() => resolve());
      sink.once("error", reject);
    });
  }
}

async function uniqueTarget(parentAbs: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 1; i < 10_000; i += 1) {
    const candidate = path.join(parentAbs, `${stem} (${i})${ext}`);
    if (!(await stat(candidate).catch(() => null))) return candidate;
  }
  throw new HttpError(409, "name_exists", "无法生成不冲突的文件名");
}

export async function completeUpload(
  ctx: UploadCtx,
  id: string,
  _overwrite = false,
): Promise<{ path: string; size: number }> {
  const row = rowOf(ctx, id);
  if (row.completed_at) {
    return { path: row.result_path ?? row.target_path, size: row.size };
  }

  const total = chunksOf(row);
  const chunks = parseChunkSet(row.chunks);
  for (let index = 0; index < total; index += 1) {
    if (!chunks.has(index)) {
      throw new HttpError(400, "upload_incomplete", "还有分片未上传");
    }
    const info = await stat(chunkFile(ctx, id, index)).catch(() => null);
    if (!info || info.size !== expectedChunkSize(row, index)) {
      const expected = expectedChunkSize(row, index);
      throw new HttpError(400, "upload_incomplete", `分片 ${index} 缺失或大小不正确（期望 ${expected} 字节）`);
    }
  }

  const targetAbs = resolveWithin(ctx.userRoot, row.target_path);
  if (!targetAbs) throw new HttpError(400, "bad_request", "目标路径不合法");
  const parentAbs = path.dirname(targetAbs);
  const parentInfo = await stat(parentAbs).catch(() => null);
  if (!parentInfo?.isDirectory()) throw new HttpError(404, "not_found", "目标目录不存在");

  const existing = await stat(targetAbs).catch(() => null);
  if (existing?.isDirectory()) {
    throw new HttpError(409, "name_exists", "目标已存在同名文件夹，请先改名或删除");
  }
  if (existing && row.mode === "reject") {
    throw new HttpError(409, "name_exists", "同名文件已存在");
  }

  const usage = usageOf(ctx.db, ctx.userId);
  const freed = row.mode === "overwrite" && existing?.isFile() ? existing.size : 0;
  if (usage.bytes - freed + row.size > ctx.quotaPerUser) {
    throw new HttpError(413, "quota_exceeded", "空间不足，请先清理文件或回收站");
  }

  const resultAbs = existing && row.mode === "keep-both" ? await uniqueTarget(parentAbs, path.basename(targetAbs)) : targetAbs;
  const resultRel = path.relative(ctx.userRoot, resultAbs).split(path.sep).join("/");
  const part = path.join(parentAbs, `.carp2-upload-${id}.part`);
  const backup = path.join(parentAbs, `.carp2-upload-${id}.old`);
  const digest = createHash("sha256");

  try {
    for (let index = 0; index < total; index += 1) {
      await appendChunk(chunkFile(ctx, id, index), part, index === 0, digest);
    }
    const finalHash = digest.digest("hex");
    if (row.checksum && row.checksum.toLowerCase() !== finalHash) {
      throw new HttpError(400, "file_checksum_mismatch", "文件校验失败，请重新上传");
    }

    if (existing && row.mode === "overwrite") {
      await rm(backup, { force: true }).catch(() => undefined);
      await rename(targetAbs, backup);
    }
    try {
      await rename(part, resultAbs);
    } catch (err) {
      if (existing && row.mode === "overwrite") await rename(backup, targetAbs).catch(() => undefined);
      throw err;
    }
    if (existing && row.mode === "overwrite") await rm(backup, { force: true }).catch(() => undefined);

    ctx.db
      .prepare(
        "UPDATE upload_sessions SET completed_at = ?, result_path = ?, checksum = ?, received = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        new Date().toISOString(),
        resultRel,
        finalHash,
        row.size,
        new Date().toISOString(),
        id,
      );
  } catch (err) {
    await rm(part, { force: true }).catch(() => undefined);
    throw err;
  }

  await rm(sessionDir(ctx, id), { recursive: true, force: true }).catch(() => undefined);
  await refreshIndexPath(ctx.db, ctx.userId, ctx.userRoot, resultRel);
  recomputeUsageFromIndex(ctx.db, ctx.userId);
  return { path: resultRel, size: row.size };
}

async function removeSessionDir(ctx: UploadCtx, id: string): Promise<void> {
  // Windows 上分片文件可能仍被正在收尾的写入句柄占用，删除会短暂 EBUSY/EPERM。
  // 取消必须保持幂等且不能因此变成 500；失败时留待启动清理扫描。
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await rm(sessionDir(ctx, id), { recursive: true, force: true });
      return;
    } catch {
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}

export async function cancelUpload(ctx: UploadCtx, id: string): Promise<void> {
  const row = ctx.db
    .prepare("SELECT * FROM upload_sessions WHERE id = ? AND user_id = ?")
    .get(id, ctx.userId) as UploadRow | undefined;
  // 已取消/已过期：重复取消视为成功，避免前端重试或双击时报 404。
  if (!row) return;
  if (row.completed_at) throw new HttpError(409, "upload_completed", "上传已完成，不能取消");
  ctx.db.prepare("DELETE FROM upload_sessions WHERE id = ? AND user_id = ?").run(id, ctx.userId);
  await removeSessionDir(ctx, id);
}

export function activeUploads(ctx: UploadCtx): UploadSessionView[] {
  const rows = ctx.db
    .prepare(
      "SELECT * FROM upload_sessions WHERE user_id = ? AND completed_at IS NULL ORDER BY updated_at DESC",
    )
    .all(ctx.userId) as unknown as UploadRow[];
  return rows.map(toView);
}

/** 查询单个上传（含已完成，用于 complete 幂等重试）。 */
export function getUpload(ctx: UploadCtx, id: string): UploadSessionView | null {
  const row = ctx.db
    .prepare("SELECT * FROM upload_sessions WHERE id = ? AND user_id = ?")
    .get(id, ctx.userId) as unknown as UploadRow | undefined;
  return row ? toView(row) : null;
}

/** 启动时清理超时上传；已完成会话保留 24h 供幂等重试，也会清理分片目录。 */
export async function cleanupStaleUploads(db: DatabaseSync, tmpDir: string): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_UPLOAD_MS).toISOString();
  const completedCutoff = new Date(Date.now() - COMPLETED_UPLOAD_RETENTION_MS).toISOString();
  const rows = db
    .prepare(
      "SELECT id FROM upload_sessions WHERE updated_at < ? OR (completed_at IS NOT NULL AND completed_at < ?)",
    )
    .all(cutoff, completedCutoff) as { id: string }[];
  for (const row of rows) {
    db.prepare("DELETE FROM upload_sessions WHERE id = ?").run(row.id);
    await rm(path.join(tmpDir, row.id), { recursive: true, force: true }).catch(() => undefined);
  }
  return rows.length;
}
