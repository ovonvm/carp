import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listDirectory, listDirectoryPage, resolveWithin, sanitizeName, statEntry } from "../src/storage.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "carp2-storage-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("sanitizeName", () => {
  it("接受普通中英文名", () => {
    expect(sanitizeName("报告 2026.txt")).toBe("报告 2026.txt");
  });

  it("拒绝空名、点段与 Windows 保留名", () => {
    expect(sanitizeName("")).toBeNull();
    expect(sanitizeName("..")).toBeNull();
    expect(sanitizeName(".")).toBeNull();
    expect(sanitizeName("CON")).toBeNull();
  });

  it("拒绝非法字符与结尾点空格", () => {
    expect(sanitizeName("a:b.txt")).toBeNull();
    expect(sanitizeName("a?.txt")).toBeNull();
    expect(sanitizeName("name.")).toBeNull();
    expect(sanitizeName("name ")).toBeNull();
  });
});

describe("resolveWithin", () => {
  it("正常相对路径落在根内", () => {
    expect(resolveWithin(root, "docs/2026/a.txt")).toBe(path.join(root, "docs", "2026", "a.txt"));
    expect(resolveWithin(root, "")).toBe(root);
  });

  it("拒绝穿越、绝对路径与盘符", () => {
    expect(resolveWithin(root, "../etc")).toBeNull();
    expect(resolveWithin(root, "a/../../b")).toBeNull();
    expect(resolveWithin(root, "/etc/passwd")).toBeNull();
    expect(resolveWithin(root, "C:/Windows")).toBeNull();
    expect(resolveWithin(root, "//server/share")).toBeNull();
  });
});

describe("listDirectory", () => {
  it("目录优先、隐藏回收站、自然排序", async () => {
    await mkdir(path.join(root, "docs"));
    await mkdir(path.join(root, ".carp2-recycle"));
    await writeFile(path.join(root, "a10.txt"), "x");
    await writeFile(path.join(root, "a2.txt"), "x");

    const entries = await listDirectory(root, "");
    expect(entries?.map((entry) => entry.name)).toEqual(["docs", "a2.txt", "a10.txt"]);
    expect(entries?.[0]?.kind).toBe("dir");
  });

  it("分页列目录目录优先且只取当前页", async () => {
    await mkdir(path.join(root, "docs"));
    for (const name of ["a1.txt", "a2.txt", "a3.txt", "a4.txt"]) await writeFile(path.join(root, name), "x");
    const first = await listDirectoryPage(root, "", { offset: 0, limit: 2 });
    expect(first?.total).toBe(5);
    expect(first?.entries.map((entry) => entry.name)).toEqual(["docs", "a1.txt"]);
    const second = await listDirectoryPage(root, "", { offset: 2, limit: 2 });
    expect(second?.entries.map((entry) => entry.name)).toEqual(["a2.txt", "a3.txt"]);
  });

  it("不存在的目录返回 null", async () => {
    expect(await listDirectory(root, "missing")).toBeNull();
    expect(await listDirectory(root, "../outside")).toBeNull();
  });

  it("父目录列表不暴露符号链接", async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), "carp2-outside-"));
    try {
      await writeFile(path.join(outside, "secret.txt"), "x");
      try {
        await symlink(outside, path.join(root, "link"), "dir");
      } catch {
        return;
      }
      const entries = await listDirectory(root, "");
      expect(entries?.some((entry) => entry.name === "link")).toBe(false);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("符号链接越界返回 null", async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), "carp2-outside-"));
    try {
      await writeFile(path.join(outside, "secret.txt"), "x");
      try {
        await symlink(outside, path.join(root, "link"), "dir");
      } catch {
        return;
      }
      expect(await listDirectory(root, "link")).toBeNull();
      expect(await statEntry(root, "link/secret.txt")).toBeNull();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("listDirectory 排序", () => {
  it("按大小与修改时间排序，目录始终在前", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "carp2-sort-"));
    try {
      await mkdir(path.join(dir, "folder"));
      await writeFile(path.join(dir, "big.txt"), "x".repeat(200));
      await writeFile(path.join(dir, "small.txt"), "x");
      const bySize = await listDirectory(dir, "", { sort: "size", order: "desc" });
      expect(bySize?.map((e) => e.name)).toEqual(["folder", "big.txt", "small.txt"]);
      const bySizeAsc = await listDirectory(dir, "", { sort: "size", order: "asc" });
      expect(bySizeAsc?.map((e) => e.name)).toEqual(["folder", "small.txt", "big.txt"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
