// 期刊指标与排名：
//   · 自动：OpenAlex 的期刊数据（2 年平均被引≈影响因子的算法、h 指数、是否开放获取、出版社），免费、不用账号，缓存 30 天
//   · 导入：你自己下载的官方 / 机构排名表（SJR 的 CSV 带分区 Q1–Q4；CNRS / HCERES、ABS、CSSCI、学校的分级表等任意 CSV）
// 官方影响因子（JCR）和中科院分区需要订阅，不能自动获取，界面上给出查询链接。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

import { t as __ } from './i18n-server.mjs';
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const normIssn = (s) => { const m = /(\d{4})-?(\d{3}[\dXx])/.exec(String(s || '')); return m ? `${m[1]}-${m[2].toUpperCase()}` : null; };
const normName = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function readJSON(file, fallback) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; } }
async function writeJSON(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value));
  await fs.rename(tmp, file);
}
async function getJSON(url) {
  const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'FocusReader/1.0 (local PDF reader)' }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw bad(__`OpenAlex 返回 ${r.status}`, 502);
  return r.json();
}

const SEL = 'id,display_name,issn_l,issn,summary_stats,works_count,cited_by_count,is_oa,is_in_doaj,host_organization_name,type,apc_usd,topics';
function slim(s) {
  return {
    id: s.id?.split('/').pop(), name: s.display_name, issnL: s.issn_l, issn: s.issn || [], type: s.type,
    citedness: s.summary_stats?.['2yr_mean_citedness'] ?? null, h: s.summary_stats?.h_index ?? null, i10: s.summary_stats?.i10_index ?? null,
    works: s.works_count, cited: s.cited_by_count, oa: Boolean(s.is_oa), doaj: Boolean(s.is_in_doaj), publisher: s.host_organization_name || '',
    apc: s.apc_usd ?? null, fields: [...new Set((s.topics || []).map((t) => t.field?.display_name || t.subfield?.display_name).filter(Boolean))].slice(0, 3),
  };
}

// ---------- CSV ----------
function parseCSV(text) {
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delim = [';', '\t', ','].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

export function createJournals(dataDir) {
  const cacheFile = path.join(dataDir, 'journals', 'openalex.json');
  const listsFile = path.join(dataDir, 'journals', 'lists.json');
  let cache = null, lists = null;
  const TTL = 30 * 86400000;

  async function openalex(items) {
    cache ??= await readJSON(cacheFile, {});
    const out = new Map();
    const needIssn = [], needName = [];
    for (const it of items) {
      const k = it.issn ? `i:${it.issn}` : `n:${normName(it.name)}`;
      const c = cache[k];
      if (c && Date.now() - c.t < TTL) out.set(k, c.v);
      else if (it.issn) needIssn.push(it); else if (it.name) needName.push(it);
    }
    // 按 ISSN 成批查（一次 50 个）
    for (let i = 0; i < needIssn.length; i += 50) {
      const chunk = needIssn.slice(i, i + 50);
      const j = await getJSON(`https://api.openalex.org/sources?filter=issn:${chunk.map((x) => x.issn).join('|')}&per-page=50&select=${SEL}`).catch(() => null);
      const found = (j?.results || []).map(slim);
      for (const it of chunk) {
        const v = found.find((s) => s.issn.includes(it.issn) || s.issnL === it.issn) || null;
        cache[`i:${it.issn}`] = { t: Date.now(), v };
        out.set(`i:${it.issn}`, v);
      }
    }
    // 没有 ISSN 的按刊名找（名字要完全对上，避免张冠李戴）
    for (const it of needName.slice(0, 40)) {
      const key = `n:${normName(it.name)}`;
      if (out.has(key)) continue;
      const j = await getJSON(`https://api.openalex.org/sources?search=${encodeURIComponent(String(it.name).slice(0, 200))}&per-page=5&select=${SEL}`).catch(() => null);
      const want = normName(it.name);
      const v = (j?.results || []).map(slim).find((s) => normName(s.name) === want) || null;
      cache[key] = { t: Date.now(), v };
      out.set(key, v);
    }
    if (needIssn.length || needName.length) writeJSON(cacheFile, cache).catch(() => {});
    return out;
  }

  // 导入的排名表：每张表 { id, name, kind, count, byIssn: { issn: label }, byName: { name: label } }
  async function getLists() { lists ??= await readJSON(listsFile, []); return lists; }
  async function importList(name, text) {
    const rows = parseCSV(String(text || '').replace(/^﻿/, ''));
    if (rows.length < 2) throw bad(__('表格是空的'));
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const col = (...names) => head.findIndex((h) => names.some((n) => h === n || h.includes(n)));
    const iTitle = col('title', 'journal', 'source title', 'revue', 'titre', '期刊', '刊名', 'name');
    const iIssn = col('issn');
    const iEissn = col('eissn', 'e-issn');
    const isSJR = head.includes('sjr best quartile');
    const iQ = isSJR ? head.indexOf('sjr best quartile') : -1;
    const iSJR = isSJR ? head.indexOf('sjr') : -1;
    const iRank = isSJR ? -1 : col('rank', 'rating', 'rang', 'catégorie', 'categorie', 'category', 'quartile', 'level', 'grade', 'ajg', '等级', '分区', '级别', '类别', '星级');
    if (iTitle < 0 && iIssn < 0) throw bad(__('找不到“期刊名”或“ISSN”那一列（第一行要是表头）'));
    if (!isSJR && iRank < 0) throw bad(__('找不到“等级 / 分区 / rank”那一列'));
    const byIssn = {}, byName = {};
    let n = 0;
    for (const r of rows.slice(1)) {
      let label;
      if (isSJR) {
        const q = (r[iQ] || '').trim();
        if (!/^Q[1-4]$/.test(q)) continue;
        const sjr = (r[iSJR] || '').replace(',', '.').trim();
        label = sjr ? `${q} · SJR ${sjr}` : q;
      } else label = (r[iRank] || '').trim();
      if (!label) continue;
      const issns = [r[iIssn], r[iEissn]].filter(Boolean).join(',').split(/[,;\s]+/).map(normIssn).filter(Boolean);
      for (const x of issns) byIssn[x] = label;
      const t = iTitle >= 0 ? normName(r[iTitle]) : '';
      if (t) byName[t] = label;
      n++;
    }
    if (!n) throw bad(__('没有读到任何期刊（检查等级那一列是否有内容）'));
    const all = await getLists();
    const entry = { id: crypto.randomBytes(5).toString('hex'), name: String(name || (isSJR ? 'SJR' : __('排名表'))).slice(0, 40), kind: isSJR ? 'sjr' : 'custom', count: n, added: new Date().toISOString(), byIssn, byName };
    all.push(entry);
    await writeJSON(listsFile, all);
    return { id: entry.id, name: entry.name, kind: entry.kind, count: n };
  }
  async function removeList(id) {
    const all = await getLists();
    lists = all.filter((l) => l.id !== id);
    await writeJSON(listsFile, lists);
    return { ok: true };
  }

  // items：[{ key, issn, name }] → { key: { journal: OpenAlex 数据 | null, ranks: [{ list, label, kind }] } }
  async function lookup(items, { online = true } = {}) {
    const list = (Array.isArray(items) ? items : []).slice(0, 300).map((it) => ({ key: String(it.key ?? ''), issn: normIssn(it.issn), name: String(it.name || '').slice(0, 300) })).filter((it) => it.issn || it.name);
    const oa = online ? await openalex(list).catch(() => new Map()) : new Map();
    const all = await getLists();
    const out = {};
    for (const it of list) {
      const j = oa.get(it.issn ? `i:${it.issn}` : `n:${normName(it.name)}`) || null;
      const issns = [it.issn, ...(j?.issn || [])].filter(Boolean);
      const names = [normName(it.name), normName(j?.name)].filter(Boolean);
      const ranks = [];
      for (const l of all) {
        const label = issns.map((x) => l.byIssn[x]).find(Boolean) || names.map((x) => l.byName[x]).find(Boolean);
        if (label) ranks.push({ list: l.name, label, kind: l.kind });
      }
      out[it.key] = { journal: j, ranks };
    }
    return out;
  }

  return { lookup, importList, removeList, lists: async () => (await getLists()).map(({ byIssn, byName, ...l }) => l) };
}
