<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { apiGet } from "../api";
import { formatSize } from "../lib/format";

interface Usage {
  usedBytes: number;
  files: number;
  quotaBytes: number;
  percent: number;
}

const { t } = useI18n();
const usage = ref<Usage | null>(null);

onMounted(async () => {
  try {
    usage.value = await apiGet<Usage>("/api/me/usage");
  } catch {
    usage.value = null;
  }
});
</script>

<template>
  <div v-if="usage" class="usage-card">
    <div class="usage-head">
      <span>{{ t("common.usage") }}</span>
      <span class="muted">{{ formatSize(usage.usedBytes) }} / {{ formatSize(usage.quotaBytes) }}</span>
    </div>
    <div class="usage-track" role="progressbar" :aria-valuenow="usage.percent" aria-valuemin="0" aria-valuemax="100">
      <span class="usage-fill" :class="{ warn: usage.percent >= 90 }" :style="{ width: `${usage.percent}%` }" />
    </div>
    <p class="field-hint">{{ t("common.usageFiles", { files: usage.files, percent: usage.percent }) }}</p>
  </div>
</template>
