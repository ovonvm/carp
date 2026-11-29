import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import type { Logger } from "../src/logger.js";
import { createPluginRegistry, type PluginRegistry } from "../src/plugins/registry.js";
import { PluginHost } from "../src/plugins/host.js";
import { copyPluginDir } from "./helpers/plugin-template.js";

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
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-__ID__-"));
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
  await copyPluginDir("__ID__", path.join(registry.dir, "__ID__"));
  await registry.scan();
  registry.setEnabled("__ID__", true, 1);
  await host.load("__ID__");
});

afterEach(async () => {
  await host.shutdown();
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe("__NAME__ 插件", () => {
  it("读取当前用户根目录并返回 CSRF 令牌", async () => {
    const outcome = await host.handleHttp("__ID__", "GET", "/summary", {
      query: {},
      body: undefined,
      user: USER,
      headers: { host: "example.test", origin: "https://example.test" },
    });
    expect(outcome.handled).toBe(true);
    const data = outcome.result as { ok: boolean; total: number; csrfToken: string };
    expect(data.ok).toBe(true);
    expect(data.total).toBe(2);
    expect(data.csrfToken).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("缺少 CSRF 令牌时拒绝写操作", async () => {
    const outcome = await host.handleHttp("__ID__", "POST", "/folders", {
      query: {},
      body: { name: "新文件夹" },
      user: USER,
      headers: { host: "example.test", origin: "https://example.test", "x-carp2-plugin": "__ID__" },
    });
    const data = outcome.result as { ok: boolean; code: string };
    expect(data.ok).toBe(false);
    expect(data.code).toBe("csrf");
  });

  it("校验通过后创建文件夹", async () => {
    const summary = await host.handleHttp("__ID__", "GET", "/summary", {
      query: {},
      body: undefined,
      user: USER,
      headers: { host: "example.test", origin: "https://example.test" },
    });
    const token = (summary.result as { csrfToken: string }).csrfToken;
    const outcome = await host.handleHttp("__ID__", "POST", "/folders", {
      query: {},
      body: { name: "新文件夹" },
      user: USER,
      headers: {
        host: "example.test",
        origin: "https://example.test",
        "x-carp2-plugin": "__ID__",
        "x-carp2-csrf": token,
      },
    });
    expect((outcome.result as { ok: boolean }).ok).toBe(true);
    const entries = await import("node:fs/promises").then((fs) => fs.readdir(path.join(fileRoot, "alice")));
    expect(entries).toContain("新文件夹");
  });
});
