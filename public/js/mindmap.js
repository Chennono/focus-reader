// 思维导图：把笔记的标题（# ## ###）和列表（- 1.）画成可折叠、可缩放的导图（markmap，离线）。
import { escapeHtml, downloadBlob } from './util.js';

import { t as __ } from '/js/i18n.js';
let loading = null;
const loadScript = (src) => new Promise((resolve, reject) => {
  const s = document.createElement('script');
  s.src = src;
  s.onload = resolve;
  s.onerror = () => reject(new Error(__`加载失败：${src}`));
  document.head.append(s);
});
export function ensureMarkmap() {
  loading ??= (async () => {
    if (!window.d3) await loadScript('/vendor/d3/d3.min.js');
    if (!window.markmap?.Markmap) await loadScript('/vendor/markmap/index.js');
  })().catch((e) => { loading = null; throw e; });
  return loading;
}

// 行内 Markdown → 节点里显示的 HTML（粗体、斜体、代码、链接文字、公式原样）
function inline(md) {
  let s = escapeHtml(md.trim());
  s = s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, '$1<i>$2</i>').replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/!\[[^\]]*\]\([^)]*\)/g, '🖼');
  return s;
}

// 笔记 → 树：标题按级别，列表按缩进挂在最近的标题下面；引用块、代码、表格不进导图
export function mdToTree(md, title) {
  const root = { content: inline(title || __('笔记')), children: [], payload: { line: -1 } };
  const stack = [{ level: 0, node: root }];
  let fence = false;
  let headings = 0;
  String(md || '').split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
    if (fence) return;
    let level, text;
    const hm = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    const lm = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line);
    if (hm) { level = hm[1].length; text = hm[2]; headings++; }
    else if (lm) { level = 10 + Math.floor(lm[1].replace(/\t/g, '  ').length / 2); text = lm[2]; }
    else return;
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    const node = { content: inline(text), children: [], payload: { line: i } };
    stack[stack.length - 1].node.children.push(node);
    stack.push({ level, node });
  });
  // 只有一个一级标题时，用它当中心
  if (root.children.length === 1 && headings && root.children[0].payload.line >= 0 && /^#\s/.test(String(md).split('\n')[root.children[0].payload.line])) return root.children[0];
  return root;
}

export const treeSize = (t) => 1 + (t.children || []).reduce((n, c) => n + treeSize(c), 0);

// 画到 box 里；onNode(line)：双击节点时跳回笔记里那一行
export async function renderMindmap(box, md, title, { onNode } = {}) {
  await ensureMarkmap();
  const tree = mdToTree(md, title);
  box.replaceChildren();
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('mm-svg');
  box.append(svg);
  const mm = window.markmap.Markmap.create(svg, { autoFit: true, duration: 300, maxWidth: 320, paddingX: 10, spacingVertical: 8, initialExpandLevel: -1 }, tree);
  // 区域大小定下来以后再适应一次；面板拖宽 / 窗口变化时也跟着适应
  requestAnimationFrame(() => setTimeout(() => mm.fit(), 60));
  let t = 0;
  const ro = new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => { if (svg.isConnected) mm.fit(); else ro.disconnect(); }, 120); });
  ro.observe(box);
  svg.addEventListener('dblclick', (e) => {
    const g = e.target.closest?.('g.markmap-node');
    const line = g?.__data__?.payload?.line ?? g?.__data__?.data?.payload?.line;
    if (Number.isFinite(line) && line >= 0) { e.preventDefault(); e.stopPropagation(); onNode?.(line); }
  }, true);
  return { mm, svg, tree, fit: () => mm.fit() };
}

export function exportSvg(svg, name = __('思维导图')) {
  const clone = svg.cloneNode(true);
  const { width, height } = svg.getBoundingClientRect();
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(Math.round(width)));
  clone.setAttribute('height', String(Math.round(height)));
  clone.setAttribute('style', 'background:#fff');
  downloadBlob(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' }), `${name}.svg`);
}
