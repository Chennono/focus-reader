# Focus Reader 一键安装（Windows）：检查 Node.js、安装依赖、设为登录后自动运行、在桌面和开始菜单生成 Focus Reader 图标。
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location -LiteralPath $Root
$UiLang = switch -Wildcard ((Get-UICulture).Name) { 'zh*' { 'zh' } 'fr*' { 'fr' } default { 'en' } }
# T '中文' 'English': the message in the system language (Chinese or English)
function T($zh, $en) { if ($UiLang -eq 'zh') { $zh } else { $en } }

function Say($text) { Write-Host ''; Write-Host $text -ForegroundColor Cyan }
function Done($code) { Write-Host ''; Read-Host (T '按回车键关闭' 'Press Enter to close') | Out-Null; exit $code }

Say (T 'Focus Reader 安装' 'Installing Focus Reader')

# 1. Node.js
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) {
  Say (T '需要先安装 Node.js（免费）。' 'Node.js (free) is needed first.')
  Write-Host (T '正在打开下载页：选 LTS 版本的 Windows 安装包（.msi），一路“下一步”装好后，再双击“Windows-Install.bat”。' 'Opening the download page: choose the LTS Windows installer (.msi), click through it, then double-click Windows-Install.bat again.')
  Start-Process "$(if ($UiLang -eq 'zh') { 'https://nodejs.org/zh-cn/download' } else { 'https://nodejs.org/en/download' })"
  Done 1
}
$version = (& node.exe -v).Trim()
if ([int]($version.TrimStart('v').Split('.')[0]) -lt 20) {
  Say (T "Node.js 版本太旧（$version），需要 20 或更新的版本。" "Node.js $version is too old: version 20 or later is needed.")
  Start-Process "$(if ($UiLang -eq 'zh') { 'https://nodejs.org/zh-cn/download' } else { 'https://nodejs.org/en/download' })"
  Done 1
}
Write-Host "Node.js $version OK"

# 2. 从网上下载、解压的文件带有“来自其他计算机”的标记，解除后脚本才能正常运行
Get-ChildItem -LiteralPath $Root -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue

# 3. 以前在别的文件夹装过：先停掉正在运行的旧版本（不然要重启电脑才换成新版本），
#    再问要不要把旧的阅读数据（data 文件夹）复制过来。旧位置从以前生成的快捷方式里读。
$oldShell = New-Object -ComObject WScript.Shell
$old = @()
foreach ($lnk in @((Join-Path ([Environment]::GetFolderPath('Startup')) 'Focus Reader Server.lnk'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Focus Reader.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'Focus Reader.lnk'))) {
  if (Test-Path -LiteralPath $lnk) {
    $wd = $oldShell.CreateShortcut($lnk).WorkingDirectory
    if ($wd) { $old += $wd }
  }
}
if ($old.Count -gt 0) {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -like '*server.mjs*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 800
  $env:FR_UI_LANG = $UiLang
  & node.exe (Join-Path $Root 'tools\migrate-data.mjs') $Root @old
}

# 4. 依赖
Say (T '正在安装依赖（第一次约 1–2 分钟，需要联网）…' 'Installing dependencies (1–2 minutes the first time; needs internet)…')
& npm.cmd install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Say (T '依赖安装失败，请检查网络后重新双击“Windows-Install.bat”。' 'Installing dependencies failed. Check your connection and double-click Windows-Install.bat again.'); Done 1 }

# 5. 快捷方式：都通过 wscript 运行 .vbs，这样不会弹出黑色命令行窗口
$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'
$icon = Join-Path $Root 'public\icons\FocusReader.ico'
$shell = New-Object -ComObject WScript.Shell
function New-Link($linkPath, $script, $description) {
  $link = $shell.CreateShortcut($linkPath)
  $link.TargetPath = $wscript
  $link.Arguments = '"' + (Join-Path $Root $script) + '"'
  $link.WorkingDirectory = $Root
  $link.IconLocation = "$icon,0"
  $link.Description = $description
  $link.Save()
}

Say (T '设为登录后自动运行…' 'Starting Focus Reader at login…')
New-Link (Join-Path ([Environment]::GetFolderPath('Startup')) 'Focus Reader Server.lnk') 'tools\windows\server.vbs' 'Focus Reader server'

Say (T '在桌面和开始菜单生成 Focus Reader…' 'Adding Focus Reader to the desktop and Start menu…')
New-Link (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Focus Reader.lnk') 'tools\windows\open.vbs' 'Focus Reader'
New-Link (Join-Path ([Environment]::GetFolderPath('Programs')) 'Focus Reader.lnk') 'tools\windows\open.vbs' 'Focus Reader'

Say (T '安装完成' 'Done')
Write-Host (T '· 以后双击桌面上的 Focus Reader 打开（也可以在开始菜单里搜索 Focus Reader，右键可固定到任务栏）。' '· Double-click Focus Reader on the desktop to open it (or search for it in the Start menu; right-click to pin it to the taskbar).')
Write-Host (T '· 翻译和问 AI：打开设置 → AI 模型，登录自己的 ChatGPT / Claude 账号，或填写 API Key。' '· Translation and AI: Settings → AI models, then sign in to your ChatGPT / Claude account or enter an API key.')
Write-Host (T '· 朗读想要更自然的声音：设置 → 朗读 → 下载开源声音 Kokoro（约 350 MB）。' '· More natural read-aloud voices: Settings → Read aloud → download the open-source Kokoro voices (about 350 MB).')
Write-Host (T '· 连接 Zotero：见使用说明的“连接 Zotero”一节，插件文件在 public\focus-reader-bridge.xpi。' '· Zotero: see the Zotero section of the guide; the plugin file is public\focus-reader-bridge.xpi.')
Start-Process $wscript -ArgumentList ('"' + (Join-Path $Root 'tools\windows\open.vbs') + '"')
$guide = switch ($UiLang) { 'zh' { '使用说明.html' } 'fr' { 'guide.fr.html' } default { 'guide.en.html' } }
Start-Process (Join-Path $Root $guide)
Done 0
