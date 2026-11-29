<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { apiGet } from "../api";
import type { FsEntry, FsListing } from "@carp2/shared";
import Icon from "./Icon.vue";

const props = defineProps<{ open: boolean; title: string; movingPaths: string[] }>();
const emit = defineEmits<{ (event: "close"): void; (event: "pick", path: string): void }>();

const { t } = useI18n();
const path = ref("");
const dirs = ref<FsEntry[]>([]);
const loading = ref(false);
const error = ref("");

const crumbs = computed(() => {
  const parts = path.value ? path.value.split("/") : [];
  const list = [{ name: t("files.rootFolder"), path: "" }];
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    list.push({ name: part, path: acc });
  }
  return list;
});

function blocked(entry: FsEntry): boolean {
  return props.movingPaths.some(
    (source) => entry.path === source || entry.path.startsWith(`${source}/`),
  );
}

async function load(target: string): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const data = await apiGet<FsListing>(`/api/fs/list?path=${encodeURIComponent(target)}&limit=500`);
    path.value = data.path;
    dirs.value = data.entries.filter((entry) => entry.kind === "dir");
  } catch {
    error.value = t("files.pickFailed");
  } finally {
    loading.value = false;
  }
}

function enter(entry: FsEntry): void {
  if (blocked(entry)) return;
  void load(entry.path);
}

function choose(): void {
  emit("pick", path.value);
}

watch(
  () => props.open,
  (open) => {
    if (open) void load("");
  },
  { immediate: true },
);

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") emit("close");
}
</script>

<template>
  <div v-if="open" class="dialog-mask" @click.self="emit('close')" @keydown="onKeydown">
    <div class="dialog folder-picker" role="dialog" aria-modal="true">
      <h3>{{ title }}</h3>
      <div class="picker-crumbs">
        <button
          v-for="(crumb, index) in crumbs"
          :key="crumb.path"
          type="button"
          class="crumb-btn"
          :disabled="index === crumbs.length - 1"
          @click="load(crumb.path)"
        >
          {{ crumb.name }}
        </button>
      </div>
      <div class="picker-list">
        <button
          v-if="path"
          type="button"
          class="picker-item up"
          @click="load(path.split('/').slice(0, -1).join('/'))"
        >
          <Icon name="arrow-left" :size="15" /><span>{{ t("files.parentFolder") }}</span>
        </button>
        <button v-if="path" type="button" class="picker-item" @click="load('')">
          <Icon name="folder" :size="15" /><span>{{ t("files.rootFolder") }}</span>
        </button>
        <p v-if="loading" class="muted">{{ t("common.loading") }}</p>
        <p v-else-if="error" class="alert">{{ error }}</p>
        <p v-else-if="dirs.length === 0" class="muted">{{ t("files.noSubfolders") }}</p>
        <template v-else>
          <button
            v-for="dir in dirs"
            :key="dir.path"
            type="button"
            class="picker-item"
            :disabled="blocked(dir)"
            @click="enter(dir)"
          >
            <Icon name="folder" :size="15" /><span>{{ dir.name }}</span>
            <Icon v-if="!blocked(dir)" name="chevron-right" :size="14" class="picker-chevron" />
          </button>
        </template>
      </div>
      <p class="muted picker-hint">{{ t("files.pickHint") }}</p>
      <div class="dialog-actions">
        <button class="btn btn-ghost" type="button" @click="emit('close')">{{ t("dialog.cancel") }}</button>
        <button class="btn btn-primary" type="button" :disabled="loading" @click="choose">
          {{ t("files.selectFolder") }}
        </button>
      </div>
    </div>
  </div>
</template>
