import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { mimeOf } from "../mime.js";


/** 把 URL 路径变成安全相对路径；含穿越/盘符/点文件/空字节一律拒绝。 */
export function toSafeRelPath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;

  const posix = decoded.replaceAll("\\", "/");
  // UNC 路径（//server/share）直接拒绝
  if (posix.startsWith("//")) return null;

  const segments = posix.split("/").filter((segment) => segment.length > 0 && segment !== ".");
  // .. 穿越、点文件/点目录、盘符（C:）与 NTFS 数据流（a.txt:stream）一律拒绝
  if (segments.some((segment) => segment === ".." || segment.startsWith(".") || segment.includes(":"))) {
    return null;
  }
  return segments.join("/");
}

/** 在 rootDir 内解析并返回文件绝对路径；越界或不存在返回 null。 */
export async function resolveStaticFile(rootDir: string, relPath: string): Promise<string | null> {
  const root = path.resolve(rootDir);
  const target = path.resolve(root, relPath);
  if (target !== root && !target.startsWith(root + path.sep)) return null;

  try {
    const info = await stat(target);
    return info.isFile() ? target : null;
  } catch {
    return null;
  }
}

/**
 * 静态资源：命中返回 true，未命中返回 false（由调用方决定 SPA 回退或 404）。
 * 只读、不列目录、不支持 Range（Range 留给下载接口）。
 */
export async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  rootDir: string,
  pathname: string,
  cacheControl?: string,
): Promise<boolean> {
  const rel = toSafeRelPath(pathname);
  if (rel === null) return false;

  const file = await resolveStaticFile(rootDir, rel);
  if (!file) return false;

  await sendFile(req, res, file, cacheControl);
  return true;
}

export async function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  cacheControl?: string,
): Promise<void> {
  const info = await stat(file);
  const ext = path.extname(file).toLowerCase();
  const headers: Record<string, string | number> = {
    "Content-Type": mimeOf(file),
    "Content-Length": info.size,
    "Cache-Control": cacheControl ?? (ext === ".html" ? "no-cache" : "public, max-age=31536000, immutable"),
  };

  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  await new Promise<void>((resolve, reject) => {
    createReadStream(file)
      .on("error", reject)
      .on("end", resolve)
      .pipe(res);
  });
}

/** 序列化启动数据，防止 </script> 提前闭合标签。 */
function serializeBoot(boot: unknown): string {
  return JSON.stringify(boot)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * 服务端直出 index.html：注入 window.__CARP2_BOOT__ 与 CSP nonce。
 * 品牌信息（语言/主题）随 HTML 一起到达，避免首屏闪烁。
 */
export interface HtmlExtras {
  /** 独立分享页的 sid；注入 window.__CARP2_SHARE_SID__。 */
  shareSid?: string;
  /** Open Graph 标题（仅分享页）。 */
  ogTitle?: string;
  ogDescription?: string;
}

export async function sendIndexHtml(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  boot: unknown,
  nonce: string,
  extras: HtmlExtras = {},
): Promise<void> {
  let html = await readFile(file, "utf8");
  const bootData = boot as {
    brand?: { siteName?: string; tagline?: string; faviconUrl?: string | null };
    plugins?: { skinCss?: string | null }[];
    skinDefaults?: Record<string, string>;
  };
  const brand = bootData.brand;
  if (brand?.siteName) {
    html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(brand.siteName)}</title>`);
    const head: string[] = [];
    if (brand.tagline) {
      head.push(`<meta name="description" content="${escapeHtml(brand.tagline)}" />`);
    }
    if (brand.faviconUrl) {
      head.push(`<link rel="icon" href="${escapeHtml(brand.faviconUrl)}" />`);
    }
    if (head.length > 0 && html.includes("</head>")) {
      html = html.replace("</head>", `${head.join("")}</head>`);
    }
  }
  if (extras.ogTitle) {
    const og = [
      `<meta property="og:type" content="website" />`,
      `<meta property="og:title" content="${escapeHtml(extras.ogTitle)}" />`,
      `<meta property="og:description" content="${escapeHtml(extras.ogDescription ?? "")}" />`,
    ].join("");
    if (html.includes("</head>")) html = html.replace("</head>", `${og}</head>`);
  }
  const shareSid = extras.shareSid
    ? `window.__CARP2_SHARE_SID__=${JSON.stringify(extras.shareSid)
        .replaceAll("<", "\\u003c")
        .replaceAll(">", "\\u003e")
        .replaceAll("\u2028", "\\u2028")
        .replaceAll("\u2029", "\\u2029")};`
    : "";
  const script = `<script nonce="${nonce}">window.__CARP2_BOOT__=${serializeBoot(boot)};${shareSid}</script>`;

  // C 方案：插件在 manifest 里声明 client.skin.css 后，宿主在插件 JS 之前
  // 把所有皮肤样式注入首屏；随后用内联脚本提前设置 data-skin。
  const skinLinks =
    !extras.shareSid && Array.isArray(bootData.plugins)
      ? bootData.plugins
          .filter((plugin) => plugin.skinCss)
          .map(
            (plugin) =>
              `<link rel="stylesheet" href="${escapeHtml(plugin.skinCss as string)}" data-carp2-skin-css="" />`,
          )
          .join("")
      : "";
  const skinBoot = skinLinks
    ? `<script nonce="${nonce}">(function(){try{var b=window.__CARP2_BOOT__||{};var d=b.skinDefaults||{};var rawRot=localStorage.getItem("carp2.skin.rotation");var stored=localStorage.getItem("carp2.skin");var enabled=!stored;var days=d;if(rawRot){var r=JSON.parse(rawRot);enabled=r.enabled===true;if(r.days)days=Object.assign({},d,r.days)}var wd=["sun","mon","tue","wed","thu","fri","sat"][new Date().getDay()];var id=enabled?days[wd]:stored;if(id&&id!=="base")document.documentElement.setAttribute("data-skin",id)}catch(e){}})();</script>`
    : "";

  html = html.includes("</head>")
    ? html.replace("</head>", `${skinLinks}${script}${skinBoot}</head>`)
    : `${skinLinks}${script}${skinBoot}${html}`;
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
      "connect-src 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}
