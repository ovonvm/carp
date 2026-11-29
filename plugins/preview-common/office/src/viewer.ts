import { renderAsync } from "docx-preview";
import * as XLSX from "xlsx";
import { init as initPptx } from "pptx-preview";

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
    /* ignore */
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

function sanitizeSheetHtml(html: string): string {
  // SheetJS 的 sheet_to_html 会把单元格超链接 Target 原样拼进 href。
  // 这里用 DOM 解析后白名单重建，不信任 vendored 库的字符串拼接：
  // 去掉所有 href/src/style/on*，只保留表格结构与合并单元格属性。
  const template = document.createElement("template");
  template.innerHTML = html;
  const allowed = new Set([
    "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH", "COLGROUP", "COL",
    "CAPTION", "BR", "SPAN", "DIV", "P", "B", "I", "U", "STRONG", "EM",
  ]);
  const walk = (node: Element): void => {
    for (const child of Array.from(node.children)) {
      if (!allowed.has(child.tagName)) {
        if (child.tagName === "A") {
          child.replaceWith(document.createTextNode(child.textContent ?? ""));
        } else {
          child.remove();
        }
        continue;
      }
      for (const attribute of Array.from(child.attributes)) {
        const name = attribute.name.toLowerCase();
        if (name === "colspan" || name === "rowspan" || name === "id") continue;
        child.removeAttribute(attribute.name);
      }
      walk(child);
    }
  };
  walk(template.content);
  return template.innerHTML;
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
  const ext = (file.ext || "").toLowerCase();
  nameEl.textContent = file.name || "Office 预览";
  document.title = `${file.name || "Office 预览"} · carp2`;
  metaEl.textContent = formatBytes(Number(file.size || 0));

  let buffer: ArrayBuffer;
  try {
    const response = await fetch(data.urls.raw, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    buffer = await response.arrayBuffer();
  } catch (error) {
    fail(`读取文件失败：${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  try {
    if (ext === "docx" || ext === "doc") {
      await renderAsync(buffer, contentEl, undefined, { inWrapper: false });
      noteEl.textContent = "Word 文档只读预览；复杂排版可能与原文件略有差异。";
    } else if (ext === "xlsx" || ext === "xls") {
      const workbook = XLSX.read(buffer, { type: "array" });
      const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
      if (!sheet) throw new Error("工作簿中没有工作表");
      contentEl.innerHTML = sanitizeSheetHtml(XLSX.utils.sheet_to_html(sheet, { id: "sheet" }));
      noteEl.textContent = `表格只读预览（第一个工作表：${workbook.SheetNames[0] ?? ""}）。`;
    } else if (ext === "pptx" || ext === "ppt") {
      const host = document.createElement("div");
      host.className = "pptx-host";
      contentEl.appendChild(host);
      const maxByHeight = Math.max(480, Math.floor((window.innerHeight - 180) * (16 / 9)));
      const width = Math.max(640, Math.min(1280, contentEl.clientWidth || 960, maxByHeight));
      const previewer = initPptx(host, { width, height: Math.round(width * 0.5625) });
      await previewer.preview(buffer);
      noteEl.textContent = "演示文稿只读预览；动画与切换效果不播放。";
    } else {
      throw new Error(`不支持的格式：${ext || "未知"}`);
    }
    contentEl.hidden = false;
    post("carp2.viewer.ready", { name: file.name || "", size: file.size || 0 });
  } catch (error) {
    fail(`渲染失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

closeBtn.addEventListener("click", () => post("carp2.viewer.close"));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") post("carp2.viewer.close");
});
void load();
