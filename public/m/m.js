// Focus Reader 手机版：碎片时间读文献。数据都在电脑上（同一个阅读器服务），所以阅读位置、笔记、阅读状态和电脑同步。
//   · 书库：最近阅读 / 在读 / 未读 / 已读 / 笔记，搜索（含 Zotero）
//   · 阅读：PDF 重排成适合手机的段落（也能切回原版页面），字号、行距、主题可调
//   · 长按单词：翻译 + 结合上下文的意思；还能翻译整句、摘录到笔记
//   · 笔记：和电脑上同一份；可以录语音备忘（顺便转文字）
import * as pdfjsLib from '/vendor/pdfjs/build/pdf.min.mjs';
import { h, api as api0, toast, stripTags, debounce, zoteroKey, apiToken } from '/js/util.js';
import * as off from './offline.js';
import { renderMarkdown } from '/js/markdown.js';
import { reflowPage, REFLOW_V } from './reflow.js';

import { t as __, lang, LANGS, setLang, translateStatic } from '/js/i18n.js';
translateStatic();
// ---------- 连得上电脑吗 ----------
// 读接口 8 秒没回应、或者连不上：算离线（错误上带 offline 标记），改用手机上存的
let online = true;
function setOnline(v) {
  if (online === v) return;
  online = v;
  document.body.classList.toggle('offline', !v);
  if (v) flushOutbox();
}
// 网络失败 / 超时：换成一个新的 Error（iPhone 上超时的 AbortError 的 message 是只读的，直接改会抛
// “Attempted to assign to readonly property”，整篇就打不开了）
const offlineErr = (timedOut) => Object.assign(new Error(timedOut ? __('电脑那边很久没有回应（网络慢，或者电脑睡眠了）') : __('连不上电脑上的阅读器（离线）')), { offline: true, timedOut });
async function api(path, opts = {}) {
  const read = !opts.method || opts.method === 'GET';
  // 已经知道连不上时只等 4 秒；手机网络（5G + Tailscale）有时会慢，读取多等一会儿
  const ms = !online ? 4000 : read ? (path.startsWith('/api/file') ? 90000 : 15000) : 0;
  const attempt = async () => {
    const ctrl = ms && !opts.signal ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : 0;
    try {
      const r = await api0(path, ctrl ? { ...opts, signal: ctrl.signal } : opts);
      setOnline(true);
      return r;
    } catch (e) {
      if (/连不上|Failed to fetch|Load failed|NetworkError|network connection was lost/i.test(e?.message || '')) throw offlineErr(false);
      if (ctrl && e?.name === 'AbortError') throw offlineErr(true);
      throw e;
    } finally { clearTimeout(timer); }
  };
  try { return await attempt(); } catch (e) {
    // 读取时网络抖了一下：马上再试一次（手机刚切网络、Tailscale 刚重连时常见）
    if (e.offline && read && online && !opts.noRetry) {
      try { return await attempt(); } catch (e2) { if (e2.offline) setOnline(false); throw e2; }
    }
    if (e.offline) setOnline(false);
    throw e;
  }
}
// 写操作：连得上就直接发；连不上就先存在手机上，连上后按顺序补发
async function send(path, opts = {}) {
  try { return await api(path, opts); } catch (e) {
    if (!e.offline) throw e;
    const method = opts.method || 'POST';
    // 同一条笔记 / 阅读位置 / 状态反复保存：只留最后一次
    await off.queue({ path, method, json: opts.json, replace: method === 'PUT' || path === '/api/state/position' ? `${method} ${path} ${opts.json?.id ?? ''} ${opts.json?.page ?? ''}` : undefined });
    return null;
  }
}
let flushing = false;
async function flushOutbox() {
  if (flushing) return;
  flushing = true;
  try {
    const r = await off.flush((it) => api(it.path, { method: it.method, json: it.json }));
    if (r.sent) toast(__`已把离线时的 ${r.sent} 个改动同步到电脑`);
  } catch {} finally { flushing = false; }
}
addEventListener('online', () => api('/api/prefs').catch(() => {}));
document.addEventListener('visibilitychange', () => { if (!document.hidden) off.pending().then((n) => { if (n) api('/api/prefs').then(flushOutbox).catch(() => {}); }).catch(() => {}); });
setInterval(() => off.pending().then((n) => { if (n) api('/api/prefs').then(flushOutbox).catch(() => {}); }).catch(() => {}), 45000);
// 离线外壳：页面、脚本存在手机上（需要正规的 HTTPS 证书，比如 Tailscale 的）
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('/m/sw.js').catch(() => {});

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/build/pdf.worker.min.mjs';
const app = document.getElementById('app');
const enc = encodeURIComponent;
const LS = {
  get(k, d) { try { const v = localStorage.getItem(`frm.${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`frm.${k}`, JSON.stringify(v)); } catch {} },
};
const STATUS = { reading: __('在读'), unread: __('未读'), read: __('已读') };
// 聚焦阅读的状态（见下面“聚焦阅读”）
const F = { on: false, blk: null, a: 0, b: 0, playing: false, timer: 0, wake: null, autoAt: 0 };
const fset = Object.assign({ wpm: 200, minDwell: 1200, paraPause: 700, unit: 'sentence' }, LS.get('focus', {}));
let prefs = {};
// 翻译用的模型：电脑上设置过就用电脑的；还没同步过来时，用已经登录的订阅（和电脑上的默认一样：Claude 优先，其次 ChatGPT）
const prefsReady = (async () => {
  prefs = await api('/api/prefs').catch(() => ({})) || {};
  if (prefs.translateModel && prefs.aiModel) return;
  const st = await api('/api/status').catch(() => null);
  const prov = st?.config?.providers || {};
  const ready = (id) => prov[id]?.available && prov[id]?.loggedIn;
  const id = ['claude', 'chatgpt'].find(ready) || ['claude', 'chatgpt'].find((x) => prov[x]?.available);
  if (id === 'claude') { prefs.translateModel ||= 'claude::haiku'; prefs.aiModel ||= 'claude::opus'; }
  else if (id === 'chatgpt') { const ms = prov.chatgpt.models || []; const light = ms.find((m) => /luna|mini|nano/i.test(m)) || ms[0]; prefs.translateModel ||= `chatgpt::${light}`; prefs.aiModel ||= `chatgpt::${ms[0]}`; }
})();

// 阅读外观
const look = Object.assign({ size: 18, lh: 1.75, theme: 'auto', font: 'serif', mode: 'reflow', flow: 'scroll' }, LS.get('look', {}));
const applyLook = () => {
  const root = document.documentElement;
  root.style.setProperty('--rd-size', `${look.size}px`);
  root.style.setProperty('--rd-lh', look.lh);
  root.dataset.theme = look.theme;
  root.dataset.font = look.font;
  LS.set('look', look);
};
applyLook();

// ---------- 路由 ----------
const route = () => {
  if (R?.id) savePosNow(); // 离开这篇：马上记下读到哪
  if (F.on) focusOff();
  const [path, qs] = location.hash.slice(1).split('?');
  const q = new URLSearchParams(qs || '');
  closeSheet();
  if (path === '/read' && q.get('id')) return openReader(q.get('id'), { page: q.get('page'), annot: q.get('annot') });
  if (path === '/note' && q.get('id')) return openNote(q.get('id'));
  return home(q.get('tab') || LS.get('tab', 'recent'));
};
window.addEventListener('hashchange', route);
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

// ---------- 通用：底部弹出层 ----------
let sheet = null;
function openSheet(...children) {
  focusPause();
  sheet?.remove(); // 换一个面板：不清掉单词的高亮
  sheet = h('div.sheet-wrap', { onclick: (e) => { if (e.target === sheet) closeSheet(); } }, h('div.sheet', {}, h('div.sheet-grip'), ...children));
  document.body.append(sheet);
  requestAnimationFrame(() => sheet?.classList.add('on'));
  return sheet;
}
function closeSheet() { sheet?.remove(); sheet = null; selUI = null; if (R) { R.sel = null; R.dragging = null; } clearSelEls(); document.body.classList.remove('sel-dragging'); }

// ---------- 添加文献：存进电脑上的 Zotero ----------
// ① 手机上的 PDF（文件 App、Safari 下载的）② 联网找：题目 / 作者 年份 / DOI / PDF 链接。都要电脑开着、Zotero 在运行。
async function addSheet() {
  const enc = encodeURIComponent;
  const libSel = h('select.search');
  const colSel = h('select.search');
  const msg = h('div.small.add-msg');
  const results = h('div.add-results');
  const say = (text, cls = '') => { msg.className = `small add-msg ${cls}`; msg.replaceChildren(...[].concat(text)); };
  const loadCols = async () => {
    colSel.replaceChildren(h('option', { value: '' }, __('不放进分类')));
    const cols = await api(`/api/zotero/collections?lib=${enc(libSel.value)}`).catch(() => []);
    const by = new Map();
    for (const c of cols) { const k = c.parent || ''; if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
    const add = (p, d) => (by.get(p) || []).forEach((c) => { colSel.append(h('option', { value: c.key }, `${'　'.repeat(d)}${c.name}`)); add(c.key, d + 1); });
    add('', 0);
    const last = LS.get('addCol', '');
    if ([...colSel.options].some((o) => o.value === last)) colSel.value = last;
  };
  const target = () => { LS.set('addLib', libSel.value); LS.set('addCol', colSel.value); return { lib: libSel.value, collection: colSel.value || undefined }; };
  const docId = (r) => `zotero:${r.lib && r.lib !== 'user' ? `${r.lib}:` : ''}${r.attachmentKey}`;
  const openBtn = (r) => h('button.btn.primary', { onclick: () => { closeSheet(); go(`#/read?id=${enc(docId(r))}`); } }, __('打开'));

  const file = h('input', { type: 'file', accept: 'application/pdf,.pdf', hidden: true, onchange: async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    say(__`正在上传《${f.name}》…`);
    try {
      const t = target();
      const r = await api(`/api/zotero/add-pdf?name=${enc(f.name)}&lib=${enc(t.lib)}${t.collection ? `&collection=${enc(t.collection)}` : ''}`, { method: 'POST', body: await f.arrayBuffer(), headers: { 'content-type': 'application/pdf' } });
      say([__('已加入 Zotero。Zotero 正在识别题目和作者，过一会儿就会显示。'), ' ', openBtn(r)], 'ok');
    } catch (e) { say(e.message, 'err'); }
  } });

  const q = h('input.search', { type: 'search', placeholder: __('题目、作者 年份、DOI 或 PDF 链接'), enterKeyHint: 'search' });
  const addUrl = async (url, btn) => {
    btn.disabled = true; btn.textContent = __('正在下载…');
    try {
      const r = await api('/api/zotero/add-url', { method: 'POST', json: { url, ...target() } });
      say([__('已下载并加入 Zotero。'), ' ', openBtn(r)], 'ok');
      btn.textContent = __('已加入');
    } catch (e) { say(e.message, 'err'); btn.disabled = false; btn.textContent = __('下载到 Zotero'); }
  };
  const addWork = async (it, btn) => {
    btn.disabled = true; btn.textContent = __('正在加入，找 PDF…');
    try {
      const r = await api('/api/zotero/add-work', { method: 'POST', json: { csl: it.csl, ...target() } });
      if (r.pdf) {
        btn.replaceWith(openBtn(r));
        say(r.existed ? __('Zotero 里已经有这篇（有 PDF）') : __('已加入 Zotero，并找到了免费的 PDF'), 'ok');
      } else {
        btn.textContent = r.existed ? __('已在 Zotero') : __('已加入（无 PDF）');
        say([r.existed ? __('Zotero 里已经有这篇，还没有 PDF。') : __('已加入 Zotero，但没找到免费的 PDF（可能要通过学校访问）。'), ' ',
          __('可以在手机浏览器里下载 PDF，再点上面的“选择手机上的 PDF”。'),
          ...(r.links || []).slice(0, 1).map((u) => h('a.add-link', { href: u, target: '_blank', rel: 'noopener' }, __(' 打开可能的全文 ↗')))]);
      }
    } catch (e) { say(e.message, 'err'); btn.disabled = false; btn.textContent = __('加入 Zotero'); }
  };
  const find = async () => {
    const v = q.value.trim();
    if (!v) return;
    q.blur();
    say(__('正在查找…'));
    results.replaceChildren();
    try {
      const r = await api(`/api/cite/find?q=${enc(v)}`);
      if (r.url) {
        const btn = h('button.btn.primary', { onclick: () => addUrl(r.url, btn) }, __('下载到 Zotero'));
        results.replaceChildren(h('div.add-row', {}, h('div.add-main', {}, h('div.add-t', {}, __('这个链接里的 PDF')), h('div.small.muted.add-u', {}, r.url)), btn));
        say('');
        return;
      }
      if (!r.items.length) { say(__('没有找到。换个写法试试：题目里的几个词，或者“作者 年份”。')); return; }
      say(__`找到 ${r.items.length} 篇，点“加入 Zotero”：`);
      results.replaceChildren(...r.items.map((it) => {
        const btn = h('button.btn', { onclick: () => addWork(it, btn) }, __('加入 Zotero'));
        return h('div.add-row', {},
          h('div.add-main', {}, h('div.add-t', {}, stripTags(it.title)), h('div.small.muted', {}, [it.authors, it.year, stripTags(it.journal || '')].filter(Boolean).join(' · '))),
          btn);
      }));
    } catch (e) { say(e.message, 'err'); }
  };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } });

  const wrap = openSheet(h('div.sheet-title', {}, __('添加文献到 Zotero')),
    h('div.small.muted', {}, __('存进电脑上的 Zotero，之后手机和电脑都能读。需要电脑开着、Zotero 在运行。')),
    h('div.lk-col', {}, h('label.small', {}, __('存到')), libSel, colSel),
    h('button.btn.add-file', { onclick: () => file.click() }, __('选择手机上的 PDF…')), file,
    h('div.add-or', {}, __('或者联网找')),
    h('div.add-find', {}, q, h('button.btn', { onclick: find }, __('查找'))),
    msg, results);
  wrap.querySelector('.sheet').classList.add('add-sheet');
  try {
    const libs = await api('/api/zotero/libraries');
    libSel.replaceChildren(...libs.map((l) => h('option', { value: l.id }, l.name)));
    const last = LS.get('addLib', 'user');
    if (libs.some((l) => l.id === last)) libSel.value = last;
    libSel.addEventListener('change', () => { LS.set('addCol', ''); loadCols(); });
    await loadCols();
  } catch (e) {
    say(e.offline ? __('连不上电脑：添加文献要电脑开着（文献存进电脑上的 Zotero）') : e.message, 'err');
  }
}

// ---------- 书库 ----------
const metaCache = new Map();
async function metas(ids) {
  const need = ids.filter((id) => !metaCache.has(id));
  if (need.length) {
    const r = await api('/api/docmeta', { method: 'POST', json: { ids: need } }).catch(() => ({}));
    for (const id of need) metaCache.set(id, r[id] || null);
  }
  return ids.map((id) => metaCache.get(id));
}

async function home(tab) {
  LS.set('tab', tab);
  document.title = 'Focus Reader';
  const tabs = [['recent', __('最近')], ['saved', __('已下载')], ['reading', __('在读')], ['unread', __('未读')], ['read', __('已读')], ['notes', __('笔记')]];
  const search = h('input.search', { type: 'search', placeholder: __('搜标题、作者（也搜 Zotero）'), enterKeyHint: 'search' });
  const list = h('div.list', {}, h('div.empty', {}, __('加载中…')));
  app.replaceChildren(h('div.home', {},
    h('header.top', {}, h('div.brand', {}, 'Focus Reader'), h('span.offline-tag', {}, __('离线')), h('button.icon', { title: __('添加文献到 Zotero'), onclick: () => addSheet() }, '＋'), h('button.icon', { title: __('刷新'), onclick: () => route() }, '↻')),
    h('div.tabs', {}, ...tabs.map(([k, l]) => h(`button${k === tab ? '.on' : ''}`, { onclick: () => go(`#/?tab=${k}`) }, l))),
    h('div.searchbar', {}, search),
    batchBar(),
    list));
  showBatch();
  if (tab === 'notes') return renderNotesList(list, search);
  // 连得上电脑：用最新的，并在手机上存一份；离线：用存着的
  const cached = async (path, key, fallback) => { try { const v = await api(path); off.kvSet(key, v).catch(() => {}); return v; } catch { return (await off.kvGet(key).catch(() => null)) || fallback; } };
  const [recent, status, lib, saved] = await Promise.all([cached('/api/recent', 'recent', []), cached('/api/readstatus', 'readstatus', {}), cached('/api/library', 'library', { docs: {} }), off.allDocs().catch(() => [])]);
  const savedIds = new Map(saved.map((d) => [d.id, d]));
  const docs = new Map();
  for (const r of recent) docs.set(r.id, { ...r });
  for (const [id, d] of Object.entries(lib.docs || {})) if (!docs.has(id)) docs.set(id, { id, ...d });
  for (const id of Object.keys(status)) if (!docs.has(id)) docs.set(id, { id, title: id.startsWith('path:') ? id.slice(5).split('/').pop().replace(/\.pdf$/i, '') : id });
  let rows = [...docs.values()];
  for (const d of saved) if (!docs.has(d.id)) docs.set(d.id, { id: d.id, title: d.title, creators: d.meta?.creators, year: d.meta?.year });
  if (tab === 'recent') rows = recent.map((r) => docs.get(r.id));
  else if (tab === 'saved') rows = saved.sort((a, b) => (b.pinned - a.pinned) || (b.openedAt || 0) - (a.openedAt || 0)).map((d) => docs.get(d.id));
  else rows = rows.filter((d) => (status[d.id]?.status || 'unread') === tab).sort((a, b) => String(status[b.id]?.updated || '').localeCompare(String(status[a.id]?.updated || '')));
  // 离线时：没下载到手机的文献打不开，标灰
  const draw = (items, extra = []) => {
    const head = tab === 'saved' ? [h('div.saved-head', {},
      h('div.small.muted', {}, __('存在手机上的文献：没网、电脑关机时也能读。下载的（⬇）一直留着；最近读过的会自动留最近 15 篇。')),
      h('div.saved-acts', {},
        h('button.pick', { onclick: () => batchSheet() }, __('⬇ 批量下载…（在读、文献矩阵、Zotero 分类）')),
        h('button.pick', { onclick: () => phoneAISheet() }, __`手机上的 AI（离线翻译）：${phoneAI?.key ? __('已设置') : __('未设置')}`),
        saved.some((x) => x.pinned) ? h('button.pick.subtle', { onclick: async () => {
          const pinned = saved.filter((x) => x.pinned);
          if (!confirm(__`从手机上删掉已下载的 ${pinned.length} 篇？（电脑和 Zotero 里的不受影响；还没同步的高亮和笔记不会丢）`)) return;
          for (const x of pinned) await off.removeDoc(x.id).catch(() => {});
          route();
        } }, __('清空已下载的')) : null))] : [];
    list.replaceChildren(...head, ...(items.length || extra.length ? [...items.map((d) => docRow(d, status[d.id]?.status, savedIds.get(d.id))), ...extra] : [h('div.empty', {}, tab === 'saved' ? __('还没有下载到手机的文献：连上电脑时打开的文献会自动存一份；阅读时点下面的“⬇”可以一直留着') : tab === 'recent' ? __('还没有阅读记录：在电脑上或这里打开过的文献会出现在这里') : __('这里还没有文献'))]));
    if (online) fillMeta(list);
  };
  draw(rows);
  let seq = 0;
  search.addEventListener('input', debounce(async () => {
    const q = search.value.trim().toLowerCase();
    const my = ++seq;
    if (!q) { draw(rows); return; }
    const local = [...docs.values()].filter((d) => `${d.title} ${d.creators || ''} ${d.year || ''}`.toLowerCase().includes(q));
    draw(local, [h('div.empty', {}, __('正在搜 Zotero…'))]);
    const z = await api(`/api/zotero/items?${new URLSearchParams({ q: search.value.trim(), limit: 30 })}`).catch(() => null);
    if (my !== seq) return;
    const extra = (z?.items || []).filter((it) => it.attachmentKey).map((it) => ({ id: `zotero:${it.attachmentKey}`, title: stripTags(it.title), creators: it.creators, year: it.year, zoteroKey: it.attachmentKey }))
      .filter((d) => !local.some((x) => x.id === d.id));
    draw(local, extra.length ? [h('div.sec', {}, 'Zotero'), ...extra.map((d) => docRow(d, status[d.id]?.status))] : []);
  }, 350));
}

function batchBar() {
  return h('div.batch-bar', { hidden: true }, h('div.bb-t'), h('div.bb-track', {}, h('div.bb-f')), h('button.bb-x', { onclick: () => { if (batch) { batch.stop = true; toast(__('下载完这一篇就停')); } } }, __('停止')));
}

function docRow(d, st, saved) {
  const el = h(`a.row${!online && !saved ? '.unavail' : ''}`, { href: `#/read?id=${enc(d.id)}` },
    h('div.t', {}, saved ? h('span.saved-dot', { title: saved.pinned ? __('已下载到手机') : __('最近读过，手机上有一份') }, saved.pinned ? '⬇ ' : '◦ ') : null, stripTags(d.title || d.id)),
    h('div.m', {}, [d.creators, d.year].filter(Boolean).join(' · ')),
    st && STATUS[st] ? h(`span.st.st-${st}`, {}, STATUS[st]) : null);
  el._doc = d;
  return el;
}
async function fillMeta(box) {
  const rows = [...box.querySelectorAll('.row')].filter((r) => r._doc);
  const ms = await metas(rows.map((r) => r._doc.id));
  rows.forEach((r, i) => { const m = ms[i]; if (m) r.querySelector('.m').textContent = [m.creators || r._doc.creators, m.year || r._doc.year, stripTags(m.journal || '')].filter(Boolean).join(' · '); });
}

// ---------- 阅读 ----------
let R = null; // 当前阅读：{ id, title, pdf, pages: Map(n → { el, blocks }), bodyH, ... }

async function openReader(id, { page: wantPage = null, annot: wantAnnot = null } = {}) {
  if (R && F.on) focusOff();
  const old = R;
  R = { id, loaded: new Set(), bodyH: 0 };
  old?.pdf?.destroy?.();
  const title = h('div.rt', {}, __('打开中…'));
  const prog = h('div.rprog', {}, h('i'));
  const pageLbl = h('span.rpage', {}, '');
  const body = h('div.rd');
  const bar = h('header.rbar', {},
    h('button.icon', { onclick: () => (history.length > 1 ? history.back() : go('#/')) }, '‹'),
    title,
    h('button.icon', { title: __('目录'), onclick: () => tocSheet() }, '☰'),
    h('button.icon.aa', { onclick: () => lookSheet() }, 'Aa'),
    h('button.icon', { title: __('笔记'), onclick: () => notesSheet() }, '✎'));
  const dl = h('button.st-btn.dl-btn', { title: __('下载到手机：没网、电脑关机时也能读'), onclick: () => downloadSheet() }, '⬇');
  const foot = h('footer.rfoot', {}, prog, pageLbl, h('button.st-btn.f-btn', { title: __('聚焦阅读：一句一句读，可以自动往下走'), onclick: () => focusOn() }, __('聚焦')), dl, h('button.st-btn', { onclick: () => statusSheet() }, __('状态')));
  const scroller = h('div.rscroll', {}, body);
  app.replaceChildren(h(`div.reader${look.flow === 'paged' ? '.paged' : ''}`, {}, bar, scroller, foot));
  if (look.flow === 'paged') installPaging(scroller);
  Object.assign(R, { body, scroller, titleEl: title, prog, pageLbl, bar, foot, dl });
  // 点屏幕中间：隐藏 / 显示上下栏（沉浸阅读）
  scroller.addEventListener('click', (e) => {
    const mk = e.target.closest('mark.hl');
    if (mk && Date.now() - (R.longPressAt || 0) > 600) { annotSheet(mk.dataset.id); return; }
    if (e.target.closest('button, a, .pagesep')) return;
    if (Date.now() - (R.longPressAt || 0) < 600) return;
    if (F.on) { if (Date.now() - (R.swipedAt || 0) > 400) focusTap(e); return; }
    if (look.flow === 'paged') {
      const x = e.clientX / innerWidth;
      if (x < 0.3) return turnPage(-1);
      if (x > 0.7) return turnPage(1);
      document.body.classList.toggle('immersive');
      return;
    }
    const y = e.clientY / innerHeight;
    if (y > 0.25 && y < 0.75) document.body.classList.toggle('immersive');
  });
  installLongPress(scroller);
  try {
    // 先问电脑；连不上就用手机上存的那份
    let state = {}, data = null, z = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(id), path = null;
    let stored = await off.getDoc(id).catch(() => null);
    // 手机上已经存了这篇：电脑 6 秒还没回应就先打开存的那份，不干等
    const soft = (p) => (stored?.pdf ? Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(offlineErr(true)), 6000))]) : p);
    try {
      const [recent, lib, st] = await soft(Promise.all([api('/api/recent').catch((e) => { if (e.offline) throw e; return []; }), api('/api/library').catch(() => ({ docs: {} })), api(`/api/state?id=${enc(id)}`).catch(() => ({}))]));
      state = st;
      const meta = recent.find((r) => r.id === id) || lib.docs?.[id] || {};
      path = meta.path || (id.startsWith('path:') ? id.slice(5) : null);
      let zinfo = null;
      if (z) { zinfo = await soft(api(`/api/zotero/open?key=${z[2]}${z[1] ? `&lib=${z[1]}` : ''}`)); path = zinfo.path; }
      if (!path) throw new Error(__('找不到这篇的文件（拖进电脑阅读器打开的，要先在电脑上“找到文件位置”）'));
      R.title = stripTags(meta.title || zinfo?.title || state.title || path.split('/').pop().replace(/\.pdf$/i, ''));
      R.meta = { path, zoteroKey: z?.[2] || null, zoteroLib: z?.[1] || null, creators: meta.creators || zinfo?.creators || '', year: meta.year || zinfo?.year || '' };
      title.textContent = R.title;
      document.title = R.title;
      // 手机上已有同一份 PDF：不用再传一遍
      if (stored?.pdf && stored.path === path && stored.size) data = new Uint8Array(stored.pdf.slice(0));
      else {
        const res = await api(`/api/file?path=${enc(path)}`, { raw: true });
        data = new Uint8Array(await res.arrayBuffer());
      }
    } catch (e) {
      if (!stored?.pdf) throw e.offline ? Object.assign(new Error(__`${e.message}，这篇还没下载到手机。连上电脑时打开过的文献会自动存一份，也可以在阅读时点下面的“⬇”下载。`), { offline: true }) : e;
      // 连不上，或者电脑那边出错：先用手机上存的那份
      if (!e.offline) toast(__`电脑那边出错（${e.message}），先打开手机上存的那份`, { timeout: 4000 });
      R.offline = true;
      state = stored.state || {};
      R.title = stored.title; R.meta = stored.meta || {};
      title.textContent = R.title; document.title = R.title;
      data = new Uint8Array(stored.pdf.slice(0));
    }
    if (R.id !== id) return;
    const pdfCopy = R.offline ? null : data.slice(0).buffer; // pdf.js 会把 data 交给后台线程（原来的就空了），先留一份存手机
    R.pdf = await pdfjsLib.getDocument({ data, cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', isEvalSupported: false }).promise;
    R.n = R.pdf.numPages;
    R.annots = (state.annotations || []).filter((a) => a && Number.isFinite(a.page) && a.type !== 'note' && (a.text || a.rects?.length));
    if (R.offline) {
      R.annots = stored.annots || R.annots;
      R.aiCache = stored.aiCache || { pages: {} };
      R.tocAI = stored.tocAI || null;
      toast(__('离线阅读：高亮、笔记、读到哪，连上电脑后会自动同步'), { timeout: 3500 });
    } else {
      // Zotero 文献：再从 Zotero 读一遍最新的标注（在 Zotero 里新做的、电脑还没打开过的也能看到）
      if (z) R.annots = await withZoteroAnnots(z, R.annots);
      R.aiCache = await api(`/api/reflow?id=${enc(id)}`).catch(() => ({ pages: {} }));
      R.tocAI = Array.isArray(state.tocAI) && state.tocAI.length ? state.tocAI : null;
      // 存一份在手机上（最近读的自动留 15 篇；点“⬇”下载的一直留着）
      off.putDoc({ id, title: R.title, meta: R.meta, path, size: pdfCopy?.byteLength || stored?.size, pdf: pdfCopy || stored?.pdf, state: { position: state.position, mobilePos: state.mobilePos, mobileAt: state.mobileAt, savedAt: state.savedAt, title: state.title }, annots: R.annots, aiCache: R.aiCache, tocAI: R.tocAI, openedAt: Date.now() })
        .then(() => updateDlBtn()).catch(() => {});
    }
    R.labels = await R.pdf.getPageLabels().catch(() => null);
    send('/api/recent', { method: 'POST', json: { id, title: R.title, path: z ? undefined : (path || R.meta.path), zoteroKey: z?.[2], zoteroLib: z?.[1] || undefined, creators: R.meta.creators, year: R.meta.year, pages: R.n } }).catch(() => {});
    // 从哪里开始：手机上次的位置，或者电脑上次的位置（看哪个更新）
    let start = 0, para = 0;
    const desk = state.position?.anchor;
    if (state.mobilePos && (state.mobileAt || 0) >= (state.savedAt || 0) - 2000) { start = state.mobilePos.page || 0; para = state.mobilePos.para || 0; }
    else if (desk && Number.isFinite(desk.index)) { start = desk.index; R.startFrac = desk.frac || 0; }
    start = Math.max(0, Math.min(R.n - 1, start));
    R.first = start; R.last = start - 1;
    body.append(R.topMore = h('button.more.top', { onclick: () => loadPrev() }, ''));
    body.append(R.bottomSentinel = h('div.sentinel'));
    updateTopMore();
    await loadNext(3);
    // 正文语言：两端对齐时英文 / 法文能按音节断词，空格不会拉得太大
    const sample = [...body.querySelectorAll('.blk')].slice(0, 12).map((b) => b.textContent).join(' ');
    const cjk = (sample.match(/[\u3400-\u9fff]/g) || []).length / Math.max(1, sample.length);
    body.lang = cjk > 0.2 ? 'zh' : (sample.match(/\b(les|des|est|une|dans|pour|qui)\b/gi) || []).length > (sample.match(/\b(the|and|of|is|in|for)\b/gi) || []).length * 0.6 ? 'fr' : 'en';
    // 定位到上次读到的段落
    const sec = body.querySelector(`.pg[data-page="${start}"]`);
    const paras = sec ? [...sec.querySelectorAll('.blk')] : [];
    const target = R.startFrac != null ? paras[Math.floor(R.startFrac * paras.length)] : paras[para];
    if (target && (para || R.startFrac)) reveal(target);
    // 从标注列表点进来的：直接跳到那条标注
    if (wantPage != null && wantPage !== '') { await jumpTo(Number(wantPage)); if (wantAnnot) flashAnnot(wantAnnot); }
    else if (start || para || R.startFrac) resumeBanner(state, start);
    if (!LS.get('tipLongPress', false)) { LS.set('tipLongPress', true); setTimeout(() => toast(__('提示：长按文字可以翻译、高亮（词 / 句 / 整段）、写批注、摘录到笔记'), { timeout: 6000 }), 1500); }
    const io = new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting)) loadNext(2); }, { root: scroller, rootMargin: look.flow === 'paged' ? '0px 3000px' : '1200px 0px' });
    io.observe(R.bottomSentinel);
    R.io = io;
    scroller.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  } catch (e) {
    reportErr('open', `${id}: ${e?.message || e}`);
    body.replaceChildren(h('div.open-fail', {},
      h('div', {}, __`打不开：${e?.message || e}`),
      h('button.btn', { onclick: () => openReader(id, { page: wantPage, annot: wantAnnot }) }, __('重试'))));
    title.textContent = __('打不开');
  }
}

function updateTopMore() {
  if (!R.topMore) return;
  R.topMore.hidden = R.first <= 0;
  R.topMore.textContent = __`↑ 前面的内容（第 ${R.first} 页）`;
}

async function pageBlocks(n) {
  const page = await R.pdf.getPage(n + 1);
  const [x0, y0, x1, y1] = page.view;
  const tc = await page.getTextContent();
  (R.raw ||= {})[n] = { items: tc.items, view: page.view };
  const items = tc.items.map((it) => ({ ...it, transform: [...it.transform.slice(0, 4), it.transform[4] - x0, it.transform[5] - y0] }));
  const r = reflowPage(items, x1 - x0, y1 - y0, { bodyH: R.bodyH });
  if (!R.bodyH && r.blocks.length > 3 && !r.mixed) R.bodyH = r.bodyH;
  r.blocks.mixed = r.mixed;
  r.blocks.why = r.tablePage ? 'table' : r.mixed ? 'mixed' : '';
  (R.lines ||= {})[n] = r.lines;
  (R.regions ||= {})[n] = r.regions || [];
  // 智能重排：这页已经排过就直接用（存在电脑上，每页只排一次）
  const c = R.aiCache?.pages?.[n];
  let ai = look.mode === 'ai' && !r.mixed && (c?.v || 1) >= REFLOW_V ? c?.blocks : null;
  if (ai?.length) {
    // 截图占位：写成文字的转回截图；对不上这一页截图的去掉（绝不把“[[IMG 0]]”这串字显示出来）
    const regs = R.regions[n];
    ai = ai.map((b) => { const m = /^\[\[IMG (\d+)\]\]$/.exec(String(b.text || '').trim()); return m ? { kind: 'img', img: Number(m[1]), text: b.text } : b; })
      .filter((b) => b.kind !== 'img' || regs?.[b.img]);
    ai = joinDangling(ai);
    ai.ai = true;
    return ai;
  }
  const out = joinDangling(r.blocks);
  out.mixed = r.blocks.mixed; out.why = r.blocks.why;
  return out;
}
// 被排到别处的半行（比如关键词最后的“penalty, diversity”单独成了一段）：
// 很短、小写开头、没有句号，而前一段也没结束 → 接回前一段
function joinDangling(blocks) {
  const out = [];
  for (const b of blocks) {
    const prev = out[out.length - 1];
    const t = String(b.text || '').trim();
    if (prev && b.kind === 'p' && prev.kind === 'p' && t.length < 70 && /^[a-zà-ÿ(]/.test(t) && !/[.!?。！？:]$/.test(prev.text.trim()) && !/^\[\[IMG/.test(t)) {
      prev.text = /[-‐]$/.test(prev.text) ? prev.text.replace(/[-‐]$/, '') + t : `${prev.text.trim()} ${t}`;
      continue;
    }
    out.push({ ...b });
  }
  return out;
}

// ---------- AI 智能重排（用最省的“翻译”模型；结果存在电脑上，下次直接用） ----------
const aiQueue = [];
let aiBusy = false;
function queueAI(n) {
  const c = R?.aiCache?.pages?.[n];
  if (look.mode !== 'ai' || !R?.pdf || (c && (c.v || 1) >= REFLOW_V) || aiQueue.includes(n) || R.aiFailed?.has(n)) return;
  aiQueue.push(n);
  runAI();
}
async function runAI() {
  if (aiBusy) return;
  aiBusy = true;
  const rid = R.id;
  try {
    while (aiQueue.length && R?.id === rid && look.mode === 'ai') {
      // 先排离当前位置最近的页
      const cur = R.pos?.page ?? R.first;
      aiQueue.sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur));
      const n = aiQueue.shift();
      const lines = R.lines?.[n];
      if (!lines?.length || R.blocks?.[n]?.mixed) continue;
      const sep = R.body.querySelector(`.pg[data-page="${n}"] .pagesep span`);
      if (sep) sep.textContent = __`第 ${n + 1} 页 · ✨ 智能重排中…`;
      try {
        const blocks = await aiReflow(lines);
        if (R?.id !== rid) return;
        (R.aiCache ||= { pages: {} }).pages[n] = { blocks, v: REFLOW_V };
        send('/api/reflow', { method: 'PUT', json: { id: rid, page: n, blocks, model: cheapModel, v: REFLOW_V } }).catch(() => {});
        off.patchDoc(rid, { aiCache: R.aiCache }).catch(() => {});
        blocks.ai = true;
        replaceSection(n, blocks);
      } catch (e) {
        (R.aiFailed ||= new Set()).add(n);
        reportErr('ai-reflow', `page ${n + 1}: ${e.name || ''} ${e.message}`);
        // 页末写清楚原因，可以重试
        const ps = R.body.querySelector(`.pg[data-page="${n}"] .pagesep`);
        if (ps) {
          ps.querySelector('span').textContent = __`第 ${n + 1} 页 · ✨ 没排成`;
          ps.append(h('button', { title: e.message, onclick: (ev) => { ev.stopPropagation(); R.aiFailed.delete(n); queueAI(n); } }, __`重试（${String(e.message).slice(0, 24)}）`));
        }
      }
    }
  } finally { aiBusy = false; }
}
// 最省的模型：和“翻译”同一个服务里最便宜的（ChatGPT 订阅里带 mini / luna / nano 的，Claude 用 Haiku）
let cheapModel = null;
async function cheapest() {
  if (cheapModel) return cheapModel;
  await prefsReady;
  const base = prefs.translateModel || prefs.aiModel || '';
  const [prov] = base.split('::');
  const st = await api('/api/status').catch(() => null);
  const models = st?.config?.providers?.[prov]?.models || [];
  const light = (re) => models.find((m) => re.test(m));
  cheapModel = prov === 'claude' ? 'claude::haiku'
    : prov === 'anthropic' ? `anthropic::${light(/haiku/i) || 'claude-haiku-5-5'}`
    : ['chatgpt', 'openai'].includes(prov) ? `${prov}::${light(/nano/i) || light(/mini|luna/i) || base.split('::')[1]}`
    : prov === 'deepseek' ? 'deepseek::deepseek-chat'
    : base;
  return cheapModel;
}
async function aiReflow(lines) {
  const model = await cheapest();
  const input = lines.map((l) => `${l.s}\t${l.t}`).join('\n');
  const prompt = `下面是学术 PDF 一页的文字行，已经大致按阅读顺序排好（双栏已拆开）。每行开头是相对正文的字号（1 = 正文，明显大于 1 多半是标题，明显小于 1 多半是脚注、图注、作者单位、页眉页脚），后面是这一行的文字。

请把它们恢复成连贯的阅读文本：
- 合并属于同一段的行；行末断开的单词（如 discrimina- tion）接回去
- 标题标 "h"（被拆成几行的标题合成一个；小型大写的大小写改正，如 rESuLTS → Results）
- 脚注、图表说明、作者单位、通讯作者、期刊和版权信息标 "small"
- 正文段落标 "p"；公式和变量原样保留在所在位置
- 去掉页眉、页脚和页码
- 形如 [[IMG 0]] 的占位行是表格或公式的截图，原样输出成 {"k":"img","t":"0"}，放在它原来的位置
- Abstract、Keywords、JEL、Introduction 这类标签要保留（标签做标题，或放在对应内容的开头）
- 不要改写、翻译、总结、补充任何文字，原文每个词都要保留（包括被排到别处的半行，要接回它所在的句子）

只输出 JSON 数组，不要其他文字：[{"k":"h","t":"…"},{"k":"p","t":"…"}]

${input}`;
  let text = '';
  await streamAI({
    model, effort: 'low', maxTokens: Math.min(16000, Math.round(input.length / 2) + 800),
    system: '你是学术文献排版助手，只负责把 PDF 抽出来的文字行恢复成段落，逐字保留原文。只输出要求的 JSON。',
    messages: [{ role: 'user', content: prompt }],
    onText: (t) => { text += t; },
  });
  let blocks = parseBlocks(text);
  // 逐行核对：AI 漏掉的原文（标签、关键词、半句话……）交回去让它放回正确的位置
  let missing = missingLines(lines, blocks);
  if (missing.length) {
    let fix = '';
    await streamAI({
      model, effort: 'low', maxTokens: Math.min(16000, Math.round(input.length / 2) + 800),
      system: '你是学术文献排版助手，只负责把 PDF 抽出来的文字行恢复成段落，逐字保留原文。只输出要求的 JSON。',
      messages: [{ role: 'user', content: prompt }, { role: 'assistant', content: JSON.stringify(blocks.map((x) => ({ k: x.kind, t: x.text }))) },
        { role: 'user', content: `上面的结果漏掉了这些原文行（按原来的顺序）。请把它们放回正确的位置（标签如 Keywords、Abstract 保留在对应内容前面；被拆开的一句话接回去），其余不变，输出完整的 JSON 数组：\n${missing.map((l) => l.t).join('\n')}` }],
      onText: (t) => { fix += t; },
    });
    try { const again = parseBlocks(fix); if (missingLines(lines, again).length < missing.length) { blocks = again; missing = missingLines(lines, again); } } catch {}
  }
  // 校验：字数差太多（漏了或编了）就不用
  const len = (s) => s.replace(/\s+/g, '').length;
  const real = (arr) => arr.filter((x) => !/^\[\[IMG/.test(x)).join('');
  const a = len(real(lines.map((l) => l.t))), b = len(real(blocks.map((x) => x.text)));
  // AI 漏掉的截图占位：补在最后
  for (const l of lines) { const m = /^\[\[IMG (\d+)\]\]$/.exec(l.t); if (m && !blocks.some((x) => x.kind === 'img' && x.img === Number(m[1]))) blocks.push({ kind: 'img', img: Number(m[1]), text: l.t }); }
  if (!blocks.length || b < a * 0.85 || b > a * 1.15) throw new Error(__('排出来的字数和原文对不上'));
  // 还漏着的放在最后，宁可位置不完美也不丢字
  if (missing.length) blocks.push({ kind: 'small', text: missing.map((l) => l.t).join(' ') });
  return blocks;
}
function parseBlocks(text) {
  const arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
  return arr.map((x) => {
    const t = String(x.t || '').trim();
    const m = /^\[\[IMG (\d+)\]\]$/.exec(t) || (x.k === 'img' && /^(\d+)$/.exec(t));
    if (m) return { kind: 'img', img: Number(m[1]), text: `[[IMG ${m[1]}]]` };
    return { kind: ['h', 'p', 'small'].includes(x.k) ? x.k : 'p', text: t };
  }).filter((b) => b.text);
}
// 哪些原文行在结果里找不到（页码、下载水印这类本来就该去掉的不算）
function missingLines(lines, blocks) {
  // 按整行核对：一行的词按顺序连起来，在结果里能连续找到才算没丢（断行的连字符、大小写都不影响）
  const toks = (t) => (t.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[\p{L}\p{N}]+/gu) || []);
  const out = ` ${toks(blocks.map((b) => b.text).join(' ')).join(' ')} `;
  const lost = [];
  for (const l of lines) {
    const t = l.t.trim();
    if (/^\d{1,4}$|downloaded from|all rights reserved|^page \d+|^\[\[IMG/i.test(t)) continue;
    // 公式、符号多的行：AI 会合理地调整写法，不核对
    const sym = (t.match(/[^\p{L}\p{N}\s.,;:()'’"“”-]/gu) || []).length;
    if (sym > t.length * 0.12 || /[∑∫=≤≥±×÷√]/.test(t)) continue;
    const ws = toks(t);
    if (ws.join('').length < 4) continue;
    if (!out.includes(ws.join(' '))) lost.push(l);
  }
  return lost;
}
// 换掉一页的内容，不让正在读的位置跳动
function replaceSection(n, blocks) {
  const old = R.body.querySelector(`.pg[data-page="${n}"]`);
  if (!old) return;
  const above = old.getBoundingClientRect().bottom < R.scroller.getBoundingClientRect().top + 80;
  const before = old.getBoundingClientRect().height;
  const sec = pageSection(n, blocks);
  old.replaceWith(sec);
  if (above) R.scroller.scrollTop += sec.getBoundingClientRect().height - before;
  refocusAfterRepaint();
  onScroll();
}

function pageSection(n, blocks) {
  const sec = h('section.pg', { 'data-page': n });
  const orig = look.mode === 'page' || !blocks.length || blocks.mixed;
  if (orig) sec.append(pageImage(n, look.mode === 'page' ? '' : !blocks.length ? 'empty' : blocks.why || (blocks.mixed ? 'mixed' : '')));
  else {
    for (const [i, b] of blocks.entries()) {
      if (b.kind === 'img') { const box = R.regions?.[n]?.[b.img]?.box; if (box) sec.append(cropEl(n, box, R.regions[n][b.img].kind)); continue; }
      if (/^\[\[IMG \d+\]\]$/.test(String(b.text).trim())) continue;
      sec.append(h(b.kind === 'h' ? 'h3.blk' : b.kind === 'small' ? 'p.blk.small' : 'p.blk', { 'data-i': i }, b.text));
    }
    paintAnnots(sec, n);
  }
  (R.blocks ||= {})[n] = blocks;
  sec.append(h('div.pagesep', {}, h('span', {}, __`第 ${n + 1} 页${blocks.ai ? ' · ✨' : ''}`), orig ? null : h('button', { onclick: (e) => { e.stopPropagation(); togglePageImage(sec, n); } }, __('看原页（图表、公式）'))));
  if (!orig && !blocks.ai && look.mode === 'ai') setTimeout(() => queueAI(n), 0);
  return sec;
}
function pageImage(n, why) {
  const wrap = h('div.pimg', {}, why === 'empty' ? h('div.small.muted', {}, __('这一页没有文字层（扫描版，或者整页是图）：显示原页'))
    : why === 'mixed' ? h('div.small.muted', {}, __('这一页是扫描识别的文字，左右两栏混在一起，没法重排：显示原页（双指可以放大）'))
    : why === 'table' ? h('div.small.muted', {}, __('这一页主要是表格 / 图表：显示原页，点一下放大')) : null);
  const canvas = h('canvas');
  wrap.append(canvas);
  R.pdf.getPage(n + 1).then((page) => {
    const w = Math.min(R.body.clientWidth || innerWidth, 900);
    const v1 = page.getViewport({ scale: 1 });
    const scale = (w / v1.width) * Math.min(3, devicePixelRatio || 2);
    const vp = page.getViewport({ scale });
    canvas.width = vp.width; canvas.height = vp.height;
    canvas.style.width = `${w}px`;
    const ctx = canvas.getContext('2d');
    return page.render({ canvasContext: ctx, viewport: vp }).promise.then(() => {
      // 原页上画出电脑 / Zotero / 手机上的高亮，点一下看批注
      const list = (R.annots || []).filter((a) => a.page === n && a.rects?.length);
      ctx.globalCompositeOperation = 'multiply';
      for (const a of list) {
        ctx.fillStyle = a.color || '#ffd400';
        ctx.globalAlpha = a.type === 'underline' ? 0.9 : 0.4;
        for (const r of a.rects) {
          const [x1, y1, x2, y2] = vp.convertToViewportRectangle(r);
          const [l, t, rr, b] = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
          if (a.type === 'underline') ctx.fillRect(l, b - 2 * scale / 2, rr - l, 2 * scale / 2); else ctx.fillRect(l, t, rr - l, b - t);
        }
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      canvas.onclick = (e) => {
        const box = canvas.getBoundingClientRect();
        const [px, py] = vp.convertToPdfPoint(((e.clientX - box.left) / box.width) * vp.width, ((e.clientY - box.top) / box.height) * vp.height);
        const hit = list.find((a) => a.rects.some(([x1, y1, x2, y2]) => px >= Math.min(x1, x2) - 2 && px <= Math.max(x1, x2) + 2 && py >= Math.min(y1, y2) - 2 && py <= Math.max(y1, y2) + 2));
        if (hit) { e.stopPropagation(); annotSheet(hit.id); }
      };
    });
  }).catch(() => {});
  return wrap;
}
// 表格、公式：从原页上按高清截一块（点一下放大看）
const pageRenders = new Map(); // `${n}|${scale}` → canvas
async function renderedPage(n, scale) {
  const key = `${n}|${scale}`;
  if (!pageRenders.has(key)) {
    pageRenders.set(key, (async () => {
      const page = await R.pdf.getPage(n + 1);
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      return { c, vp };
    })());
    if (pageRenders.size > 8) pageRenders.delete(pageRenders.keys().next().value);
  }
  return pageRenders.get(key);
}
function cropEl(n, box, kind) {
  const canvas = h('canvas');
  const fig = h('figure.crop', { title: __('点一下放大'), onclick: (e) => { e.stopPropagation(); zoomCrop(n, box); } }, canvas, h('figcaption', {}, kind === 'table' ? __('表格（原页截图）· 点一下放大') : __('公式（原页截图）· 点一下放大')));
  (async () => {
    const cw = Math.min(R.body.clientWidth - 40 || innerWidth - 40, 860);
    const bw = box[2] - box[0], bh = box[3] - box[1];
    const scale = Math.min(4, Math.max(1, (Math.min(cw, bw * 2.2) / bw) * (devicePixelRatio || 2)));
    const { c, vp } = await renderedPage(n, Math.round(scale * 10) / 10);
    const [x1, y1, x2, y2] = vp.convertToViewportRectangle(box);
    const sx = Math.min(x1, x2), sy = Math.min(y1, y2), sw = Math.abs(x2 - x1), sh = Math.abs(y2 - y1);
    canvas.width = Math.round(sw); canvas.height = Math.round(sh);
    canvas.getContext('2d').drawImage(c, sx, sy, sw, sh, 0, 0, sw, sh);
    const shown = Math.min(cw, (bw / bh) * 2000, bw * 2.2);
    canvas.style.width = `${shown}px`;
  })().catch(() => fig.remove());
  return fig;
}
async function zoomCrop(n, box) {
  const bw = box[2] - box[0];
  const want = Math.max(innerWidth * 1.6, 700);
  const scale = Math.min(6, (want / bw) * Math.min(2, devicePixelRatio || 2));
  const { c, vp } = await renderedPage(n, Math.round(scale * 10) / 10);
  const [x1, y1, x2, y2] = vp.convertToViewportRectangle(box);
  const sx = Math.min(x1, x2), sy = Math.min(y1, y2), sw = Math.abs(x2 - x1), sh = Math.abs(y2 - y1);
  const cv = h('canvas');
  cv.width = Math.round(sw); cv.height = Math.round(sh);
  cv.getContext('2d').drawImage(c, sx, sy, sw, sh, 0, 0, sw, sh);
  cv.style.width = `${Math.round(want)}px`;
  const ov = h('div.zoom', { onclick: (e) => { if (e.target === ov) ov.remove(); } }, h('button.zoom-x', { onclick: () => ov.remove() }, '×'), h('div.zoom-in', {}, cv));
  document.body.append(ov);
}

function togglePageImage(sec, n) {
  const old = sec.querySelector('.pimg');
  if (old) { old.remove(); return; }
  sec.querySelector('.pagesep').before(pageImage(n));
}

let loading = false;
async function loadNext(k = 2) {
  if (loading || !R?.pdf) return;
  loading = true;
  try {
    for (let i = 0; i < k && R.last < R.n - 1; i++) {
      const n = R.last + 1;
      const blocks = await pageBlocks(n);
      R.bottomSentinel.before(pageSection(n, blocks));
      R.last = n;
    }
    if (R.last >= R.n - 1 && !R.body.querySelector('.theend')) R.bottomSentinel.before(h('div.theend', {}, __('— 全文完 —'), h('button', { onclick: () => statusSheet() }, __('标为已读…'))));
  } finally { loading = false; }
}
// 往前加载时保持当前看到的位置不跳
async function loadPrev(k = 2) {
  if (loading || !R?.pdf || R.first <= 0) return;
  loading = true;
  try {
    const anchor = look.flow === 'paged' ? currentEl() || R.body.querySelector('.pg') : R.body.querySelector('.pg');
    const before = look.flow === 'paged' ? anchor.getBoundingClientRect().left : anchor.getBoundingClientRect().top;
    for (let i = 0; i < k && R.first > 0; i++) {
      const n = R.first - 1;
      const blocks = await pageBlocks(n);
      R.topMore.after(pageSection(n, blocks));
      R.first = n;
    }
    if (look.flow === 'paged') reveal(anchor); else R.scroller.scrollTop += anchor.getBoundingClientRect().top - before;
    updateTopMore();
  } finally { loading = false; }
}

// 阅读位置：最上面那一段 → 存成“第几页、第几段”（电脑上也认得：页 + 页内比例）
// 存阅读位置：读的时候随时存（停 1 秒）；离开这篇、切到别的 App、锁屏时马上存
function posBody() {
  if (!R?.pos || !R.id) return null;
  const { page, para, count, snippet } = R.pos;
  const progress = Math.round(((page + (count ? para / count : 0)) / (R.n || 1)) * 100);
  return { id: R.id, title: R.title, anchor: { index: page, frac: count ? para / count : 0 }, mobile: { page, para, snippet, progress, at: Date.now() } };
}
const savePos = debounce(() => {
  const b = posBody();
  if (!b) return;
  keepPosLocal(b);
  send('/api/state/position', { method: 'PATCH', json: b }).catch(() => {});
}, 1000);
// 手机上那份也记下读到哪（离线再打开时用）
function keepPosLocal(b) { off.patchDoc(b.id, (d) => ({ state: { ...(d.state || {}), mobilePos: b.mobile, mobileAt: Date.now() } })).catch(() => {}); }
function savePosNow() {
  const b = posBody();
  if (!b || R.savedJSON === JSON.stringify(b.mobile.page + '|' + b.mobile.para)) return;
  R.savedJSON = JSON.stringify(b.mobile.page + '|' + b.mobile.para);
  keepPosLocal(b);
  if (!online) { off.queue({ path: '/api/state/position', method: 'PATCH', json: b, replace: `PATCH /api/state/position ${b.id} ` }).catch(() => {}); return; }
  try { fetch('/api/state/position', { method: 'PATCH', keepalive: true, body: JSON.stringify(b), headers: { 'content-type': 'application/json', 'x-reader-token': apiToken } }).catch(() => off.queue({ path: '/api/state/position', method: 'PATCH', json: b })); } catch {}
}
addEventListener('pagehide', savePosNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) savePosNow(); });

// 再打开时：告诉你上次读到哪里（已经自动回到那里），想从头读也可以
function resumeBanner(state, start) {
  const mp = state.mobilePos || {};
  const fromPhone = state.mobilePos && (state.mobileAt || 0) >= (state.savedAt || 0) - 2000;
  const when = fromPhone ? mp.at || state.mobileAt : state.savedAt;
  const ago = (t) => { if (!t) return ''; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? __('刚刚') : m < 60 ? __`${m} 分钟前` : m < 1440 ? __`${Math.round(m / 60)} 小时前` : __`${Math.round(m / 1440)} 天前`; };
  const pct = fromPhone && mp.progress != null ? mp.progress : Math.round((start / (R.n || 1)) * 100);
  const bar = h('div.resume', {},
    h('div', {}, h('b', {}, __`上次读到第 ${R.labels?.[start] || start + 1} 页（${pct}%）`), h('span.small.muted', {}, ` · ${fromPhone ? __('在手机上') : __('在电脑上')} · ${ago(when)}`)),
    fromPhone && mp.snippet ? h('div.resume-q', {}, `“${mp.snippet}…”`) : null,
    h('div.resume-acts', {},
      h('button', { onclick: () => bar.remove() }, __('继续读')),
      h('button', { onclick: async () => { bar.remove(); await jumpTo(0); R.scroller.scrollTop = 0; } }, __('从头开始'))));
  R.body.closest('.reader').append(bar);
  setTimeout(() => bar.classList.add('fade'), 14000);
  setTimeout(() => bar.remove(), 15000);
}
function onScroll() {
  if (!R?.scroller) return;
  const found = currentEl();
  if (!found) return;
  const sec = found.closest('.pg');
  const page = Number(sec.dataset.page);
  const all = [...sec.querySelectorAll('.blk')];
  const para = Math.max(0, all.indexOf(found));
  if (F.on && sentVisible()) return; // 聚焦时按正在读的那句记位置
  if (R.pos?.page === page && R.pos?.para === para) return;
  R.pos = { page, para, count: all.length, snippet: found.classList.contains('blk') ? found.textContent.trim().slice(0, 40) : '' };
  R.pageLbl.textContent = `${page + 1} / ${R.n}`;
  R.prog.firstChild.style.width = `${((page + (all.length ? para / all.length : 0)) / R.n) * 100}%`;
  savePos();
  if (look.flow !== 'paged' && R.scroller.scrollTop < 400 && R.first > 0) loadPrev();
}
// 现在屏幕上读到的那一块（上下滚动：最上面那段；左右翻页：这一屏的第一段）
function currentEl() {
  const box = R.scroller.getBoundingClientRect();
  for (const el of R.body.querySelectorAll('.blk, .pimg, .crop')) {
    const r = el.getBoundingClientRect();
    if (look.flow === 'paged' ? (r.right > box.left + 10 && r.left < box.right - 10 && r.bottom > box.top) : r.bottom > box.top + 70) return el;
  }
  return null;
}
// 把某一段带到眼前
function reveal(el, where = 'start') {
  if (!el) return;
  if (look.flow !== 'paged') { el.scrollIntoView({ block: where }); return; }
  const w = R.scroller.clientWidth;
  const left = el.getBoundingClientRect().left - R.scroller.getBoundingClientRect().left + R.scroller.scrollLeft;
  R.scroller.scrollLeft = Math.max(0, Math.floor((left + 2) / w) * w);
  onScroll();
}

// ---------- 左右翻页 ----------
function installPaging(scroller) {
  const fit = () => { scroller.style.setProperty('--colw', `${scroller.clientWidth - 40}px`); };
  fit();
  addEventListener('resize', () => { const el = currentEl(); fit(); requestAnimationFrame(() => reveal(el)); });
  // 手指拖着页面走，松手后翻过去或弹回来（像电子书）
  let sx = 0, sy = 0, st = 0, drag = false, dx = 0;
  const rd = () => R.body;
  scroller.addEventListener('touchstart', (e) => {
    if (turning || e.touches.length !== 1) return;
    const t = e.touches[0]; sx = t.clientX; sy = t.clientY; st = Date.now(); drag = false; dx = 0;
  }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    if (turning || R.sel || R.dragging) return;
    const t = e.touches[0];
    const mx = t.clientX - sx, my = t.clientY - sy;
    if (!drag && Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my) * 1.2) drag = true;
    if (!drag) return;
    e.preventDefault();
    const w = scroller.clientWidth;
    const atStart = scroller.scrollLeft <= 2 && R.first <= 0, atEnd = scroller.scrollLeft >= scroller.scrollWidth - w - 2 && R.last >= R.n - 1;
    dx = (mx > 0 && atStart) || (mx < 0 && atEnd) ? mx * 0.25 : mx; // 第一页 / 最后一页：拉不动，只给一点弹性
    rd().style.transition = 'none';
    rd().style.transform = `translateX(${dx}px)`;
  }, { passive: false });
  scroller.addEventListener('touchend', () => {
    if (!drag) return;
    drag = false;
    R.swipedAt = Date.now();
    const w = scroller.clientWidth, v = Math.abs(dx) / Math.max(1, Date.now() - st);
    if (Math.abs(dx) > w * 0.18 || (Math.abs(dx) > 30 && v > 0.35)) turnPage(dx < 0 ? 1 : -1, dx);
    else settle(0);
  }, { passive: true });
  scroller.addEventListener('wheel', (e) => { if (Math.abs(e.deltaX) > 30 || Math.abs(e.deltaY) > 30) { e.preventDefault(); turnPage((e.deltaX || e.deltaY) > 0 ? 1 : -1); } }, { passive: false });
  // 后台提前把后面几页排好，翻页时不用等
  scroller.addEventListener('scroll', () => { if (scroller.scrollLeft + scroller.clientWidth * 6 > scroller.scrollWidth) loadNext(2); }, { passive: true });
}
// 把正文滑到某个位置（带动画），动画结束后调用 done；动画不执行时（后台标签页）也保证会结束
function settle(x, done) {
  const el = R.body;
  el.style.transition = 'transform .24s cubic-bezier(.2,.8,.2,1)';
  el.style.transform = `translateX(${x}px)`;
  let fin = false;
  const end = () => { if (fin) return; fin = true; el.removeEventListener('transitionend', end); done?.(); };
  el.addEventListener('transitionend', end);
  setTimeout(end, 300);
}
let turning = false;
async function turnPage(dir, from = 0) {
  if (turning) return;
  const sc = R.scroller, w = sc.clientWidth;
  const max = sc.scrollWidth - w;
  turning = true;
  try {
    if (dir > 0 && sc.scrollLeft >= max - 4) { if (R.last >= R.n - 1) { settle(0); toast(__('已经是最后一页')); return; } await loadNext(2); }
    if (dir < 0 && sc.scrollLeft <= 4) { if (R.first <= 0) { settle(0); toast(__('已经是第一页')); return; } await loadPrev(2); }
    const to = Math.max(0, Math.min(sc.scrollWidth - w, Math.round(sc.scrollLeft / w) * w + dir * w));
    if (from === 0) { R.body.style.transition = 'none'; R.body.style.transform = 'translateX(0px)'; void R.body.offsetWidth; }
    // 先滑过去，再真正翻页、复位（看起来就是一页滑走、下一页滑进来）
    await new Promise((res) => settle(-dir * w, res));
    R.body.style.transition = 'none';
    R.body.style.transform = 'none';
    sc.scrollLeft = to;
    onScroll();
  } finally { turning = false; }
}

// ---------- 聚焦阅读 ----------
// 正在读的那一句保持清楚，同一段的其他句子淡一些，其余更淡；点屏幕下一句，点上面四分之一回上一句
// 自动播放：按阅读速度一句一句往前走，段落结尾多停一下；页面会跟着把这句带到眼前
const ABBR = /(?:\b(?:al|e\.g|i\.e|cf|pp?|vol|no|nos|fig|figs|tab|eq|eqs|ch|sec|ed|eds|vs|etc|resp|approx|dr|mr|mrs|ms|st|jr|inc|ltd|co|op|cit|ibid|viz|ca|art|chap|n|p\.\s?ex|cf)\.|\b[A-Z]\.)\s*$/i;
const sentCache = new WeakMap();
function sentencesOf(blk) {
  const text = blk.textContent;
  const hit = sentCache.get(blk);
  if (hit?.text === text) return hit.list;
  const seg = new Intl.Segmenter(R.body.lang || 'en', { granularity: 'sentence' });
  const out = [];
  for (const { index, segment } of seg.segment(text)) {
    const prev = out[out.length - 1];
    const startsLow = /^\s*[a-z0-9(\[,;:)]/.test(segment);
    // “et al.”“e.g.”、首字母缩写、很短的碎片、后面小写开头：都还是同一句
    if (prev && (ABBR.test(text.slice(prev[0], index)) || startsLow || index - prev[0] < 12)) prev[1] = index + segment.length;
    else out.push([index, index + segment.length]);
  }
  const list = out.map(([a, b]) => { while (a < b && /\s/.test(text[a])) a++; while (b > a && /\s/.test(text[b - 1])) b--; return [a, b]; }).filter(([a, b]) => b > a);
  sentCache.set(blk, { text, list });
  return list;
}
// 逐行：按屏幕上实际排出来的行（字号、行距、屏幕宽度变了就重新算）
const lineCache = new WeakMap();
function linesOf(blk) {
  const text = blk.textContent;
  const key = `${text.length}|${blk.clientWidth}|${look.size}|${look.lh}|${look.font}|${look.flow}|${F.on}|${innerWidth}`;
  const hit = lineCache.get(blk);
  if (hit?.key === key && hit.text === text) return hit.list;
  const seg = new Intl.Segmenter(R.body.lang || 'en', { granularity: 'word' });
  const out = [];
  let top = null, left = -1;
  for (const { index, segment } of seg.segment(text)) {
    if (!segment.trim()) continue;
    let rs; try { rs = [...rangeIn(blk, index, index + segment.length).getClientRects()].filter((x) => x.width > 0); } catch { continue; }
    if (!rs.length) continue;
    // 自动断字把一个词拆到两行（sta-tus）：按字找到换行的地方，前半截归这一行，后半截归下一行
    let pieces = [[index, index + segment.length, rs[0], rs[rs.length - 1]]];
    if (rs.length > 1 && Math.abs(rs[rs.length - 1].top - rs[0].top) > rs[0].height * 0.5) {
      let cut = index + 1;
      for (; cut < index + segment.length; cut++) { const cr = rangeIn(blk, cut, cut + 1).getClientRects(), c = cr[cr.length - 1]; if (c && Math.abs(c.top - rs[0].top) > rs[0].height * 0.5) break; }
      pieces = [[index, cut, rs[0], rs[0]], [cut, index + segment.length, rs[rs.length - 1], rs[rs.length - 1]]];
    }
    for (const [a, b, r, rEnd] of pieces) {
      const cur = out[out.length - 1];
      if (cur && Math.abs(r.top - top) < r.height * 0.5 && r.left >= left - 2) { cur[1] = b; left = rEnd.right; continue; }
      out.push([a, b]); top = r.top; left = rEnd.right;
    }
  }
  lineCache.set(blk, { key, text, list: out });
  return out;
}
const unitsOf = (blk) => (fset.unit === 'line' ? linesOf(blk) : sentencesOf(blk));
// 现在读到的位置在第几个单位里（切换逐句 / 逐行、重新排版后也能接上）
const unitAt = (list, at) => { const k = list.findIndex(([a, b]) => at >= a && at < b); return k >= 0 ? k : Math.max(0, list.findIndex(([a]) => a > at) - 1); };
function setUnit(u) {
  fset.unit = u; LS.set('focus', fset);
  if (F.on && F.blk?.isConnected) { const list = unitsOf(F.blk); const k = unitAt(list, F.a); if (list[k]) [F.a, F.b] = list[k]; paintFocus(); keepInView(); }
  updateFocusBar();
}
const focusBlocks = () => [...R.body.querySelectorAll('.blk:not(.small)')];
function sentRange() { try { return rangeIn(F.blk, F.a, F.b); } catch { return null; } }
function sentRect() { const r = sentRange(); const rs = r ? [...r.getClientRects()].filter((x) => x.width > 1) : []; return rs.length ? rs.sort((p, q) => p.top - q.top || p.left - q.left) : null; }
// 标出正在读的那一句 / 一行：把这段文字包进 span.f-cur（文字恢复清楚），再在它后面画橙色框（跨行时每行一个框）
// 不用 CSS Highlight API：老一点的 iPhone（iOS 17.2 以前）不支持
function clearFocusPaint(keepBoxes = false) {
  if (!keepBoxes) R?.body?.querySelectorAll('.f-box, svg.f-shape').forEach((el) => el.remove());
  for (const sp of [...(R?.body?.querySelectorAll('span.f-cur') || [])]) { const p = sp.parentNode; while (sp.firstChild) p.insertBefore(sp.firstChild, sp); sp.remove(); p.normalize(); }
  R?.body?.querySelectorAll('.f-blk').forEach((el) => el.classList.remove('f-blk'));
}
function wrapRange(blk, a, b) {
  const walk = document.createTreeWalker(blk, NodeFilter.SHOW_TEXT);
  const parts = [];
  let n = 0;
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    const s0 = n, e0 = n + t.length; n = e0;
    if (e0 <= a || s0 >= b) continue;
    parts.push([t, Math.max(a, s0) - s0, Math.min(b, e0) - s0]);
  }
  for (const [t, x, y] of parts) {
    let mid = t;
    if (x > 0) mid = mid.splitText(x);
    if (y - x < mid.length) mid.splitText(y - x);
    const sp = document.createElement('span'); sp.className = 'f-cur';
    mid.parentNode.insertBefore(sp, mid); sp.append(mid);
  }
}
function paintFocus() {
  clearFocusPaint(true);
  if (!F.on || !F.blk?.isConnected) { R?.body?.querySelectorAll('.f-box, svg.f-shape').forEach((el) => el.remove()); return; }
  F.blk.classList.add('f-blk');
  wrapRange(F.blk, F.a, F.b);
  drawFocusBoxes();
}
function drawFocusBoxes() {
  const old = [...R.body.querySelectorAll('.f-box')];
  const rs = [];
  for (const sp of F.blk?.querySelectorAll('span.f-cur') || []) rs.push(...[...sp.getClientRects()].filter((x) => x.width > 0.5));
  if (!rs.length) { old.forEach((el) => el.remove()); R.body.querySelectorAll('svg.f-shape').forEach((el) => el.remove()); return; }
  // 同一行的矩形合成一个框
  const rows = [];
  for (const r of rs) { // 按阅读顺序（跨栏时不会乱）
    const w0 = rows[rows.length - 1];
    const row = w0 && Math.abs(w0.top - r.top) < r.height * 0.5 && r.left >= w0.left - 2 && r.left - w0.right < 60 ? w0 : null;
    if (row) { row.left = Math.min(row.left, r.left); row.right = Math.max(row.right, r.right); row.top = Math.min(row.top, r.top); row.bottom = Math.max(row.bottom, r.bottom); }
    else rows.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  }
  const base = R.body.getBoundingClientRect();
  const lh = parseFloat(getComputedStyle(F.blk).lineHeight) || 28;
  const pad = (w) => { const hgt = w.bottom - w.top, extra = Math.max(0, (lh - hgt) / 2) * 0.6; return { l: w.left - base.left - 5, r: w.right - base.left + 5, t: w.top - base.top - extra - 2, b: w.bottom - base.top + extra + 2 }; };
  R.body.querySelectorAll('svg.f-shape').forEach((el) => el.remove());
  if (rows.length === 1) {
    // 一行：一个框，从上一行滑过来
    const p = pad(rows[0]);
    const el = old[0] || R.body.appendChild(h('div.f-box'));
    Object.assign(el.style, { left: `${p.l}px`, top: `${p.t}px`, width: `${p.r - p.l}px`, height: `${p.b - p.t}px` });
    old.slice(1).forEach((x) => x.remove());
    return;
  }
  old.forEach((x) => x.remove());
  // 好几行：沿着句子的形状画一个轮廓（换栏 / 换页时分成几段）
  const groups = [];
  for (const w of rows) { const g = groups[groups.length - 1]; const last = g?.[g.length - 1]; if (last && w.top > last.top && Math.abs(w.left - last.left) < 120 && w.top - last.bottom < lh) g.push(w); else groups.push([w]); }
  for (const g of groups) {
    const ps = g.map(pad);
    for (let i = 0; i < ps.length - 1; i++) { const mid = (ps[i].b + ps[i + 1].t) / 2; ps[i].b = mid; ps[i + 1].t = mid; }
    const x0 = Math.min(...ps.map((p) => p.l)) - 2, y0 = ps[0].t - 2, x1 = Math.max(...ps.map((p) => p.r)) + 2, y1 = ps[ps.length - 1].b + 2;
    const pts = [];
    ps.forEach((p) => { pts.push([p.r, p.t], [p.r, p.b]); });
    [...ps].reverse().forEach((p) => { pts.push([p.l, p.b], [p.l, p.t]); });
    const d = 'M' + pts.map(([x, y]) => `${(x - x0).toFixed(1)},${(y - y0).toFixed(1)}`).join('L') + 'Z';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'f-shape');
    Object.assign(svg.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    svg.setAttribute('viewBox', `0 0 ${x1 - x0} ${y1 - y0}`);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
    R.body.append(svg);
  }
}
addEventListener('resize', () => { if (F.on) requestAnimationFrame(() => paintFocus()); });
// 这句在不在眼前（手动滚动、翻页之后就不在了）
function sentVisible() {
  const rs = F.blk?.isConnected && sentRect();
  if (!rs) return false;
  const box = R.scroller.getBoundingClientRect();
  return rs.some((x) => x.bottom > box.top + 10 && x.top < box.bottom - 10 && x.right > box.left + 5 && x.left < box.right - 5);
}
// 从屏幕上看到的第一句开始
function focusFirstVisible() {
  const box = R.scroller.getBoundingClientRect();
  for (const blk of focusBlocks()) {
    const br = blk.getBoundingClientRect();
    if (br.bottom < box.top + 40 || br.top > box.bottom || br.right < box.left || br.left > box.right) continue;
    for (const [a, b] of unitsOf(blk)) {
      let rs; try { rs = [...rangeIn(blk, a, b).getClientRects()].filter((x) => x.width > 1); } catch { continue; }
      if (rs.some((x) => x.bottom > box.top + 40 && x.top < box.bottom && x.right > box.left && x.left < box.right)) { Object.assign(F, { blk, a, b }); return true; }
    }
  }
  return false;
}
// 把这句带到眼前：上下滚动时放在屏幕上三分之一处；左右翻页时翻到它所在的那页
async function keepInView() {
  const rs = sentRect();
  if (!rs) return;
  const box = R.scroller.getBoundingClientRect();
  if (look.flow === 'paged') {
    const first = rs[0];
    if (first.left >= box.right - 5) await turnPage(1);
    else if (first.right <= box.left + 5) await turnPage(-1);
    return;
  }
  const top = rs[0].top - box.top, bottom = rs[rs.length - 1].bottom - box.top, hgt = box.height;
  if (top < hgt * 0.18 || bottom > hgt * 0.72) {
    F.autoAt = Date.now();
    const want = Math.max(0, R.scroller.scrollTop + top - hgt * 0.3), from = R.scroller.scrollTop;
    R.scroller.scrollTo({ top: want, behavior: 'smooth' });
    setTimeout(() => { if (Math.abs(R.scroller.scrollTop - from) < 2 && Math.abs(want - from) > 2) R.scroller.scrollTop = want; }, 450); // 平滑滚动没动起来时直接到位
  }
}
async function focusStep(dir) {
  if (!F.blk?.isConnected || !sentVisible()) { if (!focusFirstVisible()) return false; paintFocus(); focusMark(); return true; }
  const list = unitsOf(F.blk);
  let k = unitAt(list, F.a);
  k += dir;
  if (k >= 0 && k < list.length) { [F.a, F.b] = list[k]; }
  else {
    let blocks = focusBlocks(), i = blocks.indexOf(F.blk) + dir;
    if (i >= blocks.length && R.last < R.n - 1) { await loadNext(2); blocks = focusBlocks(); }
    if (i < 0 && R.first > 0) { const cur = F.blk; await loadPrev(2); blocks = focusBlocks(); i = blocks.indexOf(cur) - 1; }
    // 跳过没有句子的块（只有图片说明符号之类）
    while (blocks[i] && !unitsOf(blocks[i]).length) i += dir;
    const nb = blocks[i];
    if (!nb) { focusPause(); toast(dir > 0 ? __('读完了') : __('已经是开头')); return false; }
    const sl = unitsOf(nb);
    F.blk = nb; [F.a, F.b] = dir > 0 ? sl[0] : sl[sl.length - 1];
  }
  paintFocus();
  await keepInView();
  focusMark();
  return true;
}
// 记下读到哪（按这句所在的段落）
function focusMark() {
  const sec = F.blk?.closest('.pg');
  if (!sec) return;
  const all = [...sec.querySelectorAll('.blk')];
  const page = Number(sec.dataset.page), para = Math.max(0, all.indexOf(F.blk));
  R.pos = { page, para, count: all.length, snippet: F.blk.textContent.slice(F.a, F.a + 40) };
  R.pageLbl.textContent = `${page + 1} / ${R.n}`;
  R.prog.firstChild.style.width = `${((page + (all.length ? para / all.length : 0)) / R.n) * 100}%`;
  savePos();
}
function dwell() {
  const t = F.blk.textContent.slice(F.a, F.b);
  const cjk = (t.match(/[㐀-鿿]/g) || []).length;
  const words = t.split(/\s+/).filter(Boolean).length + cjk / 2;
  const last = unitsOf(F.blk).at(-1)?.[0] === F.a;
  return Math.max(fset.unit === 'line' ? 700 : fset.minDwell, (words / fset.wpm) * 60000) + (last ? fset.paraPause : 0);
}
function schedule() {
  clearTimeout(F.timer);
  if (!F.playing) return;
  F.timer = setTimeout(async () => { if (!F.playing || !R) return; if (await focusStep(1)) schedule(); }, dwell());
}
async function focusPlay() {
  if (!F.on) return;
  if (!sentVisible()) { focusFirstVisible(); paintFocus(); }
  F.playing = true; updateFocusBar(); schedule();
  try { F.wake = await navigator.wakeLock?.request('screen'); } catch {} // 自动播放时屏幕不自动变暗锁屏
}
function focusPause() {
  if (!F.playing) return;
  F.playing = false; clearTimeout(F.timer); updateFocusBar();
  F.wake?.release?.().catch?.(() => {}); F.wake = null;
}
function focusOn() {
  if (look.mode === 'page') { toast(__('聚焦要在“重排”或“智能重排”版式下用（Aa 里切换）')); return; }
  if (!focusFirstVisible()) { toast(__('这一屏没有可聚焦的文字')); return; }
  F.on = true;
  R.body.closest('.reader').classList.add('focusing'); // 聚焦时不自动断字：排版会变一点，下面按原来的位置重新找那一句 / 一行
  document.body.classList.add('immersive');
  { const list = unitsOf(F.blk); const k = unitAt(list, F.a); if (list[k]) [F.a, F.b] = list[k]; }
  R.focusBar ||= buildFocusBar();
  R.body.closest('.reader').append(R.focusBar);
  paintFocus(); showSentPage(); keepInView(); focusMark(); updateFocusBar();
  if (!LS.get('tipFocus', false)) { LS.set('tipFocus', true); toast(__('聚焦：点屏幕读下一句（左下角可换成逐行），点最上面回上一句；▶ 自动往下走。长按照样能翻译、高亮'), { timeout: 6000 }); }
}
// 下面留出控制条的位置后，左右翻页的分页会变：直接翻到这句所在的那页
function showSentPage() {
  if (look.flow !== 'paged') return;
  const rs = sentRect(); if (!rs) return;
  const sc = R.scroller, w = sc.clientWidth;
  sc.scrollLeft = Math.max(0, Math.floor((rs[0].left - sc.getBoundingClientRect().left + sc.scrollLeft + 2) / w) * w);
}
function focusOff() {
  const keep = F.blk;
  focusPause();
  F.on = false; F.blk = null;
  clearFocusPaint();
  document.querySelector('.reader')?.classList.remove('focusing');
  document.body.classList.remove('immersive');
  R?.focusBar?.remove();
  if (keep?.isConnected) reveal(keep);
}
function buildFocusBar() {
  const speed = h('b.f-speed', {}, '');
  const play = h('button.f-play', { onclick: (e) => { e.stopPropagation(); F.playing ? focusPause() : focusPlay(); } }, '▶');
  const adj = (d) => (e) => { e.stopPropagation(); fset.wpm = Math.max(80, Math.min(600, fset.wpm + d)); LS.set('focus', fset); updateFocusBar(); };
  const unit = h('button.f-unit', { title: __('逐句 / 逐行'), onclick: (e) => { e.stopPropagation(); setUnit(fset.unit === 'line' ? 'sentence' : 'line'); } }, '');
  const bar = h('div.focusbar', { onclick: (e) => e.stopPropagation() },
    unit,
    h('button', { title: __('上一句'), onclick: (e) => { e.stopPropagation(); focusStep(-1).then(() => F.playing && schedule()); } }, '‹'),
    play,
    h('button', { title: __('下一句'), onclick: (e) => { e.stopPropagation(); focusStep(1).then(() => F.playing && schedule()); } }, '›'),
    h('span.f-sp', {}, h('button', { onclick: adj(-20) }, '−'), speed, h('button', { onclick: adj(20) }, '+')),
    h('button.f-x', { title: __('退出聚焦'), onclick: (e) => { e.stopPropagation(); focusOff(); } }, '✕'));
  bar._play = play; bar._speed = speed; bar._unit = unit;
  return bar;
}
function updateFocusBar() {
  const b = R?.focusBar;
  if (!b) return;
  b._play.textContent = F.playing ? '❚❚' : '▶';
  b._play.classList.toggle('on', F.playing);
  b._speed.textContent = __`${fset.wpm} 词/分`;
  b._unit.textContent = fset.unit === 'line' ? __('逐行') : __('逐句');
}
// 聚焦时点屏幕：播放中 → 暂停；否则下一句（点最上面四分之一 → 上一句）
function focusTap(e) {
  if (F.playing) { focusPause(); toast(__('已暂停'), { timeout: 1000 }); return; }
  const back = look.flow === 'paged' ? e.clientX / innerWidth < 0.25 : e.clientY / innerHeight < 0.25;
  focusStep(back ? -1 : 1);
}
// 重排 / 智能重排换掉了段落：按页、段号找回同一段
function refocusAfterRepaint() {
  if (!F.on || F.blk?.isConnected) return;
  const page = R.pos?.page, para = R.pos?.para;
  const sec = R.body.querySelector(`.pg[data-page="${page}"]`);
  const nb = sec && [...sec.querySelectorAll('.blk')][para];
  if (nb && unitsOf(nb).length) { F.blk = nb; [F.a, F.b] = unitsOf(nb)[0]; paintFocus(); }
}

// ---------- 目录 ----------
// 优先用电脑上“AI 整理”过的目录，其次 PDF 自带的书签，都没有就从正文里找标题（字号明显大的行）
async function tocEntries() {
  if (R.toc) return R.toc;
  if (R.tocAI) return (R.toc = { source: __('电脑上 AI 整理的目录'), items: R.tocAI.map((e) => ({ title: e.title || e.text, page: e.page, level: e.level || 1 })) });
  const outline = await R.pdf.getOutline().catch(() => null);
  if (outline?.length) {
    const items = [];
    const walk = async (list, level) => {
      for (const it of list) {
        let page = null;
        try {
          const dest = typeof it.dest === 'string' ? await R.pdf.getDestination(it.dest) : it.dest;
          if (dest?.[0] != null) page = typeof dest[0] === 'object' ? await R.pdf.getPageIndex(dest[0]) : Number(dest[0]);
        } catch {}
        if (page != null) items.push({ title: it.title, page, level });
        if (it.items?.length && level < 3) await walk(it.items, level + 1);
      }
    };
    await walk(outline, 1);
    // 有的书签只是页码（JSTOR 的“p.64”这种）：不算目录
    const junk = items.filter((it) => /^(p\.?|page|第)?\s*\d+\s*(页)?$/i.test(String(it.title).trim())).length;
    if (items.length && junk < items.length * 0.5) return (R.toc = { source: __('PDF 自带的目录'), items });
  }
  return null;
}
async function smartToc(onProgress) {
  const cands = [];
  const max = Math.min(R.n, 200);
  // 标题的样子：字号明显大；或者单独成段、很短、不以句号结尾，而且全大写 / 带章节编号（1. / 2.3 / II. / 第一章）
  const looks = (t) => {
    if (t.length < 3 || t.length > 110 || /[.。,，;；:：]$/.test(t) || /^\d+$/.test(t)) return 0;
    const letters = t.replace(/[^A-Za-zÀ-ÿ]/g, '');
    if (/^(\d+(\.\d+){1,3})\.?\s+\S/.test(t)) return 2;
    if (/^(\d{1,2}|[IVX]{1,5}|[A-H])\.?\s+[A-ZÀ-Ý\u4e00-\u9fff]/.test(t) || /^第[一二三四五六七八九十\d]+[章节部分]/.test(t)) return 1;
    if (letters.length >= 4 && letters === letters.toUpperCase() && t.split(/\s+/).length <= 14) return 1;
    return 0;
  };
  for (let n = 0; n < max; n++) {
    const blocks = R.blocks?.[n] || await pageBlocks(n);
    (R.blocks ||= {})[n] = blocks;
    for (const b of blocks) {
      const t = b.text.trim();
      const lv = b.kind === 'h' && t.length > 2 && t.length < 160 && !/^\d+$/.test(t) ? (/^\d+\.\d/.test(t) ? 2 : 1) : b.kind === 'p' ? looks(t) : 0;
      if (lv) cands.push({ title: t, page: n, level: lv });
    }
    onProgress?.(n + 1, max);
  }
  // 每页都出现的页眉（去掉数字后一样）不算
  const key = (t) => t.toLowerCase().replace(/[\d\s]+/g, ' ').trim();
  const count = new Map();
  for (const c of cands) count.set(key(c.title), (count.get(key(c.title)) || 0) + 1);
  const kept = cands.filter((c) => count.get(key(c.title)) < 3);
  // 被另一栏隔开的全大写标题碎片（“PACKAGED CAREERS:”“THE EVOLVING ROLE OF TALENT”“AGENCIES”）合成一个
  const isCaps = (t) => { const L = t.replace(/[^A-Za-zÀ-ÿ]/g, ''); return L.length >= 3 && L === L.toUpperCase(); };
  const items = [];
  for (const c of kept) {
    const prev = items[items.length - 1];
    if (prev && prev.page === c.page && isCaps(prev.title) && isCaps(c.title) && (prev.title.length + c.title.length) < 110 && !/^(\d|[IVX]+\.)/.test(c.title)) prev.title = `${prev.title} ${c.title}`;
    else items.push({ ...c });
  }
  return (R.toc = { source: __('从正文里找出的标题'), items });
}
async function tocSheet() {
  if (!R?.pdf) return;
  const list = h('div.toc-list', {}, h('div.small.muted', {}, __('读取目录…')));
  const src = h('div.small.muted');
  openSheet(h('div.sheet-title', {}, __('目录')), src, list);
  let toc = await tocEntries();
  if (!toc) toc = await smartToc((i, n) => { list.firstChild.textContent = __`正在找标题… ${i}/${n} 页`; });
  if (!sheet) return;
  src.replaceChildren(...[toc.items.length ? toc.source : '', toc.source !== __('从正文里找出的标题') ? h('button.toc-alt', { onclick: async () => { R.toc = null; list.replaceChildren(h('div.small.muted', {}, __('正在找标题…'))); await smartToc((i, n) => { list.firstChild.textContent = __`正在找标题… ${i}/${n} 页`; }); tocSheet(); } }, __('改用正文里的标题')) : null].filter(Boolean));
  const cur = R.pos?.page ?? R.first;
  let active = -1;
  toc.items.forEach((it, i) => { if (it.page <= cur) active = i; });
  list.replaceChildren(...(toc.items.length ? toc.items.map((it, i) => h(`button.toc-item.lv${Math.min(3, it.level)}${i === active ? '.on' : ''}`, { onclick: () => { closeSheet(); jumpTo(it.page, it.title); } },
    h('span', {}, it.title), h('span.pg', {}, String(R.labels?.[it.page] || it.page + 1)))) : [h('div.small.muted', {}, __('这篇没有找到目录（可能是扫描版，或者没有明显的标题）'))]));
  list.querySelector('.on')?.scrollIntoView({ block: 'center' });
}
// 跳到某一页（已经加载了就直接滚过去；否则从那一页重新加载），有标题时定位到标题
async function jumpTo(page, title) {
  let sec = R.body.querySelector(`.pg[data-page="${page}"]`);
  if (!sec) {
    while (loading) await new Promise((r) => setTimeout(r, 50));
    R.body.querySelectorAll('.pg, .theend').forEach((el) => el.remove());
    R.first = page; R.last = page - 1;
    updateTopMore();
    await loadNext(2);
    sec = R.body.querySelector(`.pg[data-page="${page}"]`);
  }
  if (!sec) return;
  const want = normMap(String(title || '')).out.trim().slice(0, 30);
  const head = want && [...sec.querySelectorAll('.blk')].find((b) => normMap(b.textContent).out.includes(want));
  reveal(head || sec);
  if (look.flow !== 'paged') R.scroller.scrollTop -= 8;
  onScroll();
}

// Zotero 里的最新标注合并进来（在 Zotero 里新做的、电脑还没打开过的也能看到）
async function withZoteroAnnots(z, annots) {
  const zz = await api(`/api/zotero/annotations?key=${z[2]}${z[1] ? `&lib=${z[1]}` : ''}`).catch(() => null);
  if (!zz) return annots;
  const fromZ = (zz.annotations || []).filter((x) => ['highlight', 'underline', 'note', 'text', 'image'].includes(x.type) && x.position?.rects?.length)
    .map((x) => ({ id: x.key, type: x.type, page: x.position.pageIndex, rects: x.position.rects, text: x.text || '', comment: x.comment || '', color: x.color || '#ffd400', pageLabel: x.pageLabel, sortIndex: x.sortIndex, origin: 'zotero', synced: true }));
  const ids = new Set(fromZ.map((a) => a.id));
  return [...annots.filter((a) => !ids.has(a.id)), ...fromZ.filter((a) => a.type !== 'note')];
}

// ---------- 批量下载到手机 ----------
// 一篇：PDF、阅读位置、标注、已有的智能重排结果，全部存进手机（pinned，一直留着）
async function downloadOne(d) {
  const id = d.id;
  const z = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(id);
  const old = await off.getDoc(id).catch(() => null);
  let path = d.path || (id.startsWith('path:') ? id.slice(5) : null), zinfo = null;
  if (z) { zinfo = await api(`/api/zotero/open?key=${z[2]}${z[1] ? `&lib=${z[1]}` : ''}`, { noRetry: true }); path = zinfo.path; }
  if (!path) throw new Error(__('找不到文件'));
  const state = await api(`/api/state?id=${enc(id)}`).catch(() => ({}));
  let pdf = old?.pdf && old.path === path && old.size ? old.pdf : null;
  if (!pdf) pdf = await (await api(`/api/file?path=${enc(path)}`, { raw: true })).arrayBuffer();
  let annots = (state.annotations || []).filter((a) => a && Number.isFinite(a.page) && a.type !== 'note' && (a.text || a.rects?.length));
  if (z) annots = await withZoteroAnnots(z, annots);
  const aiCache = await api(`/api/reflow?id=${enc(id)}`).catch(() => old?.aiCache || { pages: {} });
  const title = stripTags(d.title || zinfo?.title || state.title || path.split('/').pop().replace(/\.pdf$/i, ''));
  await off.putDoc({ id, title, meta: { path, zoteroKey: z?.[2] || null, zoteroLib: z?.[1] || null, creators: d.creators || zinfo?.creators || '', year: d.year || zinfo?.year || '' },
    path, size: pdf.byteLength, pdf, pinned: true,
    state: { position: state.position, mobilePos: state.mobilePos, mobileAt: state.mobileAt, savedAt: state.savedAt, title: state.title },
    annots, aiCache, tocAI: Array.isArray(state.tocAI) && state.tocAI.length ? state.tocAI : old?.tocAI || null, openedAt: old?.openedAt || 0 });
  return pdf.byteLength;
}

let batch = null; // 正在批量下载：{ total, done, failed, bytes, stop, label }
function batchText() { return batch ? __`正在下载 ${batch.done}/${batch.total}${batch.failed ? __`（${batch.failed} 篇失败）` : ''} · ${Math.round(batch.bytes / 1048576)} MB` : ''; }
function showBatch() {
  document.querySelectorAll('.batch-bar').forEach((el) => { el.hidden = !batch; el.querySelector('.bb-t').textContent = batchText(); el.querySelector('.bb-f').style.width = batch ? `${Math.round(batch.done / Math.max(1, batch.total) * 100)}%` : '0'; });
}
async function runBatch(label, docs) {
  if (batch) { toast(__('正在下载另一批，等它完成')); return; }
  const saved = new Map((await off.allDocs().catch(() => [])).map((x) => [x.id, x]));
  const todo = docs.filter((d) => d?.id && !(saved.get(d.id)?.pinned && saved.get(d.id)?.pdf));
  const already = docs.length - todo.length;
  if (!todo.length) { toast(__`这 ${docs.length} 篇都已经下载到手机了`); return; }
  try { await navigator.storage?.persist?.(); } catch {} // 请求系统不要自动清掉这些文件
  batch = { label, total: todo.length, done: 0, failed: 0, bytes: 0, stop: false, errors: [] };
  let wake = null;
  try { wake = await navigator.wakeLock?.request('screen'); } catch {} // 下载时屏幕别锁（锁屏后网页会暂停）
  toast(__`开始下载“${label}”${todo.length} 篇${already ? __`（另外 ${already} 篇已经在手机上）` : ''}：先别锁屏、别切走`, { timeout: 4500 });
  showBatch();
  for (const d of todo) {
    if (batch.stop) break;
    try { batch.bytes += await downloadOne(d); } catch (e) {
      batch.failed++; batch.errors.push(`${stripTags(d.title || d.id).slice(0, 40)}：${e.message}`);
      if (e.offline && !online) { batch.stop = true; toast(__('连不上电脑了，下载暂停；连上后再点一次，会接着下没下完的'), { error: true, timeout: 6000 }); }
    }
    batch.done++;
    showBatch();
  }
  const b = batch;
  batch = null;
  try { await wake?.release(); } catch {}
  showBatch();
  if (!b.stop) toast(__`“${label}”下载完了：${b.done - b.failed} 篇，${Math.round(b.bytes / 1048576)} MB${b.failed ? __`；${b.failed} 篇没下载成功（${b.errors[0]}）` : ''}`, { timeout: 7000 });
  if (LS.get('tab') === 'saved' && !R) route();
}

// 选一批：在读 / 未读、文献矩阵、Zotero 分类
async function batchSheet() {
  if (!online) { toast(__('要连着电脑才能下载')); return; }
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const info = await off.storageInfo().catch(() => ({ count: 0, mb: 0 }));
  const list = h('div.batch-list', {}, h('div.small.muted', {}, __('加载中…')));
  openSheet(h('div.sheet-title', {}, __('批量下载到手机')),
    h('div.small.muted', {}, __`下载好的文献没网、电脑关机时也能读，高亮、笔记、读到哪会在连回电脑时同步。手机上现在存了 ${info.count} 篇，约 ${info.mb} MB${est?.quota ? __`；还能存约 ${Math.round((est.quota - est.usage) / 1073741824 * 10) / 10} GB` : ''}。`),
    list);
  const [status, matrix, libs] = await Promise.all([api('/api/readstatus').catch(() => ({})), api('/api/matrix').catch(() => ({ matrices: [] })), api('/api/zotero/libraries').catch(() => [])]);
  const byStatus = (st) => Object.keys(status).filter((id) => status[id]?.status === st).map((id) => ({ id }));
  const pick = (label, sub, getDocs) => h('button.pick', { onclick: async () => {
    closeSheet();
    toast(__`正在整理“${label}”的文献…`);
    try {
      const docs = await getDocs();
      const withTitles = await titlesFor(docs);
      if (!withTitles.length) { toast(__('这里没有带 PDF 的文献')); return; }
      runBatch(label, withTitles);
    } catch (e) { toast(__`没取到文献：${e.message}`, { error: true }); }
  } }, h('div', {}, label), sub ? h('div.small.muted', {}, sub) : null);
  const items = [
    h('div.sec', {}, __('阅读状态')),
    pick(__('在读'), __`${byStatus('reading').length} 篇`, () => byStatus('reading')),
    pick(__('未读（已加进书库但还没读）'), __`${byStatus('unread').length} 篇`, () => byStatus('unread')),
  ];
  if (matrix.matrices?.length) items.push(h('div.sec', {}, __('文献矩阵')), ...matrix.matrices.map((m) => pick(m.name, __`${m.rows.length} 篇`, () => m.rows.map((r) => ({ id: r.id, title: r.title, path: r.path })))));
  // Zotero 分类（含群组文库），按层级缩进
  const zsec = h('div', {}, h('div.sec', {}, __('Zotero 分类')), h('div.small.muted', {}, __('加载 Zotero 分类…')));
  items.push(zsec);
  list.replaceChildren(...items);
  const out = [];
  for (const lib of libs.length ? libs : [{ id: 'user', name: __('我的文库') }]) {
    const cols = await api(`/api/zotero/collections${lib.id === 'user' ? '' : `?lib=${lib.id}`}`).catch(() => []);
    if (!cols.length) continue;
    if (libs.length > 1) out.push(h('div.batch-lib', {}, lib.name));
    const kids = new Map();
    for (const c of cols) { const k = c.parent || ''; if (!kids.has(k)) kids.set(k, []); kids.get(k).push(c); }
    const walk = (parent, depth) => {
      for (const c of kids.get(parent) || []) {
        const btn = pick(c.name, __`${c.count} 条（只算这个分类本身，不含子分类）`, () => zoteroCollectionDocs(c.key, lib.id));
        btn.style.marginLeft = `${depth * 14}px`; btn.style.width = `calc(100% - ${depth * 14}px)`;
        out.push(btn);
        walk(c.key, depth + 1);
      }
    };
    walk('', 0);
  }
  zsec.replaceChildren(h('div.sec', {}, __('Zotero 分类')), ...(out.length ? out : [h('div.small.muted', {}, __('没取到 Zotero 分类（电脑上的 Zotero 要开着）'))]));
}
// 一个 Zotero 分类里带 PDF 的条目
async function zoteroCollectionDocs(key, lib) {
  const docs = [];
  for (let start = 0; start < 2000; start += 100) {
    const r = await api(`/api/zotero/items?${new URLSearchParams({ collection: key, limit: 100, start, ...(lib && lib !== 'user' ? { lib } : {}) })}`);
    for (const it of r.items || []) if (it.attachmentKey) docs.push({ id: `zotero:${lib && lib !== 'user' ? `${lib}:` : ''}${it.attachmentKey}`, title: stripTags(it.title), creators: it.creators, year: it.year });
    if (!r.items?.length || docs.length >= (r.total || 0) || r.items.length < 100) break;
  }
  return docs;
}
// 补上题目（阅读状态里只有 id）
async function titlesFor(docs) {
  const need = docs.filter((d) => !d.title);
  if (need.length) {
    const [recent, lib] = await Promise.all([api('/api/recent').catch(() => []), api('/api/library').catch(() => ({ docs: {} }))]);
    const ms = await metas(need.map((d) => d.id));
    need.forEach((d, i) => { const r = recent.find((x) => x.id === d.id) || lib.docs?.[d.id] || {}; d.title = r.title || ms[i]?.title || d.id; d.creators ||= r.creators || ms[i]?.creators; d.year ||= r.year || ms[i]?.year; d.path ||= r.path; });
  }
  return docs;
}

// ---------- 下载到手机 ----------
async function updateDlBtn() {
  if (!R?.dl) return;
  const d = await off.getDoc(R.id).catch(() => null);
  R.dl.textContent = d?.pinned ? __('⬇ 已下载') : '⬇';
  R.dl.classList.toggle('on', Boolean(d?.pinned));
}
async function downloadSheet() {
  const d = await off.getDoc(R.id).catch(() => null);
  const info = await off.storageInfo().catch(() => ({ count: 0, mb: 0 }));
  const todo = [];
  for (let n = 0; n < R.n; n++) if (!(R.aiCache?.pages?.[n] && (R.aiCache.pages[n].v || 1) >= REFLOW_V)) todo.push(n);
  const pin = async (withAI) => {
    await off.putDoc({ id: R.id, title: R.title, meta: R.meta, pinned: true, annots: R.annots, aiCache: R.aiCache, tocAI: R.tocAI });
    updateDlBtn();
    closeSheet();
    toast(__('已下载到手机：没网、电脑关机时也能读'));
    if (withAI) {
      if (look.mode !== 'ai') { look.mode = 'ai'; applyLook(); }
      // 后台把每页都排好（不用打开那一页）
      for (const n of todo) { if (!R.lines?.[n]) { try { (R.blocks ||= {})[n] = await pageBlocks(n); } catch {} } queueAI(n); }
      toast(__`正在后台智能重排 ${todo.length} 页（约 ${Math.ceil(todo.length * 20 / 60)} 分钟），排好的会自动存到手机`, { timeout: 5000 });
    }
  };
  openSheet(h('div.sheet-title', {}, __('下载到手机')),
    h('div.small.muted', {}, d?.pdf ? __`这篇已经在手机上有一份（${d.pinned ? __('已下载，一直留着') : __('最近读过自动存的')}）。` : __('把这篇存到手机上，没网、电脑关机时也能读。')),
    h('div.small.muted', { style: { margin: '6px 0 10px' } }, __`手机上现在存了 ${info.count} 篇，约 ${info.mb} MB。`),
    d?.pinned ? h('button.pick', { onclick: async () => { await off.patchDoc(R.id, { pinned: false }); updateDlBtn(); closeSheet(); toast(__('已取消下载（最近读过的仍会自动留一阵）')); } }, __('取消下载')) : null,
    !d?.pinned ? h('button.pick', { onclick: () => pin(false) }, __('下载（PDF、已有的重排结果和标注）')) : null,
    online && todo.length ? h('button.pick', { onclick: () => pin(true) }, __`下载，并把剩下 ${todo.length} 页智能重排做完（用最省的模型）`) : null,
    online ? null : h('div.small.muted', {}, __('现在连不上电脑：只能用手机上已有的内容。')));
}

// ---------- 外观 / 状态 ----------
function lookSheet() {
  const seg = (key, opts) => h('div.seg', {}, ...opts.map(([v, l]) => h(`button${look[key] === v ? '.on' : ''}`, { onclick: () => { look[key] = v; applyLook(); if (key === 'mode') rerenderPages(); lookSheet(); } }, l)));
  openSheet(h('div.sheet-title', {}, __('阅读设置')),
    h('div.lk-row', {}, h('span', {}, __('字号')), h('button.icon', { onclick: () => { look.size = Math.max(13, look.size - 1); applyLook(); lookSheet(); } }, 'A−'), h('b', {}, look.size), h('button.icon', { onclick: () => { look.size = Math.min(30, look.size + 1); applyLook(); lookSheet(); } }, 'A+')),
    h('div.lk-row', {}, h('span', {}, __('行距')), seg('lh', [[1.5, __('紧')], [1.75, __('中')], [2.05, __('松')]])),
    h('div.lk-row', {}, h('span', {}, __('主题')), seg('theme', [['auto', __('跟随系统')], ['light', __('浅')], ['sepia', __('米黄')], ['dark', __('深')]])),
    h('div.lk-row', {}, h('span', {}, __('字体')), seg('font', [['serif', __('衬线')], ['sans', __('无衬线')]])),
    h('div.lk-row', {}, h('span', {}, __('翻页')), h('div.seg', {}, ...[['scroll', __('上下滚动')], ['paged', __('左右翻页')]].map(([v, l]) => h(`button${look.flow === v ? '.on' : ''}`, { onclick: () => { if (look.flow === v) return; look.flow = v; applyLook(); savePosNow(); closeSheet(); route(); } }, l)))),
    h('div.lk-row', {}, h('span', {}, __('版式')), seg('mode', [['reflow', __('重排')], ['ai', __('✨ 智能重排')], ['page', __('原版页面')]])),
    look.mode === 'ai' ? h('div.small.muted', {}, __('智能重排：用最省的模型（和“翻译”同一个服务里最便宜的，比如 mini / Haiku）把每页重新分段、合并标题、去掉页眉页码，不改原文；每页只排一次，结果存在电脑上，下次打开直接用。排好的页在页末标 ✨。')) : null,
    h('div.small.muted', {}, __('重排会把 PDF 的文字重新排成适合手机的段落；图表、公式看不清时，点页末的“看原页”，或切到原版页面。')),
    h('div.lk-row', {}, h('span', {}, __('界面语言')), h('div.seg', {}, ...LANGS.map(([c, n]) => h(`button${c === lang ? '.on' : ''}`, { onclick: () => { if (c !== lang) { savePosNow?.(); setLang(c); } } }, n)))),
    h('button.pick', { style: { marginTop: '12px' }, onclick: () => phoneAISheet() }, __`手机上的 AI（离线翻译）：${phoneAI?.key ? __('已设置') : __('未设置')}`));
}

// 手机上的 AI key：填 key、选模型、什么时候用
async function phoneAISheet() {
  await phoneAIReady;
  const cur = phoneAI ? { ...phoneAI, provider: phoneProv() } : { provider: 'deepseek', key: '', model: '', mode: 'fallback' };
  const prov = h('select.search', {}, ...Object.entries(PHONE_PROVIDERS).map(([v, p]) => h('option', { value: v, selected: v === cur.provider }, p.label)));
  const key = h('input.search', { type: 'password', autocomplete: 'off', value: cur.key || '' });
  const model = h('select.search');
  const intro = h('div.small.muted');
  const fill = () => {
    const p = PHONE_PROVIDERS[prov.value];
    key.placeholder = p.keyHint;
    model.replaceChildren(...p.models.map(([v, l]) => h('option', { value: v, selected: v === cur.model }, l)));
    intro.textContent = __`连不上电脑时，查词、翻译、解释直接从手机发给 ${p.label}，用你自己的 API key 按量付费（在 ${p.site} 创建 key、充值）。key 只存在这台手机上，不会发给电脑或别的地方。`;
  };
  prov.addEventListener('change', () => { if (prov.value !== cur.provider) key.value = ''; fill(); });
  fill();
  const mode = h('select.search', {}, h('option', { value: 'fallback', selected: cur.mode !== 'always' }, __('只在连不上电脑时用（平时用电脑上的订阅，不花钱）')), h('option', { value: 'always', selected: cur.mode === 'always' }, __('总是用手机上的 key')));
  const msg = h('div.small.muted');
  const save = async () => {
    const v = key.value.trim();
    phoneAI = v ? { provider: prov.value, key: v, model: model.value, mode: mode.value } : null;
    await off.kvSet('phoneAI', phoneAI).catch(() => {});
  };
  openSheet(h('div.sheet-title', {}, __('手机上的 AI')), intro,
    h('div.lk-col', {}, h('label.small', {}, __('AI 服务')), prov, h('label.small', {}, 'API key'), key, h('label.small', {}, __('模型')), model, h('label.small', {}, __('什么时候用')), mode),
    msg,
    h('div.tr-acts', {},
      h('button', { onclick: async () => { await save(); toast(phoneAI ? __('已保存') : __('已删除 key')); closeSheet(); } }, __('保存')),
      h('button', { onclick: async () => {
        await save();
        if (!phoneAI) { msg.textContent = __('先填 key'); return; }
        msg.textContent = __('测试中…');
        let out = '';
        try { await phoneStream({ system: '只回答“OK”。', messages: [{ role: 'user', content: 'ping' }], maxTokens: 50, onText: (t) => { out += t; } }); msg.textContent = __`可以用 ✓（${PHONE_PROVIDERS[phoneAI.provider].label} · ${phoneAI.model}）`; }
        catch (e) { msg.textContent = __`不行：${e.message}`; }
      } }, __('测试一下')),
      cur.key ? h('button', { onclick: async () => { phoneAI = null; await off.kvSet('phoneAI', null).catch(() => {}); toast(__('已从手机上删掉 key')); closeSheet(); } }, __('删除 key')) : null));
}
async function rerenderPages() {
  if (!R?.pdf) return;
  if (look.mode === 'ai' && !R.aiCache) R.aiCache = await api(`/api/reflow?id=${enc(R.id)}`).catch(() => ({ pages: {} }));
  const keep = R.pos;
  for (const sec of [...R.body.querySelectorAll('.pg')]) {
    const n = Number(sec.dataset.page);
    sec.replaceWith(pageSection(n, look.mode === 'page' ? [] : await pageBlocks(n)));
  }
  const kp = keep && R.body.querySelector(`.pg[data-page="${keep.page}"]`); if (kp) reveal(kp);
}
async function statusSheet() {
  const all = await api('/api/readstatus').catch(async () => (await off.kvGet('readstatus').catch(() => null)) || {});
  const st = all[R.id]?.status;
  openSheet(h('div.sheet-title', {}, __('阅读状态')), h('div.seg.big', {}, ...Object.entries({ unread: __('未读'), reading: __('在读'), read: __('已读') }).map(([k, l]) => h(`button${st === k ? '.on' : ''}`, { onclick: async () => { const ok = await send('/api/readstatus', { method: 'PUT', json: { id: R.id, status: k } }); all[R.id] = { status: k, updated: new Date().toISOString() }; off.kvSet('readstatus', all).catch(() => {}); toast(ok ? __`已标为“${l}”` : __`已标为“${l}”（离线，连上电脑后同步）`); closeSheet(); } }, l))));
}

// ---------- 长按单词：翻译 ----------
// 长按选文字：长按选中一个词，手指不松开继续拖，选区跟着延伸（短语、整句、几句都行）；
// 松手后弹出面板（翻译、高亮 / 划线、批注、摘录），选区两头有手柄，还能再拖着调整
function installLongPress(scroller) {
  let timer = 0, sx = 0, sy = 0, selecting = false;
  const cancel = () => clearTimeout(timer);
  scroller.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return cancel();
    const t = e.touches[0];
    sx = t.clientX; sy = t.clientY;
    cancel();
    timer = setTimeout(() => { R.longPressAt = Date.now(); selecting = startSel(sx, sy); }, 450);
  }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (selecting) { e.preventDefault(); extendSel(t.clientX, t.clientY); return; }
    if (Math.hypot(t.clientX - sx, t.clientY - sy) > 10) cancel();
  }, { passive: false });
  const end = () => { cancel(); if (selecting) { selecting = false; R.longPressAt = Date.now(); openSelSheet(); } };
  scroller.addEventListener('touchend', end, { passive: true });
  scroller.addEventListener('touchcancel', end, { passive: true });
  // 电脑上调试：右键当长按
  scroller.addEventListener('contextmenu', (e) => { e.preventDefault(); R.longPressAt = Date.now(); if (startSel(e.clientX, e.clientY)) openSelSheet(); });
}

function caretAt(x, y) {
  if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); return r && { node: r.startContainer, offset: r.startOffset }; }
  const p = document.caretPositionFromPoint?.(x, y);
  return p && { node: p.offsetNode, offset: p.offset };
}
const segOf = (text, offset, granularity) => {
  const seg = new Intl.Segmenter(undefined, { granularity });
  // 半开区间：一句的结尾就是下一句的开头，落在开头时算下一句
  for (const s of seg.segment(text)) if (offset >= s.index && offset < s.index + s.segment.length && (granularity !== 'word' || s.isWordLike)) return s;
  return null;
};


// 选区：{ blk, a, b, page }（a、b 是段落里的字偏移，按词对齐）
function wordAt(blk, off) {
  const text = blk.textContent;
  return segOf(text, off, 'word') || segOf(text, Math.max(0, off - 1), 'word') || { index: off, segment: text.slice(off, off + 1) };
}
function startSel(x, y) {
  const c = caretAt(x, y);
  const blk = c?.node?.parentElement?.closest('.blk');
  if (!blk || c.node.nodeType !== 3) return false;
  const w = wordAt(blk, textOffset(blk, c.node, c.offset));
  R.sel = { blk, a: w.index, b: w.index + w.segment.length, anchor: [w.index, w.index + w.segment.length], page: Number(blk.closest('.pg')?.dataset.page || 0) };
  navigator.vibrate?.(8);
  drawSel();
  return true;
}
// 拖到哪里，选区就延伸到哪里（只在同一段里；拖出这一段就停在段首 / 段尾）
function offsetAt(x, y) {
  const S = R.sel;
  // 面板的半透明背景、选区标记、手柄会挡住下面的字：查字的时候让它们暂时“透明”
  // 拖手柄时（body.sel-dragging）面板和手柄已经不挡点击测试，不用每次切换
  const dragging = document.body.classList.contains('sel-dragging');
  const cover = dragging ? [] : [...document.querySelectorAll('.sheet-wrap, .sel-h')];
  cover.forEach((el) => { el.dataset.pe = el.style.pointerEvents; el.style.pointerEvents = 'none'; });
  const c = caretAt(x, y);
  cover.forEach((el) => { el.style.pointerEvents = el.dataset.pe || ''; });
  if (c?.node && S.blk.contains(c.node) && c.node.nodeType === 3) return textOffset(S.blk, c.node, c.offset);
  const r = S.blk.getBoundingClientRect();
  return y < r.top ? 0 : y > r.bottom ? S.blk.textContent.length : null;
}
function extendSel(x, y) {
  const S = R.sel;
  if (!S) return;
  const off = offsetAt(x, y);
  if (off == null) return;
  const w = wordAt(S.blk, Math.min(off, S.blk.textContent.length - 1));
  if (w.index < S.anchor[0]) { S.a = w.index; S.b = S.anchor[1]; } else { S.a = S.anchor[0]; S.b = Math.max(S.anchor[1], w.index + w.segment.length); }
  drawSel();
}
function selText() { const S = R.sel; return S ? S.blk.textContent.slice(S.a, S.b).trim() : ''; }
// 选区标记和两个手柄都复用同一批元素：拖动时不删不建（iPhone 上手指下的元素被删掉，后面的 touchmove 就收不到了）
const selEls = { marks: [], start: null, end: null };
function clearSelEls() {
  selEls.marks.forEach((el) => el.remove()); selEls.marks = [];
  selEls.start?.remove(); selEls.end?.remove(); selEls.start = selEls.end = null;
  document.querySelectorAll('.word-mark, .scope-mark, .sel-h').forEach((el) => el.remove());
}
function mkHandle(which) {
  const el = h(`div.sel-h.${which}`);
  const begin = (x, y) => {
    R.dragging = which;
    // 记下手指和手柄所指那一行的距离，拖的时候保持这个距离，开始拖时就不会跳
    const r = el.getBoundingClientRect();
    R.dragOff = { dx: Number(el.dataset.x) - x, dy: Number(el.dataset.y) - y };
    document.body.classList.add('sel-dragging');
    el.classList.add('drag');
  };
  el.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); const t = e.touches[0]; begin(t.clientX, t.clientY); }, { passive: false });
  el.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); begin(e.clientX, e.clientY); });
  document.body.append(el);
  return el;
}
function placeHandle(el, x, lineTop, lineBottom) {
  el.dataset.x = x; el.dataset.y = (lineTop + lineBottom) / 2;
  el.style.transform = `translate3d(${x}px, ${lineBottom}px, 0)`;
}
function drawSel(handles = false) {
  const S = R.sel;
  if (!S) { clearSelEls(); return; }
  document.querySelectorAll('.word-mark').forEach((el) => el.remove());
  const rects = [...rangeIn(S.blk, S.a, S.b).getClientRects()].filter((r) => r.width >= 1);
  while (selEls.marks.length < rects.length) { const m = h('div.scope-mark'); document.body.append(m); selEls.marks.push(m); }
  selEls.marks.forEach((m, i) => {
    const r = rects[i];
    if (!r) { m.style.display = 'none'; return; }
    m.style.display = '';
    Object.assign(m.style, { left: `${r.left - 1}px`, top: `${r.top}px`, width: `${r.width + 2}px`, height: `${r.height}px` });
  });
  if (!handles || !rects.length) { selEls.start?.remove(); selEls.end?.remove(); selEls.start = selEls.end = null; return; }
  selEls.start ||= mkHandle('start');
  selEls.end ||= mkHandle('end');
  const first = rects[0], last = rects[rects.length - 1];
  // 正在拖的那个手柄跟着手指走，另一个贴在选区端点
  if (R.dragging !== 'start') placeHandle(selEls.start, first.left, first.top, first.bottom);
  if (R.dragging !== 'end') placeHandle(selEls.end, last.right, last.top, last.bottom);
}
// 一段话的词边界只算一次（每次移动都重新分词太慢）
const wordCache = new WeakMap();
function wordsOf(blk) {
  const text = blk.textContent;
  let c = wordCache.get(blk);
  if (c?.text !== text) {
    const list = [];
    for (const s of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) if (s.isWordLike) list.push([s.index, s.index + s.segment.length]);
    c = { text, list }; wordCache.set(blk, c);
  }
  return c.list;
}
// 离 off 最近的词：拖开头手柄取词首，拖结尾手柄取词尾
function snapWord(blk, off, edge) {
  const list = wordsOf(blk);
  if (!list.length) return off;
  let lo = 0, hi = list.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid][1] <= off) lo = mid + 1; else hi = mid; }
  const w = list[lo];
  if (edge === 'start') return off >= w[0] ? w[0] : (lo > 0 && off - list[lo - 1][1] < w[0] - off ? list[lo - 1][0] : w[0]);
  return off >= w[0] ? w[1] : (lo > 0 ? list[lo - 1][1] : w[1]);
}
// 拖手柄调整选区：手指移动先记下来，每帧只算一次
let dragPt = null, dragRaf = 0;
function dragHandle(x, y) {
  dragPt = [x, y];
  if (!dragRaf) dragRaf = requestAnimationFrame(dragFrame);
}
function dragFrame() {
  dragRaf = 0;
  const S = R?.sel, which = R?.dragging;
  if (!S || !which || !dragPt) return;
  const o = R.dragOff || { dx: 0, dy: -22 };
  const x = dragPt[0] + o.dx, y = dragPt[1] + o.dy;
  const el = selEls[which];
  if (el) { el.dataset.x = x; el.style.transform = `translate3d(${x}px, ${y + 10}px, 0)`; }
  const off = offsetAt(x, y);
  if (off == null) return;
  if (which === 'start') { const a = Math.min(snapWord(S.blk, off, 'start'), S.b - 1); if (a === S.a) return; S.a = a; }
  else { const b = Math.max(snapWord(S.blk, off, 'end'), S.a + 1); if (b === S.b) return; S.b = b; }
  navigator.vibrate?.(3);
  drawSel(true);
  if (selUI) selUI.head.textContent = selText();
}
addEventListener('touchmove', (e) => { if (R?.dragging) { e.preventDefault(); const t = e.touches[0]; dragHandle(t.clientX, t.clientY); } }, { passive: false });
addEventListener('mousemove', (e) => { if (R?.dragging) dragHandle(e.clientX, e.clientY); });
const endDrag = () => {
  if (!R?.dragging) return;
  if (dragRaf) { cancelAnimationFrame(dragRaf); dragFrame(); }
  selEls[R.dragging]?.classList.remove('drag');
  document.body.classList.remove('sel-dragging');
  R.dragging = null; R.dragOff = null; dragPt = null;
  refreshSelSheet();
};
addEventListener('touchend', endDrag);
addEventListener('touchcancel', endDrag);
addEventListener('mouseup', endDrag);

function speak(text) {
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = /[一-鿿]/.test(text) ? 'zh-CN' : /[àâçéèêëîïôûùüÿœ]/i.test(text) ? 'fr-FR' : 'en-US'; speechSynthesis.speak(u); } catch {}
}

// 手机上的错误报给电脑（设置 → 手机 里能看到，也方便排查）
function reportErr(where, msg) { api('/api/clientlog', { method: 'POST', json: { where, msg: String(msg).slice(0, 500), ua: navigator.userAgent.slice(0, 120) } }).catch(() => {}); }
addEventListener('error', (e) => reportErr('js', `${e.message} @${e.filename?.split('/').pop()}:${e.lineno}`));
addEventListener('unhandledrejection', (e) => reportErr('promise', e.reason?.message || String(e.reason)));

// ---------- 手机上的 AI key（连不上电脑时也能翻译） ----------
// 存在手机的 IndexedDB 里，只发给你选的 AI 服务；不经过电脑
const PHONE_PROVIDERS = {
  deepseek: { label: 'DeepSeek', keyHint: 'sk-…', site: 'platform.deepseek.com', models: [['deepseek-chat', __('deepseek-chat（快，翻译用这个）')], ['deepseek-reasoner', __('deepseek-reasoner（会先思考，慢一些）')]] },
  anthropic: { label: 'Anthropic（Claude）', keyHint: 'sk-ant-…', site: 'platform.claude.com', models: [['claude-opus-5-5', __('Claude Opus 5.5（最好，查一次约 0.01 美元）')], ['claude-sonnet-5-5', __('Claude Sonnet 5.5（查一次约 0.005 美元）')], ['claude-haiku-5-5', __('Claude Haiku 5.5（最省，查一次约 0.0005 美元）')]] },
};
let phoneAI = null; // { provider, key, model, mode: 'fallback' | 'always' }
const phoneAIReady = off.kvGet('phoneAI').then((v) => { phoneAI = v || null; }).catch(() => {});
const phoneProv = () => PHONE_PROVIDERS[phoneAI?.provider] ? phoneAI.provider : 'anthropic'; // 早先存的 key 没有 provider：是 Anthropic 的
async function phoneStream(opts) {
  return phoneProv() === 'deepseek' ? deepseekStream(opts) : anthropicStream(opts);
}
// DeepSeek：OpenAI 兼容的 chat/completions，流式
async function deepseekStream({ system, messages, maxTokens, signal, onText }) {
  const res = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${phoneAI.key}` },
    body: JSON.stringify({ model: phoneAI.model || 'deepseek-chat', stream: true, max_tokens: Math.min(8000, Math.max(maxTokens || 2000, 2000)), messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages] }),
  }).catch(() => { throw new Error(__('连不上 DeepSeek（手机没网？）')); });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    const msg = j.error?.message || `HTTP ${res.status}`;
    throw new Error(res.status === 401 ? __('手机上的 DeepSeek key 不对（在 Aa → 手机上的 AI 里重新填）') : res.status === 402 ? __('DeepSeek 账户余额不足，去 platform.deepseek.com 充值') : res.status === 429 ? __('DeepSeek 请求太频繁，稍后再试') : __`DeepSeek 出错：${msg}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      let ev; try { ev = JSON.parse(data); } catch { continue; }
      const t = ev.choices?.[0]?.delta?.content; // reasoner 的思考过程（reasoning_content）不显示
      if (t) onText(t);
    }
  }
}
async function anthropicStream({ system, messages, maxTokens, signal, onText }) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-api-key': phoneAI.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: phoneAI.model || PHONE_PROVIDERS.anthropic.models[0][0], max_tokens: Math.max(maxTokens || 2000, 4000), stream: true, output_config: { effort: 'low' }, system, messages }),
  }).catch(() => { throw new Error(__('连不上 Anthropic（手机没网？）')); });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    const msg = j.error?.message || `HTTP ${res.status}`;
    throw new Error(res.status === 401 ? __('手机上的 AI key 不对（在 Aa → 手机上的 AI 里重新填）') : res.status === 429 ? __('AI 请求太频繁或额度用完了，稍后再试') : __`AI 出错：${msg}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const line = chunk.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') onText(ev.delta.text);
      else if (ev.type === 'message_delta' && ev.delta?.stop_reason === 'refusal') throw new Error(__('AI 拒绝回答这段内容'));
      else if (ev.type === 'error') throw new Error(ev.error?.message || __('AI 出错'));
    }
  }
}

// phoneOK：这个功能可以用手机上的 key（翻译、解释）；智能重排太费，不用
async function streamAI(opts) {
  await phoneAIReady;
  const usePhone = opts.phoneOK && phoneAI?.key;
  if (usePhone && (phoneAI.mode === 'always' || !online)) return phoneStream(opts);
  const hint = __('。想离线也能翻译：点“Aa”→“手机上的 AI”，填一个 DeepSeek 或 Anthropic 的 API key');
  if (!online && opts.phoneOK) throw new Error(__`连不上电脑上的阅读器（离线）${hint}`);
  try { return await macStreamAI(opts); } catch (e) {
    if (usePhone && e.offline) return phoneStream(opts);
    if (e.offline && opts.phoneOK) throw new Error(`${e.message}${hint}`);
    throw e;
  }
}
async function macStreamAI({ model, effort, system, messages, maxTokens = 2000, signal, onText }) {
  const [provider, ...rest] = String(model || '').split('::');
  if (!provider) throw new Error(__('还没有设置翻译用的模型：在电脑上打开 设置 → 查询与翻译 选一个'));
  const res = await api('/api/ai', { method: 'POST', raw: true, signal, json: { provider, model: rest.join('::'), effort, system, messages, maxTokens } });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).split('\n').find((l) => l.startsWith('data:'));
      buf = buf.slice(i + 2);
      if (!line) continue;
      const ev = JSON.parse(line.slice(5));
      if (ev.type === 'text') onText(ev.text);
      else if (ev.type === 'error' || ev.type === 'refusal') throw new Error(ev.text);
    }
  }
}

const tCache = new Map();
// 只翻译一段文字（标注面板里用）
function quickTranslate(src) {
  const out = h('div.tr-body.md', {}, h('span.muted', {}, __('翻译中…')));
  openSheet(h('div.tr-head', {}, h('div.tr-src', {}, src), h('button.icon', { onclick: () => speak(src) }, '🔊')), out);
  const lang = prefs.targetLang || __('简体中文');
  let text = '';
  prefsReady.then(() => streamAI({ phoneOK: true, model: prefs.translateModel || prefs.aiModel, effort: prefs.translateEffort || 'low', maxTokens: 1500,
    system: '你是精通学术文献的翻译与语言助手。只输出要求的内容，准确、简洁、自然。',
    messages: [{ role: 'user', content: `把这段话翻译成${lang}（原文已是${lang}就翻成英文），再用 1–2 句说明难点。用 Markdown：**译文**：…… **解析**：……\n\n「${src}」` }],
    onText: (t) => { text += t; out.innerHTML = renderMarkdown(text); } })).catch((e) => out.replaceChildren(h('div.err', {}, e.message)));
}
// 选区面板：翻译（自动）、高亮 / 划线（选颜色）、批注、摘录、复制；拖动选区两头的手柄可以调整范围
let selUI = null;
function openSelSheet() {
  const S = R.sel;
  if (!S) return;
  const head = h('div.tr-src');
  const out = h('div.tr-body.md');
  let style = LS.get('hlStyle', 'highlight');
  const styleSeg = h('div.scope-chips');
  const drawStyle = () => styleSeg.replaceChildren(...[['highlight', __('高亮')], ['underline', __('划线')]].map(([k, l]) => h(`button${style === k ? '.on' : ''}`, { onclick: () => { style = k; LS.set('hlStyle', k); drawStyle(); } }, l)));
  drawStyle();
  const grow = h('div.scope-chips', {},
    h('button', { onclick: () => { const t = S.blk.textContent; const s1 = segOf(t, S.a, 'sentence'), s2 = segOf(t, Math.max(S.a, S.b - 1), 'sentence'); S.a = s1 ? s1.index : 0; S.b = s2 ? s2.index + s2.segment.length : t.length; refreshSelSheet(); } }, __('整句')),
    h('button', { onclick: () => { const t = S.blk.textContent; const nx = segOf(t, Math.min(t.length - 1, S.b + 1), 'sentence'); S.b = nx ? nx.index + nx.segment.length : t.length; refreshSelSheet(); } }, __('＋ 下一句')),
    h('button', { onclick: () => { S.a = 0; S.b = S.blk.textContent.length; refreshSelSheet(); } }, __('整段')));
  const save = (color, note) => {
    const t = S.blk.textContent;
    addHighlight(t.slice(S.a, S.b).trim(), S.page, color, note, t.slice(Math.max(0, S.a - 60), S.a), style);
  };
  openSheet(
    h('div.tr-head', {}, head, h('button.icon', { title: __('朗读'), onclick: () => speak(selText()) }, '🔊')),
    h('div.small.muted.sel-tip', {}, __('拖动选区两头的圆点可以调整范围')),
    out,
    h('div.hl-box', {},
      h('div.hl-row', {}, styleSeg, h('span.sel-sp'), grow),
      h('div.hl-row', {}, ...HL_COLORS.map(([c, name]) => h('button.hl-dot', { style: { background: c }, title: name, onclick: () => save(c) })),
        h('button.hl-note', { onclick: () => save(HL_COLORS[0][0], true) }, __('＋ 批注…')))),
    h('div.tr-acts', {},
      h('button', { onclick: () => excerpt(selText().split(/\s+/).length <= 2 ? sentenceOfSel() : selText(), S.page) }, __('摘录到笔记')),
      h('button', { onclick: () => { navigator.clipboard?.writeText(selText()); toast(__('已复制')); } }, __('复制'))));
  sheet.classList.add('sel-mode');
  selUI = { head, out, last: '' };
  // 选区别被面板挡住
  const r = rangeIn(S.blk, S.a, S.b).getBoundingClientRect();
  const limit = innerHeight * 0.42;
  if (r.bottom > limit) { R.scroller.scrollTop += r.bottom - limit + 20; }
  refreshSelSheet();
}
function sentenceOfSel() {
  const S = R.sel, t = S.blk.textContent;
  const s1 = segOf(t, S.a, 'sentence');
  return (s1?.segment || t).trim();
}
// 选区变了：更新面板上方的原文，重新翻译（停一下再翻，免得拖动时一直调用）
const translateSel = debounce(() => {
  if (!selUI || !R.sel) return;
  const src = selText();
  if (!src || src === selUI.last) return;
  selUI.last = src;
  const isWord = src.split(/\s+/).length <= 2 && src.length <= 40;
  const context = sentenceOfSel();
  const lang = prefs.targetLang || __('简体中文');
  const key = `${lang}|${src}|${isWord ? context.slice(0, 200) : ''}`;
  const out = selUI.out;
  if (tCache.has(key)) { out.innerHTML = renderMarkdown(tCache.get(key)); return; }
  out.replaceChildren(h('span.muted', {}, __('翻译中…')));
  const prompt = isWord
    ? `把选中的词语翻译成${lang}，并结合上下文解释它在这里的意思。若原文已是${lang}，改为翻译成英文。\n\n选中：「${src}」\n上下文：「${context}」\n\n用 Markdown 简洁作答，格式：\n**${src}** /音标/ 词性\n- **释义**：常见义项 1–3 条\n- **在此处**：结合上下文说明具体含义（1–2 句）`
    : `把这段话翻译成${lang}，并用 1–2 句说明难点（术语、指代、长难句结构）。若原文已是${lang}，改为翻译成英文。\n\n「${src}」\n\n用 Markdown 简洁作答，格式：\n**译文**：……\n**解析**：……`;
  let text = '';
  prefsReady.then(() => streamAI({ phoneOK: true, model: prefs.translateModel || prefs.aiModel, effort: prefs.translateEffort || 'low', maxTokens: 1500,
    system: '你是精通学术文献的翻译与语言助手。只输出要求的内容，准确、简洁、自然。',
    messages: [{ role: 'user', content: prompt }],
    onText: (t) => { if (selUI?.last !== src) return; text += t; out.innerHTML = renderMarkdown(text); } }))
    .then(() => tCache.set(key, text))
    .catch((e) => { if (selUI?.last === src) out.replaceChildren(h('div.err', {}, e.message)); });
}, 500);
function refreshSelSheet() {
  if (!selUI || !R.sel) return;
  selUI.head.textContent = selText();
  drawSel(true);
  translateSel();
}

// ---------- 标注（和电脑、Zotero 同步） ----------
const HL_COLORS = [['#ffd400', __('黄')], ['#ff6666', __('红')], ['#5fb236', __('绿')], ['#2ea8e5', __('蓝')], ['#a28ae5', __('紫')]];

// 段落里第几个字：text 节点 + 节点内偏移 → 整段的偏移
function textOffset(el, node, off) {
  let n = 0;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) { if (t === node) return n + off; n += t.length; }
  return off;
}
function rangeIn(el, start, end) {
  const r = document.createRange();
  let n = 0, setS = false;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    if (!setS && start <= n + t.length) { r.setStart(t, start - n); setS = true; }
    if (setS && end <= n + t.length) { r.setEnd(t, end - n); return r; }
    n += t.length;
  }
  return r;
}
// 比较用的文字：小写、合并空白、去掉断行连字符（“discrimina- tion” → “discrimination”）；map：每个字在原文的位置
function normMap(src) {
  let out = '';
  const map = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '-' && /\s/.test(src[i + 1] || '')) { let j = i + 1; while (/\s/.test(src[j] || '')) j++; if (/[a-zà-ÿ]/.test(src[j] || '')) { i = j - 1; continue; } }
    if (/\s/.test(c)) { if (!out || out.endsWith(' ')) continue; out += ' '; map.push(i); continue; }
    out += c.toLowerCase();
    map.push(i);
  }
  return { out, map };
}
// 在一段里找标注的原文：找不到整段时，用开头和结尾各 40 个字定位
function findSpan(text, needleRaw) {
  const hay = normMap(text), nd = normMap(needleRaw).out.trim();
  if (nd.length < 2) return null;
  let a = hay.out.indexOf(nd), b = a >= 0 ? a + nd.length : -1;
  if (a < 0 && nd.length > 50) {
    a = hay.out.indexOf(nd.slice(0, 40));
    if (a >= 0) { const e = hay.out.indexOf(nd.slice(-40), a); b = e >= 0 ? e + 40 : hay.out.length; }
  }
  if (a < 0) return null;
  return [hay.map[a], (hay.map[Math.min(b, hay.map.length) - 1] ?? text.length - 1) + 1];
}
function paintAnnots(sec, n) {
  for (const a of (R.annots || []).filter((x) => x.page === n && x.text)) {
    for (const blk of sec.querySelectorAll('.blk')) {
      const span = findSpan(blk.textContent, a.text);
      if (!span) continue;
      try {
        const m = h(`mark.hl${a.type === 'underline' ? '.ul' : ''}`, { 'data-id': a.id });
        m.style.setProperty('--hl', a.color || '#ffd400'); // 自定义属性要用 setProperty
        if (a.comment) m.classList.add('has-note');
        rangeIn(blk, span[0], span[1]).surroundContents(m);
      } catch {
        // 跨了别的高亮：只把颜色标在段落边上
        blk.classList.add('hl-side'); blk.style.setProperty('--hl', a.color || '#ffd400');
      }
      break;
    }
  }
}
function repaintPage(n) {
  const sec = R.body.querySelector(`.pg[data-page="${n}"]`);
  if (sec && R.blocks?.[n]) sec.replaceWith(pageSection(n, R.blocks[n]));
  refocusAfterRepaint();
}

// 高亮在原页上的位置（PDF 坐标）：在这一页 PDF 的文字里找到这句，按字算出每一行的矩形，电脑和 Zotero 就能画在原页上
function pdfRects(n, sentence, before = '') {
  const raw = R.raw?.[n];
  if (!raw) return null;
  let src = '';
  const at = [];
  raw.items.forEach((it, k) => { for (let j = 0; j < (it.str || '').length; j++) { src += it.str[j]; at.push([k, j]); } src += ' '; at.push([k, -1]); });
  const hay = normMap(src), nd = normMap(sentence).out.trim();
  // 先用前面的上下文定位（同一个词在一页里常出现好几次）
  let a = -1;
  const ctx = normMap(before).out.trim().slice(-40);
  if (ctx.length > 8) { const k = hay.out.indexOf(ctx); if (k >= 0) a = hay.out.indexOf(nd, k + ctx.length - 2); }
  if (a < 0) a = hay.out.indexOf(nd);
  let b = a + nd.length;
  if (a < 0 && nd.length > 50) { a = hay.out.indexOf(nd.slice(0, 40)); const e = a >= 0 ? hay.out.indexOf(nd.slice(-40), a) : -1; b = e >= 0 ? e + 40 : -1; }
  if (a < 0 || b < 0) return null;
  const first = hay.map[a], last = hay.map[b - 1];
  const parts = new Map(); // item → [j0, j1]
  for (let i = first; i <= last; i++) { const [k, j] = at[i]; if (j < 0) continue; const p = parts.get(k); if (p) p[1] = j; else parts.set(k, [j, j]); }
  const rects = [];
  for (const [k, [j0, j1]] of parts) {
    const it = raw.items[k];
    const [, , c, d, e, f] = it.transform;
    const fh = Math.hypot(c, d) || it.height || 10;
    const len = Math.max(1, it.str.length);
    const x1 = e + (it.width || 0) * (j0 / len), x2 = e + (it.width || 0) * ((j1 + 1) / len);
    const r = [x1, f - fh * 0.22, x2, f + fh * 0.82];
    const prev = rects[rects.length - 1];
    if (prev && Math.abs(prev[1] - r[1]) < fh * 0.4 && r[0] - prev[2] < fh * 2) { prev[2] = Math.max(prev[2], r[2]); prev[0] = Math.min(prev[0], r[0]); }
    else rects.push(r);
  }
  const top = raw.view[3] - Math.max(...rects.map((r) => r[3]));
  return { rects: rects.map((r) => r.map((v) => Math.round(v * 1000) / 1000)), sortIndex: `${String(n).padStart(5, '0')}|${String(Math.min(a, 999999)).padStart(6, '0')}|${String(Math.max(0, Math.round(top))).padStart(5, '0')}` };
}

// 标注的增删改：连得上电脑就直接改；离线就先改在手机上，连上电脑后补发
async function annotChange(change) {
  const r = await send('/api/state/annotations', { method: 'PATCH', json: { id: R.id, title: R.title, ...change } });
  if (r) R.annots = (r.annotations || []).filter((x) => x && Number.isFinite(x.page) && x.type !== 'note' && (x.text || x.rects?.length));
  else {
    const now = new Date().toISOString();
    for (const a of change.add || []) R.annots.push({ ...a, created: now, modified: now, origin: 'local', fromPhone: true });
    for (const u of change.update || []) { const a = R.annots.find((x) => x.id === u.id); if (a) Object.assign(a, u, { modified: now }); }
    if (change.remove) R.annots = R.annots.filter((x) => !change.remove.includes(x.id));
  }
  off.patchDoc(R.id, { annots: R.annots }).catch(() => {});
  return r;
}

async function addHighlight(sentence, page, color, withNote, before = '', type = 'highlight') {
  let comment = '';
  if (withNote) { comment = prompt(__('批注（会同步到电脑和 Zotero）'), '') ?? null; if (comment == null) return; }
  const pos = pdfRects(page, sentence, before);
  if (!pos) toast(__('没在原页上定位到这句：手机上能看到高亮，电脑上会显示在页边列表里'), { timeout: 4000 });
  const a = { id: zoteroKey(), type, color, text: sentence, comment, page, pageLabel: R.labels?.[page] || String(page + 1), rects: pos?.rects || [], sortIndex: pos?.sortIndex || `${String(page).padStart(5, '0')}|000000|00000` };
  try {
    const r = await annotChange({ add: [a] });
    closeSheet();
    if (!r) toast(__('离线：先存在手机上，连上电脑后同步'), { timeout: 2500 });
    repaintPage(page);
    toast(type === 'underline' ? __('已划线（电脑打开这篇时会同步到 Zotero）') : __('已高亮（电脑打开这篇时会同步到 Zotero）'));
  } catch (e) { toast(e.message, { error: true }); }
}

function annotSheet(id) {
  const a = (R.annots || []).find((x) => x.id === id);
  if (!a) return;
  const mine = a.fromPhone && !a.synced;
  const note = h('textarea.an-note', { rows: 3, placeholder: mine ? __('写批注…') : __('（没有批注）'), readOnly: !a.fromPhone }, a.comment || '');
  const save = async (extra = {}) => {
    try {
      await annotChange({ update: [{ id: a.id, comment: note.value, ...extra }] });
      repaintPage(a.page); toast(__('已保存'));
    } catch (e) { toast(e.message, { error: true }); }
  };
  openSheet(
    h('div.an-text', { style: { borderLeftColor: a.color } }, a.text),
    note,
    a.fromPhone ? h('div.hl-row', {}, h('span.small.muted', {}, __('颜色')), ...HL_COLORS.map(([c, n]) => h('button.hl-dot' + (c === a.color ? '.on' : ''), { style: { background: c }, title: n, onclick: () => { save({ color: c }); closeSheet(); } }))) : h('div.small.muted', {}, a.origin === 'zotero' ? __('这条是在 Zotero 里做的，要在电脑上改。') : __('这条是在电脑上做的，要在电脑上改。')),
    h('div.tr-acts', {},
      a.fromPhone ? h('button', { onclick: () => { save(); closeSheet(); } }, __('保存批注')) : null,
      h('button', { onclick: () => quickTranslate(a.text) }, __('翻译')),
      mine ? h('button', { onclick: async () => {
        if (!confirm(__('删除这条高亮？'))) return;
        await annotChange({ remove: [a.id] });
        closeSheet(); repaintPage(a.page);
      } }, __('删除')) : a.fromPhone ? h('span.small.muted', {}, __('已经同步到 Zotero：要删除请在电脑上删')) : null));
}

// ---------- 笔记 ----------
const newId = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const frLink = (page) => __`[《${R.title}》，第 ${page + 1} 页](#fr:${new URLSearchParams({ doc: R.id, page: String(page) })})`;

// 笔记：连得上就用电脑上的（顺便在手机上存一份）；离线就用手机上存的，改动连上后补发
async function notesFor(docId) {
  let all;
  try { all = await api('/api/notes'); off.kvSet('notes', all).catch(() => {}); } catch { all = (await off.kvGet('notes').catch(() => null)) || []; }
  return docId ? all.filter((n) => (n.docs || []).some((d) => d.id === docId)) : all;
}
async function getNote(id) {
  try { const n = await api(`/api/notes/${id}`); off.kvSet(`note:${id}`, n).catch(() => {}); return n; }
  catch (e) { const n = await off.kvGet(`note:${id}`).catch(() => null); if (n) return n; throw e.offline ? new Error(__('离线：这条笔记还没在手机上打开过')) : e; }
}
async function putNote(n) {
  n.updated = new Date().toISOString();
  off.kvSet(`note:${n.id}`, n).catch(() => {});
  // 列表里也更新一下（离线时“笔记”页能看到）
  off.kvGet('notes').then((list) => { list = (list || []).filter((x) => x.id !== n.id); list.unshift({ id: n.id, title: n.title, docs: n.docs || [], updated: n.updated, excerpt: String(n.md || '').replace(/[#>*_`\[\]()]/g, '').slice(0, 160) }); return off.kvSet('notes', list); }).catch(() => {});
  return send(`/api/notes/${n.id}`, { method: 'PUT', json: n });
}
async function excerpt(text, page) {
  const list = await notesFor(R.id);
  const add = async (noteId) => {
    const n = noteId ? await getNote(noteId) : { id: newId(), title: __`${R.title} · 阅读笔记`, md: '', categories: [], docs: [{ id: R.id, title: R.title }], created: new Date().toISOString() };
    if (!(n.docs || []).some((d) => d.id === R.id)) n.docs = [...(n.docs || []), { id: R.id, title: R.title }];
    n.md = `${(n.md || '').replace(/\s*$/, '')}\n\n> ${text.replace(/\n+/g, ' ')}\n>\n> —— ${frLink(page)}\n`;
    const ok = await putNote(n);
    toast(ok ? __('已摘录到笔记（电脑上也能看到）') : __('已摘录（离线，连上电脑后同步）'));
    closeSheet();
  };
  if (!list.length) return add(null);
  openSheet(h('div.sheet-title', {}, __('摘录到哪条笔记')), ...list.slice(0, 8).map((n) => h('button.pick', { onclick: () => add(n.id) }, n.title || __('未命名笔记'))), h('button.pick.new', { onclick: () => add(null) }, __('＋ 新建一条笔记')));
}

// 本篇的标注：按页排，点了跳到原文
function annotRows(list, onPick) {
  return list.map((a) => h('button.an-row', { style: { borderLeftColor: a.color || '#ffd400' }, onclick: () => onPick(a) },
    h('div.an-q', {}, a.text || (a.type === 'note' ? __('（便签）') : __('（区域标注）'))),
    a.comment ? h('div.an-c', {}, a.comment) : null,
    h('div.an-m', {}, __`第 ${a.pageLabel || (a.page ?? 0) + 1} 页${a.origin === 'zotero' ? ' · Zotero' : a.fromPhone ? __(' · 手机') : ''}`)));
}
const byPage = (a, b) => String(a.sortIndex || '').localeCompare(String(b.sortIndex || '')) || (a.page - b.page);
function flashAnnot(id) {
  const m = R.body.querySelector(`mark.hl[data-id="${CSS.escape(id)}"]`);
  if (!m) return;
  reveal(m, 'center');
  m.classList.add('flash');
  setTimeout(() => m.classList.remove('flash'), 1600);
}

async function notesSheet() {
  const list = await notesFor(R?.id);
  const st = await api(`/api/state?id=${enc(R.id)}`).catch(() => ({ annotations: R.annots }));
  const annots = (st.annotations || []).filter((a) => a && (a.text || a.comment)).sort(byPage);
  openSheet(
    annots.length ? h('div.sheet-title', {}, __`本篇标注（${annots.length}）`) : null,
    ...annotRows(annots.slice(0, 200), async (a) => { closeSheet(); await jumpTo(a.page); flashAnnot(a.id); }),
    h('div.sheet-title', { style: { marginTop: annots.length ? '16px' : '0' } }, __('这篇的笔记')),
    ...(list.length ? list.map((n) => h('button.pick', { onclick: () => { closeSheet(); go(`#/note?id=${n.id}`); } }, n.title || __('未命名笔记'), h('span.small.muted', {}, ` ${n.excerpt ? `· ${n.excerpt.slice(0, 30)}` : ''}`))) : [h('div.small.muted', {}, __('还没有笔记。长按一个词，可以把那句话摘录到笔记；也可以新建一条，录语音备忘。'))]),
    h('button.pick.new', { onclick: async () => {
      const n = { id: newId(), title: __`${R.title} · 阅读笔记`, md: '', categories: [], docs: [{ id: R.id, title: R.title }], created: new Date().toISOString() };
      await putNote(n);
      closeSheet(); go(`#/note?id=${n.id}`);
    } }, __('＋ 新建笔记')));
}

async function renderNotesList(list, search) {
  const view = LS.get('notesView', 'notes');
  const sw = h('div.subseg', {}, ...[['notes', __('笔记')], ['annots', __('标注')]].map(([k, l]) => h(`button${k === view ? '.on' : ''}`, { onclick: () => { LS.set('notesView', k); route(); } }, l)));
  list.before(sw);
  if (view === 'annots') return renderAllAnnots(list, search);
  const all = await notesFor(null);
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const rows = all.filter((n) => !q || `${n.title} ${n.excerpt}`.toLowerCase().includes(q)).sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
    list.replaceChildren(...(rows.length ? rows.map((n) => h('a.row', { href: `#/note?id=${n.id}` }, h('div.t', {}, n.title || __('未命名笔记')), h('div.m', {}, (n.excerpt || '').slice(0, 80)))) : [h('div.empty', {}, __('还没有笔记'))]),
      h('button.fab', { onclick: async () => { const n = { id: newId(), title: '', md: '', categories: [], docs: [], created: new Date().toISOString() }; await putNote(n); go(`#/note?id=${n.id}`); } }, '＋'));
  };
  search.placeholder = __('搜笔记');
  search.addEventListener('input', draw);
  draw();
}

// 所有文献的标注（阅读器的 + Zotero 的），按文献分组，可以搜
async function renderAllAnnots(list, search) {
  search.placeholder = __('搜标注、批注');
  list.replaceChildren(h('div.empty', {}, __('加载标注…')));
  let all = await api('/api/annotations/all').catch((e) => ({ error: e.message, offline: e.offline }));
  // 离线：用手机上存着的文献里的标注
  if (all.offline) all = { docs: (await off.allDocs().catch(() => [])).map((d) => ({ id: d.id, title: d.title, annotations: d.annots || [] })) };
  if (all.error) { list.replaceChildren(h('div.empty', {}, all.error)); return; }
  const docs = (all.docs || []).filter((d) => (d.annotations || []).some((a) => a.text || a.comment));
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const out = [];
    for (const d of docs) {
      const rows = d.annotations.filter((a) => (a.text || a.comment) && (!q || `${a.text} ${a.comment} ${d.title}`.toLowerCase().includes(q))).sort(byPage);
      if (!rows.length) continue;
      out.push(h('div.sec', {}, `${stripTags(d.title || d.id).slice(0, 60)}（${rows.length}）`),
        ...annotRows(rows.slice(0, q ? 200 : 30), (a) => go(`#/read?id=${enc(d.id)}&page=${a.page}&annot=${enc(a.id)}`)),
        rows.length > 30 && !q ? h('a.more-link', { href: `#/read?id=${enc(d.id)}` }, __`还有 ${rows.length - 30} 条：打开这篇看全部 ›`) : null);
    }
    list.replaceChildren(...(out.length ? out.filter(Boolean) : [h('div.empty', {}, q ? __('没有找到') : __('还没有标注：在电脑上或手机上高亮过的内容会出现在这里'))]));
  };
  search.addEventListener('input', debounce(draw, 200));
  draw();
}

// 笔记里插入某篇文献的标注（带出处，电脑上能点回原文）
async function insertAnnotsSheet(n, ta, onDone) {
  const docs = (n.docs || []).length ? n.docs : (R?.id ? [{ id: R.id, title: R.title }] : []);
  if (!docs.length) { toast(__('这条笔记还没有关联文献：在阅读时从“✎”里新建笔记，或者先摘录一句')); return; }
  const pickDoc = async (d) => {
    const st = await api(`/api/state?id=${enc(d.id)}`).catch(async () => ({ annotations: (await off.getDoc(d.id).catch(() => null))?.annots || [] }));
    const annots = (st.annotations || []).filter((a) => a && (a.text || a.comment)).sort(byPage);
    if (!annots.length) { toast(__('这篇还没有标注')); return; }
    // 标注不多时默认全选；多的话默认不选，自己挑
    const all = annots.length <= 30;
    const chosen = new Set(all ? annots.map((a) => a.id) : []);
    const boxes = [];
    const rows = annots.map((a) => {
      const cb = h('input', { type: 'checkbox', checked: all, onchange: () => { cb.checked ? chosen.add(a.id) : chosen.delete(a.id); } });
      cb._id = a.id; boxes.push(cb);
      return h('label.an-pick', { style: { borderLeftColor: a.color } }, cb, h('span', {}, `${(a.text || a.comment).slice(0, 120)}`, h('span.small.muted', {}, __` · 第 ${a.pageLabel || a.page + 1} 页`)));
    });
    const toggle = h('button.toc-alt', { onclick: () => { const on = chosen.size < annots.length; chosen.clear(); boxes.forEach((cb) => { cb.checked = on; if (on) chosen.add(cb._id); }); } }, __('全选 / 全不选'));
    openSheet(h('div.sheet-title', {}, __`插入《${stripTags(d.title).slice(0, 30)}》的标注（${annots.length}）`, toggle), ...rows,
      h('button.pick.new', { onclick: () => {
        const link = (a) => __`[《${stripTags(d.title)}》，第 ${a.pageLabel || a.page + 1} 页](#fr:${new URLSearchParams({ doc: d.id, page: String(a.page), annot: a.id })})`;
        if (!chosen.size) { toast(__('先勾选要插入的标注')); return; }
        const md = annots.filter((a) => chosen.has(a.id)).map((a) => `${a.text ? `> ${a.text.replace(/\n+/g, ' ')}\n>\n> —— ${link(a)}` : `—— ${link(a)}`}${a.comment ? `\n\n${a.comment}` : ''}`).join('\n\n');
        ta.value = `${ta.value.replace(/\s*$/, '')}\n\n${md}\n`;
        closeSheet(); onDone(); toast(__`已插入 ${chosen.size} 条标注`);
      } }, __('插入选中的标注')));
  };
  if (docs.length === 1) return pickDoc(docs[0]);
  openSheet(h('div.sheet-title', {}, __('插入哪篇的标注')), ...docs.map((d) => h('button.pick', { onclick: () => pickDoc(d) }, stripTags(d.title))));
}

async function openNote(id) {
  let n;
  try { n = await getNote(id); } catch (e) { app.replaceChildren(h('div.empty', {}, e.message)); return; }
  const titleIn = h('input.nt', { value: n.title || '', placeholder: __('笔记标题') });
  const ta = h('textarea.ned', { placeholder: __('写点什么…（支持 Markdown）') });
  ta.value = n.md || '';
  const prev = h('div.nprev.md');
  const status = h('span.small.muted', {}, '');
  let mode = n.md ? 'preview' : 'edit';
  const save = debounce(async () => {
    n.title = titleIn.value; n.md = ta.value;
    try { status.textContent = (await putNote(n)) ? __('已保存') : __('已存在手机上（离线）'); } catch (e) { status.textContent = __`保存失败：${e.message}`; }
  }, 700);
  const changed = () => { status.textContent = '…'; save(); };
  titleIn.addEventListener('input', changed);
  ta.addEventListener('input', changed);
  const modeBtn = h('button', {}, '');
  const show = () => {
    ta.hidden = mode !== 'edit'; prev.hidden = mode === 'edit';
    modeBtn.textContent = mode === 'edit' ? __('预览') : __('编辑');
    if (mode !== 'edit') {
      prev.innerHTML = renderMarkdown(ta.value || __('*（空）*'));
      // 出处链接：点了回到那篇文献
      for (const a of prev.querySelectorAll('a[href^="#fr:"]')) {
        const q = new URLSearchParams(a.getAttribute('href').slice(4));
        a.setAttribute('href', `#/read?id=${enc(q.get('doc'))}${q.get('page') ? `&page=${q.get('page')}` : ''}${q.get('annot') ? `&annot=${enc(q.get('annot'))}` : ''}`);
      }
    }
  };
  modeBtn.onclick = () => { mode = mode === 'edit' ? 'preview' : 'edit'; show(); if (mode === 'edit') ta.focus(); };
  const voice = h('button.voice', { onclick: async () => {
    const { recordVoiceMemo } = await import('/js/voicememo.js');
    const md = await recordVoiceMemo();
    if (!md) return;
    ta.value = `${ta.value.replace(/\s*$/, '')}\n${md}`;
    changed(); mode = 'preview'; show();
  } }, __('🎙 语音备忘'));
  app.replaceChildren(h('div.note', {},
    h('header.rbar', {}, h('button.icon', { onclick: () => (history.length > 1 ? history.back() : go('#/?tab=notes')) }, '‹'), h('div.rt', {}, __('笔记')), status, modeBtn),
    h('div.nbody', {}, titleIn, (n.docs || []).length ? h('div.ndocs', {}, ...n.docs.map((d) => h('a.chip', { href: `#/read?id=${enc(d.id)}` }, `📄 ${stripTags(d.title).slice(0, 26)}`))) : null, ta, prev),
    h('footer.nfoot', {}, h('div.nfoot-row', {}, h('button.nf-btn', { onclick: () => insertAnnotsSheet(n, ta, () => { changed(); mode = 'preview'; show(); }) }, __('＋ 插入标注')), voice))));
  show();
}

route();
