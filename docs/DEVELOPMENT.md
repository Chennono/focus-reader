# Focus Reader for developers

English · [中文](DEVELOPMENT.zh-CN.md) · [Back to the README](../README.md)

## Development

There is no build step: the server is plain Node.js ES modules (`server.mjs` and the `*-local.mjs` files) and the front end is plain JavaScript modules in `public/`. Edit, then reload the page (restart the server after changing server files).

- `server.mjs`: local server (static files, PDF read/write, AI proxy, Zotero bridge); the other `*-local.mjs` files handle citations, notes, OCR, read-aloud, the phone server and so on.
- `public/js/`: the desktop app; `public/m/`: the phone app.
- `FOCUS_READER_DATA=/some/folder` uses a different data folder, and `PORT` / `MOBILE_PORT` change the ports. Use a copy of your data when testing.
- `tools/make-package.sh [folder] [all|macOS|Windows|Linux]` builds a zip for sharing without `data/` or `node_modules/`; with a system name it keeps only that system's installer scripts.

A longer technical walkthrough (in Chinese) is in [DEVELOPMENT.zh-CN.md](DEVELOPMENT.zh-CN.md).

## Translations

Interface text is written in Chinese in the source and wrapped as `__('…')` (or `` __`… ${x} …` `` for templates). The English and French translations live in `public/i18n/en.json` and `public/i18n/fr.json`, keyed by the Chinese text with `${…}` written as `{0}`, `{1}`…; untranslated text falls back to Chinese. Server messages use `i18n-server.mjs`. When you change the user guide, change all three versions.

## Releasing a new version

1. Set `"version"` in `package.json` (for example `1.0.1`) and commit.
2. Push a matching tag: `git tag v1.0.1 && git push origin v1.0.1`.
3. The *Release* workflow builds `FocusReader-macOS.zip`, `FocusReader-Windows.zip` and `FocusReader-Linux.zip`, installs and tests the Linux one from a fresh unzip, and publishes them. The README's download links point at `releases/latest/download/…`, so they update automatically. The workflow also publishes `SHA256SUMS.txt`; the in-app updater (`update-local.mjs`) refuses to install a package whose checksum doesn't match, backs up the files it replaces in `data/update-backup-<version>/`, runs `npm install` when the dependencies changed, and restarts the server. Copies with a `.git` folder are never updated automatically. To test an update locally, point `FOCUS_READER_UPDATE_URL` at a JSON file shaped like GitHub's *latest release* response.

## Zotero plugin

The plugin source is in `zotero-plugin/`. To release a new version: `node tools/release-plugin.mjs 1.0.8` (sets the version, updates `updates.json`, rebuilds `public/focus-reader-bridge.xpi`), commit, then push a tag `plugin-v1.0.8`; the *Zotero plugin release* workflow publishes it.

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

## Tests

`npm test` checks that every source file parses, that the English and French translations match, that the PowerShell installers have no curly quotes, and that the server starts with an empty data folder and answers its main requests. GitHub runs it on Windows and Linux with Node 20, 22 and 24 for every change, and on macOS (Node 22) weekly or on demand (Actions → macOS → Run workflow).
