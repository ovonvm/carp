<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError, apiDelete, apiGet } from "../api";

interface SessionPayload {
  session: {
    id: string;
    viewerId: string;
    pluginId: string;
    path: string;
    file: { name?: string; ext?: string; size?: number; mtime?: string };
    expiresAt: number;
  };
  urls: { raw: string; page: string };
}

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const frameUrl = ref("");
const fileName = ref("");
const loading = ref(true);
const error = ref("");
let closed = false;

async function load(): Promise<void> {
  const id = String(route.params.id ?? "");
  if (!id) {
    error.value = t("preview.sessionMissing");
    loading.value = false;
    return;
  }
  try {
    const data = await apiGet<SessionPayload>(`/api/preview/sessions/${encodeURIComponent(id)}`);
    fileName.value = data.session.file.name || "";
    frameUrl.value = data.urls.page;
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t("preview.sessionMissing");
  } finally {
    loading.value = false;
  }
}

async function close(): Promise<void> {
  if (closed) return;
  closed = true;
  const id = String(route.params.id ?? "");
  try {
    if (id) await apiDelete(`/api/preview/sessions/${encodeURIComponent(id)}`);
  } catch {
    /* 会话过期时也允许离开 */
  }
  router.back();
}

function onMessage(event: MessageEvent): void {
  if (event.origin !== window.location.origin) return;
  const data = event.data as { type?: string } | null;
  if (!data || typeof data.type !== "string") return;
  if (data.type === "carp2.viewer.close") void close();
  if (data.type === "carp2.viewer.error") error.value = String((data as { message?: string }).message || "");
}

onMounted(() => {
  window.addEventListener("message", onMessage);
  void load();
});
onBeforeUnmount(() => {
  window.removeEventListener("message", onMessage);
});
</script>

<template>
  <section class="page preview-session-page">
    <header class="page-head">
      <div>
        <p class="crumbs">{{ t("nav.files") }}</p>
        <h1>{{ fileName || t("preview.sessionTitle") }}</h1>
        <p class="subtitle">{{ t("preview.sessionHint") }}</p>
      </div>
      <div class="toolbar">
        <button class="btn" type="button" @click="close">{{ t("preview.back") }}</button>
      </div>
    </header>

    <p v-if="loading" class="panel loading">{{ t("preview.loading") }}</p>
    <p v-else-if="error" class="panel alert">{{ error }}</p>
    <div v-else class="session-frame">
      <iframe :src="frameUrl" :title="t('preview.sessionFrameTitle')" allowfullscreen />
    </div>
  </section>
</template>
