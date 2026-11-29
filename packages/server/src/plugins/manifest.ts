import { lstat, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isValidRange, parseSemver, satisfiesRange } from "./semver.js";

/** 宿主实现的插件 SDK 版本；清单 engine 必须包含它。 */
export const PLUGIN_SDK_VERSION = "1.0.0";
const MANIFEST_MAX_BYTES = 64 * 1024;

export const PLUGIN_PERMISSIONS = [
  "fs:read",
  "fs:write",
  "ui:preview",
  "ui:float",
  "ui:style",
  "ui:menu",
  "http:route",
  "jobs",
  "media:probe",
] as const;
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

const settingSchema = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/),
  type: z.enum(["boolean", "number", "string", "select"]),
  options: z.array(z.object({ value: z.string().min(1).max(40), label: z.string().min(1).max(60) }).strict()).max(20).optional(),
  default: z.union([z.boolean(), z.number(), z.string()]),
  label: z.string().min(1).max(80),
  hint: z.string().max(200).optional(),
});

const navSchema = z
  .object({
    path: z.string().min(1).max(200),
    label: z.string().min(1).max(60),
    placement: z.enum(["sidebar", "topbar"]).default("sidebar"),
    adminOnly: z.boolean().optional(),
  })
  .strict();

const floatSchema = z
  .object({
    width: z.number().int().min(240).max(1600).default(360),
    height: z.number().int().min(120).max(1200).default(190),
    expandedHeight: z.number().int().min(160).max(1400).optional(),
    dockSlot: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).optional(),
    /** 允许拖动右下角缩放；仅浮窗桌面形态生效。 */
    resizable: z.boolean().default(false),
    minWidth: z.number().int().min(200).max(1600).optional(),
    minHeight: z.number().int().min(120).max(1200).optional(),
    maxWidth: z.number().int().min(240).max(2400).optional(),
    maxHeight: z.number().int().min(160).max(1800).optional(),
    /** 画面区宽高比（如 16 / 9）；缩放时按比例换算高度。 */
    aspectRatio: z.number().min(0.4).max(4).optional(),
    /** 点击窗口以外区域自动收进栏位（视频建议 false）。 */
    autoCollapse: z.boolean().default(true),
    /** 标题栏关闭按钮：collapse=收进栏位；stop=停止并关闭。 */
    closeMode: z.enum(["collapse", "stop"]).default("collapse"),
    /** 标题栏显示列表开关（音频）。 */
    listToggle: z.boolean().default(false),
  })
  .strict();

const viewerSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
    label: z.string().min(1).max(60),
    ext: z.array(z.string().regex(/^[a-z0-9]{1,12}$/)).min(1).max(50),
    entry: z.string().min(1).max(200),
    priority: z.number().int().min(0).max(1000).default(500),
    /** 绑定插件设置里的布尔键，关闭后不参与预览协商。 */
    setting: z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/).optional(),
    /** page：整页 iframe；float：宿主浮窗。 */
    surface: z.enum(["page", "float"]).default("page"),
    float: floatSchema.optional(),
    limits: z
      .object({ maxBytes: z.number().int().positive().optional() })
      .strict()
      .optional(),
    actions: z.array(z.enum(["open"])).max(1).default(["open"]),
  })
  .strict();

const clientSchema = z.union([
  z.string().min(1).max(200),
  z
    .object({
      entry: z.string().min(1).max(200),
      nav: z.array(navSchema).max(20).default([]),
      /** 可选皮肤样式入口：宿主可在插件 JS 之前把它注入首屏。 */
      skin: z
        .object({
          css: z.string().min(1).max(200),
        })
        .strict()
        .optional(),
    })
    .strict(),
]);

const manifestSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
    name: z.string().min(1).max(60),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    engine: z.string().min(1).max(80),
    description: z.string().max(280).optional(),
    author: z.string().max(80).optional(),
    server: z.string().min(1).max(200).optional(),
    client: clientSchema.optional(),
    assets: z.string().min(1).max(200).optional(),
    permissions: z.array(z.enum(PLUGIN_PERMISSIONS)).max(PLUGIN_PERMISSIONS.length).default([]),
    viewers: z.array(viewerSchema).max(20).default([]),
    defaultEnabled: z.boolean().default(false),
    preview: z
      .object({
        ext: z.array(z.string().regex(/^[a-z0-9]{1,12}$/)).min(1).max(50),
        priority: z.number().int().min(0).max(1000).default(100),
      })
      .strict()
      .optional(),
    // worker 是 1.x 的旧写法，统一映射成 process（子进程权限模型）。
    isolation: z.preprocess(
      (value) => (value === "worker" ? "process" : value),
      z.enum(["process", "none"]).default("process"),
    ),
    settings: z.array(settingSchema).max(50).default([]),
    // 仅这些设置键会随启动数据下发给客户端插件，避免把密码类设置暴露到页面。
    clientSettings: z.array(z.string().min(1).max(64)).max(20).default([]),
  })
  .superRefine((value, ctx) => {
    if (!parseSemver(value.version)) {
      ctx.addIssue({ code: "custom", message: "version 不是合法 semver" });
    }
    if (!isValidRange(value.engine)) {
      ctx.addIssue({ code: "custom", message: "engine 不是合法范围（示例：>=1.0.0 <2.0.0）" });
    }
    if (!value.permissions.includes("ui:float") && value.viewers.some((viewer) => viewer.surface === "float")) {
      ctx.addIssue({
        code: "custom",
        message: "声明 surface=float 的 viewer 需要 ui:float 权限",
      });
    }
    for (const viewer of value.viewers) {
      if (viewer.surface !== "float") continue;
      const float = viewer.float;
      const height = float?.height ?? 190;
      const expanded = float?.expandedHeight;
      if (expanded !== undefined && expanded <= height) {
        ctx.addIssue({
          code: "custom",
          message: `viewer ${viewer.id} 的 float.expandedHeight 必须大于 float.height`,
        });
      }
      if (float) {
        const limit = (label: string, a: number | undefined, b: number | undefined) => {
          if (a !== undefined && b !== undefined && a > b) {
            ctx.addIssue({ code: "custom", message: `viewer ${viewer.id} 的 float.${label} 不能大于上限` });
          }
        };
        limit("minWidth", float.minWidth, float.width);
        limit("width", float.width, float.maxWidth);
        limit("minHeight", float.minHeight, float.height);
        limit("height", float.height, float.maxHeight);
        if (float.minWidth !== undefined && float.maxWidth !== undefined && float.minWidth > float.maxWidth) {
          ctx.addIssue({ code: "custom", message: `viewer ${viewer.id} 的 float.minWidth 不能大于 maxWidth` });
        }
        if (float.minHeight !== undefined && float.maxHeight !== undefined && float.minHeight > float.maxHeight) {
          ctx.addIssue({ code: "custom", message: `viewer ${viewer.id} 的 float.minHeight 不能大于 maxHeight` });
        }
        if (float.resizable && float.aspectRatio === undefined) {
          ctx.addIssue({
            code: "custom",
            message: `viewer ${viewer.id} 的 float.resizable 需要同时声明 aspectRatio，否则缩放会拉伸画面`,
          });
        }
      }
    }
    const keys = new Set<string>();
    for (const item of value.settings) {
      if (keys.has(item.key)) {
        ctx.addIssue({ code: "custom", message: `settings 键重复：${item.key}` });
      }
      keys.add(item.key);
    }
  });

export type PluginManifest = z.infer<typeof manifestSchema>;

/** 前端入口相对路径（兼容 string 与 { entry, nav } 两种写法）。 */
export function pluginClientEntry(manifest: PluginManifest): string | null {
  const client = manifest.client;
  if (!client) return null;
  return typeof client === "string" ? client : client.entry;
}

/** 前端导航项；旧式 string client 没有导航。 */
export function pluginClientNav(manifest: PluginManifest): { path: string; label: string; placement: "sidebar" | "topbar"; adminOnly?: boolean }[] {
  const client = manifest.client;
  if (!client || typeof client === "string") return [];
  return client.nav;
}

/** 皮肤样式入口；未来皮肤插件通过 client.skin.css 声明即可参与首屏预加载。 */
export function pluginClientSkinCss(manifest: PluginManifest): string | null {
  const client = manifest.client;
  if (!client || typeof client === "string") return null;
  return client.skin?.css ?? null;
}

export interface ManifestResult {
  ok: boolean;
  manifest?: PluginManifest;
  errors: string[];
}

/** 把清单里的相对路径限制在插件目录内；拒绝绝对路径、盘符与 `..`。 */
async function resolveInside(root: string, relative: string, label: string): Promise<string> {
  if (path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative) || relative.startsWith("\\\\")) {
    throw new Error(`${label} 必须是插件目录内的相对路径`);
  }
  const rootReal = await realpath(root);
  const rel = path.relative(rootReal, path.resolve(rootReal, relative));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`${label} 越出了插件目录`);
  }
  const info = await lstat(path.join(rootReal, relative));
  if (info.isSymbolicLink()) throw new Error(`${label} 不能是符号链接`);
  return path.join(rootReal, relative);
}

export async function readPluginManifest(dir: string): Promise<ManifestResult> {
  const errors: string[] = [];
  let raw: string;
  try {
    const info = await stat(path.join(dir, "plugin.json"));
    if (!info.isFile()) return { ok: false, errors: ["plugin.json 不是文件"] };
    if (info.size > MANIFEST_MAX_BYTES) return { ok: false, errors: ["plugin.json 超过 64KB"] };
    raw = await readFile(path.join(dir, "plugin.json"), "utf8");
  } catch {
    return { ok: false, errors: ["缺少 plugin.json"] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, errors: [`plugin.json 不是合法 JSON：${(err as Error).message}`] };
  }

  const result = manifestSchema.safeParse(parsed);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const where = issue.path.join(".") || "plugin.json";
      errors.push(`${where}: ${issue.message}`);
    }
    return { ok: false, errors };
  }
  const manifest = result.data;
  const dirName = path.basename(dir);
  if (manifest.id !== dirName) errors.push(`id "${manifest.id}" 与目录名 "${dirName}" 不一致`);
  if (!satisfiesRange(PLUGIN_SDK_VERSION, manifest.engine)) {
    errors.push(`engine "${manifest.engine}" 不满足宿主 SDK ${PLUGIN_SDK_VERSION}`);
  }

  for (const [key, label] of [["server", "server"]] as const) {
    const relative = manifest[key];
    if (!relative) continue;
    try {
      const resolved = await resolveInside(dir, relative, label);
      const info = await lstat(resolved);
      if (!info.isFile()) errors.push(`${label} 指向的不是文件：${relative}`);
    } catch (err) {
      errors.push(`${label}: ${(err as Error).message}`);
    }
  }
  const entry = pluginClientEntry(manifest);
  if (entry) {
    try {
      const resolved = await resolveInside(dir, entry, "client");
      const info = await lstat(resolved);
      if (!info.isFile()) errors.push(`client 指向的不是文件：${entry}`);
    } catch (err) {
      errors.push(`client: ${(err as Error).message}`);
    }
    for (const nav of pluginClientNav(manifest)) {
      try {
        const resolved = await resolveInside(dir, nav.path, `client.nav ${nav.label}`);
        const info = await lstat(resolved);
        if (!info.isFile()) errors.push(`导航项不是文件：${nav.path}`);
        else if (!nav.path.toLowerCase().endsWith(".html")) errors.push(`导航项必须是 .html：${nav.path}`);
        if (!nav.path.toLowerCase().endsWith(".html")) continue;
      } catch (err) {
        errors.push(`导航项 ${nav.path}: ${(err as Error).message}`);
      }
    }
    const skinCss = pluginClientSkinCss(manifest);
    if (skinCss) {
      try {
        const resolved = await resolveInside(dir, skinCss, "client.skin.css");
        const info = await lstat(resolved);
        if (!info.isFile()) errors.push(`皮肤样式不是文件：${skinCss}`);
        else if (!skinCss.toLowerCase().endsWith(".css")) errors.push(`皮肤样式必须是 .css：${skinCss}`);
      } catch (err) {
        errors.push(`client.skin.css: ${(err as Error).message}`);
      }
    }
  }
  for (const viewer of manifest.viewers) {
    try {
      const resolved = await resolveInside(dir, viewer.entry, `viewer ${viewer.id}`);
      const info = await lstat(resolved);
      if (!info.isFile()) errors.push(`viewer ${viewer.id} 指向的不是文件：${viewer.entry}`);
      if (!viewer.entry.toLowerCase().endsWith(".html")) {
        errors.push(`viewer ${viewer.id} 入口必须是 .html：${viewer.entry}`);
      }
    } catch (err) {
      errors.push(`viewer ${viewer.id}: ${(err as Error).message}`);
    }
  }
  if (manifest.assets) {
    try {
      const resolved = await resolveInside(dir, manifest.assets, "assets");
      const info = await lstat(resolved);
      if (!info.isDirectory()) errors.push(`assets 指向的不是目录：${manifest.assets}`);
    } catch (err) {
      errors.push(`assets: ${(err as Error).message}`);
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, manifest, errors };
}
