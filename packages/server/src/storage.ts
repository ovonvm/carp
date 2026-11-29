import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { FsEntry } from "@carp2/shared";

/**
 * 存储适配层：所有用户路径都必须经过这里。
 * 目标：路径穿越、盘符、UNC、NTFS 数据流、Windows 非法文件名一律在入口拒绝。
 */

// 控制字符必须拒绝（Windows 文件名不允许），这里是有意匹配 \x00-\x1f
// eslint-disable-next-line no-control-regex
const WINDOWS_ILLEGAL = /[<>:"|?*\u0000-\u001f]/;
const RESERVED_NAMES = new Set([
  "con", "prn", "aux", "nul",
  "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
  "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
]);

/** 清洗单个文件名；非法返回 null（不悄悄改名，交给调用方报错）。 */
export function sanitizeName(name: string): string | null {
  if (name.length === 0 || name.length > 240) return null;
  if (name === "." || name === "..") return null;
  if (WINDOWS_ILLEGAL.test(name)) return null;
  if (name.includes("/") || name.includes("\\")) return null;
  if (/[. ]$/.test(name)) return null;
  const stem = name.split(".")[0]?.toLowerCase() ?? name.toLowerCase();
  if (RESERVED_NAMES.has(stem)) return null;
  return name;
}

/** 把相对 POSIX 路径解析到用户根下；任何越界都返回 null。 */
export function resolveWithin(root: string, relative: string): string | null {
  const normalized = relative.replace(/\\/g, "/");
  if (normalized.includes("\0")) return null;
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized) || normalized.startsWith("//")) {
    return null;
  }
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === ".." || segment.includes(":"))) return null;

  const rootResolved = path.resolve(root);
  const target = path.resolve(rootResolved, segments.join(path.sep));
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) return null;
  return target;
}

/** 真实路径必须仍在用户根内（防符号链接/junction 越界）。 */
async function isRealWithin(rootAbs: string, target: string): Promise<boolean> {
  try {
    const [rootReal, targetReal] = await Promise.all([realpath(rootAbs), realpath(target)]);
    return targetReal === rootReal || targetReal.startsWith(rootReal + path.sep);
  } catch {
    return false;
  }
}

/** 解析后做 realpath 校验；目标不存在时返回 null（由上层决定 404）。 */
export async function resolveRealWithin(root: string, relative: string): Promise<string | null> {
  const target = resolveWithin(root, relative);
  if (!target) return null;
  return (await isRealWithin(path.resolve(root), target)) ? target : null;
}

/** 自然序比较（数字按数值大小，大小写不敏感）。 */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, "zh-CN", { numeric: true, sensitivity: "base" });
}

/** 列目录：读真实文件系统，目录优先，过滤回收站。 */
export type SortKey = "name" | "size" | "mtime";
export type SortOrder = "asc" | "desc";

export interface ListOptions {
  sort?: SortKey;
  order?: SortOrder;
}

export async function listDirectory(
  userRoot: string,
  relative: string,
  options: ListOptions = {},
): Promise<FsEntry[] | null> {
  const target = resolveWithin(userRoot, relative);
  if (!target) return null;
  if (!(await isRealWithin(path.resolve(userRoot), target))) return null;

  let dirents;
  try {
    dirents = await readdir(target, { withFileTypes: true });
  } catch {
    return null;
  }

  const entries: FsEntry[] = [];
  for (const dirent of dirents) {
    if (dirent.name === ".carp2-recycle") continue;
    // 不在父目录列表中暴露指向根外（或任意位置）的符号链接。
    if (dirent.isSymbolicLink()) continue;
    const rel = relative ? `${relative}/${dirent.name}` : dirent.name;
    try {
      const info = await stat(path.join(target, dirent.name));
      const isDir = info.isDirectory();
      entries.push({
        path: rel,
        name: dirent.name,
        kind: isDir ? "dir" : "file",
        size: isDir ? 0 : info.size,
        mtime: new Date(info.mtimeMs).toISOString(),
        ext: isDir ? null : (path.extname(dirent.name).slice(1).toLowerCase() || null),
      });
    } catch {
      // 单个条目读不到（权限/竞态）就跳过，不让整个列表失败
    }
  }

  const sort = options.sort ?? "name";
  const direction = options.order === "desc" ? -1 : 1;
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    const order =
      sort === "size"
        ? a.size - b.size
        : sort === "mtime"
          ? Date.parse(a.mtime) - Date.parse(b.mtime)
          : naturalCompare(a.name, b.name);
    return order * direction;
  });
  return entries;
}

/** 单个路径的 stat（列表详情用）。 */
async function entryOfDirent(dirAbs: string, relative: string, dirent: Dirent): Promise<FsEntry | null> {
  try {
    const info = await stat(path.join(dirAbs, dirent.name));
    const isDir = info.isDirectory();
    return {
      path: relative ? `${relative}/${dirent.name}` : dirent.name,
      name: dirent.name,
      kind: isDir ? "dir" : "file",
      size: isDir ? 0 : info.size,
      mtime: new Date(info.mtimeMs).toISOString(),
      ext: isDir ? null : (path.extname(dirent.name).slice(1).toLowerCase() || null),
    };
  } catch {
    return null;
  }
}

/** 分页列目录：名称排序时只 stat 当前页，避免超大目录一次性卡死。 */
export async function listDirectoryPage(
  userRoot: string,
  relative: string,
  options: ListOptions & { offset?: number; limit?: number } = {},
): Promise<{ entries: FsEntry[]; total: number } | null> {
  const sort = options.sort ?? "name";
  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.max(1, options.limit ?? 200);
  if (sort !== "name") {
    const all = await listDirectory(userRoot, relative, options);
    if (!all) return null;
    return { entries: all.slice(offset, offset + limit), total: all.length };
  }

  const target = resolveWithin(userRoot, relative);
  if (!target) return null;
  if (!(await isRealWithin(path.resolve(userRoot), target))) return null;

  let dirents: Dirent[];
  try {
    dirents = (await readdir(target, { withFileTypes: true })).filter(
      (dirent) => dirent.name !== ".carp2-recycle" && !dirent.isSymbolicLink(),
    );
  } catch {
    return null;
  }

  const direction = options.order === "desc" ? -1 : 1;
  const dirs = dirents
    .filter((dirent) => dirent.isDirectory())
    .sort((a, b) => naturalCompare(a.name, b.name) * direction);
  const files = dirents
    .filter((dirent) => !dirent.isDirectory())
    .sort((a, b) => naturalCompare(a.name, b.name) * direction);
  const total = dirs.length + files.length;
  const entries: FsEntry[] = [];
  for (const dirent of [...dirs, ...files].slice(offset, offset + limit)) {
    const entry = await entryOfDirent(target, relative, dirent);
    if (entry) entries.push(entry);
  }
  return { entries, total };
}

export async function statEntry(userRoot: string, relative: string): Promise<FsEntry | null> {
  const target = resolveWithin(userRoot, relative);
  if (!target) return null;
  if (!(await isRealWithin(path.resolve(userRoot), target))) return null;
  try {
    const info = await stat(target);
    const isDir = info.isDirectory();
    const name = path.basename(target) || "";
    return {
      path: relative,
      name,
      kind: isDir ? "dir" : "file",
      size: isDir ? 0 : info.size,
      mtime: new Date(info.mtimeMs).toISOString(),
      ext: isDir ? null : (path.extname(name).slice(1).toLowerCase() || null),
    };
  } catch {
    return null;
  }
}
