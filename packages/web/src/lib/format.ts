export function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 自动改名：报告.md → 报告 (1).md */
export function renamedFor(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${name} (1)`;
  return `${name.slice(0, dot)} (1)${name.slice(dot)}`;
}

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "log", "json", "jsonc", "csv", "tsv", "xml", "yaml", "yml",
  "ini", "toml", "conf", "sh", "bash", "bat", "ps1", "py", "js", "mjs", "cjs", "ts", "tsx",
  "jsx", "vue", "css", "scss", "less", "html", "htm", "sql", "java", "c", "h", "cpp", "hpp",
  "cs", "go", "rs", "rb", "php", "swift", "kt", "lua", "r", "srt", "vtt", "ass", "ssa",
]);

/** 与核心文本查看器一致的扩展名判断，用于决定是否显示「编辑」。 */
export function isTextName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return false;
  return TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}
