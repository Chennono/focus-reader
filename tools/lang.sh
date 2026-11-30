# Sourced by the macOS / Linux scripts: picks Chinese or English for their messages from the
# system language, and which user guide to open (Chinese, French or English).
_l=""
[ "$(uname)" = Darwin ] && _l=$(defaults read -g AppleLanguages 2>/dev/null | sed -n 2p | tr -d ' ",')
[ -z "$_l" ] && _l="${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}}"
case "$_l" in zh*) UI_LANG=zh ;; fr*) UI_LANG=fr ;; *) UI_LANG=en ;; esac
# t "中文" "English": prints the message in the chosen language
t() { if [ "$UI_LANG" = zh ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
guide_file() { case "$UI_LANG" in zh) echo "使用说明.html" ;; fr) echo "guide.fr.html" ;; *) echo "guide.en.html" ;; esac; }
node_url() { if [ "$UI_LANG" = zh ]; then echo "https://nodejs.org/zh-cn/download"; else echo "https://nodejs.org/en/download"; fi; }
