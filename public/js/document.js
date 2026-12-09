// 文档生命周期：打开（本地路径 / Zotero / 拖入文件）、自动保存阅读状态、写入 PDF、同步 Zotero。
import { $, api, apiToken, toast, debounce, downloadBlob, stripTags } from './util.js';
import { S } from './settings.js';
import { bus } from './bus.js';
import { app } from './app.js';
import { readEmbedded, writeAnnotations } from './pdfio.js';
import { primeLanguage, resetLanguageContext } from './speech.js';

import { t as __ } from '/js/i18n.js';
const basename = (p) => p.split(/[\\/]/).pop().replace(/\.pdf$/i, '');
const STRIP = ['locked'];

function toZotero(a) {
  return {
    key: a.id,
    type: a.type,
    text: a.type === 'note' ? '' : a.text || '',
    comment: a.comment || '',
    color: a.color,
    pageLabel: a.pageLabel || String(a.page + 1),
    sortIndex: a.sortIndex || `${String(a.page).padStart(5, '0')}|000000|00000`,
    position: { pageIndex: a.page, rects: a.rects },
  };
}

function fromZotero(z, writable) {
  // 文本框（text）和区域（image）也显示出来；它们在这里只读，避免改坏 Zotero 里的格式。手绘（ink）没有矩形，跳过
  if (!['highlight', 'underline', 'note', 'text', 'image'].includes(z.type) || !z.position?.rects?.length) return null;
  const readonlyType = z.type === 'text' || z.type === 'image';
  return {
    id: z.key, type: z.type, page: z.position.pageIndex, rects: z.position.rects,
    text: z.text || '', comment: z.comment || '', color: z.color || '#ffd400',
    pageLabel: z.pageLabel, sortIndex: z.sortIndex,
    created: z.dateAdded || z.dateModified, modified: z.dateModified,
    origin: 'zotero', synced: true, locked: !writable || readonlyType,
  };
}

export class Documents {
  constructor() {
    this.pending = { upsert: new Set(), remove: new Set() };
    this.saveState = debounce(() => this.#persist(), 800);
    this.pushZotero = debounce(() => this.#syncZotero(), 1200);
    const lazySave = debounce(() => this.saveState(), 1500);
    bus.on('annotations:change', (ev) => this.#onAnnotChange(ev));
    bus.on('linechange', () => lazySave());
    bus.on('chat:change', () => this.saveState());
    window.addEventListener('focus', () => this.syncPhoneAnnotations());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.syncPhoneAnnotations(); });
    app.viewer.scroller.addEventListener('scroll', () => lazySave(), { passive: true });
    window.addEventListener('pagehide', () => this.#persist({ keepalive: true }));
  }

  // ---------- 打开 ----------

  async open(source) {
    const loading = toast(__('正在打开…'), { timeout: 120000 });
    try {
      let bytes, meta;
      // 拖进来的 PDF 以前已经找到过位置：直接按那个文件打开，标注和阅读进度接着用（不然会先按“拖进来”新开一份空的）
      if (source.kind === 'file') {
        const fid = `file:${source.file.name}:${source.file.size}`;
        const known = await api('/api/fs/renames').then((l) => [...l].reverse().find((e) => e.oldId === fid && e.newId)).catch(() => null);
        const zk = known && /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(known.newId);
        if (zk) source = { kind: 'zotero', key: zk[2], lib: zk[1] || '' };
        else if (known?.newPath) {
          const b = await this.#readPath(known.newPath).catch(() => null);
          if (b && b.length === source.file.size) source = { kind: 'path', path: known.newPath, bytes: b };
        }
      }
      if (source.kind === 'zotero') {
        const lib = source.lib && source.lib !== 'user' ? source.lib : '';
        const info = await api(`/api/zotero/open?key=${encodeURIComponent(source.key)}${lib ? `&lib=${encodeURIComponent(lib)}` : ''}`);
        bytes = await this.#readPath(info.path);
        // 群组文库的条目带上文库标识（不同文库里的 key 可能重复）；“我的文库”保持原来的写法，阅读进度不丢
        const docLib = info.lib && info.lib !== 'user' ? info.lib : '';
        meta = {
          id: docLib ? `zotero:${docLib}:${info.attachmentKey}` : `zotero:${info.attachmentKey}`,
          path: info.path, title: stripTags(info.title), creators: info.creators, year: info.year,
          zotero: { key: info.attachmentKey, parentKey: info.parentKey, lib: docLib, writable: !!info.plugin && info.editable !== false, dateAdded: info.dateAdded, dateModified: info.dateModified },
          fileModified: this.lastMtime,
        };
      } else if (source.kind === 'path') {
        bytes = source.bytes || await this.#readPath(source.path);
        meta = { id: `path:${source.path}`, path: source.path, title: source.title || basename(source.path), fileModified: this.lastMtime };
      } else {
        bytes = new Uint8Array(await source.file.arrayBuffer());
        meta = { id: `file:${source.file.name}:${source.file.size}`, path: null, title: source.file.name.replace(/\.pdf$/i, ''), fileModified: source.file.lastModified || null };
      }
      if (app.doc) await this.#persist();

      const { annotations: embedded, renderBytes } = await readEmbedded(bytes);
      app.focus.reset();
      await app.viewer.open((renderBytes || bytes).slice());
      const doc = { ...meta, originalBytes: bytes, pdfDirty: false, removedIds: new Set() };
      app.doc = doc;
      // 标题只是一串编号 / 文件名（比如 Zotero 里没识别信息的 PDF：d60a9e4e-…、ASR_80_2015_x）时，也试试 PDF 自带的标题
      const codeLike = (t) => /^[0-9a-f]{8}-[0-9a-f]{4}-|^[0-9a-f-]{20,}$|^[\w-]+\.pdf$/i.test(String(t || '').trim());
      if (source.kind !== 'zotero' || codeLike(doc.title)) {
        try {
          const t = (await app.viewer.pdf.getMetadata())?.info?.Title?.trim();
          // 编码坏掉的标题（Ã¢Â€…、&#x80;）不用，保留文件名
          if (t && t.length > 3 && !/^untitled|^microsoft word/i.test(t) && !/Ã.|Â.|â€|&#x?[0-9a-f]+;|�/i.test(t)) doc.title = t;
        } catch {}
      }

      const state = await api(`/api/state?id=${encodeURIComponent(doc.id)}`).catch(() => ({}));
      (state.removedIds || []).forEach((id) => doc.removedIds.add(id));
      doc.colorLabels = state.colorLabels && typeof state.colorLabels === 'object' ? state.colorLabels : {};
      doc.lastRead = state.savedAt || null; // 上次读到的时间（这次打开之前）
      doc.tocAI = Array.isArray(state.tocAI) ? state.tocAI : null;
      let list = Array.isArray(state.annotations) ? state.annotations : [];
      const known = new Set(list.map((a) => a.id));
      for (const a of embedded) if (!known.has(a.id) && !doc.removedIds.has(a.id)) list.push(a);
      if (doc.zotero) list = await this.#mergeZotero(doc, list);
      app.annots.load(list);

      app.ai.load(state.chats, state.chatId, state.chat, state.savedAt, state.deletedChats);
      this.#setTitle();
      this.updateIndicator();
      document.getElementById('app').classList.remove('no-doc');
      // 先记进“最近阅读”再通知侧栏，列表不会先显示旧的顺序再跳
      await api('/api/recent', { method: 'POST', json: { id: doc.id, title: doc.title, path: doc.path, zoteroKey: doc.zotero?.key, zoteroLib: doc.zotero?.lib || undefined, creators: doc.creators, year: doc.year, pages: app.viewer.pages.length } }).catch(() => {});
      if (S.restorePosition && state.position) this.#restorePosition(state.position);
      history.replaceState(null, '', doc.zotero ? `#zotero=${doc.zotero.key}${doc.zotero.lib ? `&lib=${doc.zotero.lib}` : ''}` : doc.path ? `#path=${encodeURIComponent(doc.path)}` : '#');
      bus.emit('document:open', doc);
      // 标题还是一串编号：用“引用”认出来的题目（联网），认出来就记住
      if (codeLike(doc.title)) import('./cite.js').then((m) => m.metaFor(doc)).then((meta) => { const t = stripTags(meta?.csl?.title || '').trim(); if (t && app.doc === doc) this.retitle(t); }).catch(() => {});
      this.primeLanguage();
      // 第一次打开的本地 PDF（不是 Zotero 里的）：问一下要不要放进分类
      if (!doc.zotero && !state.savedAt) {
        import('./library.js').then(async ({ library }) => {
          await library.ready;
          if (app.doc !== doc || library.directDocCategories(doc.id).length) return;
          import('./noticebar.js').then((m) => m.showNotice('new-pdf', __('新的 PDF：要放进阅读器分类吗？（可以让 AI 推荐）'), [[__('放进分类…'), () => import('./categorypick.js').then((c) => c.pickCategories([{ id: doc.id, title: doc.title, path: doc.path }])), true]], { docId: doc.id }));
        }).catch(() => {});
      }
      // 拖进来的 PDF：后台找它在电脑上的位置，找到就接上（之后能改名、写回文件）
      if (source.kind === 'file') import('./localfiles.js').then((m) => m.locateDropped(doc, { file: source.file, ask: false })).catch(() => {});
      return doc;
    } catch (e) {
      console.error(e);
      toast(__`打开失败：${e.message}`, { error: true, timeout: 6000 });
      return null;
    } finally {
      loading.remove();
    }
  }

  // 改名 / 加进 Zotero 前先把阅读状态存好，然后“放下”当前文献（重新打开时不会把旧 id 的状态再写回去）
  async persistNow() { if (app.doc) await this.#persist(); }
  detach() { app.doc = null; }
  retitle(title) {
    if (!app.doc || !title) return;
    app.doc.title = title;
    this.#setTitle();
    bus.emit('doc:retitled', app.doc);
    const d = app.doc;
    api('/api/recent', { method: 'POST', json: { id: d.id, title: d.title, path: d.path, zoteroKey: d.zotero?.key, zoteroLib: d.zotero?.lib || undefined, creators: d.creators, year: d.year, pages: app.viewer.pages.length } }).catch(() => {});
  }

  // 估计文档的主要语言（取前几页文字），朗读时证据不足的句子按它来读，不会一会法语一会英语
  async primeLanguage() {
    const v = app.viewer, d = app.doc;
    resetLanguageContext();
    const parts = [];
    let size = 0;
    for (let i = 0; i < Math.min(v.pages.length, 10) && size < 8000; i++) {
      const lines = await v.pageText(i).catch(() => []);
      if (app.doc !== d) return;
      parts.push(...lines);
      size += lines.reduce((n, l) => n + l.length, 0);
    }
    if (size > 200) primeLanguage(parts.join(' '));
  }

  async #readPath(path) {
    const res = await api(`/api/file?path=${encodeURIComponent(path)}`, { raw: true });
    this.lastMtime = Number(res.headers.get('x-file-mtime')) || null; // 文件最后修改时间
    return new Uint8Array(await res.arrayBuffer());
  }

  async #mergeZotero(doc, list) {
    try {
      const z = await api(`/api/zotero/annotations?key=${doc.zotero.key}${doc.zotero.lib ? `&lib=${doc.zotero.lib}` : ''}`);
      doc.zotero.writable = z.writable;
      const zl = z.annotations.map((x) => fromZotero(x, z.writable)).filter(Boolean);
      const zIds = new Set(zl.map((a) => a.id));
      if (z.writable) {
        // 以 Zotero 为准：同步过却已不在 Zotero 里的，说明在 Zotero 中被删除
        const local = list.filter((a) => !zIds.has(a.id) && !(a.synced && a.origin !== 'pdf'));
        // 文件里嵌入的标注 Zotero 本身已能显示，不再重复推送
        const toPush = local.filter((a) => a.origin !== 'pdf');
        toPush.forEach((a) => this.pending.upsert.add(a.id));
        if (toPush.length && S.zoteroSync) setTimeout(() => this.pushZotero(), 500);
        return [...local, ...zl];
      }
      return [...list.filter((a) => a.origin !== 'zotero'), ...zl];
    } catch (e) {
      toast(__`读取 Zotero 标注失败：${e.message}`, { error: true });
      return list;
    }
  }

  #restorePosition(pos) {
    const v = app.viewer;
    if (pos.anchor && v.pages[pos.anchor.index]) v.restoreAnchor({ ...pos.anchor, clientY: v.scroller.getBoundingClientRect().top + v.scroller.clientHeight * 0.3 });
    if (pos.line && v.pages[pos.line.page] && (pos.line.unit ?? 'line') === app.focus.unit) {
      app.focus.setLine(pos.line.page, pos.line.idx, { scroll: false, animate: false, silent: true });
    }
  }

  #setTitle() {
    const d = app.doc;
    $('#docTitle').textContent = d.title;
    $('#docTitle').title = [[d.title, d.creators, d.year, d.path].filter(Boolean).join(' · '), __('右键：改名、在文件夹中显示、加入 Zotero…')].join('\n');
    document.title = `${d.title} — Focus Reader`;
  }

  // ---------- 状态 ----------

  async #persist({ keepalive = false } = {}) {
    const d = app.doc;
    if (!d) return;
    const v = app.viewer;
    const body = {
      id: d.id,
      title: d.title,
      // 供“全部文献的标注”和分类使用
      meta: { path: d.path || null, zoteroKey: d.zotero?.key || null, zoteroLib: d.zotero?.lib || null, creators: d.creators || '', year: d.year || '' },
      colorLabels: d.colorLabels || {},
      tocAI: d.tocAI || null,
      annotations: app.annots.list.map((a) => Object.fromEntries(Object.entries(a).filter(([k]) => !STRIP.includes(k)))),
      removedIds: [...d.removedIds],
      position: { anchor: v.captureAnchor(), line: app.focus.cur },
      ...app.ai.serialize(),
    };
    try {
      await fetch(`/api/state?id=${encodeURIComponent(d.id)}`, {
        method: 'PUT', keepalive, body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', 'x-reader-token': apiToken },
      });
    } catch {}
  }

  // 手机上做的高亮 / 批注：切回电脑窗口时拉过来（加进来后会照常写回 PDF、同步到 Zotero）
  async syncPhoneAnnotations() {
    const d = app.doc;
    if (!d || this.phoneSyncing) return;
    this.phoneSyncing = true;
    try {
      const st = await api(`/api/state?id=${encodeURIComponent(d.id)}`);
      if (app.doc !== d) return;
      const gone = new Set(st.phoneRemoved || []);
      let n = 0;
      for (const a of st.annotations || []) {
        if (!a?.fromPhone || d.removedIds.has(a.id) || gone.has(a.id)) continue;
        const mine = app.annots.get(a.id);
        if (!mine) { app.annots.add({ ...a }); n++; }
        else if (a.modified && a.modified > (mine.modified || '') && (a.comment !== mine.comment || a.color !== mine.color)) app.annots.update(a.id, { comment: a.comment, color: a.color });
      }
      for (const id of gone) if (app.annots.get(id)?.fromPhone) { app.annots.remove(id); n++; }
      if (n) toast(__`已同步手机上的 ${n} 条标注改动`);
    } catch {} finally { this.phoneSyncing = false; }
  }

  #onAnnotChange(ev) {
    const d = app.doc;
    if (!d || ev.kind === 'load') return;
    const id = ev.annot.id;
    if (ev.kind === 'remove') d.removedIds.add(id);
    d.pdfDirty = true;
    this.saveState();
    if (d.zotero?.writable && S.zoteroSync) {
      if (ev.kind === 'remove') { this.pending.upsert.delete(id); if (ev.annot.synced || ev.annot.origin === 'zotero') this.pending.remove.add(id); }
      else { this.pending.upsert.add(id); this.pending.remove.delete(id); }
      this.pushZotero();
    }
    this.updateIndicator();
  }

  async #syncZotero() {
    const d = app.doc;
    if (!d?.zotero?.writable) return;
    const upsert = [...this.pending.upsert].map((id) => app.annots.get(id)).filter(Boolean).map(toZotero);
    const remove = [...this.pending.remove];
    this.pending = { upsert: new Set(), remove: new Set() };
    if (!upsert.length && !remove.length) return;
    this.updateIndicator(__('同步中…'));
    try {
      await api('/api/zotero/annotations', { method: 'POST', json: { key: d.zotero.key, lib: d.zotero.lib || undefined, upsert, remove } });
      for (const z of upsert) { const a = app.annots.get(z.key); if (a) a.synced = true; }
      this.saveState();
      this.updateIndicator(__('已同步 Zotero'));
    } catch (e) {
      upsert.forEach((z) => this.pending.upsert.add(z.key));
      remove.forEach((id) => this.pending.remove.add(id));
      this.updateIndicator(__('同步失败'));
      toast(__`同步到 Zotero 失败：${e.message}`, { error: true });
    }
  }

  updateIndicator(text) {
    const el = $('#saveState');
    const d = app.doc;
    if (!d) { el.textContent = ''; return; }
    if (text) { el.textContent = text; el.classList.remove('dirty', 'clickable'); return; }
    const zoteroManaged = d.zotero?.writable && !S.zoteroEmbed;
    const dirty = !zoteroManaged && d.pdfDirty;
    // 标注其实已经自动存好了（阅读器里），这里只是说还没写进 PDF 文件本身；点一下就写入
    el.textContent = dirty ? __('● 标注还没写进 PDF 文件') : '';
    el.classList.toggle('clickable', Boolean(dirty));
    el.title = dirty ? __('标注已经自动保存在阅读器里，不会丢。点这里（或 ⌘S）把它们写进 PDF 文件本身，这样在预览、Acrobat 里也能看到。') : '';
    el.classList.toggle('dirty', !zoteroManaged && d.pdfDirty);
  }

  // ---------- 写入 PDF ----------

  async save({ saveAs = false } = {}) {
    const d = app.doc;
    if (!d) return;
    this.saveState.flush();
    if (d.zotero?.writable && !saveAs && !S.zoteroEmbed) {
      this.pushZotero.flush();
      toast(__('标注已同步到 Zotero（如需带标注的 PDF 文件，用“另存为”）'));
      return;
    }
    // Zotero 数据库里已有的标注不再嵌入文件，避免 Zotero 中重复显示
    const list = d.zotero && !saveAs ? app.annots.list.filter((a) => a.origin !== 'zotero') : app.annots.list;
    let bytes;
    try {
      bytes = await writeAnnotations(d.originalBytes, list, { author: S.authorName });
    } catch (e) {
      console.error(e);
      toast(__`这个 PDF 无法写入标注（可能已加密）：${e.message}。标注仍保存在阅读器中。`, { error: true, timeout: 7000 });
      return;
    }
    let target = saveAs ? null : d.path;
    if (!target) {
      const r = await api('/api/pick-save', { method: 'POST', json: { name: `${d.title}${saveAs ? __(' (标注)') : ''}.pdf` } });
      if (r.cancelled) return;
      if (r.unsupported) {
        downloadBlob(new Blob([bytes], { type: 'application/pdf' }), `${d.title}.pdf`);
        toast(__('已下载带标注的 PDF'));
        return;
      }
      target = r.path;
    }
    try {
      await api(`/api/file?path=${encodeURIComponent(target)}&backup=${S.backupOnSave ? 1 : 0}`, { method: 'PUT', body: bytes });
    } catch (e) {
      toast(__`保存失败：${e.message}`, { error: true });
      return;
    }
    if (!saveAs || !d.path) {
      d.originalBytes = bytes;
      d.path ??= target;
      d.pdfDirty = false;
      d.removedIds.clear();
      this.saveState();
    }
    this.updateIndicator();
    toast(__`已写入 ${target.split(/[\\/]/).pop()}`);
  }

  async zoteroNote(html) {
    const d = app.doc;
    if (!d?.zotero) throw new Error(__('当前文档不是从 Zotero 打开的'));
    await api('/api/zotero/note', { method: 'POST', json: { key: d.zotero.parentKey || d.zotero.key, lib: d.zotero.lib || undefined, html } });
  }
}
