// 笔记本与分类（都存在本机 data/ 里）：
//   data/notes/<id>.json      每条笔记：{ id, title, md, categories: [分类 id], docs: [{ id, title }], created, updated }
//   data/notes/assets/        笔记里粘贴 / 插入的图片
//   data/notes/.trash/        删除的笔记先放这里，误删可以找回
//   data/library.json         整理树：{ version: 2, categories: [{ id, name, color }], docs: { 文献 id: { title, path, zoteroKey, zoteroLib } },
//                             nodes: [{ id, kind: cat|doc|note, ref, parent, order }] }
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { serial, tmpName } from './locks.mjs';

import { t as __ } from './i18n-server.mjs';
const ID = /^[a-z0-9]{6,40}$/;
const ASSET = /^[a-f0-9]{24}\.(png|jpe?g|gif|webp|svg|webm|m4a|mp4|mp3|ogg|wav|aac)$/;
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg',
  // 语音备忘
  'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'video/mp4': 'mp4', 'video/webm': 'webm' };

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

async function writeAtomic(file, data) {
  const tmp = tmpName(file);
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

const plain = (md) => String(md || '')
  .replace(/```[\s\S]*?```/g, ' ')
  .replace(/\$\$[\s\S]*?\$\$/g, ' [公式] ')
  .replace(/!\[[^\]]*\]\([^)]*\)/g, ' [图片] ')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[#>*_`~|-]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

export function createNotes(dataDir) {
  const dir = path.join(dataDir, 'notes');
  const assets = path.join(dir, 'assets');
  const trash = path.join(dir, '.trash');
  const libFile = path.join(dataDir, 'library.json');
  const file = (id) => {
    if (!ID.test(String(id))) throw bad(__('笔记 id 不对'));
    return path.join(dir, `${id}.json`);
  };

  async function list() {
    await fs.mkdir(dir, { recursive: true });
    const out = [];
    for (const f of await fs.readdir(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const n = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8'));
        out.push({ id: n.id, title: n.title || '', categories: n.categories || [], docs: n.docs || [], created: n.created, updated: n.updated, excerpt: plain(n.md).slice(0, 160) });
      } catch {}
    }
    return out.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
  }

  async function get(id) {
    try { return JSON.parse(await fs.readFile(file(id), 'utf8')); } catch (e) {
      if (e.status) throw e;
      throw bad(__('笔记不存在'), 404);
    }
  }

  async function put(id, body) {
    await fs.mkdir(dir, { recursive: true });
    const now = new Date().toISOString();
    let old = {};
    try { old = JSON.parse(await fs.readFile(file(id), 'utf8')); } catch {}
    const note = {
      id,
      title: String(body.title ?? old.title ?? '').slice(0, 300),
      md: String(body.md ?? old.md ?? ''),
      categories: Array.isArray(body.categories) ? body.categories.map(String).slice(0, 50) : old.categories || [],
      docs: Array.isArray(body.docs) ? body.docs.filter((d) => d && d.id).map((d) => ({ id: String(d.id), title: String(d.title || '').slice(0, 300) })).slice(0, 50) : old.docs || [],
      created: old.created || body.created || now,
      updated: now,
    };
    await writeAtomic(file(id), JSON.stringify(note));
    return note;
  }

  async function remove(id) {
    await fs.mkdir(trash, { recursive: true });
    await fs.rename(file(id), path.join(trash, `${id}-${Date.now()}.json`)).catch(() => {});
    return { ok: true };
  }

  async function saveAsset(buf, type) {
    const ext = EXT[String(type || '').split(';')[0].trim()];
    if (!ext) throw bad(__('只支持 PNG、JPEG、GIF、WebP、SVG 图片和常见的录音格式'));
    await fs.mkdir(assets, { recursive: true });
    const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
    await fs.writeFile(path.join(assets, name), buf);
    return { url: `/notes-assets/${name}` };
  }

  // 静态读取图片：文件名是随机的，只接受固定格式，防止读到别的文件
  function assetPath(name) {
    return ASSET.test(name) ? path.join(assets, name) : null;
  }

  async function getLibrary() {
    let j;
    try { j = JSON.parse(await fs.readFile(libFile, 'utf8')); } catch { return { version: 2, categories: [], docs: {}, nodes: [] }; }
    if ((j.version || 1) >= 2 && Array.isArray(j.nodes)) return { version: 2, categories: j.categories || [], docs: j.docs || {}, nodes: j.nodes };
    // 旧版（分类带 parent，文献和笔记各自记着分类）→ 整理树，先备份旧文件
    await fs.copyFile(libFile, `${libFile}.v1.bak`).catch(() => {});
    return putLibrary(await legacyToTree(j));
  }

  async function legacyToTree(j) {
    const cats = Array.isArray(j.categories) ? j.categories : [];
    const nodes = [];
    const catNode = new Map();
    const order = new Map();
    const next = (p) => { const v = order.get(p) || 0; order.set(p, v + 1); return v; };
    const nid = () => `x${crypto.randomBytes(5).toString('hex')}`;
    const walk = (parentCat, parentNode, depth) => {
      if (depth > 50) return;
      for (const c of cats.filter((x) => (x.parent || null) === parentCat)) {
        const n = { id: nid(), kind: 'cat', ref: c.id, parent: parentNode, order: next(parentNode) };
        nodes.push(n);
        catNode.set(c.id, n.id);
        walk(c.id, n.id, depth + 1);
      }
    };
    walk(null, null, 0);
    for (const c of cats) if (!catNode.has(c.id)) { const n = { id: nid(), kind: 'cat', ref: c.id, parent: null, order: next(null) }; nodes.push(n); catNode.set(c.id, n.id); }
    for (const [docId, d] of Object.entries(j.docs || {})) {
      for (const cid of d.categories || []) if (catNode.has(cid)) nodes.push({ id: nid(), kind: 'doc', ref: docId, parent: catNode.get(cid), order: next(catNode.get(cid)) });
    }
    for (const n of await list()) {
      for (const cid of n.categories || []) if (catNode.has(cid)) nodes.push({ id: nid(), kind: 'note', ref: n.id, parent: catNode.get(cid), order: next(catNode.get(cid)) });
    }
    return { version: 2, categories: cats.map(({ parent, ...c }) => c), docs: j.docs || {}, nodes };
  }

  function putLibrary(body) { return serial(libFile, () => putLibrary0(body)); }
  async function putLibrary0(body) {
    // 还开着旧版页面（没刷新）：它不认识整理树，保存会弄丢层级，让它先刷新
    if (!Array.isArray(body.nodes)) throw bad(__('阅读器已经更新，请按 ⌘R（Windows：Ctrl+R）刷新页面后再整理分类'), 409);
    const categories = (Array.isArray(body.categories) ? body.categories : [])
      .filter((c) => c && c.id && c.name)
      .map((c) => ({ id: String(c.id).slice(0, 40), name: String(c.name).slice(0, 80), color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '#8e8e93',
        // 同步过的 Zotero 分类：{ lib, key }
        ...(c.zotero && /^[A-Z0-9]{8}$/.test(c.zotero.key) ? { zotero: { lib: /^(user|g\d+)$/.test(c.zotero.lib) ? c.zotero.lib : 'user', key: c.zotero.key } } : {}) }));
    const catIds = new Set(categories.map((c) => c.id));
    // 树：分类、文献、笔记都是节点，可以互相嵌套
    const seenCat = new Set();
    let nodes = (Array.isArray(body.nodes) ? body.nodes : [])
      .filter((n) => n && n.id && ['cat', 'doc', 'note'].includes(n.kind) && n.ref)
      .map((n) => ({ id: String(n.id).slice(0, 40), kind: n.kind, ref: String(n.ref).slice(0, 1000), parent: n.parent ? String(n.parent) : null, order: Number.isFinite(Number(n.order)) ? Number(n.order) : 0 }))
      .filter((n) => {
        if (n.kind !== 'cat') return true;
        if (!catIds.has(n.ref) || seenCat.has(n.ref)) return false; // 每个分类只有一个节点
        seenCat.add(n.ref);
        return true;
      });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes) {
      // 上级不存在或会绕成圈：放回顶层
      if (!n.parent || !byId.has(n.parent) || n.parent === n.id) { n.parent = null; continue; }
      const seen = new Set([n.id]);
      for (let p = n.parent; p; p = byId.get(p)?.parent) {
        if (seen.has(p)) { n.parent = null; break; }
        seen.add(p);
      }
    }
    // 没有节点的分类（旧数据或刚建）放到顶层
    for (const c of categories) if (!seenCat.has(c.id)) nodes.push({ id: `x${c.id}`, kind: 'cat', ref: c.id, parent: null, order: nodes.length });
    // 文献的打开方式：只保留树里用到的
    const usedDocs = new Set(nodes.filter((n) => n.kind === 'doc').map((n) => n.ref));
    const docs = {};
    for (const [id, d] of Object.entries(body.docs || {})) {
      if (!usedDocs.has(id) || !d) continue;
      docs[id] = { title: String(d.title || '').slice(0, 300), path: d.path || null, zoteroKey: d.zoteroKey || null, zoteroLib: d.zoteroLib || null };
    }
    nodes = nodes.filter((n) => n.kind !== 'doc' || docs[n.ref] || /^(path|zotero):/.test(n.ref));
    const lib = { version: 2, categories, docs, nodes };
    await fs.mkdir(dataDir, { recursive: true });
    await writeAtomic(libFile, JSON.stringify(lib, null, 1));
    return lib;
  }

  // 文献改名后，笔记里关联的文献 id 和名字跟着改（不改笔记的修改时间）
  async function renameDocRef(oldId, newId, title, oldTitle, { force = false } = {}) {
    await fs.mkdir(dir, { recursive: true });
    for (const f of await fs.readdir(dir)) {
      if (!f.endsWith('.json')) continue;
      const fp = path.join(dir, f);
      let n;
      try { n = JSON.parse(await fs.readFile(fp, 'utf8')); } catch { continue; }
      if (!Array.isArray(n.docs) || !n.docs.some((d) => d.id === oldId)) continue;
      n.docs = n.docs.map((d) => (d.id === oldId ? { id: newId, title: force || !d.title || d.title === oldTitle ? title : d.title } : d));
      // 摘录出处的链接是 #fr:doc=<id>&page=…（URLSearchParams 编码）
      const enc = (id) => new URLSearchParams({ doc: id }).toString();
      n.md = String(n.md || '').split(`#fr:${enc(oldId)}`).join(`#fr:${enc(newId)}`);
      await writeAtomic(fp, JSON.stringify(n));
    }
  }

  return { list, get, put, remove, saveAsset, assetPath, getLibrary, putLibrary, renameDocRef, exists: (id) => fss.existsSync(file(id)) };
}
