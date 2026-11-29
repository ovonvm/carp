<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { apiGet } from "../api";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import { formatSize } from "../lib/format";
import { cancelUpload } from "../lib/uploads";

interface UploadTask {
  id: string;
  targetPath: string;
  size: number;
  received: number;
  chunks: number;
  createdAt: string;
}

const { t } = useI18n();
const router = useRouter();
const tasks = ref<UploadTask[]>([]);
const loading = ref(false);
const error = ref("");
const toast = ref("");
let timer: number | undefined;

const running = computed(() => tasks.value.filter((task) => task.received < task.size).length);
const totalBytes = computed(() => tasks.value.reduce((sum, task) => sum + task.size, 0));

function nameOf(targetPath: string): string {
  const parts = targetPath.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : targetPath;
}

function dirOf(targetPath: string): string {
  const index = targetPath.lastIndexOf("/");
  return index <= 0 ? "" : targetPath.slice(0, index);
}

function progressOf(task: UploadTask): number {
  return task.size > 0 ? Math.min(task.received / task.size, 1) : 0;
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const data = await apiGet<{ items: UploadTask[] }>("/api/upload/active");
    tasks.value = data.items;
  } catch {
    error.value = t("tasks.loadFailed");
  } finally {
    loading.value = false;
  }
}

async function cancel(task: UploadTask): Promise<void> {
  await cancelUpload(task.id).catch(() => undefined);
  toast.value = t("tasks.canceledToast", { name: nameOf(task.targetPath) });
  await load();
}

function openLocation(task: UploadTask): void {
  const dir = dirOf(task.targetPath);
  void router.push(dir ? `/files/${dir}` : "/files");
}

onMounted(() => {
  void load();
  timer = window.setInterval(() => void load(), 3000);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <section class="page tasks-page">
    <header class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("tasks.crumb") }}</p>
        <h1>{{ t("tasks.title") }}</h1>
        <p class="page-sub">{{ t("tasks.transferSubtitle") }}</p>
        <p class="page-stats">{{ t("tasks.transferStats", { upload: tasks.length, running }) }}</p>
      </div>
      <div class="page-actions">
        <button class="btn ghost" type="button" disabled :title="t('tasks.pauseUnsupported')">{{ t("tasks.pauseAll") }}</button>
        <button class="btn ghost" type="button" disabled>{{ t("tasks.clearDone") }}</button>
        <button class="btn ghost" type="button" @click="load">{{ t("tasks.refresh") }}</button>
      </div>
    </header>

    <div class="table-card">
      <table class="table tasks-table transfer-table">
        <thead>
          <tr>
            <th>{{ t("tasks.colTask") }}</th>
            <th>{{ t("tasks.colProgress") }}</th>
            <th>{{ t("tasks.colStatus") }}</th>
            <th class="col-actions">{{ t("tasks.colActions") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="task in tasks" :key="task.id">
            <td :data-label="t('tasks.colTask')">
              <div class="entry-name">
                <span class="entry-icon"><Icon name="upload" :size="14" /></span>
                <span class="entry-label" :title="task.targetPath">{{ nameOf(task.targetPath) }}</span>
              </div>
            </td>
            <td :data-label="t('tasks.colProgress')">
              <div class="task-progress">
                <div class="progress"><span :style="{ width: `${progressOf(task) * 100}%` }"></span></div>
                <p class="job-meta">
                  {{ Math.round(progressOf(task) * 100) }}% · {{ formatSize(task.received) }} / {{ formatSize(task.size) }}
                </p>
              </div>
            </td>
            <td :data-label="t('tasks.colStatus')"><span class="pill pill-ok">{{ t("tasks.uploading") }}</span></td>
            <td class="col-actions">
              <div class="row-actions">
                <button class="danger-text" type="button" @click="cancel(task)">{{ t("tasks.cancelTask") }}</button>
                <button type="button" @click="openLocation(task)">{{ t("tasks.openLocation") }}</button>
              </div>
            </td>
          </tr>
          <tr v-if="!tasks.length && !loading" class="empty-row">
            <td colspan="4">
              <EmptyState :title="t('tasks.transferEmpty')" :hint="t('tasks.transferEmptyHint')" />
            </td>
          </tr>
          <tr v-else-if="error" class="empty-row">
            <td colspan="4"><p class="empty">{{ error }}</p></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="notice-banner">
      <Icon name="info-circle" :size="16" />
      <span>{{ t("tasks.transferBanner") }}</span>
    </div>

    <Transition name="toast">
      <p v-if="toast" class="toast">{{ toast }}</p>
    </Transition>
  </section>
</template>
