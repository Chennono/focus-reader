// Markdown 渲染（marked + DOMPurify），公式先抽出占位，渲染后再交给 KaTeX。
import { marked } from '/vendor/marked/marked.esm.js';
import DOMPurify from '/vendor/dompurify/purify.es.mjs';
import { escapeHtml } from './util.js';

marked.setOptions({ gfm: true, breaks: true });

const MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?![\s\d])([^$\n]+?)(?<!\s)\$(?![\w$])/g;

export function renderMarkdown(src) {
  const math = [];
  const text = String(src || '').replace(MATH_RE, (_, a, b, c, d) => {
    math.push({ tex: a ?? b ?? c ?? d, display: a != null || b != null });
    return `\u27E6M${math.length - 1}\u27E7`;
  });
  let html = DOMPurify.sanitize(marked.parse(text), { ADD_TAGS: ['audio'], ADD_ATTR: ['target', 'controls', 'preload'] }); // 语音备忘：<audio>
  html = html.replace(/\u27E6M(\d+)\u27E7/g, (_, i) => {
    const m = math[Number(i)];
    return `<span class="math" data-display="${m.display ? 1 : 0}" data-tex="${escapeHtml(m.tex)}">${escapeHtml(m.tex)}</span>`;
  });
  return html.replace(/<a /g, '<a target="_blank" rel="noopener noreferrer" ');
}

let katexPromise = null;
function loadKatex() {
  katexPromise ??= (async () => {
    document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/vendor/katex/katex.min.css' }));
    return (await import('/vendor/katex/katex.mjs')).default;
  })().catch(() => null);
  return katexPromise;
}

export async function typeset(el) {
  const nodes = el.querySelectorAll('.math:not([data-done])');
  if (!nodes.length) return;
  const katex = await loadKatex();
  for (const n of nodes) {
    n.dataset.done = '1';
    if (!katex) { n.classList.add('tex-raw'); continue; }
    try { katex.render(n.dataset.tex, n, { displayMode: n.dataset.display === '1', throwOnError: false }); } catch { n.classList.add('tex-raw'); }
  }
}

export function setMarkdown(el, src) {
  el.innerHTML = renderMarkdown(src);
  typeset(el);
}
