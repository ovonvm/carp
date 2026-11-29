import { mediaKindOf } from "./media";

/** 供图标插件稳定命中的语义类型。 */
export type FileKind =
  | "folder"
  | "image"
  | "video"
  | "audio"
  | "doc"
  | "pdf"
  | "sheet"
  | "slides"
  | "code"
  | "archive"
  | "other";

const DOC = new Set(["doc", "docx", "rtf", "odt"]);
const SHEET = new Set(["xls", "xlsx", "csv", "ods"]);
const SLIDES = new Set(["ppt", "pptx", "odp"]);
const ARCHIVE = new Set(["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz"]);
const CODE = new Set([
  "txt", "md", "json", "xml", "yaml", "yml", "js", "mjs", "cjs", "ts", "tsx", "jsx", "vue",
  "css", "scss", "less", "html", "htm", "sh", "bat", "ps1", "py", "go", "rs", "java", "c",
  "h", "cpp", "hpp", "sql", "ini", "conf", "toml", "log", "srt", "ass", "vtt",
]);

/** 由文件名与是否目录推导语义类型；未知扩展名归为 other。 */
export function fileKindOf(name: string, isDir = false): FileKind {
  if (isDir) return "folder";
  const media = mediaKindOf(name);
  if (media === "image" || media === "video" || media === "audio") return media;
  const ext = name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : "";
  if (ext === "pdf") return "pdf";
  if (DOC.has(ext)) return "doc";
  if (SHEET.has(ext)) return "sheet";
  if (SLIDES.has(ext)) return "slides";
  if (ARCHIVE.has(ext)) return "archive";
  if (CODE.has(ext)) return "code";
  return "other";
}
