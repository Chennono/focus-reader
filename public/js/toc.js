// 智能目录：PDF 没有自带书签时，从正文里找出各级标题。
// 线索：编号（1 / 1.2 / 1.2.3、I. II.、A. B.、第一章、一、（一））、常见章节名（Abstract、Introduction、Méthodologie、参考文献…）、
// 比正文大的字号、整行加粗 / 斜体 / 小型大写的独立短行；跨行的标题会拼起来。
// 排除：页眉页脚、脚注（字号比正文小）、图表标题、文中自带的目录页（带点线和页码的行）。
// 还可以把候选标题交给 AI 整理（去掉误判、定层级），结果存在这篇文献的阅读状态里。
import { S } from './settings.js';

import { t as __ } from '/js/i18n.js';
const KNOWN = new Set([
  'abstract', 'summary', 'introduction', 'background', 'literature review', 'review of the literature', 'related work', 'theory', 'theoretical framework',
  'theoretical background', 'hypotheses', 'data', 'data and methods', 'data and method', 'methods', 'method', 'methodology', 'research design', 'materials and methods',
  'results', 'findings', 'analysis', 'empirical results', 'discussion', 'conclusion', 'conclusions', 'concluding remarks', 'discussion and conclusion',
  'limitations', 'references', 'bibliography', 'works cited', 'appendix', 'appendices', 'acknowledgments', 'acknowledgements', 'notes', 'endnotes', 'supplementary material',
  'résumé', 'introduction générale', 'cadre théorique', 'méthodologie', 'méthode', 'données', 'résultats', 'conclusion générale', 'bibliographie', 'annexe', 'annexes', 'remerciements', 'références',
  'zusammenfassung', 'einleitung', 'methode', 'ergebnisse', 'diskussion', 'fazit', 'literatur', 'literaturverzeichnis', 'anhang',
  '摘要', '引言', '绪论', '前言', '文献综述', '研究方法', '研究设计', '数据', '结果', '讨论', '结论', '结语', '参考文献', '附录', '致谢', '注释',
]);
const CAPTION = /^(table|tab\.|figure|fig\.|tableau|graphique|graph|chart|abbildung|tabelle|图|表|圖)\s*[\dIVX一二三四五六七八九十]/i;
const LEADERS = /([.…·_]\s?){4,}\s*\d{1,4}\s*$/;
const NUM = /^((?:\d{1,2})(?:\s?\.\s?\d{1,2}){0,3})\.?\s+(\S.*)$/;
const ROMAN = /^([IVX]{1,5})\.\s+(\S.*)$/;
const LETTER = /^([A-H])\.\s+(\S.*)$/;
const CJK_CHAPTER = /^第[一二三四五六七八九十百零\d]+\s*([章部篇])/;
const CJK_SECTION = /^第[一二三四五六七八九十百零\d]+\s*节/;
const CJK_ONE = /^[一二三四五六七八九十]+[、．.]/;
const CJK_PAREN = /^[（(][一二三四五六七八九十]+[）)]/;
const STYLED = /bold|black|heavy|semibold|demi|italic|oblique|smallcaps|\bsc\b|caps/i;

const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
// 去掉开头的编号（只认“1.2 ”“IV. ”这种带空格的，不会吃掉 Introduction 的 I）
const norm = (t) => t.replace(/^(?:\d+(?:\s?\.\s?\d+)*|[IVX]+(?:\.[A-H])?)\.?\s+/, '').toLowerCase().replace(/[:：.。]\s*$/, '').replace(/\s+/g, ' ').trim();
const REFS = new Set(['references', 'bibliography', 'works cited', 'bibliographie', 'références', 'literatur', 'literaturverzeichnis', __('参考文献')]);
const LABEL = /^(keywords?|key words|jel( classification)?( codes?)?|mots[- ]cl[ée]s?|schl[üu]sselw[öo]rter|关键词|關鍵詞)\s*[:：]?/i;
const MATHY = /[=∑∫≤≥±√∏∂]|=\s*$/;
const isCaps = (t) => { const L = t.replace(/[^A-Za-zÀ-ÿ]/g, ''); return L.length >= 4 && L.replace(/[^A-ZÀ-Þ]/g, '').length / L.length > 0.75; };
const ROMAN_SUB = /^([IVX]{1,5})\.([A-H])\.?\s+(\S.*)$/;
const startsCap = (t) => /^[\p{Lu}\p{Lo}«“"'(（\d]/u.test(t);
// 小型大写字母提出来常是“SoCIAL CAPITAL”这种大小写混排，统一成大写
const fixCaps = (t) => {
  const letters = t.replace(/[^A-Za-z]/g, '');
  const upper = letters.replace(/[^A-Z]/g, '').length;
  return letters.length > 6 && upper / letters.length > 0.6 ? t.toUpperCase() : t;
};

async function fontNames(page) {
  try { await page.getOperatorList(); } catch {}
  return (fn) => { try { return page.commonObjs.get(fn)?.name || ''; } catch { return ''; } };
}

export async function extractToc(viewer, { onProgress, isCancelled = () => false } = {}) {
  const pages = viewer.pages;
  const all = [];
  for (let i = 0; i < pages.length; i++) {
    if (isCancelled()) return null;
    const lines = await viewer.getLines(i);
    for (const l of lines) if (!l.pseudo && l.text) all.push({ page: i, l });
    if (i % 5 === 4) { onProgress?.(i + 1, pages.length); await new Promise((r) => setTimeout(r, 0)); }
  }
  if (!all.length) return { entries: [], reason: 'notext' };

  // 正文字号 / 正文字体（按字数加权）
  const body = median(all.flatMap(({ l }) => Array(Math.min(20, Math.ceil(l.text.length / 10))).fill(l.h)));
  const fnChars = new Map();
  for (const { l } of all) if (Math.abs(l.h - body) < body * 0.08) fnChars.set(l.fn, (fnChars.get(l.fn) || 0) + l.text.length);
  const bodyFn = [...fnChars].sort((a, b) => b[1] - a[1])[0]?.[0];
  // 文中自带的目录页（带点线页码的行很多）：整页跳过
  const tocPages = new Set();
  const leaderCount = new Map();
  for (const { page, l } of all) if (LEADERS.test(l.text)) leaderCount.set(page, (leaderCount.get(page) || 0) + 1);
  for (const [p, n] of leaderCount) if (n >= 4) tocPages.add(p);
  // 页眉页脚：同一行字（数字不算）在 3 页以上重复出现，比如期刊名、论文短标题
  const repeatKey = (t) => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  const repeatPages = new Map();
  for (const { page, l } of all) {
    if (l.text.length > 100) continue;
    const key = repeatKey(l.text);
    if (!repeatPages.has(key)) repeatPages.set(key, new Set());
    repeatPages.get(key).add(page);
  }
  const isRunning = (t) => (repeatPages.get(repeatKey(t))?.size || 0) >= 3;
  // 每页每栏正文的左边界：标题要么顶格，要么居中；表格里的格子不算
  const colEdge = new Map();
  for (const { page, l } of all) {
    if (Math.abs(l.h - body) > body * 0.1 || l.text.length < 30) continue;
    const key = `${page}:${l.col}`;
    const e = colEdge.get(key) || { left: Infinity, right: 0 };
    e.left = Math.min(e.left, l.x0); e.right = Math.max(e.right, l.x1);
    colEdge.set(key, e);
  }
  const placedLikeHeading = (page, l) => {
    const e = colEdge.get(`${page}:${l.col}`);
    if (!e || !Number.isFinite(e.left)) return true;
    const indentOk = l.x0 - e.left <= Math.max(l.h * 2.5, 24);
    const centered = Math.abs((l.x0 + l.x1) / 2 - (e.left + e.right) / 2) < l.h * 2;
    return indentOk || centered;
  };
  const words = (t) => t.split(/\s+/).filter(Boolean).length;
  const maxFirst = Math.max(0, ...all.filter((x) => x.page === 0).map((x) => x.l.h));
  const fontCache = new Map();
  const fontOf = async (page) => { if (!fontCache.has(page)) fontCache.set(page, await fontNames(pages[page].page)); return fontCache.get(page); };

  const cands = [];
  const loose = []; // 给 AI 挑的更宽的候选（不做位置、后文等过滤）
  let inRefs = false;
  for (let k = 0; k < all.length; k++) {
    const { page, l } = all[k];
    if (isCancelled()) return null;
    const t = l.text.trim();
    const ratio = l.h / body;
    if (l.margin || tocPages.has(page) || t.length < 2 || t.length > 140) continue;
    // 比正文小的一般是脚注；但小型大写的标题（全大写）字号也偏小，放过
    if ((ratio < 0.93 && !(isCaps(t) && ratio >= 0.65)) || CAPTION.test(t) || LEADERS.test(t) || LABEL.test(t)) continue;
    if (!/[\p{L}]{2,}|[㐀-鿿]/u.test(t)) continue;
    if (isRunning(t) && !KNOWN.has(norm(t))) continue;
    const standalone = l.paraEnd || l.short;
    const endsLikeSentence = /[,;，；]$/.test(t) || (/[.。]$/.test(t) && t.split(/\s+/).length > 8);
    let kind = null, level = 0, num = '', title = t;
    let m;
    if ((m = ROMAN_SUB.exec(t)) && standalone && t.length <= 110 && words(t) <= 16 && !endsLikeSentence) { kind = 'roman'; level = 2; num = `${m[1]}.${m[2]}`; title = m[3]; }
    else if ((m = NUM.exec(t)) && startsCap(m[2]) && standalone && !endsLikeSentence && t.length <= 110 && words(t) <= 16 && !/\d%|%/.test(m[2])) {
      num = m[1].replace(/\s/g, '');
      kind = 'num'; level = num.split('.').filter(Boolean).length; title = m[2];
    } else if ((m = ROMAN.exec(t)) && standalone && t.length <= 110 && !endsLikeSentence) { kind = 'roman'; level = 1; num = m[1]; title = m[2]; }
    else if ((m = LETTER.exec(t)) && standalone && startsCap(m[2]) && t.length <= 90 && !endsLikeSentence) { kind = 'letter'; level = 2; num = m[1]; title = m[2]; }
    else if (CJK_CHAPTER.test(t) && t.length <= 60) { kind = 'cjk'; level = 1; }
    else if (CJK_SECTION.test(t) && t.length <= 60) { kind = 'cjk'; level = 2; }
    else if (CJK_ONE.test(t) && standalone && t.length <= 50) { kind = 'cjk'; level = 1; }
    else if (CJK_PAREN.test(t) && standalone && t.length <= 50) { kind = 'cjk'; level = 2; }
    else if (KNOWN.has(norm(t)) && standalone) { kind = 'known'; level = 1; }
    else if (ratio >= 1.12 && standalone && !endsLikeSentence && t.length <= 120) {
      if (page === 0 && ratio >= (maxFirst / body) * 0.95) continue; // 第一页最大号的字是论文标题
      kind = 'big';
    } else if (standalone && l.fn && l.fn !== bodyFn && t.length <= 90 && t.split(/\s+/).length <= 14 && !/[.。,，;；]$/.test(t) && startsCap(t) && !MATHY.test(t) && !/^[A-Z0-9+\-&/]{2,8}$/.test(t)) {
      const name = (await fontOf(page))(l.fn);
      if (STYLED.test(name)) kind = 'styled';
    }
    if (kind || (standalone && words(t) <= 16 && !endsLikeSentence && (ratio >= 1.05 || (l.fn && l.fn !== bodyFn)))) {
      if (loose.length < 300) loose.push({ title: fixCaps(title), text: t, level: level || 1, num, page, top: l.top, ratio: Math.round(ratio * 100) / 100, kind: kind || 'maybe' });
    }
    if (!kind) continue;
    // 没有编号的大字 / 样式行容易是表格里的格子：要顶格或居中，而且下面接着正文段落（大字标题下面也可以是小标题）
    if (kind === 'big' || kind === 'styled') {
      if (!placedLikeHeading(page, l)) continue;
      const nx = all[k + 1];
      const bodyNext = nx && nx.page === page && nx.l.text.length >= 35 && Math.abs(nx.l.h - body) < body * 0.12;
      const headingNext = nx && nx.page === page && (nx.l.h > body * 1.05 || NUM.test(nx.l.text) || KNOWN.has(norm(nx.l.text)));
      const continues = nx && nx.page === page && !l.paraEnd && Math.abs(nx.l.h - l.h) < 0.5; // 跨行标题的第一行
      if (!(bodyNext || continues || (kind === 'big' && headingNext))) continue;
    }
    // 第一页的大字、样式行多是标题、作者、机构；参考文献之后的样式行是文献条目、封底
    if ((page === 0 || inRefs) && (kind === 'big' || kind === 'styled')) continue;
    if (kind === 'known' && REFS.has(norm(t))) inRefs = true;
    cands.push({ kind, level, num, title, text: t, page, top: l.top, h: l.h, ratio, col: l.col, paraEnd: l.paraEnd, k });
  }

  // 跨行的标题拼起来：同页、同栏、字号相同、上一行没结束
  const merged = [];
  for (const c of cands) {
    const prev = merged[merged.length - 1];
    if (prev && !prev.paraEnd && prev.page === c.page && prev.col === c.col && c.k === prev.k + 1 && Math.abs(c.h - prev.h) < 0.5 && !c.num &&
        (c.kind === prev.kind || ['big', 'styled'].includes(prev.kind) || ['big', 'styled'].includes(c.kind))) {
      if (prev.kind !== c.kind && c.kind !== 'known' && !['big', 'styled'].includes(prev.kind)) { merged.push({ ...c }); continue; }
      prev.title = `${prev.title} ${c.title}`.replace(/\s+/g, ' ');
      prev.text = `${prev.text} ${c.text}`;
      prev.paraEnd = c.paraEnd;
      prev.k = c.k;
      continue;
    }
    // 上一个是没收尾的大字 / 样式行，这一行虽然没单独识别出来，也接上（比如三行的大写标题）
    merged.push({ ...c });
  }

  // 顶层编号要大致递增，过滤掉正文里的编号列表
  let last = 0;
  const out = [];
  for (const c of merged) {
    if (c.kind === 'num' && c.level === 1) {
      const n = Number(c.num.replace(/\.$/, ''));
      if (!(n === last + 1 || n === last || n === 1 || (n > last && n <= last + 2))) continue;
      last = n;
    }
    out.push(c);
  }

  // 不带编号的大字 / 样式标题：按字号分层
  const hasLevel1 = out.some((c) => c.level === 1);
  const bigSizes = [...new Set(out.filter((c) => c.kind === 'big').map((c) => Math.round(c.ratio * 20) / 20))].sort((a, b) => b - a);
  const numTop = median(out.filter((c) => c.level === 1 && c.kind !== 'big').map((c) => c.ratio)) || 0;
  for (const c of out) {
    if (c.kind === 'big') {
      const tier = bigSizes.indexOf(Math.round(c.ratio * 20) / 20);
      c.level = numTop && c.ratio < numTop - 0.05 ? 2 : Math.min(3, tier + 1);
    } else if (c.kind === 'styled') c.level = hasLevel1 || bigSizes.length ? 2 : 1;
    c.title = fixCaps(c.title).replace(/\s+/g, ' ').trim();
    // 小型大写提出来是全小写的（如“references”）：首字母大写
    if (/^[a-zà-ÿ]/.test(c.title) && c.title === c.title.toLowerCase()) c.title = c.title[0].toUpperCase() + c.title.slice(1);
  }
  // 层级不跳级（1 后面直接 3 就当 2）
  let prevLevel = 0;
  for (const c of out) { c.level = Math.max(1, Math.min(c.level, prevLevel + 1)); prevLevel = c.level; }
  // 同一页相邻的重复标题去掉
  const entries = out.filter((c, i) => !(i && out[i - 1].page === c.page && norm(out[i - 1].title) === norm(c.title)))
    .map(({ title, level, num, page, top, text, ratio, kind }) => ({ title, level, num, page, top, text, ratio: Math.round(ratio * 100) / 100, kind }));
  return { entries, loose, body, pages: pages.length };
}

// 让 AI 整理：从候选里挑出真正的标题并定层级
export async function aiTidyToc(entries, docTitle, { streamAI, signal } = {}) {
  const list = entries.map((e, i) => __`${i}\t第${e.page + 1}页\t字号${e.ratio}\t${e.text}`).join('\n');
  const prompt = `下面是从论文《${docTitle}》里自动找出的“可能是标题”的行（序号、页码、相对正文的字号、原文）。请判断哪些是真正的章节标题，并给出层级（1 = 一级标题，2 = 二级，3 = 三级），去掉误判（作者、机构、图表、正文句子、页眉等）。标题文字可以顺手修正大小写和断行，但不要翻译、不要编造新标题。

只输出 JSON 数组，不要其他文字，格式：[{"i": 序号, "level": 层级, "title": "标题"}]

${list}`;
  let text = '';
  await streamAI({
    model: S.translateModel, effort: 'low', maxTokens: 6000, signal,
    system: '你是学术文献排版专家，擅长识别论文的章节结构。只输出要求的 JSON。',
    messages: [{ role: 'user', content: prompt }],
    onEvent: (ev) => { if (ev.type === 'text') text += ev.text; else if (ev.type === 'error') throw new Error(ev.text); },
  });
  const json = text.slice(text.indexOf('['), text.lastIndexOf(']') + 1);
  const picked = JSON.parse(json);
  return picked
    .filter((p) => entries[p.i])
    .map((p) => ({ ...entries[p.i], level: Math.max(1, Math.min(4, Number(p.level) || 1)), title: String(p.title || entries[p.i].title).trim() }));
}
