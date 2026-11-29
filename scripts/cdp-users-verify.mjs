/**
 * CDP 验证脚本（试点）：启动一次无头 Edge，注入登录 Cookie，走完「删除用户」交互，
 * 截图并存到指定目录。相比每次 --screenshot 冷启动，这里浏览器只启动一次。
 *
 * 用法：node scripts/cdp-users-verify.mjs <baseUrl> <sessionCookie> <shotDir> <username>
 * 退出码 0 = 流程成功（对话框打开 → 输入确认 → 行消失）。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const BASE = process.argv[2] ?? "http://127.0.0.1:9012";
const COOKIE = process.argv[3] ?? "";
const SHOT_DIR = process.argv[4] ?? "_shots";
const USERNAME = process.argv[5] ?? "";
const PORT = 9333;
const EDGE =
  process.env.EDGE_PATH ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = path.resolve(".carp2-dev/edge-profile");

if (!COOKIE || !USERNAME) {
  console.error("用法：node scripts/cdp-users-verify.mjs <baseUrl> <sessionCookie> <shotDir> <username>");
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

  await send("Page.navigate", { url: `${BASE}/admin/users` });
  await waitFor(
    async () => (await evaluate("document.readyState")) === "complete",
    15000,
    "页面加载",
  );
  const rowExists = async () =>
    evaluate(
      `[...document.querySelectorAll("tbody tr")].some((tr) => tr.textContent.includes(${JSON.stringify(USERNAME)}))`,
    );
  await waitFor(rowExists, 15000, "用户列表出现目标账号");
  await shot("users-1440.png");

  const opened = await evaluate(`(() => {
    const row = [...document.querySelectorAll("tbody tr")].find((tr) => tr.textContent.includes(${JSON.stringify(USERNAME)}));
    const button = row?.querySelector("button.link-btn.danger");
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!opened) throw new Error("没有找到目标行的删除按钮");
  await waitFor(
    async () => Boolean(await evaluate("document.querySelector('.dialog') !== null")),
    5000,
    "删除确认框",
  );

  await evaluate(`(() => {
    const input = document.querySelector(".dialog input");
    input.value = ${JSON.stringify(USERNAME)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await shot("confirm-dialog-1440.png");

  await evaluate(`document.querySelector(".dialog .dialog-actions button.danger").click()`);
  await waitFor(async () => !(await rowExists()), 10000, "目标行从列表消失");
  await waitFor(
    async () => Boolean(await evaluate("document.querySelector('.dialog') === null")),
    5000,
    "对话框关闭",
  );
  await shot("users-after-1440.png");

  console.log(`CDP 验证通过：${USERNAME} 已在界面上删除（浏览器 ${version.Browser}）`);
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
