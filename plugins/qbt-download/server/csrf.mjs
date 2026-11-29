import { randomBytes } from "node:crypto";

export function createCsrfToken() {
  return randomBytes(24).toString("base64url");
}

function hostOf(value) {
  if (!value) return "";
  try {
    return new URL(value).host;
  } catch {
    return "";
  }
}

/**
 * 宿主当前只转发少量请求头；插件用「同源检查 + 自定义头 + 进程内 token」三重校验。
 * 任一失败返回错误文案，不执行 qB 操作。
 */
export function checkWrite(headers, token) {
  const h = headers && typeof headers === "object" ? headers : {};
  const expectedHost = String(h["x-forwarded-host"] || h.host || "").trim();
  const originHost = hostOf(h.origin) || hostOf(h.referer);
  if (!expectedHost || !originHost || originHost !== expectedHost) {
    return { ok: false, message: "请求来源校验失败" };
  }
  if (h["x-carp2-plugin"] !== "qbt-download") {
    return { ok: false, message: "缺少插件请求标记" };
  }
  if (!token || h["x-carp2-csrf"] !== token) {
    return { ok: false, message: "请求令牌无效，请刷新页面后重试" };
  }
  return { ok: true };
}
