<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, apiPost } from "../api";
import qrcode from "../lib/qrcode.mjs";

const props = defineProps<{ path: string; name: string; isDir: boolean }>();
const emit = defineEmits<{ (event: "close"): void; (event: "created", url: string): void }>();

const { t } = useI18n();

function shareDefaults(): { expiresDays: string; allowDownload: boolean } {
  try {
    const raw = localStorage.getItem("carp2.shareDefaults");
    if (raw) {
      const parsed = JSON.parse(raw) as { expiresDays?: string; allowDownload?: boolean };
      return { expiresDays: parsed.expiresDays ?? "7", allowDownload: parsed.allowDownload ?? true };
    }
  } catch {
    // 本地默认值损坏时使用内置默认
  }
  return { expiresDays: "7", allowDownload: true };
}

const defaults = shareDefaults();
const form = reactive({
  expiresDays: defaults.expiresDays,
  code: "",
  allowDownload: defaults.allowDownload,
  maxDownloads: "",
});

const busy = ref(false);
const error = ref("");
const link = ref<string | null>(null);
const copied = ref(false);
const created = ref<{ days: number; hasCode: boolean; allowDownload: boolean; max: number | null } | null>(null);

const qrSvg = computed(() => {
  if (!link.value) return "";
  try {
    const qr = qrcode(0, "M");
    qr.addData(link.value);
    qr.make();
    return qr.createSvgTag({ cellSize: 3, margin: 0, scalable: true });
  } catch {
    return "";
  }
});

async function submit(): Promise<void> {
  error.value = "";
  copied.value = false;
  const maxDownloads = form.maxDownloads.trim();
  if (maxDownloads && !/^\d+$/.test(maxDownloads)) {
    error.value = t("share.maxDownloadsInvalid");
    return;
  }
  busy.value = true;
  try {
    const data = await apiPost<{ share: { id: string; url: string } }>("/api/shares", {
      path: props.path,
      isDir: props.isDir,
      expiresDays: Number(form.expiresDays),
      code: form.code.trim() || undefined,
      allowDownload: form.allowDownload,
      maxDownloads: maxDownloads ? Number(maxDownloads) : undefined,
    });
    link.value = `${window.location.origin}${data.share.url}`;
    created.value = {
      days: Number(form.expiresDays),
      hasCode: Boolean(form.code.trim()),
      allowDownload: form.allowDownload,
      max: maxDownloads ? Number(maxDownloads) : null,
    };
    emit("created", link.value);
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t("share.createFailed");
  } finally {
    busy.value = false;
  }
}

async function copyLink(): Promise<void> {
  if (!link.value) return;
  try {
    await navigator.clipboard.writeText(link.value);
    copied.value = true;
  } catch {
    copied.value = false;
  }
}
</script>

<template>
  <div class="dialog-mask" @click.self="emit('close')">
    <div class="dialog share-dialog">
      <h3>{{ t("share.dialogTitle", { name }) }}</h3>

      <template v-if="link === null">
        <div class="field">
          <span class="field-label">{{ t("share.expiresLabel") }}</span>
          <select v-model="form.expiresDays" class="input">
            <option value="1">{{ t("share.oneDay") }}</option>
            <option value="7">{{ t("share.sevenDays") }}</option>
            <option value="30">{{ t("share.thirtyDays") }}</option>
            <option value="0">{{ t("share.neverExpires") }}</option>
          </select>
        </div>
        <div class="field">
          <span class="field-label">{{ t("share.codeOptional") }}</span>
          <input
            v-model="form.code"
            class="input"
            maxlength="32"
            :placeholder="t('share.codeHintPlaceholder')"
            autocomplete="off"
          />
          <span class="field-hint">{{ t("share.codeHint") }}</span>
        </div>
        <div class="field">
          <span class="field-label">{{ t("share.maxDownloadsLabel") }}</span>
          <input
            v-model="form.maxDownloads"
            class="input"
            inputmode="numeric"
            :placeholder="t('share.maxDownloadsPlaceholder')"
          />
        </div>
        <label class="check-row">
          <input v-model="form.allowDownload" type="checkbox" />
          <span>{{ t("share.allowDownload") }}</span>
        </label>

        <p v-if="error" class="alert">{{ error }}</p>

        <div class="dialog-actions">
          <button class="btn btn-ghost" type="button" @click="emit('close')">{{ t("dialog.cancel") }}</button>
          <button class="btn btn-primary" type="button" :disabled="busy" @click="submit">
            {{ busy ? t("share.creating") : t("share.createLink") }}
          </button>
        </div>
      </template>

      <template v-else>
        <p class="muted">{{ t("share.resultHint") }}</p>
        <div class="share-result">
          <div class="share-result-main">
            <div class="share-link-box">
              <input class="input" :value="link" readonly @focus="($event.target as HTMLInputElement).select()" />
            </div>
            <dl v-if="created" class="share-meta">
              <div><dt>{{ t("share.expiresAt") }}</dt><dd>{{ created.days ? `${created.days} ${t("share.daysUnit")}` : t("share.neverExpires") }}</dd></div>
              <div><dt>{{ t("share.code") }}</dt><dd>{{ created.hasCode ? t("share.resultCodeSet") : t("share.resultCodeNone") }}</dd></div>
              <div><dt>{{ t("share.downloadLimit") }}</dt><dd>{{ created.max === null ? t("share.unlimited") : `${created.max} ${t("share.timesUnit")}` }}</dd></div>
              <div><dt>{{ t("share.permission") }}</dt><dd>{{ created.allowDownload ? t("share.resultAllow") : t("share.resultDeny") }}</dd></div>
            </dl>
          </div>
          <div v-if="qrSvg" class="share-qr" v-html="qrSvg" />
        </div>
        <div class="dialog-actions">
          <a v-if="link" class="btn btn-ghost" :href="link" target="_blank" rel="noopener">{{ t("share.openPage") }}</a>
          <button class="btn btn-ghost" type="button" @click="emit('close')">{{ t("share.done") }}</button>
          <button class="btn btn-primary" type="button" @click="copyLink">
            {{ copied ? t("share.copied") : t("share.copyLink") }}
          </button>
        </div>
      </template>
    </div>
  </div>
</template>
