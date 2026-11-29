import { describe, expect, it } from "vitest";
import { Router } from "../src/http/router.js";
import { toSafeRelPath } from "../src/http/static.js";

describe("Router", () => {
  it("匹配静态路径", () => {
    const router = new Router();
    router.get("/api/health", () => undefined);
    expect(router.match("GET", "/api/health")).not.toBeNull();
  });

  it("大小写不同的方法不匹配", () => {
    const router = new Router();
    router.get("/api/health", () => undefined);
    expect(router.match("POST", "/api/health")).toBeNull();
  });

  it("提取路径参数", () => {
    const router = new Router();
    router.get("/api/users/:id", () => undefined);
    const match = router.match("GET", "/api/users/42");
    expect(match?.params.id).toBe("42");
  });

  it("路径参数会解码", () => {
    const router = new Router();
    router.get("/api/fs/:name", () => undefined);
    const match = router.match("GET", "/api/fs/a%20b");
    expect(match?.params.name).toBe("a b");
  });

  it("忽略多余斜杠", () => {
    const router = new Router();
    router.get("/api/health", () => undefined);
    expect(router.match("GET", "/api//health/")).not.toBeNull();
  });

  it("HEAD 复用 GET 路由（媒体播放器用它探测源）", () => {
    const router = new Router();
    router.get("/api/preview/sessions/:id/raw", () => undefined);
    expect(router.match("HEAD", "/api/preview/sessions/abc/raw")?.params.id).toBe("abc");
  });
});

describe("toSafeRelPath", () => {
  it("保留普通相对路径", () => {
    expect(toSafeRelPath("/assets/app.js")).toBe("assets/app.js");
    expect(toSafeRelPath("/")).toBe("");
  });

  it("拒绝穿越", () => {
    expect(toSafeRelPath("/../secret")).toBeNull();
    expect(toSafeRelPath("/a/../../secret")).toBeNull();
    expect(toSafeRelPath("/%2e%2e/secret")).toBeNull();
  });

  it("拒绝盘符与 UNC", () => {
    expect(toSafeRelPath("/C:/Windows")).toBeNull();
    expect(toSafeRelPath("//server/share")).toBeNull();
  });

  it("拒绝点文件与空字节", () => {
    expect(toSafeRelPath("/.env")).toBeNull();
    expect(toSafeRelPath("/a%00b")).toBeNull();
  });
});
