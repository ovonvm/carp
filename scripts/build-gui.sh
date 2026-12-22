#!/usr/bin/env bash
# 构建 Windows 桌面控制面板（.NET 8 WPF 自包含 + 内嵌 Go 核）。
# 用法：scripts/build-gui.sh [x64|arm64]   （默认 x64）
# 产物：dist/Carp-${VERSION}-win-${ARCH}.zip（含两个文件）：
#   Carp.exe      很小的启动器：设置 conf\tmp 与 .NET 解包目录后拉起面板
#   Carp.Gui.exe  WPF 单文件面板
# 这样 .NET 单文件运行时的解包缓存也留在程序目录的 conf\dotnet 内；请双击
# Carp.exe 启动。x64 还会把这两个文件放到 dist/ 根方便本机测试。
# 前置：先运行 scripts/build-all.sh 生成 dist/core/carp.exe 与 dist/win/arm64/carp.exe。
set -euo pipefail
cd "$(dirname "$0")/.."

ARCH="${1:-x64}"
case "$ARCH" in
  x64) RID="win-x64"; GOARCH="amd64"; CORE="dist/core/carp.exe" ;;
  arm64) RID="win-arm64"; GOARCH="arm64"; CORE="dist/win/arm64/carp.exe" ;;
  *) echo "ERROR: 未知架构 '$ARCH'（支持 x64 / arm64）" >&2; exit 2 ;;
esac

VERSION="${VERSION:-$(git describe --tags --always --dirty 2>/dev/null || echo dev)}"
VERSION="${VERSION#v}"
# AssemblyVersion 必须是纯数字；从 VERSION 取 x.y.z，取不到就 0.0.0。
# InformationalVersion 原样使用 VERSION，才能与 Go 核的 version.Version 精确一致
# （两者不一致会让 GUI 进入只读模式）。
NUM_VERSION="${VERSION%%-*}"
NUM_VERSION="${NUM_VERSION#v}"
if ! [[ "$NUM_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then NUM_VERSION="0.0.0"; fi
DIST=dist
GUI_DIR=gui/Carp.Gui
OUT="$DIST/gui-publish-$ARCH"
STAGE="$DIST/Carp-win-$ARCH"

GO_BIN="${GO_BIN:-$(command -v go || true)}"
if [ -z "$GO_BIN" ] || [ ! -x "$GO_BIN" ]; then
  echo "ERROR: 未找到 go（构建 Windows 启动器需要 Go 工具链，可用 GO_BIN 指定）" >&2
  exit 1
fi

DOTNET=""
if command -v dotnet >/dev/null 2>&1; then
  DOTNET=dotnet
elif [ -x "/c/Program Files/dotnet/dotnet.exe" ]; then
  DOTNET="/c/Program Files/dotnet/dotnet.exe"
else
  echo "ERROR: 未找到 dotnet SDK（需要 .NET 8 SDK 构建 GUI）" >&2
  exit 1
fi

if [ ! -f "$CORE" ]; then
  echo "ERROR: 缺少 $CORE，请先运行 scripts/build-all.sh" >&2
  exit 1
fi

rm -rf "$OUT"
mkdir -p "$GUI_DIR/payload"

echo "> staging $ARCH core payload"
cp "$CORE" "$GUI_DIR/payload/carp-core.exe"
echo "  core version: $("$CORE" version 2>/dev/null | head -1)"

echo "> publish single-file GUI ($ARCH, $VERSION)"
"$DOTNET" publish "$GUI_DIR" -c Release -r "$RID" --self-contained true \
  -p:PublishSingleFile=true \
  -p:IncludeNativeLibrariesForSelfExtract=true \
  -p:EnableCompressionInSingleFile=true \
  -p:DebugType=none \
  -p:Version="$NUM_VERSION" \
  -p:FileVersion="$NUM_VERSION.0" \
  -p:InformationalVersion="$VERSION" \
  -o "$OUT" >/dev/null

if [ ! -f "$OUT/Carp.exe" ]; then
  echo "ERROR: publish 未生成 Carp.exe" >&2
  exit 1
fi
DLL_COUNT=$(find "$OUT" -maxdepth 1 -name '*.dll' | wc -l)
if [ "$DLL_COUNT" -gt 0 ]; then
  echo "ERROR: 单文件发布目录仍包含 $DLL_COUNT 个 dll，请检查 csproj/发布参数" >&2
  exit 1
fi

rm -rf "$STAGE"
mkdir -p "$STAGE"
cp "$OUT/Carp.exe" "$STAGE/Carp.Gui.exe"
echo "> building launch wrapper Carp.exe"
GOOS=windows GOARCH="$GOARCH" "$GO_BIN" build -trimpath -ldflags "-s -w -H=windowsgui" -o "$STAGE/Carp.exe" ./cmd/carpgui
rm -rf "$OUT" "$GUI_DIR/payload"

if [ "$ARCH" = "x64" ]; then
  cp "$STAGE/Carp.exe" "$DIST/Carp.exe"
  cp "$STAGE/Carp.Gui.exe" "$DIST/Carp.Gui.exe"
fi

ZIP="$DIST/Carp-${VERSION}-win-${ARCH}.zip"
rm -f "$ZIP"
PY_BIN=""
for cand in "${PYTHON_BIN:-}" "$(command -v python3 2>/dev/null || true)" "$(command -v python 2>/dev/null || true)"; do
  if [ -n "$cand" ] && "$cand" -c 'import sys' >/dev/null 2>&1; then
    PY_BIN="$cand"
    break
  fi
done
if [ -n "$PY_BIN" ]; then
  "$PY_BIN" - "$STAGE" "$ZIP" <<'PYEOF'
import sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
    for name in ("Carp.exe", "Carp.Gui.exe"):
        zf.write(src + "/" + name, name)
print("wrote", out)
PYEOF
fi

echo "  dir: $STAGE"
echo "  run: $STAGE/Carp.exe"
if [ -f "$ZIP" ]; then
  echo "  zip: $ZIP ($(du -h "$ZIP" | cut -f1))"
fi
