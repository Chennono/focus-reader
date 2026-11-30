#!/bin/bash
# 让 Focus Reader 在登录 Mac 后自动在后台运行，不需要一直开着终端窗口。
# 崩溃时会自动重启；日志写在 data/server.log。关闭请双击“Mac-Disable-Autostart.command”。
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
DIR="$(pwd)"
. "$DIR/tools/lang.sh"
LABEL="com.focusreader.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
NODE="$(command -v node)"

if [ -z "$NODE" ]; then
  echo "$(t "没有找到 Node.js，请先安装：https://nodejs.org" "Node.js not found. Install it from https://nodejs.org")"
  read -r -p "$(t "按回车键关闭…" "Press Return to close…")"; exit 1
fi
# 没装过，或者更新后 package.json 里多了依赖（比如引用功能用的 citeproc）
if [ ! -d node_modules ] || [ package.json -nt node_modules/.package-lock.json ]; then
  echo "$(t "正在安装依赖…" "Installing dependencies…")"
  npm install --no-audit --no-fund || { read -r -p "$(t "安装失败，按回车键关闭…" "Install failed. Press Return to close…")"; exit 1; }
  touch node_modules/.package-lock.json 2>/dev/null
fi
mkdir -p "$HOME/Library/LaunchAgents" "$DIR/data"

# 先停掉已在运行的旧服务（包括终端里手动启动的那个）
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
OLD=$(lsof -ti tcp:8765 -sTCP:LISTEN 2>/dev/null)
if [ -n "$OLD" ] && ps -o command= -p "$OLD" | grep -q "server.mjs"; then kill "$OLD"; sleep 1; fi

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$DIR/server.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$DIR/data/server.log</string>
  <key>StandardErrorPath</key><string>$DIR/data/server.log</string>
</dict>
</plist>
EOF

launchctl bootstrap "gui/$(id -u)" "$PLIST"
for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -s -o /dev/null http://127.0.0.1:8765/; then
    echo "$(t "已开启：Focus Reader 会在每次登录后自动在后台运行。" "Done: Focus Reader now runs in the background after every login.")"
    echo "$(t "阅读地址：http://127.0.0.1:8765/  （现在可以关掉这个窗口）" "Reader address: http://127.0.0.1:8765/  (you can close this window now)")"
    [ -z "$NO_OPEN" ] && open "http://127.0.0.1:8765/"
    exit 0
  fi
  sleep 1
done
echo "$(t "服务没有启动成功，最近的日志：" "The server did not start. Recent log:")"
tail -20 "$DIR/data/server.log"
read -r -p "$(t "按回车键关闭…" "Press Return to close…")"
