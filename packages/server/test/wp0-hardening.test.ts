import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stageRestore } from "../src/backup.js";
import { BACKUP_ZIP_LIMITS, PLUGIN_ZIP_LIMITS, inspectZipEntries } from "../src/safe-zip.js";

let dir: string;
let dataDir: string;
let tmpDir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "carp2-wp0-"));
  dataDir = path.join(dir, "data");
  tmpDir = path.join(dir, "tmp");
  await mkdir(dataDir, { recursive: true });
  await mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("safe-zip 预检", () => {
  it("正常条目返回文件数与字节数", async () => {
    const zipPath = path.join(dir, "ok.zip");
    await writeFile(zipPath, craftZip([
      { name: "a.txt", data: "hello" },
      { name: "dir/b.txt", data: "world" },
    ]));
    const info = inspectZipEntries(zipPath, PLUGIN_ZIP_LIMITS, "插件包");
    expect(info.files).toBe(2);
    expect(info.bytes).toBe(10);
  });

  it("拒绝 ../ 越界条目", async () => {
    const zipPath = path.join(dir, "evil.zip");
    await writeFile(zipPath, craftZip([{ name: "../evil.txt", data: "x" }]));
    expect(() => inspectZipEntries(zipPath, PLUGIN_ZIP_LIMITS, "插件包")).toThrow(/越界/);
  });

  it("拒绝超深目录", async () => {
    const zipPath = path.join(dir, "deep.zip");
    const name = `a/${"b/".repeat(10)}c.txt`;
    await writeFile(zipPath, craftZip([{ name, data: "x" }]));
    expect(() => inspectZipEntries(zipPath, PLUGIN_ZIP_LIMITS, "插件包")).toThrow(/层级/);
  });
});

describe("备份导入预检", () => {
  it("含越界路径的备份包被拒绝且不落盘", async () => {
    const zip = craftZip([{ name: "../evil.txt", data: "x" }]);
    await expect(
      stageRestore({ dataDir, tmpDir, zip, currentSchemaVersion: 5 }),
    ).rejects.toThrow(/越界|备份包/);
    expect(existsSync(path.join(dataDir, "evil.txt"))).toBe(false);
    expect(existsSync(path.join(dir, "evil.txt"))).toBe(false);
  });

  it("备份包允许比插件包更大的文件数上限", async () => {
    expect(BACKUP_ZIP_LIMITS.maxFiles).toBeGreaterThan(PLUGIN_ZIP_LIMITS.maxFiles);
    expect(BACKUP_ZIP_LIMITS.maxBytes).toBeGreaterThan(PLUGIN_ZIP_LIMITS.maxBytes);
  });
});

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function craftZip(entries: Array<{ name: string; data: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data, "utf8");
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}
