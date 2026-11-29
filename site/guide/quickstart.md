# 五分钟上手

## 1. 选一个包

- **Windows**：下载 `carp2-6.1.4-win-x64-full.zip`，解压到任意目录。
- **Linux x64**：下载 `carp2-6.1.4-linux-x64-full.tar.gz`，用安装器安装。
- **Linux ARM64**：下载 `carp2-6.1.4-linux-arm64-full.tar.gz`，用安装器安装。

`core` 包不带插件；需要时再下载 `carp2-plugins-6.1.4.zip`。

## 2. 启动

### Windows 便携版

双击 `start.bat`。浏览器会打开 `http://127.0.0.1:9012`。

数据、配置和上传的文件都在解压目录里。换一台机器时，把整个目录复制走即可。

### Linux

```bash
tar -xzf carp2-6.1.4-linux-x64-full.tar.gz
cd carp2-6.1.4-linux-x64-full
sudo ./install.sh --proxy none
```

安装器会：

- 创建 `carp2` 服务用户
- 把程序装到 `/opt/carp2`（只读）
- 把数据放到 `/var/lib/carp2`
- 生成并启动 `carp2.service`
- 打印一次 **初始化令牌**

详见 [Linux 安装](/guide/install-linux)。

## 3. 初始化管理员

首次打开会进入 `/setup`：

- 如果安装器打印了 `CARP2_SETUP_TOKEN`，在页面填入它；
- 如果从服务器本机或 SSH 隧道访问，可以不填令牌；
- 自己设置管理员用户名和密码。

密码至少 8 位，需要同时包含字母和数字。

完成后 `/setup` 会关闭，不会因为用户被清空而重新打开。

## 4. 开始放东西

登录后进入「我的文件」，可以：

- 拖拽上传，大文件自动分片；
- 预览图片、音频、视频、PDF、Office 文档；
- 新建文件夹、收藏、回收站；
- 在「分享」里创建带提取码和有效期的链接；
- 在「设置」里换皮肤、开两步验证、管理登录设备。

## 5. 下一步

- [账号与安全](/guide/security)
- [Linux 安装与升级](/guide/install-linux)
- [更新日志](/guide/changelog)
