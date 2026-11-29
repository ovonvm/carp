import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import type { Logger } from "../src/logger.js";
import { readPluginManifest } from "../src/plugins/manifest.js";
import { createPluginRegistry, type PluginRegistry } from "../src/plugins/registry.js";
import { PluginHost } from "../src/plugins/host.js";
import { installPluginZip, removePlugin } from "../src/plugins/install.js";
import { ensureSidebarVisible, readSidebarVisibleIds, writeSidebarVisibleIds } from "../src/plugins/sidebar.js";
import { setSetting } from "../src/db/seed.js";
import { crc32 } from "node:zlib";
import { createZipStore } from "../src/zip-store.js";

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
let host: PluginHost;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-plugins-"));
  db = openDatabase(path.join(dir, "test.db"));
  registry = createPluginRegistry({ db, log: silentLog, dir: path.join(dir, "plugins") });
  host = new PluginHost({
    registry,
    log: silentLog,
    homeDir: dir,
    dataDir: path.join(dir, "data"),
    db,
  });
  await mkdir(registry.dir, { recursive: true });
});

afterEach(async () => {
  await host.shutdown();
  db.close();
  await rm(dir, { recursive: true, force: true });
});

const baseManifest = {
  id: "hello",
  name: "Hello",
  version: "1.2.3",
  engine: ">=1.0.0 <2.0.0",
  description: "演示插件",
};

async function writePlugin(
  id: string,
  overrides: Record<string, unknown> = {},
  files: Record<string, string> = {},
): Promise<string> {
  const pluginDir = path.join(registry.dir, id);
  await mkdir(pluginDir, { recursive: true });
  await writeFile(
    path.join(pluginDir, "plugin.json"),
    JSON.stringify({ ...baseManifest, ...overrides }, null, 2),
    "utf8",
  );
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(pluginDir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return pluginDir;
}

describe("插件清单校验", () => {
  it("接受合法清单并解析默认值", async () => {
    const pluginDir = await writePlugin("hello", {}, { "server/index.js": "", "client/index.js": "" });
    const result = await readPluginManifest(pluginDir);
    expect(result.ok).toBe(true);
    expect(result.manifest?.isolation).toBe("process");
    expect(result.manifest?.permissions).toEqual([]);
  });

  it("拒绝 engine 不满足宿主 SDK", async () => {
    const pluginDir = await writePlugin("hello", { engine: ">=2.0.0" });
    const result = await readPluginManifest(pluginDir);
    expect(result.ok).toBe(false);
    expect(result.errors.join()).toContain("engine");
  });

  it("拒绝 id 与目录名不一致", async () => {
    const pluginDir = await writePlugin("hello", { id: "other" });
    const result = await readPluginManifest(pluginDir);
    expect(result.ok).toBe(false);
    expect(result.errors.join()).toContain("目录名");
  });

  it("拒绝 server 路径越界与未知字段", async () => {
    const outside = await writePlugin("hello", { server: "../evil.js" });
    expect((await readPluginManifest(outside)).ok).toBe(false);

    const unknown = await writePlugin("hello", { extra: true });
    expect((await readPluginManifest(unknown)).ok).toBe(false);
  });
});

describe("插件注册表", () => {
  it("defaultEnabled 只列出有效且声明默认的插件", async () => {
    await writePlugin("auto", { id: "auto", defaultEnabled: true });
    await writePlugin("manual", { id: "manual" });
    await writePlugin("broken", { id: "broken", defaultEnabled: true, engine: ">=9.0.0" });
    await registry.scan();
    expect(registry.defaultEnabledIds()).toEqual(["auto"]);
    expect(registry.viewOf("auto")?.defaultEnabled).toBe(true);
    expect(registry.viewOf("manual")?.defaultEnabled).toBe(false);
  });

  it("扫描、默认禁用、启用写入设置与审计", async () => {
    await writePlugin("hello", { server: "server/index.js" }, { "server/index.js": "" });
    await registry.scan();
    const list = registry.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "hello", enabled: false, status: "disabled", hasServer: true });

    const view = registry.setEnabled("hello", true, 7);
    expect(view.status).toBe("ready");
    const stored = db.prepare("SELECT value FROM settings WHERE key = ?").get("plugins.enabled") as {
      value: string;
    };
    expect(JSON.parse(stored.value)).toEqual(["hello"]);
    const audit = db.prepare("SELECT action, target FROM audit_log").all() as {
      action: string;
      target: string;
    }[];
    expect(audit).toContainEqual({ action: "plugin.enable", target: "hello" });

    await registry.scan();
    expect(registry.find("hello")?.enabled).toBe(true);
    registry.setEnabled("hello", false, 7);
    expect(registry.find("hello")?.status).toBe("disabled");
  });

  it("保留校验失败项，并忽略没有清单的目录", async () => {
    await writePlugin("hello", { engine: ">=9.0.0" });
    await mkdir(path.join(registry.dir, "junk"), { recursive: true });
    await registry.scan();
    const list = registry.list();
    expect(list.map((item) => item.id)).toEqual(["hello"]);
    expect(list[0]?.status).toBe("error");
    expect(list[0]?.errors.join()).toContain("engine");
  });

  it("enabledClients 只返回已启用且带 client 的插件", async () => {
    await writePlugin("hello", { client: "client/index.js" }, { "client/index.js": "" });
    await writePlugin("server-only", { id: "server-only", server: "server/index.js" }, {
      "server/index.js": "",
    });
    await registry.scan();
    registry.setEnabled("hello", true, 1);
    registry.setEnabled("server-only", true, 1);
    expect(registry.enabledClients().map((item) => item.id)).toEqual(["hello"]);
  });

  it("enabledViewers 按插件设置开关过滤 viewer", async () => {
    await writePlugin(
      "pv",
      {
        id: "pv",
        viewers: [
          {
            id: "zip",
            label: "压缩包",
            ext: ["zip"],
            entry: "client/viewer.html",
            priority: 700,
            setting: "archive",
          },
        ],
        settings: [{ key: "archive", type: "boolean", default: true, label: "压缩包预览" }],
      },
      { "client/viewer.html": "" },
    );
    await registry.scan();
    registry.setEnabled("pv", true, 1);
    expect(registry.enabledViewers().map((item) => item.id)).toEqual(["zip"]);
    registry.saveSettings("pv", { archive: false });
    expect(registry.enabledViewers()).toEqual([]);
  });

  it("切换不存在的插件抛错", async () => {
    await registry.scan();
    expect(() => registry.setEnabled("missing", true, 1)).toThrow("plugin_not_found");
  });
});

describe("插件宿主（进程隔离）", () => {
  const workerPlugin = `
import { appendFileSync } from "node:fs";
import path from "node:path";

// 沙箱下插件目录只读，运行期数据写进宿主分配的数据目录。
const hits = path.join(process.env.CARP2_PLUGIN_DATA, "hits.log");

export function activate(ctx) {
  ctx.log("info", "activated");
  ctx.hooks.on("test.ping", (payload) => {
    appendFileSync(hits, String(payload?.n ?? 0) + "\\n");
  });
  return {
    deactivate() {
      ctx.log("info", "deactivated");
    },
  };
}
`;

  it("加载插件、调用钩子与卸载", async () => {
    await writePlugin(
      "worker-demo",
      { id: "worker-demo", name: "Worker Demo", server: "server/index.mjs" },
      { "server/index.mjs": workerPlugin },
    );
    await registry.scan();
    registry.setEnabled("worker-demo", true, 1);
    await host.load("worker-demo");
    expect(host.stateOf("worker-demo")).toBe("active");
    expect(registry.find("worker-demo")?.status).toBe("active");

    expect(await host.callHook("worker-demo", "test.ping", { n: 1 })).toBe(true);
    expect(await host.callHook("worker-demo", "test.ping", { n: 2 })).toBe(true);
    expect(await host.callHook("worker-demo", "test.none", {})).toBe(false);
    const hits = await readFile(path.join(dir, "data", "plugins", "worker-demo", "hits.log"), "utf8");
    expect(hits.trim().split("\n")).toEqual(["1", "2"]);

    await registry.scan();
    await host.syncAll();
    expect(registry.find("worker-demo")?.status).toBe("active");

    await host.unload("worker-demo");
    expect(host.stateOf("worker-demo")).toBeUndefined();
  });

  it("activate 抛错时标记 crashed", async () => {
    await writePlugin(
      "broken",
      { id: "broken", name: "Broken", server: "server/index.mjs" },
      { "server/index.mjs": "export function activate() { throw new Error('boom'); }" },
    );
    await registry.scan();
    registry.setEnabled("broken", true, 1);
    await host.load("broken");
    expect(registry.find("broken")?.status).toBe("crashed");
    expect(registry.find("broken")?.errors.join()).toContain("boom");
  });

  it("activate 超时会终止 worker 并标记 crashed", async () => {
    const slowHost = new PluginHost({
    registry,
    log: silentLog,
    callTimeoutMs: 200,
    homeDir: dir,
    dataDir: path.join(dir, "data"),
  });
    try {
      await writePlugin(
        "slow",
        { id: "slow", name: "Slow", server: "server/index.mjs" },
        {
          "server/index.mjs":
            "export function activate() { return new Promise(() => { setInterval(() => {}, 1000); }); }",
        },
      );
      await registry.scan();
      registry.setEnabled("slow", true, 1);
      await slowHost.load("slow");
      expect(registry.find("slow")?.status).toBe("crashed");
      expect(registry.find("slow")?.errors.join()).toContain("超时");
    } finally {
      await slowHost.shutdown();
    }
  });

  it("HTTP 路由把用户 rootPath 与白名单请求头传给 worker", async () => {
    const httpPlugin = `
export function activate(ctx) {
  ctx.http.get("/echo", (_ctx, req) => ({ user: req.user, headers: req.headers }));
  return {};
}
`;
    await writePlugin(
      "http-demo",
      { id: "http-demo", name: "HTTP Demo", server: "server/index.mjs", permissions: ["http:route"] },
      { "server/index.mjs": httpPlugin },
    );
    await registry.scan();
    registry.setEnabled("http-demo", true, 1);
    await host.load("http-demo");
    const outcome = await host.handleHttp("http-demo", "GET", "/echo", {
      query: {},
      user: { id: 7, username: "alice", role: "user", rootPath: "alice" },
      headers: { host: "example.test", origin: "https://example.test", "x-carp2-plugin": "http-demo" },
    });
    expect(outcome.handled).toBe(true);
    expect(outcome.result).toMatchObject({
      user: { id: 7, username: "alice", rootPath: "alice" },
      headers: { host: "example.test", origin: "https://example.test" },
    });
    await host.unload("http-demo");
  });

  it("worker 连续崩溃超过上限后自动禁用", async () => {
    await writePlugin(
      "crasher",
      { id: "crasher", name: "Crasher", server: "server/index.mjs" },
      {
        "server/index.mjs":
          "export function activate() { setTimeout(() => process.exit(0), 30); }",
      },
    );
    await registry.scan();
    registry.setEnabled("crasher", true, 1);
    await host.load("crasher");

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && registry.find("crasher")?.enabled !== false) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const record = registry.find("crasher");
    expect(record?.status).toBe("crashed");
    expect(record?.errors.join()).toContain("连续崩溃");
    expect(record?.enabled).toBe(false);
  }, 15_000);
});

describe("插件设置", () => {
  it("未保存时取清单默认值", async () => {
    await writePlugin(
      "hello",
      { settings: [{ key: "greeting", type: "string", default: "你好，来自插件", label: "问候语" }] },
      {
        "server/index.mjs": "export function activate() { return {}; }",
      },
    );
    await registry.scan();
    expect(registry.settingsValues("hello")).toEqual({ greeting: "你好，来自插件" });
  });

  it("保存后按类型校验并读回", async () => {
    await writePlugin(
      "hello",
      { settings: [{ key: "greeting", type: "string", default: "你好，来自插件", label: "问候语" }] },
      {
        "server/index.mjs": "export function activate() { return {}; }",
      },
    );
    await registry.scan();
    registry.saveSettings("hello", { greeting: "嗨" });
    expect(registry.settingsValues("hello")).toEqual({ greeting: "嗨" });
  });

  it("拒绝类型不符与清单外的 key", async () => {
    await writePlugin(
      "hello",
      { settings: [{ key: "greeting", type: "string", default: "你好，来自插件", label: "问候语" }] },
      {
        "server/index.mjs": "export function activate() { return {}; }",
      },
    );
    await registry.scan();
    expect(() => registry.saveSettings("hello", { greeting: 42 })).toThrow();
    expect(() => registry.saveSettings("hello", { nope: "x" })).toThrow();
  });
});


describe("注册表状态", () => {
  it("重新扫描保留已加载状态", async () => {
    await writePlugin("keep-state", { id: "keep-state" });
    await registry.scan();
    registry.setStatus("keep-state", "active");
    await registry.scan();
    expect(registry.find("keep-state")?.status).toBe("active");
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

describe("插件 zip 安装", () => {
  async function makeZip(sourceDir: string, name: string): Promise<Buffer> {
    const zipPath = path.join(dir, name);
    await createZipStore(sourceDir, "", zipPath);
    return readFile(zipPath);
  }

  const options = () => ({
    tmpDir: path.join(dir, "tmp"),
    pluginsDir: registry.dir,
    pluginTrashDir: path.join(dir, "plugin-trash"),
    registry,
    host: { unload: async () => undefined, load: async () => undefined },
    log: silentLog,
  });

  it("解压校验后安装到 plugins/<id>", async () => {
    await mkdir(options().tmpDir, { recursive: true });
    const source = path.join(dir, "zip-src");
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, "plugin.json"), JSON.stringify({ ...baseManifest, id: "from-zip" }));
    await writeFile(path.join(source, "server.mjs"), "export function activate() {}\n");
    const zip = await makeZip(source, "plugin.zip");
    const view = await installPluginZip(options(), zip);
    expect(view.id).toBe("from-zip");
    expect(registry.find("from-zip")?.manifest?.version).toBe("1.2.3");
  });

  it("重复安装返回冲突", async () => {
    await mkdir(options().tmpDir, { recursive: true });
    const source = path.join(dir, "zip-src2");
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, "plugin.json"), JSON.stringify({ ...baseManifest, id: "dup-zip" }));
    const zip = await makeZip(source, "dup.zip");
    await installPluginZip(options(), zip);
    await expect(installPluginZip(options(), zip)).rejects.toMatchObject({ code: "plugin_version_conflict" });
  });

  it("带 ../ 路径的 zip 被拒且不落盘到目录外", async () => {
    await mkdir(options().tmpDir, { recursive: true });
    const zip = craftZip([{ name: "../../evil.txt", data: "pwned" }]);
    await expect(installPluginZip(options(), zip)).rejects.toBeInstanceOf(Error);
    expect(existsSync(path.join(dir, "evil.txt"))).toBe(false);
  });

  it("缺少 plugin.json 的 zip 被拒", async () => {
    await mkdir(options().tmpDir, { recursive: true });
    const source = path.join(dir, "zip-src4");
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, "readme.txt"), "no manifest here");
    const zip = await makeZip(source, "nomanifest.zip");
    await expect(installPluginZip(options(), zip)).rejects.toMatchObject({ code: "bad_request" });
  });

  it("删除插件会移入 plugin-trash", async () => {
    await mkdir(options().tmpDir, { recursive: true });
    const source = path.join(dir, "zip-src3");
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, "plugin.json"), JSON.stringify({ ...baseManifest, id: "gone-zip" }));
    const zip = await makeZip(source, "gone.zip");
    await installPluginZip(options(), zip);
    await removePlugin(options(), "gone-zip");
    expect(registry.find("gone-zip")).toBeUndefined();
    const trashed = await readdir(options().pluginTrashDir);
    expect(trashed.some((name) => name.startsWith("gone-zip-"))).toBe(true);
  });
});

describe("插件侧栏可见性", () => {
  it("启用带侧栏入口的插件时自动加入可见列表", () => {
    const candidates = [{ id: "hello", sidebar: true }];
    expect(ensureSidebarVisible(db, candidates, "hello")).toBe(true);
    expect([...readSidebarVisibleIds(db, candidates)]).toEqual(["hello"]);
    expect(ensureSidebarVisible(db, candidates, "hello")).toBe(false);
    expect(ensureSidebarVisible(db, candidates, "missing")).toBe(false);
  });

  it("按插件记录可见 id，并兼容旧版全局开关", async () => {
    await writePlugin(
      "hello",
      {
        client: {
          entry: "client/index.html",
          nav: [{ path: "client/index.html", label: "面板", placement: "sidebar" }],
        },
      },
      { "client/index.html": "<!doctype html><title>hello</title>" },
    );
    await registry.scan();
    expect(registry.viewOf("hello")?.hasSidebarNav).toBe(true);

    const candidates = [{ id: "hello", sidebar: true }];
    setSetting(db, "plugins.sidebarVisible", "true");
    expect(readSidebarVisibleIds(db, candidates).has("hello")).toBe(true);

    writeSidebarVisibleIds(db, []);
    expect(readSidebarVisibleIds(db, candidates).size).toBe(0);

    writeSidebarVisibleIds(db, ["hello"]);
    expect(readSidebarVisibleIds(db, candidates).has("hello")).toBe(true);
  });

  it("没有侧栏导航的插件不提供侧栏开关", async () => {
    await writePlugin("plain", { client: "client/index.html" }, { "client/index.html": "ok" });
    await registry.scan();
    expect(registry.viewOf("plain")?.hasSidebarNav).toBe(false);
  });
});
