// 笔记本：右侧面板，一边读文献一边写笔记。
// 笔记用 Markdown 写，支持 $公式$、$$独立公式$$、表格、图片（可直接粘贴）、```chart 图表、```mermaid 流程图；
// 可以把选中的文字 / 标注连同出处插进来，点出处能跳回原文。笔记可以分类、关联文献，导出 Word / PDF / Markdown。
import { $, h, api, toast, debounce, kb, fmtTime, fullTime } from './util.js';
import { icon, fillIcons } from './icons.js';
import { bus } from './bus.js';
import { S } from './settings.js';
import { app } from './app.js';
import { renderMarkdown, typeset } from './markdown.js';
import { renderDiagrams } from './charts.js';
import { library, openDocById } from './library.js';
import { makeDraggable } from './collections.js';

import { t as __ } from '/js/i18n.js';
const newId = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const fmtDate = (iso) => fmtTime(iso);
const clean = (s) => String(s || '').replace(/[⁨⁩]/g, '');

// 公式模板（工具栏“公式”菜单）
const FORMULAS = [
  [__('行内公式'), '$x^2$'], [__('独立公式'), '\n$$\n\\frac{a}{b}\n$$\n'], [__('分数'), '\\frac{a}{b}'], [__('上标 / 下标'), 'x_{i}^{2}'],
  [__('根号'), '\\sqrt{x}'], [__('求和'), '\\sum_{i=1}^{n} x_i'], [__('积分'), '\\int_{a}^{b} f(x)\\,dx'], [__('期望 / 方差'), '\\mathbb{E}[X],\\ \\mathrm{Var}(X)'],
  [__('回归方程'), 'y_i = \\beta_0 + \\beta_1 x_i + \\varepsilon_i'], [__('希腊字母'), '\\alpha\\ \\beta\\ \\gamma\\ \\delta\\ \\sigma\\ \\mu'],
  [__('矩阵'), '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}'], [__('分段函数'), 'f(x)=\\begin{cases} 1 & x>0 \\\\ 0 & x\\le 0 \\end{cases}'],
];
const CHART_TEMPLATES = {
  bar: __('```chart\ntype: bar\ntitle: 图表标题\nx: 2019, 2020, 2021, 2022\n系列一: 12, 18, 25, 31\n系列二: 8, 11, 16, 20\n```\n'),
  line: __('```chart\ntype: line\ntitle: 图表标题\nx: 1月, 2月, 3月, 4月, 5月\n指标: 3.2, 4.1, 3.8, 5.0, 5.6\n```\n'),
  pie: __('```chart\ntype: pie\ntitle: 图表标题\nx: 类别甲, 类别乙, 类别丙\n占比: 45, 35, 20\nunit: %\n```\n'),
  hbar: __('```chart\ntype: hbar\ntitle: 图表标题\nx: 法国, 德国, 中国, 美国\n数值: 30, 45, 20, 52\n```\n'),
};
const MERMAID_TEMPLATES = {
  流程图: __('```mermaid\nflowchart LR\n  A[研究问题] --> B[理论框架]\n  B --> C{假设}\n  C -->|支持| D[结论]\n  C -->|不支持| E[修正]\n```\n'),
  思维导图: __('```mermaid\nmindmap\n  root((主题))\n    概念一\n      要点\n    概念二\n    概念三\n```\n'),
  时间线: __('```mermaid\ntimeline\n  title 发展历程\n  1990 : 事件一\n  2005 : 事件二\n  2020 : 事件三\n```\n'),
  关系图: __('```mermaid\nflowchart TD\n  X[自变量] -->|正向| M[中介变量]\n  M --> Y[因变量]\n  X -.-> Y\n```\n'),
};

export class Notebook {
  constructor() {
    this.panel = $('#notePanel');
    this.body = $('#noteBody');
    this.headTitle = $('#noteHeadTitle');
    this.headActions = $('#noteHeadActions');
    this.note = null;          // 正在编辑的笔记
    this.list = [];            // 笔记列表（摘要）
    this.filter = { q: '', cat: '', scope: 'all' };
    this.mode = localStorage.getItem?.('fr.noteMode') || 'split';
    this.saveSoon = debounce(() => this.save(), 700);
    $('#btnNotes').addEventListener('click', () => this.toggle());
    $('#noteClose').addEventListener('click', () => this.close());
    this.#resizer();
    bus.on('document:open', () => { if (this.isOpen && !this.note) this.showList(); });
    bus.on('library', () => { if (this.isOpen) this.note ? this.#renderMeta() : this.showList(false); });
    window.addEventListener('pagehide', () => this.save({ keepalive: true }));
  }

  get isOpen() { return this.panel.classList.contains('open'); }

  open() {
    if (app.ai.isOpen) app.ai.close(); // 右侧一次只开一个面板，给文献留出位置
    this.panel.classList.add('open');
    $('#btnNotes').classList.add('on');
    if (this.note) this.#renderEditor(); else this.showList();
  }

  close() {
    this.save();
    this.panel.classList.remove('open');
    $('#btnNotes').classList.remove('on');
  }

  toggle() { this.isOpen ? this.close() : this.open(); }

  #resizer() {
    const grip = this.panel.querySelector('.note-resize');
    let w = Number(localStorage.getItem?.('fr.noteWidth')) || 0;
    if (w) this.panel.style.setProperty('--note-w', `${w}px`);
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      this.panel.classList.add('resizing');
      const move = (ev) => {
        w = Math.max(340, Math.min(window.innerWidth - 360, window.innerWidth - ev.clientX));
        this.panel.style.setProperty('--note-w', `${w}px`); // 写在面板上，不让整页重算样式
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        this.panel.classList.remove('resizing');
        try { localStorage.setItem('fr.noteWidth', String(Math.round(w))); } catch {}
        bus.emit('relayout');
        window.dispatchEvent(new Event('resize'));
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up, { once: true });
    });
  }

  // ---------- 列表 ----------

  async showList(reload = true) {
    await this.save();
    this.note = null;
    this.headTitle.textContent = __('笔记本');
    this.headActions.replaceChildren(h('button.icon-btn.small', { title: __('新建笔记'), html: icon('plus'), onclick: () => this.create() }));
    if (reload) {
      try { this.list = await api('/api/notes'); } catch (e) { this.body.replaceChildren(h('div.note-box', {}, e.message)); return; }
      await library.ready;
    }
    const search = h('input.search', { placeholder: __('搜索笔记'), value: this.filter.q });
    const listEl = h('div.note-list');
    const doc = app.doc;
    const scope = h('div.seg.small-seg', {}, [['all', __('全部笔记')], ['doc', __('本篇文献的')]].map(([k, label]) => h('button' + (this.filter.scope === k ? '.on' : ''), {
      disabled: k === 'doc' && !doc,
      onclick: () => { this.filter.scope = k; this.showList(false); },
    }, label)));
    const cats = h('div.cat-chips', {}, h('button.cat-chip' + (!this.filter.cat ? '.on' : ''), { onclick: () => { this.filter.cat = ''; this.showList(false); } }, __('全部分类')),
      ...library.tree().map(({ c, depth }) => h('button.cat-chip' + (this.filter.cat === c.id ? '.on' : ''), { style: { '--c': c.color }, title: library.path(c.id), onclick: () => { this.filter.cat = this.filter.cat === c.id ? '' : c.id; this.showList(false); } }, h('span.dot'), depth ? library.path(c.id) : c.name)));
    const draw = () => {
      const q = this.filter.q.trim().toLowerCase();
      const items = this.list.filter((n) => (!q || `${n.title} ${n.excerpt}`.toLowerCase().includes(q)) &&
        (!this.filter.cat || library.inCategory('note', n.id, this.filter.cat)) && // 选上级分类也包括下面各层
        (this.filter.scope !== 'doc' || (doc && n.docs.some((d) => d.id === doc.id))));
      listEl.replaceChildren();
      if (!items.length) {
        listEl.append(h('div.empty-notes', {},
          h('div', {}, this.list.length ? __('没有符合条件的笔记') : __('还没有笔记')),
          h('div.muted.small-text', {}, __`新建一条，或在文献里选中文字后点“笔记”（或按 E）把原文连同出处放进来。`)));
        return;
      }
      for (const n of items) {
        const el = h('button.note-item', { title: __('点开编辑；也可以拖到左侧“分类”里的任意位置'), onclick: () => this.openNote(n.id) },
          h('div.t', {}, n.title || __('未命名笔记')),
          n.excerpt ? h('div.x', {}, n.excerpt) : null,
          h('div.m', {}, h('span', { title: __`创建：${fullTime(n.created)}\n最后修改：${fullTime(n.updated)}` }, __`修改于 ${fmtDate(n.updated)}`),
            ...library.noteCategories(n.id).map((id) => library.category(id)).filter(Boolean).map((c) => h('span.cat-tag', { style: { '--c': c.color }, title: library.path(c.id) }, library.path(c.id))),
            n.docs[0] ? h('span.doc-tag', { title: n.docs.map((d) => d.title).join('\n') }, `📄 ${clean(n.docs[0].title).slice(0, 24)}${n.docs.length > 1 ? __` 等 ${n.docs.length} 篇` : ''}`) : null));
        makeDraggable(el, { kind: 'note', ref: n.id, title: n.title || __('未命名笔记') });
        listEl.append(el);
      }
    };
    search.addEventListener('input', () => { this.filter.q = search.value; draw(); });
    this.body.replaceChildren(...[
      h('div.note-list-head', {}, search, h('button.btn.small.primary', { onclick: () => this.create() }, __('新建笔记'))),
      h('div.row', { style: { padding: '0 10px 6px', gap: '6px' } }, scope),
      library.categories.length ? cats : null,
      listEl].filter(Boolean));
    draw();
  }

  // ---------- 新建 / 打开 / 保存 ----------

  // parentNode：放在整理树里的哪个位置下面；没给的话，如果当前文献已经放进了树里，就放在它下面
  async create({ title = '', md = '', docs, parentNode } = {}) {
    await this.save();
    const d = app.doc;
    const note = { id: newId(), title, md, categories: [], docs: docs || (d ? [{ id: d.id, title: d.title }] : []), created: new Date().toISOString() };
    this.note = note;
    this.dirty = true;
    await this.save();
    const under = parentNode || (note.docs[0] && library.nodesOf('doc', note.docs[0].id)[0]?.id);
    if (under) await library.place('note', note.id, under);
    if (!this.isOpen) this.open(); else this.#renderEditor();
    setTimeout(() => this.titleInput?.focus(), 50);
    return note;
  }

  async openNote(id) {
    await this.save();
    try { this.note = await api(`/api/notes/${id}`); } catch (e) { toast(e.message, { error: true }); return; }
    this.dirty = false;
    if (!this.isOpen) this.open(); else this.#renderEditor();
  }

  async save({ keepalive = false } = {}) {
    const n = this.note;
    if (!n || !this.dirty) return;
    this.dirty = false;
    try {
      if (keepalive) {
        fetch(`/api/notes/${n.id}`, { method: 'PUT', keepalive: true, body: JSON.stringify(n), headers: { 'content-type': 'application/json', 'x-reader-token': document.querySelector('meta[name="reader-token"]')?.content || '' } });
        return;
      }
      const saved = await api(`/api/notes/${n.id}`, { method: 'PUT', json: n });
      if (this.note === n) { n.updated = saved.updated; n.created = saved.created; }
      if (this.status) this.status.textContent = __`已保存 ${fmtDate(saved.updated)}`;
    } catch (e) {
      this.dirty = true;
      if (this.status) this.status.textContent = __('保存失败，稍后重试');
      toast(__`笔记保存失败：${e.message}`, { error: true });
    }
  }

  changed() {
    this.dirty = true;
    if (this.note) bus.emit('note:edit', this.note);
    if (this.status) this.status.textContent = __('正在保存…');
    this.saveSoon();
  }

  async remove() {
    const n = this.note;
    if (!n || !confirm(__`删除笔记「${n.title || __('未命名笔记')}」？\n（会移到 data/notes/.trash，需要时可以找回）`)) return;
    await api(`/api/notes/${n.id}`, { method: 'DELETE' });
    if (library.nodesOf('note', n.id).length) await library.removeAllOf('note', n.id);
    this.note = null;
    this.dirty = false;
    toast(__('已删除笔记'));
    this.showList();
  }

  // ---------- 编辑器 ----------

  #renderEditor() {
    const n = this.note;
    this.headTitle.textContent = __('笔记');
    const exportBtn = h('button.icon-btn.small', { title: __('导出 Word / PDF / Markdown'), html: icon('save'), onclick: (e) => this.#exportMenu(e.currentTarget) });
    this.headActions.replaceChildren(
      h('button.icon-btn.small', { title: __('返回笔记列表'), html: icon('back'), onclick: () => this.showList() }),
      h('button.icon-btn.small', { title: __('新建笔记'), html: icon('plus'), onclick: () => this.create() }),
      exportBtn,
      h('button.icon-btn.small', { title: __('删除笔记'), html: icon('trash'), onclick: () => this.remove() }),
    );
    this.titleInput = h('input.note-title', { value: n.title, placeholder: __('笔记标题') });
    this.titleInput.addEventListener('input', () => { n.title = this.titleInput.value; this.changed(); });
    this.titleInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.ta.focus(); } });
    this.meta = h('div.note-meta');
    this.ta = h('textarea.note-editor', { placeholder: __('在这里写笔记（支持 Markdown）。\n公式：$E=mc^2$；图表、流程图、表格、图片用上面的按钮插入，图片也可以直接粘贴。'), spellcheck: false });
    this.ta.value = n.md;
    this.preview = h('div.note-preview.md');
    this.status = h('span.note-status.muted.small-text', {}, n.updated ? __`已保存 ${fmtDate(n.updated)}` : '');
    // 笔记的创建 / 最后修改时间
    this.times = h('span.muted.small-text', { title: [n.created ? __`创建：${fullTime(n.created)}` : '', n.updated ? __`最后修改：${fullTime(n.updated)}` : ''].filter(Boolean).join('\n') },
      n.created ? __`创建于 ${fmtTime(n.created)}` : '');
    const renderSoon = debounce(() => this.#renderPreview(), 250);
    this.ta.addEventListener('input', () => { n.md = this.ta.value; this.changed(); renderSoon(); });
    this.ta.addEventListener('keydown', (e) => this.#keys(e));
    this.ta.addEventListener('paste', (e) => this.#paste(e));
    this.ta.addEventListener('drop', (e) => this.#drop(e));
    this.preview.addEventListener('click', (e) => this.#previewClick(e));

    // 分栏时编辑区和预览之间可以上下拖动；“导图”模式把标题和列表画成思维导图
    const grip = h('div.note-split-grip', { title: __('拖动调整编辑区和预览的比例（双击恢复）') });
    this.mapBox = h('div.note-map');
    const content = h('div.note-content.mode-' + this.mode, {}, this.ta, grip, this.preview, this.mapBox);
    this.content = content;
    this.#splitGrip(grip, content);
    this.ta.addEventListener('input', debounce(() => { if (this.mode === 'map') this.#renderMap(); }, 900));
    this.body.replaceChildren(
      h('div.note-editor-wrap', {}, this.titleInput, this.meta, this.#toolbar(), content,
        h('div.note-foot', {}, this.status, this.times, h('span.muted.small-text', {}, kb(__('⌘B 加粗 · ⌘I 斜体 · 粘贴图片')))),
      ),
    );
    fillIcons(this.body);
    this.#renderMeta();
    if (this.mode === 'map') this.#renderMap(); else this.#renderPreview();
  }

  #splitGrip(grip, content) {
    const apply = (v) => content.style.setProperty('--note-split', v);
    try { const v = localStorage.getItem('fr.noteSplit'); if (v) apply(v); } catch {}
    grip.addEventListener('dblclick', () => { content.style.removeProperty('--note-split'); try { localStorage.removeItem('fr.noteSplit'); } catch {} });
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const r = content.getBoundingClientRect();
      let v = null;
      const move = (ev) => {
        const top = Math.max(80, Math.min(r.height - 88, ev.clientY - r.top));
        v = `${(top / (r.height - 8 - top)).toFixed(3)}fr`;
        apply(v);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', () => { grip.removeEventListener('pointermove', move); if (v) try { localStorage.setItem('fr.noteSplit', v); } catch {} }, { once: true });
    });
  }

  // ---------- AI 润色 ----------
  async #polish() {
    const ta = this.ta;
    if (!ta) return;
    let a = ta.selectionStart, z = ta.selectionEnd;
    if (a === z) {
      // 没选中：取光标所在的段落（空行之间）
      const v = ta.value;
      a = v.lastIndexOf('\n\n', a - 1); a = a < 0 ? 0 : a + 2;
      z = v.indexOf('\n\n', z); z = z < 0 ? v.length : z;
      ta.setSelectionRange(a, z);
    }
    const original = ta.value.slice(a, z);
    if (!original.trim()) { toast(__('先选中要润色的文字')); return; }
    const { streamAI } = await import('./ai.js');
    const { S } = await import('./settings.js');
    const { dialog } = await import('./localfiles.js');
    const GOALS = [
      [__('润色'), __('把文字改得通顺、自然、准确，不改变意思和语气')],
      [__('更学术'), __('改成规范的学术写作风格：用词准确、句子严谨，避免口语')],
      [__('更简洁'), __('删掉冗余，压缩成更简洁的表达，意思不变')],
      [__('改成英文学术表达'), __('翻译 / 改写成地道的英文学术写作（适合社会科学、经济学论文）')],
      [__('翻译成中文'), __('翻译成通顺的简体中文学术表达')],
      [__('扩写'), __('在不编造事实的前提下把论证展开得更充分（可以补充过渡和解释）')],
      [__('检查语法'), __('只改语法、拼写、标点错误，其余保持原样')],
    ];
    const custom = h('input.cite-input', { placeholder: __('或者写你的要求，比如“语气更客观”“改成三句话”') });
    const result = h('div.polish-result.muted', {}, __('选一个目标，结果会显示在这里。'));
    let output = '', ctrl = null;
    const run = async (goal) => {
      ctrl?.abort();
      ctrl = new AbortController();
      output = '';
      result.classList.remove('muted');
      result.textContent = __('正在改…');
      try {
        await streamAI({
          model: S.aiModel, effort: 'low', maxTokens: 4000, signal: ctrl.signal,
          system: `你是严谨的学术写作编辑。按要求修改用户给的文字。规则：保留原有的引用标记、公式（$…$）、Markdown 格式、专有名词和数据；不编造内容；不加任何解释、前言或引号，只输出修改后的文字本身。要求：${goal}`,
          messages: [{ role: 'user', content: original }],
          onEvent: (ev) => { if (ev.type === 'text') { output += ev.text; result.textContent = output; } else if (ev.type === 'error') result.textContent = ev.text; },
        });
        output = output.trim();
        if (output) result.replaceChildren(...diffNodes(original, output));
      } catch (e) { if (e.name !== 'AbortError') result.textContent = e.message; }
    };
    const body = h('div.cite-form', {},
      h('div.polish-orig', {}, original.length > 600 ? `${original.slice(0, 600)}…` : original),
      h('div.db-buttons', {}, ...GOALS.map(([label, goal]) => h('button.chip', { onclick: () => run(goal) }, label))),
      h('div.cite-line', {}, custom, h('button.btn.small', { onclick: () => custom.value.trim() && run(custom.value.trim()) }, __('按我的要求'))),
      result,
      h('div.muted.small-text', {}, __('绿色是新加的，划掉的是删掉的。用的是“问 AI”里选的模型。')));
    custom.addEventListener('keydown', (e) => { if (e.key === 'Enter' && custom.value.trim()) { e.preventDefault(); run(custom.value.trim()); } });
    const put = (mode) => {
      if (!output) { toast(__('还没有结果')); return false; }
      ta.focus();
      ta.setSelectionRange(a, z);
      ta.setRangeText(mode === 'replace' ? output : `${original}\n\n${output}`, a, z, 'select');
      ta.dispatchEvent(new Event('input'));
      toast(mode === 'replace' ? __('已替换') : __('已插在原文后面'));
      return true;
    };
    const d = dialog(__('AI 润色'), body, [
      [__('关闭'), () => { ctrl?.abort(); }],
      [__('复制'), async () => { if (!output) return false; await navigator.clipboard.writeText(output); toast(__('已复制')); return false; }],
      [__('插在后面'), () => put('after')],
      [__('替换原文'), () => put('replace'), true],
    ]);
    d.box.classList.add('lf-dialog-wide');
  }

  // ---------- 思维导图 ----------
  async #renderMap() {
    const box = this.mapBox, n = this.note;
    if (!box || !n) return;
    const { renderMindmap, exportSvg, mdToTree, treeSize } = await import('./mindmap.js');
    const stage = h('div.note-map-stage');
    const bar = h('div.note-map-bar', {},
      h('button.btn.small', { onclick: () => this.mapView?.fit() }, __('适应窗口')),
      h('button.btn.small', { onclick: () => this.mapView && exportSvg(this.mapView.svg, n.title || __('思维导图')) }, __('导出 SVG')),
      h('button.btn.small', { title: __('让 AI 把笔记或当前文献整理成导图大纲（会新建一条笔记，不改动这条）'), onclick: (e) => this.#aiMapMenu(e.currentTarget) }, __('AI 生成导图 ▾')),
      h('span.muted.small-text', {}, __('点圆点折叠 · 滚轮缩放 · 双击节点回到那一行')));
    box.replaceChildren(bar, stage);
    if (treeSize(mdToTree(n.md, n.title)) < 2) {
      stage.append(h('div.cite-empty', {}, __('用标题（# 一级、## 二级）或列表（- 要点，缩进表示下一级）写笔记，这里就会画成思维导图。也可以点“AI 生成导图”，从这条笔记或当前文献生成一份。')));
      return;
    }
    try {
      this.mapView = await renderMindmap(stage, n.md, n.title, {
        onNode: (line) => {
          this.mode = 'split';
          try { localStorage.setItem('fr.noteMode', 'split'); } catch {}
          this.#renderEditor();
          const pos = n.md.split('\n').slice(0, line).join('\n').length + (line ? 1 : 0);
          this.ta.focus();
          this.ta.setSelectionRange(pos, pos + (n.md.split('\n')[line] || '').length);
          const lh = parseFloat(getComputedStyle(this.ta).lineHeight) || 20;
          this.ta.scrollTop = Math.max(0, line * lh - this.ta.clientHeight / 3);
        },
      });
    } catch (e) { stage.replaceChildren(h('div.cite-empty', {}, __`导图加载失败：${e.message}`)); }
  }

  #aiMapMenu(anchor) {
    const n = this.note;
    const items = [];
    if (n?.md?.trim()) items.push([__('把这条笔记整理成导图'), () => this.#aiMap('note')]);
    if (app.doc) items.push([__`从当前文献生成导图（${app.doc.title.slice(0, 18)}…）`, () => this.#aiMap('doc')]);
    if (!items.length) { toast(__('先写点笔记或打开一篇文献')); return; }
    this.#popup(anchor, items);
  }

  async #aiMap(src) {
    const { streamAI } = await import('./ai.js');
    const { S } = await import('./settings.js');
    const t = toast(__('AI 正在整理导图…'), { timeout: 300000 });
    try {
      let material = '';
      let title = '';
      if (src === 'note') { material = this.note.md; title = __`${this.note.title || __('笔记')} · 导图`; }
      else {
        const v = app.viewer;
        const parts = [];
        let size = 0;
        for (const p of v.pages) { const tx = (await v.pageText(p.index)).join(' '); parts.push(tx); size += tx.length; if (size > 120000) break; }
        material = parts.join('\n');
        title = __`${app.doc.title} · 思维导图`;
      }
      let out = '';
      await streamAI({
        model: S.aiModel, effort: 'low', maxTokens: 6000,
        system: `你把材料整理成思维导图用的 Markdown 大纲。只输出大纲本身：第一行是 "# 中心主题"，下面用 "## " 表示主要分支，再用 "- " 列表（缩进两个空格表示下一级）写要点；每个节点不超过 20 个字，总共 30～70 个节点；保留关键概念、论点、方法、数据和结论；用${S.replyLang || '简体中文'}，专有名词保留原文。`,
        messages: [{ role: 'user', content: `${src === 'doc' ? '这是一篇文献的正文' : '这是一条笔记'}：\n\n${material}` }],
        onEvent: (ev) => { if (ev.type === 'text') { out += ev.text; t.textContent = __`AI 正在整理导图…（${out.length} 字）`; } else if (ev.type === 'error') throw new Error(ev.text); },
      });
      out = out.replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/, '').trim();
      if (!out) throw new Error(__('AI 没有返回内容'));
      await this.create({ title, md: `${out}\n`, docs: app.doc ? [{ id: app.doc.id, title: app.doc.title }] : [] });
      this.mode = 'map';
      try { localStorage.setItem('fr.noteMode', 'map'); } catch {}
      this.#renderEditor();
      toast(__('已生成导图（新建了一条笔记，可以继续改）'));
    } catch (e) { toast(__`生成失败：${e.message}`, { error: true, timeout: 6000 }); } finally { t.remove(); }
  }

  #renderMeta() {
    const n = this.note;
    if (!n || !this.meta) return;
    const catBtn = h('button.chip-btn', { title: __('设置分类'), onclick: (e) => this.#categoryMenu(e.currentTarget) }, __('＋ 分类'));
    const doc = app.doc;
    const linkBtn = doc && !n.docs.some((d) => d.id === doc.id)
      ? h('button.chip-btn', { title: __('把当前打开的文献关联到这条笔记'), onclick: () => { n.docs.push({ id: doc.id, title: doc.title }); this.changed(); this.#renderMeta(); } }, __('＋ 关联当前文献'))
      : null;
    this.meta.replaceChildren(...[
      ...library.noteCategories(n.id).map((id) => library.category(id)).filter(Boolean).map((c) => h('span.cat-tag', { style: { '--c': c.color } }, library.path(c.id))),
      catBtn,
      ...n.docs.map((d) => h('span.doc-chip', { title: __`打开：${d.title}` },
        h('button', { onclick: () => openDocById(d.id) }, `📄 ${clean(d.title).slice(0, 28)}`),
        h('button.x', { title: __('取消关联'), onclick: () => { n.docs = n.docs.filter((x) => x.id !== d.id); this.changed(); this.#renderMeta(); } }, '×'))),
      linkBtn,
    ].filter(Boolean));
  }

  #categoryMenu(anchor) {
    const n = this.note;
    const menu = h('div.pop-menu');
    const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); };
    const outside = (e) => { if (!menu.contains(e.target)) close(); };
    const draw = () => {
      const input = h('input', { placeholder: __('新分类名称，回车创建') });
      input.addEventListener('keydown', async (e) => {
        if (e.key !== 'Enter' || !input.value.trim()) return;
        const c = await library.addCategory(input.value);
        if (c && !library.inCategory('note', n.id, c.id)) await library.toggleNote(n.id, c.id);
        this.#renderMeta();
        draw();
      });
      menu.replaceChildren(...[
        ...library.tree().map(({ c, depth }) => h('label.pop-item', { style: { paddingLeft: `${8 + depth * 16}px` }, title: library.path(c.id) },
          h('input', { type: 'checkbox', checked: library.inCategory('note', n.id, c.id), onchange: async () => {
            await library.toggleNote(n.id, c.id);
            this.#renderMeta();
          } }), h('span.dot', { style: { background: c.color } }), c.name)),
        library.categories.length ? h('div.pop-sep') : null,
        library.categories.length ? h('div.muted.small-text', { style: { padding: '0 6px 4px' } }, __('可以勾选多个；想放到某篇文献下面或调层级，到左侧“分类”里拖动')) : null,
        input].filter(Boolean));
      setTimeout(() => input.focus(), 20);
    };
    draw();
    document.body.append(menu);
    const r = anchor.getBoundingClientRect();
    Object.assign(menu.style, { left: `${Math.min(r.left, window.innerWidth - 240)}px`, top: `${r.bottom + 6}px` });
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  }

  #toolbar() {
    const b = (label, title, run, cls = '') => h(`button.tb${cls}`, { title, onclick: (e) => { e.preventDefault(); run(e.currentTarget); } }, label);
    const menu = (label, title, items) => b(label, title, (anchor) => this.#popup(anchor, items));
    const seg = h('div.seg.small-seg.mode-seg', {}, [['edit', __('编辑')], ['split', __('分栏')], ['preview', __('预览')], ['map', __('导图')]].map(([k, l]) => h('button' + (this.mode === k ? '.on' : ''), {
      title: k === 'map' ? __('把笔记的标题（#、##）和列表（-）画成思维导图；双击节点回到那一行') : undefined,
      onclick: (e) => {
        this.mode = k;
        try { localStorage.setItem('fr.noteMode', k); } catch {}
        this.content.className = `note-content mode-${k}`;
        for (const x of e.currentTarget.parentElement.children) x.classList.toggle('on', x === e.currentTarget);
        if (k === 'map') this.#renderMap();
        else if (k !== 'edit') this.#renderPreview();
      },
    }, l)));
    return h('div.note-toolbar', {},
      b(h('b', {}, 'B'), kb(__('加粗 ⌘B')), () => this.#wrap('**', '**', __('加粗文字'))),
      b(h('i', {}, 'I'), kb(__('斜体 ⌘I')), () => this.#wrap('*', '*', __('斜体文字'))),
      menu('H', __('标题'), [[__('一级标题'), () => this.#linePrefix('# ')], [__('二级标题'), () => this.#linePrefix('## ')], [__('三级标题'), () => this.#linePrefix('### ')]]),
      b(h('span', { html: icon('list') }), __('列表'), () => this.#linePrefix('- ')),
      b('❝', __('引用块'), () => this.#linePrefix('> ')),
      b('∑', __('公式'), (a) => this.#popup(a, FORMULAS.map(([l, tex]) => [l, () => this.#insert(tex.includes('$') ? tex : `$${tex}$`), tex]))),
      b('▦', __('表格'), () => this.#insert(__('\n| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n| 内容 | 内容 | 内容 |\n'), true)),
      menu('📊', __('图表'), [[__('柱状图'), () => this.#insert(`\n${CHART_TEMPLATES.bar}`, true)], [__('条形图'), () => this.#insert(`\n${CHART_TEMPLATES.hbar}`, true)], [__('折线图'), () => this.#insert(`\n${CHART_TEMPLATES.line}`, true)], [__('饼图'), () => this.#insert(`\n${CHART_TEMPLATES.pie}`, true)]]),
      menu('⇄', __('流程图 / 思维导图'), Object.entries(MERMAID_TEMPLATES).map(([l, t]) => [l, () => this.#insert(`\n${t}`, true)])),
      b('🖼', __('插入图片（也可以直接粘贴或拖进来）'), () => this.#pickImage()),
      b('🎙', __('语音备忘：录一段话存进笔记（能转写时顺便转成文字）'), () => import('./voicememo.js').then(async (m) => { const md = await m.recordVoiceMemo(); if (md) { if (this.mode === 'preview') { this.mode = 'split'; this.#renderEditor(); } this.#insert(md, true); } })),
      b('❞', __('插入当前文献的选中文字'), () => { const info = app.selection.info(); if (info) this.insertSelection(info); else toast(__('先在文献里选中一段文字')); }),
      b(h('span', { html: icon('quote') }), __('插入引用 / 参考文献列表'), (a) => this.#citeMenu(a)),
      b('✨', __('AI 润色选中的词、句子或段落（没选中时用光标所在的段落）'), () => this.#polish()),
      h('div', { style: { flex: '1' } }),
      seg,
    );
  }

  #popup(anchor, items) {
    const menu = h('div.pop-menu');
    const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); };
    const outside = (e) => { if (!menu.contains(e.target)) close(); };
    for (const [label, run, hint] of items) {
      menu.append(h('button.pop-item', { onclick: () => { close(); run(); } }, h('span', {}, label), hint ? h('code.hint', {}, hint.length > 28 ? `${hint.slice(0, 26)}…` : hint) : null));
    }
    document.body.append(menu);
    const r = anchor.getBoundingClientRect();
    Object.assign(menu.style, { left: `${Math.min(r.left, window.innerWidth - 300)}px`, top: `${r.bottom + 6}px` });
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  }

  // ---------- 文本操作 ----------

  #insert(text, block = false) {
    const ta = this.ta;
    if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd;
    let t = text;
    if (block && s > 0 && ta.value[s - 1] !== '\n') t = `\n${t}`;
    ta.setRangeText(t, s, e, 'end');
    ta.focus();
    ta.dispatchEvent(new Event('input'));
  }

  #wrap(before, after, placeholder) {
    const ta = this.ta;
    const s = ta.selectionStart, e = ta.selectionEnd;
    const sel = ta.value.slice(s, e) || placeholder;
    ta.setRangeText(`${before}${sel}${after}`, s, e, 'select');
    ta.setSelectionRange(s + before.length, s + before.length + sel.length);
    ta.focus();
    ta.dispatchEvent(new Event('input'));
  }

  #linePrefix(prefix) {
    const ta = this.ta;
    const s = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    let e = ta.value.indexOf('\n', ta.selectionEnd);
    if (e < 0) e = ta.value.length;
    const lines = ta.value.slice(s, e).split('\n').map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : prefix + l.replace(/^#{1,6}\s|^-\s|^>\s/, '')));
    ta.setRangeText(lines.join('\n'), s, e, 'end');
    ta.focus();
    ta.dispatchEvent(new Event('input'));
  }

  #keys(e) {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); e.stopPropagation(); this.#wrap('**', '**', __('加粗文字')); }
    else if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); e.stopPropagation(); this.#wrap('*', '*', __('斜体文字')); }
    else if (e.key === 'Tab') { e.preventDefault(); this.#insert('  '); }
    else if (e.key === 'Escape') { e.stopPropagation(); this.ta.blur(); }
  }

  async #uploadImage(file) {
    if (!file || !/^image\//.test(file.type)) return;
    this.status.textContent = __('正在上传图片…');
    try {
      const r = await api('/api/notes-assets', { method: 'POST', body: file, headers: { 'content-type': file.type } });
      this.#insert(`\n![${(file.name || __('图片')).replace(/\.[^.]+$/, '')}](${r.url})\n`, true);
    } catch (e) { toast(__`图片上传失败：${e.message}`, { error: true }); }
  }

  #paste(e) {
    const file = [...(e.clipboardData?.files || [])].find((f) => /^image\//.test(f.type));
    if (file) { e.preventDefault(); this.#uploadImage(file); }
  }

  #drop(e) {
    const file = [...(e.dataTransfer?.files || [])].find((f) => /^image\//.test(f.type));
    if (file) { e.preventDefault(); e.stopPropagation(); this.#uploadImage(file); }
  }

  #pickImage() {
    const input = h('input', { type: 'file', accept: 'image/*' });
    input.addEventListener('change', () => this.#uploadImage(input.files[0]));
    input.click();
  }

  async #renderPreview() {
    if (!this.preview || this.mode === 'edit') return;
    const md = this.note?.md || '';
    const seq = (this.renderSeq = (this.renderSeq || 0) + 1);
    const el = h('div');
    el.innerHTML = md.trim() ? renderMarkdown(md) : __('<p class="muted">预览会显示在这里。</p>');
    await typeset(el);
    await renderDiagrams(el);
    if (seq !== this.renderSeq) return;
    this.preview.replaceChildren(...el.childNodes);
  }

  // 预览里的出处链接：跳回原文对应的页 / 标注
  #previewClick(e) {
    const a = e.target.closest('a');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (!href.startsWith('#fr:')) return;
    e.preventDefault();
    const q = new URLSearchParams(href.slice(4));
    openDocById(q.get('doc'), { page: q.has('page') ? Number(q.get('page')) : undefined, annot: q.get('annot') || undefined });
  }

  // ---------- 从文献插入 ----------

  // 打开（或新建）一条适合放这段内容的笔记：正在编辑的笔记优先，否则用和当前文献关联的最近一条
  async #target() {
    if (!this.isOpen) this.open();
    if (this.note) return this.note;
    const d = app.doc;
    if (!this.list.length) { try { this.list = await api('/api/notes'); } catch {} }
    const hit = d && this.list.find((n) => n.docs.some((x) => x.id === d.id));
    if (hit) { await this.openNote(hit.id); return this.note; }
    return this.create({ title: d ? __`${d.title} · 阅读笔记` : '' });
  }

  #cite(page, annotId) {
    const d = app.doc;
    if (!d) return '';
    const label = this.#pageLabel(page);
    const q = new URLSearchParams({ doc: d.id, page: String(page) });
    if (annotId) q.set('annot', annotId);
    return __`[《${clean(d.title)}》，第 ${label} 页](#fr:${q.toString()})`;
  }

  // 出处写成文中引用（按设置里的引用格式，带页码），点它仍能跳回原文；还没认出文献信息时退回《标题》，第几页
  async #citeAsync(page, annotId) {
    const d = app.doc;
    const plain = this.#cite(page, annotId);
    if (!d || S.excerptCite === 'title') return plain;
    try {
      const label = this.#pageLabel(page);
      const key = `${d.id}|${label}|${S.citeStyle}`;
      this.citeCache ??= new Map();
      if (!this.citeCache.has(key)) {
        const cite = await import('./cite.js');
        const csl = (await cite.metaFor(d, { identify: false }))?.csl;
        let text = '';
        if (csl) {
          const r = await cite.formatItems([{ ...csl, id: 'd' }], { locator: String(label) });
          const c = r.cites?.d || {};
          text = (c.page || c.notePage || c.paren || c.note || {}).text || '';
        }
        this.citeCache.set(key, text);
      }
      const text = this.citeCache.get(key);
      if (!text) return plain;
      return plain.replace(/^\[[^\]]*\]/, `[${text.replace(/[[\]]/g, '')}]`);
    } catch { return plain; }
  }

  #pageLabel(page) { return app.viewer.pages[page]?.label || page + 1; }

  #linkDoc(n) {
    const d = app.doc;
    if (d && !n.docs.some((x) => x.id === d.id)) n.docs.push({ id: d.id, title: d.title });
  }

  async insertSelection(info) {
    if (!info?.text) return;
    const n = await this.#target();
    if (!n) return;
    this.#linkDoc(n);
    if (this.mode === 'preview') { this.mode = 'split'; this.#renderEditor(); }
    const src = await this.#citeAsync(info.page);
    this.#insert(`\n> ${info.text.replace(/\n+/g, ' ')}\n>\n> —— ${src}\n\n`, true);
    this.#renderMeta();
    toast(__('已加到笔记'));
  }

  async insertAnnotations(list) {
    if (!list?.length) { toast(__('没有可插入的标注')); return; }
    const n = await this.#target();
    if (!n) return;
    this.#linkDoc(n);
    if (this.mode === 'preview') { this.mode = 'split'; this.#renderEditor(); }
    const parts = [];
    for (const a of list) {
      const src = await this.#citeAsync(a.page, a.id);
      parts.push(`${a.text ? `> ${a.text.replace(/\n+/g, ' ')}\n>\n> —— ${src}` : `—— ${src}`}${a.comment ? `\n\n${a.comment}` : ''}`);
    }
    this.#insert(`\n${parts.join('\n\n')}\n\n`, true);
    this.#renderMeta();
    toast(__`已插入 ${list.length} 条标注`);
  }

  // 引用：当前文献的文中引用、参考文献条目；这条笔记关联的所有文献的参考文献列表
  async #citeMenu(anchor) {
    const cite = await import('./cite.js');
    try { await cite.getStyles(); } catch (e) { toast(e.message, { error: true }); return; }
    const style = cite.currentStyle();
    const n = this.note;
    const docs = [...(n?.docs || [])];
    const cur = app.doc;
    if (cur && !docs.some((d) => d.id === cur.id)) docs.unshift({ id: cur.id, title: cur.title });
    if (!docs.length) { toast(__('先打开一篇文献，或者在笔记里关联文献')); return; }
    const items = [];
    const insertForms = async (doc, keys) => {
      const csl = (await cite.cslForDocs([doc]))[doc.id];
      if (!csl) { toast(__`“${doc.title}”还没有文献信息：打开它，在左侧栏“引用”里确认一下`, { timeout: 5000 }); return; }
      const locator = cur && doc.id === cur.id ? await cite.printedPage(app.viewer.currentPageIndex()) : undefined;
      const r = await cite.formatItems([{ ...csl, id: 'd' }], { locator: keys.includes('page') ? locator : undefined });
      const c = r.cites.d || {};
      const f = keys.map((k) => c[k]).find((x) => x?.text);
      if (!f) return;
      const before = this.ta.value.slice(0, this.ta.selectionStart).slice(-1);
      this.#insert(`${before && /[\p{L}\p{N}).,;:!?”’]/u.test(before) ? ' ' : ''}${cite.htmlToMd(f.html)}`);
    };
    if (cur) {
      items.push([__`文中引用（${style.kind === 'note' ? __('脚注') : __('括号式')}）`, () => insertForms({ id: cur.id, title: cur.title }, ['paren', 'note']), cur.title]);
      items.push([__('文中引用（带当前页码）'), () => insertForms({ id: cur.id, title: cur.title }, ['page', 'notePage', 'paren']), cur.title]);
      if (style.kind !== 'note' && style.kind !== 'numeric') items.push([__('文中引用（叙述式）'), () => insertForms({ id: cur.id, title: cur.title }, ['narrative', 'paren']), cur.title]);
    }
    for (const d of docs.filter((x) => !cur || x.id !== cur.id).slice(0, 10)) items.push([__`引用：${d.title.slice(0, 26) || d.id}`, () => insertForms(d, ['paren', 'note'])]);
    items.push([__`在文末插入参考文献列表（${docs.length} 篇，${style.label}）`, async () => {
      const csl = await cite.cslForDocs(docs);
      const list = docs.filter((d) => csl[d.id]).map((d) => ({ ...csl[d.id], id: d.id }));
      if (!list.length) { toast(__('关联的文献都还没有文献信息'), { error: true }); return; }
      const r = await cite.formatItems(list);
      const md = __`\n\n## 参考文献\n\n${r.bib.map((b) => cite.htmlToMd(b.html)).join('\n\n')}\n`;
      this.ta.value = this.ta.value.replace(/\s*$/, '') + md;
      this.ta.dispatchEvent(new Event('input'));
      const missing = docs.length - list.length;
      toast(__`已插入 ${r.bib.length} 条参考文献${missing ? __`，${missing} 篇还没有文献信息` : ''}`);
    }]);
    items.push([__`切换引用格式（现在：${style.label}）`, () => app.settingsModal.open('cite')]);
    this.#popup(anchor, items);
  }

  async #exportMenu(anchor) {
    await this.save();
    const { exportNote } = await import('./noteexport.js');
    this.#popup(anchor, [
      [__('导出 Word（出处 → 文中引用，文末加参考文献）'), () => exportNote(this.note, 'docx', { cite: true })],
      [__('导出 Word（.docx，原样）'), () => exportNote(this.note, 'docx')],
      [__('导出 PDF'), () => exportNote(this.note, 'pdf')],
      [__('导出 Markdown（出处 → 文中引用 + 参考文献）'), () => exportNote(this.note, 'md', { cite: true })],
      [__('导出 Markdown（.md，原样）'), () => exportNote(this.note, 'md')],
      [__('复制 Markdown'), () => exportNote(this.note, 'copy')],
    ]);
  }
}

// 词级对比：中文按字，其他按词；太长就不比，直接显示结果
function diffNodes(a, b) {
  const tok = (t) => t.match(/[\u4e00-\u9fff]|\s+|[^\s\u4e00-\u9fff]+/g) || [];
  const A = tok(a), B = tok(b);
  if (A.length * B.length > 600000) return [document.createTextNode(b)];
  const n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  const push = (cls, t) => { const last = out[out.length - 1]; if (last && last.cls === cls) last.t += t; else out.push({ cls, t }); };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { push('', A[i]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) { push('del', A[i]); i++; }
    else { push('ins', B[j]); j++; }
  }
  while (i < n) push('del', A[i++]);
  while (j < m) push('ins', B[j++]);
  return out.map(({ cls, t }) => (cls ? h(`${cls}.polish-${cls}`, {}, t) : document.createTextNode(t)));
}
