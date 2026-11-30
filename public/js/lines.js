// 从 PDF.js 的文字内容里还原“视觉行”，并按阅读顺序排列（支持双栏）。
// 坐标统一为 scale=1 视口坐标：原点左上，单位 pt，y 向下。
import { Util } from '/vendor/pdfjs/build/pdf.min.mjs';

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

function toBoxes(textContent, viewport) {
  const boxes = [];
  for (const item of textContent.items) {
    if (!item.str || !item.str.trim()) continue;
    const style = textContent.styles[item.fontName] || {};
    if (style.vertical) continue;
    const tx = Util.transform(viewport.transform, item.transform);
    const h = Math.hypot(tx[2], tx[3]);
    if (h < 1) continue;
    // 旋转文字（如 arXiv 侧边的竖排水印）不参与行识别
    if (Math.abs(Math.atan2(tx[1], tx[0])) > 0.08) continue;
    const asc = Math.min(1.05, Math.max(0.6, style.ascent || 0.82));
    const x0 = tx[4];
    const w = item.width ? item.width * viewport.scale : h * 0.5 * item.str.length;
    boxes.push({ x0, x1: x0 + w, base: tx[5], h, top: tx[5] - h * asc, str: item.str, font: style.fontFamily || 'serif', fn: item.fontName });
  }
  return boxes;
}

// 在页面中部寻找贯穿上下的空白竖带（栏间距）。
// 按“覆盖的文字高度”统计，标题、作者、页码等少量横跨中缝的内容不会让检测失败。
function findGutter(boxes, W, H) {
  if (boxes.length < 24) return null;
  const BIN = 2;
  const n = Math.ceil(W / BIN);
  const hist = new Float32Array(n);
  for (const b of boxes) {
    if (b.x1 - b.x0 > W * 0.62 || b.base < H * 0.07 || b.top > H * 0.93) continue;
    const a = Math.max(0, Math.floor(b.x0 / BIN)), z = Math.min(n, Math.ceil(b.x1 / BIN));
    for (let i = a; i < z; i++) hist[i] += b.h;
  }
  const lo = Math.floor((W * 0.3) / BIN), hi = Math.ceil((W * 0.7) / BIN);
  const tol = Math.max(...hist) * 0.15;
  let best = null, start = -1;
  for (let i = lo; i <= hi + 1; i++) {
    const empty = i <= hi && hist[i] <= tol;
    if (empty && start < 0) start = i;
    if (!empty && start >= 0) {
      if (!best || i - start > best[1] - best[0]) best = [start, i];
      start = -1;
    }
  }
  if (!best || (best[1] - best[0]) * BIN < 6) return null;
  const g0 = best[0] * BIN, g1 = best[1] * BIN;
  const L = boxes.filter((b) => b.x1 <= g0 + 2);
  const R = boxes.filter((b) => b.x0 >= g1 - 2);
  if (L.length < boxes.length * 0.15 || R.length < boxes.length * 0.15) return null;
  const span = (arr) => [Math.min(...arr.map((b) => b.top)), Math.max(...arr.map((b) => b.base))];
  const [lt, lb] = span(L), [rt, rb] = span(R);
  if (Math.min(lb, rb) - Math.max(lt, rt) < H * 0.2) return null;
  return { g0, g1 };
}

// 备用检测：很多行在页面中部有同一处空隙（左右两栏的字分列两边）。
// 适用于双栏只占页面一部分的情况，比如首页上方是横跨全页的大标题和摘要。
function gutterFromRows(rows, W) {
  const gaps = [];
  for (const r of rows) {
    // 先把挨着的字连成一段，再看段与段之间的空隙；两边都得是成段的正文（排除作者名、表格单元格）
    const minGap = Math.max(6, r.h * 0.8);
    const runs = [];
    for (const it of [...r.items].sort((a, b) => a.x0 - b.x0)) {
      const last = runs[runs.length - 1];
      if (last && it.x0 - last.x1 < minGap) last.x1 = Math.max(last.x1, it.x1);
      else runs.push({ x0: it.x0, x1: it.x1 });
    }
    for (let i = 1; i < runs.length; i++) {
      const a = runs[i - 1], b = runs[i], mid = (a.x1 + b.x0) / 2;
      if (mid > W * 0.3 && mid < W * 0.7 && a.x1 - a.x0 >= W * 0.2 && b.x1 - b.x0 >= W * 0.2) gaps.push([a.x1, b.x0]);
    }
  }
  if (gaps.length < 4) return null;
  let best = [];
  for (let x = Math.floor(W * 0.3); x <= W * 0.7; x++) {
    const covering = gaps.filter(([a, b]) => a <= x && b >= x);
    if (covering.length > best.length) best = covering;
  }
  if (best.length < 4) return null;
  const starts = best.map((g) => g[0]).sort((a, b) => a - b);
  const ends = best.map((g) => g[1]).sort((a, b) => a - b);
  const g0 = starts[Math.floor((starts.length - 1) * 0.75)], g1 = ends[Math.floor((ends.length - 1) * 0.25)];
  return g1 - g0 >= 4 ? { g0, g1 } : null;
}

function buildRows(boxes) {
  boxes.sort((a, b) => a.base - b.base || a.x0 - b.x0);
  const rows = [];
  for (const b of boxes) {
    let best = null, bestD = Infinity;
    for (let i = rows.length - 1; i >= 0 && i >= rows.length - 8; i--) {
      const r = rows[i];
      const d = Math.abs(b.base - r.base);
      // 上下标的基线偏移约 0.35 字高，仍算同一行
      if (d <= 0.45 * Math.max(r.h, b.h) && d < bestD) { best = r; bestD = d; }
    }
    if (best) {
      best.items.push(b);
      if (b.h > best.h * 1.15) { best.h = b.h; best.base = b.base; }
    } else rows.push({ base: b.base, h: b.h, items: [b] });
  }
  return rows;
}

// parts 记录每段文字在行文本中的字符范围和横向位置，用来把“第几个字”换算成坐标（逐句框选要用）
function makeLine(items, row) {
  let text = '', maxX1 = -Infinity;
  const parts = [];
  for (const s of items) {
    let str = s.str.replace(/\s+/g, ' ');
    if (!text) str = str.trimStart();
    else if (s.x0 - maxX1 > 0.15 * row.h && !text.endsWith(' ') && !str.startsWith(' ')) text += ' ';
    if (text.endsWith(' ') && str.startsWith(' ')) str = str.slice(1);
    if (str) {
      parts.push({ start: text.length, end: text.length + str.length, x0: s.x0, x1: s.x1, text: str, font: s.font, fn: s.fn });
      text += str;
    }
    maxX1 = Math.max(maxX1, s.x1);
  }
  const trimmed = text.trimEnd();
  for (const p of parts) p.end = Math.min(p.end, trimmed.length);
  const x0 = Math.min(...items.map((s) => s.x0));
  // 行高取大多数文字的字号（按字数加权的中位数），个别大号符号（如引号）不影响分段和框的高度
  const sizes = items.map((s) => [s.h, s.str.trim().length || 1]).sort((a, b) => a[0] - b[0]);
  let acc = 0;
  const half = sizes.reduce((n, [, w]) => n + w, 0) / 2;
  const bodyH = (sizes.find(([, w]) => (acc += w) >= half) || sizes[0])[0];
  // 这一行主要用的字体（PDF.js 的字体编号），提取目录时用来判断加粗 / 斜体的小标题
  const fnCount = new Map();
  for (const s of items) fnCount.set(s.fn, (fnCount.get(s.fn) || 0) + s.str.trim().length);
  const fn = [...fnCount].sort((a, b) => b[1] - a[1])[0]?.[0];
  return {
    fn,
    x0, x1: maxX1,
    top: row.base - bodyH * 0.84,
    bottom: row.base + bodyH * 0.26,
    base: row.base,
    h: bodyH,
    text: trimmed,
    parts: parts.filter((p) => p.end > p.start),
  };
}

// 用画布量出每个字符的宽度，比按字数平均分更准
const measureCtx = document.createElement('canvas').getContext('2d');
function prefixWidths(part) {
  if (part.pw) return part.pw;
  measureCtx.font = `100px ${part.font}`;
  const pw = new Float32Array(part.text.length + 1);
  for (let i = 0; i < part.text.length; i++) pw[i + 1] = pw[i] + measureCtx.measureText(part.text[i]).width;
  part.pw = pw;
  return pw;
}

// 行内第 off 个字符左边缘的横坐标
export function xAtOffset(line, off) {
  if (!line.parts?.length) return line.x0 + ((line.x1 - line.x0) * off) / Math.max(1, line.text.length);
  for (const p of line.parts) {
    if (off <= p.start) return p.x0;
    if (off <= p.end) {
      const pw = prefixWidths(p);
      return p.x0 + ((p.x1 - p.x0) * pw[off - p.start]) / (pw[pw.length - 1] || 1);
    }
  }
  return line.x1;
}

// 横坐标 x 处是行内第几个字符
export function offsetAtX(line, x) {
  if (!line.parts?.length) return Math.round(((x - line.x0) / Math.max(1, line.x1 - line.x0)) * line.text.length);
  for (const p of line.parts) {
    if (x <= p.x0) return p.start;
    if (x <= p.x1) {
      const pw = prefixWidths(p), total = pw[pw.length - 1] || 1;
      const target = ((x - p.x0) / (p.x1 - p.x0 || 1)) * total;
      let k = 0;
      while (k < p.text.length && (pw[k] + pw[k + 1]) / 2 < target) k++;
      return p.start + k;
    }
  }
  return line.text.length;
}

function sortReading(lines) {
  const ls = [...lines].sort((a, b) => a.base - b.base);
  const out = [];
  for (let i = 0; i < ls.length;) {
    let j = i + 1;
    while (j < ls.length && ls[j].base - ls[i].base < 0.5 * ls[i].h) j++;
    out.push(...ls.slice(i, j).sort((a, b) => a.x0 - b.x0));
    i = j;
  }
  return out;
}

export function extractLines(textContent, viewport, opts = {}) {
  const W = viewport.width, H = viewport.height;
  const boxes = toBoxes(textContent, viewport);
  if (!boxes.length) return [];
  const rows = buildRows(boxes);
  const gutter = opts.columnDetect !== false ? findGutter(boxes, W, H) || gutterFromRows(rows, W) : null;
  const splitGap = opts.segmentGap ?? 3;

  const lines = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x0 - b.x0);
    let seg = [row.items[0]], maxX1 = row.items[0].x1;
    for (let i = 1; i < row.items.length; i++) {
      const cur = row.items[i];
      const crossesGutter = gutter && maxX1 <= gutter.g0 + 2 && cur.x0 >= gutter.g1 - 2;
      if (crossesGutter || cur.x0 - maxX1 > splitGap * row.h) {
        lines.push(makeLine(seg, row));
        seg = [cur];
        maxX1 = cur.x1;
      } else {
        seg.push(cur);
        maxX1 = Math.max(maxX1, cur.x1);
      }
    }
    lines.push(makeLine(seg, row));
  }

  // 栏归属：0 单栏，1 左栏，2 右栏，3 横跨两栏
  for (const l of lines) {
    l.col = !gutter ? 0 : l.x1 <= gutter.g0 + 2 ? 1 : l.x0 >= gutter.g1 - 2 ? 2 : 3;
  }

  let ordered;
  if (!gutter) ordered = sortReading(lines);
  else {
    const spans = lines.filter((l) => l.col === 3).sort((a, b) => a.base - b.base);
    const left = lines.filter((l) => l.col === 1), right = lines.filter((l) => l.col === 2);
    ordered = [];
    let from = -Infinity;
    for (const sp of [...spans, null]) {
      const to = sp ? (sp.top + sp.bottom) / 2 : Infinity;
      const inBand = (l) => { const c = (l.top + l.bottom) / 2; return c >= from && c < to; };
      ordered.push(...sortReading(left.filter(inBand)), ...sortReading(right.filter(inBand)));
      if (sp) { ordered.push(sp); from = to; }
    }
  }

  // 标记：页眉页脚、小字号、段落结尾
  const medH = median(ordered.flatMap((l) => Array(Math.min(20, Math.ceil(l.text.length / 10))).fill(l.h)));
  const colRight = {}, colLeft = {};
  for (const l of ordered) {
    colRight[l.col] = Math.max(colRight[l.col] ?? 0, l.x1);
    colLeft[l.col] = Math.min(colLeft[l.col] ?? Infinity, l.x0);
  }
  const LINE_END = /[.!?:;。！？：；…]["'”’»)\]]*$/;
  ordered.forEach((l, i) => {
    l.margin = ((l.bottom < H * 0.075 || l.top > H * 0.925) && l.text.length < 90) ||
      (/^[\divxlc.\s-]+$/i.test(l.text) && (l.top > H * 0.85 || l.bottom < H * 0.15));
    // 小字号或没有成词文字的行（坐标刻度、图中标签）；中日韩文字一个字也算成词
    l.small = (l.h < medH * 0.72 && l.text.length < 60) || !/\p{L}{2,}|[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(l.text);
    const next = ordered[i + 1];
    // 没排满一行的算段尾（标题、段落最后一行）。但左对齐（不两端对齐）的排版里每行本来就长短不一：
    // 没到句末、又占了大半栏宽的行只是自然换行，不算段尾，否则一句话会被拆成两半
    const notFull = l.x1 < colRight[l.col] - l.h * 2;
    const ragged = notFull && !LINE_END.test(l.text.trim()) && l.x1 - colLeft[l.col] > (colRight[l.col] - colLeft[l.col]) * 0.6;
    const shortLine = notFull && !ragged;
    // 换栏接句（sentences.js）仍按“没排满”判断：页眉、标题这些没排满的行不会接到下一栏的正文里
    l.short = notFull;
    // 短行（段尾、标题）或字号变化（标题与正文之间）都算段落结束
    l.paraEnd = !next || next.col !== l.col || next.top - l.bottom > l.h * 0.9 || shortLine ||
      Math.abs(next.h - l.h) > l.h * 0.15;
  });
  return ordered;
}

// 扫描件没有文字层时，按固定行距生成“虚拟行”，让阅读尺依旧可用
export function pseudoLines(viewport, lineHeight = 22) {
  const W = viewport.width, H = viewport.height;
  const out = [];
  for (let y = H * 0.07; y + lineHeight < H * 0.95; y += lineHeight) {
    out.push({ x0: W * 0.08, x1: W * 0.92, top: y, bottom: y + lineHeight * 0.9, base: y + lineHeight * 0.75, h: lineHeight * 0.8, text: '', col: 0, pseudo: true, paraEnd: false });
  }
  return out;
}
