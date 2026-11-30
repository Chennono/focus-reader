// 手机版的“离线外壳”：把页面、脚本、样式、PDF 阅读组件存在手机上，连不上电脑时也能打开。
// 数据（文献、标注、笔记）不经过这里，由页面自己存在 IndexedDB 里。
const CACHE = 'frm-shell-v2';
const SHELL = [
  '/m/', '/m/m.js', '/m/m.css', '/m/reflow.js', '/m/offline.js', '/m/manifest.webmanifest',
  '/js/util.js', '/js/i18n.js', '/js/markdown.js', '/js/voicememo.js', '/i18n/en.json', '/i18n/fr.json',
  '/vendor/pdfjs/build/pdf.min.mjs', '/vendor/pdfjs/build/pdf.worker.min.mjs',
  '/vendor/marked/marked.esm.js', '/vendor/dompurify/purify.es.mjs',
  '/icons/apple-touch-icon.png', '/icons/icon-192.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload', credentials: 'same-origin' })).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('frm-shell-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // 接口和笔记里的图片 / 录音：不在这里缓存（页面自己处理离线）
  if (url.pathname.startsWith('/api/') || url.pathname === '/m/pair') return;
  const vendor = url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/icons/');
  if (vendor) {
    // 组件（pdf.js 的字体、编码表……）：不常变，存着就直接用，没有再去取并存下
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); } return r; })));
    return;
  }
  // 页面、脚本、样式：先向电脑要最新的；3 秒没回应（电脑关机、不在网里）就用存着的
  const key = url.pathname === '/m' || url.pathname === '/m/index.html' ? '/m/' : e.request;
  e.respondWith((async () => {
    const net = fetch(e.request).then((r) => { if (r.ok && !r.redirected) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(key, c)); } return r; });
    const timeout = new Promise((res) => setTimeout(() => res(null), 3000));
    try {
      const r = await Promise.race([net, timeout]);
      if (r) return r;
    } catch {}
    const hit = await caches.match(key);
    return hit || net;
  })());
});
