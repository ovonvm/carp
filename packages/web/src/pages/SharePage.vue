<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { fileKindOf } from "../lib/file-kind";
import { useI18n } from "vue-i18n";
import type { FsEntry } from "@carp2/shared";
import { ApiError, apiGet, apiPost } from "../api";
import { setLocale } from "../i18n";
import { formatSize, formatTime } from "../lib/format";

interface ShareMeta {
  id: string;
  name: string;
  owner: string;
  ownerNickname?: string | null;
  ownerAvatar?: string | null;
  isDir: boolean;
  hasCode: boolean;
  allowDownload: boolean;
  expiresAt: number | null;
  locked: boolean;
}

const props = withDefaults(defineProps<{ sid?: string }>(), { sid: "" });
const { t, locale } = useI18n();
const sid = computed(() => props.sid || String(window.__CARP2_SHARE_SID__ ?? ""));

interface SharePreviewPlan {
  url: string;
  sessionId: string;
  title?: string;
}

const meta = ref<ShareMeta | null>(null);
const entries = ref<FsEntry[]>([]);
const curPath = ref("");
const loading = ref(true);
const error = ref("");
const code = ref("");
const unlockError = ref("");
const unlocking = ref(false);
const preview = ref<{ url: string; title: string } | null>(null);
const previewFrame = ref<HTMLIFrameElement | null>(null);
const previewLoading = ref(false);
const previewError = ref("");
const previewFallback = ref("");

const ownerName = computed(() => meta.value?.ownerNickname || meta.value?.owner || t("share.sharerFallback"));
const ownerInitial = computed(() => ownerName.value.slice(0, 1).toUpperCase() || "?");
const layoutClass = computed(() => {
  if (meta.value?.locked) return "is-lock";
  if (meta.value?.isDir) return "is-wide";
  return "is-narrow";
});

const singleEntry = computed(() => entries.value.find((entry) => entry.kind === "file") ?? entries.value[0]);

const remainingText = computed(() => {
  const expiresAt = meta.value?.expiresAt;
  if (!expiresAt) return t("share.permanentlyValid");
  const remaining = expiresAt - Date.now();
  if (remaining <= 0) return t("share.goneShort");
  const hours = Math.ceil(remaining / 3_600_000);
  if (hours < 1) return t("share.remainingUnderHour");
  if (hours <= 48) return t("share.remainingHours", { hours });
  return t("share.validUntil", { time: formatTime(new Date(expiresAt).toISOString()) });
});

const changeText = computed(() => (meta.value?.allowDownload ? t("share.downloadAllowed") : t("share.downloadDenied")));

const crumbs = computed(() => {
  const parts = curPath.value.split("/").filter(Boolean);
  return parts.map((name, index) => ({
    name,
    path: parts.slice(0, index + 1).join("/"),
  }));
});

const parentPath = computed(() => {
  const parts = curPath.value.split("/").filter(Boolean);
  return parts.slice(0, -1).join("/");
});

function toggleLocale(): void {
  setLocale(locale.value === "zh-CN" ? "en" : "zh-CN");
}

function explain(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "share_gone") return t("share.gone");
    if (err.code === "not_found") return t("share.notFound");
    return err.message;
  }
  return t("share.loadFailed");
}

async function loadMeta(): Promise<void> {
  const data = await apiGet<{ share: ShareMeta }>(`/api/s/${sid.value}`);
  meta.value = data.share;
}

async function loadList(path: string): Promise<void> {
  const data = await apiGet<{ path: string; entries: FsEntry[] }>(
    `/api/s/${sid.value}/list?path=${encodeURIComponent(path)}`,
  );
  curPath.value = data.path;
  entries.value = data.entries;
}

async function boot(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    await loadMeta();
    if (meta.value && !meta.value.locked) await loadList("");
  } catch (err) {
    error.value = explain(err);
  } finally {
    loading.value = false;
  }
}

async function refresh(): Promise<void> {
  if (!meta.value || meta.value.locked) return;
  try {
    await loadList(curPath.value);
  } catch (err) {
    error.value = explain(err);
  }
}

async function unlock(): Promise<void> {
  unlockError.value = "";
  unlocking.value = true;
  try {
    await apiPost(`/api/s/${sid.value}/unlock`, { code: code.value.trim() });
    await loadMeta();
    if (meta.value) await loadList("");
  } catch (err) {
    unlockError.value = explain(err);
  } finally {
    unlocking.value = false;
  }
}

function enter(entry: FsEntry): void {
  if (entry.kind !== "dir") return;
  void loadList(entry.path).catch((err: unknown) => {
    error.value = explain(err);
  });
}

function goTo(path: string): void {
  void loadList(path).catch((err: unknown) => {
    error.value = explain(err);
  });
}

function rawUrl(entry?: FsEntry): string {
  const path = entry?.path ?? "";
  return `/api/s/${sid.value}/raw${path ? `?path=${encodeURIComponent(path)}` : ""}`;
}

function viewUrl(entry?: FsEntry): string {
  const path = entry?.path ?? "";
  return `/api/s/${sid.value}/view${path ? `?path=${encodeURIComponent(path)}` : ""}`;
}

/** 插件预览只接管图片/音视频；PDF/文本/未知类型仍走查看页。 */
function canPluginPreview(entry: FsEntry | undefined): entry is FsEntry {
  if (!entry || entry.kind !== "file") return false;
  const kind = fileKindOf(entry.name);
  if (kind !== "image" && kind !== "audio" && kind !== "video") return false;
  return !entry.name.toLowerCase().endsWith(".svg");
}

async function openPreview(entry?: FsEntry): Promise<void> {
  if (!entry || previewLoading.value) return;
  if (!canPluginPreview(entry)) {
    window.open(viewUrl(entry), "_blank", "noopener,noreferrer");
    return;
  }

  previewLoading.value = true;
  previewError.value = "";
  previewFallback.value = viewUrl(entry);
  try {
    const plan = await apiPost<SharePreviewPlan>(`/api/s/${sid.value}/preview`, {
      path: entry.path,
    });
    if (!plan?.url) throw new Error(t("share.previewFailed"));
    preview.value = {
      url: plan.url,
      title: plan.title || entry.name,
    };
  } catch (err) {
    previewError.value = explain(err);
  } finally {
    previewLoading.value = false;
  }
}

function closePreview(): void {
  preview.value = null;
}

function onPreviewMessage(event: MessageEvent): void {
  if (event.origin !== location.origin) return;
  if (!preview.value || event.source !== previewFrame.value?.contentWindow) return;
  if (event.data && typeof event.data === "object" && event.data.type === "carp2.viewer.close") {
    closePreview();
  }
}

function onPreviewKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && preview.value) closePreview();
}

watch(preview, (value) => {
  document.body.style.overflow = value ? "hidden" : "";
});

function fileTag(name: string | undefined): string {
  if (!name) return "FILE";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "FILE";
  const ext = name.slice(dot + 1);
  return (ext.length > 4 ? ext.slice(0, 3) : ext).toUpperCase();
}

function kindOf(entry: FsEntry): string {
  return fileKindOf(entry.name, entry.kind === "dir");
}

watch(sid, () => {
  void boot();
});

onMounted(() => {
  window.addEventListener("message", onPreviewMessage);
  window.addEventListener("keydown", onPreviewKeydown);
  void boot();
});

onBeforeUnmount(() => {
  window.removeEventListener("message", onPreviewMessage);
  window.removeEventListener("keydown", onPreviewKeydown);
  document.body.style.overflow = "";
});
</script>

<template>
  <div class="sharex" :class="layoutClass">
    <div class="sharex-inner">
      <header class="sharex-head">
        <div class="sharex-user">
          <span class="sharex-avatar">
            <img v-if="meta?.ownerAvatar" :src="meta.ownerAvatar" alt="" />
            <template v-else>{{ ownerInitial }}</template>
          </span>
          <span class="sharex-user-name">{{ ownerName }}</span>
          <span class="sharex-badge">{{ t("share.badge") }}</span>
        </div>
        <button class="sharex-lang" type="button" :aria-label="t('common.language')" @click="toggleLocale">
          <span :class="{ on: locale === 'zh-CN' }">{{ t("common.langZh") }}</span>
          <i>/</i>
          <span :class="{ on: locale === 'en' }">{{ t("common.langEn") }}</span>
        </button>
      </header>

      <main class="sharex-main">
        <section v-if="loading" class="sharex-card sharex-state">
          <p class="sharex-muted">{{ t("share.loading") }}</p>
        </section>

        <section v-else-if="error" class="sharex-card sharex-state">
          <span class="sharex-state-mark">!</span>
          <h1>{{ t("share.openFailedTitle") }}</h1>
          <p class="sharex-muted">{{ error }}</p>
        </section>

        <section v-else-if="meta && meta.locked" class="sharex-card sharex-lock">
          <span class="sharex-lock-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="4" y="10" width="16" height="11" rx="2.5" />
              <path d="M8 10V7a4 4 0 0 1 8 0v3" />
            </svg>
          </span>
          <h1>{{ t("share.lockedTitle") }}</h1>
          <p class="sharex-muted">{{ t("share.locked") }}</p>
          <form class="sharex-lock-form" @submit.prevent="unlock">
            <input
              v-model="code"
              class="sharex-input"
              :placeholder="t('share.codePlaceholder')"
              autocomplete="off"
              :aria-label="t('share.codeLabel')"
            />
            <button class="sharex-btn sharex-primary" type="submit" :disabled="unlocking || !code.trim()">
              {{ unlocking ? t("share.unlocking") : t("share.unlock") }}
            </button>
          </form>
          <p v-if="unlockError" class="sharex-error">{{ unlockError }}</p>
        </section>

        <section v-else-if="meta && !meta.isDir" class="sharex-card sharex-single">
          <div class="sharex-file-head">
            <span class="sharex-file-icon">{{ fileTag(meta.name) }}</span>
            <div class="sharex-file-copy">
              <h1 :title="meta.name">{{ meta.name }}</h1>
              <p>{{ fileTag(meta.name) }}<template v-if="singleEntry"> · {{ formatSize(singleEntry.size) }}</template></p>
            </div>
          </div>

          <dl class="sharex-facts">
            <div>
              <dt>{{ t("share.remaining") }}</dt>
              <dd>{{ remainingText }}</dd>
            </div>
            <div>
              <dt>{{ t("share.downloadPermission") }}</dt>
              <dd>{{ changeText }}</dd>
            </div>
          </dl>

          <div class="sharex-actions" :class="{ 'is-one': !meta.allowDownload }">
            <a class="sharex-btn sharex-secondary" :href="viewUrl()" target="_blank" rel="noopener" @click.prevent="openPreview(singleEntry)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6" /><path d="M20 4 11 13" /><path d="M19 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5H10" /></svg>
              {{ t("share.preview") }}
            </a>
            <a v-if="meta.allowDownload" class="sharex-btn sharex-primary" :href="rawUrl(singleEntry)" download>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 20h16" /></svg>
              {{ t("share.downloadFile") }}
            </a>
          </div>
          <p class="sharex-note">{{ t("share.readOnlyNote") }}</p>
        </section>

        <section v-else-if="meta" class="sharex-card sharex-folder">
          <div class="sharex-folder-head">
            <span class="sharex-folder-icon">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5h6l2 2h9v9.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" /><path d="M3.5 7.5V6a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2" /></svg>
            </span>
            <div class="sharex-folder-copy">
              <div class="sharex-folder-title">
                <h1 :title="meta.name">{{ meta.name }}</h1>
                <span class="sharex-pill">{{ t("share.folderShare") }}</span>
              </div>
              <p>{{ remainingText }} · {{ changeText }} · {{ t("share.itemCount", { n: entries.length }) }}</p>
            </div>
          </div>

          <nav v-if="crumbs.length" class="sharex-crumbs" :aria-label="t('share.location')">
            <button type="button" @click="goTo('')">{{ meta.name }}</button>
            <template v-for="crumb in crumbs" :key="crumb.path">
              <span>/</span>
              <button type="button" @click="goTo(crumb.path)">{{ crumb.name }}</button>
            </template>
          </nav>

          <div class="sharex-list">
            <div
              v-for="entry in entries"
              :key="entry.path"
              class="sharex-row"
              :class="{ 'is-dir': entry.kind === 'dir', 'no-download': !meta.allowDownload }"
              :role="entry.kind === 'dir' ? 'button' : undefined"
              :tabindex="entry.kind === 'dir' ? 0 : undefined"
              @click="enter(entry)"
              @keydown.enter="enter(entry)"
            >
              <span class="sharex-row-icon" :data-kind="kindOf(entry)">
                <svg v-if="entry.kind === 'dir'" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5h6l2 2h9v9.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" /></svg>
                <template v-else>{{ fileTag(entry.name) }}</template>
              </span>
              <span class="sharex-row-name" :title="entry.name">{{ entry.name }}</span>
              <span class="sharex-row-size">{{ entry.kind === "dir" ? "—" : formatSize(entry.size) }}</span>
              <span class="sharex-row-actions" @click.stop>
                <a v-if="entry.kind === 'file'" class="sharex-icon-btn" :href="viewUrl(entry)" target="_blank" rel="noopener" :aria-label="t('share.preview')" :title="t('share.preview')" @click.prevent="openPreview(entry)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6" /><path d="M20 4 11 13" /><path d="M19 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5H10" /></svg>
                </a>
                <a v-if="entry.kind === 'file' && meta.allowDownload" class="sharex-icon-btn" :href="rawUrl(entry)" download :aria-label="t('share.downloadFile')" :title="t('share.downloadFile')">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M4 20h16" /></svg>
                </a>
              </span>
            </div>
            <p v-if="entries.length === 0" class="sharex-empty">{{ t("share.emptyFolder") }}</p>
          </div>

          <div class="sharex-folder-foot">
            <button class="sharex-refresh" type="button" @click="refresh">{{ t("share.refresh") }}</button>
          </div>
        </section>
      </main>
    </div>

    <div v-if="preview" class="sharex-preview" role="dialog" aria-modal="true" :aria-label="preview.title" @click.self="closePreview">
      <div class="sharex-preview-shell">
        <header class="sharex-preview-head">
          <span :title="preview.title">{{ preview.title }}</span>
          <button type="button" :aria-label="t('share.closePreview')" :title="t('share.closePreview')" @click="closePreview">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <iframe
          ref="previewFrame"
          class="sharex-preview-frame"
          :src="preview.url"
          :title="preview.title"
          allow="autoplay; fullscreen; encrypted-media"
        ></iframe>
      </div>
    </div>

    <div v-if="previewError" class="sharex-preview-toast" role="alert">
      <span>{{ previewError }}</span>
      <a v-if="previewFallback" :href="previewFallback" target="_blank" rel="noopener">{{ t("share.openInNewTab") }}</a>
      <button type="button" :aria-label="t('share.closePreview')" @click="previewError = ''">×</button>
    </div>
  </div>
</template>

<style scoped>
.sharex {
  min-height: 100vh;
  padding: 28px 20px 56px;
  background: var(--bg);
  color: var(--text);
}
.sharex-inner {
  width: min(780px, 100%);
  margin: 0 auto;
}
.sharex.is-narrow .sharex-inner { width: min(560px, 100%); }
.sharex.is-lock .sharex-inner { width: min(520px, 100%); }
.sharex-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 24px;
}
.sharex-user { display: flex; align-items: center; gap: 10px; min-width: 0; }
.sharex-avatar {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--accent);
  color: var(--accent-text, #fff);
  font-size: 14px;
  font-weight: 650;
  flex: none;
  overflow: hidden;
}
.sharex-avatar img { width: 100%; height: 100%; object-fit: cover; }
.sharex-user-name {
  font-size: 13px;
  font-weight: 600;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sharex-badge {
  padding: 3px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 10%, var(--surface));
  color: var(--muted);
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
}
.sharex-lang {
  display: inline-flex;
  gap: 3px;
  border: 0;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  padding: 6px;
}
.sharex-lang i { font-style: normal; opacity: 0.5; }
.sharex-lang .on { color: var(--text); }
.sharex-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: 0 18px 44px rgba(15, 23, 42, 0.06);
}
.sharex-state { padding: 34px 28px; text-align: center; }
.sharex-state-mark {
  display: inline-grid;
  place-items: center;
  width: 38px;
  height: 38px;
  margin-bottom: 12px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--danger) 12%, var(--surface));
  color: var(--danger);
  font-weight: 700;
}
.sharex-state h1 { margin: 0 0 6px; font-size: 19px; }
.sharex-muted { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.75; }

.sharex-single { padding: 26px 28px 22px; }
.sharex-file-head { display: flex; align-items: center; gap: 16px; padding-bottom: 22px; }
.sharex-file-icon {
  display: grid;
  place-items: center;
  width: 58px;
  height: 58px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent) 12%, var(--surface));
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  flex: none;
}
.sharex-file-copy { min-width: 0; }
.sharex-file-copy h1 {
  margin: 0 0 4px;
  font-size: 20px;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.sharex-file-copy p { margin: 0; color: var(--muted); font-size: 12px; }
.sharex-facts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin: 0;
  padding: 16px 0;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}
.sharex-facts div + div { border-left: 1px solid var(--border); padding-left: 18px; }
.sharex-facts dt { color: var(--muted); font-size: 11px; margin-bottom: 5px; }
.sharex-facts dd { margin: 0; font-size: 13px; font-weight: 600; }
.sharex-actions { display: grid; grid-template-columns: 1fr 1.12fr; gap: 10px; padding-top: 18px; }
.sharex-actions.is-one { grid-template-columns: 1fr; }
.sharex-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 40px;
  padding: 0 14px;
  border-radius: 9px;
  border: 1px solid transparent;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.sharex-btn svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.sharex-primary { background: var(--accent); color: var(--accent-text, #fff); }
.sharex-primary:hover { background: var(--accent-strong, var(--accent)); }
.sharex-primary:disabled { opacity: 0.55; cursor: default; }
.sharex-secondary { background: var(--surface); border-color: var(--border); color: var(--text); }
.sharex-secondary:hover { border-color: var(--accent); color: var(--accent); }
.sharex-note { margin: 14px 0 0; color: var(--muted); font-size: 11px; line-height: 1.6; }

.sharex-folder { overflow: hidden; }
.sharex-folder-head {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 22px 24px 18px;
  border-bottom: 1px solid var(--border);
}
.sharex-folder-icon {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--accent) 11%, var(--surface));
  color: var(--accent);
  flex: none;
}
.sharex-folder-icon svg { width: 23px; height: 23px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linejoin: round; }
.sharex-folder-copy { min-width: 0; flex: 1; }
.sharex-folder-title { display: flex; align-items: center; gap: 10px; min-width: 0; }
.sharex-folder-title h1 { margin: 0; font-size: 17px; line-height: 1.35; overflow-wrap: anywhere; }
.sharex-pill {
  margin-left: auto;
  padding: 3px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 11%, var(--surface));
  color: var(--accent);
  font-size: 10.5px;
  white-space: nowrap;
}
.sharex-folder-copy p { margin: 4px 0 0; color: var(--muted); font-size: 11.5px; }
.sharex-crumbs { display: flex; flex-wrap: wrap; gap: 5px; padding: 10px 24px 0; font-size: 11px; color: var(--muted); }
.sharex-crumbs button {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 2px 0;
  cursor: pointer;
}
.sharex-crumbs button:hover { color: var(--accent); }
.sharex-list { padding: 0 24px; }
.sharex-row {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr) auto auto;
  gap: 10px;
  align-items: center;
  min-height: 52px;
  border-bottom: 1px solid var(--border);
  font-size: 12.5px;
}
.sharex-row:last-of-type { border-bottom: 0; }
.sharex-row.no-download { grid-template-columns: 30px minmax(0, 1fr) auto auto; }
.sharex-row.is-dir { cursor: pointer; }
.sharex-row.is-dir:hover .sharex-row-name { color: var(--accent); }
.sharex-row-icon {
  display: grid;
  place-items: center;
  width: 27px;
  height: 27px;
  border-radius: 6px;
  background: var(--surface-2, color-mix(in srgb, var(--text) 4%, var(--surface)));
  color: var(--muted);
  font-size: 7.5px;
  font-weight: 700;
  line-height: 1;
}
.sharex-row-icon[data-kind="image"],
.sharex-row-icon[data-kind="audio"],
.sharex-row-icon[data-kind="video"] { color: var(--accent); }
.sharex-row-icon[data-kind="folder"] { background: transparent; color: var(--accent); }
.sharex-row-icon svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.6; }
.sharex-row-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sharex-row-size { color: var(--muted); font-size: 11px; white-space: nowrap; }
.sharex-row-actions { display: flex; gap: 4px; justify-self: end; }
.sharex-icon-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border: 1px solid var(--border);
  border-radius: 7px;
  color: var(--muted);
  background: var(--surface);
}
.sharex-icon-btn:hover { color: var(--accent); border-color: var(--accent); }
.sharex-icon-btn svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.sharex-empty { padding: 20px 0; margin: 0; color: var(--muted); font-size: 12px; }
.sharex-folder-foot { display: flex; justify-content: flex-end; padding: 10px 24px 14px; }
.sharex-refresh {
  border: 0;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.sharex-refresh:hover { color: var(--accent); }

.sharex-lock { padding: 28px; }
.sharex-lock-icon {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  margin-bottom: 18px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--accent) 11%, var(--surface));
  color: var(--accent);
}
.sharex-lock-icon svg { width: 21px; height: 21px; fill: none; stroke: currentColor; stroke-width: 1.6; }
.sharex-lock h1 { margin: 0 0 6px; font-size: 22px; }
.sharex-lock-form { display: flex; flex-direction: column; gap: 10px; margin-top: 20px; }
.sharex-input {
  width: 100%;
  min-height: 42px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  box-sizing: border-box;
}
.sharex-input:focus { outline: 2px solid color-mix(in srgb, var(--accent) 30%, transparent); border-color: var(--accent); }
.sharex-lock-form .sharex-btn { width: 100%; }
.sharex-error { margin: 12px 0 0; color: var(--danger); font-size: 12px; }

.sharex-preview {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgb(5 8 14 / 68%);
  backdrop-filter: blur(4px);
}
.sharex-preview-shell {
  display: flex;
  flex-direction: column;
  width: min(1080px, calc(100vw - 32px));
  height: min(78vh, 760px);
  overflow: hidden;
  border: 1px solid #1e293b;
  border-radius: 16px;
  background: #0b1220;
  box-shadow: 0 30px 80px rgb(0 0 0 / 38%);
}
.sharex-preview-head {
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 46px;
  padding: 0 12px 0 16px;
  border-bottom: 1px solid #1e293b;
  background: #111a2e;
  color: #e2e8f0;
  font-size: 12.5px;
  font-weight: 600;
}
.sharex-preview-head span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sharex-preview-head button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin-left: auto;
  border: 1px solid #1e293b;
  border-radius: 8px;
  background: #111a2e;
  color: #cbd5e1;
  cursor: pointer;
}
.sharex-preview-head button:hover { border-color: #3b82f6; color: #fff; }
.sharex-preview-head svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.sharex-preview-frame { flex: 1; width: 100%; border: 0; background: #0b1220; }
.sharex-preview-toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 90;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: min(460px, calc(100vw - 40px));
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
  box-shadow: 0 16px 36px rgb(15 23 42 / 14%);
}
.sharex-preview-toast a { color: var(--accent); white-space: nowrap; }
.sharex-preview-toast button {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

@media (max-width: 640px) {
  .sharex { padding: 18px 14px 40px; }
  .sharex-head { margin-bottom: 18px; }
  .sharex-user-name { max-width: 150px; }
  .sharex-card { border-radius: 12px; }
  .sharex-single { padding: 20px 18px 18px; }
  .sharex-file-head { gap: 13px; padding-bottom: 18px; }
  .sharex-file-icon { width: 48px; height: 48px; font-size: 10px; }
  .sharex-file-copy h1 { font-size: 18px; }
  .sharex-facts { gap: 10px; padding: 14px 0; }
  .sharex-facts div + div { padding-left: 12px; }
  .sharex-facts dd { font-size: 12px; }
  .sharex-actions { grid-template-columns: 1fr; }
  .sharex-folder-head { padding: 18px 16px 15px; gap: 11px; }
  .sharex-folder-icon { width: 40px; height: 40px; border-radius: 9px; }
  .sharex-folder-title { gap: 7px; }
  .sharex-folder-title h1 { font-size: 15px; }
  .sharex-folder-copy p { font-size: 10.5px; }
  .sharex-crumbs { padding: 8px 16px 0; }
  .sharex-list { padding: 0 16px; }
  .sharex-row { grid-template-columns: 28px minmax(0, 1fr) auto auto; gap: 7px; font-size: 12px; }
  .sharex-row-size { font-size: 10.5px; }
  .sharex-icon-btn { width: 26px; height: 26px; }
  .sharex-folder-foot { padding: 8px 16px 12px; }
  .sharex-lock { padding: 22px 20px; }
  .sharex-preview { padding: 8px; }
  .sharex-preview-shell { width: 100%; height: min(86vh, 760px); border-radius: 12px; }
  .sharex-preview-head { min-height: 42px; padding-left: 12px; }
}
</style>
