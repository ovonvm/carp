import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "../../logger.js";
import { rebuildUserIndex } from "../../fs-index.js";
import type { JobHandler } from "../queue.js";

export interface PatrolHandlerOptions {
  db: DatabaseSync;
  fileRoot: string;
  log: Logger;
}

interface UserRow {
  id: number;
  username: string;
  root_path: string;
}

/** 巡检：逐个用户重建文件索引并刷新用量，外部增删改在巡检后进入索引。 */
export function createPatrolHandler(options: PatrolHandlerOptions): JobHandler {
  return async (_payload, ctx) => {
    const users = options.db
      .prepare("SELECT id, username, root_path FROM users ORDER BY id")
      .all() as unknown as UserRow[];

    let files = 0;
    let bytes = 0;
    let usersFixed = 0;
    for (let index = 0; index < users.length; index += 1) {
      if (ctx.signal.aborted) throw new Error("已取消");
      const user = users[index];
      if (!user) continue;
      const rootAbs = path.join(options.fileRoot, user.root_path);
      try {
        const result = await rebuildUserIndex(options.db, user.id, rootAbs);
        files += result.files;
        bytes += result.bytes;
        usersFixed += 1;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        ctx.log.warn(`巡检用户 ${user.username} 失败：${message}`);
      }
      ctx.progress((index + 1) / Math.max(users.length, 1));
    }

    return { users: users.length, files, bytes, usersFixed };
  };
}
