import os from "node:os";
import { DEFAULT_SKIN_DAYS, VERSION, type BootPayload } from "@carp2/shared";
import type { Router } from "../http/router.js";
import { isSetupRequired as isSetupRequiredByMarker } from "../setup-state.js";
import { loadBrand, toPublicBrand } from "../brand.js";
import { readSidebarOrder, readSidebarVisibleIds } from "../plugins/sidebar.js";
import { pluginClientEntry, pluginClientNav, pluginClientSkinCss } from "../plugins/manifest.js";
import { sendOk } from "../http/respond.js";
import type { AppDeps } from "../context.js";
import { requireAuth, type AuthContext } from "../http/auth.js";
import { avatarUrlOf } from "../auth/users.js";

export function isSetupRequired(deps: AppDeps): boolean {
  return isSetupRequiredByMarker(deps.db);
}

function isSetupTokenRequired(deps: AppDeps): boolean {
  return Boolean((process.env.CARP2_SETUP_TOKEN || deps.config.security.setupToken || "").trim());
}

/** 组装注入到 HTML 的启动数据。 */
export async function buildBoot(deps: AppDeps, auth: AuthContext | null): Promise<BootPayload> {
  const brand = await loadBrand(deps);
  return {
    version: VERSION,
    language: deps.config.site.language,
    themeColor: brand.accent,
    colorMode: brand.colorMode,
    brand: toPublicBrand(brand, deps.config.site.language),
    i18nOverride: brand.i18nOverride,
    skinDefaults: { ...DEFAULT_SKIN_DAYS },
    plugins: (() => {
      const isSuper = auth?.user.is_super === 1;
      return deps.plugins.enabledClients().map((manifest) => ({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        clientUrl: `/plugin-client/${manifest.id}/${pluginClientEntry(manifest)}?v=${encodeURIComponent(manifest.version)}`,
        skinCss: (() => {
          const css = pluginClientSkinCss(manifest);
          return css
            ? `/plugin-client/${manifest.id}/${css}?v=${encodeURIComponent(manifest.version)}`
            : null;
        })(),
        assetsUrl: manifest.assets ? `/plugin-client/${manifest.id}/${manifest.assets}/` : null,
        permissions: manifest.permissions,
        nav: pluginClientNav(manifest).filter((item) => !item.adminOnly || isSuper),
        ...(manifest.clientSettings.length > 0
          ? {
              settings: Object.fromEntries(
                Object.entries(deps.plugins.settingsValues(manifest.id)).filter(([key]) =>
                  manifest.clientSettings.includes(key),
                ),
              ),
            }
          : {}),
      }));
    })(),
    pluginSidebarIds: (() => {
      const isSuper = auth?.user.is_super === 1;
      const candidates = deps.plugins
        .enabledClients()
        .filter((manifest) =>
          pluginClientNav(manifest).some((item) => item.placement === "sidebar" && (!item.adminOnly || isSuper)),
        )
        .map((manifest) => ({ id: manifest.id, sidebar: true }));
      const visible = readSidebarVisibleIds(deps.db, candidates);
      const order = readSidebarOrder(deps.db, candidates);
      return order.filter((id) => visible.has(id) && candidates.some((item) => item.id === id));
    })(),
    setupRequired: isSetupRequired(deps),
    setupTokenRequired: isSetupTokenRequired(deps),
    csrfToken: auth?.session.csrf_token ?? null,
    user: auth
      ? {
          id: auth.user.id,
          username: auth.user.username,
          nickname: auth.user.nickname ?? null,
          avatarUrl: avatarUrlOf(auth.user),
          role: auth.user.role_key,
          isSuper: auth.user.is_super === 1,
          mustChangePassword: auth.user.must_change_password === 1,
          quotaBytes: auth.user.quota_bytes,
        }
      : null,
    permissions: auth ? [...auth.permissions] : [],
  };
}

export function registerMetaRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/health", ({ res }) => {
    sendOk(res, {
      status: "ok",
      version: VERSION,
      uptimeMs: Date.now() - deps.startedAt,
      now: new Date().toISOString(),
    });
  });

  router.get("/api/system/info", ({ req, res }) => {
    requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    const lanAddresses = Object.values(os.networkInterfaces())
      .flat()
      .filter((item): item is os.NetworkInterfaceInfo => Boolean(item && item.family === "IPv4" && !item.internal))
      .map((item) => item.address);
    sendOk(res, {
      version: VERSION,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      uptimeMs: Date.now() - deps.startedAt,
      lanAddresses: [...new Set(lanAddresses)],
    });
  });

  router.get("/api/meta", ({ res }) => {
    sendOk(res, {
      version: VERSION,
      language: deps.config.site.language,
      themeColor: deps.config.site.themeColor,
      colorMode: deps.config.site.colorMode,
      setupRequired: isSetupRequired(deps),
      setupTokenRequired: isSetupTokenRequired(deps),
      allowRegistration: deps.config.security.allowRegistration,
    });
  });
}
