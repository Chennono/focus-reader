// 在全部内容里搜：文献全文、标注和批注、笔记、问 AI 的对话。
// 全文索引：打开过的文献会在后台自动建好；书库里没打开过的，可以在搜索页点“给书库建索引”。
import { h, api, toast, stripTags } from './util.js';
import { app } from './app.js';
import { bus } from './bus.js';
import { library, openDocById } from './library.js';

import { t as __ } from '/js/i18n.js';
let page = null;
let indexed = null; // id → { pages, updated }

async function indexedMap(fresh) {
  if (!indexed || fresh) indexed = await api('/api/fulltext/indexed').catch(() => ({}));
  return indexed;
}

// 打开一篇后，空闲时把它的全文存进索引（页数没变就不重复）
async function indexDoc(ref, { force = false, onProgress } = {}) {
  const map = await indexedMap();
  const { docPages } = await import('./doctext.js');
  if (!force && map[ref.id] && (!app.doc || app.doc.id !== ref.id || map[ref.id].pages === app.viewer.pages.length)) return false;
  const pages = await docPages(ref, { onProgress });
  if (pages.join('').replace(/\s+/g, '').length < 200) return false; // 扫描版没有文字
  await api('/api/fulltext', { method: 'POST', json: { id: ref.id, title: stripTags(ref.title || ''), pages } });
  map[ref.id] = { pages: pages.length, updated: Date.now() };
  return true;
}
bus.on('document:open', (doc) => {
  setTimeout(() => {
    if (app.doc !== doc) return;
    const run = () => indexDoc({ id: doc.id, title: doc.title, path: doc.path, zoteroKey: doc.zotero?.key, zoteroLib: doc.zotero?.lib }).catch(() => {});
    (window.requestIdleCallback || setTimeout)(run, { timeout: 8000 });
  }, 4000);
});
// 识别文字（OCR）之后重新建这一篇的索引
bus.on('ocr:done', () => { const d = app.doc; if (d) indexDoc({ id: d.id, title: d.title, path: d.path, zoteroKey: d.zotero?.key, zoteroLib: d.zotero?.lib }, { force: true }).catch(() => {}); });

export async function openSearch(q = '') {
  if (!page) {
    page = h('div.mx-page.sx-page');
    document.getElementById('main').append(page);
    app.searchOpen = true;
  }
  const input = h('input.sx-input', { value: q, placeholder: __('搜全文、标注、笔记、AI 对话，比如：weak ties gender（空格 = 都要有，"带引号" = 整个词组）') });
  const status = h('span.muted.small-text');
  const results = h('div.sx-results');
  const idxBtn = h('button.btn.small', { title: __('把书库里（最近阅读、阅读器分类）还没建索引的文献读一遍，之后就能搜到它们的全文'), onclick: () => buildIndex(idxBtn, status) }, __('给书库建索引'));
  page.replaceChildren(
    h('div.mx-head', {}, h('button.lib-back', { onclick: () => closeSearch() }, app.sidebar?.isLibrary ? __('← 返回书库') : app.doc ? __('← 返回阅读') : __('× 关闭')), h('span.lib-title', {}, __('搜索全部')), input, h('button.btn.small.primary', { onclick: () => run() }, __('搜索')), idxBtn, status),
    results);
  let seq = 0;
  const run = async () => {
    const text = input.value.trim();
    if (!text) { results.replaceChildren(h('div.mx-empty', {}, h('p', {}, __('输入关键词，在你读过的所有文献的全文、你的标注和批注、笔记、问 AI 的对话里一起找。')), h('p.muted.small-text', {}, __('打开过的文献会自动建全文索引；没打开过的点上面“给书库建索引”。')))); return; }
    const my = ++seq;
    results.replaceChildren(h('div.muted.small-text', { style: { padding: '16px' } }, __('正在搜索…')));
    const r = await api(`/api/search?q=${encodeURIComponent(text)}`).catch((e) => ({ error: e.message }));
    if (my !== seq || !page) return;
    if (r.error) { results.replaceChildren(h('div.note-box', {}, r.error)); return; }
    render(results, r);
  };
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) run(); if (e.key === 'Escape') closeSearch(); });
  setTimeout(() => input.focus(), 30);
  const map = await indexedMap(true);
  status.textContent = __`已建索引 ${Object.keys(map).length} 篇`;
  run();
}

export function closeSearch() {
  if (!page) return false;
  page.remove();
  page = null;
  app.searchOpen = false;
  return true;
}
bus.on('document:open', () => { if (page && !page._keep) closeSearch(); });

// 关键词高亮
function mark(text, terms) {
  const out = h('span');
  if (!terms?.length) { out.textContent = text; return out; }
  const fold = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  const f = fold(text);
  // 折叠后长度可能变化：只在长度没变时高亮，否则原样显示
  if (f.length !== text.length) { out.textContent = text; return out; }
  const ranges = [];
  for (const t of terms) { let i = f.indexOf(t); while (i >= 0 && ranges.length < 40) { ranges.push([i, i + t.length]); i = f.indexOf(t, i + t.length); } }
  ranges.sort((a, b) => a[0] - b[0]);
  let pos = 0;
  for (const [a, b] of ranges) { if (a < pos) continue; out.append(text.slice(pos, a), h('mark', {}, text.slice(a, b))); pos = b; }
  out.append(text.slice(pos));
  return out;
}

function render(box, r) {
  const t = r.terms;
  const sec = (title, n, rows) => (n ? [h('div.sx-sec', {}, `${title}（${n}）`), ...rows] : []);
  const go = async (fn) => { page._keep = true; closeSearch(); await fn(); };
  const parts = [
    ...sec(__('文献全文'), r.fulltext.length, r.fulltext.map((d) => h('div.sx-doc', {},
      h('div.sx-title', { onclick: () => go(() => openDocById(d.id, { page: d.hits[0]?.page })) }, `📄 ${stripTags(d.title || d.id)}`, h('span.muted.small-text', {}, d.count ? __`  ${d.count} 页提到` : __('  题目'))),
      ...d.hits.map((x) => h('div.sx-hit', { onclick: () => go(() => openDocById(d.id, { page: x.page })) }, h('span.sx-pg', {}, __`第 ${x.page + 1} 页`), mark(x.snippet, t)))))),
    ...sec(__('标注和批注'), r.annotations.length, r.annotations.map((a) => h('div.sx-hit', { onclick: () => go(() => openDocById(a.docId, { annot: a.annot, page: a.page })) },
      h('span.sx-dot', { style: { background: a.color || 'var(--accent)' } }), h('span.sx-pg', {}, __`${stripTags(a.title || '').slice(0, 28)} · 第 ${a.pageLabel || (a.page ?? 0) + 1} 页`), mark(a.snippet, t)))),
    ...sec(__('笔记'), r.notes.length, r.notes.map((n) => h('div.sx-hit', { onclick: () => go(async () => { app.notes.open?.(); await app.notes.openNote(n.id); }) }, h('span.sx-pg', {}, `📝 ${n.title}`), mark(n.snippet, t)))),
    ...sec(__('问 AI 的对话'), r.chats.length, r.chats.map((c) => h('div.sx-hit', { onclick: () => go(async () => { if (await openDocById(c.docId)) { app.ai.open?.(); app.ai.switchTo(c.chatId); } }) },
      h('span.sx-pg', {}, `✨ ${stripTags(c.title || '').slice(0, 28)} · ${c.chatTitle || __('对话')}`), h('span.muted.small-text', {}, c.role === 'user' ? __('问：') : __('答：')), mark(c.snippet, t)))),
  ];
  box.replaceChildren(...(parts.length ? parts : [h('div.mx-empty', {}, h('p', {}, __('没有找到。')), h('p.muted.small-text', {}, __('只搜得到建过索引的文献全文：打开过的会自动建，其他的点上面“给书库建索引”。')))]));
}

// 给书库建索引：最近阅读 + 阅读器分类里的文献，没建过的逐篇读
async function buildIndex(btn, status) {
  await library.ready;
  const recent = await api('/api/recent').catch(() => []);
  const map = await indexedMap(true);
  const docs = new Map();
  for (const r of recent) docs.set(r.id, r);
  for (const [id, d] of Object.entries(library.data.docs || {})) if (!docs.has(id)) docs.set(id, { id, ...d });
  const todo = [...docs.values()].filter((d) => !map[d.id] && !/^file:/.test(d.id));
  if (!todo.length) { toast(__('书库里的文献都已经建好索引了')); return; }
  btn.disabled = true;
  let ok = 0, bad = 0;
  for (const [i, d] of todo.entries()) {
    if (!page) break;
    btn.textContent = __`建索引 ${i + 1}/${todo.length}…`;
    try { if (await indexDoc(d, { force: true })) ok++; else bad++; } catch { bad++; }
  }
  btn.disabled = false;
  btn.textContent = __('给书库建索引');
  status.textContent = __`已建索引 ${Object.keys(map).length} 篇`;
  toast(__`新建索引 ${ok} 篇${bad ? __`，${bad} 篇没读到文字（扫描版要先识别文字，或文件找不到）` : ''}`, { timeout: 6000 });
}
