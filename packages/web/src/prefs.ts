export type ColorMode = "system" | "light" | "dark";

const MODE_KEY = "carp2.mode";
const MODE_EVENT = "carp2:mode";

/** 用户在本机选择的明暗策略；未选择时返回 null，表示跟随站点/系统。 */
export function getStoredMode(): ColorMode | null {
  const value = localStorage.getItem(MODE_KEY);
  return value === "light" || value === "dark" || value === "system" ? value : null;
}

/** 首屏应用本机覆盖；页面在 applyBrand 之后调用。 */
export function applyModeOverride(): void {
  const mode = getStoredMode();
  if (mode) document.documentElement.dataset.mode = mode;
}

export function setMode(mode: ColorMode): void {
  localStorage.setItem(MODE_KEY, mode);
  document.documentElement.dataset.mode = mode;
  window.dispatchEvent(new CustomEvent(MODE_EVENT, { detail: mode }));
}

export function onModeChange(handler: (mode: ColorMode) => void): () => void {
  const listener = (event: Event): void => {
    handler((event as CustomEvent<ColorMode>).detail);
  };
  window.addEventListener(MODE_EVENT, listener);
  return () => window.removeEventListener(MODE_EVENT, listener);
}

/** 当前是否应呈现暗色：本机覆盖优先，否则跟随系统。 */
export function prefersDark(): boolean {
  const mode = getStoredMode();
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}


const ACCENT_KEY = "carp2.accent";

/** 本机选择的主题色；null 表示跟随站点品牌。 */
export function getStoredAccent(): string | null {
  return localStorage.getItem(ACCENT_KEY);
}

export function setStoredAccent(accent: string | null): void {
  if (accent) localStorage.setItem(ACCENT_KEY, accent);
  else localStorage.removeItem(ACCENT_KEY);
}
