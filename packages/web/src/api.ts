import type { ApiErrorCode, ApiResponse } from "@carp2/shared";
import { i18n, translateApiError } from "./i18n";

export class ApiError extends Error {
  readonly code: ApiErrorCode;

  constructor(code: ApiErrorCode, message: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
  if (window.__CARP2_BOOT__) window.__CARP2_BOOT__.csrfToken = token;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (csrfToken) headers["x-csrf-token"] = csrfToken;

  const res = await fetch(path, {
    method,
    headers,
    credentials: "same-origin",
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (res.status === 204) return undefined as T;
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new ApiError(
      "internal_error",
      i18n.global.t("common.badResponse", { status: res.status }),
    );
  }

  let parsed: ApiResponse<T>;
  try {
    parsed = (await res.json()) as ApiResponse<T>;
  } catch {
    throw new ApiError(
      "internal_error",
      i18n.global.t("common.badResponse", { status: res.status }),
    );
  }
  if (!parsed.ok) throw new ApiError(parsed.error.code, translateApiError(parsed.error.code, parsed.error.message));
  return parsed.data;
}

export const apiGet = <T>(path: string): Promise<T> => request<T>("GET", path);
export const apiPost = <T>(path: string, body?: unknown): Promise<T> => request<T>("POST", path, body);
export const apiPut = <T>(path: string, body?: unknown): Promise<T> => request<T>("PUT", path, body);
export const apiPatch = <T>(path: string, body?: unknown): Promise<T> => request<T>("PATCH", path, body);
export const apiDelete = <T>(path: string, body?: unknown): Promise<T> =>
  request<T>("DELETE", path, body);

/** 以原始字节上传（品牌图片等）。 */
export async function apiUpload<T>(path: string, body: Blob): Promise<T> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": body.type || "application/octet-stream",
  };
  if (csrfToken) headers["x-csrf-token"] = csrfToken;
  const res = await fetch(path, {
    method: "POST",
    headers,
    credentials: "same-origin",
    body,
  });
  let parsed: ApiResponse<T>;
  try {
    parsed = (await res.json()) as ApiResponse<T>;
  } catch {
    throw new ApiError(
      "internal_error",
      i18n.global.t("common.badResponse", { status: res.status }),
    );
  }
  if (!parsed.ok) throw new ApiError(parsed.error.code, translateApiError(parsed.error.code, parsed.error.message));
  return parsed.data;
}

export function currentCsrfToken(): string | null {
  return csrfToken;
}
