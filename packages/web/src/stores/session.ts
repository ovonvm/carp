import { computed, ref } from "vue";
import { defineStore } from "pinia";
import type { Permission, SessionUser } from "@carp2/shared";
import { apiGet, apiPost, setCsrfToken } from "../api";
import { readBoot } from "../boot";

interface MePayload {
  user: SessionUser;
  csrfToken: string;
  permissions: Permission[];
}

export const useSession = defineStore("session", () => {
  const boot = readBoot();
  const user = ref<SessionUser | null>(boot.user);
  const permissions = ref<Permission[]>(boot.permissions);
  const setupRequired = ref(boot.setupRequired);
  setCsrfToken(boot.csrfToken);

  const isLoggedIn = computed(() => user.value !== null);
  const isSuper = computed(() => user.value?.isSuper ?? false);

  function can(permission: Permission): boolean {
    return isSuper.value || permissions.value.includes(permission);
  }

  function apply(data: { user?: SessionUser | null; csrfToken?: string | null; setupRequired?: boolean }): void {
    if (data.user !== undefined) user.value = data.user;
    if (data.csrfToken !== undefined) setCsrfToken(data.csrfToken);
    if (data.setupRequired !== undefined) setupRequired.value = data.setupRequired;
  }

  /** 登录/初始化后刷新权限，保证前端按最新角色渲染。 */
  async function refresh(): Promise<void> {
    const me = await apiGet<MePayload>("/api/auth/me");
    user.value = me.user;
    permissions.value = me.permissions;
    setCsrfToken(me.csrfToken);
  }

  async function login(username: string, password: string, totp?: string): Promise<void> {
    const data = await apiPost<{ user: SessionUser; csrfToken: string }>("/api/auth/login", {
      username,
      password,
      totp: totp || undefined,
    });
    apply({ user: data.user, csrfToken: data.csrfToken });
    await refresh();
  }

  /** 自助注册：成功后直接进入登录态。 */
  async function register(payload: {
    username?: string;
    email?: string;
    phone?: string;
    password: string;
  }): Promise<void> {
    const data = await apiPost<{ user: SessionUser; csrfToken: string }>("/api/auth/register", payload);
    apply({ user: data.user, csrfToken: data.csrfToken });
    await refresh();
  }

  async function logout(): Promise<void> {
    await apiPost("/api/auth/logout");
    apply({ user: null, csrfToken: null });
    permissions.value = [];
  }

  return { user, permissions, setupRequired, isLoggedIn, isSuper, can, apply, refresh, login, register, logout };
});
