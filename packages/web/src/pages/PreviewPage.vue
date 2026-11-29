<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import type { FileCapabilities } from "@carp2/shared";
import { useSession } from "../stores/session";
import {
  getFileCapabilities,
  getPreviewTicket,
  getTextPreview,
  type TextPreview,
} from "../lib/files";
import { apiGet } from "../api";

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const session = useSession();

const loading = ref(true);
const error = ref("");
const capabilities = ref<FileCapabilities | null>(null);
const text = ref<TextPreview | null>(null);
const mediaUrl = ref("");
const name = computed(() => capabilities.value?.name ?? "");
const kind = computed(() => capabilities.value?.viewerKind ?? "other");
const parent = computed(() => {
  const value = capabilities.value?.path ?? "";
  const index = value.lastIndexOf("/");
  return index > 0 ? value.slice(0, index) : "";
});

async function load(): Promise<void> {
  const path = typeof route.query.path === "string" ? route.query.path : "";
  if (!path) {
    error.value = t("preview.emptyPath");
    loading.value = false;
    return;
  }
  try {
    capabilities.value = await getFileCapabilities(path);
    if (!session.can("preview") || kind.value === "other") {
      error.value = t("preview.noPreview");
      return;
    }
    if (kind.value === "text") {
      text.value = await getTextPreview(path);
      return;
    }
    if (kind.value === "pdf") {
      const ticket = await getPreviewTicket(path);
      mediaUrl.value = ticket.url;
      return;
    }
    error.value = t("preview.noPreview");
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function download(): Promise<void> {
  if (!capabilities.value) return;
  try {
    const ticket = await apiGet<{ token: string; expiresAt: number }>(
      `/api/fs/ticket?path=${encodeURIComponent(capabilities.value.path)}`,
    );
    window.location.assign(`/api/fs/raw?token=${encodeURIComponent(ticket.token)}`);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

function edit(): void {
  void router.push({ path: "/edit", query: { path: capabilities.value?.path ?? "" } });
}

function back(): void {
  void router.push(parent.value ? `/files/${parent.value}` : "/files");
}

onMounted(load);
</script>

<template>
  <div class="page preview-page">
    <div class="page-head">
      <div>
        <p class="crumbs">{{ t("nav.files") }}</p>
        <h1>{{ name || t("preview.title") }}</h1>
        <p class="muted">{{ kind === "text" ? t("preview.textHint") : t("preview.hint") }}</p>
      </div>
      <div class="toolbar">
        <button class="btn" type="button" @click="back">{{ t("preview.back") }}</button>
        <button
          v-if="kind === 'text' && session.can('upload')"
          class="btn"
          type="button"
          @click="edit"
        >
          {{ t("files.menuEdit") }}
        </button>
        <button
          v-if="session.can('download')"
          class="btn btn-primary"
          type="button"
          @click="download"
        >
          {{ t("preview.download") }}
        </button>
      </div>
    </div>

    <p v-if="loading" class="muted">{{ t("preview.loading") }}</p>
    <p v-else-if="error" class="alert">{{ error }}</p>

    <div v-else class="panel preview-panel">
      <div v-if="kind === 'text' && text" class="preview-body">
        <p v-if="text.truncated" class="muted">
          {{ t("preview.truncated", { bytes: text.maxBytes }) }}
        </p>
        <pre class="preview-text">{{ text.text }}</pre>
      </div>
      <iframe
        v-else-if="kind === 'pdf' && mediaUrl"
        class="preview-pdf"
        :src="mediaUrl"
        :title="name"
      />
      <p v-else class="muted">{{ t("preview.noPreview") }}</p>
    </div>
  </div>
</template>
