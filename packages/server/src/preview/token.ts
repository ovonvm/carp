import { createHmac, timingSafeEqual } from "node:crypto";

/** 预览会话令牌：绑定用户、文件与用途；M7 起默认 12 小时。 */
export interface PreviewTokenPayload {
  /** userId */
  u: number;
  /** 相对路径 */
  p: string;
  /** 旧媒体缓存键；预览令牌固定空串，保留字段兼容旧 token。 */
  k: string;
  /** 用途：file 原文件；direct/hls 仅用于兼容旧媒体 token。 */
  m: "direct" | "file" | "hls";
  /** 过期时间（毫秒时间戳） */
  exp: number;
}

export const PREVIEW_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function signPreviewToken(
  secret: string,
  payload: Omit<PreviewTokenPayload, "exp">,
  ttlMs = PREVIEW_TOKEN_TTL_MS,
): string {
  const body: PreviewTokenPayload = { ...payload, exp: Date.now() + ttlMs };
  const encoded = base64url(JSON.stringify(body));
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

export function verifyPreviewToken(
  secret: string,
  token: string,
  now = Date.now(),
): PreviewTokenPayload | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(encoded).digest("base64url");
  const given = Buffer.from(signature);
  const ours = Buffer.from(expected);
  if (given.length !== ours.length || !timingSafeEqual(given, ours)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as PreviewTokenPayload;
    if (!payload || typeof payload.exp !== "number" || payload.exp <= now) return null;
    if (typeof payload.u !== "number" || typeof payload.p !== "string") return null;
    if (payload.m !== "direct" && payload.m !== "file" && payload.m !== "hls") return null;
    return payload;
  } catch {
    return null;
  }
}
