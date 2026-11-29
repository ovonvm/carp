<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { apiDelete, apiGet, apiPost, apiUpload } from "../api";
import EmptyState from "../components/EmptyState.vue";
import Icon from "../components/Icon.vue";
import Pager from "../components/Pager.vue";
import { confirmDialog } from "../lib/dialog";
import { formatSize, formatTime } from "../lib/format";

type JobType = "upload" | "transcode" | "convert" | "backup" | "patrol" | "cleanup";
type JobStatus = "pending" | "running" | "done" | "failed" | "canceled";

interface JobView {
  id: string;
  type: JobType;
  status: JobStatus;
  progress: number;
  title: string | null;
  result: unknown;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface SummaryItem {
  type: JobType;
  running: number;
  pending: number;
  failed: number;
  lastSuccessAt: string | null;
}

interface JobsPayload {
  jobs: JobView[];
  uploads: { id: string; targetPath: string; received: number; size: number }[];
  summary: SummaryItem[];
  total: number;
  page: number;
}

interface BackupInfo {
  id: string;
  source: "manual" | "auto" | "pre-restore";
  createdAt: string | null;
  files: number;
  bytes: number;
}

interface PendingRestore {
  id: string;
  createdAt: string;
}

const { t } = useI18n();

const summary = ref<SummaryItem[]>([]);
const jobs = ref<JobView[]>([]);
const uploads = ref<{ id: string; targetPath: string; received: number; size: number }[]>([]);
const backups = ref<BackupInfo[]>([]);
const pendingRestore = ref<PendingRestore | null>(null);

const filterType = ref<string>("");
const filterStatus = ref<string>("");
const jobsTotal = ref(0);
const jobPage = ref(1);
const JOB_PAGE_SIZE = 10;
const busy = ref(false);
const message = ref("");
const error = ref("");
const importInput = ref<HTMLInputElement | null>(null);
let stream: EventSource | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

const JOB_TYPES: JobType[] = ["upload", "transcode", "convert", "backup", "patrol", "cleanup"];
const MANUAL_TYPES = ["backup", "patrol", "cleanup"] as const;

function typeLabel(type: string): string {
  return t(`tasks.type_${type}`);
}

function statusLabel(status: string): string {
  return t(`tasks.status_${status}`);
}

function statusClass(status: string): string {
  if (status === "done") return "pill pill-ok";
  if (status === "failed") return "pill pill-bad";
  if (status === "running") return "pill pill-warn";
  return "pill pill-soft";
}

function jobIcon(type: string): string {
  switch (type) {
    case "upload":
      return "upload";
    case "transcode":
      return "arrows-move";
    case "convert":
      return "refresh";
    case "backup":
      return "archive";
    case "patrol":
      return "search";
    default:
      return "trash";
  }
}

function setStatus(value: string): void {
  filterStatus.value = value;
  onFilterChange();
}

function percent(job: JobView): number {
  const value = Math.round(Math.max(0, Math.min(1, job.progress)) * 100);
  return value;
}

function duration(job: JobView): string {
  if (!job.startedAt) return "—";
  const end = job.finishedAt ? Date.parse(job.finishedAt) : Date.now();
  const start = Date.parse(job.startedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "—";
  const ms = Math.max(0, end - start);
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

const runningCount = computed(() =>
  summary.value.reduce((sum, item) => sum + item.running + item.pending, 0),
);
const failedCount = computed(() => summary.value.reduce((sum, item) => sum + item.failed, 0));
const jobPages = computed(() => Math.max(1, Math.ceil(jobsTotal.value / JOB_PAGE_SIZE)));

async function loadAll(): Promise<void> {
  try {
    const [summaryRes, jobsRes, backupsRes] = await Promise.all([
      apiGet<{ summary: SummaryItem[] }>("/api/admin/jobs/summary"),
      apiGet<{ jobs: JobView[]; uploads: typeof uploads.value; total: number; page: number }>(
        `/api/admin/jobs?page=${jobPage.value}&pageSize=${JOB_PAGE_SIZE}${filterType.value ? `&type=${filterType.value}` : ""}${filterStatus.value ? `&status=${filterStatus.value}` : ""}`,
      ),
      apiGet<{ backups: BackupInfo[]; pendingRestore: PendingRestore | null }>(
        "/api/admin/backups",
      ),
    ]);
    summary.value = summaryRes.summary;
    jobs.value = jobsRes.jobs;
    jobsTotal.value = jobsRes.total;
    jobPage.value = jobsRes.page;
    uploads.value = jobsRes.uploads;
    if (jobs.value.length === 0 && jobsTotal.value > 0 && jobPage.value > 1) {
      jobPage.value -= 1;
      await loadAll();
      return;
    }
    backups.value = backupsRes.backups;
    pendingRestore.value = backupsRes.pendingRestore;
    error.value = "";
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.loadFailed");
  }
}

async function runJob(type: (typeof MANUAL_TYPES)[number]): Promise<void> {
  busy.value = true;
  message.value = "";
  try {
    await apiPost("/api/admin/jobs/run", { type });
    message.value = t("tasks.triggered", { type: typeLabel(type) });
    await loadAll();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.triggerFailed");
  } finally {
    busy.value = false;
  }
}

function onFilterChange(): void {
  jobPage.value = 1;
  startStream();
  void loadAll();
}

async function loadJobPage(next: number): Promise<void> {
  jobPage.value = Math.min(Math.max(next, 1), jobPages.value);
  startStream();
  await loadAll();
}

async function deleteBackup(backup: BackupInfo): Promise<void> {
  const ok = await confirmDialog(
    t("tasks.deleteBackupTitle"),
    t("tasks.deleteBackupPrompt", { id: backup.id }),
    t("tasks.deleteBackupConfirm"),
    true,
  );
  if (!ok) return;
  busy.value = true;
  message.value = "";
  try {
    await apiDelete(`/api/admin/backups/${backup.id}`);
    message.value = t("tasks.backupDeleted", { id: backup.id });
    await loadAll();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.deleteFailed");
  } finally {
    busy.value = false;
  }
}

async function deleteJob(job: JobView): Promise<void> {
  const ok = await confirmDialog(
    t("tasks.deleteTitle"),
    t("tasks.deleteMessage", { title: job.title || typeLabel(job.type) }),
    t("common.delete"),
    true,
  );
  if (!ok) return;
  busy.value = true;
  message.value = "";
  try {
    await apiDelete(`/api/admin/jobs/${job.id}`);
    message.value = t("tasks.deleted");
    await loadAll();
    startStream();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.deleteFailed");
  } finally {
    busy.value = false;
  }
}

async function deleteFinished(): Promise<void> {
  const ok = await confirmDialog(
    t("tasks.batchDeleteTitle"),
    t("tasks.batchDeleteMessage"),
    t("tasks.batchDeleteConfirm"),
    true,
  );
  if (!ok) return;
  busy.value = true;
  message.value = "";
  try {
    const result = await apiDelete<{ deleted: number }>("/api/admin/jobs");
    message.value = t("tasks.batchDeleted", { count: result.deleted });
    await loadAll();
    startStream();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.deleteFailed");
  } finally {
    busy.value = false;
  }
}

function applyJobsPayload(payload: JobsPayload): void {
  jobs.value = payload.jobs;
  uploads.value = payload.uploads;
  summary.value = payload.summary;
  jobsTotal.value = payload.total;
  jobPage.value = payload.page;
}

function stopStream(): void {
  stream?.close();
  stream = null;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startStream(): void {
  stopStream();
  if (typeof EventSource === "undefined") {
    pollTimer = setInterval(() => void loadAll(), 5000);
    return;
  }
  const params = new URLSearchParams({
    page: String(jobPage.value),
    pageSize: String(JOB_PAGE_SIZE),
  });
  if (filterType.value) params.set("type", filterType.value);
  if (filterStatus.value) params.set("status", filterStatus.value);
  const next = new EventSource(`/api/admin/jobs/events?${params.toString()}`);
  stream = next;
  next.addEventListener("jobs", (event) => {
    try {
      applyJobsPayload(JSON.parse((event as MessageEvent).data) as JobsPayload);
    } catch {
      // 忽略坏帧，下一次推送会覆盖。
    }
  });
  next.onerror = () => {
    if (stream !== next) return;
    next.close();
    stream = null;
    pollTimer = setInterval(() => void loadAll(), 5000);
  };
}

async function cancel(job: JobView): Promise<void> {
  const ok = await confirmDialog(
    t("tasks.cancelTitle"),
    t("tasks.cancelMessage", { title: job.title || typeLabel(job.type) }),
    t("tasks.cancelConfirm"),
  );
  if (!ok) return;
  try {
    await apiPost(`/api/admin/jobs/${job.id}/cancel`);
    await loadAll();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.actionFailed");
  }
}

async function retry(job: JobView): Promise<void> {
  try {
    await apiPost(`/api/admin/jobs/${job.id}/retry`);
    await loadAll();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.actionFailed");
  }
}

function pickImport(): void {
  importInput.value?.click();
}

async function onImport(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  busy.value = true;
  try {
    await apiUpload("/api/admin/backups/import", file);
    message.value = t("tasks.imported");
    await loadAll();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("tasks.importFailed");
  } finally {
    busy.value = false;
  }
}

function backupSourceLabel(source?: string): string {
  return t(`tasks.backupSource_${(source ?? "manual").replace("-", "_")}`);
}

function exportBackup(id: string): void {
  window.location.assign(`/api/admin/backups/${id}/export`);
}

onMounted(async () => {
  await loadAll();
  startStream();
});

onBeforeUnmount(() => {
  stopStream();
});
</script>

<template>
  <section class="page tasks-page">
    <header class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("tasks.crumb") }}</p>
        <h1>{{ t("tasks.title") }}</h1>
        <p class="page-sub">{{ t("tasks.subtitle") }}</p>
        <p class="page-stats">{{ t("tasks.stats", { running: runningCount, failed: failedCount, total: jobsTotal }) }}</p>
      </div>
      <div class="actions">
        <button class="btn" :disabled="busy" @click="runJob('backup')">
          {{ t("tasks.runBackup") }}
        </button>
        <button class="btn" :disabled="busy" @click="runJob('patrol')">
          {{ t("tasks.runPatrol") }}
        </button>
        <button class="btn" :disabled="busy" @click="runJob('cleanup')">
          {{ t("tasks.runCleanup") }}
        </button>
        <button class="btn btn-ghost" :disabled="busy" @click="loadAll">{{ t("tasks.refresh") }}</button>
      </div>
    </header>

    <p v-if="error" class="form-error">{{ error }}</p>
    <p v-if="message" class="form-ok">{{ message }}</p>

    <div class="filter-row">
      <div class="chips">
        <button class="chip" :class="{ on: filterStatus === '' }" type="button" @click="setStatus('')">
          {{ t("common.all") }}<span class="chip-count">{{ jobsTotal }}</span>
        </button>
        <button class="chip" :class="{ on: filterStatus === 'running' }" type="button" @click="setStatus('running')">
          {{ t("tasks.running") }}
        </button>
        <button class="chip" :class="{ on: filterStatus === 'done' }" type="button" @click="setStatus('done')">
          {{ t("tasks.status_done") }}
        </button>
        <button class="chip" :class="{ on: filterStatus === 'failed' }" type="button" @click="setStatus('failed')">
          {{ t("tasks.failed") }}
        </button>
        <button class="chip" :class="{ on: filterStatus === 'canceled' }" type="button" @click="setStatus('canceled')">
          {{ t("tasks.status_canceled") }}
        </button>
      </div>
      <span class="filter-spacer"></span>
      <select v-model="filterType" class="input filter-select" @change="onFilterChange">
        <option value="">{{ t("tasks.allTypes") }}</option>
        <option v-for="type in JOB_TYPES" :key="type" :value="type">{{ typeLabel(type) }}</option>
      </select>
      <button class="btn btn-ghost" type="button" :disabled="busy" @click="deleteFinished">
        {{ t("tasks.batchDelete") }}
      </button>
    </div>

    <div class="table-card">
      <table class="table tasks-table">
        <thead>
          <tr>
            <th class="col-file">{{ t("tasks.colTitle") }}</th>
            <th>{{ t("tasks.colType") }}</th>
            <th>{{ t("tasks.colStatus") }}</th>
            <th class="col-progress">{{ t("tasks.colProgress") }}</th>
            <th class="hide-sm">{{ t("tasks.colCreated") }}</th>
            <th class="hide-sm">{{ t("tasks.colDuration") }}</th>
            <th class="col-actions">{{ t("tasks.colActions") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="job in jobs" :key="job.id">
            <td class="col-file">
              <span class="entry-name">
                <span class="entry-icon">
                  <Icon :name="jobIcon(job.type)" :size="14" />
                </span>
                <span class="job-title">
                  <b>{{ job.title || typeLabel(job.type) }}</b>
                  <span v-if="job.error" class="muted small job-error">{{ job.error }}</span>
                </span>
              </span>
            </td>
            <td class="muted" :data-label="t('tasks.colType')">{{ typeLabel(job.type) }}</td>
            <td :data-label="t('tasks.colStatus')"><span :class="statusClass(job.status)">{{ statusLabel(job.status) }}</span></td>
            <td class="col-progress" :data-label="t('tasks.colProgress')">
              <div class="progress">
                <span :style="{ width: `${percent(job)}%` }" />
              </div>
              <span class="muted small">{{ percent(job) }}%</span>
            </td>
            <td class="hide-sm muted" :data-label="t('tasks.colCreated')">{{ formatTime(job.createdAt) }}</td>
            <td class="hide-sm muted" :data-label="t('tasks.colDuration')">{{ duration(job) }}</td>
            <td class="col-actions">
              <div class="row-actions">
                <button
                  v-if="job.status === 'pending' || job.status === 'running'"
                  type="button"
                  @click="cancel(job)"
                >
                  {{ t("tasks.cancel") }}
                </button>
                <button
                  v-if="job.status === 'failed' || job.status === 'canceled'"
                  type="button"
                  @click="retry(job)"
                >
                  {{ t("tasks.retry") }}
                </button>
                <button
                  v-if="job.status === 'done' || job.status === 'failed' || job.status === 'canceled'"
                  class="danger-text"
                  type="button"
                  :disabled="busy"
                  @click="deleteJob(job)"
                >
                  {{ t("common.delete") }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="jobs.length === 0" class="empty-row">
            <td colspan="7">
              <EmptyState :title="t('tasks.empty')" :hint="t('tasks.emptyHint')" />
            </td>
          </tr>
        </tbody>
      </table>

      <Pager
        v-if="jobsTotal > JOB_PAGE_SIZE"
        :total="jobsTotal"
        :page="jobPage"
        :page-size="JOB_PAGE_SIZE"
        @change="loadJobPage"
      />
    </div>

    <div v-if="summary.length > 0" class="notice-banner task-banner">
      <span class="notice-dot">i</span>
      <span class="task-banner-text">
        <span v-for="item in summary" :key="item.type" class="task-banner-item">
          {{ typeLabel(item.type) }}
          <b v-if="item.failed > 0" class="bad">{{ t("tasks.bannerFailed", { count: item.failed }) }}</b>
          <span v-else class="muted">{{ item.lastSuccessAt ? formatTime(item.lastSuccessAt) : "—" }}</span>
        </span>
      </span>
      <details class="policy-help inline">
        <summary>{{ t("tasks.policyTitle") }}</summary>
        <ul>
          <li>{{ t("tasks.policyPatrolText") }}</li>
          <li>{{ t("tasks.policyCleanupText") }}</li>
          <li>{{ t("tasks.policyBackupText") }}</li>
        </ul>
      </details>
    </div>

    <div v-if="uploads.length > 0" class="table-card uploads-card">
      <div class="card-head">
        <h2>{{ t("tasks.uploads") }}</h2>
      </div>
      <table class="table">
        <tbody>
          <tr v-for="upload in uploads" :key="upload.id">
            <td>{{ upload.targetPath }}</td>
            <td class="num muted">{{ formatSize(upload.received) }} / {{ formatSize(upload.size) }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="table-card backups-card">
      <div class="card-head">
        <h2>{{ t("tasks.backups") }}</h2>
        <div class="actions">
          <button class="btn" :disabled="busy" @click="runJob('backup')">
            {{ t("tasks.backupNow") }}
          </button>
          <button class="btn" :disabled="busy" @click="pickImport">{{ t("tasks.import") }}</button>
          <input ref="importInput" type="file" accept=".zip,application/zip" hidden @change="onImport" />
        </div>
      </div>

      <p v-if="pendingRestore" class="pending-box">
        {{ t("tasks.pendingRestore", { id: pendingRestore.id, time: formatTime(pendingRestore.createdAt) }) }}
      </p>

      <table class="table">
        <thead>
          <tr>
            <th>{{ t("tasks.backupId") }}</th>
            <th>{{ t("tasks.backupSource") }}</th>
            <th>{{ t("tasks.backupCreated") }}</th>
            <th class="num">{{ t("tasks.backupFiles") }}</th>
            <th class="num">{{ t("tasks.backupSize") }}</th>
            <th class="col-actions">{{ t("tasks.colActions") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="backup in backups" :key="backup.id">
            <td :data-label="t('tasks.backupId')">{{ backup.id }}</td>
            <td :data-label="t('tasks.backupSource')">{{ backupSourceLabel(backup.source) }}</td>
            <td class="muted" :data-label="t('tasks.backupCreated')">{{ formatTime(backup.createdAt) }}</td>
            <td class="num" :data-label="t('tasks.backupFiles')">{{ backup.files }}</td>
            <td class="num" :data-label="t('tasks.backupSize')">{{ formatSize(backup.bytes) }}</td>
            <td class="col-actions">
              <div class="row-actions">
                <button type="button" @click="exportBackup(backup.id)">{{ t("tasks.export") }}</button>
                <button class="danger-text" type="button" :disabled="busy" @click="deleteBackup(backup)">
                  {{ t("common.delete") }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="backups.length === 0">
            <td colspan="6" class="muted">{{ t("tasks.noBackups") }}</td>
          </tr>
        </tbody>
      </table>
      <p class="muted small backups-hint">{{ t("tasks.importHint") }}</p>
    </div>
  </section>
</template>
