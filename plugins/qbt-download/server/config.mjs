import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

/** 插件自己的数据目录：CARP2_HOME/data/plugins/qbt-download，不写主站数据库。 */
export function homeDir() {
  return path.resolve(process.env.CARP2_HOME || process.cwd());
}

export function pluginDataDir() {
  return path.join(homeDir(), "data", "plugins", "qbt-download");
}

export function configFile() {
  return path.join(pluginDataDir(), "config.json");
}

export function ownedFile() {
  return path.join(pluginDataDir(), "owned.json");
}

export const DEFAULT_CONFIG = Object.freeze({
  webuiUrl: "",
  username: "",
  password: "",
  pollSeconds: 5,
  autoCleanup: true,
  insecureTls: false,
  /** 留空时自动探测主站 config.json 的 storage.root，否则用 CARP2_HOME/file。 */
  fileRoot: "",
});

function asString(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function asBool(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}

function asInt(value, fallback, min, max) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function normalizeConfig(input = {}) {
  const raw = input && typeof input === "object" ? input : {};
  return {
    webuiUrl: asString(raw.webuiUrl).trim().replace(/\/+$/, ""),
    username: asString(raw.username).trim(),
    password: asString(raw.password),
    pollSeconds: asInt(raw.pollSeconds, DEFAULT_CONFIG.pollSeconds, 3, 60),
    autoCleanup: asBool(raw.autoCleanup, DEFAULT_CONFIG.autoCleanup),
    insecureTls: asBool(raw.insecureTls, DEFAULT_CONFIG.insecureTls),
    fileRoot: asString(raw.fileRoot).trim(),
  };
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(tmp, file);
}

export async function readConfig() {
  return normalizeConfig(await readJson(configFile(), {}));
}

export async function saveConfig(config) {
  const next = normalizeConfig(config);
  await writeJsonAtomic(configFile(), next);
  return next;
}

/** 返回给前端时永不回传真实密码。 */
export function publicConfig(config) {
  return {
    ...config,
    password: config.password ? "******" : "",
  };
}

/**
 * 下载根目录：优先插件配置的 fileRoot；否则读主站 config.json 的 storage.root；
 * 再退回 CARP2_HOME/file。返回绝对路径。
 */
export async function detectFileRoot(config) {
  // 宿主注入的主站文件根优先级最高；沙箱下插件读不到 config.json。
  if (process.env.CARP2_FILE_ROOT) return path.resolve(process.env.CARP2_FILE_ROOT);
  if (config.fileRoot) return path.resolve(config.fileRoot);
  const home = homeDir();
  const core = await readJson(path.join(home, "config.json"), null);
  const root = core && core.storage && typeof core.storage.root === "string" ? core.storage.root.trim() : "";
  if (root) return path.resolve(home, root);
  return path.join(home, "file");
}

/** 当前用户的下载目录：{fileRoot}/{rootPath}/downloads，rootPath 来自宿主登录态。 */
export function userDownloadDir(fileRoot, rootPath) {
  const safeRoot = String(rootPath || "").trim();
  if (!safeRoot || safeRoot.includes("..") || path.isAbsolute(safeRoot)) {
    throw new Error("用户目录不合法");
  }
  const base = path.resolve(fileRoot, safeRoot);
  const root = path.resolve(fileRoot);
  if (base !== root && !base.startsWith(root + path.sep)) throw new Error("用户目录越界");
  return path.join(base, "downloads");
}

const emptyOwned = () => ({ version: 1, torrents: {} });

export async function readOwned() {
  const raw = await readJson(ownedFile(), emptyOwned());
  if (!raw || typeof raw !== "object") return emptyOwned();
  const torrents = raw.torrents && typeof raw.torrents === "object" ? raw.torrents : {};
  return { version: 1, torrents };
}

export async function writeOwned(owned) {
  await writeJsonAtomic(ownedFile(), {
    version: 1,
    torrents: owned.torrents && typeof owned.torrents === "object" ? owned.torrents : {},
  });
}

let ownedQueue = Promise.resolve();

export function withOwnedLock(task) {
  const run = ownedQueue.then(task, task);
  ownedQueue = run.then(() => undefined, () => undefined);
  return run;
}

export function mutateOwned(mutator) {
  return withOwnedLock(async () => {
    const owned = await readOwned();
    await mutator(owned);
    await writeOwned(owned);
    return owned;
  });
}

export async function addOwned(hash, record) {
  return mutateOwned((owned) => {
    owned.torrents[hash] = record;
  });
}

export async function removeOwned(hash) {
  return mutateOwned((owned) => {
    delete owned.torrents[hash];
  });
}

export function ownedByUser(owned, userId) {
  return Object.entries(owned.torrents)
    .filter(([, record]) => record && record.user === userId)
    .map(([hash, record]) => ({ hash, ...record }));
}

export function ensureDataDir() {
  const dir = pluginDataDir();
  if (!existsSync(dir)) return mkdir(dir, { recursive: true });
  return Promise.resolve();
}
