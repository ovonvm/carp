/** 插件子进程运行时源码（写到 data/plugins/.runtime/ 后由 node --permission 启动）。 */
export const RUNTIME_SOURCE = String.raw`/**
 * carp2 插件子进程运行时。宿主把它写到 data/plugins/.runtime/ 下，
 * 用 node --permission 启动：只能读插件目录和运行时目录，只能写插件自己的数据目录。
 * 用户文件的读写必须通过 RPC 交给宿主的能力层。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { pathToFileURL } from "node:url";

const boot = JSON.parse(process.env.CARP2_PLUGIN_BOOT || "{}");
const als = new AsyncLocalStorage();
const hooks = new Map();
const routes = new Map();
const caps = new Map();
let api = null;
let capSeq = 0;

function send(msg) {
  if (process.connected) {
    try {
      process.send(msg);
    } catch {
      /* 父进程已关闭通道 */
    }
  }
}

function log(level, message) {
  send({ kind: "log", level, message: String(message === undefined || message === null ? "" : message) });
}

function capTimeoutError(name) {
  const err = new Error("插件能力调用超时：" + name);
  err.code = "plugin_cap_timeout";
  return err;
}

function callCap(name, args, scopeToken, timeoutMs) {
  const scope = als.getStore();
  if (!scope && !scopeToken) {
    const err = new Error("插件当前没有用户上下文，不能访问用户文件");
    err.code = "plugin_no_scope";
    return Promise.reject(err);
  }
  const capId = ++capSeq;
  const waitMs = typeof timeoutMs === "number" ? timeoutMs : 5000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      caps.delete(capId);
      reject(capTimeoutError(name));
    }, waitMs);
    caps.set(capId, { resolve, reject, timer });
    send({ kind: "cap", capId, scope, scopeToken, name, args: args || {} });
  });
}

const ctx = {
  pluginId: boot.pluginId,
  sdkVersion: boot.sdkVersion,
  settings: boot.settings || {},
  dataDir: boot.dataDir,
  log,
  hooks: {
    on(name, handler) {
      if (typeof handler === "function") hooks.set(String(name), handler);
    },
    off(name) {
      hooks.delete(String(name));
    },
  },
  http: {
    get(routePath, handler) { routes.set("GET " + routePath, handler); },
    post(routePath, handler) { routes.set("POST " + routePath, handler); },
    put(routePath, handler) { routes.set("PUT " + routePath, handler); },
    delete(routePath, handler) { routes.set("DELETE " + routePath, handler); },
  },
  fs: {
    list(p, options) { return callCap("list", { path: p, options: options || {} }); },
    stat(p) { return callCap("stat", { path: p }); },
    readText(p, maxBytes) { return callCap("readText", { path: p, maxBytes: maxBytes }); },
    writeText(p, text) { return callCap("writeText", { path: p, text: text }); },
    mkdir(p, token) { return callCap("mkdir", { path: p }, token); },
    rename(from, to) { return callCap("rename", { from: from, to: to }); },
    remove(p) { return callCap("remove", { path: p }); },
    quota(token) { return callCap("quota", {}, token); },
    importFile(source, to, token) {
      return callCap("importFile", { source: source, to: to }, token, 30 * 60 * 1000);
    },
    retain(ttlMs) { return callCap("scope.retain", { ttlMs: ttlMs }); },
    release(token) { return callCap("scope.release", { token: token }, token); },
  },
};

async function handle(method, params, scope) {
  if (method === "activate") {
    const mod = await import(pathToFileURL(boot.entry).href);
    const activate = mod.activate || mod.default;
    if (typeof activate !== "function") throw new Error("插件没有导出 activate 函数");
    api = await activate(ctx);
    return { loaded: true };
  }
  if (method === "deactivate") {
    if (api && typeof api.deactivate === "function") await api.deactivate();
    if (typeof api === "function") await api();
    return { loaded: false };
  }
  if (method.startsWith("hook:")) {
    const name = method.slice(5);
    const handler = hooks.get(name);
    if (!handler) return { handled: false };
    await handler(params);
    return { handled: true };
  }
  if (method.startsWith("http:")) {
    const parts = method.split(":");
    const verb = parts[1];
    const routePath = parts.slice(2).join(":");
    const handler = routes.get(verb + " " + routePath);
    if (!handler) return { handled: false };
    const result = await als.run(scope || null, () => handler(ctx, params));
    return { handled: true, result };
  }
  throw new Error("未知方法：" + method);
}

process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.kind === "cap-result") {
    const entry = caps.get(msg.capId);
    if (!entry) return;
    caps.delete(msg.capId);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      const err = new Error((msg.error && msg.error.message) || "插件能力调用失败");
      err.code = (msg.error && msg.error.code) || "plugin_cap_error";
      entry.reject(err);
    }
    return;
  }
  if (msg.kind !== "rpc") return;
  try {
    const result = await handle(msg.method, msg.params, msg.scope);
    send({ id: msg.id, ok: true, result });
  } catch (err) {
    send({
      id: msg.id,
      ok: false,
      error: { message: err && err.message ? err.message : String(err), code: err && err.code ? err.code : "plugin_error" },
    });
  }
});

process.on("unhandledRejection", (reason) => {
  log("error", "未处理的 Promise 拒绝：" + (reason && reason.message ? reason.message : String(reason)));
});

process.on("disconnect", () => {
  process.exit(0);
});
`;
