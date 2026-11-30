#!/bin/bash
# 双击启动 Focus Reader（首次运行会自动安装依赖）。保持这个窗口开着，关闭即停止阅读器。
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
. ./tools/lang.sh
PORT="${PORT:-8765}"
URL="http://127.0.0.1:$PORT/"

if ! command -v node >/dev/null 2>&1; then
  echo "$(t "没有找到 Node.js。请先安装：https://nodejs.org （选 LTS 版本），装好后再双击本文件。" "Node.js not found. Install it from https://nodejs.org (LTS), then open this file again.")"
  read -r -p "$(t "按回车键关闭…" "Press Return to close…")"
  exit 1
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "$(t "Focus Reader 已经在运行，直接打开浏览器。" "Focus Reader is already running; opening the browser.")"
  open "$URL"
  exit 0
fi

# 没装过，或者更新后 package.json 里多了依赖（比如引用功能用的 citeproc）
if [ ! -d node_modules ] || [ package.json -nt node_modules/.package-lock.json ]; then
  echo "$(t "首次运行，正在安装依赖（约 1 分钟）…" "First run: installing dependencies (about a minute)…")"
  npm install --no-audit --no-fund || { read -r -p "$(t "安装失败，按回车键关闭…" "Install failed. Press Return to close…")"; exit 1; }
  touch node_modules/.package-lock.json 2>/dev/null
fi

(sleep 1.5; open "$URL") &
echo "$(t "阅读时请保持这个窗口开着；关闭窗口或按 Ctrl+C 即停止。" "Keep this window open while reading; close it or press Ctrl+C to stop.")"
exec node server.mjs
