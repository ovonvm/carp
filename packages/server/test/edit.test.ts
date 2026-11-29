import { describe, expect, it } from "vitest";
import { EDIT_SESSION_TTL_MS, EditSessionStore, sha256Of } from "../src/edit.js";

describe("EditSessionStore", () => {
  it("创建后可读，过期后失效", () => {
    const store = new EditSessionStore();
    const created = store.create(1, "a/b.txt", "b.txt", 1000);
    expect(store.get(created.id, 1, 1000)?.path).toBe("a/b.txt");
    expect(store.get(created.id, 1, 1000 + EDIT_SESSION_TTL_MS)).toBeNull();
    expect(store.get(created.id, 1, 1000)).toBeNull();
  });

  it("归属校验与会话关闭", () => {
    const store = new EditSessionStore();
    const created = store.create(1, "a.txt", "a.txt");
    expect(store.get(created.id, 2)).toBeNull();
    expect(store.close(created.id, 2)).toBe(false);
    expect(store.close(created.id, 1)).toBe(true);
    expect(store.get(created.id, 1)).toBeNull();
  });

  it("touch 延长有效期，clearUser 清空该用户全部会话", () => {
    const store = new EditSessionStore();
    const first = store.create(1, "a.txt", "a.txt", 1000);
    const second = store.create(1, "b.txt", "b.txt", 1000);
    store.touch(first.id, 1000 + EDIT_SESSION_TTL_MS - 1);
    expect(store.get(first.id, 1, 1000 + EDIT_SESSION_TTL_MS + 1000)?.path).toBe("a.txt");
    store.clearUser(1);
    expect(store.get(first.id, 1)).toBeNull();
    expect(store.get(second.id, 1)).toBeNull();
  });

  it("sha256Of 输出稳定的十六进制摘要", () => {
    expect(sha256Of(Buffer.from("carp2"))).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Of(Buffer.from("carp2"))).not.toBe(sha256Of(Buffer.from("carp3")));
  });
});
