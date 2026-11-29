import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { BootPayload, HomeThemeId } from "@carp2/shared";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** 主题里的站点名：管理员设置优先；空值/旧默认 carp2 一律落到“本站”。 */
export function themeSiteName(raw: string | null | undefined): string {
  const name = (raw ?? "").trim();
  if (!name || name.toLowerCase() === "carp2") return "本站";
  return name;
}

/**
 * 直出一套自包含主题页。
 * 主题本身只有内联 style/script，不依赖前端构建产物；这里负责站点名、favicon 与 CSP。
 */
export async function sendThemeHtml(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  themeId: HomeThemeId,
  nonce: string,
  boot: BootPayload,
): Promise<void> {
  let html = await readFile(file, "utf8");
  const siteName = escapeHtml(themeSiteName(boot.brand.siteName));

  html = html.replace(/__SITE_NAME__/g, () => siteName);

  const favicon = boot.brand.faviconUrl;
  if (favicon && !/<link[^>]+rel=["']icon["']/i.test(html) && html.includes("</head>")) {
    html = html.replace("</head>", `<link rel="icon" href="${escapeHtml(favicon)}" /></head>`);
  }

  // 主题脚本全部内联：给每个 script 标签补 nonce，并保留原有 type/属性。
  html = html.replace(/<script(?![^>]*\bnonce=)([^>]*)>/gi, (_match, attrs: string) => {
    return `<script nonce="${nonce}"${attrs}>`;
  });

  const body = Buffer.from(html, "utf8");
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": body.byteLength,
    "Cache-Control": "no-store",
    "Content-Security-Policy": [
      "default-src 'self'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "style-src 'self' 'unsafe-inline'",
      `script-src 'self' 'nonce-${nonce}'`,
      "font-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'none'",
    ].join("; "),
    "X-Home-Theme": themeId,
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}
