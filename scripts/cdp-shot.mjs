/**
 * 通用 CDP 截图：启动一次无头 Edge，注入登录 Cookie，打开指定路径并截图。
 * 用法：node scripts/cdp-shot.mjs <baseUrl> <sessionCookie> <path> <shotDir> [fileName]
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const BASE = process.argv[2] ?? "http://127.0.0.1:9012";
const COOKIE = process.argv[3] ?? "";
const TARGET = process.argv[4] ?? "/";
const SHOT_DIR = process.argv[5] ?? "_shots";
const FILE_NAME = process.argv[6] ?? "shot-1440.png";
const WIDTH = Number(process.env.SHOT_WIDTH ?? 1440) || 1440;
const PORT = 9335;
const EDGE =
  process.env.EDGE_PATH ?? "C:\\\\Program Files (x86)\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe";
const PROFILE = path.resolve(".carp2-dev/edge-profile-shot");

if (!COOKIE) {
  console.error("用法：node scripts/cdp-shot.mjs <baseUrl> <sessionCookie> <path> <shotDir> [fileName]");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeoutMs, label) {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时：${label}`);
    await sleep(120);
  }
}

await mkdir(SHOT_DIR, { recursive: true });
await rm(PROFILE, { recursive: true, force: true });

const edge = spawn(
  EDGE,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--hide-scrollbars",
    `--window-size=${WIDTH},900`,
    "about:blank",
  ],
  { stdio: "ignore" },
);

let ws;
try {
  const version = await waitFor(
    async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
        return res.ok ? res.json() : null;
      } catch {
        return null;
      }
    },
    15000,
    "Edge 调试端口",
  );
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = targets.find((item) => item.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message}（${msg.error.code}）`));
      else resolve(msg.result);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCookie", {
    name: "carp2_sid",
    value: COOKIE,
    domain: "127.0.0.1",
    path: "/",
    httpOnly: true,
  });

  await send("Page.navigate", { url: `${BASE}${TARGET}` });
  await waitFor(
    async () => {
      const result = await send("Runtime.evaluate", {
        expression: "document.readyState",
        returnByValue: true,
      });
      return result.result?.value === "complete";
    },
    15000,
    "页面加载",
  );

  const lang = process.env.SHOT_LANG;
  const mode = process.env.SHOT_MODE;
  const accent = process.env.SHOT_ACCENT;
  const skin = process.env.SHOT_SKIN;
  if (lang || mode || accent || skin) {
    const setup = [
      lang ? `localStorage.setItem("carp2.lang", ${JSON.stringify(lang)});` : "",
      mode ? `localStorage.setItem("carp2.mode", ${JSON.stringify(mode)});` : "",
      accent ? `localStorage.setItem("carp2.accent", ${JSON.stringify(accent)});` : "",
      skin ? `localStorage.setItem("carp2.skin", ${JSON.stringify(skin)});` : "",
    ].join("");
    await send("Runtime.evaluate", { expression: setup, returnByValue: true });
    await send("Page.reload", { ignoreCache: false });
    await waitFor(
      async () => {
        const result = await send("Runtime.evaluate", {
          expression: "document.readyState",
          returnByValue: true,
        });
        return result.result?.value === "complete";
      },
      15000,
      "页面重新加载",
    );
  }

  const script = process.env.SHOT_EVAL;
  if (script) {
    const evalResult = await send("Runtime.evaluate", {
      expression: script,
      returnByValue: true,
      awaitPromise: true,
    });
    const value = evalResult.result?.value;
    if (value !== undefined && value !== null) console.log(`SHOT_EVAL → ${JSON.stringify(value)}`);
  }
  await sleep(script ? 800 : 600);

  const result = await send("Page.captureScreenshot", { format: "png" });
  const file = path.join(SHOT_DIR, FILE_NAME);
  await writeFile(file, Buffer.from(result.data, "base64"));
  console.log(`截图：${file}（${version.Browser}）`);
} finally {
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  edge.kill();
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" });
  }
  await sleep(300);
  await rm(PROFILE, { recursive: true, force: true }).catch(() => undefined);
}
