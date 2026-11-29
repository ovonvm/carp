<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { fileKindOf } from "../lib/file-kind";
import { useI18n } from "vue-i18n";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from "../api";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import Pager from "../components/Pager.vue";
import { confirmDialog } from "../lib/dialog";
import { formatTime } from "../lib/format";

interface ShareAdmin {
  id: string;
  path: string;
  name: string;
  isDir: boolean;
  hasCode: boolean;
  expiresAt: number | null;
  allowDownload: boolean;
  maxDownloads: number | null;
  downloads: number;
  createdAt: string;
  url: string;
  status?: "ok" | "expired" | "exhausted" | "revoked" | "broken";
  revokedAt?: number | null;
  broken?: boolean;
}

const { t } = useI18n();
const shares = ref<ShareAdmin[]>([]);
const loading = ref(false);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const error = ref("");
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;

const stateFilter = ref<"all" | "active" | "expired" | "revoked">("all");
const rows = computed(() =>
  shares.value.map((share) => {
    const now = Date.now();
    let state = t("share.stateValid");
    let tone = "ok";
    let inactive = false;
    let renewable = false;
    if (share.broken || share.status === "broken") {
      state = t("share.stateBroken");
      tone = "bad";
      inactive = true;
    } else if (share.status === "revoked" || share.revokedAt != null || share.expiresAt === 0) {
      state = t("share.stateRevoked");
      tone = "bad";
      inactive = true;
    } else if (share.status === "expired" || (share.expiresAt !== null && share.expiresAt < now)) {
      state = t("share.stateExpired");
      tone = "bad";
      inactive = true;
      renewable = true;
    } else if (share.maxDownloads !== null && share.downloads >= share.maxDownloads) {
      state = t("share.stateExhausted");
      tone = "bad";
      inactive = true;
    }
    let expiry = t("share.permanent");
    if (inactive) {
      expiry = "—";
    } else if (share.expiresAt !== null) {
      expiry = t("share.daysLeft", { days: Math.max(1, Math.ceil((share.expiresAt - now) / 86_400_000)) });
    }
    return { share, state, tone, inactive, renewable, expiry, expiryBad: tone === "bad" };
  }),
);

const validCount = computed(() => rows.value.filter((row) => row.tone === "ok").length);
const totalVisits = computed(() => shares.value.reduce((sum, share) => sum + share.downloads, 0));
const filteredRows = computed(() => rows.value);
const selected = ref<Set<string>>(new Set());
const batchDeleting = ref(false);
const allSelected = computed(
  () => filteredRows.value.length > 0 && filteredRows.value.every((row) => selected.value.has(row.share.id)),
);

function toggleAll(): void {
  if (allSelected.value) {
    selected.value = new Set();
    return;
  }
  selected.value = new Set(filteredRows.value.map((row) => row.share.id));
}

function toggleOne(id: string): void {
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selected.value = next;
}

function pruneSelection(): void {
  const alive = new Set(rows.value.map((row) => row.share.id));
  const next = new Set([...selected.value].filter((id) => alive.has(id)));
  selected.value = next;
}

async function removeSelected(): Promise<void> {
  const ids = [...selected.value];
  if (ids.length === 0 || batchDeleting.value) return;
  const ok = await confirmDialog(
    t("share.batchDeleteTitle"),
    t("share.batchDeleteMessage", { count: ids.length }),
    t("share.batchDeleteConfirm"),
  );
  if (!ok) return;
  batchDeleting.value = true;
  try {
    for (const id of ids) await apiDelete(`/api/shares/${id}`);
    notify(t("share.batchDeleted", { count: ids.length }));
    selected.value = new Set();
    await load();
  } catch (err) {
    fail(err);
  } finally {
    batchDeleting.value = false;
  }
}

function notify(message: string): void {
  toast.value = message;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.value = "";
  }, 2600);
}

function fail(err: unknown): void {
  error.value = err instanceof ApiError ? err.message : t("share.actionFailed");
}

function setFilter(value: "all" | "active" | "expired" | "revoked"): void {
  if (stateFilter.value === value) return;
  stateFilter.value = value;
  page.value = 1;
  selected.value = new Set();
  void load();
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const data = await apiGet<{ shares: ShareAdmin[]; total: number }>(
      `/api/shares?page=${page.value}&pageSize=${pageSize}${stateFilter.value === "all" ? "" : `&status=${stateFilter.value}`}`,
    );
    shares.value = data.shares;
    total.value = data.total;
    pruneSelection();
    if (shares.value.length === 0 && page.value > 1) {
      page.value -= 1;
      await load();
    }
  } catch (err) {
    fail(err);
  } finally {
    loading.value = false;
  }
}

function goPage(value: number): void {
  page.value = value;
  selected.value = new Set();
  void load();
}

function linkOf(share: ShareAdmin): string {
  return `${window.location.origin}${share.url}`;
}

async function copy(share: ShareAdmin): Promise<void> {
  try {
    await navigator.clipboard.writeText(linkOf(share));
    notify(t("share.copiedToast", { name: share.name }));
  } catch {
    error.value = t("share.copyFailed");
  }
}

async function renew(share: ShareAdmin): Promise<void> {
  const ok = await confirmDialog(
    t("share.renewTitle"),
    t("share.renewMessage", { name: share.name }),
    t("share.renewConfirm"),
  );
  if (!ok) return;
  try {
    await apiPost(`/api/shares/${share.id}/renew`, { days: 7 });
    await load();
    notify(t("share.renewedToast", { name: share.name }));
  } catch (err) {
    fail(err);
  }
}

async function revoke(share: ShareAdmin): Promise<void> {
  const ok = await confirmDialog(
    t("share.revokeTitle"),
    t("share.revokeMessage", { name: share.name }),
    t("share.revokeConfirm"),
    true,
  );
  if (!ok) return;
  try {
    await apiPost(`/api/shares/${share.id}/revoke`, {});
    share.status = "revoked";
    share.revokedAt = Date.now();
    await load();
    notify(t("share.revokedToast", { name: share.name }));
  } catch (err) {
    fail(err);
  }
}

async function remove(share: ShareAdmin): Promise<void> {
  const ok = await confirmDialog(
    t("share.deleteTitle"),
    t("share.deleteMessage", { name: share.name }),
    t("share.deleteConfirm"),
    true,
  );
  if (!ok) return;
  try {
    await apiDelete(`/api/shares/${share.id}`);
    await load();
    notify(t("share.deletedToast", { name: share.name }));
  } catch (err) {
    fail(err);
  }
}

const editing = ref<ShareAdmin | null>(null);
const editForm = reactive({
  expiresMode: "keep",
  allowDownload: true,
  changeCode: false,
  code: "",
  saving: false,
  error: "",
});

function openEdit(share: ShareAdmin): void {
  editing.value = share;
  editForm.expiresMode = "keep";
  editForm.allowDownload = share.allowDownload;
  editForm.changeCode = false;
  editForm.code = "";
  editForm.saving = false;
  editForm.error = "";
}

function closeEdit(): void {
  editing.value = null;
}

async function saveEdit(): Promise<void> {
  const share = editing.value;
  if (!share) return;
  editForm.saving = true;
  editForm.error = "";
  try {
    const body: Record<string, unknown> = { allowDownload: editForm.allowDownload };
    if (editForm.expiresMode !== "keep") body.expiresDays = Number(editForm.expiresMode);
    if (editForm.changeCode) body.code = editForm.code.trim();
    await apiPatch(`/api/shares/${share.id}`, body);
    editing.value = null;
    await load();
    notify(t("share.updatedToast", { name: share.name }));
  } catch (err) {
    editForm.error = err instanceof ApiError ? err.message : t("share.actionFailed");
  } finally {
    editForm.saving = false;
  }
}

const settingsOpen = ref(false);
const settingsForm = reactive({ expiresDays: "7", allowDownload: true });

function openSettings(): void {
  try {
    const raw = localStorage.getItem("carp2.shareDefaults");
    if (raw) {
      const parsed = JSON.parse(raw) as { expiresDays?: string; allowDownload?: boolean };
      settingsForm.expiresDays = parsed.expiresDays ?? "7";
      settingsForm.allowDownload = parsed.allowDownload ?? true;
    }
  } catch {
    // 本地设置损坏时回退默认值
  }
  settingsOpen.value = true;
}

function saveSettings(): void {
  localStorage.setItem(
    "carp2.shareDefaults",
    JSON.stringify({ expiresDays: settingsForm.expiresDays, allowDownload: settingsForm.allowDownload }),
  );
  settingsOpen.value = false;
  notify(t("share.settingsSaved"));
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("share.title") }}</p>
        <h1>{{ t("share.pageTitle") }}</h1>
        <p class="page-sub">{{ t("share.subtitle") }}</p>
        <p class="page-stats">{{ t("share.stats", { valid: validCount, visits: totalVisits }) }}</p>
      </div>
      <div class="page-actions">
        <button
          class="btn btn-ghost danger-text"
          type="button"
          :disabled="selected.size === 0 || batchDeleting"
          @click="removeSelected"
        >
          {{ t("share.batchDelete") }}<template v-if="selected.size"> · {{ selected.size }}</template>
        </button>
        <button class="btn btn-ghost" type="button" :disabled="loading" @click="load">
          {{ t("common.refresh") }}
        </button>
        <router-link class="btn btn-primary" to="/files">{{ t("share.createShare") }}</router-link>
      </div>
    </div>

    <p v-if="error" class="alert">{{ error }}</p>

    <div class="filter-row">
      <div class="chips">
        <button class="chip" :class="{ on: stateFilter === 'all' }" type="button" @click="setFilter('all')">{{ t("common.all") }}</button>
        <button class="chip" :class="{ on: stateFilter === 'active' }" type="button" @click="setFilter('active')">{{ t("share.stateValid") }}</button>
        <button class="chip" :class="{ on: stateFilter === 'expired' }" type="button" @click="setFilter('expired')">{{ t("share.stateExpired") }}</button>
        <button class="chip" :class="{ on: stateFilter === 'revoked' }" type="button" @click="setFilter('revoked')">{{ t("share.stateRevoked") }}</button>
      </div>
    </div>

    <div class="table-card">
      <table class="table shares-table">
        <thead>
          <tr>
            <th class="col-check">
              <input
                type="checkbox"
                :checked="allSelected"
                :aria-label="t('share.selectAll')"
                @change="toggleAll"
              />
            </th>
            <th class="col-file">{{ t("share.colFile") }}</th>
            <th class="col-created">{{ t("share.createdAt") }}</th>
            <th class="col-link">{{ t("share.link") }}</th>
            <th>{{ t("share.colPermission") }}</th>
            <th>{{ t("share.expiresAt") }}</th>
            <th class="num">{{ t("share.visits") }}</th>
            <th class="col-actions">{{ t("share.actions") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in filteredRows" :key="row.share.id" :class="{ 'is-selected': selected.has(row.share.id) }">
            <td class="col-check">
              <input
                type="checkbox"
                :checked="selected.has(row.share.id)"
                :aria-label="t('share.selectRow')"
                @change="toggleOne(row.share.id)"
              />
            </td>
            <td class="col-file" :data-label="t('share.colFile')">
              <span class="entry-name">
                <span class="entry-icon" :data-kind="fileKindOf(row.share.name, row.share.isDir)"><Icon :name="row.share.isDir ? 'folder' : 'file'" :size="14" /></span>
                <span class="entry-label">{{ row.share.name }}</span>
              </span>
              <span v-if="row.share.hasCode" class="pill pill-soft">{{ t("share.code") }}</span>
            </td>
            <td class="col-created muted" :data-label="t('share.createdAt')">{{ formatTime(row.share.createdAt) }}</td>
            <td class="col-link" :data-label="t('share.link')"><span class="share-link">{{ row.share.url }}</span></td>
            <td :data-label="t('share.colPermission')">
              <span class="pill" :class="row.tone === 'bad' ? 'pill-bad' : row.share.allowDownload ? 'pill-ok' : 'pill-warn'">
                {{ row.tone === 'bad' ? row.state : row.share.allowDownload ? t("share.resultAllow") : t("share.resultDeny") }}
              </span>
            </td>
            <td :class="row.expiryBad ? 'danger-text' : 'muted'" :data-label="t('share.expiresAt')">{{ row.expiry }}</td>
            <td class="num" :data-label="t('share.visits')">{{ row.share.downloads }}</td>
            <td class="col-actions">
              <div class="row-actions">
                <button v-if="!row.inactive" type="button" @click="copy(row.share)">{{ t("share.actionCopy") }}</button>
                <button v-if="row.tone === 'ok' && !row.share.broken" type="button" @click="openEdit(row.share)">{{ t("share.edit") }}</button>
                <button v-if="row.renewable" type="button" @click="renew(row.share)">{{ t("share.renew") }}</button>
                <button v-if="!row.inactive || row.renewable" class="danger-text" type="button" @click="revoke(row.share)">{{ t("share.actionRevoke") }}</button>
                <button v-else class="danger-text" type="button" @click="remove(row.share)">{{ t("share.deleteRecord") }}</button>
              </div>
            </td>
          </tr>
          <tr v-if="!loading && filteredRows.length === 0" class="empty-row">
            <td colspan="8">
              <EmptyState :title="t('share.empty')" :hint="t('share.emptyHint')" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <Pager v-if="total > pageSize" :total="total" :page="page" :page-size="pageSize" @change="goPage" />

    <div class="notice-banner">
      <span class="notice-dot">🔒</span>
      <span class="grow">{{ t("share.banner") }}</span>
      <button class="btn btn-sm" type="button" @click="openSettings">{{ t("share.settings") }}</button>
    </div>

    <div v-if="editing" class="dialog-mask" @click.self="closeEdit">
      <div class="dialog share-edit" role="dialog" aria-modal="true">
        <h3>{{ t("share.editTitle") }}</h3>
        <p class="dialog-msg">{{ editing.name }}</p>
        <label class="field">
          <span>{{ t("share.expiryLabel") }}</span>
          <select v-model="editForm.expiresMode" class="input">
            <option value="keep">{{ t("share.expiryKeep") }}</option>
            <option value="1">{{ t("share.expiryDays", { n: 1 }) }}</option>
            <option value="7">{{ t("share.expiryDays", { n: 7 }) }}</option>
            <option value="30">{{ t("share.expiryDays", { n: 30 }) }}</option>
            <option value="0">{{ t("share.permanent") }}</option>
          </select>
        </label>
        <label class="check-line">
          <input v-model="editForm.allowDownload" type="checkbox" />
          <span>{{ t("share.allowDownload") }}</span>
        </label>
        <label class="check-line">
          <input v-model="editForm.changeCode" type="checkbox" />
          <span>{{ t("share.editCodeToggle") }}</span>
        </label>
        <label v-if="editForm.changeCode" class="field">
          <span>{{ t("share.editCodeLabel") }}</span>
          <input v-model="editForm.code" class="input" :placeholder="t('share.editCodePlaceholder')" />
        </label>
        <p v-if="editForm.error" class="alert">{{ editForm.error }}</p>
        <div class="dialog-actions">
          <button class="btn btn-ghost" type="button" @click="closeEdit">{{ t("common.cancel") }}</button>
          <button class="btn btn-primary" type="button" :disabled="editForm.saving" @click="saveEdit">
            {{ t("share.save") }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="settingsOpen" class="dialog-mask" @click.self="settingsOpen = false">
      <div class="dialog share-edit" role="dialog" aria-modal="true">
        <h3>{{ t("share.settings") }}</h3>
        <p class="dialog-msg">{{ t("share.settingsHint") }}</p>
        <label class="field">
          <span>{{ t("share.settingsExpiry") }}</span>
          <select v-model="settingsForm.expiresDays" class="input">
            <option value="1">{{ t("share.expiryDays", { n: 1 }) }}</option>
            <option value="7">{{ t("share.expiryDays", { n: 7 }) }}</option>
            <option value="30">{{ t("share.expiryDays", { n: 30 }) }}</option>
            <option value="0">{{ t("share.permanent") }}</option>
          </select>
        </label>
        <label class="check-line">
          <input v-model="settingsForm.allowDownload" type="checkbox" />
          <span>{{ t("share.allowDownload") }}</span>
        </label>
        <div class="dialog-actions">
          <button class="btn btn-ghost" type="button" @click="settingsOpen = false">{{ t("common.cancel") }}</button>
          <button class="btn btn-primary" type="button" @click="saveSettings">{{ t("share.save") }}</button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>
