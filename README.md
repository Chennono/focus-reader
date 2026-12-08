# Focus Reader

**Read papers one sentence at a time.** A local PDF reader for close reading: it frames the sentence you're on and fades the rest, syncs with Zotero, and explains any passage with AI. Your papers and notes stay on your computer.

English · [中文](README.zh-CN.md) &nbsp;|&nbsp; Interface in English, Français and 中文

<p align="center"><a href="https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-macOS.zip"><img alt="Download for macOS" src="https://img.shields.io/badge/Download-macOS-e8822a?style=for-the-badge&logo=apple&logoColor=white"></a> <a href="https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-Windows.zip"><img alt="Download for Windows" src="https://img.shields.io/badge/Download-Windows-e8822a?style=for-the-badge&logo=windows&logoColor=white"></a> <a href="https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-Linux.zip"><img alt="Download for Linux" src="https://img.shields.io/badge/Download-Linux-e8822a?style=for-the-badge&logo=linux&logoColor=white"></a><br><sub>Free and open source · needs <a href="https://nodejs.org/">Node.js</a> 20+ · <a href="#install">install steps</a> · <a href="https://github.com/Chennono/focus-reader/releases">all versions</a></sub></p>

<p align="center"><img src="docs/images/focus.gif" alt="Focus mode: the frame moves from sentence to sentence while the rest of the page fades, then switches to night mode" width="100%"></p>

## What it does

- **Sentence focus**: read one sentence or line at a time, by key, click, trackpad or autoplay. Handles two-column layouts.
- **Translate and ask AI**: select a word or passage for a translation in context, or ask a question about it. Works with your Claude or ChatGPT subscription, or an API key (DeepSeek, OpenAI, Gemini…).
- **Tabs**: open several papers at once and switch between them, like browser tabs.
- **Zotero**: open papers from your library; highlights and notes sync both ways.
- **Annotate and cite**: highlights, comments and sticky notes saved into the PDF; references in APA, Chicago, MLA and other styles.
- **Literature review**: a notebook and a reading matrix to compare papers side by side. Star the papers that matter and filter the matrix by star, keyword, reading status or any column.
- **Phone**: read on your phone, offline too, with the same focus mode, and add papers to Zotero from the phone (a PDF on the phone, or found online by title, DOI or link).

<table>
<tr>
<td colspan="2"><img src="docs/images/translate.png" alt="Translation card for a selected word"><br><sub><b>Translate a word or passage</b>: a definition plus what it means in this paper (here into Chinese).</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/images/ask-ai.png" alt="Ask AI panel answering a question about the selected passage"><br><sub><b>Ask AI</b> about the selected passage; the surrounding text is attached automatically.</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/images/matrix.png" alt="Reading matrix filtered to starred papers: three of five rows shown, with columns for priority, role, keywords, tags, full-text status and research question"><br><sub><b>Reading matrix</b> for a literature review: your own columns, AI fills the empty cells, drag rows and columns to reorder. Here it is filtered to the starred papers (3 of 5).</sub></td>
</tr>
</table>

<p align="center"><img src="docs/images/phone.png" alt="Phone version in focus mode" width="300"><br><sub><b>On your phone</b>: reflowed text, the same sentence focus, highlights that sync back to the computer.</sub></p>

The paper in these images was written for the demonstration.

## Install

You need [Node.js](https://nodejs.org/) 20 or later (free; choose the LTS version). Then download the zip for your system, unzip it, and run the installer inside:

| | Download | Then |
| --- | --- | --- |
| **macOS** | [FocusReader-macOS.zip](https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-macOS.zip) | Right-click `Mac-Install.command` → Open |
| **Windows** 10 / 11 | [FocusReader-Windows.zip](https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-Windows.zip) | Double-click `Windows-Install.bat`. If Windows warns about an unknown publisher, click **Run** (or **More info → Run anyway**): the scripts aren't code-signed. Unblocking the zip first (right-click → Properties → Unblock) avoids the warning. |
| **Linux** | [FocusReader-Linux.zip](https://github.com/Chennono/focus-reader/releases/latest/download/FocusReader-Linux.zip) | Run `bash Linux-Install.sh` in a terminal |

The reader then starts at login and opens from its own icon. When a new version is released, the reader shows a notice and can update itself in one click (Settings → Updates). If you install a new download in another folder, the installer finds the old one and offers to copy your data over. Everything else is in the user guide, which comes with the download (`guide.en.html`, `guide.fr.html`, `使用说明.html`) and opens from Settings in the app.

## More details

<details>
<summary><b>Keyboard shortcuts</b></summary>

| Action | Mac | Windows / Linux |
| --- | --- | --- |
| Toggle focus | `F` | `F` |
| Sentence / line mode | `L` | `L` |
| Next / previous sentence (line) | `↓` `↑` or `J` `K`, click, two-finger swipe | `↓` `↑` or `J` `K`, click |
| Next / previous page | `→` `←` | `→` `←` |
| Autoplay / pause · speed | `Space` · `[` `]` | `Space` · `[` `]` |
| Scroll freely while focusing | hold `⌥` and swipe | hold `Alt` and scroll |
| Zoom | `⌘+` / `⌘−`, pinch | `Ctrl+` / `Ctrl−` |
| Highlight / underline / comment (after selecting) | `H` / `U` / `C` | `H` / `U` / `C` |
| Translate / ask AI (after selecting) | `T` / `A`, or long-press a word | `T` / `A` |
| Sticky note | `N` | `N` |
| Day / night | `D` | `D` |
| Save annotations into the PDF / save as | `⌘S` / `⇧⌘S` | `Ctrl+S` / `Ctrl+Shift+S` |
| Open PDF · sidebar · notebook · ask AI · settings | `⌘O` · `⌘B` · `⌘E` · `⌘J` · `⌘,` | `Ctrl+O` · `Ctrl+B` · `Ctrl+E` · `Ctrl+J` · `Ctrl+,` |
| Search commands and papers | `⌘K` | `Ctrl+K` |
| Previous / next tab · tab 1–9 | `⇧⌘[` / `⇧⌘]` · `⌘1`…`⌘9` | `Ctrl+Shift+[` / `Ctrl+Shift+]` · `Ctrl+1`…`Ctrl+9` |
| Close the current tab | `⌥⌘W` or middle-click | `Ctrl+Alt+W` or middle-click |

The full list is in Settings → Keyboard shortcuts, which shows Ctrl automatically on Windows and Linux. Trackpad gestures (swipe between lines, pinch to zoom) are designed for the Mac trackpad; on other systems they depend on the trackpad driver.

</details>

<details>
<summary><b>AI models</b></summary>

Settings → **AI models**. Pick one or more:

- **Claude subscription (no API key)**: uses your Claude Pro / Max plan through the local Claude Code command-line tool. Sign in once from the settings page.
- **ChatGPT subscription (no API key)**: uses your ChatGPT plan through the local Codex command-line tool.
- **API keys**: Anthropic, OpenAI, DeepSeek, Qwen, Kimi, Gemini, OpenRouter, Ollama (local) or any OpenAI-compatible endpoint. The Anthropic key can also come from the `ANTHROPIC_API_KEY` environment variable.

Keys are stored only on your computer in `data/config.json` (file mode 600) and are never sent to the browser.

</details>

<details>
<summary><b>Zotero</b></summary>

1. In Zotero 7 or later: Settings → Advanced → enable "Allow other applications on this computer to communicate with Zotero". You can now browse and open your library from the reader's Library panel.
2. Recommended: install the bridge plugin. In Zotero, Tools → Plugins → gear menu → Install Plugin From File…, and choose `public/focus-reader-bridge.xpi` (also downloadable from Settings → Zotero in the reader). It adds "Read in Focus Reader" to the item menu and syncs annotations both ways.

From version 1.0.7 the plugin updates itself: Zotero checks `zotero-plugin/updates.json` on GitHub and installs new versions from the repository's releases. Settings → Zotero also tells you when the installed plugin is older than the one shipped with the reader.

</details>

<details>
<summary><b>Journal rankings (built for economics, management and sociology)</b></summary>

Focus Reader was built for research in **economics, management and sociology**, and its journal ranking features were set up and tested with lists from those fields: SJR, the HCERES list for economics and management (2021) and the AERES list for sociology (2013).

**No ranking list is included in the repository.** Out of the box you get:

- **OpenAlex metrics for every field**, fetched automatically and cached for 30 days: two-year mean citedness (computed like an impact factor), h-index, open access, publisher.
- **Links to official sources** in each journal's details: JCR / Master Journal List, SJR, Scopus CiteScore, the CAS (中科院) ranking and others. Official JCR impact factors and CAS quartiles need an institutional subscription, so they can't be fetched automatically.

For quartiles and grades, **download the list for your own field** and import it as CSV (Library → Zotero list → list button, or "Manage ranking lists…" in a journal's details):

- **SJR** (all fields, free, recommended): on [scimagojr.com](https://www.scimagojr.com/journalrank.php) click "Download data"; Q1–Q4 are recognised automatically.
- **Any other list** (CNRS / HCERES for your discipline, ABS / AJG, FT50, UTD24, CSSCI, your university's list…): any CSV with a journal title or ISSN column and a rank column. Headers such as `title`, `journal`, `titre`, `期刊`, `issn`, `rank`, `rating`, `rang`, `catégorie`, `quartile`, `AJG`, `等级` or `分区` are recognised.

Imported lists are stored in your own `data/journals/` and are never uploaded.

</details>

<details>
<summary><b>Privacy</b></summary>

- The server listens on 127.0.0.1 only. API calls need a per-installation token and check the Host header, so other websites cannot use them.
- Everything personal lives in the `data/` folder: settings, keys, reading positions, annotations, notes, AI chats, phone pairing. It is excluded from git and from `tools/make-package.sh`.
- Text you send to translation or AI goes to the provider you chose. Citation lookups query Crossref and OpenAlex; journal metrics query OpenAlex.
- To check for new versions, the reader asks GitHub's public API for the latest release at startup and every 12 hours (no personal data is sent). Turn this off under Settings → Updates.
- The phone server is off until you enable it in Settings → Phone. Phones must pair with a six-digit code; only a hash of each device cookie is stored.

</details>

<details>
<summary><b>Platforms and running by hand</b></summary>

- Open / save dialogs use the system's native panels (macOS AppleScript, Windows PowerShell, Linux zenity or kdialog); without them the reader falls back to browser upload / download.
- Text recognition uses macOS Vision on a Mac and Tesseract.js elsewhere (about 9 MB of language data is downloaded the first time).
- The Kokoro voices (about 350 MB, downloaded on request) work on all three systems through sherpa-onnx.
- The author develops and uses the reader on macOS. Windows and Linux are supported and checked in CI, but have had less real-world use; bug reports are welcome.

To run it without the installer: `npm install`, then `npm start`, and open <http://127.0.0.1:8765/>.

</details>

## Contributing

Bug reports, translations and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Code structure, extensions and the Zotero plugin release process are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## License

[MIT](LICENSE). Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
