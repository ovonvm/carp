# Carp 2.4

自托管网盘：Go 核心以单个可执行文件提供网页界面、文件管理、在线播放、分享、离线下载与多账号管理（Windows 桌面面板另含启动器与面板两个文件）。数据保存在本地磁盘（SQLite + 原文件直存），前面挂一个反向代理即可对外提供服务。

> **分支与版本**：本分支 `legacy-2.x` 是 **Carp 2.x**（Go 单文件）代码线，当前版本 **v2.4.2**。仓库默认分支 [`main`](https://github.com/ovonvm/carp/tree/main) 是 **Carp 6.x**（Node + TypeScript）主线，两者是独立的产品线，安装包、数据结构、配置和升级方式互不通用。请按已部署的版本选择对应的分支、README 与 Release。

由 dsh（蓝色大肥鱼）制作，仓库作者参与设计规划开发。

- **核心单文件部署**：Go 编译的单个二进制，前端资源已内嵌，无外部依赖。
- **数据自己掌握**：SQLite WAL + 本地目录直存，新上传的文件按原目录结构存放、宿主机可直接访问；支持多本地存储根（管理员可配）。
- **手动同步**：在「我的文件」根目录点击标题旁的同步按钮，30 秒内再次点击确认后，只同步当前用户的「我的文件」及本人头像、站点 Logo；元数据未变的文件不重新读取计算哈希。管理员可在「系统设置」按账号开启并维护可用名单，默认关闭；全局单任务并有冷却。
- **首屏品牌预热**：服务端把管理员设置的站名、Logo、登录页文案、页脚与头像 GIF 配置随 HTML 一起提供，前端第一次渲染就使用正确品牌，不先闪默认名称。
- **多账号**：支持注册（可关）、三标识登录（用户名/邮箱/手机号）、账号注销（3 天宽限）。
- **文件管理**：目录、上传/断点续传、重名冲突处理、复制、移动、重命名、回收站（7 天）、搜索、批量操作。
- **分享**：密码、有效期、次数上限、合并分享，公开页无需登录。
- **在线播放**：全站浮层播放器；音频（频谱、歌词、倍速、记忆续播）、视频（字幕、全屏、播放列表），浏览器原生解码。
- **离线下载**：HTTP/HTTPS 直链 + qBittorrent 磁力/种子（需自备 qB，部署方通过环境变量配置）。
- **组共享空间**：管理员/被委派用户创建组、分配成员权限，组内文件在成员间共享。
- **管理后台**：用户、组、审计日志、系统设置、存储策略；支持 GIF 头像上传开关与大小上限、手动同步开关与可用用户名单；数据可通过脚本备份/恢复。

## 快速开始

### Windows

1. 解压便携包（或安装包）后双击 `Carp.exe`，不需要管理员权限。
2. 首次启动会创建管理员 `admin`，面板弹窗显示初始密码（只显示一次），记下后关闭弹窗。
3. 点面板上的「打开网盘」，或浏览器打开 <http://127.0.0.1:50011> 登录，进入「设置」修改密码。

> Windows 包内含两个文件：`Carp.exe`（启动器）与 `Carp.Gui.exe`（自包含 .NET 8 WPF 面板，不需要安装 .NET 运行时，也不需要管理员权限）。请双击 `Carp.exe`：启动器先把临时目录、.NET 解包目录与配置目录指向程序目录，再拉起面板。
> 程序目录内固定为：`date/`（数据：`db/`、`storage/`、`bootstrap/`）、`conf/`（配置 `gui.json`、日志 `logs/`、备份 `backups/`、运行状态 `run/`、临时文件 `tmp/`、.NET 解包缓存 `dotnet/`）、`core/`（释放的 `carp-core.exe`）。整个文件夹拷走即可迁移，程序不会向 `%APPDATA%`、`%LOCALAPPDATA%`、`%TEMP%` 等目录写文件；程序目录必须可写，否则面板会提示换到可写目录。
> 关闭窗口**不会**停服务：面板会收进托盘（右下角通知区域，新图标通常在溢出箭头里），服务继续在后台运行。左键托盘图标唤回面板，右键菜单是「打开面板 / 打开网盘 / 启动·停止服务 / 退出」，只有「退出」才会停服务并结束进程。
> 勾选「开机自启」后，登录 Windows 时面板静默进托盘并自动启动服务。
> **数据目录已改为 `date/`（此前是 `data/`），旧目录不会自动迁移**：需要沿用旧数据时，首次启动前把旧 `data/` 里的 `db/`、`storage/`、`bootstrap/` 原样拷贝到 `<程序目录>\date\` 再启动；旧目录原样保留。

### Linux

```bash
# 解包（包内含 carp / install.sh / systemd unit / 配置模板 / 运维脚本）
tar xzf carp-<ver>-linux-amd64.tar.gz
cd carp-<ver>-linux-amd64

# 自动安装为 systemd 服务（推荐，需 root）
sudo ./install.sh

# 或者便携直跑（无需 root，数据与配置默认在可执行文件旁的 date/、conf/）
./carp serve
```

安装完成后会打印「Carp 安装完成」信息框：服务地址、局域网 IP、管理员账号、初始密码（只显示一次）、数据目录、配置文件、密码文件和本次服务状态；`--no-credentials` 时不显示密码本身。默认只监听 `127.0.0.1:50011`，外部访问请参考手册配置 Nginx/Caddy 反向代理。

## 数据与配置

- Linux 服务安装：程序在 `/opt/carp/`，数据在 `/opt/carp/date/`，配置与运行文件在 `/opt/carp/conf/`（`carp.env`、`carp.service`、`logs/`、`run/`、`tmp/`）。Linux 便携或命令行运行：数据与配置默认在 `<可执行文件目录>/date/`、`<可执行文件目录>/conf/`（可用 `-data`、`-conf` 指定）。systemd 注册所需的 `/etc/systemd/system/carp.service` 只是指向 `/opt/carp/conf/carp.service` 的软链接，实际 unit 文件在安装目录内。
- v2.4.0 起，新上传、复制、离线下载与磁盘手动同步导入的文件按 `files/users/<用户ID>/...`、`files/groups/<组ID>/...` 直接保存在存储策略根目录中，回收站内容位于 `.carp/trash/`。旧版的哈希对象不会自动迁移，仍保留在对象目录中；需要直存时请重新上传。两条存储方式并存，手动同步只管理直存文件。
- Windows 桌面面板（便携布局）：`Carp.exe` 与 `Carp.Gui.exe` 同目录下为 `date/`（核心数据：`db/`、`storage/`、`bootstrap/`）、`conf/`（`gui.json`、日志 `logs/gui-YYYYMMDD.log`、备份 `backups/`、运行状态 `run/`、临时目录 `tmp/`、.NET 解包缓存 `dotnet/`）、`core/`（释放的 `carp-core.exe`）。不再写 `%ProgramData%`、`%APPDATA%`、`%LOCALAPPDATA%` 或 `%TEMP%`；exe 目录不可写（例如解压到 `Program Files`）时面板提示换到可写目录，不再整棵树回退。
- 面板配置在 `conf/gui.json`（端口、profile、日志级别、开机自启、最近备份位置）；面板日志在 `conf/logs/gui-YYYYMMDD.log`，按天轮转、保留 7 天。
- 面板「立即备份」选择目标目录后打包数据；运行中备份会先做 SQLite 快照。为避免泄漏凭据，`secret.key`、`bootstrap/`、`tmp/` 不打进备份包，恢复后需在面板「重置 root 密码」重新设置管理员密码。
- 初始管理员密码保存在 `<程序目录>/date/bootstrap/initial-admin.txt`；修改密码后该文件自动删除。
- 主要配置项（flag 或环境变量，`CARP_` 前缀）：`-addr`/`CARP_ADDR`、`-data`/`CARP_DATA_DIR`、`-conf`/`CARP_CONF_DIR`、`-profile`/`CARP_PROFILE`、`-cookie-secure`/`CARP_COOKIE_SECURE`、`CARP_ALLOW_ORIGINS`、`-trusted-proxy`/`CARP_TRUSTED_PROXIES`；离线下载需要 `CARP_QB_URL`、`CARP_QB_USERNAME`、`CARP_QB_PASSWORD`。日志目录由 `CARP_LOG_DIR` 指定（默认 `<conf>/logs`），临时文件写入 `<conf>/tmp`。
- Linux 安装后可运行 `carp` 打开运维菜单（状态行显示访问地址；启停会显示进度与结果；另有 doctor、日志、备份、升级、重置管理员密码、卸载）。

## 构建

仓库不提交二进制，发布产物由 GitHub Actions 在打 `v*` tag 时构建（`.github/workflows/release.yml`）。本地构建：

```bash
./scripts/build.sh        # 前端 + Go 核 + Linux 包
./scripts/build-gui.sh    # Windows 桌面面板（需要 .NET 8 SDK）
```

工具链：Go 1.26+、Node 24 + pnpm 11（前端）、.NET 8 SDK（仅 Windows 面板）。

## 文档与版本

[文档站](https://ovonvm.github.io/carp/) 主要对应仓库默认的 **6.x 主线**。本分支是 **2.x（Go 单文件）**，使用说明以本 README 和 [2.x 发布说明](https://github.com/ovonvm/carp/releases) 为准；不要混用两个版本的安装包或升级步骤。

## 目录结构

```
cmd/            carp 主程序与启动器
internal/       服务端（HTTP、领域模型、SQL、存储、任务）
web/            Vue 3 前端（构建产物内嵌进二进制）
gui/            Windows 桌面面板（.NET 8 WPF）
migrations/     SQLite 迁移（内嵌）
scripts/        构建、安装、备份、反向代理示例
```

## 发布

- 当前版本：`v2.4.2`（2026-12-22）
- Release：<https://github.com/ovonvm/carp/releases>
