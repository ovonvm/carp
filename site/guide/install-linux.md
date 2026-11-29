# Linux 安装

适用于带 systemd 的 Linux x64 / ARM64。安装器不联网、不自动装依赖，包内自带 Node。

## 前置

- root 权限（`sudo`）
- systemd
- `tar`、`useradd`、`systemctl`

## 安装

```bash
tar -xzf carp2-6.1.4-linux-x64-full.tar.gz
cd carp2-6.1.4-linux-x64-full
sudo ./install.sh
```

默认行为：

| 项目 | 路径 / 值 |
| --- | --- |
| 程序目录 | `/opt/carp2`（root 只读） |
| 数据目录 | `/var/lib/carp2` |
| 配置 | `/var/lib/carp2/config.json`（0600） |
| 环境变量 | `/etc/carp2/carp2.env`（0640） |
| 安装清单 | `/etc/carp2/install.env`（0600） |
| 安装器副本 | `/usr/local/lib/carp2/install.sh` |
| systemd unit | `/etc/systemd/system/carp2.service` |
| 监听 | `127.0.0.1:9012` |

安装结束时，如果生成了初始化令牌，会打印一次：

```text
CARP2_SETUP_TOKEN=...
```

打开 `http://服务器:9012/setup` 填入即可。初始化完成后可从 `carp2.env` 删除这一行。

## setup token 与本机限制

- 首次初始化必须能证明你是部署者。
- 没有设置 `CARP2_SETUP_TOKEN` 时，只允许 loopback 访问 `/setup`。
- 通过反向代理访问时，必须设置 token；安装器默认用 `--setup-token auto` 生成。
- 走服务器内网 IP 也不算 loopback，需要 token 或 SSH 隧道。

SSH 隧道示例（在你自己电脑上执行）：

```bash
ssh -N -L 9012:127.0.0.1:9012 用户名@服务器
```

然后在本机打开 `http://127.0.0.1:9012/setup`。

## 管理服务

安装器会写入 `carp2` 控制命令，安装后直接运行：

```bash
carp2                 # 交互菜单
carp2 status
carp2 start
carp2 stop
carp2 restart
carp2 logs
carp2 port 9020       # 改端口并重启，失败自动回滚
carp2 upgrade         # 扫描当前目录的 carp2-*-linux-*.tar.gz
carp2 upgrade /绝对路径/carp2-*.tar.gz
carp2 uninstall       # 完全卸载（默认删除数据）
carp2 uninstall --keep-data
```

服务本身由 systemd 守护：`systemctl status carp2`；异常退出会按 `Restart=on-failure` 自动拉起。修改端口后，Caddy/Nginx 里的反代端口也要同步改。

## 反向代理

安装器只生成配置片段，不自动安装 Caddy/Nginx，也不改你现有的站点。

```bash
sudo ./install.sh --proxy caddy --domain files.example.com
# 生成 /etc/carp2/Caddyfile.carp2

sudo ./install.sh --proxy nginx --domain files.example.com
# 生成 /etc/carp2/nginx-carp2.conf
```

自己把片段接入现有 Caddy/Nginx 并配好 HTTPS。应用默认只监听 `127.0.0.1`，不要把 9012 直接暴露到公网。

## 升级

推荐直接用 `carp2 upgrade`：

```bash
cd /root
carp2 upgrade
# 当前目录有多个包时会列出编号；也可以：
carp2 upgrade /root/carp2-6.1.4-linux-x64-full.tar.gz
```

`carp2 upgrade` 会：

- 校验 tar 包路径安全、包结构、架构与版本；
- 拒绝同版本/降级（包内安装器加 `--force` 可强制）；
- 停止服务；
- 备份旧程序、`config.json`、SQLite 数据库（含 `-wal`/`-shm`）、`carp2` 命令和安装器；
- 替换程序并启动，健康检查失败自动回滚。

也可以手工解压新包后执行 `sudo ./install.sh --upgrade`。

升级保留：

- `/var/lib/carp2/config.json`
- `/var/lib/carp2/data/`
- `/var/lib/carp2/file/`
- `/var/lib/carp2/plugins/`
- `/etc/carp2/carp2.env`

升级备份在 `/var/backups/carp2/upgrade-<时间>/`，只保留最近 3 份。

## 卸载

默认**完全卸载**：

```bash
sudo carp2 uninstall
# 或
sudo ./install.sh --uninstall
```

会删除：systemd unit（含 `.d` drop-ins）、`carp2` 命令、安装器副本、程序目录、数据目录、`/etc/carp2` 配置、备份目录，以及安装器创建的服务用户/组。需要输入 `UNINSTALL` 确认；非交互环境用 `--yes`。

保留数据：

```bash
sudo carp2 uninstall --keep-data
```

这会保留 `/var/lib/carp2`（以及服务用户，避免数据目录失去属主），但删除程序、unit、命令、配置和安装器。

不会自动修改外部 Nginx/Caddy 站点或防火墙规则；只清理安装器生成的文件。删除前建议先备份 `/var/lib/carp2`。

## 排查

```bash
systemctl status carp2
journalctl -u carp2 -n 100 --no-pager
```

健康检查：

```bash
curl http://127.0.0.1:9012/api/meta
```

## 目录权限

- `/opt/carp2`：`root:root 0755`，程序只读
- `/var/lib/carp2`：`carp2:carp2 0750`
- `config.json`：`0600`
- `carp2.env`：`root:carp2 0640`

这样升级只动程序，不动数据；备份也只备份 `/var/lib/carp2` 即可。
