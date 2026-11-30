// 把一页的行切成句子：每句记录它覆盖的行段（行号 + 字符范围）和对应的矩形，供逐句聚焦与线框使用。
import { xAtOffset } from './lines.js';

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;
const CJK = /[぀-ヿ㐀-鿿가-힯]/;

// 以这些缩写结尾的“句子”其实没结束（Fig. 3、et al.、e.g. 等）
const ABBR = /(?:\b(?:fig|figs|eq|eqs|sec|secs|tab|tabs|ref|refs|al|vs|cf|etc|no|nos|vol|pp|p|dr|mr|mrs|ms|prof|approx|resp|ch|chap|thm|def|prop|lem|alg|app|cor|st|jr|sr|inc|ltd|co|ed|eds|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|e\.g|i\.e|viz|ca)|(?:^|[\s(])[A-Z])\.\s*$/i;
export const TERMINAL = /[.!?。！？]["”’)\]]?$/;

function rawSegments(text) {
  if (segmenter) return [...segmenter.segment(text)].map((s) => ({ start: s.index, end: s.index + s.segment.length }));
  const out = [];
  const re = /[^.!?。！？]*(?:[.!?]+["”’)\]]?\s+|[。！？]+|$)/g;
  let m;
  while ((m = re.exec(text)) && m[0]) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

function splitSentences(text) {
  const out = [];
  for (const r of rawSegments(text)) {
    const prev = out[out.length - 1];
    const cur = text.slice(r.start, r.end);
    const prevText = prev && text.slice(prev.start, prev.end);
    const merge = prev && (
      ABBR.test(prevText) ||
      !/\p{L}{2,}/u.test(prevText) || // 前一段只是编号，如标题里的“1.”
      /^\s*[a-z(,;:\[]/.test(cur) || // 小写开头：多半是缩写后被误切
      (!/\p{L}{2,}/u.test(cur) && cur.trim().length < 14) // 只有编号、引用之类的碎片
    );
    if (merge) prev.end = r.end;
    else out.push({ ...r });
  }
  return out.filter((s) => text.slice(s.start, s.end).trim());
}

// lines：按阅读顺序排列的行；navigable(line) 决定哪些行参与（跳过页眉页脚、图中小字）
export function buildSentences(lines, navigable) {
  const out = [];
  let para = [];

  const flush = () => {
    if (!para.length) return;
    let stream = '';
    const chunks = [];
    for (const li of para) {
      const t = lines[li].text;
      if (stream && !(CJK.test(stream.slice(-1)) && CJK.test(t[0]))) stream += ' ';
      chunks.push({ li, ss: stream.length, len: t.length });
      stream += t;
    }
    const sents = splitSentences(stream);
    sents.forEach((s, k) => {
      const segs = [];
      for (const c of chunks) {
        let a = Math.max(s.start, c.ss) - c.ss, b = Math.min(s.end, c.ss + c.len) - c.ss;
        if (b <= a) continue;
        const t = lines[c.li].text;
        while (a < b && t[a] === ' ') a++;
        while (b > a && t[b - 1] === ' ') b--;
        if (b > a) segs.push({ li: c.li, s: a, e: b });
      }
      if (!segs.length) return;
      out.push({
        sentence: true,
        text: stream.slice(s.start, s.end).trim(),
        segs,
        lines: segs.map((g) => g.li),
        col: lines[segs[0].li].col,
        h: lines[segs[0].li].h,
        paraEnd: k === sents.length - 1,
      });
    });
    para = [];
  };

  const idx = lines.map((l, i) => i).filter((i) => navigable(lines[i]));
  idx.forEach((li, n) => {
    para.push(li);
    const l = lines[li], next = lines[idx[n + 1]];
    // 换栏时如果这一行没有句末标点，句子会接着到下一栏（短行除外：居中的作者、标题行不会接到正文里）
    const continues = next && next.col !== l.col && !TERMINAL.test(l.text) && !l.short;
    if (l.paraEnd && !continues) flush();
  });
  flush();

  // 正文字号：判断页尾那句是不是正文（而不是脚注、作者信息），跨页接句时要用
  const sizes = lines.filter((l) => navigable(l)).map((l) => l.h).sort((a, b) => a - b);
  out.bodyH = sizes[Math.floor(sizes.length / 2)] || 0;

  for (const u of out) {
    u.rects = u.segs.map((g) => {
      const l = lines[g.li];
      const x0 = g.s === 0 ? l.x0 : xAtOffset(l, g.s);
      const x1 = g.e >= l.text.length ? l.x1 : xAtOffset(l, g.e);
      return [x0, l.top, Math.max(x1, x0 + 2), l.bottom];
    });
    u.top = Math.min(...u.rects.map((r) => r[1]));
    u.bottom = Math.max(...u.rects.map((r) => r[3]));
  }
  return out;
}
