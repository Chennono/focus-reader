// 核心文献数据库入口：Google Scholar、Web of Science、Scopus、JSTOR、知网……一键用当前题目 / 选中文字去搜。
// 需要机构订阅的数据库（Web of Science、Scopus、知网等）在学校网络或登录后才能看到结果。
import { h, toast } from './util.js';
import { app } from './app.js';

import { t as __ } from '/js/i18n.js';
const q = encodeURIComponent;
export const DATABASES = [
  { group: __('综合'), items: [
    ['Google Scholar', (s) => `https://scholar.google.com/scholar?q=${q(s)}`],
    ['Web of Science', (s) => `https://www.webofscience.com/wos/woscc/general-summary?queryJson=${q(JSON.stringify([{ rowBoolean: null, rowField: 'TS', rowText: s }]))}`],
    ['Scopus', (s) => `https://www.scopus.com/results/results.uri?src=s&sot=b&sdt=b&s=${q(`TITLE-ABS-KEY(${s})`)}`],
    ['Semantic Scholar', (s) => `https://www.semanticscholar.org/search?q=${q(s)}`],
    [__('BASE（开放获取）'), (s) => `https://www.base-search.net/Search/Results?lookfor=${q(s)}`],
    ['Google Books', (s) => `https://www.google.com/search?tbm=bks&q=${q(s)}`],
    [__('WorldCat（图书馆）'), (s) => `https://search.worldcat.org/search?q=${q(s)}`],
  ] },
  { group: __('社科与经济'), items: [
    ['JSTOR', (s) => `https://www.jstor.org/action/doBasicSearch?Query=${q(s)}`],
    ['SSRN', (s) => `https://papers.ssrn.com/sol3/results.cfm?txtKey_Words=${q(s)}`],
    ['NBER', (s) => `https://www.nber.org/search?q=${q(s)}`],
    ['RePEc / IDEAS', (s) => `https://ideas.repec.org/cgi-bin/htsearch?q=${q(s)}`],
  ] },
  { group: __('中文'), items: [
    [__('中国知网 CNKI'), (s) => `https://kns.cnki.net/kns8/defaultresult/index?kw=${q(s)}`],
    [__('万方'), (s) => `https://s.wanfangdata.com.cn/paper?q=${q(s)}`],
    [__('百度学术'), (s) => `https://xueshu.baidu.com/s?wd=${q(s)}`],
  ] },
  { group: __('法语'), items: [
    ['Cairn', (s) => `https://www.cairn.info/resultats_recherche.php?searchTerm=${q(s)}`],
    ['Persée', (s) => `https://www.persee.fr/search?ta=article&q=${q(s)}`],
    ['HAL', (s) => `https://hal.science/search/index/?q=${q(s)}`],
    ['OpenEdition', (s) => `https://search.openedition.org/results?q=${q(s)}`],
  ] },
  { group: __('理工医'), items: [
    ['PubMed', (s) => `https://pubmed.ncbi.nlm.nih.gov/?term=${q(s)}`],
    ['arXiv', (s) => `https://arxiv.org/search/?query=${q(s)}&searchtype=all`],
    ['IEEE Xplore', (s) => `https://ieeexplore.ieee.org/search/searchresult.jsp?queryText=${q(s)}`],
  ] },
];

const openSearch = (fn, s) => {
  const text = String(s || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!text) { toast(__('先输入要搜的内容')); return; }
  window.open(fn(text), '_blank', 'noopener');
};

// 小菜单（参考文献条目、找 PDF 对话框、选中文字用）
export async function databaseMenu(e, query) {
  const { menuAt } = await import('./cite.js');
  const r = e.currentTarget?.getBoundingClientRect?.();
  const items = DATABASES.flatMap((g) => g.items.map(([name, fn]) => [`${name}`, () => openSearch(fn, query)]));
  menuAt(r ? r.left : e.clientX, r ? r.bottom + 4 : e.clientY, items);
}

// 工具栏“检索”：输入框 + 各个数据库按钮
export async function openDatabasePanel(initial) {
  const { dialog } = await import('./localfiles.js');
  const sel = window.getSelection()?.toString().trim();
  const input = h('input.cite-input', { value: initial || sel || app.doc?.title || '', placeholder: __('题目、关键词、作者、DOI…') });
  const groups = DATABASES.map((g) => h('div.db-group', {}, h('div.cite-h', {}, g.group),
    h('div.db-buttons', {}, ...g.items.map(([name, fn]) => h('button.chip', { onclick: () => openSearch(fn, input.value) }, name)))));
  const body = h('div.cite-form', {}, input, ...groups, h('div.muted.small-text', {}, __('Web of Science、Scopus、知网等需要学校订阅：在校园网或登录机构账号后才能看到结果。按 Enter 用 Google Scholar 搜。')));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); openSearch(DATABASES[0].items[0][1], input.value); } });
  const d = dialog(__('去数据库检索'), body, [[__('关闭')]]);
  d.box.classList.add('lf-dialog-wide');
  setTimeout(() => input.select(), 40);
}
