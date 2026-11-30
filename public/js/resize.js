// 各个板块之间拖动调整宽度（侧栏、问 AI、笔记本；笔记本的编辑 / 预览上下比例在 notes.js）。
// 窗口变窄（分屏）时自动按比例缩小，保证 PDF 至少有一块能读的宽度；太窄时面板改为浮在页面上，不挤压页面。
import { h } from './util.js';

import { t as __ } from '/js/i18n.js';
const PANELS = [
  { sel: '#sidebar', cssVar: '--sidebar-w', key: 'fr.sidebarWidth', def: 290, min: 200, edge: 'right' },
  { sel: '#aiPanel', cssVar: '--ai-w', key: 'fr.aiWidth', def: 380, min: 290, edge: 'left' },
  { sel: '#notePanel', cssVar: '--note-w', key: 'fr.noteWidth', def: 460, min: 300, edge: 'left', existing: '.note-resize' },
];
const MIN_VIEW = 380;   // 中间 PDF 至少留这么宽
const STACK_W = 760;    // 比这窄（分屏）：笔记本 / 问 AI 放到 PDF 下面，侧栏变成抽屉
const DOCK_KEY = 'fr.dockHeight';

const pref = (p) => { try { return Number(localStorage.getItem(p.key)) || p.def; } catch { return p.def; } };
const root = document.documentElement;
const SB = PANELS[0];
// 宽度变量写在面板自己身上，只在变了时写：写在 :root 上会让整页（包括 PDF 的文字层）重新计算样式，开关面板时会卡
function setVar(name, value) {
  const p = PANELS.find((x) => x.cssVar === name);
  const els = p ? [document.querySelector(p.sel)] : name === '--dock-h' ? PANELS.slice(1).map((x) => document.querySelector(x.sel)) : [];
  for (const el of els) if (el && el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

// 三种排法：
//  · 宽：侧栏 | PDF | 右侧面板，放不下就按比例缩小，PDF 至少 MIN_VIEW 宽
//  · 中：侧栏和右侧面板同时开但放不下：侧栏浮在 PDF 上（点 PDF 收起），右侧面板照常并排
//  · 窄（分屏）：PDF 占上面整个宽度，笔记本 / 问 AI 停靠在下面（中间可以上下拖），侧栏是抽屉
export function fitPanels() {
  const W = window.innerWidth, H = window.innerHeight;
  const app = document.getElementById('app');
  if (!app) return;
  const els = PANELS.map((p) => ({ p, el: document.querySelector(p.sel) })).filter((x) => x.el);
  const sbOpen = els[0]?.el.classList.contains('open');
  const rightOpen = els.slice(1).filter(({ el }) => el.classList.contains('open'));
  const stacked = W < STACK_W;
  const sbFloat = stacked || (sbOpen && rightOpen.length > 0 && W < SB.min + 300 + MIN_VIEW);
  app.classList.toggle('stacked', stacked);
  app.classList.toggle('sbfloat', sbFloat);
  app.classList.remove('narrow');
  if (sbFloat) setVar(SB.cssVar, `${Math.round(Math.min(pref(SB), W * 0.82))}px`);
  if (stacked) {
    let dock = 0;
    try { dock = Number(localStorage.getItem(DOCK_KEY)) || 0; } catch {}
    dock = dock || Math.round(H * 0.45);
    setVar('--dock-h', `${Math.max(140, Math.min(H - 200, dock))}px`);
    return;
  }
  const side = els.filter(({ p, el }) => el.classList.contains('open') && !(p === SB && sbFloat));
  const need = side.reduce((n, { p }) => n + pref(p), 0);
  const avail = W - MIN_VIEW;
  const k = need > avail ? avail / need : 1;
  for (const { p } of els) {
    if (p === SB && sbFloat) continue;
    setVar(p.cssVar, `${Math.round(Math.max(p.min, pref(p) * k))}px`);
  }
}

// 窄窗口里停靠在下面的面板：上边缘可以上下拖
function addDockGrip(el) {
  const grip = h('div.dock-grip', { title: __('上下拖动调整高度（双击恢复）') });
  el.prepend(grip);
  grip.addEventListener('dblclick', () => { try { localStorage.removeItem(DOCK_KEY); } catch {} fitPanels(); });
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    el.classList.add('resizing');
    const bottom = el.getBoundingClientRect().bottom;
    let hgt = 0;
    const move = (ev) => {
      hgt = Math.max(140, Math.min(window.innerHeight - 200, bottom - ev.clientY));
      setVar('--dock-h', `${Math.round(hgt)}px`);
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      el.classList.remove('resizing');
      if (hgt) try { localStorage.setItem(DOCK_KEY, String(Math.round(hgt))); } catch {}
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
  });
}

function addGrip({ p, el }) {
  let grip = p.existing ? el.querySelector(p.existing) : null;
  if (!grip) { grip = h(`div.panel-grip.${p.edge}`, { title: __('拖动调整宽度（双击恢复默认）') }); el.append(grip); }
  grip.addEventListener('dblclick', () => { try { localStorage.removeItem(p.key); } catch {} fitPanels(); window.dispatchEvent(new Event('resize')); });
  if (p.existing) return; // 笔记本自己处理拖动，这里只负责“双击恢复”和自动适应
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    el.classList.add('resizing');
    const rect = el.getBoundingClientRect();
    let w = rect.width;
    const move = (ev) => {
      w = p.edge === 'right' ? ev.clientX - rect.left : rect.right - ev.clientX;
      w = Math.max(p.min, Math.min(window.innerWidth - MIN_VIEW, w));
      setVar(p.cssVar, `${Math.round(w)}px`);
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      el.classList.remove('resizing');
      try { localStorage.setItem(p.key, String(Math.round(w))); } catch {}
      fitPanels();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
  });
}

export function installResizers() {
  for (const p of PANELS) {
    const el = document.querySelector(p.sel);
    if (!el) continue;
    addGrip({ p, el });
    if (p.edge === 'left') addDockGrip(el);
  }
  // 面板开关、窗口大小变化（分屏、拖窗口）时重新分配宽度
  const mo = new MutationObserver(() => fitPanels());
  for (const p of PANELS) { const el = document.querySelector(p.sel); if (el) mo.observe(el, { attributes: true, attributeFilter: ['class'] }); }
  let t = 0;
  const later = () => { clearTimeout(t); t = setTimeout(fitPanels, 50); };
  window.addEventListener('resize', later);
  // 有的窗口管理（分屏、全屏切换）不一定发 resize 事件：直接盯着页面大小
  new ResizeObserver(later).observe(document.documentElement);
  fitPanels();
  // 侧栏浮在 PDF 上时：点 PDF 就收起
  document.getElementById('viewer')?.addEventListener('pointerdown', () => {
    if (!document.getElementById('app')?.classList.contains('sbfloat')) return;
    document.querySelector('#sidebar.open') && document.getElementById('btnSidebar')?.click();
  });
}
