// 引用：
//   · 本篇：自动认出文献（Zotero / PDF 里的 DOI / 按题目在 Crossref 查），给出各种引用格式的参考文献条目和文中引用，一键复制（带格式）
//   · 参考文献：这篇文献引用了哪些文献（PDF 末尾的列表 + Crossref / OpenAlex），哪些已经在 Zotero 里，正文里在哪儿引用了它
//   · 选中原文按 Q：复制“引文”+（作者, 年份, 页码）；⌘⇧C：复制本篇的参考文献条目
//   · 分类、笔记里多篇文献一起出参考文献列表
import { h, api, toast, debounce, escapeHtml, stripTags, downloadBlob } from './util.js';
import { icon } from './icons.js';
import { S, settings } from './settings.js';
import { app } from './app.js';
import { findReferences, findMentions, titleKey } from './refs.js';
import { documentLanguage } from './speech.js';

import { t as __ } from '/js/i18n.js';
const enc = encodeURIComponent;
let styles = null;
export async function getStyles() {
  styles ??= await api('/api/cite/styles');
  return styles;
}
export const currentStyle = () => styles?.find((s) => s.id === S.citeStyle) || styles?.[0] || { id: 'apa', label: 'APA', kind: 'author-date' };

// ---------- 小工具 ----------

const yearOf = (c) => c?.issued?.['date-parts']?.[0]?.[0] || /\d{4}/.exec(c?.issued?.raw || '')?.[0] || '';
function authorsShort(c) {
  const a = (c?.author || c?.editor || []).map((n) => n.family || n.literal).filter(Boolean);
  if (!a.length) return '';
  return a.length > 3 ? __`${a.slice(0, 3).join(', ')} 等` : a.join(', ');
}

// citeproc 的 HTML 只留排版需要的标签
const ALLOWED = new Set(['I', 'B', 'EM', 'STRONG', 'SUP', 'SUB', 'SPAN', 'DIV', 'BR']);
function safeHtml(html) {
  const t = document.createElement('template');
  t.innerHTML = String(html || '');
  const walk = (node) => {
    for (const el of [...node.children]) {
      walk(el);
      if (!ALLOWED.has(el.tagName)) { el.replaceWith(...el.childNodes); continue; }
      for (const a of [...el.attributes]) {
        if (a.name === 'class' && /^csl-/.test(a.value)) continue;
        if (a.name === 'style' && /^font-(variant|style|weight)\s*:[^;]*;?$/.test(a.value.trim())) continue;
        el.removeAttribute(a.name);
      }
    }
  };
  walk(t.content);
  return t.innerHTML;
}

// 编号样式的条目是两个 div（[1] 和正文），复制时合成一行
const inlineEntry = (html) => safeHtml(html)
  .replace(/<div class="csl-left-margin">(.*?)<\/div>\s*<div class="csl-right-inline">/g, '$1 ')
  .replace(/<\/?div[^>]*>/g, '')
  .trim();

export async function copyRich(html, text) {
  try {
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([`<meta charset="utf-8">${html}`], { type: 'text/html' }),
      'text/plain': new Blob([text], { type: 'text/plain' }),
    })]);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}

function bibHtml(entries, kind) {
  const hang = kind === 'numeric' ? '' : ' style="margin-left:2em;text-indent:-2em"';
  return entries.map((b) => `<p${hang}>${inlineEntry(b.html)}</p>`).join('');
}

// 排好的 HTML → Markdown（笔记里用）：斜体、粗体保留，其余去掉
export function htmlToMd(html) {
  const t = document.createElement('template');
  t.innerHTML = inlineEntry(html);
  const walk = (node) => [...node.childNodes].map((c) => {
    if (c.nodeType === 3) return c.textContent.replace(/([*_`\\[\]])/g, '\\$1');
    const inner = walk(c);
    if (/^(I|EM)$/.test(c.tagName)) return inner.trim() ? `*${inner}*` : inner;
    if (/^(B|STRONG)$/.test(c.tagName)) return inner.trim() ? `**${inner}**` : inner;
    if (c.tagName === 'SUP') return `^${inner}^`;
    return inner;
  }).join('');
  return walk(t.content).replace(/\s+/g, ' ').trim();
}

export async function formatItems(items, { style = S.citeStyle, locator } = {}) {
  return api('/api/cite/format', { method: 'POST', json: { style, items, locator: locator || undefined, label: 'page' } });
}

// ---------- 认出当前文献 ----------

const metas = new Map(); // 文献 id → { csl, source }
const unknown = new Map(); // 没认出来的结果（候选），这次打开期间不重复联网查

async function pagesText(pages) {
  const v = app.viewer;
  const out = [];
  for (const i of pages) if (i < v.pages.length) out.push((await v.pageText(i).catch(() => [])).join(' '));
  return out.join(' ');
}

const DOI_RE = /(?:doi\s*[:：]?\s*|doi\.org\/|dx\.doi\.org\/)?\b(10\.\d{4,9}\/[^\s"<>,;]+)/gi;
async function findDoi(text) {
  try {
    const md = await app.viewer.pdf.getMetadata();
    const fromMeta = [md?.metadata?.get?.('prism:doi'), md?.metadata?.get?.('dc:identifier'), md?.info?.doi, md?.info?.Subject, md?.info?.Keywords]
      .map((s) => /10\.\d{4,9}\/[^\s"<>,;]+/.exec(String(s || ''))?.[0]).find(Boolean);
    if (fromMeta) return fromMeta.replace(/[.)\]]+$/, '');
  } catch {}
  const found = [...text.matchAll(DOI_RE)].map((m) => ({ doi: m[1].replace(/[.)\]]+$/, ''), tagged: /doi/i.test(m[0]) }));
  const best = found.find((f) => f.tagged) || found[0];
  if (best) return best.doi;
  const arxiv = /arXiv:\s?(\d{4}\.\d{4,5})(v\d+)?/i.exec(text);
  return arxiv ? `10.48550/arXiv.${arxiv[1]}` : null;
}

// 第一页上字号最大的几行，多半是题目
async function guessTitle() {
  const v = app.viewer;
  for (const i of [0, 1]) {
    const lines = (await v.getLines(i).catch(() => [])).filter((l) => !l.pseudo && l.text.trim().length > 2);
    if (!lines.length) continue;
    const H = v.pages[i].vp1.height;
    const hs = lines.map((l) => l.h).sort((a, b) => a - b);
    const body = hs[Math.floor(hs.length / 2)];
    const top = lines.filter((l) => l.top < H * 0.6 && l.h >= body * 1.3 && /\p{L}{3}/u.test(l.text) && !/jstor|downloaded|copyright|journal|vol\.|volume/i.test(l.text));
    if (!top.length) continue;
    const maxH = Math.max(...top.map((l) => l.h));
    const big = top.filter((l) => l.h >= maxH * 0.85);
    const t = big.map((l) => l.text.trim()).join(' ').replace(/\s+/g, ' ');
    if (t.length >= 10) return t.slice(0, 250);
  }
  return '';
}

const words = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/<[^>]+>/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
// 查到的条目是不是这篇：题目的词大多出现在前两页，第一作者的姓也在
function looksLike(csl, text, strict = false) {
  const src = new Set(words(text));
  const tw = words(csl?.title);
  if (!tw.length) return false;
  const hit = tw.filter((w) => src.has(w)).length / tw.length;
  const fam = words(csl.author?.[0]?.family || csl.author?.[0]?.literal || '')[0];
  const authorOk = !fam || src.has(fam);
  return strict ? hit >= 0.9 && authorOk : hit >= 0.75 && authorOk;
}

async function saveMeta(doc, meta) {
  metas.set(doc.id, meta);
  unknown.delete(doc.id);
  if (meta.source === 'zotero') return;
  await api(`/api/cite/meta?id=${enc(doc.id)}`, { method: 'PUT', json: { csl: meta.csl, source: meta.source } }).catch((e) => toast(__`保存文献信息失败：${e.message}`, { error: true }));
}

async function identify(doc) {
  const text = await pagesText([0, 1]);
  const candidates = [];
  const doi = await findDoi(text);
  if (doi) {
    try {
      const r = await api(`/api/cite/doi?doi=${enc(doi)}`);
      if (r.csl && looksLike(r.csl, text)) { const meta = { csl: r.csl, source: 'doi' }; await saveMeta(doc, meta); return meta; }
      if (r.csl) candidates.push(r.csl);
    } catch {}
  }
  const query = (await guessTitle()) || doc.title || '';
  // 只有一串编号 / 文件名可查时不去搜（只会搜出不相干的东西）
  const codeLike = /^[0-9a-f]{8}-[0-9a-f]{4}-|^[0-9a-f-]{20,}$|^[\w-]+\.pdf$/i.test(query.trim());
  if (query.length >= 8 && !codeLike) {
    try {
      const r = await api(`/api/cite/search?q=${enc([query, doc.creators || ''].join(' ').trim())}`);
      const good = r.candidates.find((c) => looksLike(c.csl, text, true));
      if (good) { const meta = { csl: good.csl, source: 'crossref' }; await saveMeta(doc, meta); return meta; }
      candidates.push(...r.candidates.map((c) => c.csl));
    } catch (e) {
      return { csl: null, candidates, query, error: e.message };
    }
  }
  return { csl: null, candidates: candidates.slice(0, 5), query };
}

const inflight = new Map();
export function metaFor(doc, opts = {}) {
  if (!doc) return Promise.resolve(null);
  if (!opts.fresh && metas.has(doc.id)) return Promise.resolve(metas.get(doc.id));
  const key = `${doc.id}|${opts.identify !== false}`;
  if (!inflight.has(key)) inflight.set(key, readMeta(doc, opts).finally(() => inflight.delete(key)));
  return inflight.get(key);
}

async function readMeta(doc, { identify: auto = true, fresh = false } = {}) {
  let saved = null;
  try { saved = (await api(`/api/cite/meta?id=${enc(doc.id)}`)).meta; } catch {}
  let meta = saved?.source === 'manual' ? saved : null;
  if (!meta && doc.zotero) {
    try {
      const z = await api(`/api/cite/zotero?key=${enc(doc.zotero.parentKey || doc.zotero.key)}${doc.zotero.lib ? `&lib=${enc(doc.zotero.lib)}` : ''}`);
      if (z.csl) meta = { csl: z.csl, source: 'zotero', zoteroKey: z.key };
    } catch {}
  }
  if (!meta && saved) meta = saved;
  if (meta?.csl) { metas.set(doc.id, meta); return meta; }
  if (auto && S.citeOnline) {
    if (!fresh && unknown.has(doc.id)) return unknown.get(doc.id);
    const r = await identify(doc);
    if (!r.csl && !r.error) unknown.set(doc.id, r);
    return r;
  }
  return { csl: null, candidates: [], query: (await guessTitle()) || doc.title || '' };
}

// ---------- 页码：PDF 第几页 → 期刊上印的页码 ----------

const pageOffsets = new Map();
export async function printedPage(index) {
  const doc = app.doc, v = app.viewer;
  if (!doc) return String(index + 1);
  if (!pageOffsets.has(doc.id)) {
    let off = null;
    // 页眉页脚里单独的数字，和 PDF 页号的差在多页上一致，就是页码偏移
    const votes = new Map();
    for (let i = 0; i < Math.min(v.pages.length, 14); i++) {
      const lines = await v.getLines(i).catch(() => []);
      const H = v.pages[i].vp1.height;
      for (const l of lines) {
        if (l.pseudo || (l.top > H * 0.12 && l.bottom < H * 0.9)) continue;
        for (const m of l.text.matchAll(/(?:^|\s)(\d{1,4})(?=\s|$)/g)) {
          const d = Number(m[1]) - i;
          if (d < -2 || d > 9000) continue;
          if (!votes.has(d)) votes.set(d, new Set());
          votes.get(d).add(i);
        }
      }
    }
    const best = [...votes].sort((a, b) => b[1].size - a[1].size)[0];
    if (best && best[1].size >= Math.min(3, Math.max(2, Math.floor(v.pages.length / 3)))) off = best[0];
    if (off == null) {
      const csl = metas.get(doc.id)?.csl;
      const m = /^(\d+)-(\d+)$/.exec(csl?.page || '');
      if (m) {
        const len = Number(m[2]) - Number(m[1]) + 1;
        if (len === v.pages.length) off = Number(m[1]);
        else if (len === v.pages.length - 1) off = Number(m[1]) - 1; // 前面多一页封面（JSTOR）
      }
    }
    pageOffsets.set(doc.id, off);
  }
  const off = pageOffsets.get(doc.id);
  if (off != null && index + off > 0) return String(index + off);
  const label = v.pages[index]?.label;
  return String(label || index + 1);
}

// ---------- 快速复制 ----------

export async function quickCopy() {
  const doc = app.doc;
  if (!doc) { toast(__('先打开一篇文献')); return; }
  await getStyles();
  const meta = await metaFor(doc);
  if (!meta?.csl) { toast(__('还没认出这篇文献'), { action: { label: __('去确认'), run: () => app.sidebar.open('cite') } }); return; }
  const r = await formatItems([{ ...meta.csl, id: 'this' }]);
  const b = r.bib[0];
  if (!b) { toast(__('这个格式排不出来，换一种试试'), { error: true }); return; }
  await copyRich(bibHtml([b], r.style.kind), b.text.replace(/^\[\d+\]\s*/, ''));
  toast(__`已复制参考文献（${r.style.label}）`, { action: { label: __('换格式'), run: () => app.sidebar.open('cite') } });
}

// 选中原文 → “引文”（作者, 年份, 页码）
export async function quoteSelection(info) {
  const doc = app.doc;
  if (!doc || !info?.text) return;
  await getStyles();
  const meta = await metaFor(doc);
  if (!meta?.csl) { toast(__('还没认出这篇文献，先在“引用”里确认一下'), { action: { label: __('打开'), run: () => app.sidebar.open('cite') } }); return; }
  const page = await printedPage(info.page);
  const r = await formatItems([{ ...meta.csl, id: 'this' }], { locator: page });
  const c = r.cites.this || {};
  const form = c.page || c.notePage || c.paren || c.note;
  const fr = documentLanguage() === 'fr' || /[àâçéèêëîïôûùüÿœ]/i.test(info.text) && /\b(le|la|les|des|est|une)\b/i.test(info.text);
  const cjk = /[一-鿿]/.test(info.text);
  const [o, cl] = fr ? ['« ', ' »'] : cjk ? ['“', '”'] : ['“', '”'];
  const body = info.text.replace(/\s+/g, ' ').trim();
  const text = `${o}${body}${cl}${form ? ` ${form.text}` : ''}`;
  const html = `${escapeHtml(o + body + cl)}${form ? ` ${safeHtml(form.html)}` : ''}`;
  await copyRich(html, text);
  app.selection.hideMenu?.();
  toast(__`已复制引文 ${form ? form.text : ''}`);
}

// ---------- 多篇文献的参考文献列表（分类、笔记） ----------

export function docRef(id, extra = {}) {
  const m = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(id);
  return { id, zoteroKey: extra.zoteroKey || (m ? m[2] : null), zoteroLib: extra.zoteroLib || (m ? m[1] || '' : null) };
}

export async function cslForDocs(list) {
  const out = {};
  const rest = [];
  for (const d of list) {
    if (app.doc && d.id === app.doc.id) {
      const m = await metaFor(app.doc, { identify: false });
      if (m?.csl) { out[d.id] = m.csl; continue; }
    }
    rest.push(docRef(d.id, d));
  }
  if (rest.length) {
    const r = await api('/api/cite/docs', { method: 'POST', json: { docs: rest } });
    for (const [id, v] of Object.entries(r)) if (v?.csl) out[id] = v.csl;
  }
  return out;
}

export async function copyBibliography(list, { title = '' } = {}) {
  if (!list.length) { toast(__('这里没有文献')); return; }
  await getStyles();
  const busy = toast(__('正在生成参考文献…'), { timeout: 60000 });
  try {
    const csl = await cslForDocs(list);
    const items = list.filter((d) => csl[d.id]).map((d) => ({ ...csl[d.id], id: d.id }));
    const missing = list.filter((d) => !csl[d.id]);
    if (!items.length) { toast(__('这些文献都还没有文献信息：打开它们，在“引用”里确认一下'), { error: true, timeout: 5000 }); return; }
    const r = await formatItems(items);
    await copyRich(bibHtml(r.bib, r.style.kind), r.bib.map((b) => b.text).join('\n'));
    toast(__`已复制 ${title ? __`“${title}”的` : ''}参考文献 ${r.bib.length} 条（${r.style.label}）${missing.length ? __`；${missing.length} 篇还没有文献信息：${missing.slice(0, 3).map((d) => d.title || d.id).join('、')}${missing.length > 3 ? '…' : ''}` : ''}`, { timeout: missing.length ? 7000 : 3000 });
  } catch (e) {
    toast(__`生成失败：${e.message}`, { error: true });
  } finally {
    busy.remove();
  }
}

// ---------- 侧栏“引用” ----------

let scope = 'this';
export async function renderCite(box) {
  await getStyles().catch(() => null);
  if (!styles) { box.append(h('div.cite-empty', {}, __('引用功能需要重启 Focus Reader 的服务后才能用（关掉再打开，或者重新登录电脑）。'))); return; }
  const seg = h('div.seg.scope-seg', {}, [['this', __('引用本篇')], ['refs', __('它引用的文献')]].map(([k, label]) => h('button' + (scope === k ? '.on' : ''), {
    onclick: () => { scope = k; app.sidebar.refresh(); },
  }, label)));
  const inner = h('div.cite-panel');
  box.append(h('div', { style: { padding: '0 4px 8px' } }, seg), inner);
  if (!app.doc) { inner.append(h('div.cite-empty', {}, __('打开一篇文献后，这里会给出它的各种引用格式（APA、MLA、芝加哥、GB/T 7714……），以及它引用了哪些文献。'))); return; }
  if (scope === 'refs') return renderRefs(inner);
  return renderThis(inner);
}

const rerender = () => { if (app.sidebar.isOpen && app.sidebar.current === 'cite') app.sidebar.refresh(); };

function styleChips(onChange) {
  return h('div.cite-styles', {}, styles.map((s) => h('button.chip' + (s.id === S.citeStyle ? '.on' : ''), {
    title: s.name,
    onclick: () => { settings.set('citeStyle', s.id); onChange(); },
  }, s.label)));
}

// 期刊指标一行：分区 / 等级 / 被引，点开看详情和查询平台
function journalLine(c) {
  const name = stripTags(c['container-title'] || '');
  if (!name && !c.ISSN) return null;
  const line = h('div.jline', { title: __('点击查看期刊指标和权威查询平台') });
  import('./journals.js').then(async (m) => {
    const [info] = await m.lookupJournals([{ issn: c.ISSN, name }]);
    const b = m.journalBadges(info);
    line.replaceChildren(b || h('span.muted.small-text', {}, __('期刊指标')), h('span.link-btn', {}, __('详情 ›')));
    line.onclick = (e) => m.journalPopover(e, { issn: c.ISSN, name });
  });
  return line;
}

const SOURCE = { zotero: __('来自 Zotero'), doi: __('按 DOI 识别'), crossref: __('在 Crossref 找到'), manual: __('手动填写') };

async function renderThis(box) {
  const doc = app.doc;
  const status = h('div.cite-empty', {}, __('正在认出这篇文献…'));
  box.append(status);
  const meta = await metaFor(doc);
  if (app.doc !== doc) return;
  status.remove();
  if (!meta?.csl) return renderIdentify(box, doc, meta || {});

  const c = meta.csl;
  box.append(h('div.cite-card', {},
    h('div.cite-title', {}, stripTags(c.title || __('(无题目)'))),
    h('div.muted.small-text', {}, [authorsShort(c), yearOf(c), stripTags(c['container-title'] || c.publisher || '')].filter(Boolean).join(' · ')),
    journalLine(c),
    h('div.cite-src', {},
      h('span.cite-badge', {}, SOURCE[meta.source] || meta.source),
      c.DOI ? h('a.cite-link', { href: `https://doi.org/${c.DOI}`, target: '_blank', rel: 'noopener' }, 'DOI') : null,
      h('span', { style: { flex: '1' } }),
      h('button.link-btn', { onclick: () => editMeta(box, doc, meta) }, __('修改')),
      meta.source !== 'zotero' ? h('button.link-btn', { onclick: async () => { metas.delete(doc.id); unknown.delete(doc.id); await api(`/api/cite/meta?id=${enc(doc.id)}`, { method: 'DELETE' }).catch(() => {}); app.sidebar.refresh(); } }, __('重新识别')) : null,
    )));

  const out = h('div.cite-out');
  const page = h('input.cite-page', { value: await printedPage(app.viewer.currentPageIndex()), placeholder: __('页码'), title: __('文中引用里的页码（默认是当前页在期刊上的页码，可以改，比如 12–14）') });
  const render = async () => {
    let r;
    try { r = await formatItems([{ ...c, id: 'this' }], { locator: page.value.trim() }); } catch (e) { out.replaceChildren(h('div.cite-empty', {}, e.message)); return; }
    out.replaceChildren(...outputRows(r, page));
  };
  page.addEventListener('input', debounce(render, 300));
  box.append(styleChips(() => { box.querySelectorAll('.cite-styles .chip').forEach((b) => b.classList.toggle('on', b.title === currentStyle().name)); render(); }), out);
  await render();

  box.append(h('div.cite-section', {},
    h('div.cite-h', {}, __('导出')),
    h('div.cite-exports', {},
      ...[['BibTeX', 'bibtex'], ['RIS', 'ris'], ['CSL-JSON', 'csljson']].map(([l, f]) => h('button.btn.small', { onclick: () => exportItems([{ ...c, id: 'this' }], f) }, l)),
    ),
    h('div.muted.small-text.cite-tip', {}, __('复制后在 Zotero 里按“文件 → 从剪贴板导入”就能加进文库；LaTeX 直接粘进 .bib 文件。')),
  ));
  box.append(h('div.muted.small-text.cite-tip', {}, __('快捷键：⌘⇧C 复制本篇的参考文献条目；在文中选中一句话按 Q，复制“引文”加上（作者, 年份, 页码）。')));
}

function outputRows(r, pageInput) {
  const c = r.cites.this || {};
  const kind = r.style.kind;
  const bib = r.bib[0];
  const rows = [];
  const seen = new Set();
  const row = (label, f, extra) => {
    if (!f?.text || seen.has(f.text)) return;
    seen.add(f.text);
    const html = safeHtml(f.html);
    const copy = () => copyRich(html, f.text).then(() => toast(__`已复制：${f.text.length > 60 ? `${f.text.slice(0, 58)}…` : f.text}`));
    rows.push(h('div.cite-row', { onclick: copy, title: __('点击复制') }, h('span.cite-label', {}, label, extra || null), h('div.cite-text', { html }), h('button.icon-btn.small', { title: __('复制'), html: icon('copy'), onclick: (e) => { e.stopPropagation(); copy(); } })));
  };
  const out = [];
  if (bib) {
    const html = inlineEntry(bib.html);
    const text = bib.text.replace(/^\[\d+\]\s*/, '');
    const copy = () => copyRich(bibHtml([bib], kind), text).then(() => toast(__('已复制参考文献条目')));
    out.push(h('div.cite-section', {}, h('div.cite-h', {}, __('参考文献条目')),
      h('div.cite-row.cite-bib', { onclick: copy, title: __('点击复制（粘到 Word 里保留斜体）') }, h('div.cite-text', { html }), h('button.icon-btn.small', { title: __('复制'), html: icon('copy'), onclick: (e) => { e.stopPropagation(); copy(); } }))));
  }
  const pageLabel = h('span.cite-pagebox', {}, __('第'), pageInput, __('页'));
  if (kind === 'note') {
    row(__('首次脚注'), c.note);
    row(__('首次脚注（带页码）'), c.notePage);
    row(__('再次引用（简短）'), c.noteShort);
  } else {
    row(kind === 'numeric' ? __('编号') : __('括号式'), c.paren);
    row(__('带页码'), c.page);
    row(__('叙述式'), c.narrative);
    row(__('叙述式带页码'), c.narrativePage);
    row(__('只写年份'), c.year);
  }
  out.push(h('div.cite-section', {}, h('div.cite-h', {}, kind === 'note' ? __('脚注') : __('文中引用'), pageLabel), ...rows));
  return out;
}

async function exportItems(items, format, { download = false } = {}) {
  try {
    const { text } = await api('/api/cite/export', { method: 'POST', json: { items, format } });
    if (download) {
      downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `references.${format === 'ris' ? 'ris' : format === 'csljson' ? 'json' : 'bib'}`);
      return;
    }
    await navigator.clipboard.writeText(text);
    toast(__`已复制 ${format === 'bibtex' ? 'BibTeX' : format === 'ris' ? 'RIS' : 'CSL-JSON'}${items.length > 1 ? __`（${items.length} 条）` : ''}`);
  } catch (e) {
    toast(__`导出失败：${e.message}`, { error: true });
  }
}

// 没认出来：候选、DOI、题目搜索、手动填写
function renderIdentify(box, doc, meta) {
  const card = h('div.cite-card');
  box.append(card);
  card.append(h('div.cite-title', {}, __('还没认出这篇文献')),
    h('div.muted.small-text', {}, S.citeOnline ? (meta.error || __('在 PDF 里没找到 DOI，也没能按题目确定是哪一篇。从下面选一个，或者输入 DOI、手动填写。')) : __('已关闭联网查找（设置 → 引用）。可以手动填写文献信息。')));
  const pick = (csl, source) => async () => { await saveMeta(doc, { csl, source }); rerender(); };
  if (meta.candidates?.length) {
    card.append(h('div.cite-h', {}, __('是下面这篇吗？')));
    for (const c of meta.candidates) {
      card.append(h('div.cite-cand', {},
        h('div', {}, h('div.cite-cand-title', {}, stripTags(c.title || '')), h('div.muted.small-text', {}, [authorsShort(c), yearOf(c), stripTags(c['container-title'] || '')].filter(Boolean).join(' · '))),
        h('button.btn.small', { onclick: pick(c, c.DOI ? 'doi' : 'crossref') }, __('是这篇'))));
    }
  }
  if (S.citeOnline) {
    const doiIn = h('input.cite-input', { placeholder: __('DOI，比如 10.1086/225469') });
    const qIn = h('input.cite-input', { placeholder: __('题目（可以加作者、年份）'), value: meta.query || '' });
    const list = h('div');
    card.append(
      h('div.cite-h', {}, __('输入 DOI')),
      h('div.cite-line', {}, doiIn, h('button.btn.small', { onclick: async () => {
        try { const r = await api(`/api/cite/doi?doi=${enc(doiIn.value.trim())}`); await pick(r.csl, 'doi')(); } catch (e) { toast(e.message, { error: true }); }
      } }, __('查找'))),
      h('div.cite-h', {}, __('按题目搜索')),
      h('div.cite-line', {}, qIn, h('button.btn.small', { onclick: async () => {
        list.replaceChildren(h('div.muted.small-text', {}, __('正在搜索…')));
        try {
          const r = await api(`/api/cite/search?q=${enc(qIn.value.trim())}`);
          list.replaceChildren(...r.candidates.map(({ csl: c }) => h('div.cite-cand', {},
            h('div', {}, h('div.cite-cand-title', {}, stripTags(c.title || '')), h('div.muted.small-text', {}, [authorsShort(c), yearOf(c), stripTags(c['container-title'] || '')].filter(Boolean).join(' · '))),
            h('button.btn.small', { onclick: pick(c, c.DOI ? 'doi' : 'crossref') }, __('是这篇')))));
          if (!r.candidates.length) list.replaceChildren(h('div.muted.small-text', {}, __('没有找到')));
        } catch (e) { list.replaceChildren(h('div.muted.small-text', {}, e.message)); }
      } }, __('搜索'))),
      list,
    );
  }
  card.append(h('div.cite-line', { style: { marginTop: '10px' } }, h('button.btn.small', { onclick: () => editMeta(box, doc, { csl: { type: 'article-journal', title: meta.query || doc.title || '' } }) }, __('手动填写'))));
}

const TYPES = [['article-journal', __('期刊文章')], ['book', __('图书')], ['chapter', __('图书章节')], ['paper-conference', __('会议论文')], ['thesis', __('学位论文')], ['report', __('报告 / 工作论文')], ['webpage', __('网页')], ['article-newspaper', __('报纸文章')]];

function editMeta(box, doc, meta) {
  const c = meta.csl || {};
  const names = (arr) => (arr || []).map((n) => n.literal || [n.family, n.given].filter(Boolean).join(', ')).join('\n');
  const f = {
    type: h('select.cite-input', {}, TYPES.map(([v, l]) => h('option', { value: v, selected: c.type === v }, l))),
    title: h('textarea.cite-input', { rows: 2 }, stripTags(c.title || '')),
    author: h('textarea.cite-input', { rows: 3, placeholder: __('每行一位：姓, 名\n机构作者直接写名称') }, names(c.author)),
    year: h('input.cite-input', { value: yearOf(c), placeholder: '2015' }),
    container: h('input.cite-input', { value: stripTags(c['container-title'] || ''), placeholder: __('期刊名 / 书名 / 会议名') }),
    volume: h('input.cite-input', { value: c.volume || '' }),
    issue: h('input.cite-input', { value: c.issue || '' }),
    page: h('input.cite-input', { value: c.page || '', placeholder: '329-358' }),
    editor: h('textarea.cite-input', { rows: 2, placeholder: __('每行一位：姓, 名') }, names(c.editor)),
    publisher: h('input.cite-input', { value: c.publisher || '' }),
    place: h('input.cite-input', { value: c['publisher-place'] || '' }),
    doi: h('input.cite-input', { value: c.DOI || '' }),
    url: h('input.cite-input', { value: c.URL || '' }),
  };
  const field = (label, el, half) => h('label.cite-field' + (half ? '.half' : ''), {}, h('span', {}, label), el);
  const parseNames = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean).map((x) => {
    if (!x.includes(',')) return /\s/.test(x) && /^[\p{Lu}]/u.test(x) && x.split(/\s+/).length <= 3 && !/(university|institute|association|bureau|office|ministry|council|organization|organisation|commission|大学|研究所|委员会|局|部)/i.test(x)
      ? { given: x.split(/\s+/).slice(0, -1).join(' '), family: x.split(/\s+/).pop() } : { literal: x };
    const [family, ...given] = x.split(',');
    return { family: family.trim(), given: given.join(',').trim() };
  });
  const form = h('div.cite-card.cite-form', {},
    h('div.cite-title', {}, __('文献信息')),
    meta.source === 'zotero' ? h('div.muted.small-text', {}, __('这里改的只用于本阅读器的引用，不会改 Zotero 里的条目。')) : null,
    field(__('类型'), f.type), field(__('题目'), f.title), field(__('作者'), f.author),
    h('div.cite-fields', {}, field(__('年份'), f.year, true), field(__('页码'), f.page, true)),
    field(__('期刊 / 书名'), f.container),
    h('div.cite-fields', {}, field(__('卷'), f.volume, true), field(__('期'), f.issue, true)),
    field(__('编者（图书章节）'), f.editor),
    h('div.cite-fields', {}, field(__('出版社 / 机构'), f.publisher, true), field(__('出版地'), f.place, true)),
    field('DOI', f.doi), field(__('网址'), f.url),
    h('div.cite-line', {},
      h('button.btn.small', { onclick: () => app.sidebar.refresh() }, __('取消')),
      h('button.btn.small.primary', { onclick: async () => {
        const csl = {
          type: f.type.value, title: f.title.value.trim(), author: parseNames(f.author.value), editor: parseNames(f.editor.value),
          issued: f.year.value.trim() ? { 'date-parts': [[Number(f.year.value.trim()) || f.year.value.trim()]] } : undefined,
          'container-title': f.container.value.trim(), volume: f.volume.value.trim(), issue: f.issue.value.trim(), page: f.page.value.trim(),
          publisher: f.publisher.value.trim(), 'publisher-place': f.place.value.trim(), DOI: f.doi.value.trim(), URL: f.url.value.trim(),
        };
        if (!csl.title) { toast(__('至少要有题目')); return; }
        try {
          const saved = await api(`/api/cite/meta?id=${enc(doc.id)}`, { method: 'PUT', json: { csl, source: 'manual' } });
          metas.set(doc.id, saved);
          pageOffsets.delete(doc.id);
          app.sidebar.refresh();
        } catch (e) { toast(e.message, { error: true }); }
      } }, __('保存'))),
  );
  box.replaceChildren(form);
  f.title.focus();
}

// ---------- 它引用的文献 ----------

const refCache = new Map(); // 文献 id → { entries, source, heading }
let refView = 'text';
let refSort = 'order';
let refFilter = '';

// 同一篇同时只读一次（侧栏连着刷新两次时共用一个结果，联网识别的进度不会丢）
function loadRefs(doc, opts = {}) {
  if (!refCache.has(doc.id)) {
    const p = readRefs(doc, opts);
    refCache.set(doc.id, p);
    p.catch(() => refCache.delete(doc.id));
  }
  return refCache.get(doc.id);
}

async function readRefs(doc, { online = S.citeOnline, onStatus } = {}) {
  const v = app.viewer;
  onStatus?.(__('正在读取 PDF 末尾的参考文献…'));
  const pdf = await findReferences(v);
  let entries = pdf?.entries || [];
  const st = { entries, source: entries.length ? 'pdf' : null, heading: pdf?.heading || null, footnotes: Boolean(pdf?.footnotes), reason: pdf?.reason, online: null };
  if (entries.length) {
    const mentions = await findMentions(v, entries, pdf.heading);
    entries.forEach((e, i) => { e.mentions = mentions[i]; });
  }
  // 联网：出版社登记的参考文献（有 DOI，能直接出格式）
  if (online) {
    const meta = await metaFor(doc, { identify: false }).catch(() => null);
    const doi = meta?.csl?.DOI;
    if (doi) {
      onStatus?.(__('正在查 Crossref / OpenAlex…'));
      try {
        const r = await api(`/api/cite/refs?doi=${enc(doi)}`);
        st.online = r.source;
        if (r.refs.length) {
          if (!entries.length) {
            entries = r.refs.map((x, i) => ({ n: i + 1, text: x.text || '', doi: x.doi, csl: x.csl || null, year: x.year || '', firstAuthor: (x.author || '').split(/[ ,]/)[0], title: x.title || '' }));
            st.entries = entries;
            st.source = r.source;
          } else attachOnline(entries, r.refs);
        }
      } catch (e) { st.onlineError = e.message; }
    }
  }
  await matchZotero(entries).catch(() => {});
  await matchLocal(entries).catch(() => {});
  return st;
}

// PDF 里的条目和联网查到的条目对上：DOI 相同，或者第一作者 + 年份 + 题目大体一样
function attachOnline(entries, refs) {
  const used = new Set();
  for (const e of entries) {
    let best = null, score = 0;
    refs.forEach((r, i) => {
      if (used.has(i)) return;
      if (e.doi && r.doi && e.doi === r.doi) { best = i; score = 9; return; }
      if (score >= 9) return;
      let s = 0;
      if (e.year && r.year && e.year === r.year) s += 1;
      const ra = `${r.author || ''} ${r.text || ''}`.toLowerCase();
      if (e.firstAuthor && ra.includes(e.firstAuthor.toLowerCase())) s += 1;
      const tw = words(e.title), rw = new Set(words(r.title || r.text));
      if (tw.length) s += (tw.filter((w) => rw.has(w)).length / tw.length) * 2;
      if (s > score && s >= 3) { best = i; score = s; }
    });
    if (best != null) {
      const r = refs[best];
      // 出版社登记错的情况：PDF 里是一本书（有出版社），对上的却是期刊上的书评
      const c = r.csl;
      if (c && c.type === 'article-journal' && /\b(Press|Verso|Publishers?|Books|Éditions|Gallimard|Seuil|Minuit|Routledge|Wiley|Sage)\b/.test(e.text) && !/[“"«]/.test(e.text)) {
        const cw = words(c['container-title']).filter((w) => w.length > 3);
        const tw = new Set(words(e.text));
        if (cw.length && !cw.some((w) => tw.has(w))) continue;
      }
      used.add(best);
      if (r.doi && !e.doi) e.doi = r.doi;
      if (r.csl && !e.csl) e.csl = r.csl;
    }
  }
}

let zindex = null;
async function matchZotero(entries) {
  if (!entries.length) return;
  if (!zindex || Date.now() - zindex.t > 120000) zindex = { t: Date.now(), items: await api('/api/cite/zindex') };
  const byDoi = new Map(), byTitle = new Map();
  for (const it of zindex.items) {
    if (it.doi) byDoi.set(it.doi, it);
    const k = titleKey(it.title);
    if (k.length >= 12) byTitle.set(k, it);
  }
  for (const e of entries) {
    let z = e.doi ? byDoi.get(e.doi.toLowerCase()) : null;
    if (!z) {
      const k = titleKey(e.csl?.title || e.title);
      if (k.length >= 12) {
        z = byTitle.get(k);
        if (!z) for (const [t, it] of byTitle) { if ((t.startsWith(k) || k.startsWith(t)) && Math.min(t.length, k.length) >= 20 && (!e.year || !it.year || e.year === it.year)) { z = it; break; } }
      }
    }
    e.zotero = z || null;
  }
}

// 电脑上的 PDF（不在 Zotero 里，或 Zotero 里那条没有 PDF）：按 DOI、题目、文件名对上，就能直接在阅读器里打开
let lindex = null;
async function matchLocal(entries) {
  const todo = entries.filter((e) => !e.zotero?.hasPdf);
  if (!todo.length) return;
  if (!lindex || Date.now() - lindex.t > 120000) lindex = { t: Date.now(), items: await api('/api/cite/lindex') };
  const items = lindex.items.map((it) => ({ it, doi: (it.doi || '').toLowerCase(), t: titleKey(it.title), f: titleKey(it.file) }));
  const here = app.doc?.path;
  for (const e of todo) {
    const doi = (e.doi || '').toLowerCase();
    const k = titleKey(e.csl?.title || e.title);
    const year = String(e.year || '');
    const yearOk = (x) => !year || !x.it.year || x.it.year === year;
    const hit = items.find((x) => x.it.path !== here && (
      (doi && x.doi === doi)
      || (k.length >= 12 && x.t && (x.t === k || ((x.t.startsWith(k) || k.startsWith(x.t)) && Math.min(x.t.length, k.length) >= 20)) && yearOk(x))
      || (k.length >= 20 && x.f && x.f.includes(k.slice(0, 40)) && (!year || !/\b(1[5-9]|20)\d{2}\b/.test(x.f) || x.f.includes(year)))
    ));
    e.local = hit ? hit.it : null;
  }
}

async function jumpToLine(page, idx) {
  const v = app.viewer;
  const lines = await v.getLines(page).catch(() => []);
  const l = lines[idx];
  if (!l) { v.scrollToPage(page); return; }
  v.scrollToBase(page, l.top, { smooth: false });
  const p = v.pages[page];
  const { width: W, height: H } = p.vp1;
  const el = h('div.ref-flash', { style: { left: `${(Math.max(0, l.x0 - 3) / W) * 100}%`, top: `${((l.top - 2) / H) * 100}%`, width: `${((l.x1 - l.x0 + 6) / W) * 100}%`, height: `${((l.bottom - l.top + 4) / H) * 100}%` } });
  p.div.append(el);
  setTimeout(() => el.remove(), 2200);
}

async function cslOf(e) {
  if (e.csl) return e.csl;
  if (e.doi) {
    try { e.csl = (await api(`/api/cite/doi?doi=${enc(e.doi)}`)).csl; return e.csl; } catch {}
  }
  if (!S.citeOnline || !e.text || e.tried) return null;
  e.tried = true;
  const r = await api('/api/cite/match', { method: 'POST', json: { texts: [e.text] } });
  const hit = r.results[0];
  if (hit?.csl) { e.csl = hit.csl; if (hit.csl.DOI) e.doi = hit.csl.DOI; }
  return e.csl || null;
}

async function identifyAll(st, onProgress) {
  // 每条只联网试一次（找不到的多半是没有 DOI 的书和章节，再试也一样）
  const todo = st.entries.filter((e) => !e.csl && !e.tried);
  todo.forEach((e) => { e.tried = true; });
  let done = 0;
  // 有 DOI 的直接查 DOI；其余整条文字交给 Crossref 匹配（服务端 4 路并发）
  const withDoi = todo.filter((e) => e.doi);
  const pool = async () => { while (withDoi.length) { const e = withDoi.shift(); try { e.csl = (await api(`/api/cite/doi?doi=${enc(e.doi)}`)).csl; } catch {} onProgress(++done, todo.length); } };
  await Promise.all([pool(), pool(), pool(), pool()]);
  const noDoi = todo.filter((e) => !e.doi && !e.csl && e.text);
  for (let i = 0; i < noDoi.length; i += 12) {
    const chunk = noDoi.slice(i, i + 12);
    const r = await api('/api/cite/match', { method: 'POST', json: { texts: chunk.map((e) => e.text) } });
    r.results.forEach((hit, k) => { if (hit?.csl) { chunk[k].csl = hit.csl; if (hit.csl.DOI) chunk[k].doi = hit.csl.DOI; } });
    done += chunk.length;
    onProgress(done, todo.length);
  }
  zindex = null;
  await matchZotero(st.entries).catch(() => {});
  await matchLocal(st.entries).catch(() => {});
}

async function renderRefs(box) {
  const doc = app.doc;
  const status = h('div.cite-empty', {}, __('正在读取参考文献…'));
  box.append(status);
  let st;
  try { st = await loadRefs(doc, { onStatus: (t) => { status.textContent = t; } }); } catch (e) { status.textContent = __`读取失败：${e.message}`; return; }
  if (app.doc !== doc) return;
  status.remove();
  const entries = st.entries;
  if (!entries.length) {
    const why = st.reason === 'notext' || app.viewer.pages.every((p) => !p.lines || p.lines.every((l) => l.pseudo))
      ? __('这份 PDF 没有文字层（扫描版）。先点工具栏的“识别文字”，再回来看。')
      : __('在 PDF 里没找到参考文献列表。');
    const meta = metas.get(doc.id);
    box.append(h('div.cite-empty', {}, why, ' ', meta?.csl?.DOI ? (S.citeOnline ? (st.onlineError || __('Crossref 和 OpenAlex 里也没有这篇的参考文献记录。')) : '') : (S.citeOnline ? __('先在“引用本篇”里认出这篇文献（有 DOI 时会去 Crossref / OpenAlex 查它的参考文献）。') : '')));
    return;
  }
  const style = currentStyle();
  const identified = entries.filter((e) => e.csl).length;
  const inZotero = entries.filter((e) => e.zotero).length;
  const inLocal = entries.filter((e) => e.local && !e.zotero?.hasPdf).length;
  const srcText = st.source === 'pdf' ? (st.footnotes ? __('来自 PDF 脚注里的出处（这篇没有参考文献列表）') : __('来自 PDF 末尾的参考文献列表')) : st.source === 'crossref' ? __('来自 Crossref（出版社登记）') : __('来自 OpenAlex');
  box.append(h('div.refs-head', {},
    h('div', {}, h('b', {}, __`引用了 ${entries.length} 篇文献`)),
    h('div.muted.small-text', {}, [srcText, st.online && st.source === 'pdf' ? __`已和 ${st.online === 'crossref' ? 'Crossref' : 'OpenAlex'} 对上 ${entries.filter((e) => e.doi).length} 篇` : '', inZotero ? __`${inZotero} 篇在你的 Zotero 里` : '', inLocal ? __`${inLocal} 篇在电脑上` : ''].filter(Boolean).join(' · '))));

  const listBox = h('div.refs-list');
  const search = h('input.cite-input.refs-search', { placeholder: __('筛选：作者、年份、题目'), value: refFilter, oninput: debounce(() => { refFilter = search.value; drawList(); }, 150) });
  const viewSeg = h('div.seg.small-seg', {}, [['text', __('原文')], ['style', style.label]].map(([k, l]) => h('button' + (refView === k ? '.on' : ''), {
    title: k === 'style' ? __`按 ${style.name} 显示（没识别的仍显示原文）` : __('按 PDF 里的写法显示'),
    onclick: () => { refView = k; app.sidebar.refresh(); },
  }, l)));
  const idBtn = h('button.btn.small', {
    title: __('把每条参考文献在 Crossref 里找到对应的条目（得到 DOI 和完整信息，才能换格式、导出、比对 Zotero）'),
    onclick: async () => {
      idBtn.disabled = true;
      try {
        await identifyAll(st, (d, n) => { idBtn.textContent = __`识别中 ${d}/${n}`; });
        toast(__`识别了 ${st.entries.filter((e) => e.csl).length} / ${st.entries.length} 条`);
      } catch (e) { toast(e.message, { error: true }); }
      app.sidebar.refresh();
    },
  }, identified >= entries.length ? __('已全部识别') : entries.some((e) => !e.csl && !e.tried) ? __`识别 ${entries.length - identified} 条` : __`${entries.length - identified} 条未找到`);
  if (!entries.some((e) => !e.csl && !e.tried) && identified < entries.length) idBtn.title = __('这些多半是没有 DOI 的书、章节或报告：复制、导出时按 PDF 原文附在后面');
  if (identified >= entries.length || !S.citeOnline || !entries.some((e) => !e.csl && !e.tried)) idBtn.disabled = true;
  const moreBtn = h('button.btn.small', { title: __('复制全部（按引用格式或原文）、导出 BibTeX / RIS'), onclick: (ev) => refsMenu(ev.currentTarget, st) }, __('导出 ▾'));
  box.append(h('div.refs-tools', {}, search, h('div.cite-line', {}, viewSeg, h('span', { style: { flex: '1' } }), idBtn, moreBtn)), listBox);

  let formatted = new Map();
  if (refView === 'style' && identified) {
    try {
      const items = entries.filter((e) => e.csl).map((e) => ({ ...e.csl, id: `r${e.n}` }));
      const r = await formatItems(items);
      formatted = new Map(r.bib.map((b) => [b.id, inlineEntry(b.html).replace(/^\[\d+\]\s*/, '')]));
    } catch {}
  }

  // 期刊指标（识别出期刊的条目）：徽章 + 可以按期刊指标排序
  const jm = await import('./journals.js');
  const jinfo = await jm.lookupJournals(entries.map((e) => (e.csl?.['container-title'] || e.csl?.ISSN ? { issn: e.csl.ISSN, name: stripTags(e.csl['container-title'] || '') } : null))).catch(() => []);
  entries.forEach((e, i) => { e.jinfo = jinfo[i] || null; e.jscore = jm.journalScore(e.jinfo); });
  const drawList = () => {
    const q = refFilter.trim().toLowerCase();
    let shown = q ? entries.filter((e) => `${e.text} ${e.csl?.title || ''}`.toLowerCase().includes(q)) : [...entries];
    if (refSort === 'journal') shown.sort((a, b) => jm.compareScore(a.jscore, b.jscore));
    listBox.replaceChildren(...shown.map((e) => {
      const el = refItem(e, formatted.get(`r${e.n}`));
      const b = jm.journalBadges(e.jinfo, { compact: true });
      if (b) { b.addEventListener('click', (ev) => { ev.stopPropagation(); jm.journalPopover(ev, { issn: e.csl?.ISSN, name: stripTags(e.csl?.['container-title'] || '') }); }); el.querySelector('.ref-tags')?.prepend(b); }
      return el;
    }));
    if (!shown.length) listBox.append(h('div.cite-empty', {}, __('没有符合的条目')));
  };
  const sortSel = h('select.jselect', { title: __('排序（期刊指标只对识别出期刊的条目有效）'), onchange: () => { refSort = sortSel.value; drawList(); } }, [['order', __('原顺序')], ['journal', __('期刊指标高→低')]].map(([v, l]) => h('option', { value: v, selected: refSort === v }, l)));
  box.querySelector('.refs-tools .cite-line')?.append(sortSel);
  drawList();
}

function refItem(e, styledHtml) {
  const tags = [];
  const stop = (fn) => (ev) => { ev.stopPropagation(); fn(ev); };
  if (e.zotero) {
    tags.push(h('button.ref-tag.zot', {
      title: e.zotero.hasPdf ? __('在阅读器里打开（Zotero 里有 PDF）') : __('在 Zotero 里显示这个条目（还没有 PDF）'),
      onclick: stop(() => {
        if (e.zotero.hasPdf) app.docs.open({ kind: 'zotero', key: e.zotero.key, lib: e.zotero.lib === 'user' ? '' : e.zotero.lib });
        else window.open(`zotero://select/${e.zotero.lib === 'user' ? 'library' : `groups/${e.zotero.lib.slice(1)}`}/items/${e.zotero.key}`);
      }),
    }, e.zotero.hasPdf ? __('在 Zotero ↗ 打开') : __('在 Zotero')));
  }
  if (e.local && !e.zotero?.hasPdf) {
    tags.push(h('button.ref-tag.zot', {
      title: __`在阅读器里打开电脑上的这个文件：${e.local.path}`,
      onclick: stop(() => app.docs.open({ kind: 'path', path: e.local.path })),
    }, __('本地 ↗ 打开')));
  }
  if (e.mentions?.length) {
    let k = 0;
    tags.push(h('button.ref-tag', {
      title: __('跳到正文里引用它的地方（再点跳到下一处）'),
      onclick: stop(() => { const m = e.mentions[k % e.mentions.length]; k++; jumpToLine(m.page, m.idx); toast(__`正文第 ${((k - 1) % e.mentions.length) + 1}/${e.mentions.length} 处 · PDF 第 ${m.page + 1} 页`, { timeout: 1600 }); }),
    }, __`正文 ${e.mentions.length} 处`));
  }
  if (e.doi) tags.push(h('a.ref-tag', { href: `https://doi.org/${e.doi}`, target: '_blank', rel: 'noopener', onclick: (ev) => ev.stopPropagation() }, 'DOI'));
  tags.push(h('button.ref-tag', {
    title: __`按 ${currentStyle().label} 复制这条（没识别过的会先联网识别）`,
    onclick: stop(async () => {
      try {
        const csl = await cslOf(e);
        if (!csl) { await navigator.clipboard.writeText(e.text); toast(__('没能识别这条，已复制原文')); return; }
        const r = await formatItems([{ ...csl, id: 'r' }]);
        const b = r.bib[0];
        await copyRich(bibHtml([b], r.style.kind), b.text.replace(/^\[\d+\]\s*/, ''));
        toast(__`已复制（${r.style.label}）`);
      } catch (err) { toast(err.message, { error: true }); }
    }),
  }, __('复制')));
  tags.push(h('button.ref-tag', { title: __('去 Google Scholar、Web of Science、知网等数据库搜这篇'), onclick: stop((ev) => import('./databases.js').then((m) => m.databaseMenu(ev, (e.csl?.title || e.title || e.text).slice(0, 200)))) }, __('搜索 ▾')));
  const text = styledHtml ? h('div.ref-text', { html: safeHtml(styledHtml) }) : h('div.ref-text' + (e.csl || !refView.startsWith('style') ? '' : '.muted'), {}, e.text || stripTags(e.csl?.title || ''));
  return h('div.ref-item', {
    title: e.page != null ? __('点一下跳到 PDF 里这条参考文献') : '',
    onclick: () => { if (e.page != null) jumpToLine(e.page, e.idx); },
  }, h('span.ref-n', {}, String(e.num ?? e.n)), h('div.ref-body', {}, text, h('div.ref-tags', {}, ...tags)));
}

function refsMenu(anchor, st) {
  const style = currentStyle();
  const ready = () => st.entries.filter((e) => e.csl);
  const need = async () => {
    if (st.entries.some((e) => !e.csl && !e.tried) && S.citeOnline) {
      const t = toast(__('先联网识别没识别的条目…'), { timeout: 120000 });
      try { await identifyAll(st, (d, n) => { t.textContent = __`正在识别 ${d}/${n}…`; }); } finally { t.remove(); }
    }
    return ready();
  };
  const items = [
    [__`复制全部（${style.label} 格式）`, async () => {
      const list = await need();
      const missing = st.entries.filter((e) => !e.csl);
      if (!list.length) { toast(__('还没有识别出的条目'), { error: true }); return; }
      const r = await formatItems(list.map((e) => ({ ...e.csl, id: `r${e.n}` })));
      const html = bibHtml(r.bib, r.style.kind) + missing.map((e) => `<p>${escapeHtml(e.text)}</p>`).join('');
      const text = [...r.bib.map((b) => b.text), ...missing.map((e) => e.text)].join('\n');
      await copyRich(html, text);
      toast(__`已复制 ${r.bib.length} 条（${r.style.label}）${missing.length ? __`，另有 ${missing.length} 条没识别，按原文附在后面` : ''}`, { timeout: 4000 });
      rerender();
    }],
    [__('复制全部（PDF 原文）'), async () => { await navigator.clipboard.writeText(st.entries.map((e) => e.text).join('\n')); toast(__`已复制 ${st.entries.length} 条`); }],
    [__('复制 BibTeX（可导入 Zotero）'), async () => { const l = await need(); if (l.length) await exportItems(l.map((e) => ({ ...e.csl, id: `r${e.n}` })), 'bibtex'); rerender(); }],
    [__('复制 RIS'), async () => { const l = await need(); if (l.length) await exportItems(l.map((e) => ({ ...e.csl, id: `r${e.n}` })), 'ris'); rerender(); }],
    [__('下载 .bib 文件'), async () => { const l = await need(); if (l.length) await exportItems(l.map((e) => ({ ...e.csl, id: `r${e.n}` })), 'bibtex', { download: true }); rerender(); }],
    [__('重新读取'), () => { refCache.delete(app.doc.id); rerender(); }],
  ];
  const r = anchor.getBoundingClientRect();
  menuAt(r.left, r.bottom + 4, items);
}

export function menuAt(x, y, items) {
  document.querySelectorAll('.pop-menu.cite-menu').forEach((m) => m.remove());
  const menu = h('div.pop-menu.cite-menu');
  const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); };
  const outside = (ev) => { if (!menu.contains(ev.target)) close(); };
  for (const [label, run] of items) menu.append(h('button.pop-item', { onclick: () => { close(); Promise.resolve().then(run).catch((err) => toast(err.message, { error: true })); } }, label));
  document.body.append(menu);
  Object.assign(menu.style, { left: `${Math.min(x, window.innerWidth - 250)}px`, top: `${Math.min(y, window.innerHeight - 40 - items.length * 32)}px` });
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
}

// 书库里的 Zotero 条目：右键直接复制引用，不用打开
export async function zoteroItemMenu(ev, key, lib, extra = []) {
  ev.preventDefault();
  await getStyles();
  const style = currentStyle();
  const get = async () => {
    const z = await api(`/api/cite/zotero?key=${enc(key)}${lib && lib !== 'user' ? `&lib=${enc(lib)}` : ''}`);
    if (!z.csl) throw new Error(__('这个条目没有文献信息'));
    return { ...z.csl, id: 'z' };
  };
  const top = extra.filter((x) => x?.top);
  extra = extra.filter((x) => !x?.top);
  menuAt(ev.clientX, ev.clientY, [
    ...top,
    [__`复制参考文献（${style.label}）`, async () => { const r = await formatItems([await get()]); const b = r.bib[0]; await copyRich(bibHtml([b], r.style.kind), b.text.replace(/^\[\d+\]\s*/, '')); toast(__`已复制（${r.style.label}）`); }],
    [__`复制文中引用`, async () => { const r = await formatItems([await get()]); const c = r.cites.z || {}; const f = c.paren || c.note; await copyRich(safeHtml(f.html), f.text); toast(__`已复制 ${f.text}`); }],
    [__('复制 BibTeX'), async () => exportItems([await get()], 'bibtex')],
    [__('复制 RIS'), async () => exportItems([await get()], 'ris')],
    ...extra,
  ]);
}

// 换了文献：清掉页码偏移缓存（文献信息按 id 缓存，可以保留）
export function onDocumentOpen() {
  if (app.doc) pageOffsets.delete(app.doc.id);
}
