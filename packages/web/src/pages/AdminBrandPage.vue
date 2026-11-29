<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  HOME_THEME_IDS,
  HOME_WEEKDAYS,
  type BrandFooterLink,
  type BrandHomeCopy,
  type BrandPublic,
  type HomeThemeId,
  type HomeToday,
  type HomeWeekday,
} from "@carp2/shared";
import { apiDelete, apiGet, apiPost, apiPut, apiUpload } from "../api";
import { ACCENT_CHOICES, isNamedAccent, readBrand } from "../brand";
import { confirmDialog } from "../lib/dialog";

interface BrandAdmin {
  version: number;
  siteName: { zh: string; en: string };
  tagline: { zh: string; en: string };
  footer: string;
  footerEn: string;
  footerLinks: BrandFooterLink[];
  accent: string;
  colorMode: "system" | "light" | "dark";
  logoLight: string | null;
  logoDark: string | null;
  favicon: string | null;
  domain: string;
  home: BrandHomeCopy;
  homeEn: BrandHomeCopy;
  updatedAt: string;
}

const { t } = useI18n();
const brand = ref<BrandAdmin | null>(null);
const pub = ref<BrandPublic>(readBrand());
const error = ref("");
const toast = ref("");
const broken = ref({ light: false, dark: false, favicon: false });
const busy = ref(false);
const customAccent = ref(false);
const customHex = ref("#2563eb");
const schedule = ref<HomeToday | null>(null);
const scheduleBusy = ref(false);
const scheduleError = ref("");
const timezones = [
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Europe/London",
  "America/New_York",
  "UTC",
];
let toastTimer: ReturnType<typeof setTimeout> | undefined;

const accentValue = computed({
  get: () => (brand.value ? brand.value.accent : "blue"),
  set: (value: string) => {
    if (!brand.value) return;
    brand.value.accent = value;
  },
});

function modeLabel(mode: string): string {
  if (mode === "light") return t("brand.modeLight");
  if (mode === "dark") return t("brand.modeDark");
  return t("brand.modeSystem");
}

const statsText = computed(() =>
  brand.value
    ? t("brand.stats", {
        name: brand.value.siteName.zh || brand.value.siteName.en || "—",
        links: brand.value.footerLinks.length,
        mode: modeLabel(brand.value.colorMode),
      })
    : "",
);

function notify(message: string): void {
  toast.value = message;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.value = "";
  }, 2600);
}

async function load(): Promise<void> {
  error.value = "";
  const [admin, publicBrand] = await Promise.all([
    apiGet<{ brand: BrandAdmin }>("/api/admin/brand"),
    apiGet<{ brand: BrandPublic }>("/api/brand"),
  ]);
  brand.value = {
    ...admin.brand,
    footerLinks: admin.brand.footerLinks ?? [],
    domain: admin.brand.domain ?? "",
    home: normalizeHome(admin.brand.home),
    homeEn: normalizeHome(admin.brand.homeEn),
  };
  pub.value = publicBrand.brand;
  broken.value = { light: false, dark: false, favicon: false };
  customAccent.value = !isNamedAccent(admin.brand.accent);
  scheduleError.value = "";
  void apiGet<{ home: HomeToday }>("/api/admin/home")
    .then((result) => {
      schedule.value = result.home;
    })
    .catch((err: unknown) => {
      scheduleError.value = err instanceof Error ? err.message : t("brand.homeScheduleLoadFailed");
    });

  if (customAccent.value) customHex.value = admin.brand.accent;
}

onMounted(() => {
  void load().catch((err: unknown) => {
    error.value = err instanceof Error ? err.message : t("brand.loadFailed");
  });
});

function normalizeHome(home: BrandHomeCopy | undefined): BrandHomeCopy {
  const features = (home?.features ?? []).slice(0, 3).map((item) => ({ title: item.title ?? "", hint: item.hint ?? "" }));
  while (features.length < 3) features.push({ title: "", hint: "" });
  return {
    kicker: home?.kicker ?? "",
    title: home?.title ?? "",
    subtitle: home?.subtitle ?? "",
    cta: home?.cta ?? "",
    ctaHint: home?.ctaHint ?? "",
    stripTitle: home?.stripTitle ?? "",
    stripText: home?.stripText ?? "",
    features,
  };
}

function addFooterLink(): void {
  if (!brand.value || brand.value.footerLinks.length >= 8) return;
  brand.value.footerLinks.push({ label: "", url: "" });
}

function removeFooterLink(index: number): void {
  brand.value?.footerLinks.splice(index, 1);
}

function syncPublic(): void {
  void apiGet<{ brand: BrandPublic }>("/api/brand")
    .then((result) => {
      pub.value = result.brand;
      broken.value = { light: false, dark: false, favicon: false };
    })
    .catch(() => undefined);
}

function weekdayName(day: HomeWeekday): string {
  return t(`brand.weekdays.${day}`);
}

function themeName(id: HomeThemeId): string {
  return t(`brand.themes.${id}`);
}

async function saveSchedule(): Promise<void> {
  if (!schedule.value || scheduleBusy.value) return;
  scheduleError.value = "";
  scheduleBusy.value = true;
  try {
    const result = await apiPut<{ home: HomeToday }>("/api/admin/home", {
      version: schedule.value.version,
      enabled: schedule.value.enabled,
      timezone: schedule.value.timezone,
      days: schedule.value.days,
    });
    schedule.value = result.home;
    notify(t("brand.homeScheduleSaved"));
  } catch (err) {
    scheduleError.value = err instanceof Error ? err.message : t("brand.homeScheduleFailed");
    void apiGet<{ home: HomeToday }>("/api/admin/home")
      .then((result) => {
        schedule.value = result.home;
      })
      .catch(() => undefined);
  } finally {
    scheduleBusy.value = false;
  }
}

async function save(): Promise<void> {
  if (!brand.value || busy.value) return;
  error.value = "";
  busy.value = true;
  try {
    if (customAccent.value) brand.value.accent = customHex.value;
    const result = await apiPut<{ brand: BrandAdmin }>("/api/admin/brand", {
      version: brand.value.version,
      siteName: brand.value.siteName,
      tagline: brand.value.tagline,
      footer: brand.value.footer,
      footerEn: brand.value.footerEn,
      footerLinks: brand.value.footerLinks,
      accent: brand.value.accent,
      colorMode: brand.value.colorMode,
      domain: brand.value.domain,
      home: brand.value.home,
      homeEn: brand.value.homeEn,
    });
    brand.value = result.brand;
    notify(t("brand.saved"));
    syncPublic();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("brand.saveFailed");
    await load().catch(() => undefined);
  } finally {
    busy.value = false;
  }
}

async function upload(kind: "logo-light" | "logo-dark" | "favicon", event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const limit = kind === "favicon" ? 64 * 1024 : 512 * 1024;
  const allowed = ["image/png", "image/jpeg", "image/webp"];
  if (kind === "favicon") allowed.push("image/x-icon", "image/vnd.microsoft.icon");
  if (!allowed.includes(file.type)) {
    error.value = t("brand.unsupportedImage");
    return;
  }
  if (file.size > limit) {
    error.value = kind === "favicon" ? t("brand.faviconTooLarge") : t("brand.logoTooLarge");
    return;
  }
  error.value = "";
  try {
    const result = await apiUpload<{ brand: BrandAdmin }>(`/api/admin/brand/assets?kind=${kind}`, file);
    brand.value = result.brand;
    notify(t("brand.imageUpdated"));
    syncPublic();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("brand.uploadFailed");
  }
}

async function removeImage(kind: "logo-light" | "logo-dark" | "favicon"): Promise<void> {
  const ok = await confirmDialog(
    t("brand.removeImageTitle"),
    t("brand.removeImageMessage"),
    t("brand.removeImageConfirm"),
  );
  if (!ok) return;
  try {
    const result = await apiDelete<{ brand: BrandAdmin }>(`/api/admin/brand/assets/${kind}`);
    brand.value = result.brand;
    notify(t("brand.imageRemoved"));
    syncPublic();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("brand.removeFailed");
  }
}

async function reset(): Promise<void> {
  const ok = await confirmDialog(t("brand.resetTitle"), t("brand.resetMessage"), t("brand.resetConfirm"));
  if (!ok) return;
  try {
    const result = await apiPost<{ brand: BrandAdmin }>("/api/admin/brand/reset");
    brand.value = result.brand;
    customAccent.value = false;
    notify(t("brand.resetDone"));
    syncPublic();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("brand.resetFailed");
  }
}

function pickCustom(): void {
  customAccent.value = true;
  customHex.value = "#2563eb";
}
</script>

<template>
  <section class="page brand-page">
    <header class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("admin.title") }} / {{ t("brand.title") }}</p>
        <h1>{{ t("brand.title") }}</h1>
        <p class="page-sub">{{ t("brand.subtitle") }}</p>
        <p v-if="statsText" class="page-stats">{{ statsText }}</p>
      </div>
      <div class="actions">
        <button class="btn btn-ghost" type="button" @click="load">{{ t("brand.reload") }}</button>
        <button class="btn btn-ghost" type="button" @click="reset">{{ t("brand.reset") }}</button>
      </div>
    </header>

    <p v-if="error" class="form-error">{{ error }}</p>

    <div v-if="brand" class="brand-grid">
      <div class="panel brand-card">
        <h2 class="panel-title">{{ t("brand.basics") }}</h2>
        <div class="form-grid brand-fields">
          <label class="field">
            <span class="field-label">{{ t("brand.siteNameZh") }}</span>
            <input v-model="brand.siteName.zh" class="input" maxlength="24" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.siteNameEn") }}</span>
            <input v-model="brand.siteName.en" class="input" maxlength="24" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.taglineZh") }}</span>
            <input v-model="brand.tagline.zh" class="input" maxlength="64" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.taglineEn") }}</span>
            <input v-model="brand.tagline.en" class="input" maxlength="64" />
          </label>
        </div>
        <label class="field">
          <span class="field-label">{{ t("brand.domain") }}</span>
          <input v-model="brand.domain" class="input input-short" maxlength="255" placeholder="files.example.com" />
          <span class="field-hint">{{ t("brand.domainHint") }}</span>
        </label>
      </div>

      <div class="panel brand-card">
        <h2 class="panel-title">{{ t("brand.footer") }}</h2>
        <div class="form-grid brand-fields">
          <label class="field">
            <span class="field-label">{{ t("brand.footer") }}</span>
            <input v-model="brand.footer" class="input" maxlength="80" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.footerEn") }}</span>
            <input v-model="brand.footerEn" class="input" maxlength="80" />
          </label>
        </div>
        <h3 class="brand-subtitle">{{ t("brand.footerLinks") }}</h3>
        <p class="field-hint">{{ t("brand.footerLinksHint") }}</p>
        <div v-for="(link, index) in brand.footerLinks" :key="index" class="footer-link-row">
          <input v-model="link.label" class="input" maxlength="40" :placeholder="t('brand.footerLinkLabel')" />
          <input v-model="link.url" class="input" maxlength="500" placeholder="https://example.com" />
          <button class="btn btn-ghost danger-text" type="button" @click="removeFooterLink(index)">
            {{ t("common.delete") }}
          </button>
        </div>
        <button class="btn btn-ghost" type="button" :disabled="brand.footerLinks.length >= 8" @click="addFooterLink">
          {{ t("brand.footerLinkAdd") }}
        </button>
      </div>

      <div class="panel brand-card brand-schedule">
        <div class="schedule-head">
          <div>
            <h2 class="panel-title">{{ t("brand.homeSchedule") }}</h2>
            <p class="field-hint">{{ t("brand.homeScheduleHint") }}</p>
          </div>
          <div v-if="schedule" class="schedule-actions">
            <a
              class="btn btn-ghost"
              :href="`/?theme=${schedule.themeId}`"
              target="_blank"
              rel="noopener"
            >
              {{ t("brand.homeSchedulePreview") }}
            </a>
            <button class="btn btn-primary" type="button" :disabled="scheduleBusy" @click="saveSchedule">
              {{ scheduleBusy ? t("common.saving") : t("brand.homeScheduleSave") }}
            </button>
          </div>
        </div>
        <p v-if="scheduleError" class="form-error">{{ scheduleError }}</p>
        <div v-if="schedule" class="schedule-body">
          <div class="schedule-top">
            <label class="schedule-check">
              <input v-model="schedule.enabled" type="checkbox" />
              <span>{{ t("brand.homeScheduleEnabled") }}</span>
            </label>
            <label class="schedule-tz">
              <span class="field-label">{{ t("brand.homeScheduleTimezone") }}</span>
              <input
                v-model.trim="schedule.timezone"
                class="input"
                list="home-timezone-list"
                maxlength="64"
                spellcheck="false"
              />
              <datalist id="home-timezone-list">
                <option v-for="zone in timezones" :key="zone" :value="zone" />
              </datalist>
            </label>
            <p class="schedule-today">
              {{ t("brand.homeScheduleToday") }} {{ weekdayName(schedule.weekday) }} ·
              <b>{{ themeName(schedule.themeId) }}</b>
            </p>
          </div>
          <div class="schedule-days">
            <label v-for="day in HOME_WEEKDAYS" :key="day" class="schedule-day">
              <span>{{ weekdayName(day) }}</span>
              <select v-model="schedule.days[day]" class="input">
                <option v-for="id in HOME_THEME_IDS" :key="id" :value="id">
                  {{ themeName(id) }}
                </option>
              </select>
            </label>
          </div>
          <p class="field-hint schedule-foot">{{ t("brand.homeScheduleFoot") }}</p>
        </div>
        <p v-else-if="!scheduleError" class="field-hint">{{ t("brand.loading") }}</p>
      </div>

      <div class="panel brand-card brand-appearance">
        <h2 class="panel-title">{{ t("brand.appearance") }}</h2>
        <div class="form-grid brand-fields">
          <label class="field">
            <span class="field-label">{{ t("brand.accent") }}</span>
            <select v-if="!customAccent" v-model="accentValue" class="input input-short">
              <option v-for="item in ACCENT_CHOICES" :key="item" :value="item">
                {{ t(`brand.colors.${item}`) }}
              </option>
            </select>
            <div v-else class="inline">
              <input v-model="customHex" class="input input-short" placeholder="#2563eb" />
              <button class="btn" type="button" @click="customAccent = false">{{ t("brand.useBuiltin") }}</button>
            </div>
            <button v-if="!customAccent" class="link-btn" type="button" @click="pickCustom">
              {{ t("brand.customColor") }}
            </button>
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.colorMode") }}</span>
            <select v-model="brand.colorMode" class="input input-short">
              <option value="system">{{ t("brand.modeSystem") }}</option>
              <option value="light">{{ t("brand.modeLight") }}</option>
              <option value="dark">{{ t("brand.modeDark") }}</option>
            </select>
          </label>
        </div>

        <h3 class="brand-subtitle">{{ t("brand.homeCopy") }}</h3>
        <p class="field-hint">{{ t("brand.homeCopyHint") }}</p>
        <div class="form-grid brand-fields home-copy-fields">
          <label class="field">
            <span class="field-label">{{ t("brand.homeTitle") }}</span>
            <input v-model="brand.home.title" class="input" maxlength="60" :placeholder="t('auth.heroTitle')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeSubtitle") }}</span>
            <input v-model="brand.home.subtitle" class="input" maxlength="120" :placeholder="t('auth.heroSub')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeKicker") }}</span>
            <input v-model="brand.home.kicker" class="input" maxlength="40" :placeholder="t('home.kicker')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeCta") }}</span>
            <input v-model="brand.home.cta" class="input" maxlength="30" :placeholder="t('home.cta')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeCtaHint") }}</span>
            <input v-model="brand.home.ctaHint" class="input" maxlength="120" :placeholder="t('home.ctaHint')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeStripTitle") }}</span>
            <input v-model="brand.home.stripTitle" class="input" maxlength="60" :placeholder="t('home.stripTitle')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeStripText") }}</span>
            <input v-model="brand.home.stripText" class="input" maxlength="160" :placeholder="t('home.stripText')" />
          </label>
        </div>
        <div v-for="(feature, index) in brand.home.features" :key="index" class="home-feature-row">
          <span class="home-feature-label">{{ t("brand.homeFeature", { n: index + 1 }) }}</span>
          <input v-model="feature.title" class="input" maxlength="40" :placeholder="t('brand.homeFeatureTitle', { n: index + 1 })" />
          <input v-model="feature.hint" class="input" maxlength="80" :placeholder="t('brand.homeFeatureHint', { n: index + 1 })" />
        </div>

        <h3 class="brand-subtitle">{{ t("brand.homeCopyEn") }}</h3>
        <p class="field-hint">{{ t("brand.homeCopyHint") }}</p>
        <div class="form-grid brand-fields home-copy-fields">
          <label class="field">
            <span class="field-label">{{ t("brand.homeTitleEn") }}</span>
            <input v-model="brand.homeEn.title" class="input" maxlength="60" placeholder="Keep your files, close to home" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeSubtitleEn") }}</span>
            <input v-model="brand.homeEn.subtitle" class="input" maxlength="120" placeholder="A private cloud that runs on your own machine" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeKickerEn") }}</span>
            <input v-model="brand.homeEn.kicker" class="input" maxlength="40" placeholder="SOFT CLOUD, YOUR FILES" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeCtaEn") }}</span>
            <input v-model="brand.homeEn.cta" class="input" maxlength="30" placeholder="Sign in / Sign up" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeCtaHintEn") }}</span>
            <input v-model="brand.homeEn.ctaHint" class="input" maxlength="120" placeholder="Visitors see this page only." />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeStripTitleEn") }}</span>
            <input v-model="brand.homeEn.stripTitle" class="input" maxlength="60" placeholder="Always on, always quiet." />
          </label>
          <label class="field">
            <span class="field-label">{{ t("brand.homeStripTextEn") }}</span>
            <input v-model="brand.homeEn.stripText" class="input" maxlength="160" placeholder="No recommendations, no pop-ups." />
          </label>
        </div>
        <div v-for="(feature, index) in brand.homeEn.features" :key="'en' + index" class="home-feature-row">
          <span class="home-feature-label">{{ t("brand.homeFeatureEn", { n: index + 1 }) }}</span>
          <input v-model="feature.title" class="input" maxlength="40" :placeholder="t('auth.featureUploadTitle')" />
          <input v-model="feature.hint" class="input" maxlength="80" :placeholder="t('auth.featureUploadHint')" />
        </div>

        <h3 class="brand-subtitle">{{ t("brand.images") }}</h3>
        <div class="brand-images compact">
          <div class="brand-image-row">
            <div class="brand-image-label">
              {{ t("brand.logoLight") }} <small>{{ t("brand.imageLimitLogo") }}</small>
            </div>
            <div class="brand-image-side">
              <img v-if="pub.logoLightUrl && !broken.light" class="brand-thumb" :src="pub.logoLightUrl" alt="" @error="broken.light = true" />
              <span v-else class="brand-thumb brand-thumb-empty">{{ t("brand.defaultImage") }}</span>
              <label class="btn">
                {{ t("brand.choose") }}<input class="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" @change="upload('logo-light', $event)" />
              </label>
              <button v-if="brand.logoLight" class="link-btn danger" type="button" @click="removeImage('logo-light')">
                {{ t("brand.remove") }}
              </button>
            </div>
          </div>
          <div class="brand-image-row">
            <div class="brand-image-label">
              {{ t("brand.logoDark") }} <small>{{ t("brand.imageLimitLogo") }}</small>
            </div>
            <div class="brand-image-side">
              <img v-if="pub.logoDarkUrl && !broken.dark" class="brand-thumb" :src="pub.logoDarkUrl" alt="" @error="broken.dark = true" />
              <span v-else class="brand-thumb brand-thumb-empty">{{ t("brand.defaultImage") }}</span>
              <label class="btn">
                {{ t("brand.choose") }}<input class="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" @change="upload('logo-dark', $event)" />
              </label>
              <button v-if="brand.logoDark" class="link-btn danger" type="button" @click="removeImage('logo-dark')">
                {{ t("brand.remove") }}
              </button>
            </div>
          </div>
          <div class="brand-image-row">
            <div class="brand-image-label">
              {{ t("brand.favicon") }} <small>{{ t("brand.imageLimitFavicon") }}</small>
            </div>
            <div class="brand-image-side">
              <img v-if="pub.faviconUrl && !broken.favicon" class="brand-thumb" :src="pub.faviconUrl" alt="" @error="broken.favicon = true" />
              <span v-else class="brand-thumb brand-thumb-empty">{{ t("brand.defaultImage") }}</span>
              <label class="btn">
                {{ t("brand.choose") }}<input class="visually-hidden" type="file" accept="image/png,image/x-icon,image/vnd.microsoft.icon" @change="upload('favicon', $event)" />
              </label>
              <button v-if="brand.favicon" class="link-btn danger" type="button" @click="removeImage('favicon')">
                {{ t("brand.remove") }}
              </button>
            </div>
          </div>
        </div>
        <p class="hint">{{ t("brand.imagesHint") }}</p>
      </div>
    </div>

    <div v-else-if="!error" class="panel">{{ t("brand.loading") }}</div>

    <div v-if="brand" class="form-footer">
      <span class="form-footer-note">{{ t("brand.saveHint") }}</span>
      <button class="btn btn-ghost" type="button" :disabled="busy" @click="load">{{ t("brand.reload") }}</button>
      <button class="btn btn-primary" type="button" :disabled="busy" @click="save">
        {{ busy ? t("common.saving") : t("brand.save") }}
      </button>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.brand-schedule {
  grid-column: 1 / -1;
}
.schedule-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.schedule-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.schedule-top {
  display: flex;
  align-items: flex-end;
  gap: 18px;
  flex-wrap: wrap;
  margin: 14px 0 18px;
}
.schedule-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}
.schedule-check input {
  width: 16px;
  height: 16px;
}
.schedule-tz {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 220px;
}
.schedule-today {
  margin: 0 0 2px;
  color: var(--text-muted);
}
.schedule-today b {
  color: var(--text);
}
.schedule-days {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 10px;
}
.schedule-day {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.schedule-day select {
  width: 100%;
  min-width: 0;
}
.schedule-foot {
  margin: 16px 0 0;
}
@media (max-width: 900px) {
  .schedule-days {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
