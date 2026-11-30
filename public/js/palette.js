// ⌘K：搜索功能和文献。输入几个字就能找到任何操作（改名、放进分类、引用、写入 PDF…）或打开任何一篇文献。
import { h, api, stripTags } from './util.js';
import { app } from './app.js';
import { library, openDocById } from './library.js';

import { t as __ } from '/js/i18n.js';
let wrap = null;

// 功能列表：label 显示的名字，k 额外的搜索词，key 快捷键提示，when 什么时候能用
function commands() {
  const d = app.doc;
  const docRef = d && { id: d.id, title: d.title, path: d.zotero ? '' : d.path, zoteroKey: d.zotero?.key, zoteroLib: d.zotero?.lib };
  const lf = () => import('./localfiles.js');
  const st = (s) => () => import('./status.js').then((m) => m.setStatus(d.id, s));
  const list = [
    [__('打开 PDF…'), __('open file 文件'), '⌘O', () => app.openDialog?.()],
    [__('书库'), __('library 文献库 zotero'), '⌘L', () => app.sidebar.open('library')],
    [__('书库：最近阅读'), __('recent 历史'), '', () => { app.sidebar.libView = 'recent'; app.sidebar.open('library'); }],
    [__('书库：阅读状态'), __('status 未读 在读 已读'), '', () => { app.sidebar.libView = 'status'; app.sidebar.open('library'); }],
    [__('书库：阅读器分类'), __('category 分类 整理'), '', () => app.sidebar.open('cats')],
    [__('书库：本地文件夹'), __('folder 文件夹 本地'), '', () => { app.sidebar.libView = 'local'; app.sidebar.open('library'); }],
    [__('文献矩阵'), __('matrix literature review 综述 表格 比较'), '', () => import('./matrix.js').then((m) => m.openMatrix())],
    [__('在全部内容里搜索…'), __('search everything full text 全文 标注 笔记 对话'), '⇧⌘F', () => import('./search.js').then((m) => m.openSearch(''))],
    [__('联网找文献（作者、年份）…'), __('search online openalex crossref 搜索 作者 年份'), '', () => import('./websearch.js').then((m) => m.webSearch(''))],
    [__('去数据库检索…'), __('google scholar web of science scopus jstor 知网 cnki'), '', () => import('./databases.js').then((m) => m.openDatabasePanel())],
    [__('问 AI'), __('ai chat 提问'), '⌘J', () => app.ai.toggle()],
    [__('问 AI：新对话'), 'ai new chat', '', () => { app.ai.open?.(); app.ai.newChat(); }],
    [__('笔记本'), __('notes 笔记'), '⌘E', () => app.notes.toggle()],
    [__('侧栏：目录'), __('toc outline 目录'), '', () => app.sidebar.open('toc')],
    [__('侧栏：标注'), __('annotations highlight 标注'), '', () => app.sidebar.open('annots')],
    [__('侧栏：引用'), __('cite citation 参考文献'), '', () => app.sidebar.open('cite')],
    [__('外观（字号、夜间、聚焦样式）'), __('appearance font dark 字体 主题'), '', () => document.getElementById('btnAa')?.click()],
    [__('夜间模式 开 / 关'), __('dark night theme 深色'), 'D', () => app.toggleDark?.()],
    [__('设置'), __('settings preferences 偏好'), '⌘,', () => app.settingsModal.open()],
    [__('快捷键一览'), __('shortcuts keys 键盘'), '?', () => app.settingsModal.open('shortcuts')],
  ];
  if (d) {
    list.push(
      [__('聚焦当前句 开 / 关'), __('focus 专注'), 'F', () => app.focus.toggle()],
      [__('自动逐句播放 / 暂停'), __('play autoplay 播放'), __('空格'), () => app.focus.togglePlay()],
      [__('本篇：改名…'), __('rename 名字 标题'), '', () => lf().then((m) => m.renameDoc(docRef))],
      [__('本篇：放进阅读器分类…'), __('category 分类 整理 ai 推荐'), '', () => import('./categorypick.js').then((m) => m.pickCategories([docRef]))],
      [__('本篇：加入文献矩阵…'), __('matrix 综述 表格'), '', () => import('./matrix.js').then((m) => m.addToMatrix([docRef]))],
      [__('本篇：标为未读'), __('status unread 阅读状态'), '', st('unread')],
      [__('本篇：标为在读'), __('status reading 阅读状态'), '', st('reading')],
      [__('本篇：标为已读'), __('status read done 阅读状态 读完'), '', st('read')],
      [__('本篇：复制参考文献条目'), __('cite copy reference bibliography 引用'), '⌘⇧C', () => app.quickCopy?.()],
      [__('本篇：把标注写入 PDF 文件'), __('save write pdf 保存'), '⌘S', () => app.docs.save()],
      [__('本篇：另存为带标注的 PDF…'), __('save as export 导出'), '⇧⌘S', () => app.docs.save({ saveAs: true })],
      [__('本篇：去数据库搜这篇'), __('google scholar 搜索'), '', () => import('./databases.js').then((m) => m.databaseMenu({ clientX: innerWidth / 2 - 120, clientY: 120, currentTarget: null, preventDefault() {} }, d.title))],
    );
    if (d.path && !d.zotero) list.push([__('本篇：在文件夹中显示'), __('reveal finder 文件夹'), '', () => api('/api/reveal', { method: 'POST', json: { path: d.path } })], [__('本篇：加入 Zotero…'), __('zotero import 导入'), '', () => lf().then((m) => m.addToZotero(docRef))]);
    if (!document.getElementById('btnOcr')?.classList.contains('hidden')) list.push([__('本篇：识别文字（OCR）'), __('ocr scan 扫描'), '', () => document.getElementById('btnOcr').click()]);
  }
  for (const c of app.commands || []) list.push([c.description, c.ext || '', c.key ? c.key.toUpperCase() : '', c.run]);
  return list.map(([label, k, key, run]) => ({ label, k, key, run }));
}

// 文献：最近阅读 + 阅读器分类里的 + 阅读状态里有的
async function docs() {
  const [recent] = await Promise.all([api('/api/recent').catch(() => []), library.ready]);
  const map = new Map();
  for (const r of recent) map.set(r.id, { id: r.id, title: r.title, sub: [r.creators, r.year].filter(Boolean).join(' · '), path: r.path, zoteroKey: r.zoteroKey, zoteroLib: r.zoteroLib, rank: 2 });
  for (const [id, d] of Object.entries(library.data.docs || {})) if (!map.has(id)) map.set(id, { id, title: d.title, sub: __('阅读器分类'), path: d.path, zoteroKey: d.zoteroKey, zoteroLib: d.zoteroLib, rank: 1 });
  return [...map.values()];
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
// 名字里就有的排在只是搜索词对上的前面
function score(q, text, extra = '') {
  if (!q) return 1;
  const t = norm(text), all = `${t} ${norm(extra)}`;
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.every((w) => all.includes(w))) return 0;
  return 1 + (words.every((w) => t.includes(w)) ? 4 : 0) + (t.startsWith(words[0]) ? 2 : 0) + (t.includes(norm(q)) ? 1 : 0);
}

export async function openPalette() {
  if (wrap) { wrap.querySelector('input').focus(); return; }
  const input = h('input', { placeholder: __('搜功能或文献：改名、分类、引用、写入 PDF、Granovetter…'), spellcheck: false });
  const list = h('div.cmdk-list');
  const box = h('div.cmdk', {}, input, list);
  wrap = h('div.cmdk-wrap', { onclick: (e) => { if (e.target === wrap) close(); } }, box);
  document.body.append(wrap);
  input.focus();
  const cmds = commands();
  let allDocs = [];
  let items = [], sel = 0;
  const close = () => { wrap?.remove(); wrap = null; };
  const run = (it) => { close(); Promise.resolve().then(it.run).catch((e) => console.error(e)); };
  const draw = () => {
    const q = input.value.trim();
    const c = cmds.map((x) => ({ ...x, s: score(q, x.label, x.k) })).filter((x) => x.s).sort((a, b) => b.s - a.s).slice(0, q ? 8 : 12);
    const d = q ? allDocs.map((x) => ({ ...x, s: score(q, `${stripTags(x.title)} ${x.sub}`) + x.rank * 0.1 })).filter((x) => x.s >= 1).sort((a, b) => b.s - a.s).slice(0, 12) : [];
    items = [
      ...c.map((x) => ({ label: x.label, sub: '', key: x.key, run: x.run })),
      ...d.map((x) => ({ label: stripTags(x.title), sub: x.sub, doc: true, run: () => openDocById(x.id, { path: x.path, zoteroKey: x.zoteroKey, zoteroLib: x.zoteroLib }) })),
    ];
    if (q) items.push({ label: __`在全部内容里搜“${q}”`, sub: __('全文 · 标注 · 笔记 · AI 对话'), run: () => import('./search.js').then((m) => m.openSearch(q)) });
    if (q && !d.length && /\d{4}|[a-z]{3,}/i.test(q)) items.push({ label: __`联网找“${q}”`, sub: 'OpenAlex + Crossref', run: () => import('./websearch.js').then((m) => m.webSearch(q)) });
    sel = Math.min(sel, Math.max(0, items.length - 1));
    const rows = [];
    items.forEach((it, i) => {
      if (i === 0 && !it.doc) rows.push(h('div.cmdk-sec', {}, __('功能')));
      if (it.doc && (i === 0 || !items[i - 1].doc)) rows.push(h('div.cmdk-sec', {}, __('文献')));
      rows.push(h(`button.cmdk-item${i === sel ? '.on' : ''}`, { onmousemove: () => { if (sel !== i) { sel = i; draw(); } }, onclick: () => run(it) },
        h('span.t', {}, it.doc ? `📄 ${it.label}` : it.label), it.sub ? h('span.s', {}, it.sub) : null, it.key ? h('kbd', {}, it.key) : null));
    });
    list.replaceChildren(...(rows.length ? rows : [h('div.cmdk-empty', {}, __('没有找到'))]));
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (items[sel]) run(items[sel]); }
  });
  draw();
  allDocs = await docs();
  if (wrap) draw();
}
