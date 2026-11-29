import path from "node:path";
import type { FsEntry, FileActionName, FileViewer, FileViewerKind, PluginViewer } from "@carp2/shared";

const IMAGE_EXT = new Set([
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "bmp",
  "svg",
  "avif",
  "ico",
]);
const VIDEO_EXT = new Set(["mp4", "m4v", "mov", "webm", "mkv", "avi", "ogv"]);
const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "opus", "flac", "m4a", "aac", "wma"]);
const TEXT_EXT = new Set([
  "txt",
  "md",
  "markdown",
  "log",
  "json",
  "jsonc",
  "csv",
  "tsv",
  "xml",
  "yaml",
  "yml",
  "ini",
  "toml",
  "conf",
  "sh",
  "bash",
  "bat",
  "ps1",
  "py",
  "js",
  "mjs",
  "cjs",
  "ts",
  "vue",
  "css",
  "html",
  "htm",
  "sql",
  "srt",
  "vtt",
  "env",
  "gitignore",
  "editorconfig",
]);

/** 由扩展名推断文件大类；未知返回 other。 */
export function viewerKindOf(ext: string | null): FileViewerKind {
  if (!ext) return "other";
  const e = ext.toLowerCase().replace(/^\./, "");
  if (IMAGE_EXT.has(e)) return "image";
  if (VIDEO_EXT.has(e)) return "video";
  if (AUDIO_EXT.has(e)) return "audio";
  if (e === "pdf") return "pdf";
  if (TEXT_EXT.has(e)) return "text";
  return "other";
}

/** M7 起主站只保留非媒体核心 viewer；image/video/audio 一律由插件接管。 */
const NATIVE: Record<"pdf" | "text", FileViewer> = {
  pdf: { id: "core.pdf", label: "PDF 阅读器", kind: "pdf", priority: 100, source: "core" },
  text: { id: "core.text", label: "文本查看器", kind: "text", priority: 100, source: "core" },
};

/** 按文件类型返回核心内置查看器（无插件参与）。 */
export function nativeViewers(kind: FileViewerKind): FileViewer[] {
  if (kind === "pdf" || kind === "text") {
    return [{ ...NATIVE[kind] }];
  }
  return [];
}

/** 把插件清单里的 viewers 转成统一视图，并过滤掉不匹配当前扩展名的项。 */
export function pluginViewersFor(
  ext: string | null,
  viewers: PluginViewer[],
): FileViewer[] {
  if (!ext) return [];
  return viewers
    .filter((viewer) => viewer.ext.includes(ext))
    .map((viewer) => ({
      id: `plugin:${viewer.pluginId}/${viewer.id}`,
      label: viewer.label,
      kind: viewerKindOf(ext),
      source: "plugin" as const,
      pluginId: viewer.pluginId,
      priority: viewer.priority,
      entry: viewer.entry,
      surface: viewer.surface,
      float: viewer.float,
      limits: viewer.limits,
    }));
}

/** 合并核心与插件 viewer，按优先级排序，第一个标记 default。 */
export function mergeViewers(kind: FileViewerKind, ext: string | null, plugins: PluginViewer[]): FileViewer[] {
  const list = [...nativeViewers(kind), ...pluginViewersFor(ext, plugins)]
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  return list.map((viewer, index) => ({ ...viewer, default: index === 0 }));
}

/** 该类型是否可由浏览器/核心直接打开。 */
export function canOpenNatively(kind: FileViewerKind): boolean {
  return nativeViewers(kind).length > 0;
}

/** 生成单个文件的能力描述。 */
export function capabilitiesFor(
  entry: FsEntry,
  actions: FileActionName[],
  plugins: PluginViewer[] = [],
) {
  const kind: FileViewerKind | null =
    entry.kind === "dir" ? null : viewerKindOf(entry.ext);
  const viewers = kind
    ? mergeViewers(kind, entry.ext, plugins).filter(
        (viewer) =>
          !viewer.limits?.maxBytes ||
          entry.kind === "dir" ||
          entry.size <= viewer.limits.maxBytes,
      )
    : [];
  return {
    path: entry.path,
    name: entry.name,
    kind: entry.kind,
    viewerKind: kind,
    size: entry.size,
    mtime: entry.mtime,
    ext: entry.ext,
    viewers,
    actions,
  };
}

/** 规范化相对路径，拒绝空段与 ..（路由层还会做 realpath 校验）。 */
export function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

/** 文件名的扩展名（小写、无点）；没有则 null。 */
export function extOf(name: string): string | null {
  const ext = path.extname(name).slice(1).toLowerCase();
  return ext || null;
}
