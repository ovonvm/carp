#!/usr/bin/env node
/**
 * 发布包 Linux 冒烟：setup/login/上传/列表/下载/插件预览/文件流。
 * 在发布包根目录用包内 runtime/linux/node 运行。
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = process.env.CARP2_BASE ?? "http://127.0.0.1:9012";
const user = process.env.CARP2_SMOKE_USER ?? "admin";
const pass = process.env.CARP2_SMOKE_PASSWORD;
if (!pass) throw new Error("请通过 CARP2_SMOKE_PASSWORD 指定测试密码（不要使用默认密码）");

async function api(path, options = {}) {
  const res = await fetch(base + path, options);
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!res.ok) throw new Error(`${path} ${res.status} ${text.slice(0, 200)}`);
  return { res, body };
}

const tmp = mkdtempSync(join(tmpdir(), "carp2-smoke-"));
const results = {};

try {
  const health = (await api("/api/health")).body.data;
  results.health = health.version;

  const meta = (await api("/api/meta")).body.data;
  let setup;
  if (meta.setupRequired) {
    setup = await api("/api/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: user, password: pass, confirmPassword: pass }),
    });
  } else {
    setup = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: user, password: pass }),
    });
  }
  const cookie = (setup.res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const me = (await api("/api/auth/me", { headers: { cookie } })).body.data;
  const csrf = me.csrfToken;
  results.login = me.user.username;

  const H = { cookie, "x-csrf-token": csrf, "content-type": "application/json" };
  await api("/api/fs/mkdir", { method: "POST", headers: H, body: JSON.stringify({ path: "", name: "smoke" }) }).catch(() => {});

  // 生成样本：文本 + 1x1 GIF，避免发布包依赖 ffmpeg。
  writeFileSync(join(tmp, "hello.txt"), "hello from linux release\n");
  writeFileSync(join(tmp, "pixel.gif"), Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"));

  async function upload(name) {
    const buf = readFileSync(join(tmp, name));
    const init = (await api("/api/upload/init", { method: "POST", headers: H, body: JSON.stringify({ path: "smoke", name, size: buf.length, overwrite: false }) })).body.data;
    for (let i = 0; i < init.chunks; i++) {
      const start = i * init.chunkSize;
      await fetch(`${base}/api/upload/chunk?uploadId=${init.data?.id ?? init.id}&index=${i}`, { method: "PUT", headers: { cookie, "x-csrf-token": csrf }, body: buf.subarray(start, start + init.chunkSize) });
    }
    await api("/api/upload/complete", { method: "POST", headers: H, body: JSON.stringify({ uploadId: init.id }) });
  }

  await upload("hello.txt");
  await upload("pixel.gif");

  const list = (await api("/api/fs/list?path=smoke", { headers: { cookie } })).body.data;
  results.files = list.entries.map((e) => e.name).sort();

  const ticket = (await api("/api/fs/ticket?path=smoke%2Fhello.txt", { headers: { cookie } })).body.data;
  const raw = await fetch(base + "/api/fs/raw?token=" + encodeURIComponent(ticket.token));
  results.download = `${raw.status} ${(await raw.text()).length}`;

  const opened = (await api("/api/files/open", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ path: "smoke/pixel.gif" }),
  })).body.data;
  results.viewer = `${opened.mode}:${opened.viewerId ?? ""}`;
  if (opened.mode !== "iframe") throw new Error(`插件预览未接管：${JSON.stringify(opened)}`);
  const sessionId = String(opened.url).split("/").pop();
  const session = (await api(`/api/preview/sessions/${sessionId}`, { headers: { cookie } })).body.data;
  results.session = session.viewerId;
  const stream = await fetch(`${base}/api/preview/sessions/${sessionId}/raw`, {
    headers: { cookie, range: "bytes=0-7" },
  });
  results.stream = `${stream.status} ${stream.headers.get("content-type")} ${(await stream.arrayBuffer()).byteLength}`;

  console.log(JSON.stringify(results, null, 2));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
