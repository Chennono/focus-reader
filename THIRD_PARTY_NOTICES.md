# Third-party notices

Focus Reader's own code is under the MIT License (see `LICENSE`). It uses the components below, which keep their own licenses.

## Included in this repository

| Component | Where | License |
| --- | --- | --- |
| Citation Style Language styles and locales ([styles](https://github.com/citation-style-language/styles), [locales](https://github.com/citation-style-language/locales)) | `citation-styles/` | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/); authors are named at the top of each file. `vancouver.csl` is `nlm-citation-sequence.csl` renamed, content unchanged. Source commits are listed in `citation-styles/README.md`. |

## Installed by `npm install` (not included in the repository)

| Package | License |
| --- | --- |
| [citeproc-js](https://github.com/Juris-M/citeproc-js) (`citeproc`) | CPAL-1.0 or AGPL-1.0. Citation formatting is powered by citeproc-js, © Frank Bennett. |
| [PDF.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`) | Apache-2.0 |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | MIT |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (`sherpa-onnx-node`) | Apache-2.0 |
| [Tesseract.js](https://github.com/naptha/tesseract.js) | Apache-2.0 |
| [MathJax](https://github.com/mathjax/MathJax) | Apache-2.0 |
| [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript) | Apache-2.0 |
| [DOMPurify](https://github.com/cure53/DOMPurify) | MPL-2.0 or Apache-2.0 |
| [Mermaid](https://github.com/mermaid-js/mermaid), [marked](https://github.com/markedjs/marked), [KaTeX](https://github.com/KaTeX/KaTeX), [docx](https://github.com/dolanmiu/docx), [markmap](https://github.com/markmap/markmap), [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator), [unbzip2-stream](https://github.com/regular/unbzip2-stream) | MIT |
| [D3](https://github.com/d3/d3) | ISC |
| [node-tar](https://github.com/isaacs/node-tar) | BlueOak-1.0.0 |

Their own dependencies are under MIT, ISC, BSD, Apache-2.0, BlueOak-1.0.0, 0BSD, Unlicense or Zlib licenses; run `npx license-checker --production --summary` after `npm install` for the full list.

## Downloaded at run time, on request

| Data | License |
| --- | --- |
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) voice model (via the sherpa-onnx release `kokoro-multi-lang-v1_0`) | Apache-2.0 |
| Tesseract language data (used for scanned PDFs on Windows and Linux) | Apache-2.0 |
