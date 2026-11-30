// Smoke test: checks that every source file parses, the translation files are complete, and that the
// server starts with an empty data folder and answers its main requests (page, guides, API, a PDF
// round trip, citation formatting). Uses a temporary data folder and its own port, so it never
// touches your real data or a running reader.  Run: node tools/smoke-test.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
let failed = 0;
const pass = (name) => console.log(`  ok   ${name}`);
const fail = (name, err) => { failed++; console.log(`  FAIL ${name}: ${err}`); };
async function check(name, fn) {
  try { await fn(); pass(name); } catch (e) { fail(name, e?.message || e); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// 1. Every JS / MJS file parses
console.log('Syntax');
const skip = new Set(['node_modules', 'data', '.git']);
const sources = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(mjs|js|cjs)$/.test(e.name)) sources.push(p);
  }
})(ROOT);
const bad = sources.filter((f) => spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' }).status !== 0);
if (bad.length) fail(`${bad.length} file(s) do not parse`, bad.map((f) => path.relative(ROOT, f)).join(', '));
else pass(`${sources.length} files parse`);

// PowerShell treats curly single quotes (‘ ’) as quote marks, so one inside a string breaks the script
const winDir = path.join(ROOT, 'tools/windows');
const psBad = (fs.existsSync(winDir) ? fs.readdirSync(winDir) : []).filter((f) => f.endsWith('.ps1'))
  .flatMap((f) => fs.readFileSync(path.join(ROOT, 'tools/windows', f), 'utf8').split('\n').map((l, i) => [f, i + 1, l]))
  .filter(([, , l]) => /[\u2018\u2019\u201A\u201B]/.test(l));
if (psBad.length) fail('curly single quotes in PowerShell scripts', psBad.map(([f, n]) => `${f}:${n}`).join(', '));
else pass('PowerShell scripts have no curly single quotes');

// 2. Translations: same keys in English and French, every value a string, placeholders kept
//    (an empty string is a deliberate blank, e.g. “第 [n] 页” → “p. [n]”)
console.log('Translations');
await check('en.json and fr.json match', () => {
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/i18n/en.json'), 'utf8'));
  const fr = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/i18n/fr.json'), 'utf8'));
  const onlyEn = Object.keys(en).filter((k) => !(k in fr)), onlyFr = Object.keys(fr).filter((k) => !(k in en));
  assert(!onlyEn.length && !onlyFr.length, `keys missing in fr: ${onlyEn.slice(0, 5)}; missing in en: ${onlyFr.slice(0, 5)}`);
  const holes = (s) => (s.match(/\{\d+\}/g) || []).sort().join();
  for (const [k, v] of Object.entries(en)) {
    for (const [lang, t] of [['en', v], ['fr', fr[k]]]) {
      assert(typeof t === 'string', `missing ${lang} translation for “${k}”`);
      assert(t === '' || holes(t) === holes(k), `${lang} translation of “${k}” has different {n} placeholders`);
    }
  }
});

// 3. The server starts with an empty data folder
console.log('Server');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-reader-test-'));
const server = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), MOBILE_PORT: String(PORT + 1), FOCUS_READER_DATA: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (d) => { log += d; });
server.stderr.on('data', (d) => { log += d; });

try {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    up = await fetch(`${BASE}/`).then((r) => r.ok, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 200));
  }
  if (!up) throw new Error(`server did not start within 20 s\n${log}`);
  pass('server starts');

  const token = fs.readFileSync(path.join(dataDir, 'token.txt'), 'utf8').trim();
  const api = (p, opts = {}) => fetch(BASE + p, { ...opts, headers: { 'x-reader-token': token, 'content-type': 'application/json', ...(opts.headers || {}) } });

  await check('main page', async () => {
    const html = await (await fetch(`${BASE}/`)).text();
    assert(html.includes('<script'), 'no scripts in index.html');
  });
  await check('phone page', async () => assert((await fetch(`${BASE}/m/`)).ok, 'GET /m/ failed'));
  for (const lang of ['zh', 'en', 'fr']) {
    await check(`guide (${lang})`, async () => {
      const r = await fetch(`${BASE}/guide?lang=${lang}`);
      assert(r.ok, `status ${r.status}`);
      assert((await r.text()).includes('</html>'), 'incomplete page');
    });
  }
  await check('API refuses requests without the token', async () => {
    assert((await fetch(`${BASE}/api/status`)).status === 401, 'expected 401');
  });
  await check('API status', async () => {
    const r = await api('/api/status');
    assert(r.ok, `status ${r.status}`);
    assert((await r.json()).config, 'no config in response');
  });
  await check('server messages follow the interface language', async () => {
    const r = await api('/api/file?path=x.txt', { headers: { 'x-reader-lang': 'en' } });
    const { error } = await r.json();
    assert(r.status === 400 && /^[\x00-\x7F]+$/.test(error), `expected an English error, got: ${error}`);
  });
  await check('PDF read and write', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    doc.addPage().drawText('Focus Reader smoke test');
    const file = path.join(dataDir, 'test paper é.pdf');
    fs.writeFileSync(file, await doc.save());
    const r = await api(`/api/file?path=${encodeURIComponent(file)}`);
    assert(r.ok, `GET status ${r.status}`);
    const bytes = Buffer.from(await r.arrayBuffer());
    assert(bytes.subarray(0, 5).toString() === '%PDF-', 'not a PDF');
    const w = await api(`/api/file?path=${encodeURIComponent(file)}`, { method: 'PUT', body: bytes, headers: { 'content-type': 'application/pdf' } });
    if (!w.ok) throw new Error(`PUT status ${w.status}: ${await w.text()}`);
  });
  await check('citation formatting (APA)', async () => {
    const item = { id: 'menger1999', type: 'article-journal', title: 'Artistic labor markets and careers', author: [{ family: 'Menger', given: 'Pierre-Michel' }], issued: { 'date-parts': [[1999]] }, 'container-title': 'Annual Review of Sociology', volume: '25', page: '541-574' };
    const r = await api('/api/cite/format', { method: 'POST', body: JSON.stringify({ style: 'apa', items: [item] }) });
    if (!r.ok) throw new Error(`status ${r.status}: ${await r.text()}`);
    const text = JSON.stringify(await r.json());
    assert(text.includes('Menger') && text.includes('1999'), 'formatted citation is missing author or year');
  });
} catch (e) {
  fail('server', e.message);
} finally {
  server.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
