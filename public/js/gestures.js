// 触摸板手势：聚焦模式下，双指上下滑切换行，左右滑翻页，捏合缩放。
// macOS 的滚动惯性会在手指离开后继续产生 wheel 事件，“每次滑动一行”模式会把它们吞掉，
// 只有检测到再次加速（新的一次滑动）时才解锁。
import { S } from './settings.js';
import { clamp } from './util.js';

const GESTURE_GAP = 170; // 超过这么久没有 wheel 事件，视为手势结束

export function installGestures(viewer, focus) {
  const sc = viewer.scroller;
  let acc = 0, accX = 0, locked = false, lastT = 0, lastAbs = 0, falling = false, endTimer = null;

  const reset = () => { acc = 0; accX = 0; locked = false; lastAbs = 0; falling = false; };
  const end = () => { reset(); focus.releaseNudge(); };

  sc.addEventListener('wheel', (e) => {
    if (!viewer.pages.length) return;
    if (e.ctrlKey) {
      // 触摸板捏合在浏览器里表现为 ctrl + wheel
      if (!S.pinchZoom) return;
      e.preventDefault();
      viewer.zoomBy(Math.exp(-e.deltaY * 0.012), e.clientY);
      return;
    }
    if (!focus.on || !S.gestures || e.altKey) return;
    e.preventDefault();

    let dy = e.deltaY, dx = e.deltaX;
    if (e.deltaMode === 1) { dy *= 18; dx *= 18; }
    else if (e.deltaMode === 2) { dy *= sc.clientHeight; dx *= sc.clientWidth; }
    const isMouseWheel = e.deltaMode !== 0 || (e.wheelDeltaY && Math.abs(e.wheelDeltaY) % 120 === 0 && e.wheelDeltaY !== -3 * e.deltaY);

    const now = performance.now();
    if (now - lastT > GESTURE_GAP) reset();
    lastT = now;
    clearTimeout(endTimer);
    endTimer = setTimeout(end, GESTURE_GAP);

    if (isMouseWheel) {
      // 鼠标滚轮：每一格一行
      if (Math.abs(dy) > Math.abs(dx)) focus.step(Math.sign(dy));
      return;
    }

    const th = S.gestureThreshold;
    if (S.horizontalPage && Math.abs(dx) > Math.abs(dy) * 1.4) {
      accX += dx;
      if (!locked && Math.abs(accX) > th * 3) { locked = true; focus.stepPage(Math.sign(accX)); }
      return;
    }

    if (S.gestureMode === 'distance') {
      acc += dy;
      while (Math.abs(acc) >= th) {
        focus.step(Math.sign(acc));
        acc -= Math.sign(acc) * th;
      }
      focus.nudge(acc / th);
      return;
    }

    const abs = Math.abs(dy);
    if (locked) {
      // 惯性阶段 delta 单调衰减；突然变大说明手指又滑了一次
      if (falling && abs > lastAbs * 1.6 + 3 && abs > 5) { locked = false; acc = 0; }
      else { falling = abs <= lastAbs; lastAbs = abs; return; }
    }
    lastAbs = abs;
    acc += dy;
    focus.nudge(clamp(acc / th, -1, 1) * 0.9);
    if (Math.abs(acc) >= th) {
      locked = true;
      falling = false;
      focus.step(Math.sign(acc));
      acc = 0;
      focus.releaseNudge();
    }
  }, { passive: false });

  // Safari 的捏合手势事件
  let gestureScale = 1;
  sc.addEventListener('gesturestart', (e) => { if (S.pinchZoom) { e.preventDefault(); gestureScale = 1; } });
  sc.addEventListener('gesturechange', (e) => {
    if (!S.pinchZoom) return;
    e.preventDefault();
    viewer.zoomBy(e.scale / gestureScale, e.clientY);
    gestureScale = e.scale;
  });
}
