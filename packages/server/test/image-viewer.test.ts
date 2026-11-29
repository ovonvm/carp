import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FsEntry, PluginViewer } from "@carp2/shared";
import { readPluginManifest } from "../src/plugins/manifest.js";
import { capabilitiesFor } from "../src/preview/registry.js";

const pluginDir = path.resolve("plugins/image-viewer");

const entry = (name: string, ext: string): FsEntry => ({
  path: "photos/" + name,
  name,
  kind: "file",
  size: 2048,
  mtime: "2026-01-01T00:00:00.000Z",
  ext,
});

async function pluginViewers(): Promise<PluginViewer[]> {
  const result = await readPluginManifest(pluginDir);
  const manifest = result.manifest;
  if (!manifest) throw new Error("manifest missing");
  return manifest.viewers.map((viewer) => ({ pluginId: manifest.id, ...viewer }));
}

describe("image-viewer 清单", () => {
  it("声明单个纯客户端图片 viewer", async () => {
    const result = await readPluginManifest(pluginDir);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    const manifest = result.manifest;
    expect(manifest).toBeDefined();
    expect(manifest?.id).toBe("image-viewer");
    expect(manifest?.permissions).toEqual(["ui:preview", "ui:float"]);
    expect(manifest?.server).toBeUndefined();
    expect(manifest?.defaultEnabled).toBe(true);
    expect(manifest?.viewers.map((viewer) => viewer.id)).toEqual(["image"]);

    const viewer = manifest?.viewers[0];
    expect(viewer?.entry).toBe("client/viewer.html");
    expect(viewer?.priority).toBe(90);
    for (const ext of ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif", "ico"]) {
      expect(viewer?.ext).toContain(ext);
    }
  });

  it("能被能力协商识别为默认图片 viewer", async () => {
    const viewers = await pluginViewers();
    const caps = capabilitiesFor(entry("photo.webp", "webp"), ["download", "preview"], viewers);
    const pluginViewer = caps.viewers.find((viewer) => viewer.id === "plugin:image-viewer/image");
    expect(pluginViewer).toBeDefined();
    expect(pluginViewer?.source).toBe("plugin");
    expect(pluginViewer?.kind).toBe("image");
    expect(pluginViewer?.entry).toBe("client/viewer.html");
    expect(caps.viewers[0]?.id).toBe("plugin:image-viewer/image");
    expect(caps.viewers[0]?.default).toBe(true);
  });

  it("不处理视频类文件", async () => {
    const viewers = await pluginViewers();
    const caps = capabilitiesFor(entry("movie.mkv", "mkv"), ["download", "preview"], viewers);
    expect(caps.viewers.some((viewer) => viewer.id === "plugin:image-viewer/image")).toBe(false);
  });
});
