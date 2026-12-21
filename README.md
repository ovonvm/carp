# carp2

一个安静、私人、可以慢慢用的文件空间。

照片、合同、写到一半的信，都在自己的机器上。上传、预览、分享、回收，四件事做好就够了；目录由你决定。

5.0 是一次从 0 开始的重写：Node + TypeScript、Vue 3、SQLite。旧版 2.x 是 Go 单文件项目，保留在 [`legacy-2.x`](https://github.com/ovonvm/carp/tree/legacy-2.x) 分支并独立发布（最新 v2.4.0）。仓库默认分支 `main` 是 6.x 主线，本 README 与文档站默认介绍 6.x。

## 两个版本

| 版本 | 分支 | 技术栈 | 说明 |
| --- | --- | --- | --- |
| Carp 6.x | `main`（默认分支） | Node + TypeScript、Vue 3、SQLite | 当前主线，本 README 与文档站默认介绍此版本。 |
| Carp 2.x | [`legacy-2.x`](https://github.com/ovonvm/carp/tree/legacy-2.x) | Go 单文件、SQLite、原文件直存 | 独立发布，最新 [v2.4.0](https://github.com/ovonvm/carp/releases/tag/v2.4.0)；使用说明见该分支的 [README](https://github.com/ovonvm/carp/tree/legacy-2.x#readme) 与 [更新记录](https://github.com/ovonvm/carp/blob/legacy-2.x/CHANGELOG.md)。 |

两条代码线的安装包、配置、数据结构和升级方式不通用。下载或升级前，请先确认自己使用的是 6.x 还是 2.x，并阅读对应分支的说明。

## 下载

从 [Releases](https://github.com/ovonvm/carp/releases) 下载：

- Windows x64：`carp2-6.1.4-win-x64-full.zip` / `core.zip`
- Linux x64：`carp2-6.1.4-linux-x64-full.tar.gz` / `core.tar.gz`
- Linux ARM64：`carp2-6.1.4-linux-arm64-full.tar.gz` / `core.tar.gz`
- 插件：`carp2-plugins-6.1.4.zip`

`full` 已带内置插件；`core` 不带，可用插件包补上。

## 快速开始

### Windows 便携版

解压，双击 `start.bat`，打开 `http://127.0.0.1:9012`。

数据、配置、上传的文件都在解压目录里。换机器时复制整个目录即可。

### Linux

```bash
tar -xzf carp2-6.1.4-linux-x64-full.tar.gz
cd carp2-6.1.4-linux-x64-full
sudo ./install.sh
```

安装器会把程序装到 `/opt/carp2`，数据放到 `/var/lib/carp2`，生成 systemd unit，并打印一次初始化令牌。

安装后可直接用 `carp2` 管理服务：

```bash
carp2                 # 交互菜单
carp2 status
carp2 restart
carp2 port 9020
carp2 logs
```

首次打开 `/setup` 创建管理员。没有默认账号，也没有默认密码。

## 文档

完整安装、升级、安全和旧版说明：

- [文档站](https://ovonvm.github.io/carp/)
- [五分钟上手](https://ovonvm.github.io/carp/guide/quickstart)
- [Linux 安装](https://ovonvm.github.io/carp/guide/install-linux)
- [Windows 便携版](https://ovonvm.github.io/carp/guide/install-windows)
- [账号与安全](https://ovonvm.github.io/carp/guide/security)

## 开发

需要 Node 24 与 pnpm 10。

```bash
pnpm install
pnpm build        # shared → server → web
pnpm start        # http://127.0.0.1:9012
pnpm test
pnpm lint
```

开发模式：

```bash
pnpm dev
```

数据目录默认是仓库内 `.carp2-dev/`，可以用 `CARP2_HOME` 或 `CARP2_DATA_HOME` 覆盖。

发布包：

```bash
node scripts/build-release.mjs --platform win --arch x64 --variant both
node scripts/build-release.mjs --platform linux --arch x64 --variant both
node scripts/build-release.mjs --platform linux --arch arm64 --node-bin /usr/bin/node --variant both
```

## 目录

```text
packages/shared/   前后端与插件共用契约
packages/server/   Node HTTP 服务、SQLite、路由、静态资源
packages/web/      Vue 3 + Vite 前端
plugins/           插件；单独打包
site/              VitePress 文档站
scripts/           开发、构建、发布脚本
```

## 许可

见 [LICENSE](LICENSE)。
