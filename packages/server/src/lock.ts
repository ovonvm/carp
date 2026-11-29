import { open, readFile, rm } from "node:fs/promises";

export interface LockInfo {
  pid: number;
  startedAt: string;
}

export interface LockHandle {
  info: LockInfo;
  release: () => Promise<void>;
}

/**
 * 单实例锁：文件存在且持有进程还活着 → 拒绝启动；
 * 持有进程已死（崩溃/强杀残留）→ 清理后重试一次。
 */
export async function acquireLock(file: string): Promise<LockHandle> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(file, "wx");
      const info: LockInfo = { pid: process.pid, startedAt: new Date().toISOString() };
      await handle.writeFile(`${JSON.stringify(info)}\n`, "utf8");
      await handle.close();
      return {
        info,
        release: async () => {
          await rm(file, { force: true });
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;

      const holder = await readHolder(file);
      if (holder && isAlive(holder.pid)) {
        throw new Error(
          `本站已在运行（PID ${holder.pid}，启动于 ${holder.startedAt}）。` +
            `\n如果不是你启动的，请关闭占用进程或删除锁文件：${file}`,
          { cause: err },
        );
      }
      await rm(file, { force: true });
    }
  }
  throw new Error(`无法获取单实例锁：${file}`);
}

async function readHolder(file: string): Promise<LockInfo | null> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<LockInfo>;
    if (typeof parsed.pid !== "number") return null;
    return { pid: parsed.pid, startedAt: String(parsed.startedAt ?? "") };
  } catch {
    return null;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
