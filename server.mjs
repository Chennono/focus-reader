// Focus Reader 本地服务：静态文件、PDF 读写、阅读状态、AI 代理、Zotero 桥接。
// 只监听 127.0.0.1，所有 /api 请求都需要页面注入的令牌。
import http from 'node:http';
import fs from 'node:fs/promises';
import fss from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { createLocalTts } from './tts-local.mjs';
import { createOcr } from './ocr-local.mjs';
import { createNotes } from './notes-local.mjs';
import { createCite, STYLES as CITE_STYLES, format as citeFormat, toBibtex, toRis, cleanCsl, normDoi, findOpenPdfs, downloadPdf, searchWorks, parseAuthorYear } from './cite-local.mjs';
import { createFiles } from './files-local.mjs';
import { createJournals } from './journals-local.mjs';
import { serial, tmpName } from './locks.mjs';
import { extractText } from './extract-local.mjs';
import { mergeChats } from './public/js/chatmerge.js';
import { mergeMatrices, renameRows, followRenames } from './public/js/matrixmerge.js';
import { createSearch } from './search-local.mjs';
import { createMobile, pairPage } from './mobile-local.mjs';

import { createUpdater } from './update-local.mjs';
import { t as __, withLang, langOf, curLang } from './i18n-server.mjs';
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = JSON.parse(fss.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'package.json'), 'utf8')).version;
const PORT = Number(process.env.PORT || 8765);
// 能开“应用窗口”（--app）的浏览器：Mac 上和图标一样用 Chrome；Windows 和 open.vbs 一样先 Edge 后 Chrome；Linux 按 open.sh 的顺序
async function findAppBrowser() {
  const has = (f) => fss.existsSync(f);
  if (process.platform === 'darwin') {
    if (has('/Applications/Google Chrome.app') || has(path.join(os.homedir(), 'Applications/Google Chrome.app'))) return (url, geo) => ['open', ['-na', 'Google Chrome', '--args', `--app=${url}`, ...geo]];
    return null;
  }
  if (process.platform === 'win32') {
    const e = process.env;
    const list = [`${e['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`, `${e.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${e.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`, `${e['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`, `${e.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`];
    const exe = list.find((f) => !/undefined/.test(f) && has(f));
    return exe ? (url, geo) => [exe, [`--app=${url}`, ...geo]] : null;
  }
  for (const b of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser']) {
    const dir = (process.env.PATH || '').split(':').find((d) => d && has(path.join(d, b)));
    if (dir) return (url, geo) => [path.join(dir, b), [`--app=${url}`, ...geo]];
  }
  return null;
}
const HOST = '127.0.0.1';
// FOCUS_READER_DATA 可以换一个数据文件夹（测试用，不碰平时的数据）
const DATA = process.env.FOCUS_READER_DATA ? path.resolve(process.env.FOCUS_READER_DATA) : path.join(ROOT, 'data');
const STATE_DIR = path.join(DATA, 'state');
const BACKUP_DIR = path.join(DATA, 'backups');
const CONFIG_FILE = path.join(DATA, 'config.json');
const RECENT_FILE = path.join(DATA, 'recent.json');
const MATRIX_FILE = path.join(DATA, 'matrix.json'); // 文献矩阵
const CLIENT_LOG = [];
const REFLOW_DIR = path.join(DATA, 'reflow'); // 手机上 AI 智能重排的结果（每篇一个文件，每页只排一次）
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

await fs.mkdir(STATE_DIR, { recursive: true });
await fs.mkdir(BACKUP_DIR, { recursive: true });

// 开源离线朗读（Kokoro）
const localTts = createLocalTts(DATA);
// 扫描版 PDF 的文字识别
const ocr = createOcr(DATA);
// 笔记本与分类
const notes = createNotes(DATA);
const updater = createUpdater({ root: ROOT, dataDir: DATA, version: APP_VERSION, port: PORT }); // 检查 / 安装新版本
const mobile = createMobile({ dataDir: DATA, port: Number(process.env.MOBILE_PORT || 8766) }); // 手机端（局域网）
// 全部内容搜索（全文、标注、笔记、AI 对话）；allAnnotations 在下面定义（函数声明会提升）
const searcher = createSearch({ dataDir: DATA, stateDir: STATE_DIR, notes, recentFile: RECENT_FILE, allAnnotations: async () => allAnnotations(await loadConfig()) });
// 引用格式与参考文献
const cite = createCite(DATA);
// 本地文件夹、改名、阅读状态
// 期刊指标与排名表
const journals = createJournals(DATA);
// 文献改名、换 id 时，矩阵里的行跟着走（files-local 里的 migrateId / retitle 调用）
const matrixRefs = {
  rename: (e) => serial(MATRIX_FILE, async () => {
    const all = await readJSON(MATRIX_FILE, { matrices: [] });
    if (renameRows(all.matrices || [], e)) await writeJSON(MATRIX_FILE, all);
  }),
};
const files = createFiles({ dataDir: DATA, stateDir: STATE_DIR, recentFile: RECENT_FILE, notes, cite, matrix: matrixRefs });

const TOKEN = await (async () => {
  const f = path.join(DATA, 'token.txt');
  try { return (await fs.readFile(f, 'utf8')).trim(); } catch {}
  const t = crypto.randomBytes(18).toString('hex');
  await fs.writeFile(f, t, { mode: 0o600 });
  return t;
})();

// ---------- 配置 ----------

// 非 Anthropic 的模型名只是常用默认值，可在设置里改成任意模型。
const PROVIDERS = {
  // 通过本机 Claude Code 命令行使用 Claude Pro / Max 订阅，不需要 API Key
  claude: { get label() { return __('Claude 订阅（无需 API）'); }, kind: 'claude-code', models: ['opus', 'sonnet', 'haiku', 'fable'], noKey: true },
  // 通过 ChatGPT 桌面版自带的 Codex 命令行使用 ChatGPT 订阅；模型列表读自 Codex 的模型缓存
  chatgpt: { get label() { return __('ChatGPT 订阅（无需 API）'); }, kind: 'codex', models: [], noKey: true },
  anthropic: { label: 'Anthropic Claude', kind: 'anthropic', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1'] },
  openai: { label: 'OpenAI', kind: 'openai', baseURL: 'https://api.openai.com/v1', models: ['gpt-5', 'gpt-5-mini'], effortStyle: 'reasoning_effort' },
  deepseek: { label: 'DeepSeek', kind: 'openai', baseURL: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'], effortStyle: 'none' },
  qwen: { get label() { return __('通义千问'); }, kind: 'openai', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-max'], effortStyle: 'enable_thinking' },
  kimi: { label: 'Kimi', kind: 'openai', baseURL: 'https://api.moonshot.cn/v1', models: ['kimi-k2-turbo-preview'], effortStyle: 'none' },
  gemini: { label: 'Gemini', kind: 'openai', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', models: ['gemini-2.5-flash', 'gemini-2.5-pro'], effortStyle: 'reasoning_effort' },
  openrouter: { label: 'OpenRouter', kind: 'openai', baseURL: 'https://openrouter.ai/api/v1', models: ['anthropic/claude-sonnet-5.5'], effortStyle: 'openrouter' },
  ollama: { get label() { return __('Ollama 本地'); }, kind: 'openai', baseURL: 'http://127.0.0.1:11434/v1', models: ['qwen3:8b'], effortStyle: 'none', noKey: true },
  custom: { get label() { return __('自定义 (OpenAI 兼容)'); }, kind: 'openai', baseURL: '', models: [], effortStyle: 'reasoning_effort' },
};

async function readJSON(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJSON(file, value, mode) {
  const tmp = tmpName(file);
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), mode ? { mode } : undefined);
  await fs.rename(tmp, file);
}

async function loadConfig() {
  const cfg = await readJSON(CONFIG_FILE, {});
  cfg.providers ??= {};
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const c = (cfg.providers[id] ??= {});
    c.models ??= p.models.join(', ');
    if (p.baseURL !== undefined) c.baseURL ??= p.baseURL;
    c.apiKey ??= '';
  }
  for (const id of Object.keys(SUBSCRIPTIONS)) cfg.providers[id].cliPath ??= '';
  cfg.zotero ??= {};
  cfg.zotero.url ??= 'http://127.0.0.1:23119';
  cfg.zotero.dataDir ??= path.join(os.homedir(), 'Zotero');
  cfg.zotero.baseDir ??= '';
  return cfg;
}

function providerAvailable(id, c, subs) {
  if (SUBSCRIPTIONS[id]) return Boolean(subs?.[id]?.cli);
  if (PROVIDERS[id].noKey) return Boolean(c.baseURL);
  if (id === 'anthropic') return Boolean(c.apiKey || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  return Boolean(c.apiKey && c.baseURL);
}

// 返回给页面的配置不含明文密钥。
function publicConfig(cfg, subs) {
  const providers = {};
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const c = cfg.providers[id];
    providers[id] = {
      label: p.label, kind: p.kind, noKey: !!p.noKey,
      baseURL: c.baseURL ?? '', models: splitModels(c.models),
      modelsText: c.models, hasKey: Boolean(c.apiKey),
      keyHint: c.apiKey ? `••••${c.apiKey.slice(-4)}` : '',
      available: providerAvailable(id, c, subs),
      envKey: id === 'anthropic' && !c.apiKey && Boolean(process.env.ANTHROPIC_API_KEY),
    };
  }
  for (const id of Object.keys(SUBSCRIPTIONS)) {
    const st = subs?.[id] || {};
    Object.assign(providers[id], { cliPath: cfg.providers[id].cliPath, cli: st.cli || null, loggedIn: !!st.loggedIn, email: st.email || '', plan: st.plan || '' });
  }
  if (!providers.chatgpt.models.length) {
    providers.chatgpt.models = codexModels();
    providers.chatgpt.modelsText = providers.chatgpt.models.join(', ');
  }
  return { providers, zotero: cfg.zotero, platform: process.platform };
}

const splitModels = (s) => String(s || '').split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);

// ---------- HTTP 工具 ----------

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.webm': 'audio/webm', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.aac': 'audio/aac', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.ico': 'image/x-icon', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.woff': 'font/woff', '.wasm': 'application/wasm', '.xpi': 'application/x-xpinstall', '.pdf': 'application/pdf',
  '.map': 'application/json', '.webmanifest': 'application/manifest+json', '.icns': 'image/icns',
};

// Zotero 设成中文时，它给的作者摘要是“A和B”“A 等”：界面不是中文就换成 and / et al.
const CREATORS_JOIN = { en: ' and ', fr: ' et ' };
function localCreators(s) {
  const j = CREATORS_JOIN[curLang()];
  return j && typeof s === 'string' && /[和等]/.test(s) ? s.replace(/\s*和\s*/g, j).replace(/\s*等$/, ' et al.') : s;
}
function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body
    : JSON.stringify(body, curLang() === 'zh' ? undefined : (k, v) => (k === 'creators' ? localCreators(v) : v));
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(data);
}
const fail = (res, status, message) => send(res, status, { error: message });

async function readBody(req, limit = 512 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error(__('请求体过大')), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
const readJSONBody = async (req) => JSON.parse((await readBody(req, 64 * 1024 * 1024)).toString('utf8') || '{}');

// 静态目录映射：URL 前缀 → 磁盘目录
const STATIC = [
  ['/vendor/pdfjs/', path.join(ROOT, 'node_modules/pdfjs-dist/')],
  ['/vendor/pdf-lib/', path.join(ROOT, 'node_modules/pdf-lib/dist/')],
  ['/vendor/marked/', path.join(ROOT, 'node_modules/marked/lib/')],
  ['/vendor/dompurify/', path.join(ROOT, 'node_modules/dompurify/dist/')],
  ['/vendor/katex/', path.join(ROOT, 'node_modules/katex/dist/')],
  ['/vendor/mermaid/', path.join(ROOT, 'node_modules/mermaid/dist/')],
  ['/vendor/docx/', path.join(ROOT, 'node_modules/docx/dist/')],
  ['/vendor/mathjax/', path.join(ROOT, 'node_modules/mathjax/es5/')],
  ['/vendor/d3/', path.join(ROOT, 'node_modules/d3/dist/')],
  ['/vendor/markmap/', path.join(ROOT, 'node_modules/markmap-view/dist/browser/')],
  ['/vendor/qrcode/', path.join(ROOT, 'node_modules/qrcode-generator/')],
  ['/extensions/', path.join(ROOT, 'extensions/')],
  ['/', path.join(ROOT, 'public/')],
];

async function serveStatic(req, res, pathname) {
  for (const [prefix, dir] of STATIC) {
    if (!pathname.startsWith(prefix)) continue;
    let rel = decodeURIComponent(pathname.slice(prefix.length)) || 'index.html';
    let file = path.resolve(dir, rel);
    if (!file.startsWith(dir)) return fail(res, 403, 'forbidden');
    let st;
    try { st = await fs.stat(file); } catch { continue; }
    // 目录（比如手机版 /m/）：用里面的 index.html
    if (st.isDirectory()) { file = path.join(file, 'index.html'); try { st = await fs.stat(file); } catch { continue; } }
    const ext = path.extname(file).toLowerCase();
    if (file.endsWith(`${path.sep}index.html`) && dir.endsWith(`public${path.sep}`)) {
      const html = (await fs.readFile(file, 'utf8')).replace('__READER_TOKEN__', TOKEN);
      return send(res, 200, html, MIME['.html']);
    }
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': st.size,
      'cache-control': prefix.startsWith('/vendor/') ? 'max-age=86400' : 'no-cache',
    });
    fss.createReadStream(file).pipe(res);
    return;
  }
  fail(res, 404, 'not found');
}

// ---------- 文件 ----------

function expandHome(p) {
  return p && p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}
function checkPdfPath(p) {
  const abs = path.resolve(expandHome(String(p || '')));
  if (!abs.toLowerCase().endsWith('.pdf')) throw Object.assign(new Error(__('只允许读写 .pdf 文件')), { status: 400 });
  return abs;
}

// 移到废纸篓：macOS 用访达（之后可以“放回原处”），Windows 用回收站，Linux 用 gio / kioclient
async function moveToTrash(file) {
  const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 20000 }, (err, _o, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve())));
  if (process.platform === 'darwin') {
    try { return await run('osascript', ['-e', 'on run argv', '-e', 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)', '-e', 'end run', file]); } catch {}
    // 没给访达的控制权限时：直接放进 ~/.Trash（不能“放回原处”，但能从废纸篓拖回来）
    const trash = path.join(os.homedir(), '.Trash');
    const ext = path.extname(file), base = path.basename(file, ext);
    let dest = path.join(trash, path.basename(file));
    for (let i = 2; fss.existsSync(dest); i++) dest = path.join(trash, `${base} ${i}${ext}`);
    return fs.rename(file, dest);
  }
  if (process.platform === 'win32') {
    const ps = `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:FR_TRASH_FILE, 'OnlyErrorDialogs', 'SendToRecycleBin')`;
    return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, FR_TRASH_FILE: file }, timeout: 20000 }, (err, _o, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve())));
  }
  for (const [cmd, args] of [['gio', ['trash', file]], ['kioclient5', ['move', file, 'trash:/']], ['trash-put', [file]]]) {
    try { return await run(cmd, args); } catch {}
  }
  throw Object.assign(new Error(__('这台电脑上找不到移到回收站的工具（需要 gio、kioclient5 或 trash-cli）')), { status: 501 });
}

function osascript(lines) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'darwin') return reject(new Error('unsupported'));
    const args = lines.flatMap((l) => ['-e', l]);
    execFile('osascript', args, { timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
      if (err) {
        if (/-128/.test(stderr)) return resolve(null); // 用户取消
        return reject(new Error(stderr || err.message));
      }
      resolve(stdout.trim());
    });
  });
}

// ---------- 系统的打开 / 保存对话框（拿到真实路径，保存时才能写回原文件） ----------
// macOS：AppleScript；Windows：PowerShell + WinForms；Linux：zenity 或 kdialog。都没有时返回 unsupported，页面改用浏览器的上传 / 下载。
function powershell(script, timeout = 10 * 60 * 1000) {
  const encoded = Buffer.from(`[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout.trim())));
  });
}

function runDialog(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 10 * 60 * 1000 }, (err, stdout) => {
      if (err?.code === 'ENOENT') return reject(new Error('unsupported'));
      if (err) return resolve(null); // 用户取消
      resolve(stdout.trim() || null);
    });
  });
}

async function linuxDialog(zenityArgs, kdialogArgs) {
  try { return await runDialog('zenity', zenityArgs); } catch {}
  return runDialog('kdialog', kdialogArgs);
}

const psString = (s) => `'${String(s).replace(/'/g, "''")}'`;

const asString = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
async function pickFile() {
  // 从上次的文件夹开始，不用每次重新找
  const dir = await files.lastDir();
  if (process.platform === 'darwin') return osascript(['activate', `POSIX path of (choose file with prompt "选择要阅读的 PDF" of type {"com.adobe.pdf"}${dir ? ` default location (POSIX file ${asString(dir)})` : ''})`]);
  if (process.platform === 'win32') {
    return (await powershell(`Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.OpenFileDialog
$d.Title = '选择要阅读的 PDF'
$d.Filter = 'PDF (*.pdf)|*.pdf'
${dir ? `$d.InitialDirectory = ${psString(dir)}` : ''}
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }
if ($d.ShowDialog($owner) -eq 'OK') { $d.FileName }`)) || null;
  }
  return linuxDialog(['--file-selection', __('--title=选择要阅读的 PDF'), '--file-filter=PDF | *.pdf *.PDF'], ['--getopenfilename', os.homedir(), '*.pdf *.PDF|PDF']);
}

async function pickSave(name) {
  if (process.platform === 'darwin') return osascript(['activate', `POSIX path of (choose file name with prompt "保存带标注的 PDF" default name "${name}")`]);
  if (process.platform === 'win32') {
    return (await powershell(`Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.SaveFileDialog
$d.Title = '保存带标注的 PDF'
$d.Filter = 'PDF (*.pdf)|*.pdf'
$d.FileName = ${psString(name)}
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }
if ($d.ShowDialog($owner) -eq 'OK') { $d.FileName }`)) || null;
  }
  return linuxDialog(['--file-selection', '--save', '--confirm-overwrite', __('--title=保存带标注的 PDF'), `--filename=${path.join(os.homedir(), name)}`],
    ['--getsavefilename', path.join(os.homedir(), name), '*.pdf|PDF']);
}

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

async function writePdf(target, bytes, backup) {
  if (backup) {
    const b = path.join(BACKUP_DIR, `${sha1(target).slice(0, 10)}-${path.basename(target)}`);
    if (!fss.existsSync(b) && fss.existsSync(target)) await fs.copyFile(target, b);
  }
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.tmp`);
  await fs.writeFile(tmp, bytes);
  await fs.rename(tmp, target);
}

// ---------- AI ----------

const LEGACY_CLAUDE = /claude-(3|instant|2)|claude-(haiku|sonnet|opus)-4-5|claude-opus-4-1|claude-(opus|sonnet)-4($|-0|-2025)/;
const NO_DISABLE = /claude-(opus-5-5|fable|mythos)/;
const FALLBACK_MODELS = /claude-(opus-5-5|opus-5$|fable-5|sonnet-5-5)/;

function claudeThinkingParams(model, effort) {
  if (LEGACY_CLAUDE.test(model)) return {};
  const xhigh = /4-6/.test(model) ? 'high' : 'xhigh';
  const level = { low: 'low', medium: 'medium', high: 'high', xhigh, max: 'max' }[effort];
  if (effort === 'off') {
    if (NO_DISABLE.test(model)) return { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'low' } };
    if (/sonnet-5-5/.test(model)) return { thinking: { type: 'between_tools' }, output_config: { effort: 'low' } };
    return { thinking: { type: 'disabled' }, output_config: { effort: 'low' } };
  }
  const p = { thinking: { type: 'adaptive', display: 'summarized' } };
  if (level) p.output_config = { effort: level };
  return p;
}

async function streamAnthropic(c, req, emit, signal) {
  const client = new Anthropic(c.apiKey ? { apiKey: c.apiKey } : {});
  const params = {
    model: req.model,
    max_tokens: req.maxTokens || 64000,
    system: req.system || undefined,
    messages: apiMessages(req.messages, 'anthropic'),
    cache_control: { type: 'ephemeral' },
    ...claudeThinkingParams(req.model, req.effort),
  };
  // 新模型的安全分类器可能拒答，开启服务端 fallback 让请求自动改由推荐模型完成。
  const stream = FALLBACK_MODELS.test(req.model)
    ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
    : client.messages.stream(params, { signal });
  for await (const ev of stream) {
    if (ev.type === 'content_block_delta') {
      if (ev.delta.type === 'text_delta') emit({ type: 'text', text: ev.delta.text });
      else if (ev.delta.type === 'thinking_delta') emit({ type: 'thinking', text: ev.delta.thinking });
    } else if (ev.type === 'content_block_start' && ev.content_block.type === 'fallback') {
      emit({ type: 'info', text: __`${ev.content_block.from?.model ?? __('原模型')} 拒绝回答，已由 ${ev.content_block.to?.model ?? __('备用模型')} 继续` });
    }
  }
  const final = await stream.finalMessage();
  if (final.stop_reason === 'refusal') {
    emit({ type: 'refusal', text: __`模型拒绝了这个请求${final.stop_details?.category ? `（${final.stop_details.category}）` : ''}` });
  }
  emit({ type: 'done', model: final.model, stopReason: final.stop_reason, usage: final.usage });
}

function openAIEffort(style, effort, body) {
  if (!effort || effort === 'auto' || style === 'none') return;
  const lvl = { off: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' }[effort];
  if (style === 'reasoning_effort') body.reasoning_effort = lvl;
  else if (style === 'openrouter') body.reasoning = effort === 'off' ? { enabled: false } : { effort: lvl };
  else if (style === 'enable_thinking') body.enable_thinking = effort !== 'off';
}

async function streamOpenAI(id, c, req, emit, signal) {
  if (!c.baseURL) throw new Error(__('未设置 Base URL'));
  const body = { model: req.model, stream: true, messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), ...apiMessages(req.messages, 'openai')] };
  openAIEffort(PROVIDERS[id].effortStyle, req.effort, body);
  const res = await fetch(`${c.baseURL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}) },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 400)}`);
  const decoder = new TextDecoder();
  let buf = '', model = req.model, finish = null;
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
      model = j.model || model;
      const choice = j.choices?.[0];
      const d = choice?.delta || {};
      const thinking = d.reasoning_content ?? (typeof d.reasoning === 'string' ? d.reasoning : null);
      if (thinking) emit({ type: 'thinking', text: thinking });
      if (d.content) emit({ type: 'text', text: d.content });
      if (choice?.finish_reason) finish = choice.finish_reason;
    }
  }
  emit({ type: 'done', model, stopReason: finish });
}

// ---------- 订阅登录：调用本机的 Claude Code / Codex 命令行，不需要 API Key ----------

// 去掉会让命令行改用 API Key 或误判为嵌套会话的环境变量，确保走账号登录
const CLI_ENV_DROP = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY'];
function cliEnv() {
  const env = { ...process.env };
  for (const k of CLI_ENV_DROP) delete env[k];
  return env;
}

const IS_WIN = process.platform === 'win32';

async function isExecutable(p) {
  try { await fs.access(p, IS_WIN ? fss.constants.F_OK : fss.constants.X_OK); return (await fs.stat(p)).isFile(); } catch { return false; }
}

// Windows 上 npm 装的命令行是 .cmd 文件，必须经过 cmd.exe 启动，参数要自己加引号
const needsShell = (cli) => IS_WIN && /\.(cmd|bat)$/i.test(cli);
const quoteWin = (a) => `"${String(a).replace(/"/g, '""')}"`;
function spawnCli(cli, args, opts = {}) {
  if (needsShell(cli)) return spawn(quoteWin(cli), args.map(quoteWin), { ...opts, shell: true, windowsHide: true });
  return spawn(cli, args, { ...opts, windowsHide: true });
}

function execOut(cli, args, timeout = 8000) {
  return new Promise((resolve) => {
    const done = (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout || ''}${stderr || ''}` });
    if (needsShell(cli)) return execFile(quoteWin(cli), args.map(quoteWin), { env: cliEnv(), timeout, shell: true, windowsHide: true }, done);
    execFile(cli, args, { env: cliEnv(), timeout, windowsHide: true }, done);
  });
}

const versionKey = (v) => v.split('.').map((n) => n.padStart(6, '0')).join('.');
const pathDirs = () => {
  const home = os.homedir();
  const extra = IS_WIN
    ? [path.join(home, '.local', 'bin'), process.env.APPDATA && path.join(process.env.APPDATA, 'npm'), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'claude')]
    : [path.join(home, '.local/bin'), path.join(home, '.npm-global/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  return [...new Set([...(process.env.PATH || '').split(path.delimiter), ...extra].filter(Boolean))];
};
// 同一个命令在 Windows 上可能是 .exe 或 npm 生成的 .cmd
const exeNames = (name) => (IS_WIN ? [`${name}.exe`, `${name}.cmd`, name] : [name]);
const inDirs = (dirs, name) => dirs.flatMap((d) => exeNames(name).map((n) => path.join(d, n)));

async function claudeCandidates() {
  const home = os.homedir();
  const out = inDirs([...pathDirs(), path.join(home, '.claude', 'local')], 'claude');
  if (IS_WIN) return out;
  // Claude 桌面版自带的 Claude Code（按版本号从新到旧）
  const base = path.join(home, 'Library/Application Support/Claude/claude-code');
  const versions = (await fs.readdir(base).catch(() => [])).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort((a, b) => versionKey(b).localeCompare(versionKey(a)));
  for (const v of versions) {
    for (const hash of await fs.readdir(path.join(base, v)).catch(() => [])) out.push(path.join(base, v, hash, 'claude.app/Contents/MacOS/claude'));
  }
  return out;
}

async function codexCandidates() {
  // ChatGPT 桌面版自带的 Codex 排在前面：它随 App 更新，最不容易坏
  const bundled = process.platform === 'darwin' ? ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'] : [];
  return [...bundled, ...inDirs(pathDirs(), 'codex')];
}

function codexModels() {
  try {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const j = JSON.parse(fss.readFileSync(path.join(home, 'models_cache.json'), 'utf8'));
    const list = (Array.isArray(j) ? j : j.models || []).filter((m) => m.visibility === 'list').map((m) => m.slug).filter(Boolean);
    if (list.length) return list;
  } catch {}
  return ['gpt-6.1-sol'];
}

const SUBSCRIPTIONS = {
  claude: {
    name: 'Claude',
    candidates: claudeCandidates,
    loginArgs: ['auth', 'login', '--claudeai'],
    async status(cli) {
      try {
        const j = JSON.parse((await execOut(cli, ['auth', 'status', '--json'])).out);
        return { loggedIn: !!j.loggedIn, email: j.email || j.account?.email || '', plan: j.subscriptionType || '' };
      } catch { return { loggedIn: false }; }
    },
  },
  chatgpt: {
    name: 'ChatGPT',
    candidates: codexCandidates,
    loginArgs: ['login'],
    async status(cli) {
      const { out } = await execOut(cli, ['login', 'status']);
      const loggedIn = /logged in/i.test(out) && !/not logged in/i.test(out);
      return { loggedIn, plan: !loggedIn ? '' : /chatgpt/i.test(out) ? __('ChatGPT 账号') : /api key/i.test(out) ? 'API Key' : '' };
    },
  },
};

// 能正常运行 --version 才算可用（例如装坏了的全局 codex 会被跳过）
const cliCache = new Map();
async function findCli(id, override) {
  if (override) {
    const p = expandHome(override);
    return (await isExecutable(p)) ? p : null;
  }
  const hit = cliCache.get(id);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000 && (await isExecutable(hit.cli))) return hit.cli;
  for (const p of await SUBSCRIPTIONS[id].candidates()) {
    if ((await isExecutable(p)) && (await execOut(p, ['--version'])).ok) {
      cliCache.set(id, { cli: p, at: Date.now() });
      return p;
    }
  }
  return null;
}

const statusCache = new Map();
async function subscriptionStatus(cfg, id, { fresh = false } = {}) {
  const hit = statusCache.get(id);
  if (!fresh && hit && Date.now() - hit.at < 20000) return hit.value;
  const cli = await findCli(id, cfg.providers[id].cliPath);
  const value = { cli, loggedIn: false, ...(cli ? await SUBSCRIPTIONS[id].status(cli) : {}) };
  statusCache.set(id, { at: Date.now(), value });
  return value;
}

async function allSubscriptions(cfg, opts) {
  const ids = Object.keys(SUBSCRIPTIONS);
  return Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await subscriptionStatus(cfg, id, opts)])));
}

const logins = new Map();
async function startLogin(cfg, id) {
  const sub = SUBSCRIPTIONS[id];
  if (!sub) throw Object.assign(new Error(__('未知的账号类型')), { status: 400 });
  const cli = await findCli(id, cfg.providers[id].cliPath);
  if (!cli) throw Object.assign(new Error(__`没有找到 ${sub.name} 的命令行工具`), { status: 404 });
  const old = logins.get(id);
  if (old && old.exitCode === null) old.kill();
  const proc = spawnCli(cli, sub.loginArgs, { env: cliEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  logins.set(id, proc);
  proc.on('exit', () => statusCache.delete(id));
  setTimeout(() => { if (proc.exitCode === null) proc.kill(); }, 10 * 60 * 1000);
  // 命令行会自己打开浏览器；把输出里的登录链接也带回去，以防浏览器没有弹出
  let out = '';
  const url = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 6000);
    const onData = (d) => {
      out += d;
      const m = out.match(/https:\/\/\S+/);
      if (m) { clearTimeout(timer); resolve(m[0]); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', () => { clearTimeout(timer); resolve(null); });
  });
  return { url, output: out.slice(-400), done: proc.exitCode !== null };
}

// 命令行只接收一条提示，把多轮对话摊平成文本
// ---------- 图片（问 AI 里上传的图、截取的 PDF 区域） ----------
// 页面发来的消息：{ role, content: 文字, images?: [{ media: 'image/png', data: base64 }] }
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
function cleanImages(list) {
  return (Array.isArray(list) ? list : []).filter((im) => im && IMAGE_TYPES.has(im.media) && typeof im.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(im.data.slice(0, 200))).slice(0, 10);
}
// Anthropic / OpenAI 兼容接口：图片放进消息的内容块；没有图片的消息保持纯文字
function apiMessages(messages, style) {
  return messages.map((m) => {
    const imgs = m.role === 'user' ? cleanImages(m.images) : [];
    if (!imgs.length) return { role: m.role, content: m.content };
    const blocks = imgs.map((im) => (style === 'anthropic'
      ? { type: 'image', source: { type: 'base64', media_type: im.media, data: im.data } }
      : { type: 'image_url', image_url: { url: `data:${im.media};base64,${im.data}` } }));
    return { role: m.role, content: style === 'anthropic' ? [...blocks, { type: 'text', text: m.content || '请看图片。' }] : [{ type: 'text', text: m.content || '请看图片。' }, ...blocks] };
  });
}
// 订阅（命令行）一次只发一条消息：把对话里的图片按顺序收起来（最多 6 张，最近的优先）
function conversationImages(messages) {
  const all = [];
  messages.forEach((m, i) => { if (m.role === 'user') cleanImages(m.images).forEach((im) => all.push({ ...im, turn: i })); });
  return all.slice(-6);
}

function flattenConversation(messages) {
  const last = messages[messages.length - 1];
  if (messages.length === 1) return last.content;
  const history = messages.slice(0, -1).map((m) => `【${m.role === 'user' ? '我' : '你'}】\n${m.content}`).join('\n\n');
  return `（以下是我们之前的对话，供参考）\n\n${history}\n\n（对话到此）\n\n${last.content}`;
}

function cliError(id, text) {
  const name = SUBSCRIPTIONS[id].name;
  if (/authenticat|OAuth|log ?in|credential|401|unauthori[sz]ed|refresh token/i.test(text)) return __`${name} 账号未登录或登录已过期：到 设置 → AI 模型 →「${name} 订阅」点“登录”`;
  if (/usage limit|rate limit|limit reached|429|quota/i.test(text)) return __`已达到 ${name} 套餐的用量上限：${text}`;
  return text;
}

async function workDir() {
  const dir = path.join(os.tmpdir(), 'focus-reader-ai');
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

// 运行命令行并逐行解析它输出的 JSON 事件
async function runJsonl(cli, args, { input, cwd, signal, onEvent }) {
  const child = spawnCli(cli, args, { cwd, env: cliEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  const kill = () => child.kill('SIGTERM');
  signal.addEventListener('abort', kill);
  const exited = new Promise((resolve) => child.on('close', resolve));
  let stderr = '', buf = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  try {
    for await (const chunk of child.stdout) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let j;
        try { j = JSON.parse(line); } catch { continue; }
        onEvent(j);
      }
    }
    return { code: await exited, stderr };
  } finally {
    signal.removeEventListener('abort', kill);
  }
}

async function streamClaudeCode(c, req, emit, signal) {
  const cli = await findCli('claude', c.cliPath);
  if (!cli) throw new Error(__('没有找到 Claude Code：安装 Claude 桌面版，或运行 curl -fsSL https://claude.ai/install.sh | bash'));
  const dir = await workDir();
  const sysFile = path.join(dir, `system-${crypto.randomUUID()}.txt`);
  await fs.writeFile(sysFile, req.system || '你是一位严谨的阅读助手。', { mode: 0o600 });
  // 纯问答：关闭工具、MCP、斜杠命令和个人定制，不保存会话
  const args = ['-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
    '--system-prompt-file', sysFile, '--model', req.model, '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  if (['off', 'low', 'medium', 'high', 'xhigh', 'max'].includes(req.effort)) args.push('--effort', req.effort === 'off' ? 'low' : req.effort);
  // 有图片：用 stream-json 输入，一条用户消息里放图片块 + 文字
  const imgs = conversationImages(req.messages);
  let input = flattenConversation(req.messages);
  if (imgs.length) {
    args.push('--input-format', 'stream-json');
    const note = imgs.length > 1 ? `\n\n（附上了 ${imgs.length} 张图片，按对话里出现的顺序排列。）` : '';
    input = `${JSON.stringify({ type: 'user', message: { role: 'user', content: [...imgs.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.media, data: im.data } })), { type: 'text', text: input + note }] } })}\n`;
  }
  let model = req.model, gotText = false, result = null;
  try {
    const { code, stderr } = await runJsonl(cli, args, {
      input, cwd: dir, signal,
      onEvent: (j) => {
        if (j.type === 'system' && j.subtype === 'init') model = j.model || model;
        else if (j.type === 'stream_event' && j.event?.type === 'content_block_delta') {
          const d = j.event.delta;
          if (d.type === 'text_delta') { gotText = true; emit({ type: 'text', text: d.text }); }
          else if (d.type === 'thinking_delta' && d.thinking) emit({ type: 'thinking', text: d.thinking });
        } else if (j.type === 'assistant' && !gotText && !j.error) {
          const text = (j.message?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
          if (text) { gotText = true; emit({ type: 'text', text }); }
        } else if (j.type === 'result') result = j;
      },
    });
    if (signal.aborted) return;
    if (result?.is_error) throw new Error(cliError('claude', String(result.result || result.subtype)));
    if (!result && code !== 0) throw new Error(cliError('claude', stderr.trim() || __`Claude Code 退出码 ${code}`));
    emit({ type: 'done', model, stopReason: result?.stop_reason, usage: result?.usage });
  } finally {
    fs.unlink(sysFile).catch(() => {});
  }
}

async function streamCodex(c, req, emit, signal) {
  const cli = await findCli('chatgpt', c.cliPath);
  if (!cli) throw new Error(__('没有找到 Codex：安装 ChatGPT 桌面版，或运行 npm i -g @openai/codex'));
  const dir = await workDir();
  // 只读沙箱、空目录、不保存会话、不加载个人配置（登录信息照常读取）
  const args = ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--sandbox', 'read-only', '--color', 'never', '-C', dir];
  if (req.model) args.push('-m', req.model);
  const effort = { off: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }[req.effort];
  if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
  // 图片写成临时文件，用 --image 交给 Codex（用 = 写法，免得把后面的 “-” 当成图片）
  const imgs = conversationImages(req.messages);
  const imgFiles = [];
  for (const im of imgs) {
    const f = path.join(dir, `img-${crypto.randomUUID()}.${im.media.split('/')[1].replace('jpeg', 'jpg')}`);
    await fs.writeFile(f, Buffer.from(im.data, 'base64'), { mode: 0o600 });
    imgFiles.push(f);
    args.push(`--image=${f}`);
  }
  args.push('-');
  // Codex 没有单独的系统提示参数，把说明放在提示开头
  const input = `${req.system || ''}\n\n（请直接用文字回答，不要运行命令，也不要读写任何文件。）${imgFiles.length ? `\n（附上了 ${imgFiles.length} 张图片。）` : ''}\n\n${flattenConversation(req.messages)}`;
  let error = null, usage = null, gotText = false;
  const { code, stderr } = await runJsonl(cli, args, {
    input, cwd: dir, signal,
    onEvent: (j) => {
      if (j.type === 'item.completed' && j.item) {
        if (j.item.type === 'agent_message' && j.item.text) {
          emit({ type: 'text', text: (gotText ? '\n\n' : '') + j.item.text });
          gotText = true;
        } else if (j.item.type === 'reasoning' && j.item.text) emit({ type: 'thinking', text: `${j.item.text}\n` });
      } else if (j.type === 'turn.failed') error = j.error?.message || __('请求失败');
      else if (j.type === 'error') error = j.message || __('请求失败');
      else if (j.type === 'turn.completed') usage = j.usage;
    },
  });
  for (const f of imgFiles) fs.unlink(f).catch(() => {});
  if (signal.aborted) return;
  if (error || (!gotText && code !== 0)) throw new Error(cliError('chatgpt', error || stderr.trim() || __`Codex 退出码 ${code}`));
  emit({ type: 'done', model: req.model, usage });
}

function describeAIError(err) {
  if (err instanceof Anthropic.AuthenticationError) return __('Anthropic API Key 无效或未设置（设置 → AI 模型）。没有 API Key 的话，可以改用模型列表里的「Claude 订阅」或「ChatGPT 订阅」');
  if (err instanceof Anthropic.PermissionDeniedError) return __`没有权限使用该模型：${err.message}`;
  if (err instanceof Anthropic.NotFoundError) return __`模型不存在：${err.message}`;
  if (err instanceof Anthropic.RateLimitError) return __('请求过于频繁，请稍后再试');
  if (err instanceof Anthropic.BadRequestError) return __`请求参数错误：${err.message}`;
  if (err instanceof Anthropic.APIError) return __`API 错误 ${err.status ?? ''}：${err.message}`;
  if (/Could not resolve authentication|apiKey/i.test(err?.message || '')) return __('未配置 Anthropic API Key（设置 → AI 模型）。没有 API Key 的话，可以改用模型列表里的「Claude 订阅」或「ChatGPT 订阅」');
  return err?.message || String(err);
}

async function handleAI(req, res) {
  const body = await readJSONBody(req);
  const cfg = await loadConfig();
  const pid = body.provider in PROVIDERS ? body.provider : 'anthropic';
  const c = cfg.providers[pid];
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const emit = (ev) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
  try {
    if (!Array.isArray(body.messages) || !body.messages.length) throw new Error(__('消息为空'));
    const kind = PROVIDERS[pid].kind;
    if (kind === 'claude-code') await streamClaudeCode(c, body, emit, ac.signal);
    else if (kind === 'codex') await streamCodex(c, body, emit, ac.signal);
    else if (kind === 'anthropic') await streamAnthropic(c, body, emit, ac.signal);
    else await streamOpenAI(pid, c, body, emit, ac.signal);
  } catch (err) {
    if (!(err instanceof Anthropic.APIUserAbortError) && err?.name !== 'AbortError') {
      emit({ type: 'error', text: describeAIError(err) });
    }
  }
  res.end();
}

// ---------- Zotero ----------

class ZoteroError extends Error {}

async function zfetch(cfg, p, opts = {}) {
  const url = `${cfg.zotero.url.replace(/\/$/, '')}${p}`;
  let r;
  try {
    r = await fetch(url, { ...opts, headers: { 'zotero-api-version': '3', ...(opts.headers || {}) }, signal: AbortSignal.timeout(opts.timeout || 8000) });
  } catch {
    throw new ZoteroError(__('无法连接 Zotero，请确认 Zotero 7 已启动'));
  }
  return r;
}

// 文库：'user' 是“我的文库”，'g<群组 ID>' 是群组文库（本地 API 里分别是 /api/users/0 和 /api/groups/<ID>）
function libPrefix(lib) {
  if (!lib || lib === 'user') return '/api/users/0';
  const m = /^g(\d+)$/.exec(String(lib));
  if (!m) throw new ZoteroError(__('文库参数不对'));
  return `/api/groups/${m[1]}`;
}
const libParam = (lib) => (lib && lib !== 'user' ? `&lib=${encodeURIComponent(lib)}` : '');

async function zapi(cfg, p, lib) {
  const r = await zfetch(cfg, `${libPrefix(lib)}${p}`);
  if (r.status === 403 || r.status === 501) {
    throw new ZoteroError(__('Zotero 本地 API 未启用：Zotero 设置 → 高级 → 勾选“允许此计算机上的其他应用程序与 Zotero 通信”'));
  }
  if (!r.ok) throw new ZoteroError(__`Zotero 返回 ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { data: await r.json(), total: Number(r.headers.get('total-results') || 0) };
}

async function zplugin(cfg, p, body) {
  const r = await zfetch(cfg, `/focus-reader${p}`, body
    ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
    : {});
  if (r.status === 404) throw new ZoteroError(__('未安装 Focus Reader Bridge 插件'));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ZoteroError(j.error || __`插件返回 ${r.status}`);
  return j;
}

// 随阅读器附带的桥接插件版本（zotero-plugin/manifest.json），设置页用来提示“有新版插件”
let bundledPlugin = null;
async function bundledPluginVersion() {
  bundledPlugin ??= fs.readFile(path.join(ROOT, 'zotero-plugin/manifest.json'), 'utf8').then((t) => JSON.parse(t).version, () => null);
  return bundledPlugin;
}

async function zoteroStatus(cfg) {
  const s = { running: false, localApi: false, plugin: false, pluginVersion: null, bundledPluginVersion: await bundledPluginVersion() };
  try {
    const ping = await zfetch(cfg, '/connector/ping', { timeout: 1500 });
    s.running = ping.ok;
  } catch { return s; }
  try {
    const r = await zfetch(cfg, '/api/users/0/items?limit=1', { timeout: 2000 });
    s.localApi = r.ok;
  } catch {}
  try {
    const j = await zplugin(cfg, '/ping');
    s.plugin = true;
    s.pluginVersion = j.version;
  } catch {}
  return s;
}

function summarizeItem(it) {
  const d = it.data || {};
  const att = it.links?.attachment;
  const isPdfAttachment = d.itemType === 'attachment' && d.contentType === 'application/pdf';
  const attKey = isPdfAttachment ? it.key : att?.attachmentType === 'application/pdf' ? att.href.split('/').pop() : null;
  return {
    key: it.key,
    attachmentKey: attKey,
    title: d.title || d.filename || __('(无标题)'),
    creators: (it.meta?.creatorSummary || '').replace(/[\u2066-\u2069\u200e\u200f]/g, ''), // Zotero 的作者摘要里有不可见的方向标记
    year: (it.meta?.parsedDate || d.date || '').slice(0, 4),
    itemType: d.itemType,
    publication: d.publicationTitle || d.proceedingsTitle || d.bookTitle || '',
    issn: d.ISSN || '',
    dateAdded: d.dateAdded || '',
    dateModified: d.dateModified || '',
  };
}

// 给缺少 PDF 的 Zotero 文献加 PDF（通过桥接插件导入为附件）。source：{ path } 本机文件，或 { bytes, name } 页面传来的文件
// 把一个 PDF 交给 Zotero（Zotero 自己识别题录）；Zotero 复制进自己的存储后，临时文件就删掉
async function importPdfToZotero(cfg, bytes, name, lib, collection) {
  if (!bytes?.length || bytes.subarray(0, 1024).toString('latin1').indexOf('%PDF-') < 0) throw new ZoteroError(__('上传的不是 PDF 文件'));
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'focus-reader-import-'));
  const safe = String(name || 'document.pdf').replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim().slice(0, 150) || 'document.pdf';
  const file = path.join(tmpDir, /\.pdf$/i.test(safe) ? safe : `${safe}.pdf`);
  await fs.writeFile(file, bytes);
  try {
    return await zplugin(cfg, '/import', { path: file, lib: lib || 'user', collection: collection || undefined });
  } catch (e) {
    if (/未安装 Focus Reader Bridge/.test(e.message)) throw new ZoteroError(__('需要把 Zotero 里的 Focus Reader Bridge 插件更新到 1.0.5（设置 → Zotero 联动里下载，装上后重启 Zotero）'));
    throw e;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// 查到的文献统一成手机列表用的样子
function workFromCsl(csl) {
  const names = (csl.author || []).map((a) => a.family || a.literal || a.given).filter(Boolean);
  return {
    title: csl.title || '', year: csl.issued?.['date-parts']?.[0]?.[0] || null, doi: csl.DOI ? normDoi(csl.DOI) : null,
    journal: csl['container-title'] || '', authors: names.length > 3 ? `${names.slice(0, 3).join(', ')} et al.` : names.join(', '), csl,
  };
}

async function attachToZotero(cfg, key, lib, source) {
  let file = source.path ? checkPdfPath(source.path) : null;
  let tmpDir = null;
  if (!file) {
    if (!source.bytes?.length || source.bytes.subarray(0, 5).toString() !== '%PDF-') throw new ZoteroError(__('上传的不是 PDF 文件'));
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'focus-reader-attach-'));
    const name = String(source.name || 'document.pdf').replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim().slice(0, 150) || 'document.pdf';
    file = path.join(tmpDir, /\.pdf$/i.test(name) ? name : `${name}.pdf`);
    await fs.writeFile(file, source.bytes);
  } else if (!fss.existsSync(file)) throw new ZoteroError(__`文件不存在：${file}`);
  try {
    return await zplugin(cfg, '/attach', { key, lib: lib || 'user', path: file, title: source.title || undefined });
  } catch (e) {
    if (/未安装 Focus Reader Bridge/.test(e.message)) throw new ZoteroError(__('需要把 Zotero 里的 Focus Reader Bridge 插件更新到 1.0.4 才能添加 PDF（设置 → Zotero 联动里下载）'));
    throw e;
  } finally {
    if (tmpDir) fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function resolveAttachment(cfg, key, lib) {
  // 1) 有桥接插件时直接拿到真实路径（旧版插件不认 lib，会在所有文库里按 key 找）
  try {
    const j = await zplugin(cfg, `/attachment?key=${encodeURIComponent(key)}${libParam(lib)}`);
    if (j.path) return { lib: lib || 'user', ...j, plugin: true };
  } catch (e) {
    if (/无法连接/.test(e.message)) throw e; // 其余情况（未装插件等）退回本地 API
  }
  // 2) 本地 API
  let { data: item } = await zapi(cfg, `/items/${key}`, lib);
  let parent = null;
  if (item.data.itemType !== 'attachment') {
    parent = item;
    const href = item.links?.attachment?.attachmentType === 'application/pdf' ? item.links.attachment.href : null;
    let attKey = href?.split('/').pop();
    if (!attKey) {
      const { data: kids } = await zapi(cfg, `/items/${key}/children`, lib);
      attKey = kids.find((k) => k.data.contentType === 'application/pdf')?.key;
    }
    if (!attKey) throw new ZoteroError(__('该条目没有 PDF 附件'));
    item = (await zapi(cfg, `/items/${attKey}`, lib)).data;
  } else if (item.data.parentItem) {
    parent = (await zapi(cfg, `/items/${item.data.parentItem}`, lib)).data;
  }
  const d = item.data;
  let file = null;
  try {
    const r = await zfetch(cfg, `${libPrefix(lib)}/items/${item.key}/file`, { redirect: 'manual' });
    const loc = r.headers.get('location');
    if (loc?.startsWith('file:')) file = fileURLToPath(loc);
  } catch {}
  if (!file && d.linkMode?.startsWith('imported')) file = path.join(expandHome(cfg.zotero.dataDir), 'storage', item.key, d.filename);
  if (!file && d.linkMode === 'linked_file' && d.path) {
    file = d.path.startsWith('attachments:') ? path.join(expandHome(cfg.zotero.baseDir), d.path.slice(12)) : d.path;
  }
  if (!file || !fss.existsSync(file)) throw new ZoteroError(__('找不到 PDF 文件，请检查设置中的 Zotero 数据目录'));
  const p = parent ? summarizeItem(parent) : summarizeItem(item);
  return { attachmentKey: item.key, parentKey: parent?.key ?? null, lib: lib || 'user', path: file, title: p.title, creators: p.creators, year: p.year, dateAdded: p.dateAdded, dateModified: p.dateModified, plugin: false };
}

// 文献信息（CSL-JSON，引用格式用）。key 可以是条目，也可以是 PDF 附件（取它的上级条目）
async function zoteroCsl(cfg, key, lib) {
  if (!/^[A-Z0-9]{8}$/.test(String(key || ''))) throw new ZoteroError(__('条目 key 不对'));
  const { data: item } = await zapi(cfg, `/items/${key}`, lib);
  if (item.data.itemType === 'attachment') {
    if (!item.data.parentItem) return { csl: null, key: null, lib: lib || 'user' }; // 独立的 PDF，Zotero 里没有文献信息
    key = item.data.parentItem;
  }
  const r = await zfetch(cfg, `${libPrefix(lib)}/items/${key}?format=csljson`);
  if (!r.ok) throw new ZoteroError(__`Zotero 返回 ${r.status}`);
  const j = await r.json();
  const raw = Array.isArray(j) ? j[0] : Array.isArray(j.items) ? j.items[0] : j;
  return { csl: cleanCsl(raw, 'item'), key, lib: lib || 'user' };
}

// 电脑上（不在 Zotero 里）的 PDF 简表：读过的（记得题目、认出过的 DOI）+ 常用文件夹里的（看文件名），用来标出参考文献里哪些本地就有
let lindexCache = null;
async function localIndex(fresh) {
  if (!fresh && lindexCache && Date.now() - lindexCache.t < 300000) return lindexCache.items;
  const byPath = new Map();
  const add = (p, x) => { if (!p || /[\\/]Zotero[\\/]storage[\\/]/.test(p)) return; byPath.set(p, { path: p, ...(byPath.get(p) || {}), ...Object.fromEntries(Object.entries(x).filter(([, v]) => v)) }); };
  const metas = await readJSON(path.join(DATA, 'cite', 'meta.json'), {});
  for (const f of await fs.readdir(STATE_DIR).catch(() => [])) {
    const st = await readJSON(path.join(STATE_DIR, f), null);
    if (!st || !/^path:/.test(st.id || '')) continue;
    const csl = metas[st.id]?.csl || {};
    add(st.id.slice(5), { title: csl.title || st.title, doi: csl.DOI ? normDoi(csl.DOI) : '', year: String(csl.issued?.['date-parts']?.[0]?.[0] || st.meta?.year || ''), creator: csl.author?.[0]?.family || String(st.meta?.creators || '').split(/[,;&]| and /)[0].trim() });
  }
  for (const r of await readJSON(RECENT_FILE, [])) if (r.path && !r.zoteroKey) add(r.path, { title: r.title });
  const { places, recent } = await files.places().catch(() => ({ places: [], recent: [] }));
  const dirs = [...places.filter((x) => x.path !== os.homedir()), ...recent].map((x) => x.path);
  for (const d of [...new Set(dirs)]) {
    const l = await files.list(d, { deep: true }).catch(() => null);
    for (const f of l?.pdfs || []) add(f.path, { file: f.name.replace(/\.pdf$/i, '') });
  }
  const items = [...byPath.values()].filter((x) => fss.existsSync(x.path));
  lindexCache = { t: Date.now(), items };
  return items;
}

// Zotero 里所有文献的简表（我的文库 + 群组），用来标出参考文献里哪些已经在 Zotero 里
let zindexCache = null;
async function zoteroIndex(cfg, fresh) {
  if (!fresh && zindexCache && Date.now() - zindexCache.t < 120000) return zindexCache.items;
  const libs = ['user'];
  try { const { data: groups } = await zapi(cfg, '/groups'); libs.push(...groups.map((g) => `g${g.id}`)); } catch (e) { if (/无法连接/.test(e.message)) throw e; }
  const items = [];
  for (const lib of libs) {
    for (let start = 0; start < 20000; start += 100) {
      let page, total;
      try { ({ data: page, total } = await zapi(cfg, `/items/top?limit=100&start=${start}&include=data`, lib)); } catch { break; }
      for (const it of page) {
        const d = it.data || {};
        if (['note', 'attachment', 'annotation'].includes(d.itemType)) continue;
        const c = d.creators?.[0] || {};
        items.push({
          key: it.key, lib, title: d.title || '', year: (it.meta?.parsedDate || d.date || '').slice(0, 4),
          doi: normDoi(d.DOI || /DOI:\s*(\S+)/i.exec(d.extra || '')?.[1] || ''), creator: c.lastName || c.name || '',
          hasPdf: it.links?.attachment?.attachmentType === 'application/pdf',
          att: /\/items\/([A-Z0-9]{8})$/.exec(it.links?.attachment?.href || '')?.[1] || '', // 首选附件（PDF）的 key：矩阵等按附件认文献
        });
      }
      if (!page.length || start + 100 >= total) break;
    }
  }
  zindexCache = { t: Date.now(), items };
  return items;
}

const stripTagsServer = (t) => String(t || '').replace(/<[^>]+>/g, '');

async function zoteroAnnotations(cfg, key, lib) {
  try {
    const j = await zplugin(cfg, `/annotations?key=${encodeURIComponent(key)}${libParam(lib)}`);
    // 群组里没有编辑权限时插件会报告 editable: false，标注只读
    return { annotations: j.annotations, writable: j.editable !== false };
  } catch (e) {
    if (/无法连接/.test(e.message)) throw e;
  }
  const { data } = await zapi(cfg, `/items/${key}/children?itemType=annotation&limit=100`, lib);
  const annotations = data.map((a) => ({
    key: a.key,
    type: a.data.annotationType,
    text: a.data.annotationText || '',
    comment: a.data.annotationComment || '',
    color: a.data.annotationColor,
    pageLabel: a.data.annotationPageLabel,
    sortIndex: a.data.annotationSortIndex,
    position: safeJSON(a.data.annotationPosition),
    dateModified: a.data.dateModified,
  }));
  return { annotations, writable: false };
}
const safeJSON = (s) => { try { return JSON.parse(s); } catch { return null; } };

// ---------- 所有文献的标注 ----------
// 阅读器自己的标注（data/state）+ Zotero 里的标注（我的文库和各群组），按文献分组，用于“全部文献”的标注列表。
let allAnnotsCache = null;
async function allAnnotations(cfg, fresh) {
  if (!fresh && allAnnotsCache && Date.now() - allAnnotsCache.at < 20000) return allAnnotsCache.value;
  const docs = new Map();
  const doc = (id, meta = {}) => {
    if (!docs.has(id)) docs.set(id, { id, title: '', creators: '', year: '', path: null, zoteroKey: null, zoteroLib: null, colorLabels: {}, annotations: [] });
    const d = docs.get(id);
    for (const [k, v] of Object.entries(meta)) if (v && !d[k]) d[k] = v;
    return d;
  };
  // 1) 阅读器的阅读状态
  const recent = await readJSON(RECENT_FILE, []);
  const bySha = new Map(recent.map((r) => [sha1(r.id), r]));
  for (const f of await fs.readdir(STATE_DIR).catch(() => [])) {
    if (!f.endsWith('.json')) continue;
    const st = await readJSON(path.join(STATE_DIR, f), {});
    const r = bySha.get(f.slice(0, -5));
    const id = st.id || r?.id;
    if (!id || !Array.isArray(st.annotations) || !st.annotations.length) continue;
    const m = st.meta || {};
    const d = doc(id, { title: st.title || r?.title, path: m.path || r?.path, zoteroKey: m.zoteroKey || r?.zoteroKey, zoteroLib: m.zoteroLib || r?.zoteroLib, creators: m.creators || r?.creators, year: m.year || r?.year });
    d.colorLabels = st.colorLabels || {};
    for (const a of st.annotations) d.annotations.push({ id: a.id, type: a.type, color: a.color, text: a.text || '', comment: a.comment || '', page: a.page, pageLabel: a.pageLabel, sortIndex: a.sortIndex || '', origin: a.origin || 'local', created: a.created || null, modified: a.modified || null });
  }
  // 2) Zotero
  const zotero = { ok: false, error: null };
  try {
    const libs = ['user'];
    try { const { data: groups } = await zapi(cfg, '/groups'); for (const g of groups) libs.push(`g${g.id}`); } catch {}
    for (const lib of libs) {
      const annots = [];
      for (let start = 0; start < 20000; start += 100) {
        const { data, total } = await zapi(cfg, `/items?itemType=annotation&limit=100&start=${start}`, lib);
        annots.push(...data);
        if (!data.length || annots.length >= total) break;
      }
      if (!annots.length) continue;
      // 标注的父条目是 PDF 附件，附件的父条目才是文献本身（标题、作者、年份）
      const fetchKeys = async (keys) => {
        const out = new Map();
        const list = [...new Set(keys.filter(Boolean))];
        for (let i = 0; i < list.length; i += 50) {
          const { data } = await zapi(cfg, `/items?itemKey=${list.slice(i, i + 50).join(',')}&include=data`, lib);
          for (const it of data) out.set(it.key, it);
        }
        return out;
      };
      const atts = await fetchKeys(annots.map((a) => a.data.parentItem));
      const parents = await fetchKeys([...atts.values()].map((a) => a.data.parentItem));
      for (const a of annots) {
        const att = atts.get(a.data.parentItem);
        if (!att) continue;
        const top = parents.get(att.data.parentItem) || att;
        const id = lib === 'user' ? `zotero:${att.key}` : `zotero:${lib}:${att.key}`;
        const d = doc(id, { title: top.data.title || att.data.title, creators: (top.meta?.creatorSummary || '').replace(/[\u2066-\u2069\u200e\u200f]/g, ''), year: (top.meta?.parsedDate || '').slice(0, 4), zoteroKey: att.key, zoteroLib: lib === 'user' ? null : lib });
        if (d.annotations.some((x) => x.id === a.key)) continue;
        let pos = {};
        try { pos = JSON.parse(a.data.annotationPosition || '{}'); } catch {}
        d.annotations.push({
          id: a.key, type: a.data.annotationType, color: a.data.annotationColor, text: a.data.annotationText || '', comment: a.data.annotationComment || '',
          page: pos.pageIndex ?? 0, pageLabel: a.data.annotationPageLabel, sortIndex: a.data.annotationSortIndex || '', origin: 'zotero',
          created: a.data.dateAdded || null, modified: a.data.dateModified || null,
        });
      }
    }
    zotero.ok = true;
  } catch (e) { zotero.error = e.message; }
  const list = [...docs.values()].filter((d) => d.annotations.length);
  for (const d of list) d.annotations.sort((a, b) => String(a.sortIndex).localeCompare(String(b.sortIndex)) || a.page - b.page);
  list.sort((a, b) => b.annotations.length - a.annotations.length);
  const value = { docs: list, zotero };
  allAnnotsCache = { at: Date.now(), value };
  return value;
}

// ---------- 路由 ----------

async function handleApi(req, res, url) {
  const p = url.pathname;
  const q = url.searchParams;
  const m = req.method;

  if (p === '/api/update/check' && m === 'GET') return send(res, 200, await updater.check({ force: q.get('force') === '1' }));
  if (p === '/api/update/install' && m === 'POST') return send(res, 200, await updater.install());
  if (p === '/api/update/status' && m === 'GET') return send(res, 200, updater.status());

  if (p === '/api/status' && m === 'GET') {
    const cfg = await loadConfig();
    const [subs, zotero] = await Promise.all([allSubscriptions(cfg, { fresh: q.get('fresh') === '1' }), zoteroStatus(cfg)]);
    return send(res, 200, { version: APP_VERSION, config: publicConfig(cfg, subs), zotero });
  }

  if (p === '/api/login' && m === 'POST') {
    return send(res, 200, await startLogin(await loadConfig(), q.get('provider')));
  }

  if (p === '/api/config' && m === 'POST') {
    const body = await readJSONBody(req);
    const cfg = await loadConfig();
    for (const [id, patch] of Object.entries(body.providers || {})) {
      if (!cfg.providers[id]) continue;
      if (typeof patch.models === 'string') cfg.providers[id].models = patch.models;
      if (typeof patch.baseURL === 'string') cfg.providers[id].baseURL = patch.baseURL.trim();
      if (typeof patch.apiKey === 'string' && patch.apiKey !== '') cfg.providers[id].apiKey = patch.apiKey.trim();
      if (patch.clearKey) cfg.providers[id].apiKey = '';
      if (SUBSCRIPTIONS[id] && typeof patch.cliPath === 'string') cfg.providers[id].cliPath = patch.cliPath.trim();
    }
    if (body.zotero) Object.assign(cfg.zotero, body.zotero);
    await writeJSON(CONFIG_FILE, cfg, 0o600);
    return send(res, 200, publicConfig(cfg, await allSubscriptions(cfg, { fresh: true })));
  }

  if (p === '/api/ai' && m === 'POST') return handleAI(req, res);

  if (p === '/api/pick-file' && m === 'POST') {
    try {
      const out = await pickFile();
      if (out) files.rememberDir(path.dirname(out)).catch(() => {});
      return send(res, 200, out ? { path: out } : { cancelled: true });
    } catch {
      return send(res, 200, { unsupported: true });
    }
  }

  // ---------- 笔记本与分类 ----------
  if (p === '/api/notes' && m === 'GET') return send(res, 200, await notes.list());
  {
    const mm = /^\/api\/notes\/([a-z0-9]+)$/.exec(p);
    if (mm) {
      try {
        if (m === 'GET') return send(res, 200, await notes.get(mm[1]));
        if (m === 'PUT') return send(res, 200, await notes.put(mm[1], await readJSONBody(req)));
        if (m === 'DELETE') return send(res, 200, await notes.remove(mm[1]));
      } catch (e) { return fail(res, e.status || 500, e.message); }
    }
  }
  if (p === '/api/notes-assets' && m === 'POST') {
    try { return send(res, 200, await notes.saveAsset(await readBody(req, 30 * 1024 * 1024), req.headers['content-type'])); }
    catch (e) { return fail(res, e.status || 500, e.message); }
  }
  // 手机端设置（只在电脑上）
  if (p === '/api/mobile/status' && m === 'GET') return send(res, 200, await mobile.status());
  if (p === '/api/mobile/enable' && m === 'POST') { const b = await readJSONBody(req); return send(res, 200, await mobile.setEnabled(Boolean(b.on), handleRemote)); }
  if (p === '/api/mobile/selftest' && m === 'GET') return send(res, 200, await mobile.selfTest());
  if (p === '/api/mobile/code' && m === 'POST') { mobile.newCode(); return send(res, 200, await mobile.status()); }
  if (p === '/api/mobile/revoke' && m === 'POST') return send(res, 200, await mobile.revoke(String((await readJSONBody(req)).id || '')));
  // 电脑上的翻译模型、目标语言等，同步给手机（手机读，电脑写）
  if (p === '/api/mobile/prefs' && m === 'PUT') return send(res, 200, await mobile.prefs(await readJSONBody(req)));
  if (p === '/api/prefs' && m === 'GET') return send(res, 200, await mobile.prefs());
  // 手机上的标注：加、删、改批注（只动标注，不动阅读状态里的其他内容）
  if (p === '/api/state/annotations' && m === 'PATCH') {
    const b = await readJSONBody(req);
    const id = String(b.id || '');
    if (!id) return fail(res, 400, 'missing id');
    const file = path.join(STATE_DIR, `${sha1(id)}.json`);
    let out = null;
    await serial(file, async () => {
      const st = await readJSON(file, {});
      let list = Array.isArray(st.annotations) ? st.annotations : [];
      const now = new Date().toISOString();
      for (const a of (Array.isArray(b.add) ? b.add : []).slice(0, 50)) {
        if (!a?.id || list.some((x) => x.id === a.id)) continue;
        list.push({ id: String(a.id).slice(0, 12), type: a.type === 'underline' ? 'underline' : 'highlight', color: /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '#ffd400',
          text: String(a.text || '').slice(0, 10000), comment: String(a.comment || '').slice(0, 10000), page: Number(a.page) || 0, pageLabel: String(a.pageLabel ?? '').slice(0, 20),
          rects: (Array.isArray(a.rects) ? a.rects : []).slice(0, 200).map((r) => r.slice(0, 4).map(Number)), sortIndex: String(a.sortIndex || ''), created: now, modified: now, origin: 'local', fromPhone: true });
      }
      const rm = new Set((Array.isArray(b.remove) ? b.remove : []).map(String));
      // 只删手机上加的（电脑 / Zotero 上的标注到电脑上删，那边还要同步 Zotero）
      const removed = list.filter((a) => rm.has(a.id) && a.fromPhone && !a.synced).map((a) => a.id);
      list = list.filter((a) => !removed.includes(a.id));
      for (const u of Array.isArray(b.update) ? b.update : []) {
        const a = list.find((x) => x.id === u.id && x.fromPhone);
        if (!a) continue;
        if (u.comment != null) a.comment = String(u.comment).slice(0, 10000);
        if (u.color && /^#[0-9a-f]{6}$/i.test(u.color)) a.color = u.color;
        a.modified = now;
      }
      await writeJSON(file, { ...st, id, title: st.title || b.title || '', annotations: list, phoneRemoved: [...new Set([...(st.phoneRemoved || []), ...removed])].slice(-2000) });
      out = { ok: true, annotations: list, notRemoved: [...rm].filter((x) => !removed.includes(x)) };
    });
    allAnnotsCache = null;
    return send(res, 200, out);
  }

  // 手机上的错误记录（只在内存里留最近 100 条，排查用）
  if (p === '/api/clientlog') {
    if (m === 'POST') { const b = await readJSONBody(req); CLIENT_LOG.push({ at: new Date().toISOString(), where: String(b.where || '').slice(0, 40), msg: String(b.msg || '').slice(0, 500), ua: String(b.ua || '').slice(0, 120) }); if (CLIENT_LOG.length > 100) CLIENT_LOG.shift(); return send(res, 200, { ok: true }); }
    if (m === 'GET') return send(res, 200, CLIENT_LOG);
  }
  // AI 智能重排的缓存：GET 整篇；PUT 一页
  if (p === '/api/reflow') {
    const id = q.get('id') || '';
    if (m === 'GET') return send(res, 200, id ? await readJSON(path.join(REFLOW_DIR, `${sha1(id)}.json`), { pages: {} }) : { pages: {} });
    if (m === 'PUT') {
      const b = await readJSONBody(req);
      const did = String(b.id || ''), n = Number(b.page);
      if (!did || !Number.isInteger(n) || !Array.isArray(b.blocks)) return fail(res, 400, 'bad reflow');
      const file = path.join(REFLOW_DIR, `${sha1(did)}.json`);
      await fs.mkdir(REFLOW_DIR, { recursive: true });
      await serial(file, async () => {
        const cur = await readJSON(file, { pages: {} });
        cur.id = did;
        cur.pages[n] = { blocks: b.blocks.slice(0, 400).map((x) => (x.kind === 'img' && Number.isInteger(x.img) ? { kind: 'img', img: x.img, text: `[[IMG ${x.img}]]` } : { kind: ['h', 'p', 'small'].includes(x.kind) ? x.kind : 'p', text: String(x.text || '').slice(0, 20000) })), model: String(b.model || '').slice(0, 80), v: Number(b.v) || 1, at: Date.now() };
        await writeJSON(file, cur);
      });
      return send(res, 200, { ok: true });
    }
    if (m === 'DELETE' && id) { await fs.rm(path.join(REFLOW_DIR, `${sha1(id)}.json`), { force: true }); return send(res, 200, { ok: true }); }
  }

  // 只更新阅读位置（手机用；不动标注、对话等其他内容）
  // 问 AI 换到别的文献后才答完：只把这一段对话合进那篇的状态，别的不动
  if (p === '/api/state/chat' && m === 'PATCH') {
    const id = q.get('id');
    if (!id) return fail(res, 400, 'missing id');
    const { chat } = await readJSONBody(req);
    if (!chat?.id || !Array.isArray(chat.messages)) return fail(res, 400, 'missing chat');
    const file = path.join(STATE_DIR, `${sha1(id)}.json`);
    await serial(file, async () => {
      const st = await readJSON(file, {});
      await writeJSON(file, { ...st, id, chats: mergeChats(st.chats || [], [chat], st.deletedChats || []) });
    });
    return send(res, 200, { ok: true });
  }

  if (p === '/api/state/position' && m === 'PATCH') {
    const b = await readJSONBody(req);
    const id = String(b.id || '');
    if (!id) return fail(res, 400, 'missing id');
    const file = path.join(STATE_DIR, `${sha1(id)}.json`);
    await serial(file, async () => {
      const st = await readJSON(file, {});
      const now = Date.now();
      await writeJSON(file, { ...st, id, title: st.title || b.title || '', position: { ...(st.position || {}), anchor: b.anchor || st.position?.anchor || null, line: null }, mobilePos: b.mobile || null, mobileAt: now, savedAt: now });
    });
    return send(res, 200, { ok: true });
  }

  // 全部内容搜索
  if (p === '/api/fulltext' && m === 'POST') { try { return send(res, 200, await searcher.putFulltext(await readJSONBody(req))); } catch (e) { return fail(res, e.status || 500, e.message); } }
  if (p === '/api/fulltext/indexed' && m === 'GET') return send(res, 200, await searcher.indexed());
  if (p === '/api/search' && m === 'GET') { try { return send(res, 200, await searcher.search(q.get('q'))); } catch (e) { return fail(res, e.status || 500, e.message); } }

  // 文献矩阵：整份读写（一个文件，写入时串行）；单个格子另有 PATCH，免得两处同时改时互相覆盖
  if (p === '/api/matrix') {
    if (m === 'GET') return send(res, 200, await readJSON(MATRIX_FILE, { matrices: [] }));
    if (m === 'PUT') {
      const body = await readJSONBody(req);
      if (!Array.isArray(body.matrices)) return fail(res, 400, 'bad matrix');
      // 格子逐格合并（取较新的），整份保存不会盖掉刚单独存的格子
      await serial(MATRIX_FILE, async () => {
        const old = await readJSON(MATRIX_FILE, { matrices: [] });
        const incoming = followRenames(old.matrices || [], body.matrices.slice(0, 200), await files.renames().catch(() => []));
        await writeJSON(MATRIX_FILE, { matrices: mergeMatrices(old.matrices || [], incoming) });
      });
      return send(res, 200, { ok: true });
    }
    if (m === 'PATCH') {
      // { id: 矩阵, doc, col, text, ai }
      const b = await readJSONBody(req);
      let out = null;
      await serial(MATRIX_FILE, async () => {
        const all = await readJSON(MATRIX_FILE, { matrices: [] });
        const mx = all.matrices.find((x) => x.id === b.id);
        if (!mx) return;
        mx.cells ??= {};
        mx.cells[b.doc] ??= {};
        const t = Number(b.t) || Date.now();
        const had = mx.cells[b.doc][b.col];
        if (had && (had.t || 0) > t) return; // 已经有更新的
        mx.cells[b.doc][b.col] = b.text ? { text: String(b.text).slice(0, 20000), ai: Boolean(b.ai), t } : { text: '', t }; // 清空也留记号
        mx.updated = Date.now();
        await writeJSON(MATRIX_FILE, all);
        out = mx;
      });
      return out ? send(res, 200, { ok: true }) : fail(res, 404, __('找不到这个矩阵'));
    }
  }
  if (p === '/api/library') {
    if (m === 'GET') return send(res, 200, await notes.getLibrary());
    if (m === 'PUT') {
      try { return send(res, 200, await notes.putLibrary(await readJSONBody(req))); }
      catch (e) { return fail(res, e.status || 500, e.message); }
    }
  }
  if (p === '/api/annotations/all' && m === 'GET') return send(res, 200, await allAnnotations(await loadConfig(), q.get('fresh') === '1'));

  // ---------- 文字识别（OCR） ----------
  if (p === '/api/ocr' && m === 'POST') {
    const image = await readBody(req, 64 * 1024 * 1024);
    try { return send(res, 200, await ocr.recognize(image)); }
    catch (e) { return fail(res, e.status || 500, __`文字识别失败：${e.message}`); }
  }
  if (p === '/api/ocr/info' && m === 'GET') return send(res, 200, await ocr.info());
  if (p === '/api/ocr/cache') {
    const key = q.get('key');
    if (!key) return fail(res, 400, 'missing key');
    if (m === 'GET') return send(res, 200, await ocr.getCache(key));
    if (m === 'PUT') { await ocr.putCache(key, await readJSONBody(req)); return send(res, 200, { ok: true }); }
  }
  // 把识别出的文字写进 PDF 文件（隐形文字层），原文件先备份
  if (p === '/api/ocr/embed' && m === 'POST') {
    const file = checkPdfPath(q.get('path'));
    const body = await readJSONBody(req);
    let result;
    try {
      result = await ocr.embed(await fs.readFile(file), body.pages);
    } catch (e) {
      return fail(res, e.status || 500, /encrypt/i.test(e.message) ? __('这个 PDF 已加密，无法写入文字层') : __`写入文字层失败：${e.message}`);
    }
    if (result.written) await writePdf(file, result.bytes, q.get('backup') !== '0');
    return send(res, 200, { ok: true, written: result.written, skipped: result.skipped, size: result.bytes.length });
  }

  // ---------- 开源离线朗读 ----------
  if (p === '/api/tts' && m === 'GET') return send(res, 200, localTts.status());
  if (p === '/api/tts/install' && m === 'POST') {
    try { return send(res, 200, localTts.install()); }
    catch (e) { return fail(res, e.status || 500, e.message); }
  }
  if (p === '/api/tts' && m === 'DELETE') {
    try { return send(res, 200, await localTts.remove()); }
    catch (e) { return fail(res, e.status || 500, e.message); }
  }
  if (p === '/api/tts/speak' && m === 'POST') {
    const body = await readJSONBody(req);
    // 页面已经不要这段了（跳到别的句子、停止朗读）：还在排队就不合成
    let gone = false;
    res.on('close', () => { if (!res.writableFinished) gone = true; });
    try {
      const wav = await localTts.speak(body, () => gone);
      if (gone) return;
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'cache-control': 'no-store' });
      return res.end(wav);
    } catch (e) {
      if (gone || e.cancelled) return res.destroy();
      return fail(res, e.status || 500, e.message);
    }
  }

  // 打开 系统设置 → 辅助功能 → 朗读内容（在那里下载高音质声音）。地址固定，不接受参数。
  if (p === '/api/open-voice-settings' && m === 'POST') {
    if (process.platform !== 'darwin') return fail(res, 400, __('只有 macOS 支持从这里打开系统设置'));
    await new Promise((resolve) => execFile('open', ['x-apple.systempreferences:com.apple.Accessibility-Settings.extension?AX_FEATURE_SPEECH'], () => resolve()));
    return send(res, 200, { ok: true });
  }

  if (p === '/api/pick-save' && m === 'POST') {
    const body = await readJSONBody(req);
    const name = String(body.name || 'annotated.pdf').replace(/["\\]/g, '');
    try {
      const out = await pickSave(name);
      return send(res, 200, out ? { path: out.toLowerCase().endsWith('.pdf') ? out : `${out}.pdf` } : { cancelled: true });
    } catch {
      return send(res, 200, { unsupported: true });
    }
  }

  if (p === '/api/file' && m === 'GET') {
    const file = checkPdfPath(q.get('path'));
    const st = await fs.stat(file).catch(() => null);
    if (!st) return fail(res, 404, __`文件不存在：${file}`);
    res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': st.size, 'cache-control': 'no-store', 'x-file-mtime': String(st.mtimeMs) });
    fss.createReadStream(file).pipe(res);
    return;
  }

  if (p === '/api/file' && m === 'PUT') {
    const file = checkPdfPath(q.get('path'));
    const bytes = await readBody(req);
    if (bytes.subarray(0, 5).toString() !== '%PDF-') return fail(res, 400, __('内容不是 PDF'));
    await writePdf(file, bytes, q.get('backup') === '1');
    return send(res, 200, { ok: true, size: bytes.length });
  }

  if (p === '/api/state') {
    const id = q.get('id');
    if (!id) return fail(res, 400, 'missing id');
    const file = path.join(STATE_DIR, `${sha1(id)}.json`);
    if (m === 'GET') return send(res, 200, await readJSON(file, {}));
    if (m === 'PUT') {
      const body = await readJSONBody(req);
      await serial(file, async () => {
        // 问 AI 的对话按对话合并，不整个覆盖：同一篇在两个窗口里同时问，两边的对话都保住
        const old = await readJSON(file, {});
        const deleted = [...new Set([...(old.deletedChats || []), ...(Array.isArray(body.deletedChats) ? body.deletedChats : [])])].slice(-300);
        const chats = Array.isArray(body.chats) ? mergeChats(old.chats || [], body.chats, deleted) : old.chats;
        // 标注也合并：手机上加的（fromPhone），电脑这边还没拿到、也没删过的，保留；手机上删掉的，电脑再存时不让它回来
        const phoneRemoved = [...new Set(old.phoneRemoved || [])].slice(-2000);
        let annotations = body.annotations;
        if (Array.isArray(annotations)) {
          const have = new Set(annotations.map((a) => a.id));
          const removed = new Set(Array.isArray(body.removedIds) ? body.removedIds : []);
          const gone = new Set(phoneRemoved);
          annotations = [...annotations.filter((a) => !gone.has(a.id)), ...(old.annotations || []).filter((a) => a.fromPhone && !have.has(a.id) && !removed.has(a.id) && !gone.has(a.id))];
        }
        await writeJSON(file, { ...body, ...(annotations ? { annotations } : {}), phoneRemoved, ...(chats ? { chats, deletedChats: deleted } : {}), id, savedAt: Date.now() });
      });
      return send(res, 200, { ok: true });
    }
  }

  if (p === '/api/recent') {
    if (m === 'GET') return send(res, 200, await readJSON(RECENT_FILE, []));
    if (m === 'POST') {
      const entry = await readJSONBody(req);
      await serial(RECENT_FILE, async () => {
        const list = (await readJSON(RECENT_FILE, [])).filter((x) => x.id !== entry.id);
        list.unshift({ ...entry, openedAt: Date.now() });
        await writeJSON(RECENT_FILE, list.slice(0, 40));
      });
      return send(res, 200, { ok: true });
    }
    if (m === 'DELETE') {
      const id = q.get('id');
      await serial(RECENT_FILE, async () => {
        if (q.get('all') === '1') await writeJSON(RECENT_FILE, []);
        else await writeJSON(RECENT_FILE, (await readJSON(RECENT_FILE, [])).filter((x) => x.id !== id));
      });
      return send(res, 200, { ok: true });
    }
  }

  // 把本地 PDF 移到废纸篓 / 回收站（能找回，不是永久删除）；Zotero 里的附件不走这里，要在 Zotero 里删
  if (p === '/api/trash' && m === 'POST') {
    const body = await readJSONBody(req);
    let file;
    try { file = checkPdfPath(body.path); } catch (e) { return fail(res, e.status || 400, e.message); }
    if (!fss.existsSync(file)) return fail(res, 404, __('文件不存在（可能已被移动或删除）'));
    const zdir = (await loadConfig()).zotero.dataDir;
    if (zdir && file.startsWith(path.join(expandHome(zdir), 'storage') + path.sep)) return fail(res, 400, __('这是 Zotero 管理的文件，请在 Zotero 里删除这个条目'));
    await moveToTrash(file);
    await serial(RECENT_FILE, async () => writeJSON(RECENT_FILE, (await readJSON(RECENT_FILE, [])).filter((x) => x.id !== `path:${file}` && x.path !== file)));
    return send(res, 200, { ok: true });
  }

  // 在访达 / 资源管理器 / 文件管理器里显示这个 PDF
  // 另开一个阅读器窗口：和点图标打开时一样，用 Chrome / Edge 的应用窗口（--app，没有地址栏）。
  // 页面自己 window.open 出来的是普通浏览器窗口，所以交给这里来开；没有这类浏览器时返回 fallback，页面自己开
  if (p === '/api/window' && m === 'POST') {
    const b = await readJSONBody(req);
    const hash = String(b.hash || '');
    if (!/^#(path=[A-Za-z0-9%\-_.!~*'()]+|zotero=[A-Za-z0-9]{8}(&lib=g\d+)?)?$/.test(hash)) return fail(res, 400, 'bad hash');
    const win = /^[a-z0-9]{1,12}$/.test(String(b.win || '')) ? b.win : Math.random().toString(36).slice(2, 8);
    const url = `http://127.0.0.1:${PORT}/?win=${win}${hash}`;
    const n = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
    const geo = b.w && b.h ? [`--window-size=${n(b.w, 500, 8000)},${n(b.h, 400, 8000)}`, `--window-position=${n(b.x, -8000, 8000)},${n(b.y, -8000, 8000)}`] : [];
    const found = await findAppBrowser();
    if (!found) return send(res, 200, { fallback: true, url });
    const [cmd, args] = found(url, geo);
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/reveal' && m === 'POST') {
    const body = await readJSONBody(req);
    // 文件夹：直接打开；PDF：在文件夹里选中它
    if (body.dir) {
      const dir = path.resolve(String(body.dir));
      if (!fss.existsSync(dir) || !fss.statSync(dir).isDirectory()) return fail(res, 404, __('文件夹不存在'));
      execFile(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open', [dir], () => {});
      return send(res, 200, { ok: true });
    }
    let file;
    try { file = checkPdfPath(body.path); } catch (e) { return fail(res, e.status || 400, e.message); }
    if (!fss.existsSync(file)) return fail(res, 404, __('文件不存在（可能已被移动或删除）'));
    const [cmd, args] = process.platform === 'darwin' ? ['open', ['-R', file]]
      : process.platform === 'win32' ? ['explorer.exe', [`/select,${file}`]]
        : ['xdg-open', [path.dirname(file)]];
    execFile(cmd, args, () => {});
    return send(res, 200, { ok: true });
  }

  // ---------- 本地文件夹、改名、阅读状态 ----------
  if (p.startsWith('/api/fs/') || p === '/api/rename' || p === '/api/readstatus' || p === '/api/stars') {
    try {
      if (p === '/api/fs/places' && m === 'GET') return send(res, 200, await files.places());
      if (p === '/api/fs/renames' && m === 'GET') return send(res, 200, await files.renames());
      if (p === '/api/fs/list' && m === 'GET') return send(res, 200, await files.list(q.get('dir'), { deep: q.get('deep') === '1' }));
      if (p === '/api/fs/remember' && m === 'POST') { await files.rememberDir((await readJSONBody(req)).dir); return send(res, 200, { ok: true }); }
      if (p === '/api/fs/export' && m === 'POST') {
        const b = await readJSONBody(req);
        const cfg = await loadConfig();
        const list = [];
        for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, 2000)) {
          if (it.path) { list.push(it); continue; }
          if (!it.zoteroKey) continue;
          try {
            const a = await resolveAttachment(cfg, it.zoteroKey, it.zoteroLib);
            list.push({ path: a.path, name: b.useTitles !== false ? stripTagsServer(a.title) : undefined, title: it.title });
          } catch { list.push({ title: it.title || it.zoteroKey }); }
        }
        return send(res, 200, await files.exportTo(b.dest, list));
      }
      if (p === '/api/rename' && m === 'POST') {
        const b = await readJSONBody(req);
        allAnnotsCache = null;
        const r = await files.renameLocal(b.path, b.name);
        if (!r.unchanged) await searcher.migrate(`path:${b.path}`, r.id).catch(() => {}); // 全文索引跟着新名字
        return send(res, 200, r);
      }
      if (p === '/api/fs/retitle' && m === 'POST') { const b = await readJSONBody(req); allAnnotsCache = null; return send(res, 200, await files.retitle(String(b.id || ''), String(b.title || '').slice(0, 300), b.oldTitle)); }
      if (p === '/api/stars') {
        if (m === 'GET') return send(res, 200, await files.stars());
        if (m === 'PUT') { const b = await readJSONBody(req); return send(res, 200, await files.setStar(String(b.id || ''), !!b.on)); }
      }
      if (p === '/api/readstatus') {
        if (m === 'GET') return send(res, 200, await files.statuses());
        if (m === 'PUT') {
          const b = await readJSONBody(req);
          if (Array.isArray(b.ids)) return send(res, 200, await files.setMany(b.ids.map(String), b.status, { onlyIfNone: b.onlyIfNone !== false }));
          return send(res, 200, { status: await files.setStatus(b.id, b.status, { auto: b.auto }) });
        }
      }
      // 拖进来的 PDF：找到它在电脑上的位置，然后把阅读进度、标注等转到这个文件上
      if (p === '/api/fs/locate' && m === 'POST') return send(res, 200, await files.locate(await readJSONBody(req)));
      if (p === '/api/fs/link-dropped' && m === 'POST') {
        const b = await readJSONBody(req);
        if (!/^file:/.test(String(b.oldId))) return fail(res, 400, __('id 不对'));
        const file = checkPdfPath(b.path);
        if (!fss.existsSync(file)) return fail(res, 404, __('文件不存在'));
        const st = await fs.stat(file);
        if (b.size && st.size !== Number(b.size)) return fail(res, 409, __('这个文件和拖进来的不是同一个（大小不一样）'));
        await files.migrateId(String(b.oldId), `path:${file}`, { newPath: file, title: b.title, oldTitle: b.title });
        allAnnotsCache = null;
        return send(res, 200, { ok: true, id: `path:${file}`, path: file, mtime: st.mtimeMs });
      }
      // 本地 PDF 加进 Zotero 后：阅读进度、标注、分类、笔记里的关联都转到 Zotero 那条上
      if (p === '/api/fs/migrate' && m === 'POST') {
        const b = await readJSONBody(req);
        if (!/^(path|file):/.test(String(b.oldId)) || !/^zotero:/.test(String(b.newId))) return fail(res, 400, __('id 不对'));
        await files.migrateId(String(b.oldId), String(b.newId), { zoteroKey: b.zoteroKey, zoteroLib: b.zoteroLib, title: b.title, oldTitle: b.title });
        allAnnotsCache = null;
        await searcher.migrate(String(b.oldId), String(b.newId)).catch(() => {});
        return send(res, 200, { ok: true });
      }
    } catch (e) {
      return fail(res, e.status || 500, e.message);
    }
  }

  // ---------- 期刊指标与排名 ----------
  if (p.startsWith('/api/journals')) {
    try {
      if (p === '/api/journals/lookup' && m === 'POST') { const b = await readJSONBody(req); return send(res, 200, await journals.lookup(b.items, { online: b.online !== false })); }
      if (p === '/api/journals/lists' && m === 'GET') return send(res, 200, await journals.lists());
      if (p === '/api/journals/lists' && m === 'POST') return send(res, 200, await journals.importList(q.get('name'), (await readBody(req, 80 * 1024 * 1024)).toString('utf8')));
      if (p === '/api/journals/lists' && m === 'DELETE') return send(res, 200, await journals.removeList(q.get('id')));
    } catch (e) { return fail(res, e.status || 500, e.message); }
  }

  // 一批文献的作者、年份、期刊（阅读状态列表用）：Zotero 的条目信息优先，其次是“引用”里认出的信息
  if (p === '/api/docmeta' && m === 'POST') {
    try {
      const ids = ((await readJSONBody(req)).ids || []).filter((x) => typeof x === 'string').slice(0, 500);
      const out = {};
      const byLib = new Map();
      for (const id of ids) {
        const mm = /^zotero:(?:(g\d+):)?([A-Z0-9]{8})$/.exec(id);
        if (mm) { const lib = mm[1] || 'user'; if (!byLib.has(lib)) byLib.set(lib, []); byLib.get(lib).push([id, mm[2]]); }
      }
      const cfg = await loadConfig();
      for (const [lib, list] of byLib) {
        try {
          const parentOf = new Map();
          for (let i = 0; i < list.length; i += 50) {
            const keys = list.slice(i, i + 50).map((x) => x[1]).join(',');
            const { data } = await zapi(cfg, `/items?itemKey=${keys}&limit=50`, lib);
            for (const it of data) parentOf.set(it.key, it.data?.parentItem || it.key);
          }
          const parents = [...new Set(parentOf.values())];
          const sum = new Map();
          for (let i = 0; i < parents.length; i += 50) {
            const { data } = await zapi(cfg, `/items?itemKey=${parents.slice(i, i + 50).join(',')}&limit=50`, lib);
            for (const it of data) sum.set(it.key, summarizeItem(it));
          }
          for (const [id, key] of list) {
            const sm = sum.get(parentOf.get(key));
            if (sm && sm.itemType !== 'attachment') out[id] = { creators: sm.creators, year: sm.year, journal: sm.publication, issn: sm.issn ? sm.issn.split(/[,\s]+/)[0] : '' };
          }
        } catch {} // Zotero 没开：用下面认出的信息
      }
      const metas = await cite.getMetaMany(ids.filter((id) => !out[id]?.journal));
      for (const [id, mt] of Object.entries(metas)) {
        const c = mt?.csl;
        if (!c) continue;
        const a = c.author || [];
        const creators = a.length ? `${a[0].family || a[0].literal || ''}${a.length === 2 ? ` and ${a[1].family || a[1].literal || ''}` : a.length > 2 ? ' et al.' : ''}` : '';
        const prev = out[id] || {};
        out[id] = { creators: prev.creators || creators, year: prev.year || String(c.issued?.['date-parts']?.[0]?.[0] || ''), journal: prev.journal || c['container-title'] || '', issn: prev.issn || (Array.isArray(c.ISSN) ? c.ISSN[0] : c.ISSN) || '' };
      }
      return send(res, 200, out);
    } catch (e) { return fail(res, e.status || 500, e.message); }
  }

  // 问 AI 上传的本地文件：Word / PPT / Excel / EPUB 等取出文字
  if (p === '/api/ai/extract' && m === 'POST') {
    try { return send(res, 200, extractText(q.get('name'), await readBody(req, 100 * 1024 * 1024))); }
    catch (e) { return fail(res, e.status || 500, e.message); }
  }

  // ---------- 引用 ----------
  if (p.startsWith('/api/cite/')) {
    const sub = p.slice('/api/cite'.length);
    try {
      if (sub === '/search' && m === 'GET') return send(res, 200, await searchWorks(q.get('q')));
      // 手机“添加文献”的查找框：DOI → 直接认出；网址 → 交给 /api/zotero/add-url；其余按作者年份和题目两路查
      if (sub === '/find' && m === 'GET') {
        const text = String(q.get('q') || '').trim().slice(0, 600);
        if (!text) return fail(res, 400, __('请输入题目、作者、DOI 或链接'));
        const doi = normDoi(text);
        if (!doi && /^https?:\/\//i.test(text)) return send(res, 200, { url: text, items: [] });
        if (doi) return send(res, 200, { items: [workFromCsl((await cite.lookupDoi(doi)).csl)] });
        const authorYear = Boolean(parseAuthorYear(text).from) || text.split(/\s+/).length <= 3;
        const [byAuthor, byTitle] = await Promise.allSettled([searchWorks(text, { limit: 12 }), cite.search({ q: text, rows: 8 })]);
        const lists = [byAuthor.status === 'fulfilled' ? byAuthor.value.items : [], byTitle.status === 'fulfilled' ? byTitle.value.candidates.map((c) => workFromCsl(c.csl)) : []];
        const seen = new Set(), items = [];
        for (const it of (authorYear ? lists : lists.reverse()).flat()) {
          const k = it.doi || String(it.title || '').toLowerCase().replace(/\W+/g, ' ').trim();
          if (!k || seen.has(k)) continue;
          seen.add(k);
          items.push(it);
        }
        if (!items.length && byAuthor.status === 'rejected' && byTitle.status === 'rejected') return fail(res, 502, byTitle.reason?.message || byAuthor.reason?.message);
        return send(res, 200, { items: items.slice(0, 15) });
      }
      if (sub === '/styles' && m === 'GET') return send(res, 200, CITE_STYLES.map(({ file, ...st }) => st));
      if (sub === '/format' && m === 'POST') return send(res, 200, await citeFormat(await readJSONBody(req)));
      if (sub === '/export' && m === 'POST') {
        const b = await readJSONBody(req);
        const items = (Array.isArray(b.items) ? b.items : []).map((x, i) => cleanCsl(x, x?.id || `item${i + 1}`)).filter(Boolean);
        const text = b.format === 'ris' ? toRis(items) : b.format === 'csljson' ? JSON.stringify(items, null, 2) : toBibtex(items);
        return send(res, 200, { text });
      }
      if (sub === '/meta') {
        const id = q.get('id');
        if (m === 'GET') return send(res, 200, { meta: await cite.getMeta(id) });
        if (m === 'PUT') return send(res, 200, await cite.putMeta(id, await readJSONBody(req)));
        if (m === 'DELETE') return send(res, 200, await cite.putMeta(id, null));
      }
      if (sub === '/doi' && m === 'GET') return send(res, 200, await cite.lookupDoi(q.get('doi')));
      if (sub === '/search' && m === 'GET') return send(res, 200, await cite.search({ q: q.get('q'), rows: q.get('rows') }));
      if (sub === '/match' && m === 'POST') return send(res, 200, await cite.matchMany((await readJSONBody(req)).texts));
      if (sub === '/refs' && m === 'GET') return send(res, 200, await cite.references(q.get('doi')));
      if (sub === '/zotero' && m === 'GET') return send(res, 200, await zoteroCsl(await loadConfig(), q.get('key'), q.get('lib')));
      if (sub === '/lindex' && m === 'GET') return send(res, 200, await localIndex(q.get('fresh') === '1'));
      if (sub === '/zindex' && m === 'GET') return send(res, 200, await zoteroIndex(await loadConfig(), q.get('fresh') === '1'));
      // 分类里多篇文献一起出参考文献列表：Zotero 的从 Zotero 取，其余用确认过的信息
      if (sub === '/docs' && m === 'POST') {
        const cfg = await loadConfig();
        const docs = ((await readJSONBody(req)).docs || []).slice(0, 500);
        const saved = await cite.getMetaMany(docs.map((d) => String(d.id)));
        const out = {};
        for (const d of docs) {
          if (d.zoteroKey) {
            try { const z = await zoteroCsl(cfg, d.zoteroKey, d.zoteroLib); if (z.csl) { out[d.id] = { csl: z.csl, source: 'zotero' }; continue; } } catch {}
          }
          out[d.id] = saved[d.id] || null;
        }
        return send(res, 200, out);
      }
    } catch (e) {
      if (e instanceof ZoteroError) return fail(res, 502, e.message);
      return fail(res, e.status || 500, e.message);
    }
  }

  if (p === '/api/extensions' && m === 'GET') {
    const files = (await fs.readdir(path.join(ROOT, 'extensions')).catch(() => [])).filter((f) => /\.m?js$/.test(f)).sort();
    return send(res, 200, files);
  }

  if (p.startsWith('/api/zotero/')) {
    const cfg = await loadConfig();
    const sub = p.slice('/api/zotero'.length);
    try {
      // 我的文库 + 所有群组文库
      if (sub === '/libraries' && m === 'GET') {
        const { data: groups } = await zapi(cfg, '/groups');
        return send(res, 200, [
          { id: 'user', name: __('我的文库') },
          ...groups.map((g) => ({ id: `g${g.id}`, name: g.data?.name || __`群组 ${g.id}`, count: g.meta?.numItems ?? null }))
            .sort((a, b) => a.name.localeCompare(b.name, 'zh')),
        ]);
      }
      if (sub === '/items' && m === 'GET') {
        const params = new URLSearchParams({ limit: q.get('limit') || '30', start: q.get('start') || '0', sort: 'dateModified', direction: 'desc', include: 'data' });
        if (q.get('q')) {
          // “(Lutter, 2015)”“Menger et al. 2006”这类引用写法：去掉标点和 et al.，Zotero 的快速搜索按词匹配标题、作者、年份
          const pq = parseAuthorYear(q.get('q'));
          const qq = [...pq.words, pq.from && pq.from === pq.to ? pq.from : ''].filter(Boolean).join(' ') || q.get('q');
          params.set('q', qq); params.set('qmode', 'titleCreatorYear');
        }
        const coll = q.get('collection');
        const { data, total } = await zapi(cfg, `${coll ? `/collections/${coll}` : ''}/items/top?${params}`, q.get('lib'));
        const items = data.filter((it) => it.data.itemType !== 'note' && it.data.itemType !== 'annotation').map(summarizeItem);
        return send(res, 200, { items, total });
      }
      if (sub === '/collections' && m === 'GET') {
        // 分页取全部分类（本地 API 一次最多 100 个）
        const data = [];
        for (let start = 0; start < 5000; start += 100) {
          const { data: page, total } = await zapi(cfg, `/collections?limit=100&start=${start}&sort=title`, q.get('lib'));
          data.push(...page);
          if (!page.length || data.length >= total) break;
        }
        return send(res, 200, data.map((c) => ({ key: c.key, name: c.data.name, parent: c.data.parentCollection || null, count: c.meta?.numItems ?? 0 })));
      }
      if (sub === '/open' && m === 'GET') return send(res, 200, await resolveAttachment(cfg, q.get('key'), q.get('lib')));
      if (sub === '/attach' && m === 'POST') {
        const isPdf = /application\/pdf|octet-stream/.test(req.headers['content-type'] || '');
        const source = isPdf
          ? { bytes: await readBody(req, 512 * 1024 * 1024), name: q.get('name') || 'document.pdf' }
          : await readJSONBody(req);
        return send(res, 200, await attachToZotero(cfg, q.get('key'), q.get('lib'), source));
      }
      // 1.0.5 插件的功能：旧插件没有这些接口时提示更新
      const v105 = (e) => { if (/未安装 Focus Reader Bridge/.test(e.message)) throw new ZoteroError(__('需要把 Zotero 里的 Focus Reader Bridge 插件更新到 1.0.5（设置 → Zotero 联动里下载，装上后重启 Zotero）')); throw e; };
      if (sub === '/rename' && m === 'POST') return send(res, 200, await zplugin(cfg, '/rename', await readJSONBody(req)).catch(v105));
      if (sub === '/collection' && m === 'POST') return send(res, 200, await zplugin(cfg, '/collections', await readJSONBody(req)).catch(v105));
      if (sub === '/move' && m === 'POST') return send(res, 200, await zplugin(cfg, '/move', await readJSONBody(req)).catch(v105));
      if (sub === '/find-pdf' && m === 'POST') return send(res, 200, await zplugin(cfg, '/find-pdf', await readJSONBody(req)).catch(v105));
      if (sub === '/add-item' && m === 'POST') return send(res, 200, await zplugin(cfg, '/add-item', await readJSONBody(req)).catch((e) => { if (/未安装 Focus Reader Bridge/.test(e.message)) throw new ZoteroError(__('需要把 Zotero 里的 Focus Reader Bridge 插件更新到 1.0.6（设置 → Zotero 联动里下载，装上后重启 Zotero）')); throw e; }));
      // 手机“添加文献”：① 手机上的 PDF ② PDF 链接 ③ 查到的文献（建条目，尽量找到开放获取的 PDF）
      if (sub === '/add-pdf' && m === 'POST') {
        const bytes = await readBody(req, 512 * 1024 * 1024);
        return send(res, 200, await importPdfToZotero(cfg, bytes, q.get('name'), q.get('lib'), q.get('collection')));
      }
      if (sub === '/add-url' && m === 'POST') {
        const b = await readJSONBody(req);
        const url = String(b.url || '');
        if (!/^https?:\/\//i.test(url)) return fail(res, 400, __('链接要以 http:// 或 https:// 开头'));
        let bytes;
        try { bytes = await downloadPdf(url); } catch (e) { return fail(res, e.status || 502, e.message); }
        const name = decodeURIComponent(url.split(/[?#]/)[0].split('/').pop() || '') || 'document.pdf';
        return send(res, 200, await importPdfToZotero(cfg, bytes, name, b.lib, b.collection));
      }
      if (sub === '/add-work' && m === 'POST') {
        const b = await readJSONBody(req);
        if (!b.csl || typeof b.csl !== 'object') return fail(res, 400, __('缺少文献信息'));
        const r = await zplugin(cfg, '/add-item', { csl: b.csl, lib: b.lib || 'user', collection: b.collection || undefined, findPdf: true }).catch((e) => { if (/未安装 Focus Reader Bridge/.test(e.message)) throw new ZoteroError(__('需要把 Zotero 里的 Focus Reader Bridge 插件更新到 1.0.6（设置 → Zotero 联动里下载，装上后重启 Zotero）')); throw e; });
        if (r.attachmentKey) return send(res, 200, { ...r, pdf: true });
        // Zotero 自己没找到：再到 OpenAlex / Semantic Scholar 找开放获取的版本
        let found = [];
        try { found = (await findOpenPdfs({ doi: normDoi(b.csl.DOI || ''), title: b.csl.title })).found || []; } catch (e) { console.warn('add-work: open-access search failed:', e.message); }
        for (const f of found.filter((x) => !x.browser && !x.page).slice(0, 3)) {
          try {
            const bytes = await downloadPdf(f.url);
            const a = await attachToZotero(cfg, r.parentKey, r.lib, { bytes, name: `${String(b.csl.title || 'document').replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 120)}.pdf` });
            return send(res, 200, { ...r, attachmentKey: a.attachmentKey, pdf: true, source: f.source });
          } catch (e) { console.warn(`add-work: ${f.url}: ${e.message}`); }
        }
        return send(res, 200, { ...r, pdf: false, links: found.slice(0, 3).map((f) => f.url) });
      }
      if (sub === '/import' && m === 'POST') {
        const b = await readJSONBody(req);
        const file = checkPdfPath(b.path);
        if (!fss.existsSync(file)) throw new ZoteroError(__('找不到这个 PDF 文件'));
        return send(res, 200, await zplugin(cfg, '/import', { ...b, path: file }).catch(v105));
      }
      // 没有 PDF 的条目：联网找开放获取的 PDF（OpenAlex / Semantic Scholar），下载后加成附件
      if (sub === '/oa-pdfs' && m === 'GET') {
        const { data: it } = await zapi(cfg, `/items/${q.get('key')}`, q.get('lib'));
        const d = it.data || {};
        const doi = normDoi(d.DOI || /DOI:\s*(\S+)/i.exec(d.extra || '')?.[1] || '');
        // Zotero 里同一篇（同 DOI 或同题目）别的条目已经有 PDF：直接用那份
        const tkey = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const me = tkey(d.title);
        const idx = await zoteroIndex(cfg).catch(() => []);
        const inZotero = idx.filter((x) => x.hasPdf && !(x.key === q.get('key') && x.lib === (q.get('lib') || 'user')) && ((doi && x.doi === doi) || (me.length > 12 && tkey(x.title) === me)))
          .map((x) => ({ key: x.key, lib: x.lib, title: x.title, year: x.year }));
        let oa = { found: [] };
        try { oa = await findOpenPdfs({ doi, title: d.title }); } catch (e) { if (!inZotero.length) return fail(res, e.status || 502, e.message); }
        return send(res, 200, { doi, inZotero, ...oa });
      }
      // 把 Zotero 里另一条的 PDF 复制一份给这条
      if (sub === '/attach-from' && m === 'POST') {
        const b = await readJSONBody(req);
        const src = await resolveAttachment(cfg, b.fromKey, b.fromLib);
        return send(res, 200, await attachToZotero(cfg, b.key, b.lib, { path: src.path, title: src.title }));
      }
      if (sub === '/download-attach' && m === 'POST') {
        const b = await readJSONBody(req);
        let bytes;
        try { bytes = await downloadPdf(String(b.url || '')); } catch (e) { return fail(res, e.status || 502, e.message); }
        return send(res, 200, await attachToZotero(cfg, b.key, b.lib, { bytes, name: `${String(b.title || 'document').replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 120)}.pdf` }));
      }
      if (sub === '/selected' && m === 'GET') return send(res, 200, await zplugin(cfg, '/selected'));
      if (sub === '/annotations' && m === 'GET') return send(res, 200, await zoteroAnnotations(cfg, q.get('key'), q.get('lib')));
      if (sub === '/annotations' && m === 'POST') return send(res, 200, await zplugin(cfg, '/annotations', await readJSONBody(req)));
      if (sub === '/note' && m === 'POST') return send(res, 200, await zplugin(cfg, '/note', await readJSONBody(req)));
    } catch (e) {
      if (e instanceof ZoteroError) return fail(res, 502, e.message);
      throw e;
    }
  }

  fail(res, 404, 'unknown api');
}

// remote = 手机（局域网端口，已经配对过的设备）
function handleRequest(req, res, opts) { return withLang(langOf(req), () => handleRequest0(req, res, opts)); }
async function handleRequest0(req, res, { remote = false } = {}) {
  try {
    if (!remote && !ALLOWED_HOSTS.has(req.headers.host)) return fail(res, 403, 'bad host');
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/guide' || url.pathname === '/guide.html') {
      // 使用说明按语言：链接上带 ?lang=（界面语言），没有就看浏览器语言
      const gl = ['zh', 'en', 'fr'].includes(url.searchParams.get('lang')) ? url.searchParams.get('lang') : langOf(req);
      return send(res, 200, await fs.readFile(path.join(ROOT, gl === 'zh' ? '使用说明.html' : `guide.${gl}.html`)), MIME['.html']);
    }
    // 使用说明顶部的语言链接直接写文件名（这样直接双击打开 html 时也能切换），这里按同样的名字给
    const guideFile = { '/guide.en.html': 'guide.en.html', '/guide.fr.html': 'guide.fr.html', '/使用说明.html': '使用说明.html' }[decodeURIComponent(url.pathname)];
    if (guideFile) return send(res, 200, await fs.readFile(path.join(ROOT, guideFile)), MIME['.html']);
    if (url.pathname === '/zotero/updates.json') {
      return send(res, 200, { addons: { 'focus-reader-bridge@local': { updates: [] } } });
    }
    // 笔记里的图片（文件名随机，只读）
    if (url.pathname.startsWith('/notes-assets/') && req.method === 'GET') {
      const file = notes.assetPath(url.pathname.slice('/notes-assets/'.length));
      const st = file && (await fs.stat(file).catch(() => null));
      if (!st) return fail(res, 404, 'not found');
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      // 录音要支持分段读取（iPhone 的 Safari 播放音频必须）
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (range) {
        const start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2] || 0));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
        if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
        res.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes', 'cache-control': 'max-age=31536000, immutable' });
        fss.createReadStream(file, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'accept-ranges': 'bytes', 'cache-control': 'max-age=31536000, immutable' });
      fss.createReadStream(file).pipe(res);
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      if (req.headers['x-reader-token'] !== TOKEN) return fail(res, 401, 'invalid token');
      return await handleApi(req, res, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'method not allowed');
    await serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) fail(res, e.status || 500, e.message || 'server error');
    else res.end();
  }
}

const server = http.createServer((req, res) => handleRequest(req, res));

// 手机端入口：没配对的只能看到配对页；配对过的和电脑上一样用（少数只在电脑上有意义的操作除外）
const REMOTE_BLOCKED = /^\/api\/(config|login|mobile\/|open-voice-settings|pick-file|pick-save|reveal|ocr|tts)/;
function handleRemote(req, res) { return withLang(langOf(req), () => handleRemote0(req, res)); }
async function handleRemote0(req, res) {
  try {
    const url = new URL(req.url, 'https://phone');
    if (url.pathname === '/m/pair') {
      if (req.method === 'GET') return send(res, 200, pairPage(url.searchParams.get('code') || ''), MIME['.html']);
      if (req.method === 'POST') {
        try {
          const b = await readJSONBody(req);
          const r = await mobile.pair(b.code, b.name);
          res.setHeader('set-cookie', `fr_dev=${r.secret}; Path=/; Max-Age=${3 * 365 * 86400}; HttpOnly; SameSite=Strict${mobile.secure ? '; Secure' : ''}`);
          return send(res, 200, { ok: true, device: r.device });
        } catch (e) { return fail(res, e.status || 500, e.message); }
      }
    }
    if (!mobile.check(req)) {
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) { res.writeHead(302, { location: '/m/pair' }); return res.end(); }
      return fail(res, 401, __('这台手机还没有配对'));
    }
    if (url.pathname === '/' || url.pathname === '/m') { res.writeHead(302, { location: '/m/' }); return res.end(); }
    if (REMOTE_BLOCKED.test(url.pathname)) return fail(res, 403, __('这个操作只能在电脑上做'));
    return handleRequest(req, res, { remote: true });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) fail(res, 500, e.message);
  }
}

server.listen(PORT, HOST, () => {
  console.log(`Focus Reader 已启动：http://${HOST}:${PORT}/`);
  mobile.load().then(() => { if (mobile.enabled) return mobile.start(handleRemote).then(() => mobile.status()).then((st) => console.log(`手机端：${st.urls[0] || '（没有局域网地址）'}${st.error ? `（${st.error}）` : ''}`)); }).catch((e) => console.warn('手机端启动失败', e.message));
});
