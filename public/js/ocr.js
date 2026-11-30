// 扫描版 PDF 的文字识别（OCR）
// 1. 打开文档时找出没有文字层的页（扫描件、拍照转的 PDF），提示识别；
// 2. 逐页渲染成图片交给本机服务（macOS Vision，离线）识别，结果换算成 PDF.js 的文字内容格式，
//    当作这一页的文字层：聚焦、逐句朗读、选词翻译、高亮、问 AI 都和普通 PDF 一样能用；
// 3. 识别结果按 PDF 指纹缓存，下次打开不用重新识别；
// 4. “写入 PDF”：把文字以隐形文字层写进文件，在预览、Zotero 里也能搜索、复制。
import { $, api, toast, kb } from './util.js';
import { bus } from './bus.js';
import { app } from './app.js';

import { t as __ } from '/js/i18n.js';
const STYLE = { ocr: { fontFamily: 'sans-serif', ascent: 0.8, descent: -0.2, vertical: false } };
const TARGET_PX = 2400; // 识别用图片的长边像素；Tesseract 要 300 dpi 左右，由 /api/ocr/info 给出
const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/;

const quantile = (arr, q) => {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * q))] : 0;
};
const median = (arr) => quantile(arr, 0.5);
const cjkShare = (t) => ([...t].filter((c) => CJK.test(c)).length) / Math.max(1, [...t.replace(/\s/g, '')].length);

// 每个字的平均宽度：词框宽度之和 ÷ 字数（中文一行只有一个“词”，就是整行宽度 ÷ 字数）
function charWidth(l, W) {
  const words = l.words?.length ? l.words : [{ text: l.text, box: l.box }];
  let w = 0, n = 0;
  for (const x of words) { w += x.box[2] * W; n += [...x.text].length; }
  return n ? w / n : 0;
}

// Vision 的行框高度很不稳定（同一字号的行能差 50%，而且普遍偏高），直接拿来当字号会让分段、断句、高亮位置都出错。
// 实测（Times 10.5pt 的扫描页）：行框高度的 30% 分位数≈真实字号；中文一个字的宽度≈1 个字号。
// 和本页正文字宽差不多的行一律用正文字号，明显更宽（标题）或更窄（脚注）的才按比例放大缩小。
function sizeModel(lines, W, H, result_engine) {
  const heights = [], latin = [], cjk = [];
  for (const l of lines) {
    const chars = [...l.text].length;
    const isCjk = cjkShare(l.text) > 0.5;
    if (chars >= 8 && !isCjk) heights.push(l.box[3] * H);
    if (isCjk ? chars >= 4 : chars >= 12) (isCjk ? cjk : latin).push(charWidth(l, W));
  }
  // Tesseract 的行框比 Vision 紧（约为字号的 0.9 倍）
  const k = result_engine === 'tesseract' ? 1.12 : 1;
  const body = (quantile(heights, 0.3) || median(lines.map((l) => l.box[3] * H))) * k;
  return { body, latin: median(latin), cjk: median(cjk) };
}

function lineSize(l, m, W, H) {
  const chars = [...l.text].length;
  if (cjkShare(l.text) > 0.5) {
    if (chars < 4 || !m.cjk) return m.cjk || m.body;
    const r = charWidth(l, W) / m.cjk;
    return r > 0.85 && r < 1.2 ? m.cjk : m.cjk * Math.min(3, Math.max(0.4, r));
  }
  if (chars >= 12 && m.latin) {
    const r = charWidth(l, W) / m.latin;
    // 两端对齐的行词框会被拉宽，所以容差放宽到 0.8–1.38；标题一般在 1.4 倍以上
    return r > 0.8 && r < 1.38 ? m.body : m.body * Math.min(3, Math.max(0.4, r));
  }
  // 短行（段尾一两个词、编号）：高度和正文差不多就按正文
  const r = (l.box[3] * H) / m.body;
  return r > 0.6 && r < 1.9 ? m.body : l.box[3] * H * 0.85;
}

// Vision 的结果（相对图片的比例坐标）→ PDF.js 文字内容（PDF 用户空间坐标）
export function toTextContent(result, vp1) {
  const W = vp1.width, H = vp1.height;
  const lines = (result.lines || []).filter((l) => l.text?.trim() && l.box?.[3] > 0);
  const model = sizeModel(lines, W, H, result.engine);
  const items = [];
  for (const line of lines) {
    const size = lineSize(line, model, W, H);
    const cjk = cjkShare(line.text) > 0.5;
    // 行框的竖直中心很稳定，用它定基线（实测：西文基线在中心下方 0.23 个字号，中文 0.37 个）
    const center = (line.box[1] + line.box[3] / 2) * H;
    const base = center + size * (cjk ? 0.37 : 0.23);
    const words = line.words?.length ? line.words : [{ text: line.text, box: line.box }];
    // 一行里隔得很远的词分成几段（误连到一起的两栏、表格的几列），不让一段文字横跨栏间空白
    const segs = [];
    let cur = null;
    for (const w of [...words].sort((a, b) => a.box[0] - b.box[0])) {
      const x0 = w.box[0] * W, x1 = (w.box[0] + w.box[2]) * W;
      if (cur && x0 - cur.x1 > Math.max(size * 1.6, 10)) { segs.push(cur); cur = null; }
      if (!cur) cur = { words: [], x0, x1 };
      cur.words.push(w.text);
      cur.x1 = Math.max(cur.x1, x1);
    }
    if (cur) segs.push(cur);
    segs.forEach((s, i) => {
      const o = vp1.convertToPdfPoint(s.x0, base);
      const ux = vp1.convertToPdfPoint(s.x0 + 1, base);
      const uy = vp1.convertToPdfPoint(s.x0, base - 1);
      // 西文每段末尾带个空格：同一行里分开识别的几段拼起来时词不会粘在一起
      const str = cjk ? s.words.join('') : `${s.words.join(' ')} `;
      items.push({
        str,
        dir: 'ltr',
        width: s.x1 - s.x0,
        height: size,
        transform: [(ux[0] - o[0]) * size, (ux[1] - o[1]) * size, (uy[0] - o[0]) * size, (uy[1] - o[1]) * size, o[0], o[1]],
        fontName: 'ocr',
        hasEOL: i === segs.length - 1,
      });
    });
  }
  return { items, styles: STYLE, lang: null };
}

const hasText = (tc) => tc.items.some((it) => it.str && it.str.trim());

export class OCR {
  constructor(viewer) {
    this.viewer = viewer;
    this.results = new Map(); // 页码 → Vision 结果
    this.scanned = [];        // 没有文字层（且还没识别）的页
    this.running = null;      // { token, done, total }
    this.token = 0;
    this.btn = $('#btnOcr');
    this.status = $('#ocrStatus');
    this.btn.addEventListener('click', () => this.onButton());
    bus.on('document:open', () => this.#onOpen());
  }

  get key() {
    return this.viewer.pdf?.fingerprints?.[0] || null;
  }

  async #onOpen() {
    const token = ++this.token;
    this.results.clear();
    this.scanned = [];
    this.running = null;
    this.#render();
    const pages = this.viewer.pages;
    // 先用缓存把识别过的页补上文字
    const cache = this.key ? await api(`/api/ocr/cache?key=${encodeURIComponent(this.key)}`).catch(() => ({})) : {};
    if (token !== this.token) return;
    const cached = cache.pages || {};
    let restored = 0;
    for (let i = 0; i < pages.length; i++) {
      // 让出主线程：长文档逐页检查时界面不卡
      if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
      if (token !== this.token) return;
      const p = pages[i];
      let tc;
      try { tc = await this.viewer.getTextContent(p); } catch { continue; }
      if (hasText(tc)) continue;
      if (cached[i]) {
        this.results.set(i, cached[i]);
        await this.viewer.setTextContent(i, toTextContent(cached[i], p.vp1));
        restored++;
      } else {
        this.scanned.push(i);
        if (this.scanned.length === 1 && !restored) this.#suggest();
      }
    }
    if (token !== this.token) return;
    this.#render();
    if (restored) app.docs.primeLanguage(); // 识别出的文字也用来判断文档语言
    if (restored && this.scanned.length) this.#suggest();
  }

  #suggest() {
    if (this.suggested === this.token) return;
    this.suggested = this.token;
    toast(__('这份 PDF 是扫描版（图片），没有文字。识别成文字后就能聚焦、朗读、选词翻译和高亮。'), {
      timeout: 12000,
      action: { label: __('识别文字'), run: () => this.start() },
    });
  }

  #render() {
    const pending = this.scanned.length;
    const done = this.results.size;
    const show = pending || done;
    this.btn.classList.toggle('hidden', !show);
    if (this.running) {
      this.btn.title = __('正在识别文字，点击停止');
      this.btn.classList.add('on');
      this.status.classList.remove('hidden');
      this.status.textContent = __`识别文字 ${this.running.done}/${this.running.total}`;
    } else {
      this.btn.classList.remove('on');
      this.status.classList.add('hidden');
      this.btn.title = pending ? __`识别文字（OCR）：还有 ${pending} 页是图片` : __`已识别 ${done} 页：把文字写进 PDF 文件`;
    }
  }

  onButton() {
    if (this.running) return this.stop();
    if (this.scanned.length) return this.start();
    if (this.results.size) return this.writeToPdf();
  }

  stop() {
    if (!this.running) return;
    this.running.stopped = true;
    toast(__('已停止识别，已识别的页会保留'));
  }

  // 从当前页开始往后识别，再回头识别前面的页
  async start() {
    if (this.running || !this.scanned.length) return;
    const token = this.token;
    const cur = this.viewer.currentPageIndex();
    const order = [...this.scanned].sort((a, b) => ((a - cur + 1e6) % 1e6) - ((b - cur + 1e6) % 1e6));
    const run = { done: 0, total: order.length, stopped: false };
    this.running = run;
    this.#render();
    // 用哪种识别引擎（Mac：系统自带 Vision；Windows / Linux：开源 Tesseract，第一次要下载语言数据）
    this.info = await api('/api/ocr/info').catch(() => ({}));
    if (this.info.engine === 'tesseract' && !this.info.langsReady) toast(__`第一次识别要下载英、法、中文语言数据（约 ${this.info.downloadMB} MB），请保持联网`, { timeout: 6000 });
    let failed = null;
    for (const i of order) {
      if (run.stopped || token !== this.token) break;
      try {
        const result = await this.#recognize(i);
        if (token !== this.token) return;
        this.results.set(i, result);
        this.scanned = this.scanned.filter((x) => x !== i);
        await this.viewer.setTextContent(i, toTextContent(result, this.viewer.pages[i].vp1));
        run.done++;
        if (run.done % 5 === 0) this.#saveCache();
      } catch (e) {
        failed = e;
        break;
      }
      this.#render();
    }
    if (token !== this.token) return;
    this.running = null;
    this.#render();
    if (run.done) app.docs.primeLanguage();
    await this.#saveCache();
    if (failed) { toast(failed.message, { error: true, timeout: 8000 }); return; }
    if (run.stopped) return;
    const words = [...this.results.values()].reduce((n, r) => n + (r.lines?.length || 0), 0);
    if (!words) { toast(__('没有识别出文字（可能是纯图片或空白页）')); return; }
    bus.emit('ocr:done'); // 全文搜索的索引用新识别出的文字重建
    toast(__`已识别 ${run.done} 页的文字，现在可以聚焦、朗读、选词翻译了。`, {
      timeout: 12000,
      action: app.doc?.path ? { label: __('写入 PDF'), run: () => this.writeToPdf() } : undefined,
    });
  }

  async #recognize(i) {
    const p = this.viewer.pages[i];
    const scale = Math.min(5, (this.info?.targetPx || TARGET_PX) / Math.max(p.vp1.width, p.vp1.height));
    const vp = p.page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // 用打印模式渲染：不依赖动画帧，窗口在后台时识别也会继续（显示模式在后台会暂停）
    await p.page.render({ canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    canvas.width = canvas.height = 0;
    return api('/api/ocr', { method: 'POST', body: blob });
  }

  #saveCache() {
    if (!this.key || !this.results.size) return Promise.resolve();
    const pages = Object.fromEntries(this.results);
    return api(`/api/ocr/cache?key=${encodeURIComponent(this.key)}`, { method: 'PUT', json: { v: 1, pages } }).catch(() => {});
  }

  // 把识别出的文字以隐形文字层写进 PDF 文件（先备份）
  async writeToPdf() {
    const d = app.doc;
    if (!d) return;
    if (!d.path) { toast(kb(__('这个文档没有对应的文件：先按 ⇧⌘S 另存为，再写入文字'))); return; }
    if (!this.results.size) { toast(__('还没有识别出的文字')); return; }
    const name = d.path.split(/[\\/]/).pop();
    if (!confirm(__`把识别出的 ${this.results.size} 页文字写进「${name}」？\n\n页面外观不变，写入后在预览、Zotero 等软件里也能搜索、复制文字。原文件会先备份。`)) return;
    const pages = {};
    for (const i of this.results.keys()) {
      const tc = await this.viewer.getTextContent(this.viewer.pages[i]);
      pages[i] = tc.items.map(({ str, transform, width }) => ({ str, transform, width }));
    }
    const loading = toast(__('正在写入文字…'), { timeout: 120000 });
    try {
      const r = await api(`/api/ocr/embed?path=${encodeURIComponent(d.path)}&backup=1`, { method: 'POST', json: { pages } });
      // 之后保存标注要在新文件上进行
      const res = await api(`/api/file?path=${encodeURIComponent(d.path)}`, { raw: true });
      if (app.doc === d) d.originalBytes = new Uint8Array(await res.arrayBuffer());
      loading.remove();
      toast(r.written ? __`已把 ${r.written} 页的文字写进 ${name}` : __('这些页之前已经写入过文字'));
    } catch (e) {
      loading.remove();
      toast(e.message, { error: true, timeout: 8000 });
    }
  }
}

