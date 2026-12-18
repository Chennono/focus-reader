// 左侧栏：目录 / 标注（本篇 · 全部文献）/ 书库（最近阅读 + Zotero 文献库）/ 分类 / 扩展面板
import { $, h, api, toast, debounce, stripTags, fmtTime, fullTime } from './util.js';
import { icon } from './icons.js';
import { S, settings } from './settings.js';
import { bus } from './bus.js';
import { app } from './app.js';
import { renderAllAnnotations, renderCategories } from './collections.js';
import { renderCite } from './cite.js';
import { STATUS, statusOf, statusBadge, statusReady } from './status.js';
import { starMark, starMenuItem } from './stars.js';
import { renderLocal, localDocMenu, exportToFolder, zoteroDocId, dialog, pickFolder } from './localfiles.js';
import { library, openDocById } from './library.js';
import { lookupJournals, journalBadges, journalScore, compareScore, journalPopover, manageLists } from './journals.js';

import { fillDocMeta } from './docmeta.js';
import { rowActions, installSelection, refreshBar } from './selectbar.js';

import { t as __ } from '/js/i18n.js';
export class Sidebar {
  constructor() {
    this.el = $('#sidebar');
    this.tabsEl = $('#sideTabs');
    this.body = $('#sideBody');
    this.tabs = [
      { id: 'toc', label: __('目录'), render: (box) => this.#renderToc(box) },
      { id: 'annots', label: __('标注'), render: (box) => this.#renderAnnots(box) },
      { id: 'cite', label: __('引用'), render: (box) => renderCite(box) },
      // 文献矩阵的单篇卡片：只填正在读的这一篇
      { id: 'mxcard', label: __('矩阵'), render: (box) => import('./matrix.js').then((m) => m.renderMatrixCard(box)) },
      // 书库是一整页（盖住阅读区）：最近阅读 / 本地文件夹 / 阅读状态 / 阅读器分类 + Zotero
      { id: 'library', label: __('书库'), lib: true, render: (box) => this.#renderLibrary(box) },
    ];
    this.annotScope = 'doc';
    // 打开时不直接进书库页（书库是盖住阅读区的一整页），回到上次看的本篇标签
    this.current = this.tabs.some((t) => t.id === S.sidebarTab && !t.lib) ? S.sidebarTab : 'toc';
    this.lastPaperTab = this.current;
    let lib = 'user';
    try { lib = localStorage.getItem('fr.zoteroLib') || 'user'; } catch {}
    this.zq = { q: '', collection: '', start: 0, lib };
    this.refreshSoon = debounce(() => this.refresh(), 250);
    this.topSoon = debounce(() => { if (this.libTopBox?.isConnected) this.#renderLibTop(this.libTopBox); else this.refresh(); }, 250);
    bus.on('document:open', (doc) => {
      this.outline = undefined;
      if (!this.isOpen) return;
      // 在书库页里点开了一篇：回到阅读（侧栏回到之前的本篇标签）
      if (this.current === 'library') { this.open(this.lastPaperTab || 'toc'); return; }
      this.refresh();
    });
    bus.on('annotations:change', () => { if (this.isOpen && this.current === 'annots' && this.annotScope === 'doc') this.refreshSoon(); });
    // 分类改了：书库页的“阅读器分类”只重画左边（不重新加载 Zotero 列表）
    bus.on('library', () => { if (this.isOpen && this.current === 'library' && this.libView === 'cats') this.topSoon(); });
    bus.on('colorlabels', () => { if (this.isOpen && this.current === 'annots') this.refreshSoon(); });
    // 改了阅读状态：书库、分类里的标记马上更新，不用刷新页面
    // 改了阅读状态：“阅读状态”视图和分类重画；其它列表只把小圆点就地换掉（不整页重画、不重新加载 Zotero 列表，避免跳动）
    bus.on('readstatus', () => {
      if (!this.isOpen) return;
      if (this.current === 'library' && (this.libView === 'status' || this.libView === 'cats')) { this.topSoon(); return; }
      if (this.current !== 'library') return;
      for (const el of this.body.querySelectorAll('[data-doc-id]')) {
        const old = el.querySelector('.title .rs-badge');
        const b = statusBadge(el.dataset.docId, { text: false });
        if (old) old.replaceWith(...(b ? [b] : []));
        else if (b) el.querySelector('.title')?.append(b);
      }
    });
    // 加 / 取消星标：列表里的小星就地换掉
    bus.on('stars', () => {
      if (!this.isOpen || this.current !== 'library') return;
      for (const el of this.body.querySelectorAll('[data-doc-id]')) {
        const old = el.querySelector('.title .star-mark');
        const b = starMark(el.dataset.docId);
        if (old) old.replaceWith(...(b ? [b] : []));
        else if (b) { const badge = el.querySelector('.title .rs-badge'); if (badge) badge.before(b); else el.querySelector('.title')?.append(b); }
      }
    });
    this.#renderTabs();
    installSelection();
  }

  addPanel(tab) {
    this.tabs.push(tab);
    this.#renderTabs();
  }

  get isOpen() { return this.el.classList.contains('open'); }

  get isLibrary() { return this.isOpen && this.current === 'library'; }

  open(tab) {
    // 旧的“分类”标签 = 书库页的“阅读器分类”
    if (tab === 'cats') { tab = 'library'; this.libView = 'cats'; }
    if (tab) this.current = tab;
    const lib = this.tabs.find((t) => t.id === this.current)?.lib;
    if (!lib) { this.lastPaperTab = this.current; settings.set('sidebarTab', this.current); }
    this.el.classList.add('open');
    $('#app').classList.toggle('lib-page', Boolean(lib));
    $('#btnSidebar').classList.toggle('on', !lib);
    $('#btnLibrary')?.classList.toggle('on', Boolean(lib));
    this.#renderTabs();
    this.refresh();
  }

  close() {
    this.el.classList.remove('open');
    $('#app').classList.remove('lib-page');
    $('#btnSidebar').classList.remove('on');
    $('#btnLibrary')?.classList.remove('on');
  }

  // 书库页 → 回到阅读：侧栏回到之前的本篇标签（没打开文献就关掉）
  closeLibrary() {
    if (!this.isLibrary) return false;
    if (app.doc) this.open(this.lastPaperTab || 'toc'); else this.close();
    return true;
  }

  toggle() {
    if (this.isLibrary) return this.open(this.lastPaperTab || 'toc');
    this.isOpen ? this.close() : this.open(this.lastPaperTab);
  }
  toggleLibrary() { this.isLibrary ? this.closeLibrary() : this.open('library'); }

  #renderTabs() {
    if (this.current === 'library') {
      // 书库页：顶上是“返回阅读”和各个视图
      const views = [['recent', __('最近阅读')], ['status', __('阅读状态')], ['cats', __('阅读器分类')], ['local', __('本地文件夹')]];
      this.tabsEl.replaceChildren(
        h('button.lib-back', { title: __('回到阅读（Esc）'), onclick: () => this.closeLibrary() }, app.doc ? __('← 返回阅读') : __('× 关闭')),
        h('span.lib-title', {}, __('书库')),
        ...views.map(([k, label]) => h('button' + (this.libView === k ? '.on' : ''), { onclick: () => { this.libView = k; try { localStorage.setItem('fr.libView', k); } catch {} this.#renderTabs(); this.topSoon(); } }, label)),
        h('span.lib-spacer'),
        h('button.lib-extra', { title: __('在全文、标注、笔记、AI 对话里一起搜（⇧⌘F）'), onclick: () => import('./search.js').then((m) => m.openSearch('')) }, __('🔍 搜索全部')),
        h('button.lib-extra', { title: __('文献矩阵：每篇一行，比较研究问题、方法、数据、发现……（⌘ 点选几篇后也可以“加入文献矩阵”）'), onclick: () => import('./matrix.js').then((m) => m.openMatrix()) }, __('▦ 文献矩阵')));
      return;
    }
    this.tabsEl.replaceChildren(
      ...this.tabs.filter((t) => !t.lib).map((t) => h('button' + (t.id === this.current ? '.on' : ''), { onclick: () => this.open(t.id) }, t.label)),
      h('button.lib-open', { title: __('书库：最近阅读、阅读状态、阅读器分类、本地文件夹、Zotero（⌘L）'), onclick: () => this.open('library') }, __('书库 ⤢')));
  }

  refresh() {
    const tab = this.tabs.find((t) => t.id === this.current) || this.tabs[0];
    const keep = this.body.scrollTop;
    const box = h('div');
    this.body.replaceChildren(box);
    Promise.resolve(tab.render(box)).then(() => { this.body.scrollTop = keep; refreshBar(); });
  }

  // ---------- 标注：本篇 / 全部文献 ----------

  #renderAnnots(box) {
    const seg = h('div.seg.scope-seg', {}, [['doc', __('本篇')], ['all', __('全部文献')]].map(([k, label]) => h('button' + (this.annotScope === k ? '.on' : ''), {
      onclick: () => { this.annotScope = k; this.refresh(); },
    }, label)));
    const inner = h('div');
    box.append(h('div', { style: { padding: '0 4px 8px' } }, seg), inner);
    if (this.annotScope === 'all') return renderAllAnnotations(inner);
    if (!app.doc) { inner.append(h('div.muted.small-text', { style: { padding: '16px 8px' } }, __('还没有打开文献。可以切到“全部文献”查看所有标注。'))); return; }
    app.annots.renderList(inner);
  }

  // ---------- 目录 ----------

  async #renderToc(box) {
    const v = app.viewer;
    if (!v.pdf) { box.append(h('div.muted.small-text', { style: { padding: '16px 8px' } }, __('尚未打开文档'))); return; }
    // 文档的时间：文件最后修改、Zotero 条目的修改 / 加入时间、上次阅读
    const d = app.doc;
    const info = [
      d.fileModified ? [__('文件修改'), d.fileModified] : null,
      d.zotero?.dateModified ? [__('Zotero 修改'), d.zotero.dateModified] : null,
      d.zotero?.dateAdded ? [__('加入 Zotero'), d.zotero.dateAdded] : null,
      d.lastRead ? [__('上次阅读'), d.lastRead] : null,
    ].filter(Boolean);
    if (info.length) box.append(h('div.doc-info', {}, ...info.flatMap(([k, t], i) => [i ? ' · ' : '', h('span', { title: fullTime(t) }, `${k} ${fmtTime(t)}`)])));
    this.outline ??= await v.pdf.getOutline().catch(() => null);
    const hasOutline = !!this.outline?.length;
    const mode = hasOutline ? (this.tocMode || 'outline') : 'smart';
    if (hasOutline) {
      box.append(h('div', { style: { padding: '0 4px 8px' } }, h('div.seg.scope-seg', {}, [['outline', __('文档自带')], ['smart', __('智能提取')]].map(([k, label]) => h('button' + (mode === k ? '.on' : ''), {
        onclick: () => { this.tocMode = k; this.refresh(); },
      }, label)))));
    }
    if (mode === 'smart') return this.#renderSmartToc(box);
    const build = (items, depth) => h('div' + (depth ? '.toc-children' : ''), {}, items.map((it) => [
      h('button.list-item.toc-item', {
        style: { fontWeight: depth ? 400 : 600 },
        onclick: () => (it.dest ? v.goToDest(it.dest) : it.url && window.open(it.url, '_blank', 'noopener')),
      }, it.title),
      it.items?.length ? build(it.items, depth + 1) : null,
    ]));
    box.append(build(this.outline, 0));
  }

  // 智能目录：从正文里找标题（缓存到这篇关掉为止）；AI 整理过的存在阅读状态里
  async #renderSmartToc(box) {
    const v = app.viewer, d = app.doc;
    const status = h('div.muted.small-text', { style: { padding: '2px 8px 6px' } });
    const listEl = h('div.smart-toc');
    const tools = h('div.row', { style: { padding: '0 6px 6px', gap: '6px', flexWrap: 'wrap' } });
    box.append(tools, status, listEl);
    const { extractToc, aiTidyToc } = await import('./toc.js');
    const myDoc = d;
    if (!d.smartToc) {
      status.textContent = __('正在分析版面…');
      const r = await extractToc(v, { onProgress: (i, n) => { status.textContent = __`正在分析版面… ${i}/${n} 页`; }, isCancelled: () => app.doc !== myDoc });
      if (!r || app.doc !== myDoc) return;
      d.smartToc = r;
    }
    const usingAI = !!d.tocAI?.length;
    const entries = usingAI ? d.tocAI : d.smartToc.entries;
    const aiBtn = h('button.btn.small', {
      title: __('把找到的候选标题交给 AI：去掉误判、整理层级（用“翻译”的模型，几秒钟）'),
      onclick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = __('AI 整理中…');
        try {
          const { streamAI } = await import('./ai.js');
          const tidy = await aiTidyToc(d.smartToc.loose?.length ? d.smartToc.loose : d.smartToc.entries, d.title, { streamAI });
          if (app.doc !== myDoc) return;
          d.tocAI = tidy;
          app.docs.saveState();
          this.refresh();
        } catch (err) {
          toast(__`AI 整理失败：${err.message}`, { error: true });
          btn.disabled = false;
          btn.textContent = __('AI 整理');
        }
      },
    }, usingAI ? __('重新用 AI 整理') : __('AI 整理'));
    // DOM 的 append 会把 null 显示成文字“null”，先去掉空的
    tools.append(...[
      d.smartToc.entries.length || d.smartToc.loose?.length ? aiBtn : null,
      usingAI ? h('button.btn.small', { title: __('回到按版面自动提取的结果'), onclick: () => { d.tocAI = null; app.docs.saveState(); this.refresh(); } }, __('用自动提取的')) : null,
      h('button.btn.small', { title: __('重新分析版面（比如识别完扫描页之后）'), onclick: () => { d.smartToc = null; this.refresh(); } }, __('重新提取')),
    ].filter(Boolean));
    if (d.smartToc.reason === 'notext') {
      status.textContent = '';
      listEl.append(h('div.note-box', {}, __('这份 PDF 没有文字（扫描版）。先点工具栏的扫描图标识别文字，再点“重新提取”。')));
      return;
    }
    if (!entries.length) {
      status.textContent = '';
      listEl.append(h('div.note-box', {}, __('没有找到明显的章节标题。可以点“AI 整理”试试，或按页码跳转：')),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '6px' } }, v.pages.map((p) => h('button.chip', { onclick: () => v.scrollToPage(p.index) }, p.label))));
      return;
    }
    status.textContent = usingAI ? __`AI 整理后的目录 · ${entries.length} 个标题` : __`根据字号、编号和章节名自动提取 · ${entries.length} 个标题`;
    // 当前读到的位置所在的那一节
    const cur = app.focus.cur && app.focus.line ? { page: app.focus.cur.page, top: app.focus.line.top } : { page: v.currentPageIndex(), top: 0 };
    let active = -1;
    entries.forEach((e, i) => { if (e.page < cur.page || (e.page === cur.page && e.top <= cur.top + 2)) active = i; });
    entries.forEach((e, i) => {
      listEl.append(h('button.list-item.toc-item.smart' + (i === active ? '.active' : ''), {
        style: { paddingLeft: `${8 + (e.level - 1) * 14}px`, fontWeight: e.level === 1 ? 600 : 400 },
        title: e.text,
        onclick: () => v.scrollToBase(e.page, Math.max(0, e.top - 12)),
      }, h('span.tt', {}, `${e.num ? `${e.num} ` : ''}${e.title}`), h('span.pg', {}, v.pages[e.page]?.label || e.page + 1)));
    });
    listEl.querySelector('.active')?.scrollIntoView({ block: 'center' });
  }

  // ---------- 书库 ----------

  async #renderLibrary(box) {
    // 书库页：左栏 = 最近阅读 / 阅读状态 / 阅读器分类 / 本地文件夹（顶上切换），右栏 = Zotero；两栏各自滚动
    this.libView ??= (() => { try { return localStorage.getItem('fr.libView') || 'recent'; } catch { return 'recent'; } })();
    const topBox = h('div');
    const zBox = h('div');
    box.className = 'lib-grid';
    box.append(h('div.lib-col', {}, topBox),
      h('div.lib-col.lib-z', {}, h('div.section-title', {}, h('span', {}, 'Zotero'), h('button.chip', { onclick: () => this.refresh() }, __('刷新'))), zBox));
    this.libTopBox = topBox;
    await this.#renderLibTop(topBox);
    await this.#renderZotero(zBox);
  }

  async #renderLibTop(topBox) {
    await statusReady();
    const box = h('div');
    if (this.libView === 'local') renderLocal(box);
    else if (this.libView === 'status') await this.#renderByStatus(box);
    else if (this.libView === 'cats') await renderCategories(box);
    else await this.#renderRecent(box);
    topBox.replaceChildren(box);
  }

  // 按阅读状态：在读 / 未读 / 已读（分类里还没打开过的文献算未读）
  async #renderByStatus(box) {
    const [all, recent] = await Promise.all([api('/api/readstatus').catch(() => ({})), api('/api/recent').catch(() => [])]);
    await library.ready;
    const info = new Map();
    for (const [id, d] of Object.entries(library.data.docs || {})) info.set(id, { id, title: d.title, path: d.path, zoteroKey: d.zoteroKey, zoteroLib: d.zoteroLib });
    for (const r of recent) info.set(r.id, { ...(info.get(r.id) || {}), id: r.id, title: r.title, path: r.path, zoteroKey: r.zoteroKey, zoteroLib: r.zoteroLib, openedAt: r.openedAt, creators: r.creators, year: r.year });
    for (const id of Object.keys(all)) if (!info.has(id)) info.set(id, { id, title: id.startsWith('path:') ? id.slice(5).split(/[\\/]/).pop().replace(/\.pdf$/i, '') : id, path: id.startsWith('path:') ? id.slice(5) : null });
    const groups = { reading: [], unread: [], read: [] };
    const rows = [];
    for (const d of info.values()) { const st = all[d.id]?.status || 'unread'; if (st !== 'hidden') groups[st].push({ ...d, updated: all[d.id]?.updated || '' }); }
    for (const k of Object.keys(groups)) groups[k].sort((a, b) => String(b.updated).localeCompare(String(a.updated)) || (b.openedAt || 0) - (a.openedAt || 0));
    for (const k of ['reading', 'unread', 'read']) {
      const list = groups[k];
      const open = this.statusOpen?.[k] ?? k !== 'read';
      const head = h('button.rs-group', { onclick: () => { this.statusOpen = { ...(this.statusOpen || {}), [k]: !open }; this.topSoon(); } }, h('span', {}, open ? '▾' : '▸'), h(`span.rs-badge.rs-${k}`, {}, STATUS[k]), h('span.muted.small-text', {}, String(list.length)));
      box.append(head);
      if (!open) continue;
      if (!list.length) box.append(h('div.muted.small-text', { style: { padding: '2px 26px 6px' } }, __('没有')));
      for (const d of list.slice(0, 200)) {
        const el = h('button.list-item.rs-item', {
          'data-doc-id': d.id,
          title: __`${d.path || d.title}\n右键：改状态、改名…`,
          onclick: () => openDocById(d.id, { path: d.path, zoteroKey: d.zoteroKey, zoteroLib: d.zoteroLib }),
          oncontextmenu: (e) => { e.preventDefault(); localDocMenu(e, d, [[__('从阅读状态列表移除'), () => import('./status.js').then((m) => m.setStatus(d.id, 'hidden'))]]); },
        }, h('div.title', {}, stripTags(d.title || d.id)),
          h('div.meta.rs-bib', {}, [d.creators, d.year].filter(Boolean).join(' · ')),
          h('div.meta', {}, d.updated ? `${STATUS[k]} · ${fmtTime(d.updated)}` : __('在分类里，还没打开过')));
        el._doc = d;
        rowActions(el);
        rows.push(el);
        box.append(el);
      }
    }
    // 作者、年份、期刊和期刊排名：先显示已有的，再去 Zotero / 引用信息里补全（不挡住列表）
    fillDocMeta(rows);
  }

  async #renderRecent(box) {
    const list = await api('/api/recent').catch(() => []);
    if (!list.length) { box.append(h('div.muted.small-text', { style: { padding: '4px 8px' } }, __('还没有阅读记录'))); return; }
    // 同一篇的多个副本（题目一样）只显示最近打开的那个
    const seen = new Map();
    const rows = [];
    for (const r of list) {
      const k = normTitle(r.title);
      if (k && seen.has(k)) { seen.get(k)._copies.push(r); continue; }
      const el = recentItem(r);
      el._copies = [];
      if (k) seen.set(k, el);
      rows.push(el);
    }
    for (const el of rows) {
      if (el._copies.length) {
        el.title += __`\n另有 ${el._copies.length} 个副本：${el._copies.map((c) => c.path || c.title).join('\n')}`;
        el.querySelector('.recent-when')?.append(__` · ${el._copies.length + 1} 个副本`);
      }
    }
    box.append(...rows);
    fillDocMeta(rows);
  }

  async #renderZotero(box) {
    const status = await api('/api/status').catch(() => null);
    if (status) { app.status = status; bus.emit('status', status); }
    const z = status?.zotero || {};
    const line = (cls, text) => h('div.status-line', {}, h('span.dot.' + cls), text);
    if (!z.running) {
      box.append(line('err', __('Zotero 未运行')), h('div.note-box', {}, __('启动 Zotero 7 后点“刷新”。')));
      return;
    }
    if (!z.localApi) {
      box.append(line('warn', __('本地 API 未开启')), h('div.note-box', { html: __('在 Zotero：<b>设置 → 高级 → 勾选“允许此计算机上的其他应用程序与 Zotero 通信”</b>，然后点“刷新”。') }));
    } else box.append(line('ok', __('已连接 Zotero')));
    box.append(z.plugin
      ? line('ok', __`桥接插件 ${z.pluginVersion || ''} 已安装：标注双向同步`)
      : h('div.status-line', {}, h('span.dot.warn'), h('span', {}, __('未安装桥接插件（标注只读）')), h('a', { href: '/focus-reader-bridge.xpi', download: 'focus-reader-bridge.xpi', style: { color: 'var(--accent)', marginLeft: 'auto' } }, __('下载'))));
    if (z.plugin) {
      box.append(h('div', { style: { padding: '4px 6px' } }, h('button.btn.small', { onclick: () => this.#openSelected() }, __('打开 Zotero 中选中的条目'))));
    }
    if (!z.localApi) return;

    const search = h('input.search', { placeholder: __('搜标题、作者、年份，如 Granovetter 1973'), value: this.zq.q });
    const web = (q) => import('./websearch.js').then((m) => m.webSearch(q ?? search.value, { lib: this.zq.lib, collection: this.zq.collection, collectionName: (this.zcolls || []).find((c) => c.key === this.zq.collection)?.name, onAdded: () => load() }));
    const webBtn = h('button.btn.small', { title: __('联网按作者、年份找文献（OpenAlex + Crossref），找到可以一键加进 Zotero'), onclick: () => web() }, __('🌐 联网找'));
    // 文库：我的文库 + 群组文库（只有我的文库时不显示）
    const libSel = h('select.lib-select', { style: { maxWidth: '100%', fontSize: '12px' }, title: __('文库') }, h('option', { value: 'user' }, __('我的文库')));
    libSel.value = 'user';
    // Zotero 分类树：点一下筛选；右键新建 / 改名 / 删除 / 导出 PDF；把文献拖到分类上 = 移动（按住 ⌥ = 复制一份过去）
    const collBox = h('div.zc-tree');
    const list = h('div');
    box.append(h('div', { style: { padding: '6px 4px', display: 'grid', gap: '6px' } }, libSel, h('div.zsearch', {}, search, webBtn)), collBox, list);
    this.zcCollapsed ??= new Set();
    let colls = [];
    const zcall = async (body, okText) => {
      try { const r = await api('/api/zotero/collection', { method: 'POST', json: { lib: this.zq.lib, ...body } }); if (okText) toast(okText); await loadCollections(); return r; }
      catch (e) { toast(e.message, { error: true, timeout: 8000 }); return null; }
    };
    const askName = (title, value = '') => new Promise((resolve) => {
      const input = h('input.cite-input', { value });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); d.box.querySelector('.btn.primary').click(); } });
      const d = dialog(title, input, [[__('取消'), () => resolve(null)], [__('确定'), () => { if (!input.value.trim()) return false; resolve(input.value.trim()); }, true]]);
    });
    const collItems = async (key) => {
      const out = [];
      for (let start = 0; start < 5000; start += 100) {
        const r = await api(`/api/zotero/items?${new URLSearchParams({ collection: key, start, limit: 100, lib: this.zq.lib })}`);
        out.push(...r.items);
        if (out.length >= r.total || !r.items.length) break;
      }
      return out;
    };
    const moveItems = async (data, to, copy) => {
      try {
        const r = await api('/api/zotero/move', { method: 'POST', json: { lib: this.zq.lib, keys: data.keys, from: copy ? undefined : data.from || undefined, to, copy } });
        toast(__`已${copy || !data.from ? __('放进') : __('移到')}分类“${colls.find((c) => c.key === to)?.name || ''}”（${r.moved} 篇）`);
        loadCollections(); load();
      } catch (e) { toast(e.message, { error: true, timeout: 8000 }); }
    };
    const collMenu = (e, c) => {
      e.preventDefault();
      import('./cite.js').then((m) => m.menuAt(e.clientX, e.clientY, [
        [__('新建子分类…'), async () => { const n = await askName(__`在“${c.name}”下新建分类`); if (n) zcall({ action: 'create', name: n, parent: c.key }, __`已新建分类“${n}”`); }],
        [__('改名…'), async () => { const n = await askName(__('分类改名'), c.name); if (n && n !== c.name) zcall({ action: 'rename', key: c.key, name: n }, __('已改名')); }],
        [__('移到顶层'), () => zcall({ action: 'move', key: c.key }, __('已移到顶层'))],
        [__('把这个分类的 PDF 复制到文件夹…'), async () => {
          const items = (await collItems(c.key)).filter((it) => it.attachmentKey).map((it) => ({ zoteroKey: it.attachmentKey, zoteroLib: this.zq.lib, title: it.title }));
          exportToFolder(items, c.name);
        }],
        [__('删除分类…'), async () => { if (confirm(__`删除 Zotero 分类“${c.name}”？\n只删除分类（放进回收站），里面的文献不会删除。`)) { await zcall({ action: 'delete', key: c.key }, __('已删除分类')); if (this.zq.collection === c.key) { this.zq.collection = ''; load(); } } }],
      ]));
    };
    const dropTarget = (row, key) => {
      row.addEventListener('dragover', (e) => {
        const t = [...e.dataTransfer.types];
        if (!t.includes('application/x-zitem') && !t.includes('application/x-zcoll')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
        row.classList.add('drop-on');
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-on'));
      row.addEventListener('drop', (e) => {
        row.classList.remove('drop-on');
        const item = e.dataTransfer.getData('application/x-zitem');
        const coll = e.dataTransfer.getData('application/x-zcoll');
        e.preventDefault();
        e.stopPropagation();
        if (item) { const data = JSON.parse(item); if (data.lib !== this.zq.lib) { toast(__('不能跨文库移动')); return; } if (key) moveItems(data, key, e.altKey); else if (data.from) toast(__('拖到某个分类上才能移动')); }
        else if (coll && coll !== key) zcall({ action: 'move', key: coll, parent: key || undefined }, __('已移动分类'));
      });
    };
    const drawTree = () => {
      const byParent = new Map();
      for (const c of colls) { const k = c.parent || ''; if (!byParent.has(k)) byParent.set(k, []); byParent.get(k).push(c); }
      const rows = [];
      const all = h('div.zc-row' + (!this.zq.collection ? '.on' : ''), { onclick: () => { this.zq.collection = ''; drawTree(); load(); } },
        h('span.zc-caret'), h('span.zc-name', {}, __('全部文献')),
        h('button.icon-btn.small', { title: __('新建 Zotero 分类'), html: icon('plus'), onclick: async (e) => { e.stopPropagation(); const n = await askName(__('新建 Zotero 分类')); if (n) zcall({ action: 'create', name: n }, __`已新建分类“${n}”`); } }));
      dropTarget(all, '');
      rows.push(all);
      const add = (parent, depth) => (byParent.get(parent) || []).forEach((c) => {
        const kids = byParent.has(c.key);
        const closed = this.zcCollapsed.has(c.key);
        const row = h('div.zc-row' + (this.zq.collection === c.key ? '.on' : ''), {
          style: { paddingLeft: `${4 + depth * 14}px` }, draggable: true, title: __`${c.name}\n右键：新建子分类、改名、导出 PDF、删除；把文献拖到这里移动（按住 ⌥ 复制）`,
          onclick: () => { this.zq.collection = c.key; drawTree(); load(); },
          oncontextmenu: (e) => collMenu(e, c),
          ondragstart: (e) => { e.dataTransfer.setData('application/x-zcoll', c.key); e.dataTransfer.effectAllowed = 'move'; },
        },
        h('span.zc-caret', { onclick: (e) => { e.stopPropagation(); closed ? this.zcCollapsed.delete(c.key) : this.zcCollapsed.add(c.key); drawTree(); } }, kids ? (closed ? '▸' : '▾') : ''),
        h('span.zc-name', {}, c.name), h('span.zc-count', {}, c.count ? String(c.count) : ''));
        dropTarget(row, c.key);
        rows.push(row);
        if (!closed) add(c.key, depth + 1);
      });
      add('', 0);
      collBox.replaceChildren(...rows);
    };
    // 期刊筛选 / 排序（对已加载的条目）
    this.jf ??= { only: 'all', sort: 'recent' };
    const jOnly = h('select.jselect', { title: __('按期刊质量筛选（分区来自导入的 SJR 等排名表；被引是 OpenAlex 的 2 年平均被引）') },
      [['all', __('期刊：全部')], ['q1', __('只看 Q1')], ['q12', 'Q1–Q2'], ['ranked', __('在排名表里')], ['c3', __('被引 ≥ 3')], ['c1', __('被引 ≥ 1')]].map(([v, l]) => h('option', { value: v, selected: this.jf.only === v }, l)));
    const jSort = h('select.jselect', { title: __('排序') }, [['recent', __('最近修改')], ['journal', __('期刊指标高→低')]].map(([v, l]) => h('option', { value: v, selected: this.jf.sort === v }, l)));
    const jBtn = h('button.icon-btn.small', { title: __('期刊排名表（导入 SJR 分区、CNRS、ABS、CSSCI 等）'), html: icon('list'), onclick: () => manageLists() });
    const applyJournalFilter = () => {
      const rows = [...list.children].filter((el) => el._item);
      const pass = (sc) => { if (!sc) return this.jf.only === 'all'; return { all: true, q1: sc.q >= 4, q12: sc.q >= 3, ranked: sc.ranked, c3: sc.cited >= 3, c1: sc.cited >= 1 }[this.jf.only]; };
      rows.forEach((el) => { el.style.display = pass(el._score) ? '' : 'none'; });
      if (this.jf.sort === 'journal') {
        const more = list.querySelector('.more');
        rows.sort((a, b) => compareScore(a._score || { q: 0, cited: -1 }, b._score || { q: 0, cited: -1 })).forEach((el) => list.insertBefore(el, more || null));
      }
      const shown = rows.filter((el) => el.style.display !== 'none').length;
      jCount.textContent = this.jf.only === 'all' ? '' : `${shown}/${rows.length}`;
    };
    const jCount = h('span.muted.small-text');
    jOnly.addEventListener('change', () => { this.jf.only = jOnly.value; applyJournalFilter(); });
    jSort.addEventListener('change', () => { this.jf.sort = jSort.value; if (jSort.value === 'recent') load(); else applyJournalFilter(); });
    collBox.after(h('div.jbar', {}, jOnly, jSort, jCount, h('span', { style: { flex: '1' } }), jBtn));
    document.addEventListener('journal-lists-changed', () => { if (this.isOpen && this.current === 'library') this.refreshSoon(); }, { once: true });
    const loadCollections = () => api(`/api/zotero/collections?lib=${encodeURIComponent(this.zq.lib)}`).then((cols) => { colls = cols; this.zcolls = cols; drawTree(); }).catch(() => { colls = []; drawTree(); });
    libSel.classList.add('hidden');
    api('/api/zotero/libraries').then((libs) => {
      libSel.replaceChildren(...libs.map((l) => h('option', { value: l.id }, l.id === 'user' ? l.name : `👥 ${l.name}${l.count != null ? `（${l.count}）` : ''}`)));
      if (!libs.some((l) => l.id === this.zq.lib)) { this.zq.lib = 'user'; this.zq.collection = ''; load(); loadCollections(); }
      libSel.value = this.zq.lib;
      libSel.classList.toggle('hidden', libs.length < 2);
    }).catch(() => {});
    loadCollections();
    const load = async (append = false) => {
      if (!append) { this.zq.start = 0; list.replaceChildren(h('div.muted.small-text', { style: { padding: '8px' } }, __('加载中…'))); }
      try {
        const lib = this.zq.lib;
        const params = new URLSearchParams({ q: this.zq.q, collection: this.zq.collection, start: this.zq.start, limit: 30, lib });
        const { items, total } = await api(`/api/zotero/items?${params}`);
        if (lib !== this.zq.lib) return; // 加载期间切换了文库
        if (!append) list.replaceChildren();
        list.querySelector('.more')?.remove();
        const rows = items.map((it) => { const el = zoteroItem(it, lib, this.zq.collection, () => this.zcolls || [], () => { loadCollections(); load(); }); el._item = it; return el; });
        list.append(...rows);
        if (!items.length && !append) list.append(h('div.muted.small-text', { style: { padding: '8px' } }, this.zq.q ? __('你的 Zotero 里没有找到。') : __('没有找到文献')));
        if (this.zq.q.trim() && !append) list.append(h('button.btn.small.ws-more', { style: { margin: '4px 6px 8px' }, onclick: () => web(this.zq.q) }, __`🌐 联网找“${this.zq.q.trim().slice(0, 30)}”`));
        this.zq.start += items.length;
        if (this.zq.start < total) list.append(h('button.btn.small.more', { style: { margin: '6px' }, onclick: () => load(true) }, __`加载更多（${this.zq.start}/${total}）`));
        // 期刊指标：徽章，然后按当前的筛选 / 排序重新排
        const infos = await lookupJournals(items.map((it) => (it.itemType === 'journalArticle' || it.issn ? { issn: it.issn, name: stripTags(it.publication) } : null)));
        rows.forEach((el, i) => {
          el._score = journalScore(infos[i]);
          const b = journalBadges(infos[i], { compact: true });
          if (b) {
            b.addEventListener('click', (e) => { e.stopPropagation(); journalPopover(e, { issn: items[i].issn, name: stripTags(items[i].publication) }); });
            el.querySelector('.meta')?.prepend(b);
          }
        });
        applyJournalFilter();
      } catch (e) {
        list.replaceChildren(h('div.note-box', {}, e.message));
      }
    };
    search.addEventListener('input', debounce(() => { this.zq.q = search.value; load(); }, 300));
    libSel.addEventListener('change', () => {
      this.zq.lib = libSel.value;
      this.zq.collection = '';
      try { localStorage.setItem('fr.zoteroLib', this.zq.lib); } catch {}
      loadCollections();
      load();
    });
    load();
  }

  async #openSelected() {
    try {
      const r = await api('/api/zotero/selected');
      if (!r.key) return toast(__('请先在 Zotero 中选中一篇带 PDF 的文献'));
      app.docs.open({ kind: 'zotero', key: r.key, lib: r.lib || '' });
    } catch (e) { toast(e.message, { error: true }); }
  }
}

const normTitle = (t) => stripTags(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function recentItem(r) {
  // 第一行：作者 · 年份 · 期刊（和排名徽章，稍后补上）；第二行：上次阅读。文件路径只在悬停提示里
  const fileName = r.path ? r.path.split(/[\\/]/).pop() : '';
  const bib = [r.creators, r.year].filter(Boolean).join(' · ') || fileName;
  const el = h('button.list-item.recent-item' + (app.doc?.id === r.id ? '.active' : ''), {
    'data-doc-id': r.id,
    title: __`${r.path || r.title}\n右键：在文件夹中显示、改名、加入 Zotero、阅读状态、删除记录`,
    onclick: () => {
      if (r.zoteroKey) app.docs.open({ kind: 'zotero', key: r.zoteroKey, lib: r.zoteroLib || '' });
      else if (r.path) app.docs.open({ kind: 'path', path: r.path });
      else {
        // 拖进来的：先找到它在电脑上的位置，找到就直接打开
        import('./localfiles.js').then(async (m) => {
          const res = await m.locateDropped({ id: r.id, title: r.title });
          if (res?.path) app.docs.open({ kind: 'path', path: res.path });
          else if (res?.zotero) openDocById(res.id);
        });
      }
    },
    // 右键：在文件夹中显示、改名、加入 Zotero、阅读状态、删除这条阅读记录、清空全部
    oncontextmenu: (e) => {
      e.preventDefault();
      localDocMenu(e, { id: r.id, path: r.path, title: r.title, zoteroKey: r.zoteroKey, zoteroLib: r.zoteroLib }, [
        [__('从最近阅读中删除'), async () => { await api(`/api/recent?id=${encodeURIComponent(r.id)}`, { method: 'DELETE' }); el.remove(); toast(__('已删除这条阅读记录（文件本身没有动）')); }],
        [__('清空最近阅读…'), async () => {
          if (!confirm(__('清空全部最近阅读记录？\n只删除记录，PDF 文件、标注和阅读进度都不会动。'))) return;
          await api('/api/recent?all=1', { method: 'DELETE' });
          document.querySelectorAll('.recent-item').forEach((x) => x.remove());
          toast(__('已清空最近阅读'));
        }],
      ]);
    },
  }, h('div.title', {}, r.zoteroKey ? h('span', { html: icon('zotero'), style: { display: 'inline-block', width: '12px', height: '12px', marginRight: '4px', verticalAlign: '-1px', color: 'var(--danger)' } }) : null, stripTags(r.title), starMark(r.id), statusBadge(r.id, { text: false })),
    h('div.meta.rs-bib', {}, bib),
    h('div.meta.recent-when', {}, r.openedAt ? __`上次阅读 ${fmtTime(r.openedAt)}` : ''));
  el._doc = { id: r.id, title: r.title, path: r.path, zoteroKey: r.zoteroKey, zoteroLib: r.zoteroLib, creators: r.creators, year: r.year };
  return rowActions(el);
}

function zoteroItem(it, lib = 'user', coll = '', getColls = () => [], reload = () => {}) {
  const meta = [it.creators, it.year, stripTags(it.publication)].filter(Boolean).join(' · ');
  const when = it.dateModified ? h('span.when', { title: __`Zotero 里最后修改：${fullTime(it.dateModified)}${it.dateAdded ? __`\n加入 Zotero：${fullTime(it.dateAdded)}` : ''}` }, __`修改于 ${fmtTime(it.dateModified, { withTime: false })}`) : null;
  const docId = it.attachmentKey ? zoteroDocId(it.attachmentKey, lib) : null;
  // 右键：引用、移动 / 复制到分类、从分类移除、改名、导出、阅读状态
  const moveTo = (copy) => (e2) => {
    const cols = getColls();
    if (!cols.length) { toast(__('这个文库还没有分类：在上面的分类树里点 ＋ 新建')); return; }
    const by = new Map();
    for (const c of cols) { const k = c.parent || ''; if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
    const items = [];
    const add = (p, d) => (by.get(p) || []).forEach((c) => { if (c.key !== coll || copy) items.push([`${'　'.repeat(d)}${c.name}`, () => move(c.key, copy)]); add(c.key, d + 1); });
    add('', 0);
    import('./cite.js').then((m) => m.menuAt(e2.clientX || 200, e2.clientY || 200, items));
  };
  const move = async (to, copy) => {
    try {
      const r = await api('/api/zotero/move', { method: 'POST', json: { lib, keys: [it.key], from: copy ? undefined : coll || undefined, to, copy } });
      toast(r.moved ? (copy || !coll ? __('已放进分类') : __('已移到分类')) : __('没有变化'));
      reload();
    } catch (err) { toast(err.message, { error: true, timeout: 8000 }); }
  };
  const menu = (e) => {
    e.preventDefault();
    const zdoc = it.attachmentKey ? { id: docId, title: stripTags(it.title), zoteroKey: it.attachmentKey, zoteroLib: lib === 'user' ? '' : lib } : null;
    const extra = [
      ...(zdoc && app.tabs ? [Object.assign([__('在新标签页打开'), () => app.tabs.openInBackground(zdoc)], { top: true }), Object.assign([__('在新窗口打开'), () => app.tabs.openInNewWindow(zdoc)], { top: true })] : []),
      [__('移动到 Zotero 分类…'), moveTo(false)],
      [__('再放进另一个 Zotero 分类…'), moveTo(true)],
    ];
    if (it.attachmentKey) extra.push([__('放进阅读器分类…'), () => import('./categorypick.js').then((m) => m.pickCategories([{ id: docId, title: stripTags(it.title), zoteroKey: it.attachmentKey, zoteroLib: lib === 'user' ? '' : lib }]))]);
    if (coll) extra.push([__('从当前 Zotero 分类移除'), async () => {
      try { await api('/api/zotero/move', { method: 'POST', json: { lib, keys: [it.key], from: coll } }); toast(__('已从这个分类移除（文献还在文库里）')); reload(); } catch (err) { toast(err.message, { error: true, timeout: 8000 }); }
    }]);
    if (it.attachmentKey) {
      extra.push([__('改名（PDF 和 Zotero 标题）…'), () => import('./localfiles.js').then((m) => m.renameDoc({ id: docId, title: it.title, path: '', zoteroKey: it.attachmentKey, zoteroLib: lib === 'user' ? '' : lib }))]);
      extra.push([__('复制 PDF 到文件夹…'), () => exportToFolder([{ zoteroKey: it.attachmentKey, zoteroLib: lib, title: it.title }])]);
      extra.push(starMenuItem(docId));
      extra.push(...Object.entries(STATUS).map(([k, label]) => [__`${statusOf(docId) === k ? '✓ ' : ''}标为${label}`, () => import('./status.js').then((m) => m.setStatus(docId, k).then(reload))]));
    } else extra.push([__('联网找 PDF…'), () => findPdf(it, lib)]);
    import('./cite.js').then((m) => m.zoteroItemMenu(e, it.key, lib, extra));
  };
  const drag = (el) => {
    el.draggable = true;
    el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-zitem', JSON.stringify({ keys: [it.key], lib, from: coll })); e.dataTransfer.effectAllowed = 'copyMove'; });
    return el;
  };
  if (it.attachmentKey) {
    const zr = drag(h('button.list-item', {
      'data-doc-id': docId,
      title: __`${stripTags(it.title)}\n拖到上面的分类里 = 移动（按住 ⌥ 复制）\n右键：引用、移动、改名、阅读状态…`,
      onclick: () => app.docs.open({ kind: 'zotero', key: it.attachmentKey, lib }),
      oncontextmenu: menu,
    }, h('div.title', {}, stripTags(it.title), starMark(docId), statusBadge(docId, { text: false })), h('div.meta', {}, meta, when ? ' · ' : '', when)));
    zr._doc = { id: docId, title: stripTags(it.title), zoteroKey: it.attachmentKey, zoteroLib: lib === 'user' ? '' : lib, creators: it.creators, year: it.year };
    return rowActions(zr);
  }
  // 没有 PDF：可以直接在这里给它加一个（选文件，或把 PDF 拖到这一行上），或者联网找
  const row = drag(h('div.list-item.no-pdf', { title: __('这条文献还没有 PDF：点“＋ PDF”选文件、把 PDF 拖到这里，或点“找 PDF”联网找\n右键：引用、移动到 Zotero 分类…'), oncontextmenu: menu },
    h('div.title', {}, stripTags(it.title)),
    h('div.meta', {}, meta, meta ? ' · ' : '', h('span.warn-text', {}, __('无 PDF')), when ? ' · ' : '', when),
    h('div.no-pdf-acts', {},
      h('button.btn.small.add-pdf', { onclick: (e) => { e.stopPropagation(); attachPdf(it, lib, row); } }, '＋ PDF'),
      h('button.btn.small', { title: __('在开放获取的来源（OpenAlex、Semantic Scholar）里找这篇的 PDF，也可以让 Zotero 自己找'), onclick: (e) => { e.stopPropagation(); findPdf(it, lib); } }, __('找 PDF')))));
  row.addEventListener('dragover', (e) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    row.classList.add('drop-on');
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-on'));
  row.addEventListener('drop', (e) => {
    const file = [...(e.dataTransfer?.files || [])].find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (!file) return;
    e.preventDefault();
    e.stopPropagation(); // 别让窗口把它当成“打开 PDF”
    row.classList.remove('drop-on');
    attachPdf(it, lib, row, file);
  });
  return row;
}

// 联网找 PDF：开放获取的版本（OpenAlex / Semantic Scholar）、让 Zotero 自己找、去数据库搜
async function findPdf(it, lib) {
  const listBox = h('div.fp-list', {}, h('div.muted.small-text', {}, __('正在联网查找开放获取的 PDF…')));
  const q = `key=${encodeURIComponent(it.key)}${lib && lib !== 'user' ? `&lib=${encodeURIComponent(lib)}` : ''}`;
  const done = async (r) => {
    toast(__('已把 PDF 加到 Zotero，正在打开'));
    d.close();
    await app.docs.open({ kind: 'zotero', key: r.attachmentKey, lib: r.lib && r.lib !== 'user' ? r.lib : lib === 'user' ? '' : lib });
    if (app.sidebar.isOpen && app.sidebar.current === 'library') app.sidebar.refresh();
  };
  const zoteroBtn = h('button.btn.small', {
    title: __('Zotero 自带的“查找可用的 PDF”：会试 DOI 落地页、开放获取版本，以及你在 Zotero 里设置的机构代理'),
    onclick: async () => {
      zoteroBtn.disabled = true; zoteroBtn.textContent = __('Zotero 正在找…');
      try {
        const r = await api('/api/zotero/find-pdf', { method: 'POST', json: { key: it.key, lib } });
        if (r.ok) await done(r); else { toast(__('Zotero 也没找到可用的 PDF')); zoteroBtn.textContent = __('Zotero 没找到'); }
      } catch (e) { toast(e.message, { error: true, timeout: 8000 }); zoteroBtn.disabled = false; zoteroBtn.textContent = __('让 Zotero 自己找'); }
    },
  }, __('让 Zotero 自己找'));
  const title = stripTags(it.title);
  const body = h('div.cite-form', {}, h('div.cite-title', {}, title), listBox,
    h('div.cite-line', {}, zoteroBtn, h('button.btn.small', { onclick: (e) => import('./databases.js').then((m) => m.databaseMenu(e, title)) }, __('去数据库搜 ▾'))));
  const d = dialog(__('联网找 PDF'), body, [[__('关闭')]]);
  d.box.classList.add('lf-dialog-wide');
  try {
    const r = await api(`/api/zotero/oa-pdfs?${q}`);
    const VER = { publishedVersion: __('出版版'), acceptedVersion: __('作者接受稿'), submittedVersion: __('预印本') };
    // Zotero 里同一篇的别的条目已经有 PDF（重复条目、群组里的那份）
    const dupRows = (r.inZotero || []).map((z) => {
      const libName = z.lib === 'user' ? __('我的文库') : __('群组文库');
      const copy = h('button.btn.small.primary', {
        onclick: async () => {
          copy.disabled = true; copy.textContent = __('正在复制…');
          try { await done(await api('/api/zotero/attach-from', { method: 'POST', json: { key: it.key, lib, fromKey: z.key, fromLib: z.lib } })); }
          catch (e) { toast(e.message, { error: true, timeout: 8000 }); copy.disabled = false; copy.textContent = __('复制到这条'); }
        },
      }, __('复制到这条'));
      return h('div.cite-cand', {}, h('div', {}, h('div.cite-cand-title', {}, __`Zotero 里已经有这篇的 PDF（${libName}）`), h('div.muted.small-text', {}, __('可能是重复条目；可以把那份 PDF 复制给这条，或者直接打开那份'))),
        copy, h('button.btn.small', { onclick: () => { d.close(); app.docs.open({ kind: 'zotero', key: z.key, lib: z.lib === 'user' ? '' : z.lib }); } }, __('打开那份')));
    });
    if (!r.found.length && dupRows.length) { listBox.replaceChildren(...dupRows); return; }
    if (!r.found.length) { listBox.replaceChildren(h('div.muted.small-text', {}, __`没有找到开放获取的 PDF${r.doi ? '' : __('（这条没有 DOI，只按题目找）')}。可以让 Zotero 自己找，或者去数据库里搜。`)); return; }
    listBox.replaceChildren(...dupRows, h('div.muted.small-text', {}, __`找到 ${r.found.length} 个开放获取的版本：`), ...r.found.map((f) => {
      const get = h('button.btn.small.primary', {
        onclick: async () => {
          get.disabled = true; get.textContent = __('正在下载…');
          try { await done(await api('/api/zotero/download-attach', { method: 'POST', json: { key: it.key, lib, url: f.url, title } })); }
          catch (e) { toast(e.message, { error: true, timeout: 8000 }); get.disabled = false; get.textContent = __('下载并加入 Zotero'); }
        },
      }, __('下载并加入 Zotero'));
      // 只有落地页（不是直接的 PDF 链接）：在浏览器里打开，手动下载后拖到这条文献上
      return h('div.cite-cand', {}, h('div', {}, h('div.cite-cand-title', {}, f.source || new URL(f.url).hostname), h('div.muted.small-text', {}, [f.browser ? __('PDF（这个网站只能在浏览器里下载：打开后存下来，再拖到这条上）') : f.page ? __('网页（在浏览器里下载后拖到这条文献上）') : VER[f.version] || f.version, f.license, __`来自 ${f.via}`].filter(Boolean).join(' · '))),
        f.page ? null : get, h('a.btn.small', { href: f.url, target: '_blank', rel: 'noopener' }, __('浏览器打开')));
    }));
  } catch (e) { listBox.replaceChildren(h('div.muted.small-text', {}, e.message)); }
}

// 选一个 PDF（或用拖进来的文件）加到 Zotero 这条文献下面，加好后直接打开
async function attachPdf(it, lib, row, file) {
  const btn = row.querySelector('.add-pdf');
  const q = `key=${encodeURIComponent(it.key)}${lib && lib !== 'user' ? `&lib=${encodeURIComponent(lib)}` : ''}`;
  try {
    let opts;
    if (file) {
      opts = { method: 'POST', body: file, headers: { 'content-type': 'application/pdf' } };
    } else {
      const r = await api('/api/pick-file', { method: 'POST' });
      if (r.cancelled) return;
      if (r.path) opts = { method: 'POST', json: { path: r.path, title: stripTags(it.title) } };
      else {
        // 系统对话框用不了（比如 Linux 没装 zenity）：用浏览器选文件
        file = await new Promise((resolve) => {
          const input = h('input', { type: 'file', accept: 'application/pdf,.pdf' });
          input.addEventListener('change', () => resolve(input.files[0] || null));
          input.click();
        });
        if (!file) return;
        opts = { method: 'POST', body: file, headers: { 'content-type': 'application/pdf' } };
      }
    }
    if (btn) { btn.disabled = true; btn.textContent = __('正在加入 Zotero…'); }
    const name = file ? `&name=${encodeURIComponent(file.name)}` : '';
    const res = await api(`/api/zotero/attach?${q}${name}`, opts);
    toast(__('已把 PDF 加到 Zotero，正在打开'));
    await app.docs.open({ kind: 'zotero', key: res.attachmentKey, lib: res.lib || lib });
    if (app.sidebar.isOpen && app.sidebar.current === 'library') app.sidebar.refresh();
  } catch (e) {
    toast(e.message, { error: true, timeout: 8000 });
    if (btn) { btn.disabled = false; btn.textContent = '＋ PDF'; }
  }
}

export { recentItem };
