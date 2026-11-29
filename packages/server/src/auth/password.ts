import { hash, verify } from "@node-rs/argon2";

/**
 * 密码哈希：argon2id，参数 m=19456 KiB / t=2 / p=1（OWASP 推荐基线）。
 * 若发布包在目标机器上加载失败，可换 node:crypto scrypt 兜底（接口保持不变）。
 */
export const ARGON2_OPTIONS = {
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password, ARGON2_OPTIONS);
  } catch {
    return false;
  }
}
