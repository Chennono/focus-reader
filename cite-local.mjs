// 引用：用 citeproc-js（Zotero 用的同一个排版引擎）和官方 CSL 样式，把文献信息排成各种引用格式。
// 文献信息来源：Zotero（CSL-JSON）、DOI（doi.org）、按标题 / 整条参考文献在 Crossref 里查找、手动填写。
// 这篇文献引用了哪些文献：Crossref（出版社登记的参考文献）→ OpenAlex；PDF 里的参考文献列表由页面自己解析。
// 本机缓存：data/cite/meta.json（每篇文献确认过的信息）、data/cite/doi.json（DOI 查询结果）
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { t as __ } from './i18n-server.mjs';
const require = createRequire(import.meta.url);
// 排版引擎按需加载：旧安装没装这个依赖时只是引用功能不可用，阅读器照常启动
let CSL = null;
function citeproc() {
  if (!CSL) {
    try { CSL = require('citeproc'); } catch { throw Object.assign(new Error(__('引用功能需要更新依赖：请重新运行一次安装（Mac：Mac-Install.command；Windows：Windows-Install.bat；Linux：Linux-Install.sh）')), { status: 503 }); }
  }
  return CSL;
}
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STYLE_DIR = path.join(ROOT, 'citation-styles');

// kind：author-date 作者-年份；author 作者-页码（MLA）；numeric 编号；note 脚注
export const STYLES = [
  { id: 'apa', file: 'apa', label: 'APA', get name() { return __('APA 第 7 版'); }, kind: 'author-date' },
  { id: 'mla', file: 'modern-language-association', label: 'MLA', get name() { return __('MLA 第 9 版'); }, kind: 'author' },
  { id: 'chicago', file: 'chicago-author-date', label: 'Chicago', get name() { return __('芝加哥 第 18 版（作者-年份）'); }, kind: 'author-date' },
  { id: 'chicago-note', file: 'chicago-notes-bibliography', get label() { return __('Chicago 脚注'); }, get name() { return __('芝加哥 第 18 版（脚注-参考文献）'); }, kind: 'note' },
  { id: 'harvard', file: 'harvard-cite-them-right', label: 'Harvard', get name() { return __('Harvard（Cite Them Right 第 12 版）'); }, kind: 'author-date', locale: 'en-GB' },
  { id: 'ieee', file: 'ieee', label: 'IEEE', get name() { return __('IEEE（工程、计算机）'); }, kind: 'numeric' },
  { id: 'vancouver', file: 'vancouver', label: 'Vancouver', get name() { return __('Vancouver / NLM（医学）'); }, kind: 'numeric' },
  { id: 'nature', file: 'nature', label: 'Nature', name: 'Nature', kind: 'numeric' },
  { id: 'asa', file: 'american-sociological-association', label: 'ASA', get name() { return __('美国社会学会 ASA'); }, kind: 'author-date' },
  { id: 'qje', file: 'the-quarterly-journal-of-economics', get label() { return __('经济学 QJE'); }, get name() { return __('QJE（经济学常用的作者-年份）'); }, kind: 'author-date' },
  { id: 'gb-numeric', file: 'china-national-standard-gb-t-7714-2015-numeric', get label() { return __('GB/T 顺序编码'); }, get name() { return __('GB/T 7714-2015 顺序编码制'); }, kind: 'numeric', locale: 'zh-CN' },
  { id: 'gb-author', file: 'china-national-standard-gb-t-7714-2015-author-date', get label() { return __('GB/T 著者-年'); }, get name() { return __('GB/T 7714-2015 著者-出版年制'); }, kind: 'author-date', locale: 'zh-CN' },
  { id: 'iso690-fr', file: 'iso690-author-date-fr-no-abstract', get label() { return __('ISO 690 法语'); }, get name() { return __('ISO 690（法语，作者-年份）'); }, kind: 'author-date', locale: 'fr-FR' },
];

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const UA = 'FocusReader/1.0 (local PDF reader)';

// ---------- CSL-JSON 整理 ----------

const VARS = new Set(['type', 'title', 'title-short', 'container-title', 'container-title-short', 'collection-title', 'publisher', 'publisher-place', 'event', 'event-title', 'event-place',
  'volume', 'issue', 'page', 'number', 'number-of-pages', 'edition', 'section', 'genre', 'medium', 'status', 'source', 'archive', 'URL', 'DOI', 'ISBN', 'ISSN', 'PMID', 'language',
  'author', 'editor', 'translator', 'container-author', 'collection-editor', 'director', 'interviewer', 'recipient', 'reviewed-author',
  'issued', 'accessed', 'original-date', 'event-date', 'note', 'abstract', 'citation-key', 'authority', 'chapter-number', 'collection-number', 'version', 'dimensions', 'references']);
const CSL_TYPES = new Set(['article', 'article-journal', 'article-magazine', 'article-newspaper', 'bill', 'book', 'broadcast', 'chapter', 'classic', 'collection', 'dataset', 'document', 'entry', 'entry-dictionary', 'entry-encyclopedia', 'event', 'figure', 'graphic', 'hearing', 'interview', 'legal_case', 'legislation', 'manuscript', 'map', 'motion_picture', 'musical_score', 'pamphlet', 'paper-conference', 'patent', 'performance', 'periodical', 'personal_communication', 'post', 'post-weblog', 'regulation', 'report', 'review', 'review-book', 'software', 'song', 'speech', 'standard', 'thesis', 'treaty', 'webpage']);
const DATE_VARS = ['issued', 'accessed', 'original-date', 'event-date'];
const NAME_VARS = ['author', 'editor', 'translator', 'container-author', 'collection-editor', 'director', 'interviewer', 'recipient', 'reviewed-author'];

// 标题里常见的 HTML / JATS 标签：保留 citeproc 认识的几种，其余去掉
const cleanText = (s) => String(s ?? '')
  .replace(/<(\/?)(i|b|sup|sub|sc)>/gi, '\u0001$1$2\u0002')
  .replace(/<[^>]+>/g, '')
  .replace(/\u0001(\/?)(i|b|sup|sub|sc)\u0002/g, '<$1$2>')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/\s+/g, ' ')
  .trim();

export function cleanCsl(raw, id) {
  if (!raw || typeof raw !== 'object') return null;
  const out = { id: String(id || raw.id || 'item') };
  for (const [k, v] of Object.entries(raw)) {
    if (!VARS.has(k) || v == null || v === '') continue;
    if (k === 'references') continue;
    if (NAME_VARS.includes(k)) {
      if (!Array.isArray(v)) continue;
      const names = v.map((n) => {
        if (!n || typeof n !== 'object') return null;
        const m = {};
        for (const f of ['family', 'given', 'literal', 'suffix', 'non-dropping-particle', 'dropping-particle']) if (n[f]) m[f] = cleanText(n[f]);
        return Object.keys(m).length ? m : null;
      }).filter(Boolean);
      if (names.length) out[k] = names.slice(0, 500);
    } else if (DATE_VARS.includes(k)) {
      const d = v['date-parts'] ? { 'date-parts': v['date-parts'].map((p) => p.map((x) => Number(x) || x)).filter((p) => p.length && p[0]) } : v.raw || v.literal ? { raw: String(v.raw || v.literal) } : null;
      if (d && (d.raw || d['date-parts']?.length)) out[k] = d;
    } else if (Array.isArray(v)) {
      if (v.length) out[k] = cleanText(v[0]);
    } else out[k] = typeof v === 'string' ? cleanText(v) : String(v);
  }
  // doi.org 有时给的是 Crossref 的类型名（journal-article），换成 CSL 的（article-journal），否则会按“书中章节”排版
  if (!CSL_TYPES.has(out.type)) out.type = CR_TYPE[out.type] || 'article-journal';
  if (!out.page && raw['article-number']) out.page = String(raw['article-number']);
  // 简短题目（芝加哥“再次引用”、MLA 等用）：没有的话取冒号 / 问号前面那段
  if (!out['title-short'] && out.title) {
    const m = /^(.{6,}?)(\?|:)\s+\S/.exec(out.title);
    if (m) out['title-short'] = m[2] === '?' ? `${m[1]}?` : m[1];
  }
  if (out.page) out.page = out.page.replace(/\s*[-‐‑–—]\s*/g, '-');
  if (out.DOI) out.DOI = normDoi(out.DOI);
  return out;
}

export function normDoi(s) {
  const m = /10\.\d{4,9}\/[^\s"<>]+/.exec(decodeURIComponent(String(s || '')));
  return m ? m[0].replace(/[.,;:)\]}>]+$/, '').toLowerCase() : null;
}

// ---------- 排版 ----------

const styleCache = new Map();
const localeCache = new Map();
async function styleXml(file) {
  if (!styleCache.has(file)) styleCache.set(file, await fs.readFile(path.join(STYLE_DIR, `${file}.csl`), 'utf8'));
  return styleCache.get(file);
}
async function preloadLocales() {
  if (localeCache.size) return;
  const dir = path.join(STYLE_DIR, 'locales');
  for (const f of await fs.readdir(dir)) {
    const m = /^locales-(.+)\.xml$/.exec(f);
    if (m) localeCache.set(m[1], await fs.readFile(path.join(dir, f), 'utf8'));
  }
}
const retrieveLocale = (lang) => localeCache.get(lang) || localeCache.get([...localeCache.keys()].find((l) => l.startsWith(`${String(lang).slice(0, 2)}-`))) || localeCache.get('en-US');

// 每个样式一个排版引擎（第一次建要几百毫秒），每次排版前换上这次的文献
const engines = new Map();
let current = {};
async function engineFor(style) {
  if (engines.has(style.id)) return engines.get(style.id);
  await preloadLocales();
  const sys = { retrieveLocale, retrieveItem: (id) => current[id] };
  const e = new (citeproc().Engine)(sys, await styleXml(style.file), style.locale || undefined);
  engines.set(style.id, e);
  return e;
}

const NO_FORM = /\[NO_PRINTED_FORM\]|\[CSL STYLE ERROR/;
const ok = (s) => (s && !NO_FORM.test(s) ? s.trim() : '');
const LABELS = new Set(['page', 'chapter', 'section', 'paragraph', 'figure', 'table', 'line', 'note', 'volume']);

// items：CSL-JSON 数组。返回参考文献条目（按样式排序）和每篇的各种文中引用形式
export async function format({ style: styleId, items, locator, label }) {
  const style = STYLES.find((s) => s.id === styleId) || STYLES[0];
  const list = (Array.isArray(items) ? items : []).map((it, i) => cleanCsl(it, it?.id || `item${i + 1}`)).filter(Boolean).slice(0, 2000);
  if (!list.length) throw bad(__('没有文献信息'));
  const e = await engineFor(style);
  current = Object.fromEntries(list.map((it) => [it.id, it]));
  const ids = list.map((it) => it.id);
  e.updateItems(ids);
  const loc = locator ? { locator: String(locator).slice(0, 40), label: LABELS.has(label) ? label : 'page' } : null;

  const cite = (fmt, arr) => { e.setOutputFormat(fmt); try { return ok(e.makeCitationCluster(arr)); } catch { return ''; } };
  const both = (arr) => ({ html: cite('html', arr), text: cite('text', arr) });
  const join = (a, b) => (a.text && b.text ? { html: `${a.html} ${b.html}`, text: `${a.text} ${b.text}` } : a.text ? a : b);

  const cites = {};
  for (const id of ids.slice(0, 60)) {
    const c = {};
    if (style.kind === 'note') {
      c.note = both([{ id }]);
      if (loc) c.notePage = both([{ id, ...loc }]);
      c.noteShort = both([{ id, position: 1, ...(loc || {}) }]);
    } else {
      c.paren = both([{ id }]);
      if (loc) c.page = both([{ id, ...loc }]);
      const author = both([{ id, 'author-only': true }]);
      if (style.kind !== 'numeric' && author.text) {
        const year = both([{ id, 'suppress-author': true }]);
        c.narrative = style.kind === 'author' ? author : join(author, year);
        if (loc) c.narrativePage = join(author, both([{ id, 'suppress-author': true, ...loc }]));
        if (style.kind === 'author-date' && year.text) c.year = year;
      } else if (style.kind === 'numeric') {
        // 编号制的叙述式：作者 + 编号，如 Granovetter [1]
        const it = current[id];
        const who = namesShort(it);
        if (who) c.narrative = join({ html: escapeHtml(who), text: who }, c.paren);
      }
    }
    // GB/T 7714：页码以角标形式放在引用后面，如 (Lutter, 2015)³³¹、[1]³³¹（样式本身不输出页码）
    if (loc && style.id.startsWith('gb-') && c.paren?.text && (!c.page || c.page.text === c.paren.text)) {
      const sup = loc.locator.replace(/[0-9-–]/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'['0123456789'.indexOf(d)] || '⁻');
      c.page = { html: `${c.paren.html}<sup>${escapeHtml(loc.locator)}</sup>`, text: `${c.paren.text}${sup}` };
      if (c.narrative?.text) c.narrativePage = { html: `${c.narrative.html}<sup>${escapeHtml(loc.locator)}</sup>`, text: `${c.narrative.text}${sup}` };
    }
    cites[id] = c;
  }
  // 多篇合在一起的文中引用：(A, 2000; B, 2001)
  const cluster = ids.length > 1 ? both(ids.slice(0, 60).map((id) => ({ id }))) : null;

  const bib = [];
  try {
    e.setOutputFormat('html');
    const [meta, html] = e.makeBibliography();
    e.setOutputFormat('text');
    const [, text] = e.makeBibliography();
    meta.entry_ids.forEach((arr, i) => bib.push({ id: arr[0], html: html[i].trim(), text: text[i].trim() }));
  } catch {}
  return { style: { id: style.id, label: style.label, name: style.name, kind: style.kind }, bib, cites, cluster };
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function namesShort(it) {
  const a = (it.author || it.editor || []).map((n) => n.family || n.literal).filter(Boolean);
  if (!a.length) return '';
  if (a.length === 1) return a[0];
  if (a.length === 2) return `${a[0]} and ${a[1]}`;
  return `${a[0]} et al.`;
}

// ---------- 导出：BibTeX / RIS ----------

const year = (it) => it.issued?.['date-parts']?.[0]?.[0] || (/\d{4}/.exec(it.issued?.raw || '')?.[0]) || '';
const ascii = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]/g, '');
const STOP = new Set(['a', 'an', 'the', 'of', 'on', 'in', 'and', 'for', 'to', 'la', 'le', 'les', 'de', 'des', 'du', 'un', 'une', 'et', 'der', 'die', 'das']);
export function citeKey(it) {
  const first = it.author?.[0] || it.editor?.[0] || {};
  const who = ascii(first.family || first.literal || 'anon').toLowerCase() || 'anon';
  const word = String(it.title || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).find((w) => w && !STOP.has(w));
  return `${who}${year(it)}${ascii(word || '').toLowerCase()}`;
}

const BIB_TYPE = { 'article-journal': 'article', 'article-magazine': 'article', 'article-newspaper': 'article', book: 'book', chapter: 'incollection', 'paper-conference': 'inproceedings', thesis: 'phdthesis', report: 'techreport', webpage: 'misc', manuscript: 'unpublished' };
const bibEsc = (s) => cleanText(s).replace(/<\/?(i|b|sc)>/g, '').replace(/<sup>(.*?)<\/sup>/g, '$1').replace(/<sub>(.*?)<\/sub>/g, '$1').replace(/([&%$#_])/g, '\\$1').replace(/[{}]/g, '');
const bibNames = (arr) => (arr || []).map((n) => (n.literal ? `{${bibEsc(n.literal)}}` : [n['non-dropping-particle'], n.family].filter(Boolean).map(bibEsc).join(' ') + (n.given ? `, ${bibEsc(n.given)}` : ''))).join(' and ');

export function toBibtex(items) {
  const used = new Map();
  return items.map((raw) => {
    const it = cleanCsl(raw, raw.id);
    let key = citeKey(it);
    const n = used.get(key) || 0;
    used.set(key, n + 1);
    if (n) key += String.fromCharCode(97 + n);
    const type = BIB_TYPE[it.type] || 'misc';
    const f = [];
    const add = (k, v) => { if (v) f.push(`  ${k} = {${v}}`); };
    add('title', bibEsc(it.title || ''));
    add('author', bibNames(it.author));
    add('editor', bibNames(it.editor));
    if (type === 'article') add('journal', bibEsc(it['container-title'] || ''));
    else if (type === 'incollection' || type === 'inproceedings') add('booktitle', bibEsc(it['container-title'] || ''));
    else if (it['container-title']) add('howpublished', bibEsc(it['container-title']));
    add('year', String(year(it) || ''));
    add('volume', it.volume);
    add('number', it.issue || it.number);
    add('pages', it.page?.replace(/-/g, '--'));
    add('publisher', bibEsc(it.publisher || ''));
    add('address', bibEsc(it['publisher-place'] || ''));
    if (type === 'phdthesis' || type === 'techreport') add('institution', bibEsc(it.publisher || ''));
    add('edition', it.edition);
    add('doi', it.DOI);
    add('url', it.URL);
    add('isbn', it.ISBN);
    add('issn', it.ISSN);
    return `@${type}{${key},\n${f.join(',\n')}\n}`;
  }).join('\n\n') + '\n';
}

const RIS_TYPE = { 'article-journal': 'JOUR', 'article-magazine': 'MGZN', 'article-newspaper': 'NEWS', book: 'BOOK', chapter: 'CHAP', 'paper-conference': 'CPAPER', thesis: 'THES', report: 'RPRT', webpage: 'ELEC', manuscript: 'UNPB' };
export function toRis(items) {
  return items.map((raw) => {
    const it = cleanCsl(raw, raw.id);
    const plain = (s) => cleanText(s).replace(/<[^>]+>/g, '');
    const L = [`TY  - ${RIS_TYPE[it.type] || 'GEN'}`];
    const add = (k, v) => { if (v) L.push(`${k}  - ${plain(v)}`); };
    add('TI', it.title);
    for (const n of it.author || []) add('AU', n.literal || [n.family, n.given].filter(Boolean).join(', '));
    for (const n of it.editor || []) add('ED', n.literal || [n.family, n.given].filter(Boolean).join(', '));
    add(it.type === 'book' ? 'T3' : 'T2', it['container-title']);
    add('PY', String(year(it) || ''));
    add('VL', it.volume);
    add('IS', it.issue || it.number);
    const [sp, ep] = String(it.page || '').split('-');
    add('SP', sp); add('EP', ep);
    add('PB', it.publisher); add('CY', it['publisher-place']);
    add('DO', it.DOI); add('UR', it.URL || (it.DOI ? `https://doi.org/${it.DOI}` : ''));
    add('SN', it.ISBN || it.ISSN);
    add('AB', it.abstract);
    L.push('ER  - ');
    return L.join('\r\n');
  }).join('\r\n\r\n') + '\r\n';
}

// ---------- 联网查找 ----------

// Crossref 的免费接口限速（同时只能一个请求、每秒几次）：排队，一个接一个，429 时按要求等一会再试
let crossrefChain = Promise.resolve();
let crossrefLast = 0;
function throttled(url, fn) {
  if (!/crossref\.org|doi\.org/.test(url)) return fn();
  const run = crossrefChain.then(async () => {
    const wait = crossrefLast + 220 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try { return await fn(); } finally { crossrefLast = Date.now(); }
  });
  crossrefChain = run.catch(() => {});
  return run;
}

async function getJSON(url, { accept = 'application/json', timeout = 12000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await throttled(url, () => fetch(url, { headers: { accept, 'user-agent': UA }, signal: AbortSignal.timeout(timeout), redirect: 'follow' }));
    } catch {
      throw bad(__('联网查询失败，请检查网络'), 502);
    }
    if (r.status === 404) return null;
    if ((r.status === 429 || r.status === 503) && attempt < 3) {
      const after = Math.min(10, Number(r.headers.get('retry-after')) || 1.5 * (attempt + 1));
      await new Promise((res) => setTimeout(res, after * 1000));
      continue;
    }
    if (r.status === 429) throw bad(__('Crossref 暂时限制了查询次数，过一两分钟再试'), 503);
    if (!r.ok) throw bad(__`查询服务返回 ${r.status}`, 502);
    return r.json();
  }
}

const CR_TYPE = { 'journal-article': 'article-journal', 'book-chapter': 'chapter', 'book-section': 'chapter', 'book-part': 'chapter', 'proceedings-article': 'paper-conference', 'posted-content': 'article', book: 'book', monograph: 'book', 'edited-book': 'book', 'reference-book': 'book', dissertation: 'thesis', report: 'report', 'report-component': 'report', dataset: 'dataset', standard: 'standard' };
const first = (v) => (Array.isArray(v) ? v[0] : v) || '';
export function crossrefToCsl(m, id) {
  const date = m.issued?.['date-parts']?.[0]?.[0] ? m.issued : m['published-print'] || m['published-online'] || m.published || m.created;
  return cleanCsl({
    type: CR_TYPE[m.type] || 'article-journal',
    title: first(m.title) + (first(m.subtitle) && !String(first(m.title)).includes(first(m.subtitle)) ? `: ${first(m.subtitle)}` : ''),
    'container-title': first(m['container-title']),
    'container-title-short': first(m['short-container-title']),
    author: m.author, editor: m.editor,
    issued: date ? { 'date-parts': [date['date-parts'][0]] } : undefined,
    volume: m.volume, issue: m.issue, page: m.page, publisher: m.publisher, 'publisher-place': m['publisher-location'],
    DOI: m.DOI, ISSN: first(m.ISSN), ISBN: first(m.ISBN), URL: m.DOI ? undefined : m.URL,
  }, id);
}

export function openalexToCsl(w, id) {
  const OA_TYPE = { article: 'article-journal', 'book-chapter': 'chapter', book: 'book', dissertation: 'thesis', report: 'report', preprint: 'article', dataset: 'dataset' };
  const src = w.primary_location?.source;
  return cleanCsl({
    type: OA_TYPE[w.type] || 'article-journal',
    title: w.display_name || w.title,
    'container-title': src?.display_name,
    author: (w.authorships || []).map((a) => splitName(a.author?.display_name || a.raw_author_name)).filter(Boolean),
    issued: w.publication_year ? { 'date-parts': [[w.publication_year]] } : undefined,
    volume: w.biblio?.volume, issue: w.biblio?.issue,
    page: w.biblio?.first_page ? [w.biblio.first_page, w.biblio.last_page].filter(Boolean).join('-') : undefined,
    DOI: w.doi,
  }, id);
}
function splitName(full) {
  if (!full) return null;
  const parts = String(full).trim().split(/\s+/);
  if (parts.length === 1) return { literal: parts[0] };
  // 姓前面的小词（van、de、von）算在姓里
  let i = parts.length - 1;
  while (i > 1 && /^(van|von|de|der|den|da|del|della|di|du|la|le|dos|das|ten|ter|bin|al)$/i.test(parts[i - 1])) i--;
  return { given: parts.slice(0, i).join(' '), family: parts.slice(i).join(' ') };
}

export function createCite(dataDir) {
  const dir = path.join(dataDir, 'cite');
  const metaFile = path.join(dir, 'meta.json');
  const doiFile = path.join(dir, 'doi.json');
  let meta = null, doiCache = null;
  const load = async (file) => { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return {}; } };
  const save = async (file, obj) => {
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(obj));
    await fs.rename(tmp, file);
  };

  async function getMeta(id) {
    meta ??= await load(metaFile);
    return meta[id] || null;
  }
  async function getMetaMany(ids) {
    meta ??= await load(metaFile);
    return Object.fromEntries(ids.filter((id) => meta[id]).map((id) => [id, meta[id]]));
  }
  async function putMeta(id, body) {
    if (!id || String(id).length > 2000) throw bad(__('文献 id 不对'));
    meta ??= await load(metaFile);
    if (body === null) delete meta[id];
    else {
      const csl = cleanCsl(body.csl, 'item');
      if (!csl?.title) throw bad(__('至少要有标题'));
      meta[id] = { csl, source: String(body.source || 'manual').slice(0, 20), updated: new Date().toISOString() };
    }
    await save(metaFile, meta);
    return meta[id] || { ok: true };
  }

  async function lookupDoi(raw) {
    const doi = normDoi(raw);
    if (!doi) throw bad(__('DOI 格式不对'));
    doiCache ??= await load(doiFile);
    if (doiCache[doi]) return { csl: doiCache[doi], doi, cached: true };
    const url = `https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}`;
    const j = await getJSON(url, { accept: 'application/vnd.citationstyles.csl+json' });
    if (!j) throw bad(__('没有找到这个 DOI'), 404);
    const csl = cleanCsl(j, 'item');
    csl.DOI = doi;
    doiCache[doi] = csl;
    const keys = Object.keys(doiCache);
    if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete doiCache[k];
    save(doiFile, doiCache).catch(() => {});
    return { csl, doi };
  }

  // 一批 DOI 一次查完（Crossref 的 filter=doi:…,doi:…），结果也放进 DOI 缓存
  async function cslForDois(dois) {
    doiCache ??= await load(doiFile);
    const out = new Map();
    const todo = [];
    for (const d of dois) (doiCache[d] ? out.set(d, doiCache[d]) : todo.push(d));
    const sel = 'DOI,title,subtitle,author,editor,issued,published-print,published-online,container-title,short-container-title,volume,issue,page,type,publisher,publisher-location,ISBN,ISSN';
    for (let i = 0; i < todo.length; i += 40) {
      const chunk = todo.slice(i, i + 40);
      const j = await getJSON(`https://api.crossref.org/works?filter=${chunk.map((d) => `doi:${encodeURIComponent(d)}`).join(',')}&rows=${chunk.length}&select=${sel}`, { timeout: 20000 }).catch(() => null);
      for (const m of j?.message?.items || []) {
        const csl = crossrefToCsl(m, 'item');
        const d = normDoi(m.DOI);
        if (!d) continue;
        doiCache[d] = csl;
        out.set(d, csl);
      }
    }
    if (todo.length) save(doiFile, doiCache).catch(() => {});
    return out;
  }

  // 按题目（可加作者、年份）或一整条参考文献文字查找，返回最像的几条
  async function search({ q, rows = 5 }) {
    const text = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (text.length < 8) throw bad(__('要查找的文字太短'));
    const sel = 'DOI,title,subtitle,author,editor,issued,published-print,published-online,container-title,short-container-title,volume,issue,page,type,publisher,publisher-location,ISBN,ISSN,score';
    const j = await getJSON(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(text)}&rows=${Math.min(10, Number(rows) || 5)}&select=${sel}`);
    const items = j?.message?.items || [];
    return { candidates: items.map((m, i) => ({ score: m.score, csl: crossrefToCsl(m, `c${i}`) })) };
  }

  // 批量识别参考文献：每条都在 Crossref 里找，分数够高、题目对得上才算
  async function matchMany(texts) {
    const list = (Array.isArray(texts) ? texts : []).slice(0, 300).map((t) => String(t || '').slice(0, 600));
    const out = new Array(list.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const i = next++;
        if (list[i].length < 15) continue;
        try {
          const { candidates } = await search({ q: list[i], rows: 2 });
          const best = candidates[0];
          if (best && plausible(list[i], best)) out[i] = best;
        } catch (e) {
          if ((e.status === 502 && /联网/.test(e.message)) || e.status === 503) throw e;
        }
      }
    };
    await Promise.all(Array.from({ length: 2 }, worker)); // 真正的请求在 throttled() 里排队
    return { results: out };
  }

  // 这篇文献引用的文献：先看 Crossref（出版社登记的参考文献），没有再看 OpenAlex
  async function references(raw) {
    const doi = normDoi(raw);
    if (!doi) throw bad(__('DOI 格式不对'));
    const cr = await getJSON(`https://api.crossref.org/works/${doi.split('/').map(encodeURIComponent).join('/')}`).catch((e) => { if (e.status === 502 && /联网/.test(e.message)) throw e; return null; });
    const m = cr?.message;
    if (m?.reference?.length) {
      const refs = m.reference.map((r) => ({
        doi: normDoi(r.DOI),
        text: cleanText(r.unstructured || [r.author, r.year && `(${r.year})`, r['article-title'] || r['volume-title'], r['journal-title'] || r['series-title'], r.volume, r['first-page']].filter(Boolean).join('. ')),
        author: r.author ? cleanText(r.author) : null,
        year: r.year ? String(r.year).slice(0, 4) : null,
        title: cleanText(r['article-title'] || r['volume-title'] || ''),
      }));
      // 很多出版社只登记了 DOI：成批查出它们的完整信息（题目、作者、年份），能直接排格式、和 PDF 里的条目对上
      const dois = [...new Set(refs.map((r) => r.doi).filter(Boolean))];
      const byDoi = await cslForDois(dois).catch(() => new Map());
      for (const r of refs) {
        const csl = r.doi && byDoi.get(r.doi);
        if (!csl) continue;
        r.csl = csl;
        r.title ||= csl.title || '';
        r.year ||= String(year(csl) || '');
        r.author ||= csl.author?.[0]?.family || csl.author?.[0]?.literal || '';
      }
      return { source: 'crossref', refs };
    }
    const oa = await getJSON(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}?select=id,referenced_works`).catch(() => null);
    const ids = (oa?.referenced_works || []).map((u) => u.split('/').pop()).filter(Boolean);
    if (!ids.length) return { source: null, refs: [] };
    const works = [];
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50).join('|');
      const j = await getJSON(`https://api.openalex.org/works?filter=openalex:${chunk}&per-page=50&select=id,doi,display_name,publication_year,authorships,primary_location,biblio,type`).catch(() => null);
      works.push(...(j?.results || []));
    }
    return {
      source: 'openalex',
      refs: works.map((w, i) => {
        const csl = openalexToCsl(w, `oa${i}`);
        return { doi: normDoi(w.doi), csl, title: csl.title || '', year: String(w.publication_year || ''), author: csl.author?.[0]?.family || '', text: '' };
      }),
    };
  }

  async function renameMeta(oldId, newId) {
    meta ??= await load(metaFile);
    if (!meta[oldId]) return;
    meta[newId] = meta[oldId];
    delete meta[oldId];
    await save(metaFile, meta);
  }

  return { getMeta, getMetaMany, putMeta, renameMeta, lookupDoi, search, matchMany, references };
}

// 查到的条目和原文是不是同一篇：题目的主要词大多出现在原文里，年份（如果有）也对得上
const words = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w));
export function plausible(text, cand) {
  const t = cand.csl?.title;
  if (!t) return false;
  const src = new Set(words(text));
  const tw = words(t);
  if (!tw.length) return false;
  const hit = tw.filter((w) => src.has(w)).length / tw.length;
  const y = year(cand.csl);
  const yearOk = !y || !/\b(1[6-9]|20)\d{2}\b/.test(text) || String(text).includes(String(y));
  const fam = cand.csl.author?.[0]?.family;
  const authorOk = !fam || words(text).includes(words(fam)[0] || '');
  return hit >= 0.7 && yearOk && (authorOk || hit >= 0.9);
}

export const _test = { cleanText };

// ---------- 联网找开放获取的 PDF（OpenAlex + Semantic Scholar，都不需要账号） ----------
const titleWords = (s) => new Set(words(s));
function sameTitle(a, b) {
  const A = titleWords(a), B = [...titleWords(b)];
  if (!A.size || !B.length) return false;
  return B.filter((w) => A.has(w)).length / Math.max(A.size, B.length) >= 0.8;
}

export async function findOpenPdfs({ doi, title }) {
  const d = normDoi(doi);
  const out = [];
  const seen = new Set();
  const add = (url, info) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, ...info });
  };
  let work = null;
  const sel = 'id,doi,title,display_name,open_access,best_oa_location,locations';
  if (d) work = await getJSON(`https://api.openalex.org/works/doi:${encodeURIComponent(d)}?select=${sel}`, { timeout: 8000 }).catch(() => null);
  // DOI 偶尔被 OpenAlex 对到别的文章上：题目对不上就不用，改按题目找
  if (work && title && !sameTitle(title, work.display_name || work.title)) work = null;
  if (!work && title) {
    const j = await getJSON(`https://api.openalex.org/works?search=${encodeURIComponent(String(title).slice(0, 300))}&per-page=3&select=${sel}`, { timeout: 8000 }).catch(() => null);
    work = (j?.results || []).find((w) => sameTitle(title, w.display_name || w.title)) || null;
  }
  if (work) {
    for (const loc of [work.best_oa_location, ...(work.locations || [])]) {
      if (!loc) continue;
      if (loc.pdf_url) add(loc.pdf_url, { source: loc.source?.display_name || new URL(loc.pdf_url).hostname, version: loc.version || '', license: loc.license || '', landing: loc.landing_page_url || '', via: 'OpenAlex' });
    }
    if (!out.length && work.open_access?.oa_url) add(work.open_access.oa_url, { source: new URL(work.open_access.oa_url).hostname, version: '', landing: work.open_access.oa_url, via: 'OpenAlex', page: true });
  }
  // Semantic Scholar 的开放获取 PDF
  const s2id = d ? `DOI:${d}` : null;
  let s2 = null;
  if (s2id) s2 = await getJSON(`https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(s2id)}?fields=title,openAccessPdf`, { timeout: 8000 }).catch(() => null);
  else if (title) {
    const j = await getJSON(`https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(String(title).slice(0, 300))}&limit=3&fields=title,openAccessPdf`, { timeout: 8000 }).catch(() => null);
    s2 = (j?.data || []).find((p) => sameTitle(title, p.title)) || null;
  }
  if (s2 && title && !sameTitle(title, s2.title)) s2 = null;
  if (s2?.openAccessPdf?.url) add(s2.openAccessPdf.url, { source: new URL(s2.openAccessPdf.url).hostname, version: s2.openAccessPdf.status || '', via: 'Semantic Scholar' });
  // Persée / HAL 的网页能直接换成 PDF 地址
  for (const f of [...out]) {
    const pe = /persee\.fr\/doc\/([\w-]+)/.exec(f.url) || /persee\.fr\/doc\/([\w-]+)/.exec(f.landing || '');
    if (pe) { const u = `https://www.persee.fr/docAsPDF/${pe[1]}.pdf`; if (!seen.has(u)) { seen.add(u); out.unshift({ url: u, source: 'Persée', version: 'publishedVersion', via: f.via, landing: `https://www.persee.fr/doc/${pe[1]}`, page: true, browser: true }); } }
    const hal = /(hal\.science|archives-ouvertes\.fr)\/(hal-\d+)(v\d+)?\/?$/.exec(f.url);
    if (hal && f.page) { const u = `https://hal.science/${hal[2]}/document`; if (!seen.has(u)) { seen.add(u); out.unshift({ url: u, source: 'HAL', version: '', via: f.via }); } }
  }
  // Persée 不让程序下载：只留它的 PDF 链接（在浏览器里打开），去掉同一篇的网页链接
  const final = out.filter((f) => !(f.page && !f.browser && out.some((g) => g !== f && g.landing === f.url)));
  return { found: final, oa: Boolean(work?.open_access?.is_oa), title: work?.display_name || s2?.title || title || '' };
}

// 下载一个 PDF 链接（跟随跳转，确认真的是 PDF）
export async function downloadPdf(url, { limit = 300 * 1024 * 1024 } = {}) {
  let r;
  try {
    r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) FocusReader/1.0', accept: 'application/pdf,*/*;q=0.5' }, redirect: 'follow', signal: AbortSignal.timeout(90000) });
  } catch {
    throw bad(__('下载失败，请检查网络'), 502);
  }
  if (!r.ok) throw bad(__`下载失败：网站返回 ${r.status}（可能需要在浏览器里登录或通过机构访问）`, 502);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > limit) throw bad(__('文件太大'), 413);
  if (buf.subarray(0, 1024).toString('latin1').indexOf('%PDF-') < 0) throw bad(__('这个链接打开的是网页，不是 PDF（可能要在浏览器里打开、手动下载）'), 415);
  return buf;
}

// ---------- 按作者、年份（也可以加题目里的词）联网找文献 ----------
// 支持“Granovetter 1973”“Bourdieu Passeron 1964”“(Lutter, 2015)”“Menger et al. 2006”“Smith 2010-2015”这类写法
export function parseAuthorYear(q) {
  let s = String(q || '').normalize('NFC')
    .replace(/\bet\s+al\.?/gi, ' ').replace(/等人?/g, ' ')
    .replace(/[()[\]{},;:."“”'‘’«»&]/g, ' ')
    .replace(/(^|\s)(and|und|et|y|e|和|与|及)(?=\s|$)/gi, ' ');
  let from = null, to = null;
  const range = /(?:^|\s)(1[5-9]\d\d|20\d\d)\s*[-–—~至到]\s*(1[5-9]\d\d|20\d\d)(?=\s|$)/.exec(s);
  if (range) { from = Number(range[1]); to = Number(range[2]); s = s.replace(range[0], ' '); }
  const ys = [...s.matchAll(/(?:^|\s)(1[5-9]\d\d|20\d\d)[a-z]?(?=\s|$)/g)].map((m) => Number(m[1]));
  if (!range && ys.length) { from = Math.min(...ys); to = Math.max(...ys); }
  s = s.replace(/(?:^|\s)(1[5-9]\d\d|20\d\d)[a-z]?(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  return { words: s ? s.split(' ') : [], from, to };
}
const fold = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[‐‑–—-]/g, ' ');
const wordsOf = (s) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const hasCJK = (s) => /[぀-ヿ㐀-鿿가-힯]/.test(s);

export async function searchWorks(query, { limit = 25 } = {}) {
  const { words, from, to } = parseAuthorYear(query);
  if (!words.length) throw bad(__('请输入作者（可以加年份、题目里的词），比如“Granovetter 1973”'));
  const names = words.join(' ');
  const yearOA = from ? (from === to ? `,publication_year:${from}` : `,publication_year:${from}-${to}`) : '';
  const oaSel = 'id,doi,display_name,publication_year,authorships,cited_by_count,primary_location,biblio,type,open_access';
  // 两个来源同时查：OpenAlex 按作者名筛，Crossref 按作者查；再按“每个词都对得上作者姓或题目”过滤
  const [oa, oa2, cr] = await Promise.all([
    getJSON(`https://api.openalex.org/works?filter=raw_author_name.search:${encodeURIComponent(words[0])}${yearOA}&sort=cited_by_count:desc&per-page=50&select=${oaSel}`, { timeout: 10000 }).catch(() => null),
    words.length > 1 ? getJSON(`https://api.openalex.org/works?search=${encodeURIComponent(names)}${yearOA ? `&filter=${yearOA.slice(1)}` : ''}&per-page=25&select=${oaSel}`, { timeout: 10000 }).catch(() => null) : null,
    getJSON(`https://api.crossref.org/works?${new URLSearchParams({ 'query.bibliographic': names, 'query.author': words[0], rows: '40', select: 'DOI,title,subtitle,author,editor,issued,published-print,published-online,is-referenced-by-count,container-title,short-container-title,type,volume,issue,page,publisher,ISSN,ISBN,URL', ...(from ? { filter: `from-pub-date:${from},until-pub-date:${to}-12-31` } : {}) })}`, { timeout: 12000 }).catch(() => null),
  ]);
  const out = new Map();
  const add = (r) => {
    if (!r.title) return;
    if (from && r.year && (r.year < from || r.year > to)) return;
    const authorWords = new Set(r.authorNames.flatMap(wordsOf));
    const authorText = fold(r.authorNames.join(' '));
    const titleWords = new Set(wordsOf(r.title));
    let byAuthor = 0;
    // 姓：名字最后一段（连字符的复姓整体算一个）
    const fams = r.authorNames.map((n) => fold(String(n).trim().split(/\s+/).pop()).replace(/\s+/g, ' ').trim());
    for (const w of words) {
      const f = fold(w);
      const fw = wordsOf(w);
      const inAuthor = hasCJK(w) ? authorText.includes(f) : fw.length && fw.every((x) => authorWords.has(x));
      if (inAuthor) {
        const i = fams.indexOf(fw.join(' '));
        byAuthor += i === 0 ? 4 : i > 0 ? 2 : 1; // 第一作者的姓 > 其他作者的姓 > 名字里的某个词
        continue;
      }
      if (fw.length && fw.every((x) => titleWords.has(x))) continue;
      return; // 有一个词对不上：不要
    }
    if (!byAuthor) return; // 至少要有一个是作者
    const key = r.doi ? `doi:${r.doi}` : `t:${wordsOf(r.title).join(' ')}|${r.year}`;
    const old = out.get(key);
    if (!old) out.set(key, { ...r, byAuthor });
    else { old.cited = Math.max(old.cited || 0, r.cited || 0); old.oaUrl ||= r.oaUrl; old.issn ||= r.issn; }
  };
  for (const w of [...(oa?.results || []), ...(oa2?.results || [])]) {
    const src = w.primary_location?.source;
    add({
      title: w.display_name, year: w.publication_year, doi: normDoi(w.doi), cited: w.cited_by_count || 0,
      authorNames: (w.authorships || []).map((a) => a.author?.display_name || a.raw_author_name).filter(Boolean),
      journal: src?.display_name || '', issn: src?.issn_l || src?.issn?.[0] || null,
      oaUrl: w.open_access?.oa_url || null, csl: openalexToCsl(w, 'w'),
    });
  }
  for (const m of cr?.message?.items || []) {
    const csl = crossrefToCsl(m, 'w');
    add({
      title: csl.title, year: csl.issued?.['date-parts']?.[0]?.[0] || null, doi: normDoi(m.DOI), cited: m['is-referenced-by-count'] || 0,
      authorNames: (m.author || []).map((a) => [a.given, a.family].filter(Boolean).join(' ') || a.name).filter(Boolean),
      journal: first(m['container-title']) || '', issn: first(m.ISSN) || null, oaUrl: null, csl,
    });
  }
  if (!oa && !cr) throw bad(__('联网查询失败（OpenAlex 和 Crossref 都没有响应），稍后再试'), 502);
  // 作者对上的词越多越靠前，其次被引多的在前
  const list = [...out.values()].sort((a, b) => (b.byAuthor - a.byAuthor) || (b.cited - a.cited)).slice(0, limit);
  return {
    parsed: { words, from, to },
    items: list.map(({ byAuthor, authorNames, ...r }) => ({ ...r, authors: authorNames.length > 4 ? __`${authorNames.slice(0, 3).join(', ')} 等` : authorNames.join(', ') })),
  };
}
