import { describe, expect, it } from "vitest";
import { capabilitiesFor } from "../src/preview/registry.js";
import { PREVIEW_SESSION_TTL_MS, PreviewSessionStore } from "../src/preview/session.js";
import type { FsEntry, PluginViewer } from "@carp2/shared";

const file = (name: string, ext: string | null): FsEntry => ({
  path: `media/${name}`,
  name,
  kind: "file",
  size: 10,
  mtime: "2026-01-01T00:00:00.000Z",
  ext,
});

const viewer: PluginViewer = {
  pluginId: "preview-text",
  id: "text",
  label: "文本（插件）",
  ext: ["txt", "md"],
  entry: "client/viewer.html",
  priority: 900,
  surface: "page",
};

describe("插件 viewer 合并", () => {
  it("插件 viewer 优先级高于核心并标记 default", () => {
    const caps = capabilitiesFor(file("a.txt", "txt"), ["download"], [viewer]);
    expect(caps.viewers.map((item) => item.id)).toEqual([
      "plugin:preview-text/text",
      "core.text",
    ]);
    expect(caps.viewers[0]?.default).toBe(true);
    expect(caps.viewers[1]?.default).toBe(false);
  });

  it("扩展名不匹配时退回核心 viewer", () => {
    const caps = capabilitiesFor(file("a.pdf", "pdf"), ["download"], [viewer]);
    expect(caps.viewers[0]?.id).toBe("core.pdf");
    expect(caps.viewers).toHaveLength(1);
  });
});

describe("预览会话存储", () => {
  it("创建、读取与归属关闭", () => {
    const store = new PreviewSessionStore();
    const session = store.create({
      userId: 1,
      path: "media/a.txt",
      viewerId: "plugin:preview-text/text",
      pluginId: "preview-text",
      page: "client/viewer.html",
      file: { name: "a.txt", ext: "txt", size: 10, mtime: "2026-01-01T00:00:00.000Z" },
    });
    expect(session.id.length).toBeGreaterThan(20);
    expect(session.expiresAt - session.createdAt).toBe(PREVIEW_SESSION_TTL_MS);
    expect(store.get(session.id)?.path).toBe("media/a.txt");
    expect(store.close(session.id, 2)).toBe(false);
    expect(store.get(session.id)).not.toBeNull();
    expect(store.close(session.id, 1)).toBe(true);
    expect(store.get(session.id)).toBeNull();
  });

  it("过期会话视为不存在", () => {
    const store = new PreviewSessionStore();
    const session = store.create({
      userId: 1,
      path: "media/a.txt",
      viewerId: "plugin:preview-text/text",
      pluginId: "preview-text",
      page: "client/viewer.html",
      file: { name: "a.txt", ext: "txt", size: 10, mtime: "2026-01-01T00:00:00.000Z" },
    });
    session.expiresAt = Date.now() - 1;
    expect(store.get(session.id)).toBeNull();
  });
});
