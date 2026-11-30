// PDF 渲染：连续滚动、懒加载画布、文字层、链接层与坐标换算。
import * as pdfjsLib from '/vendor/pdfjs/build/pdf.min.mjs';
import { h, debounce, clamp, toast } from './util.js';
import { S } from './settings.js';
import { bus } from './bus.js';
import { extractLines, pseudoLines } from './lines.js';

import { t as __ } from '/js/i18n.js';
pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/build/pdf.worker.min.mjs';

const MAX_CANVAS_PIXELS = 4096 * 4096;
const KEEP_RENDERED = 10;

export class Viewer {
  constructor(scroller, container) {
    this.scroller = scroller;
    this.container = container;
    this.pdf = null;
    this.pages = [];
    this.scale = 1;
    this.renderOrder = [];
    this.io = new IntersectionObserver((entries) => this.#onIntersect(entries), { root: scroller, rootMargin: '150% 0px' });
    this.#rerender = debounce(() => this.#renderVisible(), 160);
    new ResizeObserver(debounce(() => this.pdf && this.relayout(), 120)).observe(scroller);
    bus.on('settings', (k) => {
      if (['zoom', 'fitMode', 'maxPageWidth'].includes(k)) this.relayout();
      if (k === 'pageGap') this.container.style.setProperty('--page-gap', `${S.pageGap}px`);
      if (['columnDetect', 'segmentGap'].includes(k)) this.invalidateLines();
    });
    this.container.style.setProperty('--page-gap', `${S.pageGap}px`);
  }

  #rerender;

  async open(data) {
    this.close();
    const task = pdfjsLib.getDocument({
      data,
      cMapUrl: '/vendor/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
      isEvalSupported: false,
    });
    this.loadingTask = task;
    const pdf = await task.promise;
    this.pdf = pdf;
    const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)));
    let labels = null;
    try { labels = await pdf.getPageLabels(); } catch {}
    const frag = document.createDocumentFragment();
    this.pages = pages.map((page, index) => {
      const vp1 = page.getViewport({ scale: 1 });
      const div = h('div.page.loading', { 'data-index': index });
      const annotLayer = h('div.annotLayer');
      const textDiv = h('div.textLayer');
      const linkLayer = h('div.linkLayer');
      const noteLayer = h('div.noteLayer');
      div.append(h('div.tint'), annotLayer, textDiv, linkLayer, noteLayer, h('span.page-num', {}, labels?.[index] || index + 1));
      frag.append(div);
      const p = { index, page, vp1, div, annotLayer, textDiv, linkLayer, noteLayer, label: labels?.[index] || String(index + 1) };
      this.io.observe(div);
      return p;
    });
    this.container.append(frag);
    this.relayout({ keepAnchor: false, force: true });
    this.scroller.scrollTop = 0;
    return pdf;
  }

  close() {
    for (const p of this.pages) { p.task?.cancel(); this.io.unobserve(p.div); }
    this.pages = [];
    this.renderOrder = [];
    this.container.replaceChildren();
    this.loadingTask?.destroy();
    this.loadingTask = null;
    this.pdf = null;
  }

  // ---------- 布局 ----------

  fitScale() {
    const maxW = Math.max(...this.pages.map((p) => p.vp1.width));
    const maxH = Math.max(...this.pages.map((p) => p.vp1.height));
    const availW = Math.max(200, this.scroller.clientWidth - 56);
    let s = Math.min(availW, S.maxPageWidth) / maxW;
    if (S.fitMode === 'page') s = Math.min(s, (this.scroller.clientHeight - 60) / maxH);
    return s * S.zoom;
  }

  relayout({ keepAnchor = true, force = false } = {}) {
    if (!this.pages.length) return;
    const scale = this.fitScale();
    // 缩放没变（比如宽屏上开关侧栏，页面已经到最大页宽）：什么都不用重排，避免卡顿
    if (!force && Math.abs(scale - this.scale) < 1e-4 && this.pages[0].div.style.width) { bus.emit('relayout', this.scale); return; } // 页面只是左右挪了：让聚焦框跟上
    const anchor = keepAnchor ? this.captureAnchor() : null;
    this.scale = scale;
    const cur = this.currentPageIndex();
    for (const p of this.pages) {
      p.div.style.width = `${Math.floor(p.vp1.width * this.scale)}px`;
      p.div.style.height = `${Math.floor(p.vp1.height * this.scale)}px`;
      p.div.style.setProperty('--scale-factor', this.scale);
      p.div.style.setProperty('--total-scale-factor', this.scale);
      // 文字层只立刻更新看得见的和相邻的页；其余的等滚到时再更新（读过的页多了，一次全更新会卡）
      if (p.textLayer) {
        if (p.visible || Math.abs(p.index - cur) <= 1) this.#freshText(p, true);
        else p.textStale = true;
      }
    }
    if (anchor) this.restoreAnchor(anchor);
    this.#rerender();
    bus.emit('relayout', this.scale);
  }

  #freshText(p, now = false) {
    if (!p.textLayer || (!now && !p.textStale)) return;
    p.textLayer.update({ viewport: p.page.getViewport({ scale: this.scale }) });
    p.textStale = false;
  }

  // 以视口中某个参考点所在的页面相对位置为锚，缩放后滚回同一处
  captureAnchor(clientY = null) {
    const rect = this.scroller.getBoundingClientRect();
    const y = clientY ?? rect.top + rect.height * 0.3;
    const p = this.pageAtClientY(y);
    if (!p) return null;
    const r = p.div.getBoundingClientRect();
    return { index: p.index, frac: (y - r.top) / r.height, clientY: y, fracX: this.scroller.scrollLeft };
  }

  restoreAnchor(a) {
    const p = this.pages[a.index];
    const rect = this.scroller.getBoundingClientRect();
    this.scroller.scrollTop = this.pageTop(p) + a.frac * p.div.offsetHeight - (a.clientY - rect.top);
  }

  zoomBy(factor, clientY) {
    const anchor = this.captureAnchor(clientY);
    S.zoom = clamp(Math.round(S.zoom * factor * 100) / 100, 0.5, 4);
    if (anchor) this.restoreAnchor(anchor);
  }

  // ---------- 渲染 ----------

  #onIntersect(entries) {
    for (const e of entries) {
      const p = this.pages[Number(e.target.dataset.index)];
      if (!p) continue;
      p.visible = e.isIntersecting;
      if (p.visible) { this.#freshText(p); this.renderPage(p); }
    }
  }

  #renderVisible() {
    for (const p of this.pages) if (p.visible) this.renderPage(p);
  }

  async renderPage(p) {
    this.#freshText(p);
    if (p.rendering || p.renderedScale === this.scale) return;
    p.rendering = true;
    const scale = this.scale;
    try {
      const vp = p.page.getViewport({ scale });
      let out = Math.min(window.devicePixelRatio || 1, 3);
      if (vp.width * vp.height * out * out > MAX_CANVAS_PIXELS) out = Math.sqrt(MAX_CANVAS_PIXELS / (vp.width * vp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width * out);
      canvas.height = Math.floor(vp.height * out);
      const ctx = canvas.getContext('2d', { alpha: false });
      p.task = p.page.render({
        canvasContext: ctx,
        viewport: vp,
        transform: out !== 1 ? [out, 0, 0, out, 0, 0] : null,
        annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS,
      });
      await p.task.promise;
      if (p.canvas) p.canvas.replaceWith(canvas);
      else p.div.prepend(canvas);
      p.canvas = canvas;
      p.renderedScale = scale;
      p.div.classList.remove('loading');
      this.#trackRendered(p);
      if (!p.textLayer) await this.#renderTextLayer(p);
      this.getLines(p.index); // 选区上下文、高亮对齐都要用到行信息，提前算好
      if (!p.linksDone) await this.#renderLinks(p);
      bus.emit('page-rendered', p);
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException') console.error('render page', p.index, e);
    } finally {
      p.rendering = false;
    }
    if (p.visible && p.renderedScale !== this.scale) this.renderPage(p);
  }

  #trackRendered(p) {
    this.renderOrder = this.renderOrder.filter((x) => x !== p);
    this.renderOrder.push(p);
    while (this.renderOrder.length > KEEP_RENDERED) {
      const old = this.renderOrder.find((x) => !x.visible);
      if (!old) break;
      this.renderOrder = this.renderOrder.filter((x) => x !== old);
      old.canvas?.remove();
      old.canvas = null;
      old.renderedScale = null;
      old.div.classList.add('loading');
    }
  }

  async #renderTextLayer(p) {
    const tc = await this.getTextContent(p);
    const tl = new pdfjsLib.TextLayer({ textContentSource: tc, container: p.textDiv, viewport: p.page.getViewport({ scale: this.scale }) });
    p.textLayer = tl;
    await tl.render();
    p.textDiv.append(h('div.endOfContent'));
  }

  async #renderLinks(p) {
    p.linksDone = true;
    let annots = [];
    try { annots = await p.page.getAnnotations({ intent: 'display' }); } catch { return; }
    const { width: W, height: H } = p.vp1;
    for (const a of annots) {
      if (a.subtype !== 'Link' || (!a.url && !a.dest && !a.action)) continue;
      const [x1, y1, x2, y2] = pdfjsLib.Util.normalizeRect(p.vp1.convertToViewportRectangle(a.rect));
      const link = h('a', {
        style: { left: `${(x1 / W) * 100}%`, top: `${(y1 / H) * 100}%`, width: `${((x2 - x1) / W) * 100}%`, height: `${((y2 - y1) / H) * 100}%` },
        title: a.url || __('跳转'),
      });
      if (a.url) { link.href = a.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; }
      else if (a.dest) {
        link.href = '#';
        link.addEventListener('click', (e) => { e.preventDefault(); this.goToDest(a.dest, { remember: true }); });
      }
      p.linkLayer.append(link);
    }
  }

  // ---------- 文字与行 ----------

  getTextContent(p) {
    p.textContent ??= p.page.getTextContent({ includeMarkedContent: true, disableNormalization: true });
    return p.textContent;
  }

  // 用识别出的文字（OCR）替换这一页的文字内容，重建文字层和行
  async setTextContent(index, tc) {
    const p = this.pages[index];
    if (!p) return;
    p.textContent = Promise.resolve(tc);
    p.ocr = true;
    p.linesPromise = null;
    p.lines = null;
    p.sentences = null;
    try { p.textLayer?.cancel(); } catch {}
    p.textLayer = null;
    p.textDiv.replaceChildren();
    if (p.canvas) await this.#renderTextLayer(p);
    await this.getLines(index);
    bus.emit('lines-invalidated');
  }

  getLines(index) {
    const p = this.pages[index];
    if (!p) return Promise.resolve([]);
    p.linesPromise ??= this.getTextContent(p).then((tc) => {
      let lines = extractLines(tc, p.vp1, { columnDetect: S.columnDetect, segmentGap: S.segmentGap });
      if (!lines.length) lines = pseudoLines(p.vp1);
      p.lines = lines;
      return lines;
    });
    return p.linesPromise;
  }

  invalidateLines() {
    for (const p of this.pages) { p.linesPromise = null; p.lines = null; p.sentences = null; }
    bus.emit('lines-invalidated');
  }

  async pageText(index) {
    const lines = await this.getLines(index);
    return lines.filter((l) => !l.pseudo).map((l) => l.text);
  }

  // ---------- 坐标 ----------

  pageTop(p) {
    return p.div.offsetTop;
  }

  pageAtClientY(y) {
    for (const p of this.pages) {
      const r = p.div.getBoundingClientRect();
      if (y >= r.top - 10 && y <= r.bottom + 10) return p;
    }
    return null;
  }

  // 按几何位置查找（选区有一部分滚出屏幕时也能找到）
  pageAtClient(x, y) {
    for (const p of this.pages) {
      const r = p.div.getBoundingClientRect();
      if (y >= r.top && y <= r.bottom && x >= r.left - 24 && x <= r.right + 24) return p;
    }
    return null;
  }

  clientToBase(p, x, y) {
    const r = p.div.getBoundingClientRect();
    return { x: (x - r.left) / this.scale, y: (y - r.top) / this.scale };
  }

  baseToPdfRect(p, [l, t, r, b]) {
    const [x1, y1] = p.vp1.convertToPdfPoint(l, b);
    const [x2, y2] = p.vp1.convertToPdfPoint(r, t);
    return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  }

  pdfRectToBase(p, rect) {
    return pdfjsLib.Util.normalizeRect(p.vp1.convertToViewportRectangle(rect));
  }

  currentPageIndex() {
    if (!this.pages.length) return 0;
    const rect = this.scroller.getBoundingClientRect();
    const p = this.pageAtClientY(rect.top + rect.height * 0.35);
    if (p) return p.index;
    const y = this.scroller.scrollTop;
    let best = 0;
    for (const q of this.pages) if (this.pageTop(q) <= y + 1) best = q.index;
    return best;
  }

  scrollToPage(index, { offset = 0, smooth = false } = {}) {
    const p = this.pages[clamp(index, 0, this.pages.length - 1)];
    if (!p) return;
    this.scroller.scrollTo({ top: this.pageTop(p) + offset - 16, behavior: smooth ? 'smooth' : 'auto' });
  }

  scrollToBase(index, y, { smooth = true } = {}) {
    const p = this.pages[index];
    if (!p) return;
    this.scroller.scrollTo({ top: this.pageTop(p) + y * this.scale - this.scroller.clientHeight * 0.3, behavior: smooth ? 'smooth' : 'auto' });
  }

  async goToDest(dest, { remember = false } = {}) {
    try {
      const explicit = typeof dest === 'string' ? await this.pdf.getDestination(dest) : dest;
      if (!explicit) return;
      const pageIndex = typeof explicit[0] === 'object' ? await this.pdf.getPageIndex(explicit[0]) : explicit[0];
      const p = this.pages[pageIndex];
      if (!p) return;
      const back = this.scroller.scrollTop;
      let y = 0;
      if (explicit[1]?.name === 'XYZ' && explicit[3] != null) y = p.vp1.convertToViewportPoint(explicit[2] || 0, explicit[3])[1];
      else if (explicit[1]?.name === 'FitH' || explicit[1]?.name === 'FitBH') y = p.vp1.convertToViewportPoint(0, explicit[2] ?? p.vp1.viewBox[3])[1];
      this.scroller.scrollTo({ top: this.pageTop(p) + Math.max(0, y) * this.scale - 40 });
      bus.emit('navigated', { page: pageIndex, y });
      if (remember) toast(__('已跳转'), { action: { label: __('返回'), run: () => this.scroller.scrollTo({ top: back }) } });
    } catch (e) {
      console.warn('goToDest', e);
    }
  }
}
