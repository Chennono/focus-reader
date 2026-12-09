// 本地文件：在阅读器里直接浏览文件夹（比系统对话框快）、把 PDF 批量复制到某个文件夹、改 PDF 文件名、阅读状态（未读 / 在读 / 已读）。
// 改名时，阅读进度、最近阅读、分类、笔记里的关联、引用信息都会跟着新文件名走。
import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { serial, tmpName } from './locks.mjs';

import { t as __ } from './i18n-server.mjs';
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
const isPdf = (n) => /\.pdf$/i.test(n);
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

async function readJSON(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJSON(file, value) {
  const tmp = tmpName(file);
  await fs.writeFile(tmp, JSON.stringify(value, null, 1));
  await fs.rename(tmp, file);
}

export function createFiles({ dataDir, stateDir, recentFile, notes, cite, matrix }) {
  const uiFile = path.join(dataDir, 'ui.json');
  // 改名记录：浏览器里存的东西（生词本）打开阅读器时按它补改
  const renamesFile = path.join(dataDir, 'renames.json');
  async function logRename(entry) {
    const list = await readJSON(renamesFile, []);
    list.push({ ...entry, at: new Date().toISOString() });
    await writeJSON(renamesFile, list.slice(-500));
  }
  const renames = () => readJSON(renamesFile, []);
  const statusFile = path.join(dataDir, 'readstatus.json');
  const starFile = path.join(dataDir, 'stars.json'); // 星标：{ 文献 id: 加星的时间 }

  // ---------- 文件夹 ----------

  function rememberDir(dir) { return serial(uiFile, () => rememberDir0(dir)); }
  async function rememberDir0(dir) {
    if (!dir) return;
    const u = await readJSON(uiFile, {});
    u.lastDir = dir;
    u.recentDirs = [dir, ...(u.recentDirs || []).filter((d) => d !== dir)].slice(0, 8);
    await writeJSON(uiFile, u);
  }
  async function lastDir() {
    const u = await readJSON(uiFile, {});
    return u.lastDir && fss.existsSync(u.lastDir) ? u.lastDir : null;
  }

  async function places() {
    const home = os.homedir();
    const cand = [
      [__('桌面'), path.join(home, 'Desktop')], [__('文稿'), path.join(home, 'Documents')], [__('下载'), path.join(home, 'Downloads')],
      [__('iCloud 云盘'), path.join(home, 'Library/Mobile Documents/com~apple~CloudDocs')], ['OneDrive', path.join(home, 'OneDrive')], [__('主目录'), home],
    ];
    const out = cand.filter(([, p]) => fss.existsSync(p)).map(([name, p]) => ({ name, path: p }));
    const u = await readJSON(uiFile, {});
    // 最近打开过的 PDF 所在的文件夹
    const recent = await readJSON(recentFile, []);
    // Zotero 存储里的文件夹（storage/ABCD1234）不算
    const dirs = [...(u.recentDirs || []), ...recent.filter((r) => r.path && !r.zoteroKey).map((r) => path.dirname(r.path))].filter((d) => !/[\\/]storage[\\/][A-Z0-9]{8}$/.test(d));
    const recentDirs = [...new Set(dirs)].filter((d) => fss.existsSync(d)).slice(0, 8).map((d) => ({ name: path.basename(d) || d, path: d }));
    return { places: out, recent: recentDirs, lastDir: await lastDir() };
  }

  async function list(dirRaw, { deep = false } = {}) {
    const dir = path.resolve(dirRaw || (await lastDir()) || path.join(os.homedir(), 'Desktop'));
    let st;
    try { st = await fs.stat(dir); } catch { throw bad(__('文件夹不存在'), 404); }
    if (!st.isDirectory()) throw bad(__('不是文件夹'));
    const folders = [], pdfs = [];
    const walk = async (d, depth) => {
      let entries;
      try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name.startsWith('~$')) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory() || (e.isSymbolicLink() && fss.statSync(p, { throwIfNoEntry: false })?.isDirectory())) {
          if (depth === 0) folders.push({ name: e.name, path: p });
          if (deep && depth < 6 && pdfs.length < 3000 && !/\.(app|photoslibrary|bundle)$/i.test(e.name)) await walk(p, depth + 1);
        } else if (isPdf(e.name) && pdfs.length < 3000) {
          const s = await fs.stat(p).catch(() => null);
          pdfs.push({ name: e.name, path: p, rel: path.relative(dir, d), size: s?.size || 0, mtime: s?.mtimeMs || 0 });
        }
      }
    };
    await walk(dir, 0);
    const coll = new Intl.Collator('zh', { numeric: true });
    folders.sort((a, b) => coll.compare(a.name, b.name));
    pdfs.sort((a, b) => coll.compare(a.rel, b.rel) || coll.compare(a.name, b.name));
    const parent = path.dirname(dir);
    return { dir, name: path.basename(dir) || dir, parent: parent !== dir ? parent : null, folders, pdfs, truncated: pdfs.length >= 3000 };
  }

  // 批量复制到一个文件夹；重名时加 (2)、(3)，不覆盖
  async function exportTo(dest, files) {
    const d = path.resolve(String(dest || ''));
    if (!fss.existsSync(d) || !(await fs.stat(d)).isDirectory()) throw bad(__('目标文件夹不存在'));
    const out = { copied: 0, skipped: [], dest: d };
    for (const f of files.slice(0, 2000)) {
      if (!f.path || !isPdf(f.path) || !fss.existsSync(f.path)) { out.skipped.push(f.title || f.path || '?'); continue; }
      let base = safeName(f.name || path.basename(f.path)).replace(/\.pdf$/i, '') || 'document';
      let target = path.join(d, `${base}.pdf`);
      if (path.resolve(target) === path.resolve(f.path)) { out.skipped.push(base); continue; }
      for (let i = 2; fss.existsSync(target); i++) target = path.join(d, `${base} (${i}).pdf`);
      await fs.copyFile(f.path, target, fss.constants.COPYFILE_EXCL);
      out.copied++;
    }
    await rememberDir(d);
    return out;
  }

  // ---------- 拖进来的 PDF：找到它在电脑上的位置 ----------
  // 浏览器拖放只给文件内容，不给路径。按文件名在常用文件夹、最近用过的文件夹和 Spotlight（macOS）里找，
  // 再用大小和开头 64 KB 的 SHA-1 确认是同一个文件。
  async function locate({ name, size, head }) {
    const base = path.basename(String(name || ''));
    if (!isPdf(base)) throw bad(__('只能找 PDF'));
    const want = Number(size) || 0;
    const home = os.homedir();
    const u = await readJSON(uiFile, {});
    const recent = await readJSON(recentFile, []);
    const dirs = [...new Set([
      path.join(home, 'Downloads'), path.join(home, 'Desktop'), path.join(home, 'Documents'),
      path.join(home, 'Library/Mobile Documents/com~apple~CloudDocs'), path.join(home, 'OneDrive'),
      u.lastDir, ...(u.recentDirs || []), ...recent.filter((r) => r.path && !r.zoteroKey).map((r) => path.dirname(r.path)),
    ].filter(Boolean))];
    const cands = [];
    const add = (p) => { if (p && !cands.includes(p) && path.basename(p) === base) cands.push(p); };
    for (const d of dirs) if (fss.existsSync(path.join(d, base))) add(path.join(d, base));
    if (process.platform === 'darwin') {
      const out = await new Promise((resolve) => execFile('mdfind', ['-name', base], { timeout: 5000, maxBuffer: 4 << 20 }, (err, stdout) => resolve(err ? '' : stdout)));
      out.split('\n').forEach((l) => add(l.trim()));
    } else {
      // 其他系统：在常用文件夹里往下找几层
      const walk = async (d, depth, budget) => {
        if (depth > 4 || budget.n <= 0) return;
        let entries;
        try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          if (--budget.n <= 0) return;
          if (e.name.startsWith('.')) continue;
          const p = path.join(d, e.name);
          if (e.isDirectory()) await walk(p, depth + 1, budget);
          else if (e.name === base) add(p);
        }
      };
      const budget = { n: 40000 };
      for (const d of dirs.slice(0, 5)) await walk(d, 0, budget);
    }
    const found = [];
    for (const p of cands.slice(0, 50)) {
      const st = await fs.stat(p).catch(() => null);
      if (!st?.isFile() || (want && st.size !== want)) continue;
      if (head) {
        const fh = await fs.open(p, 'r');
        try {
          const buf = Buffer.alloc(Math.min(65536, st.size));
          await fh.read(buf, 0, buf.length, 0);
          if (crypto.createHash('sha1').update(buf).digest('hex') !== head) continue;
        } finally { await fh.close(); }
      }
      // Zotero 存储里的副本（storage/ABCD1234/）单独标出来：应该接到 Zotero 那条上，而不是当普通文件改
      const z = /[\\/]storage[\\/]([A-Z0-9]{8})[\\/][^\\/]+$/.exec(p);
      found.push({ path: p, mtime: st.mtimeMs, zoteroKey: z ? z[1] : null });
    }
    // 先普通文件夹里的，再 Zotero 存储里的；同一类里最近改过的排前面
    found.sort((a, b) => (a.zoteroKey ? 1 : 0) - (b.zoteroKey ? 1 : 0) || b.mtime - a.mtime);
    return { found };
  }

  // ---------- 阅读状态 ----------

  async function statuses() { return readJSON(statusFile, {}); }
  function setStatus(id, status, opts = {}) { return serial(statusFile, () => setStatus0(id, status, opts)); }
  async function setStatus0(id, status, { auto = false } = {}) {
    if (!id || String(id).length > 2000) throw bad(__('文献 id 不对'));
    const all = await statuses();
    if (status === 'none' || !status) delete all[id];
    else {
      if (!['unread', 'reading', 'read', 'hidden'].includes(status)) throw bad(__('状态不对'));
      // 自动标“在读”时不覆盖用户已经标的“已读”（从列表里移除过的，再打开就重新算在读）
      if (auto && all[id] && !['unread', 'hidden'].includes(all[id].status)) return all[id];
      all[id] = { status, updated: new Date().toISOString() };
    }
    await writeJSON(statusFile, all);
    return all[id] || null;
  }

  // ---------- 星标 ----------
  async function stars() { return readJSON(starFile, {}); }
  function setStar(id, on) {
    if (!id || String(id).length > 2000) throw bad(__('文献 id 不对'));
    return serial(starFile, async () => {
      const all = await stars();
      if (on) all[id] ||= new Date().toISOString(); else delete all[id];
      await writeJSON(starFile, all);
      return { id, star: !!all[id] };
    });
  }

  // 批量设置（导入文件夹时全部标为未读；已经有状态的不动）
  function setMany(ids, status, opts = {}) { return serial(statusFile, () => setMany0(ids, status, opts)); }
  async function setMany0(ids, status, { onlyIfNone = true } = {}) {
    if (!['unread', 'reading', 'read'].includes(status)) throw bad(__('状态不对'));
    const all = await statuses();
    const now = new Date().toISOString();
    for (const id of ids.slice(0, 5000)) if (!onlyIfNone || !all[id]) all[id] = { status, updated: now };
    await writeJSON(statusFile, all);
    return { ok: true };
  }

  // ---------- 改名（本地 PDF） ----------

  async function renameLocal(oldRaw, nameRaw) {
    const oldPath = path.resolve(String(oldRaw || ''));
    if (!isPdf(oldPath)) throw bad(__('只能改 PDF 的名字'));
    if (!fss.existsSync(oldPath)) throw bad(__('文件不存在（可能已被移动）'), 404);
    let name = safeName(nameRaw).replace(/\.pdf$/i, '');
    if (!name) throw bad(__('名字不能为空'));
    const newPath = path.join(path.dirname(oldPath), `${name}.pdf`);
    if (newPath === oldPath) return { path: newPath, id: `path:${newPath}`, unchanged: true };
    // 大小写不同的同名文件（macOS 默认不区分大小写）也算“改名”，其余已存在就拒绝
    if (fss.existsSync(newPath) && newPath.toLowerCase() !== oldPath.toLowerCase()) throw bad(__('这个文件夹里已经有同名的 PDF'), 409);
    await fs.rename(oldPath, newPath);
    await migrateId(`path:${oldPath}`, `path:${newPath}`, { oldPath, newPath, title: name, oldTitle: path.basename(oldPath, path.extname(oldPath)) });
    return { path: newPath, id: `path:${newPath}`, title: name };
  }

  // 文献 id 变了：阅读进度、最近阅读、分类、笔记、引用信息、阅读状态都换成新的
  // 两份阅读记录合在一起：标注、对话按 id 取并集（同一条取后改的），删过的都算删过；位置等其余字段用后存的那份
  function mergeStates(a, b) {
    if (!a || typeof a !== 'object') return b;
    const [older, newer] = (a.savedAt || 0) > (b.savedAt || 0) ? [b, a] : [a, b];
    const stamp = (x) => String(x?.modified || x?.updatedAt || x?.created || '');
    const union = (key, pick) => {
      const map = new Map();
      for (const x of [...(older[key] || []), ...(newer[key] || [])]) {
        if (!x?.id) continue;
        const had = map.get(x.id);
        map.set(x.id, had && pick(had) > pick(x) ? had : x);
      }
      return [...map.values()];
    };
    const removed = [...new Set([...(older.removedIds || []), ...(newer.removedIds || [])])];
    const gone = new Set(removed);
    const out = { ...older, ...newer, removedIds: removed, annotations: union('annotations', stamp).filter((x) => !gone.has(x.id)) };
    if (older.chats || newer.chats) out.chats = union('chats', (c) => (c.messages?.length || 0) * 1e13 + (Number(c.updated) || Date.parse(c.updated) || 0));
    if (older.deletedChats || newer.deletedChats) out.deletedChats = [...new Set([...(older.deletedChats || []), ...(newer.deletedChats || [])])];
    out.colorLabels = { ...(older.colorLabels || {}), ...(newer.colorLabels || {}) };
    if (!out.tocAI) out.tocAI = older.tocAI || null;
    return out;
  }

  async function migrateId(oldId, newId, { newPath, title, oldTitle, zoteroKey, zoteroLib } = {}) {
    const z = zoteroKey ? { zoteroKey, zoteroLib: zoteroLib || null } : {};
    const sOld = path.join(stateDir, `${sha1(oldId)}.json`);
    const sNew = path.join(stateDir, `${sha1(newId)}.json`);
    if (fss.existsSync(sOld)) {
      // 新 id 已经有记录（比如同一个 PDF 又拖进来一次）：合并，不覆盖，不然那边的标注、对话会被清空
      const st = mergeStates(await readJSON(sNew, null), await readJSON(sOld, {}));
      const meta ={ ...(st.meta || {}), ...(newPath ? { path: newPath } : {}), ...(zoteroKey ? { zoteroKey, zoteroLib: zoteroLib || null } : {}) };
      await writeJSON(sNew, { ...st, id: newId, meta, title: title && (!st.title || st.title === oldTitle) ? title : st.title });
      await fs.rm(sOld, { force: true });
    }
    await serial(recentFile, async () => {
    const recent = await readJSON(recentFile, []);
    if (recent.some((r) => r.id === oldId)) {
      await writeJSON(recentFile, recent.map((r) => (r.id === oldId ? { ...r, ...z, id: newId, path: newPath || r.path, title: title && (!r.title || r.title === oldTitle) ? title : r.title } : r)));
    }
    });
    const lib = await notes.getLibrary();
    if (lib.docs?.[oldId] || lib.nodes?.some((n) => n.ref === oldId)) {
      const d = lib.docs[oldId];
      if (d) { lib.docs[newId] = { ...d, ...z, path: newPath || d.path, title: title && (!d.title || d.title === oldTitle) ? title : d.title }; delete lib.docs[oldId]; }
      for (const n of lib.nodes) if (n.kind === 'doc' && n.ref === oldId) n.ref = newId;
      await notes.putLibrary(lib);
    }
    await notes.renameDocRef?.(oldId, newId, title || oldTitle, oldTitle);
    await cite.renameMeta?.(oldId, newId);
    await matrix?.rename?.({ oldId, newId, title, oldTitle, newPath, zoteroKey, zoteroLib }).catch(() => {});
    await serial(statusFile, async () => { const all = await statuses(); if (all[oldId]) { all[newId] = all[oldId]; delete all[oldId]; await writeJSON(statusFile, all); } });
    await serial(starFile, async () => { const all = await stars(); if (all[oldId]) { all[newId] = all[oldId]; delete all[oldId]; await writeJSON(starFile, all); } });
    await logRename({ oldId, newId, oldTitle: oldTitle || null, title: title || null, newPath: newPath || null, zoteroKey: zoteroKey || null, zoteroLib: zoteroLib || null });
  }

  // 只改名字（Zotero 文献改了标题，id 不变）：最近阅读、阅读进度、分类、笔记里的名字都换成新的
  async function retitle(id, title, oldTitle) {
    if (!id || !title) throw bad(__('缺少参数'));
    await serial(recentFile, async () => { const recent = await readJSON(recentFile, []); if (recent.some((r) => r.id === id)) await writeJSON(recentFile, recent.map((r) => (r.id === id ? { ...r, title } : r))); });
    const sf = path.join(stateDir, `${sha1(id)}.json`);
    if (fss.existsSync(sf)) { const st = await readJSON(sf, {}); await writeJSON(sf, { ...st, title }); }
    const lib = await notes.getLibrary();
    if (lib.docs?.[id]) { lib.docs[id] = { ...lib.docs[id], title }; await notes.putLibrary(lib); }
    await notes.renameDocRef?.(id, id, title, oldTitle, { force: true });
    await matrix?.rename?.({ oldId: id, newId: id, title, oldTitle, force: true }).catch(() => {});
    await logRename({ oldId: id, newId: id, oldTitle: oldTitle || null, title, retitle: true });
    return { ok: true };
  }

  return { places, list, rememberDir, lastDir, exportTo, statuses, setStatus, setMany, stars, setStar, renameLocal, migrateId, retitle, renames, logRename, locate };
}
