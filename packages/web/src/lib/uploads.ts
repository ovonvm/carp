import type { ApiResponse } from "@carp2/shared";
import { ApiError, currentCsrfToken } from "../api";
import { i18n } from "../i18n";

export type UploadMode = "reject" | "overwrite" | "keep-both";

export interface UploadInit {
  id: string;
  targetPath: string;
  size: number;
  chunkSize: number;
  received: number;
  chunks: number;
  receivedChunks: number;
  receivedIndices: number[];
  mode: UploadMode;
  fingerprint: string | null;
  completed: boolean;
  resultPath: string | null;
  createdAt: string;
}

async function parseEnvelope<T>(res: Response): Promise<T> {
  let parsed: ApiResponse<T>;
  try {
    parsed = (await res.json()) as ApiResponse<T>;
  } catch {
    throw new ApiError(
      "internal_error",
      i18n.global.t("upload.badResponse", { status: res.status }),
    );
  }
  if (!parsed.ok) throw new ApiError(parsed.error.code, parsed.error.message);
  return parsed.data;
}

function csrfHeaders(): Record<string, string> {
  const token = currentCsrfToken();
  return token ? { "x-csrf-token": token } : {};
}

export async function initUpload(
  dir: string,
  name: string,
  size: number,
  mode: UploadMode = "reject",
  fingerprint?: string,
): Promise<UploadInit> {
  const res = await fetch("/api/upload/init", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...csrfHeaders() },
    credentials: "same-origin",
    body: JSON.stringify({ path: dir, name, size, mode, fingerprint }),
  });
  return parseEnvelope<UploadInit>(res);
}

export function uploadChunk(
  uploadId: string,
  index: number,
  blob: Blob,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<{ received: number; chunks: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      "PUT",
      `/api/upload/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${index}`,
      true,
    );
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", "application/octet-stream");
    for (const [name, value] of Object.entries(csrfHeaders())) {
      xhr.setRequestHeader(name, value);
    }
    const abort = (): void => xhr.abort();
    if (signal?.aborted) {
      reject(new ApiError("internal_error", i18n.global.t("upload.canceled")));
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded, event.total);
    };
    xhr.onerror = () => {
      signal?.removeEventListener("abort", abort);
      reject(new ApiError("internal_error", i18n.global.t("upload.badResponse", { status: 0 })));
    };
    xhr.onabort = () => {
      signal?.removeEventListener("abort", abort);
      reject(new ApiError("internal_error", i18n.global.t("upload.canceled")));
    };
    xhr.onload = () => {
      signal?.removeEventListener("abort", abort);
      let parsed: ApiResponse<{ received: number; chunks: number }>;
      try {
        parsed = JSON.parse(xhr.responseText) as ApiResponse<{ received: number; chunks: number }>;
      } catch {
        reject(
          new ApiError(
            "internal_error",
            i18n.global.t("upload.badResponse", { status: xhr.status }),
          ),
        );
        return;
      }
      if (!parsed.ok) {
        reject(new ApiError(parsed.error.code, parsed.error.message));
        return;
      }
      resolve(parsed.data);
    };
    xhr.send(blob);
  });
}

export async function completeUpload(
  uploadId: string,
): Promise<{ path: string; size: number; name?: string }> {
  const res = await fetch("/api/upload/complete", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...csrfHeaders() },
    credentials: "same-origin",
    body: JSON.stringify({ uploadId }),
  });
  return parseEnvelope<{ path: string; size: number; name?: string }>(res);
}

export async function cancelUpload(uploadId: string): Promise<void> {
  await fetch("/api/upload/cancel", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...csrfHeaders() },
    credentials: "same-origin",
    body: JSON.stringify({ uploadId }),
  });
}

export async function getUpload(id: string): Promise<UploadInit> {
  const res = await fetch(`/api/upload/${encodeURIComponent(id)}`, {
    headers: { accept: "application/json" },
    credentials: "same-origin",
  });
  return parseEnvelope<UploadInit>(res);
}
