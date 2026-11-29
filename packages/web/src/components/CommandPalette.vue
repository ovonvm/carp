<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { apiGet } from "../api";
import { getStoredMode, setMode } from "../prefs";
import { useSession } from "../stores/session";
import Icon from "./Icon.vue";

interface Hit {
  path: string;
  name: string;
  kind: string;
}

interface Item {
  id: string;
  label: string;
  hint?: string;
  icon: string;
  run: () => void;
}

const router = useRouter();
const route = useRoute();
const session = useSession();
const { t } = useI18n();

async function runFilesAction(type: "upload" | "new-folder"): Promise<void> {
  if (route.name !== "files") {
    await router.push("/files");
    await new Promise((resolve) => setTimeout(resolve, 160));
  }
  window.dispatchEvent(new CustomEvent("carp2:action", { detail: { type } }));
}

const open = ref(false);
const query = ref("");
const active = ref(0);
const hits = ref<Hit[]>([]);
const input = ref<HTMLInputElement | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

const pages = computed<Item[]>(() => {
  const list: Item[] = [
    { id: "p-files", label: t("nav.files"), icon: "files", run: () => router.push("/files") },
    { id: "p-recent", label: t("palette.recent"), icon: "clock", run: () => router.push("/recent") },
    { id: "p-tasks", label: t("palette.tasksPage"), icon: "list-check", run: () => router.push("/tasks") },
    { id: "p-shares", label: t("nav.shares"), icon: "share", run: () => router.push("/shares") },
    { id: "p-favorites", label: t("nav.favorites"), icon: "star", run: () => router.push("/favorites") },
    { id: "p-trash", label: t("nav.trash"), icon: "trash", run: () => router.push("/trash") },
    { id: "p-settings", label: t("nav.settings"), icon: "settings", run: () => router.push("/settings") },
    { id: "p-account", label: t("nav.account"), icon: "user", run: () => router.push("/account") },
  ];
  if (session.isSuper) {
    list.push({ id: "p-admin", label: t("palette.admin"), icon: "users", run: () => router.push("/admin/users") });
    list.push({ id: "p-admin-tasks", label: t("palette.tasks"), icon: "list-check", run: () => router.push("/admin/tasks") });
  }
  if (session.can("upload")) {
    list.push({ id: "a-upload", label: t("files.menuUpload"), icon: "upload", run: () => void runFilesAction("upload") });
  }
  if (session.can("create")) {
    list.push({ id: "a-folder", label: t("files.menuNewFolder"), icon: "folder-plus", run: () => void runFilesAction("new-folder") });
  }
  list.push({
    id: "a-theme",
    label: getStoredMode() === "dark" ? t("palette.toLight") : t("palette.toDark"),
    icon: "palette",
    run: () => setMode(getStoredMode() === "dark" ? "light" : "dark"),
  });
  return list;
});

const groups = computed<{ title: string; items: Item[] }[]>(() => {
  const q = query.value.trim().toLowerCase();
  const matched = pages.value.filter((item) => !q || item.label.toLowerCase().includes(q));
  const actions = matched.filter((item) => item.id.startsWith("a-"));
  const pageItems = matched.filter((item) => item.id.startsWith("p-"));
  const fileItems: Item[] = hits.value.map((hit) => {
    const dir = hit.path.includes("/") ? hit.path.slice(0, hit.path.lastIndexOf("/")) : "";
    return {
      id: "f-" + hit.path,
      label: hit.name,
      hint: dir || "/",
      icon: hit.kind === "dir" ? "folder" : "file",
      run: () => router.push(dir ? `/files/${dir}` : "/files"),
    };
  });
  return [
    { title: t("palette.groupActions"), items: actions },
    { title: t("palette.groupPages"), items: pageItems },
    { title: t("palette.groupFiles"), items: fileItems },
  ].filter((group) => group.items.length > 0);
});

const items = computed<Item[]>(() => groups.value.flatMap((group) => group.items).slice(0, 12));

watch(query, (value) => {
  if (timer) clearTimeout(timer);
  const q = value.trim();
  if (q.length < 1) {
    hits.value = [];
    return;
  }
  timer = setTimeout(async () => {
    try {
      const result = await apiGet<{ hits: Hit[] }>(`/api/fs/search?q=${encodeURIComponent(q)}`);
      hits.value = result.hits.slice(0, 6);
    } catch {
      hits.value = [];
    }
  }, 160);
});

watch(items, () => {
  active.value = 0;
});

function show(): void {
  open.value = true;
  query.value = "";
  hits.value = [];
  requestAnimationFrame(() => input.value?.focus());
}

function hide(): void {
  open.value = false;
}

function choose(index: number): void {
  const item = items.value[index];
  if (!item) return;
  hide();
  item.run();
}

function onKey(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    open.value ? hide() : show();
    return;
  }
  if (!open.value) return;
  if (event.key === "Escape") hide();
  else if (event.key === "ArrowDown") {
    event.preventDefault();
    active.value = Math.min(active.value + 1, items.value.length - 1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    active.value = Math.max(active.value - 1, 0);
  } else if (event.key === "Enter") {
    event.preventDefault();
    choose(active.value);
  }
}

onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  if (timer) clearTimeout(timer);
});
</script>

<template>
  <Teleport to="body">
    <Transition name="palette">
      <div v-if="open" class="palette-mask" @click.self="hide">
        <div class="palette">
          <div class="palette-input">
            <Icon name="search" />
            <input
              ref="input"
              v-model="query"
              :placeholder="t('palette.placeholder')"
              @keydown.esc="hide"
            />
            <kbd>Esc</kbd>
          </div>
          <div class="palette-list">
            <p v-if="items.length === 0" class="palette-empty">{{ t("palette.empty") }}</p>
            <template v-for="group in groups" :key="group.title">
              <p class="palette-group">{{ group.title }}</p>
              <button
                v-for="item in group.items"
                :key="item.id"
                class="palette-item"
                :class="{ on: items.indexOf(item) === active }"
                type="button"
                @mouseenter="active = items.indexOf(item)"
                @click="choose(items.indexOf(item))"
              >
                <Icon :name="item.icon" />
                <span class="palette-label">{{ item.label }}</span>
                <span v-if="item.hint" class="palette-hint">{{ item.hint }}</span>
              </button>
            </template>
          </div>
          <div class="palette-foot">
            <span><kbd>↑</kbd><kbd>↓</kbd>{{ t("palette.footMove") }}</span>
            <span><kbd>Enter</kbd>{{ t("palette.footOpen") }}</span>
            <span><kbd>Esc</kbd>{{ t("palette.footClose") }}</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
