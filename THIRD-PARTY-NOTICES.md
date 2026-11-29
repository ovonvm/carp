# 第三方组件与许可

carp2 发布包内含下列第三方软件。各组件版权归其作者所有，使用与分发遵循各自许可证。

## 运行时二进制

| 组件 | 版本 | 许可 | 来源 |
|---|---|---|---|
| Node.js | 24.22.3 | MIT | https://nodejs.org/ |

## 服务端依赖

| 组件 | 许可 |
|---|---|
| zod | MIT |
| @node-rs/argon2 | MIT |

## 前端依赖（打包进静态资源）

| 组件 | 许可 |
|---|---|
| Vue 3 | MIT |
| vue-router | MIT |
| Pinia | MIT |
| vue-i18n | MIT |

## 插件内置库（随插件前端分发）

`plugins/media-viewer/client/vendor/movi/` 内含 movi-player 0.4.1 的官方构建产物，其 bundle 内嵌了下列库的代码：

| 组件 | 许可 | 来源 |
|---|---|---|
| movi-player 0.4.1 | Apache-2.0 | https://moviplayer.com |
| hls.js | Apache-2.0 | https://github.com/video-dev/hls.js |
| dash.js | BSD-3-Clause | https://github.com/Dash-Industry-Forum/dash.js |
| shaka-player | Apache-2.0 | https://github.com/shaka-project/shaka-player |

movi-player 的许可证原文随插件保存于 `plugins/media-viewer/client/vendor/movi/LICENSE`。

## 说明

- 本文件随发布包分发；开发仓库中的其他文档、构建脚本与测试不属于运行时组件。
- 如果你修改并重新分发 carp2，请保留本文件与各组件许可证文本。

## 前端图标（随 Web 构建分发）

| 项目 | 版本 | 许可证 | 用途 |
| --- | --- | --- | --- |
| Phosphor Icons | core 2.1.1 | MIT | 顶栏媒体栏位与浮窗标题栏图标（`music-notes-simple-fill`、`video-camera-fill`，见 `packages/web/src/assets/icons/`） |

图标文件改写为 `fill="currentColor"` 并保留原始 `viewBox`，来源 <https://phosphoricons.com>。

## 前端库（随 Web 构建分发）

| 项目 | 版本 | 许可证 | 用途 |
| --- | --- | --- | --- |
| qrcode-generator | 2.0.4 | MIT | 分享结果弹窗在浏览器本地生成二维码，不联网（`packages/web/src/lib/qrcode.mjs`，附 `qrcode.LICENSE`） |

源码 <https://github.com/kazuhikoarase/qrcode-generator>；本项目只使用其 ESM 构建并保留版权头。
