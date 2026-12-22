# carp2

该项目代码由蓝色大肥鱼(dsh)编写。主要功能为实现本地化类网盘程序附带离线下载功能，支持p2p磁力链接，与"文件管理器"一样管理你的文件，或者用于备份数据，与他人分享等。

目前为2个分支，主分支6.x版本由5.x版本升级而来，功能几乎全面，但仍有一些小问题，如果你想修复或者做改动可以自己下载源码回去，包里已经有编译脚本。
2.x分支为旧版，以单go文件形式编写的对机器性能尽可能要求低的程序。已经测试可以在极限128MB内存的arm架构32位路由器上运行，当然如果遇到一些问题，需要你手动排查解决。保留在 [`legacy-2.x`](https://github.com/ovonvm/carp/tree/legacy-2.x) 分支并独立发布（最新 v2.4.1）。仓库默认分支 `main` 是 6.x 主线，本 README 与文档站默认介绍 6.x。

如果你想在项目主体上再做开发，请使用6.x版本，6.x版本的主体相对干净简洁，任何新增功能均以"插件"的形式挂载与主体上，目前已经有一套协议和规范可以拿来沿用，你也可以自己拓展主体能力，添加更多契约。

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
