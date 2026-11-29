import { rm } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "../../logger.js";
import { cleanupExpiredTrash } from "../../fs-ops.js";
import { cleanupStaleUploads } from "../../uploads.js";
import type { JobHandler } from "../queue.js";
import { deleteUserById, listUsersDueForDeletion } from "../../auth/users.js";
import { pruneAuditLog } from "../../audit.js";

export interface CleanupHandlerOptions {
  db: DatabaseSync;
  fileRoot: string;
  tmpDir: string;
  trashRetentionDays: number;
  log: Logger;
}

/** 清理：回收站过期条目、24 小时未更新的上传临时目录、过期审计日志。 */
export function createCleanupHandler(options: CleanupHandlerOptions): JobHandler {
  return async (_payload, ctx) => {
    if (ctx.signal.aborted) throw new Error("已取消");
    ctx.progress(0.05);

    let trashRemoved = 0;
    const users = options.db
      .prepare("SELECT id, username, root_path FROM users ORDER BY id")
      .all() as unknown as { id: number; username: string; root_path: string }[];
    for (const user of users) {
      if (ctx.signal.aborted) return { trashRemoved, tmpRemoved: 0 };
      try {
        trashRemoved += await cleanupExpiredTrash({
          db: options.db,
          userId: user.id,
          userRoot: path.join(options.fileRoot, user.root_path),
          retentionDays: options.trashRetentionDays,
        });
      } catch (err) {
        ctx.log.warn(`清理回收站失败（${user.username}）：${err instanceof Error ? err.message : err}`);
      }
    }
    ctx.progress(0.6);

    // 注销冷静期到期的账号：连同文件与上传分片一起删除。
    const cutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    let purgedUsers = 0;
    for (const user of listUsersDueForDeletion(options.db, cutoff)) {
      if (ctx.signal.aborted) return { trashRemoved, tmpRemoved: 0 };
      const rootAbs = path.resolve(options.fileRoot, user.root_path);
      const base = path.resolve(options.fileRoot);
      if (rootAbs === base || !rootAbs.startsWith(base + path.sep)) {
        ctx.log.warn(`注销清理跳过越界目录：${user.username}`);
        continue;
      }
      try {
        const uploads = options.db
          .prepare("SELECT id FROM upload_sessions WHERE user_id = ?")
          .all(user.id) as { id: string }[];
        await rm(rootAbs, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        for (const upload of uploads) {
          await rm(path.join(options.tmpDir, upload.id), { recursive: true, force: true });
        }
        deleteUserById(options.db, user.id);
        options.db
          .prepare("INSERT INTO audit_log (user_id, action, target, detail) VALUES (NULL, ?, ?, ?)")
          .run("account.purge", user.username, JSON.stringify({ reason: "cooling-period" }));
        purgedUsers += 1;
      } catch (err) {
        ctx.log.warn(`注销清理失败（${user.username}）：${err instanceof Error ? err.message : err}`);
      }
    }

    const tmpRemoved = await cleanupStaleUploads(options.db, options.tmpDir);
    const auditRemoved = pruneAuditLog(options.db);
    ctx.progress(1);

    options.log.info(
      `清理完成：回收站 ${trashRemoved} 项、注销账号 ${purgedUsers} 个、上传临时 ${tmpRemoved} 个、审计 ${auditRemoved} 条`,
    );
    return { trashRemoved, tmpRemoved };
  };
}
