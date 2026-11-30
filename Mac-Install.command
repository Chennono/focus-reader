#!/bin/bash
# Focus Reader 一键安装（macOS）：安装依赖、设为登录后自动运行、在“应用程序”里生成带图标的 Focus Reader。
# 第一次请在本文件上点右键 → 打开（macOS 会提示来自身份不明的开发者，选“打开”即可）。
cd "$(dirname "$0")"
DIR="$(pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
. "$DIR/tools/lang.sh"

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }
pause_exit() { read -r -p "$(t "按回车键关闭…" "Press Return to close…")"; exit "${1:-1}"; }

say "$(t "Focus Reader 安装" "Installing Focus Reader")"

# 1. Node.js
if ! command -v node >/dev/null 2>&1; then
  say "$(t "需要先安装 Node.js（免费）。" "Node.js (free) is needed first.")"
  echo "$(t "正在打开下载页：选 LTS 版本的 macOS 安装包，装好后再双击本文件。" "Opening the download page: choose the LTS macOS installer, then open this file again.")"
  open "$(node_url)"
  pause_exit 1
fi
MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$MAJOR" -lt 20 ]; then
  say "$(t "Node.js 版本太旧（$(node -v)），需要 20 或更新的版本。" "Node.js $(node -v) is too old: version 20 or later is needed.")"
  open "$(node_url)"
  pause_exit 1
fi
echo "Node.js $(node -v) ✓"

# 2. 解除下载带来的隔离标记，补上可执行权限（经微信、邮件、隔空投送传过来的文件常会丢失）
xattr -dr com.apple.quarantine "$DIR" 2>/dev/null
chmod +x "$DIR"/*.command "$DIR"/tools/*.sh 2>/dev/null

# 3. 以前在别的文件夹装过：先停掉正在运行的旧版本，再问要不要把旧的阅读数据（data 文件夹）复制过来
OLD1=$(/usr/libexec/PlistBuddy -c "Print :WorkingDirectory" "$HOME/Library/LaunchAgents/com.focusreader.server.plist" 2>/dev/null)
OLD2=$(grep -m1 '^DIR="' "$HOME/Applications/Focus Reader.app/Contents/MacOS/FocusReader" 2>/dev/null | cut -d'"' -f2)
if [ -n "$OLD1$OLD2" ]; then
  launchctl bootout "gui/$(id -u)/com.focusreader.server" 2>/dev/null
  OLDPID=$(lsof -ti tcp:8765 -sTCP:LISTEN 2>/dev/null)
  if [ -n "$OLDPID" ] && ps -o command= -p "$OLDPID" | grep -q "server.mjs"; then kill "$OLDPID"; sleep 1; fi
  FR_UI_LANG="$UI_LANG" node "$DIR/tools/migrate-data.mjs" "$DIR" "$OLD1" "$OLD2"
fi

# 4. 依赖
say "$(t "正在安装依赖（第一次约 1 分钟，需要联网）…" "Installing dependencies (about a minute the first time; needs internet)…")"
npm install --no-audit --no-fund || { echo "$(t "依赖安装失败，请检查网络后重试。" "Installing dependencies failed. Check your connection and try again.")"; pause_exit 1; }

# 5. 登录后自动运行
say "$(t "设为登录后自动运行…" "Starting Focus Reader at login…")"
NO_OPEN=1 "$DIR/Mac-Enable-Autostart.command" < /dev/null || pause_exit 1

# 6. 应用程序里的 Focus Reader（可拖到程序坞）
say "$(t "生成应用图标…" "Creating the app…")"
"$DIR/tools/make-app.sh" || pause_exit 1

say "$(t "安装完成 🎉" "Done 🎉")"
echo "$(t "· 以后在“应用程序”里打开 Focus Reader（可以拖到程序坞），或按 ⌘空格 搜索 Focus Reader。" "· Open Focus Reader from Applications (you can drag it to the Dock), or search for it with ⌘Space.")"
echo "$(t "· 翻译和问 AI：打开设置 → AI 模型，登录自己的 ChatGPT / Claude 账号，或填写 API Key。" "· Translation and AI: Settings → AI models, then sign in to your ChatGPT / Claude account or enter an API key.")"
echo "$(t "· 朗读想要更自然的声音：设置 → 朗读 → 下载开源声音 Kokoro（约 350 MB）。" "· More natural read-aloud voices: Settings → Read aloud → download the open-source Kokoro voices (about 350 MB).")"
echo "$(t "· 连接 Zotero：见使用说明的“连接 Zotero”一节，插件文件在 public/focus-reader-bridge.xpi。" "· Zotero: see the guide’s Zotero section; the plugin file is public/focus-reader-bridge.xpi.")"
open "$HOME/Applications/Focus Reader.app"
open "$DIR/$(guide_file)"
pause_exit 0
