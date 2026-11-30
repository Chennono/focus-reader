#!/bin/bash
# 停止后台运行的 Focus Reader，并取消登录时自动启动。之后需要阅读时双击 Mac-Start.command 即可。
LABEL="com.focusreader.server"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
. "$(dirname "$0")/tools/lang.sh"
echo "$(t "已关闭自动启动，后台服务已停止。" "Autostart is off and the background server has stopped.")"
read -r -p "$(t "按回车键关闭…" "Press Return to close…")"
