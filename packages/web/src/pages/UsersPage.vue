<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { Role, UserPublicView } from "@carp2/shared";
import { AUDIT_ACTION_LABELS } from "@carp2/shared";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "../api";
import EmptyState from "../components/EmptyState.vue";
import Pager from "../components/Pager.vue";
import { formatSize } from "../lib/format";
import { promptDialog } from "../lib/dialog";
import { useSession } from "../stores/session";

interface UsersPayload {
  users: UserPublicView[];
  total: number;
  defaultQuotaBytes: number;
}

const ROLES_FOR_CREATE: Role[] = ["standard", "readonly", "preview", "blocked"];

const { t } = useI18n();
const session = useSession();
const users = ref<UserPublicView[]>([]);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const defaultQuotaBytes = ref(0);
const loading = ref(false);
const error = ref("");
const notice = ref("");
const deleting = ref<number | null>(null);
const editing = ref<UserPublicView | null>(null);
const editRole = ref<Role>("standard");
const editStatus = ref<"active" | "disabled">("active");
const editQuotaGb = ref("");
const saving = ref(false);
const resetting = ref<number | null>(null);
const userFilter = ref<"all" | "super" | "normal" | "disabled">("all");
const search = ref("");
const resetTarget = ref<UserPublicView | null>(null);
const resetPasswordInput = ref("");
const resetBusy = ref(false);
const resetError = ref("");
const createCard = ref<HTMLElement | null>(null);
const security = ref({ allowRegistration: false, allowSelfDeletion: false });
const savingSecurity = ref(false);
const quotaUploadGb = ref("1");
const quotaUserGb = ref("1");
const savingQuota = ref(false);
const securityAlerts = ref<{ at: string; action: string; target: string | null; ip: string | null; detail: string | null }[]>([]);

const adminCount = computed(() => users.value.filter((user) => user.isSuper).length);
const disabledCount = computed(() => users.value.filter((user) => user.status !== "active").length);
const filteredUsers = computed(() => {
  const query = search.value.trim().toLowerCase();
  return users.value.filter((user) => {
    if (userFilter.value === "super" && !user.isSuper) return false;
    if (userFilter.value === "normal" && user.isSuper) return false;
    if (userFilter.value === "disabled" && user.status === "active") return false;
    if (!query) return true;
    return [user.username, user.email ?? "", user.phone ?? ""].some((value) =>
      value.toLowerCase().includes(query),
    );
  });
});

function quotaPercent(user: UserPublicView): number {
  const limit = user.quotaBytes > 0 ? user.quotaBytes : defaultQuotaBytes.value;
  if (limit <= 0) return 0;
  return Math.min(100, Math.round(((user.usageBytes ?? 0) / limit) * 100));
}

function focusCreate(): void {
  createCard.value?.scrollIntoView({ behavior: "smooth", block: "center" });
  createCard.value?.querySelector("input")?.focus();
}

const username = ref("");
const password = ref("");
const role = ref<Role>("standard");
const mustChange = ref(true);
const busy = ref(false);

function roleLabel(value: Role): string {
  return t(`common.role.${value}`);
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const data = await apiGet<UsersPayload>(
      `/api/admin/users?page=${page.value}&pageSize=${pageSize}&q=${encodeURIComponent(search.value.trim())}`,
    );
    users.value = data.users;
    total.value = data.total;
    defaultQuotaBytes.value = data.defaultQuotaBytes;
    if (users.value.length === 0 && page.value > 1) {
      page.value -= 1;
      await load();
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("admin.loadFailed");
  } finally {
    loading.value = false;
  }
  void loadSecurityAlerts();
}

async function loadSecurityAlerts(): Promise<void> {
  try {
    const data = await apiGet<{ alerts: typeof securityAlerts.value }>("/api/admin/security/alerts");
    securityAlerts.value = data.alerts;
  } catch {
    securityAlerts.value = [];
  }
}

function alertLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

function alertTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function goPage(value: number): void {
  page.value = value;
  void load();
}

function applySearch(): void {
  page.value = 1;
  void load();
}

function openReset(user: UserPublicView): void {
  resetTarget.value = user;
  resetPasswordInput.value = "";
  resetError.value = "";
}

async function saveReset(): Promise<void> {
  const user = resetTarget.value;
  if (!user || resetBusy.value) return;
  resetBusy.value = true;
  resetError.value = "";
  try {
    await apiPost(`/api/admin/users/${user.id}/reset-password`, { password: resetPasswordInput.value });
    if (user.id === session.user?.id) {
      notice.value = t("admin.resetSelfDone");
      session.apply({ user: null, csrfToken: null });
      window.setTimeout(() => window.location.assign("/login"), 800);
      resetTarget.value = null;
      return;
    }
    notice.value = t("admin.resetDone", { name: user.username });
    resetTarget.value = null;
  } catch (err) {
    resetError.value = err instanceof Error ? err.message : t("admin.resetFailed");
  } finally {
    resetBusy.value = false;
  }
}

async function create(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await apiPost("/api/admin/users", {
      username: username.value.trim(),
      password: password.value,
      role: role.value,
      mustChangePassword: mustChange.value,
    });
    notice.value = t("admin.createdUser", { name: username.value.trim() });
    username.value = "";
    password.value = "";
    mustChange.value = true;
    await load();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("admin.createFailed");
  } finally {
    busy.value = false;
  }
}

async function loadSettings(): Promise<void> {
  try {
    const [quota, sec] = await Promise.all([
      apiGet<{ quota: { maxUploadSize: number; quotaPerUser: number } }>("/api/admin/quota"),
      apiGet<{ allowRegistration: boolean; allowSelfDeletion: boolean }>("/api/admin/security"),
    ]);
    quotaUploadGb.value = (quota.quota.maxUploadSize / 1024 / 1024 / 1024).toFixed(2);
    quotaUserGb.value = (quota.quota.quotaPerUser / 1024 / 1024 / 1024).toFixed(2);
    security.value = { allowRegistration: sec.allowRegistration, allowSelfDeletion: sec.allowSelfDeletion };
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("admin.loadFailed");
  }
}

async function toggleSecurity(field: "allowRegistration" | "allowSelfDeletion"): Promise<void> {
  if (savingSecurity.value) return;
  savingSecurity.value = true;
  error.value = "";
  try {
    const next = { ...security.value, [field]: !security.value[field] };
    const saved = await apiPut<{ allowRegistration: boolean; allowSelfDeletion: boolean }>("/api/admin/security", next);
    security.value = { allowRegistration: saved.allowRegistration, allowSelfDeletion: saved.allowSelfDeletion };
    notice.value = t("admin.securitySaved");
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("admin.updateFailed");
  } finally {
    savingSecurity.value = false;
  }
}

async function saveQuota(): Promise<void> {
  if (savingQuota.value) return;
  const upload = Number(quotaUploadGb.value);
  const userQuota = Number(quotaUserGb.value);
  if (!Number.isFinite(upload) || upload <= 0 || !Number.isFinite(userQuota) || userQuota <= 0) {
    error.value = t("admin.quotaInvalid");
    return;
  }
  savingQuota.value = true;
  error.value = "";
  try {
    await apiPut("/api/admin/quota", {
      maxUploadSize: Math.round(upload * 1024 * 1024 * 1024),
      quotaPerUser: Math.round(userQuota * 1024 * 1024 * 1024),
    });
    notice.value = t("admin.quotaSaved");
    await load();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("admin.updateFailed");
  } finally {
    savingQuota.value = false;
  }
}

onMounted(() => {
  void load();
  void loadSettings();
});

function startEdit(user: UserPublicView): void {
  editing.value = user;
  editRole.value = user.role === "admin" ? "standard" : user.role;
  editStatus.value = user.status;
  editQuotaGb.value = user.quotaBytes > 0 ? (user.quotaBytes / 1024 / 1024 / 1024).toFixed(2) : "";
}

function cancelEdit(): void {
  editing.value = null;
}

async function saveEdit(): Promise<void> {
  const user = editing.value;
  if (!user || saving.value) return;
  saving.value = true;
  error.value = "";
  try {
    const quotaRaw = String(editQuotaGb.value ?? "").trim();
    const quotaGib = Number(quotaRaw);
    if (quotaRaw && (!Number.isFinite(quotaGib) || quotaGib < 0)) throw new Error(t("admin.quotaInvalid"));
    const quotaBytes = quotaRaw ? Math.round(quotaGib * 1024 * 1024 * 1024) : 0;
    await apiPatch(`/api/admin/users/${user.id}`, {
      role: editRole.value,
      status: editStatus.value,
      quotaBytes,
    });
    notice.value = t("admin.updatedUser", { name: user.username });
    editing.value = null;
    await load();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("admin.updateFailed");
  } finally {
    saving.value = false;
  }
}

function resetPassword(user: UserPublicView): void {
  if (resetting.value !== null) return;
  openReset(user);
}

function quotaText(user: UserPublicView): string {
  return user.quotaBytes > 0 ? formatSize(user.quotaBytes) : formatSize(defaultQuotaBytes.value);
}

function deletable(user: UserPublicView): boolean {
  return !user.isSuper && user.id !== session.user?.id;
}

function cannotDeleteHint(user: UserPublicView): string {
  if (user.isSuper) return t("admin.superUndeletable");
  if (user.id === session.user?.id) return t("admin.selfUndeletable");
  return "";
}

async function removeUser(user: UserPublicView): Promise<void> {
  if (deleting.value !== null || !deletable(user)) return;
  error.value = "";
  notice.value = "";
  const confirmed = await promptDialog(
    t("admin.deleteTitle", { name: user.username }),
    t("admin.deleteMessage", { name: user.username }),
    "",
    true,
    t("admin.deleteConfirm"),
  );
  if (confirmed === null) return;
  if (confirmed !== user.username) {
    error.value = t("admin.confirmMismatch");
    return;
  }
  deleting.value = user.id;
  try {
    await apiDelete(`/api/admin/users/${user.id}`, { confirmUsername: confirmed });
    notice.value = t("admin.deletedUser", { name: user.username });
    await load();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("admin.deleteFailed");
  } finally {
    deleting.value = null;
  }
}
</script>

<template>
  <section class="page users-page">
    <header class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("admin.title") }} / {{ t("admin.usersTitle") }}</p>
        <h1>{{ t("admin.usersTitle") }}</h1>
        <p class="page-sub">{{ t("admin.usersSubtitle") }}</p>
        <p class="page-stats">{{ t("admin.usersStats", { total: users.length, admins: adminCount, normal: users.length - adminCount }) }}</p>
      </div>
      <button class="btn btn-ghost" type="button" :disabled="loading" @click="load">
        {{ loading ? t("common.refreshing") : t("common.refresh") }}
      </button>
    </header>

    <p v-if="error" class="alert" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice">{{ notice }}</p>

    <div v-if="securityAlerts.length" class="security-alerts">
      <div class="security-alerts-head">
        <b>{{ t("admin.securityAlerts") }}</b>
        <span>{{ t("admin.securityAlertsHint") }}</span>
      </div>
      <ul>
        <li v-for="item in securityAlerts.slice(0, 4)" :key="item.at + item.action">
          <span class="security-alert-label">{{ alertLabel(item.action) }}</span>
          <span class="security-alert-target">{{ item.target || "—" }}</span>
          <span v-if="item.ip" class="security-alert-ip">{{ item.ip }}</span>
          <time>{{ alertTime(item.at) }}</time>
        </li>
      </ul>
    </div>

    <div class="filter-row">
      <div class="chips">
        <button class="chip" :class="{ on: userFilter === 'all' }" type="button" @click="userFilter = 'all'">
          {{ t("common.all") }}<span class="chip-count">{{ users.length }}</span>
        </button>
        <button class="chip" :class="{ on: userFilter === 'super' }" type="button" @click="userFilter = 'super'">
          {{ t("admin.usersFilterAdmins") }}<span class="chip-count">{{ adminCount }}</span>
        </button>
        <button class="chip" :class="{ on: userFilter === 'normal' }" type="button" @click="userFilter = 'normal'">
          {{ t("admin.usersFilterNormal") }}<span class="chip-count">{{ users.length - adminCount }}</span>
        </button>
        <button class="chip" :class="{ on: userFilter === 'disabled' }" type="button" @click="userFilter = 'disabled'">
          {{ t("admin.statusBlocked") }}<span class="chip-count">{{ disabledCount }}</span>
        </button>
      </div>
      <span class="filter-spacer"></span>
      <label class="filter-search">
        <input
          v-model="search"
          class="input"
          type="search"
          :placeholder="t('admin.searchUsers')"
          @input="applySearch"
        />
      </label>
      <button class="btn btn-primary" type="button" @click="focusCreate">
        {{ t("admin.newUser") }}
      </button>
    </div>

    <div class="table-card">
      <div class="table-scroll">
        <table class="table users-table">
          <thead>
            <tr>
              <th class="col-file">{{ t("admin.username") }}</th>
              <th>{{ t("admin.role") }}</th>
              <th>{{ t("admin.status") }}</th>
              <th>{{ t("admin.usage") }}</th>
              <th class="col-time hide-sm">{{ t("admin.createdAt") }}</th>
              <th class="col-actions">{{ t("admin.actions") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="user in filteredUsers" :key="user.id">
              <td class="col-file" :data-label="t('admin.username')">
                <span class="who">
                  <i>{{ user.username.slice(0, 1).toUpperCase() }}</i>
                  <span class="who-name">
                    <b>{{ user.username }}</b>
                    <span v-if="user.isSuper" class="pill">{{ t("admin.superBadge") }}</span>
                  </span>
                </span>
              </td>
              <td class="muted" :data-label="t('admin.role')">{{ roleLabel(user.role) }}</td>
              <td :data-label="t('admin.status')">
                <span class="pill" :class="user.status === 'active' ? 'pill-ok' : 'pill-neutral'">
                  {{ user.status === "active" ? t("admin.statusActive") : t("admin.statusBlocked") }}
                </span>
              </td>
              <td :data-label="t('admin.usage')">
                <div class="quota-cell">
                  <div class="quota-bar"><i :style="{ width: `${quotaPercent(user)}%` }" /></div>
                  <span class="muted small">{{ formatSize(user.usageBytes ?? 0) }} / {{ quotaText(user) }}</span>
                </div>
              </td>
              <td class="col-time hide-sm muted" :data-label="t('admin.createdAt')">{{ user.createdAt.slice(0, 10) }}</td>
              <td class="col-actions">
                <div class="row-actions">
                  <button
                    type="button"
                    :disabled="user.isSuper"
                    :title="user.isSuper ? t('admin.editSuperHint') : ''"
                    @click="startEdit(user)"
                  >
                    {{ t("admin.edit") }}
                  </button>
                  <button
                    type="button"
                    :disabled="(user.isSuper && user.id !== session.user?.id) || resetting === user.id"
                    :title="user.isSuper && user.id !== session.user?.id ? t('admin.resetSuperHint') : ''"
                    @click="resetPassword(user)"
                  >
                    {{ resetting === user.id ? t("admin.resetting") : t("admin.resetPassword") }}
                  </button>
                  <button
                    class="danger-text"
                    type="button"
                    :disabled="!deletable(user) || deleting === user.id"
                    :title="cannotDeleteHint(user)"
                    @click="removeUser(user)"
                  >
                    {{ deleting === user.id ? t("admin.deleting") : t("admin.delete") }}
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="filteredUsers.length === 0" class="empty-row">
              <td colspan="6">
                <EmptyState :title="t('admin.usersEmpty')" :hint="t('admin.usersEmptyHint')" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pager v-if="total > 0" class="card-foot" :total="total" :page="page" :page-size="pageSize" @change="goPage" />
    </div>

    <div class="notice-banner">
      <span class="notice-dot">i</span>
      <span class="grow">{{ t("admin.usersBanner") }}</span>
    </div>

    <div class="admin-settings-grid">
      <div class="card form-card">
        <h2>{{ t("admin.quotaCardTitle") }}</h2>
        <p class="field-hint">{{ t("admin.quotaCardHint") }}</p>
        <div class="quota-fields">
          <label class="field compact">
            <span class="field-label">{{ t("admin.uploadLimit") }}</span>
            <span class="input-suffix">
              <input v-model="quotaUploadGb" class="input" type="number" min="0.1" step="0.5" />
              <em>GiB</em>
            </span>
          </label>
          <label class="field compact">
            <span class="field-label">{{ t("admin.userQuota") }}</span>
            <span class="input-suffix">
              <input v-model="quotaUserGb" class="input" type="number" min="0.1" step="0.5" />
              <em>GiB</em>
            </span>
          </label>
        </div>
        <div class="form-actions">
          <button class="btn btn-primary" type="button" :disabled="savingQuota" @click="saveQuota">
            {{ savingQuota ? t("admin.saving") : t("common.save") }}
          </button>
        </div>
      </div>

      <div class="card form-card">
        <h2>{{ t("admin.securityCardTitle") }}</h2>
        <p class="field-hint">{{ t("admin.securityCardHint") }}</p>
        <label class="switch-row">
          <input
            type="checkbox"
            :checked="security.allowRegistration"
            :disabled="savingSecurity"
            @change="toggleSecurity('allowRegistration')"
          />
          <span>
            <b>{{ t("admin.registrationToggle") }}</b>
            <small>{{ t("admin.registrationToggleHint") }}</small>
          </span>
        </label>
        <label class="switch-row">
          <input
            type="checkbox"
            :checked="security.allowSelfDeletion"
            :disabled="savingSecurity"
            @change="toggleSecurity('allowSelfDeletion')"
          />
          <span>
            <b>{{ t("admin.deletionToggle") }}</b>
            <small>{{ t("admin.deletionToggleHint") }}</small>
          </span>
        </label>
      </div>
    </div>

    <div v-if="editing" class="dialog-mask" @click.self="cancelEdit">
      <div class="dialog user-edit-dialog">
        <h2>{{ t("admin.editTitle", { name: editing.username }) }}</h2>
        <form class="grid-form" @submit.prevent="saveEdit">
          <label class="field">
            <span class="field-label">{{ t("admin.role") }}</span>
            <select v-model="editRole" class="input">
              <option v-for="item in ROLES_FOR_CREATE" :key="item" :value="item">{{ roleLabel(item) }}</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">{{ t("admin.status") }}</span>
            <select v-model="editStatus" class="input">
              <option value="active">{{ t("admin.statusActive") }}</option>
              <option value="disabled">{{ t("admin.statusBlocked") }}</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">{{ t("admin.quotaGb") }}</span>
            <input v-model="editQuotaGb" class="input" type="number" min="0" step="0.5" :placeholder="t('admin.quotaPlaceholder')" />
            <span class="field-hint">{{ t("admin.quotaHint") }}</span>
          </label>
          <div class="form-actions">
            <button class="btn btn-ghost" type="button" @click="cancelEdit">{{ t("common.cancel") }}</button>
            <button class="btn btn-primary" type="submit" :disabled="saving">
              {{ saving ? t("admin.saving") : t("common.save") }}
            </button>
          </div>
        </form>
      </div>
    </div>

    <div ref="createCard" class="card form-card">
      <h2>{{ t("admin.newUser") }}</h2>
      <form class="grid-form" @submit.prevent="create">
        <label class="field">
          <span class="field-label">{{ t("admin.username") }}</span>
          <input v-model="username" class="input" required />
        </label>
        <label class="field">
          <span class="field-label">{{ t("admin.initialPassword") }}</span>
          <input v-model="password" class="input" type="password" autocomplete="new-password" required />
        </label>
        <label class="field">
          <span class="field-label">{{ t("admin.role") }}</span>
          <select v-model="role" class="input">
            <option v-for="item in ROLES_FOR_CREATE" :key="item" :value="item">{{ roleLabel(item) }}</option>
          </select>
        </label>
        <div class="form-check-actions">
          <label class="check-field">
            <input v-model="mustChange" type="checkbox" />
            <span>{{ t("admin.mustChange") }}</span>
          </label>
          <button class="btn btn-primary" type="submit" :disabled="busy">
            {{ busy ? t("admin.creating") : t("admin.createUser") }}
          </button>
        </div>
      </form>
    </div>

    <div v-if="resetTarget" class="dialog-mask" @click.self="resetTarget = null">
      <div class="dialog user-edit-dialog">
        <h2>{{ t("admin.passwordTitle", { name: resetTarget.username }) }}</h2>
        <p class="dialog-msg">{{ t("admin.passwordMessage") }}</p>
        <label class="field">
          <span class="field-label">{{ t("admin.newPassword") }}</span>
          <input
            v-model="resetPasswordInput"
            class="input"
            type="password"
            autocomplete="new-password"
            :placeholder="t('admin.passwordPlaceholder')"
            @keydown.enter.prevent="saveReset"
          />
        </label>
        <p v-if="resetError" class="alert">{{ resetError }}</p>
        <div class="dialog-actions">
          <button class="btn btn-ghost" type="button" @click="resetTarget = null">{{ t("common.cancel") }}</button>
          <button class="btn btn-primary" type="button" :disabled="resetBusy || resetPasswordInput.length < 8" @click="saveReset">
            {{ resetBusy ? t("admin.saving") : t("admin.resetAction") }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.security-alerts {
  margin: 0 0 16px;
  padding: 14px 16px;
  border: 1px solid color-mix(in srgb, var(--warn) 40%, var(--line));
  border-radius: 12px;
  background: color-mix(in srgb, var(--warn) 7%, var(--surface));
}
.security-alerts-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.security-alerts-head span {
  color: var(--muted);
  font-size: 12px;
}
.security-alerts ul {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: grid;
  gap: 6px;
}
.security-alerts li {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
}
.security-alert-label {
  font-weight: 600;
}
.security-alert-target {
  color: var(--text);
}
.security-alert-ip,
.security-alerts time {
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: 11px;
}
</style>
