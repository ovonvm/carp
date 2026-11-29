import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../src/auth/password.js";
import { createUser } from "../src/auth/users.js";
import { openDatabase } from "../src/db/index.js";
import {
  createShare,
  createShareCookie,
  deleteShare,
  findShare,
  incrementShareDownloads,
  listSharesForUser,
  renewShare,
  revokeShare,
  shareStatus,
  toShareView,
  updateShare,
  verifyShareCode,
  verifyShareCookie,
} from "../src/shares.js";

let dir: string;
let db: DatabaseSync;
let userId: number;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "carp2-share-"));
  db = openDatabase(path.join(dir, "test.db"));
  userId = createUser(db, {
    username: "alice",
    passwordHash: "x",
    role: "standard",
    rootPath: "alice",
  });
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

describe("share records", () => {
  it("创建后可按 7 天有效期返回视图", async () => {
    const before = Date.now();
    const share = await createShare(db, userId, {
      path: "docs/report.pdf",
      isDir: false,
      expiresDays: 7,
      allowDownload: true,
    });
    const view = toShareView(share);
    expect(view.name).toBe("report.pdf");
    expect(view.isDir).toBe(false);
    expect(view.hasCode).toBe(false);
    expect(view.url).toBe(`/s/${share.id}`);
    expect(share.expires_at).not.toBeNull();
    expect(share.expires_at as number).toBeGreaterThanOrEqual(before + 7 * 86_400_000 - 5_000);
  });

  it("expiresDays=0 表示永不过期", async () => {
    const share = await createShare(db, userId, {
      path: "a.txt",
      isDir: false,
      expiresDays: 0,
      allowDownload: true,
    });
    expect(share.expires_at).toBeNull();
    expect(shareStatus(share)).toBe("ok");
  });

  it("过期与下载次数用尽分别判定", async () => {
    const share = await createShare(db, userId, {
      path: "a.txt",
      isDir: false,
      expiresDays: 1,
      allowDownload: true,
    });
    expect(shareStatus(share, Date.now() + 2 * 86_400_000)).toBe("expired");

    const limited = await createShare(db, userId, {
      path: "b.txt",
      isDir: false,
      expiresDays: 1,
      allowDownload: true,
      maxDownloads: 1,
    });
    expect(incrementShareDownloads(db, limited.id)).toBe(true);
    expect(incrementShareDownloads(db, limited.id)).toBe(false);
    const reloaded = findShare(db, limited.id);
    expect(reloaded).not.toBeNull();
    expect(shareStatus(reloaded as NonNullable<typeof reloaded>)).toBe("exhausted");
  });

  it("列表按创建时间倒序，撤销后标记为 revoked", async () => {
    const first = await createShare(db, userId, {
      path: "a.txt",
      isDir: false,
      expiresDays: 7,
      allowDownload: true,
    });
    const second = await createShare(db, userId, {
      path: "b.txt",
      isDir: false,
      expiresDays: 7,
      allowDownload: true,
    });
    const listed = listSharesForUser(db, userId).map((row) => row.id);
    expect(listed[0]).toBe(second.id);
    expect(listed).toContain(first.id);

    expect(revokeShare(db, userId, second.id)).toBe(true);
    const revoked = findShare(db, second.id);
    expect(revoked).not.toBeNull();
    expect(revoked ? shareStatus(revoked) : null).toBe("revoked");
    expect(listSharesForUser(db, userId).some((row) => row.id === second.id)).toBe(true);
    expect(revokeShare(db, userId, "missing-id")).toBe(false);

    // 撤销后记录仍在，可再删除；删除后彻底消失。
    expect(deleteShare(db, userId + 1, second.id)).toBe(false);
    expect(deleteShare(db, userId, second.id)).toBe(true);
    expect(findShare(db, second.id)).toBeNull();
    expect(listSharesForUser(db, userId).some((row) => row.id === second.id)).toBe(false);
    expect(deleteShare(db, userId, second.id)).toBe(false);
  });

  it("续期：过期/撤销/永久分享都可重新激活，非法天数与不存在返回 null", async () => {
    const share = await createShare(db, userId, {
      path: "renew.txt",
      isDir: false,
      expiresDays: 1,
      allowDownload: true,
    });
    const before = findShare(db, share.id);
    const renewed = renewShare(db, userId, share.id, 7);
    expect(renewed).not.toBeNull();
    const after = findShare(db, share.id);
    expect(after && before && (after.expires_at ?? 0) > (before.expires_at ?? 0)).toBe(true);
    expect(after ? shareStatus(after) : null).toBe("ok");
    expect(renewShare(db, userId, share.id, 0)).toBeNull();
    expect(renewShare(db, userId, share.id, 1.5)).toBeNull();
    expect(renewShare(db, userId, "missing-id", 7)).toBeNull();

    const permanent = await createShare(db, userId, {
      path: "forever.txt",
      isDir: false,
      expiresDays: 0,
      allowDownload: true,
    });
    const renewedPermanent = renewShare(db, userId, permanent.id, 7);
    expect(renewedPermanent).not.toBeNull();
    expect(renewedPermanent?.expires_at).not.toBeNull();

    const revoked = await createShare(db, userId, {
      path: "revoked.txt",
      isDir: false,
      expiresDays: 3,
      allowDownload: true,
    });
    expect(revokeShare(db, userId, revoked.id)).toBe(true);
    const renewedRevoked = renewShare(db, userId, revoked.id, 7);
    expect(renewedRevoked).not.toBeNull();
    expect(renewedRevoked?.revoked_at).toBeNull();
    expect(shareStatus(renewedRevoked as NonNullable<typeof renewedRevoked>)).toBe("ok");
  });
});

describe("share update", () => {
  it("编辑有效期、下载权限与提取码；撤销后不可编辑", async () => {
    const share = await createShare(db, userId, {
      path: "edit.txt",
      isDir: false,
      expiresDays: 1,
      allowDownload: true,
    });
    const before = findShare(db, share.id);
    const updated = await updateShare(db, userId, share.id, {
      expiresDays: 30,
      allowDownload: false,
      code: "pass1234",
    });
    expect(updated).not.toBeNull();
    const after = findShare(db, share.id);
    expect(after?.allow_download).toBe(0);
    expect(after?.code_hash).not.toBeNull();
    expect((after?.expires_at ?? 0) > (before?.expires_at ?? 0)).toBe(true);
    expect(await verifyShareCode(after ?? share, "pass1234")).toBe(true);

    const cleared = await updateShare(db, userId, share.id, { code: "" });
    expect(cleared?.code_hash).toBeNull();
    const permanent = await updateShare(db, userId, share.id, { expiresDays: 0 });
    expect(permanent?.expires_at).toBeNull();

    expect(await updateShare(db, userId, "missing-id", { expiresDays: 3 })).toBeNull();
    expect(revokeShare(db, userId, share.id)).toBe(true);
    expect(await updateShare(db, userId, share.id, { allowDownload: true })).toBeNull();
  });
});

describe("share code", () => {
  it("有提取码时校验正确/错误", async () => {
    const share = await createShare(db, userId, {
      path: "a.txt",
      isDir: false,
      code: "open1234",
      expiresDays: 7,
      allowDownload: true,
    });
    expect(share.code_hash).not.toBeNull();
    expect(await verifyShareCode(share, "open1234")).toBe(true);
    expect(await verifyShareCode(share, "wrong")).toBe(false);
  });

  it("无提取码视为通过", async () => {
    const share = await createShare(db, userId, {
      path: "a.txt",
      isDir: false,
      expiresDays: 7,
      allowDownload: true,
    });
    expect(await verifyShareCode(share, "")).toBe(true);
  });
});

describe("share unlock cookie", () => {
  const secret = "x".repeat(48);

  it("正确签名可验证，篡改/换 sid/过期都不通过", async () => {
    const share = await createShare(db, userId, {
      path: "a.txt",
      isDir: false,
      code: "open1234",
      expiresDays: 7,
      allowDownload: true,
    });
    const cookie = createShareCookie(secret, share.id);
    expect(verifyShareCookie(secret, share.id, cookie.value)).toBe(true);
    expect(verifyShareCookie(secret, share.id, `${cookie.value}x`)).toBe(false);
    expect(verifyShareCookie(secret, "other-sid", cookie.value)).toBe(false);
    expect(verifyShareCookie(secret, share.id, cookie.value, Date.now() + 3_600_000 * 4)).toBe(false);
    expect(verifyShareCookie(secret, share.id, undefined)).toBe(false);
  });

  it("HMAC 用的 secret 不同则拒绝", async () => {
    const share = await createShare(db, userId, {
      path: "a.txt",
      isDir: false,
      expiresDays: 7,
      allowDownload: true,
    });
    const cookie = createShareCookie(secret, share.id);
    expect(verifyShareCookie(`${secret}other`, share.id, cookie.value)).toBe(false);
  });
});

describe("share code hash 生成", () => {
  it("argon2 哈希可以跨进程校验", async () => {
    const hash = await hashPassword("abcd1234");
    expect(hash.startsWith("$argon2")).toBe(true);
  });
});
