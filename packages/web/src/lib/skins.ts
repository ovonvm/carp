import { reactive, ref } from "vue";
import { DEFAULT_SKIN_DAYS } from "@carp2/shared";

/** 皮肤挂载上下文：stage 是固定在界面内容之下的装饰层。 */
export interface SkinContext {
  /** 空的全屏装饰层，插件可放入 canvas / svg / DOM。 */
  stage: HTMLElement;
  /** 随皮肤卸载而 abort，适合绑定事件与定时器。 */
  signal: AbortSignal;
  /** 当前浅色/深色；system 模式会按系统偏好解析。 */
  mode: "light" | "dark";
  /** 系统是否要求减少动效。 */
  reducedMotion: boolean;
}

/** 可由插件注册的皮肤；css 为空时也可以只靠 JS 装饰。 */
export interface SkinDef {
  id: string;
  label: string;
  css: string | null;
  pluginId: string;
  builtin?: boolean;
  preview?: { bg?: string; surface?: string; accent?: string };
  /** 可选 JS 生命周期；返回值会在切走/卸载时调用。 */
  mount?: (ctx: SkinContext) => void | (() => void);
}

export const SKIN_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type SkinWeekday = (typeof SKIN_WEEKDAYS)[number];

/** 七日皮肤默认顺序由共享层定义，服务端首屏与客户端使用同一份。 */
export { DEFAULT_SKIN_DAYS };

export interface SkinRotation {
  enabled: boolean;
  days: Record<SkinWeekday, string>;
}

const STORAGE_KEY = "carp2.skin";
const ROTATION_KEY = "carp2.skin.rotation";
const LINK_ID = "carp2-skin-css";
const STAGE_ID = "carp2-skin-stage";

export const builtinSkin: SkinDef = {
  id: "base",
  label: "素白",
  css: null,
  pluginId: "",
  builtin: true,
  preview: { bg: "#f7f7f9", surface: "#ffffff", accent: "#52525b" },
};

/** 已注册的皮肤，第一项永远是内置皮肤。 */
export const skins = reactive<SkinDef[]>([builtinSkin]);
export const activeSkinId = ref<string>(readStored());
export const skinRotation = reactive<SkinRotation>(readRotation());

let activeCleanup: (() => void) | null = null;
let activeController: AbortController | null = null;
let cssReady: Promise<void> = Promise.resolve();
let resolveCssReady: (() => void) | null = null;

function readStored(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || builtinSkin.id;
  } catch {
    return builtinSkin.id;
  }
}

function isWeekday(value: unknown): value is SkinWeekday {
  return typeof value === "string" && (SKIN_WEEKDAYS as readonly string[]).includes(value);
}

function normalizeDays(input: unknown): Record<SkinWeekday, string> {
  const days: Record<SkinWeekday, string> = { ...DEFAULT_SKIN_DAYS };
  if (!input || typeof input !== "object") return days;
  for (const day of SKIN_WEEKDAYS) {
    const value = (input as Record<string, unknown>)[day];
    if (typeof value === "string" && value.trim()) days[day] = value.trim();
  }
  return days;
}

function readRotation(): SkinRotation {
  try {
    const raw = localStorage.getItem(ROTATION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { enabled?: unknown; days?: unknown };
      return {
        enabled: parsed.enabled === true,
        days: normalizeDays(parsed.days),
      };
    }
    // 兼容旧版本：已经选过固定皮肤的用户，不强行改成每日轮换。
    const migrated = localStorage.getItem(STORAGE_KEY);
    return {
      enabled: !migrated,
      days: { ...DEFAULT_SKIN_DAYS },
    };
  } catch {
    return { enabled: true, days: { ...DEFAULT_SKIN_DAYS } };
  }
}

function persistRotation(): void {
  try {
    localStorage.setItem(
      ROTATION_KEY,
      JSON.stringify({ enabled: skinRotation.enabled, days: skinRotation.days }),
    );
  } catch {
    /* 隐私模式忽略 */
  }
}

function persistSkin(id: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    /* 隐私模式忽略 */
  }
}

export function todayWeekday(now = new Date()): SkinWeekday {
  // getDay: 0=周日；本地日期决定“今天”，与首页的全局时区无关。
  const index = now.getDay();
  return SKIN_WEEKDAYS[(index + 6) % 7] ?? "mon";
}

export function isSkinRotationEnabled(): boolean {
  return skinRotation.enabled;
}

export function findSkin(id: string): SkinDef | null {
  return skins.find((skin) => skin.id === id) ?? null;
}

function resolvedMode(): "light" | "dark" {
  const mode = document.documentElement.dataset.mode;
  if (mode === "dark" || mode === "light") return mode;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function ensureStage(): HTMLElement {
  let stage = document.getElementById(STAGE_ID);
  if (!stage) {
    stage = document.createElement("div");
    stage.id = STAGE_ID;
    stage.setAttribute("aria-hidden", "true");
    document.body.appendChild(stage);
  }
  return stage;
}

function teardownActive(): void {
  try {
    activeCleanup?.();
  } catch (err) {
    console.warn("皮肤动效清理失败", err);
  }
  activeCleanup = null;
  activeController?.abort();
  activeController = null;
  document.getElementById(STAGE_ID)?.replaceChildren();
}

function finishCssWait(): void {
  resolveCssReady?.();
  resolveCssReady = null;
}

/** 比较样式路径时忽略查询串；服务端预加载带 v=，插件注册时可能不带。 */
function cssPath(href: string): string {
  try {
    return new URL(href, window.location.href).pathname;
  } catch {
    return href;
  }
}

/** 首屏由服务端注入的皮肤样式表；选中皮肤时直接复用，避免再发请求。 */
function findPreloadedCss(href: string): HTMLLinkElement | null {
  const target = cssPath(href);
  for (const link of document.querySelectorAll<HTMLLinkElement>("link[data-carp2-skin-css]")) {
    if (cssPath(link.href) === target) return link;
  }
  return null;
}

/** 等待一个已存在的样式表真正加载完。 */
function waitForLink(link: HTMLLinkElement): Promise<void> {
  try {
    if (link.sheet) return Promise.resolve();
  } catch {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const done = (): void => resolve();
    link.addEventListener("load", done, { once: true });
    link.addEventListener("error", done, { once: true });
  });
}

function applyDom(skin: SkinDef | null): void {
  const root = document.documentElement;
  if (!skin || skin.builtin) {
    root.removeAttribute("data-skin");
  } else {
    root.dataset.skin = skin.id;
  }
  const old = document.getElementById(LINK_ID);
  if (old) old.remove();
  finishCssWait();
  cssReady = Promise.resolve();
  if (skin && !skin.builtin && skin.css) {
    const preloaded = findPreloadedCss(skin.css);
    if (preloaded) {
      // C 方案：样式表已在首屏由服务端注入，直接复用，不再 add/remove link。
      cssReady = waitForLink(preloaded);
      return;
    }
    const link = document.createElement("link");
    link.id = LINK_ID;
    link.rel = "stylesheet";
    link.href = skin.css;
    cssReady = new Promise<void>((resolve) => {
      resolveCssReady = resolve;
      const done = (): void => {
        if (resolveCssReady === resolve) finishCssWait();
      };
      link.addEventListener("load", done, { once: true });
      link.addEventListener("error", done, { once: true });
    });
    document.head.appendChild(link);
  }
}

/** 等当前皮肤样式表加载完；内置皮肤/无 CSS 时立即结束。 */
export function waitForSkinCss(): Promise<void> {
  return cssReady;
}

/** 应用当前（或指定）皮肤；找不到时回退到内置皮肤。 */
export function applySkin(id: string = activeSkinId.value): void {
  const skin = findSkin(id) ?? findSkin(builtinSkin.id);
  if (!skin) return;
  teardownActive();
  activeSkinId.value = skin.id;
  applyDom(skin);
  if (skin.builtin || !skin.mount) return;

  const stage = ensureStage();
  const controller = new AbortController();
  activeController = controller;
  const ctx: SkinContext = {
    stage,
    signal: controller.signal,
    mode: resolvedMode(),
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
  try {
    activeCleanup = skin.mount(ctx) ?? null;
  } catch (err) {
    console.warn(`皮肤 ${skin.id} 动效挂载失败`, err);
    activeCleanup = null;
  }
}

/** 应用“今天”该用的皮肤；未启用轮换时不做任何事。 */
export function applyDailySkin(): void {
  if (!skinRotation.enabled) return;
  const id = skinRotation.days[todayWeekday()];
  applySkin(findSkin(id) ? id : builtinSkin.id);
}

/** 开启/关闭每日轮换；关闭时保留当前正在看的这套并固定。 */
export function setSkinRotationEnabled(enabled: boolean): void {
  skinRotation.enabled = enabled;
  persistRotation();
  if (enabled) {
    applyDailySkin();
    return;
  }
  // 关闭轮换时保留当前正在看的这套，而不是退回上一次的固定选择。
  const current = findSkin(activeSkinId.value) ? activeSkinId.value : readStored();
  persistSkin(current);
  applySkin(current);
}

/** 修改周几对应的皮肤；如果改的是今天则立即生效。 */
export function setSkinRotationDay(day: SkinWeekday, skinId: string): void {
  if (!isWeekday(day)) return;
  skinRotation.days[day] = skinId;
  persistRotation();
  if (skinRotation.enabled && day === todayWeekday()) applySkin(findSkin(skinId) ? skinId : builtinSkin.id);
}

/** 用户选择一套固定皮肤：会关闭每日轮换，保证选择立即生效。 */
export function selectSkin(id: string): void {
  const skin = findSkin(id) ?? findSkin(builtinSkin.id);
  if (!skin) return;
  skinRotation.enabled = false;
  persistRotation();
  persistSkin(skin.id);
  applySkin(skin.id);
}

/** 插件注册皮肤；同一插件重复注册会替换旧定义。 */
export function registerSkin(def: Omit<SkinDef, "builtin"> & { css?: string | null }): void {
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(def.id)) throw new Error(`皮肤 id 不合法：${def.id}`);
  const css = def.css ?? null;
  if (css && !/^(https?:)?\/\//.test(css) && !css.startsWith("/") && !css.startsWith("./")) {
    throw new Error(`皮肤样式必须是同源地址：${css}`);
  }
  const index = skins.findIndex((skin) => skin.id === def.id);
  const entry: SkinDef = { ...def, css, builtin: false };
  if (index >= 0) skins.splice(index, 1, entry);
  else skins.push(entry);

  // 每日轮换在插件全部加载后由 main 统一应用，避免七套依次 mount。
  if (skinRotation.enabled) return;
  if (readStored() === def.id) applySkin(def.id);
}

/** 插件卸载时移除它注册的皮肤，若正在使用则回退。 */
export function unregisterSkinsForPlugin(pluginId: string): void {
  const before = activeSkinId.value;
  for (let i = skins.length - 1; i >= 0; i -= 1) {
    const skin = skins[i];
    if (skin && skin.pluginId === pluginId && !skin.builtin) skins.splice(i, 1);
  }
  if (!findSkin(before)) {
    if (skinRotation.enabled) applyDailySkin();
    else applySkin(findSkin(readStored()) ? readStored() : builtinSkin.id);
  }
}
