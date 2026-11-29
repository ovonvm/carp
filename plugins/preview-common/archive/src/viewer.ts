import JSZip, { type JSZipObject } from "jszip";

const params = new URLSearchParams(location.search);
const sessionId = params.get("session") || "";
const nameEl = document.getElementById("name") as HTMLElement;
const metaEl = document.getElementById("meta") as HTMLElement;
const noteEl = document.getElementById("note") as HTMLElement;
const listEl = document.getElementById("entries") as HTMLElement;
const previewEl = document.getElementById("entry-preview") as HTMLElement;
const errorEl = document.getElementById("error") as HTMLElement;
const closeBtn = document.getElementById("close") as HTMLButtonElement;

const post = (type: string, extra: Record<string, unknown> = {}): void => {
  try {
    window.parent.postMessage({ type, ...extra }, location.origin);
  } catch {
    /* ignore */
  }
};

const fail = (message: string): void => {
  noteEl.hidden = true;
  listEl.hidden = true;
  previewEl.hidden = true;
  errorEl.hidden = false;
  errorEl.textContent = message;
  post("carp2.viewer.error", { message });
};

const formatBytes = (value: number): string => {
  if (!Number.isFinite(value)) return "";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
};

const TEXT_EXT = new Set([
  "txt", "md", "markdown", "json", "csv", "tsv", "xml", "yaml", "yml", "ini", "toml",
  "log", "js", "mjs", "cjs", "ts", "vue", "css", "html", "htm", "py", "sh", "bat",
  "sql", "srt", "vtt",
]);
const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif"]);
const MAX_ENTRIES = 2000;
const MAX_TOTAL_UNCOMPRESSED = 512 * 1024 * 1024;
const MAX_SINGLE_UNCOMPRESSED = 64 * 1024 * 1024;

interface SessionPayload {
  session: { file: { name?: string; ext?: string; size?: number } };
  urls: { raw: string };
}

function sizeOf(entry: JSZipObject): number {
  return (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index + 1).toLowerCase() : "";
}


async function previewEntry(entry: JSZipObject): Promise<void> {
  const ext = extensionOf(entry.name);
  if (sizeOf(entry) > MAX_SINGLE_UNCOMPRESSED) {
    previewEl.hidden = false;
    previewEl.innerHTML = "";
    const message = document.createElement("p");
    message.className = "entry-title";
    message.textContent = `文件过大（上限 ${formatBytes(MAX_SINGLE_UNCOMPRESSED)}），请下载后查看：${entry.name}`;
    previewEl.appendChild(message);
    return;
  }
  previewEl.hidden = false;
  previewEl.innerHTML = "";
  const title = document.createElement("p");
  title.className = "entry-title";
  title.textContent = entry.name;
  previewEl.appendChild(title);

  if (TEXT_EXT.has(ext) && (sizeOf(entry)) <= 512 * 1024) {
    const text = await entry.async("string");
    const pre = document.createElement("pre");
    pre.textContent = text;
    previewEl.appendChild(pre);
    return;
  }
  if (IMAGE_EXT.has(ext)) {
    const blob = await entry.async("blob");
    const url = URL.createObjectURL(blob);
    const image = document.createElement("img");
    image.src = url;
    image.alt = entry.name;
    image.addEventListener("load", () => URL.revokeObjectURL(url), { once: true });
    image.addEventListener("error", () => URL.revokeObjectURL(url), { once: true });
    previewEl.appendChild(image);
    return;
  }
  const blob = await entry.async("blob");
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = entry.name.split("/").pop() || "download";
  link.textContent = "下载此文件";
  link.className = "save-link";
  link.addEventListener("click", () => setTimeout(() => URL.revokeObjectURL(url), 4000));
  previewEl.appendChild(link);
}

async function load(): Promise<void> {
  if (!sessionId) {
    fail("缺少预览会话。");
    return;
  }
  let data: SessionPayload;
  try {
    const response = await fetch(`/api/preview/sessions/${encodeURIComponent(sessionId)}`, {
      credentials: "same-origin",
    });
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; data?: SessionPayload; error?: { message?: string } }
      | null;
    if (!response.ok || !payload || payload.ok !== true || !payload.data) {
      throw new Error(payload?.error?.message || `HTTP ${response.status}`);
    }
    data = payload.data;
  } catch (error) {
    fail(`无法打开预览会话：${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  const file = data.session.file || {};
  nameEl.textContent = file.name || "压缩包";
  document.title = `${file.name || "压缩包"} · carp2`;
  metaEl.textContent = formatBytes(Number(file.size || 0));

  try {
    const response = await fetch(data.urls.raw, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = await response.arrayBuffer();
    const zip = await JSZip.loadAsync(buffer);
    const entries = Object.values(zip.files).filter((item) => !item.dir);
    if (entries.length > MAX_ENTRIES) {
      throw new Error(`压缩包条目过多（上限 ${MAX_ENTRIES} 个）`);
    }
    const totalUncompressed = entries.reduce((sum, entry) => sum + sizeOf(entry), 0);
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED) {
      throw new Error(
        `压缩包解压总量过大（上限 ${formatBytes(MAX_TOTAL_UNCOMPRESSED)}）`,
      );
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));

    noteEl.textContent = `共 ${entries.length} 个文件；点击条目可只读预览或下载。`;
    listEl.innerHTML = "";
    for (const entry of entries) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "entry";
      const name = document.createElement("span");
      name.className = "entry-name";
      name.textContent = entry.name;
      const size = document.createElement("span");
      size.className = "entry-size";
      size.textContent = formatBytes(entry._data?.uncompressedSize ?? 0);
      button.append(name, size);
      button.addEventListener("click", () => {
        void previewEntry(entry).catch((error: unknown) => fail(String(error)));
      });
      item.appendChild(button);
      listEl.appendChild(item);
    }
    listEl.hidden = false;
    post("carp2.viewer.ready", { name: file.name || "", size: file.size || 0, entries: entries.length });
  } catch (error) {
    fail(`无法读取压缩包：${error instanceof Error ? error.message : String(error)}`);
  }
}

closeBtn.addEventListener("click", () => post("carp2.viewer.close"));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") post("carp2.viewer.close");
});
void load();
