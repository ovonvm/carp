<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { VERSION, type BrandPublic } from "@carp2/shared";

const props = defineProps<{ brand: BrandPublic }>();
const { locale } = useI18n();

const text = computed(() => (locale.value === "en" ? props.brand.footerEn : props.brand.footer).trim());
const links = computed(() => props.brand.footerLinks ?? []);
</script>

<template>
  <footer class="app-footer site-footer">
    <span v-if="text" class="site-footer-text">{{ text }}</span>
    <template v-if="links.length">
      <span v-if="text" class="site-footer-sep" aria-hidden="true">·</span>
      <a
        v-for="(link, index) in links"
        :key="`${link.url}-${index}`"
        class="site-footer-link"
        :href="link.url"
        target="_blank"
        rel="noopener noreferrer"
      >{{ link.label || link.url }}</a>
    </template>
    <span class="site-footer-version">v{{ VERSION }}</span>
  </footer>
</template>
