/* global Zotero, Services */
// Focus Reader Bridge —— Zotero 7–10 引导式插件（支持我的文库和群组文库；可以给缺少 PDF 的文献添加 PDF；
// 1.0.5：改 PDF 名字、把本地 PDF 加进 Zotero、管理分类、在分类之间移动文献、自动找 PDF）
// 1. 条目右键菜单“在 Focus Reader 中阅读”
// 2. 在 Zotero 内置 HTTP 服务（127.0.0.1:23119）上注册 /focus-reader/* 接口，
//    供 Focus Reader 的本地服务读取 PDF 路径、读写原生标注、创建笔记。

var bridge = null;

const MENU_ID = 'focus-reader-open';
const SEP_ID = 'focus-reader-sep';
const URL_PREF = 'extensions.focusreader.url';

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function param(req, name) {
  if (req.searchParams) return req.searchParams.get(name);
  return req.query?.[name] ?? null;
}

// 文库标识和 Focus Reader 约定一致：'user' = 我的文库，'g<群组 ID>' = 群组文库
function libraryIDOf(lib) {
  if (!lib || lib === 'user') return lib ? Zotero.Libraries.userLibraryID : null;
  const m = /^g(\d+)$/.exec(lib);
  return m ? Zotero.Groups.getLibraryIDFromGroupID(Number(m[1])) : null;
}

function libTag(libraryID) {
  const lib = Zotero.Libraries.get(libraryID);
  return lib?.libraryType === 'group' ? `g${Zotero.Groups.getGroupIDFromLibraryID(libraryID)}` : 'user';
}

// 群组里只有查看权限时不能写标注
const editable = (libraryID) => Boolean(Zotero.Libraries.get(libraryID)?.editable);

async function getItem(key, lib) {
  if (!key) throw httpError(400, '缺少 key');
  const id = libraryIDOf(lib);
  if (id) {
    const item = Zotero.Items.getByLibraryAndKey(id, key);
    if (item) return item;
  }
  // 没指定文库（或旧链接）：先找我的文库，再找各个群组
  const libs = Zotero.Libraries.getAll().sort((a, b) => (a.libraryID === Zotero.Libraries.userLibraryID ? -1 : b.libraryID === Zotero.Libraries.userLibraryID ? 1 : 0));
  for (const l of libs) {
    const item = Zotero.Items.getByLibraryAndKey(l.libraryID, key);
    if (item) return item;
  }
  throw httpError(404, `找不到条目 ${key}`);
}

async function pdfAttachment(item) {
  if (item.isAttachment()) {
    if (item.isPDFAttachment()) return item;
    throw httpError(400, '该附件不是 PDF');
  }
  if (item.isRegularItem()) {
    const best = await item.getBestAttachment();
    if (best && best.isPDFAttachment()) return best;
    for (const id of item.getAttachments()) {
      const att = Zotero.Items.get(id);
      if (att?.isPDFAttachment()) return att;
    }
  }
  throw httpError(404, '该条目没有 PDF 附件');
}

function creatorSummary(item) {
  const creators = item.getCreators?.() || [];
  if (!creators.length) return '';
  const name = (c) => c.lastName || c.name || '';
  if (creators.length === 1) return name(creators[0]);
  if (creators.length === 2) return `${name(creators[0])} and ${name(creators[1])}`;
  return `${name(creators[0])} et al.`;
}

function annotationJSON(a) {
  let position = null;
  try { position = JSON.parse(a.annotationPosition); } catch {}
  return {
    key: a.key,
    type: a.annotationType,
    text: a.annotationText || '',
    comment: a.annotationComment || '',
    color: a.annotationColor,
    pageLabel: a.annotationPageLabel,
    sortIndex: a.annotationSortIndex,
    position,
    isExternal: !!a.annotationIsExternal,
    authorName: a.annotationAuthorName || '',
    dateAdded: a.dateAdded,
    dateModified: a.dateModified,
  };
}

class Bridge {
  constructor(version) {
    this.version = version;
    this.paths = [];
  }

  readerURL() {
    return Zotero.Prefs.get(URL_PREF, true) || 'http://127.0.0.1:8765/';
  }

  endpoint(path, methods, handler) {
    const Endpoint = function () {};
    Endpoint.prototype = {
      supportedMethods: methods,
      supportedDataTypes: ['application/json'],
      permitBypass: true,
      // 单参数 init：Zotero 传入 { method, pathname, searchParams, headers, data }
      init: async function (req) {
        try {
          const out = await handler(req);
          return [200, 'application/json', JSON.stringify(out)];
        } catch (e) {
          if (!e.status) Zotero.logError(e);
          return [e.status || 500, 'application/json', JSON.stringify({ error: e.message || String(e) })];
        }
      },
    };
    Zotero.Server.Endpoints[path] = Endpoint;
    this.paths.push(path);
  }

  register() {
    this.endpoint('/focus-reader/ping', ['GET'], async () => ({ ok: true, version: this.version, zotero: Zotero.version }));

    this.endpoint('/focus-reader/attachment', ['GET'], async (req) => {
      const att = await pdfAttachment(await getItem(param(req, 'key'), param(req, 'lib')));
      const path = await att.getFilePathAsync();
      if (!path) throw httpError(404, 'PDF 文件不在本机（可能尚未从云端下载）');
      const top = att.parentItem || att;
      return {
        attachmentKey: att.key,
        parentKey: att.parentItem?.key ?? null,
        libraryID: att.libraryID,
        lib: libTag(att.libraryID),
        editable: editable(att.libraryID),
        path,
        title: top.getDisplayTitle(),
        creators: creatorSummary(top),
        year: String(top.getField?.('date', true, true) || '').slice(0, 4),
        // Zotero 里的时间是 UTC 的“YYYY-MM-DD HH:MM:SS”
        dateAdded: top.dateAdded || '',
        dateModified: top.dateModified || '',
      };
    });

    this.endpoint('/focus-reader/annotations', ['GET', 'POST'], async (req) => {
      if (req.method === 'GET') {
        const att = await pdfAttachment(await getItem(param(req, 'key'), param(req, 'lib')));
        return { annotations: att.getAnnotations().map(annotationJSON), lib: libTag(att.libraryID), editable: editable(att.libraryID) };
      }
      const { key, lib, upsert = [], remove = [] } = req.data || {};
      const att = await pdfAttachment(await getItem(key, lib));
      if (!editable(att.libraryID)) throw httpError(403, '你在这个群组文库里没有编辑权限，标注无法写回 Zotero');
      for (const json of upsert) {
        const existing = Zotero.Items.getByLibraryAndKey(att.libraryID, json.key);
        if (existing && (!existing.isAnnotation() || existing.parentID !== att.id || existing.annotationIsExternal)) continue;
        await Zotero.Annotations.saveFromJSON(att, {
          key: json.key,
          type: json.type,
          text: json.type === 'note' ? undefined : json.text || '',
          comment: json.comment || '',
          color: json.color || '#ffd400',
          pageLabel: json.pageLabel || '',
          sortIndex: json.sortIndex,
          position: json.position,
          tags: [],
        });
      }
      let removed = 0;
      for (const k of remove) {
        const a = Zotero.Items.getByLibraryAndKey(att.libraryID, k);
        if (a && a.isAnnotation() && a.parentID === att.id && !a.annotationIsExternal) {
          await a.eraseTx();
          removed++;
        }
      }
      return { ok: true, saved: upsert.length, removed };
    });

    this.endpoint('/focus-reader/selected', ['GET'], async () => {
      const items = Zotero.getActiveZoteroPane()?.getSelectedItems() || [];
      for (const it of items) {
        try {
          const att = await pdfAttachment(it);
          return { key: att.key, lib: libTag(att.libraryID) };
        } catch {}
      }
      return { key: null };
    });

    this.endpoint('/focus-reader/note', ['POST'], async (req) => {
      const { key, lib, html } = req.data || {};
      const item = await getItem(key, lib);
      if (!editable(item.libraryID)) throw httpError(403, '你在这个群组文库里没有编辑权限，无法添加笔记');
      const parent = item.isAttachment() && item.parentItem ? item.parentItem : item;
      const note = new Zotero.Item('note');
      note.libraryID = parent.libraryID;
      if (parent.isRegularItem()) note.parentID = parent.id;
      note.setNote(html || '');
      await note.saveTx();
      return { ok: true, key: note.key };
    });

    // 给缺少 PDF 的文献加上 PDF：把阅读器那边准备好的本地文件导入为这条文献的附件（复制进 Zotero 的存储）
    this.endpoint('/focus-reader/attach', ['POST'], async (req) => {
      const { key, lib, path, title } = req.data || {};
      if (!path) throw httpError(400, '缺少文件路径');
      const item = await getItem(key, lib);
      const parent = item.isAttachment() && item.parentItem ? item.parentItem : item;
      if (!parent.isRegularItem()) throw httpError(400, '只能给文献条目添加 PDF');
      const library = Zotero.Libraries.get(parent.libraryID);
      if (!library?.editable || library.filesEditable === false) throw httpError(403, '你在这个群组文库里没有添加文件的权限');
      const file = Zotero.File.pathToFile(path);
      if (!file.exists()) throw httpError(404, '找不到要添加的文件');
      const att = await Zotero.Attachments.importFromFile({ file, parentItemID: parent.id, title: title || undefined, contentType: 'application/pdf' });
      return { ok: true, attachmentKey: att.key, parentKey: parent.key, lib: libTag(att.libraryID) };
    });
    this.registerMore();
  }

  // ---------- 1.0.5：改名、把本地 PDF 加进 Zotero、分类管理、移动、自动找 PDF ----------
  registerMore() {
    const collectionOf = (libraryID, key) => {
      const c = key ? Zotero.Collections.getByLibraryAndKey(libraryID, key) : null;
      if (key && !c) throw httpError(404, `找不到分类 ${key}`);
      return c;
    };
    const libOrUser = (lib) => libraryIDOf(lib || 'user') || Zotero.Libraries.userLibraryID;
    const needEdit = (libraryID) => { if (!editable(libraryID)) throw httpError(403, '你在这个群组文库里没有编辑权限'); };

    // 改 PDF 文件名（磁盘上的文件也会改）、附件标题，可选同时改文献条目的标题
    this.endpoint('/focus-reader/rename', ['POST'], async (req) => {
      const { key, lib, fileName, title, parentTitle } = req.data || {};
      const att = await pdfAttachment(await getItem(key, lib));
      needEdit(att.libraryID);
      if (fileName) {
        let name = String(fileName).replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim();
        if (!/\.pdf$/i.test(name)) name += '.pdf';
        const r = await att.renameAttachmentFile(name);
        if (r === -1) throw httpError(409, '同一个文件夹里已经有这个名字的文件');
        if (r !== true) throw httpError(500, '改文件名失败（文件可能不在本机）');
      }
      if (title) { att.setField('title', String(title)); await att.saveTx(); }
      const parent = att.parentItem;
      if (parentTitle && parent) { parent.setField('title', String(parentTitle)); await parent.saveTx(); }
      return { ok: true, path: await att.getFilePathAsync(), attachmentKey: att.key, parentKey: parent?.key || null, title: parent?.getField('title') || att.getField('title') };
    });

    // 把本地 PDF 加进 Zotero：有文献信息（CSL-JSON）时先建条目再挂附件；没有时让 Zotero 自己识别
    this.endpoint('/focus-reader/import', ['POST'], async (req) => {
      const { path, lib, collection, csl, title, link } = req.data || {};
      const libraryID = libOrUser(lib);
      needEdit(libraryID);
      const file = Zotero.File.pathToFile(path);
      if (!file.exists()) throw httpError(404, '找不到这个 PDF 文件');
      const coll = collectionOf(libraryID, collection);
      if (link && libraryID !== Zotero.Libraries.userLibraryID) throw httpError(400, '群组文库不能“链接文件”，请选“复制进 Zotero 的存储”');
      let parent = null;
      if (csl && typeof csl === 'object') {
        parent = new Zotero.Item();
        parent.libraryID = libraryID;
        const fromCSL = Zotero.Utilities.Item?.itemFromCSLJSON || Zotero.Utilities.itemFromCSLJSON;
        fromCSL.call(Zotero.Utilities.Item || Zotero.Utilities, parent, csl);
        if (coll) parent.setCollections([coll.id]);
        await parent.saveTx();
      }
      const opts = { file, contentType: 'application/pdf', title: title || undefined };
      if (parent) opts.parentItemID = parent.id;
      else { opts.libraryID = libraryID; if (coll) opts.collections = [coll.id]; }
      const att = link ? await Zotero.Attachments.linkFromFile(opts) : await Zotero.Attachments.importFromFile(opts);
      if (!parent && Zotero.RecognizeDocument?.recognizeItems) Zotero.RecognizeDocument.recognizeItems([att]).catch(() => {});
      return { ok: true, attachmentKey: att.key, parentKey: parent?.key || null, lib: libTag(att.libraryID), recognizing: !parent };
    });

    // 分类：新建、改名、换上级、删除（删除只删分类，文献还在）
    this.endpoint('/focus-reader/collections', ['POST'], async (req) => {
      const { action, lib, key, name, parent } = req.data || {};
      const libraryID = libOrUser(lib);
      needEdit(libraryID);
      if (action === 'create') {
        const c = new Zotero.Collection();
        c.libraryID = libraryID;
        c.name = String(name || '新分类');
        if (parent) c.parentKey = collectionOf(libraryID, parent).key;
        await c.saveTx();
        return { ok: true, key: c.key };
      }
      const c = collectionOf(libraryID, key);
      if (!c) throw httpError(400, '缺少分类');
      if (action === 'rename') { c.name = String(name || c.name); await c.saveTx(); return { ok: true, key: c.key }; }
      if (action === 'move') {
        if (parent) {
          const p = collectionOf(libraryID, parent);
          if (p.key === c.key || c.hasDescendent?.('collection', p.id)) throw httpError(400, '不能移到自己的子分类里');
          c.parentKey = p.key;
        } else c.parentKey = false;
        await c.saveTx();
        return { ok: true, key: c.key };
      }
      if (action === 'delete') {
        if ('deleted' in c) { c.deleted = true; await c.saveTx(); } else await c.eraseTx();
        return { ok: true };
      }
      throw httpError(400, '不认识的操作');
    });

    // 在分类之间移动 / 复制文献（附件会跟着它的条目走）
    this.endpoint('/focus-reader/move', ['POST'], async (req) => {
      const { lib, keys, from, to, copy } = req.data || {};
      const libraryID = libOrUser(lib);
      needEdit(libraryID);
      const target = to ? collectionOf(libraryID, to) : null;
      const source = from ? collectionOf(libraryID, from) : null;
      let n = 0;
      for (const k of Array.isArray(keys) ? keys.slice(0, 500) : []) {
        let item = Zotero.Items.getByLibraryAndKey(libraryID, k);
        if (!item) continue;
        if (item.isAttachment() && item.parentItem) item = item.parentItem;
        if (target) item.addToCollection(target.id);
        if (source && !copy && source.id !== target?.id) item.removeFromCollection(source.id);
        await item.saveTx();
        n++;
      }
      return { ok: true, moved: n };
    });

    // 让 Zotero 用它自己的方法找可用的 PDF（DOI 落地页、开放获取版本），找到就加成附件
    this.endpoint('/focus-reader/find-pdf', ['POST'], async (req) => {
      const { key, lib } = req.data || {};
      let item = await getItem(key, lib);
      if (item.isAttachment() && item.parentItem) item = item.parentItem;
      if (!item.isRegularItem()) throw httpError(400, '只能给文献条目找 PDF');
      needEdit(item.libraryID);
      const find = Zotero.Attachments.addAvailableFile || Zotero.Attachments.addAvailablePDF;
      const att = await find.call(Zotero.Attachments, item);
      return att ? { ok: true, attachmentKey: att.key, lib: libTag(att.libraryID) } : { ok: false };
    });

    // 从联网搜到的文献信息（CSL-JSON）新建条目，可以顺便让 Zotero 找 PDF
    this.endpoint('/focus-reader/add-item', ['POST'], async (req) => {
      const { csl, lib, collection, findPdf } = req.data || {};
      if (!csl || typeof csl !== 'object') throw httpError(400, '缺少文献信息');
      const libraryID = libOrUser(lib);
      needEdit(libraryID);
      const coll = collectionOf(libraryID, collection);
      // 已经有同一个 DOI 的条目：不重复建
      if (csl.DOI) {
        const s = new Zotero.Search();
        s.libraryID = libraryID;
        s.addCondition('DOI', 'is', String(csl.DOI));
        const ids = await s.search();
        const old = ids.length ? Zotero.Items.get(ids[0]) : null;
        if (old && !old.deleted) {
          if (coll && !old.inCollection?.(coll.id)) { old.addToCollection(coll.id); await old.saveTx(); }
          const att = old.getAttachments().map((id) => Zotero.Items.get(id)).find((a) => a?.isPDFAttachment?.());
          return { ok: true, existed: true, parentKey: old.key, attachmentKey: att?.key || null, lib: libTag(libraryID) };
        }
      }
      const item = new Zotero.Item();
      item.libraryID = libraryID;
      const fromCSL = Zotero.Utilities.Item?.itemFromCSLJSON || Zotero.Utilities.itemFromCSLJSON;
      fromCSL.call(Zotero.Utilities.Item || Zotero.Utilities, item, csl);
      if (coll) item.setCollections([coll.id]);
      await item.saveTx();
      let att = null;
      if (findPdf) {
        const find = Zotero.Attachments.addAvailableFile || Zotero.Attachments.addAvailablePDF;
        att = await find.call(Zotero.Attachments, item).catch(() => null);
      }
      return { ok: true, parentKey: item.key, attachmentKey: att?.key || null, lib: libTag(libraryID) };
    });
  }

  unregister() {
    for (const p of this.paths) delete Zotero.Server.Endpoints[p];
    this.paths = [];
  }

  addMenu(win) {
    const doc = win.document;
    const menu = doc.getElementById('zotero-itemmenu');
    if (!menu || doc.getElementById(MENU_ID)) return;
    const sep = doc.createXULElement('menuseparator');
    sep.id = SEP_ID;
    const item = doc.createXULElement('menuitem');
    item.id = MENU_ID;
    item.setAttribute('label', '在 Focus Reader 中阅读');
    item.addEventListener('command', () => this.openSelected(win));
    menu.append(sep, item);
  }

  removeMenu(win) {
    win.document.getElementById(MENU_ID)?.remove();
    win.document.getElementById(SEP_ID)?.remove();
  }

  async openSelected(win) {
    for (const it of win.ZoteroPane.getSelectedItems()) {
      try {
        const att = await pdfAttachment(it);
        const lib = libTag(att.libraryID);
        Zotero.launchURL(`${this.readerURL()}#zotero=${att.key}${lib === 'user' ? '' : `&lib=${lib}`}`);
        return;
      } catch {}
    }
    Services.prompt.alert(win, 'Focus Reader', '所选条目没有 PDF 附件。');
  }
}

function install() {}
function uninstall() {}

async function startup({ version }) {
  await Zotero.initializationPromise;
  bridge = new Bridge(version);
  bridge.register();
  for (const win of Zotero.getMainWindows()) bridge.addMenu(win);
}

function onMainWindowLoad({ window }) {
  bridge?.addMenu(window);
}

function onMainWindowUnload({ window }) {
  bridge?.removeMenu(window);
}

function shutdown() {
  if (!bridge) return;
  bridge.unregister();
  for (const win of Zotero.getMainWindows()) bridge.removeMenu(win);
  bridge = null;
}
