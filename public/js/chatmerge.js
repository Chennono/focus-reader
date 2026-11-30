// 问 AI 的对话合并：同一篇文献在两个窗口里同时问 AI，两边的对话都要保住。
// 浏览器和服务器共用（纯函数，不依赖页面）。
// 比较两段对话时只看提问（用户消息）的顺序和内容：回答可能还在生成、长短不同，算同一段。

const sig = (m) => (m?.role === 'user' ? `u\u0001${m.content || ''}` : 'a');
const size = (c) => (c?.messages || []).reduce((n, m) => n + String(m.content || '').length, 0);

// 'same' | 'longer'（a 包含 b 并更长）| 'shorter'（b 包含 a 并更长）| { diverge: i }
export function relation(a = [], b = []) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && sig(a[i]) === sig(b[i])) i++;
  if (i === a.length && i === b.length) return 'same';
  if (i === b.length) return 'longer';
  if (i === a.length) return 'shorter';
  return { diverge: i };
}

// 一段对话是否已经被另一段完整包含（同样的提问，一样长或更长）
export const contains = (big, small) => { const r = relation(big.messages, small.messages); return r === 'same' || r === 'longer'; };

function hash(s) {
  let x = 2166136261;
  for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); }
  return (x >>> 0).toString(36);
}
const baseId = (id) => String(id).split('~')[0];

// 服务器保存时：base = 已存的，incoming = 这个窗口发来的，deleted = 删除过的对话 id
// 同一个 id 两边各问了不同的问题：已存的那段不动，发来的这段存成一个新对话（id 加后缀），两段都在
export function mergeChats(base = [], incoming = [], deleted = [], max = 30) {
  const del = new Set(deleted);
  const gone = (id) => del.has(id) || del.has(baseId(id));
  const out = base.filter((c) => c && Array.isArray(c.messages) && !gone(c.id)).map((c) => ({ ...c }));
  const put = (c) => {
    const i = out.findIndex((x) => x.id === c.id);
    if (i < 0) {
      // 别的 id 下已经有一样（或更长）的这段：不重复存
      if (c.messages.length && out.some((x) => contains(x, c))) return;
      out.push(c);
      return;
    }
    const r = relation(out[i].messages, c.messages);
    if (r === 'longer') return;
    if (r === 'shorter' || (r === 'same' && size(c) >= size(out[i]))) { out[i] = { ...c, created: out[i].created || c.created }; return; }
    if (r === 'same') return;
    const m = c.messages[r.diverge];
    const fid = `${baseId(c.id)}~${hash(sig(m))}`;
    if (fid !== c.id) put({ ...c, id: fid });
  };
  for (const c of incoming) if (c && Array.isArray(c.messages) && !gone(c.id)) put(c);
  return out
    .sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0))
    .slice(0, max);
}
