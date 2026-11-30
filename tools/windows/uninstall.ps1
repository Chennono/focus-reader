# 关闭 Focus Reader：停止后台服务，并取消登录后自动运行（桌面图标保留，双击仍可打开）。
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Focus Reader Server.lnk'
$UiLang = switch -Wildcard ((Get-UICulture).Name) { 'zh*' { 'zh' } 'fr*' { 'fr' } default { 'en' } }
# T '中文' 'English': the message in the system language (Chinese or English)
function T($zh, $en) { if ($UiLang -eq 'zh') { $zh } else { $en } }
Remove-Item -LiteralPath $startup -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*server.mjs*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Write-Host (T '已停止 Focus Reader，并取消了登录后自动运行。以后双击桌面上的 Focus Reader 仍可打开（会临时启动服务）。' 'Focus Reader has stopped and will no longer start at login. Double-clicking Focus Reader on the desktop still opens it (starting the server for that session).')
Read-Host (T '按回车键关闭' 'Press Enter to close') | Out-Null
