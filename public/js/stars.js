// 星标：给觉得重要的文献加星。存在服务器（data/stars.json），书库、矩阵、标题栏共用；文献改名、加入 Zotero 时跟着走
import { h, api, toast } from './util.js';
import { bus } from './bus.js';
import { app } from './app.js';

import { t as __ } from '/js/i18n.js';
let all = {};
let ready = null;

export function loadStars() {
  ready = api('/api/stars').then((s) => { all = s || {}; bus.emit('stars'); return all; }).catch(() => all);
  return ready;
}
export const starsReady = () => ready || loadStars();
export const isStarred = (id) => !!(id && all[id]);

export async function setStar(id, on) {
  if (!id) return;
  const before = all[id];
  if (on) all[id] = all[id] || new Date().toISOString(); else delete all[id];
  bus.emit('stars', id);
  try { await api('/api/stars', { method: 'PUT', json: { id, on } }); } catch (e) {
    if (before) all[id] = before; else delete all[id];
    bus.emit('stars', id);
    toast(e.message, { error: true });
  }
}
export const toggleStar = (id) => setStar(id, !isStarred(id));

// 星形按钮：点一下加星 / 取消
export function starButton(id, { cls = '' } = {}) {
  const b = h(`button.star-btn${cls}`, { type: 'button', onclick: (e) => { e.stopPropagation(); toggleStar(id); } });
  const paint = () => {
    const on = isStarred(id);
    b.classList.toggle('on', on);
    b.textContent = on ? '★' : '☆';
    b.title = on ? __('取消星标') : __('加星标（标出重要的文献）');
  };
  paint();
  b._paintStar = paint;
  return b;
}

// 书库等列表里的小星（只显示，不能点）
export const starMark = (id) => (isStarred(id) ? h('span.star-mark', { title: __('星标') }, '★') : null);

export function starMenuItem(id) {
  return [isStarred(id) ? __('取消星标') : __('加星标'), () => toggleStar(id)];
}

// 标题栏上的星：跟着当前文献
export function installStarChip() {
  loadStars();
  const render = () => {
    let b = document.getElementById('starChip');
    const d = app.doc;
    if (!b) {
      b = h('button.star-btn.star-chip', { id: 'starChip', type: 'button', onclick: () => app.doc && toggleStar(app.doc.id) });
      const anchor = document.getElementById('readChip') || document.getElementById('saveState');
      anchor?.before(b);
    }
    const on = d && isStarred(d.id);
    b.hidden = !d;
    b.classList.toggle('on', !!on);
    b.textContent = on ? '★' : '☆';
    b.title = on ? __('取消星标') : __('加星标（标出重要的文献）');
  };
  bus.on('document:open', render);
  bus.on('stars', render);
  // 阅读状态的小标签是后来才插进标题栏的，等它出现后再放，保证星在它左边
  setTimeout(render, 0);
}
