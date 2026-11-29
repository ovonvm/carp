<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { readBrand } from "../brand";
import { setLocale } from "../i18n";
import { useSession } from "../stores/session";

const brand = readBrand();
const { t, locale } = useI18n();
const session = useSession();
const router = useRouter();
const route = useRoute();

const bgStyle = ref<Record<string, string>>({});
const logoFailed = ref(false);

const enterTarget = computed(() => (session.isLoggedIn ? "/files" : "/login"));
const ctaLabel = computed(() => (session.isLoggedIn ? t("home.enter") : copy.value.cta));
const stripLink = computed(() => (session.isLoggedIn ? t("home.enter") : t("home.stripLink")));
const logoSrc = computed(() => brand.logoLightUrl || brand.logoDarkUrl || "");
const markText = computed(() => (brand.siteName || brand.domain || "c").slice(0, 1).toUpperCase());

function pick(key: "kicker" | "title" | "subtitle" | "cta" | "ctaHint" | "stripTitle" | "stripText"): string {
  const source = locale.value === "en" ? brand.homeEn : brand.home;
  const value = source?.[key];
  if (typeof value === "string" && value.trim()) return value;
  return t(`home.${key}`);
}

const copy = computed(() => ({
  kicker: pick("kicker"),
  title: pick("title"),
  subtitle: pick("subtitle"),
  cta: pick("cta"),
  ctaHint: pick("ctaHint"),
  stripTitle: pick("stripTitle"),
  stripText: pick("stripText"),
}));

const titleParts = computed(() => {
  const raw = copy.value.title;
  const match = raw.match(/^([\s\S]*?[，,。.!！?？:：]\s*)([\s\S]+)$/);
  return match ? { lead: match[1], tail: match[2] } : { lead: raw, tail: "" };
});

const pills = computed(() => ["pill1", "pill2", "pill3", "pill4", "pill5"].map((key) => t(`home.${key}`)));

const features = computed(() => {
  const source = (locale.value === "en" ? brand.homeEn?.features : brand.home?.features) ?? [];
  return [1, 2, 3].map((n, index) => {
    const item = source[index];
    const title = item?.title?.trim() || t(`home.card${n}Title`);
    const hint = item?.hint?.trim() || t(`home.card${n}Hint`);
    return { title, hint };
  });
});

/** 取品牌主色的色相，让随机背景始终围绕品牌色变化。 */
function accentHue(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  const match = raw.match(/^#([0-9a-f]{6})$/i);
  if (!match) return 265;
  const value = Number.parseInt(match[1], 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (!delta) return 265;
  let hue = 0;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return Math.round((hue * 60 + 360) % 360);
}

function randomizeBackground(): void {
  const rand = (min: number, max: number) => min + Math.random() * (max - min);
  const jitter = (offset: number, spread = 28) => (baseHue + offset + Math.round(rand(-spread, spread)) + 360) % 360;
  const baseHue = accentHue();
  const style: Record<string, string> = {
    "--base": String(baseHue),
    "--h1": String(jitter(0, 12)),
    "--h2": String(jitter(-55, 16)),
    "--h3": String(jitter(58, 12)),
    "--h4": String(jitter(150, 14)),
  };
  ["1", "2", "3", "4"].forEach((index) => {
    style[`--l${index}`] = `${Math.round(rand(74, 88))}%`;
    style[`--p${index}x`] = `${Math.round(rand(4, 88))}%`;
    style[`--p${index}y`] = `${Math.round(rand(4, 88))}%`;
  });
  style["--a0"] = `${Math.round(rand(90, 250))}deg`;
  style["--a1"] = `${Math.round(rand(20, 160))}deg`;
  style["--a2"] = `${Math.round(rand(20, 160))}deg`;
  bgStyle.value = style;
}

function toggleLang(): void {
  setLocale(locale.value === "zh-CN" ? "en" : "zh-CN");
}

function openLogin(): void {
  void router.push({ name: session.isLoggedIn ? "files" : "login" });
}

onMounted(() => {
  // `/` 由服务端主题页接管；只有显式 ?spa=1 才进入旧首页兜底，避免无限刷新。
  if (!route.query.spa) {
    window.location.replace("/");
    return;
  }
  randomizeBackground();
});
</script>

<template>
  <div class="home-page" :style="bgStyle">
    <div class="home-bg" aria-hidden="true">
      <i class="home-sheet s1"></i>
      <i class="home-sheet s2"></i>
    </div>

    <div class="home-wrap">
      <header class="home-header">
        <div class="home-brand">
          <img v-if="logoSrc && !logoFailed" class="home-logo home-logo-img" :src="logoSrc" :alt="brand.siteName" @error="logoFailed = true" />
          <span v-else class="home-logo">{{ markText }}</span>
          <span class="home-brand-text">
            <b>{{ brand.siteName || "本站" }}</b>
            <small>{{ brand.tagline || t("home.kicker") }}</small>
          </span>
        </div>
        <div class="home-actions">
          <button class="home-lang" type="button" @click="toggleLang">{{ locale === "zh-CN" ? "EN" : "中" }}</button>
          <router-link class="home-login" :to="enterTarget">{{ session.isLoggedIn ? t("home.enter") : copy.cta }}</router-link>
        </div>
      </header>

      <section class="home-main">
        <div class="home-lead">
          <p class="home-kicker">{{ copy.kicker }}</p>
          <h1 class="home-title">
            {{ titleParts.lead }}<em v-if="titleParts.tail">{{ titleParts.tail }}</em>
          </h1>
          <p class="home-sub">{{ copy.subtitle }}</p>
          <div class="home-pills">
            <span v-for="(pill, index) in pills" :key="pill" class="home-pill" :class="{ on: index === 0 }">{{ pill }}</span>
          </div>
        </div>
      </section>

      <section class="home-cards">
        <article v-for="(item, index) in features" :key="index" class="home-card">
          <span class="home-card-icon">
            <svg v-if="index === 0" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 16V4m0 0L7 9m5-5 5 5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>
            <svg v-else-if="index === 1" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" stroke-width="1.7" /><circle cx="12" cy="12" r="2.4" fill="currentColor" /></svg>
            <svg v-else viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M14 4h6v6m0-6-9 9M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </span>
          <h3>{{ item.title }}</h3>
          <p>{{ item.hint }}</p>
        </article>
      </section>

      <div class="home-center">
        <button class="home-cta" type="button" @click="openLogin">{{ ctaLabel }}</button>
        <p class="home-hint">{{ session.isLoggedIn ? t("home.enterHint") : copy.ctaHint }}</p>
      </div>

      <section class="home-strip">
        <div>
          <b>{{ copy.stripTitle }}</b>
          <span>{{ copy.stripText }}</span>
        </div>
        <router-link class="home-strip-link" :to="enterTarget">{{ stripLink }}</router-link>
      </section>
    </div>
  </div>
</template>

<style scoped>
.home-page {
  position: relative;
  min-height: calc(100vh - 46px);
  overflow: hidden;
  color: #2a2140;
  background: hsl(var(--base, 268) 55% 97%);
  font-family: var(--font, "Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif);
}
.home-bg {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  overflow: hidden;
  background:
    radial-gradient(60% 48% at var(--p1x, 12%) var(--p1y, 8%), hsl(var(--h1, 268) 92% var(--l1, 82%) / 0.78), transparent 72%),
    radial-gradient(55% 46% at var(--p2x, 88%) var(--p2y, 86%), hsl(var(--h2, 300) 88% var(--l2, 84%) / 0.7), transparent 72%),
    radial-gradient(42% 38% at var(--p3x, 78%) var(--p3y, 12%), hsl(var(--h3, 200) 88% var(--l3, 84%) / 0.52), transparent 70%),
    radial-gradient(40% 36% at var(--p4x, 10%) var(--p4y, 88%), hsl(var(--h4, 340) 90% var(--l4, 86%) / 0.48), transparent 70%),
    linear-gradient(var(--a0, 160deg), hsl(var(--base, 268) 62% 98%), hsl(var(--base, 268) 48% 96%));
}
.home-sheet {
  position: absolute;
  left: -30%;
  top: -30%;
  width: 160%;
  height: 160%;
  pointer-events: none;
  opacity: 0.72;
  will-change: transform;
}
.home-sheet.s1 {
  background: linear-gradient(var(--a1, 118deg),
    transparent 8%,
    hsl(var(--h1, 268) 90% var(--l1, 86%) / 0.5) 32%,
    transparent 52%,
    hsl(var(--h2, 300) 88% var(--l2, 88%) / 0.46) 74%,
    transparent 94%);
  animation: home-sheet-a 72s ease-in-out infinite alternate, home-sheet-fade 28s ease-in-out infinite alternate;
}
.home-sheet.s2 {
  background: linear-gradient(var(--a2, 62deg),
    transparent 10%,
    hsl(var(--h3, 200) 85% var(--l3, 90%) / 0.42) 38%,
    transparent 58%,
    hsl(var(--h4, 340) 88% var(--l4, 90%) / 0.4) 82%,
    transparent 96%);
  animation: home-sheet-b 88s ease-in-out infinite alternate, home-sheet-fade2 36s ease-in-out infinite alternate;
}
@keyframes home-sheet-a {
  from { transform: translate3d(-4%, -3%, 0) rotate(0deg); }
  to { transform: translate3d(5%, 4%, 0) rotate(7deg); }
}
@keyframes home-sheet-b {
  from { transform: translate3d(4%, 3%, 0) rotate(4deg); }
  to { transform: translate3d(-5%, -4%, 0) rotate(-6deg); }
}
@keyframes home-sheet-fade {
  from { opacity: 0.42; }
  to { opacity: 0.78; }
}
@keyframes home-sheet-fade2 {
  from { opacity: 0.7; }
  to { opacity: 0.34; }
}
.home-wrap {
  position: relative;
  z-index: 1;
  max-width: 1080px;
  margin: 0 auto;
  padding: 0 32px 44px;
}
.home-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 22px 0;
}
.home-brand { display: flex; align-items: center; gap: 10px; }
.home-logo {
  width: 30px; height: 30px; border-radius: 50%;
  display: grid; place-items: center;
  color: #fff; font-weight: 800; font-size: 14px;
  background: linear-gradient(135deg, var(--accent, #6d5cff), hsl(var(--h2, 300) 85% 72%));
  box-shadow: 0 8px 20px hsl(var(--h1, 268) 80% 70% / 0.35);
}
.home-logo-img { object-fit: contain; background: transparent; }
.home-brand-text { display: flex; flex-direction: column; line-height: 1.25; }
.home-brand-text b { font-size: 15px; letter-spacing: -0.01em; }
.home-brand-text small { font-size: 11px; color: #6e6286; }
.home-actions { display: flex; align-items: center; gap: 14px; }
.home-lang {
  height: 30px; min-width: 40px; padding: 0 11px;
  border: 1px solid #ebe3f7; border-radius: 99px;
  background: rgb(255 255 255 / 0.8); color: #2a2140;
  font-size: 12px; cursor: pointer; backdrop-filter: blur(6px);
}
.home-lang:hover { border-color: #d9c9f5; }
.home-login {
  font-size: 12.5px; font-weight: 600; color: #2a2140;
  text-decoration: none; border-bottom: 1px solid #2a2140; padding-bottom: 2px;
}
.home-main { padding: 26px 0 12px; max-width: 900px; }
.home-kicker {
  margin: 0; font-size: 11px; letter-spacing: 0.18em; text-transform: uppercase; color: #6e6286;
}
.home-title {
  margin: 16px 0; font-size: clamp(34px, 5vw, 58px); line-height: 1.12;
  letter-spacing: -0.045em; font-weight: 800;
  text-wrap: balance; max-width: 15em;
}
.home-title em {
  font-style: normal;
  background: linear-gradient(100deg, hsl(var(--h1, 268) 78% 62%), hsl(var(--h2, 300) 82% 64%));
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
.home-sub { margin: 0; max-width: 560px; color: #6e6286; font-size: 14.5px; line-height: 1.9; }
.home-pills { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 22px; }
.home-pill {
  border: 1px solid #ebe3f7; background: rgb(255 255 255 / 0.7);
  border-radius: 99px; padding: 9px 15px; font-size: 12px; color: #6e6286;
}
.home-pill.on { background: #fff; color: #2a2140; border-color: #dccff8; box-shadow: 0 8px 20px rgb(120 90 200 / 0.12); }
.home-cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 34px; }
.home-card {
  border-radius: 26px; padding: 22px;
  background: rgb(255 255 255 / 0.78);
  border: 1px solid rgb(255 255 255 / 0.9);
  box-shadow: 0 22px 50px rgb(110 80 170 / 0.1);
  transition: transform 0.35s ease, box-shadow 0.35s ease, border-color 0.35s ease;
}
.home-card:hover { transform: translateY(-6px); box-shadow: 0 30px 60px rgb(110 80 170 / 0.18); border-color: rgb(255 255 255 / 1); }
.home-card-icon {
  width: 38px; height: 38px; border-radius: 14px;
  display: grid; place-items: center; color: hsl(var(--h1, 268) 70% 45%);
  background: hsl(var(--h1, 268) 80% 95% / 0.9);
}
.home-card h3 { margin: 16px 0 8px; font-size: 15px; letter-spacing: -0.01em; }
.home-card p { margin: 0; color: #6e6286; font-size: 12.5px; line-height: 1.8; }
.home-center { text-align: center; margin: 30px 0 0; }
.home-cta {
  display: inline-flex; align-items: center; gap: 8px;
  background: #2a2140; color: #fff; border: 0; border-radius: 99px;
  padding: 14px 24px; font-size: 13.5px; cursor: pointer;
  box-shadow: 0 14px 34px hsl(var(--h1, 268) 60% 30% / 0.28);
  transition: transform 0.25s ease, box-shadow 0.25s ease;
}
.home-cta:hover { transform: translateY(-2px); box-shadow: 0 20px 44px hsl(var(--h1, 268) 60% 30% / 0.34); }
.home-hint { margin: 10px 0 0; color: #6e6286; font-size: 11.5px; }
.home-strip {
  margin-top: 52px; border-radius: 26px; padding: 26px 28px;
  background: linear-gradient(120deg, rgb(255 255 255 / 0.85), hsl(var(--h1, 268) 60% 97% / 0.9));
  border: 1px solid rgb(255 255 255 / 0.9);
  display: flex; justify-content: space-between; gap: 20px; align-items: center; flex-wrap: wrap;
}
.home-strip b { display: block; font-size: 17px; letter-spacing: -0.02em; }
.home-strip span { display: block; color: #6e6286; font-size: 12px; margin-top: 5px; max-width: 62ch; }
.home-strip-link {
  background: #fff; border: 1px solid #ebe3f7; border-radius: 99px;
  padding: 11px 18px; font-size: 12.5px; color: #2a2140; text-decoration: none; font-weight: 600;
  white-space: nowrap;
}
@media (max-width: 900px) {
  .home-wrap { padding: 0 20px 34px; }
  .home-title { font-size: 38px; }
  .home-cards { grid-template-columns: 1fr; }
  .home-sheet { opacity: 0.5; }
}
@media (prefers-reduced-motion: reduce) {
  .home-sheet, .home-card, .home-card:hover { animation: none !important; transition: none !important; }
}
</style>
