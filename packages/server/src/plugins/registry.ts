import { readdir } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { PluginViewer } from "@carp2/shared";
import { getSetting, setSetting } from "../db/seed.js";
import type { Logger } from "../logger.js";
import { pluginClientEntry, pluginClientNav, readPluginManifest, type PluginManifest } from "./manifest.js";

const ENABLED_KEY = "plugins.enabled";

export type PluginStatus = "ready" | "loading" | "active" | "crashed" | "disabled" | "error";

export interface PluginRecord {
  id: string;
  dir: string;
  manifest?: PluginManifest;
  enabled: boolean;
  status: PluginStatus;
  errors: string[];
  updatedAt: string;
}

export interface PluginView {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  permissions: PluginManifest["permissions"];
  hasServer: boolean;
  hasClient: boolean;
  /** 清单是否声明了侧栏导航项。 */
  hasSidebarNav: boolean;
  preview?: PluginManifest["preview"];
  isolation: PluginManifest["isolation"];
  settings: PluginManifest["settings"];
  defaultEnabled: boolean;
  enabled: boolean;
  status: PluginStatus;
  errors: string[];
}

export interface PluginRegistryDeps {
  db: DatabaseSync;
  log: Logger;
  dir: string;
}

function readEnabled(db: DatabaseSync): Set<string> {
  const raw = getSetting(db, ENABLED_KEY);
  if (!raw) return new Set();
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

export class PluginRegistry {
  private readonly records = new Map<string, PluginRecord>();
  private scanning: Promise<void> | null = null;

  constructor(private readonly deps: PluginRegistryDeps) {}

  get dir(): string {
    return this.deps.dir;
  }

  /** 重新扫描插件目录；并发调用会合并到同一次扫描。 */
  scan(): Promise<void> {
    this.scanning ??= this.doScan().finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  private async doScan(): Promise<void> {
    const enabled = readEnabled(this.deps.db);
    const knownRaw = getSetting(this.deps.db, "plugins.known");
    let known: string[] = [];
    try {
      const parsed = knownRaw ? (JSON.parse(knownRaw) as unknown) : [];
      if (Array.isArray(parsed)) known = parsed.filter((id): id is string => typeof id === "string");
    } catch {
      known = [];
    }
    const firstScan = known.length === 0;
    const { log } = this.deps;
    let entries: string[];
    try {
      entries = await readdir(this.deps.dir);
    } catch (err) {
      log.warn(`插件目录不可读：${this.deps.dir}`, err);
      this.records.clear();
      return;
    }

    const next = new Map<string, PluginRecord>();
    for (const name of entries.sort()) {
      const dir = path.join(this.deps.dir, name);
      const result = await readPluginManifest(dir);
      if (!result.manifest) {
        // 没有可解析清单的目录也可能是随手的杂物，只记录有 plugin.json 的错误项。
        if (result.errors.some((item) => !item.startsWith("缺少 plugin.json"))) {
          next.set(name, {
            id: name,
            dir,
            enabled: false,
            status: "error",
            errors: result.errors,
            updatedAt: new Date().toISOString(),
          });
          log.warn(`插件 ${name} 校验失败`, result.errors);
        }
        continue;
      }
      const isEnabled = enabled.has(result.manifest.id);
      const prev = this.records.get(result.manifest.id);
      // 目录没变时保留运行态，避免重新扫描把 active 插件打回 ready。
      const keepStatus =
        prev?.manifest?.version === result.manifest.version &&
        prev.dir === dir &&
        (prev.status === "active" || prev.status === "loading" || prev.status === "crashed");
      next.set(result.manifest.id, {
        id: result.manifest.id,
        dir,
        manifest: result.manifest,
        enabled: isEnabled,
        status: keepStatus ? prev.status : isEnabled ? "ready" : "disabled",
        errors: keepStatus ? prev.errors : [],
        updatedAt: new Date().toISOString(),
      });
    }
    // 升级场景：新版包里新增的 defaultEnabled 插件默认启用一次；之后用户手动关闭不会反复打开。
    if (!firstScan) {
      for (const record of next.values()) {
        if (!record.manifest?.defaultEnabled) continue;
        if (known.includes(record.id) || enabled.has(record.id)) continue;
        enabled.add(record.id);
        record.enabled = true;
        record.status = "ready";
        log.info(`新插件默认启用：${record.id}`);
      }
    }
    setSetting(this.deps.db, ENABLED_KEY, JSON.stringify([...enabled].sort()));
    const manifestIds = [...next.values()]
      .filter((record) => record.manifest)
      .map((record) => record.id)
      .sort();
    setSetting(this.deps.db, "plugins.known", JSON.stringify(manifestIds));

    this.records.clear();
    for (const [id, record] of next) this.records.set(id, record);
    log.info(`插件扫描完成：${this.records.size} 个`);
  }

  list(): PluginView[] {
    return [...this.records.values()]
      .map((record) => this.toView(record))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  viewOf(id: string): PluginView | undefined {
    const record = this.records.get(id);
    return record ? this.toView(record) : undefined;
  }

  /** 已启用插件中带前端入口的清单，供外壳注入。 */
  enabledClients(): PluginManifest[] {
    return [...this.records.values()]
      .filter((record) => record.manifest && record.enabled && pluginClientEntry(record.manifest))
      .map((record) => record.manifest as PluginManifest);
  }

  /** 已启用插件声明的查看器（供预览能力协商）。 */
  /** 清单里标记 defaultEnabled 且有效的插件 id。 */
  defaultEnabledIds(): string[] {
    return [...this.records.values()]
      .filter((record) => record.manifest?.defaultEnabled && !record.errors.length)
      .map((record) => record.id)
      .sort();
  }

  enabledViewers(): PluginViewer[] {
    const out: PluginViewer[] = [];
    for (const record of this.records.values()) {
      if (!record.manifest || !record.enabled) continue;
      const settings = this.settingsValues(record.manifest.id);
      for (const viewer of record.manifest.viewers) {
        if (viewer.setting && settings[viewer.setting] === false) continue;
        out.push({
          pluginId: record.manifest.id,
          id: viewer.id,
          label: viewer.label,
          ext: viewer.ext,
          entry: viewer.entry,
          priority: viewer.priority,
          setting: viewer.setting,
          surface: viewer.surface,
          float: viewer.float,
          limits: viewer.limits,
        });
      }
    }
    return out.sort((a, b) => b.priority - a.priority || a.pluginId.localeCompare(b.pluginId));
  }

  find(id: string): PluginRecord | undefined {
    return this.records.get(id);
  }

  listRecords(): PluginRecord[] {
    return [...this.records.values()];
  }

  /** 运行期状态由插件宿主写入，不落库。 */
  setStatus(id: string, status: PluginStatus, error?: string): void {
    const record = this.records.get(id);
    if (!record) return;
    record.status = status;
    if (error !== undefined) record.errors = [error];
    else if (status !== "error") record.errors = [];
    record.updatedAt = new Date().toISOString();
  }

  /** 插件设置：缺失项用清单默认值补齐。 */
  settingsValues(id: string): Record<string, unknown> {
    const record = this.records.get(id);
    if (!record?.manifest) return {};
    const values: Record<string, unknown> = {};
    for (const setting of record.manifest.settings) {
      const raw = getSetting(this.deps.db, `plugin.${id}.${setting.key}`);
      if (raw === null) {
        values[setting.key] = setting.default;
        continue;
      }
      try {
        values[setting.key] = JSON.parse(raw) as unknown;
      } catch {
        values[setting.key] = setting.default;
      }
    }
    return values;
  }

  saveSettings(id: string, input: Record<string, unknown>): Record<string, unknown> {
    const record = this.records.get(id);
    if (!record?.manifest) throw new Error("plugin_not_found");
    const known = new Set(record.manifest.settings.map((setting) => setting.key));
    for (const key of Object.keys(input)) {
      if (!known.has(key)) throw new Error(`清单未声明设置项：${key}`);
    }
    for (const setting of record.manifest.settings) {
      if (!(setting.key in input)) continue;
      const value = input[setting.key];
      if (typeof value !== (setting.type === "select" ? "string" : setting.type)) {
        throw new Error(`设置项 ${setting.key} 类型应为 ${setting.type}`);
      }
      if (setting.type === "select" && setting.options && !setting.options.some((item) => item.value === value)) {
        throw new Error(`设置项 ${setting.key} 不是有效选项`);
      }
      setSetting(this.deps.db, `plugin.${id}.${setting.key}`, JSON.stringify(value));
    }
    return this.settingsValues(id);
  }

  setEnabled(id: string, enabled: boolean, actorId: number): PluginView {
    const record = this.records.get(id);
    if (!record) throw new Error("plugin_not_found");
    if (!record.manifest) throw new Error("plugin_invalid");

    const current = readEnabled(this.deps.db);
    if (enabled) current.add(id);
    else current.delete(id);
    setSetting(this.deps.db, ENABLED_KEY, JSON.stringify([...current].sort()));

    record.enabled = enabled;
    // 崩溃后被自动禁用时保留 crashed 状态，方便后台看清原因。
    record.status = enabled ? "ready" : record.status === "crashed" ? "crashed" : "disabled";
    record.updatedAt = new Date().toISOString();
    // 审计里的操作者可能已不存在（测试或历史数据），此时按 NULL 记录，避免外键失败。
    const actor = this.deps.db.prepare("SELECT id FROM users WHERE id = ?").get(actorId);
    this.deps.db
      .prepare("INSERT INTO audit_log (user_id, action, target, detail) VALUES (?, ?, ?, ?)")
      .run(
        actor ? actorId : null,
        enabled ? "plugin.enable" : "plugin.disable",
        id,
        JSON.stringify({ version: record.manifest.version }),
      );
    return this.toView(record);
  }

  /** 从注册表与启用列表中移除（目录由调用方负责移动）。 */
  remove(id: string): void {
    this.records.delete(id);
    const current = readEnabled(this.deps.db);
    if (current.delete(id)) {
      setSetting(this.deps.db, ENABLED_KEY, JSON.stringify([...current].sort()));
    }
  }

  private toView(record: PluginRecord): PluginView {
    const manifest = record.manifest;
    return {
      id: record.id,
      name: manifest?.name ?? record.id,
      version: manifest?.version ?? "0.0.0",
      description: manifest?.description,
      author: manifest?.author,
      permissions: manifest?.permissions ?? [],
      hasServer: Boolean(manifest?.server),
      hasClient: Boolean(manifest && pluginClientEntry(manifest)),
      hasSidebarNav: Boolean(manifest && pluginClientNav(manifest).some((nav) => nav.placement === "sidebar")),
      preview: manifest?.preview,
      isolation: manifest?.isolation ?? "process",
      settings: manifest?.settings ?? [],
      defaultEnabled: manifest?.defaultEnabled ?? false,
      enabled: record.enabled,
      status: record.status,
      errors: record.errors,
    };
  }
}

export function createPluginRegistry(deps: PluginRegistryDeps): PluginRegistry {
  return new PluginRegistry(deps);
}
