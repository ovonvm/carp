import { mkdir } from "node:fs/promises";
import path from "node:path";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { recordPasswordHistory } from "../auth/password-history.js";
import {
  buildOtpauthUrl,
  consumeRecoveryCode,
  generateRecoveryCodes,
  generateTotpSecret,
  openTotpSecret,
  sealTotpSecret,
  verifyTotp,
} from "../auth/totp.js";
import {
  createSession,
  deleteOtherSessions,
  deleteSession,
  deleteSessionById,
  deleteSessionsOfUser,
  listSessionsOfUser,
} from "../auth/sessions.js";
import {
  createUser,
  deleteUserById,
  disableTotp,
  enableTotp,
  findUserByLogin,
  findUserByUsername,
  permissionsOfUser,
  setTotpCounter,
  setTotpPending,
  setTotpRecovery,
  setUserRootPath,
  toPublicUser,
} from "../auth/users.js";
import { validatePassword, validateUsername } from "../auth/validation.js";
import { loadBrand } from "../brand.js";
import type { AppDeps } from "../context.js";
import { loadAuth, requireAuth, requireCsrf } from "../http/auth.js";
import {
  clearSessionCookies,
  readSessionToken,
  setSessionCookie,
} from "../http/cookies.js";
import { HttpError, sendOk } from "../http/respond.js";
import { writeAudit } from "../audit.js";
import type { Router } from "../http/router.js";

interface LoginBody {
  username?: unknown;
  password?: unknown;
  totp?: unknown;
}

let dummyHash: Promise<string> | null = null;
async function dummyVerify(password: string): Promise<boolean> {
  dummyHash ??= hashPassword(`dummy-${Date.now()}-${Math.random()}`);
  return verifyPassword(await dummyHash, password);
}

export function registerAuthRoutes(router: Router, deps: AppDeps): void {
  router.post("/api/auth/login", async ({ req, res, body, ip }) => {
    const input = (body ?? {}) as LoginBody;
    const username = typeof input.username === "string" ? input.username.trim() : "";
    const password = typeof input.password === "string" ? input.password : "";
    const totp = typeof input.totp === "string" ? input.totp : "";
    if (!username || !password) throw new HttpError(400, "bad_request", "请输入用户名和密码");

    const key = `${ip}|${username.toLowerCase()}`;
    const gate = deps.limiter.check(key);
    if (!gate.allowed) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))));
      throw new HttpError(
        429,
        "rate_limited",
        `登录失败次数过多，请约 ${Math.ceil(gate.retryAfterMs / 60000)} 分钟后再试`,
      );
    }

    const user = findUserByLogin(deps.db, username);
    const valid = user
      ? await verifyPassword(user.password_hash, password)
      : (await dummyVerify(password), false);
    if (!user || !valid) {
      const failure = deps.limiter.fail(key);
      writeAudit(deps.db, { action: "auth.login_failed", userId: user?.id ?? null, target: username, ip });
      if (failure.locked) {
        writeAudit(deps.db, { action: "auth.lockout", userId: user?.id ?? null, target: username, ip });
      }
      deps.log.warn(`登录失败：${username}（ip=${ip}）`);
      throw new HttpError(401, "invalid_credentials", "用户名或密码不正确");
    }
    if (user.status !== "active") {
      throw new HttpError(403, "account_disabled", "该账号已被禁用，请联系管理员");
    }

    if (user.totp_enabled === 1) {
      if (!totp) {
        writeAudit(deps.db, { action: "auth.totp_failed", userId: user.id, target: username, ip, detail: "missing" });
        throw new HttpError(401, "totp_required", "请输入两步验证代码");
      }
      const secret = openTotpSecret(user.totp_secret ?? "", deps.config.security.secretKey);
      const verification = verifyTotp(secret, totp, user.totp_last_counter ?? 0);
      if (verification.ok) {
        setTotpCounter(deps.db, user.id, verification.counter);
      } else {
        const remaining = consumeRecoveryCode(user.totp_recovery, totp, deps.config.security.secretKey);
        if (remaining) {
          setTotpRecovery(deps.db, user.id, remaining);
        } else {
          const failure = deps.limiter.fail(key);
          writeAudit(deps.db, { action: "auth.totp_failed", userId: user.id, target: username, ip });
          if (failure.locked) {
            writeAudit(deps.db, { action: "auth.lockout", userId: user.id, target: username, ip });
          }
          throw new HttpError(401, "invalid_totp", "两步验证代码不正确");
        }
      }
    }

    const priorLogins = deps.db
      .prepare("SELECT COUNT(*) AS count FROM audit_log WHERE user_id = ? AND action = 'auth.login'")
      .get(user.id) as { count: number };
    const knownIp = deps.db
      .prepare("SELECT 1 FROM audit_log WHERE user_id = ? AND action = 'auth.login' AND ip = ? LIMIT 1")
      .get(user.id, ip);
    if (Number(priorLogins.count) > 0 && !knownIp) {
      writeAudit(deps.db, { action: "auth.login_new_ip", userId: user.id, target: username, ip });
    }

    deps.limiter.reset(key);
    const session = createSession(deps.db, user.id, deps.config.security.sessionTtlMs, {
      ip,
      userAgent: req.headers["user-agent"],
    });
    setSessionCookie(
      res,
      req,
      deps.config,
      session.token,
      Math.floor(deps.config.security.sessionTtlMs / 1000),
    );
    writeAudit(deps.db, { action: "auth.login", userId: user.id, target: username, ip });
    deps.log.info(`登录成功：${username}`);
    sendOk(res, { user: toPublicUser(user), csrfToken: session.csrfToken });
  });

  router.get("/api/auth/features", ({ res }) => {
    sendOk(res, {
      allowRegistration: deps.config.security.allowRegistration,
      allowSelfDeletion: deps.config.security.allowSelfDeletion,
    });
  });

  router.post("/api/auth/register", async ({ req, res, body, ip }) => {
    if (!deps.config.security.allowRegistration) {
      throw new HttpError(403, "forbidden", "管理员未开放自助注册");
    }
    const input = (body ?? {}) as {
      username?: unknown;
      email?: unknown;
      phone?: unknown;
      password?: unknown;
    };
    const username = typeof input.username === "string" ? input.username.trim() : "";
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    const phone = typeof input.phone === "string" ? input.phone.trim() : "";
    const password = typeof input.password === "string" ? input.password : "";

    if (!username && !email && !phone) {
      throw new HttpError(400, "bad_request", "请填写用户名、邮箱或手机号中的至少一项");
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpError(400, "bad_request", "邮箱格式不正确");
    }
    if (phone && !/^\+?[0-9]{6,20}$/.test(phone)) {
      throw new HttpError(400, "bad_request", "手机号格式不正确");
    }

    let name = username;
    if (!name) {
      const prefix = (email ? email.split("@")[0] : "") || `user${phone.slice(-4)}`;
      name = prefix.replace(/[^\p{L}\p{N}_.-]/gu, "").slice(0, 24) || `user${Date.now().toString().slice(-6)}`;
    }
    const nameCheck = validateUsername(name);
    if (!nameCheck.ok) throw new HttpError(400, "bad_request", nameCheck.message);
    if (findUserByUsername(deps.db, name)) {
      if (username) throw new HttpError(409, "conflict", `用户名「${name}」已被占用`);
      let suffix = 2;
      while (findUserByUsername(deps.db, `${name}${suffix}`)) suffix += 1;
      name = `${name}${suffix}`;
    }
    if (email) {
      const exists = deps.db.prepare("SELECT id FROM users WHERE email = ?").get(email);
      if (exists) throw new HttpError(409, "conflict", "该邮箱已注册");
    }
    if (phone) {
      const exists = deps.db.prepare("SELECT id FROM users WHERE phone = ?").get(phone);
      if (exists) throw new HttpError(409, "conflict", "该手机号已注册");
    }
    const passwordCheck = validatePassword(password, name);
    if (!passwordCheck.ok) throw new HttpError(400, "bad_request", passwordCheck.message);

    const key = `register|${ip}`;
    if (!deps.limiter.check(key).allowed) {
      throw new HttpError(429, "rate_limited", "注册过于频繁，请稍后再试");
    }
    // 每次尝试都计数；成功时下面 reset。旧实现只 check 不 fail，导致限流永不触发。
    deps.limiter.fail(key);

    let userId: number;
    try {
      const passwordHash = await hashPassword(password);
      userId = createUser(deps.db, {
        username: name,
        passwordHash,
        role: "standard",
        rootPath: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        email: email || null,
        phone: phone || null,
      });
      recordPasswordHistory(deps.db, userId, passwordHash);
    } catch (err) {
      // 并发注册时预检查可能同时通过，最终由唯一索引兜底。
      if (String((err as Error).message).includes("UNIQUE")) {
        throw new HttpError(409, "conflict", "该用户名、邮箱或手机号已被占用");
      }
      throw err;
    }
    // 实际存储目录用 uid，保证注销后重新注册也不会复用旧目录。
    const rootPath = `u${userId}`;
    setUserRootPath(deps.db, userId, rootPath);
    try {
      await mkdir(path.join(deps.fileRoot, rootPath), { recursive: true });
    } catch (err) {
      deleteUserById(deps.db, userId);
      deps.log.error(`注册建目录失败：${rootPath} ${String(err)}`);
      throw new HttpError(500, "internal_error", "创建用户目录失败，请稍后重试");
    }
    deps.limiter.reset(key);

    const user = findUserByUsername(deps.db, name);
    if (!user) throw new HttpError(500, "internal_error", "注册失败");
    const session = createSession(deps.db, user.id, deps.config.security.sessionTtlMs, {
      ip,
      userAgent: req.headers["user-agent"],
    });
    setSessionCookie(
      res,
      req,
      deps.config,
      session.token,
      Math.floor(deps.config.security.sessionTtlMs / 1000),
    );
    writeAudit(deps.db, { action: "auth.register", userId: user.id, target: name, ip });
    deps.log.info(`自助注册：${name}（id=${userId}，目录 ${rootPath}）`);
    sendOk(res, { user: toPublicUser(user), csrfToken: session.csrfToken }, 201);
  });

  router.post("/api/auth/logout", ({ req, res }) => {
    const auth = loadAuth(deps.db, req, deps.config.security.sessionIdleMs);
    if (auth) {
      const token = readSessionToken(req);
      if (token) deleteSession(deps.db, token);
    }
    clearSessionCookies(res, req, deps.config);
    writeAudit(deps.db, { action: "auth.logout", userId: auth?.user.id ?? null, target: auth?.user.username ?? null });
    sendOk(res, { loggedOut: true });
  });

  router.get("/api/auth/me", ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    sendOk(res, {
      user: toPublicUser(auth.user),
      csrfToken: auth.session.csrf_token,
      permissions: [...permissionsOfUser(deps.db, auth.user.id)],
    });
  });

  router.post("/api/auth/password", async ({ req, res, body, ip }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);

    const input = (body ?? {}) as { currentPassword?: unknown; newPassword?: unknown };
    const current = typeof input.currentPassword === "string" ? input.currentPassword : "";
    const next = typeof input.newPassword === "string" ? input.newPassword : "";

    const key = `password-change|${ip}|${auth.user.id}`;
    const gate = deps.limiter.check(key);
    if (!gate.allowed) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))));
      throw new HttpError(429, "rate_limited", "密码错误次数过多，请稍后再试");
    }
    if (!(await verifyPassword(auth.user.password_hash, current))) {
      deps.limiter.fail(key);
      throw new HttpError(400, "bad_request", "当前密码不正确");
    }
    deps.limiter.reset(key);
    const check = validatePassword(next, auth.user.username);
    if (!check.ok) throw new HttpError(400, "bad_request", check.message);
    if (current === next) throw new HttpError(400, "bad_request", "新密码不能与当前密码相同");
    recordPasswordHistory(deps.db, auth.user.id, auth.user.password_hash);
    deps.db
      .prepare(
        "UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
      )
      .run(await hashPassword(next), auth.user.id);
    deleteSessionsOfUser(deps.db, auth.user.id);
    clearSessionCookies(res, req, deps.config);
    writeAudit(deps.db, { action: "auth.password_changed", userId: auth.user.id, target: auth.user.username });

    deps.log.info(`修改密码：${auth.user.username}`);
    sendOk(res, { changed: true });
  });

  router.get("/api/auth/totp", ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    sendOk(res, { enabled: auth.user.totp_enabled === 1 });
  });

  router.post("/api/auth/totp/setup", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    if (auth.user.totp_enabled === 1) throw new HttpError(409, "conflict", "两步验证已开启");
    const brand = await loadBrand(deps);
    const secret = generateTotpSecret();
    const sealed = sealTotpSecret(secret, deps.config.security.secretKey);
    setTotpPending(deps.db, auth.user.id, sealed);
    sendOk(res, {
      secret,
      otpauthUrl: buildOtpauthUrl(
        brand.siteName.zh || brand.siteName.en || "本站",
        auth.user.username,
        secret,
      ),
    });
  });

  router.post("/api/auth/totp/enable", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    const input = (body ?? {}) as { code?: unknown };
    const code = typeof input.code === "string" ? input.code : "";
    if (!auth.user.totp_secret) throw new HttpError(400, "bad_request", "请先生成两步验证密钥");
    const secret = openTotpSecret(auth.user.totp_secret, deps.config.security.secretKey);
    const verification = verifyTotp(secret, code, 0);
    if (!verification.ok) throw new HttpError(400, "invalid_totp", "验证码不正确，请检查手机时间后重试");
    const recovery = generateRecoveryCodes(deps.config.security.secretKey);
    enableTotp(
      deps.db,
      auth.user.id,
      auth.user.totp_secret,
      JSON.stringify(recovery.hashes),
      0,
    );
    writeAudit(deps.db, { action: "auth.totp_enabled", userId: auth.user.id, target: auth.user.username });
    sendOk(res, { enabled: true, recoveryCodes: recovery.codes });
  });

  router.post("/api/auth/totp/disable", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    const input = (body ?? {}) as { password?: unknown; code?: unknown };
    const password = typeof input.password === "string" ? input.password : "";
    const code = typeof input.code === "string" ? input.code : "";
    if (!(await verifyPassword(auth.user.password_hash, password))) {
      throw new HttpError(400, "bad_request", "当前密码不正确");
    }
    if (auth.user.totp_enabled === 1) {
      const secret = openTotpSecret(auth.user.totp_secret ?? "", deps.config.security.secretKey);
      const verification = verifyTotp(secret, code, auth.user.totp_last_counter ?? 0);
      const remaining = verification.ok
        ? null
        : consumeRecoveryCode(auth.user.totp_recovery, code, deps.config.security.secretKey);
      if (!verification.ok && !remaining) {
        throw new HttpError(400, "invalid_totp", "验证码或恢复码不正确");
      }
    }
    disableTotp(deps.db, auth.user.id);
    writeAudit(deps.db, { action: "auth.totp_disabled", userId: auth.user.id, target: auth.user.username });
    sendOk(res, { enabled: false });
  });

  router.get("/api/auth/sessions", ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    const items = listSessionsOfUser(deps.db, auth.user.id).map((item) => ({
      ...item,
      current: item.id === auth.session.id,
    }));
    sendOk(res, { sessions: items });
  });

  router.delete("/api/auth/sessions/:id", ({ req, res, params }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    if (params.id === auth.session.id) {
      throw new HttpError(400, "bad_request", "当前设备请使用退出登录");
    }
    const removed = deleteSessionById(deps.db, auth.user.id, params.id ?? "");
    if (!removed) throw new HttpError(404, "not_found", "会话不存在");
    sendOk(res, { revoked: true });
  });

  router.post("/api/auth/sessions/revoke-others", ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    const count = deleteOtherSessions(deps.db, auth.user.id, auth.session.id);
    writeAudit(deps.db, { action: "auth.sessions_revoked", userId: auth.user.id, target: auth.user.username, detail: String(count) });
    sendOk(res, { revoked: count });
  });
}
