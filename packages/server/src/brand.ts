import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrandFooterLink, BrandHomeCopy, BrandI18nOverride, BrandPublic } from "@carp2/shared";
import { z } from "zod";
import type { AppDeps } from "./context.js";
import { HttpError } from "./http/respond.js";

export type BrandColorMode = "system" | "light" | "dark";
export type BrandImageKind = "logo-light" | "logo-dark" | "favicon";

export interface BrandData {
  version: number;
  siteName: { zh: string; en: string };
  tagline: { zh: string; en: string };
  footer: string;
  footerEn: string;
  footerLinks: BrandFooterLink[];
  /** 8 个内置色名，或 #rrggbb 自定义色。 */
  accent: string;
  colorMode: BrandColorMode;
  logoLight: string | null;
  logoDark: string | null;
  favicon: string | null;
  /** 绑定域名（可选，不含协议）。 */
  domain: string;
  /** 登录/主页文案。 */
  home: BrandHomeCopy;
  /** 登录/主页文案（英文）。 */
  homeEn: BrandHomeCopy;
  /** 来自 i18n-override.json 的词条覆盖（不写入 brand.json）。 */
  i18nOverride: BrandI18nOverride;
  updatedAt: string;
}

export interface BrandMetaInput {
  version: number;
  siteName: { zh: string; en: string };
  tagline: { zh: string; en: string };
  footer: string;
  footerEn?: string;
  footerLinks?: BrandFooterLink[];
  accent: string;
  colorMode: BrandColorMode;
  domain?: string;
  home?: {
    kicker?: string;
    title?: string;
    subtitle?: string;
    cta?: string;
    ctaHint?: string;
    stripTitle?: string;
    stripText?: string;
    features?: Array<{ title?: string; hint?: string }>;
  };
  homeEn?: {
    kicker?: string;
    title?: string;
    subtitle?: string;
    cta?: string;
    ctaHint?: string;
    stripTitle?: string;
    stripText?: string;
    features?: Array<{ title?: string; hint?: string }>;
  };
}

/** 内置主题色名，与前端 html[data-accent] 一一对应。 */
export const ACCENT_NAMES = [
  "blue",
  "teal",
  "violet",
  "indigo",
  "emerald",
  "amber",
  "rose",
  "slate",
] as const;

const IMAGE_LIMITS: Record<BrandImageKind, number> = {
  "logo-light": 512 * 1024,
  "logo-dark": 512 * 1024,
  favicon: 64 * 1024,
};

const IMAGE_KINDS: BrandImageKind[] = ["logo-light", "logo-dark", "favicon"];
const ASSET_NAME = /^(logo-light|logo-dark|favicon)-[0-9a-f]{10}\.(png|jpg|webp|ico)$/;

/** 品牌词条覆盖文件：与 brand.json 同目录，单独维护，不随品牌保存被覆写。 */
const OVERRIDE_FILE = "i18n-override.json";

const overrideValue = z.string().max(500);
const overrideRecord = z
  .record(z.string().min(1).max(120), overrideValue)
  .refine((entries) => Object.keys(entries).length <= 500, { message: "词条覆盖过多" });
const overrideSchema = z.object({
  "zh-CN": overrideRecord.optional(),
  en: overrideRecord.optional(),
});

interface ImageInfo {
  ext: "png" | "jpg" | "webp" | "ico";
  mime: string;
}

const cache = new Map<string, { mtimeMs: number; size: number; data: BrandData }>();

export function brandDir(deps: AppDeps): string {
  return path.join(deps.dataDir, "brand");
}

function brandFile(deps: AppDeps): string {
  return path.join(brandDir(deps), "brand.json");
}

export function defaultBrand(deps: AppDeps): BrandData {
  return {
    version: 1,
    siteName: { zh: "本站", en: "This Site" },
    tagline: { zh: "留一处安静的地方", en: "A quiet place for what matters" },
    footer: "本站 · 留一处安静的地方",
    footerEn: "This Site · A quiet place for what matters",
    footerLinks: [],
    accent: deps.config.site.themeColor,
    colorMode: deps.config.site.colorMode,
    logoLight: null,
    logoDark: null,
    favicon: null,
    domain: "",
    home: withHomeDefaults(),
    homeEn: withHomeDefaults(),
    i18nOverride: {},
    updatedAt: new Date(0).toISOString(),
  };
}

function overrideFile(deps: AppDeps): string {
  return path.join(brandDir(deps), OVERRIDE_FILE);
}

/**
 * 读取品牌词条覆盖。文件缺失、JSON 非法或结构不符合 schema 时降级为空对象，
 * 只记一条 warn，不影响站点启动；格式见 docs/M3-拆解计划.md §5。
 */
export async function readI18nOverride(deps: AppDeps): Promise<BrandI18nOverride> {
  const file = overrideFile(deps);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      deps.log.warn("读取品牌词条覆盖失败，已忽略", err);
    }
    return {};
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (err) {
    deps.log.warn("品牌词条覆盖不是合法 JSON，已忽略", err);
    return {};
  }
  const parsed = overrideSchema.safeParse(value);
  if (!parsed.success) {
    deps.log.warn("品牌词条覆盖格式不合法，已忽略", parsed.error.issues);
    return {};
  }
  const data: BrandI18nOverride = {};
  if (parsed.data["zh-CN"]) data["zh-CN"] = parsed.data["zh-CN"];
  if (parsed.data.en) data.en = parsed.data.en;
  return data;
}

export async function loadBrand(deps: AppDeps): Promise<BrandData> {
  const i18nOverride = await readI18nOverride(deps);
  const file = brandFile(deps);
  try {
    const st = await stat(file);
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      return { ...hit.data, i18nOverride };
    }
    let parsed: Omit<BrandData, "i18nOverride">;
    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("brand.json 不是对象");
      parsed = raw as Omit<BrandData, "i18nOverride">;
    } catch (err) {
      cache.delete(file);
      deps.log.warn("品牌配置损坏，已回退默认品牌", err);
      return { ...defaultBrand(deps), i18nOverride };
    }
    // 旧版 brand.json 没有 footerEn：用默认英文页脚补齐，避免英文界面显示中文。
    const data: BrandData = {
      ...parsed,
      footer: parsed.footer ?? "",
      footerEn: parsed.footerEn ?? "",
      footerLinks: parsed.footerLinks ?? [],
      domain: parsed.domain ?? "",
      home: withHomeDefaults(parsed.home),
      homeEn: withHomeDefaults(parsed.homeEn),
      i18nOverride,
    };
    cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
    return data;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...defaultBrand(deps), i18nOverride };
    }
    throw err;
  }
}

async function persist(deps: AppDeps, brand: BrandData): Promise<BrandData> {
  await mkdir(brandDir(deps), { recursive: true });
  const file = brandFile(deps);
  const data: BrandData = { ...brand, updatedAt: new Date().toISOString() };
  // i18nOverride 单独存放在 i18n-override.json，不写进 brand.json。
  const stored: Omit<BrandData, "i18nOverride"> = {
    version: data.version,
    siteName: data.siteName,
    tagline: data.tagline,
    footer: data.footer,
    footerEn: data.footerEn,
    footerLinks: data.footerLinks,
    accent: data.accent,
    colorMode: data.colorMode,
    logoLight: data.logoLight,
    logoDark: data.logoDark,
    favicon: data.favicon,
    domain: data.domain,
    home: data.home,
    homeEn: data.homeEn,
    updatedAt: data.updatedAt,
  };
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  await writeFile(tmp, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
  await rename(tmp, file);
  cache.delete(file);
  return data;
}

function cleanOptional(value: string | undefined, max: number, label: string): string {
  const text = (value ?? "").trim();
  if (text.length > max) throw new HttpError(400, "bad_request", `${label}不能超过 ${max} 个字符`);
  return text;
}

function normalizeFooterLinks(value: BrandFooterLink[]): BrandFooterLink[] {
  if (!Array.isArray(value)) throw new HttpError(400, "bad_request", "页脚外链格式不正确");
  if (value.length > 8) throw new HttpError(400, "bad_request", "页脚外链最多 8 条");
  return value
    .map((item) => ({
      label: typeof item.label === "string" ? item.label.trim() : "",
      url: typeof item.url === "string" ? item.url.trim() : "",
    }))
    .filter((item) => item.label || item.url)
    .map((item) => {
      if (!/^https?:\/\//i.test(item.url)) {
        throw new HttpError(400, "bad_request", "页脚外链需以 http:// 或 https:// 开头");
      }
      if (item.url.length > 500) throw new HttpError(400, "bad_request", "页脚外链地址不能超过 500 个字符");
      if (item.label.length > 40) throw new HttpError(400, "bad_request", "页脚外链名称不能超过 40 个字符");
      return item;
    });
}

export function normalizeDomain(value: string): string {
  const text = value.trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
  if (!text) return "";
  if (text.length > 255) throw new HttpError(400, "bad_request", "绑定域名不能超过 255 个字符");
  if (!/^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(text)) {
    throw new HttpError(400, "bad_request", "绑定域名格式不正确（例：files.example.com）");
  }
  return text;
}

/** 补齐旧版 brand.json 缺失的首页文案字段。 */
function withHomeDefaults(copy?: Partial<BrandHomeCopy> | null): BrandHomeCopy {
  const features = (copy?.features ?? []).slice(0, 3).map((item) => ({ title: item?.title ?? "", hint: item?.hint ?? "" }));
  while (features.length < 3) features.push({ title: "", hint: "" });
  return {
    kicker: copy?.kicker ?? "",
    title: copy?.title ?? "",
    subtitle: copy?.subtitle ?? "",
    cta: copy?.cta ?? "",
    ctaHint: copy?.ctaHint ?? "",
    stripTitle: copy?.stripTitle ?? "",
    stripText: copy?.stripText ?? "",
    features,
  };
}

function normalizeHome(input: BrandMetaInput["home"] | undefined, current: BrandHomeCopy): BrandHomeCopy {
  if (!input) return current;
  const features = (input.features ?? []).slice(0, 3).map((item) => ({
    title: cleanOptional(item.title, 40, "功能标题"),
    hint: cleanOptional(item.hint, 80, "功能说明"),
  }));
  while (features.length < 3) features.push({ title: "", hint: "" });
  return {
    kicker: cleanOptional(input.kicker, 40, "首页小标题"),
    title: cleanOptional(input.title, 60, "主页大标题"),
    subtitle: cleanOptional(input.subtitle, 120, "主页副标题"),
    cta: cleanOptional(input.cta, 30, "首页按钮文案"),
    ctaHint: cleanOptional(input.ctaHint, 120, "首页按钮说明"),
    stripTitle: cleanOptional(input.stripTitle, 60, "首页横幅标题"),
    stripText: cleanOptional(input.stripText, 160, "首页横幅说明"),
    features,
  };
}

function normalizeAccent(value: string): string {
  const text = value.trim().toLowerCase();
  if ((ACCENT_NAMES as readonly string[]).includes(text)) return text;
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  throw new HttpError(400, "bad_request", "主题色需为内置色名或 #rrggbb");
}

export async function updateBrandMeta(deps: AppDeps, input: BrandMetaInput): Promise<BrandData> {
  const current = await loadBrand(deps);
  if (input.version !== current.version) {
    throw new HttpError(409, "brand_conflict", "品牌配置已被其他窗口修改，请刷新后重试");
  }
  const next: BrandData = {
    ...current,
    version: current.version + 1,
    siteName: {
      zh: cleanOptional(input.siteName.zh, 40, "站点名（中文）"),
      en: cleanOptional(input.siteName.en, 40, "站点名（英文）"),
    },
    tagline: {
      zh: cleanOptional(input.tagline.zh, 80, "副标题（中文）"),
      en: cleanOptional(input.tagline.en, 80, "副标题（英文）"),
    },
    footer: cleanOptional(input.footer, 120, "页脚文案"),
    footerEn: cleanOptional(input.footerEn, 120, "页脚文案（英文）"),
    footerLinks: normalizeFooterLinks(input.footerLinks ?? current.footerLinks),
    accent: normalizeAccent(input.accent),
    colorMode: input.colorMode,
    domain: normalizeDomain(input.domain ?? current.domain),
    home: normalizeHome(input.home, current.home),
    homeEn: normalizeHome(input.homeEn, current.homeEn),
  };
  return persist(deps, next);
}

function detectImage(bytes: Buffer): ImageInfo | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: "png", mime: "image/png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) {
    return { ext: "ico", mime: "image/x-icon" };
  }
  return null;
}

function imageField(kind: BrandImageKind): "logoLight" | "logoDark" | "favicon" {
  if (kind === "logo-light") return "logoLight";
  if (kind === "logo-dark") return "logoDark";
  return "favicon";
}

export function imageLimit(kind: BrandImageKind): number {
  return IMAGE_LIMITS[kind] ?? 0;
}

export async function saveBrandImage(
  deps: AppDeps,
  kind: BrandImageKind,
  bytes: Buffer,
): Promise<BrandData> {
  if (!IMAGE_KINDS.includes(kind)) throw new HttpError(400, "bad_request", "未知的图片类型");
  if (bytes.length === 0) throw new HttpError(400, "bad_request", "文件为空");
  if (bytes.length > imageLimit(kind)) {
    throw new HttpError(413, "payload_too_large", `图片不能超过 ${Math.round(imageLimit(kind) / 1024)} KB`);
  }
  const info = detectImage(bytes);
  if (!info) throw new HttpError(400, "bad_request", "只支持 PNG、JPEG、WebP 图片（favicon 可用 ICO）");
  if (kind === "favicon" && info.ext !== "png" && info.ext !== "ico") {
    throw new HttpError(400, "bad_request", "favicon 只支持 PNG 或 ICO");
  }
  if (kind !== "favicon" && info.ext === "ico") {
    throw new HttpError(400, "bad_request", "Logo 只支持 PNG、JPEG、WebP");
  }

  const current = await loadBrand(deps);
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
  const file = `${kind}-${hash}.${info.ext}`;
  await mkdir(brandDir(deps), { recursive: true });
  await writeFile(path.join(brandDir(deps), file), bytes);

  const field = imageField(kind);
  const previous = current[field];
  const next: BrandData = { ...current, version: current.version + 1, [field]: file };
  const saved = await persist(deps, next);
  if (previous && previous !== file) {
    await rm(path.join(brandDir(deps), previous), { force: true });
  }
  return saved;
}

export async function removeBrandImage(deps: AppDeps, kind: BrandImageKind): Promise<BrandData> {
  if (!IMAGE_KINDS.includes(kind)) throw new HttpError(400, "bad_request", "未知的图片类型");
  const current = await loadBrand(deps);
  const field = imageField(kind);
  const previous = current[field];
  if (!previous) return current;
  const next: BrandData = { ...current, version: current.version + 1, [field]: null };
  const saved = await persist(deps, next);
  await rm(path.join(brandDir(deps), previous), { force: true });
  return saved;
}

export async function resetBrand(deps: AppDeps): Promise<BrandData> {
  // 恢复默认只重置品牌数据与图片；部署方维护的词条覆盖保留。
  const i18nOverride = await readI18nOverride(deps);
  await rm(brandDir(deps), { recursive: true, force: true });
  cache.delete(brandFile(deps));
  if (Object.keys(i18nOverride).length > 0) {
    await mkdir(brandDir(deps), { recursive: true });
    await writeFile(
      overrideFile(deps),
      `${JSON.stringify(i18nOverride, null, 2)}\n`,
      "utf8",
    );
  }
  return { ...defaultBrand(deps), i18nOverride };
}

export function brandAssetUrl(file: string | null): string | null {
  return file ? `/brand-assets/${file}` : null;
}

export function toPublicBrand(brand: BrandData, language: "zh-CN" | "en-US"): BrandPublic {
  const lang = language === "en-US" ? "en" : "zh";
  return {
    version: brand.version,
    siteName: brand.siteName[lang],
    tagline: brand.tagline[lang],
    footer: brand.footer,
    footerEn: brand.footerEn,
    footerLinks: brand.footerLinks,
    accent: brand.accent,
    colorMode: brand.colorMode,
    logoLightUrl: brandAssetUrl(brand.logoLight),
    logoDarkUrl: brandAssetUrl(brand.logoDark),
    faviconUrl: brandAssetUrl(brand.favicon),
    domain: brand.domain,
    home: brand.home,
    homeEn: brand.homeEn,
  };
}

const ASSET_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  ico: "image/x-icon",
};

export async function readBrandAsset(
  deps: AppDeps,
  fileName: string,
): Promise<{ body: Buffer; mime: string } | null> {
  if (!ASSET_NAME.test(fileName)) return null;
  const dir = brandDir(deps);
  const abs = path.join(dir, fileName);
  if (!abs.startsWith(dir + path.sep)) return null;
  try {
    const body = await readFile(abs);
    const ext = fileName.split(".").pop() ?? "";
    return { body, mime: ASSET_MIME[ext] ?? "application/octet-stream" };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** 测试/诊断用：列出品牌目录中的资源文件。 */
export async function listBrandAssets(deps: AppDeps): Promise<string[]> {
  try {
    return (await readdir(brandDir(deps))).filter((name) => ASSET_NAME.test(name));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}
