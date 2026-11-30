// 开源离线朗读：sherpa-onnx（Apache-2.0）+ Kokoro-82M 声音模型（Apache-2.0），在本机合成，不联网、不需要账号。
// 模型约 350 MB，第一次在 设置 → 朗读 里点“下载”，存到 data/voices/（不随分享包打包）。
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { fork, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { t as __ } from './i18n-server.mjs';
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const MODEL = {
  id: 'kokoro-multi-lang-v1_0',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2',
  sha256: '60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4',
  size: 349886476,
};

// 挑出来的常用声音（sid 是模型里的说话人编号）。英文声音按 Kokoro 官方评分从高到低。
export const LOCAL_VOICES = [
  { id: 'af_heart', sid: 3, lang: 'en-US', name: 'Heart', get gender() { return __('女'); }, default: true },
  { id: 'af_bella', sid: 2, lang: 'en-US', name: 'Bella', get gender() { return __('女'); } },
  { id: 'af_nicole', sid: 6, lang: 'en-US', name: 'Nicole', get gender() { return __('女'); }, get note() { return __('轻声'); } },
  { id: 'af_aoede', sid: 1, lang: 'en-US', name: 'Aoede', get gender() { return __('女'); } },
  { id: 'af_kore', sid: 5, lang: 'en-US', name: 'Kore', get gender() { return __('女'); } },
  { id: 'af_sarah', sid: 9, lang: 'en-US', name: 'Sarah', get gender() { return __('女'); } },
  { id: 'am_michael', sid: 16, lang: 'en-US', name: 'Michael', get gender() { return __('男'); } },
  { id: 'am_fenrir', sid: 14, lang: 'en-US', name: 'Fenrir', get gender() { return __('男'); } },
  { id: 'am_puck', sid: 18, lang: 'en-US', name: 'Puck', get gender() { return __('男'); } },
  { id: 'zf_xiaoxiao', sid: 47, lang: 'zh-CN', name: '晓晓', get gender() { return __('女'); }, default: true },
  { id: 'zf_xiaoyi', sid: 48, lang: 'zh-CN', name: '晓伊', get gender() { return __('女'); } },
  { id: 'zf_xiaobei', sid: 45, lang: 'zh-CN', name: '晓北', get gender() { return __('女'); } },
  { id: 'zf_xiaoni', sid: 46, lang: 'zh-CN', name: '晓妮', get gender() { return __('女'); } },
  { id: 'zm_yunxi', sid: 50, lang: 'zh-CN', name: '云希', get gender() { return __('男'); } },
  { id: 'zm_yunjian', sid: 49, lang: 'zh-CN', name: '云健', get gender() { return __('男'); } },
  { id: 'zm_yunyang', sid: 52, lang: 'zh-CN', name: '云扬', get gender() { return __('男'); } },
  { id: 'zm_yunxia', sid: 51, lang: 'zh-CN', name: '云夏', get gender() { return __('男'); } },
  // 法语：用单独的法语引擎（第一次读法语时再加载）
  { id: 'ff_siwis', sid: 30, lang: 'fr-FR', name: 'Siwis', get gender() { return __('女'); }, default: true, engine: 'fr' },
];
const BY_ID = new Map(LOCAL_VOICES.map((v) => [v.id, v]));

const IDLE_MS = 5 * 60 * 1000;   // 闲置 5 分钟释放模型内存
const CACHE_MAX = 32;            // 最近合成的片段（重复朗读、预取的下一句直接用）
const TEXT_MAX = 1200;

const execFileP = (cmd, args) => new Promise((resolve, reject) =>
  execFile(cmd, args, { maxBuffer: 1 << 20 }, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout))));

// ---------- 英文里的数字 ----------
// 模型自带的中文规则（ruleFsts）会把文字里所有阿拉伯数字都转成中文读法，英文句子里的 152 会被读成“一百五十二”。
// 所以英文声音合成前先把数字写成英文单词，中文规则就碰不到它们了。
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ORDINAL = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };

function under1000(n) {
  const out = [];
  if (n >= 100) { out.push(`${ONES[Math.floor(n / 100)]} hundred`); n %= 100; }
  if (n >= 20) out.push(TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : ''));
  else if (n) out.push(ONES[n]);
  return out.join(' ');
}

export function cardinal(n) {
  if (n === 0) return 'zero';
  const out = [];
  for (const [v, name] of [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']]) {
    if (n >= v) { out.push(`${under1000(Math.floor(n / v))} ${name}`); n %= v; }
  }
  if (n) out.push(under1000(n));
  return out.join(' ');
}

const ordinal = (n) => cardinal(n).replace(/[a-z]+$/, (w) => ORDINAL[w] || (w.endsWith('y') ? `${w.slice(0, -1)}ieth` : `${w}th`));

// 1100–2099 的四位数按年份读：2015 → twenty fifteen，1905 → nineteen oh five
function year(n) {
  if (n >= 2000 && n < 2010) return cardinal(n);
  const hi = Math.floor(n / 100), lo = n % 100;
  if (!lo) return `${cardinal(hi)} hundred`;
  return `${cardinal(hi)} ${lo < 10 ? `oh ${ONES[lo]}` : cardinal(lo)}`;
}

function numberWords(token) {
  // 带千分位逗号的是数量（1,204 → one thousand two hundred four），不按年份读
  const grouped = token.includes(',');
  const [int, frac] = token.replace(/,/g, '').split('.');
  if (int.length > 15) return [...int].map((d) => ONES[d]).join(' ');
  const n = Number(int || 0);
  let words = !grouped && !frac && int.length === 4 && n >= 1100 && n < 2100 ? year(n) : cardinal(n);
  if (frac !== undefined) words += ` point ${[...frac].map((d) => ONES[d]).join(' ')}`;
  return words;
}

export function speakableEnglish(text) {
  return text
    .replace(/(\d)\s*[–—]\s*(?=\d)/g, '$1 to ')                // 1990–2000 → 1990 to 2000
    .replace(/\s*(≤|≥|<|>|=)\s*(?=[−-]?\.?\d)/g, (_, op) => ` ${{ '≤': 'less than or equal to', '≥': 'greater than or equal to', '<': 'less than', '>': 'greater than', '=': 'equals' }[op]} `)
    .replace(/(^|[\s(\[])[−-](?=\.?\d)/g, '$1minus ')            // −0.5
    .replace(/(\d)\s*%/g, '$1 percent')
    .replace(/(\d)\s*[×x]\s*(?=\d)/g, '$1 times ')
    .replace(/±/g, ' plus or minus ')
    .replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, (_, d) => ordinal(Number(d)))
    .replace(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d*\.\d+|\d+/g, (m) => numberWords(m.startsWith('.') ? `0${m}` : m))
    .replace(/\s+/g, ' ')
    .trim();
}

// 解压 .tar.bz2：先用系统的 tar（快）；没有或不支持 bzip2（部分 Windows）时用纯 JavaScript 解压（慢一些，但到处能用）
async function extract(file, dir) {
  if (process.platform !== 'win32') {
    try { await execFileP('tar', ['-xjf', file, '-C', dir]); return; } catch {}
  }
  const bunzip = require('unbzip2-stream');
  const tar = require('tar');
  await pipeline(fss.createReadStream(file), bunzip(), tar.x({ cwd: dir }));
}

export function createLocalTts(dataDir) {
  const voicesDir = path.join(dataDir, 'voices');
  const dir = path.join(voicesDir, MODEL.id);
  let download = null; // { received, total, stage, error }
  let worker = null, idleTimer = null, seq = 0, busy = false, stderrTail = '';
  const pending = new Map();
  const jobs = [];       // 待合成：优先级高（正在读）的先做，预取的下一句排后面
  const active = new Map(); // 排队中或正在合成的任务，同一段文字只合成一次
  const cache = new Map();

  const installed = () => ['model.onnx', 'voices.bin', 'tokens.txt', 'espeak-ng-data'].every((f) => fss.existsSync(path.join(dir, f)));
  const engineError = () => {
    try { require.resolve('sherpa-onnx-node'); return null; }
    catch { return __('缺少朗读引擎：请重新运行安装（Mac-Install.command / Windows-Install.bat / Linux-Install.sh），或在项目文件夹里运行 npm install'); }
  };

  function status() {
    return {
      engine: 'Kokoro',
      installed: installed(),
      engineError: engineError(),
      sizeMB: Math.round(MODEL.size / 1e6),
      download: download && { ...download },
      voices: LOCAL_VOICES.map(({ sid, engine, ...v }) => v),
    };
  }

  // ---------- 下载 ----------

  async function runDownload() {
    await fs.mkdir(voicesDir, { recursive: true });
    const part = path.join(voicesDir, `${MODEL.id}.tar.bz2.part`);
    const res = await fetch(MODEL.url, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(__`下载失败（HTTP ${res.status}），请检查网络后重试`);
    download.total = Number(res.headers.get('content-length')) || MODEL.size;
    const hash = crypto.createHash('sha256');
    const out = fss.createWriteStream(part);
    try {
      for await (const chunk of res.body) {
        hash.update(chunk);
        download.received += chunk.length;
        if (!out.write(chunk)) await once(out, 'drain');
      }
    } finally {
      await new Promise((resolve) => out.end(resolve));
    }
    if (hash.digest('hex') !== MODEL.sha256) { await fs.rm(part, { force: true }); throw new Error(__('下载的文件不完整（校验不通过），请重试')); }
    download.stage = 'extract';
    const tmp = path.join(voicesDir, `.extract-${Date.now()}`);
    await fs.mkdir(tmp, { recursive: true });
    try {
      await extract(part, tmp);
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rename(path.join(tmp, MODEL.id), dir);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(part, { force: true });
    }
  }

  function install() {
    const err = engineError();
    if (err) throw Object.assign(new Error(err), { status: 400 });
    if (installed() || (download && !download.error)) return status();
    download = { received: 0, total: MODEL.size, stage: 'download', error: null };
    runDownload().then(() => { download = null; }, (e) => { download.error = e.message; });
    return status();
  }

  async function remove() {
    if (download && !download.error) throw Object.assign(new Error(__('正在下载，等下载完再删除')), { status: 409 });
    stopWorker();
    cache.clear();
    download = null;
    await fs.rm(dir, { recursive: true, force: true });
    return status();
  }

  // ---------- 合成 ----------

  function stopWorker() {
    clearTimeout(idleTimer);
    if (worker) { worker.kill(); worker = null; }
  }

  function startWorker() {
    stderrTail = '';
    const w = fork(path.join(ROOT, 'tts-worker.cjs'), [dir], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    // 引擎会把一些提示打到 stderr；只留最后一点，出错时拿来说明原因
    w.stderr.on('data', (d) => { stderrTail = (stderrTail + d).slice(-2000); });
    w.on('message', ({ id, wav, error }) => {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (error) p.reject(new Error(__`合成失败：${error}`));
      else p.resolve(Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength));
    });
    w.on('exit', (code) => {
      if (worker === w) worker = null;
      const why = code ? __`朗读引擎意外退出（${code}）${stderrTail ? `：${stderrTail.trim().split('\n').pop()}` : ''}` : __('朗读引擎已退出');
      for (const p of pending.values()) p.reject(new Error(why));
      pending.clear();
    });
    return w;
  }

  function synth(text, sid, speed, engine) {
    if (!worker) worker = startWorker();
    clearTimeout(idleTimer);
    const id = ++seq;
    const w = worker;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      w.send({ id, text, sid, speed, engine });
    }).finally(() => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stopWorker, IDLE_MS);
    });
  }

  async function pump() {
    if (busy) return;
    busy = true;
    try {
      while (jobs.length) {
        jobs.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
        const job = jobs.shift();
        if (job.cancelled()) { job.reject(Object.assign(new Error(__('已取消')), { cancelled: true })); continue; }
        try {
          const wav = await synth(job.text, job.sid, job.speed, job.engine);
          cache.set(job.key, wav);
          while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
          job.resolve(wav);
        } catch (e) { job.reject(e); }
      }
    } finally { busy = false; }
  }

  // cancelled()：请求方已经断开（比如跳到了别的句子）时，排队中的任务直接丢掉
  function speak({ text, voice, speed = 1, prefetch = false }, cancelled = () => false) {
    if (!installed()) throw Object.assign(new Error(__('还没有下载开源声音：设置 → 朗读 → 下载')), { status: 400 });
    const v = BY_ID.get(voice) || LOCAL_VOICES[0];
    const raw = String(text || '').replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX);
    if (!raw) throw Object.assign(new Error(__('没有要朗读的文字')), { status: 400 });
    // 英文声音：数字先写成英文单词（中文声音保留数字，交给模型的中文规则按中文读）
    const t = v.lang.startsWith('en') ? speakableEnglish(raw) : raw;
    const sp = Math.min(2, Math.max(0.5, Number(speed) || 1));
    const key = `${v.sid}|${sp.toFixed(2)}|${t}`;
    if (cache.has(key)) {
      const wav = cache.get(key);
      cache.delete(key); cache.set(key, wav);
      return Promise.resolve(wav);
    }
    // 同一段已经在排队或正在合成（比如预取后马上要读）：提高优先级、共用结果
    const same = active.get(key);
    if (same) {
      if (!prefetch) same.priority = 1;
      const prev = same.cancelled;
      same.cancelled = () => prev() && cancelled();
      return same.promise;
    }
    const job = { key, text: t, sid: v.sid, engine: v.engine || 'multi', speed: sp, priority: prefetch ? 0 : 1, seq: ++seq, cancelled };
    job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    const forget = () => { if (active.get(key) === job) active.delete(key); };
    job.promise.then(forget, forget);
    active.set(key, job);
    jobs.push(job);
    pump();
    return job.promise;
  }

  return { status, install, remove, speak, stop: stopWorker };
}
