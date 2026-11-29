const PLUGIN_ID = "__ID__";
const API = "/p/" + PLUGIN_ID;
let csrfToken = "";
let loading = false;

const $ = (selector) => document.querySelector(selector);

function toast(text, kind = "ok") {
  const el = $("#toast");
  el.textContent = text;
  el.className = "toast " + kind;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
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

function formatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}

function renderEntries(entries) {
  const list = $("#entries");
  list.replaceChildren();
  for (const entry of entries) {
    const item = document.createElement("li");
    item.className = "entry";
    const name = document.createElement("span");
    name.className = "entry-name";
    name.textContent = (entry.kind === "dir" ? "📁 " : "📄 ") + entry.name;
    const size = document.createElement("span");
    size.className = "entry-size";
    size.textContent = entry.kind === "dir" ? "—" : formatSize(entry.size);
    const time = document.createElement("span");
    time.className = "entry-time";
    time.textContent = formatTime(entry.mtime);
    item.append(name, size, time);
    list.append(item);
  }
}

async function request(path, options = {}) {
  const res = await fetch(API + path, { credentials: "same-origin", ...options });
  const type = res.headers.get("content-type") || "";
  const payload = type.includes("application/json") ? await res.json() : null;
  if (!res.ok) throw new Error(payload && payload.error ? payload.error.message : "请求失败（" + res.status + "）");
  return payload ? payload.data : null;
}

async function load() {
  if (loading) return;
  loading = true;
  $("#loading").hidden = false;
  $("#empty").hidden = true;
  showAlert("");
  try {
    const data = await request("/summary");
    csrfToken = data.csrfToken;
    $("#greeting").textContent = (data.greeting || "你好") + "，" + data.user;
    $("#meta").textContent = "共 " + data.total + " 项" + (data.truncated ? "，仅显示前 " + data.entries.length + " 项" : "");
    renderEntries(data.entries);
    $("#empty").hidden = data.entries.length > 0;
  } catch (err) {
    showAlert(err instanceof Error ? err.message : String(err));
  } finally {
    loading = false;
    $("#loading").hidden = true;
  }
}

async function createFolder(event) {
  event.preventDefault();
  const input = $("#folderName");
  const name = input.value.trim();
  if (!name) {
    toast("请输入文件夹名", "error");
    return;
  }
  const button = $("#createBtn");
  button.disabled = true;
  try {
    const data = await request("/folders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-carp2-plugin": PLUGIN_ID,
        "x-carp2-csrf": csrfToken,
      },
      body: JSON.stringify({ name }),
    });
    if (!data || !data.ok) throw new Error((data && data.error) || "创建失败");
    toast("已创建「" + name + "」");
    input.value = "";
    await load();
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), "error");
  } finally {
    button.disabled = false;
  }
}

$("#refresh").addEventListener("click", () => void load());
$("#createForm").addEventListener("submit", (event) => void createFolder(event));
void load();
