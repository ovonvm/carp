import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createZipStore } from "../src/zip-store.js";

const roots: string[] = [];

async function workspace(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "carp2-zip-"));
  roots.push(root);
  return root;
}

interface ParsedEntry {
  name: string;
  data: Buffer;
  isDir: boolean;
}

function parseZip(buffer: Buffer): ParsedEntry[] {
  let eocd = -1;
  for (let index = buffer.length - 22; index >= 0; index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("missing eocd");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries: ParsedEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("bad central header");
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (method !== 0) throw new Error("expected store method");
    if ((flags & 0x0800) === 0) throw new Error("expected UTF-8 flag");

    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + compressed);
    entries.push({ name, data: Buffer.from(data), isDir: name.endsWith("/") });

    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("createZipStore", () => {
  it("writes UTF-8 names, nested files and empty directories", async () => {
    const root = await workspace();
    const source = path.join(root, "相册");
    await mkdir(path.join(source, "空目录"), { recursive: true });
    await mkdir(path.join(source, "sub"), { recursive: true });
    await writeFile(path.join(source, "a.txt"), "hello");
    await writeFile(path.join(source, "sub", "b.txt"), "世界");
    const out = path.join(root, "out.zip");

    const result = await createZipStore(source, "相册", out);
    expect(result.entries).toBe(4);
    const parsed = parseZip(await readFile(out));
    const byName = new Map(parsed.map((entry) => [entry.name, entry]));
    expect(byName.get("相册/a.txt")?.data.toString("utf8")).toBe("hello");
    expect(byName.get("相册/sub/b.txt")?.data.toString("utf8")).toBe("世界");
    expect(byName.get("相册/空目录/")?.isDir).toBe(true);
    expect(byName.get("相册/sub/")?.isDir).toBe(true);
  });

  it("keeps binary content byte-identical", async () => {
    const root = await workspace();
    const source = path.join(root, "bin");
    await mkdir(source, { recursive: true });
    const bytes = Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 251));
    await writeFile(path.join(source, "blob.bin"), bytes);
    const out = path.join(root, "out.zip");
    await createZipStore(source, "bin", out);
    const parsed = parseZip(await readFile(out));
    const entry = parsed.find((item) => item.name === "bin/blob.bin");
    expect(entry).toBeDefined();
    expect(createHash("sha256").update(entry!.data).digest("hex")).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
  });

  it("rejects too many entries", async () => {
    const root = await workspace();
    const source = path.join(root, "many");
    await mkdir(source, { recursive: true });
    for (let index = 0; index < 3; index += 1) {
      await writeFile(path.join(source, `${index}.txt`), "x");
    }
    await expect(createZipStore(source, "many", path.join(root, "out.zip"), { maxEntries: 2 })).rejects.toThrow(
      "过多",
    );
  });
});
