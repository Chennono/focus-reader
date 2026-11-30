// 期刊指标与排名的界面：小徽章（分区 / 导入的等级 / 2 年平均被引）、点开看详情和权威查询平台、管理导入的排名表、
// 以及给列表筛选、排序用的打分。
import { h, api, toast } from './util.js';

import { t as __ } from '/js/i18n.js';
const cache = new Map(); // key（issn 或刊名）→ 结果
const keyOf = (issn, name) => (issn ? `i:${String(issn).trim()}` : `n:${String(name || '').toLowerCase().trim()}`);

// items：[{ issn, name }] → 和 items 同顺序的结果数组（{ journal, ranks } 或 null）
export async function lookupJournals(items) {
  const todo = [];
  for (const it of items) {
    if (!it || (!it.issn && !it.name)) continue;
    const k = keyOf(it.issn, it.name);
    if (!cache.has(k) && !todo.some((x) => x.key === k)) todo.push({ key: k, issn: it.issn, name: it.name });
  }
  if (todo.length) {
    const p = api('/api/journals/lookup', { method: 'POST', json: { items: todo } }).catch(() => ({}));
    for (const t of todo) cache.set(t.key, p.then((r) => r[t.key] || null));
  }
  return Promise.all(items.map((it) => (it && (it.issn || it.name) ? cache.get(keyOf(it.issn, it.name)) : null)));
}
export function clearJournalCache() { cache.clear(); }

// 打分（筛选 / 排序用）：导入表里的分区优先（Q1=4…Q4=1），其次 2 年平均被引
export function journalScore(info) {
  if (!info) return { q: 0, cited: -1, ranked: false };
  const qs = (info.ranks || []).map((r) => /Q([1-4])/.exec(r.label)?.[1]).filter(Boolean).map((x) => 5 - Number(x));
  return { q: qs.length ? Math.max(...qs) : 0, cited: info.journal?.citedness ?? -1, ranked: Boolean(info.ranks?.length) };
}
export const compareScore = (a, b) => (b.q - a.q) || (b.cited - a.cited);

const QCLS = { Q1: 'jq1', Q2: 'jq2', Q3: 'jq3', Q4: 'jq4' };
// 小徽章：导入表的等级在前，再加“被引 7.9”
export function journalBadges(info, { compact = false } = {}) {
  if (!info) return null;
  const out = [];
  for (const r of (info.ranks || []).slice(0, compact ? 2 : 4)) {
    const q = /Q[1-4]/.exec(r.label)?.[0];
    const text = r.kind === 'sjr' ? (compact ? q : `SJR ${r.label}`) : `${compact ? '' : `${r.list} `}${r.label}`;
    out.push(h(`span.jbadge${q ? `.${QCLS[q]}` : '.jrank'}`, { title: `${r.list}：${r.label}` }, text));
  }
  const c = info.journal?.citedness;
  if (c != null) out.push(h('span.jbadge.jcite', { title: __('2 年平均被引（OpenAlex）：算法和影响因子相同（近两年论文的平均被引次数），但不是 JCR 官方影响因子') }, __`被引 ${c >= 10 ? Math.round(c) : c.toFixed(1)}`));
  if (!out.length) return null;
  return h('span.jbadges', {}, ...out);
}

// ---------- 详情：指标 + 权威查询平台 ----------
const q = encodeURIComponent;
export function platforms(name, issn) {
  const key = issn || name;
  return [
    [__('JCR / 影响因子'), __('Clarivate Master Journal List（看是否 SSCI / SCIE 收录；影响因子要登录 JCR）'), `https://mjl.clarivate.com/search-results?issn=${q(issn || '')}&hide_exact_match_fl=true&search_term=${q(issn ? '' : name)}`],
    [__('JCR（机构登录）'), __('Journal Citation Reports：官方影响因子、JCR 分区'), 'https://jcr.clarivate.com/jcr/browse-journals'],
    [__('SJR 分区'), __('Scimago：SJR 指标和 Q1–Q4 分区（免费）'), `https://www.scimagojr.com/journalsearch.php?q=${q(key)}`],
    ['Scopus CiteScore', __('Elsevier Scopus 的 CiteScore（免费查询）'), `https://www.scopus.com/sources.uri?zone=TopNavBar&origin=searchbasic`],
    [__('中科院分区'), __('中国科学院文献情报中心期刊分区表（机构订阅）'), 'https://www.fenqubiao.com/'],
    ['LetPub', __('影响因子、中科院分区、审稿周期（汇总，供参考）'), `https://www.letpub.com.cn/index.php?page=journalapp&view=search&searchname=${q(name || issn)}`],
    ['HCERES / CNRS', __('法国学术期刊名单（经济学、社会学等学科）'), 'https://www.hceres.fr/fr/listes-de-revues'],
    ['ABS / AJG', __('英国商学院协会期刊等级（经管）'), 'https://charteredabs.org/academic-journal-guide/'],
    ['CSSCI', __('南京大学中文社会科学引文索引来源期刊'), 'https://cssci.nju.edu.cn/'],
    ['DOAJ', __('开放获取期刊目录（查是否正规 OA 期刊）'), `https://doaj.org/search/journals?source=${q(JSON.stringify({ query: { query_string: { query: key, default_operator: 'AND' } } }))}`],
  ];
}

export async function journalPopover(anchorEvent, { issn, name }) {
  const { dialog } = await import('./localfiles.js');
  const [info] = await lookupJournals([{ issn, name }]);
  const j = info?.journal;
  const fmt = (n) => (n == null ? '—' : n >= 1000 ? n.toLocaleString() : String(n));
  const rows = j ? [
    [__('2 年平均被引'), j.citedness == null ? '—' : j.citedness.toFixed(2), __('近两年发表的论文平均被引次数，算法与影响因子相同（OpenAlex 数据，和 JCR 官方数值会有出入）')],
    [__('h 指数'), fmt(j.h), __('有 h 篇论文各被引至少 h 次')],
    [__('发文 / 总被引'), `${fmt(j.works)} / ${fmt(j.cited)}`, ''],
    [__('出版社'), j.publisher || '—', ''],
    [__('开放获取'), j.oa ? (j.doaj ? __('是（DOAJ 收录）') : __('是')) : __('否'), ''],
    [__('领域'), (j.fields || []).join('、') || '—', ''],
    ['ISSN', (j.issn || []).join(' / ') || issn || '—', ''],
  ] : [];
  const body = h('div.cite-form', {},
    h('div.cite-title', {}, j?.name || name || issn || __('期刊')),
    info?.ranks?.length ? h('div.jranks', {}, ...info.ranks.map((r) => h('div.jrank-row', {}, h('span.muted.small-text', {}, r.list), journalBadges({ ranks: [r] })))) : h('div.muted.small-text', {}, __('导入的排名表里没有这本期刊。')),
    j ? h('table.jtable', {}, ...rows.map(([k, v, tip]) => h('tr', { title: tip }, h('td', {}, k), h('td', {}, v)))) : h('div.muted.small-text', {}, __('OpenAlex 里没找到这本期刊（会议论文集、图书、新刊常常没有）。')),
    h('div.cite-h', {}, __('权威查询平台')),
    h('div.jplat', {}, ...platforms(j?.name || name, j?.issnL || issn).map(([label, tip, url]) => h('a.chip', { href: url, target: '_blank', rel: 'noopener', title: tip }, label))),
    h('div.muted.small-text', {}, __('JCR 影响因子和中科院分区需要学校订阅，不能自动获取；SJR 分区可以在“管理排名表”里导入 Scimago 的免费数据，之后到处都会显示 Q1–Q4。')),
  );
  const d = dialog(__('期刊指标'), body, [[__('管理排名表…'), () => { manageLists(); return true; }], [__('关闭')]]);
  d.box.classList.add('lf-dialog-wide');
}

// ---------- 导入 / 删除排名表 ----------
export async function manageLists() {
  const { dialog } = await import('./localfiles.js');
  const listBox = h('div.jlists');
  const draw = async () => {
    const lists = await api('/api/journals/lists').catch(() => []);
    listBox.replaceChildren(...(lists.length ? lists.map((l) => h('div.cite-cand', {},
      h('div', {}, h('div.cite-cand-title', {}, l.name), h('div.muted.small-text', {}, __`${l.kind === 'sjr' ? __('SJR（带 Q1–Q4 分区）') : __('自定义等级')} · ${l.count} 本期刊`)),
      h('button.btn.small', { onclick: async () => { if (!confirm(__`删除排名表“${l.name}”？`)) return; await api(`/api/journals/lists?id=${q(l.id)}`, { method: 'DELETE' }); clearJournalCache(); draw(); } }, __('删除')))) : [h('div.muted.small-text', {}, __('还没有导入排名表。'))]));
  };
  const nameIn = h('input.cite-input', { placeholder: __('名字，比如“SJR 2025”“CNRS 社会学”“学校 A 类”') });
  const file = h('input', { type: 'file', accept: '.csv,.txt,.tsv,text/csv', style: { display: 'none' } });
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    try {
      const r = await api(`/api/journals/lists?name=${q(nameIn.value.trim() || f.name.replace(/\.[^.]+$/, ''))}`, { method: 'POST', body: f, headers: { 'content-type': 'text/csv' } });
      toast(__`已导入“${r.name}”：${r.count} 本期刊${r.kind === 'sjr' ? __('（SJR，带分区）') : ''}`);
      nameIn.value = '';
      clearJournalCache();
      draw();
      document.dispatchEvent(new CustomEvent('journal-lists-changed'));
    } catch (e) { toast(e.message, { error: true, timeout: 7000 }); }
  });
  const body = h('div.cite-form', {},
    h('div.muted.small-text', {}, __('导入后，期刊的等级会显示在“引用”、书库的 Zotero 列表和参考文献列表里，并可以按等级筛选、排序。')),
    listBox,
    h('div.cite-h', {}, __('导入新的排名表（CSV）')),
    h('div.cite-line', {}, nameIn, h('button.btn.small.primary', { onclick: () => file.click() }, __('选择 CSV 文件…'))), file,
    h('div.jhelp', {},
      h('div', {}, h('b', {}, __('SJR 分区（推荐，免费）：')), __('打开 '), h('a', { href: 'https://www.scimagojr.com/journalrank.php', target: '_blank', rel: 'noopener' }, 'scimagojr.com/journalrank.php'), __('，点右上角“Download data”下载 CSV，直接导入即可，会自动识别 Q1–Q4 和 SJR 值。可以按学科筛选后再下载。')),
      h('div', {}, h('b', {}, __('其他名单：')), __('任何 CSV 都行（Excel 另存为 CSV），第一行是表头，需要“期刊名 / journal / title”或“ISSN”一列，加上“等级 / 分区 / rank / rang / category”一列。例如 CNRS / HCERES 的期刊分级、ABS 星级、CSSCI、学校的 A/B/C 类名单。')),
    ),
  );
  draw();
  const d = dialog(__('期刊排名表'), body, [[__('关闭')]]);
  d.box.classList.add('lf-dialog-wide');
}
