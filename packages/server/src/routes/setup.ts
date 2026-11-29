import { timingSafeEqual } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { recordPasswordHistory } from "../auth/password-history.js";
import { validatePassword, validateUsername } from "../auth/validation.js";
import { createSession } from "../auth/sessions.js";
import {
  createUser,
  deleteUserById,
  findUserByUsername,
  setUserRootPath,
  toPublicUser,
} from "../auth/users.js";
import { hashPassword } from "../auth/password.js";
import type { AppDeps } from "../context.js";
import { clientIp, isLoopbackIp } from "../http/client.js";
import { setSessionCookie } from "../http/cookies.js";
import { HttpError, sendOk } from "../http/respond.js";
import { writeAudit } from "../audit.js";
import { isSetupComplete, markSetupComplete } from "../setup-state.js";
import type { Router } from "../http/router.js";

interface SetupBody {
  username?: unknown;
  password?: unknown;
  setupToken?: unknown;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * 首次初始化：仅在初始化标记不存在时可用。
 * 安全边界：未配置 setup token 时只允许本机；配置后必须携带匹配 token。
 */
export function registerSetupRoutes(router: Router, deps: AppDeps): void {
  router.post("/api/setup", async ({ req, res, body, ip }) => {
    if (isSetupComplete(deps.db)) {
      throw new HttpError(409, "already_setup", "系统已完成初始化，请直接登录");
    }

    const input = (body ?? {}) as SetupBody;
    const setupToken = (process.env.CARP2_SETUP_TOKEN || deps.config.security.setupToken || "").trim();
    const supplied = typeof input.setupToken === "string" ? input.setupToken : "";
    const remoteIp = ip || clientIp(req, deps.config);
    const proxied =
      Boolean(req.headers["x-forwarded-for"]) ||
      Boolean(req.headers["x-real-ip"]) ||
      Boolean(req.headers.forwarded);
    if (setupToken) {
      if (!supplied || !safeEqual(setupToken, supplied)) {
        writeAudit(deps.db, { action: "setup.blocked", target: "setup", ip: remoteIp, detail: "bad token" });
        throw new HttpError(403, "forbidden", "初始化令牌不正确");
      }
    } else if (!isLoopbackIp(remoteIp) || proxied) {
      writeAudit(deps.db, {
        action: "setup.blocked",
        target: "setup",
        ip: remoteIp,
        detail: proxied ? "proxy header without setup token" : "non-loopback without setup token",
      });
      throw new HttpError(403, "forbidden", "首次初始化只允许从本机进行，或先配置 CARP2_SETUP_TOKEN");
    }

    const username = typeof input.username === "string" ? input.username.trim() : "";
    const password = typeof input.password === "string" ? input.password : "";

    const nameCheck = validateUsername(username);
    if (!nameCheck.ok) throw new HttpError(400, "bad_request", nameCheck.message);
    const passwordCheck = validatePassword(password, username);
    if (!passwordCheck.ok) throw new HttpError(400, "bad_request", passwordCheck.message);

    const passwordHash = await hashPassword(password);
    // 与其他账号一致使用 uid 作为物理目录，避免用户名大小写/保留名映射到同一目录。
    const userId = createUser(deps.db, {
      username,
      passwordHash,
      role: "admin",
      rootPath: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      isSuper: true,
    });
    const rootPath = `u${userId}`;
    setUserRootPath(deps.db, userId, rootPath);
    recordPasswordHistory(deps.db, userId, passwordHash);
    try {
      await mkdir(path.join(deps.fileRoot, rootPath), { recursive: true });
    } catch (err) {
      deleteUserById(deps.db, userId);
      deps.log.error(`初始化管理员目录失败：${rootPath} ${String(err)}`);
      throw new HttpError(500, "internal_error", "创建管理员目录失败，请稍后重试");
    }
    markSetupComplete(deps.db);

    const user = findUserByUsername(deps.db, username);
    if (!user) throw new HttpError(500, "internal_error", "创建管理员失败");

    // 首次初始化时启用清单标记为默认的插件（预览体系随包即用）。
    for (const pluginId of deps.plugins.defaultEnabledIds()) {
      try {
        deps.plugins.setEnabled(pluginId, true, userId);
        deps.pluginHost.load(pluginId);
        deps.log.info(`已启用默认插件：${pluginId}`);
      } catch (error) {
        deps.log.warn(`默认插件 ${pluginId} 启用失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const session = createSession(deps.db, userId, deps.config.security.sessionTtlMs, {
      ip: remoteIp,
      userAgent: req.headers["user-agent"],
    });
    setSessionCookie(
      res,
      req,
      deps.config,
      session.token,
      Math.floor(deps.config.security.sessionTtlMs / 1000),
    );

    deps.log.info(`初始化完成，管理员：${username}（id=${userId}）`);
    sendOk(
      res,
      {
        user: toPublicUser(user),
        csrfToken: session.csrfToken,
      },
      201,
    );
  });
}
