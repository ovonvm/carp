import { createApp } from "vue";
import SharePage from "./pages/SharePage.vue";
import { applyBrand, readBrand } from "./brand";
import { i18n } from "./i18n";
import { applyModeOverride } from "./prefs";
import "./styles.css";

// 独立分享入口：只加载分享页需要的模块，不带主 SPA 的商店与路由。
applyBrand(readBrand());
applyModeOverride();

const sid = window.__CARP2_SHARE_SID__ ?? "";
createApp(SharePage, { sid }).use(i18n).mount("#app");
