#!/usr/bin/env bash
#
# carp2 Linux installer
#
#   sudo ./install.sh                 安装并启动
#   sudo ./install.sh --upgrade       用当前包升级（保留数据）
#   sudo ./install.sh --uninstall     完全卸载（默认删除数据）
#   sudo ./install.sh --uninstall --keep-data
#   sudo ./install.sh --dry-run
#
# 安装后可用 carp2 管理服务，包括升级与卸载。
#
set -euo pipefail

PKG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="/etc/carp2"
STATE_FILE="$STATE_DIR/install.env"
ENV_FILE="$STATE_DIR/carp2.env"
LIB_DIR="/usr/local/lib/carp2"
INSTALLER_DST="$LIB_DIR/install.sh"
BIN_DST="/usr/local/bin/carp2"

# 默认值。安装清单存在时由 /etc/carp2/install.env 覆盖。
APP_DIR="/opt/carp2"
DATA_DIR="/var/lib/carp2"
SERVICE_NAME="carp2"
RUN_USER="carp2"
BACKUP_DIR="/var/backups/carp2"
PORT="9012"
PROXY="none"
DOMAIN="carp.example.com"
CREATED_USER=0
INSTALL_VERSION=""
SETUP_TOKEN_MODE="auto"
SETUP_TOKEN_VALUE=""
DO_UPGRADE=0
DO_UNINSTALL=0
DO_PURGE=0
DO_START=1
DRY_RUN=0
ASSUME_YES=0
KEEP_DATA=0
FORCE=0
NEW_ENV=0
WAS_ACTIVE=0
UPGRADE_ACTIVE=0
UPGRADE_BACKUP=""

INSTALL_APP_DIR=""
INSTALL_DATA_DIR=""
INSTALL_USER=""
INSTALL_SERVICE=""
INSTALL_PORT=""
INSTALL_PROXY=""
INSTALL_DOMAIN=""
INSTALL_CREATED_USER=""
INSTALL_VERSION=""
INSTALL_INSTALLER=""
if [ -r "$STATE_FILE" ]; then
  # shellcheck disable=SC1090
  . "$STATE_FILE"
  APP_DIR="${INSTALL_APP_DIR:-$APP_DIR}"
  DATA_DIR="${INSTALL_DATA_DIR:-$DATA_DIR}"
  RUN_USER="${INSTALL_USER:-$RUN_USER}"
  SERVICE_NAME="${INSTALL_SERVICE:-$SERVICE_NAME}"
  PORT="${INSTALL_PORT:-$PORT}"
  PROXY="${INSTALL_PROXY:-$PROXY}"
  DOMAIN="${INSTALL_DOMAIN:-$DOMAIN}"
  CREATED_USER="${INSTALL_CREATED_USER:-$CREATED_USER}"
  INSTALL_VERSION="${INSTALL_VERSION:-$INSTALL_VERSION}"
fi

log()  { printf '[carp2] %s\n' "$*"; }
warn() { printf '[carp2] 警告：%s\n' "$*" >&2; }
die()  { printf '[carp2] 错误：%s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
carp2 Linux installer

程序只读安装到 /opt/carp2，可变数据独立放到 /var/lib/carp2。
安装后可用 carp2 管理服务，包括 upgrade / uninstall。

选项：
  --app-dir DIR        程序目录，默认 /opt/carp2
  --data-dir DIR       数据目录，默认 /var/lib/carp2
  --user NAME          服务用户，默认 carp2
  --port PORT          监听端口，默认 9012
  --setup-token auto|none|VALUE
                       首次初始化令牌，默认 auto（随机生成并打印一次）
  --proxy none|caddy|nginx
                       生成反代配置片段，默认 none
  --domain DOMAIN      反代域名，默认 carp.example.com
  --upgrade            升级当前安装，保留数据/配置/插件
  --uninstall          完全卸载（服务、程序、数据、配置、备份、用户）
  --keep-data          与 --uninstall 同用，保留数据目录
  --purge              兼容旧参数，等同默认卸载
  --yes                跳过卸载确认（谨慎）
  --force              允许同版本/降级升级（默认只允许升级）
  --no-start           安装/升级后不启动服务
  --dry-run            只打印计划，不写文件
  -h, --help           显示帮助
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --app-dir) APP_DIR="${2:?}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?}"; shift 2 ;;
    --user) RUN_USER="${2:?}"; shift 2 ;;
    --port) PORT="${2:?}"; shift 2 ;;
    --setup-token) SETUP_TOKEN_MODE="${2:?}"; shift 2 ;;
    --proxy) PROXY="${2:?}"; shift 2 ;;
    --domain) DOMAIN="${2:?}"; shift 2 ;;
    --upgrade) DO_UPGRADE=1; shift ;;
    --uninstall) DO_UNINSTALL=1; shift ;;
    --keep-data) KEEP_DATA=1; shift ;;
    --purge) DO_PURGE=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    --force) FORCE=1; shift ;;
    --no-start) DO_START=0; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（--help 查看帮助）" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "请用 root 运行（sudo ./install.sh）"
case "$PORT" in ''|*[!0-9]*) die "端口必须是数字：$PORT" ;; esac
[ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "端口超出范围：$PORT"
case "$PROXY" in none|caddy|nginx) ;; *) die "--proxy 只能是 none/caddy/nginx" ;; esac
[ -n "${SETUP_TOKEN_MODE:-}" ] || die "--setup-token 不能为空"
case "$SETUP_TOKEN_MODE" in auto|none) ;; *) SETUP_TOKEN_VALUE="$SETUP_TOKEN_MODE" ;; esac
case "$APP_DIR" in /|"") die "--app-dir 不能是 /" ;; /*) ;; *) die "--app-dir 必须是绝对路径" ;; esac
case "$DATA_DIR" in /|"") die "--data-dir 不能是 /" ;; /*) ;; *) die "--data-dir 必须是绝对路径" ;; esac
if [ "$DO_PURGE" -eq 1 ] && [ "$DO_UNINSTALL" -eq 0 ]; then die "--purge 必须与 --uninstall 一起使用"; fi
if [ "$DO_UPGRADE" -eq 1 ] && [ "$DO_UNINSTALL" -eq 1 ]; then die "--upgrade 与 --uninstall 不能同时使用"; fi
if [ "$KEEP_DATA" -eq 1 ] && [ "$DO_UNINSTALL" -eq 0 ]; then die "--keep-data 必须与 --uninstall 一起使用"; fi
if [ "$KEEP_DATA" -eq 1 ] && [ "$DO_PURGE" -eq 1 ]; then die "--keep-data 与 --purge 不能同时使用"; fi
if [ "$PROXY" != none ] && ! printf "%s" "$DOMAIN" | grep -Eq '^[A-Za-z0-9.-]+$'; then die "--domain 含非法字符：$DOMAIN"; fi

# 卸载不依赖包文件；它可以在 /usr/local/lib/carp2/install.sh 直接运行。
if [ "$DO_UNINSTALL" -eq 1 ]; then
  if ! command -v systemctl >/dev/null 2>&1; then
    warn "未找到 systemctl；将只删除文件"
  fi
  # 旧安装没有 install.env 时，用 home 指向数据目录 + nologin 判断安装器创建的用户。
  if [ "$CREATED_USER" -eq 0 ] && [ -z "$INSTALL_APP_DIR" ] && command -v getent >/dev/null 2>&1 && id -u "$RUN_USER" >/dev/null 2>&1; then
    old_home="$(getent passwd "$RUN_USER" | cut -d: -f6)"
    old_shell="$(getent passwd "$RUN_USER" | cut -d: -f7)"
    if [ "$old_home" = "$DATA_DIR" ]; then
      case "$old_shell" in
        */nologin|*/false) CREATED_USER=1 ;;
      esac
    fi
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '将卸载 carp2：\n'
    printf '  程序：%s\n' "$APP_DIR"
    printf '  数据：%s%s\n' "$DATA_DIR" "$([ "$KEEP_DATA" -eq 1 ] && printf '（保留）')"
    printf '  配置：%s\n' "$STATE_DIR"
    printf '  备份：%s\n' "$BACKUP_DIR"
    printf '  服务：%s\n' "$SERVICE_NAME"
    printf '  用户：%s%s\n' "$RUN_USER" "$([ "$CREATED_USER" -eq 1 ] && printf '（安装器创建，将删除）')"
    printf '  外部 Nginx/Caddy/防火墙配置不会自动修改。\n'
    exit 0
  fi

  if [ "$ASSUME_YES" -eq 0 ]; then
    printf '\n即将卸载 carp2：\n'
    printf '  程序：%s\n' "$APP_DIR"
    printf '  数据：%s%s\n' "$DATA_DIR" "$([ "$KEEP_DATA" -eq 1 ] && printf '（保留）' || printf '（删除）')"
    printf '  配置：%s\n' "$STATE_DIR"
    printf '  备份：%s\n' "$BACKUP_DIR"
    printf '  服务：%s\n' "$SERVICE_NAME"
    printf '  用户：%s%s\n' "$RUN_USER" "$([ "$CREATED_USER" -eq 1 ] && printf '（安装器创建）')"
    printf '\n外部 Nginx/Caddy/防火墙配置不会自动删除。\n'
    if [ -t 0 ]; then
      read -r -p '输入 UNINSTALL 确认完全卸载：' answer
      [ "$answer" = "UNINSTALL" ] || die "已取消"
    else
      die "非交互模式请显式加 --yes"
    fi
  fi

  log "卸载 $SERVICE_NAME"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl disable --now "$SERVICE_NAME" 2>/dev/null || true
  fi
  rm -f "/etc/systemd/system/$SERVICE_NAME.service"
  rm -rf "/etc/systemd/system/$SERVICE_NAME.service.d"
  rm -f /etc/systemd/system/"$SERVICE_NAME".service.bak.*
  if command -v systemctl >/dev/null 2>&1; then
    systemctl daemon-reload 2>/dev/null || true
    systemctl reset-failed "$SERVICE_NAME" 2>/dev/null || true
  fi

  rm -f "$BIN_DST"
  rm -rf "$LIB_DIR"
  rm -rf "$APP_DIR"
  rm -rf "$STATE_DIR"
  rm -rf "$BACKUP_DIR"

  if [ "$KEEP_DATA" -eq 1 ]; then
    log "已保留数据目录：$DATA_DIR"
    if [ "$CREATED_USER" -eq 1 ]; then
      warn "服务用户 $RUN_USER 保留，以维持数据目录属主；如不再使用可执行：userdel $RUN_USER"
    fi
  else
    rm -rf "$DATA_DIR"
    if [ "$CREATED_USER" -eq 1 ] && id -u "$RUN_USER" >/dev/null 2>&1; then
      userdel "$RUN_USER" 2>/dev/null || warn "删除用户 $RUN_USER 失败"
      groupdel "$RUN_USER" 2>/dev/null || true
    fi
    log "已删除程序、数据、配置、备份、服务与安装器创建的用户（如有）"
  fi
  rm -f /run/lock/carp2-install.lock 2>/dev/null || true
  log "卸载完成。未修改外部 Nginx/Caddy/防火墙配置。"
  exit 0
fi

# 防止把包目录本身当作安装目标
PKG_REAL="$(cd "$PKG_DIR" && pwd -P)"
if [ -d "$APP_DIR" ]; then
  APP_REAL="$(cd "$APP_DIR" && pwd -P)"
else
  APP_REAL="$APP_DIR"
fi
if [ "$PKG_REAL" = "$APP_REAL" ]; then
  die "安装包目录不能是 $APP_DIR 本身；请解压到其他目录后再运行 install.sh"
fi

# 包完整性
[ -f "$PKG_DIR/app/server/index.js" ] || die "包不完整：缺少 app/server/index.js"
[ -f "$PKG_DIR/start.sh" ] || die "包不完整：缺少 start.sh"
NODE_BIN="$PKG_DIR/runtime/linux/node"
[ -x "$NODE_BIN" ] || chmod +x "$NODE_BIN" 2>/dev/null || true
[ -x "$NODE_BIN" ] || die "包不完整：runtime/linux/node 不可执行"
chmod +x "$PKG_DIR/start.sh" 2>/dev/null || true

PKG_ARCH="$(cat "$PKG_DIR/ARCH" 2>/dev/null || echo unknown)"
HOST_ARCH="$(uname -m)"
case "$HOST_ARCH" in
  x86_64|amd64) HOST_ARCH="x64" ;;
  aarch64|arm64) HOST_ARCH="arm64" ;;
esac
if [ "$PKG_ARCH" != "unknown" ] && [ "$PKG_ARCH" != "$HOST_ARCH" ]; then
  die "包架构 $PKG_ARCH 与本机 $HOST_ARCH 不匹配"
fi
if ! command -v systemctl >/dev/null 2>&1; then
  die "未找到 systemctl；当前系统没有 systemd，不能用本安装器"
fi
for cmd in install useradd groupadd getent tar cp rm mkdir chown chmod; do
  command -v "$cmd" >/dev/null 2>&1 || die "缺少命令：$cmd"
done

# 串行化安装/升级
if command -v flock >/dev/null 2>&1; then
  exec 9>/run/lock/carp2-install.lock
  flock -n 9 || die "另一个 carp2 安装/升级正在运行"
fi

NEW_VERSION="$(cat "$PKG_DIR/VERSION" 2>/dev/null || printf 'unknown')"
CUR_VERSION="$(cat "$APP_DIR/VERSION" 2>/dev/null || true)"
if [ "$DO_UPGRADE" -eq 1 ] && [ -f "$DATA_DIR/config.json" ]; then
  CONFIG_PORT="$("$NODE_BIN" -e '
    const fs=require("fs");
    try { process.stdout.write(String(JSON.parse(fs.readFileSync(process.argv[1],"utf8"))?.server?.port ?? "")); }
    catch { process.stdout.write(""); }
  ' "$DATA_DIR/config.json")"
  [ -n "$CONFIG_PORT" ] && PORT="$CONFIG_PORT"
fi
if [ "$DO_UPGRADE" -eq 1 ] && [ -n "$CUR_VERSION" ] && [ "$FORCE" -eq 0 ]; then
  if [ "$NEW_VERSION" = "$CUR_VERSION" ]; then
    die "已是 $CUR_VERSION；如需强制重装请加 --force"
  fi
  if [ "$(printf '%s\n%s\n' "$CUR_VERSION" "$NEW_VERSION" | sort -V | tail -n 1)" = "$CUR_VERSION" ]; then
    die "拒绝降级：当前 $CUR_VERSION，目标 $NEW_VERSION（如确需降级加 --force）"
  fi
fi

log "程序目录：$APP_DIR"
log "数据目录：$DATA_DIR"
log "服务用户：$RUN_USER"
log "监听：127.0.0.1:$PORT"
log "版本：$NEW_VERSION$([ -n "$CUR_VERSION" ] && printf '（当前 %s）' "$CUR_VERSION")"

if [ "$DRY_RUN" -eq 1 ]; then
  log "将创建用户/目录、复制 app/runtime/start.sh/carp2/install.sh"
  log "将写入 systemd unit、$ENV_FILE、安装清单 $STATE_FILE"
  if [ "$PROXY" != none ]; then log "将生成 $PROXY 反代片段（域名 $DOMAIN）"; fi
  if [ "$SETUP_TOKEN_MODE" = auto ]; then log "将生成一次性 setup token 并打印"; fi
  if [ "$DO_UPGRADE" -eq 1 ]; then
    log "升级模式：停止服务，备份 app + DB + config，失败自动回滚"
  fi
  exit 0
fi

# 服务用户
if id -u "$RUN_USER" >/dev/null 2>&1; then
  : # 已存在
else
  if ! getent group "$RUN_USER" >/dev/null 2>&1; then
    groupadd --system "$RUN_USER"
    log "已创建用户组 $RUN_USER"
  fi
  useradd --system --gid "$RUN_USER" --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$RUN_USER"
  CREATED_USER=1
  log "已创建服务用户 $RUN_USER"
fi

# 兼容没有 install.env 的旧安装：用户 home 指向数据目录且是 nologin，视为安装器创建。
if [ "$CREATED_USER" -eq 0 ] && [ -z "$INSTALL_APP_DIR" ] && id -u "$RUN_USER" >/dev/null 2>&1; then
  old_home="$(getent passwd "$RUN_USER" | cut -d: -f6)"
  old_shell="$(getent passwd "$RUN_USER" | cut -d: -f7)"
  if [ "$old_home" = "$DATA_DIR" ]; then
    case "$old_shell" in
      */nologin|*/false) CREATED_USER=1 ;;
    esac
  fi
fi

install -d -m 0755 "$APP_DIR"
install -d -m 0750 -o "$RUN_USER" -g "$RUN_USER" "$DATA_DIR"
install -d -m 0750 -o "$RUN_USER" -g "$RUN_USER" \
  "$DATA_DIR/data" "$DATA_DIR/file" "$DATA_DIR/logs" "$DATA_DIR/plugins"
install -d -m 0750 -o root -g "$RUN_USER" "$STATE_DIR"
install -d -m 0750 "$BACKUP_DIR"
install -d -m 0755 "$LIB_DIR"

# 第一次安装 seed 插件；升级不覆盖
if [ "$DO_UPGRADE" -eq 0 ] && [ -d "$PKG_DIR/plugins" ]; then
  if [ -z "$(find "$DATA_DIR/plugins" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
    cp -a "$PKG_DIR/plugins/." "$DATA_DIR/plugins/"
    chown -R "$RUN_USER:$RUN_USER" "$DATA_DIR/plugins"
    log "已复制内置插件到数据目录"
  fi
fi

stop_service() {
  if systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
    WAS_ACTIVE=1
    systemctl stop "$SERVICE_NAME" || true
    log "已停止旧服务"
  fi
}

prune_upgrade_backups() {
  local keep="${1:-3}" old
  [ -d "$BACKUP_DIR" ] || return 0
  # Keep the newest upgrades; never touch the current backup.
  ls -1d "$BACKUP_DIR"/upgrade-* 2>/dev/null \
    | sort -r \
    | tail -n +"$((keep + 1))" \
    | while IFS= read -r old; do
        [ -n "$old" ] || continue
        rm -rf -- "$old"
      done
}

backup_for_upgrade() {
  local stamp dir
  stamp="$(date +%Y%m%d-%H%M%S)"
  dir="$BACKUP_DIR/upgrade-$stamp"
  mkdir -p "$dir"
  tar -czf "$dir/app.tar.gz" -C "$APP_DIR" app runtime start.sh VERSION ARCH 2>/dev/null || die "备份旧程序失败"
  if [ -f "$DATA_DIR/config.json" ]; then cp -a "$DATA_DIR/config.json" "$dir/config.json"; fi
  local f
  for f in carp2.db carp2.db-wal carp2.db-shm; do
    if [ -f "$DATA_DIR/data/$f" ]; then cp -a "$DATA_DIR/data/$f" "$dir/$f"; fi
  done
  if [ -f "$BIN_DST" ]; then cp -a "$BIN_DST" "$dir/carp2.bin"; fi
  if [ -f "$INSTALLER_DST" ]; then cp -a "$INSTALLER_DST" "$dir/install.sh"; fi
  UPGRADE_BACKUP="$dir"
  log "升级备份：$dir"
  prune_upgrade_backups 3
}

rollback_upgrade() {
  trap - ERR
  set +e
  warn "升级失败，正在回滚..."
  systemctl stop "$SERVICE_NAME" 2>/dev/null || true
  rm -rf "$APP_DIR/app" "$APP_DIR/runtime"
  rm -f "$APP_DIR/start.sh" "$APP_DIR/VERSION" "$APP_DIR/ARCH"
  if [ -f "$UPGRADE_BACKUP/app.tar.gz" ]; then
    tar -xzf "$UPGRADE_BACKUP/app.tar.gz" -C "$APP_DIR"
  fi
  if [ -f "$UPGRADE_BACKUP/config.json" ]; then cp -a "$UPGRADE_BACKUP/config.json" "$DATA_DIR/config.json"; fi
  local f
  for f in carp2.db carp2.db-wal carp2.db-shm; do
    if [ -f "$UPGRADE_BACKUP/$f" ]; then cp -a "$UPGRADE_BACKUP/$f" "$DATA_DIR/data/$f"; fi
  done
  if [ -f "$UPGRADE_BACKUP/carp2.bin" ]; then install -m 0755 "$UPGRADE_BACKUP/carp2.bin" "$BIN_DST"; fi
  if [ -f "$UPGRADE_BACKUP/install.sh" ]; then install -m 0755 "$UPGRADE_BACKUP/install.sh" "$INSTALLER_DST"; fi
  chown -R root:root "$APP_DIR"
  chown -R "$RUN_USER:$RUN_USER" "$DATA_DIR" 2>/dev/null || true
  if [ "$WAS_ACTIVE" -eq 1 ]; then
    systemctl start "$SERVICE_NAME" 2>/dev/null || true
  fi
  warn "已尝试回滚；请检查：journalctl -u $SERVICE_NAME -n 100 --no-pager"
  exit 1
}

on_error() {
  local rc=$?
  if [ "$UPGRADE_ACTIVE" -eq 1 ]; then
    rollback_upgrade
  fi
  exit "$rc"
}
trap on_error ERR

if [ "$DO_UPGRADE" -eq 1 ]; then
  stop_service
  backup_for_upgrade
  UPGRADE_ACTIVE=1
fi

# 复制程序到 .next，再替换
rm -rf "$APP_DIR/app.next" "$APP_DIR/runtime.next"
cp -a "$PKG_DIR/app" "$APP_DIR/app.next"
cp -a "$PKG_DIR/runtime" "$APP_DIR/runtime.next"
install -m 0755 "$PKG_DIR/start.sh" "$APP_DIR/start.sh.next"
if [ -f "$PKG_DIR/VERSION" ]; then install -m 0644 "$PKG_DIR/VERSION" "$APP_DIR/VERSION.next"; fi
if [ -f "$PKG_DIR/ARCH" ]; then install -m 0644 "$PKG_DIR/ARCH" "$APP_DIR/ARCH.next"; fi
if [ -f "$PKG_DIR/README.md" ]; then install -m 0644 "$PKG_DIR/README.md" "$APP_DIR/README.md"; fi

rm -rf "$APP_DIR/app" "$APP_DIR/runtime"
mv "$APP_DIR/app.next" "$APP_DIR/app"
mv "$APP_DIR/runtime.next" "$APP_DIR/runtime"
mv "$APP_DIR/start.sh.next" "$APP_DIR/start.sh"
if [ -f "$APP_DIR/VERSION.next" ]; then mv "$APP_DIR/VERSION.next" "$APP_DIR/VERSION"; fi
if [ -f "$APP_DIR/ARCH.next" ]; then mv "$APP_DIR/ARCH.next" "$APP_DIR/ARCH"; fi
chmod 0755 "$APP_DIR/start.sh" "$APP_DIR/runtime/linux/node"
chown -R root:root "$APP_DIR"

# 控制命令与安装器
if [ -f "$PKG_DIR/carp2" ]; then
  install -m 0755 "$PKG_DIR/carp2" "$BIN_DST"
  log "已安装控制命令：carp2"
else
  warn "包内缺少 carp2 控制命令，跳过；仍可用 systemctl 管理服务"
fi
install -m 0755 "$PKG_DIR/install.sh" "$INSTALLER_DST"
log "已安装管理器：$INSTALLER_DST"

# 配置：首次创建，升级不覆盖
PROXY_TRUST="false"
if [ "$PROXY" != none ]; then PROXY_TRUST="true"; fi
if [ ! -f "$DATA_DIR/config.json" ]; then
  cat > "$DATA_DIR/config.json" <<EOF
{
  "version": 1,
  "server": {
    "host": "127.0.0.1",
    "port": $PORT,
    "portFallback": $((PORT + 1))
  },
  "security": {
    "trustProxy": $PROXY_TRUST
  }
}
EOF
  chown "$RUN_USER:$RUN_USER" "$DATA_DIR/config.json"
  chmod 0600 "$DATA_DIR/config.json"
  log "已写入初始 config.json（监听 127.0.0.1:$PORT）"
else
  log "保留现有 config.json"
fi

# 首次生成 setup token；升级不重新生成
if [ ! -f "$ENV_FILE" ]; then
  NEW_ENV=1
  TOKEN=""
  if [ "$SETUP_TOKEN_MODE" = "auto" ]; then
    TOKEN="$("$NODE_BIN" -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")"
  elif [ -n "${SETUP_TOKEN_VALUE:-}" ]; then
    TOKEN="$SETUP_TOKEN_VALUE"
  fi
  {
    echo "CARP2_HOME=$APP_DIR"
    echo "CARP2_DATA_HOME=$DATA_DIR"
    echo "CARP2_PLUGINS_DIR=$DATA_DIR/plugins"
    echo "CARP2_NO_OPEN=1"
    [ -n "$TOKEN" ] && echo "CARP2_SETUP_TOKEN=$TOKEN"
  } > "$ENV_FILE"
  chown root:"$RUN_USER" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
  log "已写入环境文件：$ENV_FILE"
else
  log "保留现有环境文件：$ENV_FILE"
fi

# systemd unit
UNIT="/etc/systemd/system/$SERVICE_NAME.service"
if [ -f "$UNIT" ]; then
  cp -a "$UNIT" "$UNIT.bak.$(date +%Y%m%d-%H%M%S)"
fi
cat > "$UNIT" <<EOF
[Unit]
Description=carp2 file service
After=network.target

[Service]
Type=simple
User=$RUN_USER
Group=$RUN_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=-$ENV_FILE
Environment=CARP2_HOME=$APP_DIR
Environment=CARP2_DATA_HOME=$DATA_DIR
Environment=CARP2_PLUGINS_DIR=$DATA_DIR/plugins
Environment=CARP2_NO_OPEN=1
ExecStart=$APP_DIR/start.sh
Restart=on-failure
RestartSec=3
LimitNOFILE=65536
UMask=0027
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
EOF
chmod 0644 "$UNIT"
systemctl daemon-reload
log "已写入 systemd unit：$UNIT"

# 反代配置片段
if [ "$PROXY" = "caddy" ]; then
  cat > "$STATE_DIR/Caddyfile.carp2" <<EOF
$DOMAIN {
    reverse_proxy 127.0.0.1:$PORT
}
EOF
  log "已生成 $STATE_DIR/Caddyfile.carp2（未自动安装 Caddy）"
elif [ "$PROXY" = "nginx" ]; then
  cat > "$STATE_DIR/nginx-carp2.conf" <<EOF
server {
    listen 443 ssl http2;
    server_name $DOMAIN;

    client_max_body_size 0;
    proxy_read_timeout 3600s;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF
  log "已生成 $STATE_DIR/nginx-carp2.conf（未自动安装证书/站点）"
fi

# 启动与健康检查
start_and_check() {
  if [ "$DO_START" -eq 0 ]; then
    systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
    log "已设置开机自启，但未启动（--no-start）"
    return 0
  fi
  if [ "$DO_UPGRADE" -eq 1 ]; then
    systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
    systemctl restart "$SERVICE_NAME"
  else
    systemctl enable --now "$SERVICE_NAME" >/dev/null 2>&1
  fi
  local i
  for i in $(seq 1 20); do
    if "$NODE_BIN" -e "fetch('http://127.0.0.1:'+process.argv[1]+'/api/meta').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" "$PORT" >/dev/null 2>&1; then
      log "健康检查通过"
      return 0
    fi
    sleep 1
  done
  return 1
}

if start_and_check; then
  :
else
  if [ "$DO_UPGRADE" -eq 1 ]; then
    warn "升级后健康检查失败，执行回滚"
    rollback_upgrade
  fi
  warn "健康检查未通过。请查看：journalctl -u $SERVICE_NAME -n 80 --no-pager"
  exit 1
fi

# 安装清单：升级/卸载依据
{
  echo "INSTALL_APP_DIR=$APP_DIR"
  echo "INSTALL_DATA_DIR=$DATA_DIR"
  echo "INSTALL_USER=$RUN_USER"
  echo "INSTALL_SERVICE=$SERVICE_NAME"
  echo "INSTALL_PORT=$PORT"
  echo "INSTALL_PROXY=$PROXY"
  echo "INSTALL_DOMAIN=$DOMAIN"
  echo "INSTALL_CREATED_USER=$CREATED_USER"
  echo "INSTALL_VERSION=$NEW_VERSION"
  echo "INSTALL_INSTALLER=$INSTALLER_DST"
  echo "INSTALL_INSTALLED_AT=$(date -Iseconds)"
} > "$STATE_FILE"
chmod 0600 "$STATE_FILE"
chown root:root "$STATE_FILE"
UPGRADE_ACTIVE=0
trap - ERR

if [ "$NEW_ENV" -eq 1 ] && [ -f "$ENV_FILE" ] && grep -q '^CARP2_SETUP_TOKEN=' "$ENV_FILE"; then
  token="$(sed -n 's/^CARP2_SETUP_TOKEN=//p' "$ENV_FILE")"
  cat <<EOF

════════════════════════════════════════════════
  首次初始化令牌（只显示这一次，请立即保存）
  $token
════════════════════════════════════════════════
  浏览器打开 http://<服务器>:${PORT}/setup
  或 SSH 隧道：ssh -N -L ${PORT}:127.0.0.1:${PORT} <用户>@<服务器>
  然后访问 http://127.0.0.1:${PORT}/setup
  初始化完成后，可从 $ENV_FILE 删除 CARP2_SETUP_TOKEN
════════════════════════════════════════════════
EOF
fi

cat <<EOF

完成。常用命令：
  carp2                交互菜单
  carp2 status         状态
  carp2 restart        重启
  carp2 port 9020      修改端口
  carp2 upgrade        升级（扫描当前目录的 tar.gz）
  carp2 upgrade /path/to/carp2-*.tar.gz
  carp2 uninstall      完全卸载（默认删数据）
  carp2 uninstall --keep-data

  数据目录：$DATA_DIR
  配置：$DATA_DIR/config.json
  安装清单：$STATE_FILE
  管理器：$INSTALLER_DST
  卸载：sudo carp2 uninstall
  注意：默认只监听 127.0.0.1；公网请用 Caddy/Nginx 终止 HTTPS。
EOF
