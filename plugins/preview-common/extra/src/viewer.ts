import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import ePub from "epubjs";
import PostalMime from "postal-mime";
import DxfParser from "dxf-parser";

type SessionFile = { name: string; ext: string; size: number; mtime: string };
type SessionInfo = { session: { id: string; path: string; viewerId: string; file: SessionFile }; urls: { raw: string; page: string } };

const root = document.getElementById("viewer") as HTMLDivElement;
const state = document.getElementById("state") as HTMLDivElement;
const MAX = { model: 96 * 1024 * 1024, book: 64 * 1024 * 1024, mail: 24 * 1024 * 1024, cad: 24 * 1024 * 1024 };

function post(type: string, extra: Record<string, unknown> = {}): void {
  window.parent.postMessage({ type: `carp2.viewer.${type}`, ...extra }, location.origin);
}

function fail(message: string): void {
  state.textContent = message;
  state.className = "state error";
  post("error", { message });
}

function show(text: string): void {
  state.textContent = text;
  state.className = "state";
}


function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function loadSession(): Promise<SessionInfo> {
  const sid = new URLSearchParams(location.search).get("session");
  if (!sid) throw new Error("缺少预览会话参数");
  const res = await fetch(`/api/preview/sessions/${encodeURIComponent(sid)}`, { credentials: "same-origin" });
  if (!res.ok) throw new Error("预览会话不存在或已过期");
  const body = await res.json();
  return body.data as SessionInfo;
}

function ensureSize(size: number, max: number, label: string): void {
  if (size > max) throw new Error(`${label}超过插件预览上限 ${humanSize(max)}，请下载后查看`);
}

async function fetchRaw(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) throw new Error("读取文件失败");
  return res.arrayBuffer();
}

/* ------------------------------ 3D ------------------------------ */

async function render3d(buf: ArrayBuffer, ext: string): Promise<void> {
  state.remove();
  root.className = "canvas-host";
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0f172a);
  const camera = new THREE.PerspectiveCamera(45, root.clientWidth / Math.max(1, root.clientHeight), 0.01, 5000);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.setSize(root.clientWidth, root.clientHeight);
  root.appendChild(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.4));
  const dir = new THREE.DirectionalLight(0xffffff, 1.6);
  dir.position.set(3, 5, 4);
  scene.add(dir);
  const grid = new THREE.GridHelper(10, 20, 0x475569, 0x1e293b);
  scene.add(grid);

  let object: THREE.Object3D;
  if (ext === "stl") {
    const geometry = new STLLoader().parse(buf);
    geometry.computeVertexNormals();
    object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x93c5fd, metalness: 0.2, roughness: 0.55 }));
  } else if (ext === "obj") {
    object = new OBJLoader().parse(new TextDecoder().decode(buf));
    object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh) mesh.material = new THREE.MeshStandardMaterial({ color: 0x93c5fd, metalness: 0.2, roughness: 0.6 });
    });
  } else if (ext === "fbx") {
    object = new FBXLoader().parse(buf, "");
  } else {
    object = await new Promise<THREE.Object3D>((resolve, reject) => {
      new GLTFLoader().parse(buf, "", (gltf) => resolve(gltf.scene), reject);
    });
  }

  scene.add(object);
  const box = new THREE.Box3().setFromObject(object);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  object.position.sub(center);
  const radius = Math.max(size.x, size.y, size.z) || 1;
  camera.position.set(radius * 1.6, radius * 1.2, radius * 1.9);
  camera.near = radius / 1000;
  camera.far = radius * 100;
  camera.updateProjectionMatrix();
  grid.scale.setScalar(Math.max(1, radius / 2));
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0);
  controls.update();

  const resize = (): void => {
    const w = root.clientWidth;
    const h = Math.max(1, root.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  window.addEventListener("resize", resize);
  const loop = (): void => {
    renderer.render(scene, camera);
    requestAnimationFrame(loop);
  };
  loop();
  post("ready", { kind: "3d" });
}

/* ----------------------------- EPUB ----------------------------- */

async function renderEpub(buf: ArrayBuffer): Promise<void> {
  root.innerHTML = `
    <div class="book-bar">
      <button id="book-prev" type="button">上一页</button>
      <span id="book-title">EPUB</span>
      <button id="book-next" type="button">下一页</button>
    </div>
    <div id="book"></div>`;
  const book = ePub(buf);
  const title = document.getElementById("book-title") as HTMLSpanElement;
  const area = document.getElementById("book") as HTMLDivElement;
  const rendition = book.renderTo(area, { width: "100%", height: "100%", allowScriptedContent: false });
  await rendition.display();
  book.loaded.metadata.then((meta: { title?: string }) => {
    if (meta?.title) title.textContent = meta.title;
  });
  document.getElementById("book-prev")?.addEventListener("click", () => void rendition.prev());
  document.getElementById("book-next")?.addEventListener("click", () => void rendition.next());
  document.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") void rendition.prev();
    if (event.key === "ArrowRight") void rendition.next();
  });
  window.addEventListener("resize", () => rendition.resize(area.clientWidth, area.clientHeight));
  state.remove();
  post("ready", { kind: "epub" });
}

/* ----------------------------- EMAIL ---------------------------- */

function renderEmail(mail: Awaited<ReturnType<PostalMime["parse"]>>): void {
  state.remove();
  root.innerHTML = "";
  const head = document.createElement("div");
  head.className = "mail-head";
  const rows: Array<[string, string]> = [
    ["发件人", mail.from?.name ? `${mail.from.name} <${mail.from.address}>` : mail.from?.address ?? "未知"],
    ["收件人", (mail.to ?? []).map((item: { name?: string; address?: string }) => item.name ?? item.address ?? "").join(", ") || "未知"],
    ["主题", mail.subject || "（无主题）"],
    ["时间", mail.date ? new Date(mail.date).toLocaleString() : ""],
  ];
  for (const [label, value] of rows) {
    const row = document.createElement("div");
    row.className = "mail-row";
    const key = document.createElement("span");
    key.className = "mail-key";
    key.textContent = label;
    const val = document.createElement("span");
    val.textContent = value;
    row.append(key, val);
    head.appendChild(row);
  }
  root.appendChild(head);

  if (mail.html) {
    const frame = document.createElement("iframe");
    frame.className = "mail-body";
    frame.setAttribute("sandbox", "");
    frame.srcdoc = mail.html;
    root.appendChild(frame);
  } else {
    const pre = document.createElement("pre");
    pre.className = "mail-text";
    pre.textContent = mail.text ?? "（无正文）";
    root.appendChild(pre);
  }

  if (mail.attachments?.length) {
    const list = document.createElement("div");
    list.className = "mail-attachments";
    list.textContent = `附件 ${mail.attachments.length} 个（只读，不提供下载）`;
    for (const att of mail.attachments) {
      const item = document.createElement("div");
      item.className = "mail-attachment";
      item.textContent = `${att.filename || "未命名"} · ${att.mimeType || "unknown"} · ${humanSize(att.content.byteLength)}`;
      list.appendChild(item);
    }
    root.appendChild(list);
  }
  post("ready", { kind: "email" });
}

/* ------------------------------ DXF ----------------------------- */

type DxfPoint = { x: number; y: number };
type DxfEntity = { type: string; vertices?: DxfPoint[]; center?: DxfPoint; radius?: number; startAngle?: number; endAngle?: number; text?: string; position?: DxfPoint; startPoint?: DxfPoint };

function renderDxf(text: string): void {
  const parsed = new DxfParser().parseSync(text);
  const entities: DxfEntity[] = (parsed.entities ?? []) as DxfEntity[];
  const canvas = document.createElement("canvas");
  canvas.className = "dxf-canvas";
  root.innerHTML = "";
  root.appendChild(canvas);
  state.remove();
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器不支持 Canvas 2D");

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = root.clientWidth;
  const height = Math.max(1, root.clientHeight);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  ctx.scale(dpr, dpr);

  const points: DxfPoint[] = [];
  const collect = (p?: DxfPoint): void => {
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) points.push(p);
  };
  for (const item of entities) {
    item.vertices?.forEach(collect);
    collect(item.center);
    collect(item.position);
    collect(item.startPoint);
  }
  if (!points.length) {
    ctx.fillStyle = "#94a3b8";
    ctx.font = "14px sans-serif";
    ctx.fillText("图纸中没有可显示的实体", 24, 40);
    post("ready", { kind: "dxf", empty: true });
    return;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const pad = 32;
  const scale = Math.min((width - pad * 2) / Math.max(1, maxX - minX), (height - pad * 2) / Math.max(1, maxY - minY));
  const toX = (x: number): number => pad + (x - minX) * scale;
  const toY = (y: number): number => height - pad - (y - minY) * scale;

  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "#93c5fd";
  ctx.lineWidth = 1.2;
  ctx.font = "12px sans-serif";
  ctx.fillStyle = "#e2e8f0";

  for (const item of entities) {
    if ((item.type === "LINE" || item.type === "LWPOLYLINE" || item.type === "POLYLINE") && item.vertices?.length) {
      ctx.beginPath();
      item.vertices.forEach((p, index) => {
        if (index === 0) ctx.moveTo(toX(p.x), toY(p.y));
        else ctx.lineTo(toX(p.x), toY(p.y));
      });
      if (item.type !== "LINE") ctx.closePath();
      ctx.stroke();
    } else if ((item.type === "CIRCLE" || item.type === "ARC") && item.center && item.radius) {
      ctx.beginPath();
      const start = item.type === "ARC" ? -(item.endAngle ?? 0) : 0;
      const end = item.type === "ARC" ? -(item.startAngle ?? Math.PI * 2) : Math.PI * 2;
      ctx.arc(toX(item.center.x), toY(item.center.y), Math.max(1, item.radius * scale), start, end, item.type === "ARC");
      ctx.stroke();
    } else if (item.type === "TEXT" || item.type === "MTEXT") {
      const anchor = item.startPoint ?? item.position;
      if (anchor) ctx.fillText(item.text ?? "", toX(anchor.x), toY(anchor.y));
    }
  }
  post("ready", { kind: "dxf", entities: entities.length });
}

/* ------------------------------ boot ---------------------------- */

async function boot(): Promise<void> {
  document.getElementById("close")?.addEventListener("click", () => post("close"));
  try {
    const info = await loadSession();
    const ext = (info.session.file.ext || "").toLowerCase();
    const name = document.getElementById("name");
    if (name) name.textContent = info.session.file.name;
    const meta = document.getElementById("meta");
    if (meta) meta.textContent = `${ext.toUpperCase()} · ${humanSize(info.session.file.size)}`;
    show("正在读取文件…");
    if (["glb", "gltf", "stl", "obj", "fbx"].includes(ext)) {
      ensureSize(info.session.file.size, MAX.model, "3D 模型");
      await render3d(await fetchRaw(info.urls.raw), ext);
    } else if (ext === "epub") {
      ensureSize(info.session.file.size, MAX.book, "电子书");
      await renderEpub(await fetchRaw(info.urls.raw));
    } else if (ext === "eml") {
      ensureSize(info.session.file.size, MAX.mail, "邮件");
      const raw = new TextDecoder("utf-8", { fatal: false }).decode(await fetchRaw(info.urls.raw));
      const mail = await new PostalMime().parse(raw);
      renderEmail(mail);
    } else if (ext === "dxf") {
      ensureSize(info.session.file.size, MAX.cad, "图纸");
      renderDxf(new TextDecoder("utf-8", { fatal: false }).decode(await fetchRaw(info.urls.raw)));
    } else {
      fail(`preview-extra 暂不支持 .${ext} 格式`);
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : "预览失败");
  }
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") post("close");
});
void boot();
