import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readPluginManifest } from "../src/plugins/manifest.js";

/** 写一个最小浮窗插件到临时目录，返回目录路径。 */
async function writeFloatPlugin(overrides: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "carp2-float-"));
  const dir = path.join(root, "float-test");
  await mkdir(path.join(dir, "client"), { recursive: true });
  await writeFile(path.join(dir, "client", "viewer.html"), "<!doctype html><title>v</title>", "utf8");
  const manifest = {
    id: "float-test",
    name: "浮窗测试",
    version: "0.1.0",
    engine: ">=1.0.0 <3.0.0",
    permissions: ["ui:preview", "ui:float"],
    viewers: [
      {
        id: "video",
        label: "视频",
        ext: ["mp4"],
        entry: "client/viewer.html",
        surface: "float",
        float: overrides,
      },
    ],
  };
  await writeFile(path.join(dir, "plugin.json"), JSON.stringify(manifest, null, 2), "utf8");
  return dir;
}

describe("浮窗清单校验", () => {
  it("接受带等比缩放参数的视频浮窗", async () => {
    const dir = await writeFloatPlugin({
      width: 760,
      height: 472,
      minWidth: 400,
      minHeight: 260,
      maxWidth: 1100,
      maxHeight: 660,
      aspectRatio: 16 / 9,
      resizable: true,
      autoCollapse: false,
      closeMode: "stop",
      dockSlot: "media",
    });
    const result = await readPluginManifest(dir);
    expect(result.ok).toBe(true);
    expect(result.manifest?.viewers[0]?.float?.dockSlot).toBe("media");
  });

  it("拒绝可缩放但没声明宽高比的浮窗", async () => {
    const dir = await writeFloatPlugin({ width: 640, height: 400, resizable: true });
    const result = await readPluginManifest(dir);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("aspectRatio");
  });

  it("拒绝最小宽度大于默认宽度", async () => {
    const dir = await writeFloatPlugin({ width: 400, height: 300, minWidth: 500 });
    const result = await readPluginManifest(dir);
    expect(result.ok).toBe(false);
  });

  it("拒绝 expandedHeight 小于等于 height", async () => {
    const dir = await writeFloatPlugin({ width: 400, height: 300, expandedHeight: 300 });
    const result = await readPluginManifest(dir);
    expect(result.ok).toBe(false);
  });
});
