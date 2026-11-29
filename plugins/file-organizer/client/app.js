const PLUGIN_ID = "file-organizer";
const API = "/p/" + PLUGIN_ID;

const state = {
  csrfToken: "",
  dir: "",
  plan: null,
  busy: false,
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

function selectedKeys() {
  return Array.from(document.querySelectorAll(".cat-check"))
    .filter((input) => input.checked)
    .map((input) => input.dataset.key);
}

function selectedCount() {
  const keys = selectedKeys();
  if (!state.plan) return 0;
  return state.plan.categories
    .filter((category) => keys.includes(category.key))
    .reduce((sum, category) => sum + category.count, 0);
}

function updateSelection() {
  const total = selectedCount();
  const button = $("#applyBtn");
  button.disabled = state.busy || total === 0;
  button.textContent = total > 0 ? "开始整理（" + total + " 个文件）" : "开始整理";
  const boxes = Array.from(document.querySelectorAll(".cat-check"));
  const all = boxes.length > 0 && boxes.every((input) => input.checked);
  $("#selectAll").checked = all;
}

function renderPlan() {
  const list = $("#cats");
  list.replaceChildren();
  const plan = state.plan;
  const hasFiles = plan && plan.categories.length > 0;
  $("#empty").hidden = !plan || hasFiles;
  $("#actions").hidden = !hasFiles;
  if (!plan) {
    $("#meta").textContent = "尚未分析";
    return;
  }
  const suffix = plan.truncated ? "，本次只处理前 " + plan.scanned + " 个" : "";
  $("#meta").textContent = "共 " + plan.total + " 个文件" + suffix;
  for (const category of plan.categories || []) {
    const row = document.createElement("label");
    row.className = "cat";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cat-check";
    box.dataset.key = category.key;
    box.checked = true;
    box.addEventListener("change", updateSelection);
    const main = document.createElement("span");
    main.className = "cat-main";
    const title = document.createElement("span");
    title.className = "cat-title";
    title.textContent = "移动到 " + category.target + "/";
    const sample = document.createElement("span");
    sample.className = "cat-sample";
    sample.textContent = category.files.slice(0, 3).map((file) => file.name).join("、") + (category.count > 3 ? " 等" : "");
    main.append(title, sample);
    const count = document.createElement("span");
    count.className = "cat-count";
    count.textContent = category.count + " 个 · " + formatSize(category.bytes);
    row.append(box, main, count);
    list.append(row);
  }
  updateSelection();
}

async function analyze(event) {
  if (event) event.preventDefault();
  if (state.busy) return;
  state.busy = true;
  $("#scanBtn").disabled = true;
  $("#loading").hidden = false;
  $("#resultCard").hidden = true;
  showAlert("");
  try {
    const dir = $("#dir").value.trim();
    const data = await request("/plan?path=" + encodeURIComponent(dir));
    if (!data || data.ok === false) throw new Error((data && data.error) || "分析失败");
    state.plan = data;
    state.dir = data.dir || "";
    state.csrfToken = data.csrfToken || state.csrfToken;
    renderPlan();
  } catch (err) {
    state.plan = null;
    renderPlan();
    showAlert(err instanceof Error ? err.message : String(err));
  } finally {
    state.busy = false;
    $("#scanBtn").disabled = false;
    $("#loading").hidden = true;
    updateSelection();
  }
}

async function apply() {
  if (state.busy) return;
  const keys = selectedKeys();
  const count = selectedCount();
  if (!keys.length || count === 0) {
    toast("请至少选择一个分类", "error");
    return;
  }
  if (!window.confirm("将移动 " + count + " 个文件到分类文件夹，继续？")) return;
  const files = [];
  for (const category of state.plan.categories) {
    if (!keys.includes(category.key)) continue;
    for (const file of category.files) files.push({ name: file.name, size: file.size, mtime: file.mtime });
  }
  state.busy = true;
  $("#applyBtn").disabled = true;
  $("#applyBtn").textContent = "正在整理…";
  showAlert("");
  try {
    const data = await request("/apply", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-carp2-plugin": PLUGIN_ID,
        "x-carp2-csrf": state.csrfToken,
      },
      body: JSON.stringify({ path: state.dir, keys, files }),
    });
    if (!data || data.ok === false) throw new Error((data && data.error) || "整理失败");
    renderResult(data);
    toast("已移动 " + data.moved + " 个文件");
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), "error");
  } finally {
    state.busy = false;
    $("#applyBtn").disabled = false;
    await analyze();
  }
}

function renderResult(data) {
  $("#resultCard").hidden = false;
  $("#resultText").textContent = data.moved > 0
    ? "已移动 " + data.moved + " 个文件到 " + data.folders.length + " 个分类文件夹。"
    : "没有文件被移动。";
  $("#resultMeta").textContent = data.failedTotal > 0 ? data.failedTotal + " 个失败" : "全部完成";
  const list = $("#failures");
  list.replaceChildren();
  for (const item of (data.failed || []).slice(0, 10)) {
    const row = document.createElement("li");
    row.textContent = item.name + "：" + item.error;
    list.append(row);
  }
  if (data.failedTotal > 10) {
    const more = document.createElement("li");
    more.textContent = "还有 " + (data.failedTotal - 10) + " 个失败项未列出。";
    list.append(more);
  }
}

$("#planForm").addEventListener("submit", (event) => void analyze(event));
$("#refresh").addEventListener("click", () => void analyze());
$("#applyBtn").addEventListener("click", () => void apply());
$("#selectAll").addEventListener("change", (event) => {
  for (const box of document.querySelectorAll(".cat-check")) box.checked = event.target.checked;
  updateSelection();
});
void analyze();
