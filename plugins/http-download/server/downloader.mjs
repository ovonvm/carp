import { once } from "node:events";
import { createWriteStream, promises as fsp } from "node:fs";
import http from "node:http";
import https from "node:https";
import {
  DownloadError,
  assertHostAllowed,
  createGuardedLookup,
  filenameFrom,
  parseHttpUrl,
} from "./security.mjs";

const MAX_REDIRECTS = 5;
const CONNECT_TIMEOUT_MS = 15_000;
const IDLE_TIMEOUT_MS = 60_000;
const USER_AGENT = "carp2-http-download/0.1";

function hostOf(url) {
  return String(url.hostname || "").replace(/^\[|\]$/g, "");
}

function abortError() {
  return new DownloadError("下载已停止", "aborted");
}

function requestOnce(target, offset, allowPrivate, signal) {
  return new Promise((resolve, reject) => {
    const transport = target.protocol === "https:" ? https : http;
    const headers = { "user-agent": USER_AGENT, "accept-encoding": "identity" };
    if (offset > 0) headers.range = "bytes=" + offset + "-";
    let settled = false;
    const connectTimer = setTimeout(() => req.destroy(new DownloadError("连接服务器超时", "timeout")), CONNECT_TIMEOUT_MS);
    connectTimer.unref();
    const req = transport.request(
      {
        protocol: target.protocol,
        hostname: hostOf(target),
        port: target.port || undefined,
        path: target.pathname + target.search,
        method: "GET",
        headers,
        lookup: createGuardedLookup(allowPrivate),
        signal,
      },
      (res) => {
        settled = true;
        clearTimeout(connectTimer);
        resolve({ req, res });
      },
    );
    req.on("socket", (socket) => {
      if (!socket.connecting) {
        clearTimeout(connectTimer);
        return;
      }
      socket.once("connect", () => clearTimeout(connectTimer));
    });
    req.setTimeout(IDLE_TIMEOUT_MS, () => req.destroy(new DownloadError("下载空闲超时", "timeout")));
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      if (err && err.code && err.code !== "ERR_CANCELED") {
        reject(err);
      } else {
        reject(new DownloadError(err && err.message ? err.message : "网络请求失败", "network_error"));
      }
    });
    req.end();
  });
}

async function openResponse(url, offset, allowPrivate, signal) {
  let current = parseHttpUrl(url);
  assertHostAllowed(hostOf(current), allowPrivate);
  for (let redirects = 0; ; redirects += 1) {
    const { res } = await requestOnce(current, offset, allowPrivate, signal);
    const status = Number(res.statusCode || 0);
    const location = res.headers.location;
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      res.resume();
      if (redirects >= MAX_REDIRECTS) {
        throw new DownloadError("重定向次数过多", "too_many_redirects");
      }
      const next = parseHttpUrl(new URL(location, current).toString());
      assertHostAllowed(hostOf(next), allowPrivate);
      current = next;
      continue;
    }
    return { res, finalUrl: current.toString() };
  }
}

function contentLengthOf(res) {
  const raw = res.headers["content-length"];
  if (raw === undefined) return 0;
  const value = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function totalFromRange(res) {
  const raw = res.headers["content-range"];
  if (!raw) return { start: -1, total: 0 };
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(Array.isArray(raw) ? raw[0] : raw).trim());
  if (!match) return { start: -1, total: 0 };
  return { start: Number(match[1]), total: match[3] === "*" ? 0 : Number(match[3]) };
}

function rangeEnd(res) {
  return totalFromRange(res);
}

export async function downloadToPart(options) {
  const { url, part, offset, limit, allowPrivate, signal, onMeta, onProgress } = options;
  const { res, finalUrl } = await openResponse(url, offset, allowPrivate, signal);
  try {
    const status = Number(res.statusCode || 0);
    if (status === 416) {
      const range = rangeEnd(res);
      res.resume();
      if (range.total > 0 && offset >= range.total) {
        if (offset > range.total) await fsp.truncate(part, range.total);
        return { size: range.total, total: range.total, skipped: true, finalUrl };
      }
      throw new DownloadError("服务器拒绝了续传请求", "range_rejected");
    }
    if (status !== 200 && status !== 206) {
      res.resume();
      throw new DownloadError("服务器返回 HTTP " + status, "http_status");
    }
    let start = offset;
    let total = 0;
    if (status === 200) {
      start = 0;
      if (offset > 0) await fsp.truncate(part, 0);
      total = contentLengthOf(res);
    } else {
      const range = rangeEnd(res);
      if (range.start !== offset) {
        res.resume();
        throw new DownloadError("服务器返回的续传范围不匹配", "range_mismatch");
      }
      total = range.total;
    }
    const filename = filenameFrom(res.headers, finalUrl);
    onMeta({ filename, total });
    if (total > 0 && total > limit) {
      res.resume();
      throw new DownloadError("文件约 " + total + " 字节，超过当前可用上限 " + limit + " 字节", "too_large");
    }
    const out = createWriteStream(part, { flags: start > 0 ? "a" : "w" });
    let written = start;
    let lastTick = Date.now();
    let lastBytes = start;
    try {
      for await (const chunk of res) {
        if (signal.aborted) throw abortError();
        written += chunk.length;
        if (written > limit) {
          throw new DownloadError("下载超过当前可用上限 " + limit + " 字节，已暂停并保留临时文件", "size_limit");
        }
        myProgress();
        if (!out.write(chunk)) await once(out, "drain");
      }
      await new Promise((resolve, reject) => {
        out.once("error", reject);
        out.end(resolve);
      });
    } catch (err) {
      out.destroy();
      throw err;
    }
    const stat = await fsp.stat(part);
    if (total > 0 && stat.size !== total) {
      throw new DownloadError("下载不完整（" + stat.size + "/" + total + "），可重试续传", "incomplete");
    }
    return { size: stat.size, total: total || stat.size, skipped: false, finalUrl };

    function myProgress() {
      const now = Date.now();
      if (now - lastTick >= 500) {
        onProgress(written, total, Math.max(0, Math.round(((written - lastBytes) * 1000) / (now - lastTick))));
        lastTick = now;
        lastBytes = written;
      }
    }
  } finally {
    res.destroy();
  }
}
