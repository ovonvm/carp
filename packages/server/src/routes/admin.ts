import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Role } from "@carp2/shared";
import { ROLES } from "@carp2/shared";
import { deleteUserAccount, transferSuper } from "../admin-users.js";
import { hashPassword } from "../auth/password.js";
import { recordPasswordHistory } from "../auth/password-history.js";
import { deleteSessionsOfUser } from "../auth/sessions.js";
import {
  countUsers,
  createUser,
  deleteUserById,
  findUserById,
  findUserByUsername,
  listUsers,
  resetUserPassword,
  setUserRootPath,
  toPublicUser,
  updateUserAccount,
} from "../auth/users.js";
import { validatePassword, validateUsername } from "../auth/validation.js";
import { saveConfig } from "../config.js";
import type { AppDeps } from "../context.js";
import { configFile as defaultConfigFile } from "../paths.js";
import { requireAuth, requireCsrf, requireSuper } from "../http/auth.js";
import { HttpError, sendOk } from "../http/respond.js";
import { writeAudit } from "../audit.js";
import { pageSlice, readPage } from "../http/pagination.js";
import type { Router } from "../http/router.js";

interface CreateUserBody {
  username?: unknown;
  password?: unknown;
  role?: unknown;
  mustChangePassword?: unknown;
}

/** 后台用户管理：列出、新建、彻底删除（仅超管；唯一超管与当前账号不可删）。 */
export function registerAdminRoutes(router: Router, deps: AppDeps): void {
  router.get("/api/admin/users", ({ req, res, url }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    const usageRows = deps.db.prepare("SELECT user_id, bytes, files FROM user_usage").all() as unknown as {
      user_id: number;
      bytes: number;
      files: number;
    }[];
    const usage = new Map(usageRows.map((row) => [row.user_id, row]));
    const defaultQuotaBytes = deps.config.limits.quotaPerUser;
    const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const allUsers = listUsers(deps.db).map((user) => {
      const row = usage.get(user.id);
      return { ...user, usageBytes: row?.bytes ?? 0, usageFiles: row?.files ?? 0 };
    });
    const users = query
      ? allUsers.filter((user) =>
          [user.username, user.email ?? "", user.phone ?? ""].some((value) =>
            value.toLowerCase().includes(query),
          ),
        )
      : allUsers;
    const page = pageSlice(users, readPage(url));
    sendOk(res, {
      users: page.items,
      total: page.total,
      page: page.page,
      pageSize: page.pageSize,
      defaultQuotaBytes,
    });
  });

  router.get("/api/admin/security", ({ req, res }) => {
    requireSuper(requireAuth(deps.db, req, deps.config.security.sessionIdleMs));
    sendOk(res, {
      allowRegistration: deps.config.security.allowRegistration,
      allowSelfDeletion: deps.config.security.allowSelfDeletion,
    });
  });

  router.put("/api/admin/security", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);
    const input = (body ?? {}) as { allowRegistration?: unknown; allowSelfDeletion?: unknown };
    if (typeof input.allowRegistration === "boolean") {
      deps.config.security.allowRegistration = input.allowRegistration;
    }
    if (typeof input.allowSelfDeletion === "boolean") {
      deps.config.security.allowSelfDeletion = input.allowSelfDeletion;
    }
    const configFilePath = deps.configFile ?? defaultConfigFile;
    await saveConfig(deps.config, configFilePath);
    writeAudit(deps.db, {
      action: "admin.security.update",
      userId: auth.user.id,
      detail: {
        allowRegistration: deps.config.security.allowRegistration,
        allowSelfDeletion: deps.config.security.allowSelfDeletion,
      },
    });
    sendOk(res, {
      allowRegistration: deps.config.security.allowRegistration,
      allowSelfDeletion: deps.config.security.allowSelfDeletion,
    });
  });

  router.get("/api/admin/security/alerts", ({ req, res }) => {
    requireSuper(requireAuth(deps.db, req, deps.config.security.sessionIdleMs));
    const rows = deps.db
      .prepare(
        `SELECT at, action, target, ip, detail FROM audit_log
         WHERE action IN ('auth.lockout','auth.login_new_ip','auth.totp_failed','auth.totp_enabled','auth.totp_disabled','auth.sessions_revoked','setup.blocked','admin.user.reset_password')
         ORDER BY id DESC LIMIT 8`,
      )
      .all() as unknown as { at: string; action: string; target: string | null; ip: string | null; detail: string | null }[];
    sendOk(res, { alerts: rows });
  });

  router.post("/api/admin/users", async ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);

    const input = (body ?? {}) as CreateUserBody;
    const username = typeof input.username === "string" ? input.username.trim() : "";
    const password = typeof input.password === "string" ? input.password : "";
    const role = typeof input.role === "string" ? (input.role as Role) : "standard";

    if (!ROLES.includes(role) || role === "admin") {
      throw new HttpError(400, "bad_request", "新用户的角色只能是标准用户、只读用户、仅预览或禁用");
    }
    const nameCheck = validateUsername(username);
    if (!nameCheck.ok) throw new HttpError(400, "bad_request", nameCheck.message);
    const passwordCheck = validatePassword(password, username);
    if (!passwordCheck.ok) throw new HttpError(400, "bad_request", passwordCheck.message);
    if (findUserByUsername(deps.db, username)) {
      throw new HttpError(409, "conflict", `用户名「${username}」已被占用`);
    }

    const passwordHash = await hashPassword(password);
    // 目录名用 uid 而不是用户名：Windows 的 Unicode 大小写折叠会让两个不同用户名
    // 指向同一个目录，造成跨账号文件混用。root_path 仍单独字段，旧账号不受影响。
    const userId = createUser(deps.db, {
      username,
      passwordHash,
      role,
      rootPath: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      mustChangePassword: input.mustChangePassword !== false,
    });
    recordPasswordHistory(deps.db, userId, passwordHash);
    const rootPath = `u${userId}`;
    setUserRootPath(deps.db, userId, rootPath);
    try {
      await mkdir(path.join(deps.fileRoot, rootPath), { recursive: true });
    } catch (err) {
      deleteUserById(deps.db, userId);
      deps.log.error(`创建用户目录失败：${rootPath} ${String(err)}`);
      throw new HttpError(500, "internal_error", "创建用户目录失败，请稍后重试");
    }

    const created = findUserByUsername(deps.db, username);
    if (!created) throw new HttpError(500, "internal_error", "创建用户失败");
    writeAudit(deps.db, {
      action: "admin.user.create",
      userId: auth.user.id,
      target: username,
      ip: req.socket.remoteAddress ?? null,
      detail: { role, mustChangePassword: input.mustChangePassword !== false, rootPath },
    });
    deps.log.info(`创建用户：${username}（${role}，id=${userId}，共 ${countUsers(deps.db)} 人）`);
    sendOk(res, { user: toPublicUser(created) }, 201);
  });


  router.patch("/api/admin/users/:id", async ({ req, res, params, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);
    const targetId = Number(params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) throw new HttpError(400, "bad_request", "用户 id 不合法");
    const target = findUserById(deps.db, targetId);
    if (!target) throw new HttpError(404, "not_found", "用户不存在");
    const input = (body ?? {}) as { role?: unknown; status?: unknown; quotaBytes?: unknown };
    const role = typeof input.role === "string" ? (input.role as Role) : undefined;
    const status = input.status === "active" || input.status === "disabled" ? input.status : undefined;
    const quotaBytes = typeof input.quotaBytes === "number" ? input.quotaBytes : undefined;
    if (role !== undefined && (!ROLES.includes(role) || role === "admin")) {
      throw new HttpError(400, "bad_request", "角色只能是标准用户、只读用户、仅预览或禁用");
    }
    if (input.status !== undefined && status === undefined) throw new HttpError(400, "bad_request", "状态不合法");
    if (quotaBytes !== undefined && (!Number.isInteger(quotaBytes) || quotaBytes < 0)) {
      throw new HttpError(400, "bad_request", "配额必须是大于等于 0 的整数");
    }
    if (target.is_super === 1 && (role !== undefined || status === "disabled")) {
      throw new HttpError(400, "bad_request", "超管账号不能直接改角色或禁用，请先移交超管");
    }
    if (target.id === auth.user.id && status === "disabled") {
      throw new HttpError(400, "bad_request", "不能禁用当前登录的账号");
    }
    updateUserAccount(deps.db, target.id, { role, status, quotaBytes });
    if (status === "disabled") deleteSessionsOfUser(deps.db, target.id);
    writeAudit(deps.db, {
      action: "admin.user.update",
      userId: auth.user.id,
      target: target.username,
      ip: req.socket.remoteAddress ?? null,
      detail: { role: role ?? null, status: status ?? null, quotaBytes: quotaBytes ?? null },
    });
    sendOk(res, { user: toPublicUser(findUserById(deps.db, target.id) ?? target) });
  });

  router.post("/api/admin/users/:id/reset-password", async ({ req, res, params, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);
    const targetId = Number(params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) throw new HttpError(400, "bad_request", "用户 id 不合法");
    const target = findUserById(deps.db, targetId);
    if (!target) throw new HttpError(404, "not_found", "用户不存在");
    if (target.is_super === 1 && target.id !== auth.user.id) {
      throw new HttpError(403, "forbidden", "超管密码只能由本人修改");
    }
    const input = (body ?? {}) as { password?: unknown };
    const password = typeof input.password === "string" ? input.password : "";
    const passwordCheck = validatePassword(password, target.username);
    if (!passwordCheck.ok) throw new HttpError(400, "bad_request", passwordCheck.message);
    if (target.password_hash) recordPasswordHistory(deps.db, target.id, target.password_hash);
    resetUserPassword(deps.db, target.id, await hashPassword(password));
    deleteSessionsOfUser(deps.db, target.id);
    writeAudit(deps.db, {
      action: "admin.user.reset_password",
      userId: auth.user.id,
      target: target.username,
      ip: req.socket.remoteAddress ?? null,
    });
    sendOk(res, { reset: true });
  });

  router.delete("/api/admin/users/:id", async ({ req, res, params, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);

    const targetId = Number(params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      throw new HttpError(400, "bad_request", "用户 id 不合法");
    }
    const input = (body ?? {}) as { confirmUsername?: unknown };
    const confirmUsername = typeof input.confirmUsername === "string" ? input.confirmUsername.trim() : "";
    if (!confirmUsername) {
      throw new HttpError(400, "bad_request", "请输入用户名以确认删除");
    }

    const deleted = await deleteUserAccount(deps, targetId, confirmUsername, auth.user.id);
    sendOk(res, { deleted: true, user: { id: deleted.id, username: deleted.username } });
  });

  router.post("/api/admin/transfer-super", async ({ req, res, body, ip }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireSuper(auth);
    requireCsrf(req, auth);

    const input = (body ?? {}) as { username?: unknown; password?: unknown };
    const username = typeof input.username === "string" ? input.username.trim() : "";
    const password = typeof input.password === "string" ? input.password : "";
    if (!username || !password) throw new HttpError(400, "bad_request", "请输入目标用户名与当前密码");

    const key = `transfer-super|${ip}|${auth.user.id}`;
    const gate = deps.limiter.check(key);
    if (!gate.allowed) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))));
      throw new HttpError(429, "rate_limited", "密码错误次数过多，请稍后再试");
    }
    let result;
    try {
      result = await transferSuper(deps, auth.user.id, username, password);
    } catch (err) {
      if (err instanceof HttpError && err.code === "invalid_credentials") deps.limiter.fail(key);
      throw err;
    }
    deps.limiter.reset(key);
    sendOk(res, { ...result });
  });
}
