// 分类与整理：一棵可以自由安排的树，数据在服务器的 data/library.json。
//   categories：分类本身（名称、颜色）
//   docs：      放进树里的文献的打开方式（标题、路径、Zotero 条目）
//   nodes：     树的节点 { id, kind: 'cat' | 'doc' | 'note', ref, parent, order }
// 分类、文献、笔记都是节点，可以互相嵌套、不限层数（比如 分类 › 文献 › 这篇的笔记）。
// 同一篇文献 / 同一条笔记可以出现在多个位置（每个位置一个节点）；每个分类只有一个节点。
// “属于某个分类”= 在这个分类节点下面的任意一层。
import { api, toast } from './util.js';
import { bus } from './bus.js';
import { app } from './app.js';

import { t as __ } from '/js/i18n.js';
export const CATEGORY_COLORS = ['#f08c2e', '#2ea8e5', '#5fb236', '#a28ae5', '#ff6666', '#e56eee', '#d4a017', '#8e8e93'];
const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export const library = {
  data: { categories: [], docs: {}, nodes: [], version: 2 },
  ready: null,

  load() {
    this.ready = (async () => {
      const d = await api('/api/library');
      this.data = { categories: d.categories || [], docs: d.docs || {}, nodes: d.nodes || [], version: d.version || 1 };
      if (this.data.version < 2) await this._migrate();
      bus.emit('library');
      return this.data;
    })().catch(() => this.data);
    return this.ready;
  },

  async save() {
    try {
      const d = await api('/api/library', { method: 'PUT', json: this.data });
      this.data = { categories: d.categories || [], docs: d.docs || {}, nodes: d.nodes || [], version: d.version || 2 };
    } catch (e) { toast(__`保存分类失败：${e.message}`, { error: true }); }
    bus.emit('library');
  },

  // 旧版（分类带 parent，文献和笔记各自记着分类）→ 树
  async _migrate() {
    const nodes = [];
    const catNode = new Map();
    const order = new Map();
    const next = (p) => { const v = order.get(p) || 0; order.set(p, v + 1); return v; };
    const cats = this.data.categories;
    const walk = (parentCat, parentNode) => {
      for (const c of cats.filter((x) => (x.parent || null) === parentCat)) {
        const n = { id: uid('x'), kind: 'cat', ref: c.id, parent: parentNode, order: next(parentNode) };
        nodes.push(n);
        catNode.set(c.id, n.id);
        walk(c.id, n.id);
      }
    };
    walk(null, null);
    for (const c of cats) if (!catNode.has(c.id)) { const n = { id: uid('x'), kind: 'cat', ref: c.id, parent: null, order: next(null) }; nodes.push(n); catNode.set(c.id, n.id); }
    for (const [docId, d] of Object.entries(this.data.docs)) {
      for (const cid of d.categories || []) if (catNode.has(cid)) nodes.push({ id: uid('x'), kind: 'doc', ref: docId, parent: catNode.get(cid), order: next(catNode.get(cid)) });
    }
    let notes = [];
    try { notes = await api('/api/notes'); } catch {}
    for (const n of notes) {
      for (const cid of n.categories || []) if (catNode.has(cid)) nodes.push({ id: uid('x'), kind: 'note', ref: n.id, parent: catNode.get(cid), order: next(catNode.get(cid)) });
    }
    for (const c of cats) delete c.parent;
    this.data.nodes = nodes;
    this.data.version = 2;
    await this.save();
  },

  // ---------- 节点 ----------
  get nodes() { return this.data.nodes; },
  node(id) { return this.data.nodes.find((n) => n.id === id); },
  childNodes(parentId = null) { return this.data.nodes.filter((n) => (n.parent || null) === (parentId || null)).sort((a, b) => a.order - b.order); },
  nodesOf(kind, ref) { return this.data.nodes.filter((n) => n.kind === kind && n.ref === ref); },
  catNode(catId) { return this.data.nodes.find((n) => n.kind === 'cat' && n.ref === catId); },
  // a 是否在 b 下面（任意层）
  isInside(aId, bId) {
    for (let n = this.node(aId), guard = 0; n && guard < 500; n = this.node(n.parent), guard++) if (n.parent === bId) return true;
    return false;
  },
  // 整棵树按显示顺序展开：[{ n, depth }]
  flat() {
    const out = [];
    const seen = new Set();
    const walk = (p, depth) => { for (const n of this.childNodes(p)) { if (seen.has(n.id)) continue; seen.add(n.id); out.push({ n, depth }); walk(n.id, depth + 1); } };
    walk(null, 0);
    return out;
  },

  _order(parentId, { before, after, skip } = {}) {
    const sibs = this.childNodes(parentId).filter((s) => s.id !== skip);
    let prev = sibs[sibs.length - 1], nextN = null;
    const i = sibs.findIndex((s) => s.id === (before || after));
    if (before && i >= 0) { prev = sibs[i - 1]; nextN = sibs[i]; }
    else if (after && i >= 0) { prev = sibs[i]; nextN = sibs[i + 1]; }
    if (!prev && !nextN) return 0;
    if (!prev) return nextN.order - 1;
    if (!nextN) return prev.order + 1;
    const mid = (prev.order + nextN.order) / 2;
    if (mid !== prev.order && mid !== nextN.order) return mid;
    sibs.forEach((s, k) => { s.order = k * 2; });
    return this._order(parentId, { before, after, skip });
  },

  // 放一个新位置（同一篇文献 / 笔记可以放多处）
  async place(kind, ref, parentId = null, pos = {}, meta) {
    if (kind === 'cat' && this.catNode(ref)) return this.moveNode(this.catNode(ref).id, parentId, pos);
    if (kind === 'doc' && meta) this.rememberDoc(ref, meta);
    // 同一个上级下面已经有了就不重复放
    const dup = this.childNodes(parentId).find((n) => n.kind === kind && n.ref === ref);
    if (dup) return dup;
    const n = { id: uid('x'), kind, ref, parent: parentId || null, order: this._order(parentId, pos) };
    this.data.nodes.push(n);
    await this.save();
    return n;
  },

  // 移动：放到 parentId 下面（before / after 指定插在谁前后）；不能放进自己的下级
  async moveNode(id, parentId = null, pos = {}) {
    const n = this.node(id);
    if (!n) return false;
    if (parentId && (parentId === id || this.isInside(parentId, id))) { toast(__('不能放进它自己的下级里')); return false; }
    n.parent = parentId || null;
    n.order = this._order(parentId, { ...pos, skip: id });
    await this.save();
    return true;
  },

  // 删除一个位置：它下面的东西上移一级，不会跟着消失
  _detach(id) {
    const n = this.node(id);
    if (!n) return;
    const kids = this.childNodes(id);
    kids.forEach((k, i) => { k.parent = n.parent || null; k.order = n.order + (i + 1) / (kids.length + 1); });
    this.data.nodes = this.data.nodes.filter((x) => x.id !== id);
  },
  async removeNode(id) {
    const n = this.node(id);
    if (!n) return;
    if (n.kind === 'cat') return this.removeCategory(n.ref);
    this._detach(id);
    await this.save();
  },
  async removeAllOf(kind, ref) {
    for (const n of this.nodesOf(kind, ref)) this._detach(n.id);
    await this.save();
  },

  rememberDoc(docId, meta = {}) {
    const old = this.data.docs[docId] || {};
    this.data.docs[docId] = {
      title: meta.title || old.title || '', path: meta.path || old.path || null,
      zoteroKey: meta.zotero?.key || meta.zoteroKey || old.zoteroKey || null, zoteroLib: meta.zotero?.lib || meta.zoteroLib || old.zoteroLib || null,
    };
  },

  // ---------- 分类 ----------
  get categories() { return this.data.categories; },
  category(id) { return this.data.categories.find((c) => c.id === id); },
  // 一个节点上面有哪些分类（从近到远）
  _catsAbove(nodeId) {
    const out = [];
    for (let n = this.node(this.node(nodeId)?.parent), guard = 0; n && guard < 500; n = this.node(n.parent), guard++) if (n.kind === 'cat') out.push(n.ref);
    return out;
  },
  // 带层级的完整名称：“第一章 › 理论”
  path(catId) {
    const n = this.catNode(catId);
    if (!n) return this.category(catId)?.name || '';
    return [...this._catsAbove(n.id).reverse(), catId].map((id) => this.category(id)?.name).filter(Boolean).join(' › ');
  },
  // 分类按树的顺序：[{ c, depth }]（depth 只数上面的分类层数）
  tree() {
    const out = [];
    for (const { n } of this.flat()) {
      if (n.kind !== 'cat') continue;
      const c = this.category(n.ref);
      if (c) out.push({ c, depth: this._catsAbove(n.id).length });
    }
    for (const c of this.data.categories) if (!out.some((x) => x.c === c)) out.push({ c, depth: 0 });
    return out;
  },
  // 属于某个分类（在它下面任意一层）
  inCategory(kind, ref, catId) {
    const cn = this.catNode(catId);
    return !!cn && this.nodesOf(kind, ref).some((n) => this.isInside(n.id, cn.id));
  },
  _categoriesOf(kind, ref) {
    const out = new Set();
    for (const n of this.nodesOf(kind, ref)) for (const c of this._catsAbove(n.id)) out.add(c);
    return [...out];
  },
  docCategories(docId) { return this._categoriesOf('doc', docId); },
  noteCategories(noteId) { return this._categoriesOf('note', noteId); },

  async addCategory(name, color, parentCatId = null, { parentNode } = {}) {
    const n = String(name || '').trim();
    if (!n) return null;
    const parent = parentNode ?? (parentCatId ? this.catNode(parentCatId)?.id : null) ?? null;
    const exist = this.data.categories.find((c) => c.name === n && (this.catNode(c.id)?.parent || null) === parent);
    if (exist) return exist;
    const up = parentCatId ? this.category(parentCatId) : null;
    const c = { id: uid('c'), name: n, color: color || up?.color || CATEGORY_COLORS[this.childNodes(null).filter((x) => x.kind === 'cat').length % CATEGORY_COLORS.length] };
    this.data.categories.push(c);
    this.data.nodes.push({ id: uid('x'), kind: 'cat', ref: c.id, parent, order: this._order(parent) });
    await this.save();
    return c;
  },

  async renameCategory(id, name) {
    const c = this.category(id);
    if (!c || !name.trim()) return;
    c.name = name.trim();
    await this.save();
  },

  async recolorCategory(id) {
    const c = this.category(id);
    if (!c) return;
    c.color = CATEGORY_COLORS[(CATEGORY_COLORS.indexOf(c.color) + 1) % CATEGORY_COLORS.length];
    await this.save();
  },

  async moveCategory(id, parentCatId) {
    const n = this.catNode(id);
    if (!n) return false;
    return this.moveNode(n.id, parentCatId ? this.catNode(parentCatId)?.id : null);
  },

  // 删除分类：它下面的东西上移一级，文献和笔记本身不受影响
  async removeCategory(id) {
    const n = this.catNode(id);
    if (n) this._detach(n.id);
    this.data.categories = this.data.categories.filter((c) => c.id !== id);
    await this.save();
  },

  // “当前文献”里点分类：不在这个分类里就放进去；已经在（任意一层）就全部移出
  // 直接放在哪些分类下面（不算上级分类）
  directDocCategories(docId) {
    return [...new Set(this.nodesOf('doc', docId).map((n) => this.node(n.parent)).filter((p) => p?.kind === 'cat').map((p) => p.ref))];
  },
  // 一次改好一批文献的分类：add 里的放进去（已经在里面的不重复），remove 里的移出；只存一次
  async setDocsCategories(docs, add = [], remove = []) {
    for (const doc of docs) {
      if (!doc?.id) continue;
      this.rememberDoc(doc.id, doc);
      for (const cid of remove) {
        const cn = this.catNode(cid);
        if (cn) this.nodesOf('doc', doc.id).filter((n) => n.parent === cn.id).forEach((n) => this._detach(n.id));
      }
      for (const cid of add) {
        const cn = this.catNode(cid);
        if (!cn || this.childNodes(cn.id).some((n) => n.kind === 'doc' && n.ref === doc.id)) continue;
        this.data.nodes.push({ id: uid('x'), kind: 'doc', ref: doc.id, parent: cn.id, order: this._order(cn.id) });
      }
    }
    await this.save();
  },
  // “方法/网络分析”这样的路径：没有的就一层层建出来，返回最后一层的分类
  async ensureCategoryPath(pathText) {
    let parent = null, cat = null;
    for (const seg of String(pathText || '').split('/').map((x) => x.trim()).filter(Boolean)) {
      const pn = parent ? this.catNode(parent)?.id : null;
      cat = this.data.categories.find((c) => c.name === seg && (this.catNode(c.id)?.parent || null) === (pn || null)) || await this.addCategory(seg, null, parent);
      parent = cat?.id;
    }
    return cat;
  },

  async toggleDoc(doc, catId) {
    if (!doc) return;
    const cn = this.catNode(catId);
    if (!cn) return;
    const inside = this.nodesOf('doc', doc.id).filter((n) => this.isInside(n.id, cn.id));
    if (inside.length) { inside.forEach((n) => this._detach(n.id)); await this.save(); return; }
    this.rememberDoc(doc.id, doc);
    await this.place('doc', doc.id, cn.id);
  },

  async toggleNote(noteId, catId) {
    const cn = this.catNode(catId);
    if (!cn) return;
    const inside = this.nodesOf('note', noteId).filter((n) => this.isInside(n.id, cn.id));
    if (inside.length) { inside.forEach((n) => this._detach(n.id)); await this.save(); return; }
    await this.place('note', noteId, cn.id);
  },
};

// 按文献 id 打开（分类、笔记里的引用、全部标注都用它）
export async function openDocById(id, { page, annot, path, zoteroKey, zoteroLib } = {}) {
  if (!id) return false;
  if (app.doc?.id !== id) {
    const meta = library.data.docs[id] || {};
    let source = null;
    const m = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(id);
    if (m) source = { kind: 'zotero', key: m[2], lib: m[1] || '' };
    else if (id.startsWith('path:')) source = { kind: 'path', path: id.slice(5) };
    else if (path || meta.path) source = { kind: 'path', path: path || meta.path };
    else if (zoteroKey || meta.zoteroKey) source = { kind: 'zotero', key: zoteroKey || meta.zoteroKey, lib: zoteroLib || meta.zoteroLib || '' };
    if (!source) { toast(__('这篇文献是拖入打开的，没有记录位置，请重新打开它')); return false; }
    await app.docs.open(source);
    if (app.doc?.id !== id) return false;
  }
  if (annot) {
    const a = app.annots.get(annot);
    if (a) { app.annots.scrollTo(a); return true; }
  }
  if (Number.isFinite(page)) app.viewer.scrollToPage(page);
  return true;
}
