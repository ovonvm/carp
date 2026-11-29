<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { UserPublicView } from "@carp2/shared";
import { apiDelete, apiGet, apiPatch, apiPost, apiUpload } from "../api";
import { useSession } from "../stores/session";

const { t } = useI18n();
const session = useSession();
const profile = ref<UserPublicView | null>(null);
const features = ref({ allowRegistration: false, allowSelfDeletion: false });
const usage = ref<{ usedBytes: number; files: number; quotaBytes: number; percent: number } | null>(null);
const usagePercent = computed(() => Math.min(100, usage.value?.percent ?? 0));
const displayName = computed(() => profile.value?.nickname || session.user?.nickname || session.user?.username || "");
const avatarUrl = computed(() => profile.value?.avatarUrl || session.user?.avatarUrl || "");
const profileInitial = computed(() => displayName.value.slice(0, 1).toUpperCase() || "?");
const nicknameDraft = ref("");
const profileBusy = ref(false);
const avatarBusy = ref(false);
const profileMessage = ref("");
const profileError = ref("");
const avatarInput = ref<HTMLInputElement | null>(null);
function formatSize(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

async function loadProfile(): Promise<void> {
  try {
    const me = await apiGet<{ user: UserPublicView }>("/api/auth/me");
    profile.value = me.user;
    nicknameDraft.value = me.user.nickname ?? "";
  } catch {
    // 启动数据已够用，忽略即可
  }
}

async function applyUser(user: UserPublicView): Promise<void> {
  profile.value = user;
  nicknameDraft.value = user.nickname ?? "";
  await session.refresh();
}

async function saveNickname(): Promise<void> {
  if (profileBusy.value) return;
  profileBusy.value = true;
  profileError.value = "";
  profileMessage.value = "";
  try {
    const result = await apiPatch<{ user: UserPublicView }>("/api/me/profile", {
      nickname: nicknameDraft.value.trim(),
    });
    await applyUser(result.user);
    profileMessage.value = t("account.profileSaved");
  } catch (err) {
    profileError.value = err instanceof Error ? err.message : t("account.profileSaveFailed");
  } finally {
    profileBusy.value = false;
  }
}

function chooseAvatar(): void {
  avatarInput.value?.click();
}

async function uploadAvatar(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || avatarBusy.value) return;
  profileError.value = "";
  profileMessage.value = "";
  if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) {
    profileError.value = t("account.avatarInvalid");
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    profileError.value = t("account.avatarTooLarge");
    return;
  }
  avatarBusy.value = true;
  try {
    const result = await apiUpload<{ user: UserPublicView }>("/api/me/avatar", file);
    await applyUser(result.user);
    profileMessage.value = t("account.avatarSaved");
  } catch (err) {
    profileError.value = err instanceof Error ? err.message : t("account.avatarFailed");
  } finally {
    avatarBusy.value = false;
  }
}

async function removeAvatar(): Promise<void> {
  if (avatarBusy.value) return;
  avatarBusy.value = true;
  profileError.value = "";
  profileMessage.value = "";
  try {
    const result = await apiDelete<{ user: UserPublicView }>("/api/me/avatar");
    await applyUser(result.user);
    profileMessage.value = t("account.avatarRemoved");
  } catch (err) {
    profileError.value = err instanceof Error ? err.message : t("account.avatarFailed");
  } finally {
    avatarBusy.value = false;
  }
}

onMounted(async () => {
  await loadProfile();
  try {
    features.value = await apiGet<{ allowRegistration: boolean; allowSelfDeletion: boolean }>("/api/auth/features");
  } catch {
    // 读取失败时按未开启处理
  }
  try {
    usage.value = await apiGet<{ usedBytes: number; files: number; quotaBytes: number; percent: number }>("/api/me/usage");
  } catch {
    // 用量读不到时保持隐藏
  }
  await Promise.all([loadTotp(), loadSessions()]);
});

interface SessionInfo {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

const sessions = ref<SessionInfo[]>([]);
const sessionsBusy = ref(false);
const totpEnabled = ref(false);
const totpSetupInfo = ref<{ secret: string; otpauthUrl: string } | null>(null);
const totpCode = ref("");
const totpPassword = ref("");
const totpRecovery = ref<string[]>([]);
const totpError = ref("");
const totpBusy = ref(false);

async function loadSessions(): Promise<void> {
  try {
    const result = await apiGet<{ sessions: SessionInfo[] }>("/api/auth/sessions");
    sessions.value = result.sessions;
  } catch {
    // 读取失败时保持空列表
  }
}

async function loadTotp(): Promise<void> {
  try {
    const result = await apiGet<{ enabled: boolean }>("/api/auth/totp");
    totpEnabled.value = result.enabled;
  } catch {
    // 保持默认关闭
  }
}

async function startTotp(): Promise<void> {
  if (totpBusy.value) return;
  totpError.value = "";
  totpBusy.value = true;
  try {
    const result = await apiPost<{ secret: string; otpauthUrl: string }>("/api/auth/totp/setup");
    totpSetupInfo.value = result;
    totpRecovery.value = [];
  } catch (err) {
    totpError.value = err instanceof Error ? err.message : t("account.totpStartFailed");
  } finally {
    totpBusy.value = false;
  }
}

async function enableTotp(): Promise<void> {
  if (totpBusy.value || !totpCode.value.trim()) return;
  totpError.value = "";
  totpBusy.value = true;
  try {
    const result = await apiPost<{ enabled: boolean; recoveryCodes: string[] }>("/api/auth/totp/enable", {
      code: totpCode.value.trim(),
    });
    totpEnabled.value = result.enabled;
    totpRecovery.value = result.recoveryCodes;
    totpSetupInfo.value = null;
    totpCode.value = "";
  } catch (err) {
    totpError.value = err instanceof Error ? err.message : t("account.totpEnableFailed");
  } finally {
    totpBusy.value = false;
  }
}

async function disableTotp(): Promise<void> {
  if (totpBusy.value || !totpPassword.value || !totpCode.value.trim()) return;
  totpError.value = "";
  totpBusy.value = true;
  try {
    await apiPost("/api/auth/totp/disable", {
      password: totpPassword.value,
      code: totpCode.value.trim(),
    });
    totpEnabled.value = false;
    totpSetupInfo.value = null;
    totpRecovery.value = [];
    totpCode.value = "";
    totpPassword.value = "";
  } catch (err) {
    totpError.value = err instanceof Error ? err.message : t("account.totpDisableFailed");
  } finally {
    totpBusy.value = false;
  }
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

async function revokeSession(id: string): Promise<void> {
  if (sessionsBusy.value) return;
  sessionsBusy.value = true;
  try {
    await apiDelete(`/api/auth/sessions/${id}`);
    await loadSessions();
  } catch {
    // 失败时保留列表，交由用户重试
  } finally {
    sessionsBusy.value = false;
  }
}

async function revokeOtherSessions(): Promise<void> {
  if (sessionsBusy.value) return;
  sessionsBusy.value = true;
  try {
    await apiPost("/api/auth/sessions/revoke-others");
    await loadSessions();
  } catch {
    // 失败时保留列表
  } finally {
    sessionsBusy.value = false;
  }
}

const password = ref("");
const confirmUsername = ref("");
const error = ref("");
const busy = ref(false);

const currentForChange = ref("");
const newPassword = ref("");
const confirmNew = ref("");
const changeError = ref("");
const changeOk = ref("");
const changeBusy = ref(false);
const mustChange = computed(() => session.user?.mustChangePassword === true);
const changeCanSubmit = computed(
  () =>
    currentForChange.value.length > 0 &&
    newPassword.value.length >= 8 &&
    newPassword.value === confirmNew.value,
);

const targetUsername = ref("");
const superPassword = ref("");
const transferError = ref("");
const transferOk = ref("");
const transferBusy = ref(false);
const transferCanSubmit = computed(
  () => targetUsername.value.trim().length > 0 && superPassword.value.length > 0,
);

async function changePassword(): Promise<void> {
  if (!changeCanSubmit.value || changeBusy.value) return;
  changeError.value = "";
  changeOk.value = "";
  changeBusy.value = true;
  try {
    await apiPost("/api/auth/password", {
      currentPassword: currentForChange.value,
      newPassword: newPassword.value,
    });
    changeOk.value = t("account.passwordChanged");
    // 服务端已清会话，回到登录页重新登录。
    window.setTimeout(() => window.location.assign("/login"), 800);
  } catch (err) {
    changeError.value = err instanceof Error ? err.message : t("account.passwordFailed");
  } finally {
    changeBusy.value = false;
  }
}

async function transferSuperAccount(): Promise<void> {
  if (!transferCanSubmit.value || transferBusy.value) return;
  transferError.value = "";
  transferOk.value = "";
  transferBusy.value = true;
  try {
    const result = await apiPost<{ from: string; to: string }>("/api/admin/transfer-super", {
      username: targetUsername.value.trim(),
      password: superPassword.value,
    });
    transferOk.value = t("account.transferDone", { to: result.to });
    window.setTimeout(() => window.location.reload(), 1000);
  } catch (err) {
    transferError.value = err instanceof Error ? err.message : t("account.transferFailed");
  } finally {
    transferBusy.value = false;
  }
}

const roleLabel = computed(() => (session.user ? t(`common.role.${session.user.role}`) : ""));
const canSubmit = computed(
  () => password.value.length > 0 && confirmUsername.value.trim() === (session.user?.username ?? ""),
);

const deleting = ref(false);
const deleteRequestedAt = computed(() => profile.value?.deletionRequestedAt ?? null);
const deletionDaysLeft = computed(() => {
  if (!deleteRequestedAt.value) return 0;
  const due = Date.parse(deleteRequestedAt.value) + 3 * 24 * 60 * 60 * 1000;
  return Math.max(0, Math.ceil((due - Date.now()) / (24 * 60 * 60 * 1000)));
});

async function requestDeletion(): Promise<void> {
  if (busy.value || !canSubmit.value) return;
  error.value = "";
  busy.value = true;
  try {
    await apiPost("/api/account/delete-request", {
      password: password.value,
      confirmUsername: confirmUsername.value.trim(),
    });
    password.value = "";
    confirmUsername.value = "";
    await loadProfile();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("account.deleteRequestFailed");
  } finally {
    busy.value = false;
  }
}

async function cancelDeletion(): Promise<void> {
  if (deleting.value) return;
  deleting.value = true;
  error.value = "";
  try {
    await apiPost("/api/account/delete-cancel");
    await loadProfile();
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("account.deleteCancelFailed");
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <section class="page account-page">
    <header class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">{{ t("account.title") }}</p>
        <h1>{{ t("account.title") }}</h1>
        <p class="page-sub">{{ t("account.subtitle") }}</p>
      </div>
    </header>

    <p v-if="mustChange" class="pending-box">{{ t("account.mustChangeHint") }}</p>

    <section class="panel profile-panel">
      <button class="profile-avatar" type="button" :aria-label="t('account.avatarUpload')" @click="chooseAvatar">
        <img v-if="avatarUrl" :src="avatarUrl" alt="" />
        <span v-else>{{ profileInitial }}</span>
      </button>
      <div class="profile-body">
        <h2 class="panel-title">{{ t("account.profile") }}</h2>
        <p class="muted small">{{ t("account.profileHint") }}</p>
        <form class="profile-form" @submit.prevent="saveNickname">
          <label class="field">
            <span class="field-label">{{ t("account.nickname") }}</span>
            <input
              v-model="nicknameDraft"
              class="input"
              maxlength="32"
              :placeholder="session.user?.username"
              autocomplete="nickname"
            />
          </label>
          <div class="profile-actions">
            <button class="btn btn-primary" type="submit" :disabled="profileBusy">
              {{ profileBusy ? t("account.profileSaving") : t("account.profileSave") }}
            </button>
            <button class="btn btn-ghost" type="button" :disabled="avatarBusy" @click="chooseAvatar">
              {{ avatarBusy ? t("account.avatarUploading") : t("account.avatarUpload") }}
            </button>
            <button v-if="avatarUrl" class="btn btn-ghost" type="button" :disabled="avatarBusy" @click="removeAvatar">
              {{ t("account.avatarRemove") }}
            </button>
          </div>
        </form>
        <input
          ref="avatarInput"
          class="profile-file"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          @change="uploadAvatar"
        />
        <p class="muted small">{{ t("account.avatarHint") }}</p>
        <p v-if="profileError" class="alert" role="alert">{{ profileError }}</p>
        <p v-if="profileMessage" class="form-ok">{{ profileMessage }}</p>
      </div>
    </section>

    <div class="account-grid">
      <div class="panel account-card">
        <h2 class="panel-title">{{ t("account.basics") }}</h2>
        <dl class="kv">
          <dt>{{ t("account.username") }}</dt>
          <dd>{{ session.user?.username }}</dd>
          <template v-if="profile?.email">
            <dt>{{ t("auth.email") }}</dt>
            <dd>{{ profile.email }}</dd>
          </template>
          <template v-if="profile?.phone">
            <dt>{{ t("auth.phone") }}</dt>
            <dd>{{ profile.phone }}</dd>
          </template>
          <dt>{{ t("account.role") }}</dt>
          <dd>{{ roleLabel }}</dd>
          <dt>{{ t("account.fileDir") }}</dt>
          <dd>file/{{ profile?.rootPath ?? session.user?.username }}/</dd>
          <dt>{{ t("account.createdAt") }}</dt>
          <dd>{{ profile?.createdAt?.slice(0, 10) ?? "—" }}</dd>
        </dl>
        <div v-if="usage" class="account-usage">
          <div class="usage-row">
            <span>{{ t("common.usage") }}</span>
            <b>{{ formatSize(usage.usedBytes) }} / {{ formatSize(usage.quotaBytes) }}</b>
          </div>
          <div class="usage-meter"><span :style="{ width: `${usagePercent}%` }" :class="{ danger: usagePercent >= 90 }" /></div>
          <p class="usage-meta">
            <span>{{ t("common.usageFiles", { files: usage.files, percent: usagePercent.toFixed(0) }) }}</span>
          </p>
        </div>
      </div>

      <div class="panel account-card">
        <h2 class="panel-title">{{ t("account.security") }}</h2>
        <form class="form compact-form" @submit.prevent="changePassword">
          <label class="field">
            <span class="field-label">{{ t("account.currentPassword") }}</span>
            <input v-model="currentForChange" class="input" type="password" autocomplete="current-password" required />
          </label>
          <label class="field">
            <span class="field-label">{{ t("account.newPassword") }}</span>
            <input v-model="newPassword" class="input" type="password" autocomplete="new-password" required />
          </label>
          <label class="field">
            <span class="field-label">{{ t("account.confirmNewPassword") }}</span>
            <input v-model="confirmNew" class="input" type="password" autocomplete="new-password" required />
          </label>
          <p class="muted small">{{ t("account.passwordRule") }}</p>
          <p v-if="changeError" class="alert" role="alert">{{ changeError }}</p>
          <p v-if="changeOk" class="form-ok">{{ changeOk }}</p>
          <button class="btn" type="submit" :disabled="!changeCanSubmit || changeBusy">
            {{ changeBusy ? t("account.passwordBusy") : t("account.passwordSubmit") }}
          </button>
        </form>

        <div class="totp-box">
          <div class="totp-head">
            <b>{{ t("account.totpTitle") }}</b>
            <span class="totp-state" :class="{ on: totpEnabled }">
              {{ totpEnabled ? t("account.totpOn") : t("account.totpOff") }}
            </span>
          </div>
          <p class="hint">{{ t("account.totpHint") }}</p>

          <div v-if="totpRecovery.length" class="recovery-box">
            <p><strong>{{ t("account.totpRecoveryTitle") }}</strong></p>
            <p class="hint">{{ t("account.totpRecoveryHint") }}</p>
            <div class="recovery-codes">
              <code v-for="item in totpRecovery" :key="item">{{ item }}</code>
            </div>
            <button class="btn" type="button" @click="totpRecovery = []">
              {{ t("account.totpRecoverySaved") }}
            </button>
          </div>

          <template v-else-if="totpSetupInfo">
            <p class="hint">{{ t("account.totpScanHint") }}</p>
            <div class="totp-secret">{{ totpSetupInfo.secret }}</div>
            <a class="totp-link" :href="totpSetupInfo.otpauthUrl">{{ t("account.totpOpenLink") }}</a>
            <label class="field">
              <span class="field-label">{{ t("account.totpCode") }}</span>
              <input v-model="totpCode" class="input" inputmode="numeric" autocomplete="one-time-code" maxlength="10" />
            </label>
            <button class="btn" type="button" :disabled="totpBusy || !totpCode.trim()" @click="enableTotp">
              {{ totpBusy ? t("account.totpBusy") : t("account.totpEnable") }}
            </button>
          </template>

          <template v-else-if="totpEnabled">
            <label class="field">
              <span class="field-label">{{ t("account.currentPassword") }}</span>
              <input v-model="totpPassword" class="input" type="password" autocomplete="current-password" />
            </label>
            <label class="field">
              <span class="field-label">{{ t("account.totpCodeOrRecovery") }}</span>
              <input v-model="totpCode" class="input" autocomplete="one-time-code" maxlength="14" />
            </label>
            <button class="btn danger-soft" type="button" :disabled="totpBusy || !totpPassword || !totpCode.trim()" @click="disableTotp">
              {{ totpBusy ? t("account.totpBusy") : t("account.totpDisable") }}
            </button>
          </template>

          <template v-else>
            <button class="btn" type="button" :disabled="totpBusy" @click="startTotp">
              {{ totpBusy ? t("account.totpBusy") : t("account.totpStart") }}
            </button>
          </template>
          <p v-if="totpError" class="alert" role="alert">{{ totpError }}</p>
        </div>
      </div>

      <div class="panel account-card danger-zone" :class="{ 'span-2': !session.user?.isSuper }">
        <h2 class="panel-title">{{ t("account.cancelTitle") }}</h2>
        <p v-if="session.isSuper" class="alert">{{ t("account.superBlocked") }}</p>
        <template v-else-if="!features.allowSelfDeletion">
          <p class="hint">{{ t("account.deletionDisabled") }}</p>
        </template>
        <template v-else-if="deleteRequestedAt">
          <p class="pending-box">{{ t("account.deletionPending", { days: deletionDaysLeft }) }}</p>
          <p class="hint">{{ t("account.deletionCoolingHint") }}</p>
          <button class="btn" type="button" :disabled="deleting" @click="cancelDeletion">
            {{ deleting ? t("account.deletionCanceling") : t("account.deletionCancel") }}
          </button>
        </template>
        <template v-else>
          <i18n-t keypath="account.cancelHint" tag="p" class="hint">
            <template #root>
              <strong>file/{{ profile?.rootPath ?? session.user?.username }}/</strong>
            </template>
            <template #irreversible>
              <strong>{{ t("account.irreversible") }}</strong>
            </template>
          </i18n-t>
          <p class="hint">{{ t("account.deletionCoolingHint") }}</p>
          <form class="form compact-form" @submit.prevent="requestDeletion">
            <label class="field">
              <span class="field-label">{{ t("account.currentPassword") }}</span>
              <input
                v-model="password"
                class="input"
                type="password"
                autocomplete="current-password"
                name="current-password"
                required
              />
            </label>
            <label class="field">
              <span class="field-label">{{ t("account.confirmUsername") }}</span>
              <input
                v-model="confirmUsername"
                class="input"
                :placeholder="session.user?.username"
                autocomplete="off"
                name="confirm-username"
                required
              />
            </label>
            <p v-if="error" class="alert" role="alert">{{ error }}</p>
            <button class="btn danger" type="submit" :disabled="!canSubmit || busy">
              {{ busy ? t("account.deletionRequesting") : t("account.deletionRequest") }}
            </button>
          </form>
        </template>
      </div>

      <div v-if="session.isSuper" class="panel account-card">
        <h2 class="panel-title">{{ t("account.transferTitle") }}</h2>
        <p class="hint">{{ t("account.transferHint") }}</p>
        <form class="form compact-form" @submit.prevent="transferSuperAccount">
          <label class="field">
            <span class="field-label">{{ t("account.transferTarget") }}</span>
            <input v-model="targetUsername" class="input" autocomplete="off" required />
          </label>
          <label class="field">
            <span class="field-label">{{ t("account.currentPassword") }}</span>
            <input
              v-model="superPassword"
              class="input"
              type="password"
              autocomplete="current-password"
              required
            />
          </label>
          <p v-if="transferError" class="alert" role="alert">{{ transferError }}</p>
          <p v-if="transferOk" class="form-ok">{{ transferOk }}</p>
          <button class="btn" type="submit" :disabled="!transferCanSubmit || transferBusy">
            {{ transferBusy ? t("account.transferBusy") : t("account.transferSubmit") }}
          </button>
        </form>
      </div>

      <div class="panel account-card span-2">
        <div class="sessions-head">
          <h2 class="panel-title">{{ t("account.sessionsTitle") }}</h2>
          <button
            v-if="sessions.length > 1"
            class="btn ghost small"
            type="button"
            :disabled="sessionsBusy"
            @click="revokeOtherSessions"
          >
            {{ t("account.revokeOthers") }}
          </button>
        </div>
        <p class="hint">{{ t("account.sessionsHint") }}</p>
        <ul class="session-list">
          <li v-for="item in sessions" :key="item.id" class="session-item">
            <div>
              <b>{{ item.current ? t("account.sessionCurrent") : t("account.sessionDevice") }}</b>
              <span class="session-meta">{{ item.ip || "—" }} · {{ formatDateTime(item.lastSeenAt) }}</span>
              <p class="session-agent">{{ item.userAgent || t("account.sessionUnknownAgent") }}</p>
            </div>
            <button
              v-if="!item.current"
              class="btn ghost small"
              type="button"
              :disabled="sessionsBusy"
              @click="revokeSession(item.id)"
            >
              {{ t("account.revoke") }}
            </button>
          </li>
        </ul>
      </div>
    </div>

  </section>
</template>

<style scoped>
.totp-box {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.totp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.totp-state {
  font-size: 11px;
  letter-spacing: 0.08em;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--muted);
}
.totp-state.on {
  color: var(--ok);
  background: color-mix(in srgb, var(--ok) 12%, transparent);
}
.totp-secret {
  font-family: var(--font-mono);
  font-size: 15px;
  letter-spacing: 0.16em;
  padding: 12px 14px;
  border: 1px dashed var(--line-strong);
  border-radius: 10px;
  background: var(--surface-2);
  overflow-wrap: anywhere;
}
.totp-link {
  font-size: 12px;
  color: var(--accent);
  overflow-wrap: anywhere;
}
.recovery-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--warn) 45%, var(--line));
  background: color-mix(in srgb, var(--warn) 8%, transparent);
}
.recovery-codes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.recovery-codes code {
  font-family: var(--font-mono);
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--surface);
  text-align: center;
}
.sessions-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.session-list {
  list-style: none;
  margin: 14px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 12px 0;
  border-top: 1px solid var(--line);
}
.session-item:first-child {
  border-top: 0;
}
.session-meta {
  margin-left: 10px;
  color: var(--muted);
  font-size: 12px;
}
.session-agent {
  margin: 5px 0 0;
  color: var(--muted);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.danger-soft {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 40%, var(--line));
}
@media (max-width: 640px) {
  .recovery-codes {
    grid-template-columns: 1fr;
  }
  .session-item {
    align-items: flex-start;
  }
  .session-meta {
    display: block;
    margin: 4px 0 0;
  }
}
</style>
