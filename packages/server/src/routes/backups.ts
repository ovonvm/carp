import { createReadStream } from "node:fs";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  MAX_BACKUP_ZIP_BYTES,
  deleteBackup,
  exportBackupZip,
  listBackups,
  readPendingRestore,
  stageRestoreFile,
} from "../backup.js";
import { writeAudit } from "../audit.js";
import type { AppDeps } from "../context.js";
import { readRawBodyToFile } from "../http/body.js";
import { requireAuth, requireCsrf, requireSuper } from "../http/auth.js";
import { HttpError, sendOk } from "../http/respond.js";
import type { Router } from "../http/router.js";

const ID_PATTERN = /^\d{8}-\d{6}$/;

/** 备份列表、导出与导入（仅超管）。 */
export function registerBackupRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/admin/backups", async ({ req, res }) => {
    requireSuper(requireAuth(deps.db, req, deps.config.security.sessionIdleMs));
    sendOk(res, {
      backups: await listBackups(deps.dataDir),
      pendingRestore: await readPendingRestore(deps.dataDir),
    });
  });

  router.get("/api/admin/backups/:id/export", async ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    const id = params.id ?? "";
    if (!ID_PATTERN.test(id)) throw new HttpError(400, "bad_request", "备份 id 不合法");

    let exported: { zipPath: string; fileName: string };
    try {
      exported = await exportBackupZip(deps.dataDir, id, deps.tmpDir);
    } catch (err) {
      deps.log.warn("导出备份失败", err);
      throw new HttpError(404, "not_found", "备份不存在或无法导出");
    }
    const info = await stat(exported.zipPath);
    res.writeHead(200, {
      "content-type": "application/zip",
      "content-length": String(info.size),
      "content-disposition": `attachment; filename="${exported.fileName}"`,
      "cache-control": "no-store",
    });
    const stream = createReadStream(exported.zipPath);
    stream.pipe(res);
    res.on("close", () => {
      void rm(exported.zipPath, { force: true });
    });
    deps.log.info(`导出备份：${id}（操作者 ${auth.user.username}）`);
  });

  router.delete("/api/admin/backups/:id", async ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);
    const id = params.id ?? "";
    if (!ID_PATTERN.test(id)) throw new HttpError(400, "bad_request", "备份 id 不合法");
    if (deps.jobs.list({ status: "running", limit: 10 }).some((job) => job.type === "backup")) {
      throw new HttpError(409, "conflict", "备份任务正在运行，请稍后再删除");
    }
    const deleted = await deleteBackup(deps.dataDir, id);
    if (!deleted) throw new HttpError(404, "not_found", "备份不存在");
    writeAudit(deps.db, {
      action: "backup.delete",
      userId: auth.user.id,
      target: id,
      ip: req.socket.remoteAddress ?? null,
    });
    deps.log.info(`删除备份：${id}（操作者 ${auth.user.username}）`);
    sendOk(res, { deleted: true, id });
  });

  router.post("/api/admin/backups/import", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);

    const pendingBefore = await readPendingRestore(deps.dataDir);
    if (pendingBefore) {
      throw new HttpError(409, "conflict", "已有等待生效的恢复，请先重启服务");
    }
    if (deps.jobs.list({ status: "running", limit: 5 }).some((job) => job.type === "backup")) {
      throw new HttpError(409, "conflict", "备份任务正在运行，请稍后再导入");
    }

    const uploadPath = path.join(deps.tmpDir, `backup-upload-${randomBytes(8).toString("hex")}.zip`);
    try {
      await readRawBodyToFile(req, uploadPath, MAX_BACKUP_ZIP_BYTES);
      const result = await stageRestoreFile({
        dataDir: deps.dataDir,
        tmpDir: deps.tmpDir,
        zipPath: uploadPath,
      });
      deps.log.info(`导入备份：${result.id}（操作者 ${auth.user.username}），重启后生效`);
      sendOk(res, { pending: result.pending, manifest: result.manifest, restartRequired: true }, 202);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      deps.log.warn("导入备份失败", err);
      throw new HttpError(400, "bad_request", "备份包不合法或已损坏");
    } finally {
      await rm(uploadPath, { force: true }).catch(() => {});
    }
  });
}
