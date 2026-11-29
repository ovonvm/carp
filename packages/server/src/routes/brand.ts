import {
  loadBrand,
  removeBrandImage,
  resetBrand,
  saveBrandImage,
  toPublicBrand,
  updateBrandMeta,
  type BrandColorMode,
  type BrandImageKind,
  type BrandMetaInput,
} from "../brand.js";
import type { AppDeps } from "../context.js";
import { requireAuth, requireCsrf, requireSuper } from "../http/auth.js";
import { HttpError, sendOk } from "../http/respond.js";
import { readRawBody } from "../http/body.js";
import type { Router } from "../http/router.js";


function brandKind(value: unknown): BrandImageKind {
  if (value === "logo-light" || value === "logo-dark" || value === "favicon") return value;
  throw new HttpError(400, "bad_request", "未知的图片类型");
}

function colorMode(value: unknown): BrandColorMode {
  if (value === "system" || value === "light" || value === "dark") return value;
  throw new HttpError(400, "bad_request", "明暗策略只能是 system/light/dark");
}

function metaInput(body: unknown, fallbackVersion: number): BrandMetaInput {
  const payload = (body ?? {}) as Record<string, unknown>;
  const siteName = (payload.siteName ?? {}) as Record<string, unknown>;
  const tagline = (payload.tagline ?? {}) as Record<string, unknown>;
  const version = payload.version;
  const home = (payload.home ?? {}) as Record<string, unknown>;
  const featureList = Array.isArray(home.features) ? home.features : [];
  const homeEn = (payload.homeEn ?? {}) as Record<string, unknown>;
  const featureListEn = Array.isArray(homeEn.features) ? homeEn.features : [];
  return {
    version: typeof version === "number" ? version : fallbackVersion,
    siteName: {
      zh: typeof siteName.zh === "string" ? siteName.zh : "",
      en: typeof siteName.en === "string" ? siteName.en : "",
    },
    tagline: {
      zh: typeof tagline.zh === "string" ? tagline.zh : "",
      en: typeof tagline.en === "string" ? tagline.en : "",
    },
    footer: typeof payload.footer === "string" ? payload.footer : "",
    footerEn: typeof payload.footerEn === "string" ? payload.footerEn : "",
    footerLinks: Array.isArray(payload.footerLinks)
      ? payload.footerLinks.map((item) => {
          const link = (item ?? {}) as Record<string, unknown>;
          return {
            label: typeof link.label === "string" ? link.label : "",
            url: typeof link.url === "string" ? link.url : "",
          };
        })
      : undefined,
    accent: typeof payload.accent === "string" ? payload.accent : "",
    colorMode: colorMode(payload.colorMode),
    domain: typeof payload.domain === "string" ? payload.domain : "",
    home:
      payload.home === undefined
        ? undefined
        : {
            kicker: typeof home.kicker === "string" ? home.kicker : "",
            title: typeof home.title === "string" ? home.title : "",
            subtitle: typeof home.subtitle === "string" ? home.subtitle : "",
            cta: typeof home.cta === "string" ? home.cta : "",
            ctaHint: typeof home.ctaHint === "string" ? home.ctaHint : "",
            stripTitle: typeof home.stripTitle === "string" ? home.stripTitle : "",
            stripText: typeof home.stripText === "string" ? home.stripText : "",
            features: featureList.map((item) => {
              const feature = (item ?? {}) as Record<string, unknown>;
              return {
                title: typeof feature.title === "string" ? feature.title : "",
                hint: typeof feature.hint === "string" ? feature.hint : "",
              };
            }),
          },
    homeEn:
      payload.homeEn === undefined
        ? undefined
        : {
            kicker: typeof homeEn.kicker === "string" ? homeEn.kicker : "",
            title: typeof homeEn.title === "string" ? homeEn.title : "",
            subtitle: typeof homeEn.subtitle === "string" ? homeEn.subtitle : "",
            cta: typeof homeEn.cta === "string" ? homeEn.cta : "",
            ctaHint: typeof homeEn.ctaHint === "string" ? homeEn.ctaHint : "",
            stripTitle: typeof homeEn.stripTitle === "string" ? homeEn.stripTitle : "",
            stripText: typeof homeEn.stripText === "string" ? homeEn.stripText : "",
            features: featureListEn.map((item) => {
              const feature = (item ?? {}) as Record<string, unknown>;
              return {
                title: typeof feature.title === "string" ? feature.title : "",
                hint: typeof feature.hint === "string" ? feature.hint : "",
              };
            }),
          },
  };
}

export function registerBrandRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/brand", async ({ res }) => {
    const brand = await loadBrand(deps);
    sendOk(res, { brand: toPublicBrand(brand, deps.config.site.language) });
  });

  router.get("/api/brand/version", async ({ res }) => {
    const brand = await loadBrand(deps);
    sendOk(res, { version: brand.version });
  });

  router.get("/api/admin/brand", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    const brand = await loadBrand(deps);
    sendOk(res, { brand });
  });

  router.put("/api/admin/brand", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    const current = await loadBrand(deps);
    const saved = await updateBrandMeta(deps, metaInput(body, current.version));
    deps.log.info(`品牌配置已更新（v${saved.version}）`);
    sendOk(res, { brand: saved, publicBrand: toPublicBrand(saved, deps.config.site.language) });
  });

  router.post("/api/admin/brand/assets", async ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    const kind = brandKind(url.searchParams.get("kind"));
    const bytes = await readRawBody(req, 2 * 1024 * 1024);
    const saved = await saveBrandImage(deps, kind, bytes);
    deps.log.info(`品牌图片已更新：${kind}（v${saved.version}）`);
    sendOk(res, { brand: saved, publicBrand: toPublicBrand(saved, deps.config.site.language) });
  });

  router.delete("/api/admin/brand/assets/:kind", async ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    const saved = await removeBrandImage(deps, brandKind(params.kind));
    sendOk(res, { brand: saved, publicBrand: toPublicBrand(saved, deps.config.site.language) });
  });

  router.post("/api/admin/brand/reset", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    const brand = await resetBrand(deps);
    deps.log.info("品牌配置已恢复默认");
    sendOk(res, { brand, publicBrand: toPublicBrand(brand, deps.config.site.language) });
  });
}
