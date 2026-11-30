# Contributing

Thanks for helping. Bug reports, translations and pull requests are all welcome.

## Reporting a bug

Please include your operating system and version, your Node.js version (`node -v`), your browser, and the steps that lead to the problem. If it involves a particular PDF, say where it comes from (publisher, JSTOR scan, etc.); don't attach papers you are not allowed to share. Error details are in `data/server.log`. Before posting it, check it doesn't contain file paths or titles you'd rather keep private.

## Making a change

1. Fork the repository and run `npm install`.
2. Start a test copy that does not touch your own reading data:

   ```bash
   PORT=8799 MOBILE_PORT=8798 FOCUS_READER_DATA=/tmp/focus-reader-test node server.mjs
   ```

3. There is no build step: edit the files and reload the page (restart the server after changing a `.mjs` file).
4. Run `npm test` before opening a pull request. GitHub runs the same checks on Windows and Linux with Node 20, 22 and 24 for every change, and on macOS (Node 22) weekly or on demand.

Please keep pull requests focused on one change, and describe how you checked it.

## Interface text and translations

Interface text is written in Chinese in the source and wrapped as `__('…')`, or `` __`… ${x} …` `` for text with values. Add the English and French translations to `public/i18n/en.json` and `public/i18n/fr.json`, keyed by the Chinese text with each `${…}` written as `{0}`, `{1}`… in order. `npm test` checks that both files have the same keys and placeholders.

Improvements to the English and French wording are very welcome, and so are new languages: add `public/i18n/<code>.json` and register the language in `public/js/i18n.js`.

## User guide

The guide exists in three versions: `使用说明.html` (Chinese), `guide.en.html` and `guide.fr.html`. A change to one should be made in all three.

## Privacy

Never commit anything from `data/`: it holds personal settings, API keys, reading history and annotations. It is in `.gitignore`; please keep it that way.
