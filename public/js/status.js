// 阅读状态：未读 / 在读 / 已读。开始做标注、写这篇的笔记时自动算“在读”（只是打开不算），读到最后一页时提示标为已读；书库、分类、最近阅读里都能改。
import { h, api, toast } from './util.js';
import { bus } from './bus.js';
import { app } from './app.js';

import { t as __ } from '/js/i18n.js';
export const STATUS = { unread: __('未读'), reading: __('在读'), read: __('已读') };
let all = {};
let ready = null;

export function loadStatus() {
  ready = api('/api/readstatus').then((s) => { all = s || {}; bus.emit('readstatus'); return all; }).catch(() => all);
  return ready;
}
// 'hidden' = 从阅读状态列表里移除了，不显示标记
export const statusOf = (id) => { const s = all[id]?.status; return s && s !== 'hidden' ? s : null; };
export const statusReady = () => ready || loadStatus();

export async function setStatus(id, status, { auto = false, quiet = false } = {}) {
  if (!id) return;
  try {
    const before = all[id]?.status || null;
    const r = await api('/api/readstatus', { method: 'PUT', json: { id, status, auto } });
    if (r.status) all[id] = r.status; else delete all[id];
    // 状态没变（比如打开一篇本来就在读的）：不通知，免得列表跟着重画、跳动
    if ((all[id]?.status || null) !== before) bus.emit('readstatus', id);
    if (!quiet) toast(status === 'none' ? __('已清除阅读状态') : status === 'hidden' ? __('已从阅读状态列表移除（文件和标注都还在）') : __`已标为“${STATUS[status]}”`);
  } catch (e) { toast(e.message, { error: true }); }
}

// 小圆点 + 文字
export function statusBadge(id, { text = true } = {}) {
  const s = statusOf(id);
  if (!s) return null;
  return h(`span.rs-badge.rs-${s}`, { title: __`阅读状态：${STATUS[s]}` }, text ? STATUS[s] : '');
}

// 右键菜单用
export function statusMenuItems(id) {
  const cur = statusOf(id);
  return Object.entries(STATUS).map(([k, label]) => [__`${cur === k ? '✓ ' : ''}标为${label}`, () => setStatus(id, k)]);
}

// 做标注、写笔记算在读；滚到最后一页提示一次“读完了？”
export function installStatusTracking() {
  loadStatus();
  let askedFor = null;
  bus.on('document:open', () => { askedFor = null; renderChip(); });
  // 真正开始读了：在这篇上做了标注，或者写了和这篇相连的笔记（摘录过这篇的）
  const startReading = (id) => statusReady().then(() => {
    if (!id || app.doc?.id !== id) return;
    const s = statusOf(id);
    if (s === 'reading' || s === 'read') return;
    setStatus(id, 'reading', { auto: true, quiet: true }).then(() => { if (statusOf(id) === 'reading') toast(__('开始做标注 / 笔记了，已自动标为“在读”')); });
  });
  bus.on('annotations:change', (ev) => { if (ev?.kind === 'add' && ev.annot?.origin === 'local') startReading(app.doc?.id); });
  bus.on('note:edit', (n) => { const id = app.doc?.id; if (id && n?.docs?.some((d) => d.id === id)) startReading(id); });
  bus.on('readstatus', () => renderChip());
  const check = () => {
    const d = app.doc, v = app.viewer;
    if (!d || askedFor === d.id || !v.pages.length || v.pages.length < 2) return;
    if (v.currentPageIndex() >= v.pages.length - 1 && statusOf(d.id) !== 'read') {
      askedFor = d.id;
      import('./noticebar.js').then((m) => m.showNotice('read-end', __('读到最后一页了，这篇读完了吗？'), [[__('标为已读'), () => setStatus(d.id, 'read'), true]], { docId: d.id }));
    }
  };
  let t = 0;
  app.viewer.scroller.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(check, 600); }, { passive: true });
}

// 标题栏上的状态，点一下换
function renderChip() {
  let chip = document.getElementById('readChip');
  if (!chip) {
    chip = h('button.rs-chip', { id: 'readChip', title: __('阅读状态（点击切换：未读 → 在读 → 已读）') });
    chip.addEventListener('click', () => {
      const d = app.doc;
      if (!d) return;
      const order = ['unread', 'reading', 'read'];
      const next = order[(order.indexOf(statusOf(d.id) || 'unread') + 1) % 3];
      setStatus(d.id, next);
    });
    document.getElementById('saveState')?.before(chip);
  }
  const d = app.doc;
  const s = d ? statusOf(d.id) : null;
  // 没有状态的算未读（只打开不算在读）
  chip.className = `rs-chip rs-${s || 'unread'}`;
  chip.textContent = STATUS[s || 'unread'];
  chip.hidden = !d;
}
