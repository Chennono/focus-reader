#!/bin/bash
# 停止 Focus Reader，并取消登录后自动运行（应用菜单里的图标保留，打开时会临时启动服务）。
systemctl --user disable --now focus-reader.service 2>/dev/null
rm -f ~/.config/autostart/focus-reader-server.desktop
pkill -f "node .*server.mjs" 2>/dev/null
. "$(dirname "$0")/tools/lang.sh"
echo "$(t "已停止 Focus Reader，并取消了登录后自动运行。" "Focus Reader has stopped and will no longer start at login.")"
