# Movi Player 0.4.1（内嵌 WASM 的 full 构建）

本目录只放运行时需要的两个文件：

- `element.global.js`：`movi-player@0.4.1` 的 `dist/element.global.js`（full 构建，FFmpeg WASM 以字符串形式内嵌，12,347,071 B，sha256 `fe01849c9076c0b5462fbc769b4bb300a9a9f6796945cbb3e6165ef014ab6f7c`）
- `LICENSE`：movi-player 的 Apache-2.0 许可证

没有 `.map`、`.d.ts`，也没有 `dist/ffmpeg/lib/*.a` 等构建产物；全部 476 个文件的完整包约 155 MB，运行不需要。

## 为什么选 full 构建

- 单文件、无外部 wasm 请求：不依赖 `wasmurl`，离线可用。
- slim 构建（`element.slim.global.js` + `movi.wasm`）在 wasm 取不到时会**自动回退原生 `<video>`**；full 构建没有这条静默回退路径，符合“失败就显示错误态，不偷偷回退原生”的要求。
- 播放器用 `engine="wasm"` 固定走 WASM 管线；不要再加 `fallback="native"`。

## 升级步骤（只在验证新版本后做）

1. 从 npm 取新版本 tgz，解压出 `package/dist/element.global.js` 与 `package/LICENSE`。
2. 覆盖本目录两个文件，记下新文件大小与 sha256。
3. 更新 `client/viewer.html` 里的 `vendor/movi/element.global.js?v=` 参数（与插件版本号一起改）。
4. 记更新 `THIRD-PARTY-NOTICES.md` 的版本与许可证说明。

## 许可证

movi-player 0.4.1 为 Apache-2.0；其 bundle 内含 hls.js 1.6.16、dash.js 5.2、shaka-player 4.11（均为 Apache-2.0），完整说明见仓库根目录 `THIRD-PARTY-NOTICES.md`。
