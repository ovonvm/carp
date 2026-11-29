import { randomBytes } from "node:crypto";
import { appendFile } from "node:fs/promises";
import path from "node:path";
import { logsDir } from "./paths.js";

/**
 * 结构化日志：stdout + logs/app-YYYY-MM-DD.log（按天一条文件，跨天自动换文件）。
 * 不引入日志框架；写文件失败只降级到 stdout，不影响主流程。
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

const WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function resolveLevel(): LogLevel {
  const raw = (process.env.CARP2_LOG_LEVEL ?? "").toLowerCase();
  const found = (["debug", "info", "warn", "error"] as const).find((level) => level === raw);
  return found ?? "info";
}

const threshold = WEIGHT[resolveLevel()];

export interface Logger {
  debug(message: string, extra?: unknown): void;
  info(message: string, extra?: unknown): void;
  warn(message: string, extra?: unknown): void;
  error(message: string, extra?: unknown): void;
  child(scope: string): Logger;
}

function formatExtra(extra: unknown): string {
  if (extra === undefined) return "";
  if (extra instanceof Error) return ` ${extra.stack ?? extra.message}`;
  try {
    return ` ${JSON.stringify(extra)}`;
  } catch {
    return ` ${String(extra)}`;
  }
}

/** 文件日志按天切片：日期变化时换新文件，不做删除（清理交给巡检任务）。 */
function logFileFor(date: Date): string {
  const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
  return path.join(logsDir, `app-${stamp}.log`);
}

function write(level: LogLevel, scope: string, message: string, extra?: unknown): void {
  if (WEIGHT[level] < threshold) return;
  const now = new Date();
  const line = `${now.toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${message}${formatExtra(extra)}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);

  void appendFile(logFileFor(now), `${line}\n`, "utf8").catch(() => undefined);
}

export function createLogger(scope = "carp2"): Logger {
  return {
    debug: (message, extra) => write("debug", scope, message, extra),
    info: (message, extra) => write("info", scope, message, extra),
    warn: (message, extra) => write("warn", scope, message, extra),
    error: (message, extra) => write("error", scope, message, extra),
    child: (childScope) => createLogger(`${scope}:${childScope}`),
  };
}

/** 生成会话签名密钥（32 字节，base64url 存储）。 */
export function generateSecretKey(): string {
  return randomBytes(32).toString("base64url");
}
