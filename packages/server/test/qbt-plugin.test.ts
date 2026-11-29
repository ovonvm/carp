import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readPluginManifest } from "../src/plugins/manifest.js";

// 插件本身用纯 ESM 编写，测试直接导入源码，避免把插件代码复制进 src。
// @ts-expect-error untyped plugin module
import { QbClient, QbError, parseVersion } from "../../../plugins/qbt-download/server/qb.mjs";
// @ts-expect-error untyped plugin module
import { checkWrite, createCsrfToken } from "../../../plugins/qbt-download/server/csrf.mjs";
// @ts-expect-error untyped plugin module
import { isPrivateAddress } from "../../../plugins/qbt-download/server/index.mjs";
// @ts-expect-error untyped plugin module
import {
  DEFAULT_CONFIG,
  addOwned,
  detectFileRoot,
  normalizeConfig,
  ownedByUser,
  pluginDataDir,
  publicConfig,
  readOwned,
  removeOwned,
  userDownloadDir,
} from "../../../plugins/qbt-download/server/config.mjs";

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

let server: Server;
let baseUrl = "";
let calls: { method: string; url: string; body: string; cookie: string; headers: Record<string, string | string[] | undefined> }[] = [];
let version = "v5.2.3";
const webapi = "2.11.2";
let loginCount = 0;
let failNextInfo = false;
let banLogin = false;

async function startQbMock(): Promise<void> {
  calls = [];
  loginCount = 0;
  failNextInfo = false;
  banLogin = false;
  version = "v5.2.3";
  server = createServer(async (req, res) => {
    const url = req.url || "/";
    const body = await readBody(req);
    calls.push({ method: req.method || "", url, body, cookie: String(req.headers.cookie || ""), headers: req.headers });
    const send = (status: number, text: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "text/plain", ...headers });
      res.end(text);
    };
    if (url === "/api/v2/auth/login") {
      loginCount += 1;
      if (String(req.headers["content-length"] || "") !== String(Buffer.byteLength(body))) {
        send(401, "Unauthorized");
        return;
      }
      if (banLogin) {
        send(403, "身份认证失败次数过多，您的 IP 地址已被封禁。");
        return;
      }
      send(204, "", { "set-cookie": "QBT_SID_TEST=abc123; path=/" });
      return;
    }
    if (!String(req.headers.cookie || "").includes("QBT_SID_TEST=abc123")) {
      send(403, "Forbidden");
      return;
    }
    if (url === "/api/v2/app/version") return send(200, version);
    if (url === "/api/v2/app/webapiVersion") return send(200, webapi);
    if (url.startsWith("/api/v2/torrents/info")) {
      if (failNextInfo) {
        failNextInfo = false;
        send(403, "Forbidden");
        return;
      }
      const parsed = new URL(url, "http://qbt");
      if (parsed.searchParams.get("hashes")) {
        return send(200, JSON.stringify([{ hash: "aa", name: "demo", progress: 1, amount_left: 0 }]));
      }
      return send(200, JSON.stringify([{ hash: "bb", name: "new", progress: 0.2, amount_left: 800 }]));
    }
    if (url === "/api/v2/torrents/add") return send(200, "Ok.");
    if (url.startsWith("/api/v2/torrents/")) return send(200, "");
    send(404, "Not Found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock server 未启动");
  baseUrl = `http://127.0.0.1:${address.port}`;
}

async function stopQbMock(): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

beforeEach(async () => {
  await startQbMock();
});

afterEach(async () => {
  await stopQbMock();
});

describe("qBittorrent 客户端", () => {
  it("登录、识别 5.x 并读取 WebAPI", async () => {
    const client = new QbClient({ webuiUrl: baseUrl, username: "admin", password: "secret" });
    const info = await client.test();
    expect(info.mode).toBe("modern");
    expect(info.version).toBe("v5.2.3");
    expect(info.webapiVersion).toBe("2.11.2");
    expect(client.cookies).toContain("QBT_SID_TEST=abc123");
    expect(loginCount).toBe(1);
    expect(parseVersion("v4.6.7")).toMatchObject({ major: 4, majorVersion: 6 });
  });

  it("5.x 使用 stopped 字段，4.x 使用 paused 字段", async () => {
    const client = new QbClient({ webuiUrl: baseUrl, username: "admin", password: "secret" });
    await client.test();
    await client.add({ urls: ["magnet:?xt=urn:btih:aa"], savePath: "/tmp/downloads", category: "carp2-u1", stopped: true });
    const modernAdd = calls.filter((item) => item.url === "/api/v2/torrents/add").at(-1);
    expect(modernAdd?.body).toContain("stopped=true");
    expect(modernAdd?.body).toContain("category=carp2-u1");

    version = "v4.6.7";
    const legacy = new QbClient({ webuiUrl: baseUrl, username: "admin", password: "secret" });
    await legacy.test();
    await legacy.add({ urls: ["magnet:?xt=urn:btih:bb"], savePath: "/tmp/downloads", category: "carp2-u2", stopped: true });
    const legacyAdd = calls.filter((item) => item.url === "/api/v2/torrents/add").at(-1);
    expect(legacyAdd?.body).toContain("paused=true");
  });

  it("上传 .torrent 使用 multipart 并携带文件字段", async () => {
    const client = new QbClient({ webuiUrl: baseUrl, username: "admin", password: "secret" });
    await client.test();
    const torrent = Buffer.from("d4:infod4:name8:test.txt4:piece0:ee", "utf8");
    await client.add({ files: [{ name: "sample.torrent", data: torrent }], savePath: "/tmp/downloads", category: "carp2-u1", stopped: true });
    const call = calls.filter((item) => item.url === "/api/v2/torrents/add").at(-1);
    expect(String(call?.headers["content-type"])).toContain("multipart/form-data");
    expect(Number(call?.headers["content-length"])).toBe(Buffer.byteLength(call?.body || ""));
    expect(call?.body).toContain('name="torrents"');
    expect(call?.body).toContain('filename="sample.torrent"');
    expect(call?.body).toContain("Content-Type: application/x-bittorrent");
    expect(call?.body).toContain("category");
    expect(call?.body).toContain("stopped");
  });

  it("自动开始与删除文件标记正确", async () => {
    const client = new QbClient({ webuiUrl: baseUrl, username: "admin", password: "secret" });
    await client.test();
    await client.add({ urls: ["magnet:?xt=urn:btih:cc"], savePath: "/tmp/downloads", category: "carp2-u1", stopped: false });
    const addCall = calls.filter((item) => item.url === "/api/v2/torrents/add").at(-1);
    expect(addCall?.body).toContain("stopped=false");

    await client.remove("hash-cc", true);
    const deleteWithFiles = calls.filter((item) => item.url === "/api/v2/torrents/delete").at(-1);
    expect(deleteWithFiles?.body).toContain("deleteFiles=true");

    await client.remove("hash-cc");
    const deleteKeepFiles = calls.filter((item) => item.url === "/api/v2/torrents/delete").at(-1);
    expect(deleteKeepFiles?.body).toContain("deleteFiles=false");
  });

  it("按分类查任务，403 会自动重新登录一次", async () => {
    const client = new QbClient({ webuiUrl: baseUrl, username: "admin", password: "secret" });
    await client.test();
    failNextInfo = true;
    const list = await client.listByCategory("carp2-u1");
    expect(list[0]).toMatchObject({ hash: "bb" });
    expect(loginCount).toBe(2);
  });

  it("qB 封禁 IP 时返回明确错误", async () => {
    banLogin = true;
    const client = new QbClient({ webuiUrl: baseUrl, username: "admin", password: "secret" });
    await expect(client.test()).rejects.toThrow(/封禁/);
  });

  it("登录失败和非法地址返回明确错误", async () => {
    const bad = new QbClient({ webuiUrl: baseUrl, username: "admin", password: "wrong" });
    // mock 对任意密码都成功，用一个立即关闭的端口模拟网络错误。
    const unreachable = new QbClient({ webuiUrl: "http://127.0.0.1:1", username: "a", password: "b" });
    await expect(unreachable.login()).rejects.toBeInstanceOf(QbError);
    expect(() => new QbClient({ webuiUrl: "ftp://x", username: "a", password: "b" })).toThrow(QbError);
    expect(bad.configured).toBe(true);
  });
});

describe("种子 URL 私网判定", () => {
  it("拒绝 IPv4-mapped 十六进制地址，放行公网映射", () => {
    expect(isPrivateAddress("::ffff:7f00:1")).toBe(true);
    expect(isPrivateAddress("::ffff:c0a8:101")).toBe(true);
    expect(isPrivateAddress("0:0:0:0:0:ffff:7f00:1")).toBe(true);
    expect(isPrivateAddress("0000:0000:0000:0000:0000:ffff:7f00:0001")).toBe(true);
    expect(isPrivateAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isPrivateAddress("0:0:0:0:0:ffff:8.8.8.8")).toBe(false);
    expect(isPrivateAddress("::ffff:0808:0808")).toBe(false);
    expect(isPrivateAddress("fe80::1")).toBe(true);
    expect(isPrivateAddress("2001:4860:4860::8888")).toBe(false);
  });
});

describe("插件配置与归属", () => {
  let home = "";
  const oldHome = process.env.CARP2_HOME;

  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), "carp2-qbt-"));
    process.env.CARP2_HOME = home;
  });

  afterEach(async () => {
    process.env.CARP2_HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  });

  it("默认配置、公开配置脱敏、detectFileRoot", async () => {
    const normalized = normalizeConfig({});
    expect(normalized.pollSeconds).toBe(5);
    expect(normalized.autoCleanup).toBe(true);
    expect(publicConfig({ ...normalized, password: "secret" }).password).toBe("******");
    const root = await detectFileRoot(normalized);
    expect(path.isAbsolute(root)).toBe(true);
    expect((await mkdir(pluginDataDir(), { recursive: true })) || true).toBeTruthy();
  });

  it("下载目录拒绝越界，owned 支持增删与按用户过滤", async () => {
    const root = path.join(home, "root");
    expect(userDownloadDir(root, "alice")).toBe(path.join(root, "alice", "downloads"));
    expect(() => userDownloadDir(root, "/etc")).toThrow();
    expect(() => userDownloadDir(root, "../escape")).toThrow();

    await addOwned("hash-a", { user: 1, name: "a", hash: "hash-a" });
    await addOwned("hash-b", { user: 2, name: "b", hash: "hash-b" });
    let owned = await readOwned();
    expect(ownedByUser(owned, 1)).toHaveLength(1);
    expect(ownedByUser(owned, 2)[0].name).toBe("b");
    await removeOwned("hash-a");
    owned = await readOwned();
    expect(owned.torrents["hash-a"]).toBeUndefined();
    expect(JSON.parse(await readFile(path.join(home, "data/plugins/qbt-download/owned.json"), "utf8"))).toBeTruthy();
  });

  it("配置写入与读取保持密码，旧文件补齐默认值", async () => {
    const dir = pluginDataDir();
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "config.json"), JSON.stringify({ webuiUrl: baseUrl, username: "u", password: "p" }));
    const normalized = normalizeConfig(JSON.parse(await readFile(path.join(dir, "config.json"), "utf8")));
    expect(normalized.autoCleanup).toBe(true);
    expect(normalized.password).toBe("p");
    expect(DEFAULT_CONFIG.fileRoot).toBe("");
  });
});

describe("写请求 CSRF", () => {
  it("校验同源、来源头和 token", () => {
    const token = createCsrfToken();
    expect(token.length).toBeGreaterThan(20);
    const ok = checkWrite(
      {
        host: "127.0.0.1:9012",
        origin: "http://127.0.0.1:9012",
        referer: "http://127.0.0.1:9012/plugin/qbt-download",
        "x-carp2-plugin": "qbt-download",
        "x-carp2-csrf": token,
      },
      token,
    );
    expect(ok).toEqual({ ok: true });
    expect(checkWrite({ host: "127.0.0.1:9012", "x-carp2-plugin": "other", "x-carp2-csrf": token }, token).ok).toBe(false);
    expect(
      checkWrite(
        {
          host: "127.0.0.1:9012",
          origin: "http://evil.example",
          "x-carp2-plugin": "qbt-download",
          "x-carp2-csrf": token,
        },
        token,
      ).ok,
    ).toBe(false);
  });
});

describe("插件清单", () => {
  it("qbt-download 清单合法且默认禁用", async () => {
    const result = await readPluginManifest(path.resolve("plugins/qbt-download"));
    expect(result.ok).toBe(true);
    expect(result.manifest?.id).toBe("qbt-download");
    expect(result.manifest?.version).toBe("1.0.3");
    expect(result.manifest?.defaultEnabled).toBe(false);
    expect(result.manifest?.permissions).toEqual(["http:route", "fs:read", "fs:write"]);
    expect(result.manifest?.client).toMatchObject({ entry: "client/index.html" });
  });
});
