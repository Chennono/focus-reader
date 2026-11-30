// 英文词典：选区菜单“词典”，用免费的 dictionaryapi.dev 查询，不消耗 AI 额度。
import { t as __ } from '/js/i18n.js';
export default {
  id: 'dictionary',
  name: __('英文词典'),
  description: __('选中英文单词后点“词典”，显示音标、发音、词性和英文释义（Free Dictionary API，免费、无需密钥）。'),
  activate(api) {
    const { h, icon } = api.ui;
    api.addSelectionAction({
      label: __('词典'),
      icon: 'book',
      async run(ctx) {
        const word = ctx.text.trim().replace(/[.,;:!?"“”()]/g, '').toLowerCase();
        if (!/^[a-z][a-z'’-]*$/.test(word)) return api.ui.toast(__('词典只支持单个英文单词'));
        const body = h('div.md', {}, __('查询中…'));
        ctx.showCard({ anchor: ctx.anchor, head: [h('div.src', {}, word), h('button.icon-btn.small', { title: __('关闭'), html: icon('close'), onclick: () => ctx.hideCard() })], body });
        try {
          const r = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
          if (!r.ok) throw new Error(r.status === 404 ? __('词典里没有这个词（可尝试“翻译”）') : __`查询失败（${r.status}）`);
          const entries = await r.json();
          const e = entries[0];
          const phon = e.phonetics?.find((p) => p.text && p.audio) || e.phonetics?.find((p) => p.text) || {};
          body.replaceChildren();
          const head = h('p', {}, h('b', {}, e.word), ' ', h('span.muted', {}, phon.text || e.phonetic || ''));
          const audio = e.phonetics?.find((p) => p.audio)?.audio;
          if (audio) head.append(' ', h('button.chip', { onclick: () => new Audio(audio).play() }, __('▶ 发音')));
          body.append(head);
          for (const m of entries.flatMap((x) => x.meanings).slice(0, 4)) {
            body.append(h('p', {}, h('i', {}, m.partOfSpeech)));
            body.append(h('ol', {}, m.definitions.slice(0, 3).map((d) => h('li', {}, d.definition, d.example ? h('div.muted', {}, `“${d.example}”`) : null))));
          }
        } catch (err) {
          body.textContent = err.message;
        }
      },
    });
  },
};
