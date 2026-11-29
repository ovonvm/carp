/**
 * 同一用户的写操作串行化。
 *
 * 文件操作里 rename 与 delete 交错会留下半成品状态，upload 完成与删除也可能撞车。
 * M2 只有本机单用户，粗粒度的 per-user 队列已经足够；将来要并发再换成 per-path 锁。
 */
const tails = new Map<string, Promise<void>>();

export async function withUserLock<T>(userId: number, fn: () => Promise<T>): Promise<T> {
  const key = String(userId);
  const previous = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate);
  tails.set(key, tail);
  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}
