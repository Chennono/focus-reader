// 朗读：等系统声音加载完、按原文语言挑声音，长句分段朗读（Chrome 一次读超过约 15 秒会中断）。
// 声音有两种来源：macOS 自带的系统声音（浏览器 speechSynthesis），
// 和下载到本机的开源声音 Kokoro（服务器在本机合成，见 tts-local.mjs），后者更接近真人。
import { S } from './settings.js';
import { api, toast } from './util.js';

import { t as __ } from '/js/i18n.js';
export const speechSupported = 'speechSynthesis' in window;

let voices = [];
const systemLoaded = new Promise((resolve) => {
  if (!speechSupported) return resolve([]);
  const load = () => {
    voices = speechSynthesis.getVoices();
    if (voices.length) resolve(voices);
  };
  load();
  speechSynthesis.addEventListener('voiceschanged', load);
  setTimeout(() => resolve(voices), 2500);
});

// 开源声音：服务器报告已下载时才出现在列表里
let localVoices = [];
export let localStatus = null;
export async function refreshLocalVoices() {
  try {
    localStatus = await api('/api/tts');
    localVoices = localStatus.installed && !localStatus.engineError
      ? localStatus.voices.map((v) => ({
        name: __`${v.name} · ${v.gender}声${v.note ? `（${v.note}）` : ''}`,
        lang: v.lang, voiceURI: `kokoro:${v.id}`, id: v.id, localService: true, local: true, default: Boolean(v.default),
      }))
      : [];
  } catch {
    localStatus = null;
    localVoices = [];
  }
  return localStatus;
}

const loaded = Promise.all([systemLoaded, refreshLocalVoices()]);
export const voicesReady = () => loaded;

export const LANGS = [
  ['en', 'English', 'en-US'], ['zh', __('中文'), 'zh-CN'], ['ja', __('日本語'), 'ja-JP'], ['ko', '한국어', 'ko-KR'],
  ['fr', 'Français', 'fr-FR'], ['de', 'Deutsch', 'de-DE'], ['es', 'Español', 'es-ES'], ['it', 'Italiano', 'it-IT'],
  ['pt', 'Português', 'pt-BR'], ['nl', 'Nederlands', 'nl-NL'], ['ru', 'Русский', 'ru-RU'],
];
const LOCALE = Object.fromEntries(LANGS.map(([k, , tag]) => [k, tag]));

// ---------- 语言识别 ----------
// 拉丁字母的语言按三类线索打分：常见虚词、特有字母（ç œ è ñ ß ã…）、省音（l'、d'、qu'…）。
// 单看一句话常常证据不足（标题、短句、只有人名和数字的句子），所以还会参考“这份文档主要是什么语言”：
// 打开文档时取前几页估计一次，朗读过程中把把握大的句子也计入；证据不足的句子跟随文档语言，
// 只有明显是另一种语言（比如法语论文里整句引用的英文）才切换。
const FUNCTION_WORDS = {
  en: 'the and of to is in that for with are this we it on as be by from which an was were has have not or their these those but at its than been can more also such into our between however there',
  fr: 'le la les des du de un une et est sont dans pour par sur avec que qui ne pas plus au aux ce cette ces son sa ses leur leurs nous vous il elle ils elles on en mais ou où donc comme entre sans sous être été avoir ont fait aussi très tout tous selon lors dont ainsi chez cependant toutefois également notamment après avant',
  de: 'der die das und ist nicht mit den von zu ein eine auf für sich dem wir des im auch werden wird oder aber bei nach sind dass sie es als wie wurde haben',
  es: 'el los las y que es por una para con del se al como más pero de en un lo su sus este esta son entre sobre también',
  it: 'il gli che è per una con non sono della del delle nel alla anche di un lo le dei degli questo questa come più tra',
  pt: 'os que não uma para com do da dos das em é por mais foi de um se no na nos nas ao como também entre',
  nl: 'het een en van is dat op te niet met voor zijn wij ook de die er worden wordt door bij aan',
};
const WORD_SETS = Object.fromEntries(Object.entries(FUNCTION_WORDS).map(([k, v]) => [k, new Set(v.split(' '))]));
// 几种语言共用的词（le、un、de、la…）分数按语言数平分，只有本语言独有的词才算满分
const SHARED = new Map();
for (const set of Object.values(WORD_SETS)) for (const w of set) SHARED.set(w, (SHARED.get(w) || 0) + 1);
// 特有字母：[语言, 正则, 每个的分数, 封顶]
const LETTERS = [
  ['fr', /[èêëœçîïôûùâ]/g, 0.6, 3], ['fr', /é/g, 0.3, 1.5],
  ['es', /[ñ¿¡]/g, 1, 3], ['es', /[áíóú]/g, 0.3, 1.5],
  ['pt', /[ãõ]/g, 1, 3], ['pt', /[áíóúâêôç]/g, 0.2, 1],
  ['de', /[äöüß]/g, 1, 3],
  ['it', /[ìò]/g, 0.6, 2], ['it', /[àèù]/g, 0.2, 1],
];

export function latinScores(text) {
  const t = String(text || '').toLowerCase().replace(/[’ʼ`]/g, "'");
  const scores = Object.fromEntries(Object.keys(WORD_SETS).map((k) => [k, 0]));
  for (const w of t.match(/[a-zà-ÿœ']+/g) || []) {
    // 法语省音：l'analyse、d'une、qu'il、n'est、s'agit、c'est…
    if (/^(d|qu|n|s|c|j|m|jusqu|lorsqu|puisqu|quoiqu)'[a-zà-ÿœ]/.test(w)) { scores.fr += 1; continue; }
    if (/^l'[a-zà-ÿœ]/.test(w)) { scores.fr += 0.8; scores.it += 0.4; continue; }
    if (/^(dell|all|dall|nell|sull|un)'[a-zà-ÿ]/.test(w)) { scores.it += 1; continue; }
    if (/[a-z]'s$/.test(w)) { scores.en += 0.5; continue; }
    for (const [lang, set] of Object.entries(WORD_SETS)) if (set.has(w)) scores[lang] += 1 / SHARED.get(w);
  }
  for (const [lang, re, each, cap] of LETTERS) scores[lang] += Math.min(cap, (t.match(re) || []).length * each);
  return scores;
}

// 文档语言：打开文档时估计，朗读中把把握大的句子也计入
let votes = new Map();
export function resetLanguageContext() { votes = new Map(); }
function remember(lang, weight) { votes.set(lang, (votes.get(lang) || 0) + weight); }
export function documentLanguage() {
  let best = null, top = 0, total = 0;
  for (const [lang, v] of votes) { total += v; if (v > top) { best = lang; top = v; } }
  return total >= 3 && top >= total * 0.6 ? best : null;
}
// 用一段有代表性的文字（前几页）给出文档语言
export function primeLanguage(sample) {
  resetLanguageContext();
  const ranked = Object.entries(latinScores(sample)).sort((a, b) => b[1] - a[1]);
  if (ranked[0][1] >= 8 && ranked[0][1] >= ranked[1][1] * 1.8) remember(ranked[0][0], 20);
  return documentLanguage();
}

export function detectLang(text) {
  const t = text || '';
  const count = (re) => (t.match(re) || []).length;
  const kana = count(/[぀-ヿ]/g), hangul = count(/[가-힯]/g), han = count(/[㐀-鿿]/g);
  const cyr = count(/[Ѐ-ӿ]/g), latin = count(/[A-Za-zÀ-ɏ]/g);
  if (kana && kana + han >= latin * 0.5) return 'ja';
  if (hangul > latin * 0.5) return 'ko';
  if (han > latin * 0.3) return 'zh';
  if (cyr > latin) return 'ru';
  const ranked = Object.entries(latinScores(t)).sort((a, b) => b[1] - a[1]);
  const [best, bs] = ranked[0], second = ranked[1][1];
  // 把握大：直接用，并计入文档语言
  if (bs >= 2 && bs >= second * 2) { remember(best, 1); return best; }
  // 证据不足：跟随文档语言
  const doc = documentLanguage();
  if (doc) return doc;
  return bs >= 1 && bs > second ? best : 'en';
}

// 趣味声音和 Eloquence 合成声音（Eddy、Flo 等）很机械，自动挑选时排除
const NOVELTY = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|junior|kathy|organ|ralph|superstar|trinoids|whisper|wobble|zarvox|fred|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;
// 各语言里听起来自然的系统声音
const PREFERRED = /^(samantha|ava|allison|susan|tom|alex|daniel|karen|moira|serena|kate|oliver|zoe|evan|nathan|noelle|joelle|nicky|aaron|婷婷|tingting|美嘉|meijia|善怡|sinji|lili|语舒|yu-shu|kyoko|otoya|yuna|anna|thomas|amélie|amelie|audrey|marie|paulina|monica|jorge|alice|luca|joana|luciana|milena|xander)\b/i;
// 系统设置里下载的高质量声音：英文系统叫 Premium / Enhanced，中文系统叫“高音质 / 优化音质”
const PREMIUM = /premium|neural|natural|高音质|高级/i;
const ENHANCED = /enhanced|优化|增强/i;

// 3 = 开源 Kokoro、2 = 高音质（神经网络合成，接近真人）、1 = 优化音质、0 = 基础声音、-1 = 趣味/机械声音
export function voiceQuality(v) {
  if (!v) return 0;
  if (v.local) return 3; // 开源 Kokoro
  if (NOVELTY.test(v.name)) return -1;
  return PREMIUM.test(v.name) ? 2 : ENHANCED.test(v.name) ? 1 : 0;
}

export function voicesFor(lang) {
  const base = lang.slice(0, 2).toLowerCase();
  return [...localVoices, ...voices].filter((v) => v.lang.replace('_', '-').toLowerCase().startsWith(base));
}

// 这个语言有没有装自然的（高音质 / 优化音质）声音
export const hasNaturalVoice = (lang) => voicesFor(lang).some((v) => voiceQuality(v) > 0);

export function pickVoice(lang) {
  const base = lang.slice(0, 2).toLowerCase();
  const chosen = S.ttsVoices?.[base];
  if (chosen) {
    const v = [...localVoices, ...voices].find((x) => x.voiceURI === chosen);
    if (v) return v;
  }
  const tag = (LOCALE[base] || lang).toLowerCase();
  const score = (v) => (v.lang.replace('_', '-').toLowerCase() === tag ? 4 : 0) + voiceQuality(v) * 3 +
    (PREFERRED.test(v.name) || v.default ? 2 : 0) + (v.localService ? 1 : 0) - (NOVELTY.test(v.name) ? 20 : 0);
  return [...voicesFor(base)].sort((a, b) => score(b) - score(a))[0] || null;
}

// 读起来更顺：拼回行尾断词，去掉 [12, 13] 这类引用编号
function clean(text) {
  return text
    .replace(/([a-z])-\s+([a-z])/g, '$1$2')
    .replace(/\s*\[\d+(?:\s*[,–-]\s*\d+)*\]/g, '')
    .replace(/-\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 按标点切成小段；first：第一段可以更短，开源声音能更快开口
function chunks(text, max = 180, first = max) {
  const out = [];
  let buf = '';
  for (const piece of text.split(/(?<=[,;:，；：。.!?！？])\s*/)) {
    const sep = /[\u3000-\u9fff]$/.test(buf) ? '' : ' ';
    if (buf && (buf + sep + piece).length > (out.length ? max : first)) { out.push(buf); buf = piece; }
    else buf = buf ? `${buf}${sep}${piece}` : piece;
  }
  if (buf) out.push(buf);
  return out;
}

const LOCAL_MAX = 160, LOCAL_FIRST = 100;

let token = 0;
let audio = null;                 // 正在播放的开源声音片段
const controllers = new Set();    // 正在请求的片段，停止时取消
const prefetched = new Map();     // 预先合成的下一句：key → { promise, done }
let warned = false;

const localKey = (voice, rate, part) => `${voice.id}|${rate.toFixed(2)}|${part}`;

let idleWaiters = [];
const settleIdle = () => {
  if (controllers.size) return;
  const ws = idleWaiters;
  idleWaiters = [];
  ws.forEach((r) => r());
};
// 等正在读的这一句全部合成完（预取不能抢在它前面）
const requestsIdle = () => (controllers.size ? new Promise((r) => idleWaiters.push(r)) : Promise.resolve());

function requestLocal(voice, rate, part, prefetch = false) {
  const ctl = new AbortController();
  if (!prefetch) controllers.add(ctl);
  const p = api('/api/tts/speak', { method: 'POST', json: { text: part, voice: voice.id, speed: rate, prefetch }, raw: true, signal: ctl.signal })
    .then((r) => r.blob())
    .finally(() => { controllers.delete(ctl); settleIdle(); });
  p.catch(() => {});
  return p;
}

function playBlob(blob, my) {
  return new Promise((resolve) => {
    if (my !== token) return resolve();
    const url = URL.createObjectURL(blob);
    const a = new Audio(url);
    audio = a;
    const done = () => {
      a.onended = a.onerror = a.onpause = null;
      URL.revokeObjectURL(url);
      if (audio === a) audio = null;
      resolve();
    };
    a.onended = a.onerror = done;
    a.onpause = () => { if (!a.ended) done(); }; // stopSpeaking 会暂停它
    a.play().catch(done);
  });
}

// 返回 true 表示读完；false 表示出错（调用方改用系统声音）
async function speakLocal(body, voice, rate, my) {
  const parts = chunks(body, LOCAL_MAX, LOCAL_FIRST);
  // 一次把整句的片段都发出去，服务器按顺序合成；预取过的直接用
  const reqs = parts.map((part) => {
    const key = localKey(voice, rate, part);
    const pre = prefetched.get(key);
    prefetched.delete(key);
    // 预取的还没合成完：再发一个普通请求，服务器会把两者合并并提前处理
    return pre?.done ? pre.promise : requestLocal(voice, rate, part);
  });
  for (const req of reqs) {
    let blob;
    try { blob = await req; } catch (e) {
      if (my !== token || e.name === 'AbortError') return true;
      if (!warned) { warned = true; toast(__`开源声音出错，先改用系统声音：${e.message}`, { error: true, timeout: 5000 }); }
      return false;
    }
    await playBlob(blob, my);
    if (my !== token) return true;
  }
  return true;
}

function halt() {
  token++;
  if (speechSupported) speechSynthesis.cancel();
  if (audio) audio.pause();
  for (const c of controllers) c.abort();
  controllers.clear();
  settleIdle();
}

const langOf = (body, lang) => lang || (S.ttsLang && S.ttsLang !== 'auto' ? S.ttsLang : detectLang(body));

// 读完（或被打断）时 resolve
export async function speak(text, { lang, rate } = {}) {
  const body = clean(text || '');
  if (!body) return;
  await loaded;
  halt();
  const my = token;
  const l = langOf(body, lang);
  const r = rate ?? S.ttsRate;
  let voice = pickVoice(l);
  if (voice?.local) {
    if (await speakLocal(body, voice, r, my)) return;
    if (my !== token) return;
    voice = [...voicesFor(l)].filter((v) => !v.local).sort((a, b) => voiceQuality(b) - voiceQuality(a))[0] || null;
  }
  if (!speechSupported) return;
  for (const part of chunks(body)) {
    if (my !== token) return;
    await new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = voice?.lang || LOCALE[l] || l;
      if (voice) u.voice = voice;
      u.rate = r;
      u.onend = u.onerror = () => resolve();
      speechSynthesis.speak(u);
    });
  }
}

// 自动播放时提前合成下一句（只对开源声音有用；系统声音不需要）
export async function prefetch(text, { lang } = {}) {
  const body = clean(text || '');
  if (!body) return;
  await loaded;
  const voice = pickVoice(langOf(body, lang));
  if (!voice?.local) return;
  await new Promise((r) => setTimeout(r, 30));
  const my = token;
  await requestsIdle();
  if (my !== token) return; // 已经跳到别处了
  const rate = S.ttsRate;
  for (const part of chunks(body, LOCAL_MAX, LOCAL_FIRST)) {
    const key = localKey(voice, rate, part);
    if (prefetched.has(key)) continue;
    const entry = { promise: requestLocal(voice, rate, part, true), done: false };
    entry.promise.then(() => { entry.done = true; }, () => prefetched.delete(key));
    prefetched.set(key, entry);
    while (prefetched.size > 12) prefetched.delete(prefetched.keys().next().value);
  }
}

export function stopSpeaking() {
  halt();
}
