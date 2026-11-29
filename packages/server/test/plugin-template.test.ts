import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import type { Logger } from "../src/logger.js";
import { readPluginManifest } from "../src/plugins/manifest.js";
import { createPluginRegistry, type PluginRegistry } from "../src/plugins/registry.js";
import { PluginHost } from "../src/plugins/host.js";
import { copyTemplatePlugin, REPO_ROOT } from "./helpers/plugin-template.js";

const silentLog: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLog,
};

let dir: string;
let fileRoot: string;
let db: DatabaseSync;
let registry: PluginRegistry;
let host: PluginHost;

const USER = { id: 7, username: "alice", role: "user", rootPath: "alice" };

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-template-"));
  fileRoot = path.join(dir, "file");
  await mkdir(path.join(fileRoot, "alice", "示例目录"), { recursive: true });
  await writeFile(path.join(fileRoot, "alice", "readme.txt"), "hello", "utf8");
  db = openDatabase(path.join(dir, "test.db"));
  db.prepare("INSERT OR IGNORE INTO roles (key, name, is_builtin) VALUES ('user', '用户', 1)").run();
  const roleId = (db.prepare("SELECT id FROM roles WHERE key = 'user'").get() as { id: number }).id;
  db.prepare(
    "INSERT INTO users (id, username, password_hash, role_id, root_path, is_super) VALUES (7, 'alice', 'x', ?, 'alice', 0)",
  ).run(roleId);
  registry = createPluginRegistry({ db, log: silentLog, dir: path.join(dir, "plugins") });
  host = new PluginHost({ registry, log: silentLog, homeDir: dir, dataDir: path.join(dir, "data"), fileRoot, db });
  await mkdir(registry.dir, { recursive: true });
});

afterEach(async () => {
  await host.shutdown();
  db.close();
  await rm(dir, { recursive: true, force: true });
});

async function loadTemplatePlugin(id = "tpl-demo"): Promise<string> {
  const pluginDir = path.join(registry.dir, id);
  await copyTemplatePlugin(pluginDir, { id, name: "模板演示", description: "模板插件", author: "carp2" });
  await registry.scan();
  registry.setEnabled(id, true, 1);
  await host.load(id);
  expect(host.stateOf(id)).toBe("active");
  return pluginDir;
}

describe("插件模板生成器", () => {
  it("复制模板、替换占位符并生成可直接加载的清单和测试", async () => {
    const out = path.join(dir, "generated", "demo-files");
    const testOut = path.join(dir, "generated-tests");
    execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, "scripts", "create-plugin.mjs"),
        "demo-files",
        "--name",
        "整理示例",
        "--description",
        "演示用插件",
        "--out",
        out,
        "--test-out",
        testOut,
      ],
      { cwd: REPO_ROOT, stdio: "pipe" },
    );

    const manifest = JSON.parse(await readFile(path.join(out, "plugin.json"), "utf8"));
    expect(manifest).toMatchObject({
      id: "demo-files",
      name: "整理示例",
      description: "演示用插件",
      version: "0.1.0",
      server: "server/index.mjs",
      client: { entry: "client/index.html" },
    });
    expect(manifest.permissions).toEqual(expect.arrayContaining(["http:route", "fs:read", "fs:write"]));

    const page = await readFile(path.join(out, "client", "index.html"), "utf8");
    expect(page).toContain("整理示例");
    expect(page).not.toContain("__NAME__");
    const serverCode = await readFile(path.join(out, "server", "index.mjs"), "utf8");
    expect(serverCode).toContain('const PLUGIN_ID = "demo-files"');
    expect(serverCode).not.toContain("__ID__");
    expect(() => execFileSync(process.execPath, ["--check", path.join(out, "server", "index.mjs")], { stdio: "pipe" })).not.toThrow();

    const check = await readPluginManifest(out);
    expect(check.ok).toBe(true);
    expect(check.manifest?.isolation).toBe("process");
    expect((await readdir(out)).sort()).toEqual(["README.md", "client", "plugin.json", "server"]);

    const generatedTest = await readFile(path.join(testOut, "demo-files.test.ts"), "utf8");
    expect(generatedTest).toContain('describe("整理示例 插件"');
    expect(generatedTest).toContain('copyPluginDir("demo-files"');
    await access(path.join(out, "README.md"));
  });
});

describe("插件模板运行时", () => {
  it("读取用户根目录并返回 CSRF 令牌", async () => {
    await loadTemplatePlugin();
    const outcome = await host.handleHttp("tpl-demo", "GET", "/summary", {
      query: {},
      body: undefined,
      user: USER,
      headers: { host: "example.test", origin: "https://example.test" },
    });
    expect(outcome.handled).toBe(true);
    const data = outcome.result as { ok: boolean; total: number; greeting: string; entries: { kind: string }[] };
    expect(data.ok).toBe(true);
    expect(data.total).toBe(2);
    expect(data.greeting).toBe("你好");
    expect(data.entries[0]?.kind).toBe("dir");
  });

  it("写操作缺少 CSRF 令牌时被拒绝", async () => {
    await loadTemplatePlugin();
    const outcome = await host.handleHttp("tpl-demo", "POST", "/folders", {
      query: {},
      body: { name: "新文件夹" },
      user: USER,
      headers: { host: "example.test", origin: "https://example.test", "x-carp2-plugin": "tpl-demo" },
    });
    expect(outcome.result).toMatchObject({ ok: false, code: "csrf" });
  });

  it("令牌与来源都正确时创建文件夹", async () => {
    await loadTemplatePlugin();
    const summary = await host.handleHttp("tpl-demo", "GET", "/summary", {
      query: {},
      body: undefined,
      user: USER,
      headers: { host: "example.test", origin: "https://example.test" },
    });
    const token = (summary.result as { csrfToken: string }).csrfToken;
    const outcome = await host.handleHttp("tpl-demo", "POST", "/folders", {
      query: {},
      body: { name: "新文件夹" },
      user: USER,
      headers: {
        host: "example.test",
        origin: "https://example.test",
        "x-carp2-plugin": "tpl-demo",
        "x-carp2-csrf": token,
      },
    });
    expect(outcome.result).toMatchObject({ ok: true, path: "新文件夹" });
    expect(await readdir(path.join(fileRoot, "alice"))).toContain("新文件夹");
  });
});
