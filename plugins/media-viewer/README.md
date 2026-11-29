# 媒体播放器（media-viewer）

纯客户端媒体 viewer：视频与音频都走宿主浮窗；主站不提供核心播放器、转码或媒体缓存。

## 支持范围

- 视频：mp4 / m4v / mov / webm / mkv / avi / ogv —— 交给 Movi Player（`<movi-player>`）官方播放 UI
- 音频：mp3 / wav / ogg / opus / flac / m4a / aac / wma —— 原生 `<audio>` 解码，配同目录播放列表，在宿主浮窗里播放

图片预览在独立插件 `image-viewer` 中，本插件不声明图片 viewer。

## 视频播放（Movi 0.4.1）

- 播放器资源在 `client/vendor/movi/`：内嵌 WASM 的 full 构建，单文件、离线可用，不加载 CDN。
- 只有视频预览才动态加载这 12 MB 脚本；音频页不下载它，避免每次听歌都付一遍首载成本。
- `viewer.html` 里的 `<movi-player ... engine="wasm">` 固定走 WASM 软解管线；**不设置** `fallback="native"`，解码失败就显示错误态，不静默回退原生 `<video>`。
- 官方 UI 自带播放/进度/音量/全屏/速度/音轨/字幕菜单；插件不重画控制条，只用容器控制尺寸。
- 解码失败时在播放器下方显示中文提示，并保留 Movi 自己的错误浮层（含 Try Software Decoding 重试）；这种失败**不会** post `carp2.viewer.error` 给父页，避免整块 iframe 被替换掉。
- 浏览器不支持的编码会显示 Movi 的错误浮层，不会白屏；关闭后回文件页下载原文件。

### 已知边界

- 局域网 HTTP 访问不是安全上下文，WebCodecs 不可用，只剩 WASM 软解：1080p 一般可播，4K/HDR 不承诺；用 HTTPS 反代或 localhost 访问才可能走硬件解码。
- 首次打开视频要加载约 12 MB 的播放器脚本（本地无压缩），本地一般 0.2–1 秒，加载态由 `#loading` 与 Movi 自带进度环承担。

## 音频播放列表

- 打开音频时，插件取「当前文件所在目录」的音频文件生成播放列表，按文件名排序，最多 500 首；没有 `browse` 权限或列目录失败时，退化为只播当前文件。
- 列表里点任意一首即切换；底部控制条有上一首/下一首、播放暂停、停止、进度，以及一个播放模式按钮，点击在「顺序播放 → 列表循环 → 单曲循环 → 随机播放」之间轮换（记在 localStorage）。
- 一首播完按当前模式接下一首；键盘 Space 播放/暂停、← 上一首、→ 下一首。
- 换歌时按需向宿主申请预览会话取 `urls.raw`（`rawCache` 缓存，同一会话内不重复申请），不新增任何服务端接口。

## 音频浮窗（0.6.0）

- 音频 viewer 声明 `surface: "float"`，宿主不再跳转整页，而是在右上角弹出浮窗；插件运行在 `viewer.html?surface=float`，负责播放内核、播放列表和停止按钮，宿主负责窗口外壳、拖拽、层级和顶栏栏位。
- 浮窗里列表默认收起；点标题栏列表按钮展开（窗口同时变高），再点收起。宽屏横版 360×190（展开 324 高），窄屏竖版 312 宽，宿主按视口自动切换。
- 标题栏由宿主渲染：拖拽移动、列表开关、`×` 收进顶栏栏位继续播放（iframe 不销毁、当前路由不变）。
- 0.5.1 起，点击浮窗以外任何地方（页面、侧栏、搜索框等）也会自动收进栏位，播放不中断；点栏位图标恢复原窗口。
- 插件控制条里的方形按钮是**停止**（与播放键同尺寸、中性色）：停止播放、清空位置并关闭浮窗，同时移除栏位。
- 双击打开音频即自动播放；被浏览器自动播放策略拦下时保持暂停态，点播放键开始。
- 全局只保留一个音频浮窗：打开另一个音频会替换当前窗口并播放新文件。
- 音频与视频共用顶栏「媒体栏位」（`dockSlot: "media"`）：同一时刻只有一个浮窗出声，播放视频会自动暂停音频，反之亦然；被暂停的一方收进栏位，点栏位图标可切回。
- 浮窗模式下隐藏插件自己的标题栏、大封面和音量条，只保留列表、居中的上一首/播放/下一首/停止/模式按钮与居中的进度条，适配窄窗口。
- 播放模式只有一个按钮（不再并排随机/循环两个），图标随当前模式变化，标题与 `aria-label` 同步。
- 通过 `postMessage` 与宿主同步：`carp2.float.ready`、`carp2.float.state`（约 900ms 节流）、`carp2.float.error`、`carp2.float.stopped`；接收 `carp2.float.toggle-list`、`carp2.float.pause`、`carp2.float.stop`。

## 视频浮窗（0.6.0）

- 视频 viewer 也声明 `surface: "float"`：双击视频不再跳整页，而是弹出 760×472 的浮窗；Movi 官方控制条、设置菜单、字幕/音轨/画质、PiP、全屏、错误浮层全部原样保留在画面内，宿主只包一层窗口外壳。
- 窗口可拖标题栏移动；右下角把手可**等比缩放**（保持 16:9，宽 400–1100、高 260–660），宽度与位置按「账号 + 栏位 + 播放器类型」记在 localStorage，刷新后重开保持上次尺寸。
- 双击标题栏在 560×355 与 1100×660 之间切换；标题栏 meta 显示当前分辨率与播放进度。
- 与音频不同：点击页面其它地方**不会**收起视频窗口（避免看视频时被打断）；标题栏 `⤓` 手动收进栏位（iframe 不销毁，声音继续），`×` 是停止并关闭并移除栏位。
- 窄屏（<720px）竖版按 90vw 铺开、保持 16:9，不提供缩放把手，全屏交给 Movi。
- 浮窗模式下隐藏插件自己的标题栏，只保留 Movi 画面与控制条；通过同一套 `carp2.float.*` 消息与宿主同步状态。

## 权限与数据

- 权限：`ui:preview`、`ui:float`（浮窗播放），没有服务端、没有后台进程。
- 数据源：`GET /api/preview/sessions/:id` 返回的 `urls.raw`。
- 文件流：`/api/preview/sessions/:id/raw`，由宿主 `sendDownload` 支持 Range/206，Movi 依赖它做跳转。
- 前端不会写文件，也不会请求插件自己的 data 目录。

## 清单

两个 viewer 共用 `client/viewer.html`：

- `video`：`surface: "float"`，`float: { width: 760, height: 472, minWidth: 400, minHeight: 260, maxWidth: 1100, maxHeight: 660, aspectRatio: 16/9, resizable: true, autoCollapse: false, closeMode: "stop", dockSlot: "media" }`
- `audio`：`surface: "float"`，`float: { width: 360, height: 190, expandedHeight: 324, minWidth: 300, minHeight: 170, resizable: false, autoCollapse: true, closeMode: "collapse", listToggle: true, dockSlot: "media" }`

priority 为 90；M7.2 阶段低于核心 viewer 的 100，便于旧播放器对照。M7.3 删除核心 image/video/audio viewer 后自动成为默认。

`viewer.html` 里的 `viewer.css?v=0.6.0`、`viewer.js?v=0.6.0` 与 `viewer.js` 里的 `MOVI_SCRIPT`（`vendor/movi/element.global.js?v=`）是缓存版本参数：插件静态资源带 `immutable` 强缓存，改文件时必须同步改这些参数，否则浏览器一年内仍用旧脚本。

## 测试

```bash
pnpm exec vitest run packages/server/test/media-viewer.test.ts
```

手工验证：双击 MP4/MKV，确认右上角出现视频浮窗并自动播放、Movi 官方 UI 完整；拖右下角缩放保持 16:9，刷新重开尺寸不变；双击 MP3/FLAC，音频浮窗出现并自动播放，视频自动暂停并收进栏位；点栏位切回视频，音频收进栏位；`×` 停止视频后栏位保留音频；关闭后会话被删除。

## 音频音量（0.6.3）

浮窗与整页的播放条都在时间轴右侧带音量控制：喇叭按钮点击静音/恢复，滑块调音量（0–1）。整页与浮窗共用同一个 audio 元素，切歌、收进栏位都不会重置音量。

## Movi 界面汉化（0.6.1）

Movi 0.4.x 没有 i18n 配置，界面文案硬编码在打包产物里。`client/movi-zh.js` 在运行时对 `movi-player` 的 shadow DOM 做一次遍历，并在 `MutationObserver` 的帮助下翻译后续插入的菜单与提示：

- 只替换词表内的整串文案（如 `Playback Speed` → `播放速度`），文件名、音轨名、字幕内容不受影响。
- **不改 `title`/`aria-label`/`placeholder`**：Movi 内部 CSS 用 `[aria-label="..."]` 选择器定位按钮，改属性会导致图标丢失。因此无障碍标签仍是英文，可见界面为中文。
- 词表在 `client/movi-zh.js` 顶部的 `TEXT` 对象里，补词直接加键值即可；换 Movi 版本时重新核对一遍词表。

## 播放引擎与 4K（0.6.2）

Movi 默认的引擎链路是「WASM 解封装 + WebCodecs 解码 → Shaka/dash.js/hls.js → 浏览器 `<video>`」，原来写死 `engine="wasm"` 会强制软件解码。0.6.2 移除该属性：

- localhost/HTTPS（安全上下文）下 H.264/VP9/AV1 走 WebCodecs，可硬件解码，4K H.264 测试接近实时；HTTP 局域网仍为 WASM 软件解码。
- MKV 仍由 WASM 解封装，H.264 实测可播。
- HEVC/H.265 与 HDR 在浏览器端没有可用解码器，播放会显示错误提示，需下载或用系统播放器。
