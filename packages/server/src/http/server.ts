import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import type { App } from "../app.js";
import { readBrandAsset } from "../brand.js";
import type { Logger } from "../logger.js";
import { loadAuth, requirePasswordChanged } from "./auth.js";
import { clientIp, isSecureRequest } from "./client.js";
import { readJsonBody } from "./body.js";
import { homeToday, isHomeThemeId } from "../home.js";
import { HttpError, sendError, sendJson } from "./respond.js";
import type { RequestContext } from "./router.js";
import { resolveStaticFile, sendIndexHtml, serveStatic } from "./static.js";
import { sendThemeHtml } from "./theme.js";
import { findShare, shareStatus } from "../shares.js";

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

/** 浏览器取消媒体流/导航时常见的连接级错误，不是真正的请求格式问题。 */
const CLIENT_ABORT_CODES = new Set(["ECONNRESET", "ECONNABORTED", "EPIPE", "ERR_STREAM_PREMATURE_CLOSE"]);

export function createHttpServer(app: App, log: Logger, webRoot: string): Server {
  const server = createServer((req, res) => {
    void handle(app, log, webRoot, req, res);
  });

  server.on("clientError", (err, socket) => {
    const code = (err as NodeJS.ErrnoException).code ?? "";
    if (CLIENT_ABORT_CODES.has(code)) {
      // 切换媒体/关闭页面时浏览器会主动 RST，属预期行为，只留短日志便于排查。
      log.debug("HTTP 客户端提前断开", `${code} ${err.message}`);
      if (!socket.destroyed) socket.destroy();
      return;
    }
    log.warn("HTTP 客户端错误", err);
    if (socket.writable && !socket.destroyed) {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    }
  });

  return server;
}

async function handle(
  app: App,
  log: Logger,
  webRoot: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const startedAt = performance.now();
  let method = "GET";
  let pathname = "/";

  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (isSecureRequest(req, app.deps.config)) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    method = (req.method ?? "GET").toUpperCase();
    pathname = url.pathname;

    if (!METHODS.has(method)) {
      throw new HttpError(405, "bad_request", "不支持的请求方法");
    }
    if (method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }

    if (pathname.startsWith("/brand-assets/")) {
      const name = decodeURIComponent(pathname.slice("/brand-assets/".length));
      const asset = await readBrandAsset(app.deps, name);
      if (!asset) throw new HttpError(404, "not_found", "图片不存在");
      res.writeHead(200, {
        "Content-Type": asset.mime,
        "Content-Length": asset.body.byteLength,
        "Cache-Control": "public, max-age=31536000, immutable",
      });
      if (method === "HEAD") res.end();
      else res.end(asset.body);
      return;
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      const ctx: RequestContext = {
        req,
        res,
        url,
        method,
        pathname,
        params: {},
        ip: clientIp(req, app.deps.config),
      };
      const handled = await app.router.dispatch(ctx);
      if (!handled) throw new HttpError(404, "not_found", "接口不存在");
      return;
    }

    // 插件前端入口与资源：/plugin-client/<id>/<相对路径>
    if (pathname.startsWith("/plugin-client/")) {
      const rest = decodeURIComponent(pathname.slice("/plugin-client/".length));
      const [id, ...tail] = rest.split("/");
      const record = id ? app.deps.plugins.find(id) : undefined;
      if (!record?.enabled || !record.manifest) throw new HttpError(404, "not_found", "插件不存在");
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
      // 插件文件没有 content hash；升级后必须让浏览器重新校验，避免旧 JS 被永久缓存。
      const served = await serveStatic(req, res, record.dir, `/${tail.join("/")}`, "no-cache");
      if (!served) throw new HttpError(404, "not_found", "插件资源不存在");
      return;
    }

    // 插件 HTTP 路由：/p/<id>/<子路径>，登录后转发给插件 worker。
    if (pathname.startsWith("/p/")) {
      const rest = pathname.slice("/p/".length);
      const slash = rest.indexOf("/");
      const pluginId = slash === -1 ? rest : rest.slice(0, slash);
      const subPath = slash === -1 ? "/" : rest.slice(slash);
      const auth = loadAuth(app.deps.db, req, app.deps.config.security.sessionIdleMs);
      if (!auth) throw new HttpError(401, "unauthorized", "请先登录");
      requirePasswordChanged(auth, req);
      if (!pluginId) throw new HttpError(404, "not_found", "插件路由不存在");
      const body = method === "GET" || method === "HEAD" ? undefined : await readJsonBody(req);
      const query = Object.fromEntries(url.searchParams.entries());
      let outcome: { handled: boolean; result?: unknown };
      try {
        outcome = await app.deps.pluginHost.handleHttp(pluginId, method, subPath, {
          query,
          body,
          user: {
            id: auth.user.id,
            username: auth.user.username,
            role: auth.user.role_key,
            rootPath: auth.user.root_path,
          },
          headers: {
            host: req.headers.host,
            origin: req.headers.origin,
            referer: req.headers.referer,
            "x-forwarded-host": req.headers["x-forwarded-host"] as string | undefined,
            "x-forwarded-proto": req.headers["x-forwarded-proto"] as string | undefined,
            "x-carp2-plugin": req.headers["x-carp2-plugin"] as string | undefined,
            "x-carp2-csrf": req.headers["x-carp2-csrf"] as string | undefined,
          },
        });
      } catch (err) {
        if ((err as Error).message === "plugin_permission") {
          try {
            app.deps.db
              .prepare("INSERT INTO audit_log (user_id, action, target, detail) VALUES (?, ?, ?, ?)")
              .run(
                auth.user.id,
                "plugin.permission_denied",
                pluginId,
                JSON.stringify({ method, path: subPath }),
              );
          } catch {
            // 审计失败不影响拒绝语义。
          }
          throw new HttpError(403, "forbidden", "插件未声明 http:route 权限");
        }
        throw err;
      }
      if (!outcome.handled) throw new HttpError(404, "not_found", "插件路由不存在");
      sendJson(res, 200, { ok: true, data: outcome.result ?? null });
      return;
    }

    // 首页：优先直出服务器自己的一套主题页；主题缺失时才回退 SPA。
    if (pathname === "/" && (method === "GET" || method === "HEAD") && !url.searchParams.has("spa")) {
      const today = await homeToday(app.deps);
      let theme = today.themeId;
      const requested = url.searchParams.get("theme");
      if (requested && isHomeThemeId(requested)) {
        const auth = loadAuth(app.deps.db, req, app.deps.config.security.sessionIdleMs);
        if (auth?.user.is_super === 1) theme = requested;
      }
      const file = await resolveStaticFile(webRoot, `themes/${theme}.html`);
      if (file) {
        const nonce = randomBytes(16).toString("base64");
        await sendThemeHtml(req, res, file, theme, nonce, await app.boot(req));
        return;
      }
      res.writeHead(302, { Location: "/?spa=1" });
      res.end();
      return;
    }

    // 分享页走独立入口 share.html，只加载分享所需的前端模块，并注入 og: 标签。
    const shareMatch = /^\/s\/([^/]+)\/?$/.exec(pathname);
    if (shareMatch && (method === "GET" || method === "HEAD")) {
      const sid = decodeURIComponent(shareMatch[1] ?? "");
      const share = findShare(app.deps.db, sid);
      const file = await resolveStaticFile(webRoot, "share.html");
      if (!file) throw new HttpError(404, "not_found", "前端资源缺失，请先运行 pnpm build");
      const nonce = randomBytes(16).toString("base64");
      const boot = await app.boot(req);
      const name = share ? share.path.split("/").filter(Boolean).pop() ?? "文件分享" : "";
      const live = share !== null && shareStatus(share, Date.now()) === "ok";
      await sendIndexHtml(req, res, file, boot, nonce, {
        shareSid: sid,
        ogTitle: live ? `${name} · ${boot.brand.siteName}` : undefined,
        ogDescription: live ? `来自 ${boot.brand.siteName} 的文件分享，可直接在浏览器中查看或下载。` : undefined,
      });
      return;
    }

    // 除带扩展名的静态资源外，一律返回服务端直出的 index.html（SPA 路由）。
    const looksLikeAsset = path.posix.extname(pathname) !== "" && !pathname.endsWith(".html");
    if (looksLikeAsset && (await serveStatic(req, res, webRoot, pathname))) return;

    const index = await resolveStaticFile(webRoot, "index.html");
    if (!index) throw new HttpError(404, "not_found", "前端资源缺失，请先运行 pnpm build");

    const nonce = randomBytes(16).toString("base64");
    await sendIndexHtml(req, res, index, await app.boot(req), nonce);
  } catch (err) {
    if (!(err instanceof HttpError)) log.error("请求处理异常", err);
    sendError(res, err);
  } finally {
    log.debug(`${method} ${pathname} ${res.statusCode} ${Math.round(performance.now() - startedAt)}ms`);
  }
}
