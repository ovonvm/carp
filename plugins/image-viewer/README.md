# 图片查看器（image-viewer）

最小化的纯客户端图片 viewer：只把原图放进 `<img>` 显示，不做缩放、旋转、EXIF 方向修正或编辑。

本插件从 `media-viewer` 拆出（M7.5，版本 4.1.0），让图片与音视频各自独立演进；`media-viewer` 不再声明图片 viewer。

## 支持范围

- 图片：jpg / jpeg / png / gif / webp / bmp / svg / avif / ico

SVG 通过 `<img>` 加载，不执行脚本。

## 权限与数据

- 权限：仅 `ui:preview`，没有服务端、没有后台进程。
- 数据源：`GET /api/preview/sessions/:id` 返回的 `urls.raw`。
- 前端不会写文件，也不会请求插件自己的 data 目录。

## 清单

只有一个 `image` viewer，`client/viewer.html`，priority 90。

`viewer.html` 里的 `viewer.css?v=` / `viewer.js?v=` 是缓存版本参数：插件静态资源带 `immutable` 强缓存，改文件时必须同步改这个参数，否则浏览器一年内仍用旧脚本。

## 测试

```bash
pnpm exec vitest run packages/server/test/image-viewer.test.ts
```

手工验证：在文件页双击一个 PNG / WebP / SVG，确认进入插件页、图片完整显示、关闭后会话被删除。
