<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import Icon from "./Icon.vue";

const props = withDefaults(
  defineProps<{ total: number; page: number; pageSize?: number }>(),
  { pageSize: 20 },
);
const emit = defineEmits<{ change: [page: number] }>();
const { t } = useI18n();

const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)));
const canPrev = computed(() => props.page > 1);
const canNext = computed(() => props.page < pages.value);
const items = computed<(number | "...")[]>(() => {
  const total = pages.value;
  const current = props.page;
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const wanted = new Set(
    [1, total, current - 1, current, current + 1].filter((value) => value >= 1 && value <= total),
  );
  const numbers = [...wanted].sort((a, b) => a - b);
  const result: (number | "...")[] = [];
  for (const [index, number] of numbers.entries()) {
    const previous = numbers[index - 1];
    if (previous !== undefined && number - previous > 1) result.push("...");
    result.push(number);
  }
  return result;
});

const jump = ref("");

function go(page: number): void {
  if (page < 1 || page > pages.value || page === props.page) return;
  emit("change", page);
}

function jumpTo(): void {
  const value = Number.parseInt(jump.value, 10);
  jump.value = "";
  if (!Number.isFinite(value)) return;
  go(Math.min(Math.max(value, 1), pages.value));
}
</script>

<template>
  <div class="pager">
    <span>{{ t("common.pageInfo", { total, page, pages }) }}</span>
    <div class="pager-actions">
      <button class="btn btn-ghost btn-sm" type="button" :disabled="!canPrev" @click="go(page - 1)">
        <Icon name="chevron-left" :size="14" />{{ t("common.prevPage") }}
      </button>
      <span class="pager-pages">
        <template v-for="(item, index) in items" :key="index">
          <span v-if="item === '...'" class="pager-gap">…</span>
          <button
            v-else
            class="btn btn-ghost btn-sm pager-page"
            :class="{ active: item === page }"
            type="button"
            @click="go(item)"
          >{{ item }}</button>
        </template>
      </span>
      <button class="btn btn-ghost btn-sm" type="button" :disabled="!canNext" @click="go(page + 1)">
        {{ t("common.nextPage") }}<Icon name="chevron-right" :size="14" />
      </button>
      <label class="pager-jump">
        <span>{{ t("common.jumpTo") }}</span>
        <input
          v-model="jump"
          class="input pager-jump-input"
          type="number"
          min="1"
          :max="pages"
          :placeholder="String(page)"
          @keydown.enter.prevent="jumpTo"
        />
        <button class="btn btn-ghost btn-sm" type="button" @click="jumpTo">{{ t("common.jumpGo") }}</button>
      </label>
    </div>
  </div>
</template>
