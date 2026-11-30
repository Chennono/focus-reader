// 界面语言：中文（原文）、English、Français。
// 代码里的界面文字照常用中文写，外面包一层 t()：t('保存')，模板文字用 t`共 ${n} 篇`。
// 中文界面直接返回原文；英文 / 法文从 /i18n/en.json、/i18n/fr.json 查（键是中文原文，模板里的 ${…} 写成 {0}、{1}……）。
// 每台设备第一次打开时让用户选语言（电脑和手机各选各的），之后在设置里可以改。
const KEY = 'fr.lang';
export const LANGS = [['zh', '中文'], ['en', 'English'], ['fr', 'Français']];
// 翻译目标 / AI 回答语言的默认值跟着界面语言
export const LANG_NAMES = { zh: '简体中文', en: 'English', fr: 'Français' };

const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const guess = () => { const l = (navigator.language || '').toLowerCase(); return l.startsWith('fr') ? 'fr' : l.startsWith('zh') ? 'zh' : 'en'; };

// 第一次打开：全屏选语言，选好之前不加载界面
function pick() {
  return new Promise((resolve) => {
    const g = guess();
    const css = `.lang-pick{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:#f5f5f7;font:16px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;color:#1d1d1f}
@media (prefers-color-scheme:dark){.lang-pick{background:#1c1c1e;color:#f2f2f2}.lang-pick button{background:#2c2c2e;color:#f2f2f2;border-color:#3a3a3c}}
.lang-pick .box{text-align:center;padding:24px;max-width:360px;width:100%}
.lang-pick h1{font-size:22px;margin:0 0 6px}.lang-pick p{margin:0 0 22px;opacity:.65;font-size:14px;line-height:1.6}
.lang-pick button{display:block;width:100%;margin:10px 0;padding:14px;border-radius:14px;border:1px solid #d2d2d7;background:#fff;font-size:17px;cursor:pointer}
.lang-pick button.g{border-color:#f08c2e;box-shadow:0 0 0 2px rgba(240,140,46,.25)}`;
    const wrap = document.createElement('div');
    wrap.className = 'lang-pick';
    wrap.innerHTML = `<style>${css}</style><div class="box"><h1>Focus Reader</h1><p>选择界面语言 · Choose your language · Choisissez la langue</p></div>`;
    const box = wrap.querySelector('.box');
    for (const [code, name] of LANGS) {
      const b = document.createElement('button');
      b.textContent = name;
      if (code === g) b.className = 'g';
      b.onclick = () => { try { localStorage.setItem(KEY, code); } catch {} wrap.remove(); resolve(code); };
      box.append(b);
    }
    (document.body || document.documentElement).append(wrap);
  });
}

let code = stored();
if (!LANGS.some(([c]) => c === code)) code = await pick();
export const lang = code;
document.documentElement.lang = { zh: 'zh-CN', en: 'en', fr: 'fr' }[lang];

let dict = {};
if (lang !== 'zh') {
  try { dict = await (await fetch(`/i18n/${lang}.json`, { cache: 'no-cache' })).json(); }
  catch { try { dict = await (await fetch(`/i18n/${lang}.json`)).json(); } catch { dict = {}; } }
}

const fill = (s, vals) => s.replace(/\{(\d+)\}/g, (m, i) => (vals[i] === undefined ? m : vals[i]));
// t('文字') 或 t`带 ${变量} 的文字`
export function t(s, ...vals) {
  if (Array.isArray(s) && s.raw) {
    const key = s.reduce((a, part, i) => a + (i ? `{${i - 1}}` : '') + part, '');
    const out = lang === 'zh' ? key : (dict[key] ?? key);
    return fill(out, vals);
  }
  if (lang === 'zh' || typeof s !== 'string') return s;
  return dict[s] ?? s;
}

// 服务器或别处传来的、已经拼好的中文（比如错误信息）：先整句查，再按模板（{0}）匹配
let templates = null;
export function tr(s) {
  if (lang === 'zh' || typeof s !== 'string' || !/[㐀-鿿]/.test(s)) return s;
  if (dict[s]) return dict[s];
  templates ??= Object.keys(dict).filter((k) => /\{\d+\}/.test(k)).map((k) => {
    const parts = k.split(/(\{\d+\})/);
    const idx = [];
    const re = parts.map((p) => { const m = /^\{(\d+)\}$/.exec(p); if (m) { idx.push(Number(m[1])); return '([\\s\\S]*?)'; } return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('');
    return { re: new RegExp(`^${re}$`), idx, k };
  });
  for (const { re, idx, k } of templates) {
    const m = re.exec(s);
    if (m) { const vals = []; idx.forEach((n, j) => { vals[n] = tr(m[j + 1]); }); return fill(dict[k], vals); }
  }
  return s;
}

// index.html 里写死的文字和提示（title / placeholder / aria-label）
export function translateStatic(root = document.body) {
  if (lang === 'zh') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const v = n.nodeValue.trim();
    if (v && /[㐀-鿿]/.test(v) && dict[v]) n.nodeValue = n.nodeValue.replace(v, dict[v]);
  }
  for (const el of root.querySelectorAll('[title],[placeholder],[aria-label]')) {
    for (const a of ['title', 'placeholder', 'aria-label']) { const v = el.getAttribute(a); if (v && dict[v]) el.setAttribute(a, dict[v]); }
  }
  if (dict[document.title]) document.title = dict[document.title];
}

export function setLang(c) {
  try { localStorage.setItem(KEY, c); } catch {}
  location.reload();
}
