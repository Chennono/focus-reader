import { bus } from './bus.js';

import { t as __, lang, LANG_NAMES, LANGS, setLang } from '/js/i18n.js';
// 所有可调参数。SCHEMA 同时驱动设置面板，新增参数只需在这里加一项。
export const SCHEMA = [
  { section: 'reading', title: __('阅读'), desc: __('主题、缩放与界面'), fields: [
    { key: 'uiLang', label: __('界面语言'), help: '中文 · English · Français', type: 'select', default: lang, options: LANGS },
    { key: 'theme', label: __('主题'), type: 'select', default: 'original', options: [['original', __('原色')], ['paper', __('纸张')], ['quiet', __('安静（深灰）')], ['night', __('夜间（纯黑）')], ['auto', __('跟随系统')]] },
    { key: 'autoDarkTheme', label: __('跟随系统时的深色主题'), type: 'select', default: 'quiet', options: [['quiet', __('安静')], ['night', __('夜间')]] },
    { key: 'nightBrightness', label: __('夜间页面亮度'), help: __('夜间主题下文字的亮度'), type: 'range', min: 0.5, max: 1, step: 0.02, default: 0.8, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'zoom', label: __('缩放'), type: 'range', min: 0.5, max: 3, step: 0.05, default: 1, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'fitMode', label: __('页面适配'), type: 'select', default: 'width', options: [['width', __('适合宽度')], ['page', __('适合整页')]] },
    { key: 'maxPageWidth', label: __('最大页宽'), help: __('适合宽度时页面最多这么宽（像素）'), type: 'range', min: 500, max: 1800, step: 20, default: 980, fmt: (v) => `${v}px` },
    { key: 'pageGap', label: __('页间距'), type: 'range', min: 0, max: 60, step: 2, default: 18, fmt: (v) => `${v}px` },
    { key: 'immersive', label: __('聚焦时隐藏工具栏'), help: __('鼠标移到窗口顶部即可唤出'), type: 'toggle', default: false },
    { key: 'restorePosition', label: __('记住阅读位置'), type: 'toggle', default: true },
  ] },
  { section: 'focus', title: __('聚焦'), desc: __('高亮正在读的句子或行，其余部分淡出'), fields: [
    { key: 'focusUnit', label: __('聚焦单位'), help: __('逐句：按句子前进，线框贴合整句的形状'), type: 'select', default: 'sentence', options: [['sentence', __('逐句')], ['line', __('逐行')]] },
    { key: 'dimOpacity', label: __('其余部分变暗程度'), type: 'range', min: 0, max: 0.95, step: 0.01, default: 0.62, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'dimColor', label: __('变暗方式'), type: 'select', default: 'theme', options: [['theme', __('淡入背景色')], ['black', __('压暗（黑色）')], ['white', __('提亮（白色）')]] },
    { key: 'softness', label: __('边缘柔化'), type: 'range', min: 0, max: 24, step: 1, default: 7, fmt: (v) => `${v}px` },
    { key: 'padX', label: __('水平留白'), type: 'range', min: 0, max: 40, step: 1, default: 10, fmt: (v) => `${v}px` },
    { key: 'padY', label: __('垂直留白'), help: __('相对行高'), type: 'range', min: 0, max: 1, step: 0.05, default: 0.3, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'contextLines', label: __('上下文行数'), help: __('当前行上下各保留几行半亮'), type: 'range', min: 0, max: 4, step: 1, default: 1, fmt: (v) => __`${v} 行` },
    { key: 'contextBrightness', label: __('上下文亮度'), type: 'range', min: 0, max: 1, step: 0.05, default: 0.4, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'marker', label: __('当前句 / 行的标记'), type: 'select', default: 'outline', options: [['outline', __('线框')], ['tint', __('底色')], ['underline', __('下划线')], ['bar', __('左侧竖条')], ['none', __('无')]] },
    { key: 'outlineWidth', label: __('线框粗细'), type: 'range', min: 1, max: 4, step: 0.5, default: 2, fmt: (v) => `${v}px` },
    { key: 'anchor', label: __('当前句 / 行在屏幕中的位置'), help: __('0% 顶部，100% 底部'), type: 'range', min: 0.15, max: 0.85, step: 0.01, default: 0.4, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'scrollMode', label: __('滚动方式'), type: 'select', default: 'fixed', options: [['fixed', __('逐行滚动（位置固定）')], ['edge', __('接近边缘才滚动')]] },
    { key: 'moveDuration', label: __('切换动画时长'), type: 'range', min: 0, max: 600, step: 10, default: 220, fmt: (v) => `${v}ms` },
    { key: 'skipMargins', label: __('跳过页眉页脚'), type: 'toggle', default: true },
    { key: 'skipSmall', label: __('跳过图表中的小字'), type: 'toggle', default: true },
    { key: 'columnDetect', label: __('识别双栏排版'), type: 'toggle', default: true },
    { key: 'segmentGap', label: __('同一行内的断开间距'), help: __('超过这么多个字宽视为两段（表格、并排内容）'), type: 'range', min: 1, max: 8, step: 0.5, default: 3, fmt: (v) => __`${v} 字` },
  ] },
  { section: 'autoplay', title: __('自动播放'), desc: __('按阅读速度逐行前进'), fields: [
    { key: 'wpm', label: __('阅读速度'), type: 'range', min: 60, max: 600, step: 10, default: 180, fmt: (v) => __`${v} 词/分` },
    { key: 'minDwell', label: __('每行最短停留'), type: 'range', min: 200, max: 4000, step: 50, default: 900, fmt: (v) => `${(v / 1000).toFixed(2)}s` },
    { key: 'paraPause', label: __('段落结尾额外停顿'), type: 'range', min: 0, max: 3000, step: 50, default: 600, fmt: (v) => `${(v / 1000).toFixed(2)}s` },
    { key: 'pausePageTurn', label: __('翻页额外停顿'), type: 'range', min: 0, max: 3000, step: 50, default: 500, fmt: (v) => `${(v / 1000).toFixed(2)}s` },
    { key: 'pauseOnSelect', label: __('选中文字时自动暂停'), type: 'toggle', default: true },
  ] },
  { section: 'gestures', title: __('触摸板手势'), desc: __('用手指滑动切换上下行（仅在聚焦模式下生效，按住 ⌥ 可自由滚动）'), fields: [
    { key: 'gestures', label: __('滑动切行'), type: 'toggle', default: true },
    { key: 'gestureMode', label: __('切行方式'), type: 'select', default: 'swipe', options: [['swipe', __('每次滑动一行')], ['distance', __('按滑动距离连续切行')]] },
    { key: 'gestureThreshold', label: __('灵敏度（触发距离）'), help: __('越小越灵敏'), type: 'range', min: 8, max: 160, step: 2, default: 36, fmt: (v) => `${v}px` },
    { key: 'rubberBand', label: __('橡皮筋反馈'), help: __('滑动时聚焦条跟随手指轻微移动'), type: 'toggle', default: true },
    { key: 'horizontalPage', label: __('左右滑动翻页'), type: 'toggle', default: true },
    { key: 'pinchZoom', label: __('双指捏合缩放'), type: 'toggle', default: true },
    { key: 'tickSound', label: __('切行提示音'), type: 'toggle', default: false },
    { key: 'tickVolume', label: __('提示音音量'), type: 'range', min: 0.02, max: 0.6, step: 0.02, default: 0.12, fmt: (v) => `${Math.round(v * 100)}%` },
  ] },
  { section: 'lookup', title: __('查询与翻译'), desc: __('选中或长按文字后弹出菜单'), fields: [
    { key: 'autoMenu', label: __('选中文字后自动弹出菜单'), type: 'toggle', default: true },
    { key: 'longPressMs', label: __('长按时长'), type: 'range', min: 200, max: 1200, step: 20, default: 450, fmt: (v) => `${v}ms` },
    { key: 'targetLang', label: __('翻译目标语言'), type: 'text', default: LANG_NAMES[lang] },
    { key: 'translateModel', label: __('翻译使用的模型'), type: 'model', default: 'anthropic::claude-haiku-5-5' },
    { key: 'translateEffort', label: __('翻译思考强度'), type: 'select', default: 'off', options: [['off', __('关闭（最快）')], ['low', __('低')], ['medium', __('中')], ['auto', __('自动')]] },
    { key: 'contextLinesAround', label: __('附带上下文行数'), help: __('翻译、问 AI 时附带选区前后的行数'), type: 'range', min: 0, max: 12, step: 1, default: 4, fmt: (v) => __`${v} 行` },
  ] },
  { section: 'speech', title: __('朗读'), desc: __('朗读扩展、翻译卡片的喇叭按钮和生词本使用这里的语言与声音'), fields: [
    { key: 'ttsLang', label: __('朗读语言'), help: __('自动：按原文的文字和常见词判断'), type: 'select', default: 'auto', options: [['auto', __('自动识别')], ['en', 'English'], ['zh', __('中文')], ['ja', __('日本語')], ['ko', '한국어'], ['fr', 'Français'], ['de', 'Deutsch'], ['es', 'Español'], ['it', 'Italiano'], ['pt', 'Português'], ['nl', 'Nederlands'], ['ru', 'Русский']] },
    { key: 'ttsRate', label: __('语速'), type: 'range', min: 0.5, max: 2, step: 0.05, default: 1, fmt: (v) => `${v.toFixed(2)}×` },
  ] },
  { section: 'ai', title: __('AI 模型'), desc: __('问 AI 侧栏与翻译使用的模型和密钥'), fields: [
    { key: 'aiModel', label: __('问 AI 默认模型'), type: 'model', default: 'anthropic::claude-opus-5-5' },
    { key: 'aiEffort', label: __('默认思考强度'), type: 'select', default: 'auto', options: [['auto', __('自动')], ['off', __('关闭')], ['low', __('低')], ['medium', __('中')], ['high', __('高')], ['xhigh', __('很高')], ['max', __('最高')]] },
    { key: 'aiContext', label: __('默认附带的上下文'), type: 'select', default: 'selection', options: [['selection', __('选区附近')], ['page', __('当前页')], ['full', __('全文')]] },
    { key: 'fullTextLimit', label: __('全文上下文字数上限'), type: 'range', min: 20000, max: 1000000, step: 10000, default: 400000, fmt: (v) => `${Math.round(v / 1000)}k` },
    { key: 'replyLang', label: __('回答语言'), type: 'text', default: LANG_NAMES[lang] },
    { key: 'quickPrompts', label: __('快捷问题（每行一个）'), type: 'textarea', default: __('怎么理解？\n解释这里的专业术语\n用简单的话讲清楚\n这段和上下文有什么关系？\n举个例子') },
    { key: 'aiSystem', label: __('额外的系统提示'), help: __('会附加在默认提示之后'), type: 'textarea', default: '' },
  ] },
  { section: 'cite', title: __('引用'), desc: __('引用格式、参考文献（左侧栏“引用”，⌘⇧C 快速复制，选中原文按 Q 复制带引用的引文）'), fields: [
    { key: 'citeStyle', label: __('默认引用格式'), type: 'select', default: 'apa', options: [['apa', __('APA 第 7 版')], ['mla', __('MLA 第 9 版')], ['chicago', __('芝加哥（作者-年份）')], ['chicago-note', __('芝加哥（脚注）')], ['harvard', 'Harvard'], ['ieee', 'IEEE'], ['vancouver', 'Vancouver'], ['nature', 'Nature'], ['asa', __('ASA 美国社会学会')], ['qje', __('QJE（经济学）')], ['gb-numeric', __('GB/T 7714 顺序编码制')], ['gb-author', __('GB/T 7714 著者-出版年制')], ['iso690-fr', __('ISO 690（法语）')]] },
    { key: 'excerptCite', label: __('摘录到笔记时的出处写法'), help: __('文中引用格式会按上面的引用格式和页码写，比如 (Lutter, 2015, p. 12)；还没认出文献信息的仍然写《标题》。两种都能点回原文。'), type: 'select', default: 'cite', options: [['cite', __('文中引用格式（作者, 年份, 页码）')], ['title', __('《标题》，第几页')]] },
    { key: 'citeOnline', label: __('联网查找文献信息'), help: __('用 DOI / Crossref / OpenAlex 认出文献、查它引用的文献（只发送 DOI 或题目，不发送 PDF）'), type: 'toggle', default: true },
  ] },
  { section: 'annotations', title: __('标注'), desc: __('高亮、下划线与评论'), fields: [
    { key: 'defaultColor', label: __('默认颜色'), type: 'color', default: '#ffd400' },
    { key: 'authorName', label: __('标注作者名'), help: __('写入 PDF 的作者字段'), type: 'text', default: '' },
    { key: 'backupOnSave', label: __('首次写入前备份原 PDF'), help: __('备份在 data/backups'), type: 'toggle', default: true },
    { key: 'zoteroSync', label: __('自动同步到 Zotero'), help: __('需要安装桥接插件'), type: 'toggle', default: true },
    { key: 'zoteroEmbed', label: __('Zotero 文献也写入 PDF 文件'), help: __('开启后 Zotero 会同时显示嵌入的标注，可能重复'), type: 'toggle', default: false },
  ] },
  { section: 'updates', title: __('更新'), desc: __('新版本发布在 GitHub 上；阅读器会检查并提示，点一下就能更新'), fields: [
    { key: 'updateCheck', label: __('自动检查新版本'), help: __('启动后和之后每 12 小时问一次 GitHub，有新版本就在顶部提示'), type: 'toggle', default: true },
  ] },
];

const DEFAULTS = Object.fromEntries(SCHEMA.flatMap((s) => s.fields.map((f) => [f.key, f.default])));
Object.assign(DEFAULTS, { extensions: {}, sidebarTab: 'toc', ext: {}, ttsVoices: {}, colorLabels: {} });

const STORE = 'focus-reader.settings.v1';
let values = { ...DEFAULTS };
try { Object.assign(values, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch {}
// v2：新增逐句聚焦与线框，已有的设置也切换过去（之后用户改回的选择会保留）
if ((values.settingsVersion ?? 1) < 2) {
  values.focusUnit = 'sentence';
  values.marker = 'outline';
}
if ((values.settingsVersion ?? 1) < 2) values.settingsVersion = 2;
// 换了界面语言：跟语言走的几项设置如果还是旧语言的默认值（没改过），换成新语言的默认值；自己改过的保留
// （所有设置是一起存的，没这一步的话，从英文换到中文后翻译、回答和快捷问题还是英文）
const LANG_DEFAULTS = { targetLang: LANG_NAMES, replyLang: LANG_NAMES, quickPrompts: {"zh": "怎么理解？\n解释这里的专业术语\n用简单的话讲清楚\n这段和上下文有什么关系？\n举个例子", "en": "How should I understand this?\nExplain the technical terms here\nExplain it in simple words\nHow does this passage relate to its context?\nGive an example", "fr": "Comment comprendre ceci ?\nExplique les termes techniques ici\nExplique-le simplement\nQuel est le lien de ce passage avec son contexte ?\nDonne un exemple"} };
const prevLang = values.uiLang;
if (prevLang && prevLang !== lang) {
  for (const [k, byLang] of Object.entries(LANG_DEFAULTS)) if (values[k] === byLang[prevLang]) values[k] = DEFAULTS[k];
}
// 一次性：这个修正之前已经换过语言的，快捷问题可能还停在别的语言的默认值（不会有人特意选别的语言的默认列表）
if ((values.settingsVersion ?? 2) < 3) {
  if (Object.values(LANG_DEFAULTS.quickPrompts).includes(values.quickPrompts)) values.quickPrompts = DEFAULTS.quickPrompts;
  values.settingsVersion = 3;
}
// 一次性：聚焦时隐藏工具栏改为默认关闭（顶部唤出区域和 Mac 菜单栏、窗口标题栏挤在一起，工具栏和标签栏常被挡住）
if ((values.settingsVersion ?? 3) < 4) {
  values.immersive = false;
  values.settingsVersion = 4;
}
// 一次性：全文上下文默认上限 16 万字 → 40 万字（长报告常被截在中间）；自己改过的不动
if ((values.settingsVersion ?? 4) < 5) {
  if (values.fullTextLimit === 160000) values.fullTextLimit = 400000;
  values.settingsVersion = 5;
}
values.uiLang = lang; // 界面语言以这台设备上选的为准（存在 i18n.js 里）

function persist() {
  try { localStorage.setItem(STORE, JSON.stringify(values)); } catch {}
}

export const settings = {
  get: (k) => values[k],
  set(k, v) {
    if (values[k] === v) return;
    values[k] = v;
    persist();
    if (k === 'uiLang') { setLang(v); return; }
    bus.emit('settings', k, v);
  },
  reset(k) { settings.set(k, DEFAULTS[k]); },
  defaults: DEFAULTS,
};

// S.wpm 读取，S.wpm = 200 写入
export const S = new Proxy({}, {
  get: (_, k) => values[k],
  set: (_, k, v) => { settings.set(k, v); return true; },
});

export function fieldOf(key) {
  for (const s of SCHEMA) for (const f of s.fields) if (f.key === key) return f;
  return null;
}
