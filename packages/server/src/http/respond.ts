import type { ServerResponse } from "node:http";
import type { ApiErrorCode } from "@carp2/shared";

/** 业务错误：带 HTTP 状态码与机器可读 code，消息可直接给用户看。 */
export class HttpError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;

  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

/** 成功响应统一信封：{ ok: true, data }。 */
export function sendOk(res: ServerResponse, data: unknown, status = 200): void {
  sendJson(res, status, { ok: true, data });
}

/** 统一错误出口：HttpError 原样输出，未知错误一律 500 且不外泄细节。 */
export function sendError(res: ServerResponse, error: unknown): void {
  if (error instanceof HttpError) {
    if (!res.headersSent) {
      sendJson(res, error.status, {
        ok: false,
        error: { code: error.code, message: error.message, details: error.details },
      });
    } else {
      res.end();
    }
    return;
  }
  if (!res.headersSent) {
    sendJson(res, 500, {
      ok: false,
      error: { code: "internal_error", message: "服务器内部错误" },
    });
  } else {
    res.end();
  }
}
