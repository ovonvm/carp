#!/usr/bin/env node
/**
 * 修正 Linux tar.gz 内的权限位。
 *
 * Windows 上 bsdtar 只能记录文件系统权限：start.sh、runtime/<platform>/node
 * 在解压后都不可执行。这里直接改写 ustar 头：
 * - 目录 0o755
 * - start.sh、install.sh、carp2、runtime/<platform>/node 0o755
 * - 其余普通文件 0o644
 *
 * 支持 GNU longname（L）与 pax 扩展头（x）里的 path。
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

const BLOCK = 512;

function cstr(buf, start, length) {
  const slice = buf.subarray(start, start + length);
  const end = slice.indexOf(0);
  return (end === -1 ? slice : slice.subarray(0, end)).toString("utf8");
}

function octal(buf, start, length) {
  const text = cstr(buf, start, length).trim();
  if (!text) return 0;
  const value = Number.parseInt(text, 8);
  return Number.isNaN(value) ? 0 : value;
}

function setMode(header, mode) {
  header.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, "ascii");
}

function fixChecksum(header) {
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
}

function isZeroBlock(block) {
  return block.every((byte) => byte === 0);
}

export function normalizeTarGz(file) {
  const tar = gunzipSync(readFileSync(file));
  if (tar.length % BLOCK !== 0) throw new Error("tar 长度不是 512 的倍数");

  const out = Buffer.from(tar);
  let pendingName = null;
  let changed = 0;

  for (let offset = 0; offset < out.length; ) {
    const header = out.subarray(offset, offset + BLOCK);
    if (isZeroBlock(header)) break;

    const name = cstr(header, 0, 100);
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);

    if (type === "L" || type === "K" || type === "x" || type === "g") {
      const dataStart = offset + BLOCK;
      const data = out.subarray(dataStart, dataStart + size);
      if (type === "L") {
        pendingName = cstr(data, 0, data.length);
      } else if (type === "x") {
        const match = /(?:^|\n)path=([^\n]+)\n/.exec(data.toString("utf8"));
        if (match) pendingName = match[1];
      }
      offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
      continue;
    }

    const effective = pendingName ?? name;
    pendingName = null;

    let mode;
    if (type === "5") mode = 0o755;
    else if (
      /\/start\.sh$/.test(effective) ||
      /\/install\.sh$/.test(effective) ||
      /\/carp2$/.test(effective) ||
      /\/runtime\/[^/]+\/node$/.test(effective)
    )
      mode = 0o755;
    else mode = 0o644;

    setMode(header, mode);
    fixChecksum(header);
    changed += 1;

    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }

  const packed = gzipSync(out, { level: 9 });
  writeFileSync(file, packed);
  const sha = createHash("sha256").update(packed).digest("hex");
  return { changed, sha256: sha };
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const target = invokedDirectly ? process.argv[2] : undefined;
if (target) {
  const result = normalizeTarGz(target);
  console.log(`已修正 ${result.changed} 个条目：${target}`);
  console.log(`sha256: ${result.sha256}`);
}
