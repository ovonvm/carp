import http from "node:http";
import https from "node:https";

export class QbError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "QbError";
    this.code = code;
    this.status = status;
  }
}

const MAX_BODY = 2 * 1024 * 1024;

function baseParts(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new QbError("config", "WebUI 地址不合法");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new QbError("config", "WebUI 地址必须是 http/https");
  }
  return {
    origin: `${url.protocol}//${url.host}`,
    base: `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`,
    secure: url.protocol === "https:",
  };
}

function readBody(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        res.destroy();
        reject(new QbError("parse", "qB 响应过大"));
        return;
      }
      chunks.push(chunk);
    });
    res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    res.on("error", reject);
  });
}

/** 最小 HTTP 客户端：兼容自签名 TLS，不引入第三方依赖。 */
async function rawRequest(base, options) {
  const { method, path, body, headers, timeoutMs, insecureTls, secure } = options;
  const url = new URL(`${base}${path}`);
  const mod = secure ? https : http;
  const requestHeaders = { ...headers };
  if (body !== undefined && body !== null && requestHeaders["content-length"] === undefined) {
    requestHeaders["content-length"] = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(String(body));
  }
  const agent = secure && insecureTls ? new https.Agent({ rejectUnauthorized: false }) : undefined;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      {
        method,
        agent,
        headers: { "user-agent": "carp2-qbt-download/1.0", ...requestHeaders },
      },
      async (res) => {
        try {
          const text = await readBody(res);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
          });
        } catch (err) {
          reject(err);
        }
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new QbError("timeout", "连接 qBittorrent 超时")));
    req.on("error", (err) => {
      if (err instanceof QbError) reject(err);
      else if (err && err.code === "ECONNREFUSED") reject(new QbError("network", "无法连接到 qBittorrent WebUI", 0));
      else if (err && err.code === "ENOTFOUND") reject(new QbError("network", "qBittorrent 地址解析失败", 0));
      else reject(new QbError("network", `连接 qBittorrent 失败：${err?.message ?? err}`));
    });
    if (body !== undefined && body !== null) req.write(body);
    req.end();
  });
}

function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text || "").trim());
  if (!m) return null;
  return { version: String(text).trim(), major: Number(m[1]), majorVersion: Number(m[2]) };
}

function safeFilename(name) {
  return String(name || "upload.torrent")
    .replace(/["\r\n\\]/g, "_")
    .slice(0, 160) || "upload.torrent";
}

function multipartTorrents(fields, files) {
  const boundary = `----carp2qbt${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === "") continue;
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="torrents"; filename="${safeFilename(file.name)}"\r\n` +
          "Content-Type: application/x-bittorrent\r\n\r\n",
      ),
    );
    chunks.push(file.data);
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

export class QbClient {
  constructor(config, options = {}) {
    this.config = config;
    const parts = baseParts(config.webuiUrl);
    this.base = parts.base;
    this.origin = parts.origin;
    this.secure = parts.secure;
    this.timeoutMs = Math.min(options.timeoutMs ?? 4000, 4500);
    this.cookies = "";
    this.mode = "modern";
    this.version = "";
    this.webapiVersion = "";
    this.loggedIn = false;
  }

  get configured() {
    return Boolean(this.config.webuiUrl && this.config.username && this.config.password);
  }

  async login() {
    if (!this.configured) throw new QbError("config", "请先填写 WebUI 地址、用户名和密码");
    const form = new URLSearchParams({ username: this.config.username, password: this.config.password }).toString();
    const res = await rawRequest(this.base, {
      method: "POST",
      path: "/api/v2/auth/login",
      body: form,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        referer: `${this.base}/`,
        origin: this.origin,
      },
      timeoutMs: this.timeoutMs,
      insecureTls: this.config.insecureTls,
      secure: this.secure,
    });
    if (res.status === 403 && /封禁|banned/i.test(res.text)) {
      throw new QbError("auth", "qBittorrent 已封禁本机 IP，请在 qBittorrent 中解除封禁或重启 qBittorrent 后重试", res.status);
    }
    if ((res.status !== 200 && res.status !== 204) || /^Fails\./i.test(res.text.trim())) {
      throw new QbError("auth", "qBittorrent 用户名或密码不正确", res.status);
    }
    const setCookie = res.headers["set-cookie"];
    const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
    this.cookies = list.map((item) => String(item).split(";")[0]).filter(Boolean).join("; ");
    if (!this.cookies) throw new QbError("auth", "qBittorrent 登录未返回会话 Cookie", res.status);
    this.loggedIn = true;
    return true;
  }

  async api(method, path, form, retry = true) {
    if (!this.loggedIn) await this.login();
    const body = form ? new URLSearchParams(form).toString() : undefined;
    const headers = {
      cookie: this.cookies,
      referer: `${this.base}/`,
      origin: this.origin,
    };
    if (body !== undefined) headers["content-type"] = "application/x-www-form-urlencoded";
    const res = await rawRequest(this.base, {
      method,
      path,
      body,
      headers,
      timeoutMs: this.timeoutMs,
      insecureTls: this.config.insecureTls,
      secure: this.secure,
    });
    if (res.status === 403 && retry) {
      this.loggedIn = false;
      this.cookies = "";
      await this.login();
      return this.api(method, path, form, false);
    }
    if (res.status === 401 || res.status === 403) {
      this.loggedIn = false;
      throw new QbError("auth", "qBittorrent 认证失败，请检查账号密码", res.status);
    }
    if (res.status >= 400) {
      throw new QbError("http", `qBittorrent 返回错误（HTTP ${res.status}）`, res.status);
    }
    return res.text;
  }

  async detect() {
    const versionText = (await this.api("GET", "/api/v2/app/version")).trim();
    const parsed = parseVersion(versionText);
    if (!parsed) throw new QbError("parse", `无法识别 qBittorrent 版本：${versionText.slice(0, 40)}`);
    this.version = parsed.version;
    this.mode = parsed.major >= 5 ? "modern" : "legacy";
    try {
      this.webapiVersion = (await this.api("GET", "/api/v2/app/webapiVersion")).trim();
    } catch {
      this.webapiVersion = "";
    }
    return { version: this.version, mode: this.mode, webapiVersion: this.webapiVersion };
  }

  async listTorrents(hashes = []) {
    const unique = [...new Set(hashes.filter(Boolean))];
    if (unique.length === 0) return [];
    const query = encodeURIComponent(unique.join("|"));
    const text = await this.api("GET", `/api/v2/torrents/info?hashes=${query}`);
    try {
      const list = JSON.parse(text || "[]");
      return Array.isArray(list) ? list : [];
    } catch {
      throw new QbError("parse", "qBittorrent 任务列表解析失败");
    }
  }

  async listByCategory(category) {
    const text = await this.api("GET", `/api/v2/torrents/info?category=${encodeURIComponent(category)}`);
    try {
      const list = JSON.parse(text || "[]");
      return Array.isArray(list) ? list : [];
    } catch {
      throw new QbError("parse", "qBittorrent 任务列表解析失败");
    }
  }

  async add({ urls = [], files = [], savePath, category, stopped }) {
    const fields = {
      savepath: savePath,
      category,
      autoTMM: "false",
    };
    if (urls.length > 0) fields.urls = urls.join("\n");
    if (this.mode === "legacy") fields.paused = stopped ? "true" : "false";
    else fields.stopped = stopped ? "true" : "false";
    let text;
    if (files.length === 0) {
      text = (await this.api("POST", "/api/v2/torrents/add", fields)).trim();
    } else {
      const multipart = multipartTorrents(fields, files);
      text = (await this.rawPost("/api/v2/torrents/add", multipart.body, multipart.contentType)).trim();
    }
    if (/^Fails\./i.test(text)) throw new QbError("qb", "qBittorrent 拒绝添加任务");
    return text;
  }

  async rawPost(path, body, contentType, retry = true) {
    if (!this.loggedIn) await this.login();
    const headers = {
      cookie: this.cookies,
      referer: `${this.base}/`,
      origin: this.origin,
      "content-type": contentType,
    };
    const res = await rawRequest(this.base, {
      method: "POST",
      path,
      body,
      headers,
      timeoutMs: this.timeoutMs,
      insecureTls: this.config.insecureTls,
      secure: this.secure,
    });
    if (res.status === 403 && retry) {
      this.loggedIn = false;
      this.cookies = "";
      await this.login();
      return this.rawPost(path, body, contentType, false);
    }
    if (res.status === 401 || res.status === 403) {
      this.loggedIn = false;
      throw new QbError("auth", "qBittorrent 认证失败，请检查账号密码", res.status);
    }
    if (res.status >= 400) {
      throw new QbError("http", `qBittorrent 返回错误（HTTP ${res.status}）`, res.status);
    }
    return res.text;
  }

  async pause(hash) {
    const path = this.mode === "legacy" ? "/api/v2/torrents/pause" : "/api/v2/torrents/stop";
    return this.api("POST", path, { hashes: hash });
  }

  async resume(hash) {
    const path = this.mode === "legacy" ? "/api/v2/torrents/resume" : "/api/v2/torrents/start";
    return this.api("POST", path, { hashes: hash });
  }

  async remove(hash, deleteFiles = false) {
    return this.api("POST", "/api/v2/torrents/delete", { hashes: hash, deleteFiles: deleteFiles ? "true" : "false" });
  }

  async test() {
    const started = Date.now();
    await this.login();
    const info = await this.detect();
    return { ...info, elapsedMs: Date.now() - started };
  }
}

export { parseVersion };
