import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createDownloadToken, parseRange, sendDownload, verifyDownloadToken } from "../src/downloads.js";

const secret = "0123456789abcdef0123456789abcdef";

describe("downloads", () => {
  it("票据可签发与验证，中文文件名与子路径保持", () => {
    const { token } = createDownloadToken(secret, 7, "docs/计划 v1.md", 60_000);
    const claim = verifyDownloadToken(secret, token);
    expect(claim).toMatchObject({ userId: 7, path: "docs/计划 v1.md", name: "计划 v1.md" });
  });

  it("篡改签名、换 secret、过期都被拒绝", () => {
    const { token } = createDownloadToken(secret, 7, "a.txt", 60_000);
    const dot = token.lastIndexOf(".");
    const flipped =
      token.slice(0, dot + 1) + (token.slice(dot + 1)[0] === "A" ? "B" : "A") + token.slice(dot + 2);
    expect(verifyDownloadToken(secret, flipped)).toBeNull();
    expect(verifyDownloadToken("f".repeat(32), token)).toBeNull();
    const expired = createDownloadToken(secret, 7, "a.txt", -1).token;
    expect(verifyDownloadToken(secret, expired)).toBeNull();
  });

  it("Range 头解析覆盖闭区间、开区间、后缀与非法值", () => {
    expect(parseRange("bytes=0-3", 10)).toEqual({ start: 0, end: 3 });
    expect(parseRange("bytes=5-", 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange("bytes=9-10", 10)).toEqual({ start: 9, end: 9 });
    expect(parseRange("bytes=10-", 10)).toBe("invalid");
    expect(parseRange("bytes=-", 10)).toBe("invalid");
    expect(parseRange("bytes=abc", 10)).toBeNull();
    expect(parseRange("bytes=0-1,3-4", 10)).toBeNull();
    expect(parseRange(undefined, 10)).toBeNull();
  });
});

describe("sendDownload", () => {
  it("HEAD 与 GET 同头无体，Range 仍返回 206", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "carp2-send-download-"));
    const file = path.join(dir, "a.txt");
    await writeFile(file, "hello movi");
    const server = createServer((req, res) => {
      void sendDownload(req, res, file, "a.txt", true);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${port}/a.txt`;

      const head = await fetch(url, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe("10");
      expect(head.headers.get("accept-ranges")).toBe("bytes");
      expect(head.headers.get("content-type")).toContain("text/plain");
      expect(await head.text()).toBe("");

      const headRange = await fetch(url, { method: "HEAD", headers: { Range: "bytes=0-4" } });
      expect(headRange.status).toBe(206);
      expect(headRange.headers.get("content-range")).toBe("bytes 0-4/10");
      expect(headRange.headers.get("content-length")).toBe("5");
      expect(await headRange.text()).toBe("");

      const get = await fetch(url);
      expect(get.status).toBe(200);
      expect(await get.text()).toBe("hello movi");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("HTML/SVG 即使请求 inline 也强制下载并加 sandbox CSP", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "carp2-send-download-"));
    const file = path.join(dir, "evil.html");
    await writeFile(file, "<script>alert(1)</script>");
    const server = createServer((req, res) => {
      void sendDownload(req, res, file, "evil.html", true);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/evil.html`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toContain("attachment");
      expect(res.headers.get("content-security-policy")).toBe("sandbox");
      expect(await res.text()).toBe("<script>alert(1)</script>");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });
});
