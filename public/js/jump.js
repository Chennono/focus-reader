// 跳到文献里的某个位置并闪一下：参考文献、正文引用位置、生词本都用它
import { h, api, toast } from './util.js';
import { app } from './app.js';
import { openDocById } from './library.js';
import { xAtOffset } from './lines.js';

import { t as __ } from '/js/i18n.js';
export function flashBox(page, box) {
  const p = app.viewer.pages[page];
  if (!p || !box) return;
  const { width: W, height: H } = p.vp1;
  const [x0, y0, x1, y1] = box;
  const el = h('div.ref-flash', { style: { left: `${(Math.max(0, x0 - 3) / W) * 100}%`, top: `${((y0 - 2) / H) * 100}%`, width: `${((x1 - x0 + 6) / W) * 100}%`, height: `${((y1 - y0 + 4) / H) * 100}%` } });
  p.div.append(el);
  setTimeout(() => el.remove(), 2200);
}

export async function jumpToLine(page, idx) {
  const v = app.viewer;
  const lines = await v.getLines(page).catch(() => []);
  const l = lines[idx];
  if (!l) { v.scrollToPage(page); return; }
  v.scrollToBase(page, l.top, { smooth: false });
  flashBox(page, [l.x0, l.top, l.x1, l.bottom]);
}

// 没存位置的旧记录：用收藏时的原句在这一页（和前后各一页）里找到那个词，返回精确位置
const norm = (t) => String(t || '').toLowerCase().replace(/[‐-―]/g, '-').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function locate(page, word, sentence) {
  const v = app.viewer;
  const w = norm(word).trim();
  if (!w) return null;
  const sent = norm(sentence).trim();
  // 原句里这个词前后各取一段，用来认出是哪一处
  let frag = '';
  const wi = sent.indexOf(w);
  if (wi >= 0) frag = sent.slice(Math.max(0, wi - 30), wi + w.length + 30).trim();
  const order = [page, page - 1, page + 1, page - 2, page + 2].filter((i) => i >= 0 && i < v.pages.length);
  // 第一轮：用原句在这几页里找（最准）；第二轮：只按词，在记下的那一页找
  const fragPlain = frag.replace(/-\s+/g, '');
  const useFrag = fragPlain.length > w.length + 6;
  for (const pass of useFrag ? ['frag', 'word'] : ['word']) for (const pg of pass === 'frag' ? order : [page]) {
    const lines = await v.getLines(pg).catch(() => []);
    // 整页文字（行尾断词接回去），记下每个字符属于哪一行、行内第几个字符
    let text = '';
    const map = [];
    lines.forEach((l, k) => {
      if (l.pseudo) return;
      const t = l.text;
      if (text) {
        if (/[a-zà-ÿ]-$/i.test(text) && /^[a-zà-ÿ]/i.test(t)) { text = text.slice(0, -1); map.pop(); }
        else { text += ' '; map.push(null); }
      }
      for (let i = 0; i < t.length; i++) {
        const sp = /\s/.test(t[i]);
        if (sp && text.endsWith(' ')) continue;
        text += sp ? ' ' : t[i];
        map.push([k, i]);
      }
    });
    const low = norm(text);
    let pos = -1;
    if (pass === 'frag') {
      const fi = low.indexOf(fragPlain);
      if (fi >= 0) pos = fi + fragPlain.indexOf(w);
    } else {
      const m = new RegExp(`(^|[^\\p{L}])${escRe(w)}(?=$|[^\\p{L}])`, 'u').exec(low);
      if (m) pos = m.index + m[1].length;
    }
    if (pos < 0) continue;
    const a = map[pos], b = map[pos + w.length - 1];
    if (!a) continue;
    const line = lines[a[0]];
    let x0 = xAtOffset(line, a[1]);
    let x1 = b && b[0] === a[0] ? xAtOffset(line, b[1] + 1) : line.x1;
    if (!(x1 > x0)) { x0 = line.x0; x1 = line.x1; }
    return { page: pg, rect: [x0, line.top, x1, line.bottom] };
  }
  return null;
}

// loc：{ docId, path, zoteroKey, zoteroLib, page（从 0 开始）, rect: [x0, y0, x1, y1], text }
export async function jumpTo(loc) {
  // 旧记录只有文献名：在当前文献和最近阅读里按名字找
  if (!loc.docId && loc.title) {
    if (app.doc?.title === loc.title) loc = { ...loc, docId: app.doc.id };
    else {
      const r = (await api('/api/recent').catch(() => [])).find((x) => x.title === loc.title);
      if (!r) { toast(__`找不到“${loc.title}”，请先打开它`); return false; }
      loc = { ...loc, docId: r.id, path: r.path, zoteroKey: r.zoteroKey, zoteroLib: r.zoteroLib };
    }
  }
  if (loc.docId && app.doc?.id !== loc.docId) {
    const ok = await openDocById(loc.docId, { path: loc.path, zoteroKey: loc.zoteroKey, zoteroLib: loc.zoteroLib });
    if (!ok) return false;
  }
  const page = Math.max(0, Math.min(app.viewer.pages.length - 1, Number(loc.page) || 0));
  if (loc.rect) {
    app.viewer.scrollToBase(page, loc.rect[1], { smooth: false });
    flashBox(page, loc.rect);
    return { docId: app.doc?.id, page, rect: loc.rect, exact: true };
  }
  const hit = await locate(page, loc.text, loc.sentence);
  if (hit) {
    app.viewer.scrollToBase(hit.page, hit.rect[1], { smooth: false });
    flashBox(hit.page, hit.rect);
    // 找到了：把位置返回去，调用方可以存下来，下次直接跳
    return { docId: app.doc?.id, page: hit.page, rect: hit.rect, found: true };
  }
  app.viewer.scrollToPage(page);
  toast(__('在这一页附近没找到这个词，只翻到了那一页'));
  return { docId: app.doc?.id, page, found: false };
}
