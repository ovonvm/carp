import { extractZipEntries, readZipEntries } from "./zip-read.js";

/** 压缩包预检上限。 */
export interface ZipLimits {
  maxFiles: number;
  maxBytes: number;
  maxDepth: number;
}

export const PLUGIN_ZIP_LIMITS: ZipLimits = {
  maxFiles: 2000,
  maxBytes: 50 * 1024 * 1024,
  maxDepth: 8,
};

export const BACKUP_ZIP_LIMITS: ZipLimits = {
  maxFiles: 20000,
  maxBytes: 2 * 1024 * 1024 * 1024,
  maxDepth: 12,
};

/** 普通用户解压 zip 的上限（最终还会叠加个人配额）。 */
export const UNPACK_ZIP_LIMITS: ZipLimits = {
  maxFiles: 5000,
  maxBytes: 1024 * 1024 * 1024,
  maxDepth: 16,
};

export interface ZipEntryInfo {
  name: string;
  size: number;
  isDir: boolean;
}

/**
 * 解压前预检：解析中央目录，拒绝符号链接/设备文件、绝对路径、盘符、`..`、
 * 过深目录与超限体积/数量。纯 Node 实现，不依赖系统 tar，Windows/Linux 一致。
 */
export function listZipEntries(
  zipPath: string,
  limits: ZipLimits,
  label = "压缩包",
): ZipEntryInfo[] {
  return readZipEntries(zipPath, limits, label);
}

export function inspectZipEntries(
  zipPath: string,
  limits: ZipLimits,
  label = "压缩包",
): { files: number; bytes: number } {
  const entries = listZipEntries(zipPath, limits, label);
  let files = 0;
  let bytes = 0;
  for (const entry of entries) {
    if (entry.isDir) continue;
    files += 1;
    bytes += entry.size;
  }
  return { files, bytes };
}

/** 纯 Node 解压；传入与预检相同的上限，目标已存在符号链接会拒绝。 */
export async function extractZip(
  zipPath: string,
  targetDir: string,
  label = "压缩包",
  limits: ZipLimits = { maxFiles: 1000000, maxBytes: 8 * 1024 * 1024 * 1024, maxDepth: 64 },
): Promise<void> {
  await extractZipEntries(zipPath, targetDir, label, limits);
}
