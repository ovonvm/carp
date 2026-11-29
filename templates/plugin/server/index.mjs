/**
 * carp2 插件服务端入口（模板）。
 *
 * 运行环境要点：
 * - 插件跑在独立子进程里，安装目录只读，只能写 process.env.CARP2_PLUGIN_DATA；
 * - 用户文件必须通过 ctx.fs 读写，宿主按当前登录用户的根目录校验路径与权限；
 * - 写操作做三重校验：同源 + 自定义请求头 + 进程内 CSRF token（见 checkWrite）。
 */
import { randomBytes } from "node:crypto";

const PLUGIN_ID = "__ID__";
const csrfToken = randomBytes(24).toString("base64url");

function ok(data = {}) {
  return { ok: true, ...data };
}

function fail(message, code = "error") {
  return { ok: false, code, error: String(message || "未知错误") };
}

function hostOf(value) {
  if (!value) return "";
  try {
    return new URL(value).host;
  } catch {
    return "";
  }
}

/** 宿主只转发少量请求头；插件自己再做来源、标记和 token 三重校验。 */
function checkWrite(headers) {
  const h = headers && typeof headers === "object" ? headers : {};
  const expectedHost = String(h["x-forwarded-host"] || h.host || "").trim();
  const originHost = hostOf(h.origin) || hostOf(h.referer);
  if (!expectedHost || !originHost || originHost !== expectedHost) return fail("请求来源校验失败", "csrf");
  if (h["x-carp2-plugin"] !== PLUGIN_ID) return fail("缺少插件请求标记", "csrf");
  if (h["x-carp2-csrf"] !== csrfToken) return fail("请求令牌无效，请刷新页面后重试", "csrf");
  return ok();
}

const BAD_NAME = /[\\/:*?"<>|]/;

function folderNameOf(raw) {
  const name = String(raw || "").trim();
  if (!name || name.length > 40) return "";
  if (name === "." || name === ".." || name.startsWith(".")) return "";
  if (BAD_NAME.test(name)) return "";
  if ([...name].some((ch) => ch.charCodeAt(0) < 32)) return "";
  return name;
}

export function activate(ctx) {
  ctx.log("info", "__NAME__ 已加载");

  ctx.http.get("/summary", async (_c, req) => {
    const limit = Math.max(1, Math.min(Number(ctx.settings.maxEntries) || 50, 200));
    const entries = await ctx.fs.list("");
    const visible = entries
      .slice()
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, "zh") : a.kind === "dir" ? -1 : 1))
      .slice(0, limit)
      .map((entry) => ({ name: entry.name, kind: entry.kind, size: entry.size, mtime: entry.mtime }));
    return ok({
      greeting: String(ctx.settings.greeting || ""),
      user: req.user.username,
      entries: visible,
      total: entries.length,
      truncated: entries.length > visible.length,
      csrfToken,
    });
  });

  ctx.http.post("/folders", async (_c, req) => {
    const guard = checkWrite(req.headers);
    if (!guard.ok) return guard;
    const name = folderNameOf(req.body && req.body.name);
    if (!name) return fail("文件夹名不合法", "bad_request");
    const entries = await ctx.fs.list("");
    if (entries.some((entry) => entry.name === name)) return fail("同名文件或文件夹已存在", "name_exists");
    await ctx.fs.mkdir(name);
    return ok({ path: name });
  });

  return {
    deactivate() {
      ctx.log("info", "__NAME__ 已卸载");
    },
  };
}
