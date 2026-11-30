// 在全部内容里搜：文献全文（阅读器打开过 / 建过索引的）、标注和批注、笔记、问 AI 的对话。
// 全文按页存在 data/fulltext/<sha1(id)>.json：{ id, title, pages: [每页文字], updated }，浏览器读 PDF 时顺便上传。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

import { t as __ } from './i18n-server.mjs';
const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
const fold = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
async function readJSON(file, fallback) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; } }

// 关键词：空格分开的每个词都要出现；"带引号的" 当作一个整体
export function terms(q) {
  const out = [];
  String(q || '').replace(/"([^"]+)"|“([^”]+)”|(\S+)/g, (m, a, b, c) => { out.push(fold(a || b || c)); return ''; });
  return out.filter((t) => t.length >= 1).slice(0, 8);
}
// 在 text 里找全部词都出现的位置，给出前后各一段的摘要
function hit(text, ts) {
  const f = fold(text);
  if (!ts.every((t) => f.includes(t))) return null;
  const i = f.indexOf(ts[0]);
  const a = Math.max(0, i - 70), b = Math.min(text.length, i + ts[0].length + 110);
  return `${a > 0 ? '…' : ''}${text.slice(a, b).replace(/\s+/g, ' ').trim()}${b < text.length ? '…' : ''}`;
}

export function createSearch({ dataDir, stateDir, notes, allAnnotations, recentFile }) {
  const ftDir = path.join(dataDir, 'fulltext');
  const mem = new Map(); // file → { mtime, v }

  async function loadFt(file) {
    const st = await fs.stat(file).catch(() => null);
    if (!st) return null;
    const c = mem.get(file);
    if (c && c.mtime === st.mtimeMs) return c.v;
    const v = await readJSON(file, null);
    if (v) mem.set(file, { mtime: st.mtimeMs, v: { ...v, folded: v.pages.map(fold) } });
    return mem.get(file)?.v || null;
  }

  async function putFulltext(body) {
    const id = String(body?.id || '');
    if (!id || !Array.isArray(body.pages)) throw Object.assign(new Error('bad fulltext'), { status: 400 });
    const pages = body.pages.slice(0, 3000).map((p) => String(p || '').slice(0, 40000));
    await fs.mkdir(ftDir, { recursive: true });
    const file = path.join(ftDir, `${sha1(id)}.json`);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ id, title: String(body.title || '').slice(0, 400), pages, updated: Date.now() }));
    await fs.rename(tmp, file);
    return { ok: true, pages: pages.length };
  }

  async function indexed() {
    const out = {};
    for (const f of await fs.readdir(ftDir).catch(() => [])) {
      if (!f.endsWith('.json')) continue;
      const v = await loadFt(path.join(ftDir, f));
      if (v) out[v.id] = { pages: v.pages.length, updated: v.updated };
    }
    return out;
  }

  // 改名 / 换 id（本地 PDF 加进 Zotero 等）时，全文索引跟着走
  async function migrate(oldId, newId) {
    const a = path.join(ftDir, `${sha1(oldId)}.json`), b = path.join(ftDir, `${sha1(newId)}.json`);
    const v = await readJSON(a, null);
    if (!v) return;
    await fs.writeFile(b, JSON.stringify({ ...v, id: newId }));
    await fs.rm(a, { force: true });
  }

  async function search(q, { limit = 40 } = {}) {
    const ts = terms(q);
    if (!ts.length) return { fulltext: [], annotations: [], notes: [], chats: [] };
    const recent = await readJSON(recentFile, []);
    const titleOf = new Map(recent.map((r) => [r.id, r.title]));

    // 全文：每篇最多 3 处
    const fulltext = [];
    for (const f of await fs.readdir(ftDir).catch(() => [])) {
      if (!f.endsWith('.json')) continue;
      const v = await loadFt(path.join(ftDir, f));
      if (!v) continue;
      const hits = [];
      let count = 0;
      v.folded.forEach((fp, i) => {
        if (!ts.every((t) => fp.includes(t))) return;
        count++;
        if (hits.length < 3) hits.push({ page: i, snippet: hit(v.pages[i], ts) });
      });
      const inTitle = ts.every((t) => fold(v.title).includes(t));
      if (hits.length || inTitle) fulltext.push({ id: v.id, title: titleOf.get(v.id) || v.title, count, hits, inTitle });
    }
    fulltext.sort((a, b) => (b.inTitle - a.inTitle) || (b.count - a.count));

    // 标注（阅读器的 + Zotero 的）
    const annotations = [];
    try {
      const all = await allAnnotations();
      for (const d of all.docs || []) {
        for (const a of d.annotations || []) {
          const s = hit(`${a.text || ''}${a.comment ? ` —— ${a.comment}` : ''}`, ts);
          if (s) annotations.push({ docId: d.id, title: d.title, annot: a.id, page: a.page, pageLabel: a.pageLabel, color: a.color, snippet: s, comment: Boolean(a.comment) });
          if (annotations.length >= 200) break;
        }
      }
    } catch {}

    // 笔记
    const noteHits = [];
    for (const n of await notes.list().catch(() => [])) {
      const full = await notes.get(n.id).catch(() => null);
      const s = hit(`${n.title || ''}\n${full?.md || ''}`, ts);
      if (s) noteHits.push({ id: n.id, title: n.title || __('未命名笔记'), snippet: s, updated: n.updated });
    }

    // 问 AI 的对话（每篇文献的阅读状态里）
    const chats = [];
    for (const f of await fs.readdir(stateDir).catch(() => [])) {
      if (!f.endsWith('.json')) continue;
      const st = await readJSON(path.join(stateDir, f), null);
      for (const c of st?.chats || []) {
        for (const m of c.messages || []) {
          const s = hit(m.role === 'user' ? (m.display || m.content || '') : (m.content || ''), ts);
          if (!s) continue;
          const firstQ = c.messages.find((x) => x.role === 'user');
          chats.push({ docId: st.id, title: titleOf.get(st.id) || st.title || st.id, chatId: c.id, chatTitle: String(firstQ?.display || '').slice(0, 60), role: m.role, snippet: s, updated: c.updated || st.savedAt });
          break;
        }
      }
    }
    chats.sort((a, b) => (b.updated || 0) - (a.updated || 0));
    return { fulltext: fulltext.slice(0, limit), annotations: annotations.slice(0, limit * 2), notes: noteHits.slice(0, limit), chats: chats.slice(0, limit), terms: ts };
  }

  return { putFulltext, indexed, search, migrate };
}
