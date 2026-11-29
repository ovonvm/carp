import { createHmac, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { mimeOf } from "./mime.js";

/**
 * 下载票据：把「用户 + 路径 + 过期时间」用服务端 secret 签名，前端可以直接把
 * `/api/fs/raw?token=…` 放进 <a href>，浏览器原生下载、Range 续传都不需要 JS 头。
 */

export interface DownloadClaim {
  userId: number;
  path: string;
  name: string;
  exp: number;
}

const TTL_MS = 5 * 60 * 1000;

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createDownloadToken(
  secret: string,
  userId: number,
  relPath: string,
  ttlMs = TTL_MS,
): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + ttlMs;
  const payload = Buffer.from(
    JSON.stringify({ u: userId, p: relPath, n: path.basename(relPath), exp: expiresAt }),
  ).toString("base64url");
  return { token: `${payload}.${sign(secret, payload)}`, expiresAt };
}

export function verifyDownloadToken(
  secret: string,
  token: string,
  now = Date.now(),
): DownloadClaim | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = sign(secret, payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const claim = raw as Record<string, unknown>;
  if (
    typeof claim.u !== "number" ||
    typeof claim.p !== "string" ||
    typeof claim.n !== "string" ||
    typeof claim.exp !== "number"
  ) {
    return null;
  }
  if (claim.exp <= now) return null;
  return { userId: claim.u, path: claim.p, name: claim.n, exp: claim.exp };
}

export type RangeResult = { start: number; end: number } | "invalid" | null;

/** 只支持单范围 bytes=；多范围请求按整文件返回。 */
export function parseRange(header: string | undefined, size: number): RangeResult {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart = "", rawEnd = ""] = match;
  if (rawStart === "" && rawEnd === "") return "invalid";
  if (size <= 0) return "invalid";

  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return "invalid";
  }
  return { start, end };
}

function asciiFallback(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
}

async function streamFile(res: ServerResponse, source: ReturnType<typeof createReadStream>): Promise<void> {
  const abort = () => {
    if (!source.destroyed) source.destroy();
  };
  res.once("close", abort);
  try {
    await pipeline(source, res);
  } catch {
    // 客户端切歌/关页会提前断开连接，读流随之销毁即可，不向上抛。
  } finally {
    res.off("close", abort);
    if (!source.destroyed) source.destroy();
  }
}

export async function sendDownload(
  req: IncomingMessage,
  res: ServerResponse,
  abs: string,
  name: string,
  inline = false,
): Promise<void> {  const info = await stat(abs);
  if (!info.isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("文件不存在");
    return;
  }

  const etag = `W/"${info.size}-${Math.floor(info.mtimeMs)}"`;
  const mime = mimeOf(name);
  const mimeBase = mime.split(";")[0].trim().toLowerCase();
  // HTML/SVG/XML 内联会在本站源下执行脚本；即使调用方要求 inline，也降级为
  // 下载。其余内联内容再加 sandbox CSP，避免 PDF/媒体被当作文档执行脚本。
  const activeInline =
    mimeBase === "text/html" ||
    mimeBase === "application/xhtml+xml" ||
    mimeBase === "image/svg+xml" ||
    mimeBase === "text/xml" ||
    mimeBase === "application/xml";
  const safeInline = inline && !activeInline;
  const headers: Record<string, string | number> = {
    "Accept-Ranges": "bytes",
    ETag: etag,
    "Last-Modified": info.mtime.toUTCString(),
    "Content-Type": mime,
    "Content-Disposition": `${safeInline ? "inline" : "attachment"}; filename="${asciiFallback(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "X-Content-Type-Options": "nosniff",
    ...(inline ? { "Content-Security-Policy": "sandbox" } : {}),
  };

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, { ETag: etag });
    res.end();
    return;
  }

  const range = parseRange(req.headers.range, info.size);
  if (range === "invalid") {
    res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
    res.end();
    return;
  }

  if (range) {
    const length = range.end - range.start + 1;
    res.writeHead(206, {
      ...headers,
      "Content-Range": `bytes ${range.start}-${range.end}/${info.size}`,
      "Content-Length": length,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    await streamFile(res, createReadStream(abs, { start: range.start, end: range.end }));
    return;
  }

  res.writeHead(200, { ...headers, "Content-Length": info.size });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  await streamFile(res, createReadStream(abs));
}
