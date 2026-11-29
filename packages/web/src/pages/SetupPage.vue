<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import type { SessionUser } from "@carp2/shared";
import { apiPost } from "../api";
import { readBoot } from "../boot";
import { readBrand } from "../brand";
import { useSession } from "../stores/session";

const { t } = useI18n();
const session = useSession();
const router = useRouter();
const brand = readBrand();
const boot = readBoot();

const username = ref("");
const password = ref("");
const confirm = ref("");
const setupToken = ref("");
const error = ref("");
const busy = ref(false);

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = "";
  if (password.value !== confirm.value) {
    error.value = t("auth.passwordMismatch");
    return;
  }
  busy.value = true;
  try {
    const data = await apiPost<{ user: SessionUser; csrfToken: string }>("/api/setup", {
      username: username.value.trim(),
      password: password.value,
      setupToken: setupToken.value,
    });
    session.apply({ user: data.user, csrfToken: data.csrfToken, setupRequired: false });
    await session.refresh();
    await router.push({ name: "files" });
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("auth.setupFailed");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="auth-wrap">
    <div class="auth-card">
      <div class="auth-head">
        <span class="pill">{{ t("auth.setupPill") }}</span>
        <h1>{{ t("auth.setupTitle") }}</h1>
        <p>{{ t("auth.setupLead", { name: brand.siteName || "本站" }) }}</p>
      </div>

      <form class="form" @submit.prevent="submit">
        <label class="field">
          <span class="field-label">{{ t("auth.username") }}</span>
          <input v-model="username" class="input" name="username" autocomplete="username" autofocus required />
          <span class="field-hint">{{ t("auth.usernameHint") }}</span>
        </label>
        <label v-if="boot.setupTokenRequired" class="field">
          <span class="field-label">{{ t("auth.setupToken") }}</span>
          <input
            v-model="setupToken"
            class="input"
            name="setup-token"
            autocomplete="off"
            required
          />
          <span class="field-hint">{{ t("auth.setupTokenHint") }}</span>
        </label>
        <label class="field">
          <span class="field-label">{{ t("auth.password") }}</span>
          <input
            v-model="password"
            class="input"
            type="password"
            name="new-password"
            autocomplete="new-password"
            required
          />
          <span class="field-hint">{{ t("auth.passwordHint") }}</span>
        </label>
        <label class="field">
          <span class="field-label">{{ t("auth.confirmPassword") }}</span>
          <input
            v-model="confirm"
            class="input"
            type="password"
            name="confirm-password"
            autocomplete="new-password"
            required
          />
        </label>

        <p v-if="error" class="alert" role="alert">{{ error }}</p>

        <button class="btn btn-primary btn-block" type="submit" :disabled="busy">
          {{ busy ? t("auth.setupSubmitting") : t("auth.setupSubmit") }}
        </button>
      </form>
    </div>
  </section>
</template>
