import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/index.js";
import type { Logger } from "../src/logger.js";
import { createPluginRegistry, type PluginRegistry } from "../src/plugins/registry.js";
import { PluginHost } from "../src/plugins/host.js";
import { copyPluginDir } from "./helpers/plugin-template.js";
import { assertHostAllowed, parseHttpUrl } from "../../../plugins/http-download/server/security.mjs";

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
const servers: Server[] = [];

const USER = { id: 7, username: "alice", role: "user", rootPath: "alice" };
const HEADERS = { host: "example.test", origin: "https://example.test" };
const PLUGIN = "http-download";

interface BootstrapData {
  ok: boolean;
  csrfToken: string;
  defaultDir: string;
  tasks: TaskData[];
  quota: { usedBytes: number; quotaBytes: number; remainingBytes: number } | null;
}

interface TaskData {
  id: string;
  filename: string;
  status: string;
  size: number;
  downloaded: number;
  error: string;
  code: string;
  dir: string;
}

interface AddData {
  ok: boolean;
  code?: string;
  error?: string;
  task?: TaskData;
}

async function call(
  route: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string>; query?: Record<string, string> } = {},
): Promise<unknown> {
  const outcome = await host.handleHttp(PLUGIN, options.method ?? "GET", route, {
    query: options.query ?? {},
    body: options.body,
    user: USER,
    headers: { ...HEADERS, ...(options.headers ?? {}) },
  });
  if (!outcome.handled) throw new Error("插件未处理路由：" + route);
  return outcome.result;
}

async function bootstrap(): Promise<BootstrapData> {
  return (await call("/bootstrap")) as BootstrapData;
}

async function add(url: string, token: string, dirName?: string): Promise<AddData> {
  return (await call("/tasks/add", {
    method: "POST",
    body: { url, dir: dirName },
    headers: { "x-carp2-plugin": PLUGIN, "x-carp2-csrf": token },
  })) as AddData;
}

async function tasks(token: string): Promise<TaskData[]> {
  void token;
  const data = (await call("/tasks")) as { tasks: TaskData[] };
  return data.tasks;
}

async function waitTask(id: string, wanted: string[], timeoutMs = 8000): Promise<TaskData> {
  const deadline = Date.now() + timeoutMs;
  let last: TaskData | undefined;
  while (Date.now() < deadline) {
    last = (await tasks("")).find((task) => task.id === id);
    if (last && wanted.includes(last.status)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("等待任务状态超时：" + wanted.join("/") + "，最后为 " + (last ? last.status : "missing"));
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("等待条件超时");
}

async function startServer(handler: Parameters<typeof createServer>[0]): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("服务器地址无效");
  return "http://127.0.0.1:" + address.port;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-http-download-"));
  fileRoot = path.join(dir, "file");
  await mkdir(path.join(fileRoot, "alice"), { recursive: true });
  db = openDatabase(path.join(dir, "test.db"));
  db.prepare("INSERT OR IGNORE INTO roles (key, name, is_builtin) VALUES ('user', '用户', 1)").run();
  const roleId = (db.prepare("SELECT id FROM roles WHERE key = 'user'").get() as { id: number }).id;
  db.prepare(
    "INSERT INTO users (id, username, password_hash, role_id, root_path, is_super) VALUES (7, 'alice', 'x', ?, 'alice', 0)",
  ).run(roleId);
  registry = createPluginRegistry({ db, log: silentLog, dir: path.join(dir, "plugins") });
  host = new PluginHost({ registry, log: silentLog, homeDir: dir, dataDir: path.join(dir, "data"), fileRoot, db });
  await mkdir(registry.dir, { recursive: true });
  await copyPluginDir(PLUGIN, path.join(registry.dir, PLUGIN));
  await registry.scan();
  registry.saveSettings(PLUGIN, { allowPrivate: true, maxMb: 2 });
  registry.setEnabled(PLUGIN, true, 1);
  await host.load(PLUGIN);
  expect(host.stateOf(PLUGIN)).toBe("active");
});

afterEach(async () => {
  await host.shutdown();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe("离线下载插件", () => {
  it("下载完成后把文件导入用户目录，并保留任务记录", async () => {
    const body = "hello-offline-download";
    const base = await startServer((req, res) => {
      if (req.url === "/files/report.txt") {
        res.writeHead(200, {
          "content-type": "text/plain",
          "content-length": Buffer.byteLength(body),
          "content-disposition": "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.txt",
        });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    const info = await bootstrap();
    const added = await add(base + "/files/report.txt", info.csrfToken);
    expect(added.ok).toBe(true);
    expect(added.task?.id).toBeTruthy();

    const done = await waitTask(added.task!.id, ["done"]);
    expect(done.filename).toBe("报告.txt");
    expect(done.size).toBe(Buffer.byteLength(body));
    expect(done.error).toBe("");

    const saved = await readFile(path.join(fileRoot, "alice", "downloads", "报告.txt"), "utf8");
    expect(saved).toBe(body);
    const persisted = JSON.parse(
      await readFile(path.join(dir, "data", "plugins", PLUGIN, "tasks.json"), "utf8"),
    ) as { tasks: Array<{ token?: string }> };
    expect(persisted.tasks.every((task) => !task.token)).toBe(true);
    const partsDir = path.join(dir, "data", "plugins", PLUGIN, ".parts");
    await waitFor(async () => (await readdir(partsDir)).length === 0);
    expect(await readdir(partsDir)).toEqual([]);
  });

  it("写操作缺少插件标记或 CSRF 令牌时拒绝", async () => {
    const base = await startServer((_req, res) => {
      res.writeHead(200, { "content-length": 2 });
      res.end("ok");
    });
    const info = await bootstrap();
    const noHeaders = (await call("/tasks/add", { method: "POST", body: { url: base + "/x" } })) as AddData;
    expect(noHeaders.ok).toBe(false);
    expect(noHeaders.code).toBe("csrf");

    const wrongToken = (await call("/tasks/add", {
      method: "POST",
      body: { url: base + "/x" },
      headers: { "x-carp2-plugin": PLUGIN, "x-carp2-csrf": "wrong" },
    })) as AddData;
    expect(wrongToken.ok).toBe(false);
    expect(wrongToken.code).toBe("csrf");
    expect(info.csrfToken.length).toBeGreaterThan(20);
  });

  it("默认拒绝本机与私网地址，也拒绝 URL 内的账号密码", () => {
    expect(() => assertHostAllowed("127.0.0.1", false)).toThrow(/内网|本机/);
    expect(() => assertHostAllowed("localhost", false)).toThrow(/内网|本机/);
    expect(() => assertHostAllowed("10.0.0.8", false)).toThrow(/内网|本机/);
    expect(() => assertHostAllowed("127.0.0.1", true)).not.toThrow();
    expect(() => parseHttpUrl("http://user:pass@example.com/file.zip")).toThrow(/账号|密码/);
    expect(() => parseHttpUrl("file:///etc/passwd")).toThrow(/http/);
  });

  it("暂停后保留临时文件，继续时按 Range 续传", async () => {
    const total = 2 * 1024 * 1024;
    const base = await startServer((req, res) => {
      const range = String(req.headers.range || "");
      const match = /^bytes=(\d+)-/.exec(range);
      const start = match ? Number(match[1]) : 0;
      if (start >= total) {
        res.writeHead(416, { "content-range": "bytes */" + total });
        res.end();
        return;
      }
      const headers: Record<string, string | number> = {
        "content-type": "application/octet-stream",
        "content-length": total - start,
        "accept-ranges": "bytes",
      };
      if (start > 0) headers["content-range"] = "bytes " + start + "-" + (total - 1) + "/" + total;
      res.writeHead(start > 0 ? 206 : 200, headers);
      let sent = start;
      const timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        const chunk = Math.min(32 * 1024, total - sent);
        res.write(Buffer.alloc(chunk, 7));
        sent += chunk;
        if (sent >= total) {
          clearInterval(timer);
          res.end();
        }
      }, 40);
    });

    const info = await bootstrap();
    const added = await add(base + "/resume.bin", info.csrfToken);
    expect(added.ok).toBe(true);
    const taskId = added.task!.id;
    const partsDir = path.join(dir, "data", "plugins", PLUGIN, ".parts");
    const part = path.join(partsDir, taskId + ".part");
    await waitFor(async () => {
      try {
        return (await stat(part)).size > 64 * 1024;
      } catch {
        return false;
      }
    });
    const paused = (await call("/tasks/action", {
      method: "POST",
      body: { id: taskId, action: "pause" },
      headers: { "x-carp2-plugin": PLUGIN, "x-carp2-csrf": info.csrfToken },
    })) as { ok: boolean };
    expect(paused.ok).toBe(true);
    await waitTask(taskId, ["paused"]);
    const retained = (await stat(part)).size;
    expect(retained).toBeGreaterThan(64 * 1024);
    expect(retained).toBeLessThan(total);

    const resumed = (await call("/tasks/action", {
      method: "POST",
      body: { id: taskId, action: "resume" },
      headers: { "x-carp2-plugin": PLUGIN, "x-carp2-csrf": info.csrfToken },
    })) as { ok: boolean };
    expect(resumed.ok).toBe(true);
    const done = await waitTask(taskId, ["done"], 15000);
    expect(done.size).toBe(total);
    expect((await stat(path.join(fileRoot, "alice", "downloads", "resume.bin"))).size).toBe(total);
  }, 20000);

  it("取消进行中的下载会删除临时文件", async () => {
    const base = await startServer((_req, res) => {
      res.writeHead(200, { "content-length": 1024 * 1024, "content-type": "application/octet-stream" });
      let sent = 0;
      const timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        res.write(Buffer.alloc(16 * 1024, 1));
        sent += 16 * 1024;
        if (sent >= 1024 * 1024) {
          clearInterval(timer);
          res.end();
        }
      }, 40);
    });

    const info = await bootstrap();
    const added = await add(base + "/slow.bin", info.csrfToken);
    expect(added.ok).toBe(true);
    await waitTask(added.task!.id, ["downloading"]);
    const partsDir = path.join(dir, "data", "plugins", PLUGIN, ".parts");
    await waitFor(async () => (await readdir(partsDir)).length === 1);
    expect((await readdir(partsDir)).length).toBe(1);

    const canceled = (await call("/tasks/action", {
      method: "POST",
      body: { id: added.task!.id, action: "cancel" },
      headers: { "x-carp2-plugin": PLUGIN, "x-carp2-csrf": info.csrfToken },
    })) as { ok: boolean };
    expect(canceled.ok).toBe(true);
    await waitTask(added.task!.id, ["canceled"]);
    await waitFor(async () => (await readdir(partsDir)).length === 0);
    expect(await readdir(partsDir)).toEqual([]);
  }, 15000);

  it("域名链接通过受控 DNS 解析后下载成功", async () => {
    const body = "domain-lookup-ok";
    const base = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain", "content-length": Buffer.byteLength(body) });
      res.end(body);
    });
    const port = new URL(base).port;
    const info = await bootstrap();
    const added = await add("http://localhost:" + port + "/domain.txt", info.csrfToken);
    expect(added.ok).toBe(true);
    const done = await waitTask(added.task!.id, ["done"]);
    expect(done.status).toBe("done");
    expect(done.error).toBe("");
    expect(await readFile(path.join(fileRoot, "alice", "downloads", "domain.txt"), "utf8")).toBe(body);
  });

  it("启动时把中断任务标记为 interrupted，并清除孤儿临时文件", async () => {
    await host.unload(PLUGIN);
    const pluginData = path.join(dir, "data", "plugins", PLUGIN);
    await mkdir(path.join(pluginData, ".parts"), { recursive: true });
    await writeFile(
      path.join(pluginData, "tasks.json"),
      JSON.stringify({
        version: 1,
        tasks: [
          { id: "old-task", userId: 7, url: "http://example.com/a", dir: "downloads", filename: "a.bin", size: 10, downloaded: 0, status: "downloading" },
        ],
      }),
      "utf8",
    );
    await writeFile(path.join(pluginData, ".parts", "old-task.part"), "12345", "utf8");
    await writeFile(path.join(pluginData, ".parts", "orphan.part"), "orphan", "utf8");

    await host.load(PLUGIN);
    const list = (await call("/tasks")) as { tasks: TaskData[] };
    expect(list.tasks[0]?.status).toBe("interrupted");
    expect(list.tasks[0]?.downloaded).toBe(5);
    const parts = await readdir(path.join(pluginData, ".parts"));
    expect(parts).toEqual(["old-task.part"]);
  });
});
