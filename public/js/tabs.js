// 标签页：像浏览器 / Zotero 一样同时打开几篇文献，在工具栏下方切换。
// 只有当前标签真正渲染；切到别的标签时重新打开那篇（阅读位置、标注、AI 对话都按文献存着，会回到离开时的地方）。
// 打开文献的所有入口都走 app.docs.open，这里把它包一层：已经开着的就切过去，否则新开一个标签。
// 改名 / 加进 Zotero 这类“先 detach 再重新打开”的操作，替换当前标签而不是新开。
import { h, toast, stripTags } from './util.js';
import { icon } from './icons.js';
import { app } from './app.js';
import { menuAt } from './cite.js';
import { t as __ } from '/js/i18n.js';

const KEY = 'fr.tabs';
let tabs = []; // { id, title, source, zotero }
let active = null;
let detachedFrom = null;
let origOpen;
// 打开一篇要等前一篇开完（比如启动时还在恢复上次的标签，又点开了另一篇），否则两次打开会互相覆盖
let chain = Promise.resolve();
const queue = (fn) => (chain = chain.then(fn, fn));
const bar = h('div', { id: 'tabbar', role: 'tablist' });
const list = h('div.tab-list');

const store = {
  load() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } },
  save() {
    try {
      // 拖进来、还不知道位置的 PDF 没法下次再打开，不记
      const keep = tabs.filter((t) => t.source.kind !== 'file').map(({ id, title, source, zotero }) => ({ id, title, source, zotero }));
      localStorage.setItem(KEY, JSON.stringify({ tabs: keep, active }));
    } catch {}
  },
};

function sourceFor(doc, fallback) {
  if (doc.zotero) return { kind: 'zotero', key: doc.zotero.key, lib: doc.zotero.lib || '' };
  if (doc.path) return { kind: 'path', path: doc.path };
  return fallback;
}

// 打开前就能认出来的：同一个文件、同一个 Zotero 条目
function findOpen(source) {
  if (source.kind === 'path') return tabs.find((t) => t.id === `path:${source.path}` || (t.source.kind === 'path' && t.source.path === source.path));
  if (source.kind === 'zotero') return tabs.find((t) => t.source.kind === 'zotero' && t.source.key === source.key && (t.source.lib || '') === (source.lib && source.lib !== 'user' ? source.lib : ''));
  return null;
}

function entryFor(doc, source) {
  return { id: doc.id, title: stripTags(doc.title || ''), source: sourceFor(doc, source), zotero: Boolean(doc.zotero) };
}

function wrappedOpen(source, opts = {}) { return queue(() => openImpl(source, opts)); }

async function openImpl(source, opts = {}) {
  if (!opts.fromTab) {
    const existing = findOpen(source);
    if (existing) return existing.id === active && app.doc?.id === existing.id ? app.doc : switchImpl(existing.id);
  }
  const replace = !opts.fromTab && detachedFrom && detachedFrom === active && !app.doc;
  detachedFrom = null;
  const doc = await origOpen(source);
  if (!doc) return doc;
  const entry = entryFor(doc, source);
  const at = (id) => tabs.findIndex((t) => t.id === id);
  if (opts.fromTab) {
    const i = at(opts.fromTab);
    if (i >= 0) tabs[i] = entry;
  } else if (replace && at(active) >= 0) {
    tabs[at(active)] = entry;
  } else if (at(doc.id) >= 0) {
    tabs[at(doc.id)] = entry; // 同一篇（比如用 Zotero 父条目的 key 打开）：不重复开
  } else {
    const i = at(active);
    tabs.splice(i >= 0 ? i + 1 : tabs.length, 0, entry);
  }
  // 同一篇出现两次（比如两个入口指向同一个附件）：只留一个
  tabs = tabs.filter((t, i) => tabs.findIndex((x) => x.id === t.id) === i);
  active = doc.id;
  store.save();
  render();
  return doc;
}

export function switchTo(id) { return queue(() => switchImpl(id)); }

async function switchImpl(id) {
  const t = tabs.find((x) => x.id === id);
  if (!t) return null;
  if (app.doc?.id === id) { active = id; render(); return app.doc; }
  const doc = await openImpl(t.source, { fromTab: id });
  if (!doc) { render(); toast(__`这个标签的文献打不开了：${t.title}`, { error: true }); }
  return doc;
}

export function closeTab(id) { return queue(() => closeImpl(id)); }

async function closeImpl(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  if (id !== active) { tabs.splice(i, 1); store.save(); render(); return; }
  const next = tabs[i + 1] || tabs[i - 1];
  if (next) {
    await switchImpl(next.id);
    tabs = tabs.filter((t) => t.id !== id);
    store.save();
    render();
    return;
  }
  // 最后一个标签：回到首页
  tabs = [];
  active = null;
  store.save();
  await app.docs.persistNow().catch(() => {});
  app.docs.detach();
  location.href = '/';
}

function closeOthers(id) {
  tabs = tabs.filter((t) => t.id === id);
  store.save();
  if (active !== id) switchTo(id); else render();
}

export function step(dir) {
  if (tabs.length < 2) return;
  const i = tabs.findIndex((t) => t.id === active);
  switchTo(tabs[(i + dir + tabs.length) % tabs.length].id);
}

export function jump(n) {
  const t = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
  if (t) switchTo(t.id);
}

let dragId = null;
function tabEl(t) {
  const el = h('div.tab' + (t.id === active ? '.on' : ''), {
    role: 'tab', title: t.title, draggable: true, 'aria-selected': String(t.id === active),
    onclick: (e) => { if (!e.target.closest('.tab-x')) switchTo(t.id); },
    onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.id); } },
    oncontextmenu: (e) => {
      e.preventDefault();
      menuAt(e.clientX, e.clientY, [
        [__('关闭标签'), () => closeTab(t.id)],
        tabs.length > 1 ? [__('关闭其他标签'), () => closeOthers(t.id)] : null,
      ].filter(Boolean));
    },
    ondragstart: (e) => { dragId = t.id; e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); },
    ondragend: () => { dragId = null; el.classList.remove('dragging'); list.querySelectorAll('.drop-l, .drop-r').forEach((x) => x.classList.remove('drop-l', 'drop-r')); },
    ondragover: (e) => {
      if (!dragId || dragId === t.id) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), right = e.clientX > r.left + r.width / 2;
      el.classList.toggle('drop-r', right); el.classList.toggle('drop-l', !right);
    },
    ondragleave: () => el.classList.remove('drop-l', 'drop-r'),
    ondrop: (e) => {
      e.preventDefault();
      if (!dragId || dragId === t.id) return;
      const r = el.getBoundingClientRect(), right = e.clientX > r.left + r.width / 2;
      const moving = tabs.find((x) => x.id === dragId);
      tabs = tabs.filter((x) => x.id !== dragId);
      tabs.splice(tabs.findIndex((x) => x.id === t.id) + (right ? 1 : 0), 0, moving);
      store.save();
      render();
    },
  },
  h('span.tab-icon', { html: icon(t.zotero ? 'zotero' : 'doc') }),
  h('span.tab-title', {}, t.title || __('未命名')),
  h('button.tab-x', { title: __('关闭标签'), html: icon('close'), onclick: (e) => { e.stopPropagation(); closeTab(t.id); } }));
  return el;
}

function render() {
  const show = tabs.length > 1;
  document.getElementById('app').classList.toggle('has-tabs', show);
  if (!show) return;
  list.replaceChildren(...tabs.map(tabEl));
  list.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function installTabs() {
  bar.append(list, h('button.icon-btn.small.tab-new', { title: __('打开 PDF (⌘O)'), html: icon('plus'), onclick: () => app.openDialog?.() }));
  document.getElementById('topbar').after(bar);
  const saved = store.load();
  if (saved?.tabs?.length) { tabs = saved.tabs; active = saved.active; }
  origOpen = app.docs.open.bind(app.docs);
  app.docs.open = wrappedOpen;
  const detach = app.docs.detach.bind(app.docs);
  app.docs.detach = () => { detachedFrom = app.doc?.id || null; detach(); };
  const retitle = app.docs.retitle.bind(app.docs);
  app.docs.retitle = (title) => {
    retitle(title);
    const t = tabs.find((x) => x.id === app.doc?.id);
    if (t) { t.title = stripTags(title); store.save(); render(); }
  };
  // 文献换了 id（拖进来的 PDF 找到了文件位置）：标签跟着换，下次切回来、重启后都按新位置打开
  const rekey = (oldId, doc) => {
    const t = tabs.find((x) => x.id === oldId);
    if (!t) return;
    Object.assign(t, entryFor(doc, t.source));
    if (active === oldId) active = doc.id;
    tabs = tabs.filter((x, i) => tabs.findIndex((y) => y.id === x.id) === i);
    store.save(); render();
  };
  app.tabs = { switchTo, closeTab, step, jump, rekey, get list() { return tabs.slice(); }, get active() { return active; } };
  render();
}

// 启动时地址里没有指定文献：打开上次的当前标签
export function restoreActive() {
  const t = tabs.find((x) => x.id === active) || tabs[0];
  return t ? switchTo(t.id) : null;
}
