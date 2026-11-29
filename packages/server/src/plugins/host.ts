import { fork, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "../logger.js";
import { CapabilityError, executeCapability, type CapabilityScope } from "./capabilities.js";
import type { PluginManifest } from "./manifest.js";
import type { PluginRecord, PluginRegistry } from "./registry.js";
import { RUNTIME_SOURCE } from "./runtime-source.js";

/**
 * 服务端插件运行在独立子进程里，用 Node 24 的权限模型约束：
 * - 只能读自己的插件目录和运行时目录；
 * - 只能写 data/plugins/<id>/；
 * - 用户文件必须通过 ctx.fs 走宿主能力层（路径按当前登录用户根目录校验）。
 *
 * 运行时源码在首次启动时写到 data/plugins/.runtime/，这样 tsx/vitest/构建产物
 * 三种运行方式拿到的都是同一份代码，不需要构建步骤复制 .mjs 文件。
 */

export type RuntimeState = "loading" | "active" | "crashed" | "stopped";

interface Runtime {
  record: PluginRecord;
  child: ChildProcess;
  state: RuntimeState;
  stopped: boolean;
}

interface Pending {
  runtime: Runtime;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface CapPending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/** 后台任务用的授权快照：HTTP 请求结束后仍可凭 token 访问该用户文件。 */
interface RetainedScope {
  scope: CapabilityScope;
  pluginId: string;
  expiresAt: number;
}

export interface PluginHostOptions {
  registry: PluginRegistry;
  log: Logger;
  callTimeoutMs?: number;
  hookTimeoutMs?: number;
  maxRestartsPerMinute?: number;
  /** carp2 数据根；插件自己的数据目录是 <dataDir>/plugins/<id>。 */
  homeDir?: string;
  /** 数据根（data/）；默认 <homeDir>/data。 */
  dataDir?: string;
  /** 用户文件根（file/）；插件只能访问 <fileRoot>/<root_path>。 */
  fileRoot?: string;
  /** 回收站需要数据库；缺省时 ctx.fs.remove 不可用。 */
  db?: DatabaseSync;
  /** 回收站保留天数。 */
  trashRetentionDays?: number;
  /** 默认用户配额（字节）；用户在数据库里的 quota_bytes>0 时覆盖此值。 */
  quotaPerUser?: number;
}

const CAPABILITY_TIMEOUT_MS = 5_000;
const IMPORT_TIMEOUT_MS = 30 * 60_000;
const SCOPE_TTL_DEFAULT_MS = 24 * 60 * 60_000;
const SCOPE_TTL_MAX_MS = 7 * 24 * 60 * 60_000;

export class PluginHost {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly restarts = new Map<string, number[]>();
  private readonly pending = new Map<number, Pending>();
  private readonly capabilities = new Map<number, CapPending>();
  private readonly scopes = new Map<number, { pluginId: string; scope: CapabilityScope }>();
  private readonly retainedScopes = new Map<string, RetainedScope>();
  private readonly retainedTimer: NodeJS.Timeout;
  private nextId = 1;
  private nextScope = 1;
  private runtimeFile: Promise<string> | null = null;
  private readonly options: Required<Omit<PluginHostOptions, "db" | "dataDir">> & {
    dataDir: string;
    db?: DatabaseSync;
  };

  constructor(options: PluginHostOptions) {
    const homeDir = options.homeDir ?? process.env.CARP2_HOME ?? process.cwd();
    this.options = {
      callTimeoutMs: 5_000,
      hookTimeoutMs: 2_000,
      maxRestartsPerMinute: 3,
      trashRetentionDays: 30,
      ...options,
      homeDir,
      dataDir: options.dataDir ?? path.join(homeDir, "data"),
      fileRoot: options.fileRoot ?? path.join(homeDir, "file"),
      quotaPerUser: options.quotaPerUser ?? 1024 ** 3,
    };
    this.retainedTimer = setInterval(() => this.cleanupRetained(), 60_000);
    this.retainedTimer.unref();
  }

  private get dataDir(): string {
    return this.options.dataDir;
  }

  private pluginDataDir(id: string): string {
    return path.join(this.dataDir, "plugins", id);
  }

  /** 让运行中的实例与注册表保持一致：启用的加载、禁用/移除的卸载。 */
  async syncAll(): Promise<void> {
    for (const record of this.options.registry.listRecords()) {
      const runtime = this.runtimes.get(record.id);
      const shouldRun = record.enabled && Boolean(record.manifest?.server);
      if (runtime && runtime.state === "active" && record.status !== "active") {
        this.options.registry.setStatus(record.id, "active");
      }
      if (shouldRun && !runtime) await this.load(record.id);
      else if (!shouldRun && runtime) await this.unload(record.id);
    }
    for (const id of [...this.runtimes.keys()]) {
      if (!this.options.registry.find(id)) await this.unload(id);
    }
  }

  async load(id: string): Promise<void> {
    const record = this.options.registry.find(id);
    if (!record?.manifest?.server) return;
    if (this.runtimes.has(id)) return;
    await this.start(record);
  }

  async unload(id: string): Promise<void> {
    const runtime = this.runtimes.get(id);
    if (!runtime) {
      this.releaseRetained(id);
      this.options.registry.setStatus(id, "disabled");
      return;
    }
    runtime.stopped = true;
    try {
      await this.call(runtime, "deactivate", undefined, 2_000);
    } catch {
      // 插件退出钩子失败不影响宿主。
    }
    await this.stopChild(runtime);
    this.runtimes.delete(id);
    this.releaseRetained(id);
    const record = this.options.registry.find(id);
    if (record && record.enabled) this.options.registry.setStatus(id, "disabled");
  }

  async callHook(id: string, hook: string, payload: unknown): Promise<boolean> {
    const runtime = this.runtimes.get(id);
    if (!runtime || runtime.state !== "active") return false;
    try {
      const result = (await this.call(runtime, "hook:" + hook, payload, this.options.hookTimeoutMs)) as
        | { handled?: boolean }
        | undefined;
      return Boolean(result?.handled);
    } catch (err) {
      this.options.log.warn(`插件 ${id} 钩子 ${hook} 失败：${String(err)}`);
      return false;
    }
  }

  /** 向所有已启用的服务端插件广播事件；单个插件失败不影响其它插件。 */
  async emit(hook: string, payload: unknown): Promise<void> {
    await Promise.all(
      this.options.registry
        .listRecords()
        .filter((record) => record.enabled && record.manifest?.server)
        .map((record) => this.callHook(record.id, hook, payload)),
    );
  }

  /** 插件 HTTP 路由：/p/<id>/<subPath> 转发给对应子进程。 */
  async handleHttp(
    id: string,
    method: string,
    subPath: string,
    request: {
      query: Record<string, string>;
      body: unknown;
      user: { id: number; username: string; role: string; rootPath: string };
      headers: Record<string, string | undefined>;
    },
  ): Promise<{ handled: boolean; result?: unknown }> {
    const record = this.options.registry.find(id);
    if (!record || !record.enabled || !record.manifest) return { handled: false };
    if (!record.manifest.permissions.includes("http:route")) {
      throw new Error("plugin_permission");
    }
    const runtime = this.runtimes.get(id);
    if (!runtime || runtime.state !== "active") return { handled: false };

    const scopeId = this.nextScope++;
    this.scopes.set(scopeId, {
      pluginId: id,
      scope: {
        userId: request.user.id,
        rootPath: path.resolve(this.options.fileRoot, request.user.rootPath),
        permissions: record.manifest.permissions,
        pluginDataDir: this.pluginDataDir(id),
      },
    });
    try {
      const result = (await this.call(
        runtime,
        `http:${method}:${subPath}`,
        request,
        this.options.callTimeoutMs,
        scopeId,
      )) as { handled?: boolean; result?: unknown } | undefined;
      return { handled: Boolean(result?.handled), result: result?.result };
    } finally {
      this.scopes.delete(scopeId);
    }
  }

  stateOf(id: string): RuntimeState | undefined {
    return this.runtimes.get(id)?.state;
  }

  async shutdown(): Promise<void> {
    clearInterval(this.retainedTimer);
    await Promise.all([...this.runtimes.keys()].map((id) => this.unload(id)));
    this.retainedScopes.clear();
  }

  private ensureRuntimeFile(): Promise<string> {
    this.runtimeFile ??= (async () => {
      const dir = path.join(this.dataDir, "plugins", ".runtime");
      await mkdir(dir, { recursive: true });
      const hash = createHash("sha256").update(RUNTIME_SOURCE).digest("hex").slice(0, 12);
      const file = path.join(dir, `plugin-runtime-${hash}.mjs`);
      await writeFile(file, RUNTIME_SOURCE, "utf8");
      return file;
    })();
    return this.runtimeFile;
  }

  private async start(record: PluginRecord): Promise<void> {
    const manifest = record.manifest as PluginManifest;
    const entry = path.join(record.dir, manifest.server ?? "");
    const pluginData = this.pluginDataDir(record.id);
    this.options.registry.setStatus(record.id, "loading");
    await mkdir(pluginData, { recursive: true });
    const runtimeFile = await this.ensureRuntimeFile();

    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NODE_OPTIONS;
    env.CARP2_HOME = this.options.homeDir;
    env.CARP2_PLUGIN_DATA = pluginData;
    env.CARP2_FILE_ROOT = this.options.fileRoot;
    env.CARP2_PLUGIN_BOOT = JSON.stringify({
      pluginId: record.id,
      entry,
      sdkVersion: "1.0.0",
      settings: this.options.registry.settingsValues(record.id),
      dataDir: pluginData,
    });

    const child = fork(runtimeFile, [], {
      cwd: record.dir,
      env,
      execArgv: [
        "--permission",
        `--allow-fs-read=${path.resolve(record.dir)}`,
        `--allow-fs-read=${path.resolve(path.dirname(runtimeFile))}`,
        `--allow-fs-read=${path.resolve(pluginData)}`,
        `--allow-fs-write=${path.resolve(pluginData)}`,
      ],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });

    const runtime: Runtime = { record, child, state: "loading", stopped: false };
    this.runtimes.set(record.id, runtime);

    child.on("message", (msg: unknown) => this.onMessage(runtime, msg));
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = String(chunk).trim();
      if (text) this.options.log.warn(`[plugin:${record.id}] ${text.slice(0, 500)}`);
    });
    child.on("error", (err) => this.options.log.warn(`插件 ${record.id} 进程错误：${err.message}`));
    child.on("exit", (code) => this.onExit(runtime, code));

    try {
      await this.call(runtime, "activate", undefined, this.options.callTimeoutMs);
      runtime.state = "active";
      this.options.registry.setStatus(record.id, "active");
    } catch (err) {
      runtime.stopped = true;
      await this.stopChild(runtime);
      this.runtimes.delete(record.id);
      this.options.registry.setStatus(record.id, "crashed", (err as Error).message);
      this.options.log.warn(`插件 ${record.id} 启动失败：${(err as Error).message}`);
    }
  }

  private async stopChild(runtime: Runtime): Promise<void> {
    const { child } = runtime;
    this.rejectPending(runtime, new Error("插件进程已停止"));
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 2_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill();
    });
  }

  private rejectPending(runtime: Runtime, err: Error): void {
    for (const [id, pending] of this.pending) {
      if (pending.runtime !== runtime) continue;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    for (const [, cap] of this.capabilities) cap.reject(err);
    this.capabilities.clear();
  }

  private onMessage(runtime: Runtime, msg: unknown): void {
    if (!msg || typeof msg !== "object") return;
    const message = msg as {
      id?: number;
      kind?: string;
      ok?: boolean;
      result?: unknown;
      error?: { message?: string; code?: string };
      capId?: number;
      scope?: number;
      scopeToken?: string;
      name?: string;
      args?: Record<string, unknown>;
      level?: string;
      message?: string;
    };
    if (message.kind === "log") {
      this.options.log.info(`[plugin:${runtime.record.id}] ${String(message.message ?? "")}`);
      return;
    }
    if (message.kind === "cap" && typeof message.capId === "number") {
      void this.onCapability(runtime, message.capId, message.scope, message.scopeToken, message.name, message.args ?? {});
      return;
    }
    if (message.kind === "cap-result") return;
    if (typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new Error(message.error?.message ?? "插件调用失败"));
  }

  private async onCapability(
    runtime: Runtime,
    capId: number,
    scopeId: number | undefined,
    scopeToken: string | undefined,
    name: string | undefined,
    args: Record<string, unknown>,
  ): Promise<void> {
    const reply = (payload: Record<string, unknown>): void => {
      if (!runtime.child.connected) return;
      runtime.child.send({ kind: "cap-result", capId, ...payload });
    };

    // release 不需要当前 scope，后台任务结束时凭 token 释放即可。
    if (name === "scope.release") {
      const token = typeof args.token === "string" ? args.token : "";
      const entry = this.retainedScopes.get(token);
      if (entry && entry.pluginId === runtime.record.id) this.retainedScopes.delete(token);
      reply({ ok: true, result: { released: true } });
      return;
    }

    let scope: CapabilityScope | undefined;
    if (typeof scopeToken === "string" && scopeToken) {
      const entry = this.retainedScopes.get(scopeToken);
      if (!entry || entry.pluginId !== runtime.record.id) {
        reply({ ok: false, error: { code: "plugin_no_scope", message: "插件当前没有用户上下文" } });
        return;
      }
      if (entry.expiresAt <= Date.now()) {
        this.retainedScopes.delete(scopeToken);
        reply({ ok: false, error: { code: "plugin_scope_expired", message: "插件后台授权已过期，请重试" } });
        return;
      }
      scope = entry.scope;
    } else if (typeof scopeId === "number") {
      const entry = this.scopes.get(scopeId);
      // scopeId 只是每次请求的临时令牌；必须绑定到发消息的插件，
      // 否则任意插件可以顺序猜数字，盗用其他用户请求的能力上下文。
      if (entry && entry.pluginId === runtime.record.id) scope = entry.scope;
    }
    if (!scope) {
      reply({ ok: false, error: { code: "plugin_no_scope", message: "插件当前没有用户上下文" } });
      return;
    }

    if (name === "scope.retain") {
      const requested = Number(args.ttlMs ?? SCOPE_TTL_DEFAULT_MS);
      const ttl = Number.isFinite(requested)
        ? Math.min(Math.max(requested, 60_000), SCOPE_TTL_MAX_MS)
        : SCOPE_TTL_DEFAULT_MS;
      const token = randomBytes(24).toString("base64url");
      const expiresAt = Date.now() + ttl;
      this.retainedScopes.set(token, { scope, pluginId: runtime.record.id, expiresAt });
      reply({ ok: true, result: { token, expiresAt } });
      return;
    }

    try {
      const timeoutMs = name === "importFile" ? IMPORT_TIMEOUT_MS : CAPABILITY_TIMEOUT_MS;
      const result = await Promise.race([
        executeCapability(name ?? "", args, scope, {
          db: this.options.db,
          retentionDays: this.options.trashRetentionDays,
          quotaPerUser: this.options.quotaPerUser,
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new CapabilityError("plugin_cap_timeout", "插件能力调用超时")), timeoutMs).unref(),
        ),
      ]);
      reply({ ok: true, result });
    } catch (err) {
      const code = err instanceof CapabilityError ? err.code : "plugin_cap_error";
      reply({ ok: false, error: { code, message: (err as Error).message } });
    }
  }

  private releaseRetained(pluginId: string): void {
    for (const [token, entry] of this.retainedScopes) {
      if (entry.pluginId === pluginId) this.retainedScopes.delete(token);
    }
  }

  private cleanupRetained(): void {
    const now = Date.now();
    for (const [token, entry] of this.retainedScopes) {
      if (entry.expiresAt <= now) this.retainedScopes.delete(token);
    }
  }

  private onExit(runtime: Runtime, code: number | null): void {
    this.runtimes.delete(runtime.record.id);
    this.releaseRetained(runtime.record.id);
    this.rejectPending(runtime, new Error("插件进程已退出"));
    if (runtime.stopped) return;
    this.options.log.warn(`插件 ${runtime.record.id} 意外退出（code=${code}）`);
    const recent = (this.restarts.get(runtime.record.id) ?? []).filter((at) => Date.now() - at < 60_000);
    recent.push(Date.now());
    this.restarts.set(runtime.record.id, recent);
    if (recent.length > this.options.maxRestartsPerMinute) {
      this.options.registry.setStatus(runtime.record.id, "crashed", "连续崩溃，已自动禁用");
      this.options.registry.setEnabled(runtime.record.id, false, 0);
      return;
    }
    const record = this.options.registry.find(runtime.record.id);
    if (!record || !record.enabled) return;
    setTimeout(() => {
      void this.start(record).catch(() => undefined);
    }, 500).unref();
  }

  private call(
    runtime: Runtime,
    method: string,
    params: unknown,
    timeoutMs: number,
    scope?: number,
  ): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`插件调用超时（${method}）`));
      }, timeoutMs);
      this.pending.set(id, { runtime, resolve, reject, timer });
      try {
        runtime.child.send({ kind: "rpc", id, method, params, scope });
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err as Error);
      }
    });
  }
}
