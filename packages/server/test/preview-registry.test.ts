import { describe, expect, it } from "vitest";
import {
  capabilitiesFor,
  extOf,
  nativeViewers,
  normalizeRelPath,
  viewerKindOf,
} from "../src/preview/registry.js";
import type { FsEntry } from "@carp2/shared";

const file = (name: string, ext: string | null): FsEntry => ({
  path: `media/${name}`,
  name,
  kind: "file",
  size: 10,
  mtime: "2026-01-01T00:00:00.000Z",
  ext,
});

describe("preview registry", () => {
  it("按扩展名分派查看器类型", () => {
    expect(viewerKindOf("jpg")).toBe("image");
    expect(viewerKindOf("mp4")).toBe("video");
    expect(viewerKindOf("mp3")).toBe("audio");
    expect(viewerKindOf("pdf")).toBe("pdf");
    expect(viewerKindOf("md")).toBe("text");
    expect(viewerKindOf("docx")).toBe("other");
    expect(viewerKindOf(null)).toBe("other");
  });

  it("原生查看器只保留文档类", () => {
    expect(nativeViewers("image")).toEqual([]);
    expect(nativeViewers("video")).toEqual([]);
    expect(nativeViewers("audio")).toEqual([]);
    expect(nativeViewers("office")).toEqual([]);
    const viewers = nativeViewers("pdf");
    expect(viewers).toHaveLength(1);
    expect(viewers[0]?.id).toBe("core.pdf");
    expect(viewers[0]?.priority).toBe(100);
    const caps = capabilitiesFor(file("a.pdf", "pdf"), ["download"]);
    expect(caps.viewers[0]?.default).toBe(true);
  });

  it("capabilities 同时给出 viewer 与动作", () => {
    const caps = capabilitiesFor(file("a.pdf", "pdf"), ["download", "rename"]);
    expect(caps.viewerKind).toBe("pdf");
    expect(caps.viewers[0]?.id).toBe("core.pdf");
    expect(caps.actions).toEqual(["download", "rename"]);
    expect(caps.name).toBe("a.pdf");
  });

  it("目录没有 viewer", () => {
    const caps = capabilitiesFor(
      { path: "media", name: "media", kind: "dir", size: 0, mtime: "", ext: null },
      ["mkdir"],
    );
    expect(caps.viewerKind).toBeNull();
    expect(caps.viewers).toEqual([]);
  });

  it("超过插件声明的 maxBytes 时跳过该 viewer", () => {
    const viewer = {
      pluginId: "media-viewer",
      id: "image",
      label: "图片",
      ext: ["jpg"],
      entry: "client/viewer.html",
      priority: 500,
      surface: "page" as const,
      limits: { maxBytes: 5 },
    };
    const caps = capabilitiesFor(file("a.jpg", "jpg"), [], [viewer]);
    expect(caps.viewers).toEqual([]);

    const small = capabilitiesFor({ ...file("a.jpg", "jpg"), size: 5 }, [], [viewer]);
    expect(small.viewers[0]?.id).toBe("plugin:media-viewer/image");
  });

  it("路径与扩展名规整", () => {
    expect(normalizeRelPath("\\media\\a.jpg/")).toBe("media/a.jpg");
    expect(extOf("A.JPEG")).toBe("jpeg");
    expect(extOf("README")).toBeNull();
  });
});
