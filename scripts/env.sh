#!/usr/bin/env bash
# carp2 开发环境：把便携 Node 与项目内工具链接入当前 shell（source 本文件后使用）。
# 约定：运行时不访问外网；构建/安装依赖时由开发者自行决定网络出口。
set -euo pipefail

CARP2_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CARP2_TOOLS="$(cd "$CARP2_ROOT/.." && pwd)/tools"

export CARP2_ROOT
export PATH="$CARP2_TOOLS/node:$PATH"
export PNPM_HOME="$CARP2_TOOLS/pnpm"
export npm_config_store_dir="$CARP2_TOOLS/pnpm-store"

node --version >/dev/null 2>&1 || {
  echo "找不到便携 Node：$CARP2_TOOLS/node/node.exe" >&2
  exit 1
}

echo "carp2: node $(node --version) / pnpm $(pnpm --version 2>/dev/null || echo '?')"
