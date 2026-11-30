// 取任意一篇文献的文字（问 AI 用多篇资料时）：当前打开的直接用已读出的行；其他的在后台读 PDF，不打开它
import * as pdfjsLib from '/vendor/pdfjs/build/pdf.min.mjs';
import { api, joinLines } from './util.js';
import { app } from './app.js';

import { t as __ } from '/js/i18n.js';
const cache = new Map();

async function pathOf(ref) {
  if (ref.path && !ref.zoteroKey && !/^zotero:/.test(ref.id || '')) return ref.path;
  const m = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(ref.id || '');
  const key = ref.zoteroKey || m?.[2], lib = ref.zoteroLib || m?.[1] || '';
  if (key) return (await api(`/api/zotero/open?key=${encodeURIComponent(key)}${lib ? `&lib=${encodeURIComponent(lib)}` : ''}`)).path;
  if (ref.id?.startsWith('path:')) return ref.id.slice(5);
  throw new Error(__('不知道这篇文献的文件在哪里'));
}

// 返回 { text, pages, truncated }；limit：最多多少字
export async function docText(ref, { limit = 120000 } = {}) {
  const k = `${ref.id}|${limit}`;
  if (cache.has(k)) return cache.get(k);
  const p = (async () => {
    const parts = [];
    let size = 0, truncated = false, pages = 0;
    if (app.doc && app.doc.id === ref.id) {
      const v = app.viewer;
      pages = v.pages.length;
      for (const pg of v.pages) {
        const t = joinLines(await v.pageText(pg.index));
        parts.push(__`[第${pg.label}页]\n${t}`);
        size += t.length;
        if (size > limit) { truncated = true; break; }
      }
    } else {
      const res = await api(`/api/file?path=${encodeURIComponent(await pathOf(ref))}`, { raw: true });
      return pdfText(new Uint8Array(await res.arrayBuffer()), { limit });
    }
    const text = parts.join('\n\n').slice(0, limit + 2000);
    if (text.replace(/\[(?:第\S+页|Page \S+)\]\s*/g, '').trim().length < 200) throw new Error(__('这篇没有文字层（扫描版），先打开它“识别文字”'));
    return { text, pages, truncated };
  })();
  cache.set(k, p);
  p.catch(() => cache.delete(k));
  return p;
}

// 直接从 PDF 的字节读文字（也给问 AI 上传的本地 PDF 用）
export async function pdfText(data, { limit = 120000 } = {}) {
  const parts = [];
  let size = 0, truncated = false;
  const pdf = await pdfjsLib.getDocument({ data, cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', isEvalSupported: false }).promise;
  const pages = pdf.numPages;
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const tc = await (await pdf.getPage(i)).getTextContent();
      let t = '';
      for (const it of tc.items) t += it.str + (it.hasEOL ? '\n' : '');
      t = t.replace(/-\n(?=[a-z])/g, '').replace(/[ \t]+/g, ' ').trim();
      parts.push(__`[第${i}页]\n${t}`);
      size += t.length;
      if (size > limit) { truncated = true; break; }
    }
  } finally { pdf.destroy(); }
  const text = parts.join('\n\n').slice(0, limit + 2000);
  if (text.replace(/\[(?:第\S+页|Page \S+)\]\s*/g, '').trim().length < 200) throw new Error(__('这个 PDF 没有文字层（扫描版），先在阅读器里打开它“识别文字”'));
  return { text, pages, truncated };
}

// 逐页的文字（全文搜索的索引用）：当前打开的用已读出的行（含识别出的文字），其他的在后台读 PDF
export async function docPages(ref, { maxPages = 800, onProgress } = {}) {
  const out = [];
  if (app.doc && app.doc.id === ref.id) {
    const v = app.viewer;
    for (const pg of v.pages.slice(0, maxPages)) {
      out.push(joinLines(await v.pageText(pg.index).catch(() => [])));
      onProgress?.(out.length, v.pages.length);
      if (out.length % 20 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    return out;
  }
  const res = await api(`/api/file?path=${encodeURIComponent(await pathOf(ref))}`, { raw: true });
  const data = new Uint8Array(await res.arrayBuffer());
  const pdf = await pdfjsLib.getDocument({ data, cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', isEvalSupported: false }).promise;
  try {
    for (let i = 1; i <= Math.min(pdf.numPages, maxPages); i++) {
      const tc = await (await pdf.getPage(i)).getTextContent();
      let t = '';
      for (const it of tc.items) t += it.str + (it.hasEOL ? '\n' : '');
      out.push(t.replace(/-\n(?=[a-z])/g, '').replace(/[ \t]+/g, ' ').trim());
      onProgress?.(i, pdf.numPages);
    }
  } finally { pdf.destroy(); }
  return out;
}
