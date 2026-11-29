<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { VERSION } from "@carp2/shared";
import { apiGet, apiPost } from "../api";
import { setLocale, type AppLocale } from "../i18n";
import { getStoredMode, setMode, type ColorMode } from "../prefs";
import {
  skins,
  activeSkinId,
  selectSkin,
  skinRotation,
  SKIN_WEEKDAYS,
  setSkinRotationEnabled,
  setSkinRotationDay,
  todayWeekday,
  findSkin,
  type SkinWeekday,
} from "../lib/skins";
import { useSession } from "../stores/session";
import UsageBar from "../components/UsageBar.vue";
import type { UserPublicView } from "@carp2/shared";

function scrollToSection(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const profile = ref<UserPublicView | null>(null);

const SECTION_IDS = [
  "settings-account",
  "settings-about",
  "settings-appearance",
  "settings-storage",
] as const;
const activeSection = ref<string>(SECTION_IDS[0]);

function trackSection(): void {
  let current: string = SECTION_IDS[0];
  for (const id of SECTION_IDS) {
    const el = document.getElementById(id);
    if (el && el.getBoundingClientRect().top <= 150) current = id;
  }
  activeSection.value = current;
}

const { t, locale } = useI18n();
const session = useSession();
const origin = window.location.origin;

interface SystemInfo {
  version: string;
  platform: string;
  arch: string;
  node: string;
  uptimeMs: number;
  lanAddresses: string[];
}

const system = ref<SystemInfo | null>(null);
const PLATFORM_LABELS: Record<string, string> = { win32: "Windows", linux: "Linux", darwin: "macOS" };
const platformText = computed(() => {
  const item = system.value;
  if (!item) return "—";
  return `${PLATFORM_LABELS[item.platform] ?? item.platform} · ${item.arch}`;
});
const lanText = computed(() => (system.value?.lanAddresses.length ? system.value.lanAddresses.join("、") : t("settings.none")));
const uptimeText = computed(() => {
  const ms = system.value?.uptimeMs ?? 0;
  const minutes = Math.floor(ms / 60000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (locale.value === "zh-CN") return `${days ? `${days} 天 ` : ""}${hours} 小时 ${mins} 分`;
  return `${days ? `${days}d ` : ""}${hours}h ${mins}m`;
});

onMounted(async () => {
  try {
    system.value = await apiGet<SystemInfo>("/api/system/info");
  } catch {
    system.value = null;
  }
  try {
    const data = await apiGet<{ user: UserPublicView }>("/api/auth/me");
    profile.value = data.user;
  } catch {
    profile.value = null;
  }
  trackSection();
  window.addEventListener("scroll", trackSection, { passive: true });
});

onUnmounted(() => {
  window.removeEventListener("scroll", trackSection);
});

const mode = computed<ColorMode>(() => getStoredMode() ?? "system");
const skinWeekday = computed(() => todayWeekday());
const skinTodayLabel = computed(
  () => findSkin(skinRotation.days[skinWeekday.value] ?? "")?.label ?? t("settings.skinNone"),
);
const hasWeeklySkins = computed(() => skins.some((skin) => !skin.builtin && skin.id.startsWith("weekly-")));

function toggleSkinRotation(event: Event): void {
  setSkinRotationEnabled((event.target as HTMLInputElement).checked);
}

function changeSkinDay(day: SkinWeekday, event: Event): void {
  setSkinRotationDay(day, (event.target as HTMLSelectElement).value);
}
const reindexing = ref(false);
const maintainMessage = ref("");

async function runReindex(): Promise<void> {
  reindexing.value = true;
  maintainMessage.value = "";
  try {
    const result = await apiPost<{ files: number; bytes: number }>("/api/fs/reindex");
    maintainMessage.value = t("files.reindexed", {
      files: result.files,
      size: result.bytes >= 1024 * 1024 ? `${(result.bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(result.bytes / 1024))} KB`,
    });
  } catch {
    maintainMessage.value = t("files.reindexFailed");
  } finally {
    reindexing.value = false;
  }
}

function changeLocale(event: Event): void {
  setLocale((event.target as HTMLSelectElement).value as AppLocale);
}

function changeMode(value: ColorMode): void {
  setMode(value);
}
</script>

<template>
  <div class="page settings-page">
    <div class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("settings.title") }}</p>
        <h1>{{ t("settings.title") }}</h1>
        <p class="page-sub">{{ t("settings.subtitle") }}</p>
      </div>
    </div>

    <div class="settings-page-grid">
<section id="settings-account" class="panel">
        <h2 class="panel-title">{{ t("settings.account") }}</h2>
        <dl class="kv">
          <dt>{{ t("account.username") }}</dt>
          <dd>{{ session.user?.username ?? "—" }}</dd>
          <dt>{{ t("account.role") }}</dt>
          <dd>{{ session.user ? t(`common.role.${session.user.role}`) : "—" }}</dd>
          <template v-if="profile?.email">
            <dt>{{ t("account.email") }}</dt>
            <dd class="mono">{{ profile.email }}</dd>
          </template>
          <template v-if="profile?.phone">
            <dt>{{ t("account.phone") }}</dt>
            <dd class="mono">{{ profile.phone }}</dd>
          </template>
          <dt>{{ t("account.directory") }}</dt>
          <dd class="mono">file/{{ profile?.rootPath ?? session.user?.username }}/</dd>
          <dt>{{ t("account.createdAt") }}</dt>
          <dd>{{ profile?.createdAt?.slice(0, 10) ?? "—" }}</dd>
        </dl>
        <UsageBar />
        <div class="settings-actions">
          <router-link class="btn btn-ghost" to="/account">{{ t("settings.manageAccount") }}</router-link>
          <button class="btn btn-ghost" type="button" :disabled="reindexing" @click="runReindex">
            {{ reindexing ? t("settings.reindexing") : t("files.reindex") }}
          </button>
        </div>
        <p v-if="maintainMessage" class="field-hint">{{ maintainMessage }}</p>
      </section>

<section v-if="session.user?.isSuper" id="settings-about" class="panel">
        <h2 class="panel-title">{{ t("settings.about") }}</h2>
        <dl class="kv">
          <dt>{{ t("settings.version") }}</dt>
          <dd>{{ VERSION }}</dd>
          <dt>{{ t("settings.address") }}</dt>
          <dd class="mono">{{ origin }}</dd>
          <dt>{{ t("settings.lanAddress") }}</dt>
          <dd class="mono">{{ lanText }}</dd>
          <dt>{{ t("settings.platform") }}</dt>
          <dd>{{ platformText }}</dd>
          <dt>{{ t("settings.nodeVersion") }}</dt>
          <dd class="mono">{{ system?.node ?? "—" }}</dd>
          <dt>{{ t("settings.uptime") }}</dt>
          <dd>{{ uptimeText }}</dd>
          <dt>{{ t("settings.storage") }}</dt>
          <dd>{{ t("settings.storageValue") }}</dd>
        </dl>
      </section>

<section id="settings-appearance" class="panel" :class="{ 'span-2': session.user?.isSuper }">
        <h2 class="panel-title">{{ t("settings.appearance") }}</h2>

        <label class="field field-wide">
          <span class="field-label">{{ t("settings.language") }}</span>
          <select class="input" :value="locale" @change="changeLocale">
            <option value="zh-CN">简体中文</option>
            <option value="en">English</option>
          </select>
          <span class="field-hint">{{ t("settings.languageHint") }}</span>
        </label>

        <div class="field field-wide">
          <span class="field-label">{{ t("settings.skin") }}</span>
          <div class="skin-grid">
            <button
              v-for="skin in skins"
              :key="skin.id"
              class="skin-card"
              :class="{ active: activeSkinId === skin.id }"
              type="button"
              @click="selectSkin(skin.id)"
            >
              <span class="skin-preview" :style="{ background: skin.preview?.bg ?? '#f2f3f8' }">
                <i :style="{ background: skin.preview?.surface ?? '#fff' }"></i>
                <b :style="{ background: skin.preview?.accent ?? '#6d5cff' }"></b>
              </span>
              <span class="skin-name">{{ skin.label }}</span>
              <span class="skin-meta">{{ skin.builtin ? t("settings.skinBuiltin") : t("settings.skinPlugin") }}</span>
            </button>
          </div>
          <span class="field-hint">{{ t("settings.skinHint") }}</span>

          <div class="skin-daily">
            <label class="switch-row">
              <input type="checkbox" :checked="skinRotation.enabled" @change="toggleSkinRotation" />
              <span>
                <b>{{ t("settings.skinDaily") }}</b>
                <small>{{ t("settings.skinDailyHint") }}</small>
              </span>
            </label>
            <div class="skin-daily-meta">
              <span>{{ t("settings.skinToday") }}</span>
              <strong>{{ skinTodayLabel }}</strong>
              <span v-if="!hasWeeklySkins" class="skin-daily-warn">{{ t("settings.skinNoPack") }}</span>
              <span v-else class="skin-daily-note">{{ t("settings.skinFixedHint") }}</span>
            </div>
            <div v-if="skinRotation.enabled" class="skin-week">
              <label v-for="day in SKIN_WEEKDAYS" :key="day">
                <span>{{ t(`settings.skinWeekdays.${day}`) }}</span>
                <select class="input" :value="skinRotation.days[day]" @change="changeSkinDay(day, $event)">
                  <option v-for="skin in skins" :key="skin.id" :value="skin.id">{{ skin.label }}</option>
                </select>
              </label>
            </div>
          </div>
        </div>

        <div class="field field-wide">
          <span class="field-label">{{ t("settings.colorMode") }}</span>
          <div class="segmented" role="radiogroup" :aria-label="t('settings.colorMode')">
            <button
              v-for="item in (['system', 'light', 'dark'] as ColorMode[])"
              :key="item"
              class="segmented-item"
              :class="{ active: mode === item }"
              type="button"
              role="radio"
              :aria-checked="mode === item"
              @click="changeMode(item)"
            >
              {{ t(`settings.mode.${item}`) }}
            </button>
          </div>
          <span class="field-hint">{{ t("settings.colorModeHint") }}</span>
        </div>
      </section>
    </div>
  </div>
</template>
