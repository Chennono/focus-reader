// 列表里每篇文献统一显示“作者 · 年份 · 期刊”和期刊排名徽章（最近阅读、阅读状态、文献矩阵都用）。
// 信息来自 Zotero 条目，其次是“引用”里认出的文献信息；按 id 缓存，打开一次页面只查一次。
import { api, stripTags } from './util.js';
import { lookupJournals, journalBadges, journalPopover } from './journals.js';

const cache = new Map();

export async function docMetas(ids) {
  const need = [...new Set(ids)].filter((id) => id && !cache.has(id));
  if (need.length) {
    const got = await api('/api/docmeta', { method: 'POST', json: { ids: need } }).catch(() => ({}));
    for (const id of need) cache.set(id, got[id] || null);
  }
  return ids.map((id) => cache.get(id) || null);
}
export const forgetDocMeta = (id) => cache.delete(id);

// rows：带 _doc（{ id, creators?, year? }）的元素，里面有 .rs-bib 这一行
export async function fillDocMeta(rows) {
  rows = rows.filter((el) => el?._doc?.id);
  if (!rows.length) return;
  const metas = await docMetas(rows.map((el) => el._doc.id));
  rows.forEach((el, i) => {
    const m = metas[i], d = el._doc;
    const line = el.querySelector('.rs-bib');
    if (!line) return;
    const text = [m?.creators || d.creators, m?.year || d.year, stripTags(m?.journal || '')].filter(Boolean).join(' · ');
    if (text) line.textContent = text;
    el._meta = m;
  });
  const infos = await lookupJournals(metas.map((m) => (m && (m.issn || m.journal) ? { issn: m.issn, name: stripTags(m.journal) } : null)));
  rows.forEach((el, i) => {
    const b = journalBadges(infos[i], { compact: true });
    const line = el.querySelector('.rs-bib');
    if (!b || !line || line.querySelector('.jbadges')) return;
    b.addEventListener('click', (e) => { e.stopPropagation(); journalPopover(e, { issn: metas[i].issn, name: stripTags(metas[i].journal) }); });
    line.prepend(b);
  });
}
