# Focus Reader 技术说明

[English](DEVELOPMENT.md) · 中文 · [返回 README](../README.zh-CN.md)

这份文档写给想了解实现细节、修改代码或写扩展的人。普通使用请看 [README](../README.zh-CN.md) 和下载文件夹里的 `使用说明.html`。



一个仿 Apple Books 风格的本地 PDF 阅读器，专为精读英文论文设计。

- **聚焦当前句**：用线框框住正在读的句子（跨行、从行中间开始都贴合句子形状），其余内容淡出；也可切换为逐行。↑↓ / 点击 / 触摸板切换；自动播放按阅读速度逐句滚动。能识别双栏排版并按正确顺序阅读，自动跳过页眉页脚和图表小字。
- **智能目录**：PDF 没有书签时按编号、常见章节名、字号、粗斜体 / 小型大写字体提取各级标题（去掉页眉页脚、脚注、图表标题），可让 AI 整理层级（js/toc.js）。
- **夜间模式**：原色 / 纸张 / 安静 / 夜间四种主题，可跟随系统。
- **长按查询**：长按或选中文字弹出菜单 →「翻译」在卡片里给出释义和语境解释；「问 AI」打开侧栏并自动带上原文和上下文，可选模型和思考强度。
- **无需 API**：可直接用 Claude Pro / Max 或 ChatGPT 订阅回答（通过本机的 Claude Code / Codex），登录一次即可。
- **标注**：8 色高亮（与 Zotero 7 一致）、下划线、评论、便签，右键打开标记栏；每篇文献可自定义颜色含义；侧栏可汇总所有文献（含 Zotero 群组）的标注；⌘S 写入 PDF（真正的 PDF 注释，Preview / Acrobat / Zotero 都能看到）。
- **笔记本与分类**：右侧笔记本（⌘E）用 Markdown 写，支持 KaTeX 公式、```chart 图表、Mermaid 流程图、表格、粘贴图片，摘录原文带可跳转的出处；导出 Word（docx）、PDF（打印）、Markdown；侧栏“分类”是一棵可拖动的整理树，分类、文献、笔记互相嵌套、不限层级（data/library.json 的 nodes）。
- **触摸板手势**：双指滑一下切一行（惯性不会连跳），左右滑翻页，捏合缩放，可选橡皮筋反馈和切行提示音。
- **Zotero 联动**：浏览 / 搜索 Zotero 文献库（我的文库和群组文库）直接打开；安装桥接插件后可在 Zotero 右键打开，标注与 Zotero 双向同步，还能给缺 PDF 的条目直接添加 PDF。
- **引用**：citeproc-js + 官方 CSL 样式（APA、MLA、芝加哥、Harvard、IEEE、Vancouver、Nature、ASA、QJE、GB/T 7714、ISO 690 等），自动认出文献（Zotero / PDF 里的 DOI / Crossref 按题目），参考文献条目和各种文中引用一键复制（富文本），页码自动换成期刊页码；⌘⇧C 复制本篇条目，选中原文按 Q 复制“引文 +（作者, 年份, 页码）”；导出 BibTeX / RIS / CSL-JSON；分类、笔记、书库右键都能出参考文献列表。
- **它引用的文献**：从 PDF 末尾拆出参考文献列表，并和 Crossref / OpenAlex 对上，标出正文里引用的位置（点击跳转）和已在 Zotero 里的文献，可批量识别、按任意格式复制或导出。
- **本地文件**：书库里直接浏览本地文件夹（比系统对话框快）、整个文件夹导入分类或 Zotero（子文件夹 → 子分类）、一批 PDF 复制到文件夹、右键改名 / 在文件夹中显示 / 删除阅读记录；改名后阅读进度、标注、分类、笔记关联、引用信息都跟着走（files-local.mjs）。
- **阅读状态**：未读 / 在读 / 已读，做标注或写这篇的笔记时自动在读（只打开不算）、读到最后一页提示已读，书库按状态列出，带作者、年份、期刊和期刊排名（/api/docmeta：Zotero 条目信息，其次引用里认出的 CSL）（js/status.js）。
- **界面**：侧栏、笔记本、问 AI 拖边调宽，笔记分栏上下拖；窗口变窄（分屏）自动缩放，很窄时面板浮在页面上（js/resize.js）。
- **笔记**：思维导图视图（markmap，标题和列表 → 导图，AI 生成导图，导出 SVG）、AI 润色选中的文字（带改动对比）。
- **期刊指标与排名**：OpenAlex 的 2 年平均被引、h 指数等（自动、缓存 30 天）；导入 SJR CSV（Q1–Q4）或任意等级 CSV（CNRS、ABS、CSSCI…）；在引用卡片、Zotero 列表、参考文献列表显示徽章，可按分区 / 被引筛选和排序；详情里链接 JCR、SJR、Scopus、中科院分区、LetPub 等（journals-local.mjs、js/journals.js）。
- **按作者、年份找文献**：书库的 Zotero 搜索先用 parseAuthorYear 去掉引用写法里的标点、et al.、and/&，再交给 Zotero 快速搜索；「🌐 联网找」（js/websearch.js → /api/cite/search → cite-local.mjs 的 searchWorks）同时查 OpenAlex（raw_author_name 筛选 + 关键词搜索）和 Crossref，要求每个词都对上作者的姓或题目，按第一作者 / 作者 / 被引排序；「加入 Zotero」走插件 1.0.6 的 /add-item。
- **问 AI 上传本地文件**：📎 文件 / 拖到面板；PDF 用 pdf.js 在浏览器里取文字（doctext.js 的 pdfText），纯文本按 UTF-8（失败按 GB18030）解码，docx / pptx / xlsx / odt / epub / rtf / html 由 extract-local.mjs（自带 zip 读取，无第三方依赖）经 /api/ai/extract 取文字；作为 kind:'file' 的资料放进系统提示。
- **手机版**：mobile-local.mjs（设置 → 手机 打开后在 0.0.0.0:8766 起 HTTPS 服务，openssl 生成自签名证书，IP 变了重新生成；6 位配对码换长期设备 Cookie，只存哈希；未配对只能看配对页；/api/config、/api/mobile/* 等只在电脑上）。public/m/（index.html、m.js、m.css、reflow.js）：书库、PDF 文字重排（按行聚合、双栏、页眉页脚、分段、连字符）、原版页面、长按单词翻译（Intl.Segmenter 取词 / 句）、摘录到笔记、笔记编辑；阅读位置用 /api/state/position（anchor: 页 + 比例，电脑也认）。电脑端把翻译模型等通过 /api/mobile/prefs 同步给手机。
- **手机聚焦**：m.js“聚焦阅读”一节：Intl.Segmenter 分句（合并 et al. / e.g. / 首字母缩写 / 小写开头的碎片），逐行模式用 Intl.Segmenter 按词取 getClientRects 分行（断字拆开的词按字找换行点；按宽度 / 字号 / 行距缓存），当前句 / 行包进 span.f-cur（文字恢复清楚）并在 .rd 里画绝对定位的橙色框（一行用 div 可滑动，多行用 SVG 轮廓，换栏分段；聚焦时关掉自动断字，包 span 不会改变分行；不用 CSS Highlight API，兼容 iOS 17.2 以前）、其余文字用 color-mix 变淡，不改 DOM；点击前进 / 后退，自动播放按 wpm + 段落停顿，Wake Lock 防锁屏；上下滚动把句子保持在屏幕上三分之一，左右翻页时句子出页就 turnPage。
- **手机离线**：public/m/offline.js（IndexedDB focus-reader-m：docs 存 PDF 字节、标注、智能重排、目录、位置，pinned = 手动下载，自动留最近 15 篇；kv 存列表 / 笔记缓存；outbox 存离线改动，连上后按顺序补发，同一条整条覆盖的保存只留最后一次）；public/m/sw.js（Service Worker，页面和脚本网络优先 3 秒超时回退缓存，/vendor/ 缓存优先，/api/ 不经过）。iOS 只在正规证书下注册 Service Worker：mobile-local.mjs 用 `tailscale cert` 取 *.ts.net 的证书（Tailscale 后台需开启 HTTPS），通过 SNI 按访问的名字选证书，没开时设置页提示。
- **手机标注同步**：手机高亮存进 state.annotations（fromPhone: true，rects 由 pdf.js 文字位置算出、PDF 坐标），/api/state/annotations PATCH 增删改；/api/state PUT 合并保留电脑还没拿到的手机标注、phoneRemoved 防止复活；电脑窗口获得焦点时 syncPhoneAnnotations 拉取，打开 Zotero 文献时照常推送到 Zotero。
- **语音备忘**：js/voicememo.js（MediaRecorder + SpeechRecognition 转写，存 /api/notes-assets，笔记里是 <audio>；notes-assets 支持 Range）。
- **统一的文献行、多选**：js/docmeta.js（/api/docmeta + 期刊徽章，最近阅读 / 阅读状态 / 矩阵共用）；最近阅读按题目去重；js/selectbar.js（悬停按钮、⌘ / ⇧ 多选、批量操作条）。
- **界面语言（中文 / English / Français）**：public/js/i18n.js（`t` 导入为 `__`：`__('保存')`、模板用 ``__`共 ${n} 篇` ``；键是中文原文，模板里的 `${…}` 写成 `{0}`、`{1}`），翻译表在 public/i18n/en.json、fr.json，电脑和手机共用。每台设备第一次打开时全屏选语言（存在 localStorage 'fr.lang'），之后在 设置 → 阅读 → 界面语言（手机在 Aa 里）改。服务器的提示用 i18n-server.mjs：请求带 x-reader-lang，`withLang` + AsyncLocalStorage 让同一个 `__` 按请求的语言翻译；文件顶部定义的文字（模型名、引用格式名、声音性别）写成 getter，每次读取时再翻译。服务器传来的、已经拼好的错误信息在 util.api 里用 `tr()` 按模板匹配翻译。Zotero 设成中文时的作者摘要（“A和B”“A 等”）在 send() 里换成 and / et al.。使用说明有三份：使用说明.html（中文）、guide.en.html、guide.fr.html，/guide?lang=… 按界面语言给（没带 lang 时看浏览器语言）；改说明时三份一起改。**新增界面文字**：照常写中文并包上 `__()`，再在 en.json、fr.json 各加一条（没加的会显示中文原文）。AI 提示词、识别章节标题用的中文词表、期刊排名表的中文列名不要包。
- **手机上的 AI key**：public/m/m.js 的 phoneAI / phoneStream（浏览器直接调 DeepSeek chat/completions 或 Anthropic Messages API（anthropic-dangerous-direct-browser-access），都是流式；两家都允许跨域）；streamAI({ phoneOK }) 只给翻译 / 解释用，连不上电脑（或设成“总是”）时改用手机上的 key；key 存在 IndexedDB kv 'phoneAI'。
- **手机批量下载**：public/m/m.js 的 batchSheet / runBatch / downloadOne（在读 / 未读、文献矩阵、Zotero 分类 → 逐篇存进 IndexedDB，pinned）；navigator.storage.persist() + Wake Lock。
- **文献矩阵**：js/matrix.js，数据 data/matrix.json（/api/matrix GET / PUT / PATCH 单格）；AI 按列（名字 + 说明）读全文填 JSON，ai: true 标记 AI 写的格子；导出 HTML 表格 / CSV / Markdown / 笔记。列可以有 kind（select 下拉选项 / tags 标签）和 noAI（AI 填写时跳过）；EXTRA_COLUMNS（优先级、综述任务、作者关键词、分析标签、全文状态）旧矩阵加载时补一次（m.cols2 标记）；行用 # 列的 ⠿ 拖动（HTML5 拖放）、列拖列头，按列排序会直接改 rows 顺序。
- **搜索全部**：search-local.mjs（data/fulltext/<sha1>.json 逐页全文 + 标注 + 笔记 + AI 对话），/api/fulltext、/api/fulltext/indexed、/api/search；js/search.js 打开文献后空闲时建索引（doctext.js 的 docPages），改名 / 加进 Zotero 时索引跟着换 id。
- **写作串联**：笔记摘录出处按 S.excerptCite 写成文中引用（notes.js #citeAsync，带印刷页码）；noteexport.js withCitations 导出时把《标题》出处换成引用、文末加参考文献；标注列表 ⌘ 点击挑选。
- **提示条**：js/noticebar.js（读到最后一页、新 PDF 放进分类）。
- **书库页、两种分类、⌘K**：书库（sidebar 的 library 标签，lib: true）打开时给 #app 加 lib-page，侧栏铺满盖住阅读区，左栏 libView（recent / status / cats / local）+ 右栏 Zotero，点开文献或 Esc 回到 lastPaperTab；阅读器分类可“同步到 Zotero 分类”（js/zsync.js，分类上记 zotero: { lib, key }）；工具栏分“阅读 / 研究 / 更多”三组，写入 PDF、数据库检索收进 ⋯；⌘K 命令面板 js/palette.js（功能 + 文献，名字匹配优先）。
- **放进分类 / AI 推荐分类**：js/categorypick.js 的 pickCategories（右键菜单、第一次打开本地 PDF 的提示、导入文件夹都用）；library.setDocsCategories 批量改、ensureCategoryPath 建多层；AI 推荐用“翻译”模型，输入已有分类路径 + 题目 / 作者 / 期刊（/api/docmeta）+ 1～2 篇时的开头文字，输出 JSON。Zotero 列表右键区分“Zotero 分类”和“阅读器的分类”。
- **问 AI 多窗口**：/api/state 保存时按对话合并（public/js/chatmerge.js，服务器和浏览器共用）：只比较提问序列，更长的覆盖更短的，分叉的另存为 `id~hash`；deletedChats 记录删除；窗口获得焦点或打开历史时 syncFromServer。
- **问 AI 多对话**：每篇文献保存多个对话（state 里的 chats / chatId，最多 30 个，每个 80 条；旧的 chat 字段自动转成第一个对话），＋ 开新对话，🕘 历史对话里切换、删除。
- **问 AI 看图**：上传 / 粘贴 / 拖入图片，或在 PDF 上框选区域按高清截图（js/snip.js）；图片随对话发给模型（API 用图片内容块；Claude Code 用 stream-json 输入；Codex 用 --image），追问时之前的图仍然带上（订阅最多 6 张）。
- **问 AI 多份资料**：勾选多篇文献 / 笔记 / 整个分类，后台读全文后一起提问（js/doctext.js）。
- **数据库检索**：Google Scholar、Web of Science、Scopus、JSTOR、SSRN、NBER、RePEc、知网、万方、Cairn、Persée、HAL、PubMed、arXiv 等（js/databases.js；Web of Science 和知网的检索链接格式来自社区资料，网站改版后可能要更新）。
- **生词本**：点生词跳回原文位置。
- **时间信息**：书库显示 Zotero 条目的修改时间和最近阅读时间，目录页顶部显示文件修改 / 加入 Zotero / 上次阅读时间；标注和笔记都显示添加、修改时间，标注可按时间分组。
- **扫描版识别文字（OCR）**：没有文字层的页一键识别（macOS 自带的 Vision，离线，支持英、法、中等），识别结果当作文字层，聚焦、朗读、翻译、高亮都能用；可把文字以隐形文字层写进 PDF（像 OCRmyPDF 那样），在预览、Zotero 里可搜索。
- **扩展**：`extensions/` 下放 JS 文件即可扩展。自带「朗读」（自动识别原文语言并选对应声音；可在设置里下载开源离线声音 Kokoro，由 sherpa-onnx 在本机合成）「英文词典」「生词本」。

所有参数都可在 设置（⌘,）或「Aa」面板里调。完整的图文步骤见 **`使用说明.html`**（双击打开，或在阅读器里访问 <http://127.0.0.1:8765/guide>）。

## 启动

**一键安装：**

| 系统 | 怎么装 | 装好后 |
| --- | --- | --- |
| macOS | 在 `Mac-Install.command` 上右键 → 打开 | LaunchAgent 登录后自动运行；`~/Applications/Focus Reader.app` |
| Windows 10 / 11 | 解压后双击 `Windows-Install.bat`（PowerShell 脚本 `tools/windows/install.ps1`） | “启动”文件夹里的快捷方式登录后无窗口运行服务；桌面 / 开始菜单的 Focus Reader 用 Edge 应用窗口打开 |
| Linux | `bash Linux-Install.sh` | systemd 用户服务（或桌面自启）；应用菜单里的 Focus Reader |

安装脚本都会检查 Node.js 20+、`npm install`、设为登录后自动运行并生成带图标的入口。关闭自动运行：`Mac-Disable-Autostart.command` / `Windows-Disable-Autostart.bat` / `Linux-Disable-Autostart.sh`。

**分享给别人：** 运行 `tools/make-package.sh`，会在项目上一级生成 `FocusReader-版本号.zip`（三个系统共用；不含 `data` 里的个人设置、密钥和阅读记录，也不含 `node_modules`）。对方解压后按上表运行对应的安装脚本即可。

**各系统的差异：** 打开 / 保存对话框（macOS AppleScript、Windows PowerShell、Linux zenity / kdialog）；扫描页识别（macOS Vision、其他系统 Tesseract.js）；朗读的开源声音 Kokoro 三个系统都能用（sherpa-onnx 自带各平台的原生模块）。

需要 Node.js 20+。

```bash
cd focus-reader
npm install
npm start
```

然后打开 <http://127.0.0.1:8765/>。macOS 上也可以直接双击 `Mac-Start.command`，Windows 上双击 `Windows-Start.bat`。

**macOS 开机自动运行。** 双击 `Mac-Enable-Autostart.command`，阅读器会作为 macOS 后台登录项（LaunchAgent `com.focusreader.server`）在每次登录后自动运行、崩溃自动重启，不需要开着终端；日志在 `data/server.log`。双击 `Mac-Disable-Autostart.command` 即可撤销。

**macOS 放进程序坞。** `~/Applications/Focus Reader.app`（由 `tools/make-app.sh` 生成，图标由 `tools/make-icons.py` 绘制）点一下就用 Chrome 应用窗口打开阅读器，服务没运行时会先启动它；拖到程序坞即可，也能用聚焦搜索打开。页面同时带有 Web App 清单，Chrome 可“安装”为独立应用，Safari 可“添加到程序坞”。

## 发布新版本

1. 改 `package.json` 里的 `"version"`（比如 `1.0.1`）并提交。
2. 推送同名标签：`git tag v1.0.1 && git push origin v1.0.1`。
3. GitHub 的 “Release” 流程会打出 `FocusReader-macOS.zip`、`FocusReader-Windows.zip`、`FocusReader-Linux.zip`，把 Linux 包解压后重新安装测试一遍，再发布。README 里的下载链接指向 `releases/latest/download/…`，会自动变成最新版。发布时还会附上 `SHA256SUMS.txt`：阅读器里的自动更新（`update-local.mjs`）校验不通过就不安装；被替换的旧文件备份到 `data/update-backup-版本号/`；依赖有变化时跑 `npm install`；最后重启服务。带 `.git` 的源码文件夹不会自动更新。本地测试更新：让 `FOCUS_READER_UPDATE_URL` 指向一个和 GitHub “latest release” 接口格式一样的 JSON。

本地打包：`tools/make-package.sh [输出目录] [all|macOS|Windows|Linux]`，带系统名时只保留那个系统的安装脚本。

## 配置 AI

设置 → **AI 模型**：

- **Claude 订阅（无需 API）**：直接用你的 Claude Pro / Max 套餐回答，计入套餐用量。它调用本机的 Claude Code（Claude 桌面版自带，也可以用 `curl -fsSL https://claude.ai/install.sh | bash` 单独安装），会自动找到。第一次在这里点「登录 Claude 账号」，在浏览器里授权一次即可（也可以在终端运行 `claude auth login`）。模型填 `opus` / `sonnet` / `haiku` / `fable` 这类别名，会自动用对应系列的最新版本。没有配置 API Key 时，问 AI 和翻译默认就用它（opus / haiku）。每次请求要启动一次命令行，会比直连 API 多 1–2 秒。
- **ChatGPT 订阅（无需 API）**：用你的 ChatGPT 套餐回答。它调用 ChatGPT 桌面版自带的 Codex 命令行（也找得到 `npm i -g @openai/codex` 装的版本），会自动找到；在 ChatGPT 桌面版里登录过 Codex 就直接可用，否则点「登录 ChatGPT 账号」。模型列表读自 Codex 的模型缓存。回答整段返回，不逐字显示。
- **Anthropic API**：填 API Key（或在启动前设置环境变量 `ANTHROPIC_API_KEY`）。默认问 AI 用 `claude-opus-5-5`，翻译用 `claude-haiku-5-5`。对 Opus 5.5 / Sonnet 5.5 / Fable 会自动开启服务端 fallback：如果模型的安全分类器拒答，请求会改由推荐模型完成，面板中会提示。
- **OpenAI / DeepSeek / 通义千问 / Kimi / Gemini / OpenRouter / Ollama / 自定义 OpenAI 兼容接口**：填 Key 和 Base URL，模型列表可自由修改（逗号分隔）。
- 思考强度：自动 / 关闭 / 低 / 中 / 高 / 很高 / 最高，会映射到各家接口的对应参数。

密钥只保存在本机 `data/config.json`（权限 600），不会发到浏览器。

## 常用操作

| 操作 | Mac | Windows / Linux |
|---|---|---|
| 开关聚焦 | `F` 或工具栏 ◎ | 同左 |
| 逐句 / 逐行切换 | `L`，或底部栏的「句 \| 行」 | 同左 |
| 上 / 下一句（逐行时为行） | `↑` `↓`（或 `K` `J`）、点击、触摸板上下滑 | 同左 |
| 上 / 下一页 | `←` `→`、触摸板左右滑 | 同左 |
| 自动播放 | `空格`；`[` `]` 调速 | 同左 |
| 自由滚动 | 聚焦模式下按住 `⌥` 再滑动 | 按住 `Alt` 再滑动 |
| 缩放 | `⌘+` / `⌘−`、触摸板捏合 | `Ctrl+` / `Ctrl−` |
| 高亮 / 下划线 / 评论 | 选中文字后点菜单，或按 `H` / `U` / `C` | 同左 |
| 翻译 / 问 AI | 选中后点菜单，或按 `T` / `A`；也可以长按单词 | 同左 |
| 便签 | `N` 后点击页面 | 同左 |
| 保存标注 | `⌘S` 写入 PDF（首次会在 `data/backups` 备份原文件）；`⇧⌘S` 另存为 | `Ctrl+S`；`Ctrl+Shift+S` 另存为 |
| 打开 PDF · 侧栏 · 笔记本 · 问 AI · 设置 | `⌘O` · `⌘B` · `⌘E` · `⌘J` · `⌘,` | `Ctrl+O` · `Ctrl+B` · `Ctrl+E` · `Ctrl+J` · `Ctrl+,` |
| 搜索命令和文献 | `⌘K` | `Ctrl+K` |
| 夜间模式 | `D` | 同左 |

完整列表见 设置 → 快捷键（在 Windows / Linux 上自动显示为 Ctrl）。

## Zotero 联动

1. **开启本地 API**：Zotero 7 → 设置 → 高级 → 勾选「允许此计算机上的其他应用程序与 Zotero 通信」。之后在侧栏「书库」里就能搜索、按分类浏览并打开文献，Zotero 里已有的标注会以只读方式显示。
2. **安装桥接插件（推荐，适配 Zotero 7～10，1.0.7 起自动更新）**：Zotero → 工具 → 插件 → 齿轮 →「从文件安装插件…」，选择 `public/focus-reader-bridge.xpi`（装过旧版请先移除）（也可在阅读器 设置 → Zotero 联动 里下载）。安装后：
   - 条目右键菜单出现「在 Focus Reader 中阅读」；
   - 在阅读器里新建 / 修改 / 删除标注，会实时写回 Zotero（就是 Zotero 原生标注，Zotero 自带阅读器里也能看到和编辑）；
   - 标注列表可「存为 Zotero 笔记」；
   - 右键打开也支持群组文献库里的条目；
   - 侧栏「书库」里没有 PDF 的条目显示「＋ PDF」：选择或拖入一个 PDF，会作为附件存进 Zotero（需要插件 1.0.4+）；「找 PDF」在 OpenAlex / Semantic Scholar 找开放获取版本下载后加成附件，或让 Zotero 自己找（1.0.5）。
   - 1.0.6：/focus-reader/add-item，用 CSL-JSON 建条目（按 DOI 去重），可选 addAvailableFile 找 PDF；配合「🌐 联网找」。
   - 1.0.5：改 PDF 文件名和 Zotero 标题、把本地 PDF 加进 Zotero（用已认出的 CSL 信息建条目，或让 Zotero 识别）、新建 / 改名 / 删除 / 移动 Zotero 分类、把文献拖到分类上移动（⌥ 复制）。
3. 没装插件时，`⌘S` 会把新标注写进 Zotero 存储目录里的 PDF 文件，Zotero 会把它们显示为外部标注。

插件 1.0.7 起会自己更新：Zotero 定期读取 GitHub 上的 `zotero-plugin/updates.json`，从仓库的 Releases 下载新版。设置 → Zotero 联动里，已装的插件比阅读器附带的旧时会提示。

插件源码在 `zotero-plugin/`。发布新版：`node tools/release-plugin.mjs 1.0.8`（改版本号、更新 updates.json、重新打包 public/focus-reader-bridge.xpi），提交后推送标签 `plugin-v1.0.8`，GitHub 的 “Zotero plugin release” 流程会自动发布。只改了插件代码、不发新版本时，已装的插件不会变。

## 编写扩展

在 `extensions/` 新建一个 `.js` 文件：

```js
export default {
  id: 'my-ext',
  name: '我的扩展',
  description: '说明文字',
  activate(api) {
    api.addSelectionAction({ label: '搜索', icon: 'link', run: (ctx) => window.open(`https://scholar.google.com/scholar?q=${encodeURIComponent(ctx.text)}`) });
    api.on('linechange', ({ line }) => console.log(line.text));
  },
};
```

可用接口：

- `addSelectionAction({ label, icon, run(ctx) })`：选区菜单项，`ctx` 含 `text`、`context`、`page`、`anchor`、`showCard()`
- `addToolbarButton({ title, icon, onClick })`、`addPanel({ id, label, render(box) })`、`addCommand({ key, run })`
- `on(event, fn)`：`linechange`、`autoplay`、`autoplay:line`（返回 Promise 可接管这一行的停留时间，朗读扩展就是这样做的）、`document:open`、`annotations:change`、`focus`
- `ai.complete({ prompt, system, model, effort })`、`speech.speak(text)`（按原文语言朗读，读完 resolve）/ `speech.prefetch(text)`（提前合成，开源声音用）/ `speech.stop()`、`peekNextLine()`（下一句 / 下一行，不移动）、`storage.get/set`、`settings.get/set`、`ui.toast / ui.h`
- `getDocument()`、`getCurrentLine()`、`viewer`、`focus`

刷新页面加载新扩展；在 设置 → 扩展 里可开关。

## 目录

```
server.mjs            本地服务：静态文件、PDF 读写、AI 代理、Zotero 桥接
ocr-local.mjs         文字识别：macOS 调用 tools/ocr.js（Vision），其他系统用 tesseract.js；缓存结果；用无字形字体把文字写进 PDF
extract-local.mjs     问 AI 上传文件的文字提取（Word / PPT / Excel / OpenDocument / EPUB / RTF / HTML）
notes-local.mjs       笔记（data/notes/）、笔记图片、整理树（data/library.json：分类 + 节点树，旧格式自动转换并备份）
cite-local.mjs        引用：citeproc-js 排版（citation-styles/ 里的 CSL 样式）、DOI / Crossref / OpenAlex 查询（限速排队）、BibTeX / RIS 导出；data/cite/ 存确认过的文献信息和 DOI 缓存
citation-styles/      CSL 样式和语言文件（CC BY-SA 3.0，来源见里面的 README）
tools/windows/        Windows 安装脚本、后台服务和打开窗口的 .vbs
tools/linux/          Linux 打开窗口的脚本
tts-local.mjs         开源离线朗读：下载 Kokoro 模型、排队合成、英文数字转单词（在 tts-worker.cjs 子进程里合成）
public/               前端（index.html、css/、js/）
  js/lines.js         行识别与双栏阅读顺序
  js/focus.js         聚焦遮罩与线框、逐句 / 逐行导航、自动播放
  js/sentences.js     句子切分（处理 Fig.、et al. 等缩写）
  js/speech.js        朗读：语言识别与声音选择（系统声音 + 开源声音）
  js/ocr.js           扫描页识别：渲染页面、把识别结果换算成文字层
  js/notes.js         笔记本面板；js/charts.js 图表与 Mermaid；js/noteexport.js 导出 Word / PDF / Markdown
  js/library.js       分类；js/collections.js 全部文献的标注、分类面板
  js/cite.js          引用面板：认出文献、各种格式和文中引用、它引用的文献、快速复制；js/refs.js 从 PDF 拆参考文献列表、找正文引用位置
  js/gestures.js      触摸板手势
  js/pdfio.js         用 pdf-lib 读写 PDF 注释
extensions/           扩展
zotero-plugin/        Zotero 桥接插件源码
data/                 运行时数据：配置、阅读进度与标注、备份、下载的开源声音（已加入 .gitignore）
```

## 期刊排名的适用范围

Focus Reader 是为**经济学、管理学和社会学**研究做的，期刊排名功能也是用这些学科的表配置和测试的：SJR、HCERES 经管类期刊表（2021）、AERES 社会学期刊表（2013）。

**仓库里不附带任何排名表**（作者自己导入的表在个人的 `data/journals/` 里，不会上传）。装好后自动就有的是：

- **OpenAlex 指标，所有学科都有**：2 年平均被引（算法同影响因子）、h 指数、是否开放获取、出版社，自动获取，缓存 30 天。
- **官方查询链接**：期刊详情里有 JCR / Master Journal List、SJR、Scopus CiteScore、中科院分区等。JCR 官方影响因子和中科院分区需要学校订阅，不能自动获取。

要分区或等级，请**下载自己学科的排名表**，以 CSV 导入（书库 Zotero 列表上方的列表按钮，或期刊详情里的“管理排名表…”）：

- **SJR**（全学科、免费、推荐）：在 [scimagojr.com](https://www.scimagojr.com/journalrank.php) 点 “Download data”，自动识别 Q1–Q4。
- **其他任何表**（其他学科的 CNRS / HCERES 表、ABS / AJG、FT50、UTD24、CSSCI、学校的分级目录……）：只要 CSV 里有期刊名或 ISSN 一列、等级一列即可；表头写 `title`、`journal`、`titre`、`期刊`、`刊名`、`issn`、`rank`、`rating`、`rang`、`catégorie`、`quartile`、`AJG`、`等级`、`分区`、`级别` 等都能认出。

## 说明与限制

- 服务只监听 127.0.0.1，接口需要页面内的令牌，并校验 Host，其他网站无法调用。
- 阅读进度、标注、AI 对话会自动保存在 `data/state/`；写入 PDF 是单独的一步（⌘S）。
- 扫描版 PDF 需要先点“识别文字”（OCR：macOS 用 Vision，Windows / Linux 用 Tesseract.js，第一次下载约 9 MB 语言数据到 `data/ocr-lang/`）；识别结果缓存在 `data/ocr/`，写入 PDF 前原文件备份到 `data/backups/`。
- 加密的 PDF 可能无法写入标注，标注仍保存在阅读器里。
- 打开 / 保存对话框使用系统原生面板（Linux 需要 zenity 或 kdialog）；没有时退回到浏览器的上传 / 下载。
