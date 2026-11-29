import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, lstat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Logger } from "../logger.js";
import { HttpError } from "../http/respond.js";
import { extractZip, inspectZipEntries, PLUGIN_ZIP_LIMITS } from "../safe-zip.js";
import { readPluginManifest, type PluginManifest } from "./manifest.js";
import { compareSemver, parseSemver } from "./semver.js";
import type { PluginRegistry, PluginView } from "./registry.js";
import type { PluginHost } from "./host.js";

/** 上传 zip 的大小上限。 */
export const MAX_PLUGIN_ZIP_BYTES = 20 * 1024 * 1024;

export interface InstallOptions {
  tmpDir: string;
  pluginsDir: string;
  pluginTrashDir: string;
  registry: PluginRegistry;
  host: Pick<PluginHost, "unload" | "load">;
  log: Logger;
}

export interface InstallRequestOptions {
  /** 目标版本低于当前版本时，必须显式确认降级。 */
  allowDowngrade?: boolean;
}

export type InstallAction = "install" | "upgrade" | "downgrade";

interface WalkStats {
  files: number;
  bytes: number;
}

/** 校验解压结果：拒绝符号链接、绝对路径与超大目录。 */
async function inspectTree(root: string): Promise<WalkStats> {
  const stats: WalkStats = { files: 0, bytes: 0 };
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > PLUGIN_ZIP_LIMITS.maxDepth) throw new HttpError(400, "bad_request", "插件目录层级过深");
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) {
        throw new HttpError(400, "bad_request", `插件包不能包含符号链接：${entry.name}`);
      }
      if (info.isDirectory()) {
        await walk(full, depth + 1);
        continue;
      }
      stats.files += 1;
      stats.bytes += info.size;
      if (stats.files > PLUGIN_ZIP_LIMITS.maxFiles) {
        throw new HttpError(400, "bad_request", "插件包文件数超过上限");
      }
      if (stats.bytes > PLUGIN_ZIP_LIMITS.maxBytes) {
        throw new HttpError(400, "bad_request", "插件包解压后体积超过上限");
      }
    }
  }
  await walk(root, 0);
  return stats;
}

/** 找到含 plugin.json 的根目录：zip 根目录或唯一的顶层目录。 */
async function locatePluginRoot(extractDir: string): Promise<string> {
  if (existsSync(path.join(extractDir, "plugin.json"))) return extractDir;
  const entries = await readdir(extractDir, { withFileTypes: true });
  const dirs = entries.filter((entry) => entry.isDirectory());
  const loose = entries.filter((entry) => !entry.isDirectory());
  if (dirs.length === 1 && loose.length === 0) {
    const only = path.join(extractDir, dirs[0]!.name);
    if (existsSync(path.join(only, "plugin.json"))) return only;
  }
  throw new HttpError(400, "bad_request", "插件包根目录缺少 plugin.json");
}

async function moveDir(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await cp(from, to, { recursive: true });
    await rm(from, { recursive: true, force: true });
  }
}

/** 安装/升级插件 zip：解压前预检、校验清单、按版本决定安装/升级/降级。 */
export async function installPluginZipDetailed(
  options: InstallOptions,
  zip: Buffer,
  request: InstallRequestOptions = {},
): Promise<{ view: PluginView; action: InstallAction }> {
  if (zip.length === 0) throw new HttpError(400, "bad_request", "zip 文件为空");
  if (zip.length > MAX_PLUGIN_ZIP_BYTES) {
    throw new HttpError(413, "payload_too_large", "插件包超过 20 MB");
  }

  const work = await mkdtemp(path.join(options.tmpDir, "plugin-install-"));
  const zipPath = path.join(work, "plugin.zip");
  try {
    await mkdir(work, { recursive: true });
    await writeFile(zipPath, zip);
    try {
      inspectZipEntries(zipPath, PLUGIN_ZIP_LIMITS, "插件包");
    } catch (err) {
      throw new HttpError(400, "bad_request", err instanceof Error ? err.message : "插件包不合法");
    }
    const extractDir = path.join(work, "extract");
    await mkdir(extractDir, { recursive: true });
    try {
      await extractZip(zipPath, extractDir, "插件包", PLUGIN_ZIP_LIMITS);
    } catch (err) {
      throw new HttpError(400, "bad_request", err instanceof Error ? err.message : "插件包解压失败");
    }
    await inspectTree(extractDir);

    const source = await locatePluginRoot(extractDir);
    const raw = JSON.parse(await readFile(path.join(source, "plugin.json"), "utf8")) as {
      id?: unknown;
    };
    const id = typeof raw.id === "string" ? raw.id : "";
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
      throw new HttpError(400, "bad_request", "插件 id 必须是小写字母、数字或短横线");
    }

    // 清单校验要求 id 与所在目录名一致，先把源码放进以 id 命名的临时目录。
    const staging = path.join(work, "staging");
    await mkdir(staging, { recursive: true });
    const staged = path.join(staging, id);
    await moveDir(source, staged);

    const manifest = await readPluginManifest(staged);
    if (!manifest.ok || !manifest.manifest) {
      throw new HttpError(
        400,
        "bad_request",
        `插件清单不合法：${manifest.errors.join("；") || "未知错误"}`,
      );
    }
    const targetVersion = manifest.manifest.version;
    const targetDir = path.join(options.pluginsDir, id);
    const installed = options.registry.find(id);

    let action: InstallAction = "install";
    let currentVersion = "";
    if (installed) {
      currentVersion = installed.manifest?.version ?? "";
      if (!currentVersion) {
        throw new HttpError(
          409,
          "plugin_version_conflict",
          `插件 ${id} 已存在但清单不可读，请先删除再安装`,
        );
      }
      const targetParsed = parseSemver(targetVersion);
      const currentParsed = parseSemver(currentVersion);
      if (!targetParsed || !currentParsed) {
        throw new HttpError(400, "bad_request", "插件版本号必须是 major.minor.patch");
      }
      const compared = compareSemver(targetParsed, currentParsed);
      if (compared === 0) {
        throw new HttpError(
          409,
          "plugin_version_conflict",
          `已安装相同版本 ${currentVersion}，如需重新部署请先修改版本号`,
        );
      }
      if (compared > 0) {
        action = "upgrade";
      } else {
        if (!request.allowDowngrade) {
          throw new HttpError(
            409,
            "plugin_version_conflict",
            `当前版本 ${currentVersion}，目标 ${targetVersion} 为降级；确认降级后可重试`,
          );
        }
        action = "downgrade";
      }
    } else if (existsSync(targetDir)) {
      throw new HttpError(409, "conflict", `插件 ${id} 目录已存在但未注册，请先清理`);
    }

    await mkdir(options.pluginsDir, { recursive: true });

    if (action === "install") {
      await moveDir(staged, targetDir);
      await options.registry.scan();
      const view = options.registry.viewOf(id);
      if (!view) throw new HttpError(500, "internal_error", "插件安装后未出现在注册表中");
      options.log.info(`插件已安装：${id}（${targetVersion}）`);
      return { view, action };
    }

    // 升级/降级：停实例 → 旧目录进回收区 → 新目录就位 → 重新扫描并恢复运行态；失败回滚。
    const wasEnabled = installed?.enabled ?? false;
    await options.host.unload(id).catch(() => undefined);
    await mkdir(options.pluginTrashDir, { recursive: true });
    const backup = path.join(
      options.pluginTrashDir,
      `${id}-${Date.now()}-pre-${action}-v${currentVersion}`,
    );
    await moveDir(installed!.dir, backup);
    try {
      await moveDir(staged, targetDir);
    } catch (err) {
      await moveDir(backup, targetDir).catch(() => undefined);
      await options.registry.scan();
      throw new HttpError(500, "internal_error", `插件${action}失败，已回滚：${String(err)}`);
    }
    await options.registry.scan();
    if (wasEnabled) {
      try {
        await options.host.load(id);
      } catch (err) {
        await options.host.unload(id).catch(() => undefined);
        await rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
        await moveDir(backup, targetDir).catch(() => undefined);
        await options.registry.scan();
        await options.host.load(id).catch(() => undefined);
        throw new HttpError(
          500,
          "internal_error",
          `插件${action}失败，已回滚到 ${currentVersion}：${String(err)}`,
        );
      }
    }
    const view = options.registry.viewOf(id);
    if (!view) throw new HttpError(500, "internal_error", "插件变更后未出现在注册表中");
    options.log.info(`插件已${action === "upgrade" ? "升级" : "降级"}：${id}（${currentVersion} → ${targetVersion}）`);
    return { view, action };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 兼容旧调用：只返回插件视图。 */
export async function installPluginZip(
  options: InstallOptions,
  zip: Buffer,
  request: InstallRequestOptions = {},
): Promise<PluginView> {
  const { view } = await installPluginZipDetailed(options, zip, request);
  return view;
}

/** 删除插件：先停 worker，再把目录移入 data/plugin-trash/<id>-<时间戳>/。 */
export async function removePlugin(options: InstallOptions, id: string): Promise<void> {
  const record = options.registry.find(id);
  if (!record) throw new HttpError(404, "not_found", `插件不存在：${id}`);
  await options.host.unload(id).catch(() => undefined);
  options.registry.remove(id);
  const trash = path.join(options.pluginTrashDir, `${id}-${Date.now()}`);
  await mkdir(options.pluginTrashDir, { recursive: true });
  try {
    await moveDir(record.dir, trash);
  } catch (err) {
    options.log.warn(`插件 ${id} 移入回收目录失败：${String(err)}`);
    throw new HttpError(500, "internal_error", "插件目录移除失败");
  }
  await options.registry.scan();
  options.log.info(`插件已删除：${id} → ${trash}`);
}

export type { PluginManifest };
