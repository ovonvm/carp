import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FsEntry, PluginViewer } from "@carp2/shared";
import { readPluginManifest } from "../src/plugins/manifest.js";
import { capabilitiesFor } from "../src/preview/registry.js";

const pluginDir = path.resolve("plugins/media-viewer");

const entry = (name: string, ext: string): FsEntry => ({
  path: "media/" + name,
  name,
  kind: "file",
  size: 1024,
  mtime: "2026-01-01T00:00:00.000Z",
  ext,
});

async function pluginViewers(): Promise<PluginViewer[]> {
  const result = await readPluginManifest(pluginDir);
  const manifest = result.manifest;
  if (!manifest) throw new Error("manifest missing");
  return manifest.viewers.map((viewer) => ({ pluginId: manifest.id, ...viewer }));
}

describe("media-viewer 清单", () => {
  it("声明两个纯客户端 viewer，覆盖视频/音频", async () => {
    const result = await readPluginManifest(pluginDir);
    expect(result.ok).toBe(true);
    const manifest = result.manifest;
    expect(manifest).toBeDefined();
    expect(manifest?.permissions).toEqual(["ui:preview", "ui:float"]);
    expect(manifest?.server).toBeUndefined();
    expect(manifest?.defaultEnabled).toBe(true);
    expect(manifest?.viewers.map((viewer) => viewer.id)).toEqual(["video", "audio"]);

    const exts = new Set(manifest?.viewers.flatMap((viewer) => viewer.ext));
    for (const ext of ["mp4", "mkv", "flac"]) {
      expect(exts.has(ext)).toBe(true);
    }
    // 图片扩展名已交给 image-viewer，不应再出现在本插件里。
    for (const ext of ["webp", "svg"]) {
      expect(exts.has(ext)).toBe(false);
    }
    expect(manifest?.viewers.every((viewer) => viewer.priority === 90)).toBe(true);
    const audioViewer = manifest?.viewers.find((viewer) => viewer.id === "audio");
    expect(audioViewer?.surface).toBe("float");
    expect(audioViewer?.float?.dockSlot).toBe("media");
    expect(audioViewer?.float?.listToggle).toBe(false);
    expect(audioViewer?.float?.autoCollapse).toBe(true);
    expect(audioViewer?.float?.resizable).toBe(false);
    expect(audioViewer?.float?.closeMode).toBe("collapse");
    const videoViewer = manifest?.viewers.find((viewer) => viewer.id === "video");
    expect(videoViewer?.surface).toBe("float");
    expect(videoViewer?.float?.dockSlot).toBe("media");
    expect(videoViewer?.float?.resizable).toBe(true);
    expect(videoViewer?.float?.aspectRatio).toBeCloseTo(16 / 9);
    expect(videoViewer?.float?.closeMode).toBe("stop");
    expect(videoViewer?.float?.autoCollapse).toBe(false);
  });

  it("能被能力协商识别为视频 viewer", async () => {
    const viewers = await pluginViewers();
    const caps = capabilitiesFor(entry("movie.mkv", "mkv"), ["download", "preview"], viewers);
    const pluginViewer = caps.viewers.find((viewer) => viewer.id === "plugin:media-viewer/video");
    expect(pluginViewer).toBeDefined();
    expect(pluginViewer?.source).toBe("plugin");
    expect(pluginViewer?.entry).toBe("client/viewer.html");
  });

  it("不再为图片提供 viewer", async () => {
    const viewers = await pluginViewers();
    const caps = capabilitiesFor(entry("photo.webp", "webp"), ["download", "preview"], viewers);
    expect(caps.viewers.some((viewer) => viewer.id === "plugin:media-viewer/image")).toBe(false);
  });
});
