// 文献矩阵的合并：浏览器和服务器共用（纯函数）。
// 每个格子带写入时间 t；清空的格子留一个 { text: '', t } 的记号。合并时同一格取较新的那份，
// 这样整份保存（加列、拖行、侧栏第一次填写）不会把刚单独存进去的格子盖掉，旧的副本也不会把清空的格子带回来。

export function mergeCells(a = {}, b = {}) {
  const out = {};
  for (const doc of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    const x = a?.[doc] || {}, y = b?.[doc] || {};
    const row = {};
    for (const col of new Set([...Object.keys(x), ...Object.keys(y)])) {
      const p = x[col], q = y[col];
      row[col] = !p ? q : !q ? p : (q.t || 0) >= (p.t || 0) ? q : p;
    }
    out[doc] = row;
  }
  return out;
}

// 服务器收到整份矩阵时：结构（行、列、名字…）用发来的，格子和已存的逐格合并
export function mergeMatrices(stored = [], incoming = []) {
  const byId = new Map(stored.map((m) => [m.id, m]));
  return incoming.map((m) => {
    const old = byId.get(m.id);
    return old ? { ...m, cells: mergeCells(old.cells, m.cells) } : m;
  });
}

// 文献改名 / 换了 id（本地文件改名、加进 Zotero、改标题）：矩阵里的行跟着走，格子也搬到新 id 下。
// 名字只在原来就是旧名字（或 force）时才换，免得盖掉别的写法。返回是否改了东西
export function renameRows(matrices = [], { oldId, newId, title, oldTitle, newPath, zoteroKey, zoteroLib, force = false } = {}) {
  let changed = false;
  for (const m of matrices) {
    const r = (m.rows || []).find((x) => x.id === oldId);
    if (!r) continue;
    const to = newId || oldId;
    if (to !== oldId) {
      if (m.rows.some((x) => x.id === to)) { // 新 id 已经在这个矩阵里：去掉旧行，格子合并过去
        m.rows = m.rows.filter((x) => x !== r);
      } else r.id = to;
      if (m.cells?.[oldId]) { m.cells[to] = mergeCells(m.cells[oldId], m.cells[to]); delete m.cells[oldId]; }
    }
    if (newPath) r.path = newPath;
    if (zoteroKey) { r.zoteroKey = zoteroKey; r.zoteroLib = zoteroLib || null; }
    if (title && (force || !r.title || r.title === oldTitle)) r.title = title;
    m.updated = Date.now();
    changed = true;
  }
  return changed;
}

// 服务器收到整份矩阵时：页面手里的还是改名前的旧行（旧 id），而服务器上已经换成新 id 了——
// 按改名记录把它认回新的那一行，不让旧行“复活”。renames: [{ oldId, newId }]
export function followRenames(stored = [], incoming = [], renames = []) {
  const next = new Map();
  for (const e of renames) if (e?.oldId && e.newId && e.oldId !== e.newId) next.set(e.oldId, e.newId);
  if (!next.size) return incoming;
  const storedById = new Map(stored.map((m) => [m.id, m]));
  for (const m of incoming) {
    const old = storedById.get(m.id);
    if (!old) continue;
    const have = new Set((old.rows || []).map((r) => r.id));
    for (const r of [...(m.rows || [])]) {
      if (have.has(r.id)) continue;
      let to = r.id;
      for (let i = 0; i < 20 && next.has(to); i++) to = next.get(to);
      if (to === r.id || !have.has(to)) continue;
      const fresh = old.rows.find((x) => x.id === to);
      renameRows([m], { oldId: r.id, newId: to });
      const row = m.rows.find((x) => x.id === to);
      if (row) Object.assign(row, { title: fresh.title, path: fresh.path, zoteroKey: fresh.zoteroKey ?? row.zoteroKey, zoteroLib: fresh.zoteroLib ?? row.zoteroLib });
    }
  }
  return incoming;
}
