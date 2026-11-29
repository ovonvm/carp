import type { IncomingMessage } from "node:http";
import type { Config } from "../config.js";

function forwardedFirst(req: IncomingMessage, name: string): string {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return "";
  return value.split(",")[0]?.trim() ?? "";
}

/** 仅在配置信任反代时读取 X-Forwarded-*，否则用 socket 的真实信息。 */
export function isSecureRequest(req: IncomingMessage, config: Config): boolean {
  const socket = req.socket as IncomingMessage["socket"] & { encrypted?: boolean };
  if (socket.encrypted) return true;
  if (config.security.trustProxy && forwardedFirst(req, "x-forwarded-proto").toLowerCase() === "https") {
    return true;
  }
  return false;
}

export function clientIp(req: IncomingMessage, config: Config): string {
  if (config.security.trustProxy) {
    const forwarded = forwardedFirst(req, "x-forwarded-for");
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress ?? "";
}

export function isLoopbackIp(ip: string): boolean {
  return ip === "::1" || ip === "127.0.0.1" || ip === "::ffff:127.0.0.1";
}
