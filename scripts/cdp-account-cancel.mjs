/**
 * CDP 验证脚本：启动一次无头 Edge，从登录页真实登录，再走完「自助注销账号」流程。
 * 用法：node scripts/cdp-account-cancel.mjs <baseUrl> <username> <password> <shotDir>
 * 退出码 0 = 登录成功 → 打开账户页 → 填写密码与用户名 → 注销 → 回登录页。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const BASE = process.argv[2] ?? "http://127.0.0.1:9012";
const USERNAME = process.argv[3] ?? "";
const PASSWORD = process.argv[4] ?? "";
const SHOT_DIR = process.argv[5] ?? "_shots";
const PORT = 9334;
const EDGE =
  process.env.EDGE_PATH ?? "C:\\\\Program Files (x86)\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe";
const PROFILE = path.resolve(".carp2-dev/edge-profile-cancel");

if (!USERNAME || !PASSWORD) {
  console.error("用法：node scripts/cdp-account-cancel.mjs <baseUrl> <username> <password> <shotDir>");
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
    "--window-size=1440,900",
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

  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "页面脚本异常");
    return result.result?.value;
  };

  const shot = async (name) => {
    await sleep(250);
    const result = await send("Page.captureScreenshot", { format: "png" });
    const file = path.join(SHOT_DIR, name);
    await writeFile(file, Buffer.from(result.data, "base64"));
    console.log(`截图：${file}`);
    return file;
  };

  const setInput = (selector, value) =>
    evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);

  const pathname = () => evaluate("location.pathname");

  await send("Page.enable");
  await send("Runtime.enable");

  await send("Page.navigate", { url: `${BASE}/login` });
  await waitFor(async () => (await evaluate("document.readyState")) === "complete", 15000, "登录页加载");
  await waitFor(async () => Boolean(await setInput('input[name="username"]', USERNAME)), 10000, "用户名输入框");
  await setInput('input[name="password"]', PASSWORD);
  await evaluate("document.querySelector('form')?.requestSubmit()");
  await waitFor(async () => (await pathname()) === "/files", 15000, "登录后进入文件页");

  await send("Page.navigate", { url: `${BASE}/account` });
  await waitFor(
    async () => Boolean(await evaluate("document.querySelector('.danger-zone') !== null")),
    15000,
    "账户页加载",
  );
  await shot("account-1440.png");

  await setInput('.danger-zone input[type="password"]', PASSWORD);
  await setInput('.danger-zone input[name="confirm-username"]', USERNAME);
  await waitFor(
    async () =>
      Boolean(await evaluate("!document.querySelector('.danger-zone button.danger')?.disabled")),
    5000,
    "注销按钮可用",
  );
  await shot("account-filled-1440.png");

  await evaluate("document.querySelector('.danger-zone button.danger')?.click()");
  await waitFor(async () => (await pathname()) === "/login", 15000, "注销后回到登录页");
  await shot("account-cancelled-1440.png");

  console.log(`CDP 验证通过：${USERNAME} 已自助注销并回到登录页（浏览器 ${version.Browser}）`);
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
