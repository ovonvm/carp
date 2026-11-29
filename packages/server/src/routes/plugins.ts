import type { AppDeps } from "../context.js";
import { requireAuth, requireCsrf, requireSuper } from "../http/auth.js";
import { pageSlice, readPage } from "../http/pagination.js";
import type { Router } from "../http/router.js";
import { HttpError, sendOk } from "../http/respond.js";
import type { PluginRegistry } from "../plugins/registry.js";
import { installPluginZipDetailed, removePlugin, MAX_PLUGIN_ZIP_BYTES } from "../plugins/install.js";
import { readRawBody } from "../http/body.js";
import {
  ensureSidebarVisible,
  readSidebarOrder,
  readSidebarVisibleIds,
  writeSidebarOrder,
  writeSidebarVisibleIds,
} from "../plugins/sidebar.js";
import { writeAudit } from "../audit.js";

function requirePlugin(deps: AppDeps, id: string): void {
  const record = deps.plugins.find(id);
  if (!record) throw new HttpError(404, "not_found", `插件不存在：${id}`);
  if (!record.manifest) throw new HttpError(400, "bad_request", `插件清单无效：${id}`);
}

function toggle(
  deps: AppDeps,
  id: string,
  enabled: boolean,
  actorId: number,
): ReturnType<PluginRegistry["setEnabled"]> {
  requirePlugin(deps, id);
  try {
    return deps.plugins.setEnabled(id, enabled, actorId);
  } catch (err) {
    const code = err instanceof Error ? err.message : "";
    if (code === "plugin_not_found") throw new HttpError(404, "not_found", `插件不存在：${id}`);
    throw new HttpError(400, "bad_request", `插件无法切换：${id}`);
  }
}

export function registerPluginRoutes(router: Router, deps: AppDeps): void {
  const sidebarCandidates = () =>
    deps.plugins.list().map((plugin) => ({ id: plugin.id, sidebar: plugin.hasSidebarNav }));

  router.get("/api/plugins", ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    const visible = readSidebarVisibleIds(deps.db, sidebarCandidates());
    const page = pageSlice(
      deps.plugins.list().map((plugin) => ({ ...plugin, sidebarVisible: visible.has(plugin.id) })),
      readPage(url),
    );
    sendOk(res, {
      plugins: page.items,
      total: page.total,
      page: page.page,
      pageSize: page.pageSize,
      sidebarOrder: readSidebarOrder(deps.db, sidebarCandidates()),
    });
  });

  // 每个插件单独控制是否在左侧插件栏显示；只对声明了 sidebar 导航的插件有意义。
  router.put("/api/plugins/:id/sidebar", ({ req, res, params, body, ip }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    const id = params.id ?? "";
    const plugin = deps.plugins.viewOf(id);
    if (!plugin) throw new HttpError(404, "not_found", `插件不存在：${id}`);
    if (!plugin.hasSidebarNav) throw new HttpError(400, "bad_request", `插件没有侧栏入口：${id}`);
    const visible = (body as { visible?: unknown } | undefined)?.visible;
    if (typeof visible !== "boolean") throw new HttpError(400, "bad_request", "visible 必须是布尔值");
    const ids = readSidebarVisibleIds(deps.db, sidebarCandidates());
    if (visible) ids.add(id);
    else ids.delete(id);
    writeSidebarVisibleIds(deps.db, ids);
    writeAudit(deps.db, {
      action: "plugin.sidebar",
      userId: auth.user.id,
      target: id,
      ip,
      detail: { visible },
    });
    sendOk(res, { visible });
  });

  // 侧栏插件拖拽排序：保存所有插件 id 的顺序，前端按此顺序渲染快捷入口。
  router.put("/api/plugins/order", ({ req, res, body, ip }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    const ids = (body as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(ids) || ids.some((item) => typeof item !== "string")) {
      throw new HttpError(400, "bad_request", "ids 必须是字符串数组");
    }
    const known = new Set(deps.plugins.list().map((plugin) => plugin.id));
    const unknown = ids.filter((id) => !known.has(id as string));
    if (unknown.length > 0) throw new HttpError(400, "bad_request", `未知插件：${unknown.join(", ")}`);
    writeSidebarOrder(deps.db, ids as string[]);
    writeAudit(deps.db, {
      action: "plugin.order",
      userId: auth.user.id,
      ip,
      detail: { ids },
    });
    sendOk(res, { ids });
  });

  router.post("/api/plugins/scan", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    await deps.plugins.scan();
    await deps.pluginHost.syncAll();
    sendOk(res, { plugins: deps.plugins.list() });
  });

  for (const [action, enabled] of [
    ["enable", true],
    ["disable", false],
  ] as const) {
    router.post(`/api/plugins/:id/${action}`, async ({ req, res, params, ip }) => {
      const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
      requireCsrf(req, auth);
      requireSuper(auth);
      const id = params.id ?? "";
      toggle(deps, id, enabled, auth.user.id);
      if (enabled) {
        await deps.pluginHost.load(id);
        if (ensureSidebarVisible(deps.db, sidebarCandidates(), id)) {
          writeAudit(deps.db, {
            action: "plugin.sidebar",
            userId: auth.user.id,
            target: id,
            ip,
            detail: { visible: true, auto: true },
          });
        }
      } else {
        await deps.pluginHost.unload(id);
      }
      sendOk(res, { plugin: deps.plugins.viewOf(id) });
    });
  }

  // 插件设置：清单里声明的 key 才能在后台修改。
  router.get("/api/plugins/:id/settings", ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    const id = params.id ?? "";
    const record = deps.plugins.find(id);
    if (!record) throw new HttpError(404, "not_found", `插件不存在：${id}`);
    sendOk(res, {
      values: deps.plugins.settingsValues(id),
      schema: record.manifest?.settings ?? [],
    });
  });

  router.put("/api/plugins/:id/settings", async ({ req, res, params, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    const id = params.id ?? "";
    if (!deps.plugins.find(id)) throw new HttpError(404, "not_found", `插件不存在：${id}`);
    const input = (body ?? {}) as { settings?: unknown };
    const values = input.settings;
    if (!values || typeof values !== "object") {
      throw new HttpError(400, "bad_request", "settings 必须是对象");
    }
    try {
      deps.plugins.saveSettings(id, values as Record<string, unknown>);
    } catch (err) {
      throw new HttpError(400, "bad_request", (err as Error).message);
    }
    // 插件设置通过 workerData 注入，改动后重启实例让它生效。
    await deps.pluginHost.unload(id);
    await deps.pluginHost.load(id);
    sendOk(res, { values: deps.plugins.settingsValues(id) });
  });

  const installOptions = () => ({
    tmpDir: deps.tmpDir,
    pluginsDir: deps.pluginsDir,
    pluginTrashDir: deps.pluginTrashDir,
    registry: deps.plugins,
    host: {
      unload: (id: string) => deps.pluginHost.unload(id),
      load: (id: string) => deps.pluginHost.load(id),
    },
    log: deps.log,
  });

  router.post("/api/plugins/install", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    const zip = await readRawBody(req, MAX_PLUGIN_ZIP_BYTES);
    const url = new URL(req.url ?? "/", "http://localhost");
    const allowDowngrade = url.searchParams.get("downgrade") === "1";
    const { view, action } = await installPluginZipDetailed(installOptions(), zip, {
      allowDowngrade,
    });
    const auditAction =
      action === "install" ? "plugin.install" : action === "upgrade" ? "plugin.upgrade" : "plugin.downgrade";
    deps.db
      .prepare("INSERT INTO audit_log (user_id, action, target, detail) VALUES (?, ?, ?, ?)")
      .run(auth.user.id, auditAction, view.id, JSON.stringify({ version: view.version }));
    sendOk(res, { plugin: view, action }, 201);
  });

  router.delete("/api/plugins/:id", async ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    requireSuper(auth);
    const id = params.id ?? "";
    await removePlugin(installOptions(), id);
    deps.db
      .prepare("INSERT INTO audit_log (user_id, action, target, detail) VALUES (?, ?, ?, ?)")
      .run(auth.user.id, "plugin.delete", id, "{}");
    sendOk(res, { deleted: true, id });
  });

  // 外壳注入用：只暴露已启用且带前端入口的插件。
  router.get("/api/plugins/enabled", ({ req, res }) => {
    requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    sendOk(res, {
      plugins: deps.plugins.enabledClients().map((manifest) => ({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        client: manifest.client,
        assets: manifest.assets ?? null,
        permissions: manifest.permissions,
      })),
    });
  });
}
