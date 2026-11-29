import { createI18n } from "vue-i18n";
import { readBoot } from "../boot";
import { en } from "./en";
import { zhCN, type MessageSchema } from "./zh-CN";

/** localStorage 中保存语言的键。 */
export const LOCALE_STORAGE_KEY = "carp2.lang";

export type AppLocale = "zh-CN" | "en";

type MessageTree = Record<string, unknown>;

/**
 * 把品牌覆盖（扁平的 "nav.files" 键）合并到词条表。
 * 只覆盖已存在的字符串词条，避免品牌文件把结构改坏或注入任意新 key。
 */
function applyOverrides(messages: MessageSchema, overrides: unknown): MessageSchema {
  if (!overrides || typeof overrides !== "object") return messages;
  for (const [key, value] of Object.entries(overrides as Record<string, unknown>)) {
    if (typeof value !== "string") continue;
    const path = key.split(".").filter((part) => part.length > 0);
    if (path.length === 0) continue;
    let node: MessageTree = messages as unknown as MessageTree;
    let reachable = true;
    for (const part of path.slice(0, -1)) {
      const next = node[part];
      if (typeof next !== "object" || next === null) {
        reachable = false;
        break;
      }
      node = next as MessageTree;
    }
    if (!reachable) continue;
    const leaf = path[path.length - 1];
    if (typeof node[leaf] === "string") node[leaf] = value;
  }
  return messages;
}

function isAppLocale(value: unknown): value is AppLocale {
  return value === "zh-CN" || value === "en";
}

/** 把服务端/浏览器语言标签归一化为应用内语言。 */
export function normalizeLocale(value: string | null | undefined): AppLocale | null {
  if (!value) return null;
  const tag = value.toLowerCase();
  if (tag === "en" || tag.startsWith("en-")) return "en";
  if (tag === "zh" || tag.startsWith("zh-")) return "zh-CN";
  return null;
}

/** localStorage → 服务端注入语言 → 浏览器语言 → 默认中文。 */
function detectLocale(): AppLocale {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isAppLocale(stored)) return stored;
  } catch {
    /* 隐私模式下 localStorage 可能不可用 */
  }
  const fromBoot = normalizeLocale(readBoot().language);
  if (fromBoot) return fromBoot;
  if (typeof navigator !== "undefined") {
    const candidates = [navigator.language, ...(navigator.languages ?? [])];
    if (candidates.some((lang) => typeof lang === "string" && lang.toLowerCase().startsWith("en"))) {
      return "en";
    }
  }
  return "zh-CN";
}

/** 品牌词条覆盖：{"zh-CN":{"nav.files":"..."},"en":{...}}，优先于内置词条。 */
const bootOverrides: unknown = readBoot().i18nOverride;

export const messages: Record<AppLocale, MessageSchema> = {
  "zh-CN": applyOverrides(structuredClone(zhCN), (bootOverrides as Record<string, unknown> | undefined)?.["zh-CN"]),
  en: applyOverrides(structuredClone(en), (bootOverrides as Record<string, unknown> | undefined)?.en),
};

export const i18n = createI18n({
  legacy: false,
  locale: detectLocale(),
  fallbackLocale: "zh-CN",
  messages,
});

function applyDocumentLang(locale: AppLocale): void {
  if (typeof document !== "undefined") document.documentElement.lang = locale;
}

applyDocumentLang(i18n.global.locale.value as AppLocale);

/** 切换语言：立即生效、写入 localStorage，并更新 <html lang>。 */
export function setLocale(locale: AppLocale): void {
  i18n.global.locale.value = locale;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    /* localStorage 不可用时仅本次会话生效 */
  }
  applyDocumentLang(locale);
}

/** 用错误码查本地化文案；没有对应词条时回退到服务端 message。 */
export function translateApiError(code: string, fallback: string): string {
  if (code === "bad_request" && fallback) return fallback;
  const key = `errors.${code}`;
  if (i18n.global.te(key)) {
    const text = i18n.global.t(key);
    if (typeof text === "string" && text.length > 0) return text;
  }
  return fallback;
}
