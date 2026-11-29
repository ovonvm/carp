/** Cookie 读写（不引框架，只处理本项目用到的简单场景）。 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Config } from "../config.js";
import { isSecureRequest } from "./client.js";

export const SESSION_COOKIE = "carp2_sid";
export const HOST_SESSION_COOKIE = "__Host-carp2_sid";
export const SESSION_COOKIE_NAMES = [SESSION_COOKIE, HOST_SESSION_COOKIE] as const;

export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

export interface CookieOptions {
  maxAgeSeconds?: number;
  httpOnly?: boolean;
  sameSite?: "Lax" | "Strict";
  path?: string;
  secure?: boolean;
}

export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path ?? "/"}`);
  if (options.maxAgeSeconds !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`);
  if (options.httpOnly !== false) parts.push("HttpOnly");
  parts.push(`SameSite=${options.sameSite ?? "Lax"}`);
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

/** 清空 Cookie（Max-Age=0）。 */
export function clearCookie(name: string): string {
  return serializeCookie(name, "", { maxAgeSeconds: 0, httpOnly: true, sameSite: "Lax" });
}

export function shouldUseSecureCookie(req: IncomingMessage, config: Config): boolean {
  if (config.security.secureCookies === "always") return true;
  if (config.security.secureCookies === "never") return false;
  return isSecureRequest(req, config);
}

export function setSessionCookie(
  res: ServerResponse,
  req: IncomingMessage,
  config: Config,
  token: string,
  maxAgeSeconds: number,
): void {
  const secure = shouldUseSecureCookie(req, config);
  const name = secure ? HOST_SESSION_COOKIE : SESSION_COOKIE;
  res.setHeader(
    "Set-Cookie",
    serializeCookie(name, token, {
      maxAgeSeconds,
      httpOnly: true,
      sameSite: "Lax",
      secure,
    }),
  );
}

export function clearSessionCookies(
  res: ServerResponse,
  req: IncomingMessage,
  config: Config,
): void {
  const headers = [clearCookie(SESSION_COOKIE)];
  if (shouldUseSecureCookie(req, config)) {
    headers.push(
      serializeCookie(HOST_SESSION_COOKIE, "", {
        maxAgeSeconds: 0,
        httpOnly: true,
        sameSite: "Lax",
        secure: true,
      }),
    );
  }
  res.setHeader("Set-Cookie", headers);
}

/** 普通 Cookie 与 __Host- Cookie 都可能存在；优先 __Host-。 */
export function readSessionToken(req: IncomingMessage): string | undefined {
  return (
    readCookie(req.headers.cookie, HOST_SESSION_COOKIE) ??
    readCookie(req.headers.cookie, SESSION_COOKIE)
  );
}
