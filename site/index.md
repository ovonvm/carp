---
layout: home
hero:
  name: carp2
  text: 把重要的东西，放在自己手边。
  tagline: 一个安静、私人、可以慢慢用的文件空间。照片、合同、写到一半的信，都在这里。
  actions:
    - theme: brand
      text: 五分钟上手
      link: /guide/quickstart
    - theme: alt
      text: Linux 安装
      link: /guide/install-linux
features:
  - title: 先有空间，再有分类
    details: 上传、预览、分享、回收，四件事做好就够了。目录由你决定，不替你推荐，也不催你整理。
  - title: 数据留在自己的机器上
    details: Linux 把程序放在只读目录，数据单独存放；Windows 便携版解压即用，所有文件都在自己的文件夹里。
  - title: 可以慢慢长
    details: 预告、下载、P2P、图标包都通过插件接入。今天不用，不等于以后不需要。
  - title: 安静的安全感
    details: 首次安装自己设管理员；TOTP 两步验证、登录设备管理、失败锁定与安全审计都在。
---

## 5.0 是一次重写

这一版不是 2.x 的补丁，而是把文件管理重新做了一遍：Node + TypeScript、Vue 3、SQLite，前后端同仓。

旧版 2.x 仍然保留在 [legacy-2.x 分支](https://github.com/ovonvm/carp/tree/legacy-2.x)。数据可以迁移，但旧插件、旧配置和旧的 Linux 目录布局不保证自动兼容。升级前请先备份。

## 下载

从 [GitHub Releases](https://github.com/ovonvm/carp/releases) 下载：

| 平台 | 完整包 | 核心包 |
| --- | --- | --- |
| Windows x64 | `carp2-6.1.4-win-x64-full.zip` | `carp2-6.1.4-win-x64-core.zip` |
| Linux x64 | `carp2-6.1.4-linux-x64-full.tar.gz` | `carp2-6.1.4-linux-x64-core.tar.gz` |
| Linux ARM64 | `carp2-6.1.4-linux-arm64-full.tar.gz` | `carp2-6.1.4-linux-arm64-core.tar.gz` |

完整包已带内置插件；核心包不带，可另下 `carp2-plugins-6.1.4.zip` 补上。

## 它适合谁

适合愿意自己留一块地方的人：不追求把每个字节同步到全世界，只想在想看的时候，东西还在。
