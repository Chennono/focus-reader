// 服务器发给界面的文字（错误信息、状态说明……）也跟着界面语言走。
// 浏览器每个请求都带 x-reader-lang；处理请求时用 withLang() 包起来，里面的 t() 就按那个语言翻译。
// 翻译表和界面共用 public/i18n/en.json、fr.json（键是中文原文，模板里的 ${…} 写成 {0}、{1}……）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public', 'i18n');
const store = new AsyncLocalStorage();
const dicts = {};
function dict(lang) {
  if (lang === 'zh') return null;
  if (!(lang in dicts)) { try { dicts[lang] = JSON.parse(fs.readFileSync(path.join(DIR, `${lang}.json`), 'utf8')); } catch { dicts[lang] = {}; } }
  return dicts[lang];
}

// 请求的语言：x-reader-lang，没有就看浏览器的 Accept-Language
export function langOf(req) {
  const h = String(req.headers['x-reader-lang'] || '').toLowerCase();
  if (['zh', 'en', 'fr'].includes(h)) return h;
  const al = String(req.headers['accept-language'] || '').toLowerCase();
  return al.startsWith('fr') ? 'fr' : al.startsWith('en') ? 'en' : 'zh';
}
export const withLang = (lang, fn) => store.run({ lang }, fn);
export const curLang = () => store.getStore()?.lang || 'zh';

const fill = (s, vals) => s.replace(/\{(\d+)\}/g, (m, i) => (vals[i] === undefined ? m : vals[i]));
export function t(s, ...vals) {
  const d = dict(curLang());
  if (Array.isArray(s) && s.raw) {
    const key = s.reduce((a, part, i) => a + (i ? `{${i - 1}}` : '') + part, '');
    return fill(d?.[key] ?? key, vals);
  }
  return typeof s === 'string' && d ? (d[s] ?? s) : s;
}
