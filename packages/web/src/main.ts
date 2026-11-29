import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import { applyBrand, readBrand } from "./brand";
import { i18n } from "./i18n";
import { applyModeOverride } from "./prefs";
import { applyDailySkin, applySkin, isSkinRotationEnabled, waitForSkinCss } from "./lib/skins";
import { router } from "./router";
import { readBoot } from "./boot";
import { loadPlugins } from "./plugins/host";
import "./styles.css";

applyBrand(readBrand());
applyModeOverride();

const plugins = readBoot().plugins ?? [];
const stylePlugins = plugins.filter((plugin) => plugin.permissions.includes("ui:style"));
const otherPlugins = plugins.filter((plugin) => !plugin.permissions.includes("ui:style"));
const hasPreloadedSkinCss = plugins.some((plugin) => Boolean(plugin.skinCss));

createApp(App).use(createPinia()).use(i18n).use(router).mount("#app");

function revealApp(): void {
  const root = document.documentElement;
  root.classList.remove("booting");
  window.setTimeout(() => document.getElementById("boot-splash")?.remove(), 240);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** C 方案只需要等首屏预加载的样式表，不等皮肤插件 JS。 */
function waitForPreloadedSkinCss(): Promise<void> {
  const links = [...document.querySelectorAll<HTMLLinkElement>("link[data-carp2-skin-css]")];
  return Promise.all(
    links.map((link) => {
      try {
        if (link.sheet) return Promise.resolve();
      } catch {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        link.addEventListener("load", () => resolve(), { once: true });
        link.addEventListener("error", () => resolve(), { once: true });
      });
    }),
  ).then(() => undefined);
}

/**
 * 首屏只等皮肤插件和皮肤 CSS；其余插件在界面显示后继续加载。
 * 皮肤插件失败或超时则回退内置皮肤，避免启动页卡住。
 */
async function bootSkins(): Promise<void> {
  const skinLoad = loadPlugins(stylePlugins);
  let timedOut = false;
  try {
    timedOut = await Promise.race([
      skinLoad.then(() => false),
      delay(650).then(() => true),
    ]);
    if (isSkinRotationEnabled()) applyDailySkin();
    else applySkin();
    await Promise.race([waitForSkinCss(), delay(300)]);
  } catch (err) {
    console.warn("皮肤初始化失败，使用内置皮肤", err);
  } finally {
    revealApp();
  }

  void loadPlugins(otherPlugins);
  if (timedOut) {
    // 超时后皮肤插件才加载完时，补一次应用，避免停留在内置皮肤。
    void skinLoad.then(() => {
      if (isSkinRotationEnabled()) applyDailySkin();
      else applySkin();
    });
  }
}

if (hasPreloadedSkinCss) {
  // C 方案：皮肤 CSS 已由服务端首屏注入，data-skin 也已在内联脚本里设置；
  // 只等样式表就绪，不等皮肤插件 JS，插件随后补上动效。
  void waitForPreloadedSkinCss().then(revealApp);
  void loadPlugins(stylePlugins).then(() => {
    if (isSkinRotationEnabled()) applyDailySkin();
    else applySkin();
  });
  void loadPlugins(otherPlugins);
} else {
  // 兼容没有声明 client.skin.css 的旧皮肤插件：沿用 A 的启动等待。
  void bootSkins();
}
