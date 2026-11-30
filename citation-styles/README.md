# 引用样式（CSL）

这里的 `.csl` 样式和 `locales/` 语言文件来自 Citation Style Language 官方仓库，Zotero、Mendeley 用的也是它们：

- 样式：https://github.com/citation-style-language/styles （commit af0aea3fffd44fe798cce9285598d0d5cf62ef23）
- 语言：https://github.com/citation-style-language/locales （commit 8bef426f89f38c0789223c50e53ec2197bc50bb3）

许可：Creative Commons Attribution-ShareAlike 3.0（CC BY-SA 3.0），作者见各文件开头的 `<author>` / `<contributor>`。
`vancouver.csl` 是仓库里的 `nlm-citation-sequence.csl` 改了文件名，内容没有改动。

排版引擎是 citeproc-js（npm 包 `citeproc`，CPAL / AGPL 双许可）。

要加别的样式：从 https://www.zotero.org/styles 下载 `.csl`（选“独立样式”，不要“依赖样式”）放进这个文件夹，再在 `cite-local.mjs` 的 `STYLES` 里加一行。
