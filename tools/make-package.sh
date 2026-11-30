#!/bin/bash
# 打包分享给别人：不包含 data（个人设置、API 密钥、阅读进度、标注、AI 对话）和 node_modules。
# 用法：tools/make-package.sh [输出目录]，默认输出到项目的上一级文件夹。
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION=$(node -p "require('$DIR/package.json').version")
OUT="$(cd "${1:-$DIR/..}" && pwd)"
NAME="FocusReader"
ZIP="$OUT/$NAME-$VERSION.zip"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

rsync -a --exclude node_modules --exclude data --exclude .git --exclude docs --exclude tree.json --exclude .DS_Store --exclude '*.log' "$DIR/" "$STAGE/$NAME/"
chmod +x "$STAGE/$NAME"/*.command "$STAGE/$NAME"/*.sh "$STAGE/$NAME"/tools/*.sh "$STAGE/$NAME"/tools/linux/*.sh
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
