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
