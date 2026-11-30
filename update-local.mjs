// 检查和安装新版本：读 GitHub 上最新的 Release，下载这个系统的压缩包，核对 SHA256SUMS.txt，
// 把新文件盖到程序文件夹（data/ 和 node_modules/ 不动，被替换的旧文件先备份到 data/update-backup-旧版本/），
// 依赖有变化时跑 npm install，最后重启服务。出错时把备份放回去。
// 用 git 下载的源码（文件夹里有 .git）不自动安装：会覆盖你的改动，提示用 git pull。
import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { t as __ } from './i18n-server.mjs';

export const REPO = 'Chennono/focus-reader';
const ASSET = { darwin: 'FocusReader-macOS.zip', win32: 'FocusReader-Windows.zip', linux: 'FocusReader-Linux.zip' }[process.platform] || 'FocusReader-Linux.zip';
const CHECK_EVERY = 6 * 3600 * 1000;

const parse = (v) => String(v || '').replace(/^v/, '').split(/[.-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
export function newer(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// 只读 zip 目录，返回 { name, mode, data() }；不支持的压缩方式直接报错
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error(__('更新包已损坏'));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(__('更新包已损坏'));
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const ext = buf.readUInt32LE(p + 38), local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    out.push({
      name, mode: (ext >>> 16) & 0o777,
      data() {
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const raw = buf.subarray(start, start + csize);
        if (method === 0) return raw;
        if (method === 8) return zlib.inflateRawSync(raw);
        throw new Error(__('更新包用了不支持的压缩方式'));
      },
    });
  }
  return out;
}

export function createUpdater({ root, dataDir, version, port }) {
  let cache = null; // { at, info }
  let job = { stage: 'idle' }; // idle | downloading | installing | dependencies | restarting | error

  const ua = { 'user-agent': `FocusReader/${version}`, accept: 'application/vnd.github+json' };
  // 测试用：FOCUS_READER_UPDATE_URL 指向一个本地的“最新版本” JSON（格式同 GitHub API）
  const latestUrl = process.env.FOCUS_READER_UPDATE_URL || `https://api.github.com/repos/${REPO}/releases/latest`;

  function installBlocker() {
    if (fss.existsSync(path.join(root, '.git'))) return { reason: 'git', message: __('这是用 git 下载的源码，请用 git pull 更新（自动安装会覆盖你的改动）') };
    try { fss.accessSync(root, fss.constants.W_OK); } catch { return { reason: 'readonly', message: __('程序文件夹没有写入权限，请手动下载新版') }; }
    return null;
  }

  async function check({ force = false } = {}) {
    if (!force && cache && Date.now() - cache.at < CHECK_EVERY) return cache.info;
    const r = await fetch(latestUrl, { headers: ua, signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw Object.assign(new Error(__`检查更新失败（GitHub 返回 ${r.status}）`), { status: 502 });
    const rel = await r.json();
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    const asset = (rel.assets || []).find((a) => a.name === ASSET);
    const blocker = installBlocker();
    const info = {
      current: version, latest, newer: newer(latest, version),
      notes: String(rel.body || '').slice(0, 4000), page: rel.html_url || `https://github.com/${REPO}/releases/latest`,
      publishedAt: rel.published_at || null, asset: asset ? asset.name : null,
      canInstall: Boolean(asset) && !blocker, blocker: blocker?.reason || (asset ? null : 'asset'), blockerMessage: blocker?.message || (asset ? null : __('这个版本没有本系统的安装包，请到发布页手动下载')),
    };
    cache = { at: Date.now(), info, rel };
    return info;
  }

  async function download(url) {
    const r = await fetch(url, { headers: { 'user-agent': ua['user-agent'] }, redirect: 'follow', signal: AbortSignal.timeout(180000) });
    if (!r.ok) throw new Error(__`下载失败（${r.status}）`);
    return Buffer.from(await r.arrayBuffer());
  }

  async function run(cmd, args) {
    return new Promise((resolve, reject) => execFile(cmd, args, { cwd: root, timeout: 15 * 60 * 1000, shell: process.platform === 'win32', maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => (err ? reject(new Error(String(errOut || out || err.message).trim().split('\n').slice(-6).join('\n'))) : resolve())));
  }

  async function install() {
    if (job.stage !== 'idle' && job.stage !== 'error') throw Object.assign(new Error(__('已经在更新了')), { status: 409 });
    const info = await check({ force: true });
    if (!info.newer) throw Object.assign(new Error(__('已经是最新版本')), { status: 400 });
    if (!info.canInstall) throw Object.assign(new Error(info.blockerMessage), { status: 400 });
    job = { stage: 'downloading', from: version, to: info.latest };
    // 后台做，前端轮询 /api/update/status
    (async () => {
      const backupDir = path.join(dataDir, `update-backup-${version}`);
      const written = []; // { rel, backup }（backup 为 null 表示原来没有这个文件，回滚时删掉）
      try {
        const rel = cache.rel;
        const asset = rel.assets.find((a) => a.name === ASSET);
        const sums = rel.assets.find((a) => a.name === 'SHA256SUMS.txt');
        if (!sums) throw new Error(__('这个版本没有校验文件（SHA256SUMS.txt），为了安全不自动安装'));
        const [zip, sumText] = await Promise.all([download(asset.browser_download_url), download(sums.browser_download_url).then((b) => b.toString('utf8'))]);
        const want = sumText.split('\n').map((l) => l.trim().split(/\s+\*?/)).find(([, n]) => n === ASSET)?.[0];
        const got = crypto.createHash('sha256').update(zip).digest('hex');
        if (!want || want.toLowerCase() !== got) throw new Error(__('更新包校验失败（下载不完整或被改动），没有安装'));

        job.stage = 'installing';
        const entries = readZip(zip).filter((e) => !e.name.endsWith('/'));
        const prefix = 'FocusReader/';
        const files = entries.map((e) => {
          if (!e.name.startsWith(prefix)) throw new Error(__('更新包的目录结构不对'));
          const relPath = e.name.slice(prefix.length);
          const parts = relPath.split('/');
          if (!relPath || parts.some((x) => x === '..' || x === '') || path.isAbsolute(relPath)) throw new Error(__('更新包里有不安全的路径'));
          if (parts[0] === 'data' || parts[0] === 'node_modules') return null;
          return { relPath, mode: e.mode, data: e.data() };
        }).filter(Boolean);
        const depsBefore = await Promise.all(['package.json', 'package-lock.json'].map((f) => fs.readFile(path.join(root, f), 'utf8').catch(() => '')));
        await fs.mkdir(backupDir, { recursive: true });
        for (const f of files) {
          const dest = path.join(root, ...f.relPath.split('/'));
          const old = await fs.readFile(dest).catch(() => null);
          if (old && old.equals(f.data)) continue;
          let backup = null;
          if (old) {
            backup = path.join(backupDir, ...f.relPath.split('/'));
            await fs.mkdir(path.dirname(backup), { recursive: true });
            await fs.writeFile(backup, old);
          }
          await fs.mkdir(path.dirname(dest), { recursive: true });
          await fs.writeFile(dest, f.data);
          if (f.mode && process.platform !== 'win32') await fs.chmod(dest, f.mode).catch(() => {});
          written.push({ dest, backup });
        }
        const depsAfter = await Promise.all(['package.json', 'package-lock.json'].map((f) => fs.readFile(path.join(root, f), 'utf8').catch(() => '')));
        if (depsAfter.some((t, i) => t !== depsBefore[i])) {
          job.stage = 'dependencies';
          await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund']);
        }
        job.stage = 'restarting';
        setTimeout(restart, 600);
      } catch (e) {
        // 放回旧文件
        for (const w of written.reverse()) {
          try { if (w.backup) await fs.copyFile(w.backup, w.dest); else await fs.rm(w.dest, { force: true }); } catch {}
        }
        job = { stage: 'error', error: e.message, from: version, to: job.to };
      }
    })();
    return { ok: true, to: info.latest };
  }

  // 有守护进程（macOS 的 LaunchAgent、Linux 的 systemd）：退出后它会拉起新版本。
  // 没有（Windows 的后台脚本、终端里手动启动）：先起一个小助手，等端口空出来再启动新版本。
  function restart() {
    const supervised = (process.platform === 'darwin' && /focusreader/i.test(process.env.XPC_SERVICE_NAME || '')) || (process.platform === 'linux' && process.env.INVOCATION_ID);
    if (!supervised) {
      const child = spawn(process.execPath, [path.join(root, 'tools', 'restart-server.mjs'), String(port)], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
      child.unref();
    }
    setTimeout(() => process.exit(supervised ? 75 : 0), 200);
  }

  return { check, install, status: () => ({ ...job, current: version }), canInstall: () => !installBlocker() };
}
