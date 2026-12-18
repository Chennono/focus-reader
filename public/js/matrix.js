// 文献矩阵：每篇文献一行，列是研究问题、理论、方法、数据、发现、局限……写文献综述用。
// AI 可以读全文先填一版（浅色底的格子是 AI 写的），你改过就算你的。可以导出 Word 表格、CSV、Markdown，或插进笔记。
import { h, api, toast, stripTags, downloadBlob, dragGrip } from './util.js';
import { starButton, isStarred, starsReady } from './stars.js';
import { statusOf, statusReady, STATUS } from './status.js';
import { icon } from './icons.js';
import { S } from './settings.js';
import { app } from './app.js';
import { bus } from './bus.js';
import { library, openDocById } from './library.js';
import { dialog } from './localfiles.js';
import { docMetas, fillDocMeta } from './docmeta.js';

import { titleKey } from './refs.js';
import { mergeCells } from './matrixmerge.js';
import { t as __ } from '/js/i18n.js';
const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const DEFAULT_COLUMNS = [
  [__('研究问题'), __('这篇要回答什么问题、研究对象是什么')],
  [__('理论 / 框架'), __('用到的理论、概念框架、核心假设')],
  [__('方法'), __('研究设计和分析方法（如回归、网络分析、访谈、实验），识别策略')],
  [__('数据 / 样本'), __('数据来源、样本、时间和地点范围、样本量')],
  [__('主要发现'), __('最重要的结论，尽量带关键数字或效应方向')],
  [__('局限'), __('作者承认的或明显的局限')],
  [__('和我的研究'), __('对照“我的研究”说明：这篇可以借鉴、对比或反驳的地方，具体到我的研究问题、数据或方法')],
];

// 管理用的五列（2026-11 加）：优先级、全文状态是下拉选项，分析标签是你自己的编码；这三列 AI 不填
// kind：select = 从选项里选（也可以自己填），tags = 逗号 / 分号分隔的标签；noAI = AI 填写时跳过
export const EXTRA_COLUMNS = [
  { key: 'priority', name: __('阅读优先级'), hint: __('这篇要不要先读、读多细'), kind: 'select', noAI: true, options: [__('高'), __('中'), __('低'), __('暂不读')] },
  { key: 'role', name: __('在综述中的任务'), hint: __('这篇在我的文献综述里承担什么任务：提供背景 / 事实、理论来源、方法或数据借鉴、支持我的论点、作为对照、要反驳的观点、指出研究空白。先写任务类型，再用一句话说明为什么'), mine: true },
  { key: 'keywords', name: __('作者关键词'), hint: __('论文自己列出的关键词（Keywords），照原文语言写，用分号隔开；原文没有列出就写“未提供”') },
  { key: 'tags', name: __('分析标签'), hint: __('你自己的编码 / 标签，用逗号或分号隔开，比如：网络封闭；性别；项目制劳动力市场'), kind: 'tags', noAI: true },
  { key: 'fulltext', name: __('全文状态／版本'), hint: __('手里的全文是哪个版本、有没有'), kind: 'select', noAI: true, options: [__('正式发表版 PDF'), __('预印本 / 工作论文'), __('作者手稿'), __('只有摘要'), __('图书 / 章节'), __('还没找到全文')] },
];
const extraCol = (k) => { const x = EXTRA_COLUMNS.find((c) => c.key === k); return { id: uid('c'), ...x, options: x.options && [...x.options] }; };
const skipAI = (c) => Boolean(c.noAI);
const tagsOf = (t) => String(t || '').split(/[，,；;\n]+/).map((x) => x.trim()).filter(Boolean);

let data = null; // { matrices: [...] }
let page = null;
let curId = null;
const saveAll = () => api('/api/matrix', { method: 'PUT', json: data }).catch((e) => toast(__`矩阵保存失败：${e.message}`, { error: true }));

// 重新读服务器上的矩阵：已经在内存里的就地合并（表格、侧栏卡片手里拿的还是同一个对象，
// 不会出现“改在旧对象上、显示的是新对象”的空白格）；格子逐格取较新的
async function load() {
  const fresh = await api('/api/matrix').catch(() => null);
  if (!fresh) { data ??= { matrices: [] }; return data; }
  fresh.matrices ??= [];
  if (!data) data = fresh;
  else {
    const byId = (list) => new Map((list || []).map((x) => [x.id, x]));
    const mine = byId(data.matrices);
    data.matrices = fresh.matrices.map((sm) => {
      const lm = mine.get(sm.id);
      if (!lm) return sm;
      const rows = byId(lm.rows), cols = byId(lm.columns);
      const cells = mergeCells(lm.cells, sm.cells);
      Object.assign(lm, sm, {
        rows: (sm.rows || []).map((r) => (rows.has(r.id) ? Object.assign(rows.get(r.id), r) : r)),
        columns: (sm.columns || []).map((c) => (cols.has(c.id) ? Object.assign(cols.get(c.id), c) : c)),
        cells,
      });
      return lm;
    });
  }
  // 旧矩阵补上管理用的五列（只补一次：之后删掉哪列就不再加回来）
  let changed = false;
  for (const m of data.matrices) {
    if (m.cols2) continue;
    const add = EXTRA_COLUMNS.filter((x) => !m.columns.some((c) => c.key === x.key || c.name === x.name)).map((x) => extraCol(x.key));
    m.columns.unshift(...add);
    m.cols2 = true;
    changed = true;
  }
  if (changed) await saveAll();
  return data;
}
const cur = () => data?.matrices.find((m) => m.id === curId) || null;

// “我的研究”：上次写的作为新矩阵的默认值（每个矩阵可以单独改）
const lastResearch = () => { try { return localStorage.getItem('fr.myResearch') || ''; } catch { return ''; } };
// 哪一列要对照“我的研究”来写：标了 mine 的，或者名字里有“我的研究 / 我的论文”的
const isMine = (c) => c.mine || /我的(研究|论文|课题)|my (research|study|thesis|project|dissertation)|(ma|mon) (recherche|th[eè]se|projet|étude)/i.test(`${c.name} ${c.hint || ''}`);

function newMatrix(name) {
  const m = { id: uid('m'), name: name || __('文献矩阵'), research: lastResearch(), cols2: true,
    columns: [...EXTRA_COLUMNS.map((x) => extraCol(x.key)), ...DEFAULT_COLUMNS.map(([n, hint]) => ({ id: uid('c'), name: n, hint, ...(n === __('和我的研究') ? { mine: true } : {}) }))],
    rows: [], cells: {}, created: Date.now(), updated: Date.now() };
  data.matrices.unshift(m);
  return m;
}

// ---------- 加文献 ----------
// 批量操作条、⌘K、矩阵页里的“添加文献”都走这里
export async function addToMatrix(docs) {
  await load();
  docs = docs.filter((d) => d?.id);
  const sel = h('select.cite-input', {}, h('option', { value: '' }, __('＋ 新建一个矩阵')), ...data.matrices.map((m) => h('option', { value: m.id, selected: m.id === curId }, __`${m.name}（${m.rows.length} 篇）`)));
  const name = h('input.cite-input', { placeholder: __('新矩阵的名字，比如“网络与职业不平等 · 文献综述”') });
  const sync = () => { name.hidden = Boolean(sel.value); };
  sel.addEventListener('change', sync);
  if (data.matrices.length) sel.value = curId && data.matrices.some((m) => m.id === curId) ? curId : data.matrices[0].id;
  sync();
  const body = h('div.cite-form', {}, h('div.muted.small-text', {}, __`把 ${docs.length} 篇加进文献矩阵：${docs.slice(0, 3).map((d) => `《${stripTags(d.title || '').slice(0, 40)}》`).join('、')}${docs.length > 3 ? __(' 等') : ''}`), sel, name);
  dialog(__('加入文献矩阵'), body, [[__('取消')], [__('加入并打开'), async () => {
    const m = sel.value ? data.matrices.find((x) => x.id === sel.value) : newMatrix(name.value.trim());
    let n = 0;
    for (const d of docs) if (!m.rows.some((r) => r.id === d.id)) { m.rows.push({ id: d.id, title: stripTags(d.title || ''), path: d.path || null, zoteroKey: d.zoteroKey || null, zoteroLib: d.zoteroLib || null }); n++; }
    m.updated = Date.now();
    await saveAll();
    curId = m.id;
    toast(n ? __`已加入 ${n} 篇` : __('这些都已经在矩阵里了'));
    openMatrix(m.id);
  }, true]]);
}

// ---------- 页面 ----------
// 两种样子：整页（看全表、整理列）和“边读边填”（停在正在读的文献下面，可以拖高矮，换文献也不关）
const pref = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
let docked = pref('fr.matrixDock', '0') === '1';
let onlyCur = pref('fr.matrixOnlyCur', '0') === '1';
let scrolledFor = null;

export async function openMatrix(id, { dock } = {}) {
  await load();
  try { curId = id || curId || localStorage.getItem('fr.matrix') || data.matrices[0]?.id || null; } catch { curId = id || data.matrices[0]?.id || null; }
  if (curId && !cur()) curId = data.matrices[0]?.id || null;
  if (dock != null) { docked = dock; setPref('fr.matrixDock', dock ? '1' : '0'); }
  if (!page) {
    page = h('div.mx-page');
    app.matrixOpen = true;
  }
  scrolledFor = null;
  mount();
  render();
  syncTitles(); // 不等：Zotero 里改过标题的，读到后再换
}
// 行里存的是加进来时的名字。Zotero 里改了标题（或在阅读器里改过）之后，按 Zotero 现在的标题换掉
let titleSync = 0;
async function syncTitles() {
  if (!data || Date.now() - titleSync < 60000) return;
  if (!data.matrices.some((m) => m.rows.some((r) => r.zoteroKey || /^zotero:/.test(r.id)))) return;
  titleSync = Date.now();
  let items;
  try { items = await api('/api/cite/zindex'); } catch { return; } // Zotero 没开：照旧显示
  const byKey = new Map();
  for (const it of items || []) {
    const lib = it.lib && it.lib !== 'user' ? it.lib : '';
    if (it.att) byKey.set(`${lib}/${it.att}`, it.title);
    byKey.set(`${lib}/${it.key}`, it.title);
  }
  let changed = false, asked = 0;
  for (const m of data.matrices) for (const r of m.rows) {
    const id = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(r.id || '');
    const key = r.zoteroKey || id?.[2];
    if (!key) continue;
    const lib = (r.zoteroLib && r.zoteroLib !== 'user' ? r.zoteroLib : '') || id?.[1] || '';
    let t = byKey.get(`${lib}/${key}`);
    // 索引里认不出（PDF 不是这条文献的首选附件等）：按附件单独问一次 Zotero
    if (t == null && asked < 40) {
      asked++;
      t = await api(`/api/zotero/open?key=${encodeURIComponent(key)}${lib ? `&lib=${encodeURIComponent(lib)}` : ''}`).then((x) => x?.title || '').catch(() => '');
    }
    t = stripTags(t || '').trim();
    if (t && t !== r.title) { r.title = t; m.updated = Date.now(); changed = true; }
  }
  if (!changed) return;
  await saveAll();
  if (page) render();
  bus.emit('matrix:change');
}
// 打开的这篇名字和矩阵里存的不一样（改过名）：矩阵那一行跟着换
function syncOpenTitle() {
  const d = app.doc;
  const t = stripTags(d?.title || '').trim();
  if (!data || !d || !t || /^[0-9a-f]{8}-[0-9a-f]{4}-|^[0-9a-f-]{20,}$|^[\w-]+\.pdf$/i.test(t)) return; // 像编号的名字：等认出真题目再说
  let changed = false;
  for (const m of data.matrices) {
    const r = m.rows.find((x) => x.id === d.id);
    if (r && r.title !== t) { r.title = t; if (d.path) r.path = d.path; m.updated = Date.now(); changed = true; }
  }
  if (changed) { saveAll(); bus.emit('matrix:change'); }
}
// 整页放在 #main 上面；边读边填放进阅读区下方，阅读区让出这块高度
function mount() {
  if (!page) return;
  const dock = docked && Boolean(app.doc);
  const parent = document.getElementById(dock ? 'viewerWrap' : 'main');
  page.classList.toggle('docked', dock);
  document.getElementById('app').classList.toggle('mx-docked', dock);
  app.matrixDocked = dock;
  if (page.parentElement !== parent) parent.append(page);
  if (dock) applyDockHeight(Number(pref('fr.matrixDockH', '0')) || 0);
}
function applyDockHeight(px) {
  const wrap = document.getElementById('viewerWrap');
  const H = wrap.clientHeight || window.innerHeight;
  const v = Math.round(Math.min(H - 140, Math.max(150, px || H * 0.42)));
  document.getElementById('app').style.setProperty('--mx-h', `${v}px`);
  return v;
}
function dockGrip() {
  const g = h('div.mx-dockgrip', { title: __('上下拖，调整表格和文献各占多高') });
  let last = 0;
  dragGrip(g, {
    start: () => { last = 0; return { bottom: document.getElementById('viewerWrap').getBoundingClientRect().bottom }; },
    move: (ev, { bottom }) => { last = applyDockHeight(bottom - ev.clientY); },
    end: () => { if (last) setPref('fr.matrixDockH', String(last)); app.viewer?.relayout?.(); },
  });
  return g;
}
export function setDocked(v) {
  docked = v;
  setPref('fr.matrixDock', v ? '1' : '0');
  scrolledFor = null;
  mount();
  render();
}
export function closeMatrix() {
  if (!page) return false;
  if (fillCtrl) fillCtrl.stop = true;
  page.remove();
  page = null;
  app.matrixOpen = false;
  app.matrixDocked = false;
  document.getElementById('app').classList.remove('mx-docked');
  return true;
}
// 换了文献：边读边填时表格留着，跳到这篇那一行；整页时（挡着文献）照旧关掉
bus.on('doc:retitled', syncOpenTitle);
bus.on('document:open', () => {
  syncOpenTitle();
  if (page && docked) { scrolledFor = null; mount(); render(); } else closeMatrix();
});

// 当前文献在不在矩阵里；不在就加一行
// 同一篇可能换过 id（从 Zotero 打开过、又从文件打开过）：id 对不上时按题目认
const sameTitle = (a, b) => { const x = titleKey(a), y = titleKey(b); return x.length >= 12 && x === y; };
const matchRow = (m, d) => (d ? m.rows.find((r) => r.id === d.id) || m.rows.find((r) => sameTitle(r.title, d.title)) : null);
const curRow = (m) => matchRow(m, app.doc);
function addCurrentDoc(m) {
  const d = app.doc;
  if (!d || curRow(m)) return curRow(m);
  const r = { id: d.id, title: stripTags(d.title || ''), path: d.path || null, zoteroKey: d.zotero?.key || null, zoteroLib: d.zotero?.lib || null };
  m.rows.push(r);
  if (m.drafts) delete m.drafts[d.id];
  m.updated = Date.now();
  saveAll();
  return r;
}

// 侧栏单篇卡片里填的：先记成“草稿”（填了格子、还没放进表格），表格那边可以挑着汇总进来
function rowFor(m, d) {
  const row = matchRow(m, d);
  if (row) return { r: row, inTable: true };
  const r = { id: d.id, title: stripTags(d.title || ''), path: d.path || null, zoteroKey: d.zotero?.key || null, zoteroLib: d.zotero?.lib || null };
  return { r, inTable: false };
}
function noteDraft(m, r) {
  if (m.rows.some((x) => x.id === r.id)) return;
  m.drafts ??= {};
  if (!m.drafts[r.id]) { m.drafts[r.id] = { ...r, at: Date.now() }; saveAll(); }
}
const filledCount = (m, id) => Object.values(m.cells?.[id] || {}).filter((v) => v?.text).length;
const draftsOf = (m) => Object.values(m.drafts || {}).filter((d) => !m.rows.some((r) => r.id === d.id) && filledCount(m, d.id));

// 文献里选中的文字 → 当前文献那一行的某一格（追加在后面，带页码）
export async function fillFromSelection(info, anchor) {
  await load();
  const m = cur();
  if (!m || !info?.text) { toast(__('先打开一个文献矩阵')); return; }
  const cols = m.columns.filter((c) => !c.kind);
  const { menuAt } = await import('./cite.js');
  const rect = anchor?.getBoundingClientRect?.() || { left: innerWidth / 2, bottom: innerHeight / 2 };
  const quote = `“${info.text.replace(/\s+/g, ' ').trim()}”${info.page != null ? `（p. ${info.page + 1}）` : ''}`;
  menuAt(rect.left, rect.bottom + 4, cols.map((c) => [c.name, () => {
    if (!app.doc) return;
    const r = app.matrixDocked ? addCurrentDoc(m) : rowFor(m, app.doc).r;
    if (!app.matrixDocked) noteDraft(m, r);
    const old = m.cells?.[r.id]?.[c.id]?.text || '';
    setCell(m, r, c, old ? `${old}\n${quote}` : quote);
    window.getSelection()?.removeAllRanges();
    render();
    toast(__`已填进“${c.name}”`);
  }]));
}

// ---------- 侧栏：单篇卡片 ----------
// 只看正在读的这一篇：矩阵的每一列竖着排成一张表单，专心填这一篇；表格里汇总哪些篇自己挑
export async function renderMatrixCard(box) {
  if (!app.doc) { box.append(h('div.mxc-empty.muted', {}, __('打开一篇文献后，在这里按矩阵的各列填这一篇。'))); return; }
  await load();
  try { curId = curId || localStorage.getItem('fr.matrix') || data.matrices[0]?.id || null; } catch {}
  if (curId && !cur()) curId = data.matrices[0]?.id || null;
  const m = cur();
  if (!m) {
    box.append(h('div.mxc-empty', {},
      h('p', {}, __('文献矩阵：每篇文献按同样几列（研究问题、理论、方法、数据、发现……）记下来，读完一批后放在一张表里比较。')),
      h('p.muted.small-text', {}, __('在这里一篇一篇专心填，之后在表格里挑着汇总。')),
      h('button.btn.small.primary', { onclick: async () => { curId = newMatrix(__('文献矩阵')).id; await saveAll(); app.sidebar.refresh(); } }, __('新建一个矩阵'))));
    return;
  }
  const d = app.doc;
  const { r, inTable } = rowFor(m, d);
  const pick = h('select.mx-pick', { onchange: (e) => { curId = e.target.value; try { localStorage.setItem('fr.matrix', curId); } catch {} app.sidebar.refresh(); } },
    ...data.matrices.map((x) => h('option', { value: x.id, selected: x.id === curId }, x.name)));
  const n = filledCount(m, r.id);
  const status = inTable
    ? h('div.mxc-status.ok', {}, __('✓ 已在表格里'))
    : h('div.mxc-status', {}, n ? __`已填 ${n} 格，还没放进表格` : __('还没放进表格'), h('button.link-btn', { onclick: () => { addCurrentDoc(m); app.sidebar.refresh(); toast(__('已放进表格')); } }, __('放进表格')));
  const busy = Boolean(fillCtrl);
  const top = h('div.mxc-top', {},
    h('div.mxc-row', {}, pick,
      h('button.btn.small', { title: __('在表格里看（放到文献下面，可以和别的文献比较）'), onclick: () => openMatrix(m.id, { dock: true }) }, __('▦ 表格'))),
    status,
    h('div.mxc-row', {},
      h('button.btn.small.primary', { disabled: busy, title: __('AI 读这篇，把空着的格子填上（已经有内容的不动）'), onclick: async () => { noteDraft(m, r); await aiFill(m, [r], m.columns); app.sidebar.refresh(); } }, busy ? __('✨ 填写中…') : __('✨ AI 填空白')),
      h('span.muted.small-text', {}, __('选中文献里的文字，点“填表”可以直接放进某一格'))));
  const fields = h('div.mxc-fields');
  for (const c of m.columns) {
    const v = m.cells?.[r.id]?.[c.id];
    const save = (text) => {
      text = text.trim();
      if ((m.cells?.[r.id]?.[c.id]?.text || '') === text) return;
      noteDraft(m, r);
      setCell(m, r, c, text);
      lab.classList.toggle('ai', false);
      if (!inTable) status.firstChild.nodeValue = __`已填 ${filledCount(m, r.id)} 格，还没放进表格`;
    };
    const lab = h(`div.mxc-label${v?.ai ? '.ai' : ''}`, { title: c.hint || '' }, c.name, v?.ai ? h('span.mxc-aitag', {}, 'AI') : null);
    let input;
    if (c.kind === 'select') {
      input = h('select.mxc-select', { onchange: (e) => save(e.target.value) }, h('option', { value: '' }, '—'),
        ...[...new Set([...(c.options || []), ...(v?.text && !(c.options || []).includes(v.text) ? [v.text] : [])])].map((o) => h('option', { value: o, selected: o === v?.text }, o)));
    } else {
      input = h('textarea.mxc-input', { rows: c.kind === 'tags' ? 1 : 2, placeholder: c.kind === 'tags' ? __('标签，用分号隔开') : c.hint || '', spellcheck: false });
      input.value = v?.text || '';
      const grow = () => { input.style.height = 'auto'; input.style.height = `${input.scrollHeight + 2}px`; };
      input.addEventListener('input', grow);
      input.addEventListener('keydown', (e) => e.stopPropagation());
      input.addEventListener('blur', () => save(c.kind === 'tags' ? tagsOf(input.value).join('; ') : input.value));
      requestAnimationFrame(grow);
    }
    input.dataset.col = c.id;
    const spark = c.kind || skipAI(c) ? null : h('button.mx-mini', { title: __('AI 重写这一格'), onclick: (e) => { noteDraft(m, r); cellMenu(m, r, c, e.currentTarget); } }, '✨');
    fields.append(h('div.mxc-field', {}, h('div.mxc-labrow', {}, lab, spark), input));
  }
  box.append(h('div.mxc', {}, top, fields));
}
// 文献改名 / 加进 Zotero 之后：服务器上的矩阵已经换成新名字、新 id，重新读一下再画
bus.on('docs:renamed', async () => {
  if (!data) return;
  await load();
  if (page?.isConnected && !page.hidden) render();
  bus.emit('matrix:change');
});
// 表格那边改了 / AI 填好了：侧栏卡片跟着刷新（正在打字的时候不动）
bus.on('matrix:change', () => {
  if (app.sidebar?.current !== 'mxcard' || !app.sidebar.isOpen) return;
  if (document.activeElement?.closest?.('.mxc')) return;
  app.sidebar.refreshSoon?.();
});

// 表格里：侧栏填过、还没放进来的文献，挑着汇总进来
function draftsBanner(m) {
  const list = draftsOf(m);
  if (!list.length) return null;
  return h('div.mx-drafts', {},
    h('span', {}, __`有 ${list.length} 篇在侧栏填过、还没放进表格`),
    h('button.btn.small.primary', { onclick: () => {
      const checks = list.map((d) => ({ d, box: h('input', { type: 'checkbox', checked: true }) }));
      const body = h('div.cite-form', {},
        h('div.muted.small-text', {}, __('勾选要放进表格的文献（没勾的留在侧栏，之后还能再加）')),
        ...checks.map(({ d, box }) => h('label.cite-line.mxd-item', {}, box, h('span', {}, `${d.title || d.id}`), h('span.muted.small-text', {}, __`（${filledCount(m, d.id)} 格）`))));
      dialog(__('汇总到表格'), body, [[__('取消')], [__('放进表格'), async () => {
        let k = 0;
        for (const { d, box } of checks) if (box.checked && !m.rows.some((r) => r.id === d.id)) { const { at, ...row } = d; m.rows.push(row); delete m.drafts[d.id]; k++; }
        m.updated = Date.now();
        await saveAll();
        render();
        toast(__`已放进 ${k} 篇`);
      }, true]]);
    } }, __('挑选放进表格…')));
}

let fillCtrl = null; // 正在 AI 填写：{ stop, done, total }

// ---------- 筛选：只显示符合条件的文献（每个矩阵各记各的） ----------
// { open, q（关键词，查标题和所有格子）, star（只看星标）, status（阅读状态）, cols: { 列 id: 选的值，'__empty' = 空着的 } }
const filters = {};
function filterOf(m) {
  if (!filters[m.id]) { let f = null; try { f = JSON.parse(localStorage.getItem(`fr.matrixFilter.${m.id}`) || 'null'); } catch {} filters[m.id] = { open: false, q: '', star: false, status: '', cols: {}, ...(f || {}) }; }
  return filters[m.id];
}
const saveFilter = (m) => setPref(`fr.matrixFilter.${m.id}`, JSON.stringify(filterOf(m)));
const filterActive = (f) => Boolean(f.q.trim() || f.star || f.status || Object.values(f.cols).some(Boolean));
function rowMatches(m, r, f = filterOf(m)) {
  if (f.star && !isStarred(r.id)) return false;
  if (f.status && (statusOf(r.id) || 'unread') !== f.status) return false;
  for (const [cid, want] of Object.entries(f.cols)) {
    if (!want) continue;
    const c = m.columns.find((x) => x.id === cid);
    if (!c) continue;
    const v = m.cells?.[r.id]?.[cid]?.text || '';
    if (want === '__empty') { if (v.trim()) return false; continue; }
    if (want === '__filled') { if (!v.trim()) return false; continue; }
    if (c.kind === 'tags' ? !tagsOf(v).includes(want) : v !== want) return false;
  }
  const q = f.q.trim().toLowerCase();
  if (q) {
    const hay = [r.title, ...Object.values(m.cells?.[r.id] || {}).map((x) => x?.text || '')].join('\n').toLowerCase();
    if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}
// 只把不符合的行藏起来，不重画整张表（打字搜索时输入框不丢焦点）
function applyFilter(m) {
  if (!page) return;
  const f = filterOf(m);
  let n = 0;
  for (const tr of page.querySelectorAll('.mx-table tbody tr[data-row]')) {
    const r = m.rows.find((x) => x.id === tr.dataset.row);
    const ok = !r || rowMatches(m, r, f);
    tr.hidden = !ok;
    if (ok) n++;
  }
  const cnt = page.querySelector('.mx-fcount');
  if (cnt) cnt.textContent = filterActive(f) ? __`显示 ${n} / ${m.rows.length} 篇` : '';
  page.querySelector('.mx-filterbtn')?.classList.toggle('on', filterActive(f));
  const th = page.querySelector('.mx-docth');
  if (th) th.textContent = filterActive(f) ? __`文献（${n}/${m.rows.length}）` : __`文献（${m.rows.length}）`;
  page.querySelector('.mx-fnone')?.toggleAttribute('hidden', n > 0 || !m.rows.length);
}
// 筛选栏：星标、阅读状态、关键词，每个选项列 / 标签列一个下拉
function filterBar(m) {
  const f = filterOf(m);
  if (!f.open) return null;
  const change = () => { saveFilter(m); applyFilter(m); clear.hidden = !filterActive(f); };
  const star = h('button.btn.small.mx-fstar' + (f.star ? '.on' : ''), { title: __('只显示加了星标的文献'), onclick: () => { f.star = !f.star; star.classList.toggle('on', f.star); star.textContent = f.star ? __('★ 只看星标') : __('☆ 只看星标'); change(); } }, f.star ? __('★ 只看星标') : __('☆ 只看星标'));
  const q = h('input.mx-fq', { type: 'search', placeholder: __('关键词（查标题和所有格子）'), value: f.q, oninput: () => { f.q = q.value; change(); } });
  q.addEventListener('keydown', (e) => e.stopPropagation());
  const st = h('select.mx-fsel', { title: __('阅读状态'), onchange: () => { f.status = st.value; st.classList.toggle('on', !!st.value); change(); } },
    h('option', { value: '' }, __('阅读状态：全部')), ...Object.entries(STATUS).map(([k, label]) => h('option', { value: k, selected: f.status === k }, label)));
  st.classList.toggle('on', !!f.status);
  const colSels = m.columns.filter((c) => c.kind === 'select' || c.kind === 'tags').map((c) => {
    const vals = new Set(c.kind === 'select' ? (c.options || []) : []);
    for (const r of m.rows) { const v = m.cells?.[r.id]?.[c.id]?.text || ''; if (c.kind === 'tags') tagsOf(v).forEach((t) => vals.add(t)); else if (v) vals.add(v); }
    const sel = h('select.mx-fsel', { title: c.name, onchange: () => { f.cols[c.id] = sel.value; sel.classList.toggle('on', !!sel.value); change(); } },
      h('option', { value: '' }, __`${c.name}：全部`),
      ...[...vals].map((v) => h('option', { value: v, selected: f.cols[c.id] === v }, v)),
      h('option', { value: '__filled', selected: f.cols[c.id] === '__filled' }, __('（填了的）')),
      h('option', { value: '__empty', selected: f.cols[c.id] === '__empty' }, __('（空着的）')));
    sel.classList.toggle('on', !!f.cols[c.id]);
    return sel;
  });
  const clear = h('button.link-btn', { hidden: !filterActive(f), onclick: () => { Object.assign(f, { q: '', star: false, status: '', cols: {} }); saveFilter(m); render(); } }, __('清除筛选'));
  return h('div.mx-filter', {}, star, q, st, ...colSels, h('span.mx-fcount.muted.small-text'), clear);
}

bus.on('stars', () => {
  if (!page) return;
  for (const b of page.querySelectorAll('.star-btn')) b._paintStar?.();
  const m = cur();
  if (m && filterOf(m).star) applyFilter(m);
});

function render() {
  bus.emit('matrix:change');
  if (!page) return;
  // 正在某一格里打字：先存下来，重画后把光标放回去（不然重画会把还没存的字丢掉）
  const editing = page.contains(document.activeElement) && document.activeElement.matches?.('.mx-cell') ? document.activeElement : null;
  const keepEdit = editing && { doc: editing.dataset.doc, col: editing.dataset.col };
  if (editing) editing.blur();
  try { if (curId) localStorage.setItem('fr.matrix', curId); } catch {}
  const m = cur();
  const pick = h('select.mx-pick', { onchange: (e) => { if (e.target.value === '__new') { const nm = prompt(__('新矩阵的名字'), __('文献矩阵')); if (nm) { curId = newMatrix(nm).id; saveAll(); } } else curId = e.target.value; render(); } },
    ...data.matrices.map((x) => h('option', { value: x.id, selected: x.id === curId }, `${x.name}（${x.rows.length}）`)), h('option', { value: '__new' }, __('＋ 新建矩阵…')));
  const isDock = page.classList.contains('docked');
  const here = m && app.doc ? curRow(m) : null;
  const head = h('div.mx-head', {},
    isDock ? null : h('button.lib-back', { onclick: () => closeMatrix() }, app.sidebar?.isLibrary ? __('← 返回书库') : app.doc ? __('← 返回阅读') : __('× 关闭')),
    h('span.lib-title', {}, __('文献矩阵')),
    data.matrices.length ? pick : null,
    m && isDock && app.doc ? (here
      ? h('button.btn.small' + (onlyCur ? '.on' : ''), { title: __('只显示正在读的这篇（再点一下显示全部）'), onclick: () => { onlyCur = !onlyCur; setPref('fr.matrixOnlyCur', onlyCur ? '1' : '0'); scrolledFor = null; render(); } }, onlyCur ? __('✓ 只看这篇') : __('只看这篇'))
      : h('button.btn.small.primary', { title: __('把正在读的这篇加进这个矩阵'), onclick: () => { addCurrentDoc(m); scrolledFor = null; render(); } }, __('＋ 加入正在读的这篇'))) : null,
    m && isDock && here ? h('button.btn.small', { title: __('AI 读这篇，把这一行空着的格子填上'), onclick: () => aiFill(m, [here], m.columns) }, __('✨ 填这篇')) : null,
    m && !isDock ? h('button.btn.small', { onclick: () => addDocsMenu(m) }, __('＋ 添加文献')) : null,
    m && !isDock ? h('button.btn.small', { title: m.research ? __`我的研究：${m.research}` : __('写下你的研究问题、对象、数据和方法，AI 填“和我的研究”这一列时会对照着写'), onclick: () => editResearch(m) }, m.research ? __('我的研究 ✓') : __('我的研究…')) : null,
    m ? h('button.btn.small', { onclick: () => addColumn(m) }, __('＋ 列')) : null,
    m && !isDock ? h('button.btn.small.primary.mx-fillbtn', { title: __('让 AI 读每篇的全文，把空着的格子填上（已经有内容的不动）'), onclick: () => aiFill(m, m.rows, m.columns) }, fillCtrl ? __`✨ 填写中 ${fillCtrl.done}/${fillCtrl.total}…` : __('✨ AI 填空白格')) : null,
    fillCtrl ? h('button.btn.small', { onclick: () => { fillCtrl.stop = true; } }, __('停止')) : null,
    m ? h('button.btn.small.mx-filterbtn' + (filterActive(filterOf(m)) ? '.on' : ''), { title: __('只显示符合条件的文献：星标、阅读状态、关键词、某一列的值'), onclick: () => { const f = filterOf(m); f.open = !f.open; saveFilter(m); render(); } }, __('筛选')) : null,
    m ? h('button.btn.small', { title: __('导出的是现在显示的这些行（筛选过就只导出筛选出来的）'), onclick: (e) => exportMenu(m, e.currentTarget) }, __('导出 ▾')) : null,
    m ? h('button.btn.small', { onclick: (e) => matrixMenu(m, e.currentTarget) }, '⋯') : null,
    h('span.mx-spacer'),
    app.doc ? (isDock
      ? h('button.btn.small', { title: __('整页看表格（看全表、整理列）'), onclick: () => setDocked(false) }, __('⤢ 整页'))
      : h('button.btn.small', { title: __('把表格放到文献下面：一边读一边填，换文献也不关'), onclick: () => setDocked(true) }, __('⬓ 边读边填'))) : null,
    isDock ? h('button.icon-btn.small', { title: __('关闭文献矩阵'), html: icon('close'), onclick: () => closeMatrix() }) : null);
  const grip = isDock ? dockGrip() : null;
  if (!m) {
    page.replaceChildren(...[grip, head].filter(Boolean), h('div.mx-empty', {},
      h('h3', {}, __('文献矩阵')),
      h('p', {}, __('每篇文献一行，列是研究问题、理论、方法、数据、主要发现、局限……读完一批文献后一眼就能比较，写文献综述时直接用。')),
      h('p', {}, __('AI 可以读全文先填一版，你再改。')),
      h('button.btn.primary', { onclick: () => { curId = newMatrix(__('文献矩阵')).id; saveAll(); render(); } }, __('新建一个矩阵')),
      h('p.muted.small-text', {}, __('也可以在书库里 ⌘ 点选几篇，选“加入文献矩阵…”。'))));
    return;
  }
  const table = h('table.mx-table');
  const thead = h('tr', {}, h('th.mx-ordth', { title: __('排序：拖 ⠿ 上下移动一行，点数字直接改位置') }, '#'), h('th.mx-docth', {}, __`文献（${m.rows.length}）`), ...m.columns.map((c) => {
    const th = h(`th.mx-colth${c.kind ? `.k-${c.kind}` : ''}`, { title: __`${c.hint || ''}${c.hint ? '\n' : ''}（按住列名左右拖，可以换位置）`, 'data-col': c.id },
      h('div.mx-th', {}, h('span.mx-grip', {}, '⠿'), h('span.mx-thname', {}, c.name), h('button.mx-mini', { title: __('这一列：排序、改名、改说明、AI 填这一列、删除'), onclick: (e) => columnMenu(m, c, e.currentTarget) }, '▾')));
    colDrag(m, th, c);
    return th;
  }));
  table.append(h('thead', {}, thead));
  const tbody = h('tbody');
  const docCells = [];
  const shown = isDock && onlyCur && here ? [here] : m.rows;
  shown.forEach((r) => { const ri = m.rows.indexOf(r);
    const docCell = h('td.mx-doc', {},
      starButton(r.id, { cls: '.mx-star' }),
      h('div.mx-doctitle', { title: __('打开这篇：表格会停在文献下面，可以一边读一边填\n右键：在新标签页 / 新窗口打开、改名…'), oncontextmenu: (e) => { e.preventDefault(); import('./localfiles.js').then((lf) => lf.localDocMenu(e, r)); }, onclick: () => { if (r === here) { setDocked(true); return; } docked = true; setPref('fr.matrixDock', '1'); openDocById(r.id, r); } }, r.title || r.id),
      h('div.meta.rs-bib', {}, ''),
      h('div.mx-rowacts', {},
        h('button.mx-mini', { title: __('AI 读这篇，把这一行空着的格子填上'), onclick: () => aiFill(m, [r], m.columns) }, __('✨ 填这行')),
        h('button.mx-mini', { title: __('从矩阵里移除这篇（文献本身不动）'), onclick: () => { if (!confirm(__`从矩阵里移除《${r.title}》？`)) return; m.rows = m.rows.filter((x) => x !== r); delete m.cells[r.id]; saveAll(); render(); } }, __('移除'))));
    docCell._doc = r;
    docCells.push(docCell);
    const tr = h('tr' + (r === here ? '.mx-cur' : ''), { 'data-row': r.id }, ordCell(m, r, ri), docCell, ...m.columns.map((c) => cellEl(m, r, c)));
    rowDrag(m, tr, r);
    tbody.append(tr);
  });
  table.append(tbody);
  // 重画整张表时记住滚到哪了（改一格、排序、拖列之后不跳回表头）
  const old = page.querySelector('.mx-scroll'), keep = old ? [old.scrollTop, old.scrollLeft] : null;
  page.replaceChildren(...[grip, head, filterBar(m), isDock ? null : draftsBanner(m)].filter(Boolean), m.rows.length ? h('div.mx-scroll', {}, table, h('div.mx-fnone.muted', { hidden: true }, __('没有符合筛选条件的文献'))) : h('div.mx-empty', {},
    h('p', {}, __('这个矩阵还没有文献。')),
    h('button.btn.primary', { onclick: () => addDocsMenu(m) }, __('＋ 添加文献')),
    h('p.muted.small-text', {}, __('也可以在书库里 ⌘ 点选几篇，选“加入文献矩阵…”。'))));
  const sc = page.querySelector('.mx-scroll');
  if (sc && keep) { sc.scrollTop = keep[0]; sc.scrollLeft = keep[1]; }
  // 边读边填：换到一篇新文献时，把它那一行滚到眼前
  if (sc && isDock && here && scrolledFor !== app.doc.id) {
    scrolledFor = app.doc.id;
    const tr = sc.querySelector('tr.mx-cur');
    if (tr) sc.scrollTop = Math.max(0, tr.offsetTop - sc.querySelector('thead').offsetHeight - 4);
  }
  fillDocMeta(docCells);
  applyFilter(m);
  if (keepEdit) {
    const el = page.querySelector(`.mx-cell[data-doc="${CSS.escape(keepEdit.doc)}"][data-col="${CSS.escape(keepEdit.col)}"]`);
    if (el) { el.focus(); const sel = getSelection(); sel.selectAllChildren(el); sel.collapseToEnd(); }
  }
  // 星标、阅读状态是另外读的：读到了再筛一次
  if (filterActive(filterOf(m))) Promise.all([starsReady(), statusReady()]).then(() => { if (cur() === m) applyFilter(m); });
}

// 清空一格（留记号，免得整份保存时被旧副本带回来）
function clearCell(m, docId, colId) {
  if (!m.cells?.[docId]?.[colId]) return;
  m.cells[docId][colId] = { text: '', t: Date.now() };
}
function setCell(m, r, c, text) {
  m.cells ??= {};
  m.cells[r.id] ??= {};
  const t = Date.now();
  m.cells[r.id][c.id] = text ? { text, ai: false, t } : { text: '', t };
  m.updated = t;
  return api('/api/matrix', { method: 'PATCH', json: { id: m.id, doc: r.id, col: c.id, text, ai: false, t } }).catch((e) => toast(__`保存失败：${e.message}`, { error: true }));
}

// 下拉选项格：点一下选；选项外的可以自己填
function selectCell(m, r, c) {
  const v = m.cells?.[r.id]?.[c.id]?.text || '';
  const idx = (c.options || []).indexOf(v);
  const btn = h(`button.mx-opt${v ? '' : '.unset'}${c.key ? `.p-${c.key}` : ''}`, { 'data-doc': r.id, 'data-col': c.id, 'data-i': idx, title: c.hint || '' }, v || '—');
  btn.addEventListener('click', async () => {
    const { menuAt } = await import('./cite.js');
    const rect = btn.getBoundingClientRect();
    const pick = (t) => { setCell(m, r, c, t); btn.textContent = t || '—'; btn.classList.toggle('unset', !t); btn.dataset.i = (c.options || []).indexOf(t); };
    menuAt(rect.left, rect.bottom + 4, [
      ...(c.options || []).map((o) => [`${o === v ? '✓ ' : '　'}${o}`, () => pick(o)]),
      [__('　自己填…'), () => { const t = prompt(c.name, v); if (t != null) pick(t.trim()); }],
      v ? [__('　清空'), () => pick('')] : null,
    ].filter(Boolean));
  });
  return h('td.mx-td.mx-seltd', {}, btn);
}

// 标签格：平时显示成小标签，点一下变成可以编辑的文字
function tagsCell(m, r, c) {
  const td = h('td.mx-td.mx-tagtd');
  const v = () => m.cells?.[r.id]?.[c.id]?.text || '';
  const view = () => {
    const tags = tagsOf(v());
    const box = h('div.mx-tags', { 'data-doc': r.id, 'data-col': c.id, tabIndex: 0, title: c.hint || '', onclick: edit, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); edit(); } } },
      ...(tags.length ? tags.map((t) => h('span.mx-tag', {}, t)) : [h('span.mx-tagph', {}, __('＋ 标签'))]));
    td.replaceChildren(box);
  };
  const edit = () => {
    const ed = h('div.mx-cell', { contentEditable: 'true', spellcheck: false, 'data-doc': r.id, 'data-col': c.id });
    ed.textContent = v();
    ed.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); ed.blur(); } });
    ed.addEventListener('blur', () => {
      const text = tagsOf(ed.innerText).join('; ');
      if (text !== v()) setCell(m, r, c, text);
      view();
    });
    td.replaceChildren(ed);
    ed.focus();
    getSelection().selectAllChildren(ed); getSelection().collapseToEnd();
  };
  view();
  return td;
}

function cellEl(m, r, c) {
  if (c.kind === 'select') return selectCell(m, r, c);
  if (c.kind === 'tags') return tagsCell(m, r, c);
  const v = m.cells?.[r.id]?.[c.id];
  const ed = h(`div.mx-cell${v?.ai ? '.ai' : ''}`, { contentEditable: 'true', spellcheck: false, 'data-doc': r.id, 'data-col': c.id, title: v?.ai ? __('AI 写的（改过就算你的）') : c.hint || '' });
  ed.textContent = v?.text || '';
  ed.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') ed.blur(); });
  ed.addEventListener('blur', () => {
    const text = ed.innerText.trim();
    const old = m.cells?.[r.id]?.[c.id];
    if ((old?.text || '') === text) return;
    ed.classList.remove('ai');
    setCell(m, r, c, text);
  });
  // 每格右上角的 ✨：AI 重写这一格（可以写要求，比如“更具体”“只写方法”“写成英文”）
  const spark = skipAI(c) ? null : h('button.mx-cellai', { title: __('AI 重写这一格'), onclick: (e) => { e.stopPropagation(); cellMenu(m, r, c, e.currentTarget); } }, '✨');
  return h('td.mx-td', {}, ed, spark);
}

// ---------- 排序列、拖动行和列 ----------
function ordCell(m, r, i) {
  const num = h('button.mx-ordnum', { title: __('点一下输入新位置'), onclick: () => {
    const t = prompt(__`把《${(r.title || '').slice(0, 40)}》移到第几行？（1～${m.rows.length}）`, String(i + 1));
    const n = Number.parseInt(t, 10);
    if (!Number.isFinite(n)) return;
    moveRow(m, r, Math.max(0, Math.min(m.rows.length - 1, n - 1)));
  } }, String(i + 1));
  return h('td.mx-ord', {}, h('span.mx-rowgrip', { title: __('按住上下拖动这一行') }, '⠿'), num);
}
function moveRow(m, r, to) {
  const from = m.rows.indexOf(r);
  if (from < 0 || from === to) return;
  m.rows.splice(from, 1);
  m.rows.splice(to, 0, r);
  m.updated = Date.now();
  saveAll(); render();
}
function moveCol(m, c, to) {
  const from = m.columns.indexOf(c);
  if (from < 0 || from === to) return;
  m.columns.splice(from, 1);
  m.columns.splice(to, 0, c);
  m.updated = Date.now();
  saveAll(); render();
}
// 拖动行、列时标出落点
const clearDrop = () => page?.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
// 行：按住 ⠿ 上下拖（格子里还要选字、编辑，所以只认这个把手）。用指针事件自己算落点：
// 行很高、表格要滚动时也能拖到很远的地方——拖到表格上下边缘会自动滚
function rowDrag(m, tr, r) {
  const grip = tr.querySelector('.mx-rowgrip');
  let target = null, after = false, lastY = 0, raf = 0, sc = null;
  const pickTarget = (y) => {
    const rows = [...tr.parentElement.querySelectorAll('tr[data-row]')].filter((x) => !x.hidden);
    clearDrop();
    target = null;
    for (const x of rows) {
      const b = x.getBoundingClientRect();
      if (y < b.top + b.height / 2) { target = x; after = false; break; }
    }
    if (!target && rows.length) { target = rows[rows.length - 1]; after = true; }
    if (target === tr) { target = null; return; }
    target?.classList.add(after ? 'drop-after' : 'drop-before');
  };
  const tick = () => {
    if (!sc) return;
    const b = sc.getBoundingClientRect(), head = sc.querySelector('thead')?.offsetHeight || 0, edge = 48;
    const top = b.top + head;
    const v = lastY < top + edge ? -Math.ceil((top + edge - lastY) / 3) : lastY > b.bottom - edge ? Math.ceil((lastY - (b.bottom - edge)) / 3) : 0;
    if (v) { sc.scrollTop += v; pickTarget(lastY); }
    raf = requestAnimationFrame(tick);
  };
  dragGrip(grip, {
    start: (e) => {
      sc = tr.closest('.mx-scroll');
      tr.classList.add('dragging');
      document.body.classList.add('mx-rowdragging');
      lastY = e.clientY;
      raf = requestAnimationFrame(tick);
    },
    move: (ev) => { lastY = ev.clientY; pickTarget(ev.clientY); },
    end: () => {
      cancelAnimationFrame(raf);
      sc = null;
      tr.classList.remove('dragging');
      document.body.classList.remove('mx-rowdragging');
      clearDrop();
      const t = target && m.rows.find((x) => x.id === target.dataset.row);
      target = null;
      if (!t || t === r) return;
      const rest = m.rows.filter((x) => x !== r);
      moveRow(m, r, rest.indexOf(t) + (after ? 1 : 0));
    },
  });
}
// 列：按住列头左右拖。和行一样用指针事件自己算落点：列很多、表格要横向滚动时，
// 拖到表格左右边缘会自动滚，能拖到很远的列（浏览器自带的拖放在这里几乎滚不动）
function colDrag(m, th, c) {
  th.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, input, select, textarea')) return;
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    let on = false, target = null, after = false, lastX = x0, raf = 0, sc = null;
    const mark = () => {
      clearDrop();
      if (!target) return;
      const cls = after ? 'drop-after' : 'drop-before';
      target.classList.add(cls);
      const i = [...target.parentElement.children].indexOf(target);
      page.querySelectorAll(`.mx-table tbody tr > :nth-child(${i + 1})`).forEach((td) => td.classList.add(cls));
    };
    const pickTarget = (x) => {
      const ths = [...th.parentElement.querySelectorAll('th.mx-colth')];
      target = null;
      for (const t of ths) {
        const b = t.getBoundingClientRect();
        if (x < b.left + b.width / 2) { target = t; after = false; break; }
      }
      if (!target && ths.length) { target = ths[ths.length - 1]; after = true; }
      if (target === th) target = null;
      mark();
    };
    const tick = () => {
      if (!sc) return;
      const b = sc.getBoundingClientRect(), edge = 60;
      const fixed = (th.parentElement.querySelector('.mx-docth')?.getBoundingClientRect().right || b.left);
      const left = Math.max(b.left, fixed);
      const v = lastX < left + edge ? -Math.ceil((left + edge - lastX) / 3) : lastX > b.right - edge ? Math.ceil((lastX - (b.right - edge)) / 3) : 0;
      if (v) { sc.scrollLeft += v; pickTarget(lastX); }
      raf = requestAnimationFrame(tick);
    };
    const begin = () => {
      on = true;
      sc = th.closest('.mx-scroll');
      th.classList.add('dragging');
      document.body.classList.add('mx-rowdragging');
      raf = requestAnimationFrame(tick);
    };
    const onMove = (ev) => {
      if (ev.buttons === 0) return finish();
      lastX = ev.clientX;
      if (!on) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return; begin(); }
      pickTarget(ev.clientX);
    };
    const finish = () => {
      th.removeEventListener('pointermove', onMove);
      for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) th.removeEventListener(t, finish);
      window.removeEventListener('blur', finish);
      try { th.releasePointerCapture(e.pointerId); } catch {}
      if (!on) return;
      on = false;
      cancelAnimationFrame(raf);
      sc = null;
      th.classList.remove('dragging');
      document.body.classList.remove('mx-rowdragging');
      clearDrop();
      const t = target && m.columns.find((x) => x.id === target.dataset.col);
      target = null;
      if (!t || t === c) return;
      const rest = m.columns.filter((x) => x !== c);
      moveCol(m, c, rest.indexOf(t) + (after ? 1 : 0));
    };
    try { th.setPointerCapture(e.pointerId); } catch {}
    th.addEventListener('pointermove', onMove);
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) th.addEventListener(t, finish);
    window.addEventListener('blur', finish);
  });
}
// 按某一列排序（会改变行的顺序；之后还可以手动拖）
function sortBy(m, c, dir) {
  const key = (r) => {
    const t = m.cells?.[r.id]?.[c.id]?.text || '';
    if (c.kind === 'select') { const i = (c.options || []).indexOf(t); return t ? (i < 0 ? 900 : i) : 999; }
    return t;
  };
  const empty = (r) => !(m.cells?.[r.id]?.[c.id]?.text);
  m.rows = m.rows.map((r, i) => [r, i]).sort(([a, ia], [b, ib]) => {
    if (empty(a) !== empty(b)) return empty(a) ? 1 : -1; // 空格子总在最后
    const ka = key(a), kb = key(b);
    const d = typeof ka === 'number' ? ka - kb : String(ka).localeCompare(String(kb), 'zh');
    return (d * dir) || ia - ib;
  }).map(([r]) => r);
  m.updated = Date.now();
  saveAll(); render();
}

async function cellMenu(m, r, c, anchor) {
  const { menuAt } = await import('./cite.js');
  const rect = anchor.getBoundingClientRect();
  const cur = m.cells?.[r.id]?.[c.id];
  const mine = cur && !cur.ai;
  const redo = async (instruction, keepOld) => {
    if (fillCtrl) { toast(__('正在填写别的格子，等它完成（或点“停止”）')); return; }
    const previous = keepOld && cur?.text ? cur.text : '';
    if (mine && !keepOld && !confirm(__('这一格是你自己写 / 改过的，确定让 AI 重写吗？'))) return;
    clearCell(m, r.id, c.id);
    const el = page?.querySelector(`.mx-cell[data-doc="${CSS.escape(r.id)}"][data-col="${c.id}"]`);
    el?.classList.add('busy');
    await aiFill(m, [r], [c], { instruction, previous, restore: cur });
  };
  menuAt(rect.left - 200, rect.bottom + 4, [
    [__('✨ AI 重写这一格'), () => redo('', false)],
    [__('✨ 按我的要求改写…'), () => {
      const ta = h('textarea.cite-input', { rows: 3, placeholder: __('比如：写得更具体，带上样本量和效应大小 / 只写识别策略 / 缩短成一句话 / 写成英文 / 侧重和我研究的数据有什么不同') });
      const keep = h('input', { type: 'checkbox', checked: Boolean(cur?.text) });
      dialog(__`改写：${c.name} ·《${r.title.slice(0, 30)}》`, h('div.cite-form', {}, ta,
        cur?.text ? h('label.cite-line', {}, keep, h('span', {}, __('在现在这格内容的基础上改（不勾 = 重新读全文写）'))) : null), [
        [__('取消')],
        [__('改写'), () => { if (!ta.value.trim()) return false; redo(ta.value.trim(), keep.checked && Boolean(cur?.text)); return true; }, true],
      ]);
    }],
    cur?.text ? [__('清空这一格'), () => {
      setCell(m, r, c, '');
      render();
    }] : null,
  ].filter(Boolean));
}

// ---------- 我的研究 ----------
// 返回 true = 保存了；false = 取消
function editResearch(m) {
  return new Promise((resolve) => {
    const ta = h('textarea.cite-input', { rows: 7, placeholder: __('比如：\n研究问题：法国戏剧演员以前的合作网络（人数、中心性）是否影响他们第二年和新导演合作的机会。\n对象和数据：法国剧院 2000–2020 年的演出名单，构建演员—导演合作网络。\n方法：网络分析 + 面板 logit。\n关心的理论：弱关系、结构洞、项目制劳动力市场。') }, m.research || '');
    const also = h('input', { type: 'checkbox', checked: true });
    dialog(__`我的研究 · ${m.name}`, h('div.cite-form', {},
      h('div.muted.small-text', {}, __('AI 填“和我的研究”这一列时会对照这段话，写清楚每篇文献对你的研究有什么用：哪里可以借鉴、对比或反驳。写得越具体（问题、对象、数据、方法、理论），AI 写得越有用。')),
      ta,
      h('label.cite-line', {}, also, h('span', {}, __('作为以后新建矩阵的默认值')))), [
      [__('取消'), () => resolve(false)],
      [__('保存'), () => {
        const changed = ta.value.trim() !== (m.research || '');
        m.research = ta.value.trim();
        if (also.checked) { try { localStorage.setItem('fr.myResearch', m.research); } catch {} }
        saveAll(); render();
        resolve(true);
        const cols = m.columns.filter((c) => isMine(c) && !skipAI(c) && m.rows.some((row) => m.cells?.[row.id]?.[c.id]?.ai));
        if (changed && cols.length) setTimeout(() => rewriteColumns(m, cols, __('“我的研究”改好了。')), 50);
        return true;
      }, true],
    ]);
  });
}

// 按新的说明 / 新的“我的研究”重写：只清掉 AI 写的格子再填，你自己改过的不动
async function rewriteColumns(m, cols, lead = '') {
  const n = cols.reduce((k, c) => k + m.rows.filter((row) => m.cells?.[row.id]?.[c.id]?.ai).length, 0);
  const names = cols.map((c) => `“${c.name}”`).join('、');
  if (n && !confirm(__`${lead}要按新的要求重写${names}里 ${n} 个 AI 写的格子吗？（你自己改过的格子不动）`)) return;
  for (const c of cols) for (const row of m.rows) if (m.cells?.[row.id]?.[c.id]?.ai) clearCell(m, row.id, c.id);
  await saveAll();
  render();
  aiFill(m, m.rows, cols);
}

// ---------- 列 ----------
function addColumn(m) {
  const name = h('input.cite-input', { placeholder: __('列名，比如“因变量”“国家”“引用的理论家”') });
  const hint = h('textarea.cite-input', { rows: 2, placeholder: __('给 AI 的说明：这一列要写什么（可以不填）') });
  const kind = h('select.cite-input', {}, h('option', { value: '' }, __('文字（AI 可以填）')), h('option', { value: 'select' }, __('下拉选项（自己选，比如优先级）')), h('option', { value: 'tags' }, __('标签（逗号分隔，自己填）')));
  const opts = h('textarea.cite-input', { rows: 4, placeholder: __('选项，一行一个'), hidden: true });
  kind.addEventListener('change', () => { opts.hidden = kind.value !== 'select'; });
  dialog(__('添加一列'), h('div.cite-form', {}, name, kind, opts, hint), [[__('取消')], [__('添加'), () => {
    if (!name.value.trim()) return false;
    const col = { id: uid('c'), name: name.value.trim(), hint: hint.value.trim() };
    if (kind.value) Object.assign(col, { kind: kind.value, noAI: true });
    if (kind.value === 'select') col.options = opts.value.split('\n').map((x) => x.trim()).filter(Boolean);
    m.columns.push(col);
    saveAll(); render();
    showNewColumn(col);
    return true;
  }, true]]);
}
// 新加的列在最右边：表格滚过去，闪一下，让人看见加在哪了
function showNewColumn(col) {
  const th = page?.querySelector(`th.mx-colth[data-col="${CSS.escape(col.id)}"]`);
  if (!th) return;
  const sc = th.closest('.mx-scroll');
  if (sc) sc.scrollTo({ left: sc.scrollWidth, behavior: 'smooth' });
  const i = [...th.parentElement.children].indexOf(th);
  const els = [th, ...page.querySelectorAll(`.mx-table tbody tr > :nth-child(${i + 1})`)];
  els.forEach((el) => el.classList.add('mx-justadded'));
  setTimeout(() => els.forEach((el) => el.classList.remove('mx-justadded')), 1600);
}
async function columnMenu(m, c, anchor) {
  const { menuAt } = await import('./cite.js');
  const r = anchor.getBoundingClientRect();
  const i = m.columns.indexOf(c);
  const ai = !skipAI(c);
  menuAt(r.left, r.bottom + 4, [
    [c.kind === 'select' ? __('按这一列排序（选项顺序）') : __('按这一列排序（A→Z）'), () => sortBy(m, c, 1)],
    [c.kind === 'select' ? __('按这一列倒序') : __('按这一列排序（Z→A）'), () => sortBy(m, c, -1)],
    c.kind === 'select' ? [__('编辑选项…'), () => {
      const ta = h('textarea.cite-input', { rows: 6 }, (c.options || []).join('\n'));
      dialog(__`“${c.name}”的选项`, h('div.cite-form', {}, h('div.muted.small-text', {}, __('一行一个，排在前面的排序时在前。已经选了的格子不受影响。')), ta), [[__('取消')], [__('保存'), () => { c.options = ta.value.split('\n').map((x) => x.trim()).filter(Boolean); saveAll(); render(); return true; }, true]]);
    }] : null,
    ai ? [__('✨ AI 填这一列（空着的格子）'), () => aiFill(m, m.rows, [c])] : null,
    ai ? [__('✨ AI 重写这一列（AI 写的都重写，你改过的保留）'), () => rewriteColumns(m, [c])] : null,
    ai ? [__`${isMine(c) ? '✓ ' : ''}这一列对照“我的研究”来写`, () => { c.mine = !isMine(c); if (!c.mine && /我的(研究|论文|课题)/.test(c.name)) toast(__('列名里有“我的研究”，仍会对照；要取消请改个列名')); saveAll(); render(); }] : null,
    ai ? [__('编辑“我的研究”…'), () => editResearch(m)] : null,
    [__('改名 / 改说明…'), () => {
      const name = h('input.cite-input', { value: c.name });
      const hint = h('textarea.cite-input', { rows: 3 }, c.hint || '');
      dialog(__('这一列'), h('div.cite-form', {}, name, h('div.muted.small-text', {}, __('给 AI 的说明（这一列要写什么）')), hint), [[__('取消')], [__('保存'), () => {
        const changed = hint.value.trim() !== (c.hint || '');
        c.name = name.value.trim() || c.name; c.hint = hint.value.trim(); saveAll(); render();
        if (changed && !skipAI(c) && m.rows.some((row) => m.cells?.[row.id]?.[c.id]?.ai)) setTimeout(() => rewriteColumns(m, [c], __('说明改好了。')), 50);
        return true;
      }, true]]);
    }],
    i > 0 ? [__('左移'), () => { m.columns.splice(i, 1); m.columns.splice(i - 1, 0, c); saveAll(); render(); }] : null,
    i < m.columns.length - 1 ? [__('右移'), () => { m.columns.splice(i, 1); m.columns.splice(i + 1, 0, c); saveAll(); render(); }] : null,
    ai ? [__('清空这一列 AI 写的内容'), () => { for (const row of m.rows) if (m.cells[row.id]?.[c.id]?.ai) clearCell(m, row.id, c.id); saveAll(); render(); }] : null,
    [ai ? __('AI 填写时跳过这一列（只自己填）') : __('让 AI 也填这一列'), () => { c.noAI = ai; saveAll(); render(); }],
    [__('删除这一列'), () => { if (!confirm(__`删除“${c.name}”这一列和里面的内容？`)) return; m.columns.splice(i, 1); for (const k of Object.keys(m.cells)) delete m.cells[k][c.id]; saveAll(); render(); }],
  ].filter(Boolean));
}

async function matrixMenu(m, anchor) {
  const { menuAt } = await import('./cite.js');
  const r = anchor.getBoundingClientRect();
  menuAt(r.right - 240, r.bottom + 4, [
    [__('改名…'), () => { const n = prompt(__('矩阵的名字'), m.name); if (n) { m.name = n; saveAll(); render(); } }],
    [__('复制这些文献的参考文献'), () => import('./cite.js').then((c) => c.copyBibliography(m.rows, { title: m.name }))],
    [__('清空所有 AI 写的格子'), () => { if (!confirm(__('清空所有浅色底（AI 写的、你没改过）的格子？'))) return; for (const k of Object.keys(m.cells)) for (const c of Object.keys(m.cells[k])) if (m.cells[k][c].ai) clearCell(m, k, c); saveAll(); render(); }],
    [__('删除这个矩阵'), () => { if (!confirm(__`删除矩阵“${m.name}”？（文献本身不动）`)) return; data.matrices = data.matrices.filter((x) => x !== m); curId = data.matrices[0]?.id || null; saveAll(); render(); }],
  ]);
}

// 添加文献：当前这篇、最近阅读、某个阅读器分类
async function addDocsMenu(m) {
  await library.ready;
  const recent = await api('/api/recent').catch(() => []);
  const chosen = new Map();
  const list = h('div.ai-pick-list');
  const filter = h('input.cite-input', { placeholder: __('筛选') });
  const docs = new Map();
  if (app.doc) docs.set(app.doc.id, { id: app.doc.id, title: app.doc.title, path: app.doc.path, zoteroKey: app.doc.zotero?.key, zoteroLib: app.doc.zotero?.lib, sub: __('当前文献') });
  for (const r of recent) if (!docs.has(r.id)) docs.set(r.id, { ...r, sub: __('最近阅读') });
  for (const [id, d] of Object.entries(library.data.docs || {})) if (!docs.has(id)) docs.set(id, { id, ...d, sub: library.docCategories(id).map((c) => library.category(c)?.name).filter(Boolean).join('、') });
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    list.replaceChildren(...[...docs.values()].filter((d) => !m.rows.some((r) => r.id === d.id)).filter((d) => !q || `${d.title} ${d.sub}`.toLowerCase().includes(q)).slice(0, 300).map((d) => {
      const cb = h('input', { type: 'checkbox', checked: chosen.has(d.id), onchange: () => { cb.checked ? chosen.set(d.id, d) : chosen.delete(d.id); } });
      return h('label.ai-pick', {}, cb, h('span.ai-pick-title', {}, stripTags(d.title || d.id)), d.sub ? h('span.muted.small-text', {}, d.sub) : null);
    }));
  };
  filter.addEventListener('input', draw);
  const catBtns = library.categories.slice(0, 40).map((c) => h('button.chip', { onclick: () => {
    const walk = (nid) => library.childNodes(nid).forEach((n) => { if (n.kind === 'doc') chosen.set(n.ref, { id: n.ref, ...library.data.docs[n.ref] }); walk(n.id); });
    walk(library.catNode(c.id)?.id); draw();
  } }, `＋ ${c.name}`));
  draw();
  const d = dialog(__`添加文献到“${m.name}”`, h('div.cite-form', {}, filter, catBtns.length ? h('div.db-buttons', {}, h('span.muted.small-text', {}, __('整个阅读器分类：')), ...catBtns) : null, list), [[__('取消')], [__('添加'), async () => {
    for (const x of chosen.values()) if (!m.rows.some((r) => r.id === x.id)) m.rows.push({ id: x.id, title: stripTags(x.title || ''), path: x.path || null, zoteroKey: x.zoteroKey || null, zoteroLib: x.zoteroLib || null });
    await saveAll(); render();
    return true;
  }, true]]);
  d.box.classList.add('lf-dialog-wide');
}

// ---------- AI 填写 ----------
// opts：instruction 额外要求；previous 在原来这段的基础上改；restore 失败时放回原来的内容
async function aiFill(m, rows, cols, opts = {}) {
  if (fillCtrl) { toast(__('正在填写，等这一轮完成（或点“停止”）')); return; }
  cols = cols.filter((c) => !skipAI(c)); // 优先级、全文状态、分析标签这些是你自己的判断，AI 不填
  if (!cols.length) { toast(__('这些列设成了只自己填（列菜单里可以改成让 AI 也填）')); return; }
  // 要对照“我的研究”的列，没写说明就先问；不写的话这几列跳过（不让 AI 瞎猜）
  if (cols.some(isMine) && !m.research) {
    const ok = await editResearch(m);
    if (!ok || !m.research) {
      cols = cols.filter((c) => !isMine(c));
      if (!cols.length) return;
      toast(__('没写“我的研究”，“和我的研究”这一列先跳过'));
    }
  }
  const jobs = rows.filter((r) => cols.some((c) => !m.cells?.[r.id]?.[c.id]?.text));
  if (!jobs.length) { toast(__('这些格子都已经有内容了（要重写，先在列菜单里清空 AI 写的内容）')); return; }
  fillCtrl = { stop: false, done: 0, total: jobs.length };
  render();
  const { streamAI } = await import('./ai.js');
  const { docText } = await import('./doctext.js');
  const metas = await docMetas(jobs.map((r) => r.id));
  let failed = 0;
  const work = async (r, i) => {
    if (fillCtrl.stop) return;
    const need = cols.filter((c) => !m.cells?.[r.id]?.[c.id]?.text);
    try {
      const t = await docText(r, { limit: 70000 });
      const meta = metas[i] || {};
      const spec = need.map((c, k) => `${k + 1}. "${c.id}"：${c.name}${isMine(c) ? __('【对照下面“我的研究”来写】') : ''}${c.hint ? `\n   写法（必须照做）：${c.hint}` : ''}`).join('\n');
      const mine = need.some(isMine) && m.research ? __`\n我的研究（填【对照我的研究】的格子时用；要具体说这篇对我的研究问题、数据、方法或理论有什么用，哪里可以借鉴、对比或反驳，不要泛泛而谈）：\n${m.research}\n` : '';
      const prompt = `请读下面这篇文献，为文献矩阵填写这些格子：
${spec}
${mine}
要求：
- 写了“写法”的格子，严格按写法来（内容、格式、长度、语言都以写法为准，和下面的通用要求冲突时听写法的）。
- 其余格子：用${S.replyLang || '简体中文'}写，每格 1～3 句，具体、可比较（写清楚变量、样本、方法名、效应方向和关键数字），不要空话。
- 能找到依据的地方在句末注明页码，如（p. 12）（写法里另有要求的除外）。原文没有提到的写“未提及”。
- 只输出 JSON 对象，键用上面引号里的 id：{"${need[0].id}": "…"}${opts.instruction ? `\n\n这次的额外要求（优先遵守）：${opts.instruction}` : ''}${opts.previous ? `\n\n这一格原来写的是（在它的基础上按要求改写，保留对的内容和页码）：\n${opts.previous}` : ''}

文献：《${r.title}》${[meta.creators, meta.year, stripTags(meta.journal || '')].filter(Boolean).join('，')}
<全文>
${t.text}${t.truncated ? '\n……（后文已截断）' : ''}
</全文>`;
      let text = '';
      await streamAI({
        model: S.aiModel, effort: 'low', maxTokens: 2500,
        system: '你是严谨的学术研究助理，帮研究生做文献综述的文献矩阵。只依据给出的全文，不编造。只输出要求的 JSON。',
        messages: [{ role: 'user', content: prompt }],
        onEvent: (ev) => { if (ev.type === 'text') text += ev.text; else if (ev.type === 'error') throw new Error(ev.text); },
      });
      const j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      m.cells ??= {};
      m.cells[r.id] ??= {};
      for (const c of need) {
        const v = String(j[c.id] ?? '').trim();
        if (v && !m.cells[r.id][c.id]?.text) {
          const t = Date.now();
          m.cells[r.id][c.id] = { text: v, ai: true, t };
          await api('/api/matrix', { method: 'PATCH', json: { id: m.id, doc: r.id, col: c.id, text: v, ai: true, t } }).catch(() => {});
        }
      }
    } catch (e) {
      failed++;
      // 单格改写失败：放回原来的内容
      if (opts.restore && need.length === 1) { m.cells ??= {}; m.cells[r.id] ??= {}; m.cells[r.id][need[0].id] = { ...opts.restore, t: Date.now() }; api('/api/matrix', { method: 'PATCH', json: { id: m.id, doc: r.id, col: need[0].id, text: opts.restore.text, ai: !!opts.restore.ai, t: Date.now() } }).catch(() => {}); }
      console.warn('matrix fill', r.title, e);
      if (failed === 1) toast(__`《${r.title.slice(0, 30)}》没填上：${e.message}`, { error: true, timeout: 6000 });
    } finally {
      fillCtrl.done++;
      // 只更新进度和这一行刚填的格子，不整张表重画（你正在改的格子不会被打断）
      const btn = page?.querySelector('.mx-fillbtn');
      if (btn) btn.textContent = __`✨ 填写中 ${fillCtrl.done}/${fillCtrl.total}…`;
      for (const c of need) {
        const v = m.cells?.[r.id]?.[c.id];
        const el = page?.querySelector(`.mx-cell[data-doc="${CSS.escape(r.id)}"][data-col="${c.id}"]`);
        if (el && v?.ai && document.activeElement !== el) { el.textContent = v.text; el.classList.add('ai'); }
      }
      bus.emit('matrix:change', { doc: r.id });
    }
  };
  // 一次两篇
  let next = 0;
  await Promise.all([0, 1].map(async () => { while (next < jobs.length && !fillCtrl.stop) { const i = next++; await work(jobs[i], i); } }));
  const stopped = fillCtrl.stop;
  fillCtrl = null;
  render();
  toast(stopped ? __('已停止') : __`AI 填好了 ${jobs.length - failed} 篇${failed ? __`，${failed} 篇没填上（扫描版要先识别文字）` : ''}；浅色底的格子是 AI 写的，请核对`, { timeout: 6000 });
}

// ---------- 导出 ----------
async function exportMenu(m, anchor) {
  const { menuAt, copyRich } = await import('./cite.js');
  const rows = m.rows.filter((r) => rowMatches(m, r)); // 筛选过：只导出显示的
  const metas = await docMetas(rows.map((r) => r.id));
  const label = (r, i) => { const x = metas[i] || {}; const who = [x.creators, x.year].filter(Boolean).join(', '); return `${r.title}${who ? ` (${who})` : ''}`; };
  const grid = () => [[__('文献'), ...m.columns.map((c) => c.name)], ...rows.map((r, i) => [label(r, i), ...m.columns.map((c) => m.cells?.[r.id]?.[c.id]?.text || '')])];
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const r = anchor.getBoundingClientRect();
  menuAt(r.left, r.bottom + 4, [
    [__('复制为表格（粘贴到 Word / Excel）'), async () => {
      const g = grid();
      const html = `<table border="1" style="border-collapse:collapse"><thead><tr>${g[0].map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${g.slice(1).map((row) => `<tr>${row.map((x) => `<td>${esc(x).replace(/\n/g, '<br>')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      await copyRich(html, g.map((row) => row.map((x) => x.replace(/\s+/g, ' ')).join('\t')).join('\n'));
      toast(__('已复制表格，可以直接粘贴到 Word 或 Excel'));
    }],
    [__('下载 CSV（Excel 能打开）'), () => {
      const csv = grid().map((row) => row.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      downloadBlob(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }), `${m.name}.csv`);
    }],
    [__('下载 Markdown'), () => downloadBlob(new Blob([toMarkdown(grid())], { type: 'text/markdown;charset=utf-8' }), `${m.name}.md`)],
    [__('插进一条新笔记'), async () => {
      closeMatrix();
      await app.notes.create({ title: m.name, md: `${toMarkdown(grid())}\n`, docs: rows.slice(0, 50).map((x) => ({ id: x.id, title: x.title })) });
      toast(__('已新建笔记（可以在笔记里导出 Word）'));
    }],
  ]);
}
const toMarkdown = (g) => {
  const cell = (x) => String(x).replace(/\|/g, '\\|').replace(/\n+/g, '<br>');
  return [`| ${g[0].map(cell).join(' | ')} |`, `| ${g[0].map(() => '---').join(' | ')} |`, ...g.slice(1).map((row) => `| ${row.map(cell).join(' | ')} |`)].join('\n');
};
