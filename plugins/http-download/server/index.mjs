import { randomBytes, randomUUID } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { downloadToPart } from "./downloader.mjs";
import { DownloadError, assertHostAllowed, parseHttpUrl } from "./security.mjs";

const PLUGIN_ID = "http-download";
const DEFAULT_DIR = "downloads";
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024 * 1024;
const MIN_MAX_BYTES = 1024 * 1024;
const MAX_MAX_BYTES = 100 * 1024 * 1024 * 1024;
const MAX_TASKS_PER_USER = 100;
const MAX_ACTIVE_GLOBAL = 2;
const SCOPE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const csrfToken = randomBytes(24).toString("base64url");

let ctx = null;
let dataDir = "";
let partsDir = "";
let tasksFile = "";
let tasks = [];
let started = false;
let pumping = false;
let pumpScheduled = false;
let stopping = false;
let saveTimer = null;
let ticker = null;
let saveChain = Promise.resolve();
const controllers = new Map();

function ok(data = {}) {
  return { ok: true, ...data };
}

function fail(message, code = "error") {
  return { ok: false, code, error: String(message || "未知错误") };
}

function messageOf(err) {
  return err && err.message ? String(err.message) : String(err || "未知错误");
}

function codeOf(err) {
  return err && err.code ? String(err.code) : "error";
}

function hostOf(value) {
  if (!value) return "";
  try {
    return new URL(value).host;
  } catch {
    return "";
  }
}

function checkWrite(headers) {
  const h = headers && typeof headers === "object" ? headers : {};
  const expectedHost = String(h["x-forwarded-host"] || h.host || "").trim();
  const originHost = hostOf(h.origin) || hostOf(h.referer);
  if (!expectedHost || !originHost || originHost !== expectedHost) return fail("请求来源校验失败", "csrf");
  if (h["x-carp2-plugin"] !== PLUGIN_ID) return fail("缺少插件请求标记", "csrf");
  if (!csrfToken || h["x-carp2-csrf"] !== csrfToken) return fail("请求令牌无效，请刷新页面后重试", "csrf");
  return ok();
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function maxBytes() {
  const settings = (ctx && ctx.settings) || {};
  const mb = Number(settings.maxMb);
  const legacy = Number(settings.maxBytes);
  const value =
    Number.isFinite(mb) && mb > 0
      ? mb * 1024 * 1024
      : Number.isFinite(legacy) && legacy > 0
        ? legacy
        : DEFAULT_MAX_BYTES;
  return clamp(Math.floor(value), MIN_MAX_BYTES, MAX_MAX_BYTES);
}

function allowPrivate() {
  return Boolean(ctx && ctx.settings && ctx.settings.allowPrivate);
}

function normalizeDir(raw) {
  if (raw === undefined || raw === null) return DEFAULT_DIR;
  const text = String(raw).trim().replace(/\\/g, "/");
  if (text === "" || text === "." || text === "/") return DEFAULT_DIR;
  if (text.startsWith("/") || /^[a-zA-Z]:/.test(text) || text.includes("\u0000")) return null;
  const parts = [];
  for (const part of text.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    if (part.toLowerCase() === ".carp2-recycle") return null;
    if (/[<>:"|?*]/.test(part)) return null;
    if (part.length > 100) return null;
    parts.push(part);
  }
  if (parts.length === 0) return DEFAULT_DIR;
  return parts.join("/");
}

function joinPath(dir, name) {
  return dir ? dir + "/" + name : name;
}

function displayUrl(url) {
  const copy = new URL(url.toString());
  copy.search = "";
  copy.hash = "";
  return copy.toString();
}

function partPath(id) {
  return path.join(partsDir, id + ".part");
}

function publicTask(task) {
  return {
    id: task.id,
    url: task.displayUrl,
    filename: task.filename,
    dir: task.dir,
    size: Number(task.size) || 0,
    downloaded: Number(task.downloaded) || 0,
    status: task.status,
    error: task.error || "",
    code: task.code || "",
    speed: Number(task.speed) || 0,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

function tasksOf(userId) {
  return tasks
    .filter((task) => task.userId === userId)
    .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
    .slice(0, MAX_TASKS_PER_USER)
    .map(publicTask);
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveNow();
  }, 1000);
}

function saveNow() {
  saveChain = saveChain
    .then(async () => {
      const persisted = tasks.map((task) => ({ ...task, token: "" }));
      const text = JSON.stringify({ version: 1, tasks: persisted }, null, 2);
      const temp = tasksFile + ".tmp";
      await fsp.writeFile(temp, text, "utf8");
      await fsp.rename(temp, tasksFile);
    })
    .catch((err) => {
      if (ctx) ctx.log("warn", "保存下载任务失败：" + messageOf(err));
    });
  return saveChain;
}

async function partSize(task) {
  try {
    const stat = await fsp.stat(task.part);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

async function removePart(task) {
  try {
    await fsp.unlink(task.part);
  } catch {
    // 临时文件不存在即可。
  }
}

async function sumOtherPartBytes(userId, excludeId) {
  let total = 0;
  for (const task of tasks) {
    if (task.userId !== userId || task.id === excludeId) continue;
    if (task.status === "done" || task.status === "canceled") continue;
    total += await partSize(task);
  }
  return total;
}

async function safeQuota() {
  try {
    return await ctx.fs.quota();
  } catch {
    return null;
  }
}

async function releaseToken(task) {
  const token = task.token;
  task.token = "";
  if (!token) return;
  try {
    await ctx.fs.release(token);
  } catch {
    // 令牌可能已过期或已被宿主回收。
  }
}

function addSuffix(name, index) {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  return base + " (" + index + ")" + ext;
}

async function importTask(task) {
  await ctx.fs.mkdir(task.dir, task.token);
  const base = task.filename || "download";
  for (let index = 0; index < 100; index += 1) {
    const candidate = index === 0 ? base : addSuffix(base, index);
    try {
      const result = await ctx.fs.importFile(task.part, joinPath(task.dir, candidate), task.token);
      return { filename: candidate, size: Number(result.size) || Number(task.downloaded) || 0 };
    } catch (err) {
      if (codeOf(err) === "name_exists") continue;
      throw err;
    }
  }
  throw new DownloadError("目标目录重名文件过多", "name_exists");
}

function schedulePump() {
  if (pumpScheduled) return;
  pumpScheduled = true;
  setTimeout(() => {
    pumpScheduled = false;
    void pump();
  }, 0);
}

async function pump() {
  if (pumping || !started) return;
  pumping = true;
  try {
    while (started) {
      const active = tasks.filter((task) => task.status === "downloading" || task.status === "importing");
      if (active.length >= MAX_ACTIVE_GLOBAL) break;
      const busyUsers = new Set(active.map((task) => task.userId));
      const next = tasks.find((task) => task.status === "queued" && !busyUsers.has(task.userId));
      if (!next) break;
      next.status = "downloading";
      next.error = "";
      next.code = "";
      next.speed = 0;
      next.updatedAt = Date.now();
      await saveNow();
      void runTask(next);
    }
  } finally {
    pumping = false;
  }
}

async function runTask(task) {
  if (task.status !== "downloading") return;
  const controller = { ac: new AbortController(), stopReason: "" };
  controllers.set(task.id, controller);
  try {
    const offset = await partSize(task);
    task.downloaded = offset;
    const result = await downloadToPart({
      url: task.url,
      part: task.part,
      offset,
      limit: Number(task.limitBytes) || maxBytes(),
      allowPrivate: allowPrivate(),
      signal: controller.ac.signal,
      onMeta(meta) {
        if (meta.filename) task.filename = meta.filename;
        if (meta.total > 0) task.size = meta.total;
        task.updatedAt = Date.now();
      },
      onProgress(written, total, speed) {
        task.downloaded = written;
        if (total > 0) task.size = total;
        task.speed = speed;
        task.updatedAt = Date.now();
        scheduleSave();
      },
    });
    task.downloaded = result.size;
    task.size = result.total || result.size;
    if (task.status === "canceled" || controller.stopReason === "cancel") {
      task.status = "canceled";
      task.speed = 0;
      await removePart(task);
      await releaseToken(task);
      return;
    }
    if (task.status === "paused" || controller.stopReason === "pause") {
      task.status = "paused";
      task.speed = 0;
      task.error = "已暂停";
      task.code = "";
      task.updatedAt = Date.now();
      return;
    }
    task.status = "importing";
    task.speed = 0;
    task.updatedAt = Date.now();
    await saveNow();
    const imported = await importTask(task);
    task.filename = imported.filename;
    task.size = imported.size;
    task.downloaded = imported.size;
    task.status = "done";
    task.error = "";
    task.code = "";
    task.speed = 0;
    task.updatedAt = Date.now();
    await removePart(task);
    await releaseToken(task);
    await saveNow();
  } catch (err) {
    const code = codeOf(err);
    if (task.status === "canceled" || controller.stopReason === "cancel") {
      task.status = "canceled";
      task.speed = 0;
      await removePart(task);
      await releaseToken(task);
    } else if (controller.stopReason === "pause") {
      task.status = "paused";
      task.speed = 0;
      task.error = "已暂停";
      task.code = "";
    } else if (stopping) {
      task.status = "interrupted";
      task.speed = 0;
      task.error = "插件已停止，可继续下载";
      task.code = "";
    } else if (code === "size_limit") {
      task.status = "paused";
      task.speed = 0;
      task.downloaded = await partSize(task);
      task.code = "size_limit";
      task.error = messageOf(err);
    } else {
      task.status = "failed";
      task.speed = 0;
      task.code = code;
      task.error = messageOf(err);
      if (code === "too_large" || code === "range_mismatch" || code === "bad_url" || code === "private_address") {
        await removePart(task);
      }
      await releaseToken(task);
    }
  } finally {
    controllers.delete(task.id);
    await saveNow();
    schedulePump();
  }
}

async function addTask(user, body) {
  const input = body && typeof body === "object" ? body : {};
  let url;
  try {
    url = parseHttpUrl(input.url);
    assertHostAllowed(url.hostname, allowPrivate());
  } catch (err) {
    return fail(messageOf(err), codeOf(err));
  }
  const dir = normalizeDir(input.dir);
  if (dir === null) return fail("保存目录不合法，只能填写用户文件根内的相对目录", "bad_dir");
  const mine = tasks.filter((task) => task.userId === user.id);
  if (mine.length >= MAX_TASKS_PER_USER) return fail("任务数量已达上限，请先清理旧任务", "too_many_tasks");
  let quota;
  try {
    quota = await ctx.fs.quota();
  } catch (err) {
    return fail("读取空间配额失败：" + messageOf(err), codeOf(err));
  }
  const other = await sumOtherPartBytes(user.id, null);
  const limit = Math.min(maxBytes(), Math.max(0, Number(quota.remainingBytes) - other));
  if (limit <= 0) return fail("用户空间剩余配额不足，无法开始下载", "quota_exceeded");
  let token;
  try {
    token = (await ctx.fs.retain(SCOPE_TTL_MS)).token;
  } catch (err) {
    return fail("创建后台下载授权失败：" + messageOf(err), codeOf(err));
  }
  const id = randomUUID();
  const now = Date.now();
  const task = {
    id,
    userId: user.id,
    url: url.toString(),
    displayUrl: displayUrl(url),
    dir,
    filename: "",
    size: 0,
    downloaded: 0,
    status: "queued",
    error: "",
    code: "",
    speed: 0,
    limitBytes: limit,
    token,
    part: partPath(id),
    createdAt: now,
    updatedAt: now,
  };
  tasks.push(task);
  await saveNow();
  schedulePump();
  return ok({ task: publicTask(task), quota });
}

async function pauseTask(task) {
  if (task.status === "queued") {
    task.status = "paused";
    task.speed = 0;
    task.error = "";
    task.updatedAt = Date.now();
    await saveNow();
    return ok({ task: publicTask(task) });
  }
  if (task.status !== "downloading") return fail("当前状态不能暂停", "bad_state");
  task.status = "paused";
  task.speed = 0;
  task.error = "";
  task.updatedAt = Date.now();
  const controller = controllers.get(task.id);
  if (controller) {
    controller.stopReason = "pause";
    controller.ac.abort();
  }
  await saveNow();
  return ok({ task: publicTask(task) });
}

async function cancelTask(task) {
  if (task.status === "done") return fail("已完成的下载不能取消", "bad_state");
  if (task.status === "importing") return fail("正在写入用户目录，暂时不能取消", "bad_state");
  if (task.status === "canceled") return ok({ task: publicTask(task) });
  const wasActive = task.status === "downloading";
  task.status = "canceled";
  task.speed = 0;
  task.error = "";
  task.code = "";
  task.updatedAt = Date.now();
  if (wasActive) {
    const controller = controllers.get(task.id);
    if (controller) {
      controller.stopReason = "cancel";
      controller.ac.abort();
    }
  } else {
    await removePart(task);
    await releaseToken(task);
  }
  await saveNow();
  return ok({ task: publicTask(task) });
}

async function resumeTask(task) {
  if (!["paused", "interrupted", "failed"].includes(task.status)) return fail("当前状态不能继续", "bad_state");
  let quota;
  try {
    quota = await ctx.fs.quota();
  } catch (err) {
    return fail("读取空间配额失败：" + messageOf(err), codeOf(err));
  }
  const other = await sumOtherPartBytes(task.userId, task.id);
  const limit = Math.min(maxBytes(), Math.max(0, Number(quota.remainingBytes) - other));
  const downloaded = await partSize(task);
  task.downloaded = downloaded;
  if (limit <= 0) return fail("用户空间剩余配额不足，无法继续下载", "quota_exceeded");
  if (downloaded > limit) {
    return fail("临时文件已超过当前可用上限，请清理空间后再继续", "quota_exceeded");
  }
  if (!task.token) {
    try {
      task.token = (await ctx.fs.retain(SCOPE_TTL_MS)).token;
    } catch (err) {
      return fail("创建后台下载授权失败：" + messageOf(err), codeOf(err));
    }
  }
  task.limitBytes = limit;
  task.status = "queued";
  task.error = "";
  task.code = "";
  task.speed = 0;
  task.updatedAt = Date.now();
  await saveNow();
  schedulePump();
  return ok({ task: publicTask(task), quota });
}

async function removeTask(task) {
  if (task.status === "downloading" || task.status === "importing") {
    return fail("请先暂停或取消任务，再移除记录", "bad_state");
  }
  const index = tasks.findIndex((item) => item.id === task.id);
  if (index < 0) return fail("任务不存在", "not_found");
  tasks.splice(index, 1);
  await removePart(task);
  await releaseToken(task);
  await saveNow();
  return ok({ removed: true });
}

function findTask(user, id) {
  if (typeof id !== "string" || id === "") return null;
  return tasks.find((task) => task.id === id && task.userId === user.id) || null;
}

async function actionTask(user, body) {
  const input = body && typeof body === "object" ? body : {};
  const task = findTask(user, input.id);
  if (!task) return fail("任务不存在", "not_found");
  switch (input.action) {
    case "pause":
      return pauseTask(task);
    case "resume":
    case "retry":
      return resumeTask(task);
    case "cancel":
      return cancelTask(task);
    case "remove":
      return removeTask(task);
    default:
      return fail("未知操作", "bad_action");
  }
}

async function loadState() {
  await fsp.mkdir(partsDir, { recursive: true });
  try {
    const raw = await fsp.readFile(tasksFile, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.tasks)) tasks = parsed.tasks;
  } catch {
    tasks = [];
  }
  tasks = tasks.filter(
    (task) => task && typeof task === "object" && typeof task.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(task.id),
  );
  for (const task of tasks) {
    task.part = partPath(task.id);
    task.token = "";
    task.speed = 0;
    if (["queued", "downloading", "importing"].includes(task.status)) task.status = "interrupted";
    if (task.status === "canceled") await removePart(task);
    const size = await partSize(task);
    if (task.status === "done") {
      task.downloaded = Number(task.size) || 0;
    } else {
      task.downloaded = size;
      if (task.status !== "canceled") task.size = Math.max(Number(task.size) || 0, size);
    }
  }
  const known = new Set(tasks.map((task) => task.id + ".part"));
  try {
    for (const name of await fsp.readdir(partsDir)) {
      if (!known.has(name)) await fsp.unlink(path.join(partsDir, name));
    }
  } catch {
    // 临时目录可能刚被清理。
  }
}

export async function activate(pluginCtx) {
  ctx = pluginCtx;
  dataDir = pluginCtx.dataDir || process.env.CARP2_PLUGIN_DATA || "";
  partsDir = path.join(dataDir, ".parts");
  tasksFile = path.join(dataDir, "tasks.json");
  await loadState();
  registerRoutes();
  stopping = false;
  started = true;
  ticker = setInterval(() => {
    if (tasks.some((task) => task.status === "downloading" || task.status === "importing")) scheduleSave();
  }, 2000);
  ctx.log("info", "离线下载已启动，共 " + tasks.length + " 个任务");
  schedulePump();
  return {
    async deactivate() {
      stopping = true;
      started = false;
      if (ticker) clearInterval(ticker);
      ticker = null;
      for (const controller of controllers.values()) controller.ac.abort();
      await saveNow();
      ctx.log("info", "离线下载已停止");
    },
  };
}

function registerRoutes() {
  ctx.http.get("/bootstrap", async (_pluginCtx, req) => {
    const quota = await safeQuota();
    return ok({
      csrfToken,
      tasks: tasksOf(req.user.id),
      quota,
      settings: { maxBytes: maxBytes(), allowPrivate: allowPrivate() },
      defaultDir: DEFAULT_DIR,
    });
  });

  ctx.http.get("/tasks", async (_pluginCtx, req) => {
    const quota = await safeQuota();
    return ok({ tasks: tasksOf(req.user.id), quota });
  });

  ctx.http.post("/tasks/add", async (_pluginCtx, req) => {
    const guard = checkWrite(req.headers);
    if (!guard.ok) return guard;
    return addTask(req.user, req.body);
  });

  ctx.http.post("/tasks/action", async (_pluginCtx, req) => {
    const guard = checkWrite(req.headers);
    if (!guard.ok) return guard;
    const result = await actionTask(req.user, req.body);
    if (result.ok) {
      const quota = await safeQuota();
      if (quota) result.quota = quota;
    }
    return result;
  });
}
