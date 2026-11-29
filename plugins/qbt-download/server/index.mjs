import dns from "node:dns/promises";
import net from "node:net";
import {
  addOwned,
  detectFileRoot,
  ensureDataDir,
  ownedByUser,
  publicConfig,
  readConfig,
  readOwned,
  removeOwned,
  mutateOwned,
  saveConfig,
  userDownloadDir,
} from "./config.mjs";
import { QbClient, QbError } from "./qb.mjs";
import { checkWrite, createCsrfToken } from "./csrf.mjs";

const TASK_LIMIT = 500;
const MAX_URLS = 20;
const MAX_TORRENT_FILES = 20;
const MAX_TORRENT_BYTES = 700 * 1024;
const MAX_TORRENT_TOTAL_BYTES = 700 * 1024;
const ERROR_STATES = new Set(["error", "missingFiles"]);

let csrfToken = createCsrfToken();
let config = null;
let client = null;
let timer = null;
let polling = false;
let activated = false;
let probeCooldownUntil = 0;
let refreshCooldownUntil = 0;
const lastAdoptAt = new Map();

const status = {
  configured: false,
  connected: false,
  version: "",
  mode: "modern",
  webapiVersion: "",
  lastError: "",
  checkedAt: 0,
};

const taskCache = new Map();

function ok(data = {}) {
  return { ok: true, ...data };
}

function fail(message, code = "error") {
  return { ok: false, code, error: String(message || "未知错误") };
}

function errorOf(err) {
  if (err instanceof QbError) return fail(err.message, err.code);
  return fail(err instanceof Error ? err.message : String(err));
}

function setStatus(patch) {
  Object.assign(status, patch, { checkedAt: Date.now() });
}

function requireAdmin(req) {
  return req?.user?.role === "admin";
}

function writeGuard(req) {
  return checkWrite(req?.headers, csrfToken);
}

function savePathFor(req) {
  return detectFileRoot(config).then((root) => userDownloadDir(root, req.user.rootPath));
}

function categoryOf(req) {
  return `carp2-u${req.user.id}`;
}

function maskConfig() {
  return publicConfig(config);
}

async function reload() {
  const next = await readConfig();
  const changed = !config || JSON.stringify(config) !== JSON.stringify(next);
  config = next;
  if (!changed && client) {
    status.configured = true;
    return;
  }
  client = config.webuiUrl && config.username && config.password ? new QbClient(config) : null;
  status.configured = Boolean(client);
  if (!client) {
    setStatus({ connected: false, version: "", mode: "modern", webapiVersion: "", lastError: "" });
  }
}

async function probe(force = false) {
  if (!client) return;
  if (!force && Date.now() < probeCooldownUntil) return;
  try {
    const info = await client.test();
    probeCooldownUntil = 0;
    refreshCooldownUntil = 0;
    setStatus({
      connected: true,
      version: info.version,
      mode: info.mode,
      webapiVersion: info.webapiVersion,
      lastError: "",
    });
  } catch (err) {
    probeCooldownUntil = Date.now() + 30_000;
    setStatus({ connected: false, lastError: err instanceof Error ? err.message : String(err) });
  }
}

function isComplete(torrent) {
  const progress = typeof torrent?.progress === "number" ? torrent.progress : 0;
  const left = typeof torrent?.amount_left === "number" ? torrent.amount_left : 0;
  const state = String(torrent?.state || "");
  return progress >= 1 && left === 0 && !ERROR_STATES.has(state);
}

async function cleanupOne(hash, record, torrent) {
  if (!client) return false;
  const now = Date.now();
  if (record.nextCleanupAt && Number(record.nextCleanupAt) > now) return false;
  const attempts = Number(record.cleanupAttempts || 0);
  if (attempts >= 3) return false;
  try {
    if (torrent) {
      await client.pause(hash);
      await client.remove(hash);
    } else {
      // 任务已不存在：直接清归属，幂等。
      await client.remove(hash).catch((err) => {
        if (!(err instanceof QbError) || err.status !== 404) throw err;
      });
    }
    await removeOwned(hash);
    taskCache.delete(hash);
    return true;
  } catch (err) {
    await mutateOwned((owned) => {
      if (!owned.torrents[hash]) return;
      owned.torrents[hash] = {
        ...owned.torrents[hash],
        cleanupAttempts: attempts + 1,
        nextCleanupAt: Date.now() + Math.min(300_000, 15_000 * 2 ** attempts),
      };
    });
    setStatus({ lastError: `清理任务失败：${err instanceof Error ? err.message : String(err)}` });
    return false;
  }
}

async function refresh({ cleanup = true } = {}) {
  if (!client) return;
  if (Date.now() < refreshCooldownUntil) return;
  try {
    await refreshInner({ cleanup });
  } catch (err) {
    refreshCooldownUntil = Date.now() + 30_000;
    setStatus({ connected: false, lastError: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

async function refreshInner({ cleanup = true } = {}) {
  const owned = await readOwned();
  const hashes = Object.keys(owned.torrents).slice(0, TASK_LIMIT);
  if (hashes.length === 0) {
    if (!status.connected || Date.now() - Number(status.checkedAt || 0) > 15_000) await probe();
    return;
  }
  const torrents = [];
  for (let i = 0; i < hashes.length; i += 100) {
    const batch = hashes.slice(i, i + 100);
    torrents.push(...(await client.listTorrents(batch)));
  }
  const byHash = new Map(torrents.map((item) => [String(item.hash), item]));
  const missing = [];
  for (const hash of hashes) {
    const record = owned.torrents[hash];
    const torrent = byHash.get(hash);
    if (!torrent) {
      missing.push(hash);
      taskCache.delete(hash);
      continue;
    }
    taskCache.set(hash, torrent);
    if (cleanup && config.autoCleanup && isComplete(torrent)) {
      await cleanupOne(hash, record, torrent);
    }
  }
  if (missing.length > 0) {
    await mutateOwned((latest) => {
      for (const hash of missing) delete latest.torrents[hash];
    });
  }
  refreshCooldownUntil = 0;
  setStatus({
    connected: true,
    lastError: "",
    version: client.version || status.version,
    mode: client.mode || status.mode,
    webapiVersion: client.webapiVersion || status.webapiVersion,
  });
}

async function pollTick() {
  if (polling || !activated) return;
  polling = true;
  try {
    await refresh({ cleanup: true });
  } catch (err) {
    setStatus({ connected: false, lastError: err instanceof Error ? err.message : String(err) });
  } finally {
    polling = false;
  }
}

function startPoller() {
  stopPoller();
  if (!client) return;
  const seconds = Math.min(60, Math.max(3, Number(config.pollSeconds) || 5));
  timer = setInterval(() => void pollTick(), seconds * 1000);
  void pollTick();
}

function stopPoller() {
  if (timer) clearInterval(timer);
  timer = null;
}

function tasksFor(req) {
  return readOwned().then((owned) => {
    return ownedByUser(owned, req.user.id)
      .map((record) => {
        const torrent = taskCache.get(record.hash);
        return {
          hash: record.hash,
          name: torrent?.name || record.name || record.hash,
          size: Number(torrent?.size ?? record.size ?? 0),
          progress: Number(torrent?.progress ?? 0),
          dlspeed: Number(torrent?.dlspeed ?? 0),
          amount_left: Number(torrent?.amount_left ?? 0),
          state: String(torrent?.state || "unknown"),
          added_on: Number(torrent?.added_on ?? record.createdAt ?? 0),
          category: record.category,
          savePath: record.savePath,
          cleanupAttempts: Number(record.cleanupAttempts || 0),
        };
      })
      .sort((a, b) => b.added_on - a.added_on)
      .slice(0, TASK_LIMIT);
  });
}

function isPrivateIPv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const value = parts.reduce((acc, part) => ((acc << 8) + part) >>> 0, 0) >>> 0;
  const ranges = [
    [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8],
    [0xa9fe0000, 16], [0xac100000, 12], [0xc0a80000, 16], [0xc6120000, 15],
    [0xe0000000, 4], [0xf0000000, 4],
  ];
  return ranges.some(([base, bits]) => {
    const mask = (0xffffffff << (32 - bits)) >>> 0;
    return ((value & mask) >>> 0) === ((base & mask) >>> 0);
  });
}

/** 把 IPv6 文本展开成 8 个 16 位分组；非法返回 null。 */
function ipv6Groups(ip) {
  let text = ip.toLowerCase();
  if (text.includes(".")) {
    const colon = text.lastIndexOf(":");
    const dotted = text.slice(colon + 1).split(".").map(Number);
    if (dotted.length !== 4 || dotted.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return null;
    }
    text =
      text.slice(0, colon + 1) +
      ((dotted[0] << 8) | dotted[1]).toString(16) +
      ":" +
      ((dotted[2] << 8) | dotted[3]).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let groups;
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    groups = [...head, ...new Array(fill).fill("0"), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const values = groups.map((part) => (/^[0-9a-f]{1,4}$/.test(part) ? Number.parseInt(part, 16) : NaN));
  return values.some((value) => Number.isNaN(value)) ? null : values;
}

/** 从任意 IPv4-mapped IPv6 写法提取 IPv4；不是 IPv4-mapped 返回 null。 */
function mappedIPv4(ip) {
  const groups = ipv6Groups(ip);
  if (!groups) return null;
  if (!groups.slice(0, 5).every((value) => value === 0) || groups[5] !== 0xffff) return null;
  return (groups[6] >> 8) + '.' + (groups[6] & 0xff) + '.' + (groups[7] >> 8) + '.' + (groups[7] & 0xff);
}

export function isPrivateAddress(address) {
  const value = String(address || "").replace(/^\[|\]$/g, "").split("%")[0];
  const family = net.isIP(value);
  if (family === 4) return isPrivateIPv4(value);
  if (family === 6) {
    const lower = value.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe8") ||
        lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb") ||
        lower.startsWith("ff")) return true;
    const mapped = mappedIPv4(lower);
    return mapped ? isPrivateIPv4(mapped) : false;
  }
  return true;
}

/**
 * qBittorrent 在服务端抓取种子 URL。这里有三个盲 SSRF 面：
 * 字面量内网 IP、localhost/.local 域名、以及解析到内网的域名。
 * 在提交给 qB 前先拒绝；qB 自身的重定向仍由 qB 网络策略兜底。
 */
async function assertPublicSeedUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("种子 URL 格式不正确");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("种子 URL 只支持 http(s)");
  if (url.username || url.password) throw new Error("种子 URL 不能包含账号密码");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) throw new Error("种子 URL 缺少主机名");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || host.endsWith(".home") || host.endsWith(".lan")) {
    throw new Error("默认不允许访问本机或内网地址");
  }
  if (net.isIP(host) && isPrivateAddress(host)) throw new Error("默认不允许访问内网地址");
  if (!net.isIP(host)) {
    let addresses;
    try {
      addresses = await dns.lookup(host, { all: true });
    } catch {
      throw new Error("种子 URL 域名无法解析");
    }
    if (addresses.some((entry) => isPrivateAddress(entry.address))) {
      throw new Error("种子 URL 域名解析到内网地址，已拒绝");
    }
  }
}

async function parseUrls(input, allowEmpty = false) {
  const raw = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[\n\r]+/) : [];
  const urls = raw.map((item) => String(item).trim()).filter(Boolean);
  if (urls.length === 0) {
    if (allowEmpty) return urls;
    throw new Error("请输入磁力链接或种子 URL");
  }
  if (urls.length > MAX_URLS) throw new Error(`一次最多添加 ${MAX_URLS} 个任务`);
  for (const url of urls) {
    if (/^magnet:\?/i.test(url)) {
      if (url.length > 8192) throw new Error("磁力链接过长");
      continue;
    }
    if (!/^https?:\/\//i.test(url)) throw new Error("只支持 magnet: 或 http(s) 种子 URL");
    await assertPublicSeedUrl(url);
  }
  return urls;
}

function parseTorrentFiles(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error(".torrent 文件格式不正确");
  if (input.length > MAX_TORRENT_FILES) throw new Error(`一次最多上传 ${MAX_TORRENT_FILES} 个 .torrent 文件`);
  let total = 0;
  const files = [];
  for (const item of input) {
    if (!item || typeof item !== "object") throw new Error(".torrent 文件格式不正确");
    const rawName = String(item.name || "").trim();
    if (!rawName) throw new Error(".torrent 文件缺少文件名");
    const encoded = String(item.data || "").trim();
    if (!encoded) throw new Error(`文件「${rawName}」内容为空`);
    if (!/^[A-Za-z0-9+/=\s]+$/.test(encoded)) throw new Error(`文件「${rawName}」编码无效`);
    const data = Buffer.from(encoded, "base64");
    if (data.length === 0) throw new Error(`文件「${rawName}」内容为空`);
    if (data.length > MAX_TORRENT_BYTES) throw new Error(`文件「${rawName}」超过 700 KiB 限制`);
    if (data[0] !== 0x64) throw new Error(`文件「${rawName}」不是有效的 .torrent 文件`);
    total += data.length;
    if (total > MAX_TORRENT_TOTAL_BYTES) throw new Error("上传的 .torrent 文件合计超过 700 KiB 限制");
    const safe = rawName.replace(/[^\w.\- ()]/g, "_").slice(0, 160) || "upload.torrent";
    files.push({ name: /\.torrent$/i.test(safe) ? safe : `${safe}.torrent`, data });
  }
  return files;
}

async function findNewTorrents(category, before) {
  const known = new Set(before.map((item) => String(item.hash)));
  for (let i = 0; i < 5; i += 1) {
    const list = await client.listByCategory(category);
    const fresh = list.filter((item) => !known.has(String(item.hash)));
    if (fresh.length > 0) return fresh;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return [];
}

async function adoptCategory(req) {
  if (!client) return false;
  const category = categoryOf(req);
  const last = lastAdoptAt.get(req.user.id) || 0;
  if (Date.now() - last < 5000) return false;
  lastAdoptAt.set(req.user.id, Date.now());
  const list = await client.listByCategory(category);
  if (list.length === 0) return false;
  const savePath = await savePathFor(req);
  let changed = false;
  await mutateOwned((owned) => {
    for (const torrent of list) {
      const hash = String(torrent.hash || "");
      if (!hash || owned.torrents[hash]) continue;
      owned.torrents[hash] = {
        user: req.user.id,
        username: req.user.username,
        name: String(torrent.name || hash),
        size: Number(torrent.size || 0),
        category,
        savePath,
        createdAt: Date.now(),
        cleanupAttempts: 0,
        nextCleanupAt: 0,
      };
      taskCache.set(hash, torrent);
      changed = true;
    }
  });
  return changed;
}

export function activate(ctx) {
  activated = true;
  csrfToken = createCsrfToken();
  void ensureDataDir();

  ctx.http.get("/bootstrap", async (_ctx, req) => {
    try {
      await reload();
      const savePath = client ? await savePathFor(req) : "";
      return ok({
        csrf: csrfToken,
        isAdmin: requireAdmin(req),
        user: { username: req.user.username, role: req.user.role },
        savePath,
        status,
      });
    } catch (err) {
      return errorOf(err);
    }
  });

  ctx.http.get("/settings", async (_ctx, req) => {
    await reload();
    return ok({
      csrf: csrfToken,
      isAdmin: requireAdmin(req),
      config: requireAdmin(req) ? maskConfig() : null,
      status,
    });
  });

  ctx.http.put("/settings", async (_ctx, req) => {
    const guard = writeGuard(req);
    if (!guard.ok) return fail(guard.message, "csrf");
    if (!requireAdmin(req)) return fail("仅管理员可以修改连接设置", "forbidden");
    try {
      const input = req.body && typeof req.body === "object" ? req.body : {};
      const current = await readConfig();
      const next = { ...current, ...input };
      next.password = !input.password || input.password === "******" ? current.password : input.password;
      if (next.webuiUrl) {
        const parsed = new URL(next.webuiUrl);
        if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("WebUI 地址必须是 http/https");
      }
      await saveConfig(next);
      await reload();
      if (client) {
        await probe(true);
        startPoller();
      } else {
        stopPoller();
        setStatus({ connected: false });
      }
      return ok({ config: maskConfig(), status });
    } catch (err) {
      return errorOf(err);
    }
  });

  ctx.http.post("/test", async (_ctx, req) => {
    const guard = writeGuard(req);
    if (!guard.ok) return fail(guard.message, "csrf");
    if (!requireAdmin(req)) return fail("仅管理员可以测试连接", "forbidden");
    try {
      const current = await readConfig();
      const input = req.body && typeof req.body === "object" ? req.body : {};
      const testConfig = { ...current, ...input };
      testConfig.password = !input.password || input.password === "******" ? current.password : input.password;
      const temp = new QbClient(testConfig);
      const info = await temp.test();
      return ok({ result: info });
    } catch (err) {
      return errorOf(err);
    }
  });

  ctx.http.get("/tasks", async (_ctx, req) => {
    try {
      await readOwned(); // 确保数据目录存在
      if (client) {
        await refresh({ cleanup: false });
        await adoptCategory(req).catch(() => {});
      }
      return ok({
        csrf: csrfToken,
        isAdmin: requireAdmin(req),
        status,
        savePath: client ? await savePathFor(req) : "",
        tasks: await tasksFor(req),
      });
    } catch (err) {
      return errorOf(err);
    }
  });

  ctx.http.post("/tasks/add", async (handlerCtx, req) => {
    const guard = writeGuard(req);
    if (!guard.ok) return fail(guard.message, "csrf");
    if (!client) return fail("请先在设置中填写 qBittorrent 连接信息", "config");
    try {
      const urls = await parseUrls(req.body?.urls, true);
      const files = parseTorrentFiles(req.body?.files);
      if (urls.length + files.length === 0) throw new Error("请输入磁力链接、种子 URL 或选择 .torrent 文件");
      if (urls.length + files.length > MAX_URLS) throw new Error(`一次最多添加 ${MAX_URLS} 个任务`);
      const savePath = await savePathFor(req);
      // 用户文件必须走宿主能力层（插件子进程只能写自己的数据目录）。
      await handlerCtx.fs.mkdir(savePath);
      const category = categoryOf(req);
      const before = await client.listByCategory(category);
      await client.add({ urls, files, savePath, category, stopped: false });
      const fresh = await findNewTorrents(category, before);
      if (fresh.length === 0) {
        return ok({ added: 0, pending: true, tasks: await tasksFor(req) });
      }
      for (const torrent of fresh) {
        const hash = String(torrent.hash);
        await addOwned(hash, {
          user: req.user.id,
          username: req.user.username,
          name: String(torrent.name || hash),
          size: Number(torrent.size || 0),
          category,
          savePath,
          createdAt: Date.now(),
          cleanupAttempts: 0,
          nextCleanupAt: 0,
        });
        taskCache.set(hash, torrent);
      }
      return ok({ added: fresh.length, tasks: await tasksFor(req) });
    } catch (err) {
      return errorOf(err);
    }
  });

  ctx.http.post("/tasks/action", async (_ctx, req) => {
    const guard = writeGuard(req);
    if (!guard.ok) return fail(guard.message, "csrf");
    if (!client) return fail("请先在设置中填写 qBittorrent 连接信息", "config");
    const hash = String(req.body?.hash || "");
    const action = String(req.body?.action || "");
    if (!hash) return fail("缺少任务哈希", "bad_request");
    if (!["stop", "start", "delete"].includes(action)) return fail("不支持的操作", "bad_request");
    try {
      const owned = await readOwned();
      const record = owned.torrents[hash];
      if (!record || record.user !== req.user.id) return fail("任务不存在或不属于当前用户", "forbidden");
      let deletedFiles = false;
      if (action === "stop") await client.pause(hash);
      else if (action === "start") await client.resume(hash);
      else {
        let torrent = taskCache.get(hash);
        if (!torrent) {
          try {
            torrent = (await client.listTorrents([hash]))[0];
          } catch {
            torrent = undefined;
          }
        }
        deletedFiles = torrent ? !isComplete(torrent) : false;
        await client.remove(hash, deletedFiles);
        await removeOwned(hash);
        taskCache.delete(hash);
      }
      if (action !== "delete") await refresh({ cleanup: false });
      return ok({ tasks: await tasksFor(req), status, deletedFiles });
    } catch (err) {
      return errorOf(err);
    }
  });


  void reload()
    .then(() => {
      if (client) {
        startPoller();
        void probe();
      }
      ctx.log("info", `qbt-download 已激活（${client ? "已配置" : "未配置"}）`);
    })
    .catch((err) => ctx.log("warn", `qbt-download 初始化失败：${err instanceof Error ? err.message : String(err)}`));

  return {
    deactivate() {
      activated = false;
      stopPoller();
      client = null;
      taskCache.clear();
      ctx.log("info", "qbt-download 已卸载");
    },
  };
}
