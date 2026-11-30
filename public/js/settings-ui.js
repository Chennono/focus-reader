// 设置弹窗（由 SCHEMA 生成）与“Aa”外观面板
import { $, h, api, toast, placePopover, sleep, escapeHtml, kb, OS } from './util.js';
import { icon } from './icons.js';
import { SCHEMA, S, settings, fieldOf } from './settings.js';
import { bus } from './bus.js';
import { app, COLORS } from './app.js';
import { fillModelSelect } from './ai.js';
import { LANGS, speak, voicesFor, voicesReady, pickVoice, voiceQuality, localStatus, refreshLocalVoices } from './speech.js';


import { t as __, lang } from '/js/i18n.js';
const THEMES = [
  { id: 'original', name: __('原色'), bg: '#ffffff', fg: '#1d1d1f' },
  { id: 'paper', name: __('纸张'), bg: '#f8f1e3', fg: '#4a3a28' },
  { id: 'quiet', name: __('安静'), bg: '#2a2a2c', fg: '#e6e6e8' },
  { id: 'night', name: __('夜间'), bg: '#000000', fg: '#d8d8dc' },
];

export const SHORTCUTS = [
  ['F', __('开关聚焦模式')], ['L', __('切换逐句 / 逐行高亮')], ['↓ / J', __('下一句（逐行时为下一行）')], ['↑ / K', __('上一句（逐行时为上一行）')], ['← / →', __('上一页 / 下一页（聚焦时跳到该页第一句）')],
  [__('空格'), __('自动播放 / 暂停')], ['[ / ]', __('减速 / 加速')], ['N', __('放置便签')], ['D', __('切换日间 / 夜间')],
  ['H / U', __('高亮 / 下划线选中文字')], ['T', __('翻译选中文字')], ['A', __('把选中文字发给 AI')], ['C', __('评论选中文字')],
  ['S', __('朗读选中的词或句子（再按一次停止）')], ['E', __('把选中文字加到笔记')], ['Q', __('复制选中的原文 +（作者, 年份, 页码）')], ['⇧ ⌘ C', __('复制本篇的参考文献条目（默认引用格式）')], [__('右键'), __('打开标记栏（没有选区时选中鼠标下的词）')], ['⌘ E', __('打开 / 关闭笔记本')],
  ['⌘ K', __('搜索功能和文献（命令面板）')], ['⌘ L', __('书库')], ['⌘ S', __('把标注写入 PDF 文件 / 同步 Zotero（标注本身随时自动保存）')], ['⇧ ⌘ S', __('另存为带标注的 PDF')], ['⌘ O', __('打开 PDF')], ['⌘ B', __('侧栏')],
  ['⌘ J', __('问 AI 面板')], ['⇧ ⌘ [ / ⇧ ⌘ ]', __('上一个 / 下一个标签')], ['⌘ 1…9', __('跳到第几个标签')], ['⌥ ⌘ W', __('关闭当前标签（也可以中键点标签）')], ['⌘ + / ⌘ −', __('放大 / 缩小')], ['⌘ ,', __('设置')], ['Esc', __('关闭弹出层 / 暂停')],
  [__('⌥ + 滑动'), __('聚焦模式下自由滚动')], [__('长按文字'), __('取词并弹出菜单')],
];

const SUBSCRIPTION_INFO = {
  claude: {
    name: 'Claude', tool: 'Claude Code', loginArgs: 'auth login',
    install: OS === 'win' ? __('在 PowerShell 里运行 irm https://claude.ai/install.ps1 | iex') : __('安装 Claude 桌面版（Mac），或运行 curl -fsSL https://claude.ai/install.sh | bash'),
    desc: __('用你的 Claude Pro / Max 套餐回答（计入套餐用量），不需要 API Key。原理是调用本机的 Claude Code（Mac 上 Claude 桌面版自带；Windows / Linux 按下面的方法安装）。首次点“登录 Claude 账号”，在浏览器里授权一次即可。'),
  },
  chatgpt: {
    name: 'ChatGPT', tool: 'Codex', loginArgs: 'login',
    install: OS === 'mac' ? __('安装 ChatGPT 桌面版，或运行 npm i -g @openai/codex') : __('运行 npm i -g @openai/codex'),
    desc: __('用你的 ChatGPT 订阅回答（计入套餐用量），不需要 API Key。原理是调用 Codex 命令行（Mac 上 ChatGPT 桌面版自带）；在 ChatGPT 桌面版里登录过 Codex 的话这里会直接显示“已登录”。回答会整段出现，不是逐字显示。'),
  },
};

// ---------- 通用控件 ----------

function control(f) {
  const v = S[f.key];
  if (f.type === 'toggle') {
    const input = h('input', { type: 'checkbox', checked: !!v, onchange: () => settings.set(f.key, input.checked) });
    return h('label.switch', {}, input, h('span'));
  }
  if (f.type === 'range') {
    const val = h('span.val', {}, f.fmt ? f.fmt(v) : v);
    const input = h('input', { type: 'range', min: f.min, max: f.max, step: f.step, value: v });
    input.addEventListener('input', () => { const n = Number(input.value); val.textContent = f.fmt ? f.fmt(n) : n; settings.set(f.key, n); });
    return [input, val];
  }
  if (f.type === 'select') {
    const sel = h('select', { onchange: () => settings.set(f.key, sel.value) }, f.options.map(([value, label]) => h('option', { value }, label)));
    sel.value = v;
    return sel;
  }
  if (f.type === 'model') {
    const sel = h('select', { onchange: () => settings.set(f.key, sel.value) });
    fillModelSelect(sel, v);
    return sel;
  }
  if (f.type === 'color') {
    const row = h('div.row');
    const draw = () => row.replaceChildren(...COLORS.map((c) => h('button.swatch' + (S[f.key] === c.hex ? '.on' : ''), { title: c.name, style: { background: c.hex }, onclick: () => { settings.set(f.key, c.hex); draw(); } })));
    draw();
    return row;
  }
  if (f.type === 'textarea') {
    const ta = h('textarea', { rows: 4 });
    ta.value = v ?? '';
    ta.addEventListener('change', () => settings.set(f.key, ta.value));
    return ta;
  }
  const input = h('input', { type: 'text', value: v ?? '' });
  input.addEventListener('change', () => settings.set(f.key, input.value));
  return input;
}

function fieldRow(f) {
  const block = f.type === 'textarea';
  return h('div.field' + (block ? '.block' : ''), {},
    h('div.label', {}, h('div.name', {}, f.label), f.help ? h('div.help', {}, f.help) : null),
    h('div.ctl', {}, control(f)));
}

// ---------- 设置弹窗 ----------

// a.b.c 形式的版本号：a 比 b 新时为 true
const newerVersion = (a, b) => { if (!a || !b) return false; const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

export class SettingsModal {
  constructor() {
    this.el = $('#modal');
    this.section = 'reading';
    this.el.addEventListener('pointerdown', (e) => { if (e.target === this.el) this.close(); });
  }

  get isOpen() { return !this.el.classList.contains('hidden'); }

  open(section) {
    if (section) this.section = section;
    this.el.classList.remove('hidden');
    this.render();
  }

  close() { this.el.classList.add('hidden'); }

  render() {
    const sections = [
      ...SCHEMA.map((s) => ({ id: s.section, title: s.title })),
      { id: 'zotero', title: __('Zotero 联动') },
      { id: 'mobile', title: __('手机') },
      { id: 'extensions', title: __('扩展') },
      { id: 'shortcuts', title: __('快捷键') },
    ];
    const nav = h('div.modal-nav', {}, h('h2', {}, __('设置')), sections.map((s) => h('button' + (s.id === this.section ? '.on' : ''), { onclick: () => { this.section = s.id; this.render(); } }, s.title)),
      h('a.guide-link', { href: `/guide?lang=${lang}`, target: '_blank', rel: 'noopener' }, __('安装使用说明 ↗')));
    const content = h('div.modal-content', {}, h('button.icon-btn.modal-close', { title: __('关闭'), html: icon('close'), onclick: () => this.close() }));
    const schema = SCHEMA.find((s) => s.section === this.section);
    if (schema) {
      content.append(h('h3', {}, schema.title), h('p.desc', {}, schema.desc));
      for (const f of schema.fields) content.append(fieldRow(f));
      if (schema.section === 'ai') this.#providers(content);
      if (schema.section === 'speech') this.#voices(content);
      if (schema.section === 'updates') this.#updates(content);
      content.append(h('div', { style: { marginTop: '16px' } }, h('button.btn.small', { onclick: () => { schema.fields.forEach((f) => settings.reset(f.key)); this.render(); } }, __('恢复本页默认值'))));
    } else if (this.section === 'zotero') this.#zotero(content);
    else if (this.section === 'mobile') this.#mobile(content);
    else if (this.section === 'extensions') this.#extensions(content);
    else this.#shortcuts(content);
    this.el.replaceChildren(h('div.modal-box', {}, nav, content));
  }

  #providers(box) {
    box.append(h('h3', { style: { marginTop: '22px' } }, __('模型服务')), h('p.desc', {}, __('密钥只保存在本机 data/config.json，不会发给浏览器。Anthropic 也可以用环境变量 ANTHROPIC_API_KEY。模型列表可自由修改（逗号分隔）。')));
    const providers = app.status?.config?.providers || {};
    for (const [id, p] of Object.entries(providers)) {
      if (SUBSCRIPTION_INFO[id]) { box.append(this.#subscriptionCard(id, p)); continue; }
      const key = h('input', { type: 'password', placeholder: p.noKey ? __('无需密钥') : p.keyHint || (p.envKey ? __('使用环境变量中的密钥') : __('未设置')), autocomplete: 'off' });
      const base = h('input', { type: 'text', value: p.baseURL || '' });
      const models = h('input', { type: 'text', value: p.modelsText || '' });
      const save = async () => {
        try {
          const patch = { models: models.value };
          if (key.value) patch.apiKey = key.value;
          if (p.kind !== 'anthropic') patch.baseURL = base.value;
          await api('/api/config', { method: 'POST', json: { providers: { [id]: patch } } });
          await refreshStatus();
          toast(__`${p.label} 已保存`);
          this.render();
        } catch (e) { toast(e.message, { error: true }); }
      };
      const row = (label, ctl) => h('div.field', {}, h('div.label', {}, label), h('div.ctl', {}, ctl));
      box.append(h('div.provider', {},
        h('div.provider-head', {}, h('span.dot.' + (p.available ? 'ok' : 'err')), p.label, h('span', { style: { flex: '1' } }),
          p.hasKey ? h('button.btn.small.danger', { onclick: async () => { await api('/api/config', { method: 'POST', json: { providers: { [id]: { clearKey: true } } } }); await refreshStatus(); this.render(); } }, __('清除密钥')) : null,
          h('button.btn.small.primary', { onclick: save }, __('保存'))),
        p.noKey ? null : row('API Key', key),
        p.kind === 'anthropic' ? null : row('Base URL', base),
        row(__('模型'), models),
      ));
    }
  }

  // 每种语言选一个声音；“自动”优先用开源声音 Kokoro，其次是系统的高音质 / 优化音质声音
  async #voices(box) {
    const wrap = h('div', {}, h('div.muted.small-text', { style: { padding: '8px 0' } }, __('正在读取声音…')));
    box.append(h('h3', { style: { marginTop: '22px' } }, __('声音')), wrap);
    await voicesReady();
    const render = () => {
      if (!wrap.isConnected) return;
      wrap.replaceChildren(this.#openVoices(render), this.#systemVoiceTip(), ...this.#voiceFields());
    };
    render();
  }

  // 开源声音（Kokoro）：下载 / 进度 / 删除
  #openVoices(rerender) {
    const st = localStatus;
    const card = h('div.note-box.voice-tip');
    if (!st) return h('div.note-box', {}, __('读不到本地服务的朗读状态，刷新页面再试。'));
    const head = h('div.voice-open-head', {}, h('b', {}, __('开源声音 Kokoro')), h('span.muted', {}, __` · 约 ${st.sizeMB} MB · Apache-2.0`));
    const about = h('div', {}, __('开源的小型语音模型，在你的 Mac 上合成：'), h('b', {}, __('不联网、不需要账号、不花钱')), __('，听起来比系统自带的基础声音自然得多。英文 9 个、中文 8 个、法语 1 个声音。'));
    const poll = () => setTimeout(async () => {
      await refreshLocalVoices();
      if (!card.isConnected) return;
      rerender();
      if (localStatus?.download && !localStatus.download.error) poll();
      else if (localStatus?.installed) toast(__('开源声音已下载好，“自动”会优先用它'));
    }, 800);
    if (st.engineError) {
      card.append(head, about, h('div.err-text', {}, st.engineError));
    } else if (st.installed) {
      const del = h('button.btn.small', {
        onclick: async (e) => {
          if (!confirm(__('删除开源声音？之后会改用系统声音，需要时可以重新下载。'))) return;
          e.currentTarget.disabled = true;
          try { await api('/api/tts', { method: 'DELETE' }); } catch (err) { toast(err.message, { error: true }); }
          await refreshLocalVoices();
          rerender();
        },
      }, __('删除'));
      card.append(h('div.voice-open-head', {}, h('b', {}, __('开源声音 Kokoro')), h('span.ok-text', {}, __(' ✓ 已安装'))),
        h('div', {}, __('在本机合成，不联网、不需要账号、不花钱。下拉框里标着“开源”的就是它，“自动”会优先用它。')),
        h('div.muted.small-text', {}, __('每次开始朗读要先合成 1–2 秒；自动播放时会边读边准备下一句。不用时 5 分钟后自动释放内存。')),
        h('div.voice-tip-actions', {}, del));
    } else if (st.download && !st.download.error) {
      const d = st.download;
      const pct = d.stage === 'extract' ? 100 : Math.floor((d.received / (d.total || 1)) * 100);
      card.append(head,
        h('div.progress', {}, h('div.progress-bar', { style: { width: `${pct}%` } })),
        h('div.muted.small-text', {}, d.stage === 'extract' ? __('正在解压…（Windows 上约需 1 分钟）') : __`正在下载 ${pct}%（${Math.round(d.received / 1e6)} / ${Math.round(d.total / 1e6)} MB），可以先关掉设置继续读`));
      poll();
    } else {
      const start = h('button.btn.small.primary', {
        onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { await api('/api/tts/install', { method: 'POST' }); } catch (err) { toast(err.message, { error: true }); }
          await refreshLocalVoices();
          rerender();
        },
      }, st.download?.error ? __('重新下载') : __`下载（约 ${st.sizeMB} MB）`);
      card.append(...[head, about,
        st.download?.error ? h('div.err-text', {}, st.download.error) : null,
        h('div.voice-tip-actions', {}, start)].filter(Boolean));
    }
    return card;
  }

  // Mac 系统自带的高音质声音（另一种选择）
  #systemVoiceTip() {
    const openSettings = async (btn) => {
      btn.disabled = true;
      try { await api('/api/open-voice-settings', { method: 'POST' }); toast(__('已打开系统设置')); }
      catch (e) { toast(e.message, { error: true }); }
      btn.disabled = false;
    };
    const natural = ['en', 'zh'].filter((k) => voicesFor(k).some((v) => !v.local && voiceQuality(v) > 0));
    if (OS === 'win') {
      return h('details.voice-sys', {},
        h('summary', {}, natural.length ? __('系统声音：已有自然声音') : __('关于 Windows 自带的声音')),
        h('div.note-box.voice-tip', {},
          h('div', {}, __('Windows 自带的声音（Microsoft David、Huihui 等）比较机械。')),
          h('div', {}, __('用 '), h('b', {}, 'Microsoft Edge'), __(' 打开阅读器时，下拉框里会多出微软的“Online (Natural)”自然声音，效果很好，但需要联网。完全离线就用上面的开源声音 Kokoro。')),
        ));
    }
    if (OS !== 'mac') {
      return h('details.voice-sys', {},
        h('summary', {}, __('关于系统自带的声音')),
        h('div.note-box.voice-tip', {}, h('div', {}, __('Linux 的系统声音通常比较机械，建议用上面的开源声音 Kokoro（离线）。'))));
    }
    return h('details.voice-sys', {},
      h('summary', {}, natural.length ? __('系统声音：已装高音质声音') : __('也可以用 Mac 自带的高音质声音')),
      h('div.note-box.voice-tip', {},
        h('div', {}, __('系统声音同样在本机离线合成。macOS 默认只装了基础声音（听起来比较机械），可以免费下载“高音质”声音：')),
        h('ol', {},
          h('li', {}, __('点下面的按钮打开 系统设置 → 辅助功能 → 朗读内容；')),
          h('li', {}, __('点“系统声音”右边的 ⓘ 或“管理声音…”，选语言（English / 中文）；')),
          h('li', {}, __('下载名字带“（高音质）”或“（优化音质）”的声音，英文推荐 Zoe、Ava、Evan；')),
          h('li', {}, __('回到阅读器按 ⌘R 刷新，在下面的下拉框里选它。')),
        ),
        h('div.voice-tip-actions', {}, h('button.btn.small', { onclick: (e) => openSettings(e.currentTarget) }, __('打开系统声音设置'))),
        h('div.muted.small-text', {}, __('Siri 声音只给系统自己用，网页和阅读器调用不了。')),
      ));
  }

  #voiceFields() {
    const samples = { en: 'Deep residual learning makes very deep networks easier to train.', zh: __('深度残差学习让非常深的网络更容易训练。'), ja: __('深い残差学習は非常に深いネットワークの学習を容易にします。'), fr: 'L’apprentissage résiduel facilite l’entraînement des réseaux très profonds, avec 152 couches.', de: 'Residuales Lernen erleichtert das Training sehr tiefer Netze.' };
    const shown = LANGS.filter(([k]) => ['en', 'zh'].includes(k) || k === S.ttsLang || voicesFor(k).some((v) => v.local) || voicesFor(k).length && S.ttsVoices?.[k]);
    const QUALITY = { 3: __('开源'), 2: __('高音质'), 1: __('优化音质'), 0: __('基础'), [-1]: __('机械') };
    return shown.map(([k, name]) => {
      // 好声音排前面，趣味 / 机械声音收在最后
      const list = [...voicesFor(k)].sort((a, b) => voiceQuality(b) - voiceQuality(a) || (b.default ? 1 : 0) - (a.default ? 1 : 0));
      const label = (v) => `${v.name}（${v.lang}${voiceQuality(v) ? ` · ${QUALITY[voiceQuality(v)]}` : ''}）`;
      const auto = pickVoice(k);
      const sel = h('select', {}, h('option', { value: '' }, __`自动（${auto ? auto.name : __('无')}）`), list.map((v) => h('option', { value: v.voiceURI }, label(v))));
      sel.value = S.ttsVoices?.[k] || '';
      sel.onchange = () => settings.set('ttsVoices', { ...S.ttsVoices, [k]: sel.value || undefined });
      const test = h('button.btn.small', {
        onclick: async (e) => {
          const btn = e.currentTarget;
          const local = pickVoice(k)?.local;
          if (local) { btn.disabled = true; btn.textContent = __('合成中…'); }
          const playing = speak(samples[k] || samples.en, { lang: k });
          // 开源声音要先合成，合成好开始出声时恢复按钮
          setTimeout(() => { btn.disabled = false; btn.textContent = __('试听'); }, local ? 1500 : 0);
          await playing;
        },
      }, __('试听'));
      const counts = { open: list.filter((v) => v.local).length, nat: list.filter((v) => !v.local && voiceQuality(v) > 0).length };
      const help = !list.length ? __('没有这个语言的声音')
        : [counts.open && __`${counts.open} 个开源声音`, __`${list.length - counts.open} 个系统声音${counts.nat ? __`（${counts.nat} 个高音质）` : ''}`].filter(Boolean).join('、');
      return h('div.field', {}, h('div.label', {}, h('div.name', {}, name), h('div.help', {}, help)), h('div.ctl', {}, sel, test));
    });
  }

  // 订阅登录（Claude / ChatGPT）：调用本机命令行，用账号套餐回答，不需要 API Key
  #subscriptionCard(id, p) {
    const info = SUBSCRIPTION_INFO[id];
    const [dot, state] = !p.cli ? ['err', __`没有找到 ${info.tool}`] : p.loggedIn
      ? ['ok', [__('已登录'), p.email, p.plan].filter(Boolean).join(' · ')]
      : ['warn', __('未登录')];
    const models = h('input', { type: 'text', value: p.modelsText || '' });
    const cliPath = h('input', { type: 'text', value: p.cliPath || '', placeholder: p.cli || __('自动查找') });
    const command = p.cli ? `"${p.cli}" ${info.loginArgs}` : info.install;
    const hint = h('div');
    const save = async () => {
      try {
        await api('/api/config', { method: 'POST', json: { providers: { [id]: { models: models.value, cliPath: cliPath.value } } } });
        await refreshStatus();
        toast(__('已保存'));
        this.render();
      } catch (e) { toast(e.message, { error: true }); }
    };
    const login = async (btn) => {
      btn.disabled = true;
      btn.textContent = __('等待浏览器中授权…');
      try {
        const r = await api(`/api/login?provider=${id}`, { method: 'POST' });
        hint.replaceChildren(h('div.note-box', {}, __`已在浏览器打开 ${info.name} 登录页，授权后这里会自动刷新。`,
          r.url ? h('div', {}, h('a', { href: r.url, target: '_blank', rel: 'noopener', style: { color: 'var(--accent)' } }, __('浏览器没有打开？点这里登录'))) : null));
        for (const t0 = Date.now(); Date.now() - t0 < 180000 && this.isOpen;) {
          await sleep(2500);
          const s = await api('/api/status?fresh=1');
          if (s.config.providers[id]?.loggedIn) {
            app.status = s;
            bus.emit('status', s);
            toast(__`${info.name} 账号已登录`);
            this.render();
            return;
          }
        }
        hint.replaceChildren(h('div.note-box', {}, __('还没有检测到登录。也可以在“终端”里运行上面的登录命令。')));
      } catch (e) {
        toast(e.message, { error: true });
      } finally {
        btn.disabled = false;
        btn.textContent = p.loggedIn ? __('重新登录') : __`登录 ${info.name} 账号`;
      }
    };
    const row = (label, ctl) => h('div.field', {}, h('div.label', {}, label), h('div.ctl', {}, ctl));
    return h('div.provider', {},
      h('div.provider-head', {}, h('span.dot.' + dot), p.label, h('span', { style: { flex: '1' } }),
        p.cli ? h('button.btn.small' + (p.loggedIn ? '' : '.primary'), { onclick: (e) => login(e.currentTarget) }, p.loggedIn ? __('重新登录') : __`登录 ${info.name} 账号`) : null,
        h('button.btn.small', { onclick: save }, __('保存'))),
      h('div.note-box', { html: `${info.desc}<br>${p.cli ? __('也可以在“终端”运行') : __('安装方法')}：<code>${escapeHtml(command)}</code>` }),
      hint,
      row(__('状态'), h('span', {}, state)),
      row(__('模型'), models),
      row(__('CLI 路径'), cliPath),
    );
  }

  // ---------- 手机 ----------
  async #mobile(box) {
    // 连不上时的诊断：电脑有没有收到手机的连接
    const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? __('刚刚') : m < 60 ? __`${m} 分钟前` : new Date(t).toLocaleString(); };
    const diag = (st) => {
      // 电脑自己连自己的不算
      const self = new Set(['127.0.0.1', '::1', ...st.urls.map((u) => new URL(u).hostname)]);
      const conn = st.lastConn && !self.has(st.lastConn.from) ? st.lastConn : null;
      const err = st.lastConnError && !self.has(st.lastConnError.from) ? st.lastConnError : null;
      const lines = [];
      if (err && (!conn || err.at >= conn.at - 1000)) lines.push(h('div', {}, __`⚠️ ${ago(err.at)}有设备（${err.from}）连过来，但是：${err.why}`));
      else if (conn) lines.push(h('div', {}, __`✓ ${ago(conn.at)}收到过来自 ${conn.from} 的连接（说明网络是通的）`));
      else lines.push(h('div', {}, __('还没有收到任何手机的连接。手机上显示“无法访问”时，多半是请求根本没到这台电脑：')),
        h('ul', { style: { margin: '4px 0 0', paddingLeft: '18px' } },
          h('li', {}, __('手机和电脑要连同一个 Wi‑Fi（不能是访客网络 / Guest：它会把设备互相隔离；手机不要用流量）')),
          h('li', {}, __('手机上的 VPN / 代理（比如 Shadowrocket、各种加速器）先关掉，或者在里面设置“局域网不走代理”')),
          h('li', {}, __('地址要完整输入，以 https:// 开头，包括后面的 :8766')),
          h('li', {}, __('有的路由器开了“AP 隔离 / 无线隔离”，要在路由器设置里关掉'))));
      const selfLine = h('div.muted', {}, __('正在检查这台电脑能不能和局域网通信…'));
      api('/api/mobile/selftest').then((r) => {
        selfLine.textContent = r.ok ? __`✓ 这台电脑能和局域网通信（路由器 ${r.gateway}）` : r.localNetwork
          ? __('⚠️ 阅读器没有“本地网络”权限：打开 系统设置 → 隐私与安全性 → 本地网络，把 node 打开，然后重新登录电脑（或重启阅读器）')
          : `（${r.why || __('没检查出结果')}）`;
      }).catch(() => { selfLine.textContent = ''; });
      return h('div.mobile-diag', {}, ...lines, selfLine, h('a', { href: '#', onclick: (e) => { e.preventDefault(); this.render(); } }, __('刷新状态')));
    };
    box.append(h('h3', {}, __('手机')), h('p.desc', {}, __('在同一个 Wi‑Fi 里，用手机浏览器打开电脑上的阅读器：自动重排成适合手机的版式，长按单词翻译，阅读位置、笔记、阅读状态和电脑同步（数据都在这台电脑上）。适合碎片时间阅读。')));
    const body = h('div');
    box.append(body);
    const draw = async () => {
      let st;
      try { st = await api('/api/mobile/status'); } catch (e) { body.replaceChildren(h('div.note-box', {}, e.message)); return; }
      const toggle = h('button.btn.small' + (st.enabled ? '' : '.primary'), { onclick: async () => {
        toggle.disabled = true;
        try { await api('/api/mobile/enable', { method: 'POST', json: { on: !st.enabled } }); } catch (e) { toast(e.message, { error: true }); }
        draw();
      } }, st.enabled ? __('关闭手机连接') : __('允许手机连接'));
      const parts = [h('div.row', { style: { gap: '10px', alignItems: 'center', margin: '8px 0 14px' } }, toggle,
        h('span.muted.small-text', {}, st.enabled ? (st.running ? __`已开启${st.secure ? __('（安全连接 HTTPS）') : __('（HTTP：手机上不能录音）')}` : __`没能开启：${st.error || __('未知原因')}`) : __('关闭时，局域网里的设备都连不上这台电脑上的阅读器。')))];
      if (st.enabled && st.running) {
        const tsH = st.addrs?.find((a) => a.kind === 'tailscale-https');
        const ts = tsH || st.addrs?.find((a) => a.kind === 'tailscale');
        const url = (ts || st.addrs?.[0])?.url || st.urls[0];
        const pairUrl = url ? `${url}pair?code=${st.code}` : '';
        const qrBox = h('div.mobile-qr');
        if (pairUrl) {
          await loadQr();
          const qr = window.qrcode(0, 'M');
          qr.addData(pairUrl);
          qr.make();
          qrBox.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
        }
        const left = Math.max(0, Math.round((st.codeExpires - Date.now()) / 60000));
        parts.push(h('div.mobile-pair', {},
          qrBox,
          h('div', {},
            h('div.muted.small-text', {}, __('1. 手机连上和电脑同一个 Wi‑Fi')),
            h('div.muted.small-text', {}, __('2. 用手机相机扫左边的二维码（或者在手机浏览器里打开下面的地址，输入配对码）')),
            h('div.mobile-url', {}, url || __('没有找到局域网地址：电脑连上 Wi‑Fi 后再试')),
            tsH ? h('div.muted.small-text', {}, __('✓ Tailscale 地址，带正规 HTTPS 证书：手机不会再提示“不安全”，也能离线阅读（下载到手机的文献没网也能打开）。用这个地址配对一次（换了地址要重新配对一次）。'))
              : ts ? h('div.muted.small-text', {}, __('✓ 这是 Tailscale 地址：手机也装好 Tailscale、登录同一个账号后，在家、在外面（用流量）都能连。用这个地址配对一次就行。')) : null,
            st.tsHost && !st.tsCert ? h('div.mobile-diag', {}, h('b', {}, __('想离线阅读？开启 Tailscale 的 HTTPS 证书')), h('div', {}, __`iPhone 只有在正规证书下才允许网页离线保存。打开 login.tailscale.com/admin/dns，在 “HTTPS Certificates” 点 “Enable HTTPS”，几分钟后这里会自动换成 https://${st.tsHost}:${st.port}/m/。`), st.tsError ? h('div.muted', {}, __`（现在的情况：${st.tsError}）`) : null) : null,
            st.urls.length > 1 ? h('div.muted.small-text', {}, __`其他地址：${st.urls.filter((u) => u !== url).join('  ')}`) : null,
            h('div.mobile-code', {}, st.code),
            h('div.muted.small-text', {}, __`配对码 ${left} 分钟内有效，用过一次就换新的 · `, h('a', { href: '#', onclick: async (e) => { e.preventDefault(); await api('/api/mobile/code', { method: 'POST' }); draw(); } }, __('换一个'))),
            diag(st),
            ts ? null : h('details.mobile-ts', {}, h('summary', {}, __('在外面（不在同一个 Wi‑Fi）也想用？装 Tailscale')),
              h('ol', {},
                h('li', {}, __('在这台 Mac 上安装 Tailscale（App Store 搜 Tailscale，或 tailscale.com/download），打开后注册 / 登录一个账号（可以用 Google、Apple 账号）')),
                h('li', {}, __('在 iPhone 的 App Store 安装 Tailscale，登录同一个账号，打开连接')),
                h('li', {}, __('回到这里点“刷新状态”：地址会变成 100. 开头的 Tailscale 地址，用手机扫新的二维码配对')),
                h('li', {}, __('注意：iPhone 同一时间只能开一个 VPN。用 Tailscale 时，Shadowrocket 这类加速器要先关掉')))),
            st.secure ? h('div.muted.small-text', { style: { marginTop: '8px', lineHeight: 1.6 } }, __('第一次打开时手机会提示“此连接非私人连接”：这是因为证书是这台电脑自己生成的。iPhone 点“显示详细信息 → 访问此网站”，安卓点“高级 → 继续前往”即可（只在你自己的局域网里用）。')) : null,
            h('div.muted.small-text', { style: { marginTop: '6px', lineHeight: 1.6 } }, __('连上以后，在 Safari 里点“分享 → 添加到主屏幕”，用起来就像一个 App。电脑需要开着、阅读器在运行；离开这个 Wi‑Fi 时连不上（可以用 Tailscale 这类工具在外面也连回家里的电脑）。')))));
      }
      if (st.devices.length) {
        parts.push(h('h4', { style: { margin: '18px 0 6px' } }, __('已配对的设备')),
          ...st.devices.map((d) => h('div.status-line', { style: { fontSize: '13px' } }, h('span', {}, `📱 ${d.name}`), h('span.muted.small-text', { style: { marginLeft: '8px' } }, __`最近使用 ${new Date(d.lastSeen).toLocaleString()}`),
            h('button.btn.small', { style: { marginLeft: 'auto' }, onclick: async () => { if (!confirm(__`移除“${d.name}”？它需要重新配对才能再用。`)) return; await api('/api/mobile/revoke', { method: 'POST', json: { id: d.id } }); draw(); } }, __('移除')))));
      }
      body.replaceChildren(...parts);
    };
    draw();
  }

  async #zotero(box) {
    box.append(h('h3', {}, __('Zotero 联动')), h('p.desc', {}, __('从 Zotero 文献库直接打开 PDF，标注与 Zotero 双向同步。')));
    const st = h('div', {}, h('div.muted.small-text', {}, __('检查中…')));
    box.append(st);
    const s = await refreshStatus();
    const z = s?.zotero || {};
    const line = (ok, text) => h('div.status-line', { style: { fontSize: '13px' } }, h('span.dot.' + (ok ? 'ok' : 'err')), text);
    st.replaceChildren(
      line(z.running, z.running ? __('Zotero 正在运行') : __('Zotero 未运行')),
      line(z.localApi, z.localApi ? __('本地 API 已开启（可浏览文献、读取标注）') : __('本地 API 未开启')),
      line(z.plugin, z.plugin ? __`桥接插件已安装 ${z.pluginVersion || ''}（可双向同步标注、打开选中条目）` : __('桥接插件未安装')),
      z.plugin && newerVersion(z.bundledPluginVersion, z.pluginVersion) ? line(false, __`有新版插件 ${z.bundledPluginVersion}：用下面的链接下载，在 Zotero 里再装一次（1.0.7 起插件会自己更新）`) : null,
    );
    box.append(h('div.note-box', { html: __`
      <b>1. 开启本地 API</b>：Zotero 7 → 设置 → 高级 → 勾选“允许此计算机上的其他应用程序与 Zotero 通信”。<br>
      <b>2. 安装桥接插件（推荐）</b>：<a href="/focus-reader-bridge.xpi" download style="color:var(--accent)">下载 focus-reader-bridge.xpi</a>（${z.bundledPluginVersion || ''}，适配 Zotero 7～10，支持群组文库，能给缺 PDF 的条目添加 / 自动找 PDF、改 PDF 名字、把本地 PDF 加进 Zotero、管理分类、把联网搜到的文献加进 Zotero；装过旧版的再装一次即可覆盖），在 Zotero → 工具 → 插件 → 齿轮菜单 → “从文件安装插件…”。如果装过旧版，先移除再装。<br>
      安装后：条目右键菜单出现“在 Focus Reader 中阅读”；在这里新建 / 修改 / 删除的标注会实时写回 Zotero（与 Zotero 自带阅读器里的标注互通）。<br>
      <b>未安装插件时</b>：Zotero 里的标注会以只读方式显示；${kb('⌘S')} 会把新标注写入 Zotero 存储里的 PDF 文件，Zotero 会把它们显示为“外部标注”。` }));
    const cfg = s?.config?.zotero || {};
    const input = (k, ph) => { const i = h('input', { type: 'text', value: cfg[k] || '', placeholder: ph }); i.dataset.k = k; return i; };
    const url = input('url', 'http://127.0.0.1:23119'), dataDir = input('dataDir', '~/Zotero'), baseDir = input('baseDir', __('链接附件的根目录（可选）'));
    const row = (label, help, ctl) => h('div.field', {}, h('div.label', {}, h('div.name', {}, label), h('div.help', {}, help)), h('div.ctl', {}, ctl));
    box.append(
      row(__('Zotero 地址'), __('一般不用改'), url),
      row(__('Zotero 数据目录'), __('找不到 PDF 时用来定位 storage 目录'), dataDir),
      row(__('链接附件根目录'), __('Zotero 设置 → 高级 → 文件和文件夹 中的“基础目录”'), baseDir),
      h('div', { style: { marginTop: '12px' } }, h('button.btn.small.primary', { onclick: async () => {
        await api('/api/config', { method: 'POST', json: { zotero: { url: url.value.trim(), dataDir: dataDir.value.trim(), baseDir: baseDir.value.trim() } } });
        toast(__('已保存'));
        this.render();
      } }, __('保存并重新检测'))),
    );
    for (const k of ['zoteroSync', 'zoteroEmbed']) box.append(fieldRow(fieldOf(k)));
  }

  // 当前版本、手动检查、立即更新
  async #updates(box) {
    const line = h('div.status-line', { style: { fontSize: '13px', margin: '14px 0 8px' } }, __('正在检查…'));
    const btns = h('div.row', { style: { gap: '8px', flexWrap: 'wrap' } });
    box.append(line, btns);
    const draw = (info, err) => {
      const { checkForUpdate, installUpdate } = this.updateMod;
      btns.replaceChildren(h('button.btn.small', { onclick: async () => { line.textContent = __('正在检查…'); const i = await checkForUpdate({ manual: true }); draw(i); } }, __('检查更新')));
      if (err || !info) { line.textContent = err ? __`检查失败：${err}` : __('检查失败'); return; }
      if (!info.newer) { line.textContent = __`当前版本 ${info.current}，已经是最新的`; return; }
      line.textContent = __`当前版本 ${info.current}，可以更新到 ${info.latest}`;
      if (info.canInstall) btns.prepend(h('button.btn.small.primary', { onclick: () => installUpdate(info) }, __`更新到 ${info.latest}`));
      else btns.append(h('span.muted.small-text', {}, info.blockerMessage || ''));
      btns.append(h('a.btn.small', { href: info.page, target: '_blank', rel: 'noopener' }, __('更新内容')));
    };
    this.updateMod = await import('./update.js');
    api('/api/update/check').then((i) => draw(i), (e) => draw(null, e.message));
  }

  #extensions(box) {
    box.append(h('h3', {}, __('扩展')), h('p.desc', {}, __('扩展是 extensions/ 目录下的 JS 文件，可以添加选区菜单项、工具栏按钮、侧栏面板，并响应换行、自动播放等事件。修改开关后刷新页面生效。')));
    for (const ext of app.extensions?.list || []) {
      const input = h('input', { type: 'checkbox', checked: ext.enabled, onchange: () => {
        settings.set('extensions', { ...S.extensions, [ext.id]: input.checked });
        toast(__('刷新页面后生效'), { action: { label: __('刷新'), run: () => location.reload() } });
      } });
      box.append(h('div.ext-card', {},
        h('div.grow', {}, h('div.name', {}, ext.name), h('div.d', {}, ext.description || ''), ext.error ? h('div.d', { style: { color: 'var(--danger)' } }, __`加载失败：${ext.error}`) : null),
        h('label.switch', {}, input, h('span'))));
    }
    box.append(h('div.note-box', { html: __`
      <b>编写扩展</b>：在 <code>extensions/</code> 新建 <code>my-ext.js</code>：<br>
      <code>export default { id: 'my-ext', name: '名称', description: '说明', activate(api) { … } }</code><br>
      常用接口：<code>api.addSelectionAction({label, icon, run(ctx)})</code>、<code>api.addToolbarButton({title, icon, onClick})</code>、
      <code>api.addPanel({id, label, render(box)})</code>、<code>api.on('linechange' | 'autoplay:line' | 'document:open' …)</code>、
      <code>api.ai.complete({prompt})</code>、<code>api.storage</code>、<code>api.ui.toast()</code>。参见自带的朗读、词典、生词本扩展。` }));
  }

  #shortcuts(box) {
    box.append(h('h3', {}, __('快捷键')), h('p.desc', {}, __('在文本框中输入时快捷键不生效。')));
    box.append(h('table.shortcut-table', {}, SHORTCUTS.map(([k, d]) => h('tr', {}, h('td', {}, kb(d)), h('td', {}, h('kbd', {}, kb(k)))))));
  }
}

export async function refreshStatus() {
  try {
    app.status = await api('/api/status');
    bus.emit('status', app.status);
  } catch {}
  return app.status;
}

// ---------- Aa 外观面板 ----------

export class AaPanel {
  constructor() {
    this.el = $('#aaPanel');
    document.addEventListener('pointerdown', (e) => {
      if (!this.el.contains(e.target) && !e.target.closest('#btnAa')) this.close();
    }, true);
    // 滑块自己更新数值，只有这些会改变面板结构的设置才整体重绘（避免拖动中被打断）
    bus.on('settings', (k) => { if (this.isOpen && ['theme', 'zoom', 'fitMode', 'marker', 'focusUnit'].includes(k)) this.render(); });
  }

  get isOpen() { return !this.el.classList.contains('hidden'); }

  toggle(anchorEl) { this.isOpen ? this.close() : this.open(anchorEl); }

  open(anchorEl) {
    this.anchorEl = anchorEl;
    this.el.classList.remove('hidden');
    this.render();
  }

  close() { this.el.classList.add('hidden'); }

  render() {
    const active = S.theme === 'auto' ? null : S.theme;
    const slider = (key, label) => {
      const f = fieldOf(key);
      return h('div.aa-row', {}, h('label', {}, label), control(f));
    };
    const seg = (key, options) => h('div.seg', {}, options.map(([v, l]) => h('button' + (S[key] === v ? '.on' : ''), { onclick: () => settings.set(key, v) }, l)));
    const autoInput = h('input', { type: 'checkbox', checked: S.theme === 'auto', onchange: () => settings.set('theme', autoInput.checked ? 'auto' : document.documentElement.dataset.theme) });
    this.el.replaceChildren(
      h('h4', {}, __('主题')),
      h('div.themes', {}, THEMES.map((t) => h('div.theme-sw' + (active === t.id ? '.on' : ''), {
        style: { background: t.bg, color: t.fg, boxShadow: 'inset 0 0 0 1px var(--line)' },
        onclick: () => settings.set('theme', t.id),
      }, h('span.aa', {}, 'Aa'), t.name))),
      h('div.aa-row', {}, h('label', {}, __('跟随系统')), h('label.switch', {}, autoInput, h('span'))),
      h('h4', {}, __('页面')),
      h('div.aa-row', {},
        h('button.icon-btn.small', { title: __('缩小'), onclick: () => app.viewer.zoomBy(1 / 1.1) }, 'A−'),
        h('div', { style: { flex: '1', textAlign: 'center', fontSize: '12px', color: 'var(--muted)' } }, `${Math.round(S.zoom * 100)}%`),
        h('button.icon-btn.small', { title: __('放大'), onclick: () => app.viewer.zoomBy(1.1) }, 'A+')),
      h('div.aa-row', {}, seg('fitMode', [['width', __('适合宽度')], ['page', __('适合整页')]])),
      h('h4', {}, __('聚焦')),
      slider('dimOpacity', __('变暗')),
      h('div.aa-row', {}, seg('focusUnit', [['sentence', __('逐句')], ['line', __('逐行')]])),
      slider('contextLines', __('上下文')),
      h('div.aa-row', {}, seg('marker', [['outline', __('线框')], ['tint', __('底色')], ['underline', __('下划线')], ['bar', __('竖条')], ['none', __('无')]])),
      slider('wpm', __('速度')),
      h('div.aa-row', {}, h('label', {}, __('手势切行')), control(fieldOf('gestures'))),
      h('div', { style: { marginTop: '10px', textAlign: 'right' } }, h('button.btn.small', { onclick: () => { this.close(); app.settingsModal.open('focus'); } }, __('更多设置…'))),
    );
    const r = this.anchorEl.getBoundingClientRect();
    placePopover(this.el, r, { prefer: 'below', gap: 8 });
  }
}

let qrLoading = null;
function loadQr() {
  if (window.qrcode) return Promise.resolve();
  qrLoading ??= new Promise((resolve, reject) => { const sc = document.createElement('script'); sc.src = '/vendor/qrcode/qrcode.js'; sc.onload = resolve; sc.onerror = () => reject(new Error(__('二维码组件加载失败'))); document.head.append(sc); });
  return qrLoading;
}
