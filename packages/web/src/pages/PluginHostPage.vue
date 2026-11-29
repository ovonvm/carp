<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const id = computed(() => String(route.params.id ?? ""));
const page = computed(() => {
  const raw = route.params.page;
  return Array.isArray(raw) ? raw.join("/") : String(raw ?? "");
});
const src = computed(() => `/plugin-client/${encodeURIComponent(id.value)}/${page.value}`);
</script>

<template>
  <div class="plugin-page">
    <div class="plugin-page-head">
      <button class="btn btn-ghost" type="button" @click="router.push('/files')">← {{ t("preview.back") }}</button>
      <p class="plugin-page-title">{{ t("nav.plugins") }} · {{ id }}</p>
    </div>
    <iframe class="plugin-frame" :src="src" :title="`${t('nav.plugins')} ${id}`" allowfullscreen />
  </div>
</template>
