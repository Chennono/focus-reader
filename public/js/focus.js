// 聚焦当前行 / 当前句：遮罩与线框绘制、导航、平滑滚动、自动播放。
// “单位”可以是一行，也可以是一句（一句可能跨好几行、从行中间开始），都用一组矩形表示。
import { $, clamp, countWords, toast } from './util.js';
import { S } from './settings.js';
import { bus } from './bus.js';
import { offsetAtX } from './lines.js';
import { buildSentences, TERMINAL } from './sentences.js';

import { t as __ } from '/js/i18n.js';
const SVG = 'http://www.w3.org/2000/svg';
const RECT_KEYS = ['x', 'y', 'w', 'h'];
const copy = (r) => ({ ...r });

export class Focus {
  constructor(viewer) {
    this.viewer = viewer;
    this.on = false;
    this.playing = false;
    this.cur = null; // { page, idx, unit }
    this.line = null; // 当前单位（行或句子），保留旧名字以兼容扩展
    this.target = null; // 内容坐标（相对 #pages）的矩形数组
    this.anim = null;
    this.animTarget = null;
    this.ctxTarget = null;
    this.ctxAnim = null;
    this.rubber = 0; // 橡皮筋位移（行高的比例）
    this.rubberTarget = 0;
    this.playToken = 0;
    this.mask = $('#focusMask');
    this.wrap = $('#viewerWrap');
    this.holeCtx = document.createElementNS(SVG, 'rect');
    this.holeCur = document.createElementNS(SVG, 'path');
    $('#fmHoles').append(this.holeCtx, this.holeCur);
    this.markEl = document.createElementNS(SVG, 'path');
    $('#fmMarks').append(this.markEl);

    viewer.scroller.addEventListener('scroll', () => this.draw(), { passive: true });
    bus.on('relayout', () => this.#retarget(true));
    bus.on('lines-invalidated', () => { if (this.cur) this.#relocate(); });
    bus.on('settings', (k) => {
      if (['dimOpacity', 'dimColor', 'softness', 'marker', 'outlineWidth', 'contextLines', 'contextBrightness', 'padX', 'padY', 'theme'].includes(k)) this.applyStyle();
      if (['skipMargins', 'skipSmall', 'focusUnit'].includes(k) && this.cur) this.#relocate();
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.pause(); });
    this.applyStyle();
  }

  applyStyle() {
    const color = S.dimColor === 'black' ? '#000' : S.dimColor === 'white' ? '#fff' : 'var(--bg)';
    this.wrap.style.setProperty('--dim-color', color);
    this.wrap.style.setProperty('--dim-opacity', S.dimOpacity);
    this.wrap.style.setProperty('--outline-w', `${S.outlineWidth}px`);
    $('#fmBlurStd').setAttribute('stdDeviation', S.softness / 2);
    const gray = Math.round(255 * (1 - S.contextBrightness));
    this.holeCtx.setAttribute('fill', `rgb(${gray},${gray},${gray})`);
    this.holeCtx.setAttribute('rx', 6);
    this.holeCur.setAttribute('fill', 'black');
    this.markEl.setAttribute('class', `fm-${S.marker}`);
    this.markEl.style.display = S.marker === 'none' ? 'none' : '';
    if (this.cur) this.#retarget(true);
  }

  // ---------- 开关 ----------

  async toggle(on = !this.on) {
    this.on = on;
    document.getElementById('app').classList.toggle('focus-on', on);
    bus.emit('focus', on);
    if (on) {
      if (!this.cur || !this.#visible()) await this.startAtVisible();
      else this.#retarget(true);
    } else {
      this.pause();
      this.mask.classList.remove('on');
    }
  }

  reset() {
    this.pause();
    this.cur = null;
    this.line = null;
    this.target = this.anim = this.animTarget = this.ctxTarget = this.ctxAnim = null;
    this.mask.classList.remove('on');
  }

  // ---------- 单位：行或句子 ----------

  get unit() {
    return S.focusUnit === 'sentence' ? 'sentence' : 'line';
  }

  isLineNavigable(l) {
    return !(S.skipMargins && l.margin) && !(S.skipSmall && l.small);
  }

  isNavigable(u) {
    return u.sentence ? !u.continued : this.isLineNavigable(u);
  }

  // 本页自己切出来的句子（缓存）；扫描页返回 null
  async #pageSentences(page) {
    const lines = await this.viewer.getLines(page);
    if (!lines.length || lines[0].pseudo) return null;
    const p = this.viewer.pages[page];
    const key = `${S.skipMargins}|${S.skipSmall}`;
    if (p.sentences?.key !== key || p.sentences.lines !== lines) {
      p.sentences = { key, lines, list: buildSentences(lines, (l) => this.isLineNavigable(l)) };
    }
    return p.sentences.list;
  }

  // 上一页的最后一句正文没有句末标点 → 和下一页第一句正文是同一句。
  // 只看正文字号的句子，页尾的脚注、作者信息不会被误接。返回 [上一页句号, 下一页句号]
  #joint(prev, next) {
    if (!prev?.length || !next?.length) return null;
    let ti = prev.length - 1;
    while (ti >= 0 && prev[ti].h < prev.bodyH * 0.9) ti--;
    const hi = next.findIndex((u) => u.h >= next.bodyH * 0.9);
    if (ti < 0 || hi < 0 || TERMINAL.test(prev[ti].text)) return null;
    return [ti, hi];
  }

  async units(page) {
    const lines = await this.viewer.getLines(page);
    if (this.unit === 'line' || !lines.length || lines[0].pseudo) return lines;
    const own = await this.#pageSentences(page);
    const list = [...own];
    // 本页开头那句是上一页句子的后半截：并入上一页的单位里，这里导航时跳过
    const prevJoint = page > 0 ? this.#joint(await this.#pageSentences(page - 1), own) : null;
    if (prevJoint) list[prevJoint[1]] = { ...list[prevJoint[1]], continued: true };
    // 本页最后一句没说完：把下一页的后半截接上，线框两页各框一段
    const next = page + 1 < this.viewer.pages.length ? await this.#pageSentences(page + 1) : null;
    const nextJoint = this.#joint(own, next);
    if (nextJoint) {
      const [ti, hi] = nextJoint;
      const a = list[ti], b = next[hi];
      list[ti] = { ...a, text: joinText(a.text, b.text), paraEnd: b.paraEnd, extra: [{ page: page + 1, rects: b.rects }] };
    }
    return list;
  }

  #lineIndexes(u) {
    return u.sentence ? u.lines : [this.viewer.pages[this.cur.page].lines?.indexOf(u) ?? -1];
  }

  // 从视口里第一个可见的单位开始
  async startAtVisible() {
    const v = this.viewer;
    if (!v.pages.length) return;
    const top = v.scroller.scrollTop + 40;
    for (let i = v.currentPageIndex(); i < v.pages.length; i++) {
      const units = await this.units(i);
      const p = v.pages[i];
      const idx = units.findIndex((u) => this.isNavigable(u) && v.pageTop(p) + u.top * v.scale >= top);
      if (idx >= 0) return this.setLine(i, idx, { scroll: this.#needScroll(i, units[idx]) });
    }
  }

  // ---------- 导航 ----------

  async setLine(page, idx, { scroll = true, animate = true, silent = false } = {}) {
    const units = await this.units(page);
    if (!units.length) return;
    idx = clamp(idx, 0, units.length - 1);
    const prevPage = this.cur?.page;
    this.cur = { page, idx, unit: this.unit };
    this.line = units[idx];
    if (this.line.pseudo && !this.warnedScan) {
      this.warnedScan = true;
      toast(__('这一页没有文字层（可能是扫描件），已改用固定行距的阅读尺'));
    }
    this.#retarget(!animate);
    if (scroll) this.scrollToCurrent();
    if (!silent) {
      if (S.tickSound) this.#tick();
      bus.emit('linechange', { page, idx, line: this.line, unit: this.unit, pageChanged: prevPage !== page });
    }
  }

  // 串行执行：按住方向键或快速滑动时，每一步都基于上一步的结果
  step(dir, opts) {
    this.queue = (this.queue || Promise.resolve()).then(() => this.#step(dir, opts)).catch((e) => { console.error(e); return false; });
    return this.queue;
  }

  async #step(dir, { fromUser = true } = {}) {
    if (!this.on) await this.toggle(true);
    if (!this.cur || this.cur.unit !== this.unit) { await this.startAtVisible(); return true; }
    if (fromUser && !this.#visible()) { await this.startAtVisible(); return true; }
    let { page, idx } = this.cur;
    const n = this.viewer.pages.length;
    for (let guard = 0; guard < 5000; guard++) {
      idx += dir;
      let units = await this.units(page);
      if (idx < 0 || idx >= units.length) {
        page += dir;
        if (page < 0 || page >= n) return false;
        units = await this.units(page);
        idx = dir > 0 ? -1 : units.length;
        continue;
      }
      if (this.isNavigable(units[idx])) {
        await this.setLine(page, idx);
        if (fromUser && this.playing) this.#restartPlay();
        return true;
      }
    }
    return false;
  }

  // 下一句 / 下一行是什么（不移动），朗读扩展用它提前合成
  async peek(dir = 1) {
    if (!this.cur) return null;
    let { page, idx } = this.cur;
    const n = this.viewer.pages.length;
    for (let guard = 0; guard < 2000; guard++) {
      idx += dir;
      let units = await this.units(page);
      if (idx < 0 || idx >= units.length) {
        page += dir;
        if (page < 0 || page >= n) return null;
        units = await this.units(page);
        idx = dir > 0 ? -1 : units.length;
        continue;
      }
      if (this.isNavigable(units[idx])) return units[idx];
    }
    return null;
  }

  async stepPage(dir) {
    if (!this.on) await this.toggle(true);
    const n = this.viewer.pages.length;
    let page = clamp((this.cur?.page ?? this.viewer.currentPageIndex()) + dir, 0, n - 1);
    for (; page >= 0 && page < n; page += dir) {
      const units = await this.units(page);
      const idx = units.findIndex((u) => this.isNavigable(u));
      if (idx >= 0) {
        await this.setLine(page, idx);
        if (this.playing) this.#restartPlay();
        return;
      }
    }
  }

  // 点击：定位到点击处所在的行（逐句模式下是点击的那个字所在的句子）
  async setLineAtClient(x, y) {
    const v = this.viewer;
    const p = v.pageAtClient(x, y);
    if (!p) return false;
    const pt = v.clientToBase(p, x, y);
    const lines = await v.getLines(p.index);
    let li = -1, bestD = Infinity;
    lines.forEach((l, i) => {
      const dx = pt.x < l.x0 ? l.x0 - pt.x : pt.x > l.x1 ? pt.x - l.x1 : 0;
      const dy = pt.y < l.top ? l.top - pt.y : pt.y > l.bottom ? pt.y - l.bottom : 0;
      const d = dy * 3 + dx;
      if (d < bestD) { bestD = d; li = i; }
    });
    if (li < 0 || bestD > 60) return false;
    const units = await this.units(p.index);
    let idx = li;
    if (units !== lines) {
      const off = offsetAtX(lines[li], pt.x);
      idx = units.findIndex((u) => u.segs.some((g) => g.li === li && off >= g.s && off <= g.e));
      if (idx < 0) idx = units.findIndex((u) => u.lines.includes(li));
      if (idx < 0) return false;
      // 点到跨页句子的后半截：选中上一页那个完整的句子
      if (units[idx].continued && p.index > 0) {
        const prev = await this.units(p.index - 1);
        const k = prev.findIndex((u) => u.extra);
        if (k >= 0) {
          await this.setLine(p.index - 1, k, { scroll: false });
          if (this.playing) this.#restartPlay();
          return true;
        }
      }
    }
    await this.setLine(p.index, idx, { scroll: S.scrollMode === 'fixed' ? false : this.#needScroll(p.index, units[idx]) });
    if (this.playing) this.#restartPlay();
    return true;
  }

  // ---------- 位置 ----------

  #toContent(pageIndex, [x0, top, x1, bottom], padX = S.padX) {
    const v = this.viewer;
    const p = v.pages[pageIndex];
    const s = v.scale;
    const padY = (bottom - top) * S.padY * s;
    return {
      x: p.div.offsetLeft + x0 * s - padX,
      y: v.pageTop(p) + top * s - padY,
      w: (x1 - x0) * s + padX * 2,
      h: (bottom - top) * s + padY * 2,
    };
  }

  #unitRects(pageIndex, u) {
    // 句子在行中间开始或结束时，横向少留一点白，免得框进相邻句子的字
    const pad = u.sentence ? Math.min(S.padX, 4) : S.padX;
    const rects = (u.rects || [[u.x0, u.top, u.x1, u.bottom]]).map((r) => this.#toContent(pageIndex, r, pad));
    for (const e of u.extra || []) rects.push(...e.rects.map((r) => this.#toContent(e.page, r, pad)));
    return rects;
  }

  #contextRect() {
    const n = S.contextLines;
    const lines = this.viewer.pages[this.cur.page]?.lines;
    if (!n || !lines) return null;
    const own = this.#lineIndexes(this.line).filter((i) => i >= 0);
    if (!own.length) return null;
    const col = lines[own[0]].col;
    const picked = [];
    for (let i = Math.min(...own) - n; i <= Math.max(...own) + n; i++) {
      const l = lines[i];
      if (l && l.col === col) picked.push(this.#toContent(this.cur.page, [l.x0, l.top, l.x1, l.bottom]));
    }
    if (picked.length < 2) return null;
    return bbox(picked);
  }

  #retarget(snap) {
    if (!this.cur || !this.viewer.pages[this.cur.page]) return;
    const next = this.#unitRects(this.cur.page, this.line);
    this.target = next;
    this.ctxTarget = this.#contextRect();
    if (snap || !this.anim || S.moveDuration === 0) {
      this.anim = next.map(copy);
      this.animTarget = null;
      this.ctxAnim = this.ctxTarget && copy(this.ctxTarget);
      this.draw();
      return;
    }
    // 矩形数量不同时补上零高度的矩形，让形状从上一句平滑地“流”到下一句
    const a = this.anim.map(copy), t = next.map(copy);
    const grow = (list, len) => { while (list.length < len) { const l = list[list.length - 1]; list.push({ x: l.x, y: l.y + l.h, w: l.w, h: 0 }); } };
    grow(a, t.length);
    grow(t, a.length);
    this.anim = a;
    this.animTarget = t;
    this.#kick();
  }

  // 设置或行识别结果变了：回到原来位置附近的单位
  async #relocate() {
    const { page } = this.cur;
    const y = this.line?.top ?? 0;
    const units = await this.units(page);
    const idx = units.findIndex((u) => this.isNavigable(u) && u.bottom >= y + 1);
    await this.setLine(page, idx < 0 ? 0 : idx, { scroll: false, animate: false, silent: true });
  }

  // ---------- 动画与绘制 ----------

  #kick() {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.#frame(t));
  }

  #frame(t) {
    const dt = Math.min(64, t - this.last);
    this.last = t;
    const tau = Math.max(16, S.moveDuration / 4);
    const k = 1 - Math.exp(-dt / tau);
    let moving = false;
    const approach = (from, to) => {
      for (const key of RECT_KEYS) {
        const d = to[key] - from[key];
        if (Math.abs(d) > 0.25) { from[key] += d * k; moving = true; } else from[key] = to[key];
      }
    };
    const goal = this.animTarget || this.target;
    if (this.anim && goal) this.anim.forEach((r, i) => goal[i] && approach(r, goal[i]));
    if (this.ctxTarget) {
      if (!this.ctxAnim) this.ctxAnim = copy(this.ctxTarget);
      approach(this.ctxAnim, this.ctxTarget);
    }
    const dr = this.rubberTarget - this.rubber;
    if (Math.abs(dr) > 0.002) { this.rubber += dr * (1 - Math.exp(-dt / 60)); moving = true; } else this.rubber = this.rubberTarget;
    if (!moving && this.animTarget) { this.anim = this.target.map(copy); this.animTarget = null; }
    this.draw();
    this.raf = moving ? requestAnimationFrame((tt) => this.#frame(tt)) : null;
  }

  draw() {
    if (!this.on || !this.anim?.length) { this.mask.classList.remove('on'); return; }
    const sc = this.viewer.scroller;
    const lineH = this.anim[0].h || 12;
    const dx = -sc.scrollLeft, dy = -sc.scrollTop + this.rubber * lineH * 0.45;
    const rects = this.anim.filter((r) => r.h > 0.5).map((r) => ({ x: r.x + dx, y: r.y + dy, w: r.w, h: r.h }));
    if (!rects.length) return;
    const box = bbox(rects);
    const visible = box.y + box.h > -20 && box.y < sc.clientHeight + 20;
    this.mask.classList.toggle('on', visible);
    if (!visible) return;
    this.holeCur.setAttribute('d', shapePath(rects, 5));
    if (this.ctxAnim && this.ctxTarget) {
      this.holeCtx.style.display = '';
      setRect(this.holeCtx, this.ctxAnim.x + dx, this.ctxAnim.y + dy, this.ctxAnim.w, this.ctxAnim.h);
    } else this.holeCtx.style.display = 'none';
    if (S.marker === 'outline' || S.marker === 'tint') this.markEl.setAttribute('d', shapePath(rects, 6));
    else if (S.marker === 'underline') {
      const inset = this.line?.sentence ? 2 : S.padX;
      this.markEl.setAttribute('d', rects.map((r) => `M${r.x + inset} ${r.y + r.h - 2}h${Math.max(0, r.w - inset * 2)}`).join(''));
    } else if (S.marker === 'bar') {
      this.markEl.setAttribute('d', `M${Math.min(...rects.map((r) => r.x)) - 6} ${box.y + 3}V${box.y + box.h - 3}`);
    }
  }

  #visible() {
    if (!this.target?.length) return false;
    const sc = this.viewer.scroller;
    const box = bbox(this.target);
    const y = box.y - sc.scrollTop;
    return y + box.h > 0 && y < sc.clientHeight;
  }

  #needScroll(page, u) {
    const v = this.viewer;
    const y = v.pageTop(v.pages[page]) + u.top * v.scale - v.scroller.scrollTop;
    return y < v.scroller.clientHeight * 0.12 || y > v.scroller.clientHeight * 0.82;
  }

  scrollToCurrent() {
    if (!this.target?.length) return;
    const sc = this.viewer.scroller;
    const H = sc.clientHeight;
    const box = bbox(this.target);
    // 很长的句子以第一行为准，保证开头在视野里
    const cy = box.h > H * 0.5 ? this.target[0].y + this.target[0].h / 2 : box.y + box.h / 2;
    const vy = cy - sc.scrollTop;
    let top = null;
    if (S.scrollMode === 'fixed') top = cy - H * S.anchor;
    else if (vy < H * 0.18 || vy > H * 0.78 || box.y + box.h - sc.scrollTop > H) top = cy - H * S.anchor;
    let left = null;
    if (sc.scrollWidth > sc.clientWidth + 2) {
      const vx = box.x - sc.scrollLeft;
      if (vx < 0 || vx + Math.min(box.w, sc.clientWidth * 0.8) > sc.clientWidth) left = box.x - 24;
    }
    if (top != null || left != null) this.#smoothScroll(top ?? sc.scrollTop, left ?? sc.scrollLeft);
  }

  #smoothScroll(top, left) {
    const sc = this.viewer.scroller;
    cancelAnimationFrame(this.scrollRaf);
    const y0 = sc.scrollTop, x0 = sc.scrollLeft;
    const dy = top - y0, dx = left - x0;
    const dur = Math.max(0, S.moveDuration * 1.3);
    if (dur === 0 || (Math.abs(dy) < 1 && Math.abs(dx) < 1)) { sc.scrollTop = top; sc.scrollLeft = left; return; }
    const t0 = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      sc.scrollTop = y0 + dy * ease(p);
      sc.scrollLeft = x0 + dx * ease(p);
      if (p < 1) this.scrollRaf = requestAnimationFrame(step);
    };
    this.scrollRaf = requestAnimationFrame(step);
  }

  // 手势跟手：fraction ∈ [-1, 1]
  nudge(fraction) {
    if (!S.rubberBand) return;
    this.rubberTarget = clamp(fraction, -1, 1);
    this.#kick();
  }

  releaseNudge() {
    this.rubberTarget = 0;
    this.#kick();
  }

  // ---------- 自动播放 ----------

  dwell(u) {
    let ms = Math.max(S.minDwell, (countWords(u.text || '') / S.wpm) * 60000);
    if (u.pseudo) ms = Math.max(S.minDwell, 2400 * (180 / S.wpm));
    if (u.paraEnd) ms += S.paraPause;
    return ms;
  }

  async play() {
    if (!this.viewer.pages.length) return;
    if (!this.on) await this.toggle(true);
    if (this.playing) return;
    this.playing = true;
    bus.emit('autoplay', true);
    this.#loop(++this.playToken);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.playToken++;
    clearTimeout(this.timer);
    this.wake?.();
    bus.emit('autoplay', false);
  }

  togglePlay() {
    if (this.playing) this.pause();
    else this.play();
  }

  #restartPlay() {
    this.playToken++;
    clearTimeout(this.timer);
    this.wake?.();
    this.#loop(this.playToken);
  }

  #wait(ms) {
    return new Promise((resolve) => {
      this.wake = resolve;
      this.timer = setTimeout(resolve, ms);
    });
  }

  async #loop(token) {
    if (!this.cur) await this.startAtVisible();
    while (this.playing && token === this.playToken) {
      const line = this.line;
      if (!line) break;
      // 扩展（如朗读）可以返回 Promise，接管这一句 / 这一行的停留时间
      const holds = bus.emit('autoplay:line', { line, page: this.cur.page, idx: this.cur.idx, unit: this.unit }).filter((x) => x && typeof x.then === 'function');
      if (holds.length) await Promise.race([Promise.all(holds), new Promise((r) => { this.wake = r; })]);
      else await this.#wait(this.dwell(line));
      if (!this.playing || token !== this.playToken) return;
      const page = this.cur.page;
      const moved = await this.step(1, { fromUser: false });
      if (!moved) { this.pause(); toast(__('已读到文末')); return; }
      if (this.cur.page !== page && S.pausePageTurn) await this.#wait(S.pausePageTurn);
    }
  }

  // ---------- 提示音 ----------

  #tick() {
    try {
      this.audio ??= new AudioContext();
      const ctx = this.audio;
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(1500, ctx.currentTime);
      o.frequency.exponentialRampToValueAtTime(900, ctx.currentTime + 0.03);
      g.gain.setValueAtTime(S.tickVolume, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.05);
      o.connect(g).connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.06);
    } catch {}
  }

  currentText() {
    return this.line?.text || '';
  }
}

function joinText(a, b) {
  if (/[A-Za-z]-$/.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
  if (/[㐀-鿿]$/.test(a) && /^[㐀-鿿]/.test(b)) return a + b;
  return `${a} ${b}`;
}

function setRect(el, x, y, w, h) {
  el.setAttribute('x', x);
  el.setAttribute('y', y);
  el.setAttribute('width', Math.max(0, w));
  el.setAttribute('height', Math.max(0, h));
}

function bbox(rects) {
  const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

// 把上下相邻的几段矩形合成一个轮廓（像系统选中文字时的形状），转角做成圆角
function shapePath(rects, radius) {
  const groups = [];
  for (const r of rects) {
    const g = groups[groups.length - 1];
    const prev = g?.[g.length - 1];
    const touching = prev && r.y > prev.y && r.y - (prev.y + prev.h) < prev.h * 0.8 && r.x < prev.x + prev.w && r.x + r.w > prev.x;
    if (touching) g.push({ ...r });
    else groups.push([{ ...r }]);
  }
  let d = '';
  for (const g of groups) {
    // 相邻两段在中间对齐，消除行间缝隙
    for (let i = 0; i < g.length - 1; i++) {
      const a = g[i], b = g[i + 1];
      const mid = (a.y + a.h + b.y) / 2;
      a.h = mid - a.y;
      b.h += b.y - mid;
      b.y = mid;
    }
    const pts = [];
    for (const r of g) pts.push([r.x + r.w, r.y], [r.x + r.w, r.y + r.h]);
    for (let i = g.length - 1; i >= 0; i--) pts.push([g[i].x, g[i].y + g[i].h], [g[i].x, g[i].y]);
    d += roundedPolygon(simplify(pts), radius);
  }
  return d;
}

// 去掉重合点和共线点
function simplify(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.01 && Math.abs(last[1] - p[1]) < 0.01) continue;
    out.push(p);
  }
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i - 1 + out.length) % out.length], b = out[i], c = out[(i + 1) % out.length];
      const collinear = (Math.abs(a[0] - b[0]) < 0.01 && Math.abs(b[0] - c[0]) < 0.01) || (Math.abs(a[1] - b[1]) < 0.01 && Math.abs(b[1] - c[1]) < 0.01);
      if (collinear) { out.splice(i, 1); changed = true; break; }
    }
  }
  return out;
}

function roundedPolygon(pts, radius) {
  const n = pts.length;
  if (n < 3) return '';
  let d = '';
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n];
    const d1 = Math.hypot(p0[0] - p1[0], p0[1] - p1[1]), d2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const r = Math.min(radius, d1 / 2, d2 / 2);
    const a = [p1[0] + ((p0[0] - p1[0]) / (d1 || 1)) * r, p1[1] + ((p0[1] - p1[1]) / (d1 || 1)) * r];
    const b = [p1[0] + ((p2[0] - p1[0]) / (d2 || 1)) * r, p1[1] + ((p2[1] - p1[1]) / (d2 || 1)) * r];
    d += `${i ? 'L' : 'M'}${a[0].toFixed(1)} ${a[1].toFixed(1)}Q${p1[0].toFixed(1)} ${p1[1].toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)}`;
  }
  return `${d}Z`;
}
