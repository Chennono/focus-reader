// 截取 PDF 上的一块区域（图表、公式、表格）：在页面上拖一个框，按高分辨率重新渲染这一块，得到 PNG
import { h, toast } from './util.js';
import { app } from './app.js';

import { t as __ } from '/js/i18n.js';
export function snipRegion() {
  return new Promise((resolve) => {
    const v = app.viewer;
    if (!v.pages.length) { toast(__('先打开一篇文献')); resolve(null); return; }
    const wrap = document.getElementById('viewerWrap');
    const box = h('div.snip-box');
    const hint = h('div.snip-hint', {}, __('拖动鼠标框出要问的区域（图表、公式、表格…），Esc 取消'));
    const layer = h('div.snip-layer', {}, box, hint);
    wrap.append(layer);
    let start = null;
    const done = (v2) => { layer.remove(); document.removeEventListener('keydown', onKey, true); resolve(v2); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); } };
    document.addEventListener('keydown', onKey, true);
    const local = (e) => { const r = layer.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    layer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { layer.setPointerCapture(e.pointerId); } catch {}
      start = { cx: e.clientX, cy: e.clientY, ...local(e) };
      Object.assign(box.style, { left: `${start.x}px`, top: `${start.y}px`, width: '0px', height: '0px', display: 'block' });
      hint.style.display = 'none';
    });
    layer.addEventListener('pointermove', (e) => {
      if (!start) return;
      const p = local(e);
      Object.assign(box.style, { left: `${Math.min(p.x, start.x)}px`, top: `${Math.min(p.y, start.y)}px`, width: `${Math.abs(p.x - start.x)}px`, height: `${Math.abs(p.y - start.y)}px` });
    });
    layer.addEventListener('pointerup', async (e) => {
      if (!start) return;
      const x0 = Math.min(start.cx, e.clientX), x1 = Math.max(start.cx, e.clientX), y0 = Math.min(start.cy, e.clientY), y1 = Math.max(start.cy, e.clientY);
      start = null;
      if (x1 - x0 < 8 || y1 - y0 < 8) { done(null); return; }
      // 按框的中心找页；框超出这一页的部分裁掉
      const page = v.pageAtClient((x0 + x1) / 2, (y0 + y1) / 2);
      if (!page) { toast(__('请在 PDF 页面上框选')); done(null); return; }
      const a = v.clientToBase(page, x0, y0), b = v.clientToBase(page, x1, y1);
      const W = page.vp1.width, H = page.vp1.height;
      const r = [Math.max(0, a.x), Math.max(0, a.y), Math.min(W, b.x), Math.min(H, b.y)];
      if (r[2] - r[0] < 4 || r[3] - r[1] < 4) { done(null); return; }
      hint.textContent = __('正在截取…');
      hint.style.display = 'block';
      box.style.display = 'none';
      try { done(await renderRegion(page, r)); } catch (err) { toast(__`截取失败：${err.message}`, { error: true }); done(null); }
    });
  });
}

// 只渲染框住的那一块：长边约 1600 像素，至少 2 倍清晰度（小字、公式也看得清）
async function renderRegion(p, [x0, y0, x1, y1]) {
  const w = x1 - x0, hgt = y1 - y0;
  const scale = Math.max(2, Math.min(6, 1600 / Math.max(w, hgt)));
  const vp = p.page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(hgt * scale);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await p.page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -x0 * scale, -y0 * scale], intent: 'print' }).promise;
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  return blob ? { blob, page: p.index, label: p.label } : null;
}
