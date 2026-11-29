<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { AUDIT_ACTION_LABELS, type AuditItem, type AuditPage } from "@carp2/shared";
import { apiDelete, apiGet } from "../api";
import EmptyState from "../components/EmptyState.vue";
import Pager from "../components/Pager.vue";
import { confirmDialog } from "../lib/dialog";

const { t, locale } = useI18n();
function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale.value);
}
const items = ref<AuditItem[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 10;
const loading = ref(false);
const clearing = ref(false);
const error = ref("");
const notice = ref("");
const filters = reactive({ userId: "", action: "", from: "", to: "" });
const detailItem = ref<AuditItem | null>(null);

const actionOptions = computed(() =>
  Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => ({ value, label })),
);
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));

function prettyDetail(item: AuditItem): string {
  return item.detail ? JSON.stringify(item.detail, null, 2) : "—";
}

function openDetail(item: AuditItem): void {
  detailItem.value = item;
}

function filterParams(): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.userId.trim()) params.set("userId", filters.userId.trim());
  if (filters.action) params.set("action", filters.action);
  if (filters.from) params.set("from", `${filters.from}T00:00:00`);
  if (filters.to) params.set("to", `${filters.to}T23:59:59`);
  return params;
}

async function load(next = page.value): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const params = filterParams();
    params.set("page", String(next));
    params.set("pageSize", String(pageSize));
    const data = await apiGet<AuditPage>(`/api/admin/audit?${params.toString()}`);
    items.value = data.items;
    total.value = data.total;
    page.value = data.page;
  } catch {
    error.value = t("admin.auditLoadFailed");
  } finally {
    loading.value = false;
  }
}

function reset(): void {
  filters.userId = "";
  filters.action = "";
  filters.from = "";
  filters.to = "";
  void load(1);
}

async function clearLogs(): Promise<void> {
  if (total.value === 0) return;
  const ok = await confirmDialog(
    t("admin.auditClearTitle"),
    t("admin.auditClearPrompt", { total: total.value }),
    t("admin.auditClearConfirm"),
    true,
  );
  if (!ok) return;
  clearing.value = true;
  error.value = "";
  notice.value = "";
  try {
    const params = filterParams();
    const result = await apiDelete<{ deleted: number }>(`/api/admin/audit?${params.toString()}`);
    notice.value = t("admin.auditCleared", { count: result.deleted });
    await load(1);
  } catch {
    error.value = t("admin.auditClearFailed");
  } finally {
    clearing.value = false;
  }
}

function detailText(item: AuditItem): string {
  if (!item.detail) return "—";
  const text = JSON.stringify(item.detail);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

function csvCell(value: unknown): string {
  let text = String(value ?? "");
  // Excel/Sheets 会把 = + - @ 开头的单元格当公式执行；审计内容来自用户输入，必须转义。
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function exportCsv(): void {
  const header = ["time", "action", "user", "target", "ip", "detail"];
  const lines = [header.map(csvCell).join(",")];
  for (const item of items.value) {
    const cells = [item.createdAt, item.action, item.username ?? "", item.target ?? "", item.ip ?? "", JSON.stringify(item.detail ?? "")];
    lines.push(cells.map(csvCell).join(","));
  }
  const blob = new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `audit-page${page.value}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

onMounted(() => void load(1));
</script>

<template>
  <div class="page audit-page">
    <header class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("admin.title") }} / {{ t("admin.auditTitle") }}</p>
        <h1>{{ t("admin.auditTitle") }}</h1>
        <p class="page-sub">{{ t("admin.auditSubtitle") }}</p>
        <p class="page-stats">{{ t("admin.auditStats", { total }) }}</p>
      </div>
      <div class="toolbar">
        <button class="btn btn-ghost" type="button" @click="exportCsv">{{ t("admin.auditExport") }}</button>
        <button
          class="btn btn-ghost danger-text"
          type="button"
          :disabled="loading || clearing || total === 0"
          @click="clearLogs"
        >
          {{ t("admin.auditClear") }}
        </button>
        <button class="btn" type="button" :disabled="loading" @click="load()">{{ t("common.refresh") }}</button>
      </div>
    </header>

    <section class="filter-card audit-filters">
      <div class="filter-card-head">
        <h2>{{ t("admin.auditFilterTitle") }}</h2>
      </div>
      <div class="filters">
        <label class="field">
          <span class="field-label">{{ t("admin.auditUser") }}</span>
          <input v-model="filters.userId" class="input" type="number" min="1" placeholder="id" />
        </label>
        <label class="field">
          <span class="field-label">{{ t("admin.auditAction") }}</span>
          <select v-model="filters.action" class="input">
            <option value="">{{ t("common.all") }}</option>
            <option v-for="option in actionOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">{{ t("admin.auditFrom") }}</span>
          <input v-model="filters.from" class="input" type="date" />
        </label>
        <label class="field">
          <span class="field-label">{{ t("admin.auditTo") }}</span>
          <input v-model="filters.to" class="input" type="date" />
        </label>
        <div class="form-actions">
          <button class="btn btn-ghost" type="button" @click="reset">{{ t("common.reset") }}</button>
          <button class="btn" type="button" :disabled="loading" @click="load(1)">{{ t("common.searchAction") }}</button>
        </div>
      </div>

      <p v-if="error" class="alert">{{ error }}</p>
    </section>

    <p v-if="notice" class="notice">{{ notice }}</p>

    <div class="table-card">
      <div class="table-scroll">
        <table class="table audit-table">
          <colgroup>
            <col style="width: 15%" />
            <col style="width: 13%" />
            <col style="width: 9%" />
            <col style="width: 25%" />
            <col style="width: 11%" />
            <col style="width: 28%" />
          </colgroup>
          <thead>
            <tr>
              <th>{{ t("admin.auditTime") }}</th>
              <th>{{ t("admin.auditAction") }}</th>
              <th class="hide-sm">{{ t("admin.auditUser") }}</th>
              <th>{{ t("admin.auditTarget") }}</th>
              <th>{{ t("admin.auditIp") }}</th>
              <th class="hide-sm">{{ t("admin.auditDetail") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in items" :key="item.id">
              <td class="mono muted" :data-label="t('admin.auditTime')">{{ formatTime(item.createdAt) }}</td>
              <td :data-label="t('admin.auditAction')"><span class="pill pill-soft">{{ item.label }}</span></td>
              <td class="hide-sm" :data-label="t('admin.auditUser')">{{ item.username ?? (item.userId ? `#${item.userId}` : "—") }}</td>
              <td class="mono target-cell" :data-label="t('admin.auditTarget')">{{ item.target ?? "—" }}</td>
              <td class="mono hide-sm muted" :data-label="t('admin.auditIp')">{{ item.ip ?? "—" }}</td>
              <td class="mono detail-cell hide-sm muted" :data-label="t('admin.auditDetail')">
                <button class="detail-open" type="button" :title="t('admin.auditDetailOpen')" @click="openDetail(item)">
                  {{ detailText(item) }}
                </button>
              </td>
            </tr>
            <tr v-if="items.length === 0" class="empty-row">
              <td colspan="6">
                <EmptyState :title="t('admin.auditEmpty')" :hint="t('admin.auditEmptyHint')" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <Pager
        class="card-foot"
        :total="total"
        :page="page"
        :page-size="pageSize"
        @change="(next) => load(next)"
      />
    </div>

    <div class="notice-banner">
      <span class="notice-dot">i</span>
      <span class="grow">{{ t("admin.auditBanner") }}</span>
    </div>

    <div v-if="detailItem" class="dialog-mask" @click.self="detailItem = null">
      <div class="dialog audit-detail-dialog">
        <h2>{{ t("admin.auditDetailTitle") }}</h2>
        <p class="muted small">{{ formatTime(detailItem.createdAt) }} · {{ detailItem.label }}</p>
        <pre class="audit-detail-pre">{{ prettyDetail(detailItem) }}</pre>
        <div class="dialog-actions">
          <button class="btn btn-ghost" type="button" @click="detailItem = null">{{ t("common.cancel") }}</button>
        </div>
      </div>
    </div>
  </div>
</template>
