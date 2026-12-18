// 标签页：像浏览器 / Zotero 一样同时打开几篇文献，在工具栏下方切换。
// 只有当前标签真正渲染；切到别的标签时重新打开那篇（阅读位置、标注、AI 对话都按文献存着，会回到离开时的地方）。
// 打开文献的所有入口都走 app.docs.open，这里把它包一层：已经开着的就切过去，否则新开一个标签。
// 改名 / 加进 Zotero 这类“先 detach 再重新打开”的操作，替换当前标签而不是新开。
import { h, api, toast, stripTags } from './util.js';
import { icon } from './icons.js';
import { app } from './app.js';
import { menuAt } from './cite.js';
import { t as __ } from '/js/i18n.js';

const KEY = 'fr.tabs';
// 另开的阅读器窗口（地址里带 ?win=）：标签各记各的，存在这个窗口自己的 sessionStorage 里（刷新还在，关掉就没了），
// 不会和主窗口的标签互相覆盖
const WIN = new URLSearchParams(location.search).get('win');
const box = () => (WIN ? sessionStorage : localStorage);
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
  load() { try { return JSON.parse(box().getItem(KEY) || 'null'); } catch { return null; } },
  save() {
    try {
      // 拖进来、还不知道位置的 PDF 没法下次再打开，不记
      const keep = tabs.filter((t) => t.source.kind !== 'file').map(({ id, title, source, zotero }) => ({ id, title, source, zotero }));
      box().setItem(KEY, JSON.stringify({ tabs: keep, active }));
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

// 列表里的一篇（最近阅读、书库、矩阵…）→ 打开用的 source
export function sourceOfDoc(doc) {
  const z = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(doc?.id || '');
  const key = doc?.zoteroKey || z?.[2];
  if (key) { const lib = doc.zoteroLib || z?.[1] || ''; return { kind: 'zotero', key, lib: lib === 'user' ? '' : lib }; }
  const p = doc?.path || (/^path:/.test(doc?.id || '') ? doc.id.slice(5) : null);
  return p ? { kind: 'path', path: p } : null;
}
const idOf = (src) => (src.kind === 'zotero' ? (src.lib ? `zotero:${src.lib}:${src.key}` : `zotero:${src.key}`) : `path:${src.path}`);

// 在新标签页打开：只加一个标签，不切过去（点到它时才真正打开）
export function openInBackground(doc) {
  const src = sourceOfDoc(doc);
  if (!src) { toast(__('这篇还不知道文件在哪，没法在新标签页打开')); return; }
  return queue(async () => {
    if (findOpen(src)) { toast(__('这篇已经在标签里了')); return; }
    if (!app.doc) { await openImpl(src); return; } // 什么都没开着：直接打开
    const i = tabs.findIndex((t) => t.id === active);
    tabs.splice(i >= 0 ? i + 1 : tabs.length, 0, { id: idOf(src), title: stripTags(doc.title || ''), source: src, zotero: src.kind === 'zotero' });
    store.save();
    render();
    toast(__`已在新标签页打开：${stripTags(doc.title || '').slice(0, 40)}`);
  });
}

// 在新窗口打开：另开一个阅读器窗口（可以和这个窗口并排对照着读）。这篇如果在这个窗口的标签里，就挪过去
export async function openInNewWindow(doc, at) {
  const src = sourceOfDoc(doc);
  if (!src) { toast(__('这篇还不知道文件在哪，没法在新窗口打开')); return; }
  const open = findOpen(src);
  if (open) await queue(() => removeTab(open.id));
  const hash = src.kind === 'zotero' ? `#zotero=${src.key}${src.lib ? `&lib=${src.lib}` : ''}` : `#path=${encodeURIComponent(src.path)}`;
  const w = Math.round(Math.max(700, window.outerWidth * 0.8)), hgt = Math.round(Math.max(500, window.outerHeight * 0.9));
  const left = Math.round(at ? at.x - 120 : window.screenX + 40), top = Math.round(at ? at.y - 20 : window.screenY + 40);
  const id = Math.random().toString(36).slice(2, 8);
  // 交给阅读器的后台服务开：和点图标一样是 Chrome / Edge 的应用窗口（没有地址栏）。
  // 页面自己 window.open 出来的会是普通浏览器窗口，只在电脑上没有这类浏览器时才用
  const r = await api('/api/window', { method: 'POST', json: { hash, win: id, w, h: hgt, x: left, y: top } }).catch(() => ({ fallback: true }));
  if (r?.fallback) window.open(`/?win=${id}${hash}`, '_blank', `noopener,popup,width=${w},height=${hgt},left=${left},top=${top}`);
}

// 从这个窗口去掉一个标签（挪到别的窗口时用）：正开着的先存好进度；另开的窗口挪空了就关掉
async function removeTab(id) {
  if (id === active && app.doc?.id === id) await app.docs.persistNow().catch(() => {});
  closingForMove = true;
  try { return await closeImpl(id); } finally { closingForMove = false; }
}

// ---------- 窗口之间挪标签 ----------
// 拖：标签带着 application/x-fr-tab 拖到另一个阅读器窗口里松手，那边打开它，这边去掉。
// 菜单“移回主窗口”：用 BroadcastChannel 问主窗口，主窗口收下了这边才去掉（主窗口没开着就提示）
const TAB_TYPE = 'application/x-fr-tab';
const chan = 'BroadcastChannel' in window ? new BroadcastChannel('focus-reader-windows') : null;
const myWin = WIN || 'main';
function adopt(info) {
  if (!info?.source || info.from === myWin) return false;
  wrappedOpen(info.source);
  return true;
}
chan?.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'adopt' && d.to === myWin && adopt(d)) chan.postMessage({ type: 'adopted', ask: d.ask });
});
function moveToMain(t) {
  if (!chan) return;
  const ask = Math.random().toString(36).slice(2);
  const done = new Promise((resolve) => {
    const on = (e) => { if (e.data?.type === 'adopted' && e.data.ask === ask) { chan.removeEventListener('message', on); resolve(true); } };
    chan.addEventListener('message', on);
    setTimeout(() => { chan.removeEventListener('message', on); resolve(false); }, 1500);
  });
  chan.postMessage({ type: 'adopt', to: 'main', from: myWin, ask, source: t.source, title: t.title });
  done.then((ok) => (ok ? queue(() => removeTab(t.id)) : toast(__('主窗口没有开着：先点阅读器图标打开它，再移回去'))));
}
// 别的窗口拖来的标签：松在这个窗口的任何地方都收下（标签栏藏着的时候也行）
function installWindowDrop() {
  const foreign = (e) => !dragId && e.dataTransfer?.types?.includes(TAB_TYPE);
  window.addEventListener('dragover', (e) => { if (!foreign(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; document.body.classList.add('tab-incoming'); });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('tab-incoming'); });
  window.addEventListener('drop', (e) => {
    document.body.classList.remove('tab-incoming');
    if (!foreign(e)) return;
    e.preventDefault();
    try { adopt(JSON.parse(e.dataTransfer.getData(TAB_TYPE))); } catch {}
  }, true);
}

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
  if (WIN && closingForMove) { window.close(); } // 最后一篇挪到别的窗口了：这个窗口不用留着
  location.href = WIN ? `/?win=${WIN}` : '/';
}
let closingForMove = false;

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
let droppedOnTab = false;
// 标签拖到哪里算“拖出来”：离开标签栏往下 60 像素以上，或者拖出了窗口
const isOutside = (e) => Boolean(e.screenX || e.screenY) && (e.screenX < window.screenX || e.screenX > window.screenX + window.outerWidth || e.screenY < window.screenY || e.screenY > window.screenY + window.outerHeight);
function isTearOut(e) {
  if (isOutside(e)) return true;
  const b = bar.getBoundingClientRect();
  return e.clientY > b.bottom + 60;
}
function tabEl(t) {
  const el = h('div.tab' + (t.id === active ? '.on' : ''), {
    role: 'tab', title: __`${t.title}\n拖出标签栏 = 在新窗口打开`, draggable: true, 'aria-selected': String(t.id === active),
    onclick: (e) => { if (!e.target.closest('.tab-x')) switchTo(t.id); },
    onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.id); } },
    oncontextmenu: (e) => {
      e.preventDefault();
      menuAt(e.clientX, e.clientY, [
        [__('移到新窗口'), () => openInNewWindow(t.source.kind === 'zotero' ? { id: t.id, title: t.title, zoteroKey: t.source.key, zoteroLib: t.source.lib } : { id: t.id, title: t.title, path: t.source.path })],
        WIN ? [__('移回主窗口'), () => moveToMain(t)] : null,
        [__('关闭标签'), () => closeTab(t.id)],
        tabs.length > 1 ? [__('关闭其他标签'), () => closeOthers(t.id)] : null,
      ].filter(Boolean));
    },
    ondragstart: (e) => {
      dragId = t.id; droppedOnTab = false;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(TAB_TYPE, JSON.stringify({ source: t.source, title: t.title, from: myWin }));
      el.classList.add('dragging');
    },
    ondrag: (e) => { if (e.clientX || e.clientY) document.body.classList.toggle('tab-tearing', isTearOut(e)); },
    ondragend: (e) => {
      // 拖到了另一个阅读器窗口、那边收下了：这边去掉这个标签
      if (isOutside(e) && e.dataTransfer.dropEffect !== 'none' && t.source.kind !== 'file') {
        dragId = null; el.classList.remove('dragging'); document.body.classList.remove('tab-tearing');
        queue(() => removeTab(t.id));
        return;
      }
      const tear = !droppedOnTab && isTearOut(e);
      dragId = null; el.classList.remove('dragging'); document.body.classList.remove('tab-tearing');
      list.querySelectorAll('.drop-l, .drop-r').forEach((x) => x.classList.remove('drop-l', 'drop-r'));
      // 拖出标签栏（拖到页面下面，或拖出窗口）再松手：这篇挪到一个新窗口
      if (tear && t.source.kind !== 'file') openInNewWindow(t.source.kind === 'zotero' ? { id: t.id, title: t.title, zoteroKey: t.source.key, zoteroLib: t.source.lib } : { id: t.id, title: t.title, path: t.source.path }, { x: e.screenX, y: e.screenY });
    },
    ondragover: (e) => {
      if (!dragId || dragId === t.id) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), right = e.clientX > r.left + r.width / 2;
      el.classList.toggle('drop-r', right); el.classList.toggle('drop-l', !right);
    },
    ondragleave: () => el.classList.remove('drop-l', 'drop-r'),
    ondrop: (e) => {
      e.preventDefault();
      droppedOnTab = true;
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
  const show = tabs.length > 1 || Boolean(WIN && tabs.length); // 另开的窗口只有一篇也显示标签栏，好拖回去
  document.getElementById('app').classList.toggle('has-tabs', show);
  if (!show) return;
  list.replaceChildren(...tabs.map(tabEl));
  list.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function installTabs() {
  bar.append(list, h('button.icon-btn.small.tab-new', { title: __('打开 PDF (⌘O)'), html: icon('plus'), onclick: () => app.openDialog?.() }));
  document.getElementById('topbar').after(bar);
  installWindowDrop();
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
  app.tabs = { switchTo, closeTab, step, jump, rekey, openInBackground, openInNewWindow, get list() { return tabs.slice(); }, get active() { return active; } };
  render();
}

// 启动时地址里没有指定文献：打开上次的当前标签
export function restoreActive() {
  const t = tabs.find((x) => x.id === active) || tabs[0];
  return t ? switchTo(t.id) : null;
}
