<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { fileKindOf } from "../lib/file-kind";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { apiDelete, apiGet } from "../api";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import Pager from "../components/Pager.vue";
import { openFile } from "../lib/files";
import { formatSize, formatTime } from "../lib/format";
import { useFloats } from "../stores/floats";

interface RecentItem {
  path: string;
  name: string;
  kind: "dir" | "file";
  size: number;
  openedAt: string;
  exists: boolean;
}

const { t } = useI18n();
const router = useRouter();
const floats = useFloats();
const items = ref<RecentItem[]>([]);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const error = ref("");
const kindFilter = ref<"all" | "file" | "dir">("all");

const visible = computed(() =>
  items.value.filter((item) => kindFilter.value === "all" || item.kind === kindFilter.value),
);
const counts = computed(() => ({
  all: items.value.length,
  file: items.value.filter((item) => item.kind === "file").length,
  dir: items.value.filter((item) => item.kind === "dir").length,
}));

function dirName(path: string): string {
  const index = path.lastIndexOf("/");
  return index <= 0 ? t("files.root") : path.slice(0, index);
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const data = await apiGet<{ items: RecentItem[]; total: number }>(
      `/api/recent?page=${page.value}&pageSize=${pageSize}`,
    );
    items.value = data.items;
    total.value = data.total;
  } catch {
    error.value = t("recent.loadFailed");
  } finally {
    loading.value = false;
  }
}

function goPage(next: number): void {
  page.value = next;
  void load();
}

async function open(item: RecentItem): Promise<void> {
  if (item.kind === "dir") {
    void router.push(`/files/${item.path}`);
    return;
  }
  try {
    const plan = await openFile(item.path);
    if (plan.surface === "float" && plan.mode === "iframe" && plan.url) {
      floats.open(plan);
      return;
    }
    if ((plan.mode === "route" || plan.mode === "iframe") && plan.url) {
      void router.push(plan.url);
      return;
    }
    if (plan.mode === "download" && plan.url) window.location.assign(plan.url);
  } catch {
    void router.push(`/files/${dirName(item.path)}`);
  }
}

function openLocation(item: RecentItem): void {
  void router.push(item.kind === "dir" ? "/files" : `/files/${dirName(item.path)}`);
}

async function remove(item: RecentItem): Promise<void> {
  await apiDelete("/api/recent", { path: item.path });
  await load();
}

async function clearAll(): Promise<void> {
  await apiDelete("/api/recent", {});
  page.value = 1;
  await load();
}

onMounted(load);
</script>

<template>
  <section class="page recent-page">
    <header class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("nav.recent") }}</p>
        <h1>{{ t("recent.title") }}</h1>
        <p class="page-sub">{{ t("recent.subtitle") }}</p>
        <p class="page-stats">{{ t("recent.stats", { count: total }) }}</p>
      </div>
      <div class="page-actions">
        <button class="btn ghost" type="button" :disabled="!total" @click="clearAll">{{ t("recent.clear") }}</button>
        <button class="btn ghost" type="button" @click="load">{{ t("recent.refresh") }}</button>
      </div>
    </header>

    <div class="filter-row">
      <div class="chips">
        <button class="chip" :class="{ on: kindFilter === 'all' }" type="button" @click="kindFilter = 'all'">
          {{ t("recent.filterAll") }}<span class="chip-count">{{ counts.all }}</span>
        </button>
        <button class="chip" :class="{ on: kindFilter === 'file' }" type="button" @click="kindFilter = 'file'">
          {{ t("recent.filterFiles") }}<span class="chip-count">{{ counts.file }}</span>
        </button>
        <button class="chip" :class="{ on: kindFilter === 'dir' }" type="button" @click="kindFilter = 'dir'">
          {{ t("recent.filterFolders") }}<span class="chip-count">{{ counts.dir }}</span>
        </button>
      </div>
    </div>

    <div class="table-card">
      <table class="table recent-table">
        <thead>
          <tr>
            <th>{{ t("recent.colName") }}</th>
            <th>{{ t("recent.colLocation") }}</th>
            <th>{{ t("recent.colSize") }}</th>
            <th>{{ t("recent.colOpened") }}</th>
            <th class="col-actions">{{ t("recent.colActions") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in visible" :key="item.path">
            <td>
              <div class="entry-name">
                <span class="entry-icon" :data-kind="fileKindOf(item.name, item.kind === 'dir')"><Icon :name="item.kind === 'dir' ? 'folder' : 'file'" :size="14" /></span>
                <span class="entry-label" :title="item.path">{{ item.name }}</span>
                <span v-if="!item.exists" class="pill pill-warn">{{ t("recent.missing") }}</span>
              </div>
            </td>
            <td><span class="path-ellipsis">{{ dirName(item.path) }}</span></td>
            <td>{{ item.kind === "file" ? formatSize(item.size) : "—" }}</td>
            <td>{{ formatTime(item.openedAt) }}</td>
            <td class="col-actions">
              <div class="row-actions">
                <button v-if="item.exists" type="button" @click="open(item)">{{ t("recent.open") }}</button>
                <button type="button" @click="openLocation(item)">{{ t("recent.openLocation") }}</button>
                <button class="danger-text" type="button" @click="remove(item)">{{ t("recent.remove") }}</button>
              </div>
            </td>
          </tr>
          <tr v-if="!visible.length && !loading" class="empty-row">
            <td colspan="5">
              <EmptyState :title="t('recent.empty')" :hint="t('recent.emptyHint')" />
            </td>
          </tr>
          <tr v-else-if="error" class="empty-row">
            <td colspan="5"><p class="empty">{{ error }}</p></td>
          </tr>
        </tbody>
      </table>
    </div>

    <Pager v-if="total > pageSize" :page="page" :page-size="pageSize" :total="total" @change="goPage" />
  </section>
</template>
