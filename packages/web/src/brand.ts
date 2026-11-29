import type { BrandPublic } from "@carp2/shared";
import { getStoredAccent } from "./prefs";

export const ACCENT_CHOICES = [
  "blue",
  "teal",
  "violet",
  "indigo",
  "emerald",
  "rose",
  "amber",
  "slate",
] as const;

const ACCENT_NAMES = new Set<string>(ACCENT_CHOICES);

function emptyHomeCopy(): BrandPublic["home"] {
  return {
    kicker: "",
    title: "",
    subtitle: "",
    cta: "",
    ctaHint: "",
    stripTitle: "",
    stripText: "",
    features: [{ title: "", hint: "" }, { title: "", hint: "" }, { title: "", hint: "" }],
  };
}

export const FALLBACK_BRAND: BrandPublic = {
  version: 1,
  siteName: "本站",
  tagline: "留一处安静的地方",
  footer: "留一处安静的地方",
  footerEn: "A quiet place for what matters",
  footerLinks: [],
  accent: "violet",
  colorMode: "system",
  logoLightUrl: null,
  logoDarkUrl: null,
  faviconUrl: null,
  domain: "",
  home: emptyHomeCopy(),
  homeEn: emptyHomeCopy(),
};

/** 读取服务端注入的品牌信息。 */
export function readBrand(): BrandPublic {
  return window.__CARP2_BOOT__?.brand ?? FALLBACK_BRAND;
}

export function isNamedAccent(accent: string): boolean {
  return ACCENT_NAMES.has(accent);
}

/** 站点品牌色；本机若选过主题色，则以本机为准。 */
export function effectiveAccent(brandAccent: string): string {
  const stored = getStoredAccent();
  if (stored && isNamedAccent(stored)) return stored;
  return brandAccent;
}

/**
 * 把品牌应用为 CSS 变量：
 * - 内置 8 色走 html[data-accent]，与 styles.css 的定义对应；
 * - 自定义 #rrggbb 直接用 color-mix 派生深浅两档。
 */
export function applyBrand(brand: BrandPublic): void {
  const root = document.documentElement;
  const accent = effectiveAccent(brand.accent);
  if (isNamedAccent(accent)) {
    root.dataset.accent = accent;
    root.style.removeProperty("--accent");
    root.style.removeProperty("--accent-strong");
    root.style.removeProperty("--accent-soft");
  } else {
    delete root.dataset.accent;
    root.style.setProperty("--accent", brand.accent);
    root.style.setProperty("--accent-strong", `color-mix(in srgb, ${brand.accent} 82%, #000)`);
    root.style.setProperty("--accent-soft", `color-mix(in srgb, ${brand.accent} 12%, #fff)`);
  }
  root.dataset.mode = brand.colorMode;
  document.title = brand.siteName || FALLBACK_BRAND.siteName;
  syncFavicon(brand);
}

/** 站点图标：品牌设置里的 favicon 优先，其次用浅色 Logo，保持全站一致。 */
function syncFavicon(brand: BrandPublic): void {
  const href = brand.faviconUrl || brand.logoLightUrl || brand.logoDarkUrl;
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!href) {
    link?.remove();
    return;
  }
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  link.type = brand.faviconUrl && /.ico($|\?)/i.test(brand.faviconUrl) ? "image/x-icon" : "image/png";
  link.href = href;
}
