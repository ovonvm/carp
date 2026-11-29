import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password.js";
import {
  avatarUrlOf,
  createUser,
  findUserById,
  setUserAvatar,
  setUserNickname,
  toPublicUser,
} from "../src/auth/users.js";
import { openDatabase } from "../src/db/index.js";
import { cleanNickname, detectAvatar, inspectGif } from "../src/routes/profile.js";
import { HttpError } from "../src/http/respond.js";

let dir: string;
let db: DatabaseSync;
let userId: number;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-profile-"));
  db = openDatabase(path.join(dir, "test.db"));
  userId = createUser(db, {
    username: "alice",
    passwordHash: await hashPassword("alice12345"),
    role: "standard",
    rootPath: "alice",
  });
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe("profile nickname", () => {
  it("昵称可空、可重复，并且不会改变用户名", () => {
    expect(cleanNickname("  Alice  ")).toBe("Alice");
    expect(cleanNickname("Alice")).toBe("Alice");
    expect(cleanNickname("")).toBeNull();
    expect(cleanNickname(null)).toBeNull();
    setUserNickname(db, userId, "Alice");
    const user = findUserById(db, userId);
    expect(user?.username).toBe("alice");
    expect(toPublicUser(user!).nickname).toBe("Alice");
  });

  it("拒绝超长与控制字符", () => {
    expect(() => cleanNickname("x".repeat(33))).toThrow(HttpError);
    expect(() => cleanNickname("bad\u0000name")).toThrow(HttpError);
  });

  it("头像 URL 随文件名变化", () => {
    expect(avatarUrlOf({ id: userId, avatar: null })).toBeNull();
    setUserAvatar(db, userId, "1-abc.png");
    const user = findUserById(db, userId);
    expect(user?.avatar).toBe("1-abc.png");
    expect(toPublicUser(user!).avatarUrl).toBe(`/api/avatar/${userId}?v=1-abc.png`);
  });
});

describe("avatar image sniffing", () => {
  it("识别 PNG / JPEG / WebP / GIF", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(detectAvatar(png)).toEqual({ ext: "png", mime: "image/png" });
    expect(detectAvatar(Buffer.from([0xff, 0xd8, 0xff, 0x00]))).toEqual({
      ext: "jpg",
      mime: "image/jpeg",
    });
    const webp = Buffer.concat([
      Buffer.from("RIFF"),
      Buffer.alloc(4),
      Buffer.from("WEBP"),
    ]);
    expect(detectAvatar(webp)).toEqual({ ext: "webp", mime: "image/webp" });

    const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
    expect(detectAvatar(gif)).toEqual({ ext: "gif", mime: "image/gif" });
    expect(inspectGif(gif)).toEqual({ width: 1, height: 1, frames: 1 });
  });

  it("拒绝 SVG、空内容与损坏 GIF", () => {
    expect(detectAvatar(Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"))).toBeNull();
    expect(detectAvatar(Buffer.alloc(0))).toBeNull();
    expect(inspectGif(Buffer.from("GIF89a"))).toBeNull();
  });

  it("能读出大于 1024 的 GIF 画布，供路由拒绝", () => {
    const gif = Buffer.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
      0xd0, 0x07, 0x01, 0x00, 0x00, 0x00, 0x00,
      0x2c, 0x00, 0x00, 0x00, 0x00, 0xd0, 0x07, 0x01, 0x00, 0x00,
      0x02, 0x01, 0x00, 0x00, 0x3b,
    ]);
    expect(inspectGif(gif)).toMatchObject({ width: 2000, height: 1, frames: 1 });
  });
});
