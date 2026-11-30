// 侧栏里两块和“整理”有关的内容：
//   全部文献的标注：阅读器自己的标注 + Zotero（我的文库和群组）里的标注，按文献分组，可按颜色、分类、关键词筛选，点一下跳到原文
//   分类：给文献和笔记归类，点分类看里面的文献和笔记
import { h, api, toast, downloadBlob, fmtTime, fullTime } from './util.js';
import { app, COLORS } from './app.js';
import { library, openDocById, CATEGORY_COLORS } from './library.js';
import { colorName } from './annotations.js';
import { STATUS, statusOf } from './status.js';

import { t as __ } from '/js/i18n.js';
const clean = (s) => String(s || '').replace(/[⁨⁩]/g, '');
const TYPE_NAME = { highlight: __('高亮'), underline: __('下划线'), note: __('便签'), text: __('文本框'), image: __('区域'), ink: __('手绘') };

// ---------- 全部文献的标注 ----------
const allState = { q: '', color: null, cat: '', data: null, collapsed: new Set() };

export async function renderAllAnnotations(box, { fresh = false } = {}) {
  box.replaceChildren(h('div.muted.small-text', { style: { padding: '12px 8px' } }, __('正在汇总所有文献的标注…')));
  try {
    if (fresh || !allState.data) allState.data = await api(`/api/annotations/all${fresh ? '?fresh=1' : ''}`);
    await library.ready;
  } catch (e) { box.replaceChildren(h('div.note-box', {}, e.message)); return; }
  const { docs, zotero } = allState.data;
  box.replaceChildren();
  const search = h('input.search', { placeholder: __('搜索所有标注、评论、文献标题'), value: allState.q });
  box.append(h('div.row', { style: { padding: '0 4px 8px', gap: '6px' } }, search, h('button.chip', { title: __('重新汇总'), onclick: () => renderAllAnnotations(box, { fresh: true }) }, __('刷新'))));
  if (!zotero.ok && zotero.error) box.append(h('div.muted.small-text', { style: { padding: '0 8px 6px' } }, __`Zotero 的标注没有读到：${zotero.error}`));

  // 颜色和分类筛选
  const colors = new Map();
  for (const d of docs) for (const a of d.annotations) colors.set(a.color, (colors.get(a.color) || 0) + 1);
  const order = [...COLORS.map((c) => c.hex).filter((c) => colors.has(c)), ...[...colors.keys()].filter((c) => !COLORS.some((x) => x.hex === c))];
  box.append(h('div.color-chips', {}, order.map((c) => h('button.color-chip' + (allState.color === c ? '.on' : ''), {
    style: { '--c': c }, onclick: () => { allState.color = allState.color === c ? null : c; renderAllAnnotations(box); },
  }, h('span.dot'), colorName(c), h('span.n', {}, colors.get(c))))));
  if (library.categories.length) {
    const sel = h('select.cat-select', {}, h('option', { value: '' }, __('全部分类')), ...library.tree().map(({ c, depth }) => h('option', { value: c.id }, `${'　'.repeat(depth)}${c.name}`)));
    sel.value = allState.cat;
    sel.addEventListener('change', () => { allState.cat = sel.value; draw(); });
    box.append(h('div', { style: { padding: '0 6px 6px' } }, sel));
  }
  const info = h('div.muted.small-text', { style: { padding: '2px 8px 6px' } });
  const listEl = h('div');
  box.append(info, listEl);
  const filtered = () => {
    const q = allState.q.trim().toLowerCase();

    const out = [];
    for (const d of docs) {
      if (allState.cat && !library.inCategory('doc', d.id, allState.cat)) continue; // 选上级分类也包括下面各层
      const titleHit = q && `${d.title} ${d.creators}`.toLowerCase().includes(q);
      const items = d.annotations.filter((a) => (!allState.color || a.color === allState.color) &&
        (!q || titleHit || `${a.text} ${a.comment} ${d.colorLabels?.[a.color] || ''}`.toLowerCase().includes(q)));
      if (items.length) out.push({ d, items });
    }
    return out;
  };
  const draw = () => {
    const groups = filtered();
    const n = groups.reduce((s, g) => s + g.items.length, 0);
    info.textContent = __`${groups.length} 篇文献 · ${n} 条标注`;
    listEl.replaceChildren();
    if (!groups.length) { listEl.append(h('div.muted.small-text', { style: { padding: '20px 8px', textAlign: 'center' } }, __('没有符合条件的标注'))); return; }
    for (const { d, items } of groups) {
      const collapsed = allState.collapsed.has(d.id);
      const cats = library.docCategories(d.id).map((id) => library.category(id)).filter(Boolean);
      const head = h('div.doc-group-head' + (app.doc?.id === d.id ? '.current' : ''), {
        onclick: () => { collapsed ? allState.collapsed.delete(d.id) : allState.collapsed.add(d.id); draw(); },
      }, h('span.caret', {}, collapsed ? '▸' : '▾'),
      h('div.dt', {}, h('div.t', {}, clean(d.title) || __('（无标题）')),
        h('div.m', {}, [clean(d.creators), d.year].filter(Boolean).join(' · '), ...cats.map((c) => h('span.cat-tag', { style: { '--c': c.color }, title: library.path(c.id) }, c.name)))),
      h('span.n', {}, items.length),
      h('button.chip', { title: __('打开这篇文献'), onclick: (e) => { e.stopPropagation(); openDocById(d.id, d); } }, __('打开')));
      listEl.append(head);
      if (collapsed) continue;
      for (const a of items) {
        const label = d.colorLabels?.[a.color];
        listEl.append(h('div.annot-item', { style: { borderLeftColor: a.color }, onclick: () => openDocById(d.id, { ...d, annot: a.id, page: a.page }) },
          a.text ? h('div.q', {}, a.text) : h('div.q.muted', {}, `（${TYPE_NAME[a.type] || a.type}）`),
          a.comment ? h('div.c', {}, a.comment) : null,
          h('div.m', {}, h('span', {}, __`${TYPE_NAME[a.type] || a.type} · 第 ${a.pageLabel || a.page + 1} 页`),
            label ? h('span.color-tag.small', { style: { '--c': a.color } }, label) : null,
            h('span', { style: { marginLeft: 'auto' } }, a.origin === 'zotero' ? 'Zotero' : ''),
            a.modified || a.created ? h('span.when', { title: [a.created ? __`添加：${fullTime(a.created)}` : '', a.modified ? __`修改：${fullTime(a.modified)}` : ''].filter(Boolean).join('\n') }, fmtTime(a.modified || a.created)) : null)));
      }
    }
  };
  search.addEventListener('input', () => { allState.q = search.value; draw(); });
  draw();
  box.append(h('div.row', { style: { padding: '10px 4px', flexWrap: 'wrap', gap: '6px' } },
    h('button.btn.small', { onclick: () => downloadBlob(new Blob([allMarkdown(filtered())], { type: 'text/markdown' }), __('全部标注.md')) }, __('导出 .md')),
    h('button.btn.small', { onclick: () => { navigator.clipboard.writeText(allMarkdown(filtered())); toast(__('已复制')); } }, __('复制为 Markdown')),
  ));
}

function allMarkdown(groups) {
  const out = [__('# 标注汇总'), ''];
  for (const { d, items } of groups) {
    out.push(`## ${clean(d.title) || __('（无标题）')}`, [clean(d.creators), d.year].filter(Boolean).join(' · '), '');
    for (const a of items) {
      const label = d.colorLabels?.[a.color];
      out.push(__`> ${a.text ? a.text.replace(/\n/g, ' ') : `（${TYPE_NAME[a.type] || a.type}）`}（第 ${a.pageLabel || a.page + 1} 页${label ? ` · ${label}` : ''}）`);
      if (a.comment) out.push('', a.comment);
      out.push('');
    }
  }
  return out.join('\n');
}

// ---------- 分类（整理树） ----------
// 分类、文献、笔记都可以拖来拖去：拖到一行的上 / 下边缘 = 放在它前 / 后，拖到中间 = 放进它下面（不限层数）。
// 按住 ⌥（Windows：Alt）松手 = 在新位置再放一份（同一篇文献可以出现在多个分类里）。
const catState = { collapsed: new Set(), renaming: null, adding: null };
const DND_NODE = 'application/x-fr-node';
const DND_ITEM = 'application/x-fr-item';

// 阅读状态小圆点（未读 / 在读 / 已读）
function statusDot(id) {
  const s = statusOf(id);
  return s ? h(`span.rs-badge.rs-${s}`, { title: __`阅读状态：${STATUS[s]}` }) : null;
}

function popMenu(anchor, items) {
  const menu = h('div.pop-menu');
  const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); };
  const outside = (e) => { if (!menu.contains(e.target)) close(); };
  for (const [label, run, depth = 0] of items) menu.append(h('button.pop-item', { style: { paddingLeft: `${8 + depth * 14}px` }, onclick: () => { close(); run(); } }, label));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  Object.assign(menu.style, { left: `${Math.min(r.left, window.innerWidth - 240)}px`, top: `${Math.min(r.bottom + 4, window.innerHeight - 200)}px` });
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
}

// 让别处的东西（笔记列表、当前文献）也能拖进整理树
export function makeDraggable(el, item) {
  el.draggable = true;
  el.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData(DND_ITEM, JSON.stringify(item));
    e.dataTransfer.setData('text/plain', item.title || '');
    e.dataTransfer.effectAllowed = 'copyMove';
  });
}

export async function renderCategories(box) {
  box.replaceChildren(h('div.muted.small-text', { style: { padding: '12px 8px' } }, __('加载中…')));
  await library.ready;
  let notes = [];
  try { notes = await api('/api/notes'); } catch {}
  const noteTitle = new Map(notes.map((n) => [n.id, n.title || __('未命名笔记')]));
  box.replaceChildren();
  const rerender = () => renderCategories(box);
  const doc = app.doc;
  const cats = library.tree();

  // 当前文献：点分类放进去 / 移出；也可以把标题拖进下面的树里任意位置
  if (doc) {
    const mine = new Set(library.docCategories(doc.id));
    const title = h('div.t.drag-src', { title: __('可以把它拖到下面的任意位置') }, `📄 ${clean(doc.title)}`);
    makeDraggable(title, { kind: 'doc', ref: doc.id, title: doc.title, meta: { title: doc.title, path: doc.path, zotero: doc.zotero } });
    box.append(h('div.section-title', {}, __('当前文献')),
      h('div.doc-cats', {}, title,
        h('div.cat-chips', {}, cats.length
          ? cats.map(({ c, depth }) => h('button.cat-chip' + (mine.has(c.id) ? '.on' : ''), {
            style: { '--c': c.color }, title: `${library.path(c.id)}\n${mine.has(c.id) ? __('点一下移出这个分类') : __('点一下放进这个分类')}`,
            onclick: async () => { await library.toggleDoc(doc, c.id); rerender(); },
          }, h('span.dot'), depth ? library.path(c.id) : c.name))
          : h('span.muted.small-text', {}, __('先在下面新建分类，再点分类把这篇文献放进去'))),
        cats.length ? h('div.muted.small-text', { style: { padding: '2px 2px 0' } }, __('可以同时放进多个分类；也可以把上面的标题拖进下面的树里。')) : null));
  }

  // 新建顶层分类
  const input = h('input.search', { placeholder: __('新建阅读器分类，比如“第一章”“方法”“待读”，回车') });
  input.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !input.value.trim()) return;
    await library.addCategory(input.value);
    rerender();
  });
  box.append(h('div.section-title', {}, __('阅读器分类')),
    h('div.muted.small-text', { style: { padding: '0 8px 6px', lineHeight: 1.6 } }, __('只在阅读器里用的整理树，可以放 Zotero 文献、本地 PDF 和笔记。想在 Zotero 里也有：鼠标移到分类上点 Z 图标“同步到 Zotero 分类”。')),
    h('div', { style: { padding: '0 4px 8px' } }, input));

  const flat = library.flat();
  if (!flat.length) {
    box.append(h('div.muted.small-text', { style: { padding: '8px 10px', lineHeight: 1.7 } }, __('新建分类后，把文献、笔记放进去，并且可以拖动它们自由安排层级：分类下面放文献，文献下面放它的笔记，笔记下面再放别的……不限层数。')));
    return;
  }

  // 统计：分类下面（任意层）有几篇文献、几条笔记
  const countInside = (id) => {
    let docs = 0, nn = 0;
    const walk = (p) => { for (const k of library.childNodes(p)) { if (k.kind === 'doc') docs++; else if (k.kind === 'note') nn++; walk(k.id); } };
    walk(id);
    return [docs, nn];
  };

  const treeEl = h('div.otree');
  let dragId = null;
  const clearMarks = () => treeEl.querySelectorAll('.drop-before, .drop-after, .drop-inside').forEach((x) => x.classList.remove('drop-before', 'drop-after', 'drop-inside'));
  const zone = (row, e) => {
    const r = row.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    return y < 0.28 ? 'before' : y > 0.72 ? 'after' : 'inside';
  };
  const accept = (e) => [...e.dataTransfer.types].some((t) => t === DND_NODE || t === DND_ITEM);

  async function dropOn(target, where, e) {
    const parent = where === 'inside' ? target?.id || null : target?.parent || null;
    const pos = where === 'before' ? { before: target.id } : where === 'after' ? { after: target.id } : {};
    const nodeId = e.dataTransfer.getData(DND_NODE);
    if (nodeId) {
      const n = library.node(nodeId);
      if (!n) return;
      if (target && (target.id === n.id || library.isInside(target.id, n.id))) { toast(__('不能放进它自己的下级里')); return; }
      if (e.altKey && n.kind !== 'cat') await library.place(n.kind, n.ref, parent, pos); // ⌥：再放一份
      else await library.moveNode(n.id, parent, pos);
    } else {
      let item;
      try { item = JSON.parse(e.dataTransfer.getData(DND_ITEM) || 'null'); } catch {}
      if (!item?.kind || !item.ref) return;
      await library.place(item.kind, item.ref, parent, pos, item.meta);
    }
    if (where === 'inside' && target) catState.collapsed.delete(target.id);
    rerender();
  }

  for (const { n, depth } of flat) {
    // 被收起的节点下面不显示
    let hidden = false;
    for (let p = library.node(n.parent); p; p = library.node(p.parent)) if (catState.collapsed.has(p.id)) { hidden = true; break; }
    if (hidden) continue;
    const kids = library.childNodes(n.id).length;
    const collapsed = catState.collapsed.has(n.id);
    const caret = h('button.caret', { title: collapsed ? __('展开') : __('收起'), onclick: (e) => { e.stopPropagation(); collapsed ? catState.collapsed.delete(n.id) : catState.collapsed.add(n.id); rerender(); } }, kids ? (collapsed ? '▸' : '▾') : '');
    const act = (ic, title, run) => h('button.icon-btn.small.cat-act', { title, 'data-icon': ic, onclick: (e) => { e.stopPropagation(); run(e.currentTarget); } });
    let row;
    if (n.kind === 'cat') {
      const c = library.category(n.ref);
      if (!c) continue;
      let name;
      if (catState.renaming === c.id) {
        name = h('input.cat-rename', { value: c.name });
        const done = async (save) => {
          if (catState.renaming !== c.id) return;
          catState.renaming = null;
          if (save && name.value.trim() && name.value.trim() !== c.name) await library.renameCategory(c.id, name.value);
          rerender();
        };
        name.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); });
        name.addEventListener('blur', () => done(true));
        name.addEventListener('click', (e) => e.stopPropagation());
        setTimeout(() => { name.focus(); name.select(); }, 20);
      } else {
        name = h('span.cat-name', { title: __('双击改名') }, c.name);
        name.addEventListener('dblclick', (e) => { e.stopPropagation(); catState.renaming = c.id; rerender(); });
      }
      const [dn, nn] = countInside(n.id);
      row = h('div.cat-row.otree-row.k-cat', { onclick: () => { if (kids) { collapsed ? catState.collapsed.delete(n.id) : catState.collapsed.add(n.id); rerender(); } } },
        caret,
        h('button.cat-dot', { style: { background: c.color }, title: __('换颜色'), onclick: async (e) => { e.stopPropagation(); await library.recolorCategory(c.id); rerender(); } }),
        name,
        h('span.cat-count.muted.small-text', { title: __`文献 ${dn} · 笔记 ${nn}` }, dn + nn ? `${dn + nn}` : ''),
        h('span.cat-acts', {},
          act('pencil', __('改名'), () => { catState.renaming = c.id; rerender(); }),
          act('plus', __('在下面建子分类'), () => { catState.adding = n.id; catState.collapsed.delete(n.id); rerender(); }),
          act('save', __('把这个分类（含子分类）里的 PDF 复制到一个文件夹'), () => {
            const seen = new Set();
            const items = [];
            const walk = (pid, depth) => {
              if (depth > 60) return;
              for (const k of library.childNodes(pid)) {
                if (k.kind === 'doc' && !seen.has(k.ref)) {
                  seen.add(k.ref);
                  const d = library.data.docs[k.ref] || {};
                  const m = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(k.ref);
                  items.push(m ? { zoteroKey: m[2], zoteroLib: m[1] || '', title: d.title } : { path: d.path || k.ref.replace(/^path:/, ''), title: d.title });
                }
                walk(k.id, depth + 1);
              }
            };
            walk(n.id, 0);
            import('./localfiles.js').then((m) => m.exportToFolder(items, c.name));
          }),
          act('quote', __('复制这个分类（含子分类）里所有文献的参考文献列表（默认引用格式，可在设置 → 引用里换）'), () => {
            const seen = new Set();
            const docs = [];
            const walk = (pid, depth) => {
              if (depth > 60) return;
              for (const k of library.childNodes(pid)) {
                if (k.kind === 'doc' && !seen.has(k.ref)) { seen.add(k.ref); const d = library.data.docs[k.ref] || {}; docs.push({ id: k.ref, title: d.title || '', zoteroKey: d.zoteroKey || null, zoteroLib: d.zoteroLib || null }); }
                walk(k.id, depth + 1);
              }
            };
            walk(n.id, 0);
            import('./cite.js').then((m) => m.copyBibliography(docs, { title: c.name }));
          }),
          act('zotero', c.zotero ? __('再同步到 Zotero 分类（补上新加的文献）') : __('同步到 Zotero 分类：在 Zotero 里建同名分类，把这里的文献放进去'), () => import('./zsync.js').then((m) => m.syncCategoryToZotero(c.id))),
          act('trash', __('删除分类（里面的东西上移一级，文献和笔记本身不会删除）'), async () => {
            if (!confirm(__`删除分类「${c.name}」？\n里面的子分类、文献和笔记会上移一级，文献和笔记本身不会被删除。`)) return;
            await library.removeCategory(c.id);
            rerender();
          })));
    } else if (n.kind === 'doc') {
      const d = library.data.docs[n.ref] || {};
      row = h('div.cat-row.otree-row.k-doc', {
        // 右键：改名、加入 Zotero、复制到文件夹、阅读状态
        oncontextmenu: (e) => { e.preventDefault(); import('./localfiles.js').then((m) => m.localDocMenu(e, { id: n.ref, title: d.title, path: d.path || (n.ref.startsWith('path:') ? n.ref.slice(5) : null), zoteroKey: d.zoteroKey, zoteroLib: d.zoteroLib })); },
      },
        caret,
        h('button.list-link', { title: __`打开：${d.title || n.ref}\n右键：改名、加入 Zotero、阅读状态…`, onclick: (e) => { e.stopPropagation(); openDocById(n.ref, d); } }, `📄 ${clean(d.title) || n.ref.replace(/^path:.*\//, '')}`),
        statusDot(n.ref),
        h('span.cat-acts', {},
          act('notebook', __('在这篇下面新建笔记'), async () => { await app.notes.create({ title: __`${clean(d.title)} · 笔记`, docs: [{ id: n.ref, title: d.title || '' }], parentNode: n.id }); rerender(); }),
          act('close', __('从这里移出（文献本身不会删除）'), async () => { await library.removeNode(n.id); rerender(); })));
    } else {
      const t = noteTitle.get(n.ref);
      row = h('div.cat-row.otree-row.k-note' + (t ? '' : '.gone'), {},
        caret,
        h('button.list-link', { title: t ? __`打开笔记：${t}` : __('这条笔记已删除'), onclick: (e) => { e.stopPropagation(); if (t) app.notes.openNote(n.ref); } }, `📝 ${t || __('（已删除的笔记）')}`),
        h('span.cat-acts', {}, act('close', __('从这里移出（笔记本身不会删除）'), async () => { await library.removeNode(n.id); rerender(); })));
    }
    row.style.paddingLeft = `${4 + depth * 16}px`;
    row.dataset.node = n.id;
    row.draggable = catState.renaming !== n.ref;
    row.addEventListener('dragstart', (e) => {
      dragId = n.id;
      e.dataTransfer.setData(DND_NODE, n.id);
      e.dataTransfer.setData('text/plain', row.textContent.trim());
      e.dataTransfer.effectAllowed = 'copyMove';
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => { row.classList.remove('dragging'); clearMarks(); dragId = null; });
    row.addEventListener('dragover', (e) => {
      if (!accept(e)) return;
      e.preventDefault();
      const self = dragId && (dragId === n.id || library.isInside(n.id, dragId));
      e.dataTransfer.dropEffect = self ? 'none' : (e.altKey ? 'copy' : 'move');
      clearMarks();
      if (!self) row.classList.add(`drop-${zone(row, e)}`);
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after', 'drop-inside'));
    row.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); const where = zone(row, e); clearMarks(); dropOn(n, where, e); });
    treeEl.append(row);

    if (catState.adding === n.id) {
      const sub = h('input.search', { placeholder: __('子分类名称，回车创建（Esc 取消）') });
      sub.addEventListener('keydown', async (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { catState.adding = null; rerender(); return; }
        if (e.key !== 'Enter' || !sub.value.trim()) return;
        await library.addCategory(sub.value, null, n.kind === 'cat' ? n.ref : null, { parentNode: n.id });
        catState.adding = null;
        rerender();
      });
      treeEl.append(h('div', { style: { padding: `2px 6px 6px ${22 + (depth + 1) * 16}px` } }, sub));
      setTimeout(() => sub.focus(), 20);
    }
  }
  // 拖到最下面的空白处 = 放到顶层最后
  const end = h('div.otree-end', {}, __('拖到这里放到最外层'));
  end.addEventListener('dragover', (e) => { if (!accept(e)) return; e.preventDefault(); end.classList.add('on'); });
  end.addEventListener('dragleave', () => end.classList.remove('on'));
  end.addEventListener('drop', (e) => { e.preventDefault(); end.classList.remove('on'); dropOn(null, 'inside', e); });
  treeEl.append(end);
  box.append(treeEl);
  box.append(h('div.muted.small-text', { style: { padding: '10px 10px', lineHeight: 1.7 } },
    __('拖动任意一行来安排层级：拖到一行的上边缘或下边缘 = 放在它前面或后面，拖到中间 = 放进它下面（不限层数）。按住 ⌥（Windows：Alt）松手 = 在新位置再放一份。笔记本里的笔记也可以直接拖进来。鼠标移到一行上会出现按钮：✎ 改名、＋ 子分类、📓 在文献下新建笔记、× 从这里移出、🗑 删除分类。')));
  void CATEGORY_COLORS;
  const { fillIcons } = await import('./icons.js');
  fillIcons(box);
}
