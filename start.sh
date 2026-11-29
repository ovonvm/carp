#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

APP_HOME="$(pwd)"
NODE_EXE="$APP_HOME/runtime/linux/node"
[ -x "$NODE_EXE" ] || NODE_EXE="$APP_HOME/../tools/node/bin/node"
[ -x "$NODE_EXE" ] || NODE_EXE="$(command -v node || true)"
if [ -z "$NODE_EXE" ]; then
  echo "[carp2] 未找到 Node 运行时：请把便携 Node 放到 runtime/linux/node，或安装 Node 24+。"
  exit 1
fi

if [ -f "$APP_HOME/app/server/index.js" ]; then
  ENTRY="$APP_HOME/app/server/index.js"
  export CARP2_HOME="$APP_HOME"
elif [ -f "$APP_HOME/packages/server/dist/index.js" ]; then
  ENTRY="$APP_HOME/packages/server/dist/index.js"
else
  echo "[carp2] 未找到已构建的服务端。发布包请确认 app/server/index.js 存在；开发环境请先运行：pnpm build"
  exit 1
fi

[ -z "${CARP2_NO_OPEN:-}" ] && export CARP2_OPEN=1
echo "[carp2] 正在启动，数据目录：${CARP2_DATA_HOME:-${CARP2_HOME:-$APP_HOME/.carp2-dev}}"
exec "$NODE_EXE" "$ENTRY"
