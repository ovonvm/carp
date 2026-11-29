import type { IncomingMessage } from "node:http";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { once } from "node:events";
import { HttpError } from "./respond.js";

export const DEFAULT_JSON_LIMIT = 1024 * 1024;

/** 把原始请求体流式写入文件；用于大备份导入，避免整包进内存。 */
export async function readRawBodyToFile(
  req: IncomingMessage,
  filePath: string,
  limit: number,
): Promise<number> {
  const declared = Number(req.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > limit) {
    throw new HttpError(413, "payload_too_large", "文件过大");
  }
  const out = createWriteStream(filePath, { flags: "wx", mode: 0o600 });
  let size = 0;
  try {
    for await (const chunk of req) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
      size += buf.length;
      if (size > limit) {
        req.destroy();
        throw new HttpError(413, "payload_too_large", "文件过大");
      }
      if (!out.write(buf)) await once(out, "drain");
    }
    out.end();
    await once(out, "finish");
    return size;
  } catch (err) {
    out.destroy();
    await rm(filePath, { force: true }).catch(() => {});
    throw err;
  }
}

export async function readRawBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > limit) {
    throw new HttpError(413, "payload_too_large", "文件过大");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    size += buf.length;
    if (size > limit) {
      req.destroy();
      throw new HttpError(413, "payload_too_large", "文件过大");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** 读取 JSON 请求体，带 1 MiB 默认上限；空体返回 undefined。 */
export async function readJsonBody(
  req: IncomingMessage,
  limit = DEFAULT_JSON_LIMIT,
): Promise<unknown> {
  const declared = Number(req.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > limit) {
    throw new HttpError(413, "payload_too_large", "请求体过大");
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    size += buf.length;
    if (size > limit) {
      req.destroy();
      throw new HttpError(413, "payload_too_large", "请求体过大");
    }
    chunks.push(buf);
  }

  if (size === 0) return undefined;
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "bad_request", "请求体不是合法 JSON");
  }
}
