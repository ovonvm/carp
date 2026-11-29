<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { ApiError } from "../api";
import { confirmDialog } from "../lib/dialog";
import {
  closeEditSession,
  getEditSession,
  openEditSession,
  saveEditSession,
} from "../lib/files";

const route = useRoute();
const router = useRouter();
const { t } = useI18n();

const id = ref("");
const path = ref("");
const name = ref("");
const content = ref("");
const savedContent = ref("");
const etag = ref("");
const loading = ref(true);
const saving = ref(false);
const error = ref("");
const conflict = ref(false);
const copied = ref(false);

const dirty = computed(() => content.value !== savedContent.value);
const chars = computed(() => content.value.length);

function parentOf(value: string): string {
  const index = value.lastIndexOf("/");
  return index > 0 ? value.slice(0, index) : "";
}

function apply(session: { id: string; path: string; name: string; content: string; etag: string }): void {
  id.value = session.id;
  path.value = session.path;
  name.value = session.name;
  content.value = session.content;
  savedContent.value = session.content;
  etag.value = session.etag;
  conflict.value = false;
  error.value = "";
}

const draftKey = computed(() => (path.value ? `carp2.edit.draft.${path.value}` : ""));
let draftTimer: number | undefined;

interface Draft {
  content: string;
  etag: string;
  at: number;
}

function readDraft(): Draft | null {
  if (!draftKey.value) return null;
  try {
    const raw = localStorage.getItem(draftKey.value);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Draft>;
    if (typeof parsed.content !== "string" || typeof parsed.etag !== "string" || typeof parsed.at !== "number") {
      return null;
    }
    if (Date.now() - parsed.at > 7 * 24 * 60 * 60 * 1000) return null;
    return { content: parsed.content, etag: parsed.etag, at: parsed.at };
  } catch {
    return null;
  }
}

function writeDraft(): void {
  if (!draftKey.value) return;
  if (!dirty.value || !content.value) {
    localStorage.removeItem(draftKey.value);
    return;
  }
  try {
    localStorage.setItem(
      draftKey.value,
      JSON.stringify({ content: content.value, etag: etag.value, at: Date.now() } satisfies Draft),
    );
  } catch {
    // 本地草稿只是兜底，存储满/禁用时不能影响编辑。
  }
}

function scheduleDraft(): void {
  window.clearTimeout(draftTimer);
  draftTimer = window.setTimeout(writeDraft, 400);
}

async function restoreDraft(sessionContent: string, sessionEtag: string): Promise<void> {
  const draft = readDraft();
  if (!draft || draft.content === sessionContent) return;
  if (draft.etag !== sessionEtag) {
    // 服务端内容已变化：不自动覆盖，交给用户判断；草稿仍保留在本地。
    return;
  }
  const ok = await confirmDialog(
    t("edit.draftFoundTitle"),
    t("edit.draftFoundMessage"),
    t("edit.draftRestore"),
  );
  if (ok) content.value = draft.content;
}

async function open(): Promise<void> {
  const target = typeof route.query.path === "string" ? route.query.path : "";
  if (!target) {
    error.value = t("edit.emptyPath");
    loading.value = false;
    return;
  }
  try {
    const session = await openEditSession(target);
    apply(session);
    await restoreDraft(session.content, session.etag);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function reload(): Promise<void> {
  if (!id.value) return;
  if (dirty.value) {
    const ok = await confirmDialog(
      t("edit.reload"),
      t("edit.conflictHint"),
      t("edit.reload"),
      true,
    );
    if (!ok) return;
  }
  loading.value = true;
  try {
    apply(await getEditSession(id.value));
    if (draftKey.value) localStorage.removeItem(draftKey.value);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function save(): Promise<void> {
  if (!id.value || !dirty.value || saving.value) return;
  saving.value = true;
  error.value = "";
  conflict.value = false;
  try {
    const result = await saveEditSession(id.value, content.value, etag.value);
    etag.value = result.etag;
    savedContent.value = content.value;
    if (draftKey.value) localStorage.removeItem(draftKey.value);
  } catch (err) {
    if (err instanceof ApiError && err.code === "edit_conflict") {
      conflict.value = true;
    }
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    saving.value = false;
  }
}

async function copyContent(): Promise<void> {
  try {
    await navigator.clipboard.writeText(content.value);
    copied.value = true;
  } catch {
    copied.value = false;
  }
}

function back(): void {
  void router.push(parentOf(path.value) ? `/files/${parentOf(path.value)}` : "/files");
}

function onKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    void save();
  }
}

watch(content, () => {
  if (dirty.value) scheduleDraft();
  else if (draftKey.value) localStorage.removeItem(draftKey.value);
});

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  void open();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  window.clearTimeout(draftTimer);
  if (dirty.value) writeDraft();
  if (id.value) void closeEditSession(id.value).catch(() => undefined);
});
</script>

<template>
  <div class="page edit-page">
    <div class="page-head">
      <div>
        <h1>{{ name || t("edit.title") }}</h1>
        <p class="muted">{{ t("edit.hint") }}</p>
      </div>
      <div class="toolbar">
        <button class="btn" type="button" @click="back">{{ t("edit.back") }}</button>
        <button
          class="btn"
          type="button"
          :disabled="loading || !id || !dirty || saving"
          @click="reload"
        >
          {{ t("edit.reload") }}
        </button>
        <button
          class="btn btn-primary"
          type="button"
          :disabled="loading || !id || !dirty || saving"
          @click="save"
        >
          {{ saving ? t("edit.saving") : t("edit.save") }}
        </button>
      </div>
    </div>

    <p v-if="loading" class="muted">{{ t("edit.loading") }}</p>
    <p v-else-if="!id && error" class="alert">{{ error }}</p>

    <div v-else class="panel edit-panel">
      <div v-if="conflict" class="edit-conflict">
        <strong>{{ t("edit.conflictTitle") }}</strong>
        <p>{{ t("edit.conflictHint") }}</p>
        <div class="toolbar">
          <button class="btn" type="button" @click="copyContent">
            {{ copied ? t("edit.copied") : t("edit.copy") }}
          </button>
          <button class="btn" type="button" @click="reload">{{ t("edit.reload") }}</button>
        </div>
      </div>
      <p v-else-if="error" class="alert">{{ error }}</p>

      <textarea
        v-model="content"
        class="edit-textarea"
        :aria-label="name"
        spellcheck="false"
      ></textarea>

      <div class="edit-foot">
        <span class="muted">{{ t("edit.chars", { count: chars }) }}</span>
        <span :class="dirty ? 'edit-unsaved' : 'muted'">
          {{ dirty ? t("edit.unsaved") : t("edit.saved") }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.edit-panel {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 1rem;
}

.edit-textarea {
  width: 100%;
  min-height: min(62vh, 620px);
  resize: vertical;
  padding: 1rem;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  color: var(--text);
  font-family: var(--mono);
  font-size: 0.9rem;
  line-height: 1.65;
  tab-size: 2;
  user-select: text;
}

.edit-textarea:focus {
  outline: 2px solid var(--accent-weak);
  border-color: var(--accent);
}

.edit-foot {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  font-size: 0.85rem;
}

.edit-unsaved {
  color: var(--text);
  font-weight: 600;
}

.edit-conflict {
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  border-radius: 10px;
  padding: 0.85rem 1rem;
  background: color-mix(in srgb, var(--danger) 8%, transparent);
  color: var(--danger);
}

.edit-conflict p {
  margin: 0.4rem 0 0.7rem;
  color: var(--text);
}

@media (max-width: 760px) {
  .edit-textarea {
    min-height: 55vh;
    font-size: 0.85rem;
  }

  .edit-foot {
    flex-direction: column;
  }
}
</style>
