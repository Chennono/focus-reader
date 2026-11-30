// 联网按作者、年份找文献（OpenAlex + Crossref），可以一键加进 Zotero（顺便让 Zotero 找 PDF）
import { h, api, toast, stripTags } from './util.js';
import { app } from './app.js';
import { dialog } from './localfiles.js';
import { lookupJournals, journalBadges, journalPopover } from './journals.js';

import { t as __ } from '/js/i18n.js';
const enc = encodeURIComponent;

// lib / collection：加进 Zotero 时放到哪个文库、哪个分类；onAdded：加好以后（刷新书库列表）
export function webSearch(query = '', { lib = 'user', collection = '', collectionName = '', onAdded } = {}) {
  const input = h('input.cite-input', { value: query, placeholder: __('作者 + 年份，比如 Granovetter 1973') });
  const go = h('button.btn.small.primary', { onclick: () => run() }, __('搜索'));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(); } });
  const info = h('div.muted.small-text');
  const listBox = h('div.ws-list');
  const body = h('div.cite-form', {},
    h('div.cite-line', {}, input, go),
    h('div.muted.small-text', {}, __('写作者的姓和年份，也可以加题目里的词：Bourdieu Passeron 1964、(Lutter, 2015)、Menger et al. 2006、Smith 2010-2015、Granovetter weak ties。结果来自 OpenAlex 和 Crossref，第一作者对上的、被引多的排在前面。')),
    info, listBox);
  const d = dialog(__('联网找文献'), body, [[__('关闭')]]);
  d.box.classList.add('lf-dialog-wide');
  setTimeout(() => input.focus(), 0);

  let seq = 0;
  async function run() {
    const q = input.value.trim();
    if (!q) return;
    const my = ++seq;
    go.disabled = true;
    info.textContent = '';
    listBox.replaceChildren(h('div.muted.small-text', {}, __('正在联网搜索…')));
    try {
      const r = await api(`/api/cite/search?q=${enc(q)}`);
      if (my !== seq) return;
      const p = r.parsed;
      info.textContent = __`按 ${p.words.join(' + ')}${p.from ? __`，${p.from === p.to ? p.from : `${p.from}–${p.to}`} 年` : ''} 找到 ${r.items.length} 篇${r.items.length >= 25 ? __('（只显示前 25 篇，可以加年份或题目里的词缩小范围）') : ''}`;
      if (!r.items.length) {
        listBox.replaceChildren(h('div.muted.small-text', {}, __('没有找到。检查作者的拼写，或者去掉年份、换成题目里的词再试；也可以去数据库搜：')),
          h('button.btn.small', { onclick: (e) => import('./databases.js').then((m) => m.databaseMenu(e, q)) }, __('去数据库搜 ▾')));
        return;
      }
      const rows = r.items.map((it) => row(it));
      listBox.replaceChildren(...rows);
      const infos = await lookupJournals(r.items.map((it) => (it.issn || it.journal ? { issn: it.issn, name: it.journal } : null)));
      rows.forEach((el, i) => {
        const b = journalBadges(infos[i], { compact: true });
        if (!b) return;
        b.addEventListener('click', (e) => { e.stopPropagation(); journalPopover(e, { issn: r.items[i].issn, name: r.items[i].journal }); });
        el.querySelector('.ws-meta')?.prepend(b);
      });
    } catch (e) {
      if (my === seq) listBox.replaceChildren(h('div.note-box', {}, e.message));
    } finally { if (my === seq) go.disabled = false; }
  }

  function row(it) {
    const add = h('button.btn.small.primary', { title: __`加进 Zotero${collectionName ? __`（分类“${collectionName}”）` : ''}，并让 Zotero 找 PDF`, onclick: () => addToZotero(it, add) }, __('加入 Zotero'));
    const link = it.doi ? `https://doi.org/${it.doi}` : null;
    return h('div.ws-row', {},
      h('div.ws-main', {},
        h('div.ws-title', {}, stripTags(it.title)),
        h('div.muted.small-text', {}, [it.authors, it.year].filter(Boolean).join(' · ')),
        h('div.ws-meta.muted.small-text', {}, [stripTags(it.journal), it.cited ? __`被引 ${it.cited.toLocaleString()}` : ''].filter(Boolean).join(' · '))),
      h('div.ws-actions', {},
        add,
        it.oaUrl ? h('a.chip', { href: it.oaUrl, target: '_blank', rel: 'noopener', title: __('开放获取的全文（在浏览器里打开）') }, __('全文 ↗')) : null,
        link ? h('a.chip', { href: link, target: '_blank', rel: 'noopener', title: it.doi }, 'DOI ↗') : null));
  }

  async function addToZotero(it, btn) {
    btn.disabled = true;
    btn.textContent = __('正在加入，找 PDF…');
    try {
      const r = await api('/api/zotero/add-item', { method: 'POST', json: { csl: it.csl, lib, collection: collection || undefined, findPdf: true } });
      const openLib = r.lib && r.lib !== 'user' ? r.lib : '';
      if (r.attachmentKey) {
        toast(r.existed ? __('Zotero 里已经有这篇（有 PDF）') : __('已加入 Zotero，并找到了 PDF'));
        btn.textContent = __('打开 PDF');
        btn.disabled = false;
        btn.onclick = () => { d.close(); app.docs.open({ kind: 'zotero', key: r.attachmentKey, lib: openLib }); };
      } else {
        toast(r.existed ? __('Zotero 里已经有这篇（还没有 PDF）') : __('已加入 Zotero。没找到开放获取的 PDF：可以点“全文 ↗ / DOI ↗”在浏览器里下载，再拖到书库里这条文献上'), { timeout: 7000 });
        btn.textContent = r.existed ? __('已在 Zotero') : __('已加入（无 PDF）');
      }
      onAdded?.();
    } catch (e) {
      toast(e.message, { error: true, timeout: 9000 });
      btn.disabled = false;
      btn.textContent = __('加入 Zotero');
    }
  }

  if (query.trim()) run();
  return d;
}
