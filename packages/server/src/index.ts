import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import type { Server } from "node:http";
import path from "node:path";
import { createApp } from "./app.js";
import { purgeExpiredSessions } from "./auth/sessions.js";
import { listUsers } from "./auth/users.js";
import { LoginLimiter } from "./auth/validation.js";
import { ensureSecretKey, loadConfig } from "./config.js";
import { openDatabase } from "./db/index.js";
import { bootstrapIndexes } from "./fs-index.js";
import { cleanupExpiredTrash } from "./fs-ops.js";
import { createHttpServer } from "./http/server.js";
import { acquireLock, type LockHandle } from "./lock.js";
import { createLogger, type Logger } from "./logger.js";
import { ensureHomeDirs, fileDir, dataHome, isDev, lockFile, dbFile, dataDir, pluginsDir, pluginTrashDir, tmpDir, webDistDir, configFile } from "./paths.js";
import { createPluginRegistry } from "./plugins/registry.js";
import { PluginHost } from "./plugins/host.js";
import { createJobQueue } from "./jobs/queue.js";
import { createJobScheduler } from "./jobs/scheduler.js";
import { createBackupHandler } from "./jobs/handlers/backup.js";
import { createPatrolHandler } from "./jobs/handlers/patrol.js";
import { createCleanupHandler } from "./jobs/handlers/cleanup.js";
import { applyPendingRestore } from "./backup.js";
import { cleanupStaleUploads } from "./uploads.js";

const log = createLogger("boot");

/** 监听端口；被占用时按配置退回备用端口。 */
async function listenWithFallback(server: Server, ports: number[], host: string): Promise<number> {
  let lastError: unknown;
  for (let index = 0; index < ports.length; index += 1) {
    const port = ports[index]!;
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error): void => {
          server.off("listening", onListening);
          reject(err);
        };
        const onListening = (): void => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, host);
      });
      return port;
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EADDRINUSE" || index === ports.length - 1) break;
      log.warn(`端口 ${port} 已被占用，改用备用端口 ${ports[index + 1]}`);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("无法监听端口");
}

/** 双击启动时自动打开浏览器；CARP2_NO_OPEN=1 关闭，CARP2_OPEN=1 可在开发模式强制打开。 */
function maybeOpenBrowser(url: string, enabled: boolean, log: Logger): void {
  if (!enabled || process.env.CARP2_NO_OPEN === "1") return;
  if (isDev && process.env.CARP2_OPEN !== "1") return;
  const command: [string, string[]] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command[0], command[1], { detached: true, stdio: "ignore" });
    child.on("error", () => log.debug("无法自动打开浏览器"));
    child.unref();
  } catch {
    log.debug("无法自动打开浏览器");
  }
}

/** 清理所有用户回收站里过期的条目；启动时执行一次，之后每 24 小时一次。 */
async function cleanupAllTrash(
  db: ReturnType<typeof openDatabase>,
  fileRoot: string,
  retentionDays: number,
): Promise<void> {
  for (const user of listUsers(db)) {
    try {
      const removed = await cleanupExpiredTrash({
        db,
        userId: user.id,
        userRoot: path.join(fileRoot, user.rootPath),
        retentionDays,
      });
      if (removed > 0) log.info(`清理回收站：${user.username} ${removed} 项`);
    } catch (err) {
      log.warn(`清理回收站失败（${user.username}）：${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

async function main(): Promise<void> {
  await ensureHomeDirs();
  // 恢复必须在加载配置与打开数据库之前完成。
  await applyPendingRestore({ dataDir, configFile, log });
  const config = await ensureSecretKey(await loadConfig());
  const lock: LockHandle = await acquireLock(lockFile);

  const db = openDatabase(dbFile);
  const limiter = new LoginLimiter(config.security.loginMaxAttempts, config.security.loginLockMs, db);
  const fileRoot = config.storage.root || fileDir;
  await mkdir(fileRoot, { recursive: true });
  await mkdir(pluginsDir, { recursive: true });
  const plugins = createPluginRegistry({ db, log: log.child("plugins"), dir: pluginsDir });
  const pluginHost = new PluginHost({
    registry: plugins,
    log: log.child("plugin-host"),
    homeDir: dataHome,
    dataDir,
    fileRoot,
    db,
    trashRetentionDays: config.storage.trashRetentionDays,
    quotaPerUser: config.limits.quotaPerUser,
  });
  const jobs = createJobQueue({
    db,
    log: log.child("jobs"),
    handlers: {
      backup: createBackupHandler({
        db,
        dataDir,
        configFile,
        keep: () => config.backup.keep,
        log: log.child("jobs"),
      }),
      patrol: createPatrolHandler({ db, fileRoot, log: log.child("jobs") }),
      cleanup: createCleanupHandler({
        db,
        fileRoot,
        tmpDir,
        trashRetentionDays: config.storage.trashRetentionDays,
        log: log.child("jobs"),
      }),
    },
  });
  const scheduler = createJobScheduler({ config, queue: jobs, log: log.child("jobs") });
  purgeExpiredSessions(db);
  void cleanupStaleUploads(db, tmpDir);

  const app = createApp({
    config,
    db,
    startedAt: Date.now(),
    log,
    fileRoot,
    tmpDir,
    dataDir,
    pluginsDir,
    pluginTrashDir,
    plugins,
    pluginHost,
    jobs,
    limiter,
  });
  await plugins.scan();
  await pluginHost.syncAll();
  const server = createHttpServer(app, log, webDistDir);

  const ports = [...new Set([config.server.port, config.server.portFallback])].filter((port) => port > 0);
  const port = await listenWithFallback(server, ports, config.server.host);
  log.info(`本站已启动：http://${config.server.host}:${port}`);
  log.info(`数据目录：${dataHome}`);
  maybeOpenBrowser(`http://${config.server.host}:${port}`, config.ui.autoOpenBrowser, log);

  // 索引是派生数据，启动后台重建，不阻塞请求。
  void bootstrapIndexes(db, fileRoot);
  jobs.start();
  if (process.env.CARP2_JOBS !== "off") scheduler.start();
  void cleanupAllTrash(db, fileRoot, config.storage.trashRetentionDays);
  const trashTimer = setInterval(
    () => void cleanupAllTrash(db, fileRoot, config.storage.trashRetentionDays),
    24 * 60 * 60 * 1000,
  );
  trashTimer.unref();

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    log.info(`收到 ${signal}，正在关闭…`);
    scheduler.stop();
    await jobs.stop();
    await pluginHost.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    await lock.release();
    log.info("已退出");
    process.exit(0);
  };

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void shutdown(signal);
    });
  }
}

main().catch((err: unknown) => {
  log.error("启动失败", err);
  process.exitCode = 1;
});
