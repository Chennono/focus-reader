// 这篇文献引用了哪些文献：从 PDF 末尾的参考文献列表里拆出每一条，并找出正文里引用它的位置。
// 拆分线索：悬挂缩进（第一行顶格、后面几行缩进）、首行缩进、编号（[1] / 1.）、“姓, 名”开头、重复作者的破折号（———.）。
// 页眉页脚（每页重复的行、页码）会跳过；遇到附录、作者简介等下一节就停。
const HEAD = /^(references?( cited)?|bibliography|works cited|literature cited|cited literature|reference list|références( bibliographiques)?|bibliographie|liste des références|literatur(verzeichnis)?|quellen(verzeichnis)?|参考文献|引用文献|参考资料)$/i;
const STOP = /^(appendix|appendices|annexes?|anhang|附录|附錄|endnotes|supplementary|supplemental|online appendix|online supplement|author biograph(y|ies)|about the authors?|biographical (note|sketch)|biographies|notes on contributors|tables?|figures?|acknowledg(e)?ments?|remerciements|致谢)\b/i;
const NUMBERED = /^\s*(\[(\d{1,3})\]|(\d{1,3})\.(?=\s+\D)|\((\d{1,3})\))\s*/;
const AUTHOR_START = /^(?:(?:\p{Lu}[\p{Ll}'’-]+\s?\((?:\p{Lu}))|(?:\p{Lu}[\p{Ll}\p{Lu}'’-]*(?:\s(?:van|von|de|der|den|da|du|le|la|di|del)\s?)?\p{Lu}?[\p{Ll}'’-]*,)|(?:\p{Lu}{2,}[\p{Lu}'’ -]*[,\s])|(?:[—–_-]{2,})|(?:\p{Lu}\.\s?(?:\p{Lu}\.\s?)*\p{Lu}[\p{Ll}'’-]+)|[一-鿿]{2,4}[，,.\s])/u;
const YEAR = /(?:\(|\b)((?:1[5-9]|20)\d{2})[a-z]?(?:\)|\b)|\b(n\.\s?d\.|s\.\s?d\.|forthcoming|in press)\b/i;
// 一条参考文献的结尾：句号 / 括号 / 页码，或者期刊排版常见的“DOI”“Google Scholar”链接字样、网址
const ENTRY_END = /[.)\]]\s*$|\d\s*$|\b(?:doi|url|link|google scholar|crossref|pubmed|web of science)\s*$|(?:https?:\/\/|www\.|10\.\d{4,9}\/)\S+$/i;
// 一条的开头：常见作者写法；或复姓（Coda Moscarola, F.）；或机构 / 作者后面紧跟括号里的年份（France Travail (2025)）
const MULTI_SURNAME = /^\p{Lu}[\p{L}'’-]+(?:[ -](?:van|von|de|der|den|da|du|le|la|di|del|\p{Lu}[\p{L}'’-]+)){1,3},\s(?:\p{Lu}\.|\p{Lu}\p{Ll}+)/u;
const NAME_YEAR = /^\p{Lu}[^()\d]{1,80}?\(((?:1[5-9]|20)\d{2})[a-z]?(?:,[^)]{0,20})?\)/u;
const startLike = (t) => AUTHOR_START.test(t) || MULTI_SURNAME.test(t) || NAME_YEAR.test(t);
const DOI_RE = /\b10\.\d{4,9}\/[^\s"<>]+/i;

const fold = (t) => t.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
const HEAD_WORDS = ['references', 'references cited', 'bibliography', 'works cited', 'literature cited', 'references bibliographiques', 'bibliographie', 'literaturverzeichnis'];
function lev(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
  }
  return d[b.length];
}
// 标题：精确匹配，或者 OCR 认错一两个字母（“RCFARENCES BIBLIOGRAPHIQUES”）
const isRefHead = (t) => HEAD.test(t) || (t.length >= 9 && HEAD_WORDS.some((w) => Math.abs(w.length - t.length) <= 2 && lev(fold(t), w) <= (w.length > 14 ? 3 : 2)));
const normHead = (t) => t.replace(/^(?:\d+(?:\.\d+)*|[IVX]+)\.?\s+/, '').replace(/[:：.]\s*$/, '').replace(/\s+/g, ' ').trim();
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// 每页重复出现的行（页眉页脚），数字换成 # 再比较
const shape = (t) => t.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();

// 双栏的页：文字行是按高度左右交错排的（左栏第 1 行、右栏第 1 行……），参考文献会被拼乱。
// 认出双栏后改成先左栏从上到下、再右栏；横跨两栏的行（标题、页眉）在栏上方的放最前，下方的放最后。
function byColumn(rows, W) {
  const right = rows.filter(([l]) => l.x0 > W * 0.45);
  const leftOnly = rows.filter(([l]) => l.x0 <= W * 0.45 && (l.x1 ?? W) < W * 0.55);
  if (right.length < 5 || leftOnly.length < 5) return rows;
  const cols = [...right, ...leftOnly];
  const top = Math.min(...cols.map(([l]) => l.top)), bottom = Math.max(...cols.map(([l]) => l.top));
  // 栏的高度范围里还有不少横跨整页的行：其实是单栏（右边那些只是表格、页码之类），不动
  const spanning = rows.filter(([l]) => l.x0 <= W * 0.45 && (l.x1 ?? W) >= W * 0.55 && l.top >= top && l.top <= bottom).length;
  if (spanning > Math.max(2, cols.length * 0.1)) return rows;
  const group = ([l]) => {
    if (l.x0 > W * 0.45) return /^\d{1,4}$/.test(l.text.trim()) && l.top > bottom ? 3 : 2;
    if ((l.x1 ?? W) < W * 0.55) return 1;
    return l.top < top ? 0 : l.top > bottom ? 3 : 1;
  };
  return rows.map((r, n) => [r, group(r), n]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([r]) => r);
}

// 脚注里的出处：页面下半部分、字比正文小、以编号开头（6. / 6 ）的注释；
// 只留像文献的（开头是作者名、后面有年份），“En 2021, les femmes…”这种说明性的注释不要
const NOTE_START = /^(\d{1,3})[.)]?\s+(?=\p{L}|[«“"])/u;
const NOTE_AUTHOR = /^(?:\p{Lu}[\p{L}'’.-]*\s+){0,3}\p{L}[\p{L}'’-]+(?:\s+(?:et|and|&|und|y|e)\s+[^,\d]{2,60})?(?:\s*\((?:dir|éd|eds?|coord|Hrsg)\.?\))?(?:\s+et al\.?)?,\s/u;
function footnoteRefs(all, pages) {
  const hBody = median(all.map((x) => x.l.h));
  const notes = [];
  let cur = null;
  for (const x of all) {
    const H = pages[x.page].vp1.height;
    if (!(x.l.h < hBody * 0.93) || x.l.top < H * 0.35) { cur = null; continue; }
    const m = NOTE_START.exec(x.text);
    if (m) { cur = { page: x.page, idx: x.idx, text: x.text.slice(m[0].length) }; notes.push(cur); }
    else if (cur && cur.page === x.page && !/^\d{1,4}$/.test(x.text)) cur.text = joinText(cur.text, x.text);
  }
  const out = [];
  const seen = new Set();
  for (const nt of notes) {
    const text = nt.text.replace(/^(?:voir(?: aussi| notamment)?|see(?: also)?|cf\.?|vgl\.?)\s+/i, '');
    if (text.length < 25 || !YEAR.test(text) || !NOTE_AUTHOR.test(text) || /^(?:ibid|op\. cit|id\.)/i.test(text)) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const f = parseEntry(text);
    // 丛书名（coll. « Culture chiffres »）不是题目；法文书名号里可以再套引号（« Des “employeurs multiples” au… »）
    const bare = text.replace(/\b(?:coll\.|collection|série|series)\s*[«“"][^»”"]*[»”"]/gi, '');
    const guil = /«\s*([^»]{6,}?)\s*»/.exec(bare);
    const quoted = guil || /[“"]\s*([^”"]{6,}?)\s*[”"]/.exec(bare);
    const parts = bare.split(/,\s+/);
    f.authors = quoted ? bare.slice(0, quoted.index).replace(/[\s,.]+$/, '') : parts[0];
    // “作者, 题目, 出版地, 出版方, 年份.”：没有引号时逗号后一段是题目
    f.title = (quoted ? quoted[1] : parts[1] || '').replace(/[,.]$/, '');
    // 脚注里多是“名 姓”：取第一位作者的最后一个词
    const first = f.authors.split(/\s+(?:et|and|&|und|y|e)\s+|,\s*/)[0].replace(/\s*\(.*$/, '').trim();
    f.firstAuthor = first.split(/\s+/).pop() || f.firstAuthor;
    out.push({ n: out.length + 1, page: nt.page, idx: nt.idx, text, ...f });
  }
  return out;
}

export async function findReferences(viewer, { isCancelled = () => false } = {}) {
  const pages = viewer.pages;
  const all = [];
  for (let i = 0; i < pages.length; i++) {
    if (isCancelled()) return null;
    const lines = await viewer.getLines(i);
    const real = byColumn(lines.map((l, k) => [l, k]).filter(([l]) => !l.pseudo && l.text?.trim()), pages[i].vp1.width);
    real.forEach(([l, k], r) => all.push({ page: i, idx: k, l, text: l.text.trim(), edgeRank: r < 2 || r >= real.length - 2 }));
    if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
  }
  if (!all.length) return { entries: [], reason: 'notext' };

  const shapeCount = new Map();
  const shapePages = new Map();
  for (const x of all) {
    const s = shape(x.text);
    if (s.length > 80) continue;
    if (!shapePages.has(s)) shapePages.set(s, new Set());
    shapePages.get(s).add(x.page);
  }
  for (const [s, set] of shapePages) shapeCount.set(s, set.size);
  const isMargin = (x) => {
    const H = pages[x.page].vp1.height;
    const edge = x.l.top < H * 0.075 || x.l.bottom > H * 0.94;
    if (/^\d{1,4}$/.test(x.text)) return true;
    // 每页重复、又在页面最上 / 最下两行的才算页眉页脚（参考文献里“Journal of Sociology 97(2):279–309.”这种行也会重复）
    if ((shapeCount.get(shape(x.text)) || 0) >= 3 && /\p{L}{3}/u.test(x.text) && (x.edgeRank || x.l.top < H * 0.1 || x.l.bottom > H * 0.92)) return true;
    return edge && x.text.length < 40 && !NUMBERED.test(x.text);
  };

  // 从后往前找“参考文献”标题：短行、后面几行像参考文献
  let start = -1;
  for (let i = all.length - 1; i >= 0; i--) {
    const t = normHead(all[i].text);
    if (t.length > 40 || !isRefHead(t)) continue;
    const next = all.slice(i + 1, i + 8).filter((x) => !isMargin(x));
    const refLike = next.filter((x) => YEAR.test(x.text) || NUMBERED.test(x.text) || AUTHOR_START.test(x.text)).length;
    if (next.length && refLike >= Math.min(2, next.length)) { start = i; break; }
  }
  if (start < 0) {
    // 没有参考文献列表：很多报告、法文 / 人文类文章把出处写在脚注里，从脚注里找
    const notes = footnoteRefs(all, pages);
    return notes.length ? { entries: notes, heading: null, numbered: false, footnotes: true } : { entries: [], reason: 'nohead' };
  }
  const heading = all[start];

  // 收集参考文献的行：跳过页眉页脚，遇到下一节标题就停
  const body = [];
  const hRef = median(all.slice(start + 1, start + 60).map((x) => x.l.h));
  for (let i = start + 1; i < all.length; i++) {
    const x = all[i];
    if (isMargin(x)) continue;
    const t = normHead(x.text);
    const big = x.l.h > hRef * 1.25;
    if (body.length > 3 && t.length < 50 && (STOP.test(t) || (big && !YEAR.test(t)))) break;
    if (body.length > 3 && /^notes?$/i.test(t)) break;
    body.push(x);
  }
  if (!body.length) return { entries: [], heading, reason: 'empty' };

  // 分栏：每页按左右两栏分别算左边界
  const colOf = (x) => (x.l.x0 > pages[x.page].vp1.width * 0.45 ? 1 : 0);
  const left = new Map();
  for (const x of body) {
    const k = `${x.page}:${colOf(x)}`;
    if (!left.has(k)) left.set(k, []);
    left.get(k).push(x.l.x0);
  }
  for (const [k, xs] of left) { xs.sort((a, b) => a - b); left.set(k, xs[Math.floor(xs.length * 0.1)]); }
  for (const x of body) {
    const L = left.get(`${x.page}:${colOf(x)}`);
    x.indented = x.l.x0 > L + Math.max(3, x.l.h * 0.6);
  }

  // 拆条：编号 → 悬挂缩进 / 首行缩进 → 文字线索
  const numbered = body.filter((x) => NUMBERED.test(x.text)).length;
  const indentedShare = body.filter((x) => x.indented).length / body.length;
  let starts;
  if (numbered >= 3 && numbered >= body.length * 0.15) {
    let expect = null;
    starts = body.map((x) => {
      const m = NUMBERED.exec(x.text);
      if (!m) return false;
      const n = Number(m[2] || m[3] || m[4]);
      if (expect == null || n === expect || (n > expect && n < expect + 3)) { expect = n + 1; return true; }
      return false;
    });
  } else if (indentedShare > 0.12 && indentedShare < 0.9) {
    const flushAuthor = body.filter((x) => !x.indented && startLike(x.text)).length / Math.max(1, body.filter((x) => !x.indented).length);
    const indentAuthor = body.filter((x) => x.indented && startLike(x.text)).length / Math.max(1, body.filter((x) => x.indented).length);
    const hanging = flushAuthor >= indentAuthor;
    starts = body.map((x) => (hanging ? !x.indented : x.indented));
  } else {
    // 没有缩进、没有编号：上一行像一条的结尾（句号、页码、末尾的 DOI / 链接字样），这一行像一条的开头（作者、机构 + 年份）
    starts = body.map((x, i) => i === 0 || (startLike(x.text) && ENTRY_END.test(body[i - 1].text)));
  }
  starts[0] = true;

  const entries = [];
  body.forEach((x, i) => {
    if (starts[i] || !entries.length) entries.push({ page: x.page, idx: x.idx, lines: [x], text: x.text });
    else {
      const e = entries[entries.length - 1];
      e.lines.push(x);
      e.text = joinText(e.text, x.text);
    }
  });

  // 太短或不像参考文献的（图表残片、孤立的字）去掉；重复作者的破折号换成上一条的作者
  const out = [];
  let prevAuthors = '';
  for (const e of entries) {
    const f = parseEntry(e.text);
    if (e.text.length < 18 || (!f.year && !f.doi && !/\d/.test(e.text))) continue;
    if (f.dash && prevAuthors) { f.authors = prevAuthors; f.firstAuthor = firstSurname(prevAuthors); }
    else if (f.authors) prevAuthors = f.authors;
    out.push({ n: out.length + 1, page: e.page, idx: e.idx, text: e.text, ...f });
  }
  return { entries: out, heading: { page: heading.page, idx: heading.idx }, numbered: numbered >= 3 };
}

export function joinText(a, b) {
  if (/[a-zà-ÿ]-$/.test(a) && /^[a-zà-ÿ]/.test(b) && !/(https?:|doi|10\.\d{4})\S*$/i.test(a)) return a.slice(0, -1) + b;
  if (/\p{L}-$/u.test(a) && /^\p{Lu}/u.test(b)) return a + b; // Role-Based、Box-Office 断在连字符处
  if (/(https?:\/\/|doi\.org\/|10\.\d{4,9}\/)\S*[/._-]$/i.test(a) && /^[\w./%-]/.test(b)) return a + b;
  return `${a} ${b}`;
}

function firstSurname(authors) {
  const m = /^((?:(?:de|van|von|da|di|du|le|la|del|der|den|ten|ter)\s)?[\p{Lu}][\p{L}'’-]+(?:\s(?:van|von|de|der|den|da|du|le|la|di|del)\s[\p{Lu}][\p{L}'’-]+)?)/u.exec(authors.trim());
  if (m) return m[1];
  const cjk = /^[一-鿿]{2,4}/.exec(authors.trim());
  if (cjk) return cjk[0];
  // “M. S. Granovetter” 这种名在前的写法
  const m2 = /^(?:\p{Lu}\.\s?)+([\p{Lu}][\p{L}'’-]+)/u.exec(authors.trim());
  return m2 ? m2[1] : '';
}

// 一条参考文献的大致字段：编号、作者、年份、题目、DOI（用来查找、去 Zotero 里比对、在正文里找引用位置）
export function parseEntry(raw) {
  let text = raw.trim();
  const out = { num: null, authors: '', firstAuthor: '', year: '', title: '', doi: null, dash: false };
  text = text.replace(/^[a-z]\d{1,2}\s+(?=\p{Lu})/u, ''); // 校样页边的批注编号（q7）
  const nm = NUMBERED.exec(text);
  if (nm) { out.num = Number(nm[2] || nm[3] || nm[4]); text = text.slice(nm[0].length); }
  if (/^([—–_-]{2,}|[—–-]\s?(?=\(?(1[5-9]|20)\d{2}))/.test(text)) { out.dash = true; text = text.replace(/^([—–_-]{2,}\.?|[—–-])\s*/, ''); }
  const d = DOI_RE.exec(text);
  if (d) out.doi = d[0].replace(/[.,;)\]]+$/, '').toLowerCase();
  let y = YEAR.exec(text.slice(0, 260));
  const q0 = /[“"«]/.exec(text);
  // 年份放在最后的写法（经济学期刊：…, 98 (2008), 1–20.）：作者在引号前，年份取最后一个
  if (y && q0 && q0.index < y.index && /,\s*$/.test(text.slice(0, q0.index))) y = null;
  if (!y && q0) {
    const ys = [...text.matchAll(/\(((?:1[5-9]|20)\d{2})[a-z]?\)|\b((?:1[5-9]|20)\d{2})[a-z]?(?=\)?[.,;]?\s*[\d–-]*\.?\s*$|\)[.,])/g)];
    const last = ys[ys.length - 1];
    out.year = last ? last[1] || last[2] : '';
    out.authors = text.slice(0, q0.index).replace(/[\s,.]+$/, '');
    out.title = (/[“"«]\s*([^”"»]{6,}?)\s*[”"»]/.exec(text)?.[1] || '').replace(/[,.]$/, '');
  } else if (y) {
    out.year = y[1] || '';
    out.authors = text.slice(0, y.index).replace(/[\s,.(]+$/, '').trim();
    let rest = text.slice(y.index + y[0].length).replace(/^[\s).,:;]+/, '');
    const q = /[“"«]\s*([^”"»]{6,}?)\s*[”"»]/.exec(text);
    out.title = q ? q[1].replace(/[,.]$/, '') : (/^(.{6,}?[^A-Z\s])[.?!](?:\s|$)/.exec(rest)?.[1] || rest.slice(0, 160));
  } else {
    const ys = [...text.matchAll(/\b((?:1[5-9]|20)\d{2})[a-z]?\b/g)];
    if (ys.length) out.year = ys[ys.length - 1][1];
    const q = /[“"«]\s*([^”"»]{6,}?)\s*[”"»]/.exec(text);
    if (q) { out.title = q[1].replace(/[,.]$/, ''); out.authors = text.slice(0, q.index).replace(/[\s,.]+$/, ''); }
    else { const parts = text.split(/\.\s+/); out.authors = parts[0] || ''; out.title = parts[1] || ''; }
  }
  if (!out.dash) out.firstAuthor = firstSurname(out.authors);
  return out;
}

// ---------- 正文里的引用位置 ----------

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 对每条参考文献，找正文中引用它的地方（作者-年份：姓 + 附近的年份；编号：[3]、[2, 5]、[4–7]）
export async function findMentions(viewer, entries, refsStart) {
  const pages = [];
  const endPage = refsStart ? refsStart.page : viewer.pages.length - 1;
  for (let i = 0; i <= endPage; i++) {
    const lines = await viewer.getLines(i);
    let text = '';
    const offs = [];
    lines.forEach((l, k) => {
      if (l.pseudo || (refsStart && i === refsStart.page && k >= refsStart.idx)) return;
      offs.push([text.length, k]);
      text = joinText(text, l.text.trim());
    });
    pages.push({ text, offs });
  }
  const lineAt = (pg, pos) => { let k = pg.offs[0]?.[1] ?? 0; for (const [o, idx] of pg.offs) { if (o > pos) break; k = idx; } return k; };
  const result = entries.map(() => []);
  const numbered = entries.some((e) => e.num != null) && entries.filter((e) => e.num != null).length >= entries.length * 0.6;
  if (numbered) {
    const byNum = new Map(entries.map((e, i) => [e.num, i]));
    pages.forEach((pg, p) => {
      for (const m of pg.text.matchAll(/\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\]/g)) {
        const nums = new Set();
        for (const part of m[1].split(/\s*,\s*/)) {
          const r = /^(\d+)\s*[–-]\s*(\d+)$/.exec(part);
          if (r) { for (let n = +r[1]; n <= +r[2] && n - +r[1] < 60; n++) nums.add(n); } else nums.add(+part);
        }
        for (const n of nums) if (byNum.has(n)) result[byNum.get(n)].push({ page: p, idx: lineAt(pg, m.index) });
      }
    });
  } else {
    entries.forEach((e, i) => {
      if (!e.firstAuthor || !e.year || e.firstAuthor.length < 2) return;
      const name = /^\p{Lu}{2,}$/u.test(e.firstAuthor.replace(/[-'’]/g, '')) ? e.firstAuthor[0] + [...e.firstAuthor.slice(1)].map((c) => (/\p{L}/u.test(c) ? `[${c.toLowerCase()}${c}]` : esc(c))).join('') : esc(e.firstAuthor);
      const re = new RegExp(`${name}[^\\n]{0,90}?\\b${esc(e.year)}`, 'gu');
      pages.forEach((pg, p) => {
        const seen = new Set();
        for (const m of pg.text.matchAll(re)) {
          // 姓和年份之间不能夹着另一条引用的句号（比如跨到下一句）
          if (/\.\s+\p{Lu}\p{Ll}+\s\p{Ll}/u.test(m[0])) continue;
          const k = lineAt(pg, m.index);
          if (!seen.has(k)) { seen.add(k); result[i].push({ page: p, idx: k }); }
        }
      });
    });
  }
  return result;
}

// 用来和 Zotero 里的文献比对的标题指纹
export const titleKey = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
