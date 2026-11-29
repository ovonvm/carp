<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    name: string;
    size?: number | string;
    strokeWidth?: number | string;
  }>(),
  { size: 16, strokeWidth: 1.8 },
);

const sources = import.meta.glob("../assets/icons/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const aliases: Record<string, string> = {
  files: "folder",
  chevron: "chevron-down",
  account: "user",
  brand: "palette",
  plugins: "plug",
  tasks: "list-check",
  audit: "file-text",
  menu: "menu-2",
  close: "x",
  info: "info-circle",
};

const markup = computed(() => {
  const name = aliases[props.name] ?? props.name;
  const match = Object.keys(sources).find((key) => key.endsWith(`/${name}.svg`));
  if (!match) return "";
  return sources[match]
    .replace(/width="24"/, `width="${props.size}"`)
    .replace(/height="24"/, `height="${props.size}"`)
    .replace(/stroke-width="2"/, `stroke-width="${props.strokeWidth}"`);
});
</script>

<template>
  <span class="ui-icon" aria-hidden="true" v-html="markup" />
</template>

<style scoped>
.ui-icon {
  display: inline-flex;
  flex: 0 0 auto;
  line-height: 0;
}
.ui-icon :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
