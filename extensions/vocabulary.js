// 生词本：把选中的词连同原句收集起来，可让 AI 给出语境释义，导出为 Anki 可导入的 CSV。
import { t as __ } from '/js/i18n.js';
export default {
  id: 'vocabulary',
  name: __('生词本'),
  description: __('选区菜单“生词本”收藏单词和原句，并用翻译模型生成一句语境释义；侧栏“生词”面板查看、导出 CSV（可导入 Anki）。'),
  activate(api) {
    const { h, icon, toast } = api.ui;
    const load = () => api.storage.get('words', []);
    const save = (list) => { api.storage.set('words', list); api.refreshPanel(); };

    const sentenceOf = (context, word) => {
      const parts = String(context || '').split(/(?<=[.!?。！？])\s+/);
      return parts.find((s) => s.toLowerCase().includes(word.toLowerCase())) || word;
    };

    api.addSelectionAction({
      label: __('生词本'),
      icon: 'plus',
      async run(ctx) {
        const word = ctx.text.trim();
        if (word.length > 60) return toast(__('生词本适合收藏单词或短语'));
        const list = load();
        if (list.some((w) => w.word.toLowerCase() === word.toLowerCase())) return toast(__`「${word}」已在生词本中`);
        const doc = api.getDocument();
        const entry = {
          word,
          sentence: sentenceOf(ctx.context, word),
          source: doc?.title || '',
          page: ctx.page + 1,
          // 期刊上印的页码（和底部页码、标注列表一致）
          pageLabel: String(api.viewer?.pages?.[ctx.page]?.label ?? ctx.page + 1),
          // 记下位置：点生词能跳回原文
          docId: doc?.id || null, path: doc?.path || null, zoteroKey: doc?.zotero?.key || null, zoteroLib: doc?.zotero?.lib || null,
          rect: ctx.pages?.[0]?.rects?.[0] || null,
          added: new Date().toISOString(),
          meaning: '',
        };
        save([entry, ...list]);
        toast(__`已加入生词本：${word}`);
        try {
          const lang = api.settings.app.targetLang || __('简体中文');
          const meaning = await api.ai.complete({
            system: '你是简洁的词汇助手，只输出要求的内容。',
            prompt: `用${lang}给出「${word}」在下面句子里的意思，格式：“词性. 释义”，不超过 25 个字。\n句子：${entry.sentence}`,
          });
          const cur = load();
          const hit = cur.find((w) => w.word === word);
          if (hit) { hit.meaning = meaning.trim(); save(cur); }
        } catch {}
      },
    });

    // 打开一篇文献时：给这篇的旧生词补上文献 id（以后改名也能跟着走）和期刊页码
    api.on('document:open', (doc) => {
      if (!doc) return;
      const list = load();
      let changed = false;
      for (const w of list) {
        const mine = w.docId ? w.docId === doc.id : w.source === doc.title;
        if (!mine) continue;
        if (!w.docId) { w.docId = doc.id; w.path = doc.path || null; w.zoteroKey = doc.zotero?.key || null; w.zoteroLib = doc.zotero?.lib || null; changed = true; }
        const label = api.viewer?.pages?.[(w.page || 1) - 1]?.label;
        if (!w.pageLabel && label != null) { w.pageLabel = String(label); changed = true; }
        if (w.source !== doc.title && w.docId === doc.id) { w.source = doc.title; changed = true; }
      }
      if (changed) save(list);
    });

    api.addPanel({
      id: 'words',
      label: __('生词'),
      render(box) {
        const list = load();
        if (!list.length) {
          box.append(h('div.muted.small-text', { style: { padding: '16px 8px', textAlign: 'center' } }, __('选中单词 → 菜单里的“生词本”即可收藏')));
          return;
        }
        box.append(h('div.row', { style: { padding: '0 4px 8px' } },
          h('span.muted.small-text.grow', {}, __`共 ${list.length} 个`),
          h('button.btn.small', { onclick: () => exportCSV(list) }, __('导出 CSV')),
        ));
        for (const w of list) {
          const go = async (e) => {
            if (e.target.closest('button')) return;
            const r = await api.jumpTo({ docId: w.docId, path: w.path, zoteroKey: w.zoteroKey, zoteroLib: w.zoteroLib, page: (w.page || 1) - 1, rect: w.rect, text: w.word, sentence: w.sentence, title: w.docId ? '' : w.source });
            // 旧记录（没存位置）找到以后把精确位置存下来，下次直接跳
            if (r?.found && r.rect) {
              const cur = load();
              const hit = cur.find((x) => x.word === w.word && x.added === w.added);
              const doc = api.getDocument();
              if (hit) {
                Object.assign(hit, { rect: r.rect, page: r.page + 1, docId: r.docId || hit.docId, path: doc?.path || hit.path, zoteroKey: doc?.zotero?.key || hit.zoteroKey || null, zoteroLib: doc?.zotero?.lib || hit.zoteroLib || null, pageLabel: String(api.viewer?.pages?.[r.page]?.label ?? r.page + 1) });
                api.storage.set('words', cur);
              }
            }
          };
          box.append(h('div.vocab-item', { title: __('点一下跳到原文里这个词的位置'), style: { cursor: 'pointer' }, onclick: go },
            h('div.row', {}, h('span.w.grow', {}, w.word),
              h('button.icon-btn.small', { title: __('朗读'), html: icon('speaker'), onclick: () => api.ui.speak(w.word) }),
              h('button.icon-btn.small', { title: __('删除'), html: icon('trash'), onclick: () => save(load().filter((x) => x.word !== w.word)) })),
            w.meaning ? h('div', { style: { fontSize: '13px' } }, w.meaning) : null,
            h('div.s', {}, w.sentence),
            h('div.s', {}, __`${w.source} · 第 ${w.pageLabel || w.page} 页`),
          ));
        }
      },
    });

    function exportCSV(list) {
      const esc = (s) => `"${String(s || '').replace(/"/g, '""')}"`;
      const rows = list.map((w) => [w.word, `${w.meaning}<br><i>${w.sentence}</i>`, w.source].map(esc).join(','));
      const blob = new Blob(['﻿' + rows.join('\n')], { type: 'text/csv' });
      const a = h('a', { href: URL.createObjectURL(blob), download: 'vocabulary.csv' });
      document.body.append(a);
      a.click();
      a.remove();
    }
  },
};
