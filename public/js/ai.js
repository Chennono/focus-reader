// 问 AI：流式请求客户端 + 右侧对话面板。
import { $, h, api, toast, joinLines, rafThrottle } from './util.js';
import { S, settings } from './settings.js';
import { bus } from './bus.js';
import { app } from './app.js';
import { setIcon } from './icons.js';
import { setMarkdown } from './markdown.js';
import { relation, contains } from './chatmerge.js';

import { t as __ } from '/js/i18n.js';
// model 形如 "anthropic::claude-opus-5-5"
export async function streamAI({ model, effort, system, messages, maxTokens, signal, onEvent }) {
  const [provider, ...rest] = String(model).split('::');
  const res = await api('/api/ai', { method: 'POST', raw: true, signal, json: { provider, model: rest.join('::'), effort, system, messages, maxTokens } });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).split('\n').find((l) => l.startsWith('data:'));
      buf = buf.slice(i + 2);
      if (line) onEvent(JSON.parse(line.slice(5)));
    }
  }
}

const SUBSCRIPTION_KINDS = ['claude-code', 'codex'];

// 当前选的服务不可用时，改用已登录的订阅（优先 Claude，其次 ChatGPT）；都没登录就用找得到的那个
function pickSubscriptionDefaults(prov) {
  const ready = (id) => prov[id]?.available && prov[id]?.loggedIn;
  const id = ['claude', 'chatgpt'].find(ready) || ['claude', 'chatgpt'].find((x) => prov[x]?.available);
  if (!id) return null;
  if (id === 'claude') return { ai: 'claude::opus', translate: 'claude::haiku' };
  const models = prov.chatgpt.models;
  const light = models.find((m) => /luna|mini|nano/i.test(m)) || models[0];
  return { ai: `chatgpt::${models[0]}`, translate: `chatgpt::${light}` };
}

// 把模型列表填进 <select>
export function fillModelSelect(select, selected) {
  const providers = app.status?.config?.providers || {};
  select.replaceChildren();
  let found = false;
  for (const [id, p] of Object.entries(providers)) {
    if (!p.models.length) continue;
    const note = !p.available ? __('（未配置）') : SUBSCRIPTION_KINDS.includes(p.kind) && !p.loggedIn ? __('（未登录）') : '';
    const group = h('optgroup', { label: p.label + note });
    for (const m of p.models) {
      const value = `${id}::${m}`;
      if (value === selected) found = true;
      group.append(h('option', { value }, m));
    }
    select.append(group);
  }
  if (selected && !found) select.prepend(h('option', { value: selected }, selected.split('::').pop()));
  select.value = selected;
}

export function modelLabel(value) {
  return String(value || '').split('::').pop();
}

// 粗估词元数：中日韩文字约一字一个，其他文字约 3.6 个字符一个（模型的上下文按词元算，不按字数）
const TOKEN_CAP = 180000;
const estTokens = (t) => { const cjk = (t.match(/[　-鿿가-힯＀-￯]/g) || []).length; return cjk + (t.length - cjk) / 3.6; };

// 全文：放得下就整篇发；放不下时完整发送以正在读的地方为中心的一段连续页（靠前的话从第 1 页起），
// 其余每页只发开头几行，并告诉 AI 哪些页不完整（scale < 1：模型说放不下时缩小重试）
async function fullContext(v, scale = 1) {
  const texts = [];
  for (const p of v.pages) texts.push(joinLines(await v.pageText(p.index)));
  const charCap = (S.fullTextLimit || 400000) * scale, tokCap = TOKEN_CAP * scale;
  const unit = (t) => Math.max(t.length / charCap, estTokens(t) / tokCap); // 占预算的比例
  const f = texts.map(unit);
  const n = texts.length, label = (i) => v.pages[i].label;
  const total = f.reduce((a, b) => a + b, 0);
  if (total <= 1) return { text: texts.map((t, i) => __`[第${label(i)}页]\n${t}`).join('\n\n'), cut: null };
  const full = 0.85;
  const cur = Math.min(n - 1, Math.max(0, v.currentPageIndex?.() ?? 0));
  let lo, hi, used;
  const prefix = f.slice(0, cur + 1).reduce((a, b) => a + b, 0);
  if (prefix <= full * 0.6) { lo = 0; hi = cur; used = prefix; } else { lo = hi = cur; used = f[cur]; }
  // 从起点往两边扩（往后两页、往前一页），哪边放不下就停哪边，保持连续
  for (let canF = true, canB = true, turn = 0; canF || canB;) {
    const fwd = canF && (!canB || turn++ % 3 !== 2);
    const k = fwd ? hi + 1 : lo - 1;
    if (k < 0 || k >= n || used + f[k] > full) { if (fwd) canF = false; else canB = false; continue; }
    used += f[k];
    if (fwd) hi = k; else lo = k;
  }
  const others = n - (hi - lo + 1);
  const headLen = Math.max(80, Math.min(600, Math.floor(((1 - used) * 0.9 * charCap) / Math.max(1, others))));
  const parts = texts.map((t, i) => (i >= lo && i <= hi)
    ? __`[第${label(i)}页]\n${t}`
    : __`[第${label(i)}页·只有开头]\n${t.slice(0, headLen)}${t.length > headLen ? '…' : ''}`);
  let out = '', acc = 0;
  for (const part of parts) { const u = unit(part); if (acc + u > 1) break; out += (out ? '\n\n' : '') + part; acc += u; }
  return { text: out, cut: { from: label(lo), to: label(hi), pages: n } };
}

async function docContext(mode, quote, scale = 1) {
  const v = app.viewer;
  if (!v?.pages.length) return { text: '' };
  if (mode === 'page') {
    const page = quote?.page ?? v.currentPageIndex();
    return { text: __`<当前页 第${v.pages[page].label}页>\n${joinLines(await v.pageText(page))}\n</当前页>` };
  }
  if (mode === 'full') {
    const { text, cut } = await fullContext(v, scale);
    const note = cut ? __`\n（这篇太长，放不下全文：第 ${cut.from}–${cut.to} 页是完整的，其他页标着“只有开头”，只有每页开头几行。问到不完整的页时，先根据开头和目录回答并说明哪些是推测；需要细节时，请用户翻到那几页后把上下文换成“当前页”再问，或者选中那段文字再问，或者在设置里调高“全文上下文字数上限”。不要让用户自己粘贴原文。）` : '';
    return { text: __`<文档全文>\n${text}\n</文档全文>${note}`, cut };
  }
  return { text: '' };
}

// 附带的资料（多篇文献、笔记）：放进系统提示，每篇单独标出
async function attachmentsContext(list, scale = 1) {
  if (!list?.length) return '';
  const { docText } = await import('./doctext.js');
  const per = Math.max(20000 * scale, Math.floor(((S.fullTextLimit || 400000) * scale) / Math.max(1, list.filter((x) => x.kind === 'doc' || x.kind === 'file').length)));
  const out = [];
  for (const a of list) {
    if (a.kind === 'file') {
      const t = String(a.text || '');
      out.push(__`<文件 名称="${a.title}">\n${t.slice(0, per)}${t.length > per ? __('\n……（后文已截断）') : ''}\n</文件>`);
    } else if (a.kind === 'note') {
      const n = await api(`/api/notes/${a.id}`).catch(() => null);
      if (n) out.push(__`<笔记 标题="${n.title || __('无标题')}">\n${n.md || ''}\n</笔记>`);
    } else {
      try {
        const t = await docText(a, { limit: per });
        out.push(__`<文献 标题="${a.title}">\n${t.text}${t.truncated ? __('\n……（后文已截断）') : ''}\n</文献>`);
      } catch (e) { out.push(__`<文献 标题="${a.title}">（没能读取：${e.message}）</文献>`); }
    }
  }
  return out.join('\n\n');
}

// 返回 { system, cut }：cut 不为空表示全文放不下，只完整发送了 cut.from–cut.to 页
export async function systemPrompt(mode, quote, attachments, scale = 1) {
  const d = app.doc;
  const meta = d ? `《${d.title}》${d.creators ? `（${d.creators}${d.year ? `, ${d.year}` : ''}）` : ''}` : '';
  const { text: ctx, cut } = await docContext(mode, quote, scale);
  const system = [
    `你是一位严谨、耐心的阅读助手，正在帮助用户精读文档${meta}。`,
    __`- 默认用${S.replyLang || '简体中文'}回答，先直接给出结论，再按需展开。`,
    __('- 解释术语和句子时结合文档语境，指出它在这里的具体含义。'),
    __('- 引用原文时加引号；公式用 LaTeX（行内 $...$，独立成行 $$...$$）。'),
    __('- 文档信息不足时直说，并给出最可能的理解。'),
    S.aiSystem ? `\n${S.aiSystem}` : '',
    ctx ? __`\n以下是文档内容，供回答时参考：\n${ctx}` : '',
    attachments?.length ? __`\n用户另外附上了 ${attachments.length} 份资料（文献、笔记、文件）。回答时综合这些资料：比较、归纳时注明出自哪一份（用标题），资料之间有分歧要指出来。\n${await attachmentsContext(attachments, scale)}` : '',
  ].filter(Boolean).join('\n');
  return { system, cut };
}

// 模型说内容太长、放不下
const TOO_LONG = /prompt is too long|too many tokens|context(?:[ _-]?length| window| limit)|maximum context|exceeds? (?:the )?(?:max|context|token)|input is too long|request too large|太长|超出.{0,6}(?:上下文|长度|限制)/i;

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|tex|bib|ris|xml|ya?ml|log|py|r|rmd|qmd|js|ts|m|do|sql|ini|srt|vtt)$/i;
const OFFICE_EXT = /\.(docx|docm|dotx|pptx|ppsx|xlsx|xlsm|odt|odp|ods|epub|rtf|html?|xhtml|doc|ppt|xls)$/i;
const FILE_ACCEPT = '.pdf,.docx,.pptx,.xlsx,.odt,.odp,.ods,.epub,.rtf,.html,.htm,.txt,.md,.markdown,.csv,.tsv,.json,.tex,.bib,.ris,.xml,.yaml,.yml,.py,.r,.rmd,.qmd,.doc,.ppt,.xls,image/png,image/jpeg,image/webp,image/gif';
async function fileText(f, limit) {
  let text;
  if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
    const { pdfText } = await import('./doctext.js');
    text = (await pdfText(new Uint8Array(await f.arrayBuffer()), { limit })).text;
  } else if (OFFICE_EXT.test(f.name)) {
    text = (await api(`/api/ai/extract?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, headers: { 'content-type': 'application/octet-stream' } })).text;
  } else if (TEXT_EXT.test(f.name) || f.type.startsWith('text/')) {
    const buf = new Uint8Array(await f.arrayBuffer());
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('gb18030').decode(buf); } // 中文 Windows 存的 txt 常是 GBK
  } else throw new Error(__('不支持这种文件（支持 PDF、Word、PPT、Excel、EPUB、TXT、Markdown、CSV 等）'));
  text = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error(__('没有读到文字'));
  return text.length > limit + 2000 ? text.slice(0, limit + 2000) : text;
}

const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const chatTitle = (c) => {
  const m = c.messages.find((x) => x.role === 'user');
  const t = String(m?.display || m?.quote?.text || '').replace(/\s+/g, ' ').trim();
  return t ? (t.length > 36 ? `${t.slice(0, 36)}…` : t) : __('新对话');
};
const when = (t) => {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return __`今天 ${hm}`;
  if (new Date(now - 86400000).toDateString() === d.toDateString()) return __`昨天 ${hm}`;
  return __`${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
};

export class AIPanel {
  constructor() {
    this.panel = $('#aiPanel');
    this.list = $('#aiMessages');
    this.input = $('#aiInput');
    this.quoteEl = $('#aiQuote');
    this.sendBtn = $('#aiSend');
    this.modelSel = $('#aiModel');
    this.effortSel = $('#aiEffort');
    this.contextSel = $('#aiContext');
    this.messages = [];
    this.chats = []; // 这篇文献的所有对话：{ id, created, updated, messages }，最新的在前
    this.chatId = null;
    this.deletedChats = []; // 删掉的对话 id：另一个窗口保存时也不会把它带回来
    this.quote = null;
    this.runs = new Map(); // 正在回答的对话：chatId → { ctrl, docId, docTitle, chat, reply, el }。换文献、换对话都不打断
    this.attachments = []; // 附带的资料：{ kind: 'doc' | 'note' | 'file', id, title, path?, zoteroKey?, zoteroLib?, text?（上传的文件） }
    this.attachEl = h('div.ai-attach');
    this.quoteEl.before(this.attachEl);
    // 图片：选文件、粘贴、拖进来，或者在 PDF 上框一块
    this.images = []; // { media, data, url, name }
    this.imgEl = h('div.ai-imgs');
    this.quoteEl.after(this.imgEl);
    const pick = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', multiple: true, style: { display: 'none' }, onchange: () => { this.addImages([...pick.files]); pick.value = ''; } });
    const pickFile = h('input', { type: 'file', multiple: true, accept: FILE_ACCEPT, style: { display: 'none' }, onchange: () => { this.addFiles([...pickFile.files]); pickFile.value = ''; } });
    const tools = h('div.ai-tools', {},
      h('button.chip.ai-attach-btn', { title: __('把多篇文献或笔记一起交给 AI：比较、综述、解读笔记'), onclick: (e) => this.#attachMenu(e.currentTarget) }, __('＋ 资料')),
      h('button.chip', { title: __('上传图片（也可以直接粘贴 ⌘V，或者把图片拖到这里）'), onclick: () => pick.click() }, __('🖼 图片')),
      h('button.chip', { title: __('上传本地文件：PDF、Word、PPT、Excel、EPUB、TXT、Markdown、CSV 等（也可以直接拖到这里）'), onclick: () => pickFile.click() }, __('📎 文件')),
      h('button.chip', { title: __('在 PDF 上框一块（图表、公式、表格），截下来问 AI'), onclick: () => this.snip() }, __('✂ 截取 PDF 区域')),
      pick, pickFile);
    $('#aiChips').before(tools);
    this.input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); this.addImages(files); }
    });
    this.panel.addEventListener('dragover', (e) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      this.panel.classList.add('drop-img');
    });
    this.panel.addEventListener('dragleave', (e) => { if (!this.panel.contains(e.relatedTarget)) this.panel.classList.remove('drop-img'); });
    this.panel.addEventListener('drop', (e) => {
      this.panel.classList.remove('drop-img');
      const files = [...(e.dataTransfer?.files || [])];
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      this.addFiles(files); // 拖到问 AI 面板上：图片当图片，其他文件取文字交给 AI（拖到 PDF 区域才是打开）
    });

    // 切回这个窗口时，把另一个窗口里新问的合进来
    window.addEventListener('focus', () => this.syncFromServer());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.syncFromServer(); });
    $('#aiClose').onclick = () => this.close();
    $('#aiNew').onclick = () => this.newChat();
    $('#aiHistory').onclick = (e) => this.#historyMenu(e.currentTarget);
    this.sendBtn.onclick = () => (this.runs.has(this.chatId) ? this.stop() : this.send());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(); }
      if (e.key === 'Escape') this.input.blur();
    });
    this.input.addEventListener('input', () => this.#autosize());
    this.modelSel.onchange = () => settings.set('aiModel', this.modelSel.value);
    this.effortSel.onchange = () => settings.set('aiEffort', this.effortSel.value);
    this.contextSel.onchange = () => settings.set('aiContext', this.contextSel.value);
    bus.on('settings', (k) => { if (k === 'quickPrompts') this.renderChips(); });
    bus.on('status', () => this.refreshModels());
    this.effortSel.value = S.aiEffort;
    this.contextSel.value = S.aiContext;
    this.renderChips();
    this.render();
  }

  refreshModels() {
    const prov = app.status?.config?.providers || {};
    const usable = (v) => {
      const p = prov[String(v).split('::')[0]];
      return p?.available && (!SUBSCRIPTION_KINDS.includes(p.kind) || p.loggedIn);
    };
    const fallback = pickSubscriptionDefaults(prov);
    if (fallback) {
      if (!usable(S.aiModel) && usable(fallback.ai)) settings.set('aiModel', fallback.ai);
      if (!usable(S.translateModel) && usable(fallback.translate)) settings.set('translateModel', fallback.translate);
    }
    fillModelSelect(this.modelSel, S.aiModel);
  }

  get isOpen() { return this.panel.classList.contains('open'); }

  open(quote) {
    if (app.notes?.isOpen) app.notes.close(); // 右侧一次只开一个面板
    this.panel.classList.add('open');
    $('#btnAI').classList.add('on');
    if (quote) this.setQuote(quote);
    setTimeout(() => this.input.focus(), 50);
  }

  close() {
    this.panel.classList.remove('open');
    $('#btnAI').classList.remove('on');
  }

  toggle() { this.isOpen ? this.close() : this.open(); }

  setQuote(q) {
    this.quote = q;
    this.quoteEl.classList.toggle('hidden', !q);
    if (!q) return;
    this.quoteEl.replaceChildren(
      h('div', {}, q.text.length > 400 ? q.text.slice(0, 400) + '…' : q.text),
      h('button.icon-btn.small', { title: __('移除引用'), onclick: () => this.setQuote(null), html: '' }),
    );
    setIcon(this.quoteEl.querySelector('button'), 'close');
  }

  // ---------- 图片 ----------
  async addImages(files) {
    for (const f of files.slice(0, 10)) {
      if (this.images.length >= 10) { toast(__('一次最多 10 张图片')); break; }
      try { this.images.push(await prepareImage(f, f.name)); } catch (e) { toast(__`图片读取失败：${e.message}`, { error: true }); }
    }
    this.#renderImages();
    this.input.focus();
  }

  async snip() {
    const { snipRegion } = await import('./snip.js');
    if (!this.isOpen) this.open();
    const r = await snipRegion();
    if (!r) return;
    const im = await prepareImage(r.blob, __`第 ${r.label} 页截图`);
    im.page = r.page;
    this.images.push(im);
    this.#renderImages();
    if (!this.input.value.trim()) this.input.placeholder = __('问问这块内容，比如“解释这张图”“这个公式什么意思”');
    this.input.focus();
  }

  // 本地文件：图片走图片，其他的读出文字作为资料
  async addFiles(files) {
    const imgs = files.filter((f) => /^image\/(png|jpeg|webp|gif)$/.test(f.type));
    if (imgs.length) this.addImages(imgs);
    for (const f of files.filter((x) => !imgs.includes(x))) {
      if (f.size > 100 * 1024 * 1024) { toast(__`“${f.name}”太大了（超过 100 MB）`, { error: true }); continue; }
      const chip = { kind: 'file', id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, title: f.name, loading: true, text: '' };
      this.attachments.push(chip);
      this.#renderAttach();
      try {
        chip.text = await fileText(f, S.fullTextLimit || 400000);
        delete chip.loading;
      } catch (e) {
        this.attachments = this.attachments.filter((x) => x !== chip);
        toast(`“${f.name}”：${e.message}`, { error: true, timeout: 7000 });
      }
      this.#renderAttach();
    }
  }

  #renderImages() {
    this.imgEl.replaceChildren(...this.images.map((im) => h('span.ai-img', { title: im.name || '' },
      h('img', { src: im.url, alt: im.name || __('图片') }),
      h('button', { title: __('移除'), onclick: () => { this.images = this.images.filter((x) => x !== im); this.#renderImages(); } }, '×'))));
  }

  // ---------- 附带资料 ----------
  async #attachMenu(anchor) {
    const { dialog } = await import('./localfiles.js');
    const { library } = await import('./library.js');
    await library.ready;
    const [recent, notes] = await Promise.all([api('/api/recent').catch(() => []), api('/api/notes').catch(() => [])]);
    const docs = new Map();
    if (app.doc) docs.set(app.doc.id, { kind: 'doc', id: app.doc.id, title: app.doc.title, path: app.doc.path, zoteroKey: app.doc.zotero?.key, zoteroLib: app.doc.zotero?.lib });
    for (const r of recent) if (!docs.has(r.id)) docs.set(r.id, { kind: 'doc', id: r.id, title: r.title, path: r.path, zoteroKey: r.zoteroKey, zoteroLib: r.zoteroLib });
    for (const [id, d] of Object.entries(library.data.docs || {})) if (!docs.has(id)) docs.set(id, { kind: 'doc', id, title: d.title, path: d.path, zoteroKey: d.zoteroKey, zoteroLib: d.zoteroLib });
    const chosen = new Map(this.attachments.map((a) => [`${a.kind}:${a.id}`, a]));
    const filter = h('input.cite-input', { placeholder: __('筛选文献和笔记') });
    const listBox = h('div.ai-pick-list');
    const row = (a, sub) => {
      const k = `${a.kind}:${a.id}`;
      const cb = h('input', { type: 'checkbox', checked: chosen.has(k), onchange: () => { cb.checked ? chosen.set(k, a) : chosen.delete(k); } });
      return h('label.ai-pick', { 'data-q': `${a.title} ${sub || ''}`.toLowerCase() }, cb, h('span.ai-pick-kind', {}, a.kind === 'note' ? __('笔记') : __('文献')), h('span.ai-pick-title', {}, a.title || __('（无标题）')), sub ? h('span.muted.small-text', {}, sub) : null);
    };
    // 分类：一次勾上整个分类里的文献
    const catBtns = library.categories.slice(0, 30).map((c) => h('button.chip', {
      onclick: () => {
        const walk = (pid) => library.childNodes(pid).forEach((n) => { if (n.kind === 'doc') { const d = docs.get(n.ref) || { kind: 'doc', id: n.ref, ...library.data.docs[n.ref] }; chosen.set(`doc:${n.ref}`, { ...d, kind: 'doc', id: n.ref }); } if (n.kind === 'note') { const nt = notes.find((x) => x.id === n.ref); if (nt) chosen.set(`note:${nt.id}`, { kind: 'note', id: nt.id, title: nt.title }); } walk(n.id); });
        walk(library.catNode(c.id)?.id);
        draw();
      },
    }, `＋ ${c.name}`));
    const draw = () => {
      const q = filter.value.trim().toLowerCase();
      const rows = [...[...docs.values()].map((d) => row(d, d.id === app.doc?.id ? __('当前文献') : '')), ...notes.map((n) => row({ kind: 'note', id: n.id, title: n.title || n.excerpt?.slice(0, 30) }, ''))];
      listBox.replaceChildren(...rows.filter((r) => !q || r.dataset.q.includes(q)));
    };
    filter.addEventListener('input', draw);
    draw();
    const body = h('div.cite-form', {}, filter, catBtns.length ? h('div.db-buttons', {}, h('span.muted.small-text', {}, __('按分类添加：')), ...catBtns) : null, listBox,
      h('div.muted.small-text', {}, __('勾选的文献会读出全文（每篇按“全文上下文字数上限”平均分配），笔记带上全部内容。资料越多回答越慢、用量越大。')));
    const d = dialog(__('给 AI 的资料'), body, [[__('取消')], [__('确定'), () => { this.attachments = [...chosen.values()]; this.#renderAttach(); return true; }, true]]);
    d.box.classList.add('lf-dialog-wide');
  }

  #renderAttach() {
    this.attachEl.replaceChildren(...this.attachments.map((a) => h(`span.ai-att${a.loading ? '.loading' : ''}`, { title: a.loading ? __`正在读取 ${a.title}…` : a.kind === 'file' ? __`${a.title}（${a.text.length.toLocaleString()} 字）` : a.title }, a.kind === 'note' ? '📝 ' : a.kind === 'file' ? '📎 ' : '📄 ', (a.title || '').slice(0, 24), a.loading ? '…' : '',
      h('button', { title: __('移除'), onclick: () => { this.attachments = this.attachments.filter((x) => x !== a); this.#renderAttach(); } }, '×'))));
    if (this.attachments.length > 1) {
      this.attachEl.append(...[__('比较这些资料的观点和方法'), __('写一段文献综述'), __('找出它们的共同点和分歧')].map((p) => h('button.chip', { onclick: () => this.send(p) }, p)));
    } else if (this.attachments.length === 1 && this.attachments[0].kind === 'file' && !this.attachments[0].loading) {
      this.attachEl.append(...[__('总结这份文件的要点'), __('这份文件和当前文献有什么关系')].map((p) => h('button.chip', { onclick: () => this.send(p) }, p)));
    } else if (this.attachments.length === 1 && this.attachments[0].kind === 'note') {
      this.attachEl.append(...[__('解读这条笔记，指出逻辑漏洞'), __('帮我把笔记整理成提纲')].map((p) => h('button.chip', { onclick: () => this.send(p) }, p)));
    }
  }

  renderChips() {
    const box = $('#aiChips');
    box.replaceChildren(...String(S.quickPrompts || '').split('\n').map((s) => s.trim()).filter(Boolean)
      .map((p) => h('button.chip', { onclick: () => this.send(p) }, p)));
  }

  #autosize() {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(160, this.input.scrollHeight)}px`;
  }

  // chats：保存的所有对话；legacy：旧版本只存一个对话（state.chat）
  load(chats, chatId, legacy, legacyTime, deleted) {
    this.deletedChats = Array.isArray(deleted) ? deleted.slice(-300) : [];
    let list = Array.isArray(chats) ? chats.filter((c) => c && Array.isArray(c.messages)) : [];
    if (!list.length && Array.isArray(legacy) && legacy.length) list = [{ id: newId(), created: legacyTime || Date.now(), updated: legacyTime || Date.now(), messages: legacy }];
    // 这篇有还在回答的对话（问完切走又切回来）：用正在写的那份，不用存下的半截
    for (const r of this.runs.values()) {
      if (r.docId !== app.doc?.id) continue;
      const i = list.findIndex((c) => c.id === r.chat.id);
      if (i >= 0) list[i] = r.chat; else list.unshift(r.chat);
    }
    this.chats = list;
    let cur = list.find((c) => c.id === chatId) || list[0];
    if (!cur) { cur = { id: newId(), created: Date.now(), updated: Date.now(), messages: [] }; this.chats.unshift(cur); }
    this.#use(cur);
    this.setQuote(null);
  }

  #use(chat) {
    this.chatId = chat.id;
    this.messages = chat.messages;
    this.render();
    this.#updateSend();
  }

  #updateSend() {
    const busy = this.runs.has(this.chatId);
    this.sendBtn.classList.toggle('stop', busy);
    setIcon(this.sendBtn, busy ? 'stop' : 'send');
  }

  // 开新对话：当前的对话保留在历史里；当前本来就是空的就不重复建
  newChat() {
    const cur = this.chats.find((c) => c.id === this.chatId);
    if (cur && !cur.messages.length) { this.input.focus(); return; }
    const chat = { id: newId(), created: Date.now(), updated: Date.now(), messages: [] };
    this.chats.unshift(chat);
    this.#use(chat);
    bus.emit('chat:change');
    this.input.focus();
  }

  switchTo(id) {
    const chat = this.chats.find((c) => c.id === id);
    if (!chat || chat.id === this.chatId) return;
    this.#use(chat);
    bus.emit('chat:change');
  }

  deleteChat(id) {
    const i = this.chats.findIndex((c) => c.id === id);
    if (i < 0) return;
    this.runs.get(id)?.ctrl.abort();
    this.chats.splice(i, 1);
    this.deletedChats.push(id);
    if (id === this.chatId) {
      const next = this.chats[0] || { id: newId(), created: Date.now(), updated: Date.now(), messages: [] };
      if (!this.chats.length) this.chats.push(next);
      this.#use(next);
    }
    bus.emit('chat:change');
  }

  // 存进阅读状态：空对话（除了当前这个）不存，最多 30 个，每个最多 80 条
  serialize() {
    const chats = this.chats
      .filter((c) => c.messages.length || c.id === this.chatId)
      .slice(0, 30)
      .map((c) => ({ id: c.id, created: c.created, updated: c.updated, messages: c.messages.slice(-80) }));
    return { chats, chatId: this.chatId, deletedChats: this.deletedChats.slice(-300) };
  }

  // 把别的窗口存下的对话合进来：新对话加进历史；别处接着问过的（同样的开头、更长）换成更长的；
  // 两边问了不同的问题时，这边的保持不动，服务器上已经把另一段另存成一个对话，这里也加进来
  async syncFromServer() {
    const d = app.doc;
    const busy = () => [...this.runs.values()].some((r) => r.docId === d?.id);
    if (!d || busy()) return; // 正在回答：等它答完
    let st;
    try { st = await api(`/api/state?id=${encodeURIComponent(d.id)}`); } catch { return; }
    if (app.doc !== d || busy() || !Array.isArray(st?.chats)) return;
    const del = new Set([...(st.deletedChats || []), ...this.deletedChats]);
    this.deletedChats = [...del].slice(-300);
    let changed = false, reRender = false;
    // 别的窗口删掉的
    const keep = this.chats.filter((c) => !(del.has(c.id) || del.has(String(c.id).split('~')[0])) || c.id === this.chatId);
    if (keep.length !== this.chats.length) { this.chats = keep; changed = true; }
    for (const sc of st.chats) {
      if (!sc || !Array.isArray(sc.messages)) continue;
      const mine = this.chats.find((c) => c.id === sc.id);
      if (!mine) {
        if (this.chats.some((c) => contains(c, sc))) continue; // 其实就是这边的某段
        this.chats.push(sc);
        changed = true;
        continue;
      }
      if (relation(mine.messages, sc.messages) === 'shorter') {
        mine.messages.splice(0, mine.messages.length, ...sc.messages);
        mine.updated = Math.max(mine.updated || 0, sc.updated || 0);
        if (mine.id === this.chatId) reRender = true;
        changed = true;
      }
    }
    if (!changed) return;
    this.chats.sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0));
    if (reRender) this.render();
  }

  async #historyMenu(anchor) {
    await this.syncFromServer();
    document.querySelectorAll('.pop-menu.ai-hist').forEach((m) => m.remove());
    const menu = h('div.pop-menu.ai-hist');
    const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); };
    const outside = (ev) => { if (!menu.contains(ev.target) && ev.target !== anchor) close(); };
    const draw = () => {
      const used = this.chats.filter((c) => c.messages.length || c.id === this.chatId);
      const rows = used.map((c) => h(`div.ai-hist-row${c.id === this.chatId ? '.on' : ''}`, {},
        h('button.pop-item.ai-hist-item', { onclick: () => { close(); this.switchTo(c.id); } },
          h('span.ai-hist-title', {}, chatTitle(c)),
          h('span.ai-hist-meta', {}, __`${when(c.updated || c.created)} · ${c.messages.filter((m) => m.role === 'user').length} 问`)),
        h('button.icon-btn.small.ai-hist-del', { title: __('删除这个对话'), onclick: (e) => {
          e.stopPropagation();
          if (c.messages.length && !confirm(__`删除对话“${chatTitle(c)}”？`)) return;
          this.deleteChat(c.id);
          draw();
        } }, '×')));
      menu.replaceChildren(
        h('button.pop-item', { onclick: () => { close(); this.newChat(); } }, __('＋ 新对话')),
        h('div.ai-hist-h', {}, __('这篇文献的对话')),
        ...rows);
    };
    draw();
    document.body.append(menu);
    const r = anchor.getBoundingClientRect();
    Object.assign(menu.style, { left: `${Math.max(8, Math.min(r.right - 280, window.innerWidth - 300))}px`, top: `${r.bottom + 4}px`, width: '280px' });
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  }

  render() {
    this.list.replaceChildren();
    if (!this.messages.length) {
      this.list.append(h('div.ai-empty', { html: __('选中文字后点 <b>问 AI</b>，原文会自动带过来。<br>也可以直接提问关于这篇文档的问题。') }));
      return;
    }
    const run = this.runs.get(this.chatId);
    for (const m of this.messages) {
      if (run && m === run.reply) { run.el = h('div.msg.assistant'); this.#fillAssistant(run.el, m, true); this.list.append(run.el); }
      else this.list.append(this.#bubble(m));
    }
    this.list.scrollTop = this.list.scrollHeight;
  }

  #bubble(m) {
    if (m.role === 'user') {
      return h('div.msg.user', {},
        m.attached?.length ? h('div.quote', {}, __`附带资料：${m.attached.join('；')}`) : null,
        m.images?.length ? h('div.msg-imgs', {}, m.images.map((im) => h('img', { src: `data:${im.media};base64,${im.data}`, alt: im.name || __('图片'), title: __('点击查看大图'), onclick: (e) => window.open(e.currentTarget.src, '_blank') }))) : null,
        m.quote ? h('div.quote', {}, m.quote.text) : null,
        m.display || m.content);
    }
    const el = h('div.msg.assistant');
    this.#fillAssistant(el, m);
    return el;
  }

  #fillAssistant(el, m, streaming = false) {
    el.replaceChildren();
    for (const info of m.info || []) el.append(h('div.info', {}, info));
    if (m.thinking) {
      const d = h('details.thinking', { open: streaming && !m.content }, h('summary', {}, streaming && !m.content ? __('思考中…') : __('思考过程')), h('div.body', {}, m.thinking));
      el.append(d);
    }
    const body = h('div.md');
    setMarkdown(body, m.content || '');
    if (streaming) body.classList.add('typing');
    el.append(body);
    if (m.error) el.append(h('div.msg.error', {}, m.error));
    if (m.model && !streaming) el.append(h('div.meta', {}, modelLabel(m.model)));
  }

  // 停掉当前对话正在生成的回答（其他对话、其他文献里的不受影响）
  stop() {
    this.runs.get(this.chatId)?.ctrl.abort();
  }

  async send(text = this.input.value) {
    const question = text.trim();
    const images = this.images.map(({ media, data, name }) => ({ media, data, name }));
    if (!question && !this.quote && !images.length) return;
    if (this.attachments.some((a) => a.loading)) { toast(__('文件还在读取，稍等一下再发送')); return; }
    if (this.runs.has(this.chatId)) this.stop();
    const quote = this.quote;
    const mode = S.aiContext;
    let content = '';
    if (quote) {
      const pageLabel = app.viewer.pages[quote.page]?.label ?? quote.page + 1;
      content += __`【选中的原文】（第 ${pageLabel} 页）\n${quote.text}\n\n`;
      if (quote.context && mode === 'selection') content += __`【原文上下文】\n${quote.context}\n\n`;
    }
    const fallback = images.length ? (images.length > 1 ? __('请看这几张图片。') : __('请看这张图片，解释一下。')) : __('请解释这段内容。');
    content += __`【我的问题】\n${question || fallback}`;
    const attachments = [...this.attachments];
    const userMsg = { role: 'user', content, display: question || fallback, quote: quote && { text: quote.text, page: quote.page }, attached: attachments.map((a) => a.title), images: images.length ? images : undefined };
    this.images = [];
    this.#renderImages();
    this.messages.push(userMsg);
    { const cur = this.chats.find((c) => c.id === this.chatId); if (cur) { cur.updated = Date.now(); this.chats.splice(this.chats.indexOf(cur), 1); this.chats.unshift(cur); } }
    this.input.value = '';
    this.#autosize();
    this.setQuote(null);

    const reply = { role: 'assistant', content: '', thinking: '', model: S.aiModel, info: [] };
    const msgs = this.messages;
    msgs.push(reply);
    const chat = this.chats.find((c) => c.id === this.chatId) || { id: this.chatId, created: Date.now(), messages: msgs };
    const doc = app.doc;
    if (this.list.querySelector('.ai-empty')) this.list.replaceChildren();
    this.list.append(this.#bubble(userMsg));
    const ctrl = new AbortController();
    const run = { ctrl, docId: doc?.id, docTitle: doc?.title, chat, reply, el: h('div.msg.assistant') };
    this.list.append(run.el);
    this.runs.get(chat.id)?.ctrl.abort();
    this.runs.set(chat.id, run);
    this.#updateSend();
    // 只在这段对话正显示着时画；切走了就只记在 reply 里，切回来时 render() 会接上
    const paint = rafThrottle(() => {
      if (!run.el?.isConnected) return;
      const nearBottom = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 80;
      this.#fillAssistant(run.el, reply, true);
      if (nearBottom) this.list.scrollTop = this.list.scrollHeight;
    });
    paint();

    try {
      const reading = __`正在读取 ${attachments.length} 份资料…`;
      let cutInfo = null;
      if (attachments.length) { reply.info.push(reading); paint(); }
      const history = msgs.slice(0, -1)
        .filter((m) => m.content && !m.error)
        .map((m) => ({ role: m.role, content: m.content, ...(m.images?.length ? { images: m.images.map(({ media, data }) => ({ media, data })) } : {}) }));
      // 模型说放不下：缩小全文重试（最多两次）
      for (let scale = 1, tries = 0; ; tries++) {
        const { system, cut } = await systemPrompt(mode, quote, attachments, scale);
        if (app.doc !== doc) throw new Error(__('还没读完这篇的内容就换了文献，回到这篇再问一次'));
        reply.info = reply.info.filter((x) => x !== reading && x !== cutInfo);
        cutInfo = cut && __`全文太长，放不下：第 ${cut.from}–${cut.to} 页完整发送，其他页只发了开头几行。想问后面的细节，可以翻到那里选“当前页”或选中文字再问，也可以在设置里调高“全文上下文字数上限”。`;
        if (cutInfo) reply.info.push(cutInfo);
        paint();
        reply.error = undefined;
        await streamAI({
          model: S.aiModel, effort: S.aiEffort, system, messages: history, signal: ctrl.signal,
          onEvent: (ev) => {
            if (ev.type === 'text') reply.content += ev.text;
            else if (ev.type === 'thinking') reply.thinking += ev.text;
            else if (ev.type === 'info') reply.info.push(ev.text);
            else if (ev.type === 'refusal' || ev.type === 'error') reply.error = ev.text;
            else if (ev.type === 'done') reply.model = `${S.aiModel.split('::')[0]}::${ev.model || modelLabel(S.aiModel)}`;
            paint();
          },
        }).catch((e) => { if (e.name === 'AbortError') throw e; reply.error = e.message; });
        if (!(reply.error && !reply.content && TOO_LONG.test(reply.error) && (mode === 'full' || attachments.length) && tries < 2)) break;
        scale /= 2;
      }
    } catch (e) {
      if (e.name !== 'AbortError') reply.error = e.message;
    } finally {
      if (this.runs.get(chat.id) === run) this.runs.delete(chat.id);
      if (this.chatId === chat.id) this.#updateSend();
      if (!reply.content && !reply.error) reply.error = __('（已停止）');
      if (run.el?.isConnected) requestAnimationFrame(() => this.#fillAssistant(run.el, reply));
      chat.updated = Date.now();
      if (app.doc?.id === run.docId) bus.emit('chat:change');
      else if (run.docId) {
        // 已经换到别的文献：直接存进那篇的对话，并提示一下
        api(`/api/state/chat?id=${encodeURIComponent(run.docId)}`, { method: 'PATCH', json: { chat: { id: chat.id, created: chat.created, updated: chat.updated, messages: chat.messages.slice(-80) } } }).catch(() => {});
        if (reply.error !== __('（已停止）')) {
          toast(reply.error ? __`《${run.docTitle}》的问 AI 出错了` : __`《${run.docTitle}》的问 AI 已经答完`, {
            timeout: 8000, error: !!reply.error,
            action: { label: __('回去看'), run: () => import('./library.js').then((m) => m.openDocById(run.docId)).then(() => this.open?.()) },
          });
        }
      }
    }
  }
}

// 图片压缩：长边最多 1600 像素；截图类的 PNG 不大就保留 PNG（文字更清楚），其余转成 JPEG
async function prepareImage(blob, name = '') {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) throw new Error(__('只支持 PNG、JPEG、WebP、GIF 图片'));
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  let out = blob;
  if (k < 1 || blob.size > 1.2 * 1024 * 1024 || blob.type === 'image/gif') {
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const png = await new Promise((r) => c.toBlob(r, 'image/png'));
    out = png && png.size < 900 * 1024 ? png : await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
  }
  bmp.close?.();
  const data = await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1]);
    fr.onerror = () => reject(new Error(__('读取失败')));
    fr.readAsDataURL(out);
  });
  return { media: out.type, data, url: URL.createObjectURL(out), name };
}
