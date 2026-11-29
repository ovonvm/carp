import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "../../logger.js";
import { createBackup } from "../../backup.js";
import type { JobHandler } from "../queue.js";

export interface BackupHandlerOptions {
  db: DatabaseSync;
  dataDir: string;
  configFile: string;
  keep: number | (() => number);
  log: Logger;
}

/** 备份任务：在线备份 db、品牌目录与 config.json，写 manifest 并保留 N 份。 */
export function createBackupHandler(options: BackupHandlerOptions): JobHandler {
  return async (_payload, ctx) => {
    if (ctx.signal.aborted) throw new Error("已取消");
    ctx.progress(0.05);
    const payload = (_payload ?? {}) as { trigger?: string };
    const result = await createBackup({
      db: options.db,
      dataDir: options.dataDir,
      configFile: options.configFile,
      keep: typeof options.keep === "function" ? options.keep() : options.keep,
      source: payload.trigger === "schedule" ? "auto" : "manual",
      log: options.log,
    });
    ctx.progress(1);
    return {
      id: result.id,
      files: result.manifest.files.length,
      bytes: result.manifest.totalBytes,
    };
  };
}
