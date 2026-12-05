#!/usr/bin/env bash
# 无根权限环境下为 Playwright Chromium 准备系统库与中文字体：
# 用用户态 apt 状态从 Debian 12 (bookworm) 官方源下载运行时 .deb，
# 解包到 $LIBROOT/root；文泉驿正黑装入 ~/.local/share/fonts（供无头浏览器渲染中文）；
# 最后打印可用于 UI 冒烟的 LD_LIBRARY_PATH。
# 用法: bash scripts/install-pw-libs.sh [LIBROOT]
set -euo pipefail

LIBROOT="${1:-/tmp/pwlibs}"
APTROOT="${LIBROOT}/apt"
DEBDIR="${LIBROOT}/debs"
EXTRACT="${LIBROOT}/root"
mkdir -p "$APTROOT/lists/partial" "$APTROOT/cache/archives/partial" "$DEBDIR" "$EXTRACT"

SOURCES="$APTROOT/sources.list"
cat > "$SOURCES" <<'EOF'
deb [arch=arm64] http://deb.debian.org/debian bookworm main
deb [arch=arm64] http://deb.debian.org/debian bookworm-updates main
deb [arch=arm64] http://deb.debian.org/debian-security bookworm-security main
EOF

APT_OPTS=(
  -o "Dir::Etc::sourcelist=$SOURCES"
  -o "Dir::Etc::sourceparts=-"
  -o "Dir::State::Lists=$APTROOT/lists"
  -o "Dir::Cache=$APTROOT/cache"
  -o "APT::Get::List-Cleanup=0"
)

apt-get "${APT_OPTS[@]}" update
(
  cd "$DEBDIR"
  apt-get "${APT_OPTS[@]}" download \
    libnspr4 libnss3 libatk1.0-0 libdbus-1-3 \
    libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxrender1 libxi6 \
    libgbm1 libxkbcommon0 libasound2 libatspi2.0-0 \
    libwayland-server0 libdrm2 libpciaccess0 \
    fonts-wqy-zenhei
)

for deb in "$DEBDIR"/*.deb; do
  dpkg-deb -x "$deb" "$EXTRACT"
done

# 中文字体装入当前用户字体目录（fontconfig 默认扫描 ~/.local/share/fonts）。
FONT_DIR="${HOME}/.local/share/fonts"
mkdir -p "$FONT_DIR"
if [ -d "$EXTRACT/usr/share/fonts/truetype/wqy" ]; then
  cp -n "$EXTRACT"/usr/share/fonts/truetype/wqy/*.ttc "$FONT_DIR"/ 2>/dev/null || true
fi
if command -v fc-cache >/dev/null 2>&1; then
  fc-cache -f "$FONT_DIR" >/dev/null 2>&1 || true
fi

LIBPATH="$EXTRACT/usr/lib/aarch64-linux-gnu"
[ -d "$EXTRACT/lib/aarch64-linux-gnu" ] && LIBPATH="$LIBPATH:$EXTRACT/lib/aarch64-linux-gnu"
echo
echo "PW_LD_LIBRARY_PATH=$LIBPATH"
echo "运行 UI 冒烟: PW_LD_LIBRARY_PATH=$LIBPATH npm run ui"
