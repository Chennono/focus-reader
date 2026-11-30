// 阅读区顶部的提示条：需要你做决定的提示（读完了标为已读？新 PDF 放进分类？）不会几秒就消失，
// 也不挡着正文；处理完或点 × 才收起，换一篇文献时自动收起。
import { h } from './util.js';
import { bus } from './bus.js';
import { app } from './app.js';

import { t as __ } from '/js/i18n.js';
let el = null;
const items = []; // { key, text, actions, docId }

function render() {
  if (!items.length) { el?.remove(); el = null; return; }
  if (!el) { el = h('div.notice-bar'); document.getElementById('viewerWrap').append(el); }
  el.replaceChildren(...items.map((it) => h('div.notice', {},
    h('span.notice-text', {}, it.text),
    ...(it.actions || []).map(([label, run, primary]) => h(`button.btn.small${primary ? '.primary' : ''}`, { onclick: () => { dismiss(it.key); run(); } }, label)),
    h('button.notice-x', { title: __('知道了'), onclick: () => dismiss(it.key) }, '×'))));
}

// actions：[[文字, 回调, 是否主按钮]]；同一个 key 只显示一条
export function showNotice(key, text, actions = [], { docId = app.doc?.id } = {}) {
  dismiss(key, false);
  items.push({ key, text, actions, docId });
  if (items.length > 2) items.shift();
  render();
}
export function dismiss(key, redraw = true) {
  const i = items.findIndex((x) => x.key === key);
  if (i >= 0) items.splice(i, 1);
  if (redraw) render();
}

bus.on('document:open', (doc) => {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].docId && items[i].docId !== doc?.id) items.splice(i, 1);
  render();
});
