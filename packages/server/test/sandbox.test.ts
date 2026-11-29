import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import type { Logger } from "../src/logger.js";
import { createPluginRegistry, type PluginRegistry } from "../src/plugins/registry.js";
import { PluginHost } from "../src/plugins/host.js";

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

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-sandbox-"));
  fileRoot = path.join(dir, "file");
  await mkdir(path.join(fileRoot, "alice"), { recursive: true });
  db = openDatabase(path.join(dir, "test.db"));
  db.prepare("INSERT OR IGNORE INTO roles (key, name, is_builtin) VALUES ('user', '用户', 1)").run();
  const roleId = (db.prepare("SELECT id FROM roles WHERE key = 'user'").get() as { id: number }).id;
  db.prepare(
    "INSERT INTO users (id, username, password_hash, role_id, root_path, is_super) VALUES (7, 'alice', 'x', ?, 'alice', 0)",
  ).run(roleId);
  registry = createPluginRegistry({ db, log: silentLog, dir: path.join(dir, "plugins") });
  host = new PluginHost({
    registry,
    log: silentLog,
    homeDir: dir,
    dataDir: path.join(dir, "data"),
    fileRoot,
    db,
  });
  await mkdir(registry.dir, { recursive: true });
});

afterEach(async () => {
  await host.shutdown();
  db.close();
  await rm(dir, { recursive: true, force: true });
});

async function writePlugin(id: string, manifest: Record<string, unknown>, code: string): Promise<void> {
  const pluginDir = path.join(registry.dir, id);
  await mkdir(pluginDir, { recursive: true });
  await writeFile(
    path.join(pluginDir, "plugin.json"),
    JSON.stringify(
      { id, name: id, version: "1.0.0", engine: ">=1.0.0 <2.0.0", server: "server/index.mjs", ...manifest },
      null,
      2,
    ),
    "utf8",
  );
  await mkdir(path.join(pluginDir, "server"), { recursive: true });
  await writeFile(path.join(pluginDir, "server", "index.mjs"), code, "utf8");
}

async function loadPlugin(id: string, manifest: Record<string, unknown>, code: string): Promise<void> {
  await writePlugin(id, manifest, code);
  await registry.scan();
  registry.setEnabled(id, true, 1);
  await host.load(id);
  expect(host.stateOf(id)).toBe("active");
}

const user = { id: 7, username: "alice", role: "user", rootPath: "alice" };

describe("插件进程隔离", () => {
  it("插件进程读不到用户文件，也写不了安装目录", async () => {
    const secret = path.join(dir, "secret.txt");
    await writeFile(secret, "top-secret", "utf8");
    await loadPlugin(
      "boundary",
      { permissions: ["http:route"] },
      `import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export function activate(ctx) {
  ctx.http.get("/probe", () => {
    const out = {};
    try { out.read = readFileSync(${JSON.stringify(secret)}, "utf8"); } catch (e) { out.readCode = e.code; }
    try { writeFileSync(path.join(process.cwd(), "tampered.txt"), "x"); out.write = true; } catch (e) { out.writeCode = e.code; }
    try { writeFileSync(path.join(process.env.CARP2_PLUGIN_DATA, "ok.txt"), "fine"); out.data = true; } catch (e) { out.dataCode = e.code; }
    return out;
  });
  return {};
}
`,
    );
    const outcome = await host.handleHttp("boundary", "GET", "/probe", { query: {}, user, headers: {} });
    const result = outcome.result as Record<string, unknown>;
    expect(result.read).toBeUndefined();
    expect(["ERR_ACCESS_DENIED", "EACCES", "EPERM"]).toContain(result.readCode);
    expect(result.write).toBeUndefined();
    expect(["ERR_ACCESS_DENIED", "EACCES", "EPERM"]).toContain(result.writeCode);
    expect(result.data).toBe(true);
    expect(existsSync(path.join(registry.dir, "boundary", "tampered.txt"))).toBe(false);
    expect(existsSync(path.join(dir, "data", "plugins", "boundary", "ok.txt"))).toBe(true);
  });

  it("ctx.fs 需要清单声明对应权限", async () => {
    await loadPlugin(
      "no-perm",
      { permissions: ["http:route"] },
      `export function activate(ctx) {
  ctx.http.get("/list", async (hctx) => {
    try { await hctx.fs.list(""); return { ok: true }; } catch (e) { return { code: e.code }; }
  });
  return {};
}
`,
    );
    const outcome = await host.handleHttp("no-perm", "GET", "/list", { query: {}, user, headers: {} });
    expect(outcome.result).toEqual({ code: "plugin_permission" });
  });

  it("ctx.fs 读写被限制在当前用户根内", async () => {
    const secret = path.join(dir, "secret.txt");
    await writeFile(secret, "top-secret", "utf8");
    await mkdir(path.join(fileRoot, "bob"), { recursive: true });
    await writeFile(path.join(fileRoot, "bob", "secret.txt"), "bob-only", "utf8");
    await loadPlugin(
      "scoped",
      { permissions: ["http:route", "fs:read", "fs:write"] },
      `export function activate(ctx) {
  ctx.http.post("/fs", async (hctx) => {
    const out = {};
    try { await hctx.fs.writeText("note.txt", "hello"); out.wrote = true; } catch (e) { out.writeCode = e.code; }
    try { out.size = (await hctx.fs.stat("note.txt")).size; } catch (e) { out.statCode = e.code; }
    try { out.missing = (await hctx.fs.stat("missing.txt")) === null; } catch (e) { out.missingCode = e.code; }
    try { await hctx.fs.readText("../bob/secret.txt"); out.escape = true; } catch (e) { out.escapeCode = e.code; }
    try { await hctx.fs.readText(${JSON.stringify(secret)}); out.absolute = true; } catch (e) { out.absoluteCode = e.code; }
    return out;
  });
  return {};
}
`,
    );
    const outcome = await host.handleHttp("scoped", "POST", "/fs", { query: {}, user, headers: {} });
    const result = outcome.result as Record<string, unknown>;
    expect(result.wrote).toBe(true);
    expect(result.size).toBe(5);
    expect(result.missing).toBe(true);
    expect(result.escapeCode).toBe("plugin_path_outside");
    expect(result.absoluteCode).toBe("plugin_path_outside");
    expect(await readFile(path.join(fileRoot, "alice", "note.txt"), "utf8")).toBe("hello");
  });

  it("ctx.fs.remove 把文件移入回收站", async () => {
    await writeFile(path.join(fileRoot, "alice", "gone.txt"), "bye", "utf8");
    await loadPlugin(
      "trashy",
      { permissions: ["http:route", "fs:write"] },
      `export function activate(ctx) {
  ctx.http.post("/remove", async (hctx) => {
    try { return { result: await hctx.fs.remove("gone.txt") }; } catch (e) { return { code: e.code }; }
  });
  return {};
}
`,
    );
    const outcome = await host.handleHttp("trashy", "POST", "/remove", { query: {}, user, headers: {} });
    expect(outcome.result).toEqual({ result: { recycled: true } });
    expect(existsSync(path.join(fileRoot, "alice", "gone.txt"))).toBe(false);
    const row = db.prepare("SELECT COUNT(*) AS n FROM trash").get() as { n: number };
    expect(row.n).toBe(1);
    await host.unload("trashy");
  });
});

describe("插件能力：配额与文件导入", () => {
  it("ctx.fs.quota 返回用户配额与剩余空间", async () => {
    db.prepare("UPDATE users SET quota_bytes = 1000 WHERE id = 7").run();
    await loadPlugin(
      "quota",
      { permissions: ["http:route", "fs:read"] },
      `export function activate(ctx) {
  ctx.http.get("/q", async (hctx) => await hctx.fs.quota());
  return {};
}
`,
    );
    const outcome = await host.handleHttp("quota", "GET", "/q", { query: {}, user, headers: {} });
    expect(outcome.result).toEqual({ usedBytes: 0, reservedBytes: 0, quotaBytes: 1000, remainingBytes: 1000 });
  });

  it("ctx.fs.importFile 把插件临时文件移入用户目录", async () => {
    await loadPlugin(
      "porter",
      { permissions: ["http:route", "fs:write"] },
      `import { writeFileSync } from "node:fs";
import path from "node:path";

export function activate(ctx) {
  ctx.http.post("/import", async (hctx) => {
    const source = path.join(process.env.CARP2_PLUGIN_DATA, "source.bin");
    writeFileSync(source, "abc");
    return await hctx.fs.importFile(source, "imported.txt");
  });
  return {};
}
`,
    );
    const outcome = await host.handleHttp("porter", "POST", "/import", { query: {}, user, headers: {} });
    expect(outcome.result).toMatchObject({ path: "imported.txt", size: 3 });
    expect(await readFile(path.join(fileRoot, "alice", "imported.txt"), "utf8")).toBe("abc");
    expect(existsSync(path.join(dir, "data", "plugins", "porter", "source.bin"))).toBe(false);
  });

  it("ctx.fs.importFile 拒绝覆盖已有文件", async () => {
    await writeFile(path.join(fileRoot, "alice", "taken.txt"), "old", "utf8");
    await loadPlugin(
      "porter-taken",
      { permissions: ["http:route", "fs:write"] },
      `import { writeFileSync } from "node:fs";
import path from "node:path";

export function activate(ctx) {
  ctx.http.post("/import", async (hctx) => {
    const source = path.join(process.env.CARP2_PLUGIN_DATA, "source.bin");
    writeFileSync(source, "new");
    try {
      await hctx.fs.importFile(source, "taken.txt");
      return { ok: true };
    } catch (e) {
      return { code: e.code };
    }
  });
  return {};
}
`,
    );
    const outcome = await host.handleHttp("porter-taken", "POST", "/import", { query: {}, user, headers: {} });
    expect(outcome.result).toEqual({ code: "name_exists" });
    expect(await readFile(path.join(fileRoot, "alice", "taken.txt"), "utf8")).toBe("old");
    expect(existsSync(path.join(dir, "data", "plugins", "porter-taken", "source.bin"))).toBe(true);
  });

  it("ctx.fs.importFile 拒绝插件目录外的来源和用户根外的目标", async () => {
    const secret = path.join(dir, "secret.txt");
    await writeFile(secret, "top-secret", "utf8");
    await loadPlugin(
      "porter-bad",
      { permissions: ["http:route", "fs:write"] },
      `import { writeFileSync } from "node:fs";
import path from "node:path";

export function activate(ctx) {
  ctx.http.post("/bad", async (hctx) => {
    const source = path.join(process.env.CARP2_PLUGIN_DATA, "source.bin");
    writeFileSync(source, "x");
    const out = {};
    try { await hctx.fs.importFile(${JSON.stringify(secret)}, "a.txt"); } catch (e) { out.sourceCode = e.code; }
    try { await hctx.fs.importFile(source, "../bob/a.txt"); } catch (e) { out.destCode = e.code; }
    return out;
  });
  return {};
}
`,
    );
    const outcome = await host.handleHttp("porter-bad", "POST", "/bad", { query: {}, user, headers: {} });
    expect(outcome.result).toEqual({ sourceCode: "plugin_path_outside", destCode: "plugin_path_outside" });
    expect(existsSync(path.join(fileRoot, "alice", "a.txt"))).toBe(false);
  });

  it("ctx.fs.retain 的令牌在请求结束后仍可导入，release 后失效", async () => {
    await loadPlugin(
      "porter-retain",
      { permissions: ["http:route", "fs:write"] },
      `import { writeFileSync } from "node:fs";
import path from "node:path";

let token = "";

function source(name) {
  const file = path.join(process.env.CARP2_PLUGIN_DATA, name);
  writeFileSync(file, name);
  return file;
}

export function activate(ctx) {
  ctx.http.get("/retain", async (hctx) => {
    const result = await hctx.fs.retain(60000);
    token = result.token;
    return { token };
  });
  ctx.http.get("/use", async (hctx) => await hctx.fs.importFile(source("one.bin"), "retained.txt", token));
  ctx.http.get("/release", async (hctx) => {
    await hctx.fs.release(token);
    return { ok: true };
  });
  ctx.http.get("/use2", async (hctx) => {
    try {
      return await hctx.fs.importFile(source("two.bin"), "released.txt", token);
    } catch (e) {
      return { code: e.code };
    }
  });
  return {};
}
`,
    );
    const retained = await host.handleHttp("porter-retain", "GET", "/retain", { query: {}, user, headers: {} });
    expect(retained.result).toEqual({ token: expect.any(String) });
    const used = await host.handleHttp("porter-retain", "GET", "/use", { query: {}, user, headers: {} });
    expect(used.result).toMatchObject({ path: "retained.txt", size: 7 });
    const released = await host.handleHttp("porter-retain", "GET", "/release", { query: {}, user, headers: {} });
    expect(released.result).toEqual({ ok: true });
    const denied = await host.handleHttp("porter-retain", "GET", "/use2", { query: {}, user, headers: {} });
    expect(denied.result).toEqual({ code: "plugin_no_scope" });
    expect(existsSync(path.join(fileRoot, "alice", "released.txt"))).toBe(false);
  });
});
