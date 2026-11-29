<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { VERSION } from "@carp2/shared";
import CommandPalette from "./components/CommandPalette.vue";
import DialogHost from "./components/DialogHost.vue";
import FloatLayer from "./components/FloatLayer.vue";
import PluginDock from "./components/PluginDock.vue";
import SiteFooter from "./components/SiteFooter.vue";
import Icon from "./components/Icon.vue";
import { apiGet } from "./api";
import { readBrand } from "./brand";
import { readBoot } from "./boot";
import { setLocale } from "./i18n";
import { onModeChange, prefersDark } from "./prefs";
import { useFloats } from "./stores/floats";
import { useSession } from "./stores/session";

const session = useSession();
const floats = useFloats();
const router = useRouter();
const route = useRoute();
const { t, locale } = useI18n();

const brand = ref(readBrand());
const bootData = readBoot();
const dark = ref(false);
const accountOpen = ref(false);
const searchText = ref("");
const usage = ref<{ usedBytes: number; files: number; quotaBytes: number; percent: number } | null>(null);
const favCount = ref(0);
const trashCount = ref(0);
const folders = ref<Array<{ name: string; path: string }>>([]);
let media: MediaQueryList | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let offMode: (() => void) | null = null;

const roleLabel = computed(() => (session.user ? t(`common.role.${session.user.role}`) : ""));
const displayName = computed(() => session.user?.nickname?.trim() || session.user?.username || "");

async function loadFolders(): Promise<void> {
  if (!session.isLoggedIn) return;
  try {
    const result = await apiGet<{ entries: Array<{ name: string; path: string; kind: string }> }>("/api/fs/list?path=");
    folders.value = result.entries
      .filter((entry) => entry.kind === "dir")
      .slice(0, 8)
      .map((entry) => ({ name: entry.name, path: entry.path }));
  } catch {
    folders.value = [];
  }
}

watch(
  () => session.user?.id,
  () => void loadFolders(),
  { immediate: true },
);

function onFolderDrop(event: DragEvent, target: string): void {
  event.preventDefault();
  const raw = event.dataTransfer?.getData("text/plain") ?? "";
  const sources = raw ? raw.split("\n").filter(Boolean) : [];
  if (sources.length > 0) {
    window.dispatchEvent(new CustomEvent("carp2:move-to", { detail: { sources, target } }));
  }
}

function onFolderSideDragOver(event: DragEvent): void {
  event.preventDefault();
  const el = event.currentTarget as HTMLElement | null;
  el?.classList.add("drop-hover");
}

function onFolderSideDragLeave(event: DragEvent): void {
  const el = event.currentTarget as HTMLElement | null;
  el?.classList.remove("drop-hover");
}
const isPublic = computed(() => route.meta.public === true || !session.isLoggedIn);
const isFilesModule = computed(() => ["files", "favorites", "trash"].includes(String(route.name ?? "")));
const isAdminRoute = computed(() => route.path.startsWith("/admin") && session.isSuper);
const showSidebar = computed(
  () =>
    !isAdminRoute.value &&
    !["preview", "preview-session", "edit", "plugin-host", "share"].includes(String(route.name ?? "")),
);
const logoSrc = computed(() => (dark.value ? brand.value.logoDarkUrl : brand.value.logoLightUrl));
const logoFailed = ref(false);
watch(logoSrc, () => { logoFailed.value = false; });

const pluginModules = computed(() =>
  (bootData.plugins ?? []).flatMap((plugin) =>
    plugin.nav
      .filter((item) => item.placement === "topbar")
      .map((item) => ({
        to: `/plugin/${plugin.id}/${item.path}`,
        label: item.label,
        active: route.path === `/plugin/${plugin.id}/${item.path}`,
        pluginId: plugin.id,
        page: item.path,
      })),
  ),
);

function openPluginPage(pluginId: string, page: string, label: string): void {
  const sizes: Record<string, { width: number; height: number }> = {
    "qbt-download": { width: 1000, height: 700 },
    "http-download": { width: 940, height: 680 },
    "file-organizer": { width: 980, height: 680 },
  };
  const size = sizes[pluginId];
  floats.openPlugin({ pluginId, page, title: label, width: size?.width, height: size?.height });
}

function pluginSidebarIcon(id: string, label: string): string {
  const key = `${id} ${label}`.toLowerCase();
  if (key.includes("download") || label.includes("下载")) return "download";
  if (key.includes("p2p") || key.includes("qbt")) return "arrows-move";
  return "plug";
}

const sidebarPluginIds = new Set(bootData.pluginSidebarIds ?? []);
const pluginSidebar = computed(() =>
  (bootData.plugins ?? []).flatMap((plugin) =>
    sidebarPluginIds.has(plugin.id)
      ? plugin.nav
          .filter((item) => item.placement === "sidebar")
          .map((item) => ({
            to: `/plugin/${plugin.id}/${item.path}`,
            label: item.label,
            icon: pluginSidebarIcon(plugin.id, item.label),
            pluginId: plugin.id,
            page: item.path,
          }))
      : [],
  ),
);

const modules = computed(() => {
  const list = [
    {
      to: "/files",
      label: t("nav.filesModule"),
      active: isFilesModule.value || route.name === "recent",
      pluginId: undefined as string | undefined,
      page: undefined as string | undefined,
    },
    {
      to: "/shares",
      label: t("nav.shares"),
      active: route.name === "shares" || route.path.startsWith("/s/"),
      pluginId: undefined as string | undefined,
      page: undefined as string | undefined,
    },
    {
      to: "/tasks",
      label: t("nav.tasks"),
      active: route.name === "tasks",
      pluginId: undefined as string | undefined,
      page: undefined as string | undefined,
    },
  ];
  list.push(...pluginModules.value);
  return list;
});

const crumbs = computed<Array<{ label: string; to?: string }>>(() => {
  const name = String(route.name ?? "");
  const sections: Record<string, string> = {
    favorites: t("nav.favorites"),
    recent: t("nav.recent"),
    "admin-tasks": t("tasks.title"),
    shares: t("nav.shares"),
    trash: t("nav.trash"),
    settings: t("nav.settings"),
    account: t("nav.account"),
    tasks: t("nav.tasks"),
    users: t("nav.users"),
    brand: t("nav.brand"),
    plugins: t("nav.plugins"),
    audit: t("nav.audit"),
    quota: t("nav.quota"),
    preview: t("preview.title"),
    "preview-session": t("preview.sessionTitle"),
  };
  if (name === "files") {
    const items: Array<{ label: string; to?: string }> = [{ label: t("nav.files"), to: "/files" }];
    const raw = route.params.pathMatch;
    const relative = Array.isArray(raw) ? raw.join("/") : (raw ?? "");
    if (relative) items.push({ label: relative });
    return items;
  }
  if (name === "edit") {
    const path = String(route.query.path ?? "");
    const filename = path.split("/").filter(Boolean).pop() ?? t("edit.title");
    return [
      { label: t("nav.files"), to: "/files" },
      { label: t("edit.title") },
      { label: filename },
    ];
  }
  const label = sections[name];
  return label ? [{ label }] : [];
});

const usagePercent = computed(() => Math.min(100, usage.value?.percent ?? 0));

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[index]}`;
}

function syncDark(value: boolean): void {
  dark.value = value;
}

function onMediaChange(event: MediaQueryListEvent): void {
  syncDark(event.matches);
}

function toggleLocale(): void {
  setLocale(locale.value === "zh-CN" ? "en" : "zh-CN");
}

async function watchBrand(): Promise<void> {
  try {
    const latest = await apiGet<{ version: number }>("/api/brand/version");
    if (latest.version !== brand.value.version) window.location.reload();
  } catch {
    /* 网络抖动时忽略，下一轮再查 */
  }
}

async function loadUsage(): Promise<void> {
  if (!session.user) return;
  try {
    usage.value = await apiGet("/api/me/usage");
  } catch {
    usage.value = null;
  }
}

async function loadCounts(): Promise<void> {
  if (!session.user) return;
  try {
    const [fav, trash] = await Promise.all([
      apiGet<{ total: number }>("/api/favorites?pageSize=1"),
      apiGet<{ total: number }>("/api/trash?pageSize=1"),
    ]);
    favCount.value = fav.total;
    trashCount.value = trash.total;
  } catch {
    /* 计数失败不影响主流程 */
  }
}

function onSearch(): void {
  const value = searchText.value.trim();
  if (!value) return;
  void router.push({ name: "files", query: { search: value } });
}

function toggleAccount(event: MouseEvent): void {
  event.stopPropagation();
  accountOpen.value = !accountOpen.value;
}

function closeMenus(): void {
  accountOpen.value = false;
}

async function logout(): Promise<void> {
  accountOpen.value = false;
  floats.shutdown("logout");
  await session.logout();
  // 回到服务端直出的主题首页，避免旧 SPA 首页残影。
  window.location.href = "/";
}

watch(
  () => route.fullPath,
  () => {
    accountOpen.value = false;
    void loadUsage();
    void loadCounts();
  },
);

onMounted(() => {
  media = window.matchMedia("(prefers-color-scheme: dark)");
  syncDark(prefersDark());
  media.addEventListener("change", onMediaChange);
  offMode = onModeChange(() => syncDark(prefersDark()));
  timer = setInterval(() => void watchBrand(), 30_000);
  window.addEventListener("click", closeMenus);
  void loadUsage();
  void loadCounts();
});

onBeforeUnmount(() => {
  media?.removeEventListener("change", onMediaChange);
  window.removeEventListener("click", closeMenus);
  offMode?.();
  if (timer) clearInterval(timer);
});
</script>

<template>
  <div v-if="isPublic" class="shell shell-public">
    <router-view />
    <SiteFooter :brand="brand" />
  </div>

  <div v-else class="shell shell-b">
    <header class="topbar-b">
      <router-link class="brand" to="/files">
        <img v-if="logoSrc && !logoFailed" class="brand-logo brand-logo-img" :src="logoSrc" :alt="brand.siteName" @error="logoFailed = true" />
        <span v-else class="brand-logo">C</span>
        <span v-if="brand.siteName" class="brand-name">{{ brand.siteName }}</span>
      </router-link>

      <nav class="modules">
        <template v-for="item in modules" :key="item.to || item.label">
          <button
            v-if="item.pluginId && item.page"
            type="button"
            class="module-link"
            :class="{ active: item.active }"
            @click="openPluginPage(item.pluginId, item.page, item.label)"
          >
            {{ item.label }}
          </button>
          <router-link v-else :to="item.to" class="module-link" :class="{ active: item.active }">
            {{ item.label }}
          </router-link>
        </template>
      </nav>

      <div class="topbar-tools">
        <PluginDock />
        <div class="top-search">
          <Icon name="search" :size="16" />
          <input v-model="searchText" :placeholder="t('palette.placeholder')" @keydown.enter="onSearch" />
          <kbd class="top-search-kbd">Ctrl K</kbd>
        </div>
      </div>

      <button class="lang-link" type="button" @click="toggleLocale">
        <span :class="{ on: locale === 'zh-CN' }">{{ t("common.langZh") }}</span>
        <i>/</i>
        <span :class="{ on: locale === 'en' }">{{ t("common.langEn") }}</span>
      </button>

      <div v-if="session.user" class="account">
        <button class="account-btn" type="button" @click="toggleAccount">
          <span class="avatar">
            <img v-if="session.user.avatarUrl" :src="session.user.avatarUrl" alt="" />
            <template v-else>{{ displayName.slice(0, 1).toUpperCase() }}</template>
          </span>
          <span class="account-name">{{ displayName }}</span>
          <Icon name="chevron" :size="14" />
        </button>
        <div v-if="accountOpen" class="account-menu">
          <p class="account-role">{{ roleLabel }}</p>
          <router-link class="account-item" to="/account"><Icon name="account" :size="16" />{{ t("nav.account") }}</router-link>
          <router-link class="account-item" to="/settings"><Icon name="settings" :size="16" />{{ t("nav.settings") }}</router-link>
          <button class="account-item" type="button" @click="logout"><Icon name="logout" :size="16" />{{ t("nav.logout") }}</button>
          <template v-if="session.isSuper">
            <div class="account-sep"></div>
            <router-link class="account-item" to="/admin/users"><Icon name="list-check" :size="16" />{{ t("admin.title") }}</router-link>
          </template>
        </div>
      </div>
    </header>

    <div class="shell-body">
      <aside v-if="isAdminRoute" class="sidebar admin-side">
        <nav class="side-nav">
          <p class="side-title admin-side-title">{{ t("admin.title") }}</p>
          <router-link class="side-link" to="/admin/users"><Icon name="users" />{{ t("nav.users") }}</router-link>
          <router-link class="side-link" to="/admin/brand"><Icon name="palette" />{{ t("nav.brand") }}</router-link>
          <router-link class="side-link" to="/admin/plugins"><Icon name="plug" />{{ t("nav.plugins") }}</router-link>
          <router-link class="side-link" to="/admin/audit"><Icon name="list-check" />{{ t("nav.audit") }}</router-link>
        </nav>
        <div class="side-foot">
          <router-link class="side-link" to="/files"><Icon name="chevron-left" />{{ t("admin.backToFiles") }}</router-link>
        </div>
      </aside>

      <aside v-else-if="showSidebar" class="sidebar">
        <nav class="side-nav">
          <div class="side-group">
            <p class="side-title">{{ t("nav.quickAccess") }}</p>
            <router-link
              class="side-link clean"
              to="/files"
              @dragover="onFolderSideDragOver"
              @dragleave="onFolderSideDragLeave"
              @drop="onFolderDrop($event, '')"
            >
              <span class="side-label"><Icon name="folder" :size="16" /><span class="side-name">{{ t("nav.files") }}</span></span>
              <em v-if="usage" class="side-count">{{ usage.files }}</em>
            </router-link>
            <router-link class="side-link clean" to="/recent">
              <span class="side-label"><Icon name="clock" :size="16" /><span class="side-name">{{ t("nav.recent") }}</span></span>
            </router-link>
            <router-link class="side-link clean" to="/favorites">
              <span class="side-label"><Icon name="star" :size="16" /><span class="side-name">{{ t("nav.favorites") }}</span></span>
              <em v-if="favCount" class="side-count">{{ favCount }}</em>
            </router-link>
            <router-link class="side-link clean" to="/trash">
              <span class="side-label"><Icon name="trash" :size="16" /><span class="side-name">{{ t("nav.trash") }}</span></span>
              <em v-if="trashCount" class="side-count">{{ trashCount }}</em>
            </router-link>
          </div>
          <div v-if="folders.length" class="side-group">
            <p class="side-title">{{ t("nav.folders") }}</p>
            <div class="side-tree">
              <router-link
                v-for="folder in folders"
                :key="folder.path"
                class="side-link clean tree"
                :to="`/files/${folder.path}`"
                @dragover="onFolderSideDragOver"
                @dragleave="onFolderSideDragLeave"
                @drop="onFolderDrop($event, folder.path)"
              >
                <span class="side-label"><Icon name="folder" :size="16" /><span class="side-name">{{ folder.name }}</span></span>
              </router-link>
            </div>
          </div>
          <div v-if="pluginSidebar.length" class="side-group">
            <p class="side-title">{{ t("nav.plugins") }}</p>
            <button
              v-for="item in pluginSidebar"
              :key="item.to"
              type="button"
              class="side-link clean"
              @click="openPluginPage(item.pluginId, item.page, item.label)"
            >
              <span class="side-label"><Icon :name="item.icon" :size="16" /><span class="side-name">{{ item.label }}</span></span>
            </button>
            <router-link v-if="session.isSuper" class="side-link clean" to="/admin/plugins">
              <span class="side-label"><Icon name="settings" :size="16" /><span class="side-name">{{ t("nav.pluginManager") }}</span></span>
            </router-link>
          </div>
        </nav>

        <div class="side-foot">
          <div class="usage-card">
            <div class="usage-row">
              <span>{{ t("common.usage") }}</span>
              <b>{{ usage ? `${formatSize(usage.usedBytes)} / ${formatSize(usage.quotaBytes)}` : "—" }}</b>
            </div>
            <div class="usage-meter"><span :style="{ width: `${usagePercent}%` }" :class="{ danger: usagePercent >= 90 }"></span></div>
            <p v-if="usage" class="usage-meta">
              <span>{{ usage.percent.toFixed(0) }}%</span>
              <router-link class="usage-settings" to="/settings">{{ t("nav.settings") }}</router-link>
            </p>
          </div>
        </div>
      </aside>

      <div class="app-main">


        <main class="app-content">
          <router-view />
        </main>
      </div>
      <nav v-if="!isPublic" class="tabbar">
        <router-link class="tab" to="/files"><Icon name="files" /><span>{{ t("nav.files") }}</span></router-link>
        <router-link class="tab" to="/shares"><Icon name="share" /><span>{{ t("nav.shares") }}</span></router-link>
        <router-link class="tab" to="/favorites"><Icon name="star" /><span>{{ t("nav.favorites") }}</span></router-link>
        <router-link class="tab" to="/trash"><Icon name="trash" /><span>{{ t("nav.trash") }}</span></router-link>
        <router-link class="tab" to="/settings"><Icon name="settings" /><span>{{ t("nav.settings") }}</span></router-link>
      </nav>
    </div>

    <SiteFooter :brand="brand" />

    <FloatLayer />
    <CommandPalette />
      <DialogHost />
  </div>
</template>
