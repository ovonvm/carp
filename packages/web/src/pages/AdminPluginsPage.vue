<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { apiDelete, apiGet, apiPost, apiPut, apiUpload, ApiError } from "../api";
import Icon from "../components/Icon.vue";
import Pager from "../components/Pager.vue";
import { confirmDialog, promptDialog } from "../lib/dialog";

interface PluginSetting {
  key: string;
  type: "string" | "number" | "boolean" | "select";
  options?: { value: string; label: string }[];
  default: string | number | boolean;
  label?: string;
  hint?: string;
}

interface PluginView {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  permissions: string[];
  hasServer: boolean;
  hasClient: boolean;
  hasSidebarNav: boolean;
  sidebarVisible: boolean;
  isolation: string;
  settings: PluginSetting[];
  enabled: boolean;
  status: string;
  errors: string[];
}

const { t } = useI18n();
const plugins = ref<PluginView[]>([]);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const busy = ref("");
const message = ref("");
const error = ref("");
const openId = ref<string | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const installing = ref(false);
const filter = ref<"all" | "enabled" | "disabled">("all");
const settings = reactive<{ values: Record<string, string | number | boolean>; schema: PluginSetting[] }>(
  { values: {}, schema: [] },
);

const enabledCount = computed(() => plugins.value.filter((plugin) => plugin.enabled).length);
const filtered = computed(() =>
  plugins.value.filter((plugin) =>
    filter.value === "all" ? true : filter.value === "enabled" ? plugin.enabled : !plugin.enabled,
  ),
);

const dragId = ref<string | null>(null);
const dragOverId = ref<string | null>(null);

function onDragStart(plugin: PluginView): void {
  if (filter.value !== "all") return;
  dragId.value = plugin.id;
}

function onDragOver(plugin: PluginView): void {
  if (!dragId.value || dragId.value === plugin.id) return;
  dragOverId.value = plugin.id;
}

async function onDrop(): Promise<void> {
  const from = dragId.value;
  const to = dragOverId.value;
  dragId.value = null;
  dragOverId.value = null;
  if (!from || !to || from === to) return;
  const list = [...plugins.value];
  const fromIndex = list.findIndex((item) => item.id === from);
  const toIndex = list.findIndex((item) => item.id === to);
  if (fromIndex < 0 || toIndex < 0) return;
  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);
  plugins.value = list;
  try {
    await apiPut("/api/plugins/order", { ids: list.map((item) => item.id) });
    flash(t("admin.pluginsOrderSaved"));
  } catch (err) {
    fail(err);
    await load();
  }
}

async function persistOrder(): Promise<void> {
  try {
    await apiPut("/api/plugins/order", { ids: plugins.value.map((item) => item.id) });
    flash(t("admin.pluginsOrderSaved"));
  } catch (err) {
    fail(err);
    await load();
  }
}

function canMoveSidebar(plugin: PluginView, delta: -1 | 1): boolean {
  const list = plugins.value;
  let index = list.findIndex((item) => item.id === plugin.id);
  if (index < 0 || !plugin.hasSidebarNav) return false;
  index += delta;
  while (index >= 0 && index < list.length) {
    if (list[index].hasSidebarNav) return true;
    index += delta;
  }
  return false;
}

async function moveSidebar(plugin: PluginView, delta: -1 | 1): Promise<void> {
  const list = [...plugins.value];
  const from = list.findIndex((item) => item.id === plugin.id);
  if (from < 0) return;
  let to = from + delta;
  while (to >= 0 && to < list.length && !list[to].hasSidebarNav) to += delta;
  if (to < 0 || to >= list.length) return;
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  plugins.value = list;
  await persistOrder();
}

function flash(text: string): void {
  message.value = text;
  error.value = "";
  window.setTimeout(() => {
    if (message.value === text) message.value = "";
  }, 2500);
}

function statusText(plugin: PluginView): string {
  switch (plugin.status) {
    case "ready":
      return t(plugin.hasServer ? "admin.pluginStatusWaiting" : "admin.pluginStatusFrontend");
    case "active":
      return t("admin.pluginStatusRunning");
    case "loading":
      return t("admin.pluginStatusLoading");
    case "disabled":
      return t("admin.pluginStatusDisabled");
    case "crashed":
      return t("admin.pluginStatusCrashed");
    case "error":
      return t("admin.pluginStatusError");
    default:
      return plugin.status;
  }
}

function statusPill(plugin: PluginView): string {
  if (plugin.status === "error" || plugin.status === "crashed") return "pill-bad";
  if (plugin.status === "active" || plugin.status === "ready") return "pill-ok";
  if (plugin.status === "disabled") return "pill-neutral";
  if (plugin.status === "loading") return "pill-warn";
  return "";
}

function fail(err: unknown): void {
  error.value = err instanceof ApiError ? err.message : String(err);
  message.value = "";
}

async function toggleSidebar(plugin: PluginView): Promise<void> {
  busy.value = `sidebar-${plugin.id}`;
  try {
    const data = await apiPut<{ visible: boolean }>(`/api/plugins/${plugin.id}/sidebar`, {
      visible: !plugin.sidebarVisible,
    });
    plugin.sidebarVisible = data.visible;
    flash(t(data.visible ? "admin.pluginsSidebarShown" : "admin.pluginsSidebarHidden"));
    window.setTimeout(() => window.location.reload(), 250);
  } catch (err) {
    fail(err);
  } finally {
    busy.value = "";
  }
}

async function load(): Promise<void> {
  try {
    const data = await apiGet<{ plugins: PluginView[]; total: number; sidebarOrder?: string[] }>(
      `/api/plugins?page=${page.value}&pageSize=${pageSize}`,
    );
    const rank = new Map((data.sidebarOrder ?? []).map((id, index) => [id, index]));
    data.plugins.sort(
      (a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id),
    );
    plugins.value = data.plugins;
    total.value = data.total;
    if (plugins.value.length === 0 && page.value > 1) {
      page.value -= 1;
      await load();
    }
  } catch (err) {
    fail(err);
  }
}

function goPage(value: number): void {
  page.value = value;
  void load();
}

async function scan(): Promise<void> {
  busy.value = "scan";
  try {
    await apiPost("/api/plugins/scan");
    await load();
    flash(t("admin.pluginsScan"));
  } catch (err) {
    fail(err);
  } finally {
    busy.value = "";
  }
}

async function toggle(plugin: PluginView): Promise<void> {
  busy.value = plugin.id;
  try {
    await apiPost(`/api/plugins/${plugin.id}/${plugin.enabled ? "disable" : "enable"}`);
    await load();
  } catch (err) {
    fail(err);
  } finally {
    busy.value = "";
  }
}

async function openSettings(plugin: PluginView): Promise<void> {
  if (openId.value === plugin.id) {
    openId.value = null;
    return;
  }
  try {
    const data = await apiGet<{ values: Record<string, string | number | boolean>; schema: PluginSetting[] }>(
      `/api/plugins/${plugin.id}/settings`,
    );
    settings.values = { ...data.values };
    settings.schema = data.schema;
    openId.value = plugin.id;
  } catch (err) {
    fail(err);
  }
}

async function saveSettings(plugin: PluginView): Promise<void> {
  busy.value = `save-${plugin.id}`;
  try {
    await apiPut(`/api/plugins/${plugin.id}/settings`, { settings: settings.values });
    await load();
    flash(t("admin.pluginsSaved"));
  } catch (err) {
    fail(err);
  } finally {
    busy.value = "";
  }
}

async function uploadZip(file: File, downgrade: boolean) {
  const body = new Blob([file], { type: "application/zip" });
  const path = downgrade ? "/api/plugins/install?downgrade=1" : "/api/plugins/install";
  return apiUpload<{ plugin: PluginView; action: "install" | "upgrade" | "downgrade" }>(path, body);
}

async function install(file: File): Promise<void> {
  installing.value = true;
  try {
    let data;
    try {
      data = await uploadZip(file, false);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.code === "plugin_version_conflict" &&
        err.message.includes("降级")
      ) {
        const ok = await confirmDialog(
          t("admin.pluginsDowngradeTitle"),
          t("admin.pluginsDowngradeConfirm"),
          t("admin.pluginsDowngradeAction"),
          true,
        );
        if (!ok) return;
        data = await uploadZip(file, true);
      } else {
        throw err;
      }
    }
    await load();
    const key =
      data.action === "upgrade"
        ? "admin.pluginsUpgraded"
        : data.action === "downgrade"
          ? "admin.pluginsDowngraded"
          : "admin.pluginsInstalled";
    flash(t(key, { name: data.plugin.name }));
  } catch (err) {
    fail(err);
  } finally {
    installing.value = false;
    if (fileInput.value) fileInput.value.value = "";
  }
}

function pickZip(event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (file) void install(file);
}

async function remove(plugin: PluginView): Promise<void> {
  const answer = await promptDialog(
    t("admin.pluginsDeleteTitle", { id: plugin.id }),
    t("admin.pluginsDeleteConfirm"),
    plugin.id,
    true,
    t("admin.pluginsDelete"),
  );
  if (answer !== plugin.id) {
    if (answer !== null) error.value = t("admin.pluginsDeleteMismatch");
    return;
  }
  busy.value = `delete-${plugin.id}`;
  try {
    await apiDelete(`/api/plugins/${plugin.id}`);
    await load();
    flash(t("admin.pluginsDeleted", { id: plugin.id }));
  } catch (err) {
    fail(err);
  } finally {
    busy.value = "";
  }
}

onMounted(() => {
  void load();
});
</script>

<template>
  <section class="page plugins-page">
    <header class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("admin.title") }} / {{ t("admin.pluginsTitle") }}</p>
        <h1>{{ t("admin.pluginsTitle") }}</h1>
        <p class="page-sub">{{ t("admin.pluginsSidebarHint") }}</p>
        <p class="page-stats">
          {{ t("admin.pluginsStats", { total: plugins.length, enabled: enabledCount, disabled: plugins.length - enabledCount }) }}
        </p>
      </div>
      <div class="head-actions">
        <input ref="fileInput" type="file" accept=".zip,application/zip" class="file-input" @change="pickZip" />
        <button class="btn" type="button" :disabled="installing" @click="fileInput?.click()">
          {{ installing ? "…" : t("admin.pluginsInstall") }}
        </button>
        <button class="btn btn-ghost" type="button" :disabled="busy === 'scan'" @click="scan">
          {{ busy === "scan" ? "…" : t("admin.pluginsScan") }}
        </button>
      </div>
    </header>

    <p v-if="message" class="toast-line ok">{{ message }}</p>
    <p v-if="error" class="toast-line bad">{{ error }}</p>

    <div class="filter-row">
      <div class="chips">
        <button class="chip" :class="{ on: filter === 'all' }" type="button" @click="filter = 'all'">
          {{ t("common.all") }}<span class="chip-count">{{ plugins.length }}</span>
        </button>
        <button class="chip" :class="{ on: filter === 'enabled' }" type="button" @click="filter = 'enabled'">
          {{ t("admin.pluginsEnable") }}<span class="chip-count">{{ enabledCount }}</span>
        </button>
        <button class="chip" :class="{ on: filter === 'disabled' }" type="button" @click="filter = 'disabled'">
          {{ t("admin.pluginsDisable") }}<span class="chip-count">{{ plugins.length - enabledCount }}</span>
        </button>
      </div>
    </div>

    <div class="table-card">
      <table class="table plugins-table">
        <thead>
          <tr>
            <th class="col-file">{{ t("admin.pluginsName") }}</th>
            <th class="col-sidebar">{{ t("admin.pluginsSidebarColumn") }}</th>
            <th class="hide-sm">{{ t("admin.pluginsVersion") }}</th>
            <th>{{ t("admin.pluginsStatus") }}</th>
            <th class="hide-sm">{{ t("admin.pluginsPermissions") }}</th>
            <th class="col-actions">{{ t("admin.actions") }}</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="plugin in filtered" :key="plugin.id">
            <tr
              :draggable="filter === 'all'"
              :class="{ dragging: dragId === plugin.id, 'drag-over': dragOverId === plugin.id }"
              @dragstart="onDragStart(plugin)"
              @dragover.prevent="onDragOver(plugin)"
              @dragend="dragId = null; dragOverId = null"
              @drop.prevent="onDrop"
            >
              <td class="col-file">
                <span class="entry-name drag-name">
                  <span class="entry-icon"><Icon name="plug" :size="14" /></span>
                  <span class="plugin-name">
                    <b>{{ plugin.name }}</b>
                    <span class="muted small">{{ plugin.id }}</span>
                  </span>
                </span>
                <div v-if="plugin.errors.length" class="plugin-error">{{ plugin.errors.join("；") }}</div>
              </td>
              <td class="col-sidebar" :data-label="t('admin.pluginsSidebarColumn')">
                <div class="sidebar-cell">
                  <span class="drag-handle" :title="t('admin.pluginsDragHint')">⋮⋮</span>
                  <button
                    v-if="plugin.hasSidebarNav"
                    class="sidebar-switch"
                    :class="{ on: plugin.sidebarVisible }"
                    type="button"
                    :aria-pressed="plugin.sidebarVisible"
                    :disabled="busy === `sidebar-${plugin.id}`"
                    @click="toggleSidebar(plugin)"
                  >
                    <span class="sidebar-track"><span class="sidebar-thumb" /></span>
                    <span class="sidebar-label">{{ plugin.sidebarVisible ? t("admin.pluginsSidebarShown") : t("admin.pluginsSidebarHidden") }}</span>
                  </button>
                  <span v-else class="muted">—</span>
                  <div v-if="plugin.hasSidebarNav" class="sidebar-move" :title="t('admin.pluginsSidebarOrder')">
                    <button type="button" :disabled="!plugin.enabled || !canMoveSidebar(plugin, -1)" :title="t('admin.pluginsMoveUp')" @click="moveSidebar(plugin, -1)">↑</button>
                    <button type="button" :disabled="!plugin.enabled || !canMoveSidebar(plugin, 1)" :title="t('admin.pluginsMoveDown')" @click="moveSidebar(plugin, 1)">↓</button>
                  </div>
                </div>
              </td>
              <td class="hide-sm muted" :data-label="t('admin.pluginsVersion')">{{ plugin.version }}</td>
              <td :data-label="t('admin.pluginsStatus')">
                <span class="pill" :class="statusPill(plugin)" :title="plugin.status">
                  {{ statusText(plugin) }}
                </span>
              </td>
              <td class="hide-sm muted mono small" :data-label="t('admin.pluginsPermissions')">{{ plugin.permissions.join(" ") || "—" }}</td>
              <td class="col-actions">
                <div class="row-actions">
                  <button type="button" :disabled="busy === plugin.id" @click="toggle(plugin)">
                    {{ plugin.enabled ? t("admin.pluginsDisable") : t("admin.pluginsEnable") }}
                  </button>
                  <button
                    v-if="plugin.settings.length > 0"
                    type="button"
                    @click="openSettings(plugin)"
                  >
                    {{ t("admin.pluginsSettings") }}
                  </button>
                  <button
                    class="danger-text"
                    type="button"
                    :disabled="busy === `delete-${plugin.id}`"
                    @click="remove(plugin)"
                  >
                    {{ t("admin.pluginsDelete") }}
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="openId === plugin.id" class="settings-row">
              <td colspan="6">
                <div class="plugin-settings">
                  <label v-for="item in settings.schema" :key="item.key" class="setting-row">
                    <span class="setting-text">
                      <b>{{ item.label ?? item.key }}</b>
                      <small v-if="item.hint">{{ item.hint }}</small>
                    </span>
                    <input
                      v-if="item.type !== 'boolean' && item.type !== 'select'"
                      v-model="settings.values[item.key]"
                      :type="item.type === 'number' ? 'number' : 'text'"
                      class="input setting-input"
                    />
                    <select v-else-if="item.type === 'select'" v-model="settings.values[item.key]" class="input setting-input">
                      <option v-for="option in item.options ?? []" :key="option.value" :value="option.value">{{ option.label }}</option>
                    </select>
                    <input v-else v-model="settings.values[item.key]" type="checkbox" class="setting-check" />
                  </label>
                  <div class="setting-actions">
                    <button class="btn" type="button" :disabled="busy === `save-${plugin.id}`" @click="saveSettings(plugin)">
                      {{ t("admin.pluginsSave") }}
                    </button>
                  </div>
                </div>
              </td>
            </tr>
          </template>
          <tr v-if="filtered.length === 0">
            <td colspan="6" class="muted">
              {{ plugins.length === 0 ? t("admin.pluginsEmpty") : t("admin.pluginsFilterEmpty") }}
            </td>
          </tr>
        </tbody>
      </table>
      <Pager v-if="total > pageSize" :total="total" :page="page" :page-size="pageSize" @change="goPage" />
    </div>

    <div class="notice-banner">
      <span class="notice-dot">i</span>
      <span class="grow">{{ t("admin.pluginsBanner") }}</span>
    </div>
  </section>
</template>

<style scoped>
.toast-line { margin: 0 0 12px; font-size: 0.9rem; }
.toast-line.ok { color: var(--ok); }
.toast-line.bad { color: var(--danger); }
.plugin-error { color: var(--danger); font-size: 0.8rem; margin-top: 2px; }
.plugin-settings { display: grid; gap: 8px; padding: 10px 0; max-width: 640px; }
.setting-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; margin: 0; }
.setting-text { display: grid; gap: 2px; min-width: 0; }
.setting-text b { font-size: 12.5px; font-weight: 600; }
.setting-text small { color: var(--muted-2); font-size: 11.5px; }
.setting-check { width: 16px; height: 16px; flex: none; }
.setting-input { max-width: 180px; }
.setting-actions { display: flex; justify-content: flex-end; padding-top: 2px; }
.sidebar-cell { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
.sidebar-move { display: inline-flex; align-items: center; gap: 3px; }
.sidebar-move button { width: 22px; height: 22px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--muted); font-size: 12px; line-height: 1; padding: 0; }
.sidebar-move button:disabled { opacity: 0.35; }

.col-sidebar { min-width: 180px; }
.file-input { display: none; }
.small { font-size: 0.82rem; }
.sidebar-switch { display: inline-flex; align-items: center; gap: 8px; border: 0; background: none; padding: 0; color: var(--muted); font-size: 0.82rem; cursor: pointer; }
.sidebar-switch:disabled { opacity: 0.55; cursor: default; }
.sidebar-track { width: 34px; height: 20px; border-radius: 999px; background: var(--border); position: relative; transition: background 0.15s ease; flex: none; }
.sidebar-thumb { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.25); transition: transform 0.15s ease; }
.sidebar-switch.on .sidebar-track { background: var(--accent); }
.sidebar-switch.on .sidebar-thumb { transform: translateX(14px); }
.sidebar-switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 760px) { .sidebar-switch .sidebar-label { display: none; } }
</style>
