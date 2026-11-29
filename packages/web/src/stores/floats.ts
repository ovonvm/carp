import { computed, ref } from "vue";
import { defineStore } from "pinia";
import type { FileOpenPlan, PluginFloatConfig } from "@carp2/shared";
import { apiGet } from "../api";
import { useSession } from "./session";

/** 顶栏最多容纳的插件栏位数量（未占用的不渲染）。 */
export const DOCK_CAPACITY = 5;

/** 浮窗标题栏高度，与 FloatLayer.vue 的 .float-head 保持一致（用于等比换算总高度）。 */
export const FLOAT_HEADER_HEIGHT = 44;

const CHANNEL_NAME = "carp2.float-layer";
const STORAGE_PREFIX = "carp2.float:";

export type FloatKind = "audio" | "video" | "plugin";

export interface FloatWindow {
  key: string;
  pluginId: string;
  viewerId: string;
  kind: FloatKind;
  url: string;
  sessionId: string;
  title: string;
  dockSlot: string;
  width: number;
  height: number;
  expandedHeight: number;
  minWidth: number;
  minHeight: number;
  maxWidth: number;
  maxHeight: number;
  /** 画面区宽高比；设置后窗口高度由宽度换算。 */
  aspectRatio: number | null;
  resizable: boolean;
  autoCollapse: boolean;
  closeMode: "collapse" | "stop";
  listToggle: boolean;
  /** 收进顶栏时为 true；iframe 保留在 DOM，音频继续播放。 */
  minimized: boolean;
  listOpen: boolean;
  playing: boolean;
  ready: boolean;
  time: number;
  duration: number;
  videoWidth: number;
  videoHeight: number;
  error: string | null;
  notice: string | null;
  x: number;
  y: number;
  /** 叠窗聚焦层级；越大越靠上。 */
  z: number;
  tabId: string;
}

interface Geometry {
  x: number;
  y: number;
  width?: number;
  minimized?: boolean;
  listOpen?: boolean;
}

/** 一个栏位里的一组媒体：只有 activeKey 指向的窗口在放声音。 */
export interface FloatSlot {
  slot: string;
  members: FloatWindow[];
  active: FloatWindow;
}

function kindOf(plan: FileOpenPlan): FloatKind {
  const viewer = String(plan.viewerId || "");
  const mediaViewer = plan.pluginId === "media-viewer";
  if (viewer.endsWith("/video") || (mediaViewer && viewer === "video")) return "video";
  if (viewer.endsWith("/audio") || (mediaViewer && viewer === "audio")) return "audio";
  return "plugin";
}

function floatConfig(plan: FileOpenPlan): PluginFloatConfig {
  return plan.float ?? { width: 360, height: 190, expandedHeight: 324, dockSlot: "media" };
}

function defaultPosition(
  width: number,
  height: number,
  kind: FloatKind = "audio",
  stackIndex = 0,
): { x: number; y: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const minY = 56 + 20;
  if (vw < 720) {
    return { x: Math.max(12, vw - width - 12), y: Math.max(minY, vh - height - 16) };
  }
  if (kind === "audio") {
    return { x: Math.max(16, vw - width - 24), y: 84 };
  }
  if (kind === "plugin") {
    // 方案 3：多窗叠放，每开一个向右下错开一点；超出视口时回到起点。
    const step = 28;
    const offset = (stackIndex % 6) * step;
    const x = Math.round((vw - width) / 2 - step * 2 + offset);
    const y = Math.round(Math.max(minY, 76 + offset));
    return {
      x: Math.min(Math.max(16, x), Math.max(16, vw - width - 16)),
      y: Math.min(y, Math.max(minY, vh - height - 16)),
    };
  }
  const x = Math.round((vw - width) / 2);
  const y = Math.round(Math.max(minY, (vh - height) / 2 - 24));
  return { x: Math.max(16, x), y };
}

export function floatHeight(win: Pick<FloatWindow, "aspectRatio" | "width" | "height" | "expandedHeight" | "listOpen">): number {
  if (win.aspectRatio && win.aspectRatio > 0) {
    return FLOAT_HEADER_HEIGHT + Math.round(win.width / win.aspectRatio);
  }
  return win.listOpen ? win.expandedHeight : win.height;
}

export const useFloats = defineStore("floats", () => {
  const session = useSession();
  const windows = ref<FloatWindow[]>([]);
  const activeKeys = ref<Record<string, string>>({});
  const tabId = Math.random().toString(36).slice(2, 10);
  let channel: BroadcastChannel | null = null;
  let postToFrame: ((key: string, data: Record<string, unknown>) => void) | null = null;
  let identityTimer: ReturnType<typeof setInterval> | null = null;

  const minimized = computed(() => windows.value.filter((item) => item.minimized));
  const floating = computed(() => windows.value.filter((item) => !item.minimized));

  /** 按栏位分组，active 为当前活动窗口（没有记录时取该组最后一个）。 */
  const slots = computed<FloatSlot[]>(() => {
    const map = new Map<string, FloatWindow[]>();
    for (const win of windows.value) {
      const list = map.get(win.dockSlot);
      if (list) list.push(win);
      else map.set(win.dockSlot, [win]);
    }
    return [...map.entries()].map(([slot, members]) => {
      const activeId = activeKeys.value[slot];
      const active = members.find((item) => item.key === activeId) ?? members[members.length - 1];
      return { slot, members, active };
    });
  });

  /** 顶栏栏位：只有媒体窗口收起时才显示；插件窗口始终在桌面叠放，不进入 Dock。 */
  const dockSlots = computed(() =>
    slots.value.filter(
      (item) =>
        item.active.kind !== "plugin" &&
        item.members.every((win) => win.kind !== "plugin" && win.minimized),
    ),
  );

  function userKey(): string {
    return session.user ? String(session.user.id) : "anon";
  }

  function storageKey(slot: string, kind: FloatKind): string {
    return `${STORAGE_PREFIX}${userKey()}:${slot}:${kind}`;
  }

  function loadGeometry(slot: string, kind: FloatKind): Geometry | null {
    try {
      const raw = localStorage.getItem(storageKey(slot, kind));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Geometry;
      if (typeof parsed?.x !== "number" || typeof parsed?.y !== "number") return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function saveGeometry(win: FloatWindow): void {
    try {
      const value: Geometry = {
        x: win.x,
        y: win.y,
        width: win.resizable ? Math.round(win.width) : undefined,
        minimized: win.minimized,
        listOpen: win.listOpen,
      };
      localStorage.setItem(storageKey(win.dockSlot, win.kind), JSON.stringify(value));
    } catch {
      /* 隐私模式下 localStorage 可能不可写，忽略 */
    }
  }

  function ensureChannel(): void {
    if (channel || typeof BroadcastChannel === "undefined") return;
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; from?: string; slot?: string } | null;
      if (!data || !data.type || data.from === tabId) return;
      if (data.type === "claim") pauseAll("other-tab");
      if (data.type === "session-ended") shutdown("remote-logout");
      if (data.type === "stop") {
        const slot = data.slot;
        const targets = windows.value.filter((win) => !slot || win.dockSlot === slot);
        for (const win of targets.slice()) remove(win, true);
      }
    };
  }

  function broadcast(data: Record<string, unknown>): void {
    ensureChannel();
    channel?.postMessage({ ...data, from: tabId });
  }

  /** 由 FloatLayer 注册：向指定窗口的 iframe 发送指令。 */
  function registerFrameChannel(send: ((key: string, data: Record<string, unknown>) => void) | null): void {
    postToFrame = send;
  }

  function sendTo(key: string, data: Record<string, unknown>): void {
    postToFrame?.(key, data);
  }

  function pauseWindow(win: FloatWindow, reason: string | null): void {
    const wasPlaying = win.playing;
    if (wasPlaying) sendTo(win.key, { type: "carp2.float.pause" });
    win.playing = false;
    if (wasPlaying && reason) win.notice = reason;
  }

  /** 让同栏位的其他窗口退到后台：暂停声音并收起，但 iframe 不销毁。 */
  function parkOthers(slot: string, keepKey: string | null, reason: string | null): void {
    for (const win of windows.value) {
      if (win.dockSlot !== slot || win.key === keepKey) continue;
      pauseWindow(win, reason);
      win.minimized = true;
    }
  }

  function setActive(slot: string, key: string): void {
    activeKeys.value = { ...activeKeys.value, [slot]: key };
  }

  function remove(win: FloatWindow, stopPlayback: boolean): void {
    if (stopPlayback) sendTo(win.key, { type: "carp2.float.stop" });
    windows.value = windows.value.filter((item) => item.key !== win.key);
    const members = windows.value.filter((item) => item.dockSlot === win.dockSlot);
    if (members.length === 0) {
      const next = { ...activeKeys.value };
      delete next[win.dockSlot];
      activeKeys.value = next;
    } else if (activeKeys.value[win.dockSlot] === win.key) {
      setActive(win.dockSlot, members[members.length - 1].key);
    }
    if (windows.value.length === 0) stopIdentityWatch();
  }

  function pauseAll(reason: string): void {
    for (const win of windows.value) pauseWindow(win, reason);
  }

  function startIdentityWatch(): void {
    if (identityTimer) return;
    identityTimer = setInterval(() => {
      void checkIdentity();
    }, 60_000);
  }

  function stopIdentityWatch(): void {
    if (!identityTimer) return;
    clearInterval(identityTimer);
    identityTimer = null;
  }

  async function checkIdentity(): Promise<void> {
    if (windows.value.length === 0) return;
    const expected = session.user?.id ?? null;
    try {
      const me = await apiGet<{ user: { id: number } | null }>("/api/auth/me");
      if (!me.user || me.user.id !== expected) shutdown("account");
    } catch {
      // 401/网络错误：会话已不可用，停止播放，避免旧 Cookie 继续读文件
      shutdown("account");
    }
  }

  function currentAccent(): string {
    const value = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    return value;
  }

  function withAccent(url: string): string {
    const accent = currentAccent();
    if (!accent) return url;
    const join = url.includes("?") ? "&" : "?";
    return `${url}${join}accent=${encodeURIComponent(accent)}`;
  }

  let topZ = 0;

  function focus(key: string): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win) return;
    topZ += 1;
    win.z = topZ;
    setActive(win.dockSlot, win.key);
  }

  function open(plan: FileOpenPlan): void {
    if (!plan.url) return;
    ensureChannel();
    const config = floatConfig(plan);
    const slot = config.dockSlot ?? plan.pluginId ?? "float";
    const kind = kindOf(plan);
    const minWidth = Math.max(200, config.minWidth ?? 240);
    const maxWidth = Math.max(minWidth, config.maxWidth ?? 1600);
    const minHeight = Math.max(120, config.minHeight ?? 120);
    const maxHeight = Math.max(minHeight, config.maxHeight ?? 1400);
    const aspectRatio = config.aspectRatio && config.aspectRatio > 0 ? config.aspectRatio : null;

    // 同一插件、同一 viewer 再打开时替换旧窗口；不同媒体（音频/视频）则共用栏位、互不销毁。
    const existing = windows.value.filter((win) => win.dockSlot === slot);
    for (const win of existing.filter((item) => item.viewerId === plan.viewerId)) remove(win, true);
    parkOthers(slot, null, "other-media");

    if (existing.length === 0 && windows.value.length >= DOCK_CAPACITY) {
      const oldest = windows.value[0];
      if (oldest) remove(oldest, true);
    }

    let width = Math.min(Math.max(config.width ?? 360, minWidth), maxWidth);
    const expandedHeight = config.expandedHeight ?? (config.height ?? 190) + 134;
    const baseHeight = config.height ?? 190;
    const geometry = loadGeometry(slot, kind);
    if (geometry?.width && config.resizable) {
      width = Math.min(Math.max(geometry.width, minWidth), maxWidth);
    }
    const draft = {
      aspectRatio,
      width,
      height: baseHeight,
      expandedHeight,
      listOpen: false,
    };
    const height = floatHeight(draft);
    const stackIndex = kind === "plugin" ? windows.value.filter((item) => item.kind === "plugin").length : 0;
    const pos = geometry
      ? { x: geometry.x, y: geometry.y }
      : defaultPosition(width, height, kind, stackIndex);

    const win: FloatWindow = {
      key: `${slot}:${kind}:${plan.sessionId ?? Date.now()}`,
      pluginId: plan.pluginId ?? "",
      viewerId: plan.viewerId ?? "",
      kind,
      url: withAccent(plan.url),
      sessionId: plan.sessionId ?? "",
      title: plan.title ?? "",
      dockSlot: slot,
      width,
      height: baseHeight,
      expandedHeight,
      minWidth,
      minHeight,
      maxWidth,
      maxHeight,
      aspectRatio,
      resizable: config.resizable === true,
      autoCollapse: config.autoCollapse !== false,
      closeMode: config.closeMode === "stop" ? "stop" : "collapse",
      listToggle: config.listToggle === true,
      minimized: false,
      listOpen: false,
      playing: false,
      ready: false,
      time: 0,
      duration: 0,
      videoWidth: 0,
      videoHeight: 0,
      error: null,
      notice: null,
      x: pos.x,
      y: pos.y,
      z: (topZ += 1),
      tabId,
    };
    windows.value = [...windows.value, win];
    setActive(slot, win.key);
    startIdentityWatch();
  }

  /** 把插件页放进叠窗；同一插件只保留一个窗口，重复点击时恢复已有窗口。 */
  function openPlugin(input: {
    pluginId: string;
    page: string;
    title: string;
    width?: number;
    height?: number;
  }): void {
    const viewerId = `plugin:${input.pluginId}`;
    const existing = windows.value.find((win) => win.viewerId === viewerId);
    if (existing) {
      restore(existing.key);
      return;
    }
    const page = input.page.replace(/^\/+/, "");
    const url = `/plugin-client/${encodeURIComponent(input.pluginId)}/${page}?surface=float&embed=1`;
    open({
      mode: "iframe",
      surface: "float",
      pluginId: input.pluginId,
      viewerId,
      title: input.title,
      url,
      float: {
        width: input.width ?? 900,
        height: input.height ?? 620,
        minWidth: 520,
        minHeight: 360,
        maxWidth: 1400,
        maxHeight: 1100,
        dockSlot: `plugin:${input.pluginId}`,
        resizable: true,
        closeMode: "stop",
        autoCollapse: false,
      },
    });
  }

  function minimize(key: string): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win) return;
    win.minimized = true;
    saveGeometry(win);
  }

  function restore(key: string): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win) return;
    focus(win.key);
    // 同一栏位只让恢复的这个出声：另一个暂停并留在栏位里（iframe 不销毁）。
    for (const other of windows.value) {
      if (other.dockSlot !== win.dockSlot || other.key === win.key) continue;
      pauseWindow(other, "other-media");
      other.minimized = true;
    }
    win.minimized = false;
    win.notice = null;
    saveGeometry(win);
  }

  function stop(key: string): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win) return;
    const slot = win.dockSlot;
    remove(win, true);
    broadcast({ type: "stop", slot });
  }

  /** Close a plugin window without telling the plugin to stop its background task. */
  function dismiss(key: string): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win) return;
    remove(win, false);
  }

  function toggleList(key: string): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win) return;
    win.listOpen = !win.listOpen;
    sendTo(win.key, { type: "carp2.float.toggle-list", open: win.listOpen });
    saveGeometry(win);
  }

  function setPosition(key: string, x: number, y: number): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win) return;
    win.x = Math.round(x);
    win.y = Math.round(y);
  }

  /** 等比缩放：只改宽度，高度随 aspectRatio 换算。 */
  function setWidth(key: string, width: number): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win || !win.resizable) return;
    win.width = Math.round(Math.min(Math.max(width, win.minWidth), win.maxWidth));
    win.height = floatHeight(win);
  }

  function persist(key: string): void {
    const win = windows.value.find((item) => item.key === key);
    if (win) saveGeometry(win);
  }

  function resetPosition(key: string): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win) return;
    const stackIndex = win.kind === "plugin" ? windows.value.filter((item) => item.kind === "plugin").indexOf(win) : 0;
    const pos = defaultPosition(win.width, floatHeight(win), win.kind, Math.max(0, stackIndex));
    win.x = pos.x;
    win.y = pos.y;
    win.minimized = false;
    saveGeometry(win);
  }

  function setFrameState(win: FloatWindow, data: Record<string, unknown>): void {
    if (typeof data.title === "string" && data.title) win.title = data.title;
    if (typeof data.listOpen === "boolean") win.listOpen = data.listOpen;
    if (typeof data.time === "number") win.time = data.time;
    if (typeof data.duration === "number") win.duration = data.duration;
    if (typeof data.videoWidth === "number") win.videoWidth = data.videoWidth;
    if (typeof data.videoHeight === "number") win.videoHeight = data.videoHeight;
    if (typeof data.playing === "boolean") {
      const wasPlaying = win.playing;
      win.playing = data.playing;
      if (win.playing) {
        if (!wasPlaying) broadcast({ type: "claim" });
        // 同栏位只有活动媒体出声：开始播放时把另一个暂停并收进后台。
        setActive(win.dockSlot, win.key);
        parkOthers(win.dockSlot, win.key, "other-media");
      }
    }
  }

  function setError(key: string, message: string | null): void {
    const win = windows.value.find((item) => item.key === key);
    if (win) win.error = message;
  }

  function setNotice(key: string, message: string | null): void {
    const win = windows.value.find((item) => item.key === key);
    if (win) win.notice = message;
  }

  function onFrameEvent(key: string, data: Record<string, unknown>): void {
    const win = windows.value.find((item) => item.key === key);
    if (!win) return;
    const type = String(data.type ?? "").replace(/^carp2\.float\./, "");
    if (type === "ready") {
      win.ready = true;
      setFrameState(win, data);
      if (!win.minimized && !win.playing && win.kind === "video") {
        // 视频打开即播；被浏览器策略拦下时由插件自己提示。
        win.notice = null;
      }
    } else if (type === "state") {
      setFrameState(win, data);
    } else if (type === "error") {
      win.error = typeof data.message === "string" ? data.message : "preview failed";
      win.playing = false;
    } else if (type === "stopped") {
      remove(win, false);
    } else if (type === "close") {
      minimize(key);
    }
  }

  function shutdown(reason: "logout" | "account" | "remote-logout"): void {
    for (const win of windows.value) sendTo(win.key, { type: "carp2.float.stop" });
    windows.value = [];
    activeKeys.value = {};
    stopIdentityWatch();
    if (reason === "logout") broadcast({ type: "session-ended" });
  }

  return {
    windows,
    minimized,
    floating,
    slots,
    dockSlots,
    focus,
    tabId,
    open,
    openPlugin,
    minimize,
    restore,
    stop,
    dismiss,
    shutdown,
    toggleList,
    setPosition,
    setWidth,
    persist,
    resetPosition,
    setError,
    setNotice,
    onFrameEvent,
    registerFrameChannel,
    setActive,
  };
});
