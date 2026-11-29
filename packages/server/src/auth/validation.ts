/** 账号与密码的输入校验（服务端唯一权威，前端提示只是提前量）。 */
import type { DatabaseSync } from "node:sqlite";

export const USERNAME_PATTERN = /^[\p{L}\p{N}_.-]{3,32}$/u;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export type ValidationResult = { ok: true } | { ok: false; message: string };

export function validateUsername(username: string): ValidationResult {
  if (!USERNAME_PATTERN.test(username)) {
    return { ok: false, message: "用户名需 3–32 个字符，只能用中英文、数字、下划线、点与短横线" };
  }
  return { ok: true };
}

export function validatePassword(password: string, username?: string): ValidationResult {
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, message: `密码长度需在 ${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} 个字符之间` };
  }
  if (!/\p{L}/u.test(password) || !/\p{N}/u.test(password)) {
    return { ok: false, message: "密码需同时包含字母和数字" };
  }
  const name = username?.trim().toLocaleLowerCase();
  if (name && name.length >= 3 && password.toLocaleLowerCase().includes(name)) {
    return { ok: false, message: "密码不能包含用户名" };
  }
  return { ok: true };
}

/** 登录失败限流：按「IP + 用户名」计数；传入 db 时持久化到 login_attempts。 */
export interface LimiterState {
  count: number;
  lockedUntil: number;
}

export interface LimiterFailure {
  locked: boolean;
  retryAfterMs: number;
}

export class LoginLimiter {
  private readonly attempts = new Map<string, LimiterState>();

  constructor(
    private readonly maxAttempts: number,
    private readonly lockMs: number,
    private readonly db?: DatabaseSync,
  ) {}

  check(key: string, now = Date.now()): { allowed: boolean; retryAfterMs: number } {
    if (this.db) {
      const row = this.db
        .prepare("SELECT failures, locked_until FROM login_attempts WHERE login_key = ?")
        .get(key) as { failures: number; locked_until: number } | undefined;
      if (!row) return { allowed: true, retryAfterMs: 0 };
      if (row.locked_until > now) {
        return { allowed: false, retryAfterMs: row.locked_until - now };
      }
      return { allowed: true, retryAfterMs: 0 };
    }
    const state = this.attempts.get(key);
    if (!state) return { allowed: true, retryAfterMs: 0 };
    if (state.lockedUntil > now) return { allowed: false, retryAfterMs: state.lockedUntil - now };
    return { allowed: true, retryAfterMs: 0 };
  }

  fail(key: string, now = Date.now()): LimiterFailure {
    if (this.db) {
      const row = this.db
        .prepare("SELECT failures, locked_until FROM login_attempts WHERE login_key = ?")
        .get(key) as { failures: number; locked_until: number } | undefined;
      const failures = (row?.failures ?? 0) + 1;
      if (failures >= this.maxAttempts) {
        const lockedUntil = now + this.lockMs;
        this.db
          .prepare(
            `INSERT INTO login_attempts (login_key, failures, locked_until, updated_at)
             VALUES (?, 0, ?, ?)
             ON CONFLICT(login_key) DO UPDATE SET failures = 0, locked_until = excluded.locked_until, updated_at = excluded.updated_at`,
          )
          .run(key, lockedUntil, new Date(now).toISOString());
        return { locked: true, retryAfterMs: this.lockMs };
      }
      this.db
        .prepare(
          `INSERT INTO login_attempts (login_key, failures, locked_until, updated_at)
           VALUES (?, ?, 0, ?)
           ON CONFLICT(login_key) DO UPDATE SET failures = excluded.failures, updated_at = excluded.updated_at`,
        )
        .run(key, failures, new Date(now).toISOString());
      return { locked: false, retryAfterMs: 0 };
    }

    const state = this.attempts.get(key) ?? { count: 0, lockedUntil: 0 };
    state.count += 1;
    if (state.count >= this.maxAttempts) {
      state.count = 0;
      state.lockedUntil = now + this.lockMs;
    }
    this.attempts.set(key, state);
    return {
      locked: state.lockedUntil > now,
      retryAfterMs: Math.max(0, state.lockedUntil - now),
    };
  }

  reset(key: string): void {
    if (this.db) {
      this.db.prepare("DELETE FROM login_attempts WHERE login_key = ?").run(key);
      return;
    }
    this.attempts.delete(key);
  }
}
