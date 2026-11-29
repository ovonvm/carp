<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { apiGet, ApiError } from "../api";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { readBrand } from "../brand";
import { setLocale } from "../i18n";
import Icon from "../components/Icon.vue";
import { useSession } from "../stores/session";

const { t, locale } = useI18n();
const session = useSession();
const router = useRouter();
const brand = readBrand();

const homeCopy = computed(() => {
  const base = brand.home;
  const alt = brand.homeEn;
  if (locale.value !== "en") return base;
  const features = Array.from({ length: 3 }, (_, i) => ({
    title: alt?.features?.[i]?.title || base.features?.[i]?.title || "",
    hint: alt?.features?.[i]?.hint || base.features?.[i]?.hint || "",
  }));
  return {
    title: alt?.title || base.title,
    subtitle: alt?.subtitle || base.subtitle,
    features,
  };
});

function toggleLang(): void {
  setLocale(locale.value === "zh-CN" ? "en" : "zh-CN");
}

const username = ref("");
const password = ref("");
const totp = ref("");
const needsTotp = ref(false);
const error = ref("");
const busy = ref(false);
const mode = ref<"login" | "register">("login");
const features = ref({ allowRegistration: false, allowSelfDeletion: false });
const email = ref("");
const phone = ref("");

onMounted(async () => {
  try {
    features.value = await apiGet<{ allowRegistration: boolean; allowSelfDeletion: boolean }>("/api/auth/features");
  } catch {
    // 特性开关读取失败时保持仅登录。
  }
});

async function register(): Promise<void> {
  if (busy.value) return;
  error.value = "";
  if (!username.value.trim() && !email.value.trim() && !phone.value.trim()) {
    error.value = t("auth.registerNeedsIdentifier");
    return;
  }
  busy.value = true;
  try {
    await session.register({
      username: username.value.trim() || undefined,
      email: email.value.trim() || undefined,
      phone: phone.value.trim() || undefined,
      password: password.value,
    });
    await router.push({ name: "files" });
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("auth.registerFailed");
  } finally {
    busy.value = false;
  }
}

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = "";
  busy.value = true;
  try {
    await session.login(username.value.trim(), password.value, needsTotp.value ? totp.value.trim() : undefined);
    await router.push({ name: "files" });
  } catch (err) {
    if (err instanceof ApiError && err.code === "totp_required") {
      needsTotp.value = true;
      error.value = "";
      return;
    }
    error.value = err instanceof Error ? err.message : t("auth.loginFailed");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="auth-landing">
    <button class="auth-lang" type="button" @click="toggleLang" :title="t('common.langZh') + ' / ' + t('common.langEn')">
      {{ locale === "zh-CN" ? "EN" : "中" }}
    </button>
    <div class="auth-hero">
      <header class="auth-brand">
        <span class="auth-logo">
          <img v-if="brand.logoLightUrl" :src="brand.logoLightUrl" alt="" />
          <template v-else>c</template>
        </span>
        <div class="auth-brand-text">
          <b>{{ brand.siteName || "本站" }}</b>
          <span v-if="brand.tagline">{{ brand.tagline }}</span>
        </div>
      </header>

      <h1 class="auth-hero-title">{{ homeCopy.title || t("auth.heroTitle") }}</h1>
      <p class="auth-hero-sub">{{ homeCopy.subtitle || t("auth.heroSub") }}</p>

      <ul class="auth-features">
        <li>
          <span class="auth-feature-icon"><Icon name="upload" :size="16" /></span>
          <div>
            <b>{{ homeCopy.features?.[0]?.title || t("auth.featureUploadTitle") }}</b>
            <small>{{ homeCopy.features?.[0]?.hint || t("auth.featureUploadHint") }}</small>
          </div>
        </li>
        <li>
          <span class="auth-feature-icon"><Icon name="copy" :size="16" /></span>
          <div>
            <b>{{ homeCopy.features?.[1]?.title || t("auth.featureShareTitle") }}</b>
            <small>{{ homeCopy.features?.[1]?.hint || t("auth.featureShareHint") }}</small>
          </div>
        </li>
        <li>
          <span class="auth-feature-icon"><Icon name="plug" :size="16" /></span>
          <div>
            <b>{{ homeCopy.features?.[2]?.title || t("auth.featurePluginTitle") }}</b>
            <small>{{ homeCopy.features?.[2]?.hint || t("auth.featurePluginHint") }}</small>
          </div>
        </li>
      </ul>

      <div class="auth-visual" aria-hidden="true">
        <div class="auth-visual-head">
          <span class="auth-visual-dots"><i></i><i></i><i></i></span>
          <span>{{ brand.siteName || "本站" }} · {{ t("auth.visualTitle") }}</span>
        </div>
        <div class="auth-visual-grid">
          <div class="auth-tile t1"><span class="auth-tile-icon"><Icon name="photo" :size="14" /></span><b>{{ t("auth.demoPhoto") }}</b><small>4.2 MB</small></div>
          <div class="auth-tile t2"><span class="auth-tile-icon"><Icon name="music" :size="14" /></span><b>{{ t("auth.demoAudio") }}</b><small>24 MB</small></div>
          <div class="auth-tile t3"><span class="auth-tile-icon"><Icon name="file" :size="14" /></span><b>{{ t("auth.demoDoc") }}</b><small>1.8 MB</small></div>
          <div class="auth-tile t4"><span class="auth-tile-icon"><Icon name="folder" :size="14" /></span><b>{{ t("auth.demoFolder") }}</b><small>{{ t("auth.demoFolderMeta") }}</small></div>
        </div>
        <div class="auth-visual-row">
          <span class="auth-share-pill"><Icon name="copy" :size="12" /> /s/demo-link… · {{ t("auth.demoShareDays", { n: 7 }) }}</span>
          <span class="auth-progress"><i></i></span>
        </div>
      </div>

      <p class="auth-hero-foot">
        <span>{{ t("auth.footLocal") }}</span><span>·</span><span>{{ t("auth.footPlugin") }}</span><span>·</span><span>{{ t("auth.footDark") }}</span>
      </p>
    </div>

    <div class="auth-panel">
      <div class="auth-card">
        <div class="auth-head">
          <h1>{{ t(mode === "register" ? "auth.registerTitle" : "auth.loginTitle", { name: brand.siteName || "" }) }}</h1>
          <p v-if="brand.tagline">{{ t("auth.tagline", { tagline: brand.tagline }) }}</p>
        </div>

        <form v-if="mode === 'login'" class="form" @submit.prevent="submit">
          <label class="field">
            <span class="field-label">{{ t("auth.username") }}</span>
            <input v-model="username" class="input" name="username" autocomplete="username" autofocus required />
          </label>
          <label class="field">
            <span class="field-label">{{ t("auth.password") }}</span>
            <input
              v-model="password"
              class="input"
              type="password"
              name="password"
              autocomplete="current-password"
              required
            />
          </label>
          <label v-if="needsTotp" class="field">
            <span class="field-label">{{ t("auth.totpCode") }}</span>
            <input
              v-model="totp"
              class="input"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="10"
              placeholder="123456"
              required
            />
            <span class="field-hint">{{ t("auth.totpHint") }}</span>
          </label>

          <p v-if="error" class="alert" role="alert">{{ error }}</p>

          <button class="btn btn-primary btn-block" type="submit" :disabled="busy">
            {{ busy ? t("auth.submitting") : t("auth.submit") }}
          </button>
        </form>

        <form v-else class="form" @submit.prevent="register">
          <p class="form-hint">{{ t("auth.registerHint") }}</p>
          <label class="field">
            <span class="field-label">{{ t("auth.username") }}</span>
            <input v-model="username" class="input" autocomplete="username" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("auth.email") }}</span>
            <input v-model="email" class="input" type="email" autocomplete="email" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("auth.phone") }}</span>
            <input v-model="phone" class="input" type="tel" autocomplete="tel" />
          </label>
          <label class="field">
            <span class="field-label">{{ t("auth.password") }}</span>
            <input v-model="password" class="input" type="password" autocomplete="new-password" required />
          </label>

          <p v-if="error" class="alert" role="alert">{{ error }}</p>

          <button class="btn btn-primary btn-block" type="submit" :disabled="busy">
            {{ busy ? t("auth.registering") : t("auth.register") }}
          </button>
        </form>

        <div v-if="features.allowRegistration" class="auth-switch">
          <button v-if="mode === 'login'" class="link-btn" type="button" @click="mode = 'register'">
            {{ t("auth.toRegister") }}
          </button>
          <button v-else class="link-btn" type="button" @click="mode = 'login'">
            {{ t("auth.toLogin") }}
          </button>
        </div>
      </div>
      <p class="auth-panel-foot">© {{ new Date().getFullYear() }} {{ brand.siteName || "本站" }}</p>
    </div>
  </section>
</template>
