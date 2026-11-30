// 扩展宿主：加载 extensions/*.js，并给每个扩展一个受限的 API 对象。
import { $, h, api, toast } from './util.js';
import { icon, setIcon } from './icons.js';
import { S, settings } from './settings.js';
import { bus } from './bus.js';
import { app } from './app.js';
import { streamAI } from './ai.js';
import { showCard, hideCard } from './card.js';
import { speakText } from './selection.js';
import { renderMarkdown } from './markdown.js';
import { speak, stopSpeaking, prefetch, detectLang, voicesFor } from './speech.js';

app.commands = [];

function makeApi(ext) {
  const prefix = `focus-reader.ext.${ext.id}.`;
  return {
    app,
    on: (evt, fn) => bus.on(evt, fn),
    emit: (evt, ...args) => bus.emit(evt, ...args),

    addSelectionAction(action) { app.selection.addAction(action); },

    addToolbarButton({ title, icon: ic = 'sparkle', onClick }) {
      const btn = h('button.icon-btn.toggle', { title, html: icon(ic), onclick: (e) => onClick?.(e) });
      $('#extToolbar').append(btn);
      return {
        el: btn,
        setActive: (on) => btn.classList.toggle('on', !!on),
        setIcon: (name) => setIcon(btn, name),
      };
    },

    addPanel({ id, label, render }) { app.sidebar.addPanel({ id: `${ext.id}:${id}`, label, render }); },
    refreshPanel() { if (app.sidebar.isOpen) app.sidebar.refresh(); },
    openPanel(id) { app.sidebar.open(`${ext.id}:${id}`); },

    // key 为单个按键（不含修饰键），在聚焦阅读区时触发
    addCommand({ key, description, run }) { app.commands.push({ key, description, run, ext: ext.id }); },

    getDocument: () => app.doc,
    // 跳到某篇文献的某个位置并闪一下（生词本等用）：{ docId, path, zoteroKey, zoteroLib, page（从 0 开始）, rect, text, title }
    jumpTo: (loc) => import('./jump.js').then((m) => m.jumpTo(loc)),
    getCurrentLine: () => (app.focus.cur ? { ...app.focus.cur, line: app.focus.line } : null),
    // 下一句 / 下一行（不移动焦点），返回 Promise
    peekNextLine: () => app.focus.peek(1),
    viewer: app.viewer,
    focus: app.focus,

    ai: {
      async complete({ prompt, system, model = S.translateModel, effort = 'off', onText, signal }) {
        let out = '', error = null;
        await streamAI({
          model, effort, system, signal, maxTokens: 8000, messages: [{ role: 'user', content: prompt }],
          onEvent: (ev) => {
            if (ev.type === 'text') { out += ev.text; onText?.(out); }
            else if (ev.type === 'error' || ev.type === 'refusal') error = ev.text;
          },
        });
        if (error) throw new Error(error);
        return out;
      },
    },

    storage: {
      get(k, d = null) { try { const v = localStorage.getItem(prefix + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
      set(k, v) { try { localStorage.setItem(prefix + k, JSON.stringify(v)); } catch {} },
    },

    settings: {
      get: (k, d) => S.ext?.[ext.id]?.[k] ?? d,
      set: (k, v) => settings.set('ext', { ...S.ext, [ext.id]: { ...(S.ext?.[ext.id] || {}), [k]: v } }),
      app: S,
    },

    // 朗读：自动识别原文语言并挑选对应声音；speak 在读完或被打断时 resolve
    speech: { speak, stop: stopSpeaking, prefetch, detectLang, voicesFor },

    ui: { h, icon, toast, showCard, hideCard, speak: speakText, markdown: renderMarkdown, api },
  };
}

export async function loadExtensions() {
  app.extensions = { list: [] };
  const files = await api('/api/extensions').catch(() => []);
  for (const file of files) {
    const entry = { id: file.replace(/\.m?js$/, ''), name: file, file, enabled: false };
    app.extensions.list.push(entry);
    try {
      const mod = (await import(`/extensions/${file}`)).default;
      Object.assign(entry, { id: mod.id || entry.id, name: mod.name || entry.name, description: mod.description || '' });
      entry.enabled = S.extensions?.[entry.id] ?? mod.enabledByDefault ?? true;
      if (entry.enabled) await mod.activate(makeApi(entry));
    } catch (e) {
      entry.error = e.message;
      console.error(`扩展 ${file} 加载失败`, e);
    }
  }
}
