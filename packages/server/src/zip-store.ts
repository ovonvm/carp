import { createReadStream } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";

/**
 * 最小可用的 ZIP 写入器（store，不压缩）。
 *
 * 目录下载必须跨 Windows/Linux 工作，不能依赖系统 tar/zip；引入压缩库又会把
 * 一个纯读操作变成新的攻击面。store 模式实现简单、可流式写、文件名用 UTF-8，
 * 对“把文件原样带走”这个目标足够。
 */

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

function crc32(chunk: Buffer, previous = 0): number {
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (const byte of chunk) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(mtime: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, mtime.getFullYear()));
  const date = ((year - 1980) << 9) | ((mtime.getMonth() + 1) << 5) | mtime.getDate();
  const time = (mtime.getHours() << 11) | (mtime.getMinutes() << 5) | (mtime.getSeconds() >> 1);
  return { time, date };
}

interface ZipEntry {
  /** ZIP 内的相对路径，使用 / 分隔。 */
  name: string;
  abs: string;
  isDir: boolean;
  size: number;
  mtime: Date;
}

export interface ZipStoreLimits {
  maxEntries?: number;
  maxBytes?: number;
  maxDepth?: number;
}

const DEFAULT_MAX_ENTRIES = 20000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024 * 1024 - 1;
const DEFAULT_MAX_DEPTH = 32;
const CHUNK = 1024 * 1024;

async function collectEntries(
  selectedAbs: string,
  prefix: string,
  limits: Required<ZipStoreLimits>,
): Promise<ZipEntry[]> {
  const out: ZipEntry[] = [];
  let bytes = 0;

  const walk = async (dirAbs: string, dirRel: string, depth: number): Promise<void> => {
    if (depth > limits.maxDepth) throw new Error("目录层级过深，无法打包");
    const entries = await readdir(dirAbs, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
    for (const entry of entries) {
      if (entry.name === ".carp2-recycle") continue;
      const abs = path.join(dirAbs, entry.name);
      const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      const info = await stat(abs);
      if (entry.isDirectory()) {
        out.push({ name: prefix ? `${prefix}/${rel}/` : `${rel}/`, abs, isDir: true, size: 0, mtime: info.mtime });
        if (out.length > limits.maxEntries) throw new Error("目录内文件过多，无法打包");
        await walk(abs, rel, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      bytes += info.size;
      if (bytes > limits.maxBytes) throw new Error("目录内容超过 4 GB，暂不支持打包下载");
      out.push({ name: prefix ? `${prefix}/${rel}` : rel, abs, isDir: false, size: info.size, mtime: info.mtime });
      if (out.length > limits.maxEntries) throw new Error("目录内文件过多，无法打包");
    }
  };

  await walk(selectedAbs, "", 0);
  return out;
}

function localHeader(entry: ZipEntry, flags: number): Buffer {
  const name = Buffer.from(entry.name, "utf8");
  const { time, date } = dosDateTime(entry.mtime);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(flags, 6);
  header.writeUInt16LE(0, 8);
  header.writeUInt16LE(time, 10);
  header.writeUInt16LE(date, 12);
  header.writeUInt32LE(0, 14);
  header.writeUInt32LE(0, 18);
  header.writeUInt32LE(0, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, name]);
}

function centralHeader(
  entry: ZipEntry,
  flags: number,
  crc: number,
  compressed: number,
  uncompressed: number,
  offset: number,
): Buffer {
  const name = Buffer.from(entry.name, "utf8");
  const { time, date } = dosDateTime(entry.mtime);
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(flags, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(time, 12);
  header.writeUInt16LE(date, 14);
  header.writeUInt32LE(crc, 16);
  header.writeUInt32LE(compressed, 20);
  header.writeUInt32LE(uncompressed, 24);
  header.writeUInt16LE(name.length, 28);
  header.writeUInt16LE(0, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(0, 38);
  header.writeUInt32LE(offset, 42);
  return Buffer.concat([header, name]);
}

/**
 * 把 selectedAbs 目录打成 ZIP。prefix 是 ZIP 内顶层目录名（例如文件夹名）。
 * 返回临时文件路径；调用方负责在响应结束后删除。
 */
export async function createZipStore(
  selectedAbs: string,
  prefix: string,
  outPath: string,
  limits: ZipStoreLimits = {},
): Promise<{ path: string; entries: number; bytes: number }> {
  const effective: Required<ZipStoreLimits> = {
    maxEntries: limits.maxEntries ?? DEFAULT_MAX_ENTRIES,
    maxBytes: limits.maxBytes ?? DEFAULT_MAX_BYTES,
    maxDepth: limits.maxDepth ?? DEFAULT_MAX_DEPTH,
  };
  const entries = await collectEntries(selectedAbs, prefix.replace(/^\/+|\/+$/g, "") || "files", effective);
  const out = await open(outPath, "w");
  const central: Buffer[] = [];
  let offset = 0;
  let totalBytes = 0;

  try {
    for (const entry of entries) {
      if (entry.isDir) {
        const flags = 0x0800; // UTF-8 名称；目录没有 data descriptor。
        const header = localHeader(entry, flags);
        await out.write(header, 0, header.length, offset);
        offset += header.length;
        central.push(centralHeader(entry, flags, 0, 0, 0, offset - header.length));
        continue;
      }

      // 文件用 data descriptor：边读边算 CRC，避免为了拿 CRC 先完整读两遍。
      const flags = 0x0808; // bit 3 descriptor + bit 11 UTF-8。
      const header = localHeader(entry, flags);
      const headerOffset = offset;
      await out.write(header, 0, header.length, offset);
      offset += header.length;

      let crc = 0;
      let size = 0;
      const stream = createReadStream(entry.abs, { highWaterMark: CHUNK });
      for await (const raw of stream) {
        const chunk = raw as Buffer;
        crc = crc32(chunk, crc);
        size += chunk.length;
        await out.write(chunk, 0, chunk.length, offset);
        offset += chunk.length;
      }
      totalBytes += size;

      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(size, 8);
      descriptor.writeUInt32LE(size, 12);
      await out.write(descriptor, 0, descriptor.length, offset);
      offset += descriptor.length;
      central.push(centralHeader(entry, flags, crc, size, size, headerOffset));
    }

    const centralOffset = offset;
    for (const header of central) {
      await out.write(header, 0, header.length, offset);
      offset += header.length;
    }
    const centralSize = offset - centralOffset;
    if (entries.length > 0xffff || centralSize > 0xffffffff || centralOffset > 0xffffffff) {
      throw new Error("目录内容超过 ZIP 经典格式上限");
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(centralOffset, 16);
    end.writeUInt16LE(0, 20);
    await out.write(end, 0, end.length, offset);

    return { path: outPath, entries: entries.length, bytes: totalBytes };
  } finally {
    await out.close();
  }
}
