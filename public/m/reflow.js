// 把 PDF 一页的文字重新排成段落（手机上阅读用）：
//   按行聚合 → 去掉页眉页脚和页码 → 识别双栏、按阅读顺序排 → 按行距 / 缩进 / 字号分段 → 合并断行和连字符
//   → 标出标题（字号明显大）和小字（脚注、图注）。
const CJK = /[぀-ヿ㐀-鿿가-힯＀-￯]/;
const END = /[.!?。！？:：;；"”’)]$/;
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

// items：pdf.js getTextContent().items；W、H：页面宽高（PDF 单位）
export const REFLOW_V = 7; // 重排规则的版本：变了以后，AI 智能重排的旧结果作废重排

export function pageLines(items, W, H) {
  const parts = [];
  for (const it of items) {
    if (!it.str) continue;
    const [a, b, , d, x, y] = it.transform;
    const hgt = Math.abs(it.height || d || Math.hypot(a, b)) || 10;
    parts.push({ str: it.str, x, y, w: it.width || 0, h: hgt });
  }
  parts.sort((p, q) => (q.y - p.y) || (p.x - q.x));
  // 先按基线高度分组，再在组内遇到大的水平空隙就切开（双栏同一高度的两行不会被并成一行）
  const rows = [];
  for (const p of parts) {
    const row = rows.find((r) => Math.abs(r.y - p.y) < Math.max(1.5, Math.min(r.h, p.h) * 0.45));
    if (row) row.items.push(p); else rows.push({ y: p.y, h: p.h, items: [p] });
  }
  const lines = [];
  for (const r of rows) {
    r.items.sort((p, q) => p.x - q.x);
    let seg = null;
    const first = lines.length;
    for (const p of r.items) {
      const gap = seg ? p.x - seg.x1 : 0;
      // 切开：空隙很大；或者空隙两边字号明显不同（左栏正文和右栏标题碰巧在同一高度，栏缝又窄）
      const last = seg?.items[seg.items.length - 1];
      // 下标、上标、脚注标号（很短的小字）不算
      // 下标、上标紧挨着前面的字（几乎没有空隙）；栏缝则空得比较宽
      const shortSide = p.str.trim().length <= 3 || last?.str.trim().length <= 3;
      const sizeJump = last && gap > Math.min(p.h, last.h) * 0.3 && Math.abs(p.h - last.h) > Math.max(p.h, last.h) * 0.15 && (!shortSide || gap > Math.max(p.h, last.h) * 0.6);
      if (!seg || gap > Math.max(p.h * 1.6, W * 0.025) || sizeJump) { seg = { y: r.y, items: [], x1: p.x }; lines.push(seg); }
      seg.items.push(p);
      seg.x1 = Math.max(seg.x1, p.x + p.w);
    }
    for (let k = first; k < lines.length; k++) lines[k].rowSegs = lines.length - first; // 这一行被切成了几段（表格的行常常有好几段）
  }
  for (const l of lines) {
    let text = '', prevEnd = null;
    const lh = median(l.items.map((p) => p.h));
    for (const p of l.items) {
      if (prevEnd != null && p.x - prevEnd > lh * 0.22 && !/\s$/.test(text) && !/^\s/.test(p.str) && !(CJK.test(text.slice(-1)) && CJK.test(p.str[0]))) text += ' ';
      text += p.str;
      prevEnd = p.x + p.w;
    }
    l.text = text.replace(/\s+/g, ' ').trim();
    l.x0 = l.items[0].x;
    l.h = lh;
  }
  return lines.filter((l) => l.text).sort((p, q) => q.y - p.y);
}

// bodyH：正文字号（整篇的中位数，第一次算出来后传进来，各页一致）
export function reflowPage(items, W, H, { bodyH } = {}) {
  let lines = pageLines(items, W, H);
  if (!lines.length) return { blocks: [], bodyH };
  bodyH ||= median(lines.flatMap((l) => Array(Math.min(20, Math.max(1, Math.round(l.text.length / 10)))).fill(l.h)));
  // 页眉页脚、页码：页面最上 / 最下一小条里的短行
  lines = lines.filter((l) => !((l.y > H * 0.93 || l.y < H * 0.055) && (l.text.length < 90 || /^\d+$/.test(l.text))));
  lines = lines.filter((l) => !/^\d{1,4}$/.test(l.text) || l.h > bodyH * 1.6);
  // 单独成行的上标标号（作者名后的 a、脚注的 * 1 †）：去掉
  lines = lines.filter((l) => !(l.text.length <= 2 && l.h < bodyH * 0.9));
  // 页眉：页面上部的“页码 + 全大写刊名 / 题目”（“66 AMERICAN SOCIOLOGICAL REVIEW”“TALENT AGENCIES … 67”）
  lines = lines.filter((l) => !(l.y > H * 0.8 && /^(\d{1,4}\s+[A-ZÀ-Ý][A-ZÀ-Ý\s\-:,.'’&]{6,}|[A-ZÀ-Ý][A-ZÀ-Ý\s\-:,.'’&]{6,}\s+\d{1,4})$/.test(l.text)));
  // 扫描识别（OCR）的文字层有时一行就横跨左右两栏：重排分不开，交给调用方显示原页
  // 判断：满宽的行和只在右栏的行，交错出现在同一段高度里（正常的“上面摘要满宽、下面双栏”不算）
  const wideL = lines.filter((l) => l.x0 < W * 0.2 && l.x1 > W * 0.82 && l.text.length > 40);
  const wy = wideL.map((l) => l.y);
  const inter = wideL.length >= 6 ? lines.filter((l) => l.x0 > W * 0.42 && l.x0 < W * 0.62 && wy.some((y) => y > l.y) && wy.some((y) => y < l.y)).length : 0;
  const mixed = inter >= 4;
  // 双栏：左右各有不少只占半边的行
  const left = lines.filter((l) => l.x1 < W * 0.54 && l.x0 < W * 0.4);
  const right = lines.filter((l) => l.x0 > W * 0.46);
  let ordered = lines;
  if (left.length >= 6 && right.length >= 6 && (left.length + right.length) > lines.length * 0.6) {
    // 只有同一高度附近另一边也有一栏文字，才算“栏”里的行；否则当整行宽的内容（摘要、关键词、表格标题……）按上下顺序排
    const L = new Set(left.filter((l) => right.some((r) => Math.abs(r.y - l.y) < bodyH * 4)));
    const Rr = new Set(right.filter((r) => left.some((l) => Math.abs(r.y - l.y) < bodyH * 4)));
    const top = [...lines].sort((a, b) => b.y - a.y);
    ordered = [];
    for (let i = 0; i < top.length;) {
      const l = top[i];
      if (!L.has(l) && !Rr.has(l)) { ordered.push(l); i++; continue; }
      // 一段双栏区：先左栏从上到下，再右栏从上到下
      let j = i;
      while (j < top.length && (L.has(top[j]) || Rr.has(top[j]))) j++;
      const zone = top.slice(i, j);
      ordered.push(...zone.filter((x) => L.has(x)), ...zone.filter((x) => Rr.has(x)));
      i = j;
    }
  }
  // 表格、公式：文字抽出来是乱的，换成原页上的一块图（regions：PDF 坐标的框）
  const regions = [];
  let tablePage = false;
  {
    const toks = (t) => t.split(/\s+/).filter(Boolean);
    const isFormula = (l) => {
      const t = l.text;
      if (t.length > 90) return false;
      const sym = (t.match(/[^\p{L}\p{N}\s.,;:()'’"“”-]/gu) || []).length;
      const ts = toks(t), one = ts.filter((w) => w.length === 1).length;
      return /[∑∫√≤≥±∂∆∏∞≈≠∈∀∃→]/.test(t) || (sym > t.length * 0.18 && t.length >= 3) || (ts.length >= 3 && one >= ts.length * 0.5) || (l.h < bodyH * 0.8 && t.length >= 3 && t.length < 12 && /[=+\-−×/^_()]|\d/.test(t));
    };
    const isTable = (l) => {
      const ts = toks(l.text);
      const num = ts.filter((w) => /^[-–−(]?[\d.,]+[%)*]*$/.test(w)).length;
      // 表格的格子：这一行被切成好几段、每段都短；或者大半是数字
      return (l.rowSegs >= 3 && l.text.length < 36) || (ts.length >= 1 && num >= Math.max(1, ts.length * 0.5) && l.text.length < 60 && num > 0 && /\d/.test(l.text) && !/[a-z]{4}/.test(l.text));
    };
    const mark = ordered.map((l) => (isTable(l) ? 't' : isFormula(l) ? 'f' : ''));
    // 一页里大半是表格：整页显示原页最清楚
    tablePage = mark.filter((m) => m === 't').length >= Math.max(8, ordered.length * 0.6);
    for (let i = 0; i < ordered.length; i++) {
      if (!mark[i]) continue;
      let j = i;
      // 连着的表格 / 公式行（中间夹一两行短的表头、下标也算进去）
      while (j + 1 < ordered.length && (mark[j + 1] || (ordered[j + 1].text.length < 40 && j + 2 < ordered.length && mark[j + 2])) && Math.abs(ordered[j + 1].y - ordered[j].y) < bodyH * 4) j++;
      const grp = ordered.slice(i, j + 1);
      const nT = grp.filter((_, k) => mark[i + k] === 't').length, nF = grp.filter((_, k) => mark[i + k] === 'f').length;
      if (nT >= 2 || nF >= 1) {
        const top = Math.max(...grp.map((l) => l.y + l.h)) + bodyH * 0.5, bot = Math.min(...grp.map((l) => l.y - l.h * 0.35)) - bodyH * 0.3;
        const x0 = Math.min(...grp.map((l) => l.x0)) - bodyH * 0.4, x1 = Math.max(...grp.map((l) => l.x1)) + bodyH * 0.4;
        regions.push({ box: [Math.max(0, x0), Math.max(0, bot), Math.min(W, x1), Math.min(H, top)], kind: nT >= 3 ? 'table' : 'formula' });
        const ph = { img: regions.length - 1, text: `[[IMG ${regions.length - 1}]]`, y: grp[0].y, h: bodyH, x0, x1 };
        ordered.splice(i, j - i + 1, ph);
        mark.splice(i, j - i + 1, '');
      } else i = j;
    }
    // 挨得很近、左右重叠的框合成一个（同一张表 / 同一组公式被拆开的情况）
    for (let changed = true; changed;) {
      changed = false;
      for (let a = 0; a < regions.length && !changed; a++) {
        for (let b = a + 1; b < regions.length && !changed; b++) {
          const A = regions[a].box, B = regions[b].box;
          const xo = Math.min(A[2], B[2]) - Math.max(A[0], B[0]);
          const gapY = Math.max(A[1], B[1]) - Math.min(A[3], B[3]);
          if (xo > -bodyH * 2 && gapY < bodyH * 2.5) {
            regions[a].box = [Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.max(A[2], B[2]), Math.max(A[3], B[3])];
            if (regions[b].kind === 'table') regions[a].kind = 'table';
            regions[b].merged = a;
            regions.splice(b, 1, { ...regions[b], dead: true });
            changed = !regions[b].dead || true;
            regions[b] = { dead: true, into: a };
            changed = true;
          }
        }
      }
      if (changed) {
        // 占位符指向合并后的框；多余的占位符删掉
        const alive = [];
        regions.forEach((r, k) => { if (!r.dead) alive.push(k); });
        const remap = new Map(alive.map((k, i2) => [k, i2]));
        const target = (k) => { let t = k; while (regions[t]?.dead) t = regions[t].into; return remap.get(t); };
        const seen = new Set();
        for (let k = ordered.length - 1; k >= 0; k--) {
          const l = ordered[k];
          if (l.img == null) continue;
          const t = target(l.img);
          if (seen.has(t)) { ordered.splice(k, 1); continue; }
          // 留最上面那个占位符（倒着走，先删后面的）
          l.img = t; l.text = `[[IMG ${t}]]`;
        }
        // 同一个框只保留第一次出现的占位符
        const firstSeen = new Set();
        for (let k = 0; k < ordered.length; k++) { const l = ordered[k]; if (l.img == null) continue; if (firstSeen.has(l.img)) { ordered.splice(k, 1); k--; } else firstSeen.add(l.img); }
        const kept = alive.map((k) => regions[k]);
        regions.length = 0; regions.push(...kept);
      }
    }
  }
  // 分段
  const gaps = [];
  for (let i = 1; i < ordered.length; i++) {
    const g = ordered[i - 1].y - ordered[i].y;
    if (g > 0 && Math.abs(ordered[i].h - ordered[i - 1].h) < bodyH * 0.15) gaps.push(g);
  }
  const lineGap = median(gaps) || bodyH * 1.3;
  const colX0 = median(ordered.filter((l) => Math.abs(l.h - bodyH) < bodyH * 0.15).map((l) => l.x0));
  const blocks = [];
  let cur = null;
  // 全大写的短行（老期刊、扫描版常用的章节标题样式）也当标题
  const caps = (t) => { const L = t.replace(/[^A-Za-zÀ-ÿ]/g, ''); return L.length >= 5 && L === L.toUpperCase() && t.length < 80 && !/[.;]$/.test(t); };
  const kindOf = (l) => (l.h > bodyH * 1.18 && l.text.length < 220 ? 'h' : l.h < bodyH * 0.86 ? 'small' : caps(l.text) && l.h >= bodyH * 0.9 ? 'h' : 'p');
  for (let i = 0; i < ordered.length; i++) {
    const l = ordered[i], prev = ordered[i - 1];
    if (l.img != null) { blocks.push({ kind: 'img', img: l.img, text: l.text }); cur = null; continue; }
    if (prev?.img != null) cur = null;
    const kind = kindOf(l);
    let split = !cur || kind !== cur.kind;
    if (!split && prev) {
      const g = prev.y - l.y;
      const jumped = g < 0 || g > lineGap * 1.55; // 换栏（往上跳）或者空了一行
      const indent = l.x0 - colX0 > bodyH * 0.9 && Math.abs(l.x0 - prev.x0) > bodyH * 0.9;
      const shortPrev = END.test(prev.text) && (prev.x1 - prev.x0) < (Math.max(...ordered.map((x) => x.x1 - x.x0)) * 0.72);
      if (g < 0) split = END.test(prev.text) && /^[A-Z“"(\d一-鿿]/.test(l.text) ? true : false; // 换栏但句子没完：接着
      // 标题：相邻的标题行（字号差不多、挨得近）合成一个标题
      else if (kind === 'h') split = g > lineGap * 2.2 || Math.abs(l.h - prev.h) > bodyH * 0.25;
      else split = jumped || (indent && END.test(prev.text)) || shortPrev;
    }
    if (split) { cur = { kind, text: l.text, page: 0 }; blocks.push(cur); continue; }
    // 接到上一行
    const t = cur.text;
    if (/[A-Za-z]-$/.test(t) && /^[a-z]/.test(l.text)) cur.text = t.slice(0, -1) + l.text;
    else if (CJK.test(t.slice(-1)) && CJK.test(l.text[0])) cur.text = t + l.text;
    else cur.text = `${t} ${l.text}`;
  }
  // 图表页：散落着很多很短的数字（坐标轴刻度、图例）——整页显示原页
  if (blocks.filter((b) => b.kind !== 'img' && b.text.length <= 8 && /\d/.test(b.text)).length >= 5) tablePage = true;
  // 标题太长多半是误判（大号字的引文）：当正文
  for (const b of blocks) if (b.kind === 'h' && b.text.length > 160) b.kind = 'p';
  // 小型大写抽出来的怪大小写（“SoCIAL CAPITAL”“rESuLTS”）：改成首字母大写
  const SMALL = new Set(['a', 'an', 'and', 'or', 'of', 'in', 'on', 'the', 'to', 'for', 'by', 'at', 'as', 'vs', 'de', 'la', 'le', 'et', 'des', 'du']);
  for (const b of blocks) {
    if (b.kind !== 'h') continue;
    const L = b.text.replace(/[^A-Za-z]/g, '');
    const up = (L.match(/[A-Z]/g) || []).length;
    if (L.length >= 5 && up / L.length > 0.55 && up < L.length) {
      b.text = b.text.toLowerCase().replace(/[a-zà-ÿ][a-zà-ÿ'’-]*/g, (w, i) => (i > 0 && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1)));
    }
  }
  // lines：按阅读顺序排好的行和相对字号（给 AI 智能重排用）
  return { blocks: blocks.filter((b) => b.text.trim()), bodyH, mixed: mixed || tablePage, tablePage, regions, lines: ordered.map((l) => ({ t: l.text, s: Math.round((l.h / bodyH) * 100) / 100 })) };
}
