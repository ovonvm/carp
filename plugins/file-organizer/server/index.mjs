/**
 * 文件整理助手服务端。
 *
 * 只做一件事：把当前目录里的文件按扩展名归类，移动到分类文件夹。
 * 文件读写全部走 ctx.fs（宿主能力层），插件进程本身拿不到用户目录。
 */
import { randomBytes } from "node:crypto";

const PLUGIN_ID = "file-organizer";
const csrfToken = randomBytes(24).toString("base64url");

/** 分类顺序即前端展示顺序；others 兜底。 */
const CATEGORIES = [
  { key: "images", label: "图片", exts: ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "heic", "heif", "avif", "tif", "tiff", "raw", "cr2", "nef", "arw", "dng"] },
  { key: "videos", label: "视频", exts: ["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "mpg", "mpeg", "ts", "m2ts"] },
  { key: "audio", label: "音频", exts: ["mp3", "flac", "wav", "aac", "ogg", "m4a", "wma", "ape", "opus"] },
  { key: "documents", label: "文档", exts: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv", "tsv", "epub", "mobi", "azw3", "rtf", "odt", "ods"] },
  { key: "archives", label: "压缩包", exts: ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "iso", "cab"] },
  { key: "code", label: "代码与配置", exts: ["js", "mjs", "cjs", "ts", "tsx", "jsx", "json", "yaml", "yml", "toml", "ini", "html", "css", "py", "java", "go", "rs", "c", "cpp", "h", "sh", "ps1", "bat"] },
  { key: "others", label: "其他", exts: [] },
];

const EXT_TO_KEY = new Map();
for (const category of CATEGORIES) {
  for (const ext of category.exts) EXT_TO_KEY.set(ext, category.key);
}

function ok(data = {}) {
  return { ok: true, ...data };
}

function fail(message, code = "error") {
  return { ok: false, code, error: String(message || "未知错误") };
}

function messageOf(err) {
  return err && err.message ? String(err.message) : String(err || "未知错误");
}

function codeOf(err) {
  return err && err.code ? String(err.code) : "error";
}

function hostOf(value) {
  if (!value) return "";
  try {
    return new URL(value).host;
  } catch {
    return "";
  }
}

/** 写操作三重校验：同源 + 插件标记 + 进程内 token。 */
function checkWrite(headers) {
  const h = headers && typeof headers === "object" ? headers : {};
  const expectedHost = String(h["x-forwarded-host"] || h.host || "").trim();
  const originHost = hostOf(h.origin) || hostOf(h.referer);
  if (!expectedHost || !originHost || originHost !== expectedHost) return fail("请求来源校验失败", "csrf");
  if (h["x-carp2-plugin"] !== PLUGIN_ID) return fail("缺少插件请求标记", "csrf");
  if (h["x-carp2-csrf"] !== csrfToken) return fail("请求令牌无效，请刷新页面后重试", "csrf");
  return ok();
}

/** 目录输入只接受用户根内的相对路径；空串表示根目录。返回 null 表示不合法。 */
function normalizeDir(raw) {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/\\/g, "/");
  if (cleaned === "" || cleaned === "." || cleaned === "/") return "";
  if (cleaned.startsWith("/") || /^[a-zA-Z]:/.test(cleaned)) return null;
  const parts = [];
  for (const part of cleaned.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }
  return parts.join("/");
}

function joinPath(dir, name) {
  return dir ? dir + "/" + name : name;
}

function extOf(name) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

function categoryOf(name) {
  return EXT_TO_KEY.get(extOf(name)) || "others";
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/** 扫描目录并分组；只读，不修改任何文件。 */
async function buildPlan(ctx, dir) {
  const includeHidden = Boolean(ctx.settings.includeHidden);
  const maxFiles = clamp(Math.floor(Number(ctx.settings.maxFiles) || 500), 20, 2000);
  const entries = await ctx.fs.list(dir);
  const files = entries
    .filter((entry) => entry && entry.kind === "file" && (includeHidden || !entry.name.startsWith(".")))
    .sort((a, b) => a.name.localeCompare(b.name, "zh"));
  const total = files.length;
  const chosen = files.slice(0, maxFiles);
  const buckets = new Map(CATEGORIES.map((category) => [category.key, { count: 0, bytes: 0, files: [] }]));
  for (const entry of chosen) {
    const bucket = buckets.get(categoryOf(entry.name));
    const size = Number(entry.size) || 0;
    bucket.count += 1;
    bucket.bytes += size;
    bucket.files.push({ name: entry.name, size, mtime: entry.mtime, ext: extOf(entry.name) });
  }
  const categories = CATEGORIES.map((category) => {
    const bucket = buckets.get(category.key);
    return { key: category.key, label: category.label, target: category.label, count: bucket.count, bytes: bucket.bytes, files: bucket.files };
  }).filter((category) => category.count > 0);
  return { total, scanned: chosen.length, truncated: total > maxFiles, categories };
}

/** 客户端回传的文件名必须是单段普通文件名，防止借快照做路径拼接。 */
function safeFileName(name) {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    name !== "." &&
    name !== ".." &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes(":") &&
    !name.includes("\0")
  );
}

/** 目标重名时追加 " (1)"、" (2)"，最多试 99 次。 */
async function freeName(ctx, dir, name) {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let candidate = name;
  for (let index = 1; index <= 99; index += 1) {
    const existing = await ctx.fs.stat(joinPath(dir, candidate));
    if (!existing) return candidate;
    candidate = base + " (" + index + ")" + ext;
  }
  return "";
}

export function activate(ctx) {
  ctx.log("info", "文件整理助手 已加载");

  ctx.http.get("/plan", async (_c, req) => {
    const raw = req && req.query ? req.query.path : "";
    const dir = normalizeDir(raw);
    if (dir === null) return fail("目录不合法：只支持当前用户根目录内的相对路径", "bad_request");
    try {
      const plan = await buildPlan(ctx, dir);
      return ok({ dir, ...plan, csrfToken, settings: { maxFiles: Number(ctx.settings.maxFiles) || 500, includeHidden: Boolean(ctx.settings.includeHidden) } });
    } catch (err) {
      return fail(messageOf(err), codeOf(err));
    }
  });

  ctx.http.post("/apply", async (_c, req) => {
    const guard = checkWrite(req.headers);
    if (!guard.ok) return guard;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const dir = normalizeDir(body.path);
    if (dir === null) return fail("目录不合法：只支持当前用户根目录内的相对路径", "bad_request");
    const keys = Array.isArray(body.keys) ? body.keys.map(String) : [];
    const selected = CATEGORIES.filter((category) => keys.includes(category.key));
    if (selected.length === 0) return fail("请至少选择一个分类", "bad_request");

    // 只执行用户确认过的文件快照，不重新扫描目录；否则预览后新增的文件会被误移动。
    if (!Array.isArray(body.files)) {
      return fail("缺少文件清单，请重新分析目录后再整理", "bad_request");
    }
    const wanted = new Map();
    for (const item of body.files.slice(0, 2000)) {
      if (!item || typeof item !== "object") continue;
      const name = typeof item.name === "string" ? item.name : "";
      if (!name || (!ctx.settings.includeHidden && name.startsWith("."))) continue;
      if (!safeFileName(name) || wanted.has(name)) continue;
      const size = Number(item.size);
      const mtime = typeof item.mtime === "string" ? item.mtime : "";
      if (!Number.isFinite(size) || size < 0 || !mtime) continue;
      const key = categoryOf(name);
      if (!keys.includes(key)) continue;
      wanted.set(name, { name, size, mtime, key });
    }
    if (wanted.size === 0) {
      return fail("没有可整理的选中文件，请重新分析目录", "bad_request");
    }

    const failed = [];
    const grouped = new Map();
    for (const file of wanted.values()) {
      try {
        const current = await ctx.fs.stat(joinPath(dir, file.name));
        if (!current || current.kind !== "file" || Number(current.size) !== file.size || current.mtime !== file.mtime) {
          failed.push({ name: file.name, code: "stale", error: "文件已变化，请重新分析目录" });
          continue;
        }
        const bucket = grouped.get(file.key) || [];
        bucket.push(file);
        grouped.set(file.key, bucket);
      } catch (err) {
        failed.push({ name: file.name, code: codeOf(err), error: messageOf(err) });
      }
    }

    const moved = [];
    const folders = [];
    for (const category of selected) {
      const files = grouped.get(category.key) || [];
      if (files.length === 0) continue;
      const target = joinPath(dir, category.label);
      try {
        await ctx.fs.mkdir(target);
      } catch (err) {
        for (const file of files) failed.push({ name: file.name, code: codeOf(err), error: messageOf(err) });
        continue;
      }
      folders.push(target);
      for (const file of files) {
        try {
          const destination = await freeName(ctx, target, file.name);
          if (!destination) {
            failed.push({ name: file.name, code: "name_exists", error: "同名文件过多，已跳过" });
            continue;
          }
          await ctx.fs.rename(joinPath(dir, file.name), joinPath(target, destination));
          moved.push(joinPath(target, destination));
        } catch (err) {
          // 单个文件失败不影响其余文件；失败项回传给前端展示。
          failed.push({ name: file.name, code: codeOf(err), error: messageOf(err) });
        }
      }
    }

    return ok({
      dir,
      moved: moved.length,
      failed,
      failedTotal: failed.length,
      folders,
      scanned: wanted.size,
      truncated: false,
    });
  });

  return {
    deactivate() {
      ctx.log("info", "文件整理助手 已卸载");
    },
  };
}
