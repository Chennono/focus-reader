// 书库里的文献行：鼠标移上去出现几个按钮（分类、状态、更多），⌘ / ⇧ 点击多选，底部出现批量操作条。
import { h, toast } from './util.js';
import { app } from './app.js';
import { STATUS, statusOf, setStatus } from './status.js';

import { t as __ } from '/js/i18n.js';
// 悬停按钮：放进阅读器分类、改状态、更多（= 右键菜单）
export function rowActions(el) {
  const doc = () => el._doc;
  const stop = (fn) => (e) => { e.stopPropagation(); e.preventDefault(); fn(e); };
  const acts = h('span.row-acts', {},
    h('span.ra', { role: 'button', title: __('放进阅读器分类（可以让 AI 推荐）'), onclick: stop(() => import('./categorypick.js').then((m) => m.pickCategories([doc()]))) }, __('分类')),
    h('span.ra', { role: 'button', title: __('改阅读状态'), onclick: stop((e) => {
      const r = e.currentTarget.getBoundingClientRect();
      const cur = statusOf(doc().id);
      import('./cite.js').then(({ menuAt }) => menuAt(r.left, r.bottom + 4, Object.entries(STATUS).map(([k, label]) => [`${cur === k ? '✓ ' : ''}${label}`, () => setStatus(doc().id, k)])));
    }) }, __('状态')),
    h('span.ra', { role: 'button', title: __('更多操作（和右键一样）'), onclick: stop((e) => {
      const r = e.currentTarget.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom + 4 }));
    }) }, '⋯'));
  el.classList.add('has-acts');
  el.append(acts);
  return el;
}

// ---------- 多选 ----------
let anchor = null;
let bar = null;

const selected = () => [...document.querySelectorAll('#sideBody [data-doc-id].sel')].filter((el) => el._doc);
const docsOf = (els) => [...new Map(els.map((el) => [el._doc.id, el._doc])).values()];

export function clearSelection() {
  const had = selected().length;
  document.querySelectorAll('#sideBody .sel').forEach((el) => el.classList.remove('sel'));
  anchor = null;
  renderBar();
  return had > 0;
}

export function installSelection() {
  const body = document.getElementById('sideBody');
  body.addEventListener('click', (e) => {
    if (!(e.metaKey || e.ctrlKey || e.shiftKey)) return;
    const el = e.target.closest('[data-doc-id]');
    if (!el || !el._doc || !body.contains(el)) return;
    e.preventDefault();
    e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    if (e.shiftKey && anchor?.isConnected) {
      // ⇧：从上次点的那篇一直选到这篇（同一栏里）
      const col = el.closest('.lib-col') || body;
      const all = [...col.querySelectorAll('[data-doc-id]')].filter((x) => x._doc);
      const a = all.indexOf(anchor), b = all.indexOf(el);
      if (a >= 0 && b >= 0) for (const x of all.slice(Math.min(a, b), Math.max(a, b) + 1)) x.classList.add('sel');
    } else {
      el.classList.toggle('sel');
      anchor = el;
    }
    renderBar();
  }, true);
}

function renderBar() {
  const els = selected();
  if (!els.length) { bar?.remove(); bar = null; return; }
  const docs = docsOf(els);
  if (!bar) { bar = h('div.sel-bar'); document.getElementById('sidebar').append(bar); }
  const run = (fn) => async () => { try { await fn(docs); } catch (e) { toast(e.message, { error: true }); } };
  bar.replaceChildren(
    h('span.sel-count', {}, __`已选 ${docs.length} 篇`),
    ...Object.entries(STATUS).map(([k, label]) => h('button.btn.small', { onclick: run(async (ds) => { for (const d of ds) await setStatus(d.id, k, { quiet: true }); toast(__`已把 ${ds.length} 篇标为“${label}”`); }) }, __`标为${label}`)),
    h('button.btn.small', { onclick: run((ds) => import('./categorypick.js').then((m) => m.pickCategories(ds))) }, __('放进阅读器分类…')),
    h('button.btn.small', { onclick: run((ds) => import('./matrix.js').then((m) => m.addToMatrix(ds))) }, __('加入文献矩阵…')),
    h('button.btn.small', { onclick: run((ds) => import('./cite.js').then((m) => m.copyBibliography(ds))) }, __('复制参考文献')),
    h('button.btn.small', { onclick: run((ds) => import('./localfiles.js').then((m) => m.exportToFolder(ds.map((d) => (d.path && !/^zotero:/.test(d.id) ? { path: d.path, title: d.title } : { zoteroKey: d.zoteroKey || /([A-Z0-9]{8})$/.exec(d.id)?.[1], zoteroLib: d.zoteroLib || /^zotero:(g\d+):/.exec(d.id)?.[1] || '', title: d.title }))))) }, __('复制到文件夹…')),
    h('button.btn.small', { title: __('取消选择（Esc）'), onclick: () => clearSelection() }, __('取消')),
  );
}

// 列表重画后，选中的那些不在了：条也收起来
export const refreshBar = () => renderBar();
