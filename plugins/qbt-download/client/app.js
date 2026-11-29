const PLUGIN_ID = "qbt-download";
const STATUS_REFRESH_MS = 1500;
const MAX_TORRENT_TOTAL = 700 * 1024;
const MAX_TORRENT_FILES = 20;

const I18N = {
  zh: {
    title: "P2P下载",
    subtitle: "把磁力链接或种子交给本机 qBittorrent 下载。",
    addTask: "添加任务",
    addTitle: "添加下载",
    cancel: "取消",
    urlsLabel: "磁力链接或种子 URL（每行一个）",
    torrentLabel: "或上传 .torrent 文件（可多选）",
    pickTorrent: "选择 .torrent 文件",
    torrentHint: "单次最多 20 个，合计不超过 700 KiB。",
    torrentInvalid: "只能选择有效的 .torrent 文件",
    torrentTooLarge: "上传的 .torrent 文件超过 700 KiB 限制",
    addEmpty: "请输入磁力链接、种子 URL 或选择 .torrent 文件",
    removeFile: "移除",
    saveTo: "保存到",
    submitAdd: "开始下载",
    tasksTitle: "下载任务",
    refresh: "刷新",
    colName: "名称",
    colProgress: "进度",
    colState: "状态",
    colSpeed: "速度",
    colSize: "大小",
    colActions: "操作",
    empty: "还没有下载任务。",
    settingsTitle: "连接设置",
    webuiUrl: "WebUI 地址",
    username: "用户名",
    password: "密码",
    passwordHint: "留空表示不修改",
    fileRoot: "下载根目录（可选）",
    autoCleanup: "任务完成后停止做种并删除任务（保留文件）",
    insecureTls: "允许自签名 HTTPS 证书",
    test: "测试连接",
    save: "保存",
    confirm: "确认",
    footHint: "下载由本机 qBittorrent 完成，配置仅保存在本机。",
    setupTitle: "先配置 qBittorrent",
    setupHint: "管理员填写 WebUI 地址和账号后，所有登录用户都可以在这里提交下载。",
    setupUserHint: "管理员尚未配置 qBittorrent，配置后即可提交下载。",
    statusConnected: "已连接",
    statusDisconnected: "未连接",
    statusConfiguring: "未配置",
    statusChecking: "连接中…",
    addSuccess: "已提交 {count} 个任务",
    addUnknown: "任务已提交，但暂未获取到哈希，请稍后刷新列表",
    addFailed: "添加失败",
    refreshFailed: "刷新失败",
    saveFailed: "保存失败",
    testFailed: "连接失败",
    saved: "设置已保存",
    testedOk: "连接成功：qBittorrent {version}（{mode}）",
    pausedToast: "已暂停任务",
    resumedToast: "已恢复下载",
    deleted: "已删除任务",
    deletedPartial: "已删除任务及未完成的文件",
    deleteTitle: "删除任务",
    deleteText: "删除任务「{name}」？已完成任务的文件会保留。",
    deletePartialTitle: "删除未完成任务",
    deletePartialText: "任务「{name}」尚未完成。删除后会同时删除已下载的部分文件，且无法恢复。",
    confirmDeletePartial: "删除任务及文件",
    pauseTitle: "暂停任务",
    pauseText: "暂停任务「{name}」？暂停后可随时恢复下载。",
    confirmDelete: "删除",
    confirmPause: "暂停",
    pause: "暂停",
    resume: "恢复下载",
    selectAll: "全选",
    selectTask: "选择任务「{name}」",
    selectedCount: "已选 {count} 项",
    batchPause: "暂停",
    batchResume: "恢复下载",
    batchDelete: "删除",
    batchClear: "取消选择",
    batchDeleteTitle: "批量删除任务",
    batchDeleteText: "删除选中的 {count} 个任务？已完成任务的文件会保留。",
    batchDeletePartialText: "删除选中的 {count} 个任务？其中 {partial} 个任务尚未完成，已下载的部分文件也会一并删除，且无法恢复。",
    batchDone: "已{action} {count} 个任务",
    batchFailed: "批量操作完成，{count} 个任务失败",
    batchNothing: "所选任务无需变更",
    batchPauseAction: "暂停",
    batchResumeAction: "恢复",
    batchDeleteAction: "删除",
    stateUnknown: "未知",
    stateDownloading: "下载中",
    stateQueued: "排队中",
    statePaused: "已暂停",
    stateStopped: "已暂停",
    stateUploading: "做种中",
    stateCompleted: "已完成",
    stateChecking: "校验中",
    stateError: "出错",
    stateMissing: "文件丢失",
    perSecond: "/s",
    noPermission: "仅管理员可以修改连接设置",
  },
  en: {
    title: "P2P downloads",
    subtitle: "Send magnet links or torrents to qBittorrent running on this machine.",
    addTask: "Add task",
    addTitle: "Add downloads",
    cancel: "Cancel",
    urlsLabel: "Magnet links or torrent URLs (one per line)",
    torrentLabel: "Or upload .torrent files (multiple allowed)",
    pickTorrent: "Choose .torrent files",
    torrentHint: "Up to 20 files, 700 KiB total.",
    torrentInvalid: "Choose valid .torrent files only",
    torrentTooLarge: "The selected .torrent files exceed the 700 KiB limit",
    addEmpty: "Enter a magnet link, torrent URL, or choose .torrent files",
    removeFile: "Remove",
    saveTo: "Save to",
    submitAdd: "Start download",
    tasksTitle: "Downloads",
    refresh: "Refresh",
    colName: "Name",
    colProgress: "Progress",
    colState: "State",
    colSpeed: "Speed",
    colSize: "Size",
    colActions: "Actions",
    empty: "No downloads yet.",
    settingsTitle: "Connection settings",
    webuiUrl: "WebUI URL",
    username: "Username",
    password: "Password",
    passwordHint: "Leave blank to keep current",
    fileRoot: "Download root (optional)",
    autoCleanup: "Stop seeding and remove the task when complete (keep files)",
    insecureTls: "Allow self-signed HTTPS certificates",
    test: "Test connection",
    save: "Save",
    confirm: "Confirm",
    footHint: "Downloads are handled by local qBittorrent; settings stay on this machine.",
    setupTitle: "Configure qBittorrent first",
    setupHint: "After an administrator fills in the WebUI URL and account, every signed-in user can submit downloads here.",
    setupUserHint: "qBittorrent has not been configured by an administrator yet.",
    statusConnected: "Connected",
    statusDisconnected: "Disconnected",
    statusConfiguring: "Not configured",
    statusChecking: "Connecting…",
    addSuccess: "Submitted {count} task(s)",
    addUnknown: "Submitted, but the hash is not available yet. Refresh in a moment.",
    addFailed: "Failed to add",
    refreshFailed: "Refresh failed",
    saveFailed: "Save failed",
    testFailed: "Connection failed",
    saved: "Settings saved",
    testedOk: "Connected: qBittorrent {version} ({mode})",
    pausedToast: "Task paused",
    resumedToast: "Download resumed",
    deleted: "Task removed",
    deletedPartial: "Task and partial files removed",
    deleteTitle: "Remove task",
    deleteText: "Remove “{name}”? Files for completed tasks will be kept.",
    deletePartialTitle: "Remove incomplete task",
    deletePartialText: "“{name}” is incomplete. Removing it will also delete downloaded partial files. This cannot be undone.",
    confirmDeletePartial: "Remove task and files",
    pauseTitle: "Pause task",
    pauseText: "Pause “{name}”? You can resume it at any time.",
    confirmDelete: "Remove",
    confirmPause: "Pause",
    pause: "Pause",
    resume: "Resume download",
    selectAll: "Select all",
    selectTask: "Select task “{name}”",
    selectedCount: "{count} selected",
    batchPause: "Pause",
    batchResume: "Resume",
    batchDelete: "Remove",
    batchClear: "Clear selection",
    batchDeleteTitle: "Remove selected tasks",
    batchDeleteText: "Remove the {count} selected task(s)? Files for completed tasks will be kept.",
    batchDeletePartialText: "Remove the {count} selected task(s)? {partial} of them are incomplete, so their partial files will also be deleted. This cannot be undone.",
    batchDone: "{action} finished for {count} task(s)",
    batchFailed: "Batch finished with {count} failure(s)",
    batchNothing: "No selected task needs this change",
    batchPauseAction: "Pause",
    batchResumeAction: "Resume",
    batchDeleteAction: "Remove",
    stateUnknown: "Unknown",
    stateDownloading: "Downloading",
    stateQueued: "Queued",
    statePaused: "Paused",
    stateStopped: "Paused",
    stateUploading: "Seeding",
    stateCompleted: "Completed",
    stateChecking: "Checking",
    stateError: "Error",
    stateMissing: "Missing files",
    perSecond: "/s",
    noPermission: "Only administrators can change connection settings",
  },
};

const state = {
  csrf: "",
  isAdmin: false,
  configured: false,
  status: {},
  savePath: "",
  tasks: [],
  torrentFiles: [],
  selected: new Set(),
  locale: "zh",
  busy: false,
  batchBusy: false,
  pollTimer: 0,
  loadingTasks: false,
  settingsLoaded: false,
};

const $ = (selector) => document.querySelector(selector);
const t = (key, vars = {}) => {
  const dict = I18N[state.locale] || I18N.zh;
  let text = dict[key] || I18N.zh[key] || key;
  for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
  return text;
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

function formatSpeed(bytes) {
  const n = Number(bytes) || 0;
  return n > 0 ? `${formatBytes(n)}/s` : "—";
}

function stateLabel(torrent) {
  const code = String(torrent?.state || "unknown");
  const map = {
    downloading: "stateDownloading",
    stalledDL: "stateDownloading",
    metaDL: "stateDownloading",
    forcedDL: "stateDownloading",
    queuedDL: "stateQueued",
    queuedUP: "stateQueued",
    pausedDL: "statePaused",
    pausedUP: "statePaused",
    stoppedDL: "stateStopped",
    stoppedUP: "stateStopped",
    uploading: "stateUploading",
    stalledUP: "stateUploading",
    forcedUP: "stateUploading",
    checkingDL: "stateChecking",
    checkingUP: "stateChecking",
    moving: "stateChecking",
    error: "stateError",
    missingFiles: "stateMissing",
  };
  if (code === "unknown") return t("stateUnknown");
  if (Number(torrent?.progress) >= 1 && Number(torrent?.amount_left) === 0) return t("stateCompleted");
  return t(map[code] || "stateUnknown");
}

function isStopped(torrent) {
  const code = String(torrent?.state || "");
  return code.startsWith("paused") || code.startsWith("stopped");
}

function stateClass(torrent) {
  const code = String(torrent?.state || "");
  if (code === "error" || code === "missingFiles") return "bad";
  if (Number(torrent?.progress) >= 1 && Number(torrent?.amount_left) === 0) return "done";
  return "";
}

function setAlert(message, kind = "error") {
  const el = $("#alert");
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.className = `alert${kind === "warn" ? " warn" : ""}`;
  el.textContent = message;
}

let toastTimer = 0;
function toast(message, kind = "") {
  const el = $("#toast");
  el.hidden = false;
  el.className = `toast${kind ? ` ${kind}` : ""}`;
  el.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2600);
}

function applyTheme() {
  try {
    const parent = window.parent;
    const root = parent.document.documentElement;
    const computed = parent.getComputedStyle(root);
    const names = [
      "--bg",
      "--surface",
      "--surface-2",
      "--border",
      "--border-strong",
      "--text",
      "--muted",
      "--accent",
      "--accent-weak",
      "--accent-text",
      "--danger",
      "--ok",
      "--ok-weak",
      "--radius",
      "--radius-sm",
      "--shadow",
      "--font",
      "--mono",
    ];
    for (const name of names) {
      const value = computed.getPropertyValue(name).trim();
      if (value) document.documentElement.style.setProperty(name, value);
    }
    const mode = root.dataset.mode || "light";
    document.documentElement.dataset.mode = mode;
    document.documentElement.dataset.accent = root.dataset.accent || "blue";
    const lang = parent.localStorage.getItem("carp2.lang") || root.lang || "zh-CN";
    state.locale = String(lang).toLowerCase().startsWith("en") ? "en" : "zh";
    document.documentElement.lang = state.locale === "en" ? "en" : "zh-CN";
  } catch {
    state.locale = String(navigator.language || "").toLowerCase().startsWith("en") ? "en" : "zh";
    document.documentElement.lang = state.locale === "en" ? "en" : "zh-CN";
  }
}

function watchParentTheme() {
  try {
    const root = window.parent.document.documentElement;
    new MutationObserver(() => {
      const before = state.locale;
      applyTheme();
      applyStaticText();
      if (before !== state.locale) renderAll();
    }).observe(root, { attributes: true, attributeFilter: ["data-accent", "data-mode", "lang"] });
  } catch {
    // 独立打开预览时没有父页面，忽略。
  }
}

function applyStaticText() {
  for (const el of document.querySelectorAll("[data-i18n]")) {
    el.textContent = t(el.dataset.i18n);
  }
  const password = $("#password");
  if (password) password.placeholder = t("passwordHint");
  document.title = t("title");
  renderStatus();
  if (state.tasks.length > 0) renderTasks();
}

async function api(path, options = {}) {
  const headers = { "x-carp2-plugin": PLUGIN_ID, ...(options.headers || {}) };
  if (options.method && options.method !== "GET") headers["x-carp2-csrf"] = state.csrf;
  if (options.body && !headers["content-type"]) headers["content-type"] = "application/json";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  let response;
  try {
    response = await fetch(`/p/${PLUGIN_ID}${path}`, {
      credentials: "same-origin",
      ...options,
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    throw Object.assign(new Error(err?.name === "AbortError" ? "请求超时" : String(err?.message || err)), { cause: err });
  } finally {
    clearTimeout(timeout);
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.error?.message || `HTTP ${response.status}`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  const data = payload?.data ?? payload;
  if (!data || data.ok === false) {
    throw Object.assign(new Error(data?.error || "请求失败"), { code: data?.code });
  }
  return data;
}

function renderStatus() {
  const el = $("#status");
  const textEl = el.querySelector("[data-role='status-text']");
  if (!state.configured) {
    el.className = "status bad";
    textEl.textContent = t("statusConfiguring");
    return;
  }
  if (state.status.connected) {
    el.className = "status ok";
    textEl.textContent = t("statusConnected");
  } else if (state.status.lastError) {
    el.className = "status bad";
    textEl.textContent = t("statusDisconnected");
  } else {
    el.className = "status";
    textEl.textContent = t("statusChecking");
  }
}

function renderSetup() {
  const card = $("#setupCard");
  if (state.configured) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  card.querySelector("h2").textContent = state.isAdmin ? t("setupTitle") : t("setupTitle");
  card.querySelector("p").textContent = state.isAdmin ? t("setupHint") : t("setupUserHint");
}

function renderSettingsVisibility() {
  $("#settingsCard").hidden = !state.isAdmin;
  if (state.isAdmin && !state.settingsLoaded) void loadSettings();
}

function pruneSelection() {
  const hashes = new Set((state.tasks || []).map((task) => task.hash).filter(Boolean));
  for (const hash of [...state.selected]) {
    if (!hashes.has(hash)) state.selected.delete(hash);
  }
}

function updateSelectionUi() {
  pruneSelection();
  const tasks = state.tasks || [];
  const selectable = tasks.filter((task) => task.hash);
  const total = selectable.length;
  const count = state.selected.size;
  for (const box of [$("#selectAll"), $("#selectAllMobile")]) {
    if (!box) continue;
    box.checked = total > 0 && count === total;
    box.indeterminate = count > 0 && count < total;
    box.disabled = total === 0 || state.batchBusy;
  }
  const bar = $("#batchBar");
  bar.hidden = count === 0;
  $("#batchCount").textContent = t("selectedCount", { count });
  const selectedTasks = tasks.filter((task) => state.selected.has(task.hash));
  const hasRunning = selectedTasks.some((task) => !isStopped(task));
  const hasStopped = selectedTasks.some((task) => isStopped(task));
  for (const button of bar.querySelectorAll("button[data-batch]")) {
    const kind = button.dataset.batch;
    button.disabled =
      state.batchBusy || (kind === "pause" && !hasRunning) || (kind === "resume" && !hasStopped);
  }
}

function actionButtons(task) {
  const hash = escapeHtml(task.hash);
  return `${
    isStopped(task)
      ? `<button class="link-btn" data-hash="${hash}" data-action="start">${escapeHtml(t("resume"))}</button>`
      : `<button class="link-btn" data-hash="${hash}" data-action="stop">${escapeHtml(t("pause"))}</button>`
  }
  <button class="link-btn danger task-delete" data-hash="${hash}" data-action="delete">${escapeHtml(t("confirmDelete"))}</button>`;
}

function renderTasks() {
  const rows = $("#taskRows");
  const cards = $("#taskCards");
  const empty = $("#empty");
  const tasks = state.tasks || [];
  pruneSelection();
  empty.hidden = tasks.length > 0;
  rows.innerHTML = tasks
    .map((task) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(task.progress || 0) * 100)));
      const hash = escapeHtml(task.hash);
      const selected = state.selected.has(task.hash);
      return `<tr class="${selected ? "selected" : ""}">
        <td class="check"><input type="checkbox" data-select="${hash}" ${selected ? "checked" : ""} ${task.hash ? "" : "disabled"} aria-label="${escapeHtml(t("selectTask", { name: task.name }))}" /></td>
        <td class="task-name" title="${escapeHtml(task.name)}">${escapeHtml(task.name)}</td>
        <td><div class="progress"><div class="bar"><i style="width:${pct}%"></i></div><span class="pct">${pct}%</span></div></td>
        <td><span class="badge ${stateClass(task)}">${escapeHtml(stateLabel(task))}</span></td>
        <td>${escapeHtml(formatSpeed(task.dlspeed))}</td>
        <td>${escapeHtml(formatBytes(task.size))}</td>
        <td><div class="actions">${actionButtons(task)}</div></td>
      </tr>`;
    })
    .join("");
  cards.innerHTML = tasks
    .map((task) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(task.progress || 0) * 100)));
      const hash = escapeHtml(task.hash);
      const selected = state.selected.has(task.hash);
      return `<div class="task-mobile ${selected ? "selected" : ""}">
        <div class="task-mobile-head">
          <label class="task-check"><input type="checkbox" data-select="${hash}" ${selected ? "checked" : ""} ${task.hash ? "" : "disabled"} aria-label="${escapeHtml(t("selectTask", { name: task.name }))}" /></label>
          <span class="name" title="${escapeHtml(task.name)}">${escapeHtml(task.name)}</span>
          <span class="badge ${stateClass(task)}">${escapeHtml(stateLabel(task))}</span>
        </div>
        <div class="progress" style="margin-top:8px"><div class="bar"><i style="width:${pct}%"></i></div><span class="pct">${pct}%</span></div>
        <div class="meta"><span>${escapeHtml(formatBytes(task.size))}</span><span>${escapeHtml(formatSpeed(task.dlspeed))}</span></div>
        <div class="actions">${actionButtons(task)}</div>
      </div>`;
    })
    .join("");
  updateSelectionUi();
}

function renderAll() {
  applyStaticText();
  renderStatus();
  renderSetup();
  renderSettingsVisibility();
  renderTasks();
}

function fillSettings(config) {
  if (!config) return;
  $("#webuiUrl").value = config.webuiUrl || "";
  $("#username").value = config.username || "";
  $("#password").value = "";
  $("#fileRoot").value = config.fileRoot || "";
  $("#autoCleanup").checked = config.autoCleanup !== false;
  $("#insecureTls").checked = config.insecureTls === true;
  state.settingsLoaded = true;
}

function savePathLabel(value) {
  const base = String(value || "").split(/[\\/]/).filter(Boolean).pop();
  if (!base) return "—";
  return base === "downloads" ? "我的文件 / 下载" : `我的文件 / ${base}`;
}

async function loadBootstrap() {
  const data = await api("/bootstrap");
  state.csrf = data.csrf || state.csrf;
  state.isAdmin = data.isAdmin === true;
  state.status = data.status || {};
  state.configured = Boolean(state.status.configured);
  state.savePath = data.savePath || "";
  $("#savePath").textContent = savePathLabel(state.savePath);
  $("#toggleAdd").disabled = !state.configured;
  renderAll();
  if (state.isAdmin) await loadSettings();
}

async function loadSettings() {
  if (!state.isAdmin) return;
  try {
    const data = await api("/settings");
    state.csrf = data.csrf || state.csrf;
    state.status = data.status || state.status;
    fillSettings(data.config);
  } catch (err) {
    toast(err.message || t("refreshFailed"), "error");
  }
}

async function loadTasks({ silent = false } = {}) {
  if (state.loadingTasks) return;
  state.loadingTasks = true;
  try {
    const data = await api("/tasks");
    state.csrf = data.csrf || state.csrf;
    state.status = data.status || state.status;
    state.configured = Boolean(state.status.configured);
    state.savePath = data.savePath || state.savePath;
    state.tasks = Array.isArray(data.tasks) ? data.tasks : [];
    $("#savePath").textContent = savePathLabel(state.savePath);
    $("#toggleAdd").disabled = !state.configured;
    renderStatus();
    renderSetup();
    renderTasks();
    if (!silent) setAlert("");
  } catch (err) {
    state.status = { ...state.status, connected: false, lastError: err.message || "" };
    renderStatus();
    if (!silent) setAlert(err.message || t("refreshFailed"));
  } finally {
    state.loadingTasks = false;
  }
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function renderTorrentFiles() {
  const list = $("#torrentList");
  list.innerHTML = state.torrentFiles
    .map(
      (file, index) =>
        `<li><span class="file-name">${escapeHtml(file.name)}</span>` +
        `<span class="file-size">${formatBytes(file.size)}</span>` +
        `<button class="link-btn" type="button" data-remove-torrent="${index}">${escapeHtml(t("removeFile"))}</button></li>`,
    )
    .join("");
}

async function addTorrentFiles(fileList) {
  const selected = Array.from(fileList || []);
  if (selected.length === 0) return;
  let total = state.torrentFiles.reduce((sum, file) => sum + file.size, 0);
  for (const file of selected) {
    if (state.torrentFiles.length >= MAX_TORRENT_FILES) {
      toast(t("torrentTooLarge"), "error");
      break;
    }
    if (!/\.torrent$/i.test(file.name)) {
      toast(t("torrentInvalid"), "error");
      continue;
    }
    if (file.size <= 0 || file.size > MAX_TORRENT_TOTAL || total + file.size > MAX_TORRENT_TOTAL) {
      toast(t("torrentTooLarge"), "error");
      continue;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length === 0 || bytes[0] !== 0x64) {
      toast(t("torrentInvalid"), "error");
      continue;
    }
    state.torrentFiles.push({ name: file.name, size: file.size, data: bytesToBase64(bytes) });
    total += file.size;
  }
  renderTorrentFiles();
}

async function openAdd() {
  if (!state.configured) {
    if (state.isAdmin) {
      $("#settingsCard").hidden = false;
      $("#settingsCard").open = true;
    }
    toast(t("statusConfiguring"), "warn");
    return;
  }
  $("#addCard").hidden = false;
  $("#urls").focus();
}

function closeAdd() {
  $("#addCard").hidden = true;
  $("#urls").value = "";
  state.torrentFiles = [];
  $("#torrentInput").value = "";
  renderTorrentFiles();
}

async function submitAdd() {
  const urls = $("#urls").value.trim();
  if (!urls && state.torrentFiles.length === 0) {
    setAlert(t("addEmpty"));
    return;
  }
  const button = $("#submitAdd");
  button.disabled = true;
  setAlert("");
  try {
    const data = await api("/tasks/add", {
      method: "POST",
      body: JSON.stringify({
        urls,
        files: state.torrentFiles.map(({ name, data }) => ({ name, data })),
      }),
    });
    state.tasks = Array.isArray(data.tasks) ? data.tasks : state.tasks;
    renderTasks();
    if (data.pending) toast(t("addUnknown"), "warn");
    else toast(t("addSuccess", { count: data.added || 1 }));
    closeAdd();
    await loadTasks({ silent: true });
  } catch (err) {
    if (err.code === "unknown_hash") toast(t("addUnknown"), "warn");
    else setAlert(err.message || t("addFailed"));
  } finally {
    button.disabled = false;
  }
}

function confirmModal(title, text, confirmLabel) {
  return new Promise((resolve) => {
    const modal = $("#modal");
    $("#modalTitle").textContent = title;
    $("#modalText").textContent = text;
    $("#modalOk").textContent = confirmLabel;
    modal.hidden = false;
    const cleanup = (value) => {
      modal.hidden = true;
      $("#modalOk").onclick = null;
      $("#modalCancel").onclick = null;
      resolve(value);
    };
    $("#modalOk").onclick = () => cleanup(true);
    $("#modalCancel").onclick = () => cleanup(false);
  });
}

async function taskAction(hash, action) {
  const task = state.tasks.find((item) => item.hash === hash);
  if (!task) return;
  const incomplete = Number(task.progress || 0) < 1 || Number(task.amount_left || 0) > 0;
  if (action === "delete") {
    const confirmed = await confirmModal(
      t(incomplete ? "deletePartialTitle" : "deleteTitle"),
      t(incomplete ? "deletePartialText" : "deleteText", { name: task.name }),
      t(incomplete ? "confirmDeletePartial" : "confirmDelete"),
    );
    if (!confirmed) return;
  } else if (action === "stop") {
    const confirmed = await confirmModal(t("pauseTitle"), t("pauseText", { name: task.name }), t("confirmPause"));
    if (!confirmed) return;
  }
  try {
    const data = await api("/tasks/action", {
      method: "POST",
      body: JSON.stringify({ hash, action }),
    });
    state.tasks = Array.isArray(data.tasks) ? data.tasks : state.tasks;
    if (action === "delete") state.selected.delete(hash);
    renderTasks();
    toast(
      action === "delete"
        ? data.deletedFiles
          ? t("deletedPartial")
          : t("deleted")
        : action === "stop"
          ? t("pausedToast")
          : t("resumedToast"),
    );
  } catch (err) {
    setAlert(err.message || t("refreshFailed"));
  }
}

async function batchAction(kind) {
  if (state.batchBusy) return;
  const selected = (state.tasks || []).filter((task) => task.hash && state.selected.has(task.hash));
  if (selected.length === 0) {
    updateSelectionUi();
    return;
  }
  let targets = selected;
  if (kind === "pause") targets = selected.filter((task) => !isStopped(task));
  if (kind === "resume") targets = selected.filter((task) => isStopped(task));
  if (targets.length === 0) {
    toast(t("batchNothing"), "warn");
    return;
  }
  if (kind === "delete") {
    const partial = targets.filter((task) => Number(task.progress || 0) < 1 || Number(task.amount_left || 0) > 0).length;
    const confirmed = await confirmModal(
      t("batchDeleteTitle"),
      t(partial > 0 ? "batchDeletePartialText" : "batchDeleteText", { count: targets.length, partial }),
      t("confirmDelete"),
    );
    if (!confirmed) return;
  }
  const apiAction = kind === "pause" ? "stop" : kind === "resume" ? "start" : "delete";
  const actionLabel = kind === "pause" ? t("batchPauseAction") : kind === "resume" ? t("batchResumeAction") : t("batchDeleteAction");
  state.batchBusy = true;
  updateSelectionUi();
  let done = 0;
  let failed = 0;
  for (const task of targets) {
    try {
      const data = await api("/tasks/action", {
        method: "POST",
        body: JSON.stringify({ hash: task.hash, action: apiAction }),
      });
      if (Array.isArray(data.tasks)) state.tasks = data.tasks;
      if (kind === "delete") state.selected.delete(task.hash);
      done += 1;
    } catch {
      failed += 1;
    }
  }
  state.batchBusy = false;
  renderTasks();
  if (failed > 0) toast(t("batchFailed", { count: failed }), "error");
  else toast(t("batchDone", { count: done, action: actionLabel }));
}

function settingsBody() {
  const body = {
    webuiUrl: $("#webuiUrl").value.trim(),
    username: $("#username").value.trim(),
    password: $("#password").value,
    fileRoot: $("#fileRoot").value.trim(),
    autoCleanup: $("#autoCleanup").checked,
    insecureTls: $("#insecureTls").checked,
  };
  if (!body.password) delete body.password;
  return body;
}

async function testConnection() {
  const button = $("#testConn");
  button.disabled = true;
  $("#settingsResult").hidden = false;
  $("#settingsResult").textContent = "…";
  try {
    const data = await api("/test", { method: "POST", body: JSON.stringify(settingsBody()) });
    const result = data.result || {};
    $("#settingsResult").textContent = t("testedOk", { version: result.version || "?", mode: result.mode || "?" });
  } catch (err) {
    $("#settingsResult").textContent = err.message || t("testFailed");
  } finally {
    button.disabled = false;
  }
}

async function saveSettings(event) {
  event.preventDefault();
  const button = event.submitter || $("#settingsForm button[type='submit']");
  if (button) button.disabled = true;
  try {
    const data = await api("/settings", { method: "PUT", body: JSON.stringify(settingsBody()) });
    fillSettings(data.config);
    state.configured = Boolean(data.status?.configured);
    state.status = data.status || state.status;
    state.settingsLoaded = true;
    renderStatus();
    renderSetup();
    $("#toggleAdd").disabled = !state.configured;
    toast(t("saved"));
    if (state.configured) startPolling();
    else stopPolling();
    await loadTasks({ silent: true });
  } catch (err) {
    setAlert(err.message || t("saveFailed"));
  } finally {
    if (button) button.disabled = false;
  }
}

function startPolling() {
  stopPolling();
  state.pollTimer = setInterval(() => {
    if (!document.hidden) void loadTasks({ silent: true });
  }, STATUS_REFRESH_MS);
}

function stopPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = 0;
}

function bindEvents() {
  $("#toggleAdd").addEventListener("click", () => void openAdd());
  $("#closeAdd").addEventListener("click", closeAdd);
  $("#submitAdd").addEventListener("click", () => void submitAdd());
  $("#pickTorrent").addEventListener("click", () => $("#torrentInput").click());
  $("#torrentInput").addEventListener("change", (event) => {
    void addTorrentFiles(event.target.files).finally(() => {
      event.target.value = "";
    });
  });
  $("#torrentList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-torrent]");
    if (!button) return;
    const index = Number(button.dataset.removeTorrent);
    if (Number.isInteger(index) && index >= 0) {
      state.torrentFiles.splice(index, 1);
      renderTorrentFiles();
    }
  });
  $("#refresh").addEventListener("click", () => void loadTasks());
  $("#testConn").addEventListener("click", () => void testConnection());
  $("#settingsForm").addEventListener("submit", (event) => void saveSettings(event));
  for (const target of [$("#taskRows"), $("#taskCards")]) {
    target.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-hash]");
      if (!button) return;
      void taskAction(button.dataset.hash, button.dataset.action);
    });
    target.addEventListener("change", (event) => {
      const box = event.target.closest("input[data-select]");
      if (!box || state.batchBusy) return;
      const hash = box.dataset.select;
      if (box.checked) state.selected.add(hash);
      else state.selected.delete(hash);
      const item = box.closest("tr, .task-mobile");
      if (item) item.classList.toggle("selected", box.checked);
      updateSelectionUi();
    });
  }
  for (const box of [$("#selectAll"), $("#selectAllMobile")]) {
    box.addEventListener("change", () => {
      if (state.batchBusy) return;
      state.selected.clear();
      if (box.checked) {
        for (const task of state.tasks || []) {
          if (task.hash) state.selected.add(task.hash);
        }
      }
      renderTasks();
    });
  }
  $("#batchBar").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-batch]");
    if (!button) return;
    const kind = button.dataset.batch;
    if (kind === "clear") {
      state.selected.clear();
      renderTasks();
      return;
    }
    void batchAction(kind);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.configured) void loadTasks({ silent: true });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      $("#modal").hidden = true;
      closeAdd();
    }
  });
}

async function init() {
  applyTheme();
  watchParentTheme();
  bindEvents();
  try {
    await loadBootstrap();
    await loadTasks({ silent: true });
    if (state.configured) startPolling();
  } catch (err) {
    setAlert(err.message || t("refreshFailed"));
  }
}

void init();
