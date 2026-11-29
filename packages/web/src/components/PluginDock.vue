<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import Icon from "./Icon.vue";
import { useFloats, type FloatWindow } from "../stores/floats";

const floats = useFloats();
const { t } = useI18n();

const menu = ref<{ slot: string; x: number; y: number } | null>(null);
const menuSlot = computed(() => {
  if (!menu.value) return null;
  return floats.slots.find((item) => item.slot === menu.value?.slot) ?? null;
});

function metaOf(win: FloatWindow): string {
  if (win.error) return win.error;
  if (win.kind === "plugin") return t("player.pluginRunning");
  if (win.notice === "other-tab") return t("player.otherTab");
  if (win.notice === "other-media") return t("player.otherMedia");
  const state = win.playing ? t("player.playing") : t("player.paused");
  if (win.duration > 0) {
    const time = (value: number): string => {
      const total = Math.floor(value);
      return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
    };
    return `${state} ${time(win.time)} / ${time(win.duration)}`;
  }
  return state;
}

function kindLabel(win: FloatWindow): string {
  if (win.kind === "plugin") return t("player.plugin");
  return win.kind === "video" ? t("player.video") : t("player.audio");
}

function kindIcon(win: FloatWindow): string {
  if (win.kind === "plugin") return "plug";
  return win.kind === "video" ? "movie-solid" : "music-solid";
}

function others(slot: string): FloatWindow[] {
  const group = floats.slots.find((item) => item.slot === slot);
  if (!group) return [];
  return group.members.filter((win) => win.key !== group.active.key);
}

function openMenu(event: MouseEvent, slot: string): void {
  event.preventDefault();
  menu.value = { slot, x: event.clientX, y: event.clientY };
}

let pressTimer: number | null = null;
let pressPoint: { x: number; y: number } | null = null;

function clearPress(): void {
  if (pressTimer !== null) {
    window.clearTimeout(pressTimer);
    pressTimer = null;
  }
  pressPoint = null;
}

function onSlotPointerDown(event: PointerEvent, slot: string): void {
  if (event.pointerType !== "touch") return;
  const { clientX, clientY } = event;
  clearPress();
  pressPoint = { x: clientX, y: clientY };
  pressTimer = window.setTimeout(() => {
    pressTimer = null;
    pressPoint = null;
    menu.value = { slot, x: clientX, y: clientY };
  }, 480);
}

function onSlotPointerMove(event: PointerEvent): void {
  if (pressTimer === null || !pressPoint) return;
  if (Math.hypot(event.clientX - pressPoint.x, event.clientY - pressPoint.y) > 8) clearPress();
}

function closeMenu(): void {
  menu.value = null;
}

function restoreActive(): void {
  const group = menuSlot.value;
  if (group) floats.restore(group.active.key);
  closeMenu();
}

function restoreMember(key: string): void {
  floats.restore(key);
  closeMenu();
}

function stopSlot(): void {
  const group = menuSlot.value;
  if (group) floats.stop(group.active.key);
  closeMenu();
}

function resetFromMenu(): void {
  const group = menuSlot.value;
  if (group) floats.resetPosition(group.active.key);
  closeMenu();
}

onMounted(() => {
  window.addEventListener("click", closeMenu);
  window.addEventListener("pointerup", clearPress);
});

onBeforeUnmount(() => {
  window.removeEventListener("click", closeMenu);
  window.removeEventListener("pointerup", clearPress);
  clearPress();
});
</script>

<template>
  <div v-if="floats.dockSlots.length" class="plugin-dock">
    <div v-for="group in floats.dockSlots" :key="group.slot" class="dock-item">
      <button
        class="dock-slot"
        type="button"
        :class="{ playing: group.active.playing, video: group.active.kind === 'video', plugin: group.active.kind === 'plugin' }"
        :aria-label="group.active.title"
        :style="{ '--p': String(Math.round(((group.active.time || 0) / Math.max(group.active.duration || 0, 1)) * 100)) }"
        @click.stop="floats.restore(group.active.key)"
        @contextmenu.prevent.stop="openMenu($event, group.slot)"
        @pointerdown="onSlotPointerDown($event, group.slot)"
        @pointermove="onSlotPointerMove($event)"
      >
        <Icon :name="kindIcon(group.active)" :size="18" />
        <span v-if="group.active.kind !== 'plugin'" class="dock-dot" :class="{ paused: !group.active.playing }"></span>
      </button>
      <div class="dock-tip" role="tooltip">
        <span class="dock-kind">{{ kindLabel(group.active) }}</span>
        <strong>{{ group.active.title }}</strong>
        <span>{{ metaOf(group.active) }}</span>
        <span v-for="win in others(group.slot)" :key="win.key" class="dock-other">
          {{ kindLabel(win) }} · {{ metaOf(win) }}
        </span>
      </div>
    </div>
  </div>

  <Teleport to="body">
    <div v-if="menu && menuSlot" class="dock-menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" @click.stop>
      <button type="button" class="dock-menu-item" @click="restoreActive">
        <Icon name="chevron-down" :size="14" />{{ t("player.restore") }}
      </button>
      <button
        v-for="win in others(menuSlot.slot)"
        :key="win.key"
        type="button"
        class="dock-menu-item"
        @click="restoreMember(win.key)"
      >
        <Icon :name="kindIcon(win)" :size="15" />
        {{ kindLabel(win) }}{{ win.kind === "plugin" || win.playing ? "" : t("player.pausedShort") }}
      </button>
      <button type="button" class="dock-menu-item" @click="resetFromMenu">
        <Icon name="arrows-move" :size="14" />{{ t("player.resetPosition") }}
      </button>
      <button type="button" class="dock-menu-item danger" @click="stopSlot">
        <Icon name="x" :size="14" />{{ t("player.stop") }}
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.plugin-dock {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dock-item {
  position: relative;
  display: flex;
}

.dock-slot {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid #e0e7ff;
  border-radius: 11px;
  background: #eef2ff;
  color: #4f46e5;
  cursor: pointer;
  transition: transform 140ms cubic-bezier(0.2, 0.8, 0.2, 1), background-color 140ms ease, border-color 140ms ease;
}

.dock-slot.video {
  border-color: #dbeafe;
  background: #eff6ff;
  color: #0284c7;
}

.dock-slot:hover {
  transform: translateY(-1px);
  background: #e0e7ff;
}

.dock-slot.video:hover {
  background: #dbeafe;
}

.dock-slot.plugin {
  border-color: color-mix(in srgb, var(--accent, #d97706) 24%, #e7e5e4);
  background: color-mix(in srgb, var(--accent, #d97706) 10%, #fff);
  color: var(--accent, #b45309);
}

.dock-slot.plugin:hover {
  background: color-mix(in srgb, var(--accent, #d97706) 18%, #fff);
}

.dock-slot.video::before {
  content: "";
  position: absolute;
  inset: -4px;
  border-radius: 15px;
  background: conic-gradient(currentColor calc(var(--p, 0) * 1%), rgb(15 23 42 / 12%) 0);
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2px));
  pointer-events: none;
}

.dock-slot.playing::after {
  content: "";
  position: absolute;
  inset: -3px;
  border-radius: 13px;
  border: 2px solid color-mix(in srgb, #22c55e 45%, transparent);
  animation: dock-pulse 2s cubic-bezier(0.2, 0.8, 0.2, 1) infinite;
  pointer-events: none;
}

.dock-dot {
  position: absolute;
  right: -1px;
  bottom: -1px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #22c55e;
  box-shadow: 0 0 0 2px var(--surface, #fff);
}

.dock-dot.paused {
  background: #f59e0b;
}

@media (prefers-reduced-motion: reduce) {
  .dock-slot.playing::after {
    animation: none;
    opacity: 0.5;
  }
}

@keyframes dock-pulse {
  0% { opacity: 0.9; transform: scale(0.9); }
  70% { opacity: 0; transform: scale(1.15); }
  100% { opacity: 0; transform: scale(1.15); }
}

.dock-tip {
  position: absolute;
  top: 44px;
  left: -6px;
  display: grid;
  gap: 2px;
  min-width: 180px;
  max-width: 260px;
  padding: 8px 10px;
  border-radius: 10px;
  background: #0f172a;
  color: #e2e8f0;
  font-size: 11px;
  line-height: 1.4;
  box-shadow: 0 10px 24px rgb(15 23 42 / 25%);
  opacity: 0;
  visibility: hidden;
  transform: translateY(-3px);
  transition: opacity 120ms ease, transform 120ms ease;
  pointer-events: none;
  z-index: 46;
}

.dock-tip::before {
  content: "";
  position: absolute;
  top: -5px;
  left: 18px;
  width: 10px;
  height: 10px;
  background: #0f172a;
  transform: rotate(45deg);
}

.dock-tip strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: #f8fafc;
}

.dock-tip span {
  color: #94a3b8;
}

.dock-tip .dock-kind {
  color: #93c5fd;
  font-size: 10px;
  letter-spacing: 0.04em;
}

.dock-tip .dock-other {
  color: #cbd5e1;
  border-top: 1px solid #1e293b;
  padding-top: 3px;
  margin-top: 2px;
}

.dock-item:hover .dock-tip,
.dock-slot:focus-visible + .dock-tip {
  opacity: 1;
  visibility: visible;
  transform: translateY(0);
}

.dock-menu {
  position: fixed;
  z-index: 80;
  display: grid;
  min-width: 168px;
  padding: 6px;
  border-radius: 12px;
  border: 1px solid var(--border, #e2e8f0);
  background: var(--surface, #fff);
  box-shadow: 0 14px 34px rgb(15 23 42 / 18%);
}

.dock-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.dock-menu-item:hover {
  background: var(--surface-2, #f1f5f9);
}

.dock-menu-item.danger {
  color: #b91c1c;
}

.dock-menu-item.danger:hover {
  background: #fef2f2;
}

@media (prefers-reduced-motion: reduce) {
  .dock-slot.playing::after {
    animation: none;
  }
}
</style>
