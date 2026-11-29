<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { fileKindOf } from "../lib/file-kind";
import { useI18n } from "vue-i18n";
import { apiGet, apiPost } from "../api";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import Pager from "../components/Pager.vue";
import { confirmDialog } from "../lib/dialog";
import { formatSize, formatTime } from "../lib/format";

interface TrashItem {
  id: number;
  originPath: string;
  size: number;
  isDir: boolean;
  deletedAt: string;
}

const { t } = useI18n();
const items = ref<TrashItem[]>([]);
const loading = ref(false);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const error = ref("");
const toast = ref("");

const totalSize = computed(() => items.value.reduce((sum, item) => sum + item.size, 0));
const retentionDays = ref(30);

function daysLeft(item: TrashItem): number {
  const elapsed = Math.floor((Date.now() - new Date(item.deletedAt).getTime()) / 86400000);
  return Math.max(0, retentionDays.value - elapsed);
}

function baseName(originPath: string): string {
  const parts = originPath.split("/").filter(Boolean);
  return parts.length > 0 ? (parts[parts.length - 1] as string) : originPath;
}

function dirName(originPath: string): string {
  const parts = originPath.split("/").filter(Boolean);
  return parts.length > 1 ? parts.slice(0, -1).join("/") : t("files.title");
}

function notify(message: string): void {
  toast.value = message;
  setTimeout(() => {
    toast.value = "";
  }, 3000);
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const result = await apiGet<{ items: TrashItem[]; total: number; retentionDays?: number }>(
      `/api/trash?page=${page.value}&pageSize=${pageSize}`,
    );
    items.value = result.items;
    total.value = result.total;
    retentionDays.value = result.retentionDays ?? 30;
    if (items.value.length === 0 && page.value > 1) {
      page.value -= 1;
      await load();
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("files.trashLoadFailed");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void load());

function goPage(value: number): void {
  page.value = value;
  void load();
}

async function restoreOne(item: TrashItem): Promise<void> {
  const ok = await confirmDialog(
    t("files.trashRestore"),
    t("files.trashRestoreMessage", { count: 1 }),
    t("files.trashRestoreConfirm"),
  );
  if (!ok) return;
  try {
    const result = await apiPost<{ count: number }>("/api/trash/restore", { ids: [item.id] });
    notify(t("files.trashRestored", { count: result.count }));
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : t("files.trashRestoreFailed"));
  }
}

async function purge(ids: number[]): Promise<void> {
  const ok = await confirmDialog(
    ids.length === 0 ? t("files.trashEmptyAll") : t("files.trashPurge"),
    ids.length === 0
      ? t("files.trashPurgeAllMessage")
      : t("files.trashPurgeMessage", { count: ids.length }),
    t("files.trashPurgeConfirm"),
    true,
  );
  if (!ok) return;
  try {
    const result =
      ids.length === 0
        ? await apiPost<{ count: number }>("/api/trash/clear", {})
        : await apiPost<{ count: number }>("/api/trash/purge", { ids });
    notify(t("files.trashPurged", { count: result.count }));
    await load();
  } catch (err) {
    notify(err instanceof Error ? err.message : t("files.trashPurgeFailed"));
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("files.trashTitle") }}</p>
        <h1>{{ t("files.trashTitle") }}</h1>
        <p class="page-sub">{{ t("files.trashSubtitle") }}</p>
        <p class="page-stats">{{ t("files.trashStats", { count: total, size: formatSize(totalSize), days: retentionDays }) }}</p>
      </div>
      <div class="toolbar">
        <button class="btn danger" type="button" :disabled="items.length === 0" @click="purge([])">
          {{ t("files.trashEmptyAll") }}
        </button>
      </div>
    </div>

    <div class="notice-banner">
      <span class="notice-dot">♻️</span>
      {{ t("files.trashBanner") }}
    </div>

    <p v-if="error" class="alert">{{ error }}</p>

    <div class="table-card">
      <div v-if="items.length > 0" class="table-scroll">
        <table class="table trash-table">
          <thead>
            <tr>
              <th class="col-file">{{ t("common.file") }}</th>
              <th>{{ t("files.trashOrigin") }}</th>
              <th class="num">{{ t("common.size") }}</th>
              <th>{{ t("files.trashDeletedAt") }}</th>
              <th>{{ t("files.trashRemaining") }}</th>
              <th class="col-actions">{{ t("files.actions") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in items" :key="item.id">
              <td class="col-file" :data-label="t('common.file')">
                <span class="entry-name">
                  <span class="entry-icon" :data-kind="fileKindOf(baseName(item.originPath), item.isDir)"><Icon :name="item.isDir ? 'folder' : 'file'" :size="14" /></span>
                  <span class="entry-label">{{ baseName(item.originPath) }}</span>
                </span>
              </td>
              <td class="muted" :data-label="t('files.trashOrigin')">{{ dirName(item.originPath) }}</td>
              <td class="num" :data-label="t('common.size')">{{ item.size > 0 ? formatSize(item.size) : "—" }}</td>
              <td class="muted" :data-label="t('files.trashDeletedAt')">{{ formatTime(item.deletedAt) }}</td>
              <td :data-label="t('files.trashRemaining')">{{ daysLeft(item) }} {{ t("files.daysShort") }}</td>
              <td class="col-actions">
                <div class="row-actions">
                  <button type="button" @click.stop="restoreOne(item)">{{ t("files.trashRestore") }}</button>
                  <button class="danger-text" type="button" @click.stop="purge([item.id])">{{ t("files.trashPurge") }}</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <Pager v-if="total > pageSize" :total="total" :page="page" :page-size="pageSize" @change="goPage" />
      </div>
      <div v-else-if="!loading" class="empty">
        <EmptyState :title="t('files.trashEmpty')" :hint="t('files.trashEmptyHint')" />
      </div>
    </div>

    <Transition name="fade">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </Transition>
  </div>
</template>
