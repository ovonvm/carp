<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import type { FsEntry, FsListing } from "@carp2/shared";
import { ApiError, apiGet, apiPost } from "../api";
import { fileAction, openFile } from "../lib/files";
import ShareDialog from "../components/ShareDialog.vue";
import FolderPicker from "../components/FolderPicker.vue";
import EmptyState from "../components/EmptyState.vue";
import Pager from "../components/Pager.vue";
import Icon from "../components/Icon.vue";
import { choiceDialog, confirmDialog, promptDialog } from "../lib/dialog";
import { formatSize, formatTime, isTextName, renamedFor } from "../lib/format";
import { mediaKindOf } from "../lib/media";
import { fileKindOf } from "../lib/file-kind";
import { cancelUpload, completeUpload, getUpload, initUpload, uploadChunk } from "../lib/uploads";
import { pluginHttp, pluginMenus } from "../plugins/host";
import { useFloats } from "../stores/floats";
import { useSession } from "../stores/session";

interface UploadTask {
  id: number;
  name: string;
  size: number;
  progress: number;
  status: "uploading" | "done" | "failed" | "canceled" | "skipped";
  error?: string;
  uploadId?: string;
}

interface DownloadTask {
  id: number;
  name: string;
  path: string;
  status: "waiting" | "downloading" | "done" | "failed" | "canceled";
  error?: string;
}

interface MenuItem {
  label: string;
  action: () => void;
  danger?: boolean;
}

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const session = useSession();
const floats = useFloats();

const entries = ref<FsEntry[]>([]);
const total = ref(0);
const page = ref(1);
const VIEW_KEY = "carp2.files.view";
const storedView = typeof localStorage === "undefined" ? null : localStorage.getItem(VIEW_KEY);
const viewMode = ref<"grid" | "list">(storedView === "list" ? "list" : "grid");
const pageSize = 48;
const loading = ref(false);
const sortKey = ref<"name" | "size" | "mtime">("name");
const sortOrder = ref<"asc" | "desc">("asc");
const error = ref("");
const selected = reactive(new Set<string>());

const anchor = ref(-1);
const toast = ref("");
const shareTarget = ref<{ path: string; name: string; isDir: boolean } | null>(null);

const searchQuery = ref("");
const searchHits = ref<FsEntry[] | null>(null);
const pageTitle = computed(() => {
  if (searchHits.value) return t("files.searchResults", { count: searchHits.value.length });
  const rel = relPath.value;
  return rel ? (rel.split("/").filter(Boolean).pop() ?? t("files.title")) : t("files.title");
});

let transferSeq = 0;
const tasks = ref<UploadTask[]>([]);
/** 正在上传的 XHR 控制器；取消时中止，避免服务端已删会话后迟到的错误覆盖状态。 */
const uploadControllers = new Map<number, AbortController>();
/** 失败后可重试的上传源文件；任务被关闭时释放。 */
const retrySources = new Map<number, { file: File; dir: string }>();
const uploadListEl = ref<HTMLElement | null>(null);
const downloadTasks = ref<DownloadTask[]>([]);
const downloadListEl = ref<HTMLElement | null>(null);
const downloadBusy = ref(false);
const dragging = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);
const resumeInput = ref<HTMLInputElement | null>(null);
const resumeTasks = ref<Array<{
  id: string;
  targetPath: string;
  size: number;
  chunkSize: number;
  received: number;
  chunks: number;
  receivedChunks?: number;
  receivedIndices?: number[];
  mode?: string;
  fingerprint?: string | null;
}>>([]);
let pendingResumeId: string | null = null;
const listEl = ref<HTMLElement | null>(null);

const menu = reactive<{ open: boolean; x: number; y: number; items: MenuItem[] }>({
  open: false,
  x: 0,
  y: 0,
  items: [],
});

let toastTimer: ReturnType<typeof setTimeout> | undefined;
let dragDepth = 0;

const relPath = computed(() => {
  const raw = route.params.pathMatch;
  const joined = Array.isArray(raw) ? raw.join("/") : (raw ?? "");
  return joined.replace(/^\/+|\/+$/g, "");
});

const list = computed<FsEntry[]>(() => searchHits.value ?? entries.value);

const selectedEntries = computed(() => list.value.filter((entry) => selected.has(entry.path)));
const singleSelected = computed(() => (selected.size === 1 ? (selectedEntries.value[0] ?? null) : null));
const selectedAllFiles = computed(
  () => selectedEntries.value.length > 0 && selectedEntries.value.every((entry) => entry.kind === "file"),
);
type FilterKey = "all" | "image" | "video" | "audio" | "doc";
const typeFilter = ref<FilterKey>("all");
const filterItems = computed(() => [
  { key: "all" as FilterKey, label: t("files.filterAll") },
  { key: "image" as FilterKey, label: t("files.filterImages") },
  { key: "video" as FilterKey, label: t("files.filterVideos") },
  { key: "audio" as FilterKey, label: t("files.filterAudio") },
  { key: "doc" as FilterKey, label: t("files.filterDocs") },
]);
function setFilter(key: FilterKey): void {
  typeFilter.value = key;
}
const DOC_EXTS = /\.(pdf|docx?|xlsx?|pptx?|epub|json|csv|md|txt|srt|ass|log)$/i;
function typeOf(entry: FsEntry): "image" | "video" | "audio" | "doc" | null {
  if (entry.kind === "dir") return null;
  const kind = mediaKindOf(entry.name);
  if (kind) return kind;
  if (DOC_EXTS.test(entry.name) || isTextName(entry.name)) return "doc";
  return null;
}
const visibleList = computed(() =>
  typeFilter.value === "all" ? list.value : list.value.filter((entry) => typeOf(entry) === typeFilter.value),
);
const lastUpdated = computed(() => {
  let newest = 0;
  for (const entry of visibleList.value) {
    const value = Date.parse(entry.mtime);
    if (Number.isFinite(value) && value > newest) newest = value;
  }
  return newest;
});
function relativeTime(value: number): string {
  const diff = Date.now() - value;
  if (diff < 60_000) return t("files.timeJustNow");
  if (diff < 3_600_000) return t("files.timeMinutes", { n: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return t("files.timeHours", { n: Math.floor(diff / 3_600_000) });
  return t("files.timeDays", { n: Math.floor(diff / 86_400_000) });
}
const pageBytes = computed(() =>
  visibleList.value.reduce((sum, entry) => sum + (entry.kind === "file" ? (entry.size ?? 0) : 0), 0),
);
const selectedTotalSize = computed(() =>
  selectedEntries.value.reduce((sum, entry) => sum + (entry.kind === "file" ? (entry.size ?? 0) : 0), 0),
);

const allSelected = computed(
  () => list.value.length > 0 && list.value.every((entry) => selected.has(entry.path)),
);

const activeTasks = computed(() => tasks.value.filter((task) => task.status === "uploading"));

function setViewMode(mode: "grid" | "list"): void {
  viewMode.value = mode;
  localStorage.setItem(VIEW_KEY, mode);
}

function chooseSort(key: "name" | "mtime"): void {
  if (sortKey.value === key) {
    toggleSortOrder();
    return;
  }
  sortKey.value = key;
  sortOrder.value = "asc";
  page.value = 1;
  void load();
}

function iconFor(entry: FsEntry): string {
  if (entry.kind === "dir") return "folder";
  const ext = (entry.ext ?? entry.name.split(".").pop() ?? "").toLowerCase();
  const kind = mediaKindOf(entry.name);
  if (kind === "image") return "photo";
  if (kind === "video") return "movie";
  if (kind === "audio") return "music";
  if (["pdf"].includes(ext)) return "file-type-pdf";
  if (["doc", "docx", "rtf", "odt"].includes(ext)) return "file-type-doc";
  if (["xls", "xlsx", "csv", "ods"].includes(ext)) return "file-type-xls";
  if (["ppt", "pptx", "odp"].includes(ext)) return "file-type-ppt";
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz"].includes(ext)) return "file-zip";
  if (["epub", "mobi", "azw3"].includes(ext)) return "book";
  if (["eml", "msg"].includes(ext)) return "mail";
  if (["stl", "obj", "3mf", "glb", "gltf", "dxf", "dwg"].includes(ext)) return "cube";
  if (["txt", "md", "json", "xml", "yaml", "yml", "js", "ts", "vue", "css", "html", "sh", "srt", "ass", "log"].includes(ext)) return "file-text";
  return "file";
}

function notify(message: string): void {
  toast.value = message;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.value = "";
  }, 3200);
}

function fail(err: unknown, fallback: string): void {
  notify(err instanceof Error ? err.message : fallback);
}

function isTaskCanceled(task: UploadTask): boolean {
  return task.status === "canceled";
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const listing = await apiGet<FsListing>(
      `/api/fs/list?path=${encodeURIComponent(relPath.value)}&sort=${sortKey.value}&order=${sortOrder.value}&limit=${pageSize}&offset=${(page.value - 1) * pageSize}`,
    );
    entries.value = listing.entries;
    total.value = listing.total ?? listing.entries.length;
    if (entries.value.length === 0 && page.value > 1) {
      page.value -= 1;
      await load();
      return;
    }
    for (const path of [...selected]) {
      if (!listing.entries.some((entry) => entry.path === path)) selected.delete(path);
    }
  } catch (err) {
    entries.value = [];
    total.value = 0;
    error.value = err instanceof Error ? err.message : t("files.loadFailed");
  } finally {
    loading.value = false;
  }
}


watch(
  () => tasks.value.length,
  async () => {
    await nextTick();
    uploadListEl.value?.scrollTo({ top: uploadListEl.value.scrollHeight, behavior: "smooth" });
  },
);

watch(
  () => downloadTasks.value.length,
  async () => {
    await nextTick();
    downloadListEl.value?.scrollTo({ top: downloadListEl.value.scrollHeight, behavior: "smooth" });
  },
);

watch(relPath, () => {
  page.value = 1;
  searchHits.value = null;
  searchQuery.value = "";
  selected.clear();
  anchor.value = -1;
  void load();
}, { immediate: true });

function goPage(value: number): void {
  page.value = value;
  selected.clear();
  void load();
}

function toggleAll(): void {
  if (allSelected.value) selected.clear();
  else for (const entry of list.value) selected.add(entry.path);
}

function rowClick(entry: FsEntry, event: MouseEvent | KeyboardEvent): void {
  const index = list.value.findIndex((item) => item.path === entry.path);
  if (event.shiftKey && anchor.value >= 0) {
    const [from, to] = [anchor.value, index].sort((a, b) => a - b);
    for (let i = from; i <= to; i += 1) {
      const item = list.value[i];
      if (item) selected.add(item.path);
    }
  } else if (event.ctrlKey || event.metaKey) {
    if (selected.has(entry.path)) selected.delete(entry.path);
    else selected.add(entry.path);
    anchor.value = index;
  } else {
    selected.clear();
    selected.add(entry.path);
    anchor.value = index;
  }
}

async function open(entry: FsEntry): Promise<void> {
  if (entry.path) void apiPost("/api/recent", { path: entry.path }).catch(() => undefined);
  try {
    const plan = await openFile(entry.path);
    if (plan.surface === "float" && plan.mode === "iframe" && plan.url) {
      floats.open(plan);
      return;
    }
    if ((plan.mode === "route" || plan.mode === "iframe") && plan.url) {
      void router.push(plan.url);
      return;
    }
    if (plan.mode === "download" && plan.url) {
      window.location.assign(plan.url);
      return;
    }
  } catch {
    // 能力接口失败时回退到旧行为，避免双击完全不可用
  }
  if (entry.kind === "dir") void router.push(`/files/${entry.path}`);
  else download(entry);
}

function toggleSortOrder(): void {
  page.value = 1;
  sortOrder.value = sortOrder.value === "asc" ? "desc" : "asc";
  void load();
}

function parentOf(value: string): string {
  const index = value.lastIndexOf("/");
  return index < 0 ? t("files.root") : value.slice(0, index) || t("files.root");
}
async function download(entry: FsEntry): Promise<void> {
  try {
    const { token } = await apiGet<{ token: string }>(
      `/api/fs/ticket?path=${encodeURIComponent(entry.path)}`,
    );
    const anchorEl = document.createElement("a");
    anchorEl.href = `/api/fs/raw?token=${encodeURIComponent(token)}`;
    anchorEl.download = entry.name;
    anchorEl.click();
  } catch (err) {
    fail(err, t("files.downloadFailed"));
  }
}

function downloadFolder(entry: FsEntry): void {
  if (entry.kind !== "dir") return;
  const anchorEl = document.createElement("a");
  anchorEl.href = `/api/fs/archive?path=${encodeURIComponent(entry.path)}`;
  anchorEl.download = `${entry.name}.zip`;
  anchorEl.click();
}

function downloadSelected(): void {
  const targets = selectedEntries.value.filter((entry) => entry.kind === "file");
  if (targets.length === 0) {
    const dirs = selectedEntries.value.filter((entry) => entry.kind === "dir");
    if (dirs.length === 1) {
      downloadFolder(dirs[0]!);
      return;
    }
    return notify(t("files.selectFirst"));
  }
  if (targets.length === 1) {
    void download(targets[0]);
    return;
  }
  enqueueDownloads(targets);
  notify(t("files.downloadQueued", { count: targets.length }));
}

async function runDownloadQueue(): Promise<void> {
  if (downloadBusy.value) return;
  downloadBusy.value = true;
  try {
    for (const task of downloadTasks.value) {
      if (task.status !== "waiting") continue;
      task.status = "downloading";
      try {
        const { token } = await apiGet<{ token: string }>(
          `/api/fs/ticket?path=${encodeURIComponent(task.path)}`,
        );
        const anchorEl = document.createElement("a");
        anchorEl.href = `/api/fs/raw?token=${encodeURIComponent(token)}`;
        anchorEl.download = task.name;
        anchorEl.click();
        task.status = "done";
      } catch (err) {
        task.status = "failed";
        task.error = err instanceof Error ? err.message : t("files.downloadFailed");
      }
      await sleep(1200);
    }
  } finally {
    downloadBusy.value = false;
  }
}

function enqueueDownloads(entries: FsEntry[]): void {
  for (const entry of entries) {
    const task = reactive<DownloadTask>({
      id: (transferSeq += 1),
      name: entry.name,
      path: entry.path,
      status: "waiting",
    });
    downloadTasks.value.push(task);
  }
  void runDownloadQueue();
}

function clearDownloads(): void {
  downloadTasks.value = downloadTasks.value.filter((item) => item.status === "downloading");
}

function dismissDownload(item: DownloadTask): void {
  downloadTasks.value = downloadTasks.value.filter((entry) => entry !== item);
}

function downloadState(item: DownloadTask): string {
  if (item.status === "downloading") return t("upload.downloading");
  if (item.status === "done") return t("upload.downloadStarted");
  if (item.status === "failed") return item.error ?? t("upload.failed");
  if (item.status === "canceled") return t("upload.canceled");
  return t("upload.downloadWaiting");
}

async function createFolder(): Promise<void> {
  const name = await promptDialog(
    t("files.newFolderTitle"),
    t("files.newFolderLabel"),
    t("files.newFolderDefault"),
  );
  if (!name) return;
  try {
    await fileAction({ op: "mkdir", path: relPath.value, name });
    await load();
    notify(t("files.folderCreated"));
  } catch (err) {
    fail(err, t("files.createFailed"));
  }
}

async function renameSelected(): Promise<void> {
  const target = selectedEntries.value[0];
  if (!target) return;
  const name = await promptDialog(
    t("files.renameTitle"),
    t("files.renameLabel"),
    target.name,
    false,
    "",
    target.kind === "file" ? "stem" : "all",
  );
  if (!name || name === target.name) return;
  try {
    await fileAction({ op: "rename", path: target.path, name });
    await load();
    notify(t("files.renamed"));
  } catch (err) {
    fail(err, t("files.renameFailed"));
  }
}

const pickerKind = ref<"move" | "copy" | null>(null);
const pickerOpen = computed(() => pickerKind.value !== null);
const pickerTitle = computed(() =>
  pickerKind.value === "move" ? t("files.moveTitle") : t("files.copyTitle"),
);
const dragPaths = ref<string[]>([]);
const hoverPath = ref<string | null>(null);

function moveOrCopy(kind: "move" | "copy"): void {
  if (selectedEntries.value.length === 0) {
    notify(t("files.selectFirst"));
    return;
  }
  pickerKind.value = kind;
}

async function doMoveOrCopy(kind: "move" | "copy", target: string, paths: string[]): Promise<void> {
  const clean = paths.filter((path) => path !== target && !target.startsWith(`${path}/`));
  if (clean.length === 0) {
    notify(t("files.moveInvalid"));
    return;
  }
  try {
    await fileAction({ op: kind, paths: clean, target });
    selected.clear();
    await load();
    notify(kind === "move" ? t("files.moved") : t("files.copied"));
  } catch (err) {
    fail(err, kind === "move" ? t("files.moveFailed") : t("files.copyFailed"));
  }
}

function onPickFolder(target: string): void {
  const kind = pickerKind.value;
  pickerKind.value = null;
  if (!kind) return;
  void doMoveOrCopy(kind, target, selectedEntries.value.map((entry) => entry.path));
}

function dragSources(entry: FsEntry): string[] {
  return selected.has(entry.path)
    ? selectedEntries.value.map((item) => item.path)
    : [entry.path];
}

function onDragStart(entry: FsEntry, event: DragEvent): void {
  const paths = dragSources(entry);
  dragPaths.value = paths;
  hoverPath.value = null;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", paths.join("\n"));
  }
}

function canDropInto(entry: FsEntry): boolean {
  return entry.kind === "dir" && session.can("move") && dragPaths.value.length > 0;
}

function onFolderDragOver(entry: FsEntry, event: DragEvent): void {
  if (!canDropInto(entry)) return;
  if (dragPaths.value.some((path) => entry.path === path || entry.path.startsWith(`${path}/`))) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  hoverPath.value = entry.path;
}

function onFolderDragLeave(entry: FsEntry): void {
  if (hoverPath.value === entry.path) hoverPath.value = null;
}

function onFolderDrop(entry: FsEntry, event: DragEvent): void {
  if (!canDropInto(entry)) return;
  event.preventDefault();
  hoverPath.value = null;
  const raw = event.dataTransfer?.getData("text/plain") ?? "";
  const paths = raw ? raw.split("\n").filter(Boolean) : dragPaths.value;
  if (paths.length > 0) void doMoveOrCopy("move", entry.path, paths);
  dragPaths.value = [];
}

function onCrumbDrop(target: string, event: DragEvent): void {
  const raw = event.dataTransfer?.getData("text/plain") ?? "";
  const sources = raw ? raw.split("\n").filter(Boolean) : dragPaths.value;
  if (sources.length === 0) return;
  void doMoveOrCopy("move", target, sources);
  dragPaths.value = [];
}

function onMoveToEvent(event: Event): void {
  const detail = (event as CustomEvent<{ sources?: string[]; target?: string }>).detail;
  if (detail?.target === undefined) return;
  const sources = detail.sources?.length ? detail.sources : dragPaths.value;
  if (sources.length === 0) return;
  void doMoveOrCopy("move", detail.target, sources);
  dragPaths.value = [];
}

async function deleteSelected(): Promise<void> {
  const targets = selectedEntries.value;
  if (targets.length === 0) return notify(t("files.selectFirst"));
  const ok = await confirmDialog(
    t("files.deleteTitle"),
    t("files.deleteMessage", { count: targets.length }),
    t("files.deleteConfirm"),
    true,
  );
  if (!ok) return;
  try {
    await fileAction({ op: "delete", paths: targets.map((entry) => entry.path) });
    selected.clear();
    await load();
    notify(t("files.trashed"));
  } catch (err) {
    fail(err, t("files.deleteFailed"));
  }
}

function editFile(entry: FsEntry): void {
  void router.push({ path: "/edit", query: { path: entry.path } });
}

async function unpackFile(entry: FsEntry): Promise<void> {
  try {
    await apiPost("/api/files/actions", { op: "unpack", path: entry.path });
    await load();
    notify(t("files.unpacked", { name: entry.name }));
  } catch (err) {
    fail(err, t("files.unpackFailed"));
  }
}

async function favoriteSelected(): Promise<void> {
  const target = selectedEntries.value[0];
  if (!target) return notify(t("files.selectFirst"));
  try {
    await apiPost("/api/favorites", { path: target.path });
    notify(t("files.favorited"));
  } catch (err) {
    fail(err, t("files.favoriteFailed"));
  }
}

async function runSearch(): Promise<void> {
  const query = searchQuery.value.trim();
  if (!query) {
    searchHits.value = null;
    return;
  }
  selected.clear();
  try {
    const result = await apiGet<{ hits: FsEntry[] }>(`/api/fs/search?q=${encodeURIComponent(query)}`);
    searchHits.value = result.hits;
    if (result.hits.length === 0) notify(t("files.noResults"));
  } catch (err) {
    fail(err, t("files.searchFailed"));
  }
}

function clearSearch(): void {
  searchQuery.value = "";
  searchHits.value = null;
  void router.replace({ name: "files", query: {} });
}

function triggerUpload(): void {
  fileInput.value?.click();
}

function triggerFolderUpload(): void {
  folderInput.value?.click();
}

function onFilesPicked(event: Event): void {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  void uploadFiles(files);
}

function onFolderPicked(event: Event): void {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  void uploadFiles(files);
}

function joinRel(base: string, child: string): string {
  return [base.replace(/^\/+|\/+$/g, ""), child.replace(/^\/+|\/+$/g, "")]
    .filter(Boolean)
    .join("/");
}

/** 浏览器文件夹上传会给每个文件带 webkitRelativePath；普通多选为空。 */
function uploadDirOf(file: File): string {
  const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? "";
  const parts = relative.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function fileFingerprint(file: File): string {
  return `${file.name}|${file.size}|${file.lastModified}`;
}

async function ensureRemoteDir(pathRel: string): Promise<void> {
  const segments = pathRel.split("/").filter(Boolean);
  let current = "";
  for (const segment of segments) {
    const next = joinRel(current, segment);
    try {
      await fileAction({ op: "mkdir", path: current, name: segment });
    } catch (err) {
      // 目录已存在是幂等的；其它错误（权限、非法名）必须让上传失败。
      if (!(err instanceof ApiError && err.code === "name_exists")) {
        throw err;
      }
    }
    current = next;
  }
}

async function uploadFiles(files: File[]): Promise<void> {
  const base = relPath.value;
  const groups = new Map<string, File[]>();
  for (const file of files) {
    const dir = joinRel(base, uploadDirOf(file));
    const group = groups.get(dir);
    if (group) group.push(file);
    else groups.set(dir, [file]);
  }
  for (const [dir, group] of groups) {
    try {
      if (dir !== base) await ensureRemoteDir(dir);
    } catch (err) {
      fail(err, t("upload.failedMessage"));
      continue;
    }
    for (const file of group) {
      if (file.size === 0) {
        notify(t("files.skippedEmpty", { name: file.name }));
        continue;
      }
      await uploadOne(file, dir);
    }
  }
  if (tasks.value.some((task) => task.status === "done")) await load();
}

function hasExternalFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

function onDragEnter(event: DragEvent): void {
  if (!hasExternalFiles(event)) return;
  dragDepth += 1;
  dragging.value = true;
}

function onDragLeave(): void {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragging.value = false;
}

function onDrop(event: DragEvent): void {
  dragDepth = 0;
  dragging.value = false;
  if (!hasExternalFiles(event)) return;
  const files = Array.from(event.dataTransfer?.files ?? []);
  void uploadFiles(files);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}



function updateUploadProgress(
  task: UploadTask,
  index: number,
  chunkSize: number,
  size: number,
  loaded: number,
): void {
  const percent = Math.min(
    99,
    Math.round(((index * chunkSize + Math.min(loaded, chunkSize)) / size) * 100),
  );
  if (percent > task.progress) task.progress = percent;
}

async function initUploadWithConflict(
  file: File,
  dir: string,
): Promise<{ id: string; chunkSize: number; chunks: number; receivedIndices: number[] } | null> {
  const fingerprint = fileFingerprint(file);
  try {
    return await initUpload(dir, file.name, file.size, "reject", fingerprint);
  } catch (err) {
    if (!(err instanceof ApiError) || err.code !== "name_exists") throw err;
    const choice = await choiceDialog(
      t("upload.conflictTitle"),
      t("upload.conflictMessage", { name: file.name }),
      [
        { value: "overwrite", label: t("upload.replace") },
        { value: "keep-both", label: t("upload.keepBoth") },
        { value: "skip", label: t("upload.skip") },
      ],
    );
    if (!choice || choice === "skip") return null;
    return await initUpload(dir, file.name, file.size, choice as "overwrite" | "keep-both", fingerprint);
  }
}

async function uploadOne(file: File, dir = relPath.value): Promise<void> {
  const task = reactive<UploadTask>({
    id: (transferSeq += 1),
    name: file.name,
    size: file.size,
    progress: 0,
    status: "uploading",
  });
  const controller = new AbortController();
  uploadControllers.set(task.id, controller);
  tasks.value.push(task);
  retrySources.set(task.id, { file, dir });
  let upload;
  try {
    upload = await initUploadWithConflict(file, dir);
  } catch (err) {
    uploadControllers.delete(task.id);
    if (isTaskCanceled(task)) return;
    task.status = "failed";
    task.error = err instanceof Error ? err.message : t("upload.failedMessage");
    fail(err, t("upload.failedMessage"));
    return;
  }
  if (!upload) {
    uploadControllers.delete(task.id);
    task.status = "skipped";
    notify(t("upload.skipped", { name: file.name }));
    return;
  }
  task.uploadId = upload.id;
  if (isTaskCanceled(task)) {
    uploadControllers.delete(task.id);
    await cancelUpload(upload.id).catch(() => undefined);
    return;
  }
  try {
    await uploadMissingChunks(task, upload.id, file, undefined, controller.signal);
    await completeUpload(upload.id);
    task.progress = 100;
    task.status = "done";
    retrySources.delete(task.id);
    notify(t("upload.uploaded", { name: file.name }));
  } catch (err) {
    // 取消后中止的在途分片不应再把任务改成失败，也不应弹“服务器内部错误”。
    if (isTaskCanceled(task)) return;
    // 保留会话和已传分片：网络抖动、服务端瞬时错误都可以点「重试」继续，
    // 不再像旧实现那样 cancel 掉用户的全部进度。
    task.status = "failed";
    task.error = err instanceof Error ? err.message : t("upload.failedMessage");
    fail(err, t("upload.failedMessage"));
  } finally {
    uploadControllers.delete(task.id);
  }
}

async function uploadMissingChunks(
  task: UploadTask,
  uploadId: string,
  file: File,
  session?: { chunkSize: number; chunks: number; receivedIndices?: number[] },
  signal?: AbortSignal,
): Promise<void> {
  const fresh = session ?? (await getUpload(uploadId));
  const chunkSize = fresh.chunkSize;
  const total = fresh.chunks || Math.ceil(file.size / chunkSize);
  const done = new Set(fresh.receivedIndices ?? []);
  let completed = done.size;
  for (let index = 0; index < total; index += 1) {
    if (done.has(index)) continue;
    const start = index * chunkSize;
    const blob = file.slice(start, Math.min(start + chunkSize, file.size));
    await uploadChunk(uploadId, index, blob, (loaded) =>
      updateUploadProgress(task, index, chunkSize, file.size, loaded),
      signal,
    );
    done.add(index);
    completed += 1;
    task.progress = Math.max(1, Math.round((completed / total) * 100));
  }
  task.progress = 99;
}

async function retryUpload(task: UploadTask): Promise<void> {
  const source = retrySources.get(task.id);
  if (!source) return;
  const controller = new AbortController();
  uploadControllers.set(task.id, controller);
  task.status = "uploading";
  task.error = undefined;
  try {
    if (!task.uploadId) {
      const upload = await initUploadWithConflict(source.file, source.dir);
      if (isTaskCanceled(task)) return;
      if (!upload) {
        task.status = "skipped";
        return;
      }
      task.uploadId = upload.id;
    }
    await uploadMissingChunks(task, task.uploadId, source.file, undefined, controller.signal);
    await completeUpload(task.uploadId);
    task.progress = 100;
    task.status = "done";
    retrySources.delete(task.id);
    notify(t("upload.uploaded", { name: source.file.name }));
    await load();
  } catch (err) {
    if (isTaskCanceled(task)) return;
    task.status = "failed";
    task.error = err instanceof Error ? err.message : t("upload.failedMessage");
    fail(err, t("upload.failedMessage"));
  } finally {
    uploadControllers.delete(task.id);
  }
}

async function cancelUploadTask(task: UploadTask): Promise<void> {
  if (task.status !== "uploading") return;
  task.status = "canceled";
  uploadControllers.get(task.id)?.abort();
  if (task.uploadId) await cancelUpload(task.uploadId).catch(() => undefined);
}

async function loadResumeTasks(): Promise<void> {
  try {
    const data = await apiGet<{ items: Array<{ id: string; targetPath: string; size: number; chunkSize: number; received: number; chunks: number }> }>(
      "/api/upload/active",
    );
    resumeTasks.value = data.items;
  } catch {
    resumeTasks.value = [];
  }
}

function resumeName(task: { targetPath: string }): string {
  return task.targetPath.includes("/") ? task.targetPath.slice(task.targetPath.lastIndexOf("/") + 1) : task.targetPath;
}

function pickResumeFile(id: string): void {
  pendingResumeId = id;
  resumeInput.value?.click();
}

async function onResumeFilePicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !pendingResumeId) return;
  const id = pendingResumeId;
  pendingResumeId = null;
  const item = resumeTasks.value.find((t) => t.id === id);
  if (!item) return;
  if (item.size !== file.size) {
    notify(t("upload.resumeWrongFile"));
    return;
  }
  const fingerprint = fileFingerprint(file);
  if (item.fingerprint && item.fingerprint !== fingerprint) {
    notify(t("upload.resumeWrongFile"));
    return;
  }
  const task = reactive<UploadTask>({
    id: (transferSeq += 1),
    name: resumeName(item),
    size: item.size,
    progress: 0,
    status: "uploading",
    uploadId: id,
  });
  tasks.value.push(task);
  retrySources.set(task.id, { file, dir: relPath.value });
  try {
    const fresh = await getUpload(id);
    await uploadMissingChunks(task, id, file, fresh);
    await completeUpload(id);
    task.progress = 100;
    task.status = "done";
    retrySources.delete(task.id);
    notify(t("upload.uploaded", { name: task.name }));
    resumeTasks.value = resumeTasks.value.filter((t) => t.id !== id);
    await load();
  } catch (err) {
    task.status = "failed";
    task.error = err instanceof Error ? err.message : t("upload.failedMessage");
    fail(err, t("upload.failedMessage"));
  }
}

async function cancelResume(id: string): Promise<void> {
  try {
    await cancelUpload(id);
    resumeTasks.value = resumeTasks.value.filter((t) => t.id !== id);
    notify(t("upload.resumeCanceled"));
  } catch (err) {
    fail(err, t("upload.failedMessage"));
  }
}

function resumePercent(item: { size: number; received: number }): number {
  if (item.size <= 0) return 0;
  return Math.min(100, Math.round((item.received / item.size) * 100));
}

function dismissTask(task: UploadTask): void {
  retrySources.delete(task.id);
  tasks.value = tasks.value.filter((item) => item !== task);
}

function clearTasks(): void {
  for (const task of tasks.value) retrySources.delete(task.id);
  tasks.value = [];
}

function openMenu(event: MouseEvent, entry: FsEntry | null): void {
  event.preventDefault();  if (entry) {
    const already = selected.has(entry.path);
    if (!already) {
      selected.clear();
      selected.add(entry.path);
    }
  }
  const items: MenuItem[] = [];
  if (entry === null) {
    if (session.can("create")) items.push({ label: t("files.menuNewFolder"), action: createFolder });
    if (session.can("upload")) items.push({ label: t("files.menuUpload"), action: triggerUpload });
  } else {
    if (entry.kind === "file" && mediaKindOf(entry.name)) {
      items.push({ label: t("files.menuPreview"), action: () => open(entry) });
    }
    if (entry.kind === "file" && isTextName(entry.name) && session.can("upload")) {
      items.push({ label: t("files.menuEdit"), action: () => editFile(entry) });
    }
    if (entry.kind === "file" && session.can("download")) {
      items.push({ label: t("files.menuDownload"), action: () => void download(entry) });
    }
    if (entry.kind === "dir" && session.can("download")) {
      items.push({ label: t("files.menuDownloadFolder"), action: () => downloadFolder(entry) });
    }
    if (session.can("favorite")) items.push({ label: t("files.menuFavorite"), action: favoriteSelected });
    if (session.can("share")) items.push({ label: t("files.menuShare"), action: () => openShare(entry) });
    if (session.can("rename")) items.push({ label: t("files.menuRename"), action: renameSelected });
    if (session.can("create")) items.push({ label: t("files.menuCopy"), action: () => void moveOrCopy("copy") });
    if (session.can("move")) items.push({ label: t("files.menuMove"), action: () => void moveOrCopy("move") });
    if (
      entry.kind === "file" &&
      entry.name.toLowerCase().endsWith(".zip") &&
      session.can("upload")
    ) {
      items.push({ label: t("files.menuUnpack"), action: () => void unpackFile(entry) });
    }
    if (session.can("delete")) {
      items.push({ label: t("files.menuTrash"), action: deleteSelected, danger: true });
    }
  }
  // 插件注册的菜单项（如 hello 的「打个招呼」）。
  for (const item of pluginMenus.files) {
    items.push({
      label: item.label,
      action: () => {
        void Promise.resolve(
          item.action({
            pluginId: item.pluginId,
            selection: [...selected],
            currentPath: relPath.value,
            http: (path, init) => pluginHttp(item.pluginId, path, init),
            alert: async (text) => {
              notify(text);
            },
          }),
        ).catch((err: unknown) => {
          notify(err instanceof Error ? err.message : String(err));
        });
      },
    });
  }
  menu.items = items;
  menu.x = Math.min(event.clientX, window.innerWidth - 200);
  menu.y = Math.min(event.clientY, window.innerHeight - items.length * 36 - 20);
  menu.open = true;
}

function runMenu(item: MenuItem): void {
  menu.open = false;
  item.action();
}

function closeMenu(): void {
  menu.open = false;
}

let longPressTimer: ReturnType<typeof setTimeout> | null = null;
let longPressed = false;

function startLongPress(entry: FsEntry, event: TouchEvent): void {
  longPressed = false;
  const touch = event.touches[0];
  if (!touch) return;
  const x = touch.clientX;
  const y = touch.clientY;
  cancelLongPress();
  longPressTimer = setTimeout(() => {
    longPressed = true;
    openMenu({ clientX: x, clientY: y, preventDefault: () => undefined } as MouseEvent, entry);
  }, 520);
}

function cancelLongPress(): void {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
}

function onRowClick(entry: FsEntry, event: MouseEvent): void {
  if (longPressed) {
    longPressed = false;
    return;
  }
  rowClick(entry, event);
}

function shareSelected(): void {
  const first = list.value.find((entry) => selected.has(entry.path));
  if (!first) return;
  if (selected.size > 1) {
    notify(t("files.shareOneOnly"));
    return;
  }
  openShare(first);
}

function openShare(entry: FsEntry): void {
  shareTarget.value = { path: entry.path, name: entry.name, isDir: entry.kind === "dir" };
}

function onShareCreated(_url: string): void {
  // 保持弹窗打开，展示创建结果（链接/复制/有效期/提取码），toast 交给复制动作
  void load();
}

function onKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
  if (event.key === "Delete" && session.can("delete")) {
    void deleteSelected();
  } else if (event.key === "F2" && session.can("rename")) {
    void renameSelected();
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
    event.preventDefault();
    toggleAll();
  } else if (event.key === "Escape") {
    selected.clear();
    closeMenu();
  }
}

function onGlobalAction(event: Event): void {
  const type = (event as CustomEvent<{ type?: string }>).detail?.type;
  if (type === "upload") triggerUpload();
  else if (type === "new-folder") void createFolder();
}

onMounted(() => {
  window.addEventListener("click", closeMenu);
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("carp2:action", onGlobalAction);
  window.addEventListener("carp2:move-to", onMoveToEvent);
  void loadResumeTasks();
});

watch(
  () => route.query.search,
  (value) => {
    const q = typeof value === "string" ? value.trim() : "";
    searchQuery.value = q;
    if (q) void runSearch();
    else searchHits.value = null;
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  window.removeEventListener("click", closeMenu);
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("carp2:action", onGlobalAction);
  window.removeEventListener("carp2:move-to", onMoveToEvent);
  if (toastTimer) clearTimeout(toastTimer);
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="page-head-main">
        <p class="page-crumb">
          <router-link to="/files" @dragover.prevent @drop.prevent="onCrumbDrop('', $event)">{{ t("files.title") }}</router-link>
          <template v-for="(part, index) in relPath.split('/').filter(Boolean)" :key="index">
            <span> / </span>
            <router-link
              :to="`/files/${relPath.split('/').filter(Boolean).slice(0, index + 1).join('/')}`"
              @dragover.prevent
              @drop.prevent="onCrumbDrop(relPath.split('/').filter(Boolean).slice(0, index + 1).join('/'), $event)"
            >{{ part }}</router-link>
          </template>
        </p>
        <h1>{{ pageTitle }}</h1>
        <p class="page-sub">
          {{ t("common.items", { count: visibleList.length }) }}<template v-if="pageBytes > 0"> · {{ formatSize(pageBytes) }}</template>
          <template v-if="lastUpdated"> · {{ t("files.updatedAgo", { time: relativeTime(lastUpdated) }) }}</template>
        </p>
      </div>
      <div class="toolbar">
        <button v-if="session.can('upload')" class="btn btn-primary" type="button" @click="triggerUpload">
          <Icon name="upload" :size="15" />{{ t("files.upload") }}
        </button>
        <button v-if="session.can('upload')" class="btn btn-ghost" type="button" @click="triggerFolderUpload">
          <Icon name="folder" :size="15" />{{ t("files.uploadFolder") }}
        </button>
        <button v-if="session.can('create')" class="btn btn-ghost" type="button" @click="createFolder">
          <Icon name="folder-plus" :size="15" />{{ t("files.newFolder") }}
        </button>
      </div>
    </div>

    <div v-if="searchHits" class="search-result-bar">
      <span>{{ t("files.searchResults", { count: searchHits.length }) }}</span>
      <button class="btn btn-ghost" type="button" @click="clearSearch">{{ t("files.exitSearch") }}</button>
    </div>

    <div class="filter-row">
      <div class="filter-chips">
        <button
          v-for="item in filterItems"
          :key="item.key"
          type="button"
          class="chip"
          :class="{ on: typeFilter === item.key }"
          @click="setFilter(item.key)"
        >
          {{ item.label }}
        </button>
      </div>
      <span class="filter-spacer" />
      <button
        class="chip sort-chip"
        :class="{ on: sortKey === 'name' }"
        type="button"
        @click="chooseSort('name')"
      >
        {{ t("common.name") }} <span class="sort-arrow">{{ sortOrder === "asc" ? "↑" : "↓" }}</span>
      </button>
      <button
        class="chip sort-chip"
        :class="{ on: sortKey === 'mtime' }"
        type="button"
        @click="chooseSort('mtime')"
      >
        {{ t("common.modified") }}
      </button>
      <button
        class="chip view-chip"
        :class="{ on: viewMode === 'grid' }"
        type="button"
        :title="t('files.viewGrid')"
        :aria-pressed="viewMode === 'grid'"
        @click="setViewMode('grid')"
      >
        <Icon name="layout-grid" :size="14" />
      </button>
      <button
        class="chip view-chip"
        :class="{ on: viewMode === 'list' }"
        type="button"
        :title="t('files.viewList')"
        :aria-pressed="viewMode === 'list'"
        @click="setViewMode('list')"
      >
        <Icon name="list" :size="14" />
      </button>
    </div>

    <div class="layout no-detail">
      <section
        ref="listEl"
        class="panel file-panel"
        @dragenter.prevent="onDragEnter($event)"
        @dragover.prevent
        @dragleave.prevent="onDragLeave"
        @drop.prevent="onDrop"
        @contextmenu.prevent="openMenu($event, null)"
      >
        <div v-if="dragging" class="drop-overlay">
          {{ t("files.dropTo", { path: relPath || t("files.root") }) }}
        </div>

        <div v-if="viewMode === 'list'" class="list-head">
          <label class="check">
            <input type="checkbox" :checked="allSelected" @change="toggleAll" />
            <span>{{ t("common.selectAll") }}</span>
          </label>
          <span class="list-count">{{ t("common.items", { count: searchHits ? list.length : total }) }}</span>
        </div>

        <p v-if="error" class="alert">{{ error }}</p>

        <Transition name="selstrip">
          <div v-if="selected.size > 0" class="selstrip">
            <span class="selstrip-title">
              <span class="selstrip-count" :title="singleSelected ? singleSelected.name : undefined">
                {{ singleSelected ? singleSelected.name : t("common.selectedCount", { count: selected.size }) }}
              </span>
              <span v-if="selectedTotalSize > 0" class="selstrip-meta">· {{ formatSize(selectedTotalSize) }}</span>
            </span>
            <span class="selstrip-grow" />
            <div class="selstrip-actions">
            <button v-if="session.can('download') && selectedAllFiles" class="selstrip-btn" type="button" @click="downloadSelected">
              <Icon name="download" :size="14" />{{ t("common.download") }}
            </button>
            <button
              v-if="session.can('download') && singleSelected?.kind === 'dir'"
              class="selstrip-btn"
              type="button"
              @click="downloadFolder(singleSelected)"
            >
              <Icon name="download" :size="14" />{{ t("files.menuDownloadFolder") }}
            </button>
            <button
              v-if="singleSelected && session.can('share')"
              class="selstrip-btn"
              type="button"
              @click="openShare(singleSelected)"
            >
              <Icon name="share" :size="14" />{{ t("files.menuShare") }}
            </button>
            <button v-if="singleSelected && session.can('rename')" class="selstrip-btn" type="button" @click="renameSelected">
              <Icon name="pencil" :size="14" />{{ t("common.rename") }}
            </button>
            <button v-if="session.can('create')" class="selstrip-btn" type="button" @click="moveOrCopy('copy')">
              <Icon name="copy" :size="14" />{{ t("common.copy") }}
            </button>
            <button v-if="session.can('move')" class="selstrip-btn" type="button" @click="moveOrCopy('move')">
              <Icon name="arrows-move" :size="14" />{{ t("common.move") }}
            </button>
            <button v-if="singleSelected && session.can('favorite')" class="selstrip-btn" type="button" @click="favoriteSelected">
              <Icon name="star" :size="14" />{{ t("common.favorite") }}
            </button>
            <button v-if="session.can('delete')" class="selstrip-btn danger" type="button" @click="deleteSelected">
              <Icon name="trash" :size="14" />{{ t("files.delete") }}
            </button>
            </div>
            <button class="selstrip-close" type="button" :title="t('common.cancel')" @click="selected.clear()">
              <Icon name="x" :size="15" />
            </button>
          </div>
        </Transition>

        <div v-if="loading && list.length === 0" class="skeleton-table" aria-busy="true">
          <div v-for="index in 6" :key="index" class="skeleton-row">
            <span class="skeleton-block" style="width: 42%" />
            <span class="skeleton-block" style="width: 10%" />
            <span class="skeleton-block" style="width: 20%" />
          </div>
        </div>

        <div v-else-if="list.length > 0" class="file-view">
          <div v-if="viewMode === 'grid'" class="file-grid">
            <article
              v-for="entry in visibleList"
              :key="entry.path"
              class="file-card"
              :class="{ picked: selected.has(entry.path), 'drop-hover': hoverPath === entry.path }"
              tabindex="0"
              draggable="true"
              @dragstart="onDragStart(entry, $event)"
              @dragover="onFolderDragOver(entry, $event)"
              @dragleave="onFolderDragLeave(entry)"
              @drop="onFolderDrop(entry, $event)"
              @click="rowClick(entry, $event)"
              @dblclick="open(entry)"
              @touchstart="startLongPress(entry, $event)"
              @touchend="cancelLongPress"
              @touchmove="cancelLongPress"
              @contextmenu.prevent.stop="openMenu($event, entry)"
              @keydown.enter="open(entry)"
              @keydown.space.prevent="rowClick(entry, $event)"
            >
              <div class="file-card-thumb">
                <span class="file-kind-tile" :data-kind="fileKindOf(entry.name, entry.kind === 'dir')"><Icon :name="iconFor(entry)" :size="34" /></span>
                <span v-if="selected.has(entry.path)" class="card-check"><Icon name="check" :size="12" /></span>
                <button
                  class="card-menu"
                  type="button"
                  :aria-label="t('files.moreActions')"
                  @click.stop="openMenu($event, entry)"
                >
                  <Icon name="dots" :size="16" />
                </button>
              </div>
              <div class="file-card-body">
                <div class="file-card-name" :title="entry.name">{{ entry.name }}</div>
                <div class="file-card-meta">
                  <span>{{ entry.kind === "dir" ? t("common.folder") : entry.ext ? entry.ext.toUpperCase() : t("common.file") }}</span>
                  <span>{{ entry.kind === "dir" ? formatTime(entry.mtime) : formatSize(entry.size) }}</span>
                </div>
              </div>
            </article>
          </div>
          <table v-else class="file-table">
            <thead>
              <tr>
                <th class="col-name">{{ t("common.name") }}</th>
                <th class="col-size">{{ t("common.size") }}</th>
                <th class="col-time">{{ t("common.modified") }}</th>
                <th class="col-actions">{{ t("files.actions") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="entry in visibleList"
                :key="entry.path"
                :class="{ picked: selected.has(entry.path), 'drop-hover': hoverPath === entry.path }"
                tabindex="0"
                draggable="true"
                @dragstart="onDragStart(entry, $event)"
                @dragover="onFolderDragOver(entry, $event)"
                @dragleave="onFolderDragLeave(entry)"
                @drop="onFolderDrop(entry, $event)"
                @click="rowClick(entry, $event)"
                @dblclick="open(entry)"
                @touchstart="startLongPress(entry, $event)"
                @touchend="cancelLongPress"
                @touchmove="cancelLongPress"
                @contextmenu.prevent.stop="openMenu($event, entry)"
                @keydown.enter="open(entry)"
                @keydown.space.prevent="rowClick(entry, $event)"
              >
                <td class="col-name">
                  <span class="file-main">
                    <span class="type-icon" :data-kind="fileKindOf(entry.name, entry.kind === 'dir')"><Icon :name="iconFor(entry)" :size="16" /></span>
                    <span class="file-name">{{ entry.name }}</span>
                  </span>
                </td>
                <td class="col-size">{{ entry.kind === "dir" ? "—" : formatSize(entry.size) }}</td>
                <td class="col-time">{{ formatTime(entry.mtime) }}</td>
                <td class="col-actions">
                  <div v-if="selected.size === 1 && selected.has(entry.path)" class="row-actions">
                    <button v-if="entry.kind === 'file'" class="link-btn" type="button" @click.stop="download(entry)">
                      {{ t("common.download") }}
                    </button>
                    <button v-if="session.can('rename')" class="link-btn" type="button" @click.stop="renameSelected">
                      {{ t("common.rename") }}
                    </button>
                    <button v-if="session.can('create')" class="link-btn" type="button" @click.stop="moveOrCopy('copy')">
                      {{ t("common.copy") }}
                    </button>
                    <button v-if="session.can('move')" class="link-btn" type="button" @click.stop="moveOrCopy('move')">
                      {{ t("common.move") }}
                    </button>
                    <button v-if="session.can('favorite')" class="link-btn" type="button" @click.stop="favoriteSelected">
                      {{ t("common.favorite") }}
                    </button>
                    <button v-if="session.can('delete')" class="link-btn danger" type="button" @click.stop="deleteSelected">
                      {{ t("files.delete") }}
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <Pager v-if="!searchHits && total > pageSize" :total="total" :page="page" :page-size="pageSize" @change="goPage" />
        <EmptyState
          v-if="!loading && list.length === 0"
          :title="searchHits ? t('files.emptySearch') : t('files.emptyDir')"
          :hint="session.can('upload') ? t('files.emptyHint') : undefined"
        />
      </section>

    </div>

    <input ref="fileInput" class="visually-hidden" type="file" multiple @change="onFilesPicked" />
    <input
      ref="folderInput"
      class="visually-hidden"
      type="file"
      webkitdirectory
      directory
      multiple
      @change="onFolderPicked"
    />
    <input ref="resumeInput" class="visually-hidden" type="file" @change="onResumeFilePicked" />

    <div class="mobile-actions">
      <button v-if="session.can('upload')" class="btn" type="button" @click="triggerUpload">
        {{ t("files.upload") }}
      </button>
      <button v-if="session.can('upload')" class="btn btn-ghost" type="button" @click="triggerFolderUpload">
        {{ t("files.uploadFolder") }}
      </button>
      <button v-if="session.can('create')" class="btn btn-ghost" type="button" @click="createFolder">
        {{ t("files.newFolder") }}
      </button>
      <button
        v-if="session.can('share')"
        class="btn btn-ghost"
        type="button"
        :disabled="selected.size !== 1"
        @click="shareSelected"
      >
        {{ t("files.menuShare") }}
      </button>
    </div>

    <div
      v-if="resumeTasks.length > 0 || tasks.length > 0 || downloadTasks.length > 0"
      class="transfer-dock"
    >
      <div v-if="resumeTasks.length > 0" class="upload-panel resume-panel">
        <header>
          <span>{{ t("upload.resumeTitle") }}</span>
        </header>
        <div v-for="item in resumeTasks" :key="item.id" class="upload-row">
          <div class="upload-meta">
            <span class="upload-name">{{ resumeName(item) }}</span>
            <span class="upload-state">{{ resumePercent(item) }}%</span>
          </div>
          <div class="progress"><span :style="{ width: resumePercent(item) + '%' }" /></div>
          <div class="upload-actions">
            <button class="btn btn-ghost" type="button" @click="pickResumeFile(item.id)">{{ t("upload.resumeAction") }}</button>
            <button class="link-btn" type="button" @click="cancelResume(item.id)">{{ t("upload.resumeDiscard") }}</button>
          </div>
        </div>
        <p class="hint">{{ t("upload.resumeHint") }}</p>
      </div>

      <div v-if="tasks.length > 0" class="upload-panel">
        <header>
          <span>{{ t("upload.queue") }}</span>
          <button class="link-btn" type="button" @click="clearTasks">{{ t("upload.clear") }}</button>
        </header>
        <div ref="uploadListEl" class="upload-list">
          <TransitionGroup name="queue">
            <div v-for="task in tasks" :key="task.id" class="upload-row">
              <div class="upload-meta">
                <span class="upload-name">{{ task.name }}</span>
                <span class="upload-state">
                  {{
                    task.status === "uploading"
                      ? `${task.progress}%`
                      : task.status === "done"
                        ? t("upload.done")
                        : task.status === "skipped"
                          ? t("upload.skippedStatus")
                          : task.status === "failed"
                            ? (task.error ?? t("upload.failed"))
                            : t("upload.canceled")
                  }}
                </span>
              </div>
              <div v-if="task.status === 'uploading' || task.status === 'done'" class="progress"><span :style="{ width: `${task.progress}%` }" /></div>
              <div class="upload-actions">
                <button
                  v-if="task.status === 'failed'"
                  class="link-btn"
                  type="button"
                  @click="retryUpload(task)"
                >
                  {{ t("upload.retry") }}
                </button>
                <button
                  v-if="task.status === 'uploading' && task.uploadId"
                  class="link-btn"
                  type="button"
                  @click="cancelUploadTask(task)"
                >
                  {{ t("upload.cancel") }}
                </button>
                <button v-else class="link-btn" type="button" @click="dismissTask(task)">
                  {{ t("upload.remove") }}
                </button>
              </div>
            </div>
          </TransitionGroup>
        </div>
      </div>

      <div v-if="downloadTasks.length > 0" class="upload-panel download-panel">
        <header>
          <span>{{ t("upload.downloadQueue") }}</span>
          <button class="link-btn" type="button" @click="clearDownloads">{{ t("upload.clear") }}</button>
        </header>
        <div ref="downloadListEl" class="upload-list">
          <TransitionGroup name="queue">
            <div v-for="item in downloadTasks" :key="item.id" class="upload-row">
              <div class="upload-meta">
                <span class="upload-name">{{ item.name }}</span>
                <span class="upload-state">{{ downloadState(item) }}</span>
              </div>
              <div v-if="item.status === 'downloading'" class="progress">
                <span class="indeterminate" />
              </div>
              <div class="upload-actions">
                <button class="link-btn" type="button" @click="dismissDownload(item)">{{ t("upload.remove") }}</button>
              </div>
            </div>
          </TransitionGroup>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="menu.open" class="context-menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }">
        <button
          v-for="item in menu.items"
          :key="item.label"
          class="context-item"
          :class="{ danger: item.danger }"
          type="button"
          @click="runMenu(item)"
        >
          {{ item.label }}
        </button>
      </div>
    </Teleport>

    <ShareDialog
      v-if="shareTarget"
      :path="shareTarget.path"
      :name="shareTarget.name"
      :is-dir="shareTarget.isDir"
      @close="shareTarget = null"
      @created="onShareCreated"
    />

    <Transition name="fade">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </Transition>
  </div>

    <FolderPicker
      :open="pickerOpen"
      :title="pickerTitle"
      :moving-paths="selectedEntries.map((entry) => entry.path)"
      @close="pickerKind = null"
      @pick="onPickFolder"
    />
</template>
