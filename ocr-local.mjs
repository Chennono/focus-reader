// 扫描版 PDF 的文字识别（OCR），各系统通用：
//   recognize：macOS 用系统自带的 Vision（tools/ocr.js），离线、又快又准；
//              Windows / Linux 用开源的 Tesseract（tesseract.js，在本机运行），第一次识别时下载英、法、中文语言数据（约 9 MB）；
//   cache：识别结果按 PDF 指纹存到 data/ocr/，下次打开同一份 PDF 不用重新识别；
//   embed：把识别出的文字以“隐形文字层”写进 PDF（和 OCRmyPDF、Tesseract 的做法一样），
//          之后在预览、Zotero、Acrobat 里都能搜索、复制，原来的图片不变。不依赖任何系统字体。
// 两种引擎输出同一种格式：{ lines: [{ text, conf, box: [x, y, w, h], words: [{ text, box }] }] }，坐标是相对图片的比例（0–1，原点左上）。
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  PDFDocument, PDFName, PDFBool, PDFHexString, PDFString,
  pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize, setTextMatrix, showText,
  setTextRenderingMode, TextRenderingMode, setCharacterSqueeze,
} from 'pdf-lib';

import { t as __ } from './i18n-server.mjs';
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const VISION_SCRIPT = path.join(ROOT, 'tools', 'ocr.js');
const VISION_LANGS = 'en-US,fr-FR,zh-Hans,de-DE,es-ES';
const TESS_LANGS = ['eng', 'fra', 'chi_sim'];
const MARK = PDFName.of('FocusReaderOCR'); // 已写入文字层的页做个记号，避免重复写入
const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/;

// FOCUS_READER_OCR=tesseract 可以在 Mac 上强制使用 Tesseract（测试用）
export const ocrEngine = () => process.env.FOCUS_READER_OCR || (process.platform === 'darwin' ? 'vision' : 'tesseract');

function pngSize(buf) {
  if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  throw Object.assign(new Error(__('识别用的图片格式不对（需要 PNG）')), { status: 400 });
}

export function createOcr(dataDir) {
  const cacheDir = path.join(dataDir, 'ocr');
  const langDir = path.join(dataDir, 'ocr-lang');
  let queue = Promise.resolve();
  let tess = null, tessIdle = null;

  // ---------- macOS：Vision ----------
  async function visionRecognize(image) {
    const tmp = path.join(os.tmpdir(), `focus-reader-ocr-${process.pid}-${crypto.randomBytes(6).toString('hex')}.png`);
    await fs.writeFile(tmp, image);
    try {
      const out = await new Promise((resolve, reject) => {
        execFile('osascript', ['-l', 'JavaScript', VISION_SCRIPT, tmp, VISION_LANGS], { timeout: 180000, maxBuffer: 32 << 20 }, (err, stdout, stderr) => {
          if (err) return reject(new Error((stderr || err.message).replace(/^.*execution error: /s, '').trim()));
          resolve(stdout);
        });
      });
      return { engine: 'vision', ...JSON.parse(out) };
    } finally {
      fs.rm(tmp, { force: true }).catch(() => {});
    }
  }

  // ---------- Windows / Linux：Tesseract ----------
  async function tesseractWorker() {
    clearTimeout(tessIdle);
    if (!tess) {
      const { createWorker } = require('tesseract.js');
      await fs.mkdir(langDir, { recursive: true });
      // 语言数据第一次用时从网上下载，之后缓存在 data/ocr-lang/
      tess = createWorker(TESS_LANGS, 1, { cachePath: langDir }).then(async (w) => {
        // tesseract.js 默认把整页当成一个文本块（PSM 6），双栏会被并成一行、认错；改成自动版面分析
        await w.setParameters({ tessedit_pageseg_mode: '3' });
        return w;
      });
      tess.catch(() => { tess = null; });
    }
    return tess;
  }

  function releaseLater() {
    clearTimeout(tessIdle);
    // 闲置 5 分钟释放内存
    tessIdle = setTimeout(async () => {
      const w = tess;
      tess = null;
      try { await (await w)?.terminate(); } catch {}
    }, 5 * 60 * 1000);
  }

  async function tesseractRecognize(image) {
    const [W, H] = pngSize(image);
    let worker;
    try { worker = await tesseractWorker(); } catch (e) {
      throw new Error(__`准备文字识别失败（第一次需要联网下载语言数据）：${e.message || e}`);
    }
    try {
      const { data } = await worker.recognize(image, {}, { blocks: true, text: false });
      const box = (b) => [b.x0 / W, b.y0 / H, (b.x1 - b.x0) / W, (b.y1 - b.y0) / H];
      const lines = [];
      for (const block of data.blocks || []) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            const words = (line.words || []).filter((w) => w.text?.trim() && w.confidence > 20);
            if (!words.length) continue;
            // 很短又没把握的“行”多半是污点、图里的碎片
            const chars = words.reduce((n, w) => n + w.text.length, 0);
            if (line.confidence < 50 || (chars <= 3 && line.confidence < 80)) continue;
            // Tesseract 会在每个汉字之间加空格，去掉
            const text = words.map((w) => w.text).join(' ').replace(new RegExp(`(${CJK.source})\\s+(?=${CJK.source})`, 'g'), '$1');
            lines.push({
              text,
              conf: Math.round(line.confidence) / 100,
              box: box(line.bbox),
              words: words.map((w) => ({ text: w.text, box: box(w.bbox) })),
            });
          }
        }
      }
      return { engine: 'tesseract', lines };
    } finally {
      releaseLater();
    }
  }

  // 一次只识别一页，避免同时占满 CPU
  function recognize(image) {
    const engine = ocrEngine();
    const job = queue.then(() => (engine === 'vision' ? visionRecognize(image) : tesseractRecognize(image)));
    queue = job.catch(() => {});
    return job;
  }

  async function info() {
    const engine = ocrEngine();
    const langsReady = engine === 'vision' || TESS_LANGS.every((l) => fss.existsSync(path.join(langDir, `${l}.traineddata`)));
    // Tesseract 在 300 dpi 左右最准（信纸大小约 3300 像素），Vision 2400 像素就够了
    return { engine, name: engine === 'vision' ? __('macOS 文字识别（Vision）') : __('Tesseract（开源）'), langsReady, downloadMB: langsReady ? 0 : 9, targetPx: engine === 'vision' ? 2400 : 3300 };
  }

  // ---------- 缓存 ----------
  const cacheFile = (key) => path.join(cacheDir, `${crypto.createHash('sha1').update(String(key)).digest('hex')}.json`);

  async function getCache(key) {
    try { return JSON.parse(await fs.readFile(cacheFile(key), 'utf8')); } catch { return {}; }
  }

  async function putCache(key, data) {
    await fs.mkdir(cacheDir, { recursive: true });
    const file = cacheFile(key);
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data));
    await fs.rename(tmp, file);
  }

  // ---------- 写进 PDF ----------
  // 用“无字形字体”（GlyphLessFont，Tesseract 生成 PDF 时也这样做）：
  // 编码直接就是 Unicode（Identity-H，两字节一个字），ToUnicode 原样映射，字宽统一 0.5 em。
  // 文字不可见，所以不需要真正的字形，也就不依赖任何系统字体，各系统都一样。
  function glyphLessFont(doc) {
    const ctx = doc.context;
    const ranges = [];
    for (let hi = 0; hi < 256; hi++) {
      const h = hi.toString(16).padStart(2, '0').toUpperCase();
      ranges.push(`<${h}00> <${h}FF> <${h}00>`);
    }
    const blocks = [];
    for (let i = 0; i < ranges.length; i += 100) blocks.push(`${Math.min(100, ranges.length - i)} beginbfrange\n${ranges.slice(i, i + 100).join('\n')}\nendbfrange`);
    const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
${blocks.join('\n')}
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;
    const toUnicode = ctx.register(ctx.flateStream(cmap));
    const descriptor = ctx.register(ctx.obj({
      Type: 'FontDescriptor', FontName: 'GlyphLessFont', Flags: 5, FontBBox: [0, 0, 500, 1000],
      ItalicAngle: 0, Ascent: 1000, Descent: 0, CapHeight: 1000, StemV: 80,
    }));
    const cidFont = ctx.register(ctx.obj({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'GlyphLessFont',
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      FontDescriptor: descriptor, DW: 500,
    }));
    return ctx.register(ctx.obj({
      Type: 'Font', Subtype: 'Type0', BaseFont: 'GlyphLessFont', Encoding: 'Identity-H',
      DescendantFonts: [cidFont], ToUnicode: toUnicode,
    }));
  }

  // 只保留基本多文种平面里的字（每个字正好两个字节）
  const toHex = (text) => [...text].filter((c) => c.codePointAt(0) <= 0xffff)
    .map((c) => c.codePointAt(0).toString(16).padStart(4, '0').toUpperCase()).join('');

  // pages：{ 页码(从 0 开始): [{ str, transform: [a, b, c, d, e, f], width }] }，坐标是 PDF 用户空间
  async function embed(bytes, pages) {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    const fontRef = glyphLessFont(doc);
    const list = doc.getPages();
    let written = 0, skipped = 0;
    for (const [k, items] of Object.entries(pages || {})) {
      const page = list[Number(k)];
      if (!page || !Array.isArray(items) || !items.length) continue;
      if (page.node.get(MARK)) { skipped++; continue; }
      const fontName = page.node.newFontDictionary('FROCR', fontRef);
      // 文字渲染模式 3 = 不可见：不改变页面外观，但能被搜索、选中、复制
      const ops = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
      for (const it of items) {
        const text = String(it?.str || '').replace(/[\u0000-\u001f\u2028\u2029]/g, ' ').trim();
        const t = it?.transform;
        if (!text || !Array.isArray(t) || t.length !== 6 || !t.every(Number.isFinite)) continue;
        const [a, b, c, d, e, f] = t;
        const size = Math.hypot(c, d);
        const hex = toHex(text);
        if (size < 0.5 || !hex) continue;
        const natural = (hex.length / 4) * 0.5 * size; // 每个字 0.5 em
        // 水平缩放到识别框的宽度，选区和高亮才能对齐
        const squeeze = it.width > 0 ? Math.min(2000, Math.max(1, (it.width / natural) * 100)) : 100;
        const n = Math.hypot(a, b) || 1, m = size;
        ops.push(
          setFontAndSize(fontName, size),
          setCharacterSqueeze(squeeze),
          setTextMatrix(a / n, b / n, c / m, d / m, e, f),
          showText(PDFHexString.of(hex)),
        );
      }
      ops.push(endText(), popGraphicsState());
      page.pushOperators(...ops);
      page.node.set(MARK, PDFBool.True);
      written++;
    }
    return { bytes: await doc.save({ useObjectStreams: false }), written, skipped };
  }

  return { recognize, info, getCache, putCache, embed };
}
