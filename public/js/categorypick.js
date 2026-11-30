// 把文献放进阅读器的分类：勾选已有分类、新建分类（可写“方法/网络分析”这样的路径）、让 AI 推荐。
// 右键菜单、第一次打开新 PDF、导入文件夹都用这一个对话框。
import { h, api, toast, stripTags } from './util.js';
import { S } from './settings.js';
import { app } from './app.js';
import { library } from './library.js';
import { dialog } from './localfiles.js';

import { t as __ } from '/js/i18n.js';
const slash = (id) => library.path(id).split(' › ').join('/');

// docs：[{ id, title, path?, zoteroKey?, zoteroLib? }]
// 选项：apply = false 时不直接改，只返回选中的分类 id（导入文件夹用）；hint：对话框上方的说明；extra：附加的勾选项
export async function pickCategories(docs, { title, hint, apply = true, extra = null, aiText = null } = {}) {
  await library.ready;
  docs = docs.filter((d) => d?.id);
  const single = docs.length === 1;
  // 已经在的分类：一篇时显示它现在在哪些分类；多篇时只勾所有篇都在的
  const initial = new Set(apply ? (docs.length ? docs.map((d) => library.directDocCategories(d.id)).reduce((a, b) => a.filter((x) => b.includes(x))) : []) : []);
  const chosen = new Set(initial);
  const aiPicked = new Set();
  const pending = []; // 新建（还没建）的分类路径
  const chipBox = h('div.cat-chips.cp-chips');
  const newBox = h('div.cat-chips.cp-chips');
  const draw = () => {
    const cats = library.tree();
    chipBox.replaceChildren(...(cats.length ? cats.map(({ c, depth }) => h(`button.cat-chip${chosen.has(c.id) ? '.on' : ''}${aiPicked.has(c.id) ? '.cp-ai' : ''}`, {
      style: { '--c': c.color },
      title: `${library.path(c.id)}${aiPicked.has(c.id) ? __('\nAI 推荐') : ''}`,
      onclick: () => { chosen.has(c.id) ? chosen.delete(c.id) : chosen.add(c.id); draw(); },
    }, h('span.dot'), depth ? library.path(c.id) : c.name, aiPicked.has(c.id) ? ' ✨' : '')) : [h('span.muted.small-text', {}, __('还没有分类：在下面输入名字新建，或者点“AI 推荐”'))]));
    newBox.replaceChildren(...pending.map((p) => h(`button.cat-chip.cp-new${p.on ? '.on' : ''}`, {
      title: p.ai ? __('AI 建议新建的分类（点一下选上 / 取消）') : __('新建的分类'),
      onclick: () => { p.on = !p.on; draw(); },
    }, `＋ ${p.path}${p.ai ? ' ✨' : ''}`)));
    newBox.hidden = !pending.length;
  };
  const newIn = h('input.cite-input', { placeholder: __('新建分类，比如“文献综述”或“方法/网络分析”，回车') });
  const addNew = () => {
    const v = newIn.value.trim().replace(/\s*\/\s*/g, '/');
    if (!v) return;
    const exist = library.tree().find(({ c }) => slash(c.id) === v || c.name === v);
    if (exist) chosen.add(exist.c.id);
    else if (!pending.some((p) => p.path === v)) pending.push({ path: v, on: true });
    newIn.value = '';
    draw();
  };
  newIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addNew(); } });
  const reason = h('div.muted.small-text.cp-reason');
  const aiBtn = h('button.btn.small', { title: __('让 AI 看题目、作者、期刊和开头的摘要，从已有分类里挑合适的，必要时建议新分类（用“翻译”的模型）'), onclick: () => suggest() }, __('✨ AI 推荐'));
  async function suggest() {
    aiBtn.disabled = true;
    aiBtn.textContent = __('✨ AI 正在看…');
    reason.textContent = '';
    try {
      const r = await aiSuggest(docs, aiText);
      for (const p of r.existing) {
        const hit = library.tree().find(({ c }) => slash(c.id) === p || c.name === p);
        if (hit) { chosen.add(hit.c.id); aiPicked.add(hit.c.id); }
        else if (!pending.some((x) => x.path === p)) pending.push({ path: p, on: false, ai: true });
      }
      for (const p of r.fresh) if (!pending.some((x) => x.path === p) && !library.tree().some(({ c }) => slash(c.id) === p)) pending.push({ path: p, on: !r.existing.length, ai: true });
      reason.textContent = r.reason ? `AI：${r.reason}` : (!r.existing.length && !r.fresh.length ? __('AI 没有给出建议') : '');
      draw();
    } catch (e) { toast(e.message, { error: true, timeout: 7000 }); }
    finally { aiBtn.disabled = false; aiBtn.textContent = __('✨ AI 推荐'); }
  }
  draw();
  const names = docs.slice(0, 3).map((d) => `《${stripTags(d.title || '').slice(0, 60)}》`).join('、') + (docs.length > 3 ? __` 等 ${docs.length} 篇` : '');
  const body = h('div.cite-form', {},
    hint ? h('div.muted.small-text', {}, hint) : h('div.muted.small-text', {}, names),
    h('div.cite-line', {}, h('span.muted.small-text', {}, single ? __('放进这些分类（可以多选，再点一下取消）：') : __('放进这些分类（可以多选）：')), aiBtn),
    chipBox, newBox, reason,
    h('div.cite-line', {}, newIn, h('button.btn.small', { onclick: addNew }, __('新建'))),
    extra?.el || null);
  return new Promise((resolve) => {
    const d = dialog(title || (single ? __('放进阅读器分类') : __`把 ${docs.length} 篇放进阅读器分类`), body, [
      [__('取消'), () => resolve(null)],
      [__('确定'), async () => {
        if (newIn.value.trim()) addNew();
        for (const p of pending.filter((x) => x.on)) { const c = await library.ensureCategoryPath(p.path); if (c) chosen.add(c.id); }
        const add = [...chosen].filter((x) => !initial.has(x));
        const remove = [...initial].filter((x) => !chosen.has(x));
        if (apply) {
          await library.setDocsCategories(docs, add, remove);
          const label = [...chosen].map((id) => library.category(id)?.name).filter(Boolean).join('、');
          toast(chosen.size ? __`已放进阅读器分类：${label}` : __('已从分类里移出'), { action: chosen.size ? { label: __('去看看'), run: () => app.sidebar.open('cats') } : undefined });
        }
        resolve({ ids: [...chosen], add, remove });
      }, true],
    ]);
    d.box.classList.add('lf-dialog-wide');
    // 关闭（Esc / 点外面）也算取消
    const obs = new MutationObserver(() => { if (!d.box.isConnected) { obs.disconnect(); resolve(null); } });
    obs.observe(document.body, { childList: true });
  });
}

// AI 推荐：返回 { existing: [已有分类的完整路径], fresh: [建议新建的], reason }
async function aiSuggest(docs, aiText) {
  const { streamAI } = await import('./ai.js');
  const cats = library.tree().map(({ c }) => slash(c.id));
  const metas = await api('/api/docmeta', { method: 'POST', json: { ids: docs.slice(0, 40).map((d) => d.id) } }).catch(() => ({}));
  const lines = [];
  for (const d of docs.slice(0, 40)) {
    const m = metas[d.id] || {};
    lines.push(`- 《${stripTags(d.title || '')}》${[m.creators, m.year, stripTags(m.journal || '')].filter(Boolean).join('，')}`);
  }
  // 一两篇时读开头（摘要、引言），判断得更准
  let excerpt = aiText || '';
  if (!excerpt && docs.length <= 2) {
    const { docText } = await import('./doctext.js');
    for (const d of docs) {
      try { const t = await docText(d, { limit: 2500 }); excerpt += __`\n【${stripTags(d.title || '')} 的开头】\n${t.text.slice(0, 2500)}\n`; } catch {}
    }
  }
  const prompt = `我在用文献阅读器整理论文，需要把下面的文献放进合适的分类。

已有分类（完整路径，用 / 分隔层级）：
${cats.length ? cats.map((c) => `- ${c}`).join('\n') : '（还没有分类）'}

要分类的文献：
${lines.join('\n')}
${excerpt ? `\n${excerpt}` : ''}
请优先从已有分类里挑（可以挑多个，只挑真正合适的）；只有已有分类都不合适时，才建议 1～2 个新分类，名字要短（2～8 个字），层级用 / 表示（比如放在已有分类下面就写“已有分类/新名字”），风格和已有分类一致。用${S.replyLang || '简体中文'}写理由。
只输出 JSON，不要其他文字：{"existing": ["已有分类的完整路径"], "new": ["新分类路径"], "reason": "一句话理由"}`;
  let text = '';
  await streamAI({
    model: S.translateModel || S.aiModel, effort: 'low', maxTokens: 800,
    system: '你是帮研究生整理文献的助手，熟悉各学科的研究主题和方法。只输出要求的 JSON。',
    messages: [{ role: 'user', content: prompt }],
    onEvent: (ev) => { if (ev.type === 'text') text += ev.text; else if (ev.type === 'error') throw new Error(ev.text); },
  });
  let j;
  try { j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { throw new Error(__('AI 的回答没法解析，再试一次')); }
  const clean = (a) => (Array.isArray(a) ? a : []).map((x) => String(x || '').trim().replace(/\s*\/\s*/g, '/')).filter(Boolean).slice(0, 6);
  const existing = clean(j.existing).filter((p) => cats.includes(p) || cats.some((c) => c.split('/').pop() === p));
  return { existing, fresh: clean(j.new).filter((p) => !cats.includes(p)).slice(0, 3), reason: String(j.reason || '').slice(0, 200) };
}
