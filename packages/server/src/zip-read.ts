import { closeSync, createReadStream, createWriteStream, fstatSync, openSync, readSync, statSync } from "node:fs";
import { lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";
import type { ZipEntryInfo, ZipLimits } from "./safe-zip.js";

/**
 * 纯 Node 的 ZIP 读取/解压器（store/deflate）。
 *
 * 旧实现依赖系统 tar：Windows 的 bsdtar 能读 zip，Linux 常见 GNU tar 不能，
 * 于是备份导入、插件安装、用户解压在不同平台上行为不一致。这里直接解析
 * ZIP 中央目录，并按条目流式解压，既跨平台，也不会把整个大备份读进内存。
 */

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32Update(crc: number, chunk: Buffer): number {
  let value = crc;
  for (const byte of chunk) value = CRC_TABLE[(value ^ byte) & 0xff]! ^ (value >>> 8);
  return value;
}

interface ReadEntry extends ZipEntryInfo {
  method: number;
  crc: number;
  compressedSize: number;
  localOffset: number;
  externalAttributes: number;
}

function fail(label: string, message: string): never {
  throw new Error(`${label}${message}`);
}

function normalizeName(raw: string, label: string, limits: ZipLimits): string {
  const name = raw.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  if (!name || name === ".") return "";
  if (name.includes("\0")) fail(label, "内包含非法路径");
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) fail(label, `内包含绝对路径：${raw}`);
  const segments = name.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    fail(label, `内包含越界路径：${raw}`);
  }
  if (segments.length > limits.maxDepth) fail(label, "目录层级过深");
  return segments.join("/");
}

function findEocd(buffer: Buffer): number {
  const start = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIG) return offset;
  }
  return -1;
}

function readEntries(zipPath: string, limits: ZipLimits, label: string): ReadEntry[] {
  const fd = openSync(zipPath, "r");
  try {
    const size = fstatSync(fd).size;
    if (size < 22) fail(label, "不是有效的 ZIP 文件");
    const tailSize = Math.min(size, 22 + 0xffff);
    const tail = Buffer.alloc(tailSize);
    readSync(fd, tail, 0, tailSize, size - tailSize);
    const eocd = findEocd(tail);
    if (eocd < 0) fail(label, "不是有效的 ZIP 文件（缺少中央目录）");
    const count = tail.readUInt16LE(eocd + 10);
    const centralSize = tail.readUInt32LE(eocd + 12);
    const centralOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      fail(label, "使用 ZIP64 格式，暂不支持");
    }
    if (centralOffset + centralSize > size) fail(label, "中央目录越界");
    const central = Buffer.alloc(centralSize);
    if (centralSize > 0) readSync(fd, central, 0, centralSize, centralOffset);

    const entries: ReadEntry[] = [];
    let files = 0;
    let bytes = 0;
    let cursor = 0;
    for (let index = 0; index < count; index += 1) {
      if (cursor + 46 > central.length || central.readUInt32LE(cursor) !== CENTRAL_SIG) {
        fail(label, "中央目录损坏");
      }
      const flags = central.readUInt16LE(cursor + 8);
      const method = central.readUInt16LE(cursor + 10);
      const crc = central.readUInt32LE(cursor + 16);
      const compressedSize = central.readUInt32LE(cursor + 20);
      const uncompressedSize = central.readUInt32LE(cursor + 24);
      const nameLength = central.readUInt16LE(cursor + 28);
      const extraLength = central.readUInt16LE(cursor + 30);
      const commentLength = central.readUInt16LE(cursor + 32);
      const externalAttributes = central.readUInt32LE(cursor + 38);
      const localOffset = central.readUInt32LE(cursor + 42);
      const nameStart = cursor + 46;
      const nameEnd = nameStart + nameLength;
      if (nameEnd + extraLength + commentLength > central.length) fail(label, "中央目录越界");
      if (flags & 0x1) fail(label, "包含加密条目，暂不支持");
      const rawName = central.subarray(nameStart, nameEnd).toString(flags & 0x800 ? "utf8" : "latin1");
      const name = normalizeName(rawName, label, limits);
      if (!name) {
        cursor = nameEnd + extraLength + commentLength;
        continue;
      }
      const isDir = rawName.endsWith("/") || (externalAttributes & 0x10) !== 0;
      if (isDir) {
        entries.push({ name, size: 0, isDir: true, method, crc, compressedSize, localOffset, externalAttributes });
      } else {
        const unixMode = (externalAttributes >>> 16) & 0xffff;
        const kind = unixMode & 0o170000;
        if (kind === 0o120000) fail(label, `包含符号链接：${rawName}`);
        if (kind !== 0 && kind !== 0o100000) fail(label, `包含不支持的文件类型：${rawName}`);
        if (method !== 0 && method !== 8) fail(label, `使用了不支持的压缩算法（${method}）：${rawName}`);
        files += 1;
        bytes += uncompressedSize;
        if (files > limits.maxFiles) fail(label, "文件数超过上限");
        if (bytes > limits.maxBytes) fail(label, "解压后体积超过上限");
        entries.push({ name, size: uncompressedSize, isDir: false, method, crc, compressedSize, localOffset, externalAttributes });
      }
      cursor = nameEnd + extraLength + commentLength;
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}

/** 读取并校验 ZIP 清单；只读中央目录，不整包读入内存。 */
export function readZipEntries(zipPath: string, limits: ZipLimits, label = "压缩包"): ZipEntryInfo[] {
  return readEntries(zipPath, limits, label).map(({ name, size, isDir }) => ({ name, size, isDir }));
}

async function extractEntry(
  zipPath: string,
  targetDir: string,
  entry: ReadEntry,
  info: { size: number },
  label: string,
): Promise<void> {
  const target = path.resolve(targetDir, entry.name);
  const root = path.resolve(targetDir);
  if (target !== root && !target.startsWith(root + path.sep)) fail(label, `内包含越界路径：${entry.name}`);
  if (entry.isDir) {
    await mkdir(target, { recursive: true });
    return;
  }
  await mkdir(path.dirname(target), { recursive: true });
  const existing = await lstat(target).catch(() => null);
  if (existing?.isSymbolicLink()) fail(label, `目标路径是符号链接：${entry.name}`);

  const header = Buffer.alloc(30);
  const fd = openSync(zipPath, "r");
  let dataStart: number;
  try {
    readSync(fd, header, 0, 30, entry.localOffset);
    if (header.readUInt32LE(0) !== LOCAL_SIG) fail(label, `条目损坏：${entry.name}`);
    dataStart = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    if (dataStart + entry.compressedSize > info.size) fail(label, `条目越界：${entry.name}`);
  } finally {
    closeSync(fd);
  }

  const tmp = `${target}.tmp-${randomBytes(6).toString("hex")}`;
  try {
    if (entry.compressedSize === 0) {
      await writeFile(tmp, Buffer.alloc(0), { mode: 0o600, flag: "wx" });
      if (entry.size !== 0) fail(label, `条目大小不符：${entry.name}`);
    } else {
      const stream = createReadStream(zipPath, {
        start: dataStart,
        end: dataStart + entry.compressedSize - 1,
      });
      let crc = 0xffffffff;
      let bytes = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          crc = crc32Update(crc, chunk);
          bytes += chunk.length;
          // 中央目录里的未压缩大小不可信：先按声明值截断，避免压缩炸弹在
          // 校验之前把磁盘写满。真正的 CRC/大小核对仍在流结束后进行。
          if (bytes > entry.size) {
            callback(new Error(`${label}内条目解压大小不符：${entry.name}`));
            return;
          }
          callback(null, chunk);
        },
      });
      const sink = createWriteStream(tmp, { mode: 0o600, flags: "wx" });
      if (entry.method === 8) {
        await pipeline(stream, createInflateRaw(), meter, sink);
      } else {
        await pipeline(stream, meter, sink);
      }
      const actualCrc = (crc ^ 0xffffffff) >>> 0;
      if (actualCrc !== entry.crc) fail(label, `条目 CRC 校验失败：${entry.name}`);
      if (bytes !== entry.size) fail(label, `条目解压大小不符：${entry.name}`);
    }
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** 解压已经校验过的 ZIP；按条目流式处理，写盘前确认目标不是符号链接。 */
export async function extractZipEntries(
  zipPath: string,
  targetDir: string,
  label = "压缩包",
  limits: ZipLimits = { maxFiles: 1000000, maxBytes: 8 * 1024 * 1024 * 1024, maxDepth: 64 },
): Promise<void> {
  const entries = readEntries(zipPath, limits, label);
  const info = statSync(zipPath);
  await mkdir(targetDir, { recursive: true });
  for (const entry of entries) {
    await extractEntry(zipPath, targetDir, entry, info, label);
  }
}
