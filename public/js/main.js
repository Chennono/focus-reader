import { $, h, api, toast, clamp, rafThrottle, isTypingTarget, kb, OS, debounce } from './util.js';
import { translateStatic, lang as uiLang } from '/js/i18n.js';
translateStatic();
for (const a of document.querySelectorAll('a[href="/guide"]')) a.href = `/guide?lang=${uiLang}`; // 使用说明按界面语言
import { fillIcons, setIcon } from './icons.js';
import { S } from './settings.js';
import { bus } from './bus.js';
import { app } from './app.js';
import { Viewer } from './viewer.js';
import { Focus } from './focus.js';
import { installGestures } from './gestures.js';
import { Annotations } from './annotations.js';
import { SelectionUI, speakText } from './selection.js';
import { AIPanel } from './ai.js';
import { Sidebar, recentItem } from './sidebar.js';
import { Documents } from './document.js';
import { SettingsModal, AaPanel, refreshStatus } from './settings-ui.js';
import { hideCard, cardOpen } from './card.js';
import { loadExtensions } from './extensions.js';
import { OCR } from './ocr.js';
import { Notebook } from './notes.js';
import { library } from './library.js';
import { quickCopy, quoteSelection, onDocumentOpen } from './cite.js';
import './search.js'; // 打开文献后在后台建全文索引
import { installStatusTracking } from './status.js';
import { installStarChip } from './stars.js';
import { installResizers } from './resize.js';

import { t as __ } from '/js/i18n.js';
import { installTabs, restoreActive, step as tabStep, jump as tabJump, closeTab } from './tabs.js';
const appEl = $('#app');
const viewer = new Viewer($('#viewer'), $('#pages'));
app.viewer = viewer;
app.focus = new Focus(viewer);
app.annots = new Annotations(viewer);
app.selection = new SelectionUI(viewer);
app.ai = new AIPanel();
app.sidebar = new Sidebar();
app.docs = new Documents();
app.settingsModal = new SettingsModal();
app.ocr = new OCR(viewer);
app.notes = new Notebook();
library.load();
// Windows / Linux：按钮提示里的 ⌘ 换成 Ctrl
if (OS !== 'mac') for (const el of document.querySelectorAll('[title]')) el.title = kb(el.title);
document.documentElement.dataset.os = OS;
const aa = new AaPanel();
installGestures(viewer, app.focus);
fillIcons();

// ---------- 主题 ----------

let lastLight = 'original';
function applyTheme() {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = S.theme === 'auto' ? (dark ? S.autoDarkTheme : 'original') : S.theme;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.setProperty('--night-brightness', S.nightBrightness);
  if (theme === 'original' || theme === 'paper') lastLight = theme;
}
function toggleDark() {
  const cur = document.documentElement.dataset.theme;
  S.theme = cur === 'quiet' || cur === 'night' ? lastLight : S.autoDarkTheme;
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

// ---------- 工具栏 ----------

app.setNoteMode = (on) => {
  appEl.classList.toggle('note-mode', on);
  $('#btnNote').classList.toggle('on', on);
  if (on) toast(__('点击页面任意位置放置便签（Esc 取消）'));
};

async function openDialog() {
  const r = await api('/api/pick-file', { method: 'POST' }).catch(() => ({ unsupported: true }));
  if (r.path) app.docs.open({ kind: 'path', path: r.path });
  else if (r.unsupported) $('#fileInput').click();
}

$('#btnSidebar').onclick = () => app.sidebar.toggle();
$('#btnLibrary').onclick = () => app.sidebar.toggleLibrary();
$('#btnPalette').onclick = () => import('./palette.js').then((m) => m.openPalette());
// 更多：不常用的操作
$('#btnMore').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  const d = app.doc;
  import('./cite.js').then(({ menuAt }) => menuAt(r.right - 250, r.bottom + 4, [
    d ? [__('把标注写入 PDF 文件（⌘S）'), () => app.docs.save()] : null,
    d ? [__('另存为带标注的 PDF…（⇧⌘S）'), () => app.docs.save({ saveAs: true })] : null,
    [__('去数据库检索…'), () => import('./databases.js').then((m) => m.openDatabasePanel())],
    [__('联网找文献（作者、年份）…'), () => import('./websearch.js').then((m) => m.webSearch(''))],
    [__('文献矩阵'), () => import('./matrix.js').then((m) => m.openMatrix())],
    [__('在全部内容里搜索…（⇧⌘F）'), () => import('./search.js').then((m) => m.openSearch(''))],
    d && !$('#btnOcr').classList.contains('hidden') ? [__('识别文字（OCR）'), () => $('#btnOcr').click()] : null,
    d?.path && !d.zotero ? [OS === 'win' ? __('把这个 PDF 移到回收站…') : __('把这个 PDF 移到废纸篓…'), () => import('./localfiles.js').then((m) => m.trashDoc(d))] : null,
    [__('所有功能…（⌘K）'), () => import('./palette.js').then((m) => m.openPalette())],
    [__('快捷键一览（?）'), () => app.settingsModal.open('shortcuts')],
  ].filter(Boolean)));
};
// 标题旁的“● 标注未写入 PDF”：点一下就写入
$('#saveState').addEventListener('click', () => { if ($('#saveState').classList.contains('clickable')) app.docs.save(); });
app.openDialog = () => openDialog();
installTabs();
// 把翻译模型、目标语言等同步给手机端（手机上没有电脑浏览器里的设置）
const pushPrefs = debounce(() => api('/api/mobile/prefs', { method: 'PUT', json: { translateModel: S.translateModel, translateEffort: S.translateEffort, targetLang: S.targetLang, aiModel: S.aiModel, aiEffort: S.aiEffort, replyLang: S.replyLang, citeStyle: S.citeStyle } }).catch(() => {}), 1500);
bus.on('settings', pushPrefs);
setTimeout(pushPrefs, 3000);
app.toggleDark = () => toggleDark();
app.quickCopy = () => quickCopy();
$('#btnCite').onclick = () => (app.sidebar.isOpen && app.sidebar.current === 'cite' ? app.sidebar.close() : app.sidebar.open('cite'));
bus.on('document:open', () => onDocumentOpen());
$('#btnSearch').onclick = () => import('./databases.js').then((m) => m.openDatabasePanel());
// 标题栏的文献名：右键 = 改名、在文件夹中显示、加入 Zotero、阅读状态…（拖进来的先找到文件位置）
$('#docTitle').addEventListener('contextmenu', (e) => {
  const d = app.doc;
  if (!d) return;
  e.preventDefault();
  import('./localfiles.js').then((m) => m.localDocMenu(e, { id: d.id, path: d.zotero ? '' : d.path, title: d.title, zoteroKey: d.zotero?.key, zoteroLib: d.zotero?.lib }));
});
$('#docTitle').title = __('右键：改名、在文件夹中显示、加入 Zotero…');
installStatusTracking();
installStarChip();
installResizers();
// 保险：外层容器万一被滚动了（老浏览器不支持 overflow: clip），立刻复位，工具栏不会被截掉
for (const el of [document.documentElement, document.body, $('#app'), $('#main'), $('#viewerWrap')]) {
  el?.addEventListener('scroll', () => { if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0; } }, { passive: true });
}
window.addEventListener('scroll', () => { if (window.scrollY || window.scrollX) window.scrollTo(0, 0); }, { passive: true });
// 生词本存在浏览器里：按服务器上的改名记录补改（在别处改的名、更新前改的名）
api('/api/fs/renames').then((list) => import('./localfiles.js').then(({ renameInVocabulary }) => {
  let n = 0;
  for (const r of list || []) n += renameInVocabulary({ oldId: r.oldId, newId: r.newId !== r.oldId ? r.newId : undefined, oldTitle: r.oldTitle || undefined, newTitle: r.title || undefined, newPath: r.newPath || undefined, zoteroKey: r.zoteroKey || undefined, zoteroLib: r.zoteroLib || undefined });
  if (n && app.sidebar.isOpen) app.sidebar.refresh();
})).catch(() => {});
$('#btnOpen').onclick = openDialog;
$('#emptyOpen').onclick = openDialog;
$('#emptyZotero').onclick = () => app.sidebar.open('library');
$('#btnFocus').onclick = () => app.focus.toggle();
$('#btnPlay').onclick = $('#btnPlay2').onclick = () => app.focus.togglePlay();
$('#btnPrevLine').onclick = () => app.focus.step(-1);
$('#btnNextLine').onclick = () => app.focus.step(1);
$('#btnNote').onclick = () => app.setNoteMode(!appEl.classList.contains('note-mode'));
$('#btnSave').onclick = () => app.docs.save();
$('#btnAa').onclick = (e) => aa.toggle(e.currentTarget);
$('#btnAI').onclick = () => app.ai.toggle();
$('#btnSettings').onclick = () => app.settingsModal.open();
$('#wpmDown').onclick = () => { S.wpm = clamp(S.wpm - 10, 60, 600); };
$('#wpmUp').onclick = () => { S.wpm = clamp(S.wpm + 10, 60, 600); };
$('#fileInput').onchange = (e) => {
  const file = e.target.files?.[0];
  if (file) app.docs.open({ kind: 'file', file });
  e.target.value = '';
};

const slider = $('#pageSlider');
slider.addEventListener('input', () => viewer.scrollToPage(Number(slider.value) - 1));
const updatePage = rafThrottle(() => {
  const n = viewer.pages.length;
  if (!n) return;
  const i = viewer.currentPageIndex();
  slider.max = n;
  if (document.activeElement !== slider) slider.value = i + 1;
  $('#pageLabel').textContent = `${viewer.pages[i].label} / ${n}`;
});
viewer.scroller.addEventListener('scroll', updatePage, { passive: true });
bus.on('document:open', updatePage);
const updateWpm = () => { $('#wpmLabel').textContent = __`${S.wpm} 词/分`; };
updateWpm();

// 逐句 / 逐行：底栏开关和 L 键，切换后停在原来的位置附近
const UNIT_NAME = { sentence: __('句'), line: __('行') };
function updateUnit() {
  for (const b of document.querySelectorAll('#unitSeg button')) b.classList.toggle('on', b.dataset.unit === app.focus.unit);
  const n = UNIT_NAME[app.focus.unit];
  $('#btnPrevLine').title = __`上一${n} (↑)`;
  $('#btnNextLine').title = __`下一${n} (↓)`;
}
function setUnit(unit, announce = false) {
  if (unit === app.focus.unit) return;
  S.focusUnit = unit;
  if (announce) toast(unit === 'sentence' ? __('逐句高亮：线框贴合整句') : __('逐行高亮：一次一行'));
}
for (const b of document.querySelectorAll('#unitSeg button')) b.onclick = () => setUnit(b.dataset.unit);
updateUnit();

function updateImmersive() {
  appEl.classList.toggle('immersive', S.immersive && app.focus.on && !!app.doc);
}

bus.on('focus', (on) => { $('#btnFocus').classList.toggle('on', on); updateImmersive(); });
bus.on('autoplay', (playing) => {
  for (const b of [$('#btnPlay'), $('#btnPlay2')]) {
    setIcon(b, playing ? 'pause' : 'play');
    b.title = playing ? __('暂停 (空格)') : __('自动逐行播放 (空格)');
  }
});
bus.on('settings', (k) => {
  if (['theme', 'autoDarkTheme', 'nightBrightness'].includes(k)) applyTheme();
  if (k === 'wpm') updateWpm();
  if (k === 'focusUnit') updateUnit();
  if (k === 'immersive') updateImmersive();
});
bus.on('document:open', updateImmersive);

// 沉浸模式下，鼠标靠近顶部 / 底部时显示工具栏
let revealTimer;
window.addEventListener('mousemove', (e) => {
  if (!appEl.classList.contains('immersive')) return;
  const near = e.clientY < (appEl.classList.contains('has-tabs') ? 90 : 56) || e.clientY > window.innerHeight - 70;
  if (near) {
    appEl.classList.add('reveal');
    clearTimeout(revealTimer);
  } else if (appEl.classList.contains('reveal') && !e.target.closest('#topbar, #tabbar, #bottombar')) {
    clearTimeout(revealTimer);
    revealTimer = setTimeout(() => appEl.classList.remove('reveal'), 700);
  }
}, { passive: true });

// ---------- 拖放 ----------

let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  if (!e.dataTransfer?.types.includes('Files')) return; // 应用里面的拖动（文献、分类、笔记），不是拖文件进来
  const file = [...(e.dataTransfer?.files || [])].find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (file) app.docs.open({ kind: 'file', file });
  else toast(__('请拖入 PDF 文件'));
});

// ---------- 快捷键 ----------

function selectionShortcut(key) {
  const info = app.selection.info();
  if (!info) return false;
  app.selection.current = info;
  if (key === 'h') app.selection.annotate('highlight', S.defaultColor);
  else if (key === 'u') app.selection.annotate('underline', S.defaultColor);
  else if (key === 'c') { const a = app.selection.annotate('highlight', S.defaultColor); if (a) app.annots.openEditor(a.id, info.anchor, { focusComment: true }); }
  else if (key === 't') app.selection.translate(info);
  else if (key === 'a') app.ai.open(info);
  else if (key === 's') speakText(info.text);
  else if (key === 'e') app.notes?.insertSelection(info);
  else if (key === 'q') quoteSelection(info);
  else return false;
  return true;
}

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod) {
    // ⌘⇧C：复制本篇的参考文献条目（没选中文字、不在输入框里时）
    if (key === 'c' && e.shiftKey && !e.altKey && !isTypingTarget(e.target) && !window.getSelection()?.toString()) {
      e.preventDefault();
      quickCopy();
      return;
    }
    // 标签页：⇧⌘[ / ⇧⌘] 上一个 / 下一个，⌘1…⌘9 跳到第几个，⌥⌘W 关闭当前标签
    if (e.shiftKey && !e.altKey && (key === '[' || key === '{' || key === ']' || key === '}')) { e.preventDefault(); tabStep(key === '[' || key === '{' ? -1 : 1); return; }
    if (!e.shiftKey && !e.altKey && /^[1-9]$/.test(key) && (app.tabs?.list.length || 0) > 1) { e.preventDefault(); tabJump(Number(key)); return; }
    if (e.altKey && e.code === 'KeyW' && app.doc) { e.preventDefault(); closeTab(app.doc.id); return; }
    const handlers = {
      s: () => app.docs.save({ saveAs: e.shiftKey }),
      o: openDialog,
      b: () => app.sidebar.toggle(),
      l: () => app.sidebar.toggleLibrary(),
      k: () => import('./palette.js').then((m) => m.openPalette()),
      ...(e.shiftKey ? { f: () => import('./search.js').then((m) => m.openSearch('')) } : {}),
      j: () => app.ai.toggle(),
      e: () => app.notes.toggle(),
      ',': () => app.settingsModal.open(),
      '=': () => viewer.zoomBy(1.1),
      '+': () => viewer.zoomBy(1.1),
      '-': () => viewer.zoomBy(1 / 1.1),
      0: () => { S.zoom = 1; },
    };
    if (handlers[key] && !((key === 'j' || key === 'e') && isTypingTarget(e.target) && e.target.id !== 'aiInput')) {
      e.preventDefault();
      handlers[key]();
    }
    return;
  }
  if (e.key === 'Escape') {
    if (app.settingsModal.isOpen) return app.settingsModal.close();
    if (document.querySelector('.lf-overlay, .cmdk-wrap')) return;
    if (!isTypingTarget(e.target) && app.searchOpen) { import('./search.js').then((m) => m.closeSearch()); return; }
    if (!isTypingTarget(e.target) && app.matrixOpen && !app.matrixDocked) { import('./matrix.js').then((m) => m.closeMatrix()); return; }
    if (!isTypingTarget(e.target) && app.sidebar.isLibrary && document.querySelector('#sideBody .sel')) { import('./selectbar.js').then((m) => m.clearSelection()); return; }
    if (!isTypingTarget(e.target) && app.sidebar.closeLibrary()) return;
    if (cardOpen()) return hideCard();
    if (aa.isOpen) return aa.close();
    app.selection.hideMenu();
    app.setNoteMode(false);
    app.focus.pause();
    return;
  }
  if (isTypingTarget(e.target) || e.altKey || app.settingsModal.isOpen || !viewer.pages.length) return;

  if ('hutacseq'.includes(key) && key.length === 1 && selectionShortcut(key)) { e.preventDefault(); return; }
  const focusOn = app.focus.on;
  const act = {
    f: () => app.focus.toggle(),
    ArrowDown: () => (focusOn ? app.focus.step(1) : false),
    j: () => app.focus.step(1),
    ArrowUp: () => (focusOn ? app.focus.step(-1) : false),
    k: () => app.focus.step(-1),
    ArrowRight: () => (focusOn ? app.focus.stepPage(1) : viewer.scrollToPage(viewer.currentPageIndex() + 1)),
    ArrowLeft: () => (focusOn ? app.focus.stepPage(-1) : viewer.scrollToPage(viewer.currentPageIndex() - 1)),
    ' ': () => app.focus.togglePlay(),
    '[': () => { S.wpm = clamp(S.wpm - 10, 60, 600); },
    ']': () => { S.wpm = clamp(S.wpm + 10, 60, 600); },
    n: () => app.setNoteMode(!appEl.classList.contains('note-mode')),
    d: toggleDark,
    l: () => setUnit(app.focus.unit === 'sentence' ? 'line' : 'sentence', true),
    '?': () => app.settingsModal.open('shortcuts'),
  }[key];
  if (act) {
    if (act() !== false) e.preventDefault();
    return;
  }
  const cmd = app.commands.find((c) => c.key === key);
  if (cmd) { e.preventDefault(); cmd.run(); }
});

// ---------- 启动 ----------

async function renderEmptyRecent() {
  const list = await api('/api/recent').catch(() => []);
  const box = $('#emptyRecent');
  if (!list.length) return;
  const rows = list.slice(0, 5).map(recentItem);
  box.replaceChildren(h('h3', {}, __('最近阅读')), ...rows);
  import('./docmeta.js').then((m) => m.fillDocMeta(rows));
}

async function boot() {
  await refreshStatus();
  app.ai.refreshModels();
  await loadExtensions();
  const hash = new URLSearchParams(location.hash.slice(1));
  if (app.doc) return; // 启动过程中已经打开了文档（比如点了最近阅读），不再按地址重复打开
  if (hash.get('zotero')) await app.docs.open({ kind: 'zotero', key: hash.get('zotero'), lib: hash.get('lib') || '' });
  else if (hash.get('path')) await app.docs.open({ kind: 'path', path: hash.get('path') });
  else await restoreActive(); // 地址里没指定：打开上次的标签
  if (!app.doc) renderEmptyRecent();
}

window.addEventListener('hashchange', () => {
  const hash = new URLSearchParams(location.hash.slice(1));
  const key = hash.get('zotero'), lib = hash.get('lib') || '';
  if (key && (app.doc?.zotero?.key !== key || (app.doc?.zotero?.lib || '') !== lib)) app.docs.open({ kind: 'zotero', key, lib });
});

boot();
import('./update.js').then((m) => m.scheduleUpdateChecks()); // 新版本提示
window.focusReader = app; // 方便在控制台调试
