// 手机端：在同一个 Wi‑Fi 里，用手机浏览器打开电脑上的阅读器（数据都在电脑上，所以天然同步）。
//   · 默认关闭；在设置 → 手机 里打开后，额外在局域网端口（默认 8766）上提供服务
//   · 只有配对过的设备能用：电脑上显示 6 位配对码 / 二维码，手机输入后得到一个长期的设备凭证（Cookie）
//   · 尽量用 HTTPS（自签名证书，用系统的 openssl 生成）：手机上录音（语音备忘）需要安全连接
import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import net from 'node:net';
import tls from 'node:tls';

import { t as __, curLang } from './i18n-server.mjs';
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

export const isTailscale = (ip) => { const m = /^100\.(\d+)\./.exec(ip); return Boolean(m && +m[1] >= 64 && +m[1] <= 127); };

export function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      out.push(a.address);
    }
  }
  // Tailscale（100.64.0.0/10）排最前：在家、在外面都能用；其次家里 / 学校常见的私有网段
  const rank = (ip) => (isTailscale(ip) ? -1 : /^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return [...new Set(out)].sort((a, b) => rank(a) - rank(b));
}

function run(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, { timeout: 20000 }, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout))));
}

export function createMobile({ dataDir, port = 8766 }) {
  const file = path.join(dataDir, 'mobile.json');
  const certDir = path.join(dataDir, 'mobile-cert');
  let cfg = null;
  let server = null, running = false, secure = false, lastError = '';
  let certIPs = [];
  let code = null; // { value, expires, tries }
  let lastConn = null, lastConnError = null; // 最近一次有设备连过来 / 连接出错

  async function load() {
    if (cfg) return cfg;
    try { cfg = JSON.parse(await fs.readFile(file, 'utf8')); } catch { cfg = {}; }
    cfg.devices ??= [];
    cfg.prefs ??= {};
    return cfg;
  }
  async function save() {
    await fs.mkdir(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(cfg, null, 1), { mode: 0o600 });
    await fs.rename(tmp, file);
  }

  // 自签名证书：IP 变了（换了 Wi‑Fi）就重新生成
  async function ensureCert(ips) {
    const keyF = path.join(certDir, 'key.pem'), certF = path.join(certDir, 'cert.pem'), metaF = path.join(certDir, 'meta.json');
    try {
      const meta = JSON.parse(await fs.readFile(metaF, 'utf8'));
      if (ips.every((ip) => meta.ips.includes(ip)) && Date.now() < meta.expires) return { key: await fs.readFile(keyF), cert: await fs.readFile(certF) };
    } catch {}
    await fs.mkdir(certDir, { recursive: true });
    const san = ['DNS:localhost', ...ips.map((ip) => `IP:${ip}`)].join(',');
    const cnf = path.join(certDir, 'openssl.cnf');
    await fs.writeFile(cnf, `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=Focus Reader\nO=Focus Reader (local)\n[ext]\nsubjectAltName=${san}\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\nbasicConstraints=CA:FALSE\n`);
    let lastErr = null;
    for (const bin of ['/usr/bin/openssl', '/opt/homebrew/bin/openssl', '/usr/local/bin/openssl', 'openssl']) {
      try {
        await run(bin, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '800', '-keyout', keyF, '-out', certF, '-config', cnf]);
        await fs.chmod(keyF, 0o600).catch(() => {});
        await fs.writeFile(metaF, JSON.stringify({ ips, expires: Date.now() + 790 * 86400000 }));
        return { key: await fs.readFile(keyF), cert: await fs.readFile(certF) };
      } catch (e) { lastErr = e; }
    }
    console.warn('手机端：生成 HTTPS 证书失败，改用 HTTP（手机上不能录音）', lastErr?.message);
    return null;
  }

  // Tailscale 的正规 HTTPS 证书（Let's Encrypt）：手机不会再提示“不安全”，也才能离线打开（iPhone 要求正规证书）
  // 需要在 Tailscale 后台开启 HTTPS Certificates；没开时记下原因，设置页里提示
  let ts = { host: null, ctx: null, error: '' };
  const tsBins = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/usr/bin/tailscale'];
  const tsEnv = { ...process.env, TAILSCALE_BE_CLI: '1' }; // 不在终端里运行时，Mac 版 Tailscale 会以为要打开界面
  async function tsCert() {
    const bin = tsBins.find((b) => fss.existsSync(b));
    if (!bin) return { host: null, ctx: null, error: '' };
    let host = null, enabled = false;
    let raw = ''; try { raw = await new Promise((resolve, reject) => execFile(bin, ['status', '--json'], { timeout: 20000, env: tsEnv }, (err, so, se) => (err ? reject(new Error(se || err.message)) : resolve(so)))); const st = JSON.parse(raw); host = st.Self?.DNSName?.replace(/\.$/, '') || null; enabled = Boolean(st.CertDomains?.length); } catch (e) { console.error('[tailscale] status:', String(e.message).slice(0, 300), '|', raw.slice(0, 400)); }
    if (!host) return { host: null, ctx: null, error: '' };
    await fs.mkdir(certDir, { recursive: true });
    const cf = path.join(certDir, 'ts-cert.pem'), kf = path.join(certDir, 'ts-key.pem');
    try {
      if (!enabled) throw new Error('HTTPS certificates not enabled');
      await new Promise((resolve, reject) => execFile(bin, ['cert', '--cert-file', cf, '--key-file', kf, host], { timeout: 120000, env: tsEnv }, (err, so, se) => (err ? reject(new Error(String(se || err.message).trim())) : resolve())));
      await fs.chmod(kf, 0o600).catch(() => {});
      const pair = { cert: await fs.readFile(cf), key: await fs.readFile(kf) };
      return { host, ctx: pair, error: '' };
    } catch (e) {
      // 证书生成失败但以前的还在：先用旧的
      const old = fss.existsSync(cf) && fss.existsSync(kf) ? { cert: await fs.readFile(cf), key: await fs.readFile(kf) } : null;
      return { host, ctx: old, error: /not enabled|HTTPS|does not support|certificates/i.test(e.message) ? __('Tailscale 后台还没开启 HTTPS 证书') : e.message.slice(0, 200) };
    }
  }
  let watch = null, handlerRef = null, tsWatch = null;
  async function start(handler) {
    await load();
    if (server) return;
    handlerRef = handler;
    const ips = lanIPs();
    certIPs = ips;
    // 网络地址变了（换了 Wi‑Fi、刚连上 Tailscale）：证书里要有新地址，重启一下手机端服务
    clearInterval(watch);
    watch = setInterval(async () => {
      if (!server || !cfg?.enabled) return;
      const now = lanIPs();
      if (now.some((ip) => !certIPs.includes(ip))) { await stop(); await start(handlerRef); }
    }, 30000);
    watch.unref?.();
    clearInterval(tsWatch);
    tsWatch = setInterval(async () => {
      if (!server || !cfg?.enabled) return;
      const nx = await tsCert().catch(() => null);
      if (nx?.ctx && (!ts.ctx || String(nx.ctx.cert) !== String(ts.ctx.cert))) { await stop(); await start(handlerRef); }
    }, ts?.ctx ? 12 * 3600000 : 10 * 60000);
    tsWatch.unref?.();
    const self = await ensureCert(ips);
    ts = await tsCert().catch(() => ({ host: null, ctx: null, error: '' }));
    const base = self || ts.ctx;
    secure = Boolean(base);
    if (base) {
      // 用 Tailscale 的名字访问 → 正规证书；用 IP 访问 → 自签证书
      const tsCtx = ts.ctx ? tls.createSecureContext(ts.ctx) : null;
      server = https.createServer({ ...base, SNICallback: (name, cb) => cb(null, tsCtx && ts.host && name === ts.host ? tsCtx : null) }, handler);
    } else server = http.createServer(handler);
    // 诊断：手机有没有连过来、连过来时出了什么错（显示在 设置 → 手机）
    server.on('connection', (sock) => { lastConn = { at: Date.now(), from: String(sock.remoteAddress || '').replace(/^::ffff:/, '') }; });
    server.on('tlsClientError', (err, sock) => {
      const from = String(sock?.remoteAddress || '').replace(/^::ffff:/, '');
      lastConnError = { at: Date.now(), from, why: /http request/i.test(err.message) ? __('用了 http:// 打开：要用 https:// 开头的地址') : __`安全连接没建立起来（${err.code || err.message}）：手机上要先同意“访问此网站”` };
    });
    await new Promise((resolve) => {
      server.once('error', (e) => { lastError = e.code === 'EADDRINUSE' ? __`端口 ${port} 被别的程序占用了` : e.message; running = false; server = null; resolve(); });
      server.listen(port, '0.0.0.0', () => { running = true; lastError = ''; resolve(); });
    });
  }
  async function stop() {
    if (!server) return;
    await new Promise((r) => server.close(() => r()));
    server.closeAllConnections?.();
    server = null; running = false;
  }

  function newCode() {
    code = { value: String(crypto.randomInt(0, 1000000)).padStart(6, '0'), expires: Date.now() + 15 * 60000, tries: 0 };
    return code;
  }

  async function status() {
    await load();
    if (cfg.enabled && (!code || Date.now() > code.expires)) newCode();
    const scheme = secure ? 'https' : 'http';
    return {
      enabled: Boolean(cfg.enabled), running, secure, port, error: lastError,
      urls: [...(ts.ctx && ts.host ? [`https://${ts.host}:${port}/m/`] : []), ...lanIPs().map((ip) => `${scheme}://${ip}:${port}/m/`)],
      addrs: [...(ts.ctx && ts.host ? [{ url: `https://${ts.host}:${port}/m/`, kind: 'tailscale-https' }] : []), ...lanIPs().map((ip) => ({ url: `${scheme}://${ip}:${port}/m/`, kind: isTailscale(ip) ? 'tailscale' : 'lan' }))],
      tsHost: ts.host, tsCert: Boolean(ts.ctx), tsError: ts.error,
      code: cfg.enabled ? code?.value : null, codeExpires: code?.expires || null,
      devices: cfg.devices.map(({ hash, ...d }) => d),
      lastConn, lastConnError,
    };
  }

  async function setEnabled(on, handler) {
    await load();
    cfg.enabled = Boolean(on);
    await save();
    if (on) { await start(handler); newCode(); } else { await stop(); code = null; }
    return status();
  }

  // 手机输入配对码：成功返回设备凭证（只在这一次返回，电脑上只存它的哈希）
  async function pair(value, name) {
    await load();
    if (!cfg.enabled || !code || Date.now() > code.expires) throw bad(__('配对码过期了，请在电脑的 设置 → 手机 里看新的配对码'), 403);
    if (code.tries >= 8) { newCode(); throw bad(__('试错太多次，配对码已更换，请看电脑上新的配对码'), 429); }
    if (String(value || '').trim() !== code.value) { code.tries++; throw bad(__('配对码不对'), 403); }
    const secret = crypto.randomBytes(32).toString('hex');
    const dev = { id: crypto.randomBytes(5).toString('hex'), name: String(name || __('手机')).slice(0, 60), created: Date.now(), lastSeen: Date.now(), hash: sha256(secret) };
    cfg.devices.push(dev);
    await save();
    newCode(); // 一个码只用一次
    return { secret, device: { id: dev.id, name: dev.name } };
  }

  const cookieOf = (req) => /(?:^|;\s*)fr_dev=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1] || null;
  let seenDirty = 0;
  function check(req) {
    const s = cookieOf(req);
    if (!s || !cfg) return null;
    const h = sha256(s);
    const dev = cfg.devices.find((d) => d.hash === h);
    if (dev && Date.now() - dev.lastSeen > 60000) { dev.lastSeen = Date.now(); if (Date.now() - seenDirty > 60000) { seenDirty = Date.now(); save().catch(() => {}); } }
    return dev || null;
  }
  async function revoke(id) {
    await load();
    cfg.devices = cfg.devices.filter((d) => d.id !== id);
    await save();
    return status();
  }
  async function prefs(body) {
    await load();
    if (body) {
      const keep = ['translateModel', 'translateEffort', 'targetLang', 'aiModel', 'aiEffort', 'replyLang', 'citeStyle', 'speechLang'];
      cfg.prefs = Object.fromEntries(keep.filter((k) => body[k] != null).map((k) => [k, String(body[k]).slice(0, 200)]));
      await save();
    }
    return cfg.prefs;
  }

  // 自检：阅读器服务能不能和局域网里的设备通信（连一下路由器）。
  // macOS 15 起有“本地网络”权限：后台启动的程序没被允许时，连局域网会失败，手机也就连不进来
  async function selfTest() {
    let gw = null;
    try { gw = /gateway:\s*(\S+)/.exec(await run('/sbin/route', ['-n', 'get', 'default']))?.[1] || null; } catch {}
    if (!gw) return { ok: null, why: __('没找到路由器地址') };
    const tryPort = (p) => new Promise((resolve) => {
      const s = net.connect({ host: gw, port: p, timeout: 2500 });
      s.once('connect', () => { s.destroy(); resolve({ ok: true }); });
      s.once('timeout', () => { s.destroy(); resolve({ ok: false, code: 'TIMEOUT' }); });
      s.once('error', (e) => resolve({ ok: false, code: e.code }));
    });
    for (const p of [80, 443, 53]) {
      const r = await tryPort(p);
      if (r.ok || r.code === 'ECONNREFUSED') return { ok: true, gateway: gw };
      if (r.code === 'EHOSTUNREACH' || r.code === 'EPERM' || r.code === 'ENETUNREACH') return { ok: false, gateway: gw, code: r.code, localNetwork: true };
    }
    return { ok: null, gateway: gw, why: __('路由器没响应（不一定是问题）') };
  }

  return { selfTest, load, start, stop, status, setEnabled, pair, check, revoke, prefs, newCode, get secure() { return secure; }, get enabled() { return Boolean(cfg?.enabled); } };
}

// 手机上的配对页（还没配对时看到的）
export function pairPage(codeValue = '') {
  return `<!doctype html><html lang="${curLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${__('连接 Focus Reader')}</title><meta name="theme-color" content="#f08c2e">
<style>body{font:16px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;margin:0;padding:max(24px,env(safe-area-inset-top)) 22px 24px;background:#faf9f7;color:#1d1d1f}
h1{font-size:22px;margin:30px 0 6px}p{color:#6e6e73;margin:0 0 20px}input{font-size:28px;letter-spacing:8px;text-align:center;width:100%;box-sizing:border-box;padding:14px;border:1px solid #d2d2d7;border-radius:14px;background:#fff}
button{margin-top:16px;width:100%;font-size:17px;padding:14px;border:0;border-radius:14px;background:#f08c2e;color:#fff;font-weight:600}.err{color:#d70015;margin-top:12px;min-height:1.6em}
@media(prefers-color-scheme:dark){body{background:#1c1c1e;color:#f5f5f7}input{background:#2c2c2e;color:#f5f5f7;border-color:#3a3a3c}p{color:#98989d}}</style></head>
<body><h1>${__('连接电脑上的 Focus Reader')}</h1><p>${__('在电脑上打开 设置 → 手机，输入那里显示的 6 位配对码。配对一次，这台手机以后就能直接用。')}</p>
<input id="c" inputmode="numeric" autocomplete="one-time-code" maxlength="6" value="${String(codeValue).replace(/\D/g, '').slice(0, 6)}" placeholder="000000">
<button id="b">${__('连接')}</button><div class="err" id="e"></div>
<script>
const name=(/iPhone/.test(navigator.userAgent)?'iPhone':/iPad/.test(navigator.userAgent)?'iPad':/Android/.test(navigator.userAgent)?'Android 手机':'手机')+' · '+new Date().toLocaleDateString();
async function go(){const r=await fetch('/m/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:document.getElementById('c').value,name})});const j=await r.json().catch(()=>({}));if(r.ok)location.replace('/m/');else document.getElementById('e').textContent=j.error||${JSON.stringify(__('连接失败'))};}
document.getElementById('b').onclick=go;document.getElementById('c').addEventListener('keydown',e=>{if(e.key==='Enter')go();});
if(document.getElementById('c').value.length===6)go();
</script></body></html>`;
}
