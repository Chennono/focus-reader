// 选区菜单、长按取词、翻译卡片，以及阅读区里的点击（切换当前行 / 打开标注 / 放置便签）。
import { $, h, toast, joinLines, placePopover } from './util.js';
import { icon } from './icons.js';
import { S } from './settings.js';
import { app, COLORS } from './app.js';
import { showCard, hideCard } from './card.js';
import { streamAI, modelLabel } from './ai.js';
import { setMarkdown } from './markdown.js';
import { speak, stopSpeaking } from './speech.js';
import { colorTitle } from './annotations.js';

import { t as __ } from '/js/i18n.js';
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] || 0; };

export class SelectionUI {
  constructor(viewer) {
    this.viewer = viewer;
    this.menu = $('#selMenu');
    this.actions = []; // 扩展注册的菜单项
    this.cache = new Map();
    this.press = null;

    const sc = viewer.scroller;
    sc.addEventListener('pointerdown', (e) => this.#down(e));
    window.addEventListener('pointermove', (e) => this.#move(e), { passive: true });
    window.addEventListener('pointerup', (e) => this.#up(e));
    sc.addEventListener('scroll', () => this.hideMenu(), { passive: true });
    // 右键：打开标记栏。有选区就针对选区，没有就选中鼠标下的词；点在已有标注上则打开它的编辑卡片
    sc.addEventListener('contextmenu', (e) => this.#contextMenu(e));
    this.menu.addEventListener('pointerdown', (e) => e.preventDefault()); // 点菜单不丢选区
    document.addEventListener('pointerdown', (e) => {
      if (!this.menu.contains(e.target) && !$('#card').contains(e.target)) {
        this.hideMenu();
        if (!e.target.closest('.note-pin, .comment-dot')) hideCard();
      }
    }, true);
    document.addEventListener('selectionchange', () => {
      if (!this.menu.classList.contains('hidden') && window.getSelection().isCollapsed) this.hideMenu();
    });
  }

  addAction(action) { this.actions.push(action); }

  // ---------- 指针 ----------

  #down(e) {
    if (e.button !== 0) return;
    const inText = e.target.closest('.textLayer');
    this.press = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, long: false, target: e.target };
    if (inText) {
      inText.classList.add('selecting');
      document.body.classList.add('selecting');
      clearTimeout(this.longTimer);
      this.longTimer = setTimeout(() => this.#longPress(e.clientX, e.clientY), S.longPressMs);
    }
  }

  #move(e) {
    if (!this.press) return;
    if (Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > 5) {
      this.press.moved = true;
      clearTimeout(this.longTimer);
    }
  }

  #up(e) {
    clearTimeout(this.longTimer);
    for (const el of document.querySelectorAll('.textLayer.selecting')) el.classList.remove('selecting');
    document.body.classList.remove('selecting');
    const press = this.press;
    this.press = null;
    if (!press || e.button !== 0) return;
    if (press.long) { if (this.longRange) this.#restoreRange(this.longRange); return; }
    setTimeout(() => {
      const info = this.info();
      if (info) {
        if (S.pauseOnSelect) app.focus.pause();
        if (S.autoMenu) this.showMenu(info);
        return;
      }
      if (!press.moved && this.viewer.scroller.contains(press.target)) this.#click(press);
    }, 0);
  }

  async #click(press) {
    const t = press.target;
    if (t.closest('a, .note-pin, .comment-dot')) return;
    const p = this.viewer.pageAtClient(press.x, press.y);
    if (!p) return;
    const pt = this.viewer.clientToBase(p, press.x, press.y);
    if (document.getElementById('app').classList.contains('note-mode')) {
      const a = app.annots.createNote(p.index, pt.x, pt.y);
      app.setNoteMode(false);
      app.annots.openEditor(a.id, { left: press.x, right: press.x, top: press.y, bottom: press.y + 10 }, { focusComment: true });
      return;
    }
    const hit = app.annots.hitTest(p.index, pt.x, pt.y);
    if (app.focus.on) await app.focus.setLineAtClient(press.x, press.y);
    if (hit) app.annots.openEditor(hit.id, { left: press.x - 20, right: press.x + 20, top: press.y - 12, bottom: press.y + 12 });
  }

  #longPress(x, y) {
    if (!this.press || this.press.moved) return;
    this.press.long = true;
    const sel = window.getSelection();
    if (sel.isCollapsed || !sel.toString().trim()) {
      const range = wordRangeAt(x, y);
      if (!range) return;
      sel.removeAllRanges();
      sel.addRange(range);
      this.longRange = range;
    } else this.longRange = sel.getRangeAt(0).cloneRange();
    if (S.pauseOnSelect) app.focus.pause();
    const info = this.info();
    if (info) this.showMenu(info);
  }

  #contextMenu(e) {
    if (!e.target.closest('.page') || e.target.closest('a')) return;
    e.preventDefault();
    const sel = window.getSelection();
    let info = this.info();
    const inside = info && [...sel.getRangeAt(0).getClientRects()].some((r) => e.clientX >= r.left - 4 && e.clientX <= r.right + 4 && e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4);
    if (!inside) {
      const p = this.viewer.pageAtClient(e.clientX, e.clientY);
      if (p) {
        const pt = this.viewer.clientToBase(p, e.clientX, e.clientY);
        const hit = app.annots.hitTest(p.index, pt.x, pt.y);
        if (hit) { sel.removeAllRanges(); app.annots.openEditor(hit.id, { left: e.clientX - 20, right: e.clientX + 20, top: e.clientY - 12, bottom: e.clientY + 12 }); return; }
      }
      const range = wordRangeAt(e.clientX, e.clientY);
      if (!range) { this.hideMenu(); return; }
      sel.removeAllRanges();
      sel.addRange(range);
      info = this.info();
    }
    if (!info) return;
    if (S.pauseOnSelect) app.focus.pause();
    this.showMenu(info);
  }

  #restoreRange(range) {
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    this.longRange = null;
  }

  // ---------- 选区信息 ----------

  info() {
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!this.viewer.container.contains(range.commonAncestorContainer)) return null;
    const text = sel.toString().replace(/([A-Za-z])-\s*\n\s*([a-z])/g, '$1$2').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    let rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
    const mh = median(rects.map((r) => r.height));
    rects = rects.filter((r) => r.height < mh * 2.5);
    if (!rects.length) return null;

    const groups = new Map();
    for (const r of rects) {
      const p = this.viewer.pageAtClient(r.left + r.width / 2, r.top + r.height / 2);
      if (!p) continue;
      const a = this.viewer.clientToBase(p, r.left, r.top), b = this.viewer.clientToBase(p, r.right, r.bottom);
      if (!groups.has(p.index)) groups.set(p.index, []);
      groups.get(p.index).push([a.x, a.y, b.x, b.y]);
    }
    const pages = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([page, rs]) => ({ page, rects: mergeRects(rs, this.viewer.pages[page].lines) }));
    if (!pages.length) return null;
    const first = rects[0], last = rects[rects.length - 1];
    const anchor = {
      left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(first.top, ...rects.slice(0, 3).map((r) => r.top)), bottom: Math.max(last.bottom, ...rects.slice(-3).map((r) => r.bottom)),
    };
    return { text, pages, page: pages[0].page, anchor, context: this.#context(pages) };
  }

  #context(pages) {
    const N = S.contextLinesAround;
    const first = pages[0], last = pages[pages.length - 1];
    const la = this.viewer.pages[first.page].lines || [], lb = this.viewer.pages[last.page].lines || [];
    const idxOf = (lines, r) => lines.findIndex((l) => Math.min(r[3], l.bottom) - Math.max(r[1], l.top) > (l.bottom - l.top) * 0.3 && r[2] > l.x0 && r[0] < l.x1);
    const a = Math.max(0, idxOf(la, first.rects[0]));
    let b = idxOf(lb, last.rects[last.rects.length - 1]);
    if (b < 0) b = first.page === last.page ? a : 0;
    const texts = first.page === last.page
      ? la.slice(Math.max(0, a - N), b + N + 1)
      : [...la.slice(Math.max(0, a - N)), ...lb.slice(0, b + N + 1)];
    return joinLines(texts.map((l) => l.text));
  }

  // ---------- 菜单 ----------

  showMenu(info) {
    this.current = info;
    const btn = (ic, label, run, title) => {
      const b = h('button', { title: title || label, onclick: run, html: icon(ic) });
      b.append(label);
      return b;
    };
    const vsep = () => h('span.vsep');
    this.menu.replaceChildren(
      h('div.colors', {}, COLORS.map((c) => h('button.c', { title: __`${colorTitle(c.hex)}（高亮）`, style: { background: c.hex }, onclick: () => this.annotate('highlight', c.hex) }))),
      vsep(),
      btn('underline', __('下划线'), () => this.annotate('underline', S.defaultColor)),
      btn('comment', __('评论'), () => {
        const a = this.annotate('highlight', S.defaultColor);
        if (a) app.annots.openEditor(a.id, info.anchor, { focusComment: true });
      }),
      vsep(),
      btn('translate', __('翻译'), () => this.translate(info)),
      btn('ask', __('问 AI'), () => { this.hideMenu(); window.getSelection().removeAllRanges(); app.ai.open(info); }),
      btn('speaker', '', () => speakText(info.text), __('朗读选中内容（S）')),
      btn('notebook', __('笔记'), () => { this.hideMenu(); app.notes?.insertSelection(info); }, __('加到笔记')),
      app.matrixDocked || (app.sidebar?.isOpen && app.sidebar.current === 'mxcard')
        ? btn('table', __('填表'), (e) => { const a = e.currentTarget; import('./matrix.js').then((m) => m.fillFromSelection(info, a)); }, __('把选中的文字填进文献矩阵这一篇的某一格'))
        : '',
      btn('quote', __('引用'), () => { this.hideMenu(); import('./cite.js').then((m) => m.quoteSelection(info)); }, __('复制“引文”和文中引用（Q）')),
      btn('search', '', (e) => { import('./databases.js').then((m) => m.databaseMenu(e, info.text)); }, __('去数据库检索选中的文字')),
      btn('copy', '', () => { navigator.clipboard.writeText(info.text); toast(__('已复制')); this.hideMenu(); }, __('复制')),
      ...this.actions.map((a) => btn(a.icon || 'sparkle', a.label, () => { this.hideMenu(); a.run({ ...info, showCard, hideCard }); })),
    );
    this.menu.classList.remove('hidden');
    placePopover(this.menu, info.anchor, { prefer: 'above', gap: 10 });
  }

  hideMenu() {
    this.menu.classList.add('hidden');
  }

  annotate(type, color) {
    const info = this.current;
    if (!info) return null;
    const a = app.annots.createFromSelection(info, { type, color });
    window.getSelection().removeAllRanges();
    this.hideMenu();
    return a;
  }

  // ---------- 翻译 ----------

  async translate(info, anchor = info.anchor) {
    this.hideMenu();
    const src = info.text;
    const isWord = src.length <= 48 && src.split(/\s+/).length <= 4;
    const body = h('div.md');
    let result = '';
    const ctrl = new AbortController();
    const speak = h('button.icon-btn.small', { title: __('朗读原文'), html: icon('speaker'), onclick: () => speakText(src) });
    const head = [h('div.src', { title: src }, src), speak, h('button.icon-btn.small', { title: __('关闭'), html: icon('close'), onclick: () => hideCard() })];
    const foot = [
      h('span.muted.small-text', { style: { marginRight: 'auto' } }, modelLabel(S.translateModel)),
      h('button.btn.small', { onclick: () => { navigator.clipboard.writeText(result); toast(__('已复制')); } }, __('复制')),
      h('button.btn.small', { onclick: () => { hideCard(); app.ai.open(info); } }, __('问 AI 追问')),
    ];
    showCard({ anchor, head, body, foot, className: 'translate', close: () => ctrl.abort(), reserve: 320 });

    const key = `${S.translateModel}|${S.targetLang}|${src}|${info.context?.slice(0, 200)}`;
    if (this.cache.has(key)) { result = this.cache.get(key); setMarkdown(body, result); return; }
    body.classList.add('typing');
    const lang = S.targetLang || __('简体中文');
    const prompt = isWord
      ? `把选中的词语翻译成${lang}，并结合上下文解释它在这里的意思。若原文已是${lang}，改为翻译成英文。\n\n选中：「${src}」\n上下文：「${info.context || src}」\n\n用 Markdown 简洁作答，格式：\n**${src}** /音标/ 词性\n- **释义**：常见义项 1–3 条\n- **在此处**：结合上下文说明具体含义（1–2 句）\n若是专业术语，再用一句话补充领域解释。`
      : `把选中的内容翻译成${lang}，并结合上下文解释难点。若原文已是${lang}，改为翻译成英文。\n\n选中：「${src}」\n上下文：「${info.context || src}」\n\n用 Markdown 简洁作答，格式：\n**译文**：……\n**解析**：用 1–3 句说明难点（指代、术语、长难句结构），必要时联系上下文。`;
    try {
      await streamAI({
        model: S.translateModel, effort: S.translateEffort, maxTokens: 8000, signal: ctrl.signal,
        system: '你是精通学术文献的翻译与语言助手。只输出要求的内容，准确、简洁、自然。',
        messages: [{ role: 'user', content: prompt }],
        onEvent: (ev) => {
          if (ev.type === 'text') { result += ev.text; setMarkdown(body, result); }
          else if (ev.type === 'error' || ev.type === 'refusal') body.append(h('div.msg.error', {}, ev.text));
        },
      });
      if (result) this.cache.set(key, result);
    } catch (e) {
      if (e.name !== 'AbortError') body.append(h('div.msg.error', {}, e.message));
    } finally {
      body.classList.remove('typing');
    }
  }
}

// 同一行的多个矩形合并成一条，并把上下边对齐到识别出的行，让高亮整齐
function mergeRects(rs, lines) {
  rs.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const out = [];
  for (const r of rs) {
    const hgt = r[3] - r[1];
    const row = out.find((o) => Math.min(o[3], r[3]) - Math.max(o[1], r[1]) > Math.min(hgt, o[3] - o[1]) * 0.5 && r[0] <= o[2] + hgt * 1.2 && r[2] >= o[0] - hgt * 1.2);
    if (row) { row[0] = Math.min(row[0], r[0]); row[2] = Math.max(row[2], r[2]); row[1] = Math.min(row[1], r[1]); row[3] = Math.max(row[3], r[3]); }
    else out.push([...r]);
  }
  if (lines) {
    for (const o of out) {
      const l = lines.find((ln) => Math.min(o[3], ln.bottom) - Math.max(o[1], ln.top) > (o[3] - o[1]) * 0.5 && o[0] < ln.x1 && o[2] > ln.x0);
      if (l) { o[1] = l.top; o[3] = l.bottom; }
    }
  }
  return out;
}

function wordRangeAt(x, y) {
  let node, offset;
  if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y);
    node = p?.offsetNode; offset = p?.offset;
  } else if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    node = r?.startContainer; offset = r?.startOffset;
  }
  if (!node || node.nodeType !== Node.TEXT_NODE || !node.parentElement?.closest('.textLayer')) return null;
  const seg = new Intl.Segmenter(undefined, { granularity: 'word' });
  for (const s of seg.segment(node.data)) {
    if (s.isWordLike && offset >= s.index && offset <= s.index + s.segment.length) {
      const range = document.createRange();
      range.setStart(node, s.index);
      range.setEnd(node, s.index + s.segment.length);
      return range;
    }
  }
  return null;
}

// 单独朗读选中的词或句子；正在读同一段时再点一次就停止
let speakingText = null;
export function speakText(text) {
  if (speakingText === text) { stopSpeaking(); speakingText = null; return; }
  speakingText = text;
  speak(text).finally(() => { if (speakingText === text) speakingText = null; });
}
