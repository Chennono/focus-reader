// 本地文件：书库里的“本地文件夹”（比系统对话框快）、整个文件夹导入分类或 Zotero、把一批 PDF 导出到文件夹、
// 改 PDF 名字（Zotero 里的文献名一起改）、把本地 PDF 加进 Zotero。
import { h, api, toast, stripTags, fmtTime, OS } from './util.js';
import { icon } from './icons.js';
import { app } from './app.js';
import { library } from './library.js';
import { statusBadge, statusMenuItems, statusReady } from './status.js';
import { starMark, starMenuItem } from './stars.js';
import { menuAt } from './cite.js';
import { bus } from './bus.js';

import { t as __ } from '/js/i18n.js';
const enc = encodeURIComponent;
const baseName = (p) => String(p || '').split(/[\\/]/).pop().replace(/\.pdf$/i, '');
const sizeText = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const zoteroDocId = (key, lib) => (lib && lib !== 'user' ? `zotero:${lib}:${key}` : `zotero:${key}`);

// ---------- 小对话框 ----------

export function dialog(title, body, buttons) {
  const close = () => wrap.remove();
  const box = h('div.lf-dialog', {}, h('div.lf-dialog-title', {}, title), body,
    h('div.lf-dialog-buttons', {}, ...buttons.map(([label, run, primary]) => h(`button.btn.small${primary ? '.primary' : ''}`, {
      onclick: async (e) => {
        if (!run) return close();
        const btn = e.currentTarget; // await 之后 e.currentTarget 就是 null 了
        btn.disabled = true;
        try { if ((await run()) !== false) close(); } finally { btn.disabled = false; }
      },
    }, label))));
  const wrap = h('div.lf-overlay', { onclick: (e) => { if (e.target === wrap) close(); } }, box);
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    // 单行输入框里按回车 = 点主按钮（多行文本框里回车还是换行；输入法选字时不算）
    else if (e.key === 'Enter' && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && e.target.matches?.('input:not([type=checkbox]):not([type=radio])')) {
      const main = box.querySelector('.lf-dialog-buttons .btn.primary');
      if (main && !main.disabled) { e.preventDefault(); main.click(); }
    }
    e.stopPropagation();
  });
  document.body.append(wrap);
  setTimeout(() => box.querySelector('input, select, button')?.focus(), 30);
  return { close, box };
}

// ---------- 文件夹浏览 ----------

export const localState = { dir: null };

async function listDir(dir, deep = false) {
  return api(`/api/fs/list?${dir ? `dir=${enc(dir)}&` : ''}${deep ? 'deep=1' : ''}`);
}

// opts.pick：选文件夹模式（导出用），只显示文件夹，底部“选这个文件夹”
function folderBrowser(box, { pick = false, onPick } = {}) {
  const places = h('div.lf-places');
  const head = h('div.lf-head');
  const body = h('div.lf-list');
  box.append(places, head, body);
  let cur = null;

  api('/api/fs/places').then((pl) => {
    const all = [...pl.places, ...pl.recent.filter((r) => !pl.places.some((p) => p.path === r.path)).map((r) => ({ ...r, recent: true }))];
    places.replaceChildren(...all.map((p) => h('button.chip', { title: p.path, onclick: () => go(p.path) }, p.recent ? `🕘 ${p.name}` : p.name)));
    go(localState.dir || pl.lastDir || pl.places[0]?.path);
  }).catch((e) => body.replaceChildren(h('div.cite-empty', {}, e.message)));

  async function go(dir) {
    body.replaceChildren(h('div.muted.small-text', { style: { padding: '8px' } }, __('读取中…')));
    let r;
    try { r = await listDir(dir); } catch (e) { body.replaceChildren(h('div.cite-empty', {}, e.message)); return; }
    cur = r;
    if (!pick) localState.dir = r.dir;
    await statusReady();
    places.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.title === r.dir));
    head.replaceChildren(
      h('button.icon-btn.small', { title: __('上一级'), html: icon('up'), disabled: !r.parent, onclick: () => r.parent && go(r.parent) }),
      h('span.lf-dirname', { title: r.dir }, r.name),
      pick ? null : h('button.btn.small', { title: __('把这个文件夹里的 PDF 一次加到阅读器的分类或 Zotero'), onclick: (e) => importMenu(e.currentTarget, r) }, __('导入 ▾')),
      h('button.icon-btn.small', { title: __('在访达 / 资源管理器里打开'), html: icon('open'), onclick: () => api('/api/reveal', { method: 'POST', json: { dir: r.dir } }).catch((err) => toast(err.message, { error: true })) }),
    );
    const rows = r.folders.map((f) => h('button.lf-row.lf-folder', { title: f.path, onclick: () => go(f.path) }, h('span.lf-ic', {}, '📁'), h('span.lf-name', {}, f.name)));
    if (!pick) {
      for (const f of r.pdfs) {
        const id = `path:${f.path}`;
        rows.push(h('button.lf-row.lf-pdf' + (app.doc?.id === id ? '.active' : ''), {
          title: __`${f.path}\n右键：改名、加入 Zotero、阅读状态…`,
          onclick: () => { api('/api/fs/remember', { method: 'POST', json: { dir: r.dir } }).catch(() => {}); app.docs.open({ kind: 'path', path: f.path }); },
          oncontextmenu: (e) => { e.preventDefault(); localDocMenu(e, { id, path: f.path, title: baseName(f.name) }); },
        }, h('span.lf-ic', {}, '📄'), h('span.lf-name', {}, f.name.replace(/\.pdf$/i, '')), starMark(id), statusBadge(id, { text: false }), h('span.lf-meta', {}, sizeText(f.size))));
      }
    }
    if (!rows.length) rows.push(h('div.muted.small-text', { style: { padding: '8px' } }, pick ? __('这里没有子文件夹') : __('这个文件夹里没有 PDF')));
    body.replaceChildren(...rows);
  }
  return { current: () => cur, go };
}

export function renderLocal(box) {
  folderBrowser(box);
}

// 选一个文件夹（导出用）
export function pickFolder(title = __('选择文件夹')) {
  return new Promise((resolve) => {
    const holder = h('div.lf-pick');
    const fb = folderBrowser(holder, { pick: true });
    let picked = null;
    const d = dialog(title, holder, [[__('取消'), () => { resolve(null); }], [__('选这个文件夹'), () => { picked = fb.current()?.dir; if (!picked) return false; resolve(picked); }, true]]);
    d.box.classList.add('lf-dialog-wide');
  });
}

// ---------- 导入整个文件夹 ----------

function importMenu(anchor, r) {
  const rect = anchor.getBoundingClientRect();
  menuAt(rect.left, rect.bottom + 4, [
    [__`导入到阅读器分类“${r.name}”（含子文件夹）`, () => importFolderToCategory(r.dir)],
    [__`导入到 Zotero：新建分类“${r.name}”`, () => importFolderToZotero(r.dir)],
  ]);
}

export async function importFolderToCategory(dir) {
  const r = await listDir(dir, true);
  if (!r.pdfs.length) { toast(__('这个文件夹（和子文件夹）里没有 PDF')); return; }
  await library.ready;
  // 先选放到哪里：新建一个和文件夹同名的分类（可以建在某个已有分类下面），或者直接放进已有分类；可以让 AI 推荐
  const keep = h('input', { type: 'checkbox', checked: true });
  const extra = { el: h('label.cite-line', {}, keep, h('span', {}, __`新建分类“${r.name}”，子文件夹变成子分类（建在上面选的第一个分类下面，其余选中的分类里也会放上这些 PDF；不勾就把 PDF 直接放进上面选的分类）`)) };
  const { pickCategories } = await import('./categorypick.js');
  const files = r.pdfs.slice(0, 80).map((f) => `- ${f.rel ? `${f.rel}/` : ''}${f.name}`).join('\n');
  const pick = await pickCategories([{ id: `folder:${dir}`, title: __`文件夹“${r.name}”` }], {
    title: __`导入文件夹“${r.name}”（${r.pdfs.length} 个 PDF）`, apply: false, extra,
    hint: __('选这些 PDF 放进哪个分类；不选也行，会新建一个和文件夹同名的分类。'),
    aiText: __`这是一个文件夹“${r.name}”里的 PDF 文件名（${r.pdfs.length} 个，下面是前 ${Math.min(80, r.pdfs.length)} 个），请为整个文件夹推荐分类：\n${files}`,
  });
  if (!pick) return;
  if (!keep.checked && !pick.ids.length) { toast(__('没有选分类：勾上“新建分类”，或者选一个已有分类')); return; }
  if (!keep.checked) {
    const docs = r.pdfs.map((f) => ({ id: `path:${f.path}`, title: baseName(f.name), path: f.path }));
    await library.setDocsCategories(docs, pick.ids);
    await api('/api/readstatus', { method: 'PUT', json: { ids: docs.map((d) => d.id), status: 'unread' } }).catch(() => {});
    (await import('./status.js')).loadStatus();
    toast(__`已把 ${docs.length} 个 PDF 放进分类：${pick.ids.map((id) => library.category(id)?.name).join('、')}`, { action: { label: __('去看看'), run: () => app.sidebar.open('cats') } });
    return;
  }
  const top = await library.addCategory(r.name, null, pick.ids[0] || null);
  const catOf = new Map([['', library.catNode(top.id).id]]);
  // 子文件夹 → 子分类
  for (const rel of [...new Set(r.pdfs.map((f) => f.rel).filter(Boolean))].sort()) {
    let parentCat = top.id, key = '';
    for (const seg of rel.split(/[\\/]/)) {
      key = key ? `${key}/${seg}` : seg;
      if (!catOf.has(key)) {
        const c = await library.addCategory(seg, null, parentCat);
        catOf.set(key, library.catNode(c.id).id);
      }
      parentCat = library.data.nodes.find((n) => n.id === catOf.get(key))?.ref;
    }
  }
  let added = 0;
  for (const f of r.pdfs) {
    const id = `path:${f.path}`;
    const parent = catOf.get(f.rel.split(/[\\/]/).join('/')) || catOf.get('');
    if (library.childNodes(parent).some((n) => n.kind === 'doc' && n.ref === id)) continue;
    library.rememberDoc(id, { title: baseName(f.name), path: f.path });
    library.data.nodes.push({ id: `x${Math.random().toString(36).slice(2, 10)}`, kind: 'doc', ref: id, parent, order: library.childNodes(parent).length });
    added++;
  }
  await library.save();
  // 选了不止一个分类：新分类建在第一个下面，另外几个分类里也放上这些 PDF
  const others = pick.ids.slice(1);
  if (others.length) await library.setDocsCategories(r.pdfs.map((f) => ({ id: `path:${f.path}`, title: baseName(f.name), path: f.path })), others);
  await api('/api/readstatus', { method: 'PUT', json: { ids: r.pdfs.map((f) => `path:${f.path}`), status: 'unread' } }).catch(() => {});
  (await import('./status.js')).loadStatus();
  const where = pick.ids[0] ? __`（在“${library.category(pick.ids[0])?.name}”下面${others.length ? __`，也放进了${others.map((id) => `“${library.category(id)?.name}”`).join('、')}` : ''}）` : '';
  toast(__`已把 ${added} 个 PDF 导入分类“${r.name}”${where}${r.truncated ? __('（文件太多，只导入了前 3000 个）') : ''}`, { timeout: 6000, action: { label: __('去看看'), run: () => app.sidebar.open('cats') } });
}

async function importFolderToZotero(dir) {
  const r = await listDir(dir, true);
  if (!r.pdfs.length) { toast(__('这个文件夹（和子文件夹）里没有 PDF')); return; }
  if (!confirm(__`把“${r.name}”里的 ${r.pdfs.length} 个 PDF 复制进 Zotero，放在新分类“${r.name}”里？\nZotero 会自动识别每篇的文献信息（需要联网）。原文件不动。`)) return;
  const lib = app.sidebar?.zq?.lib || 'user';
  const t = toast(__('正在导入 Zotero…'), { timeout: 600000 });
  try {
    const top = await api('/api/zotero/collection', { method: 'POST', json: { action: 'create', lib, name: r.name } });
    const coll = new Map([['', top.key]]);
    for (const rel of [...new Set(r.pdfs.map((f) => f.rel).filter(Boolean))].sort()) {
      let key = '', parent = top.key;
      for (const seg of rel.split(/[\\/]/)) {
        key = key ? `${key}/${seg}` : seg;
        if (!coll.has(key)) coll.set(key, (await api('/api/zotero/collection', { method: 'POST', json: { action: 'create', lib, name: seg, parent } })).key);
        parent = coll.get(key);
      }
    }
    let n = 0;
    for (const f of r.pdfs) {
      t.textContent = __`正在导入 Zotero ${++n}/${r.pdfs.length}：${f.name}`;
      await api('/api/zotero/import', { method: 'POST', json: { path: f.path, lib, collection: coll.get(f.rel.split(/[\\/]/).join('/')) || top.key } });
    }
    toast(__`已导入 ${n} 个 PDF 到 Zotero 分类“${r.name}”，Zotero 正在识别文献信息`, { timeout: 5000 });
    if (app.sidebar.isOpen && app.sidebar.current === 'library') app.sidebar.refresh();
  } catch (e) {
    toast(e.message, { error: true, timeout: 8000 });
  } finally { t.remove(); }
}

// ---------- 导出到文件夹 ----------

// items：[{ path } | { zoteroKey, zoteroLib, title }]
export async function exportToFolder(items, label = '') {
  if (!items.length) { toast(__('没有可导出的 PDF')); return; }
  const dest = await pickFolder(__`把 ${label ? __`“${label}”里的 ` : ''}${items.length} 个 PDF 复制到…`);
  if (!dest) return;
  const t = toast(__('正在复制…'), { timeout: 600000 });
  try {
    const r = await api('/api/fs/export', { method: 'POST', json: { dest, items } });
    toast(__`已复制 ${r.copied} 个 PDF${r.skipped.length ? __`；${r.skipped.length} 个没有找到文件：${r.skipped.slice(0, 3).join('、')}` : ''}`, {
      timeout: 6000, action: { label: __('打开文件夹'), run: () => api('/api/reveal', { method: 'POST', json: { dir: r.dest } }) },
    });
  } catch (e) { toast(e.message, { error: true }); } finally { t.remove(); }
}

// ---------- 改名后：生词本里记的文献 id、文件位置、文献名跟着改 ----------
// forceTitle：这些生词属于这篇（按 id 认出来）就直接换成新名字
export function renameInVocabulary({ oldId, newId, oldTitle, newTitle, newPath, zoteroKey, zoteroLib, forceTitle = false }) {
  let changed = 0;
  let keys = [];
  try { keys = Object.keys(localStorage).filter((k) => /^focus-reader\.ext\.[^.]+\.words$/.test(k)); } catch { return 0; }
  for (const k of keys) {
    let list;
    try { list = JSON.parse(localStorage.getItem(k) || '[]'); } catch { continue; }
    if (!Array.isArray(list)) continue;
    let dirty = false;
    for (const w of list) {
      const byId = oldId && w.docId === oldId;
      const byTitle = oldTitle && w.source === oldTitle && (!w.docId || byId);
      if (!byId && !byTitle) continue;
      if (newId) w.docId = newId;
      if (newPath) w.path = newPath;
      if (zoteroKey) { w.zoteroKey = zoteroKey; w.zoteroLib = zoteroLib || null; }
      if (newTitle && (forceTitle || w.source === oldTitle)) w.source = newTitle;
      dirty = true;
      changed++;
    }
    if (dirty) try { localStorage.setItem(k, JSON.stringify(list)); } catch {}
  }
  bus.emit('docs:renamed', { oldId, newId }); // 文献矩阵等重新读一下新名字
  return changed;
}

// ---------- 改名 ----------

// doc：{ id, path, title, zoteroKey?, zoteroLib? }
export async function renameDoc(doc) {
  const z = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(doc.id || '');
  const zKey = doc.zoteroKey || z?.[2], zLib = doc.zoteroLib || z?.[1] || '';
  // Zotero 条目：先取到 PDF 现在的文件名，填进输入框
  if (zKey && !doc.path) {
    try { doc = { ...doc, path: (await api(`/api/zotero/open?key=${enc(zKey)}${zLib ? `&lib=${enc(zLib)}` : ''}`)).path }; } catch {}
  }
  const fileIn = h('input.cite-input', { value: baseName(doc.path || doc.title) });
  const titleIn = h('input.cite-input', { value: stripTags(doc.title || '') });
  const both = h('input', { type: 'checkbox', checked: true });
  const body = h('div.cite-form', {},
    h('label.cite-field', {}, h('span', {}, __('PDF 文件名')), fileIn),
    zKey ? h('label.cite-field', {}, h('span', {}, __('Zotero 里的文献标题')), titleIn) : null,
    zKey ? h('label.lf-check', {}, both, __(' 同时修改 Zotero 里的文献标题')) : null,
    h('div.muted.small-text', {}, zKey ? __('Zotero 会把它存储里的 PDF 文件一起改名，阅读器里的标注、进度都不受影响。') : __('磁盘上的文件会改名；阅读进度、标注、分类、笔记里的关联会跟着新名字走。')),
  );
  if (zKey) both.addEventListener('change', () => { titleIn.disabled = !both.checked; });
  dialog(__('改名'), body, [[__('取消')], [__('改名'), async () => {
    const name = fileIn.value.trim();
    if (!name) { toast(__('名字不能为空')); return false; }
    try {
      if (zKey) {
        const newTitle = both.checked ? titleIn.value.trim() : '';
        const r = await api('/api/zotero/rename', { method: 'POST', json: { key: zKey, lib: zLib || 'user', fileName: name, parentTitle: newTitle || undefined } });
        if (app.doc?.id === doc.id) { app.doc.path = r.path || app.doc.path; if (newTitle) app.docs.retitle(newTitle); }
        // 名字换到所有地方：最近阅读、阅读进度、分类、笔记、生词本、全部标注
        if (newTitle) await api('/api/fs/retitle', { method: 'POST', json: { id: doc.id, title: newTitle, oldTitle: stripTags(doc.title || '') } });
        renameInVocabulary({ oldId: doc.id, oldTitle: stripTags(doc.title || ''), newTitle: newTitle || undefined, newPath: r.path, forceTitle: Boolean(newTitle) });
        await library.load();
        toast(__('已改名，Zotero 里也改好了'));
      } else {
        const current = app.doc?.id === doc.id;
        if (current) { await app.docs.persistNow(); app.docs.detach(); }
        const r = await api('/api/rename', { method: 'POST', json: { path: doc.path, name } });
        await library.load();
        if (current) await app.docs.open({ kind: 'path', path: r.path });
        // 生词本：按 id 认出这篇的生词，换成新 id、新位置；名字跟着显示的文献名走
        const shown = current && app.doc ? app.doc.title : r.title;
        renameInVocabulary({ oldId: doc.id, newId: r.id, oldTitle: stripTags(doc.title || baseName(doc.path)), newTitle: shown, newPath: r.path, forceTitle: current });
        toast(__`已改名为“${r.title || name}”`);
      }
      if (app.sidebar.isOpen) app.sidebar.refresh();
      return true;
    } catch (e) { toast(e.message, { error: true, timeout: 7000 }); return false; }
  }, true]]);
}

// ---------- 本地 PDF 加进 Zotero ----------

export async function addToZotero(doc) {
  let libs = [{ id: 'user', name: __('我的文库') }];
  try { libs = await api('/api/zotero/libraries'); } catch (e) { toast(e.message, { error: true }); return; }
  const libSel = h('select.cite-input', {}, libs.map((l) => h('option', { value: l.id }, l.name)));
  const collSel = h('select.cite-input', {}, h('option', { value: '' }, __('（不放进分类）')));
  const loadColls = async () => {
    collSel.replaceChildren(h('option', { value: '' }, __('（不放进分类）')));
    const cols = await api(`/api/zotero/collections?lib=${enc(libSel.value)}`).catch(() => []);
    const by = new Map();
    for (const c of cols) { const k = c.parent || ''; if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
    const add = (p, d) => (by.get(p) || []).forEach((c) => { collSel.append(h('option', { value: c.key }, `${'　'.repeat(d)}${c.name}`)); add(c.key, d + 1); });
    add('', 0);
  };
  libSel.addEventListener('change', loadColls);
  loadColls();
  const copy = h('input', { type: 'radio', name: 'zmode', checked: true });
  const link = h('input', { type: 'radio', name: 'zmode' });
  // 已经认出的文献信息（引用功能）直接带过去；没有就让 Zotero 自己识别
  let csl = null;
  try {
    const { metaFor } = await import('./cite.js');
    if (app.doc?.id === doc.id) csl = (await metaFor(app.doc, { identify: false }))?.csl || null;
    else csl = (await api(`/api/cite/meta?id=${enc(doc.id)}`)).meta?.csl || null;
  } catch {}
  const metaLine = csl
    ? __`文献信息：${(csl.author || []).slice(0, 2).map((a) => a.family || a.literal).join(', ')}${csl.author?.length > 2 ? __(' 等') : ''} ${csl.issued?.['date-parts']?.[0]?.[0] || ''} · ${stripTags(csl.title || '')}`
    : __('还没有文献信息：加进去以后 Zotero 会自动识别（需要联网）。');
  const body = h('div.cite-form', {},
    h('div.cite-title', {}, stripTags(doc.title || baseName(doc.path))),
    h('div.muted.small-text', {}, metaLine),
    h('label.cite-field', {}, h('span', {}, __('文库')), libSel),
    h('label.cite-field', {}, h('span', {}, __('放进 Zotero 分类')), collSel),
    h('label.lf-check', {}, copy, __(' 复制进 Zotero 的存储（推荐；原文件保留）')),
    h('label.lf-check', {}, link, __(' 只链接到这个文件（文件留在原处，不要移动它）')),
    h('div.muted.small-text', {}, __('之后从 Zotero 打开它；这篇在阅读器里的标注、进度、笔记关联会转到 Zotero 那条上，标注也会同步进 Zotero。')),
  );
  dialog(__('加入 Zotero'), body, [[__('取消')], [__('加入'), async () => {
    try {
      const current = app.doc?.id === doc.id;
      if (current) await app.docs.persistNow();
      const r = await api('/api/zotero/import', { method: 'POST', json: { path: doc.path, lib: libSel.value, collection: collSel.value || undefined, csl: csl || undefined, title: stripTags(doc.title || '') || undefined, link: link.checked } });
      const newId = zoteroDocId(r.attachmentKey, r.lib);
      await api('/api/fs/migrate', { method: 'POST', json: { oldId: doc.id, newId, zoteroKey: r.attachmentKey, zoteroLib: r.lib === 'user' ? '' : r.lib, title: stripTags(doc.title || '') } });
      renameInVocabulary({ oldId: doc.id, newId, zoteroKey: r.attachmentKey, zoteroLib: r.lib === 'user' ? '' : r.lib });
      await library.load();
      if (current) { app.docs.detach(); await app.docs.open({ kind: 'zotero', key: r.attachmentKey, lib: r.lib === 'user' ? '' : r.lib }); }
      toast(r.recognizing ? __('已加入 Zotero，Zotero 正在识别文献信息') : __('已加入 Zotero（用了阅读器认出的文献信息）'), { timeout: 4000 });
      if (app.sidebar.isOpen) app.sidebar.refresh();
      return true;
    } catch (e) { toast(e.message, { error: true, timeout: 8000 }); return false; }
  }, true]]);
}

// ---------- 拖进来的 PDF：找到它在电脑上的位置 ----------
// 浏览器拖放只给文件内容、不给路径，所以拖进来的 PDF 一开始不能改名、不能写回文件。
// 找到以后把它“接”到真正的文件上：阅读进度、标注、分类、笔记、生词本都转过去。
export const droppedInfo = (id) => { const m = /^file:(.*):(\d+)$/.exec(String(id || '')); return m ? { name: m[1], size: Number(m[2]) } : null; };

export async function fileHead(file) {
  const buf = await file.slice(0, 65536).arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-1', buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function linkDropped(doc, filePath, { quiet = false } = {}) {
  const info = droppedInfo(doc.id);
  const oldId = doc.id;
  const current = app.doc && app.doc.id === doc.id;
  if (current) await app.docs.persistNow();
  const r = await api('/api/fs/link-dropped', { method: 'POST', json: { oldId: doc.id, path: filePath, size: info?.size, title: stripTags(doc.title || '') } });
  renameInVocabulary({ oldId: doc.id, newId: r.id, newPath: r.path });
  if (current) {
    app.doc.id = r.id;
    app.doc.path = r.path;
    app.doc.fileModified = r.mtime;
    history.replaceState(null, '', `#path=${encodeURIComponent(r.path)}`);
    app.tabs?.rekey?.(oldId, app.doc);
  }
  await library.load();
  if (!quiet) toast(__`已找到文件位置：${r.path}。现在可以改名、在文件夹中显示、把标注直接写进这个 PDF。`, { timeout: 6000 });
  if (app.sidebar.isOpen) app.sidebar.refresh();
  return r;
}

async function linkDroppedToZotero(doc, key) {
  const info = await api(`/api/zotero/open?key=${enc(key)}`);
  const lib = info.lib && info.lib !== 'user' ? info.lib : '';
  const newId = zoteroDocId(info.attachmentKey, lib);
  const current = app.doc && app.doc.id === doc.id;
  if (current) await app.docs.persistNow();
  await api('/api/fs/migrate', { method: 'POST', json: { oldId: doc.id, newId, zoteroKey: info.attachmentKey, zoteroLib: lib, title: stripTags(doc.title || '') } });
  renameInVocabulary({ oldId: doc.id, newId, zoteroKey: info.attachmentKey, zoteroLib: lib });
  await library.load();
  if (current) { app.docs.detach(); await app.docs.open({ kind: 'zotero', key: info.attachmentKey, lib }); }
  toast(__('这篇在你的 Zotero 里，已改为从 Zotero 打开（标注会同步到 Zotero，改名会同时改 Zotero 里的）'), { timeout: 6000 });
  return { id: newId, zotero: true };
}

// 先自动找；找不到就让你在对话框里指给它（会核对大小）
export async function locateDropped(doc, { file, ask = true } = {}) {
  const info = droppedInfo(doc.id);
  if (!info) return null;
  try {
    const head = file ? await fileHead(file) : undefined;
    const r = await api('/api/fs/locate', { method: 'POST', json: { name: info.name, size: info.size, head } });
    const plain = r.found.find((f) => !f.zoteroKey);
    if (plain) return linkDropped(doc, plain.path);
    // 只在 Zotero 存储里找到：这篇其实是 Zotero 里的文献，接到那条上，以后从 Zotero 打开
    const z = r.found.find((f) => f.zoteroKey);
    if (z) return linkDroppedToZotero(doc, z.zoteroKey);
  } catch {}
  if (!ask) return null;
  toast(__`在电脑上没找到“${info.name}”，请在对话框里选中这个文件`, { timeout: 5000 });
  const pick = await api('/api/pick-file', { method: 'POST' }).catch(() => ({ unsupported: true }));
  if (pick.unsupported) { toast(__('这台电脑上用不了系统对话框：请点“打开 PDF”重新打开这个文件'), { error: true }); return null; }
  if (!pick.path) return null;
  try { return await linkDropped(doc, pick.path); } catch (e) { toast(e.message, { error: true, timeout: 6000 }); return null; }
}

// ---------- 本地 PDF 的右键菜单（最近阅读、本地文件夹、分类都用） ----------

export function localDocMenu(e, doc, after) {
  const isLocal = Boolean(doc.path) && !/^zotero:/.test(doc.id || '');
  const items = [];
  if (app.tabs && (doc.path || doc.zoteroKey || /^(zotero|path):/.test(doc.id || ''))) {
    items.push([__('在新标签页打开'), () => app.tabs.openInBackground(doc)], [__('在新窗口打开'), () => app.tabs.openInNewWindow(doc)]);
  }
  // 拖进来的（还不知道文件在哪）：先找到文件，之后才能改名、加入 Zotero
  if (!doc.path && droppedInfo(doc.id)) items.push([__('找到文件位置（之后就能改名）…'), () => locateDropped(doc)]);
  if (doc.path) items.push([__('在文件夹中显示'), () => api('/api/reveal', { method: 'POST', json: { path: doc.path } }).catch((err) => toast(err.message, { error: true }))]);
  if (doc.path || /^zotero:/.test(doc.id || '')) items.push([__('改名…'), () => renameDoc(doc)]);
  if (isLocal) items.push([__('加入 Zotero…'), () => addToZotero(doc)]);
  if (doc.path || doc.zoteroKey || /^zotero:/.test(doc.id || '')) {
    const z = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(doc.id || '');
    items.push([__('复制到文件夹…'), () => exportToFolder([doc.path && isLocal ? { path: doc.path } : { zoteroKey: doc.zoteroKey || z?.[2], zoteroLib: doc.zoteroLib || z?.[1] || '', title: doc.title }])]);
  }
  items.push([__('放进阅读器分类…'), () => import('./categorypick.js').then((m) => m.pickCategories([{ id: doc.id, title: doc.title, path: doc.path, zoteroKey: doc.zoteroKey, zoteroLib: doc.zoteroLib }]))]);
  items.push(starMenuItem(doc.id), ...statusMenuItems(doc.id));
  if (isLocal) items.push([OS === 'win' ? __('移到回收站…') : __('移到废纸篓…'), () => trashDoc(doc)]);
  if (after) items.push(...after);
  menuAt(e.clientX, e.clientY, items);
}

// 把本地 PDF 移到废纸篓 / 回收站：能找回；阅读进度、标注、笔记的记录留在阅读器里（文件放回原处后照常可用）
export async function trashDoc(doc) {
  const title = stripTags(doc.title || doc.path.split(/[\\/]/).pop());
  const where = OS === 'win' ? __('回收站') : __('废纸篓');
  if (!confirm(__`把《${title}》移到${where}？\n\n文件在${where}里可以找回。阅读进度、标注和笔记的记录会保留，放回原处后照常可用。`)) return;
  const current = app.doc && (app.doc.id === doc.id || (doc.path && app.doc.path === doc.path));
  if (current) await app.docs.persistNow().catch(() => {});
  try {
    await api('/api/trash', { method: 'POST', json: { path: doc.path } });
  } catch (err) { toast(err.message, { error: true }); return; }
  if (current) { await app.tabs.closeTab(app.doc.id); toast(__`已移到${where}：${title}`); return; }
  app.tabs?.list.some((t) => t.id === doc.id) && app.tabs.closeTab(doc.id);
  document.querySelectorAll('.recent-item, .lib-item, .doc-row').forEach((el) => { if (el._doc && (el._doc.id === doc.id || el._doc.path === doc.path)) el.remove(); });
  toast(__`已移到${where}：${title}`);
  app.sidebar?.refresh?.();
}

export { fmtTime };
