const params = new URLSearchParams(location.search);
const sessionId = params.get("session") || "";
const previewApi = (params.get("previewApi") || "/api/preview").replace(/\/+$/, "");
const openApi = params.get("openApi") || "/api/files/open";
const listApi = params.get("listApi") || "/api/fs/list";
const shareMode = params.get("share") === "1";
const floatMode = params.get("surface") === "float" && !shareMode;
if (shareMode) document.body.classList.add("share-mode");
/** 由 load() 按会话确定：audio / video。 */
let viewerMode = "";
const nameEl = document.getElementById("name");
const metaEl = document.getElementById("meta");
const loadingEl = document.getElementById("loading");
const errorEl = document.getElementById("error");
const errorTextEl = document.getElementById("error-text");
const playerErrorEl = document.getElementById("player-error");
const playerErrorTextEl = document.getElementById("player-error-text");
const closeBtn = document.getElementById("close");
const moviEl = document.getElementById("video");
const audioStage = document.getElementById("audio-stage");
const audioEl = document.getElementById("audio");

const nowNameEl = document.getElementById("now-name");
const nowMetaEl = document.getElementById("now-meta");
const trackListEl = document.getElementById("track-list");
const trackCountEl = document.getElementById("track-count");
const trackDirEl = document.getElementById("track-dir");
const toggleBtn = document.getElementById("toggle");
const prevBtn = document.getElementById("prev");
const nextBtn = document.getElementById("next");
const accentParam = new URLSearchParams(location.search).get("accent");
if (accentParam) document.documentElement.style.setProperty("--accent", accentParam);

const modeBtn = document.getElementById("mode");
const seekEl = document.getElementById("seek");
const elapsedEl = document.getElementById("elapsed");
const durationEl = document.getElementById("duration");
const volumeEl = document.getElementById("volume");
const muteBtn = document.getElementById("mute");
const stopBtn = document.getElementById("stop");
const playlistBtn = document.getElementById("playlist");
const audioAppEl = document.querySelector(".audio-app");
const trackPanelEl = document.querySelector(".track-panel");

const VIDEO_EXT = new Set(["mp4", "m4v", "mov", "webm", "mkv", "avi", "ogv"]);
const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "opus", "flac", "m4a", "aac", "wma"]);
const AUDIO_LIST_MAX = 500;

/** 播放器组件加载失败或解码失败时的统一中文提示。 */
const PLAYBACK_ERROR =
  "浏览器无法解码这个视频，可下载原文件；也可以点播放器里的 Try Software Decoding 重试。";

function post(type, extra = {}) {
  try {
    window.parent.postMessage({ type, ...extra }, location.origin);
  } catch {
    /* 顶层打开时忽略 */
  }
}

function formatBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
  return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
}


const RESUME_KEY = "carp2.media.resume.v1";
const resumeStore = (() => {
  try {
    const parsed = JSON.parse(localStorage.getItem(RESUME_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
})();

function resumeKeyOf(value) {
  return String(value || "");
}

function readResume(key) {
  const seconds = Number(resumeStore[key]);
  return Number.isFinite(seconds) && seconds > 3 ? seconds : 0;
}

function persistResume() {
  try {
    localStorage.setItem(RESUME_KEY, JSON.stringify(resumeStore));
  } catch {
    /* 隐身模式下可能不可写 */
  }
}

function saveResume(key, time, duration) {
  const name = resumeKeyOf(key);
  if (!name) return;
  const position = Number(time);
  const total = Number(duration);
  if (!Number.isFinite(position) || !Number.isFinite(total) || total <= 0) return;
  if (position < 3 || position > total - 5) delete resumeStore[name];
  else resumeStore[name] = Math.round(position);
  persistResume();
}

function clearResume(key) {
  const name = resumeKeyOf(key);
  if (!name) return;
  delete resumeStore[name];
  persistResume();
}

function attachResume(media, key) {
  const name = resumeKeyOf(key);
  if (!name) return;
  const apply = () => {
    const target = readResume(name);
    const total = Number(media.duration);
    if (target > 0 && Number.isFinite(total) && target < total - 2) {
      try {
        media.currentTime = target;
      } catch {
        /* 元数据可能尚未就绪 */
      }
    }
  };
  if (media.readyState >= 1) apply();
  else media.addEventListener("loadedmetadata", apply, { once: true });
  let lastWrite = 0;
  media.addEventListener("timeupdate", () => {
    const now = Date.now();
    if (now - lastWrite < 4000) return;
    lastWrite = now;
    saveResume(name, media.currentTime, media.duration);
  });
  media.addEventListener("pause", () => saveResume(name, media.currentTime, media.duration));
  media.addEventListener("ended", () => clearResume(name));
  window.addEventListener("pagehide", () => saveResume(name, media.currentTime, media.duration));
}

function formatTime(value) {
  const total = Number(value);
  if (!Number.isFinite(total) || total < 0) return "0:00";
  const seconds = Math.floor(total % 60);
  const minutes = Math.floor(total / 60);
  return minutes + ":" + String(seconds).padStart(2, "0");
}

function fail(message) {
  loadingEl.hidden = true;
  if (moviEl) moviEl.hidden = true;
  audioStage.hidden = true;
  playerErrorEl.hidden = true;
  errorTextEl.textContent = message;
  errorEl.hidden = false;
  post("carp2.viewer.error", { message });
  if (floatMode) post("carp2.float.error", { message });
}

function ready(name, size) {
  loadingEl.hidden = true;
  post("carp2.viewer.ready", { name, size });
}

function stopPlayback() {
  try {
    audioEl.pause();
  } catch {
    /* 元素可能尚未初始化 */
  }
  try {
    if (moviEl && typeof moviEl.pause === "function") moviEl.pause();
  } catch {
    /* 忽略播放器未就绪 */
  }
}

function close() {
  stopPlayback();
  post("carp2.viewer.close");
}

/* ============================ 浮窗模式 ============================ */

/** 浮窗列表默认收起；整页模式始终展开。 */
let listOpen = !floatMode;
let lastFloatStateAt = 0;

function postFloatState(force = false) {
  if (!floatMode) return;
  const now = Date.now();
  if (!force && now - lastFloatStateAt < 900) return;
  lastFloatStateAt = now;
  const media = viewerMode === "video" ? moviEl : audioEl;
  const playing = Boolean(media) && !media.paused && !media.ended;
  post("carp2.float.state", {
    title: nameEl.textContent || "",
    playing,
    listOpen: viewerMode === "video" ? false : listOpen,
    time: Number(media && media.currentTime) || 0,
    duration: Number(media && media.duration) || 0,
    videoWidth: viewerMode === "video" ? Number(moviEl && moviEl.videoWidth) || 0 : 0,
    videoHeight: viewerMode === "video" ? Number(moviEl && moviEl.videoHeight) || 0 : 0,
  });
}

function setListOpen(open) {
  listOpen = typeof open === "boolean" ? open : !listOpen;
  if (audioAppEl) audioAppEl.classList.toggle("list-open", listOpen);
  if (playlistBtn) playlistBtn.classList.toggle("active", Boolean(listOpen));
  postFloatState(true);
}

/** 停止：清空播放位置；浮窗模式通知宿主关闭窗口。 */
function stopAudio() {
  stopPlayback();
  try {
    audioEl.currentTime = 0;
  } catch {
    /* 尚未加载音频 */
  }
  if (floatMode) {
    postFloatState(true);
    post("carp2.float.stopped");
    return;
  }
  const track = playlist[currentIndex];
  if (track) setNowPlaying(track, "已停止");
}

/** 卡片内停止：暂停、归零、清续播，不关闭窗口。 */
function resetAudio() {
  stopPlayback();
  try {
    audioEl.currentTime = 0;
  } catch {
    /* 尚未加载音频 */
  }
  const track = playlist[currentIndex];
  if (track) {
    clearResume(audioResumeKey);
    setNowPlaying(track, "已停止");
  }
  if (seekEl) {
    seekEl.value = "0";
    elapsedEl.textContent = "0:00";
    seekEl.style.background = "var(--track)";
  }
  postFloatState(true);
}

/** 停止视频：清空位置；浮窗模式通知宿主关闭窗口。 */
function stopVideo() {
  try {
    if (moviEl) {
      moviEl.pause();
      moviEl.currentTime = 0;
    }
  } catch {
    /* 播放器可能尚未初始化 */
  }
  if (floatMode) {
    postFloatState(true);
    post("carp2.float.stopped");
  }
}

if (floatMode) {
  document.documentElement.classList.add("float-mode");
  if (audioAppEl) audioAppEl.classList.toggle("list-open", listOpen);
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    const data = event.data || {};
    if (data.type === "carp2.float.toggle-list") {
      setListOpen(data.open);
    } else if (data.type === "carp2.float.pause") {
      try {
        if (viewerMode === "video") moviEl.pause();
        else audioEl.pause();
      } catch {
        /* 忽略 */
      }
    } else if (data.type === "carp2.float.stop") {
      if (viewerMode === "video") stopVideo();
      else stopAudio();
    }
  });
}

window.addEventListener("pagehide", stopPlayback);

function modeOf(session) {
  const viewer = String(session.viewerId || "");
  if (viewer.endsWith("/video")) return "video";
  if (viewer.endsWith("/audio")) return "audio";
  const ext = String(session.file?.ext || "").toLowerCase();
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  return "";
}

function moviDetailText(event) {
  const detail = event?.detail;
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object") {
    const value = detail.message ?? detail.text ?? detail.reason;
    if (typeof value === "string") return value;
  }
  return "";
}

/** 播放器内的错误条：不请求父页替换 iframe，保留 Movi 自己的错误浮层与重试按钮。 */
function showPlayerError(message) {
  loadingEl.hidden = true;
  playerErrorTextEl.textContent = message;
  playerErrorEl.hidden = false;
}

/** 只在真正要播视频时才加载 12MB 的 Movi 包，音频页面不下载它。 */
const MOVI_SCRIPT = "vendor/movi/element.global.js?v=0.4.1";
let moviScriptPromise = null;

function ensureMovi() {
  if (customElements.get("movi-player")) return Promise.resolve(true);
  if (!moviScriptPromise) {
    moviScriptPromise = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = MOVI_SCRIPT;
      script.async = true;
      script.addEventListener("load", () => resolve(true), { once: true });
      script.addEventListener("error", () => resolve(false), { once: true });
      document.head.appendChild(script);
    });
  }
  return moviScriptPromise;
}

async function startVideo(name, size, raw, filePath) {
  const loaded = await ensureMovi();
  if (!loaded || !customElements.get("movi-player")) {
    fail("播放器组件没有加载成功，请刷新重试或下载原文件。");
    return;
  }

  if (window.Carp2MoviZh) window.Carp2MoviZh.attach(moviEl);

  moviEl.hidden = false;
  moviEl.src = raw;
  attachResume(moviEl, filePath || name);

  let readyPosted = false;
  const finish = () => {
    window.clearTimeout(timer);
    playerErrorEl.hidden = true;
    if (readyPosted) return;
    readyPosted = true;
    ready(name, size);
    if (floatMode) {
      post("carp2.float.ready", {
        title: name,
        playing: false,
        listOpen: false,
        time: 0,
        duration: Number(moviEl.duration) || 0,
      });
      postFloatState(true);
      // 双击打开即播放；被浏览器自动播放策略拦下时保留 Movi 自己的播放按钮。
      moviEl.play().catch((error) => console.debug("video autoplay blocked:", error));
    }
  };
  const failPlayback = () => {
    window.clearTimeout(timer);
    showPlayerError(PLAYBACK_ERROR);
  };
  const timer = window.setTimeout(failPlayback, 30000);

  moviEl.addEventListener("loadedmetadata", finish, { once: true });
  moviEl.addEventListener("canplay", finish, { once: true });
  moviEl.addEventListener("playing", finish);
  moviEl.addEventListener("errordisplay", (event) => {
    const detail = moviDetailText(event);
    if (detail) console.debug("movi errordisplay:", detail);
    failPlayback();
  });
  moviEl.addEventListener("error", (event) => {
    const detail = moviDetailText(event);
    if (detail) console.debug("movi error:", detail);
    failPlayback();
  });
  if (floatMode) {
    moviEl.addEventListener("timeupdate", () => postFloatState());
    moviEl.addEventListener("play", () => postFloatState(true));
    moviEl.addEventListener("pause", () => postFloatState(true));
    moviEl.addEventListener("loadedmetadata", () => postFloatState(true));
  }
}

/* ============================ 音频播放列表 ============================ */

let playlist = [];
let currentIndex = -1;
let audioResumeKey = "";
let audioResumeSavedAt = 0;
const rawCache = new Map();
const PLAY_MODES = ["order", "list", "one", "shuffle"];
const MODE_TITLES = {
  order: "顺序播放",
  list: "列表循环",
  one: "单曲循环",
  shuffle: "随机播放",
};
const storedMode = localStorage.getItem("carp2.audio.mode") || "";
let playMode = PLAY_MODES.includes(storedMode) ? storedMode : "order";
let readyPosted = false;
let draggingSeek = false;

async function apiGet(path) {
  const response = await fetch(path, { credentials: "same-origin" });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.ok !== true || !payload.data) {
    throw new Error(payload?.error?.message || "HTTP " + response.status);
  }
  return payload.data;
}

async function apiPost(path, body) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.ok !== true || !payload.data) {
    throw new Error(payload?.error?.message || "HTTP " + response.status);
  }
  return payload.data;
}

function dirOf(filePath) {
  const value = String(filePath || "");
  const index = value.lastIndexOf("/");
  return index < 0 ? "" : value.slice(0, index);
}

function dirName(dir) {
  if (!dir) return "我的文件";
  const index = dir.lastIndexOf("/");
  return index < 0 ? dir : dir.slice(index + 1);
}

function normalizeTrack(entry) {
  return {
    path: String(entry.path || ""),
    name: String(entry.name || ""),
    size: Number(entry.size || 0),
    ext: String(entry.ext || "").toLowerCase(),
  };
}

function isAudioTrack(track) {
  return AUDIO_EXT.has(track.ext);
}

function setNowPlaying(track, status) {
  nowNameEl.textContent = track ? track.name : "—";
  const parts = [];
  if (track && track.size) parts.push(formatBytes(track.size));
  if (status) parts.push(status);
  nowMetaEl.textContent = parts.join(" · ") || "选择歌曲开始播放";
  if (track) {
    nameEl.textContent = track.name;
    document.title = track.name + " · carp2";
  }
}

function renderTrackList() {
  trackListEl.textContent = "";
  trackCountEl.textContent = "播放列表 " + playlist.length + " 首";
  trackDirEl.textContent = shareMode ? "分享文件" : navDirLabel;
  if (!playlist.length) {
    const empty = document.createElement("li");
    empty.className = "track-empty";
    empty.textContent = "这个文件夹里没有可播放的音频。";
    trackListEl.appendChild(empty);
    return;
  }
  playlist.forEach((track, index) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "track-item";
    button.dataset.index = String(index);
    button.title = track.name;
    const num = document.createElement("span");
    num.className = "track-num";
    num.textContent = index + 1 + ".";
    const name = document.createElement("span");
    name.className = "track-name";
    name.textContent = track.name;
    const size = document.createElement("span");
    size.className = "track-size";
    size.textContent = formatBytes(track.size);
    button.append(num, name, size);
    button.addEventListener("click", () => {
      if (index === currentIndex) {
        togglePlay();
      } else {
        void playIndex(index, true);
      }
    });
    item.appendChild(button);
    trackListEl.appendChild(item);
  });
  highlightTrack();
}

let navDirLabel = "";

function highlightTrack() {
  for (const item of trackListEl.querySelectorAll(".track-item")) {
    item.classList.toggle("active", Number(item.dataset.index) === currentIndex);
  }
}

function sessionIdFromPlan(plan) {
  if (plan && typeof plan.sessionId === "string" && plan.sessionId) return plan.sessionId;
  try {
    const parsed = new URL(String(plan.url || ""), window.location.origin);
    return parsed.searchParams.get("session") || "";
  } catch (error) {
    return "";
  }
}

async function ensureRaw(track) {
  const cached = rawCache.get(track.path);
  if (cached) return cached;
  const plan = await apiPost(openApi, { path: track.path });
  if (!plan || plan.mode !== "iframe" || typeof plan.url !== "string") {
    throw new Error("这个文件没有可用的音频预览方式");
  }
  const openSessionId = sessionIdFromPlan(plan);
  if (!openSessionId) throw new Error("预览会话创建失败");
  const data = await apiGet(previewApi + "/sessions/" + encodeURIComponent(openSessionId));
  const raw = data?.urls?.raw || "";
  if (!raw) throw new Error("预览会话没有文件地址");
  rawCache.set(track.path, raw);
  return raw;
}

async function playIndex(index, autoplay) {
  if (!playlist.length) return;
  const count = playlist.length;
  const next = ((index % count) + count) % count;
  const track = playlist[next];
  currentIndex = next;
  audioResumeKey = track.path || track.name;
  highlightTrack();
  setNowPlaying(track, "正在加载…");

  let raw;
  try {
    raw = await ensureRaw(track);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.debug("audio open failed:", message);
    setNowPlaying(track, "无法打开：" + message);
    return;
  }

  // 先主动结束上一条媒体请求，避免切换时浏览器与读流同时取消造成连接告警。
  if (audioEl.getAttribute("src")) {
    try {
      audioEl.pause();
      audioEl.removeAttribute("src");
      audioEl.load();
    } catch {
      /* 元素可能尚未就绪 */
    }
  }
  audioEl.src = raw;
  setNowPlaying(track, "准备播放");
  if (autoplay) {
    try {
      await audioEl.play();
    } catch (error) {
      console.debug("audio play rejected:", error);
    }
  }
}

function togglePlay() {
  if (!playlist.length) return;
  if (currentIndex < 0) {
    void playIndex(0, true);
    return;
  }
  if (audioEl.paused) {
    void audioEl.play().catch((error) => console.debug("audio play rejected:", error));
  } else {
    audioEl.pause();
  }
}

function nextTrack() {
  if (!playlist.length) return;
  if (playMode === "shuffle" && playlist.length > 1) {
    let target = currentIndex;
    while (target === currentIndex) target = Math.floor(Math.random() * playlist.length);
    void playIndex(target, true);
    return;
  }
  void playIndex(currentIndex + 1, true);
}

function prevTrack() {
  if (!playlist.length) return;
  if (audioEl.currentTime > 3) {
    audioEl.currentTime = 0;
    return;
  }
  if (playMode === "shuffle" && playlist.length > 1) {
    let target = currentIndex;
    while (target === currentIndex) target = Math.floor(Math.random() * playlist.length);
    void playIndex(target, true);
    return;
  }
  void playIndex(currentIndex - 1, true);
}

function applyMode() {
  const title = MODE_TITLES[playMode] || MODE_TITLES.order;
  modeBtn.dataset.mode = playMode;
  modeBtn.title = title;
  modeBtn.setAttribute("aria-label", title);
  localStorage.setItem("carp2.audio.mode", playMode);
}

function cycleMode() {
  const index = PLAY_MODES.indexOf(playMode);
  playMode = PLAY_MODES[(index + 1) % PLAY_MODES.length];
  applyMode();
}

function onEnded() {
  if (playMode === "one") {
    audioEl.currentTime = 0;
    void audioEl.play().catch((error) => console.debug("audio play rejected:", error));
    return;
  }
  if (playMode === "shuffle" && playlist.length > 1) {
    nextTrack();
    return;
  }
  if (currentIndex + 1 < playlist.length) {
    void playIndex(currentIndex + 1, true);
    return;
  }
  if (playMode === "list" && playlist.length) {
    void playIndex(0, true);
    return;
  }
  toggleBtn.dataset.playing = "false";
  setNowPlaying(playlist[currentIndex], "播放完毕");
}

function updateSeekBar() {
  const duration = Number(audioEl.duration);
  if (!draggingSeek) {
    seekEl.max = Number.isFinite(duration) && duration > 0 ? String(duration) : "0";
    seekEl.value = String(Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0);
  }
  elapsedEl.textContent = formatTime(audioEl.currentTime);
  durationEl.textContent = Number.isFinite(duration) && duration > 0 ? formatTime(duration) : "0:00";
  const position = Number.isFinite(duration) && duration > 0 ? Math.min(100, Math.max(0, (Number(audioEl.currentTime) / duration) * 100)) : 0;
  seekEl.style.background = `linear-gradient(90deg, var(--accent) ${position}%, var(--track) ${position}%)`;
}

function bindAudioEvents() {
  audioEl.addEventListener("loadedmetadata", () => {
    updateSeekBar();
    const resumeAt = readResume(audioResumeKey);
    if (resumeAt > 0 && Number.isFinite(audioEl.duration) && resumeAt < audioEl.duration - 2) {
      try {
        audioEl.currentTime = resumeAt;
      } catch {
        /* 忽略 seek 失败 */
      }
    }
    if (readyPosted) return;
    readyPosted = true;
    const track = playlist[currentIndex];
    if (track) setNowPlaying(track, "已就绪");
    loadingEl.hidden = true;
    post("carp2.viewer.ready", {
      name: track?.name || nameEl.textContent,
      size: track?.size || 0,
    });
    if (floatMode) {
      post("carp2.float.ready", {
        title: track?.name || nameEl.textContent,
        playing: false,
        listOpen,
        time: 0,
        duration: Number(audioEl.duration) || 0,
      });
    }
  });
  audioEl.addEventListener("timeupdate", () => {
    updateSeekBar();
    postFloatState();
    const now = Date.now();
    if (now - audioResumeSavedAt >= 4000) {
      audioResumeSavedAt = now;
      saveResume(audioResumeKey, audioEl.currentTime, audioEl.duration);
    }
  });
  audioEl.addEventListener("durationchange", updateSeekBar);
  audioEl.addEventListener("play", () => {
    toggleBtn.dataset.playing = "true";
    toggleBtn.title = "暂停";
    toggleBtn.setAttribute("aria-label", "暂停");
    const track = playlist[currentIndex];
    if (track) setNowPlaying(track, "正在播放");
    postFloatState(true);
  });
  audioEl.addEventListener("pause", () => {
    toggleBtn.dataset.playing = "false";
    toggleBtn.title = "播放";
    toggleBtn.setAttribute("aria-label", "播放");
    if (audioEl.ended) return;
    const track = playlist[currentIndex];
    if (track) setNowPlaying(track, "已暂停");
    postFloatState(true);
  });
  audioEl.addEventListener("ended", () => {
    clearResume(audioResumeKey);
    onEnded();
  });
  audioEl.addEventListener("error", () => {
    const track = playlist[currentIndex];
    const code = audioEl.error?.code;
    const messages = {
      1: "播放被中止。",
      2: "读取文件时发生网络或磁盘错误。",
      3: "浏览器无法解码这个音频文件。",
      4: "浏览器不支持这个音频格式。",
    };
    if (track) setNowPlaying(track, messages[code] || "无法播放这个音频文件。");
    console.debug("audio error:", code);
    if (floatMode) post("carp2.float.error", { message: messages[code] || "无法播放这个音频文件。" });
  });
}

function bindControls() {
  toggleBtn.addEventListener("click", togglePlay);
  if (stopBtn) stopBtn.addEventListener("click", () => {
    if (floatMode) stopAudio();
    else resetAudio();
  });
  if (playlistBtn) playlistBtn.addEventListener("click", () => setListOpen());
  prevBtn.addEventListener("click", prevTrack);
  nextBtn.addEventListener("click", nextTrack);
  if (modeBtn) modeBtn.addEventListener("click", cycleMode);
  seekEl.addEventListener("pointerdown", () => {
    draggingSeek = true;
  });
  seekEl.addEventListener("pointerup", () => {
    draggingSeek = false;
    audioEl.currentTime = Number(seekEl.value) || 0;
  });
  seekEl.addEventListener("input", () => {
    elapsedEl.textContent = formatTime(Number(seekEl.value) || 0);
  });
  const paintVolume = () => {
    const value = Math.min(100, Math.max(0, (Number(volumeEl.value) || 0) * 100));
    volumeEl.style.background = `linear-gradient(90deg, var(--accent) ${value}%, var(--track) ${value}%)`;
  };
  paintVolume();
  volumeEl.addEventListener("input", paintVolume);
  let lastVolume = Number(volumeEl.value) || 0.8;
  muteBtn.addEventListener("click", () => {
    const next = audioEl.volume > 0 ? 0 : lastVolume;
    audioEl.volume = next;
    volumeEl.value = String(next);
    if (next > 0) lastVolume = next;
    muteBtn.classList.toggle("active", next === 0);
  });
  volumeEl.addEventListener("input", () => {
    audioEl.volume = Math.max(0, Math.min(1, Number(volumeEl.value)));
    if (audioEl.volume > 0) lastVolume = audioEl.volume;
    muteBtn.classList.toggle("active", audioEl.volume === 0);
  });
}

async function startAudio(session, raw) {
  audioStage.hidden = false;
  const track = normalizeTrack(session.file || {});
  track.path = String(session.path || "");
  const dir = dirOf(track.path);
  navDirLabel = dirName(dir);

  rawCache.set(track.path, raw);
  playlist = [track];
  currentIndex = 0;
  bindAudioEvents();
  postFloatState(true);
  bindControls();
  applyMode();
  audioEl.volume = Number(volumeEl.value);
  renderTrackList();
  setNowPlaying(track, "准备播放");

  // 单文件分享没有“同目录列表”，session.path 为空；再列目录会把当前文件
  // 作为列表项加入，和已放入的当前曲目形成两条同名记录。
  if (!track.path) {
    metaEl.textContent = "1 首";
    return;
  }

  // 同目录的音频文件组成播放列表；列目录失败时退化为只播当前文件。
  try {
    const data = await apiGet(
      listApi + "?path=" + encodeURIComponent(dir) + "&limit=" + AUDIO_LIST_MAX + "&sort=name",
    );
    const entries = Array.isArray(data?.entries) ? data.entries : [];
    const tracks = entries.filter((entry) => entry.kind === "file").map(normalizeTrack).filter(isAudioTrack);
    if (!tracks.some((item) => item.path === track.path)) tracks.push(track);
    tracks.sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true, sensitivity: "base" }));
    playlist = tracks;
    currentIndex = tracks.findIndex((item) => item.path === track.path);
    if (currentIndex < 0) currentIndex = 0;
    renderTrackList();
    setNowPlaying(track, "准备播放");
    metaEl.textContent = playlist.length + " 首";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.debug("playlist list failed:", message);
    trackCountEl.textContent = "播放列表 1 首";
    trackDirEl.textContent = shareMode ? "分享文件" : navDirLabel;
    metaEl.textContent = "1 首";
  }

  audioResumeKey = track.path || track.name;
  audioEl.src = raw;
  postFloatState(true);
  // 用户双击打开即开始播放；被浏览器自动播放策略拦下时保留暂停态与播放按钮。
  try {
    await audioEl.play();
  } catch (error) {
    console.debug("autoplay blocked:", error);
    setNowPlaying(track, "点击播放");
  }
}

async function load() {
  if (!sessionId) {
    fail("缺少预览会话。");
    return;
  }

  let data;
  try {
    data = await apiGet(previewApi + "/sessions/" + encodeURIComponent(sessionId));
  } catch (error) {
    fail("无法打开预览会话：" + (error instanceof Error ? error.message : String(error)));
    return;
  }

  const session = data?.session || {};
  const file = session.file || {};
  const name = file.name || "媒体预览";
  const size = Number(file.size || 0);
  const raw = data?.urls?.raw || "";
  const mode = modeOf(session);
  viewerMode = mode;
  if (mode) document.documentElement.classList.add(mode + "-mode");

  nameEl.textContent = name;
  document.title = name + " · carp2";
  metaEl.textContent = formatBytes(size);

  if (!raw) {
    fail("预览会话没有文件地址。");
    return;
  }

  if (mode === "video") {
    void startVideo(name, size, raw, file.path || name);
    return;
  }

  if (mode !== "audio") {
    fail("无法识别这个文件的预览类型，请关闭后下载原文件。");
    return;
  }

  audioStage.hidden = false;
  loadingEl.hidden = true;
  await startAudio(session, raw);
}

closeBtn.addEventListener("click", close);
window.addEventListener("pagehide", () => saveResume(audioResumeKey, audioEl.currentTime, audioEl.duration));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    close();
    return;
  }
  if (audioStage.hidden) return;
  const target = event.target;
  if (target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
  if (event.key === " " || event.key === "Spacebar") {
    event.preventDefault();
    togglePlay();
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    nextTrack();
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    prevTrack();
  }
});
void load();
