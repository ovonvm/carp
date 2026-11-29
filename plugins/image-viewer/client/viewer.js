const params = new URLSearchParams(location.search);
const sessionId = params.get("session") || "";
const previewApi = (params.get("previewApi") || "/api/preview").replace(/\/+$/, "");
const embedded = params.get("surface") === "float" || params.get("embed") === "1";
if (embedded) document.body.classList.add("embedded");

const nameEl = document.getElementById("name");
const metaEl = document.getElementById("meta");
const loadingEl = document.getElementById("loading");
const errorEl = document.getElementById("error");
const errorTextEl = document.getElementById("error-text");
const closeBtn = document.getElementById("close");
const imageWrap = document.getElementById("image-wrap");
const imageEl = document.getElementById("image");
const toolbarEl = document.getElementById("toolbar");
const zoomLabel = document.getElementById("zoom-label");

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
const ZOOM_STEP = 1.25;

const view = {
  ready: false,
  naturalWidth: 0,
  naturalHeight: 0,
  zoom: 1,
  rotation: 0,
  x: 0,
  y: 0,
  fitMode: true,
  dragging: false,
  pointerId: -1,
  startX: 0,
  startY: 0,
  originX: 0,
  originY: 0,
};

function post(type, extra = {}) {
  try {
    window.parent.postMessage({ type, ...extra }, location.origin);
  } catch {
    /* 顶层打开时忽略 */
  }
}

function formatBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
  return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
}

function fail(message) {
  loadingEl.hidden = true;
  imageWrap.hidden = true;
  toolbarEl.hidden = true;
  errorTextEl.textContent = message;
  errorEl.hidden = false;
  post("carp2.viewer.error", { message });
}

function ready(name, size) {
  loadingEl.hidden = true;
  post("carp2.viewer.ready", { name, size });
}

function close() {
  post("carp2.viewer.close");
}

function stageSize() {
  return {
    width: Math.max(1, imageWrap.clientWidth),
    height: Math.max(1, imageWrap.clientHeight),
  };
}

function fitScale() {
  if (!view.naturalWidth || !view.naturalHeight) return 1;
  const stage = stageSize();
  return Math.min((stage.width - 32) / view.naturalWidth, (stage.height - 32) / view.naturalHeight, 1);
}

function clampZoom(value) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function apply() {
  if (!view.ready) return;
  imageEl.style.transform = `translate(${view.x}px, ${view.y}px) rotate(${view.rotation}deg) scale(${view.zoom})`;
  zoomLabel.textContent = `${Math.round(view.zoom * 100)}%`;
}

function setZoom(next, fitMode = false) {
  if (!view.ready) return;
  view.zoom = clampZoom(next);
  view.fitMode = fitMode;
  if (fitMode) {
    view.x = 0;
    view.y = 0;
    view.rotation = 0;
  }
  apply();
}

function fit() {
  if (!view.ready) return;
  view.fitMode = true;
  view.zoom = fitScale();
  view.x = 0;
  view.y = 0;
  view.rotation = 0;
  apply();
}

function actualSize() {
  if (!view.ready) return;
  view.fitMode = false;
  view.zoom = 1;
  apply();
}

function rotate(delta) {
  if (!view.ready) return;
  view.rotation = (view.rotation + delta + 360) % 360;
  view.fitMode = false;
  apply();
}

function reset() {
  if (!view.ready) return;
  view.rotation = 0;
  fit();
}

function zoomAtCenter(factor) {
  if (!view.ready) return;
  view.fitMode = false;
  view.zoom = clampZoom(view.zoom * factor);
  apply();
}

function setDragging(active) {
  view.dragging = active;
  imageWrap.classList.toggle("dragging", active);
}

imageWrap.addEventListener("pointerdown", (event) => {
  if (!view.ready || event.button !== 0) return;
  setDragging(true);
  view.pointerId = event.pointerId;
  view.startX = event.clientX;
  view.startY = event.clientY;
  view.originX = view.x;
  view.originY = view.y;
  imageWrap.setPointerCapture?.(event.pointerId);
  event.preventDefault();
});

imageWrap.addEventListener("pointermove", (event) => {
  if (!view.dragging || event.pointerId !== view.pointerId) return;
  view.x = view.originX + event.clientX - view.startX;
  view.y = view.originY + event.clientY - view.startY;
  apply();
});

function endDrag(event) {
  if (!view.dragging) return;
  setDragging(false);
  view.pointerId = -1;
  if (event?.pointerId !== undefined) imageWrap.releasePointerCapture?.(event.pointerId);
}
imageWrap.addEventListener("pointerup", endDrag);
imageWrap.addEventListener("pointercancel", endDrag);
imageWrap.addEventListener("lostpointercapture", () => setDragging(false));

imageWrap.addEventListener(
  "wheel",
  (event) => {
    if (!view.ready) return;
    event.preventDefault();
    zoomAtCenter(event.deltaY < 0 ? 1.12 : 1 / 1.12);
  },
  { passive: false },
);

imageWrap.addEventListener("dblclick", () => {
  if (!view.ready) return;
  if (view.fitMode) actualSize();
  else fit();
});

toolbarEl.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("button[data-action]") : null;
  if (!button) return;
  const action = button.getAttribute("data-action");
  if (action === "zoom-in") zoomAtCenter(ZOOM_STEP);
  else if (action === "zoom-out") zoomAtCenter(1 / ZOOM_STEP);
  else if (action === "fit") fit();
  else if (action === "actual") actualSize();
  else if (action === "rotate-left") rotate(-90);
  else if (action === "rotate-right") rotate(90);
  else if (action === "reset") reset();
});

closeBtn.addEventListener("click", close);

document.addEventListener("keydown", (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
  if (event.key === "Escape") {
    close();
    return;
  }
  if (!view.ready) return;
  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    zoomAtCenter(ZOOM_STEP);
  } else if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    zoomAtCenter(1 / ZOOM_STEP);
  } else if (event.key === "0") {
    event.preventDefault();
    fit();
  } else if (event.key === "1") {
    event.preventDefault();
    actualSize();
  } else if (event.key.toLowerCase() === "r") {
    event.preventDefault();
    rotate(90);
  }
});

window.addEventListener("resize", () => {
  if (view.fitMode) fit();
});

async function load() {
  if (!sessionId) {
    fail("缺少预览会话。");
    return;
  }

  let data;
  try {
    const response = await fetch(previewApi + "/sessions/" + encodeURIComponent(sessionId), {
      credentials: "same-origin",
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || payload.ok !== true || !payload.data) {
      throw new Error(payload?.error?.message || "HTTP " + response.status);
    }
    data = payload.data;
  } catch (error) {
    fail("无法打开预览会话：" + (error instanceof Error ? error.message : String(error)));
    return;
  }

  const file = data.session?.file || {};
  const name = file.name || "图片预览";
  const size = Number(file.size || 0);
  const raw = data.urls?.raw || "";

  nameEl.textContent = name;
  document.title = name + " · " + (embedded ? "预览" : "图片查看器");
  metaEl.textContent = formatBytes(size);

  if (!raw) {
    fail("预览会话没有文件地址。");
    return;
  }

  imageEl.alt = name;
  imageEl.addEventListener(
    "load",
    () => {
      view.ready = true;
      view.naturalWidth = imageEl.naturalWidth || imageEl.width;
      view.naturalHeight = imageEl.naturalHeight || imageEl.height;
      imageEl.style.width = `${view.naturalWidth}px`;
      imageEl.style.height = `${view.naturalHeight}px`;
      imageWrap.hidden = false;
      toolbarEl.hidden = false;
      fit();
      ready(name, size);
    },
    { once: true },
  );
  imageEl.addEventListener(
    "error",
    () => fail("图片加载失败，可能格式不受支持或文件已损坏。"),
    { once: true },
  );
  imageEl.src = raw;
}

void load();
