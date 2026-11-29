<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { fileKindOf } from "../lib/file-kind";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { apiDelete, apiGet } from "../api";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import Pager from "../components/Pager.vue";
import { formatSize, formatTime } from "../lib/format";

interface Favorite {
  path: string;
  name: string;
  kind: "dir" | "file" | null;
  size: number | null;
  createdAt: string;
  exists: boolean;
}

const { t } = useI18n();
const router = useRouter();
const items = ref<Favorite[]>([]);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const error = ref("");
const toast = ref("");
const kindFilter = ref<"all" | "file" | "dir">("all");

const visible = computed(() =>
  items.value.filter((item) => kindFilter.value === "all" || item.kind === kindFilter.value),
);
const totalBytes = computed(() =>
  items.value.reduce((sum, item) => sum + (item.kind === "file" && item.size !== null ? item.size : 0), 0),
);
const existsCount = computed(() => items.value.filter((item) => item.exists).length);
const counts = computed(() => ({
  all: items.value.length,
  file: items.value.filter((item) => item.kind === "file").length,
  dir: items.value.filter((item) => item.kind === "dir").length,
}));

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
    const result = await apiGet<{ favorites: Favorite[]; total: number }>(
      `/api/favorites?page=${page.value}&pageSize=${pageSize}`,
    );
    items.value = result.favorites;
    total.value = result.total;
    if (items.value.length === 0 && page.value > 1) {
      page.value -= 1;
      await load();
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("files.favoritesLoadFailed");
  } finally {
    loading.value = false;
  }
}

onMounted(() => void load());

function goPage(value: number): void {
  page.value = value;
  void load();
}

function parentOf(path: string): string {
  const parts = path.split("/");
  parts.pop();
  return parts.join("/");
}

function open(item: Favorite): void {
  if (item.kind === "dir") void router.push(`/files/${item.path}`);
  else void router.push(`/files/${parentOf(item.path)}`);
}

async function download(item: Favorite): Promise<void> {
  try {
    const { token } = await apiGet<{ token: string }>(
      `/api/fs/ticket?path=${encodeURIComponent(item.path)}`,
    );
    const anchor = document.createElement("a");
    anchor.href = `/api/fs/raw?token=${encodeURIComponent(token)}`;
    anchor.download = item.name;
    anchor.click();
  } catch (err) {
    notify(err instanceof Error ? err.message : t("files.downloadFailed"));
  }
}

async function remove(item: Favorite): Promise<void> {
  try {
    await apiDelete("/api/favorites", { path: item.path });
    await load();
    notify(t("files.favoritesRemoved"));
  } catch (err) {
    notify(err instanceof Error ? err.message : t("files.unfavoriteFailed"));
  }
}
</script>

<template>
  <section class="page favorites-page">
    <header class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("files.title") }} / {{ t("files.favoritesTitle") }}</p>
        <h1>{{ t("files.favoritesTitle") }}</h1>
        <p class="page-sub">{{ t("files.favoritesSubtitle") }}</p>
        <p class="page-stats">
          {{ t("files.favoritesStats", { count: total }) }}
          <template v-if="totalBytes > 0"> · {{ formatSize(totalBytes) }}</template>
          <template v-if="existsCount < items.length"> · {{ t("files.favoritesMissing", { count: items.length - existsCount }) }}</template>
        </p>
      </div>
      <div class="toolbar">
        <button class="btn btn-ghost" type="button" :disabled="loading" @click="load">
          {{ t("common.refresh") }}
        </button>
      </div>
    </header>

    <div v-if="total > 0" class="filter-row">
      <div class="chips">
        <button class="chip" :class="{ on: kindFilter === 'all' }" type="button" @click="kindFilter = 'all'">
          {{ t("common.all") }}<span class="chip-count">{{ counts.all }}</span>
        </button>
        <button class="chip" :class="{ on: kindFilter === 'file' }" type="button" @click="kindFilter = 'file'">
          {{ t("share.typeFile") }}<span class="chip-count">{{ counts.file }}</span>
        </button>
        <button class="chip" :class="{ on: kindFilter === 'dir' }" type="button" @click="kindFilter = 'dir'">
          {{ t("share.typeFolder") }}<span class="chip-count">{{ counts.dir }}</span>
        </button>
      </div>
    </div>

    <p v-if="error" class="alert">{{ error }}</p>

    <div v-if="visible.length > 0" class="table-card">
      <table class="table favorites-table">
        <thead>
          <tr>
            <th class="col-file">{{ t("common.name") }}</th>
            <th class="col-location">{{ t("files.favoriteLocation") }}</th>
            <th class="col-size">{{ t("common.size") }}</th>
            <th class="col-time">{{ t("files.favoritesTime") }}</th>
            <th class="col-actions">{{ t("common.actions") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in visible" :key="item.path">
            <td class="col-file">
              <span class="entry-name">
                <span class="entry-icon" :class="{ off: !item.exists }" :data-kind="fileKindOf(item.name, item.kind === 'dir')">
                  <Icon :name="item.kind === 'dir' ? 'folder' : 'file'" :size="14" />
                </span>
                {{ item.name }}
              </span>
              <span v-if="!item.exists" class="pill pill-warn">{{ t("files.favoriteUnavailable") }}</span>
            </td>
            <td class="col-location">
              <span class="path-ellipsis">{{ parentOf(item.path) || t("nav.files") }}</span>
            </td>
            <td class="col-size muted">
              {{ item.kind === "file" && item.size !== null ? formatSize(item.size) : "—" }}
            </td>
            <td class="col-time muted">{{ formatTime(item.createdAt) }}</td>
            <td class="col-actions">
              <div class="row-actions">
                <button type="button" @click="open(item)">{{ t("files.favoriteOpenLocation") }}</button>
                <button
                  v-if="item.kind === 'file' && item.exists"
                  type="button"
                  @click="download(item)"
                >
                  {{ t("common.download") }}
                </button>
                <button class="danger-text" type="button" @click="remove(item)">
                  {{ t("files.unfavorite") }}
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <EmptyState
      v-else-if="!loading && !error"
      :title="kindFilter === 'all' ? t('files.favoritesEmpty') : t('files.favoritesFilterEmpty')"
      :hint="kindFilter === 'all' ? t('files.favoritesEmptyHint') : undefined"
    />

    <Pager v-if="total > pageSize" :total="total" :page="page" :page-size="pageSize" @change="goPage" />

    <Transition name="fade">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </Transition>
  </section>
</template>
