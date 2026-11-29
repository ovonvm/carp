import path from "node:path";
import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import type { AppDeps } from "../context.js";
import { requireAuth, requireCsrf } from "../http/auth.js";
import { readRawBody } from "../http/body.js";
import { HttpError, sendOk } from "../http/respond.js";
import { sendFile } from "../http/static.js";
import {
  clearUserAvatar,
  findUserById,
  setUserAvatar,
  setUserNickname,
  toPublicUser,
} from "../auth/users.js";
import { writeAudit } from "../audit.js";
import type { Router } from "../http/router.js";

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const NICKNAME_MAX = 32;
const GIF_MAX_DIMENSION = 1024;
const GIF_MAX_FRAMES = 300;

export interface AvatarImage {
  ext: "png" | "jpg" | "webp" | "gif";
  mime: string;
}

export interface GifInfo {
  width: number;
  height: number;
  frames: number;
}

export function detectAvatar(bytes: Buffer): AvatarImage | null {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { ext: "png", mime: "image/png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  if (
    bytes.length >= 10 &&
    (bytes.subarray(0, 6).toString("ascii") === "GIF87a" ||
      bytes.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    return { ext: "gif", mime: "image/gif" };
  }
  return null;
}

function skipGifSubBlocks(bytes: Buffer, start: number): number {
  let offset = start;
  while (offset < bytes.length) {
    const size = bytes[offset++];
    if (size === 0) return offset;
    offset += size;
    if (offset > bytes.length) return -1;
  }
  return -1;
}

/**
 * 只解析结构并统计画布/帧数，不解码像素；用于在写盘前拒绝超大 GIF。
 * 返回的 width/height 是所有帧（含偏移）能覆盖到的最大画布。
 */
export function inspectGif(bytes: Buffer): GifInfo | null {
  if (bytes.length < 13) return null;
  const header = bytes.subarray(0, 6).toString("ascii");
  if (header !== "GIF87a" && header !== "GIF89a") return null;
  let maxWidth = bytes.readUInt16LE(6);
  let maxHeight = bytes.readUInt16LE(8);
  let offset = 13;
  const packed = bytes[10];
  if (packed & 0x80) offset += 3 * (1 << ((packed & 0x07) + 1));
  if (offset > bytes.length) return null;

  let frames = 0;
  let sawTrailer = false;
  while (offset < bytes.length) {
    const marker = bytes[offset++];
    if (marker === 0x3b) {
      sawTrailer = true;
      break;
    }
    if (marker === 0x21) {
      if (offset >= bytes.length) return null;
      offset++; // extension label
      offset = skipGifSubBlocks(bytes, offset);
      if (offset < 0) return null;
      continue;
    }
    if (marker !== 0x2c) return null;
    if (offset + 9 > bytes.length) return null;
    const left = bytes.readUInt16LE(offset);
    const top = bytes.readUInt16LE(offset + 2);
    const frameWidth = bytes.readUInt16LE(offset + 4);
    const frameHeight = bytes.readUInt16LE(offset + 6);
    const framePacked = bytes[offset + 8];
    offset += 9;
    if (framePacked & 0x80) {
      offset += 3 * (1 << ((framePacked & 0x07) + 1));
      if (offset > bytes.length) return null;
    }
    if (offset >= bytes.length) return null;
    offset++; // LZW minimum code size
    offset = skipGifSubBlocks(bytes, offset);
    if (offset < 0) return null;
    frames++;
    maxWidth = Math.max(maxWidth, left + frameWidth);
    maxHeight = Math.max(maxHeight, top + frameHeight);
  }
  if (!sawTrailer || frames === 0) return null;
  return { width: maxWidth, height: maxHeight, frames };
}

function avatarDir(deps: AppDeps): string {
  return path.join(deps.dataDir, "avatars");
}

export function cleanNickname(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") throw new HttpError(400, "bad_request", "昵称格式不正确");
  const value = raw.trim().replace(/\s+/g, " ");
  if (value.length > NICKNAME_MAX) {
    throw new HttpError(400, "bad_request", `昵称不能超过 ${NICKNAME_MAX} 个字符`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new HttpError(400, "bad_request", "昵称包含不可用字符");
  }
  return value || null;
}

/** 个人资料与头像；头像公开读取，便于匿名分享页显示分享者头像。 */
export function registerProfileRoutes(router: Router, deps: AppDeps): void {
  router.patch("/api/me/profile", ({ req, res, body }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    const input = (body ?? {}) as Record<string, unknown>;
    const nickname = cleanNickname(input.nickname);
    setUserNickname(deps.db, auth.user.id, nickname);
    const updated = findUserById(deps.db, auth.user.id);
    if (!updated) throw new HttpError(404, "not_found", "用户不存在");
    writeAudit(deps.db, {
      action: "profile.nickname",
      userId: auth.user.id,
      target: auth.user.username,
      detail: { nickname },
    });
    sendOk(res, { user: toPublicUser(updated) });
  });

  router.post("/api/me/avatar", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    const bytes = await readRawBody(req, MAX_AVATAR_BYTES);
    if (bytes.length === 0) throw new HttpError(400, "bad_request", "头像文件为空");
    const image = detectAvatar(bytes);
    if (!image) throw new HttpError(400, "bad_request", "只支持 PNG、JPEG、WebP、GIF 头像");
    if (image.ext === "gif") {
      const info = inspectGif(bytes);
      if (!info) throw new HttpError(400, "bad_request", "GIF 头像文件已损坏");
      if (info.width > GIF_MAX_DIMENSION || info.height > GIF_MAX_DIMENSION) {
        throw new HttpError(400, "bad_request", `GIF 头像尺寸不能超过 ${GIF_MAX_DIMENSION}×${GIF_MAX_DIMENSION}`);
      }
      if (info.frames > GIF_MAX_FRAMES) {
        throw new HttpError(400, "bad_request", `GIF 头像帧数不能超过 ${GIF_MAX_FRAMES}`);
      }
    }

    const file = `${auth.user.id}-${Date.now()}-${randomBytes(4).toString("hex")}.${image.ext}`;
    await mkdir(avatarDir(deps), { recursive: true });
    await writeFile(path.join(avatarDir(deps), file), bytes, { mode: 0o600 });
    const previous = auth.user.avatar;
    setUserAvatar(deps.db, auth.user.id, file);
    if (previous && previous !== file) {
      await rm(path.join(avatarDir(deps), previous), { force: true }).catch(() => {});
    }
    const updated = findUserById(deps.db, auth.user.id);
    if (!updated) throw new HttpError(404, "not_found", "用户不存在");
    writeAudit(deps.db, {
      action: "profile.avatar",
      userId: auth.user.id,
      target: auth.user.username,
      detail: { mime: image.mime, bytes: bytes.length },
    });
    deps.log.info(`头像已更新：${auth.user.username}`);
    sendOk(res, { user: toPublicUser(updated) });
  });

  router.delete("/api/me/avatar", async ({ req, res }) => {
    const auth = requireAuth(deps.db, req, deps.config.security.sessionIdleMs);
    requireCsrf(req, auth);
    const previous = auth.user.avatar;
    clearUserAvatar(deps.db, auth.user.id);
    if (previous) {
      await rm(path.join(avatarDir(deps), previous), { force: true }).catch(() => {});
    }
    const updated = findUserById(deps.db, auth.user.id);
    if (!updated) throw new HttpError(404, "not_found", "用户不存在");
    writeAudit(deps.db, {
      action: "profile.avatar_remove",
      userId: auth.user.id,
      target: auth.user.username,
    });
    sendOk(res, { user: toPublicUser(updated) });
  });

  router.get("/api/avatar/:userId", async ({ req, res, params }) => {
    const id = Number(params.userId);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, "not_found", "头像不存在");
    const user = findUserById(deps.db, id);
    if (!user?.avatar) throw new HttpError(404, "not_found", "头像不存在");
    const file = path.join(avatarDir(deps), user.avatar);
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      await sendFile(req, res, file, "public, max-age=31536000, immutable");
    } catch {
      throw new HttpError(404, "not_found", "头像不存在");
    }
  });
}
