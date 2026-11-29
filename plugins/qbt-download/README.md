# qbt-download（P2P下载）

把磁力链接或 `.torrent` URL 提交到本机 qBittorrent WebUI，并在 carp2 内查看、暂停/恢复、删除任务；支持多选后批量暂停、恢复与删除。

## 安装

把本目录放进 `plugins/qbt-download`，或使用打包后的 zip。插件默认禁用，启用后左侧栏出现「P2P下载」。

## 配置

首次使用由管理员在「连接设置」中填写 WebUI 地址、用户名、密码；下载根目录可选，留空时使用主站 `storage.root`。默认任务完成后停止做种并删除任务（保留文件）。

插件数据保存在 `CARP2_HOME/data/plugins/qbt-download/`：`config.json` 保存 qB 连接配置，`owned.json` 保存 carp2 创建的任务归属。

## 行为

- 新任务提交后自动开始（`stopped:false` / 4.x `paused:false`）。
- 任务操作显示「暂停」「恢复下载」；已暂停/已停止的任务显示「恢复下载」。
- 删除已完成任务保留文件；删除未完成任务同时删除已下载的部分数据，确认框会提示。
- 任务表与移动端卡片都支持复选框、全选和批量操作条。

## 兼容性

- qBittorrent 5.x：`stopped/start/stop`
- qBittorrent 4.x：`paused/resume/pause`
- 自签名 HTTPS 可在设置中允许
- 无额外 npm 依赖

## 权限

- `http:route`：插件内的 `/p/qbt-download/*` 路由
- `fs:read` / `fs:write`：下载目录与插件配置（声明式权限）

写请求校验同源、`X-Carp2-Plugin` 与 CSRF token。
