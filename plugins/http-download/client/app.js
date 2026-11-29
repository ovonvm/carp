const PLUGIN_ID = "http-download";
const API = "/p/" + PLUGIN_ID;
const ACTIVE = ["queued", "downloading", "importing"];

const state = {
  csrfToken: "",
  defaultDir: "downloads",
  tasks: [],
  quota: null,
  settings: null,
  loading: false,
  busy: false,
  timer: null,
};

const $ = (selector) => document.querySelector(selector);

function toast(text, kind = "ok") {
  const el = $("#toast");
  el.textContent = text;
  el.className = "toast " + kind;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.hidden = true;
  }, 3400);
}

function showAlert(text) {
  const el = $("#alert");
  el.textContent = text;
  el.hidden = !text;
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + " B";
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return value.toFixed(value >= 10 ? 0 : 1) + " " + units[unit];
}

function formatSpeed(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "";
  return formatSize(n) + "/s";
}

function statusLabel(status) {
  return {
    queued: "排队中",
    downloading: "下载中",
    importing: "正在保存",
    paused: "已暂停",
    failed: "失败",
    canceled: "已取消",
    interrupted: "已中断",
    done: "已完成",
  }[status] || status;
}

function isActive(task) {
  return ACTIVE.includes(task.status);
}

async function request(path, options = {}) {
  const res = await fetch(API + path, { credentials: "same-origin", ...options });
  const type = res.headers.get("content-type") || "";
  const payload = type.includes("application/json") ? await res.json() : null;
  if (!res.ok) {
    const message = payload && payload.error && payload.error.message ? payload.error.message : "请求失败（" + res.status + "）";
    throw new Error(message);
  }
  return payload ? payload.data : null;
}

function renderQuota() {
  const quota = state.quota;
  if (!quota) {
    $("#quota").textContent = "正在读取空间信息…";
  } else {
    const used = formatSize(quota.usedBytes);
    const remaining = formatSize(quota.remainingBytes);
    const total = formatSize(quota.quotaBytes);
    $("#quota").textContent = "剩余 " + remaining + " / 配额 " + total + "（已用 " + used + "）";
  }
  const settings = state.settings;
  const parts = [];
  if (settings && settings.allowPrivate) parts.push("已允许内网地址");
  $("#limits").textContent = parts.join("  ·  ");
}

function createButton(label, action, task, tone) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn tiny" + (tone ? " " + tone : "");
  button.textContent = label;
  button.addEventListener("click", () => void act(task, action));
  return button;
}

function taskActions(task) {
  const actions = document.createElement("div");
  actions.className = "task-actions";
  if (task.status === "downloading" || task.status === "queued") {
    actions.append(createButton("暂停", "pause", task));
    actions.append(createButton("取消", "cancel", task));
  } else if (task.status === "paused" || task.status === "interrupted" || task.status === "failed") {
    actions.append(createButton(task.status === "failed" ? "重试" : "继续", "resume", task));
    actions.append(createButton("取消", "cancel", task));
    actions.append(createButton("移除记录", "remove", task));
  } else if (task.status === "done" || task.status === "canceled") {
    actions.append(createButton("移除记录", "remove", task));
  }
  return actions;
}

function renderTask(task) {
  const row = document.createElement("article");
  row.className = "task " + task.status;

  const head = document.createElement("div");
  head.className = "task-head";
  const name = document.createElement("span");
  name.className = "task-name";
  name.textContent = task.filename || "等待服务器响应…";
  name.title = task.filename || "";
  const pill = document.createElement("span");
  pill.className = "pill " + task.status;
  pill.textContent = statusLabel(task.status);
  head.append(name, pill);

  const bar = document.createElement("div");
  bar.className = "bar";
  const fill = document.createElement("span");
  const percent = task.size > 0 ? Math.min(100, Math.max(0, (task.downloaded / task.size) * 100)) : 0;
  fill.style.width = percent.toFixed(1) + "%";
  bar.append(fill);

  const meta = document.createElement("div");
  meta.className = "task-meta";
  const size = document.createElement("span");
  size.textContent = task.size > 0
    ? formatSize(task.downloaded) + " / " + formatSize(task.size)
    : (task.downloaded > 0 ? formatSize(task.downloaded) : "等待响应");
  meta.append(size);
  if (task.status === "downloading" && task.speed > 0) {
    const speed = document.createElement("span");
    speed.className = "speed";
    speed.textContent = formatSpeed(task.speed);
    meta.append(speed);
  }
  const where = document.createElement("span");
  where.textContent = "→ " + (task.dir || "downloads") + "/";
  meta.append(where);

  const url = document.createElement("div");
  url.className = "task-url";
  url.textContent = task.url || "";
  url.title = task.url || "";

  row.append(head, bar, meta);
  if (task.error) {
    const error = document.createElement("div");
    error.className = "task-error";
    error.textContent = task.error;
    row.append(error);
  }
  row.append(url, taskActions(task));
  return row;
}

function render() {
  const tasks = state.tasks || [];
  $("#loading").hidden = true;
  $("#empty").hidden = tasks.length > 0;
  $("#count").textContent = tasks.length > 0 ? tasks.length + " 个任务" : "暂无任务";
  const list = $("#tasks");
  list.replaceChildren();
  for (const task of tasks) list.append(renderTask(task));
}

function schedulePoll() {
  clearTimeout(state.timer);
  const active = (state.tasks || []).some(isActive);
  state.timer = setTimeout(() => void load(true), active ? 1000 : 5000);
}

async function load(silent) {
  if (state.loading) return;
  state.loading = true;
  try {
    const data = await request("/bootstrap");
    if (!data || data.ok === false) throw new Error((data && data.error) || "加载失败");
    state.csrfToken = data.csrfToken || state.csrfToken;
    state.defaultDir = data.defaultDir || "downloads";
    state.tasks = data.tasks || [];
    state.quota = data.quota || null;
    state.settings = data.settings || null;
    $("#dir").placeholder = state.defaultDir;
    showAlert("");
    renderQuota();
    render();
  } catch (err) {
    if (!silent) {
      $("#loading").hidden = true;
      showAlert(err instanceof Error ? err.message : String(err));
    }
  } finally {
    state.loading = false;
    schedulePoll();
  }
}

async function act(task, action) {
  if (state.busy) return;
  if (action === "cancel" && !window.confirm("取消后未完成的临时文件会被删除，确定取消这个下载？")) return;
  if (action === "remove" && !window.confirm("只删除任务记录，不会删除已保存到网盘的文件。继续？")) return;
  state.busy = true;
  try {
    const data = await request("/tasks/action", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-carp2-plugin": PLUGIN_ID,
        "x-carp2-csrf": state.csrfToken,
      },
      body: JSON.stringify({ id: task.id, action }),
    });
    if (!data || data.ok === false) throw new Error((data && data.error) || "操作失败");
    if (data.quota) state.quota = data.quota;
    const labels = { pause: "已暂停", resume: "已加入队列", cancel: "已取消", remove: "记录已移除" };
    toast(labels[action] || "操作完成");
    await load(true);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), "error");
  } finally {
    state.busy = false;
  }
}

async function addTask(event) {
  event.preventDefault();
  if (state.busy) return;
  const url = $("#url").value.trim();
  const dir = $("#dir").value.trim();
  if (!url) {
    toast("请填写下载链接", "error");
    $("#url").focus();
    return;
  }
  state.busy = true;
  $("#addBtn").disabled = true;
  $("#addBtn").textContent = "正在加入…";
  showAlert("");
  try {
    const data = await request("/tasks/add", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-carp2-plugin": PLUGIN_ID,
        "x-carp2-csrf": state.csrfToken,
      },
      body: JSON.stringify({ url, dir }),
    });
    if (!data || data.ok === false) throw new Error((data && data.error) || "添加失败");
    if (data.quota) state.quota = data.quota;
    $("#url").value = "";
    toast("已加入下载队列");
    await load(true);
    $("#url").focus();
  } catch (err) {
    showAlert(err instanceof Error ? err.message : String(err));
  } finally {
    state.busy = false;
    $("#addBtn").disabled = false;
    $("#addBtn").textContent = "开始下载";
  }
}

$("#addForm").addEventListener("submit", (event) => void addTask(event));
$("#refresh").addEventListener("click", () => void load(false));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void load(true);
});
void load(false);
