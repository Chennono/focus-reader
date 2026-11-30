// 把一个阅读器分类（含子分类）同步成 Zotero 分类：建同名的 Zotero 分类（子分类也建），
// Zotero 里的文献放进去，本地 PDF 可以顺便复制进 Zotero。同步过的会记住对应关系，下次只补新加的。
import { h, api, toast, stripTags } from './util.js';
import { app } from './app.js';
import { library } from './library.js';
import { dialog, zoteroDocId, renameInVocabulary } from './localfiles.js';

import { t as __ } from '/js/i18n.js';
const enc = encodeURIComponent;
const ZID = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/;

export async function syncCategoryToZotero(catId) {
  await library.ready;
  const cat = library.category(catId);
  const root = library.catNode(catId);
  if (!cat || !root) return;
  let libs;
  try { libs = await api('/api/zotero/libraries'); } catch (e) { toast(__`Zotero 没连上：${e.message}`, { error: true, timeout: 7000 }); return; }
  const lib0 = cat.zotero?.lib || app.sidebar?.zq?.lib || 'user';
  const libSel = h('select.cite-input', {}, ...libs.map((l) => h('option', { value: l.id, selected: l.id === lib0 }, l.name)));
  const parentSel = h('select.cite-input');
  const copyLocal = h('input', { type: 'checkbox', checked: true });
  const info = h('div.muted.small-text');
  let colls = [];
  const plan = () => {
    // 树里每个分类节点 → 相对路径；每篇文献 → 它直接所在的分类节点
    const cats = [], docs = [];
    const walk = (nid, depth) => {
      if (depth > 40) return;
      for (const k of library.childNodes(nid)) {
        if (k.kind === 'cat') { cats.push({ node: k, parent: nid }); walk(k.id, depth + 1); }
        else if (k.kind === 'doc') { docs.push({ ref: k.ref, parent: nid }); walk(k.id, depth + 1); }
        else walk(k.id, depth + 1);
      }
    };
    walk(root.id, 0);
    return { cats, docs };
  };
  const describe = () => {
    const { cats, docs } = plan();
    const lib = libSel.value;
    const uniq = [...new Map(docs.map((d) => [d.ref, d])).values()];
    const inLib = uniq.filter((d) => { const m = ZID.exec(d.ref); return m && (m[1] || 'user') === lib; }).length;
    const local = uniq.filter((d) => !ZID.test(d.ref) && (library.data.docs[d.ref]?.path || d.ref.startsWith('path:'))).length;
    const other = uniq.length - inLib - local;
    info.textContent = __`“${cat.name}”${cats.length ? __`和 ${cats.length} 个子分类` : ''}：${inLib} 篇已在这个 Zotero 文库里，会放进对应的 Zotero 分类；${local} 篇是本地 PDF${other ? __`；${other} 篇在别的文库或找不到文件，会跳过` : ''}。`;
  };
  const loadColls = async () => {
    colls = await api(`/api/zotero/collections?lib=${enc(libSel.value)}`).catch(() => []);
    const path = (c) => { const out = [c.name]; let p = colls.find((x) => x.key === c.parent); for (let i = 0; p && i < 20; i++) { out.unshift(p.name); p = colls.find((x) => x.key === p.parent); } return out.join(' › '); };
    parentSel.replaceChildren(h('option', { value: '' }, __('（Zotero 文库的最上层）')), ...colls.map((c) => h('option', { value: c.key }, path(c))).sort((a, b) => a.textContent.localeCompare(b.textContent, 'zh')));
    describe();
  };
  libSel.addEventListener('change', loadColls);
  await loadColls();
  const linked = cat.zotero && cat.zotero.lib === libSel.value && colls.some((c) => c.key === cat.zotero.key);
  const body = h('div.cite-form', {},
    h('div.muted.small-text', {}, linked
      ? __`“${cat.name}”已经和 Zotero 分类“${colls.find((c) => c.key === cat.zotero.key)?.name}”对应：这次只把新加的文献补进去。`
      : __`会在 Zotero 里建一个同名分类“${cat.name}”（子分类也建成 Zotero 子分类；同名的已经有了就直接用），把文献放进去。之后在阅读器里给这个分类加了文献，再同步一次就行。`),
    h('label.cite-field', {}, h('span', {}, __('Zotero 文库')), libSel),
    linked ? null : h('label.cite-field', {}, h('span', {}, __('建在哪个 Zotero 分类下面')), parentSel),
    h('label.cite-line', {}, copyLocal, h('span', {}, __('本地 PDF 也复制进 Zotero（之后标注、笔记、阅读进度都跟过去）'))),
    info);
  dialog(__`同步到 Zotero 分类：${cat.name}`, body, [[__('取消')], [__('同步'), () => { run(libSel.value, linked ? null : parentSel.value, copyLocal.checked); return true; }, true]]);

  async function run(lib, parentKey, withLocal) {
    const t = toast(__('正在同步到 Zotero…'), { timeout: 600000 });
    try {
      colls = await api(`/api/zotero/collections?lib=${enc(lib)}`).catch(() => []);
      const ensure = async (c, parent) => {
        // 记着的对应关系还在：直接用
        if (c.zotero && c.zotero.lib === lib && colls.some((x) => x.key === c.zotero.key)) return c.zotero.key;
        const same = colls.find((x) => x.name === c.name && (x.parent || '') === (parent || ''));
        const key = same?.key || (await api('/api/zotero/collection', { method: 'POST', json: { action: 'create', lib, name: c.name, parent: parent || undefined } })).key;
        if (!same) colls.push({ key, name: c.name, parent: parent || null });
        c.zotero = { lib, key };
        return key;
      };
      const keyOfNode = new Map([[root.id, await ensure(cat, parentKey)]]);
      const { cats, docs } = plan();
      for (const { node, parent } of cats) keyOfNode.set(node.id, await ensure(library.category(node.ref), keyOfNode.get(parent)));
      await library.save(); // 记住对应关系
      // 文献：按目标 Zotero 分类分组，一次放一批
      const groups = new Map();
      let copied = 0, skipped = 0, n = 0;
      for (const d of docs) {
        const target = keyOfNode.get(d.parent) || keyOfNode.get(root.id);
        const m = ZID.exec(d.ref);
        if (m) {
          if ((m[1] || 'user') !== lib) { skipped++; continue; }
          if (!groups.has(target)) groups.set(target, []);
          groups.get(target).push(m[2]);
          continue;
        }
        const meta = library.data.docs[d.ref] || {};
        const path = meta.path || (d.ref.startsWith('path:') ? d.ref.slice(5) : null);
        if (!withLocal || !path) { skipped++; continue; }
        t.textContent = __`正在把本地 PDF 复制进 Zotero ${++n}：${stripTags(meta.title || '')}`;
        try {
          const csl = (await api(`/api/cite/meta?id=${enc(d.ref)}`).catch(() => null))?.meta?.csl || undefined;
          const r = await api('/api/zotero/import', { method: 'POST', json: { path, lib, collection: target, csl, title: stripTags(meta.title || '') || undefined } });
          const newId = zoteroDocId(r.attachmentKey, r.lib);
          await api('/api/fs/migrate', { method: 'POST', json: { oldId: d.ref, newId, zoteroKey: r.attachmentKey, zoteroLib: r.lib === 'user' ? '' : r.lib, title: stripTags(meta.title || '') } });
          renameInVocabulary({ oldId: d.ref, newId, zoteroKey: r.attachmentKey, zoteroLib: r.lib === 'user' ? '' : r.lib });
          copied++;
        } catch (e) { skipped++; console.warn(e); }
      }
      let moved = 0;
      for (const [to, keys] of groups) {
        const r = await api('/api/zotero/move', { method: 'POST', json: { lib, keys: [...new Set(keys)], to, copy: true } });
        moved += r.moved || 0;
      }
      if (copied) await library.load();
      t.remove();
      toast(__`已同步到 Zotero 分类“${cat.name}”：放进 ${moved} 篇${copied ? __`，复制进 Zotero ${copied} 篇本地 PDF` : ''}${skipped ? __`，跳过 ${skipped} 篇` : ''}`, { timeout: 7000 });
      if (app.sidebar.isOpen) app.sidebar.refresh();
    } catch (e) {
      t.remove();
      toast(e.message, { error: true, timeout: 9000 });
    }
  }
}
