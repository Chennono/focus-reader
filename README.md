# Focus Reader

English · [中文](README.zh-CN.md)

A local PDF reader for close reading of academic papers. It highlights the sentence you are reading and fades the rest, works with your Zotero library, and lets you translate or ask an AI about any passage without leaving the page. Everything runs on your own computer; your papers, notes and keys stay there.

The interface is available in English, French and Chinese.

<p align="center"><img src="docs/images/focus.gif" alt="Focus mode: the frame moves from sentence to sentence while the rest of the page fades, then switches to night mode" width="100%"></p>

## Features

- **Sentence focus**: a frame follows the sentence you are reading, even across lines and columns, and the rest of the page fades. Switch to line-by-line, step with ↑ ↓ or the trackpad, or let it autoplay at your reading speed. Two-column layouts are read in the right order; running headers, footers and figure captions are skipped.
- **Smart table of contents**: builds a heading outline from numbering, section names and font size when the PDF has no bookmarks; an AI can tidy the levels.
- **Translate and ask AI**: select or long-press text to get a translation with an explanation in context, or open the AI panel with the passage and its surroundings attached. Works with an API key (Anthropic, OpenAI, DeepSeek, Gemini, Qwen, Kimi, OpenRouter, Ollama, any OpenAI-compatible endpoint) or with an existing Claude or ChatGPT subscription through the local Claude Code / Codex command-line tools.
- **Annotations**: eight highlight colours (the same as Zotero 7), underline, comments and sticky notes. ⌘S writes real PDF annotations that Preview, Acrobat and Zotero can read.
- **Zotero**: browse and search your library (including group libraries) and open papers directly. With the bundled Zotero plugin, annotations sync both ways, you can open papers from Zotero's context menu, attach PDFs to items that lack one, and manage collections.
- **Citations**: citeproc-js with official CSL styles (APA, MLA, Chicago, Harvard, IEEE, Vancouver, Nature, ASA, QJE, GB/T 7714, ISO 690…). Copy reference entries and in-text citations, export BibTeX / RIS / CSL-JSON, and match the paper's own reference list against Crossref and OpenAlex.
- **Notebook**: Markdown notes with KaTeX, charts, Mermaid diagrams and mind maps; quotes keep a link back to their place in the PDF; export to Word, PDF or Markdown.
- **Reading matrix**: a literature-review table with one row per paper and columns you define (priority, role in the review, keywords, tags, full-text status…); AI can fill columns from the text; drag to reorder rows and columns.
- **Library and reading status**: unread / reading / read, your own nested categories, journal metrics and rankings (OpenAlex, SJR or any ranking CSV).
- **Read aloud**: system voices or the open-source Kokoro voices, synthesized offline.
- **Scanned PDFs**: text recognition with macOS Vision or Tesseract.js on other systems.
- **Phone**: a companion web app for phone browsers (built and tested on iPhone) on the same network (or via Tailscale). It reflows PDFs for small screens, has the same focus mode, highlights that sync back, offline downloads, and translation with your own DeepSeek or Anthropic key when the computer is off.
- **Extensions**: add menu items, toolbar buttons, panels and reading-event hooks with a small JavaScript file.

## Screenshots

<table>
<tr>
<td colspan="2"><img src="docs/images/translate.png" alt="Translation card for a selected word"><br><sub><b>Translate a word or passage</b>: a definition plus what it means in this paper (here into Chinese).</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/images/ask-ai.png" alt="Ask AI panel answering a question about the selected passage"><br><sub><b>Ask AI</b> about the selected passage; the surrounding text is attached automatically.</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/images/matrix.png" alt="Reading matrix with five papers and columns for priority, role, keywords, tags, full-text status and research question"><br><sub><b>Reading matrix</b> for a literature review: your own columns, AI fills the empty cells, drag rows and columns to reorder.</sub></td>
</tr>
</table>

<p align="center"><img src="docs/images/phone.png" alt="Phone version in focus mode" width="300"><br><sub><b>On your phone</b>: reflowed text, the same sentence focus, highlights that sync back to the computer.</sub></p>

The paper in these images was written for the demonstration.

## Install

You need [Node.js](https://nodejs.org/) 20 or later. Then download this repository (Code → Download ZIP, or `git clone`) and run the installer for your system:

| System | Install | Afterwards |
| --- | --- | --- |
| macOS | Right-click `Mac-Install.command` → Open | Starts at login; `~/Applications/Focus Reader.app` opens it |
| Windows 10 / 11 | Double-click `Windows-Install.bat` | Starts at login; Focus Reader shortcut on the desktop and in the Start menu |
| Linux | `bash Linux-Install.sh` | systemd user service; Focus Reader in the application menu |

The installer checks Node.js, runs `npm install`, sets the reader to start at login and creates a launcher with an icon. To stop starting at login: `Mac-Disable-Autostart.command` / `Windows-Disable-Autostart.bat` / `Linux-Disable-Autostart.sh`.

Or run it by hand:

```bash
npm install
npm start
```

and open <http://127.0.0.1:8765/>.

The full user guide is in [guide.en.html](guide.en.html) (also [French](guide.fr.html) and [Chinese](使用说明.html)), and is available inside the app from Settings.

### Platform notes

- Open / save dialogs use the system's native panels (macOS AppleScript, Windows PowerShell, Linux zenity or kdialog); without them the reader falls back to browser upload / download.
- Text recognition uses macOS Vision on a Mac and Tesseract.js elsewhere (about 9 MB of language data is downloaded the first time).
- The Kokoro voices (about 350 MB, downloaded on request) work on all three systems through sherpa-onnx.
- The author develops and uses the reader on macOS. Windows and Linux are supported and checked in CI, but have had less real-world use; bug reports are welcome.

## Keyboard shortcuts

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

The full list is in Settings → Keyboard shortcuts, which shows Ctrl automatically on Windows and Linux. Trackpad gestures (swipe between lines, pinch to zoom) are designed for the Mac trackpad; on other systems they depend on the trackpad driver.

## Set up AI

Settings → **AI models**. Pick one or more:

- **Claude subscription (no API key)**: uses your Claude Pro / Max plan through the local Claude Code command-line tool. Sign in once from the settings page.
- **ChatGPT subscription (no API key)**: uses your ChatGPT plan through the local Codex command-line tool.
- **API keys**: Anthropic, OpenAI, DeepSeek, Qwen, Kimi, Gemini, OpenRouter, Ollama (local) or any OpenAI-compatible endpoint. The Anthropic key can also come from the `ANTHROPIC_API_KEY` environment variable.

Keys are stored only on your computer in `data/config.json` (file mode 600) and are never sent to the browser.

## Zotero

1. In Zotero 7 or later: Settings → Advanced → enable "Allow other applications on this computer to communicate with Zotero". You can now browse and open your library from the reader's Library panel.
2. Recommended: install the bridge plugin. In Zotero, Tools → Plugins → gear menu → Install Plugin From File…, and choose `public/focus-reader-bridge.xpi` (also downloadable from Settings → Zotero in the reader). It adds "Read in Focus Reader" to the item menu and syncs annotations both ways.

From version 1.0.7 the plugin updates itself: Zotero checks `zotero-plugin/updates.json` on GitHub and installs new versions from the repository's releases. Settings → Zotero also tells you when the installed plugin is older than the one shipped with the reader.

The plugin source is in `zotero-plugin/`. To release a new version: `node tools/release-plugin.mjs 1.0.8` (sets the version, updates `updates.json`, rebuilds `public/focus-reader-bridge.xpi`), commit, then push a tag `plugin-v1.0.8`; the *Zotero plugin release* workflow publishes it.

## Journal metrics and rankings

Focus Reader was built for research in **economics, management and sociology**, and its journal ranking features were set up and tested with lists from those fields: SJR, the HCERES list for economics and management (2021) and the AERES list for sociology (2013).

**No ranking list is included in the repository.** Out of the box you get:

- **OpenAlex metrics for every field**, fetched automatically and cached for 30 days: two-year mean citedness (computed like an impact factor), h-index, open access, publisher.
- **Links to official sources** in each journal's details: JCR / Master Journal List, SJR, Scopus CiteScore, the CAS (中科院) ranking and others. Official JCR impact factors and CAS quartiles need an institutional subscription, so they can't be fetched automatically.

For quartiles and grades, **download the list for your own field** and import it as CSV (Library → Zotero list → list button, or "Manage ranking lists…" in a journal's details):

- **SJR** (all fields, free, recommended): on [scimagojr.com](https://www.scimagojr.com/journalrank.php) click "Download data"; Q1–Q4 are recognised automatically.
- **Any other list** (CNRS / HCERES for your discipline, ABS / AJG, FT50, UTD24, CSSCI, your university's list…): any CSV with a journal title or ISSN column and a rank column. Headers such as `title`, `journal`, `titre`, `期刊`, `issn`, `rank`, `rating`, `rang`, `catégorie`, `quartile`, `AJG`, `等级` or `分区` are recognised.

Imported lists are stored in your own `data/journals/` and are never uploaded.

## Privacy

- The server listens on 127.0.0.1 only. API calls need a per-installation token and check the Host header, so other websites cannot use them.
- Everything personal lives in the `data/` folder: settings, keys, reading positions, annotations, notes, AI chats, phone pairing. It is excluded from git and from `tools/make-package.sh`.
- Text you send to translation or AI goes to the provider you chose. Citation lookups query Crossref and OpenAlex; journal metrics query OpenAlex.
- The phone server is off until you enable it in Settings → Phone. Phones must pair with a six-digit code; only a hash of each device cookie is stored.

## Writing extensions

Create a `.js` file in `extensions/`:

```js
export default {
  id: 'my-ext',
  name: 'My extension',
  description: 'What it does',
  activate(api) {
    api.addSelectionAction({ label: 'Scholar', icon: 'link', run: (ctx) => window.open(`https://scholar.google.com/scholar?q=${encodeURIComponent(ctx.text)}`) });
    api.on('linechange', ({ line }) => console.log(line.text));
  },
};
```

Available API:

- `addSelectionAction({ label, icon, run(ctx) })`: an item in the selection menu; `ctx` has `text`, `context`, `page`, `anchor`, `showCard()`
- `addToolbarButton({ title, icon, onClick })`, `addPanel({ id, label, render(box) })`, `addCommand({ key, run })`
- `on(event, fn)`: `linechange`, `autoplay`, `autoplay:line` (return a Promise to control how long the line stays; the read-aloud extension does this), `document:open`, `annotations:change`, `focus`
- `ai.complete({ prompt, system, model, effort })`, `speech.speak(text)` / `speech.prefetch(text)` / `speech.stop()`, `peekNextLine()`, `storage.get/set`, `settings.get/set`, `ui.toast`, `ui.h`
- `getDocument()`, `getCurrentLine()`, `viewer`, `focus`

Reload the page to load a new extension; turn extensions on and off in Settings → Extensions. `extensions/` has three working examples (dictionary, vocabulary, read aloud).

## Development

There is no build step: the server is plain Node.js ES modules (`server.mjs` and the `*-local.mjs` files) and the front end is plain JavaScript modules in `public/`. Edit, then reload the page (restart the server after changing server files).

- `server.mjs`: local server (static files, PDF read/write, AI proxy, Zotero bridge); the other `*-local.mjs` files handle citations, notes, OCR, read-aloud, the phone server and so on.
- `public/js/`: the desktop app; `public/m/`: the phone app.
- `FOCUS_READER_DATA=/some/folder` uses a different data folder, and `PORT` / `MOBILE_PORT` change the ports. Use a copy of your data when testing.
- `tools/make-package.sh` builds a zip for sharing without `data/` or `node_modules/`.

A longer technical walkthrough (in Chinese) is in [README.zh-CN.md](README.zh-CN.md).

### Translations

Interface text is written in Chinese in the source and wrapped as `__('…')` (or `` __`… ${x} …` `` for templates). The English and French translations live in `public/i18n/en.json` and `public/i18n/fr.json`, keyed by the Chinese text with `${…}` written as `{0}`, `{1}`…; untranslated text falls back to Chinese. Server messages use `i18n-server.mjs`. When you change the user guide, change all three versions.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Third-party components and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
