#!/bin/bash
# 打包分享给别人：不包含 data（个人设置、API 密钥、阅读进度、标注、AI 对话）和 node_modules。
# 用法：tools/make-package.sh [输出目录] [平台]
#   平台：all（默认，三个系统共用一个 zip：FocusReader-版本号.zip）
#         macOS / Windows / Linux（只带这个系统的安装脚本：FocusReader-macOS.zip 等，发布到 GitHub 用）
# 输出目录默认是项目的上一级文件夹。
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION=$(node -p "require('$DIR/package.json').version")
OUT="$(cd "${1:-$DIR/..}" && pwd)"
PLATFORM="${2:-all}"
NAME="FocusReader"
case "$PLATFORM" in
  all) ZIP="$OUT/$NAME-$VERSION.zip" ;;
  macOS|Windows|Linux) ZIP="$OUT/$NAME-$PLATFORM.zip" ;;
  *) echo "Unknown platform: $PLATFORM (use all, macOS, Windows or Linux)" >&2; exit 1 ;;
esac
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

rsync -a --exclude node_modules --exclude data --exclude .git --exclude .github --exclude .gitignore --exclude .gitattributes \
  --exclude docs --exclude tree.json --exclude .DS_Store --exclude '*.log' --exclude '*.zip' "$DIR/" "$STAGE/$NAME/"
S="$STAGE/$NAME"
# 单个系统的包：去掉其他系统的安装脚本
case "$PLATFORM" in
  macOS)   rm -rf "$S"/Windows-*.bat "$S"/Linux-*.sh "$S/tools/windows" "$S/tools/linux" ;;
  Windows) rm -rf "$S"/Mac-*.command "$S"/Linux-*.sh "$S/tools/linux" "$S/tools/make-app.sh" ;;
  Linux)   rm -rf "$S"/Mac-*.command "$S"/Windows-*.bat "$S/tools/windows" "$S/tools/make-app.sh" ;;
esac
chmod +x "$S"/*.command "$S"/*.sh "$S"/tools/*.sh "$S"/tools/linux/*.sh 2>/dev/null || true
rm -f "$ZIP"
# 用 Python 打包：中文文件名会标记为 UTF-8（微信、Windows 解压不乱码），并保留可执行权限
python3 - "$STAGE" "$NAME" "$ZIP" <<'PY'
import os, sys, zipfile
stage, name, out = sys.argv[1:]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for root, dirs, files in os.walk(os.path.join(stage, name)):
        dirs.sort()
        for f in sorted(files):
            path = os.path.join(root, f)
            z.write(path, os.path.relpath(path, stage))
PY
echo "$ZIP"
