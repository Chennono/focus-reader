// 浮动卡片（翻译结果、标注编辑共用 #card）
// 内容是流式加载的，卡片会越长越高：每次内容变化都重新排版，保证整张卡片在窗口里、不压住底部控制条。
import { $, h, clamp } from './util.js';
import { fillIcons } from './icons.js';

const card = () => $('#card');
const GAP = 12, TOP_SAFE = 54, EDGE = 10, CSS_MAX = 460;
let onClose = null;
let state = null; // { anchor, side, reserve }

// 底部浮动控制条占用的高度（没打开文档时不算）
function bottomSafe() {
  const bar = $('#bottombar');
  if (!bar || $('#app').classList.contains('no-doc')) return EDGE;
  const top = bar.getBoundingClientRect().top;
  return top > 0 ? Math.max(EDGE, innerHeight - top + 8) : EDGE;
}

function naturalHeight(el) {
  let hgt = 2;
  for (const c of el.children) hgt += c.classList.contains('card-body') ? c.scrollHeight : c.offsetHeight;
  return hgt;
}

function layout(chooseSide = false) {
  const el = card();
  if (!state || el.classList.contains('hidden')) return;
  const { anchor } = state;
  const vh = innerHeight, vw = innerWidth;
  const below = vh - bottomSafe() - (anchor.bottom + GAP);
  const above = anchor.top - GAP - TOP_SAFE;
  const cap = Math.min(CSS_MAX, vh * 0.7);
  const natural = naturalHeight(el);
  // 方向只在打开时（和窗口尺寸变化时）决定，流式加载中不来回跳
  if (chooseSide || !state.side) {
    const want = Math.min(cap, Math.max(natural, state.reserve));
    const first = state.prefer, second = first === 'below' ? 'above' : 'below';
    const space = { below, above };
    state.side = want <= space[first] ? first : want <= space[second] ? second : space.below >= space.above ? 'below' : 'above';
  }
  const room = Math.max(140, state.side === 'below' ? below : above);
  const maxH = Math.min(cap, room);
  el.style.maxHeight = `${maxH}px`;
  const height = Math.min(natural, maxH);
  let top = state.side === 'below' ? anchor.bottom + GAP : anchor.top - GAP - height;
  top = clamp(top, TOP_SAFE, Math.max(TOP_SAFE, vh - bottomSafe() - height));
  const w = el.offsetWidth;
  el.style.left = `${clamp((anchor.left + anchor.right) / 2 - w / 2, 8, vw - w - 8)}px`;
  el.style.top = `${top}px`;
}

// MutationObserver 本身会把一批改动合并成一次回调；只改卡片自身的 style 属性，不会触发自己
new MutationObserver(() => layout()).observe(card(), { childList: true, subtree: true, characterData: true });
window.addEventListener('resize', () => layout(true));

// reserve：预计会长到多高（像素），用来在一开始就选好往上还是往下展开
export function showCard({ anchor, head, body, foot, className = '', close, prefer = 'below', reserve = 220 }) {
  hideCard();
  const el = card();
  el.className = `card ${className}`;
  el.replaceChildren(...[
    h('div.card-head', {}, head),
    h('div.card-body', {}, body),
    foot ? h('div.card-foot', {}, foot) : null].filter(Boolean));
  fillIcons(el);
  onClose = close || null;
  state = { anchor, prefer, reserve, side: null };
  el.classList.remove('hidden');
  layout(true);
  return el;
}

export function hideCard() {
  const el = card();
  if (el.classList.contains('hidden')) return;
  el.classList.add('hidden');
  state = null;
  const cb = onClose;
  onClose = null;
  cb?.();
}

export function cardOpen() {
  return !card().classList.contains('hidden');
}

export function repositionCard(anchor, prefer = 'below') {
  if (!state) return;
  Object.assign(state, { anchor, prefer });
  layout(true);
}
