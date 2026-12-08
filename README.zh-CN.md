# Focus Reader

**一句一句地精读论文。** 本地 PDF 阅读器：框住正在读的句子、其余内容变淡，和 Zotero 双向同步，选中任何段落都能翻译或问 AI。论文和笔记都只存在你自己的电脑上。

[English](README.md) · 中文 &nbsp;|&nbsp; 界面支持中文、English、Français

<p align="center"><a href="https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-macOS.zip"><img alt="Download for macOS" src="https://img.shields.io/badge/Download-macOS-e8822a?style=for-the-badge&logo=apple&logoColor=white"></a> <a href="https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-Windows.zip"><img alt="Download for Windows" src="https://img.shields.io/badge/Download-Windows-e8822a?style=for-the-badge&logo=windows&logoColor=white"></a> <a href="https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-Linux.zip"><img alt="Download for Linux" src="https://img.shields.io/badge/Download-Linux-e8822a?style=for-the-badge&logo=linux&logoColor=white"></a><br><sub>免费开源 · 需要 <a href="https://nodejs.org/zh-cn/download">Node.js</a> 20+ · <a href="#安装">安装步骤</a> · <a href="https://github.com/Chennono/focus-reader/releases">所有版本</a></sub></p>

<p align="center"><img src="docs/images/focus.gif" alt="聚焦模式：线框一句一句往下走，其余内容变淡，中途切换到夜间模式" width="100%"></p>

## 能做什么

- **逐句聚焦**：一次读一句或一行，用键盘、点击、触摸板或自动播放往下走；能识别双栏排版。
- **翻译和问 AI**：选中单词或段落，给出结合上下文的翻译，或者直接提问。可以用 Claude / ChatGPT 订阅，也可以填 API Key（DeepSeek、OpenAI、Gemini 等）。
- **标签页**：同时打开几篇文献，像浏览器标签一样切换。
- **Zotero**：直接打开文库里的文献，标注和笔记双向同步。
- **标注和引用**：高亮、评论、便签写进 PDF；APA、芝加哥、MLA、GB/T 7714 等格式一键复制参考文献。
- **文献综述**：笔记本和文献矩阵，把多篇文献放在一起比较。重要的文献可以加星标，矩阵能按星标、关键词、阅读状态或任意一列筛选。
- **手机版**：手机上也能读，可以离线，同样的逐句聚焦；还能从手机把文献加进 Zotero（手机上的 PDF，或者按题目、DOI、链接联网找）。

<table>
<tr>
<td colspan="2"><img src="docs/images/translate.png" alt="Translation card for a selected word"><br><sub><b>翻译</b>：给出释义，并解释它在这篇论文里的意思。</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/images/ask-ai.png" alt="Ask AI panel answering a question about the selected passage"><br><sub><b>问 AI</b>：自动带上选中的原文和上下文。</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/images/matrix.png" alt="Reading matrix filtered to starred papers: three of five rows shown"><br><sub><b>文献矩阵</b>：自定义列，AI 填空白格，行和列都可以拖动排序。图里筛选出了加星标的文献（5 篇里的 3 篇）。</sub></td>
</tr>
</table>

<p align="center"><img src="docs/images/phone.png" alt="Phone version in focus mode" width="300"><br><sub><b>手机版</b>：文字重排、同样的逐句聚焦、标注同步回电脑。</sub></p>

<sub>图中的论文是为演示而写的。</sub>

## 安装

需要先装 [Node.js](https://nodejs.org/zh-cn/download) 20 或更新版本（免费，选 LTS 版）。然后下载对应系统的压缩包，解压后运行里面的安装脚本：

| | 下载 | 然后 |
| --- | --- | --- |
| **macOS** | [FocusReader-macOS.zip](https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-macOS.zip) | 在 `Mac-Install.command` 上右键 → 打开 |
| **Windows** 10 / 11 | [FocusReader-Windows.zip](https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-Windows.zip) | 双击 `Windows-Install.bat`。如果提示“无法验证发布者”，点**运行**（或**更多信息 → 仍要运行**）：脚本没有付费签名。解压前在压缩包上右键 → 属性 → 勾选“解除锁定”，就不会出现这个提示。 |
| **Linux** | [FocusReader-Linux.zip](https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-Linux.zip) | 在终端运行 `bash Linux-Install.sh` |

装好后阅读器会在登录后自动运行，点图标就能打开。发布新版本后，阅读器会提示，点一下就能自动更新（设置 → 更新）。如果把新下载的版本装在别的文件夹，安装脚本会找到旧的安装，并问要不要把旧数据复制过来。其余用法都在使用说明里：下载的文件夹中有 `使用说明.html`（另有英文版 `guide.en.html`、法文版 `guide.fr.html`），阅读器的设置里也能直接打开。

## 更多说明

<details>
<summary><b>快捷键</b></summary>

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
| 上一个 / 下一个标签 · 第 1–9 个 | `⇧⌘[` / `⇧⌘]` · `⌘1`…`⌘9` | `Ctrl+Shift+[` / `Ctrl+Shift+]` · `Ctrl+1`…`Ctrl+9` |
| 关闭当前标签 | `⌥⌘W` 或鼠标中键点标签 | `Ctrl+Alt+W` 或鼠标中键点标签 |
| 夜间模式 | `D` | 同左 |

完整列表见 设置 → 快捷键（在 Windows / Linux 上自动显示为 Ctrl）。

</details>

<details>
<summary><b>AI 模型</b></summary>

设置 → **AI 模型**：

- **Claude 订阅（无需 API）**：直接用你的 Claude Pro / Max 套餐回答，计入套餐用量。它调用本机的 Claude Code（Claude 桌面版自带，也可以用 `curl -fsSL https://claude.ai/install.sh | bash` 单独安装），会自动找到。第一次在这里点「登录 Claude 账号」，在浏览器里授权一次即可（也可以在终端运行 `claude auth login`）。模型填 `opus` / `sonnet` / `haiku` / `fable` 这类别名，会自动用对应系列的最新版本。没有配置 API Key 时，问 AI 和翻译默认就用它（opus / haiku）。每次请求要启动一次命令行，会比直连 API 多 1–2 秒。
- **ChatGPT 订阅（无需 API）**：用你的 ChatGPT 套餐回答。它调用 ChatGPT 桌面版自带的 Codex 命令行（也找得到 `npm i -g @openai/codex` 装的版本），会自动找到；在 ChatGPT 桌面版里登录过 Codex 就直接可用，否则点「登录 ChatGPT 账号」。模型列表读自 Codex 的模型缓存。回答整段返回，不逐字显示。
- **Anthropic API**：填 API Key（或在启动前设置环境变量 `ANTHROPIC_API_KEY`）。默认问 AI 用 `claude-opus-5-5`，翻译用 `claude-haiku-5-5`。对 Opus 5.5 / Sonnet 5.5 / Fable 会自动开启服务端 fallback：如果模型的安全分类器拒答，请求会改由推荐模型完成，面板中会提示。
- **OpenAI / DeepSeek / 通义千问 / Kimi / Gemini / OpenRouter / Ollama / 自定义 OpenAI 兼容接口**：填 Key 和 Base URL，模型列表可自由修改（逗号分隔）。
- 思考强度：自动 / 关闭 / 低 / 中 / 高 / 很高 / 最高，会映射到各家接口的对应参数。

密钥只保存在本机 `data/config.json`（权限 600），不会发到浏览器。

</details>

<details>
<summary><b>Zotero</b></summary>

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

</details>

<details>
<summary><b>期刊排名（为经管和社会学配置）</b></summary>

Focus Reader 是为**经济学、管理学和社会学**研究做的，期刊排名功能也是用这些学科的表配置和测试的：SJR、HCERES 经管类期刊表（2021）、AERES 社会学期刊表（2013）。

**仓库里不附带任何排名表**（作者自己导入的表在个人的 `data/journals/` 里，不会上传）。装好后自动就有的是：

- **OpenAlex 指标，所有学科都有**：2 年平均被引（算法同影响因子）、h 指数、是否开放获取、出版社，自动获取，缓存 30 天。
- **官方查询链接**：期刊详情里有 JCR / Master Journal List、SJR、Scopus CiteScore、中科院分区等。JCR 官方影响因子和中科院分区需要学校订阅，不能自动获取。

要分区或等级，请**下载自己学科的排名表**，以 CSV 导入（书库 Zotero 列表上方的列表按钮，或期刊详情里的“管理排名表…”）：

- **SJR**（全学科、免费、推荐）：在 [scimagojr.com](https://www.scimagojr.com/journalrank.php) 点 “Download data”，自动识别 Q1–Q4。
- **其他任何表**（其他学科的 CNRS / HCERES 表、ABS / AJG、FT50、UTD24、CSSCI、学校的分级目录……）：只要 CSV 里有期刊名或 ISSN 一列、等级一列即可；表头写 `title`、`journal`、`titre`、`期刊`、`刊名`、`issn`、`rank`、`rating`、`rang`、`catégorie`、`quartile`、`AJG`、`等级`、`分区`、`级别` 等都能认出。

</details>

<details>
<summary><b>隐私与限制</b></summary>

- 服务只监听 127.0.0.1，接口需要页面内的令牌，并校验 Host，其他网站无法调用。
- 阅读进度、标注、AI 对话会自动保存在 `data/state/`；写入 PDF 是单独的一步（⌘S）。
- 扫描版 PDF 需要先点“识别文字”（OCR：macOS 用 Vision，Windows / Linux 用 Tesseract.js，第一次下载约 9 MB 语言数据到 `data/ocr-lang/`）；识别结果缓存在 `data/ocr/`，写入 PDF 前原文件备份到 `data/backups/`。
- 加密的 PDF 可能无法写入标注，标注仍保存在阅读器里。
- 打开 / 保存对话框使用系统原生面板（Linux 需要 zenity 或 kdialog）；没有时退回到浏览器的上传 / 下载。

- 检查新版本：启动时和之后每 12 小时向 GitHub 的公开接口查询最新版本，不发送任何个人信息；可以在 设置 → 更新 里关掉。

</details>

<details>
<summary><b>各系统的差异和手动运行</b></summary>

**各系统的差异：** 打开 / 保存对话框（macOS AppleScript、Windows PowerShell、Linux zenity / kdialog）；扫描页识别（macOS Vision、其他系统 Tesseract.js）；朗读的开源声音 Kokoro 三个系统都能用（sherpa-onnx 自带各平台的原生模块）。

不用安装脚本：`npm install`，再 `npm start`，然后打开 <http://127.0.0.1:8765/>。

</details>

## 参与和许可

欢迎报告问题、改进翻译、提交代码，见 [CONTRIBUTING.md](CONTRIBUTING.md)。代码结构、写扩展、发布 Zotero 插件见[技术说明](docs/DEVELOPMENT.zh-CN.md)。

许可证：[MIT](LICENSE)，第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
