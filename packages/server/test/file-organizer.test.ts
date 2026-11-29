import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
const HEADERS = { host: "example.test", origin: "https://example.test" };
const PLUGIN = "file-organizer";

interface PlanData {
  ok: boolean;
  dir: string;
  total: number;
  csrfToken: string;
  categories: {
    key: string;
    label: string;
    target: string;
    count: number;
    files: { name: string; size: number; mtime: string }[];
  }[];
}

interface ApplyData {
  ok: boolean;
  moved: number;
  failed: { name: string; code: string; error: string }[];
  failedTotal: number;
  folders: string[];
}

async function plan(query: string): Promise<PlanData> {
  const outcome = await host.handleHttp(PLUGIN, "GET", "/plan", {
    query: { path: query },
    body: undefined,
    user: USER,
    headers: HEADERS,
  });
  return outcome.result as PlanData;
}

function filesOf(data: PlanData, keys: string[]): { name: string; size: number; mtime: string }[] {
  return data.categories
    .filter((category) => keys.includes(category.key))
    .flatMap((category) => category.files.map((file) => ({ name: file.name, size: file.size, mtime: file.mtime })));
}

async function apply(body: Record<string, unknown>, token: string): Promise<ApplyData> {
  const outcome = await host.handleHttp(PLUGIN, "POST", "/apply", {
    query: {},
    body,
    user: USER,
    headers: { ...HEADERS, "x-carp2-plugin": PLUGIN, "x-carp2-csrf": token },
  });
  return outcome.result as ApplyData;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-file-organizer-"));
  fileRoot = path.join(dir, "file");
  const box = path.join(fileRoot, "alice", "杂货铺");
  await mkdir(path.join(box, "图片"), { recursive: true });
  await mkdir(path.join(box, "子目录"), { recursive: true });
  await writeFile(path.join(box, "照片.JPG"), "image-data", "utf8");
  await writeFile(path.join(box, "片子.mp4"), "video-data", "utf8");
  await writeFile(path.join(box, "说明.txt"), "hello", "utf8");
  await writeFile(path.join(box, "未知.bin"), "blob", "utf8");
  await writeFile(path.join(box, ".hidden.jpg"), "hidden", "utf8");
  await writeFile(path.join(box, "子目录", "inside.txt"), "keep", "utf8");
  // 目标目录已存在同名文件，验证冲突改名。
  await writeFile(path.join(box, "图片", "照片.JPG"), "old", "utf8");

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
  registry.setEnabled(PLUGIN, true, 1);
  await host.load(PLUGIN);
});

afterEach(async () => {
  await host.shutdown();
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe("文件整理助手 插件", () => {
  it("按扩展名分组，忽略目录与隐藏文件", async () => {
    const data = await plan("杂货铺");
    expect(data.ok).toBe(true);
    expect(data.total).toBe(4);
    const byKey = Object.fromEntries(data.categories.map((category) => [category.key, category]));
    expect(byKey.images?.count).toBe(1);
    expect(byKey.videos?.count).toBe(1);
    expect(byKey.documents?.count).toBe(1);
    expect(byKey.others?.files[0]?.name).toBe("未知.bin");
    expect(data.categories.some((category) => category.files.some((file) => file.name === ".hidden.jpg"))).toBe(false);
    expect(data.csrfToken).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("缺少 CSRF 令牌时拒绝整理", async () => {
    const data = await plan("杂货铺");
    const outcome = await host.handleHttp(PLUGIN, "POST", "/apply", {
      query: {},
      body: { path: "杂货铺", keys: ["images"] },
      user: USER,
      headers: { ...HEADERS, "x-carp2-plugin": PLUGIN },
    });
    const result = outcome.result as { ok: boolean; code: string };
    expect(result.ok).toBe(false);
    expect(result.code).toBe("csrf");
    expect(data.total).toBe(4);
  });

  it("只移动选中的分类，同名文件自动改名", async () => {
    const data = await plan("杂货铺");
    const result = await apply(
      { path: "杂货铺", keys: ["images"], files: filesOf(data, ["images"]) },
      data.csrfToken,
    );
    expect(result.ok).toBe(true);
    expect(result.moved).toBe(1);
    expect(result.failedTotal).toBe(0);
    expect(result.folders).toEqual(["杂货铺/图片"]);

    const files = await readdir(path.join(fileRoot, "alice", "杂货铺", "图片"));
    expect(files.sort()).toEqual(["照片 (1).JPG", "照片.JPG"]);
    expect(await readFile(path.join(fileRoot, "alice", "杂货铺", "图片", "照片 (1).JPG"), "utf8")).toBe("image-data");
    const root = await readdir(path.join(fileRoot, "alice", "杂货铺"));
    expect(root).toContain("说明.txt");
    expect(root).toContain("片子.mp4");
    expect(root).not.toContain("照片.JPG");
    expect(root).toContain("未知.bin");
  });

  it("只移动预览时的文件快照，不移动预览后新增的文件", async () => {
    const data = await plan("杂货铺");
    const later = path.join(fileRoot, "alice", "杂货铺", "后来.jpg");
    await writeFile(later, "later", "utf8");
    const result = await apply(
      { path: "杂货铺", keys: ["images"], files: filesOf(data, ["images"]) },
      data.csrfToken,
    );
    expect(result.ok).toBe(true);
    expect(result.moved).toBe(1);
    expect(await readdir(path.join(fileRoot, "alice", "杂货铺"))).toContain("后来.jpg");
  });

  it("文件在预览后变化时拒绝移动，并提示重新分析", async () => {
    const data = await plan("杂货铺");
    const photo = path.join(fileRoot, "alice", "杂货铺", "照片.JPG");
    await writeFile(photo, "changed-after-plan", "utf8");
    const result = await apply(
      { path: "杂货铺", keys: ["images"], files: filesOf(data, ["images"]) },
      data.csrfToken,
    );
    expect(result.ok).toBe(true);
    expect(result.moved).toBe(0);
    expect(result.failedTotal).toBe(1);
    expect(result.failed[0]?.code).toBe("stale");
    expect(await readdir(path.join(fileRoot, "alice", "杂货铺"))).toContain("照片.JPG");
  });

  it("includeHidden=true 时隐藏文件也可按快照移动", async () => {
    registry.saveSettings(PLUGIN, { includeHidden: true });
    await host.unload(PLUGIN);
    await host.load(PLUGIN);

    const data = await plan("杂货铺");
    const images = data.categories.find((category) => category.key === "images");
    expect(images?.files.some((file) => file.name === ".hidden.jpg")).toBe(true);

    const result = await apply(
      { path: "杂货铺", keys: ["images"], files: filesOf(data, ["images"]) },
      data.csrfToken,
    );
    expect(result.ok).toBe(true);
    expect(result.moved).toBe(2);
    expect(await readdir(path.join(fileRoot, "alice", "杂货铺", "图片"))).toContain(".hidden.jpg");
  });

  it("拒绝越出用户根目录的路径", async () => {
    const data = await plan("杂货铺");
    const traversal = await apply({ path: "../bob", keys: ["images"] }, data.csrfToken);
    expect(traversal.ok).toBe(false);
    expect((traversal as unknown as { code: string }).code).toBe("bad_request");
    const absolute = await plan("C:/Windows");
    expect(absolute.ok).toBe(false);
    const dotdot = await plan("..");
    expect(dotdot.ok).toBe(false);
  });
});
