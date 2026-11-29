import { reactive } from "vue";
import type { PluginClientBoot } from "@carp2/shared";
import { noticeDialog } from "../lib/dialog";
import { registerSkin, unregisterSkinsForPlugin, type SkinDef } from "../lib/skins";

/** 插件注册到文件页右键菜单的条目。 */
export interface PluginMenuItem {
  pluginId: string;
  label: string;
  action: (ctx: PluginActionContext) => unknown;
}

export interface PluginActionContext {
  pluginId: string;
  /** 当前选中的相对路径（右键空白处为空数组）。 */
  selection: string[];
  /** 当前目录（相对路径，根目录为 ""）。 */
  currentPath: string;
  /** 调用本插件的服务端路由：/p/<id>/<path>。 */
  http: (path: string, init?: RequestInit) => Promise<unknown>;
  alert: (message: string) => Promise<void>;
}

export const pluginMenus = reactive<{ files: PluginMenuItem[] }>({ files: [] });

interface PluginClientModule {
  install?: (api: PluginApi) => unknown;
  default?: (api: PluginApi) => unknown;
}

interface PluginApi {
  pluginId: string;
  version: string;
  http: (path: string, init?: RequestInit) => Promise<unknown>;
  menu: { register: (where: string, item: { label: string; action: PluginMenuItem["action"] }) => void };
  alert: (message: string) => Promise<void>;
  /** 本插件设置当前值（由启动数据注入）。 */
  settings: Record<string, unknown>;
  theme?: { register: (def: Omit<SkinDef, "builtin" | "pluginId">) => void };
}

const disposers = new Map<string, unknown>();

export function pluginHttp(pluginId: string, path: string, init: RequestInit = {}): Promise<unknown> {
  return fetch(`/p/${pluginId}${path}`, {
    credentials: "same-origin",
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  }).then(async (res) => {
    const payload = (await res.json().catch(() => null)) as
      | { ok?: boolean; data?: unknown; error?: { message?: string } }
      | null;
    if (!res.ok || !payload?.ok) {
      throw new Error(payload?.error?.message ?? `插件请求失败（${res.status}）`);
    }
    return payload.data;
  });
}

const MODULE_ENTRY_RE = /\.(?:mjs|js)$/i;

/**
 * 只有 JS 模块入口才需要 import()。
 * `{ entry, nav }` 写法里 entry 通常是 .html（iframe 页面型插件），
 * 由 `/plugin/<id>/<page>` 以 iframe 打开，不参与模块加载。
 */
export function isModuleClientEntry(clientUrl: string): boolean {
  const path = clientUrl.split("?")[0]?.split("#")[0] ?? "";
  return MODULE_ENTRY_RE.test(path);
}

/** 按首屏下发的 plugins 数组加载插件前端入口。 */
export async function loadPlugins(plugins: PluginClientBoot[]): Promise<void> {
  for (const plugin of plugins) {
    if (disposers.has(plugin.id)) continue;
    if (!isModuleClientEntry(plugin.clientUrl)) continue;
    try {
      const module = (await import(/* @vite-ignore */ plugin.clientUrl)) as PluginClientModule;
      const install = module.install ?? module.default;
      if (typeof install !== "function") continue;
      const api: PluginApi = {
        pluginId: plugin.id,
        version: plugin.version,
        http: (path, init) => pluginHttp(plugin.id, path, init),
        menu: {
          register(where, item) {
            if (where !== "file" && where !== "files.context") return;
            pluginMenus.files.push({ pluginId: plugin.id, label: item.label, action: item.action });
          },
        },
        alert: (message) => noticeDialog(message),
        settings: plugin.settings ?? {},
      };
      if (plugin.permissions.includes("ui:style")) {
        api.theme = {
          register(def) {
            registerSkin({ ...def, pluginId: plugin.id });
          },
        };
      }
      disposers.set(plugin.id, await Promise.resolve(install(api)));
    } catch (err) {
      console.warn(`插件 ${plugin.id} 前端加载失败`, err);
    }
  }
}

/** 停用插件时移除它的菜单条目并调用卸载函数；供管理页刷新后使用。 */
export function unloadPlugins(): void {
  pluginMenus.files.splice(0, pluginMenus.files.length);
  for (const pluginId of disposers.keys()) unregisterSkinsForPlugin(pluginId);
  disposers.clear();
}
