<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { dialog, settleDialog } from "../lib/dialog";

const { t } = useI18n();
const input = ref<HTMLInputElement | null>(null);
const dialogEl = ref<HTMLElement | null>(null);
let lastActive: HTMLElement | null = null;

function focusable(): HTMLElement[] {
  const root = dialogEl.value;
  if (!root) return [];
  return Array.from(
    root.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'),
  ).filter((el) => !el.hasAttribute("disabled"));
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    settleDialog(null);
    return;
  }
  if (event.key !== "Tab") return;
  const items = focusable();
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function onMaskClick(): void {
  // 重命名/新建文件夹等输入框，点遮罩不关闭，避免误触丢失输入。
  if (dialog.kind === "prompt") return;
  settleDialog(null);
}

watch(
  () => dialog.open,
  async (open) => {
    if (open) {
      lastActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      document.addEventListener("keydown", onKeydown);
      await nextTick();
      if (dialog.kind === "prompt") {
        const el = input.value;
        el?.focus();
        if (el) {
          if (dialog.select === "stem") {
            const dot = el.value.lastIndexOf(".");
            el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
          } else {
            el.select();
          }
        }
      } else {
        focusable()[0]?.focus();
      }
      return;
    }
    document.removeEventListener("keydown", onKeydown);
    lastActive?.focus();
  },
);

function confirm(): void {
  settleDialog(dialog.kind === "prompt" ? dialog.value.trim() : true);
}
</script>

<template>
  <Teleport to="body">
    <div v-if="dialog.open" class="dialog-mask" @click.self="onMaskClick">
      <div ref="dialogEl" class="dialog" role="dialog" aria-modal="true" tabindex="-1" :aria-label="dialog.title">
        <h3>{{ dialog.title }}</h3>
        <p v-if="dialog.message" class="dialog-msg">{{ dialog.message }}</p>
        <label v-if="dialog.kind === 'prompt'" class="field">
          <span>{{ dialog.label }}</span>
          <input
            ref="input"
            v-model="dialog.value"
            @keydown.enter.prevent="confirm"
          />
        </label>
        <div v-if="dialog.kind === 'choice'" class="dialog-actions vertical">
          <button
            v-for="choice in dialog.choices"
            :key="choice.value"
            class="btn"
            :class="{ ghost: choice.value === 'skip', danger: choice.danger }"
            type="button"
            @click="settleDialog(choice.value)"
          >
            {{ choice.label }}
          </button>
        </div>
        <div v-else class="dialog-actions">
          <button
            v-if="dialog.kind !== 'notice'"
            class="btn btn-ghost"
            type="button"
            @click="settleDialog(null)"
          >
            {{ t("dialog.cancel") }}
          </button>
          <button class="btn" :class="{ danger: dialog.danger }" type="button" @click="confirm">
            {{ dialog.confirmText || t(dialog.kind === "notice" ? "dialog.ok" : "dialog.confirm") }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
