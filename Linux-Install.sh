#!/bin/bash
# Focus Reader 一键安装（Linux）：安装依赖、设为登录后自动运行、在应用菜单里生成 Focus Reader。
# 用法：在终端里运行 bash Linux-Install.sh
cd "$(dirname "$0")"
DIR="$(pwd)"
. "$DIR/tools/lang.sh"
say() { printf '\n\033[1m%s\033[0m\n' "$1"; }

say "$(t "Focus Reader 安装" "Installing Focus Reader")"
if ! command -v node >/dev/null 2>&1; then
  say "$(t "需要先安装 Node.js 20 或更新版本：$(node_url) （或用系统的包管理器，如 sudo apt install nodejs npm）" "Node.js 20 or later is needed first: $(node_url) (or your package manager, e.g. sudo apt install nodejs npm)")"
  exit 1
fi
MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$MAJOR" -lt 20 ]; then say "$(t "Node.js 版本太旧（$(node -v)），需要 20 或更新的版本。" "Node.js $(node -v) is too old: version 20 or later is needed.")"; exit 1; fi
echo "Node.js $(node -v) ✓"
chmod +x "$DIR"/*.sh "$DIR"/tools/linux/*.sh 2>/dev/null

# 以前在别的文件夹装过：先停掉正在运行的旧版本，再问要不要把旧的阅读数据（data 文件夹）复制过来
OLD1=$(sed -n 's/^WorkingDirectory=//p' ~/.config/systemd/user/focus-reader.service 2>/dev/null | head -1)
OLD2=$(sed -n 's|^Exec="\(.*\)/tools/linux/open.sh".*|\1|p' ~/.local/share/applications/focus-reader.desktop 2>/dev/null | head -1)
OLD3=$(sed -n "s|^Exec=sh -c 'cd \"\([^\"]*\)\".*|\1|p" ~/.config/autostart/focus-reader-server.desktop 2>/dev/null | head -1)
if [ -n "$OLD1$OLD2$OLD3" ]; then
  systemctl --user stop focus-reader.service 2>/dev/null
  pkill -f "node .*server.mjs" 2>/dev/null && sleep 1
  FR_UI_LANG="$UI_LANG" node "$DIR/tools/migrate-data.mjs" "$DIR" "$OLD1" "$OLD2" "$OLD3"
fi

say "$(t "正在安装依赖（第一次约 1–2 分钟，需要联网）…" "Installing dependencies (1–2 minutes the first time; needs internet)…")"
npm install --no-audit --no-fund || { say "$(t "依赖安装失败，请检查网络后重试。" "Installing dependencies failed. Check your connection and try again.")"; exit 1; }

NODE="$(command -v node)"
mkdir -p "$DIR/data"
say "$(t "设为登录后自动运行…" "Starting Focus Reader at login…")"
if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  mkdir -p ~/.config/systemd/user
  cat > ~/.config/systemd/user/focus-reader.service <<EOF
[Unit]
Description=Focus Reader local server

[Service]
WorkingDirectory=$DIR
ExecStart=$NODE $DIR/server.mjs
Restart=on-failure
StandardOutput=append:$DIR/data/server.log
StandardError=append:$DIR/data/server.log

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable focus-reader.service
  systemctl --user restart focus-reader.service  # 已经在运行的旧版本也换成这次安装的
else
  # 没有 systemd：用桌面环境的“开机自启”
  mkdir -p ~/.config/autostart
  cat > ~/.config/autostart/focus-reader-server.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Focus Reader server
Exec=sh -c 'cd "$DIR" && "$NODE" server.mjs >> data/server.log 2>&1'
X-GNOME-Autostart-enabled=true
NoDisplay=true
EOF
fi

say "$(t "在应用菜单里生成 Focus Reader…" "Adding Focus Reader to the application menu…")"
mkdir -p ~/.local/share/applications
cat > ~/.local/share/applications/focus-reader.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Focus Reader
Comment=PDF reader for close reading, one sentence at a time
Exec="$DIR/tools/linux/open.sh"
Icon=$DIR/public/icons/icon-512.png
Terminal=false
Categories=Office;Viewer;Education;
EOF
command -v update-desktop-database >/dev/null && update-desktop-database ~/.local/share/applications >/dev/null 2>&1

say "$(t "安装完成 🎉" "Done 🎉")"
echo "$(t "· 以后在应用菜单里打开 Focus Reader（可以固定到收藏夹 / 任务栏）。" "· Open Focus Reader from the application menu (you can pin it to favourites / the taskbar).")"
echo "$(t "· 翻译和问 AI：设置 → AI 模型，登录自己的 ChatGPT / Claude 账号，或填写 API Key。" "· Translation and AI: Settings → AI models, then sign in to your ChatGPT / Claude account or enter an API key.")"
echo "$(t "· 朗读想要更自然的声音：设置 → 朗读 → 下载开源声音 Kokoro（约 350 MB）。" "· More natural read-aloud voices: Settings → Read aloud → download the open-source Kokoro voices (about 350 MB).")"
"$DIR/tools/linux/open.sh"
