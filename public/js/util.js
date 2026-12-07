import { t as __, tr, lang } from '/js/i18n.js';
const TOKEN = document.querySelector('meta[name="reader-token"]')?.content || '';

// 系统：快捷键提示在 Windows / Linux 上显示 Ctrl 而不是 ⌘
export const OS = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'mac' : /Win/.test(navigator.platform || navigator.userAgent) ? 'win' : 'linux';
export const kb = (s) => (OS === 'mac' ? s : String(s)
  .replace(/⇧\s?⌘\s?/g, 'Ctrl+Shift+')
  .replace(/⌘\s?(?=[+−-])/g, 'Ctrl ')
  .replace(/⌘\s?/g, 'Ctrl+')
  .replace(/⇧\s?/g, 'Shift+'));

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

// h('div.cls', {onclick}, child, ...) —— 轻量 DOM 构造
export function h(tag, attrs = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export async function api(path, { method = 'GET', json, body, raw = false, signal, headers } = {}) {
  const opts = { method, headers: { ...(headers || {}), 'x-reader-token': TOKEN, 'x-reader-lang': lang }, signal };
  if (json !== undefined) {
    opts.body = JSON.stringify(json);
    opts.headers['content-type'] = 'application/json';
  } else if (body !== undefined) opts.body = body;
  let res;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error(__('连不上 Focus Reader 的本地服务：请重新打开 Focus Reader（或在项目文件夹里运行 npm start），然后刷新页面'));
  }
  if (raw) {
    if (!res.ok) throw new Error(tr((await res.json().catch(() => ({}))).error) || `HTTP ${res.status}`);
    return res;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(tr(data.error) || `HTTP ${res.status}`);
  return data;
}
export const apiToken = TOKEN;

export function toast(msg, { error = false, timeout = 2600, action } = {}) {
  const box = $('#toasts');
  const t = h('div.toast' + (error ? '.err' : ''), {}, msg);
  if (action) t.append(h('button', { onclick: () => { action.run(); t.remove(); } }, action.label));
  box.append(t);
  setTimeout(() => t.remove(), action ? Math.max(timeout, 5000) : timeout);
  return t;
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.flush = (...a) => { clearTimeout(t); fn(...a); };
  d.cancel = () => clearTimeout(t);
  return d;
}

export function rafThrottle(fn) {
  let pending = false, args;
  return (...a) => {
    args = a;
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; fn(...args); });
  };
}

// Zotero 标题里可能带 <i> <sup> 等富文本标签，显示时去掉
export const stripTags = (s) => String(s ?? '').replace(/<\/?[a-z][^>]*>/gi, '');

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Zotero 条目 key 的格式（8 位，去掉易混字符），这样本地标注可以原样同步到 Zotero。
const KEY_CHARS = '23456789ABCDEFGHIJKLMNPQRSTUVWXYZ';
export function zoteroKey() {
  const r = crypto.getRandomValues(new Uint8Array(8));
  return [...r].map((b) => KEY_CHARS[b % KEY_CHARS.length]).join('');
}
export const isZoteroKey = (s) => /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/.test(s || '');

// 由任意字符串得到稳定的 key（其他软件创建的标注每次打开都映射到同一个 id）
export function stableKey(str) {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619) >>> 0;
    b = Math.imul(b ^ c, 2246822507) >>> 0;
  }
  let out = '';
  for (let i = 0; i < 8; i++) {
    const v = i < 4 ? a >>> (i * 8) : b >>> ((i - 4) * 8);
    out += KEY_CHARS[(v & 0xff) % KEY_CHARS.length];
  }
  return out;
}

// 英文按词、中日韩按字（两字算一词）估算阅读量
export function countWords(text) {
  const cjk = (text.match(/[぀-ヿ㐀-鿿豈-﫿가-힯]/g) || []).length;
  const words = (text.replace(/[぀-ヿ㐀-鿿豈-﫿가-힯]/g, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu) || []).length;
  return words + cjk / 2;
}

// 把多行文字拼成段落：处理行尾连字符断词
export function joinLines(texts) {
  let out = '';
  for (const t of texts) {
    const s = t.trim();
    if (!s) continue;
    if (!out) out = s;
    else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(s)) out = out.slice(0, -1) + s;
    else if (/[㐀-鿿]$/.test(out) && /^[㐀-鿿]/.test(s)) out += s;
    else out += ' ' + s;
  }
  return out;
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0xffd400;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
}

export function downloadBlob(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function isTypingTarget(el) {
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

export function placePopover(el, anchor, { gap = 10, prefer = 'above' } = {}) {
  // anchor: {left, top, right, bottom}（视口坐标）
  el.style.left = '0px';
  el.style.top = '0px';
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  let x = (anchor.left + anchor.right) / 2 - r.width / 2;
  x = clamp(x, 8, vw - r.width - 8);
  let y;
  const above = anchor.top - gap - r.height;
  const below = anchor.bottom + gap;
  if (prefer === 'above') y = above >= 54 ? above : below;
  else y = below + r.height <= vh - 8 ? below : above;
  y = clamp(y, 54, vh - r.height - 8);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

// 时间显示：今天 14:41 / 昨天 09:10 / 11月3日 14:41 / 2024年3月1日。
// 接受 ISO 时间、毫秒数，以及 Zotero 的 UTC“YYYY-MM-DD HH:MM:SS”
export function parseTime(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return new Date(v);
  const s = String(v);
  const d = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(s) ? `${s.replace(' ', 'T')}Z` : s);
  return Number.isNaN(+d) ? null : d;
}
export function fmtTime(v, { withTime = true } = {}) {
  const d = parseTime(v);
  if (!d) return '';
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return withTime ? __`今天 ${hm}` : __('今天');
  if (diff === 1) return withTime ? __`昨天 ${hm}` : __('昨天');
  if (d.getFullYear() === now.getFullYear()) return __`${d.getMonth() + 1}月${d.getDate()}日${withTime ? ` ${hm}` : ''}`;
  return __`${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}
// 鼠标悬停时显示的完整时间
export function fullTime(v) {
  const d = parseTime(v);
  return d ? d.toLocaleString('zh-CN', { hour12: false }) : '';
}

// 拖动分隔线：按下左键才开始，松开、被系统打断（触控板手势、切走窗口、右键菜单）或者发现键已经松开都会结束，
// 不会出现“没按着线也跟着鼠标走、面板里的字选不了”的情况
export function dragGrip(grip, { start, move, end }) {
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { grip.setPointerCapture(e.pointerId); } catch {}
    const ctx = start?.(e) ?? {};
    let done = false;
    const onMove = (ev) => { if (ev.buttons === 0) return finish(); move(ev, ctx); };
    const finish = () => {
      if (done) return;
      done = true;
      grip.removeEventListener('pointermove', onMove);
      for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) grip.removeEventListener(t, finish);
      window.removeEventListener('blur', finish);
      try { grip.releasePointerCapture(e.pointerId); } catch {}
      end?.(ctx);
    };
    grip.addEventListener('pointermove', onMove);
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) grip.addEventListener(t, finish);
    window.addEventListener('blur', finish);
  });
}
