const VIDEO_EXTS = new Set(["mp4", "m4v", "mkv", "mov", "webm", "avi", "flv", "ts", "m2ts", "wmv", "mpg", "mpeg"]);
const AUDIO_EXTS = new Set(["mp3", "m4a", "aac", "flac", "ogg", "opus", "wav", "wma", "ape"]);
const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif", "heic", "tif", "tiff"]);

export type MediaKind = "video" | "audio" | "image";

export function mediaKindOf(name: string): MediaKind | null {
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (IMAGE_EXTS.has(ext)) return "image";
  return null;
}
