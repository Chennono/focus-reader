// 笔记里的图表：
//   ```chart  简单的“名称: 数值”写法 → 自己画成 SVG（柱状图、条形图、折线图、饼图）
//   ```mermaid  流程图、思维导图、时间线、甘特图等 → 交给 Mermaid
// 画出来的都是纯 SVG（不用 HTML 标签），导出 Word 时可以直接转成图片。
import { t as __ } from '/js/i18n.js';

const PALETTE = ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f', '#edc949', '#af7aa1', '#ff9da7', '#9c755f', '#bab0ab'];
const FONT = '-apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", Helvetica, Arial, sans-serif';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const split = (v) => String(v).split(/[,，;；\t]/).map((x) => x.trim()).filter((x) => x !== '');

/* 写法：
   type: bar        （bar 柱状图 / hbar 条形图 / line 折线图 / pie 饼图）
   title: 标题
   x: 2019, 2020, 2021
   系列一: 10, 20, 30
   系列二: 5, 15, 25
   unit: %          （可选，数值单位）
*/
export function parseChart(src) {
  const spec = { type: 'bar', title: '', labels: [], series: [], unit: '' };
  for (const raw of String(src).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([^:：]+)[:：](.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].trim(), val = m[2].trim();
    const k = key.toLowerCase();
    if (k === 'type' || key === '类型') spec.type = ({ 柱状图: 'bar', 条形图: 'hbar', 折线图: 'line', 饼图: 'pie' })[val] || val.toLowerCase();
    else if (k === 'title' || key === '标题') spec.title = val;
    else if (k === 'unit' || key === '单位') spec.unit = val;
    else if (k === 'x' || k === 'labels' || key === '横轴' || key === '类别') spec.labels = split(val);
    else {
      const nums = split(val).map((x) => Number(x.replace(/[%％]$/, '')));
      if (nums.length && nums.every(Number.isFinite)) spec.series.push({ name: key, values: nums });
    }
  }
  if (!spec.labels.length) spec.labels = (spec.series[0]?.values || []).map((_, i) => String(i + 1));
  if (!['bar', 'hbar', 'line', 'pie'].includes(spec.type)) spec.type = 'bar';
  return spec;
}

function niceTicks(min, max, count = 5) {
  if (min === max) { max = min + 1; }
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || 10 * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

const fmt = (v, unit = '') => `${Math.abs(v) >= 1000 ? v.toLocaleString('en-US') : Number(v.toFixed(2))}${unit}`;

export function chartSVG(spec) {
  const W = 560;
  const multi = spec.series.length > 1 || spec.type === 'pie';
  const titleH = spec.title ? 28 : 8;
  const legendH = multi && spec.type !== 'pie' ? 24 : 0;
  const parts = [];
  const text = (x, y, s, attrs = '') => `<text x="${x}" y="${y}" ${attrs}>${esc(s)}</text>`;
  if (!spec.series.length) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="80" viewBox="0 0 ${W} 80" font-family='${FONT}' font-size="13" fill="currentColor">${text(W / 2, 44, __('图表没有数据：按“名称: 数值, 数值”的格式填写'), 'text-anchor="middle" opacity=".6"')}</svg>`;
  }
  if (spec.title) parts.push(text(W / 2, 20, spec.title, 'text-anchor="middle" font-size="15" font-weight="600"'));

  if (spec.type === 'pie') {
    const s = spec.series[0];
    const total = s.values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    const H = titleH + 250;
    const cx = 170, cy = titleH + 122, r = 105;
    let ang = -Math.PI / 2;
    s.values.forEach((v, i) => {
      const frac = Math.max(0, v) / total;
      const a2 = ang + frac * Math.PI * 2;
      const large = a2 - ang > Math.PI ? 1 : 0;
      const p = (a) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
      const color = PALETTE[i % PALETTE.length];
      parts.push(frac >= 0.9999 ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>` : `<path d="M ${cx} ${cy} L ${p(ang)} A ${r} ${r} 0 ${large} 1 ${p(a2)} Z" fill="${color}" stroke="#fff" stroke-width="1.5"/>`);
      if (frac > 0.04) {
        const mid = (ang + a2) / 2;
        parts.push(text((cx + r * 0.62 * Math.cos(mid)).toFixed(1), (cy + r * 0.62 * Math.sin(mid) + 4).toFixed(1), `${Math.round(frac * 100)}%`, 'text-anchor="middle" font-size="12" fill="#fff" font-weight="600"'));
      }
      ang = a2;
    });
    spec.labels.slice(0, s.values.length).forEach((l, i) => {
      const y = titleH + 40 + i * 22;
      parts.push(`<rect x="320" y="${y - 10}" width="12" height="12" rx="2" fill="${PALETTE[i % PALETTE.length]}"/>`);
      parts.push(text(340, y, `${l}　${fmt(s.values[i], spec.unit)}`, 'font-size="13"'));
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family='${FONT}' font-size="12" fill="currentColor">${parts.join('')}</svg>`;
  }

  const H = 300 + titleH + legendH;
  const all = spec.series.flatMap((s) => s.values);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all));
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const horizontal = spec.type === 'hbar';
  const left = horizontal ? 90 : 52, right = 16, top = titleH + legendH + 8, bottom = 36;
  const pw = W - left - right, ph = H - top - bottom;
  const n = spec.labels.length;
  const val = (v) => (horizontal ? left + ((v - lo) / (hi - lo)) * pw : top + ph - ((v - lo) / (hi - lo)) * ph);

  // 网格与刻度
  for (const t of ticks) {
    if (horizontal) {
      const x = val(t);
      parts.push(`<line x1="${x}" y1="${top}" x2="${x}" y2="${top + ph}" stroke="currentColor" stroke-opacity=".12"/>`);
      parts.push(text(x, top + ph + 16, fmt(t, spec.unit), 'text-anchor="middle" opacity=".65"'));
    } else {
      const y = val(t);
      parts.push(`<line x1="${left}" y1="${y}" x2="${left + pw}" y2="${y}" stroke="currentColor" stroke-opacity=".12"/>`);
      parts.push(text(left - 6, y + 4, fmt(t, spec.unit), 'text-anchor="end" opacity=".65"'));
    }
  }
  const band = (horizontal ? ph : pw) / Math.max(1, n);
  spec.labels.forEach((l, i) => {
    const c = (horizontal ? top : left) + band * (i + 0.5);
    const label = l.length > 12 ? `${l.slice(0, 11)}…` : l;
    parts.push(horizontal ? text(left - 6, c + 4, label, 'text-anchor="end"') : text(c, top + ph + 18, label, 'text-anchor="middle"'));
  });
  const zero = val(Math.max(lo, Math.min(hi, 0)));
  if (spec.type === 'line') {
    spec.series.forEach((s, si) => {
      const color = PALETTE[si % PALETTE.length];
      const pts = s.values.map((v, i) => `${(left + band * (i + 0.5)).toFixed(1)},${val(v).toFixed(1)}`);
      parts.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/>`);
      s.values.forEach((v, i) => parts.push(`<circle cx="${(left + band * (i + 0.5)).toFixed(1)}" cy="${val(v).toFixed(1)}" r="3.5" fill="${color}"/>`));
    });
  } else {
    const k = spec.series.length;
    const bw = Math.min(42, (band * 0.72) / k);
    spec.series.forEach((s, si) => {
      const color = PALETTE[si % PALETTE.length];
      s.values.slice(0, n).forEach((v, i) => {
        const c = (horizontal ? top : left) + band * (i + 0.5) - (bw * k) / 2 + bw * si;
        const a = val(v);
        if (horizontal) parts.push(`<rect x="${Math.min(a, zero).toFixed(1)}" y="${c.toFixed(1)}" width="${Math.abs(a - zero).toFixed(1)}" height="${(bw - 2).toFixed(1)}" rx="2" fill="${color}"/>`);
        else parts.push(`<rect x="${c.toFixed(1)}" y="${Math.min(a, zero).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${Math.abs(a - zero).toFixed(1)}" rx="2" fill="${color}"/>`);
      });
    });
  }
  parts.push(horizontal
    ? `<line x1="${zero}" y1="${top}" x2="${zero}" y2="${top + ph}" stroke="currentColor" stroke-opacity=".5"/>`
    : `<line x1="${left}" y1="${zero}" x2="${left + pw}" y2="${zero}" stroke="currentColor" stroke-opacity=".5"/>`);
  if (legendH) {
    let x = left;
    spec.series.forEach((s, si) => {
      parts.push(`<rect x="${x}" y="${titleH + 4}" width="12" height="12" rx="2" fill="${PALETTE[si % PALETTE.length]}"/>`);
      parts.push(text(x + 17, titleH + 14, s.name, 'font-size="12"'));
      x += 30 + s.name.length * 13;
    });
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family='${FONT}' font-size="12" fill="currentColor">${parts.join('')}</svg>`;
}

// ---------- Mermaid ----------
let mermaidPromise = null;
function loadMermaid() {
  mermaidPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/mermaid/mermaid.min.js';
    s.onload = () => resolve(window.mermaid);
    s.onerror = () => reject(new Error(__('Mermaid 加载失败')));
    document.head.append(s);
  });
  return mermaidPromise;
}

let mermaidSeq = 0;
export async function mermaidSVG(code, { dark = false } = {}) {
  const mermaid = await loadMermaid();
  // 纯 SVG 文字（htmlLabels: false），导出 Word / PDF 时才能转成图片
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: FONT });
  const { svg } = await mermaid.render(`mmd${Date.now().toString(36)}${mermaidSeq++}`, code);
  return svg;
}

// 预览里：把 ```chart / ```mermaid 代码块换成图
export async function renderDiagrams(el, { dark = document.documentElement.dataset.theme === 'night' || document.documentElement.dataset.theme === 'quiet' } = {}) {
  for (const code of el.querySelectorAll('pre > code.language-chart')) {
    const fig = document.createElement('figure');
    fig.className = 'chart';
    try { fig.innerHTML = chartSVG(parseChart(code.textContent)); } catch (e) { fig.textContent = __`图表格式有误：${e.message}`; }
    code.parentElement.replaceWith(fig);
  }
  for (const code of el.querySelectorAll('pre > code.language-mermaid')) {
    const fig = document.createElement('figure');
    fig.className = 'chart mermaid';
    const pre = code.parentElement;
    try { fig.innerHTML = await mermaidSVG(code.textContent, { dark }); }
    catch (e) { fig.classList.add('error'); fig.textContent = __`流程图语法有误：${String(e.message || e).split('\n')[0]}`; }
    if (pre.parentNode) pre.replaceWith(fig);
  }
}

// SVG 字符串 → PNG（导出 Word 用）。返回 { data: Uint8Array, width, height }（宽高为 CSS 像素）
export async function svgToPng(svg, { scale = 2, maxWidth = 620, color = '#1d1d1f' } = {}) {
  let src = svg;
  if (!/xmlns=/.test(src)) src = src.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  const doc = new DOMParser().parseFromString(src, 'image/svg+xml');
  const root = doc.documentElement;
  // currentColor 在独立图片里没有颜色，换成正文颜色
  root.setAttribute('color', color);
  root.setAttribute('style', `${root.getAttribute('style') || ''};color:${color}`);
  let w = parseFloat(root.getAttribute('width')), h = parseFloat(root.getAttribute('height'));
  const vb = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  if (!(w > 0) || /%/.test(root.getAttribute('width') || '')) w = vb[2] || 600;
  if (!(h > 0) || /%/.test(root.getAttribute('height') || '')) h = vb[3] || 400;
  if (w > maxWidth) { h = (h * maxWidth) / w; w = maxWidth; }
  root.setAttribute('width', w);
  root.setAttribute('height', h);
  const url = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(new XMLSerializer().serializeToString(root))))}`;
  const img = new Image();
  img.src = url;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  return { data: new Uint8Array(await blob.arrayBuffer()), width: w, height: h };
}
