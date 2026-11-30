// 标注：数据模型、图层绘制、点击编辑、侧栏列表与导出。
// rects 统一存 PDF 坐标 [x1,y1,x2,y2]（左下原点），与 Zotero 的 annotationPosition 一致。
import { h, zoteroKey, toast, debounce, downloadBlob, fmtTime, fullTime, parseTime } from './util.js';
import { icon } from './icons.js';
import { S, settings } from './settings.js';
import { bus } from './bus.js';
import { app, COLORS } from './app.js';
import { showCard, hideCard } from './card.js';

import { t as __ } from '/js/i18n.js';
const pad = (n, w) => String(Math.max(0, Math.floor(n))).padStart(w, '0');
const TYPE_NAME = { highlight: __('高亮'), underline: __('下划线'), note: __('便签'), text: __('文本框'), image: __('区域') };

// ---------- 颜色含义 ----------
// 每篇文献可以给每种颜色起名（比如 黄 = 核心论点、红 = 疑问），存在这篇的阅读状态里；
// 没起名的用设置里的默认含义（“设为我的默认”），再没有就只显示颜色名。
export const colorName = (hex) => COLORS.find((c) => c.hex === hex)?.name || hex;
export const colorLabel = (hex) => app.doc?.colorLabels?.[hex] || S.colorLabels?.[hex] || '';
// 标注的时间：最后修改，没有就用添加时间
const annotTime = (a) => a.modified || a.created || '';
const annotTimeTitle = (a) => [a.created ? __`添加：${fullTime(a.created)}` : '', a.modified ? __`修改：${fullTime(a.modified)}` : ''].filter(Boolean).join('\n');
export const colorTitle = (hex) => (colorLabel(hex) ? `${colorName(hex)} · ${colorLabel(hex)}` : __`${colorName(hex)}色`);

export class Annotations {
  constructor(viewer) {
    this.viewer = viewer;
    this.list = [];
    this.filter = { color: null, q: '' };
    // 图层用百分比定位，缩放时无需重绘
    bus.on('page-rendered', (p) => { if (!p.annotsDrawn) this.renderPage(p.index); });
  }

  // ---------- 数据 ----------

  load(list) {
    this.list = list.map((a) => ({ ...a }));
    this.fillTexts();
    for (const p of this.viewer.pages) this.renderPage(p.index);
    bus.emit('annotations:change', { kind: 'load' });
  }

  get(id) { return this.list.find((a) => a.id === id); }
  forPage(i) { return this.list.filter((a) => a.page === i); }

  add(a) {
    this.list.push(a);
    this.renderPage(a.page);
    bus.emit('annotations:change', { kind: 'add', annot: a });
    return a;
  }

  update(id, patch) {
    const a = this.get(id);
    if (!a || a.locked) return;
    Object.assign(a, patch, { modified: new Date().toISOString() });
    this.renderPage(a.page);
    bus.emit('annotations:change', { kind: 'update', annot: a });
  }

  remove(id) {
    const a = this.get(id);
    if (!a || a.locked) return;
    this.list = this.list.filter((x) => x !== a);
    this.renderPage(a.page);
    bus.emit('annotations:change', { kind: 'remove', annot: a });
  }

  sortIndex(pageIndex, rectBase) {
    const lines = this.viewer.pages[pageIndex]?.lines || [];
    let offset = 0;
    for (const l of lines) { if (l.bottom <= rectBase[1] + 1) offset += l.text.length + 1; }
    return `${pad(pageIndex, 5)}|${pad(Math.min(offset, 999999), 6)}|${pad(rectBase[1], 5)}`;
  }

  createFromSelection(sel, { type = 'highlight', color = S.defaultColor, comment = '' } = {}) {
    const now = new Date().toISOString();
    let first = null;
    for (const g of sel.pages) {
      const p = this.viewer.pages[g.page];
      const a = {
        id: zoteroKey(), type, color, comment, page: g.page,
        rects: g.rects.map((r) => this.viewer.baseToPdfRect(p, r)),
        text: sel.pages.length > 1 && g.text ? g.text : sel.text,
        created: now, modified: now, origin: 'local',
        pageLabel: p.label, sortIndex: this.sortIndex(g.page, g.rects[0]),
      };
      this.add(a);
      first ??= a;
    }
    return first;
  }

  createNote(pageIndex, x, y) {
    const p = this.viewer.pages[pageIndex];
    const now = new Date().toISOString();
    const rect = this.viewer.baseToPdfRect(p, [x - 11, y - 11, x + 11, y + 11]);
    return this.add({
      id: zoteroKey(), type: 'note', color: S.defaultColor, comment: '', text: '', page: pageIndex, rects: [rect],
      created: now, modified: now, origin: 'local', pageLabel: p.label, sortIndex: this.sortIndex(pageIndex, [x, y, x, y]),
    });
  }

  // 从 PDF 读入的标注没有文字，按覆盖的行补上
  async fillTexts() {
    for (const a of this.list) {
      if (a.text || a.type === 'note') continue;
      const p = this.viewer.pages[a.page];
      if (!p) continue;
      const lines = await this.viewer.getLines(a.page);
      const parts = [];
      for (const r of a.rects) {
        const [l, t, rr, b] = this.viewer.pdfRectToBase(p, r);
        for (const line of lines) {
          const ov = Math.min(b, line.bottom) - Math.max(t, line.top);
          if (ov < (line.bottom - line.top) * 0.4 || rr < line.x0 || l > line.x1) continue;
          const w = line.x1 - line.x0 || 1;
          const s = Math.max(0, Math.floor(((l - line.x0) / w) * line.text.length));
          const e = Math.min(line.text.length, Math.ceil(((rr - line.x0) / w) * line.text.length));
          parts.push(line.text.slice(s, e));
        }
      }
      a.text = parts.join(' ').trim();
    }
  }

  // ---------- 绘制 ----------

  renderPage(i) {
    const p = this.viewer.pages[i];
    if (!p) return;
    p.annotsDrawn = true;
    p.annotLayer.replaceChildren();
    p.noteLayer.replaceChildren();
    const W = p.vp1.width, H = p.vp1.height;
    const pct = (v, total) => `${(v / total) * 100}%`;
    const margin = { left: [], right: [] }; // 批注小圆点放在页边，同一侧挨得太近时往里错开，避免盖住正文
    for (const a of this.forPage(i)) {
      const rects = a.rects.map((r) => this.viewer.pdfRectToBase(p, r));
      if (a.type === 'image') {
        for (const [l, t, r, b] of rects) p.annotLayer.append(h('div.area', { 'data-id': a.id, style: { left: pct(l, W), top: pct(t, H), width: pct(r - l, W), height: pct(b - t, H), borderColor: a.color } }));
        continue;
      }
      if (a.type === 'note' || a.type === 'text') {
        const [l, t, r, b] = rects[0];
        const pin = h('div.note-pin', { 'data-id': a.id, title: a.comment || __('便签'), style: { left: pct((l + r) / 2, W), top: pct((t + b) / 2, H), background: a.color }, html: icon('note') });
        pin.addEventListener('click', (e) => { e.stopPropagation(); this.openEditor(a.id, pin.getBoundingClientRect()); });
        p.noteLayer.append(pin);
        continue;
      }
      for (const [l, t, r, b] of rects) {
        if (a.type === 'highlight') {
          p.annotLayer.append(h('div.hl' + (a.locked ? '.locked' : ''), { 'data-id': a.id, style: { left: pct(l, W), top: pct(t, H), width: pct(r - l, W), height: pct(b - t, H), background: a.color } }));
        } else {
          p.annotLayer.append(h('div.ul', { 'data-id': a.id, style: { left: pct(l, W), top: `calc(${pct(b, H)} - 2px)`, width: pct(r - l, W), borderColor: a.color } }));
        }
      }
      if (a.comment) {
        const [l, t, r, b] = rects[rects.length - 1];
        const side = (l + r) / 2 < W / 2 ? 'left' : 'right';
        const y = (t + b) / 2;
        const used = margin[side];
        let slot = 0;
        while (used.some(([yy, ss]) => ss === slot && Math.abs(yy - y) < 9)) slot++;
        used.push([y, slot]);
        const off = `${slot * 16}px`;
        const x = side === 'left' ? `calc(3.2% + ${off})` : `calc(96.8% - ${off})`;
        const dot = h('div.comment-dot', { 'data-id': a.id, title: a.comment, style: { left: x, top: pct(y, H), background: a.color }, html: icon('comment') });
        dot.addEventListener('click', (e) => { e.stopPropagation(); this.openEditor(a.id, dot.getBoundingClientRect()); });
        p.noteLayer.append(dot);
      }
    }
  }

  hitTest(pageIndex, x, y) {
    const p = this.viewer.pages[pageIndex];
    const hits = this.forPage(pageIndex).filter((a) => a.type !== 'note' && a.type !== 'text' && a.rects.some((r) => {
      const [l, t, rr, b] = this.viewer.pdfRectToBase(p, r);
      return x >= l - 1 && x <= rr + 1 && y >= t - 2 && y <= b + 2;
    }));
    return hits[hits.length - 1] || null;
  }

  flash(id) {
    for (const el of document.querySelectorAll(`[data-id="${id}"]`)) {
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
  }

  async scrollTo(a) {
    const p = this.viewer.pages[a.page];
    const [, t] = this.viewer.pdfRectToBase(p, a.rects[0]);
    this.viewer.scrollToBase(a.page, t);
    setTimeout(() => this.flash(a.id), 350);
  }

  // ---------- 编辑卡片 ----------

  openEditor(id, anchor, { focusComment = false } = {}) {
    const a = this.get(id);
    if (!a) return;
    const save = debounce((v) => this.update(a.id, { comment: v }), 400);
    const ta = h('textarea', { placeholder: a.type === 'note' ? __('写下便签内容…') : __('添加评论…'), disabled: !!a.locked });
    ta.value = a.comment || '';
    ta.addEventListener('input', () => save(ta.value));
    ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); hideCard(); } });

    const swatches = h('div.row.swatch-row', {}, COLORS.map((c) => h('button.swatch' + (c.hex === a.color ? '.on' : ''), {
      title: colorTitle(c.hex), style: { background: c.hex }, disabled: !!a.locked,
      onclick: () => { this.update(a.id, { color: c.hex }); this.openEditor(id, anchor); },
    })));
    const head = [swatches, h('div', { style: { flex: '1' } })];
    if (!a.locked && a.type !== 'note') {
      const other = a.type === 'highlight' ? 'underline' : 'highlight';
      head.push(h('button.btn.small', { onclick: () => { this.update(a.id, { type: other }); this.openEditor(id, anchor); } }, __`改为${TYPE_NAME[other]}`));
    }
    if (!a.locked) head.push(h('button.icon-btn.small', { title: __('删除'), 'data-icon': 'trash', onclick: () => { this.remove(a.id); hideCard(); toast(__('已删除标注')); } }));

    const body = [];
    if (a.locked) body.push(h('div.note-box', {}, __('这条标注来自 Zotero（只读）。安装 Focus Reader Bridge 插件后可在这里编辑并双向同步。')));
    if (colorLabel(a.color)) body.push(h('div.color-tag', { style: { '--c': a.color } }, colorLabel(a.color)));
    if (a.created || a.modified) {
      const same = !a.modified || !a.created || Math.abs(new Date(a.modified) - new Date(a.created)) < 60000;
      body.push(h('div.muted.small-text.annot-times', { title: annotTimeTitle(a) }, same ? __`添加于 ${fmtTime(a.created || a.modified)}` : __`添加于 ${fmtTime(a.created)} · 修改于 ${fmtTime(a.modified)}`));
    }
    if (a.text) body.push(h('div.quote', {}, a.text));
    body.push(ta);

    const quoteInfo = { text: a.text || a.comment, page: a.page, context: '' };
    const foot = [
      a.text ? h('button.btn.small', { onclick: () => { hideCard(); app.selection.translate(quoteInfo, anchor); } }, __('翻译')) : null,
      h('button.btn.small', { onclick: () => { hideCard(); app.ai.open(quoteInfo); } }, __('问 AI')),
      a.text ? h('button.btn.small', { onclick: () => { navigator.clipboard.writeText(a.text); toast(__('已复制')); } }, __('复制')) : null,
      h('button.btn.small.primary', { onclick: () => { save.flush(ta.value); hideCard(); } }, __('完成')),
    ];
    showCard({ anchor, head, body, foot, close: () => save.flush(ta.value) });
    if (focusComment || a.type === 'note') setTimeout(() => ta.focus(), 30);
  }

  // ---------- 侧栏列表 ----------

  renderList(box) {
    box.replaceChildren();
    if (!this.filter.group) this.filter.group = 'page';
    const rerender = () => this.renderList(box);
    const search = h('input.search', { placeholder: __('搜索标注与评论'), value: this.filter.q });
    search.addEventListener('input', () => { this.filter.q = search.value; draw(); });
    box.append(h('div.row', { style: { padding: '0 4px 8px' } }, search));
    box.append(this.#legend(rerender));

    // 颜色筛选：显示每种颜色的含义和条数
    const counts = new Map();
    for (const a of this.list) counts.set(a.color, (counts.get(a.color) || 0) + 1);
    const order = [...COLORS.map((c) => c.hex).filter((c) => counts.has(c)), ...[...counts.keys()].filter((c) => !COLORS.some((x) => x.hex === c))];
    if (order.length > 1) {
      box.append(h('div.color-chips', {}, order.map((c) => h('button.color-chip' + (this.filter.color === c ? '.on' : ''), {
        style: { '--c': c }, title: colorTitle(c),
        onclick: () => { this.filter.color = this.filter.color === c ? null : c; rerender(); },
      }, h('span.dot'), colorLabel(c) || colorName(c), h('span.n', {}, counts.get(c))))));
    }
    const groupSeg = h('div.seg.small-seg', {}, [['page', __('按页')], ['color', __('按颜色')], ['time', __('按时间')]].map(([k, label]) => h('button' + (this.filter.group === k ? '.on' : ''), {
      onclick: () => { this.filter.group = k; rerender(); },
    }, label)));
    box.append(h('div.row.list-tools', {}, h('span.muted.small-text', {}, __`${this.list.length} 条标注`), h('div', { style: { flex: '1' } }), groupSeg));

    const listEl = h('div');
    box.append(listEl);
    // ⌘ / ⇧ 点击可以挑几条：“插入到笔记”只插选中的（出处按设置写成文中引用）
    const picked = new Set();
    const insertBtn = h('button.btn.small', { title: __('插入到当前笔记（出处会写成文中引用，点它能跳回原文）。⌘ 点击标注可以只挑几条'), onclick: () => { const list = picked.size ? this.visible().filter((a) => picked.has(a.id)) : this.visible(); app.notes?.insertAnnotations(list); } }, __('插入到笔记'));
    const syncBtn = () => { insertBtn.textContent = picked.size ? __`插入选中的 ${picked.size} 条到笔记` : __('插入到笔记'); };
    box.append(h('div.row', { style: { padding: '10px 4px', flexWrap: 'wrap' } },
      h('button.btn.small', { onclick: () => this.exportMarkdown('copy') }, __('复制为 Markdown')),
      h('button.btn.small', { onclick: () => this.exportMarkdown('download') }, __('导出 .md')),
      insertBtn,
      app.doc?.zotero?.writable ? h('button.btn.small', { onclick: () => this.exportMarkdown('zotero') }, __('存为 Zotero 笔记')) : null,
    ));
    const item = (a) => h(`div.annot-item${picked.has(a.id) ? '.sel' : ''}`, { style: { borderLeftColor: a.color }, onclick: (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) { picked.has(a.id) ? picked.delete(a.id) : picked.add(a.id); e.currentTarget.classList.toggle('sel', picked.has(a.id)); syncBtn(); return; }
      this.scrollTo(a);
    } },
      a.text ? h('div.q', { style: a.type === 'underline' ? { textDecoration: `underline ${a.color}` } : {} }, a.text) : a.type === 'image' ? h('div.q.muted', {}, __('（区域标注）')) : null,
      a.comment ? h('div.c', {}, a.comment) : null,
      h('div.m', {},
        h('span', {}, __`${TYPE_NAME[a.type] || a.type} · 第 ${a.pageLabel || a.page + 1} 页`),
        colorLabel(a.color) ? h('span.color-tag.small', { style: { '--c': a.color } }, colorLabel(a.color)) : null,
        h('span', { style: { marginLeft: 'auto' } }, a.origin === 'zotero' ? 'Zotero' : ''),
        annotTime(a) ? h('span.when', { title: annotTimeTitle(a) }, fmtTime(annotTime(a))) : null),
    );
    const draw = () => {
      const items = this.visible();
      listEl.replaceChildren();
      if (!items.length) {
        listEl.append(h('div.muted.small-text', { style: { padding: '20px 8px', textAlign: 'center' } }, this.list.length ? __('没有匹配的标注') : __('还没有标注。选中文字（或右键）即可高亮、下划线或评论。')));
        return;
      }
      if (this.filter.group === 'time') {
        // 最近改过的在最前；按天分组
        let day = null;
        for (const a of [...items].sort((x, y) => (+(parseTime(annotTime(y)) || 0)) - (+(parseTime(annotTime(x)) || 0)))) {
          const dlabel = fmtTime(annotTime(a), { withTime: false }) || __('时间不详');
          if (dlabel !== day) { day = dlabel; listEl.append(h('div.group-head', {}, dlabel)); }
          listEl.append(item(a));
        }
        return;
      }
      if (this.filter.group === 'color') {
        for (const [c, list] of this.byColor(items)) {
          listEl.append(h('div.group-head', { style: { '--c': c } }, h('span.dot'), colorTitle(c), h('span.n', {}, list.length)));
          for (const a of list) listEl.append(item(a));
        }
      } else for (const a of items) listEl.append(item(a));
    };
    draw();
  }

  // 当前筛选下可见的标注（按阅读顺序）
  visible() {
    const q = (this.filter.q || '').trim().toLowerCase();
    return this.sorted().filter((a) => (!this.filter.color || a.color === this.filter.color) &&
      (!q || `${a.text} ${a.comment} ${colorLabel(a.color)}`.toLowerCase().includes(q)));
  }

  byColor(items) {
    const groups = new Map();
    for (const c of COLORS) groups.set(c.hex, []);
    for (const a of items) { if (!groups.has(a.color)) groups.set(a.color, []); groups.get(a.color).push(a); }
    return [...groups].filter(([, l]) => l.length);
  }

  // 颜色含义编辑器：这篇文献里每种颜色代表什么
  #legend(rerender) {
    const d = app.doc;
    const own = d ? (d.colorLabels ||= {}) : null;
    const defined = COLORS.filter((c) => colorLabel(c.hex));
    const summary = h('summary', {}, h('span', {}, __('颜色含义')),
      h('span.legend-preview', {}, defined.length ? defined.map((c) => h('span.color-tag.small', { style: { '--c': c.hex } }, colorLabel(c.hex))) : h('span.muted', {}, __('点开给颜色起名，比如“黄 = 核心论点”'))));
    const rows = COLORS.map((c) => {
      const input = h('input', { type: 'text', value: own ? own[c.hex] || '' : S.colorLabels?.[c.hex] || '', placeholder: (own && S.colorLabels?.[c.hex]) || __`${c.name}色` });
      input.addEventListener('input', () => {
        const v = input.value.trim();
        if (own) { if (v) own[c.hex] = v; else delete own[c.hex]; app.docs.saveState(); }
        else settings.set('colorLabels', { ...S.colorLabels, [c.hex]: v || undefined });
        bus.emit('colorlabels');
      });
      input.addEventListener('change', rerender);
      return h('label.legend-row', {}, h('span.swatch', { style: { background: c.hex } }), h('span.cname', {}, c.name), input);
    });
    const actions = own ? h('div.row', { style: { gap: '6px', flexWrap: 'wrap', marginTop: '6px' } },
      h('button.btn.small', {
        title: __('以后打开的所有文献都默认用这套含义（每篇仍可单独修改）'),
        onclick: () => { settings.set('colorLabels', { ...S.colorLabels, ...own }); toast(__('已设为默认颜色含义')); rerender(); },
      }, __('设为我的默认')),
      Object.keys(own).length ? h('button.btn.small', { onclick: () => { for (const k of Object.keys(own)) delete own[k]; app.docs.saveState(); bus.emit('colorlabels'); rerender(); } }, __('清空本篇')) : null,
    ) : h('div.muted.small-text', { style: { marginTop: '6px' } }, __('没有打开文献时，这里改的是默认含义。'));
    const box = h('details.legend', { open: this.legendOpen || undefined }, summary,
      h('div.legend-body', {}, h('div.muted.small-text', { style: { marginBottom: '6px' } }, d ? __('只对这篇文献生效；留空则用默认含义。') : ''), ...rows, actions));
    box.addEventListener('toggle', () => { this.legendOpen = box.open; });
    return box;
  }

  sorted() {
    return [...this.list].sort((a, b) => (a.sortIndex || '').localeCompare(b.sortIndex || '') || a.page - b.page);
  }

  toMarkdown(items = this.visible(), group = this.filter.group) {
    const d = app.doc;
    const out = [`# ${d?.title || __('标注')}`, ''];
    const quote = (a) => {
      const page = __`第 ${a.pageLabel || a.page + 1} 页`;
      if (a.text) out.push(`> ${a.text.replace(/\n/g, ' ')}（${page}）`);
      else out.push(`*${page}*`);
      if (a.comment) out.push('', a.comment);
      out.push('');
    };
    if (group === 'color') {
      for (const [c, list] of this.byColor(items)) { out.push(`## ${colorTitle(c)}`, ''); list.forEach(quote); }
      return out.join('\n');
    }
    let page = null;
    for (const a of items) {
      if (a.page !== page) { page = a.page; out.push(__`## 第 ${a.pageLabel || a.page + 1} 页`, ''); }
      if (colorLabel(a.color)) out.push(`**【${colorLabel(a.color)}】**`);
      if (a.text) out.push(`> ${a.text.replace(/\n/g, ' ')}`);
      if (a.comment) out.push('', a.comment);
      out.push('');
    }
    return out.join('\n');
  }

  async exportMarkdown(how) {
    if (!this.list.length) return toast(__('还没有标注'));
    const md = this.toMarkdown();
    if (how === 'copy') { await navigator.clipboard.writeText(md); toast(__('已复制到剪贴板')); }
    else if (how === 'download') downloadBlob(new Blob([md], { type: 'text/markdown' }), `${app.doc?.title || 'annotations'}.md`);
    else if (how === 'zotero') {
      try {
        const html = md.split('\n').map((l) => l.startsWith('# ') ? `<h1>${esc(l.slice(2))}</h1>` : l.startsWith('## ') ? `<h2>${esc(l.slice(3))}</h2>` : l.startsWith('> ') ? `<blockquote>${esc(l.slice(2))}</blockquote>` : l ? `<p>${esc(l)}</p>` : '').join('');
        await app.docs.zoteroNote(html);
        toast(__('已保存为 Zotero 笔记'));
      } catch (e) { toast(e.message, { error: true }); }
    }
  }
}

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
