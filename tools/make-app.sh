#!/bin/bash
# 在“应用程序”文件夹里生成 Focus Reader.app：点一下就打开阅读器（独立窗口，没有标签页和地址栏），
# 后台服务没在运行时会先把它启动。可以拖到程序坞，也能用聚焦搜索（⌘ 空格）找到。
# 移动了 Focus Reader 文件夹后重新运行本脚本即可。
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP="$HOME/Applications/Focus Reader.app"

[ -f "$DIR/public/icons/FocusReader.icns" ] || python3 "$DIR/tools/make-icons.py"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$DIR/public/icons/FocusReader.icns" "$APP/Contents/Resources/FocusReader.icns"

cat > "$APP/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Focus Reader</string>
  <key>CFBundleDisplayName</key><string>Focus Reader</string>
  <key>CFBundleIdentifier</key><string>com.focusreader.launcher</string>
  <key>CFBundleExecutable</key><string>FocusReader</string>
  <key>CFBundleIconFile</key><string>FocusReader</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppleEventsUsageDescription</key><string>Focus Reader brings its already open window to the front instead of opening a new one. 打开阅读器时，把已经开着的窗口拿到最前面，而不是再开一个。</string>
</dict>
</plist>
EOF

cat > "$APP/Contents/MacOS/FocusReader" <<EOF
#!/bin/bash
DIR="$DIR"
EOF
cat >> "$APP/Contents/MacOS/FocusReader" <<'EOF'
URL="http://127.0.0.1:8765/"
LABEL="com.focusreader.server"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
up() { curl -s -o /dev/null --max-time 1 "$URL"; }

# 后台服务没在运行：开了自动启动就让 launchd 拉起，否则直接在后台启动一份
if ! up; then
  if [ -f "$HOME/Library/LaunchAgents/$LABEL.plist" ]; then
    launchctl kickstart -k "gui/$(id -u)/$LABEL" 2>/dev/null || launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/$LABEL.plist"
  else
    mkdir -p "$DIR/data"
    (cd "$DIR" && nohup node server.mjs >> data/server.log 2>&1 &)
  fi
  for i in $(seq 1 40); do up && break; sleep 0.25; done
fi

# 已经开着阅读器窗口：把那个窗口拿到最前面，不再新开一个
# （第一次会弹出“Focus Reader 想要控制 Google Chrome”，点“好”；点了“不允许”就照旧新开窗口）
focus_existing() {
  osascript 2>>"$DIR/data/launcher.log" <<'AS'
if application "Google Chrome" is not running then return "no"
tell application "Google Chrome"
  repeat with w in windows
    set i to 0
    repeat with t in tabs of w
      set i to i + 1
      if (URL of t) starts with "http://127.0.0.1:8765" then
        if minimized of w then set minimized of w to false
        set active tab index of w to i
        set index of w to 1
        activate
        return "yes"
      end if
    end repeat
  end repeat
end tell
return "no"
AS
}

# 有 Chrome 就用应用窗口打开，否则用默认浏览器
if [ -d "/Applications/Google Chrome.app" ]; then
  R="$(focus_existing)"; echo "$(date "+%F %T") focus_existing: ${R:-error}" >> "$DIR/data/launcher.log"
  [ "$R" = "yes" ] && exit 0
  open -na "Google Chrome" --args --app="$URL"
else
  open "$URL"
fi
EOF
chmod +x "$APP/Contents/MacOS/FocusReader"
touch "$APP"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" 2>/dev/null || true
echo "已生成：$APP"
