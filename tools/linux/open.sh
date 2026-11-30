#!/bin/bash
# 打开 Focus Reader（Chrome / Chromium / Edge 的应用窗口，没有就用默认浏览器）；服务没运行时先在后台启动。
DIR="$(cd "$(dirname "$0")/../.." && pwd)"
URL="http://127.0.0.1:8765/"
up() { node -e "require('http').get('$URL', r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))" 2>/dev/null; }
if ! up; then
  if systemctl --user is-enabled focus-reader.service >/dev/null 2>&1; then
    systemctl --user restart focus-reader.service
  else
    mkdir -p "$DIR/data"
    (cd "$DIR" && nohup node server.mjs >> data/server.log 2>&1 &)
  fi
  for i in $(seq 1 60); do up && break; sleep 0.25; done
fi
# 已经开着阅读器窗口：拿到最前面（需要 wmctrl；没有就照旧新开）
if command -v wmctrl >/dev/null 2>&1 && wmctrl -l | grep -q "Focus Reader"; then exec wmctrl -a "Focus Reader"; fi
for b in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge microsoft-edge-stable brave-browser; do
  if command -v "$b" >/dev/null 2>&1; then exec "$b" --app="$URL"; fi
done
exec xdg-open "$URL"
