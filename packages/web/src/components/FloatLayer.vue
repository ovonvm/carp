<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import Icon from "./Icon.vue";
import { floatHeight, useFloats, type FloatWindow } from "../stores/floats";
import { useSession } from "../stores/session";

const floats = useFloats();
const session = useSession();
const { t } = useI18n();

const TOPBAR = 60;
const GAP = 8;
const resizingKey = ref<string | null>(null);
const viewportWidth = ref(window.innerWidth);
const viewportHeight = ref(window.innerHeight);
const frames = new Map<string, HTMLIFrameElement>();

const vertical = computed(() => viewportWidth.value < 720);

function setFrameRef(win: FloatWindow, el: Element | null): void {
  if (el instanceof HTMLIFrameElement) frames.set(win.key, el);
  else frames.delete(win.key);
}

/**
 * 插件页在浮窗里只去掉重复的标题，保留插件自己的操作区。
 * 很多插件把“添加/刷新/连接状态”放在 plugin-head 的 head-actions 里，
 * 不能整块隐藏，否则会像 P2P 下载器一样丢失“添加任务”按钮。
 */
function onFrameLoad(win: FloatWindow, event: Event): void {
  if (win.kind !== "plugin") return;
  const frame = event.target;
  if (!(frame instanceof HTMLIFrameElement)) return;
  try {
    const doc = frame.contentDocument;
    if (!doc || doc.getElementById("carp2-float-chrome")) return;
    const style = doc.createElement("style");
    style.id = "carp2-float-chrome";
    style.textContent = `
      .plugin-head {
        min-height: 0 !important;
        padding: 4px 0 10px !important;
        border-bottom: 0 !important;
        background: transparent !important;
      }
      .plugin-head > div:first-child,
      .plugin-head h1,
      .plugin-head .plugin-sub { display: none !important; }
      .plugin-head .head-actions { margin-left: auto !important; }
      .plugin-shell { padding-top: 8px !important; }
      header #close,
      .viewer-head #close,
      .viewer-head .viewer-close { display: none !important; }
    `;
    doc.head.appendChild(style);
    if (!doc.documentElement.dataset.carp2FloatFocus) {
      doc.documentElement.dataset.carp2FloatFocus = "1";
      doc.addEventListener("pointerdown", () => floats.focus(win.key), { passive: true });
    }
  } catch {
    // 跨域插件页无法注入，保留它自己的页头。
  }
}

function sendToFrame(key: string, data: Record<string, unknown>): void {
  frames.get(key)?.contentWindow?.postMessage(data, window.location.origin);
}

function widthOf(win: FloatWindow): number {
  if (vertical.value) return Math.max(240, Math.min(480, viewportWidth.value - 24));
  return win.width;
}

function heightOf(win: FloatWindow): number {
  const width = widthOf(win);
  return floatHeight({ ...win, width });
}

function clampX(win: FloatWindow, x: number): number {
  const max = Math.max(GAP, viewportWidth.value - widthOf(win) - GAP);
  return Math.min(Math.max(GAP, x), max);
}

function clampY(win: FloatWindow, y: number): number {
  const max = Math.max(TOPBAR + GAP, viewportHeight.value - heightOf(win) - GAP);
  return Math.min(Math.max(TOPBAR + GAP, y), max);
}

function styleOf(win: FloatWindow): Record<string, string> {
  return {
    width: `${widthOf(win)}px`,
    height: `${heightOf(win)}px`,
    left: `${clampX(win, win.x)}px`,
    top: `${clampY(win, win.y)}px`,
    visibility: win.minimized ? "hidden" : "visible",
    transform: win.minimized ? "translateX(-200vw)" : "none",
    zIndex: String(win.z),
  };
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return `${m}:${String(s).padStart(2, "0")}`;
  const h = Math.floor(m / 60);
  return `${h}:${String(m % 60).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function metaOf(win: FloatWindow): string {
  if (win.error) return win.error;
  if (win.notice === "other-tab") return t("player.otherTab");
  if (win.notice === "other-media") return t("player.otherMedia");
  const state = win.playing ? t("player.playing") : t("player.paused");
  const parts: string[] = [];
  if (win.videoWidth > 0 && win.videoHeight > 0) parts.push(`${win.videoWidth}×${win.videoHeight}`);
  if (win.duration > 0) parts.push(`${formatTime(win.time)} / ${formatTime(win.duration)}`);
  parts.unshift(state);
  return parts.join(" · ");
}

let drag: {
  key: string;
  pointerId: number;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  el: HTMLElement;
} | null = null;
let resize: {
  key: string;
  pointerId: number;
  startX: number;
  startW: number;
  el: HTMLElement;
} | null = null;
let pressTimer: number | null = null;
let pressPoint: { x: number; y: number } | null = null;

function clearPressTimer(): void {
  if (pressTimer !== null) {
    window.clearTimeout(pressTimer);
    pressTimer = null;
  }
  pressPoint = null;
}

function beginDrag(event: PointerEvent, el: HTMLElement, win: FloatWindow, x: number, y: number): void {
  drag = {
    key: win.key,
    pointerId: event.pointerId,
    startX: x,
    startY: y,
    origX: win.x,
    origY: win.y,
    el,
  };
  try {
    el.setPointerCapture(event.pointerId);
  } catch {
    /* 指针已释放 */
  }
}

function onHeaderPointerDown(event: PointerEvent, win: FloatWindow): void {
  floats.focus(win.key);
  if ((event.target as HTMLElement).closest("button")) return;
  const el = event.currentTarget as HTMLElement;
  const { clientX, clientY } = event;
  if (event.pointerType === "touch") event.preventDefault();
  beginDrag(event, el, win, clientX, clientY);
}

let dragFrame = 0;
function onHeaderPointerMove(event: PointerEvent, win: FloatWindow): void {
  if (!drag) {
    if (pressTimer !== null && pressPoint) {
      const dx = event.clientX - pressPoint.x;
      const dy = event.clientY - pressPoint.y;
      if (Math.hypot(dx, dy) > 8) clearPressTimer();
    }
    return;
  }
  if (drag.key !== win.key) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (dragFrame) return;
  dragFrame = window.requestAnimationFrame(() => {
    dragFrame = 0;
    if (!drag) return;
    floats.setPosition(drag.key, drag.origX + dx, drag.origY + dy);
  });
}

function endDrag(win: FloatWindow): void {
  clearPressTimer();
  if (!drag) return;
  if (dragFrame) {
    window.cancelAnimationFrame(dragFrame);
    dragFrame = 0;
  }
  drag = null;
  floats.persist(win.key);
}

function beforeUnmountDrag(): void {
  clearPressTimer();
  drag = null;
  resize = null;
}

function onResizeStart(event: PointerEvent, win: FloatWindow): void {
  if (!win.resizable || vertical.value) return;
  event.preventDefault();
  event.stopPropagation();
  const el = event.currentTarget as HTMLElement;
  resize = {
    key: win.key,
    pointerId: event.pointerId,
    startX: event.clientX,
    startW: win.width,
    el,
  };
  resizingKey.value = win.key;
  try {
    el.setPointerCapture(event.pointerId);
  } catch {
    /* 指针已释放 */
  }
}

let resizeFrame = 0;
function onResizeMove(event: PointerEvent, win: FloatWindow): void {
  if (!resize || resize.key !== win.key) return;
  const clientX = event.clientX;
  if (resizeFrame) return;
  resizeFrame = window.requestAnimationFrame(() => {
    resizeFrame = 0;
    if (!resize) return;
    floats.setWidth(win.key, resize.startW + (clientX - resize.startX));
    const width = widthOf(win);
    if (win.x + width > viewportWidth.value - GAP) {
      floats.setPosition(win.key, viewportWidth.value - GAP - width, win.y);
    }
    if (win.y + heightOf(win) > viewportHeight.value - GAP) {
      floats.setPosition(win.key, win.x, viewportHeight.value - GAP - heightOf(win));
    }
  });
}

function onResizeEnd(win: FloatWindow): void {
  if (!resize) return;
  if (resizeFrame) {
    window.cancelAnimationFrame(resizeFrame);
    resizeFrame = 0;
  }
  resize = null;
  resizingKey.value = null;
  floats.persist(win.key);
}

/** 双击标题栏：紧凑 ↔ 大窗（只在可缩放、有宽高比的视频窗口上）。 */
function onHeaderDoubleClick(win: FloatWindow): void {
  if (!win.resizable || !win.aspectRatio) return;
  const compact = 560;
  const large = Math.min(win.maxWidth, 1100);
  const next = win.width >= (compact + large) / 2 ? compact : large;
  floats.setWidth(win.key, next);
  const width = Math.min(Math.max(next, win.minWidth), win.maxWidth);
  floats.setPosition(
    win.key,
    clampX(win, viewportWidth.value - width - 24),
    clampY(win, TOPBAR + 24),
  );
  floats.persist(win.key);
}

function onHeaderAction(win: FloatWindow, action: "collapse" | "stop"): void {
  if (action === "stop") {
    // Plugin windows host background work: closing the window must not send
    // the media "stop" message (which would terminate that work).
    if (win.kind === "plugin") floats.dismiss(win.key);
    else floats.stop(win.key);
  } else {
    floats.minimize(win.key);
  }
}

function onResize(): void {
  viewportWidth.value = window.innerWidth;
  viewportHeight.value = window.innerHeight;
  for (const win of floats.windows) {
    floats.setPosition(win.key, clampX(win, win.x), clampY(win, win.y));
  }
}

function onMessage(event: MessageEvent): void {
  if (event.origin !== window.location.origin) return;
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return;
  const type = String(data.type ?? "");
  if (type !== "carp2.viewer.close" && !type.startsWith("carp2.float.")) return;
  for (const win of floats.windows) {
    if (frames.get(win.key)?.contentWindow === event.source) {
      // 页面预览器用 viewer.close 退出；浮窗里同一个消息表示“关闭这个浮窗”。
      if (type === "carp2.viewer.close") floats.dismiss(win.key);
      else floats.onFrameEvent(win.key, data);
      return;
    }
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  // 点击浮窗之外的地方时，允许自动收起的窗口（音频）收进栏位，播放继续；视频不打断。
  const win = floats.windows.find((item) => !item.minimized && item.autoCollapse);
  if (!win) return;
  const target = event.target;
  if (target instanceof Element && target.closest(".float-window, .plugin-dock, .dock-menu")) return;
  floats.minimize(win.key);
}

onMounted(() => {
  floats.registerFrameChannel(sendToFrame);
  window.addEventListener("message", onMessage);
  window.addEventListener("resize", onResize);
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
});

onBeforeUnmount(() => {
  floats.registerFrameChannel(null);
  window.removeEventListener("message", onMessage);
  window.removeEventListener("resize", onResize);
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  beforeUnmountDrag();
});

watch(
  () => session.user?.id,
  (next, previous) => {
    if (previous !== undefined && next !== previous) floats.shutdown("account");
  },
);
</script>

<template>
  <div class="float-layer">
    <section
      v-for="win in floats.windows"
      :key="win.key"
      class="float-window"
      :class="{
        'is-vertical': vertical,
        'is-minimized': win.minimized,
        'is-list-open': win.listOpen,
        'is-video': win.kind === 'video',
        'is-plugin': win.kind === 'plugin',
        'is-resizing': resizingKey === win.key,
      }"
      :style="styleOf(win)"
      :aria-hidden="win.minimized ? 'true' : 'false'"
      @pointerdown.capture="floats.focus(win.key)"
    >
      <header
        class="float-head"
        @pointerdown="onHeaderPointerDown($event, win)"
        @pointermove="onHeaderPointerMove($event, win)"
        @pointerup="endDrag(win)"
        @pointercancel="endDrag(win)"
        @dblclick="onHeaderDoubleClick(win)"
        @contextmenu.prevent
      >
        <span class="float-grip" aria-hidden="true" title="拖动移动窗口"><Icon name="dots" :size="13" /></span>
        <span v-if="win.kind === 'plugin'" class="float-plugin-icon" aria-hidden="true">
          <Icon name="plug" :size="16" />
        </span>
        <span v-else class="float-cover">
          <Icon :name="win.kind === 'video' ? 'movie-solid' : 'music-solid'" :size="18" />
        </span>
        <span class="float-title" :title="win.title">{{ win.title || t("player.title") }}</span>
        <span v-if="win.kind !== 'plugin'" class="float-meta">{{ metaOf(win) }}</span>
        <button
          v-if="win.listToggle"
          class="float-action"
          type="button"
          :class="{ on: win.listOpen }"
          :title="win.listOpen ? t('player.hideList') : t('player.showList')"
          @click="floats.toggleList(win.key)"
        >
          <Icon name="list" :size="16" />
        </button>
        <button
          v-if="win.closeMode === 'stop' && win.kind !== 'plugin'"
          class="float-action"
          type="button"
          :title="t('player.collapse')"
          @click="onHeaderAction(win, 'collapse')"
        >
          <Icon name="chevron-down" :size="16" />
        </button>
        <button
          class="float-action"
          type="button"
          :title="win.kind === 'plugin' ? t('player.closePlugin') : win.closeMode === 'stop' ? t('player.stop') : t('player.collapse')"
          @click="onHeaderAction(win, win.closeMode === 'stop' ? 'stop' : 'collapse')"
        >
          <Icon name="x" :size="16" />
        </button>
      </header>
      <div class="float-body">
        <iframe
          :ref="(el) => setFrameRef(win, el as Element | null)"
          class="float-frame"
          :src="win.url"
          :title="win.title"
          allow="autoplay; fullscreen; picture-in-picture"
          allowfullscreen
          @load="onFrameLoad(win, $event)"
        ></iframe>
        <span
          v-if="win.resizable && !vertical"
          class="float-resize"
          :title="t('player.resize')"
          @pointerdown="onResizeStart($event, win)"
          @pointermove="onResizeMove($event, win)"
          @pointerup="onResizeEnd(win)"
          @pointercancel="onResizeEnd(win)"
        ></span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.float-layer {
  position: fixed;
  inset: 0;
  z-index: 45;
  pointer-events: none;
}

.float-window {
  position: fixed;
  display: flex;
  flex-direction: column;
  background: var(--surface, #fff);
  border: 1px solid var(--border, #e2e8f0);
  border-radius: 14px;
  box-shadow: 0 18px 42px rgb(15 23 42 / 18%);
  overflow: hidden;
  pointer-events: auto;
  transition: height 160ms ease, width 160ms ease;
}

.float-window.is-resizing {
  transition: none;
}

.float-window.is-minimized {
  pointer-events: none;
}

.float-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  padding: 0 8px 0 10px;
  border-bottom: 1px solid var(--border, #eef2f7);
  cursor: grab;
  touch-action: none;
  user-select: none;
}

.float-head:active {
  cursor: grabbing;
}

.float-grip {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 24px;
  margin-left: -2px;
  color: var(--muted, #94a3b8);
  opacity: 0.55;
  cursor: grab;
}

.float-cover {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: linear-gradient(135deg, #2563eb, #7c3aed);
  color: #fff;
}

.float-plugin-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent, #d97706) 16%, transparent);
  color: var(--accent, #b45309);
}

.float-window.is-plugin {
  border-color: color-mix(in srgb, var(--accent, #d97706) 34%, var(--border, #e2e8f0));
  box-shadow: 0 24px 64px rgb(15 23 42 / 24%);
}

.float-window.is-plugin .float-head {
  background: color-mix(in srgb, var(--accent, #d97706) 5%, var(--surface, #fff));
}

.float-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.float-meta {
  flex: 0 1 auto;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--muted);
}

.float-action {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.float-action:hover,
.float-action.on {
  background: var(--surface-2, #f1f5f9);
  color: var(--text);
}

.float-body {
  position: relative;
  flex: 1;
  min-height: 0;
  background: var(--surface, #fff);
}

.float-frame {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}

.float-resize {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 18px;
  height: 18px;
  border-right: 2px solid #94a3b8;
  border-bottom: 2px solid #94a3b8;
  border-bottom-right-radius: 4px;
  cursor: nwse-resize;
  touch-action: none;
  z-index: 2;
}

/* 视频窗口：深色外壳，画面区铺满；标题栏比音频更暗 */
.float-window.is-video {
  background: #0b1120;
  border-color: #1e293b;
  box-shadow: 0 26px 64px rgb(15 23 42 / 38%), 0 2px 8px rgb(15 23 42 / 22%);
}

.float-window.is-video .float-head {
  background: #0f172a;
  border-bottom-color: #1e293b;
}

.float-window.is-video .float-title {
  color: #e2e8f0;
}

.float-window.is-video .float-meta {
  color: #94a3b8;
}

.float-window.is-video .float-action {
  color: #cbd5e1;
}

.float-window.is-video .float-action:hover {
  background: #1e293b;
  color: #fff;
}

.float-window.is-video .float-body {
  background: #000;
}

.float-window.is-video .float-resize {
  border-color: #475569;
}

.float-window.is-vertical .float-head {
  height: 42px;
}

.float-window.is-vertical .float-meta {
  display: none;
}

@media (max-width: 720px) {
  .float-window {
    border-radius: 12px;
  }
}
</style>
