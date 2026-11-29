import { DEFAULT_SKIN_DAYS, type BootPayload } from "@carp2/shared";
import { FALLBACK_BRAND } from "./brand";

declare global {
  interface Window {
    __CARP2_BOOT__?: BootPayload;
    __CARP2_SHARE_SID__?: string;
  }
}

/** 读取服务端注入的启动数据；直接浏览 index.html 时退化为安全默认值。 */
export function readBoot(): BootPayload {
  return (
    window.__CARP2_BOOT__ ?? {
      version: "6.0.0",
      language: "zh-CN",
      themeColor: "blue",
      colorMode: "system",
      brand: FALLBACK_BRAND,
      i18nOverride: {},
      plugins: [],
      skinDefaults: { ...DEFAULT_SKIN_DAYS },
      pluginSidebarIds: [],
      setupRequired: true,
      setupTokenRequired: false,
      csrfToken: null,
      user: null,
      permissions: [],
    }
  );
}
