// 笔记导出：
//   Markdown：图片和图表内嵌（data URI），在 Typora、Obsidian、VS Code 里都能直接看；流程图保留 mermaid 代码
//   PDF：把渲染好的笔记交给打印（选“存储为 PDF”），公式、图表和预览里一样
//   Word：用 docx 生成 .docx；公式和图表转成清晰的图片，表格、列表、引用、标题都是 Word 原生格式
import { toast, downloadBlob } from './util.js';
import { renderMarkdown, typeset } from './markdown.js';
import { renderDiagrams, parseChart, chartSVG, mermaidSVG, svgToPng } from './charts.js';

import { t as __ } from '/js/i18n.js';
const MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?![\s\d])([^$\n]+?)(?<!\s)\$(?![\w$])/g;
const safeName = (s) => (String(s || __('笔记')).replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim().slice(0, 80) || __('笔记'));
// 出处链接（#fr:…）在导出的文件里没法点回阅读器，只保留文字
const stripFrLinks = (md) => md.replace(/\[([^\]]+)\]\(#fr:[^)]*\)/g, '$1');

export async function exportNote(note, format, { cite = false } = {}) {
  if (!note) return;
  const title = note.title || __('未命名笔记');
  try {
    if (cite) note = await withCitations(note);
    if (format === 'md' || format === 'copy') {
      const md = await toPortableMarkdown(note);
      if (format === 'copy') { await navigator.clipboard.writeText(md); toast(__('已复制 Markdown')); }
      else { downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `${safeName(title)}.md`); toast(__('已导出 Markdown')); }
    } else if (format === 'pdf') await printPdf(note);
    else if (format === 'docx') await exportDocx(note);
  } catch (e) {
    console.error(e);
    toast(__`导出失败：${e.message}`, { error: true, timeout: 7000 });
  }
}

const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

async function fetchBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(__`读取图片失败：${url}`);
  return { data: new Uint8Array(await r.arrayBuffer()), type: r.headers.get('content-type') || '' };
}

// ---------- Markdown ----------
async function toPortableMarkdown(note) {
  let md = stripFrLinks(note.md || '');
  // 图表 → 内嵌 SVG 图片（别的软件不认识 ```chart）
  md = md.replace(/```chart\n([\s\S]*?)```/g, (_, src) => __`![图表](data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(chartSVG(parseChart(src)).replace('fill="currentColor"', 'fill="#1d1d1f"'))))})`);
  // 笔记里的图片 → 内嵌
  const urls = [...new Set([...md.matchAll(/\]\((\/notes-assets\/[^)\s]+)\)/g)].map((m) => m[1]))];
  for (const u of urls) {
    try {
      const { data, type } = await fetchBytes(u);
      md = md.split(`](${u})`).join(`](data:${type || 'image/png'};base64,${b64(data)})`);
    } catch {}
  }
  return `# ${note.title || __('未命名笔记')}\n\n${md}\n`;
}

// ---------- PDF ----------
async function printPdf(note) {
  const el = document.createElement('div');
  el.className = 'md';
  el.innerHTML = renderMarkdown(stripFrLinks(note.md || ''));
  await typeset(el);
  await renderDiagrams(el, { dark: false });
  const frame = document.createElement('iframe');
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.append(frame);
  const doc = frame.contentDocument;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(note.title || __('笔记'))}</title>
<link rel="stylesheet" href="${location.origin}/vendor/katex/katex.min.css">
<style>
  @page { size: A4; margin: 18mm 16mm; }
  body { font: 11pt/1.7 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; color: #1d1d1f; }
  h1.doc-title { font-size: 20pt; margin: 0 0 14pt; }
  h1 { font-size: 17pt; } h2 { font-size: 14pt; } h3 { font-size: 12pt; }
  blockquote { margin: 8pt 0; padding: 4pt 12pt; border-left: 3pt solid #f08c2e; color: #444; background: #fbf6ef; }
  table { border-collapse: collapse; margin: 8pt 0; } th, td { border: 1px solid #bbb; padding: 4pt 8pt; } th { background: #f2f2f2; }
  code { font-family: Menlo, Consolas, monospace; font-size: 9.5pt; background: #f4f4f4; padding: 1pt 3pt; border-radius: 3pt; }
  pre { background: #f6f6f6; padding: 8pt; border-radius: 6pt; overflow-wrap: anywhere; white-space: pre-wrap; }
  pre code { background: none; padding: 0; }
  img, svg { max-width: 100%; } figure.chart { margin: 10pt 0; text-align: center; page-break-inside: avoid; }
  .katex-display { margin: 8pt 0; }
  a { color: inherit; text-decoration: none; }
</style></head><body><h1 class="doc-title">${escapeHtml(note.title || __('未命名笔记'))}</h1>${el.innerHTML}</body></html>`);
  doc.close();
  await new Promise((r) => { if (doc.readyState === 'complete') r(); else frame.onload = r; });
  await Promise.all([...doc.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
  await doc.fonts?.ready;
  toast(__('在打印窗口里把“目标打印机”选成“存储为 PDF”（Windows：“Microsoft Print to PDF”）'), { timeout: 8000 });
  frame.contentWindow.focus();
  frame.contentWindow.print();
  setTimeout(() => frame.remove(), 60000);
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---------- Word ----------
let docxPromise = null, mathjaxPromise = null;
function loadScript(src, globalName, isReady = () => window[globalName]) {
  return new Promise((resolve, reject) => {
    if (isReady()) return resolve(window[globalName]);
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve(window[globalName]);
    s.onerror = () => reject(new Error(__`加载 ${src} 失败`));
    document.head.append(s);
  });
}
const loadDocx = () => (docxPromise ??= loadScript('/vendor/docx/index.iife.js', 'docx'));
// MathJax 把 LaTeX 画成不依赖字体的纯 SVG，转图片最稳
function loadMathJax() {
  mathjaxPromise ??= (async () => {
    // 先放配置再加载脚本；判断是否已加载要看 tex2svgPromise，不能只看 window.MathJax（那时还只是配置）
    if (!window.MathJax?.tex2svgPromise) window.MathJax = { startup: { typeset: false }, svg: { fontCache: 'none' }, tex: { packages: { '[+]': ['ams'] } } };
    await loadScript('/vendor/mathjax/tex-svg.js', 'MathJax', () => window.MathJax?.tex2svgPromise);
    await window.MathJax.startup.promise;
    return window.MathJax;
  })();
  return mathjaxPromise;
}

async function formulaPng(tex, display) {
  const MJ = await loadMathJax();
  const node = await MJ.tex2svgPromise(tex, { display });
  const svg = node.querySelector('svg');
  // MathJax 的尺寸单位是 ex；按 11pt 正文约 7.5px/ex 换算
  const ex = 7.5;
  const w = parseFloat(svg.getAttribute('width')) * ex, hgt = parseFloat(svg.getAttribute('height')) * ex;
  svg.setAttribute('width', `${w}px`);
  svg.setAttribute('height', `${hgt}px`);
  const valign = parseFloat(svg.style.verticalAlign || '0') * ex; // 基线下沉
  const png = await svgToPng(svg.outerHTML, { scale: 3, maxWidth: 600 });
  return { ...png, valign };
}

async function exportDocx(note) {
  toast(__('正在生成 Word 文档…'), { timeout: 4000 });
  const docx = await loadDocx();
  const { marked } = await import('/vendor/marked/marked.esm.js');
  const { Document, Packer, Paragraph, TextRun, ImageRun, HeadingLevel, Table, TableRow, TableCell, WidthType, AlignmentType, BorderStyle, ExternalHyperlink, ShadingType, LevelFormat } = docx;

  // 公式先换成占位符，再交给 marked 分析
  const math = [];
  const src = stripFrLinks(note.md || '').replace(MATH_RE, (_, a, b, c, d) => {
    math.push({ tex: a ?? b ?? c ?? d, display: a != null || b != null });
    return `⟦M${math.length - 1}⟧`;
  });
  const tokens = marked.lexer(src, { gfm: true });
  const FONT = { ascii: 'Calibri', eastAsia: 'Microsoft YaHei', hAnsi: 'Calibri' };

  const image = (png, { maxW = 600, inline = false } = {}) => {
    let w = png.width, hgt = png.height;
    if (w > maxW) { hgt = (hgt * maxW) / w; w = maxW; }
    return new ImageRun({ type: 'png', data: png.data, transformation: { width: Math.round(w), height: Math.round(hgt) }, ...(inline ? {} : {}) });
  };

  // 行内：文字、加粗、斜体、代码、链接、行内公式、图片
  async function inline(list, style = {}) {
    const out = [];
    for (const t of list || []) {
      if (t.type === 'text' || t.type === 'escape') {
        if (t.tokens?.length && t.type === 'text') { out.push(...(await inline(t.tokens, style))); continue; }
        const parts = String(t.text).split(/⟦M(\d+)⟧/);
        for (let i = 0; i < parts.length; i++) {
          if (i % 2 === 0) { if (parts[i]) out.push(new TextRun({ text: decode(parts[i]), font: FONT, ...style })); }
          else {
            const m = math[Number(parts[i])];
            try { out.push(image(await formulaPng(m.tex, false), { maxW: 560 })); } catch { out.push(new TextRun({ text: m.tex, font: 'Cambria Math', ...style })); }
          }
        }
      } else if (t.type === 'strong') out.push(...(await inline(t.tokens, { ...style, bold: true })));
      else if (t.type === 'em') out.push(...(await inline(t.tokens, { ...style, italics: true })));
      else if (t.type === 'del') out.push(...(await inline(t.tokens, { ...style, strike: true })));
      else if (t.type === 'codespan') out.push(new TextRun({ text: decode(t.text), font: 'Consolas', shading: { type: ShadingType.CLEAR, fill: 'F2F2F2' }, ...style }));
      else if (t.type === 'br') out.push(new TextRun({ break: 1 }));
      else if (t.type === 'link') out.push(new ExternalHyperlink({ link: t.href, children: (await inline(t.tokens, { ...style, style: 'Hyperlink' })) }));
      else if (t.type === 'image') { try { out.push(image(await imagePng(t.href))); } catch { out.push(new TextRun({ text: __`[图片：${t.text || ''}]`, ...style })); } }
      else if (t.raw) out.push(new TextRun({ text: decode(t.raw), font: FONT, ...style }));
    }
    return out;
  }

  // 只有一个独立公式的段落：居中放图
  async function blockMath(text) {
    const m = /^\s*⟦M(\d+)⟧\s*$/.exec(text || '');
    if (!m || !math[Number(m[1])].display) return null;
    const png = await formulaPng(math[Number(m[1])].tex, true);
    return new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 120, after: 120 }, children: [image(png, { maxW: 560 })] });
  }

  async function blocks(list, ctx = {}) {
    const out = [];
    for (const t of list) {
      if (t.type === 'space') continue;
      if (t.type === 'heading') {
        out.push(new Paragraph({ heading: [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6][t.depth - 1], children: await inline(t.tokens) }));
      } else if (t.type === 'paragraph') {
        const bm = await blockMath(t.text).catch(() => null);
        if (bm) { out.push(bm); continue; }
        out.push(new Paragraph({ children: await inline(t.tokens), spacing: { after: 120 }, ...(ctx.quote ? quoteStyle() : {}) }));
      } else if (t.type === 'blockquote') {
        out.push(...(await blocks(t.tokens, { ...ctx, quote: true })));
      } else if (t.type === 'list') {
        for (const [i, item] of t.items.entries()) {
          const level = ctx.level || 0;
          const first = item.tokens.find((x) => x.type === 'text' || x.type === 'paragraph');
          const kids = first ? await inline(first.tokens || [{ type: 'text', text: first.text }]) : [];
          const prefix = item.task ? [new TextRun({ text: item.checked ? '☑ ' : '☐ ' })] : [];
          out.push(new Paragraph({
            children: [...prefix, ...kids],
            ...(t.ordered ? { numbering: { reference: 'ol', level } } : { bullet: { level } }),
            spacing: { after: 60 },
          }));
          const rest = item.tokens.filter((x) => x !== first);
          if (rest.length) out.push(...(await blocks(rest, { ...ctx, level: level + 1 })));
          void i;
        }
      } else if (t.type === 'code') {
        const lang = (t.lang || '').trim();
        if (lang === 'chart' || lang === 'mermaid') {
          try {
            const svg = lang === 'chart' ? chartSVG(parseChart(t.text)) : await mermaidSVG(t.text, { dark: false });
            out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 120, after: 120 }, children: [image(await svgToPng(svg, { maxWidth: 600 }))] }));
            continue;
          } catch {}
        }
        for (const line of t.text.split('\n')) {
          out.push(new Paragraph({ children: [new TextRun({ text: line || ' ', font: 'Consolas', size: 19 })], shading: { type: ShadingType.CLEAR, fill: 'F5F5F5' }, spacing: { after: 0 } }));
        }
        out.push(new Paragraph({ children: [] }));
      } else if (t.type === 'table') {
        const cell = async (c, header) => new TableCell({
          children: [new Paragraph({ children: await inline(c.tokens, header ? { bold: true } : {}) })],
          shading: header ? { type: ShadingType.CLEAR, fill: 'F2F2F2' } : undefined,
          margins: { top: 60, bottom: 60, left: 100, right: 100 },
        });
        const rows = [new TableRow({ tableHeader: true, children: await Promise.all(t.header.map((c) => cell(c, true))) })];
        for (const r of t.rows) rows.push(new TableRow({ children: await Promise.all(r.map((c) => cell(c, false))) }));
        out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }), new Paragraph({ children: [] }));
      } else if (t.type === 'hr') {
        out.push(new Paragraph({ children: [], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'BBBBBB', space: 1 } } }));
      } else if (t.type === 'html' || t.type === 'text') {
        out.push(new Paragraph({ children: await inline(t.tokens || [{ type: 'text', text: t.text }]) }));
      }
    }
    return out;
  }

  function quoteStyle() {
    return { indent: { left: 360 }, border: { left: { style: BorderStyle.SINGLE, size: 18, color: 'F08C2E', space: 8 } }, shading: { type: ShadingType.CLEAR, fill: 'FBF6EF' } };
  }

  const children = [new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: note.title || __('未命名笔记'), font: FONT })] }), ...(await blocks(tokens))];
  const doc = new Document({
    creator: 'Focus Reader',
    title: note.title || __('笔记'),
    styles: { default: { document: { run: { font: FONT, size: 22 }, paragraph: { spacing: { line: 320 } } } } },
    numbering: { config: [{ reference: 'ol', levels: [0, 1, 2, 3].map((level) => ({ level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START, style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 260 } } } })) }] },
    sections: [{ children }],
  });
  const blob = await Packer.toBlob(doc);
  downloadBlob(blob, `${safeName(note.title)}.docx`);
  toast(__('已导出 Word 文档（在“下载”文件夹）'));
}

// 图片转 PNG（docx 只收 PNG / JPEG；SVG、WebP 先画到画布上）
async function imagePng(href) {
  const { data, type } = await fetchBytes(href);
  if (/png/.test(type)) return pngSize(data);
  const blobUrl = URL.createObjectURL(new Blob([data], { type }));
  try {
    const img = new Image();
    img.src = blobUrl;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const k = img.naturalWidth > 1200 ? 2 : 1; // 截图多是 2 倍图
    return { data: new Uint8Array(await blob.arrayBuffer()), width: img.naturalWidth / k, height: img.naturalHeight / k };
  } finally { URL.revokeObjectURL(blobUrl); }
}

function pngSize(data) {
  const v = new DataView(data.buffer, data.byteOffset);
  let w = v.getUint32(16), hgt = v.getUint32(20);
  if (w > 1200) { hgt /= 2; w /= 2; } // 截图多是 2 倍图
  return { data, width: w, height: hgt };
}

const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

// ---------- 出处 → 文中引用 + 文末参考文献 ----------
// 笔记里的出处链接（#fr:doc=…&page=…）：还是《标题》写法的换成文中引用（按设置里的引用格式，带页码）；
// 再把这些文献（加上笔记关联的文献）的参考文献列表加在文末（笔记里已经有“参考文献”一节就不重复加）
async function withCitations(note) {
  const cite = await import('./cite.js');
  await cite.getStyles();
  let md = note.md || '';
  const links = [...md.matchAll(/\[([^\]]+)\]\(#fr:([^)]*)\)/g)].map((m) => ({ all: m[0], text: m[1], q: new URLSearchParams(m[2]) }));
  const ids = [...new Set([...links.map((l) => l.q.get('doc')).filter(Boolean), ...(note.docs || []).map((d) => d.id)])];
  const csl = await cite.cslForDocs(ids.map((id) => ({ id, title: note.docs?.find((d) => d.id === id)?.title || '' })));
  const items = ids.filter((id) => csl[id]).map((id) => ({ ...csl[id], id }));
  const missing = ids.filter((id) => !csl[id]);
  if (!items.length) { toast(__('笔记里的文献都还没有文献信息（打开它们，在左侧栏“引用”里确认），按原样导出'), { timeout: 6000 }); return note; }
  // 每个“文献 + 页码”格式化一次
  const cache = new Map();
  for (const l of links) {
    const id = l.q.get('doc');
    if (!csl[id] || !/^《/.test(l.text)) continue;
    const page = /第\s*([^\s页]+)\s*页/.exec(l.text)?.[1] || '';
    const key = `${id}|${page}`;
    if (!cache.has(key)) {
      const r = await cite.formatItems([{ ...csl[id], id: 'd' }], { locator: page || undefined });
      const c = r.cites?.d || {};
      cache.set(key, (c.page || c.notePage || c.paren || c.note || {}).text || '');
    }
    const text = cache.get(key);
    if (text) md = md.split(l.all).join(`[${text}](#fr:${l.q.toString()})`);
  }
  if (!/^#{1,6}\s*(参考文献|References|Bibliography|Bibliographie|Works Cited)\s*$/im.test(md)) {
    const r = await cite.formatItems(items);
    md = __`${md.replace(/\s*$/, '')}\n\n## 参考文献\n\n${r.bib.map((b) => cite.htmlToMd(b.html).replace(/^\[\d+\]\s*/, (x) => x)).join('\n\n')}\n`;
  }
  if (missing.length) toast(__`${missing.length} 篇还没有文献信息，没放进参考文献：${missing.slice(0, 2).map((id) => note.docs?.find((d) => d.id === id)?.title || id).join('、')}`, { timeout: 6000 });
  return { ...note, md };
}
