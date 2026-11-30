// 离线阅读：手机上的本地存储（IndexedDB）
//   docs：下载到手机的文献（PDF、智能重排结果、标注、目录、阅读位置）；pinned = 你手动下载的，其余是最近读过自动留的
//   kv：列表缓存（最近阅读、阅读状态、笔记列表、单条笔记……），连不上电脑时用
//   outbox：离线时做的改动（阅读位置、高亮、笔记、阅读状态），连上电脑后按顺序补发
const DB = 'focus-reader-m', VER = 1;
const AUTO_KEEP = 15; // 最近读过的自动留几篇

let dbp = null;
function db() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VER);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const req2p = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

// ---------- 文献 ----------
export const getDoc = (id) => tx('docs', 'readonly', (s) => req2p(s.get(id)));
export const allDocs = () => tx('docs', 'readonly', (s) => req2p(s.getAll()));
export async function putDoc(doc) {
  const old = await getDoc(doc.id).catch(() => null);
  const rec = { ...(old || {}), ...doc, savedAt: Date.now() };
  if (old?.pinned && doc.pinned === undefined) rec.pinned = true;
  await tx('docs', 'readwrite', (s) => s.put(rec));
  if (!rec.pinned) await trimAuto();
  return rec;
}
// 只更新一部分（标注、阅读位置、重排结果……），没下载过就不存
export async function patchDoc(id, patch) {
  const old = await getDoc(id).catch(() => null);
  if (!old) return null;
  const rec = { ...old, ...(typeof patch === 'function' ? patch(old) : patch) };
  await tx('docs', 'readwrite', (s) => s.put(rec));
  return rec;
}
export const removeDoc = (id) => tx('docs', 'readwrite', (s) => s.delete(id));
async function trimAuto() {
  const list = (await allDocs()).filter((d) => !d.pinned).sort((a, b) => (b.openedAt || b.savedAt || 0) - (a.openedAt || a.savedAt || 0));
  for (const d of list.slice(AUTO_KEEP)) await removeDoc(d.id);
}
export async function storageInfo() {
  const docs = await allDocs().catch(() => []);
  const bytes = docs.reduce((n, d) => n + (d.pdf?.byteLength || d.pdf?.size || 0), 0);
  return { count: docs.length, pinned: docs.filter((d) => d.pinned).length, mb: Math.round(bytes / 1048576 * 10) / 10 };
}

// ---------- 缓存 ----------
export const kvGet = (k) => tx('kv', 'readonly', (s) => req2p(s.get(k)));
export const kvSet = (k, v) => tx('kv', 'readwrite', (s) => s.put(v, k));

// ---------- 离线改动 ----------
export async function queue(item) {
  if (item.replace) {
    // 同一个东西的旧改动（整条覆盖的保存）删掉，只留最新的
    const all = await tx('outbox', 'readonly', (s) => Promise.all([req2p(s.getAllKeys()), req2p(s.getAll())]));
    const [keys, vals] = all;
    const old = keys.filter((k, i) => vals[i]?.replace === item.replace);
    if (old.length) await tx('outbox', 'readwrite', (s) => { for (const k of old) s.delete(k); });
  }
  return tx('outbox', 'readwrite', (s) => s.add({ ...item, at: Date.now() }));
}
export async function pending() { return tx('outbox', 'readonly', (s) => req2p(s.count())); }
// send(item) 成功就删掉；连不上就停下（下次再试）；电脑明确拒绝（4xx）的也删掉，免得一直卡住
export async function flush(send) {
  const d = await db();
  const keys = await new Promise((resolve, reject) => { const r = d.transaction('outbox').objectStore('outbox').getAllKeys(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  let sent = 0;
  for (const k of keys) {
    const item = await tx('outbox', 'readonly', (s) => req2p(s.get(k)));
    if (!item) continue;
    try { await send(item); } catch (e) { if (e.offline) return { sent, stopped: true }; }
    await tx('outbox', 'readwrite', (s) => s.delete(k));
    sent++;
  }
  return { sent, stopped: false };
}
