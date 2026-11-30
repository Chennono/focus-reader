// 新版本提示与一键更新：启动后和之后每 12 小时问一次服务器（服务器去看 GitHub 上最新的 Release），
// 有新版就在阅读区顶部提示；“立即更新”由服务器下载、校验、安装并重启，页面等新版本起来后自动刷新。
import { api, toast, sleep } from './util.js';
import { S } from './settings.js';
import { app } from './app.js';
import { t as __, tr } from '/js/i18n.js';

const SKIP = 'fr.update.skip';
const skipped = () => { try { return localStorage.getItem(SKIP); } catch { return null; } };
const skip = (v) => { try { localStorage.setItem(SKIP, v); } catch {} };
const openPage = (info) => window.open(info.page, '_blank', 'noopener');

export async function checkForUpdate({ manual = false } = {}) {
  let info;
  try { info = await api(`/api/update/check${manual ? '?force=1' : ''}`); } catch (e) {
    if (manual) toast(e.message, { error: true });
    return null;
  }
  if (!info.newer) { if (manual) toast(__`已经是最新版本（${info.current}）`); return info; }
  if (!manual && (S.updateCheck === false || skipped() === info.latest)) return info;
  const { showNotice } = await import('./noticebar.js');
  const later = [__('跳过这个版本'), () => skip(info.latest)];
  if (info.canInstall) {
    showNotice('update', __`Focus Reader ${info.latest} 可以更新了（现在是 ${info.current}）`,
      [[__('立即更新'), () => installUpdate(info), true], [__('更新内容'), () => openPage(info)], later], { docId: null });
  } else {
    showNotice('update', __`Focus Reader ${info.latest} 已发布（现在是 ${info.current}）。${info.blockerMessage || ''}`,
      [[__('打开发布页'), () => openPage(info), true], later], { docId: null });
  }
  return info;
}

export async function installUpdate(info) {
  if (!confirm(__`更新到 Focus Reader ${info.latest}？\n\n阅读器会下载新版、安装并自动重启，大约半分钟。你的设置、标注、笔记和阅读记录都不会动。`)) return;
  await app.docs?.persistNow?.().catch(() => {});
  const t = toast(__('正在下载更新…'), { timeout: 15 * 60 * 1000 });
  const say = (text) => { t.textContent = text; };
  try { await api('/api/update/install', { method: 'POST' }); } catch (e) { t.remove(); toast(e.message, { error: true, timeout: 8000 }); return; }
  const labels = { downloading: __('正在下载更新…'), installing: __('正在安装更新…'), dependencies: __('正在安装依赖（可能要一两分钟）…'), restarting: __('正在重启阅读器…') };
  for (let i = 0; i < 900; i++) {
    await sleep(1000);
    let st;
    try { st = await api('/api/update/status'); } catch { st = { stage: 'restarting' }; }
    if (st.stage === 'error') { t.remove(); toast(__`更新失败：${tr(st.error)}（原来的版本没有变）`, { error: true, timeout: 12000 }); return; }
    say(labels[st.stage] || labels.downloading);
    if (st.stage === 'restarting') break;
  }
  for (let i = 0; i < 120; i++) {
    await sleep(1000);
    try {
      const s = await api('/api/status');
      if (s.version === info.latest) { say(__`已更新到 ${info.latest}，正在刷新…`); await sleep(600); location.reload(); return; }
    } catch {}
  }
  t.remove();
  toast(__('新版本没有自动启动：请关掉阅读器窗口再重新打开'), { error: true, timeout: 15000 });
}

// 启动后过一会儿查一次，之后每 12 小时一次
export function scheduleUpdateChecks() {
  setTimeout(() => checkForUpdate(), 8000);
  setInterval(() => checkForUpdate(), 12 * 3600 * 1000);
}
