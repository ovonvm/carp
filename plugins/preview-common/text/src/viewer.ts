import hljs from "highlight.js/lib/common";
import "highlight.js/styles/github.css";

const MAX_BYTES = 1024 * 1024;
const params = new URLSearchParams(location.search);
const sessionId = params.get("session") || "";
const nameEl = document.getElementById("name") as HTMLElement;
const metaEl = document.getElementById("meta") as HTMLElement;
const noteEl = document.getElementById("note") as HTMLElement;
const contentEl = document.getElementById("content") as HTMLElement;
const errorEl = document.getElementById("error") as HTMLElement;
const closeBtn = document.getElementById("close") as HTMLButtonElement;

const post = (type: string, extra: Record<string, unknown> = {}): void => {
  try {
    window.parent.postMessage({ type, ...extra }, location.origin);
  } catch {
    /* 宿主不在同源时忽略 */
  }
};

const fail = (message: string): void => {
  noteEl.hidden = true;
  contentEl.hidden = true;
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

const LANGUAGE: Record<string, string> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", vue: "xml",
  html: "xml", htm: "xml", xml: "xml", css: "css", json: "json", jsonc: "json",
  md: "markdown", markdown: "markdown", py: "python", sh: "bash", bash: "bash",
  bat: "dos", ps1: "powershell", sql: "sql", yaml: "yaml", yml: "yaml",
  ini: "ini", toml: "ini", conf: "ini", srt: "plaintext", vtt: "plaintext",
};

function languageOf(ext: string): string | null {
  return LANGUAGE[ext] ?? null;
}

interface SessionPayload {
  session: { file: { name?: string; ext?: string; size?: number } };
  urls: { raw: string };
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
  nameEl.textContent = file.name || "文本预览";
  document.title = `${file.name || "文本预览"} · carp2`;
  metaEl.textContent = formatBytes(Number(file.size || 0));

  let text: string;
  const truncated = Number(file.size || 0) > MAX_BYTES;
  try {
    const response = await fetch(data.urls.raw, {
      credentials: "same-origin",
      headers: { Range: `bytes=0-${MAX_BYTES - 1}` },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = await response.arrayBuffer();
    text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  } catch (error) {
    fail(`读取文件失败：${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  if (text.includes("\u0000")) {
    fail("这是二进制文件，无法以文本方式预览。");
    return;
  }

  noteEl.textContent = truncated
    ? `文件较大，仅显示前 ${formatBytes(MAX_BYTES)}。`
    : "只读预览，不会修改原文件。";

  const language = languageOf((file.ext || "").toLowerCase());
  const highlighted = language
    ? hljs.highlight(text, { language, ignoreIllegals: true }).value
    : hljs.highlightAuto(text).value;
  contentEl.innerHTML = `<code class="hljs">${highlighted}</code>`;
  contentEl.classList.add("code-block");
  contentEl.hidden = false;
  post("carp2.viewer.ready", { name: file.name || "", size: file.size || 0 });
}

const close = (): void => post("carp2.viewer.close");
closeBtn.addEventListener("click", close);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") close();
});
void load();
