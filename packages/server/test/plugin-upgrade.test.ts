import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { crc32 } from "node:zlib";
import { createZipStore } from "../src/zip-store.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import { setSetting } from "../src/db/seed.js";
import type { Logger } from "../src/logger.js";
import { installPluginZipDetailed, type InstallOptions } from "../src/plugins/install.js";
import { createPluginRegistry, type PluginRegistry } from "../src/plugins/registry.js";

const silentLog: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLog,
};

let dir: string;
let db: DatabaseSync;
let registry: PluginRegistry;
let loaded: string[];
let failVersion: string | null;

const manifest = (version: string) => ({
  id: "upgradable",
  name: "Upgradable",
  version,
  engine: ">=1.0.0 <2.0.0",
  description: "升级测试",
  server: "server/index.mjs",
  permissions: ["ui:menu"],
  settings: [{ key: "greeting", type: "string", default: "hi", label: "Greeting" }],
});

async function makeZip(version: string): Promise<Buffer> {
  const source = await mkdtemp(path.join(dir, "src-"));
  await mkdir(path.join(source, "server"), { recursive: true });
  await writeFile(path.join(source, "plugin.json"), JSON.stringify(manifest(version)));
  await writeFile(path.join(source, "server/index.mjs"), "export function activate() { return {}; }\n");
  const zipPath = path.join(source, "plugin.zip");
  await createZipStore(source, "", zipPath);
  return readFile(zipPath);
}

function options(): InstallOptions {
  return {
    tmpDir: path.join(dir, "tmp"),
    pluginsDir: registry.dir,
    pluginTrashDir: path.join(dir, "plugin-trash"),
    registry,
    host: {
      unload: async () => undefined,
      load: async (id: string) => {
        const current = registry.find(id)?.manifest?.version;
        if (failVersion && current === failVersion) throw new Error("activate failed");
        loaded.push(id);
        registry.setStatus(id, "active");
      },
    },
    log: silentLog,
  };
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-upgrade-"));
  db = openDatabase(path.join(dir, "test.db"));
  registry = createPluginRegistry({ db, log: silentLog, dir: path.join(dir, "plugins") });
  await mkdir(registry.dir, { recursive: true });
  await mkdir(path.join(dir, "tmp"), { recursive: true });
  loaded = [];
  failVersion = null;
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

async function enableInstalled(): Promise<void> {
  setSetting(db, "plugins.enabled", JSON.stringify(["upgradable"]));
  await registry.scan();
  await options().host.load("upgradable");
  registry.saveSettings("upgradable", { greeting: "custom" });
}

describe("插件升级与降级", () => {
  it("同版本拒绝、高版本升级保留设置与启用状态", async () => {
    const first = await installPluginZipDetailed(options(), await makeZip("1.0.0"));
    expect(first.action).toBe("install");
    await enableInstalled();

    await expect(installPluginZipDetailed(options(), await makeZip("1.0.0"))).rejects.toMatchObject({
      code: "plugin_version_conflict",
    });

    loaded = [];
    const result = await installPluginZipDetailed(options(), await makeZip("1.1.0"));
    expect(result.action).toBe("upgrade");
    expect(result.view.version).toBe("1.1.0");
    expect(result.view.enabled).toBe(true);
    expect(loaded).toEqual(["upgradable"]);
    expect(registry.settingsValues("upgradable")).toEqual({ greeting: "custom" });
    const trash = await readdir(path.join(dir, "plugin-trash"));
    expect(trash.some((name) => name.includes("-pre-upgrade-v1.0.0"))).toBe(true);
  });

  it("降级需要显式确认", async () => {
    await installPluginZipDetailed(options(), await makeZip("2.0.0"));
    await enableInstalled();

    await expect(installPluginZipDetailed(options(), await makeZip("1.5.0"))).rejects.toMatchObject({
      code: "plugin_version_conflict",
      message: expect.stringContaining("降级"),
    });
    const result = await installPluginZipDetailed(options(), await makeZip("1.5.0"), {
      allowDowngrade: true,
    });
    expect(result.action).toBe("downgrade");
    expect(result.view.version).toBe("1.5.0");
    expect(result.view.enabled).toBe(true);
    expect(registry.settingsValues("upgradable")).toEqual({ greeting: "custom" });
  });

  it("新版本加载失败时回滚旧版本", async () => {
    await installPluginZipDetailed(options(), await makeZip("1.0.0"));
    await enableInstalled();
    failVersion = "3.0.0";

    await expect(
      installPluginZipDetailed(options(), await makeZip("3.0.0")),
    ).rejects.toMatchObject({ code: "internal_error", message: expect.stringContaining("回滚") });

    expect(registry.find("upgradable")?.manifest?.version).toBe("1.0.0");
    expect(registry.find("upgradable")?.enabled).toBe(true);
    expect(registry.find("upgradable")?.status).toBe("active");
    expect(registry.settingsValues("upgradable")).toEqual({ greeting: "custom" });
  });
});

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

describe("解压前预检", () => {
  it("越界路径在解压前被拒绝", async () => {
    const zip = craftZip([{ name: "../evil.txt", data: "pwned" }]);
    await expect(installPluginZipDetailed(options(), zip)).rejects.toMatchObject({
      code: "bad_request",
      message: expect.stringContaining("越界"),
    });
    const outside = path.join(dir, "evil.txt");
    await expect(readFile(outside)).rejects.toBeTruthy();
  });
});
