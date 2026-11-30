// 用 pdf-lib 读写 PDF 里的标注（Highlight / Underline / Text），写入真正的 PDF 注释对象，
// 其他阅读器（Preview、Acrobat、Zotero）都能看到并编辑。
import { stableKey, isZoteroKey, rgbToHex, hexToRgb } from './util.js';

const { PDFDocument, PDFName, PDFString, PDFHexString, PDFArray, PDFDict, PDFNumber } = window.PDFLib;
const SUBTYPES = { '/Highlight': 'highlight', '/Underline': 'underline', '/Text': 'note' };
const LOAD_OPTS = { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false };

const num = (o) => (o instanceof PDFNumber ? o.asNumber() : Number(o?.toString?.()));

function text(dict, key) {
  const v = dict.lookup(PDFName.of(key));
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : '';
}

function parseAnnot(dict, subtype, page) {
  const type = SUBTYPES[subtype];
  const rects = [];
  const quads = dict.lookup(PDFName.of('QuadPoints'));
  if (quads instanceof PDFArray && type !== 'note') {
    const v = quads.asArray().map(num);
    for (let i = 0; i + 7 < v.length; i += 8) {
      const xs = [v[i], v[i + 2], v[i + 4], v[i + 6]], ys = [v[i + 1], v[i + 3], v[i + 5], v[i + 7]];
      rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    }
  }
  if (!rects.length) {
    const r = dict.lookup(PDFName.of('Rect'));
    if (!(r instanceof PDFArray)) return null;
    const [a, b, c, d] = r.asArray().map(num);
    rects.push([Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)]);
  }
  let color = '#ffd400';
  const c = dict.lookup(PDFName.of('C'));
  if (c instanceof PDFArray && c.size() >= 3) {
    const [r, g, b] = c.asArray().map(num);
    color = rgbToHex(r * 255, g * 255, b * 255);
  }
  const nm = text(dict, 'NM');
  const now = new Date().toISOString();
  return {
    id: isZoteroKey(nm) ? nm : stableKey(nm || `${page}:${type}:${rects[0].map((v) => v.toFixed(1)).join(',')}`),
    type,
    page,
    rects,
    color,
    text: '',
    comment: text(dict, 'Contents'),
    author: text(dict, 'T'),
    created: now,
    modified: now,
    origin: 'pdf',
  };
}

// 去掉文档里的高亮/下划线/便签（及其弹出框），返回被移除的标注
function stripMarkup(doc) {
  const found = [];
  doc.getPages().forEach((page, pi) => {
    const annots = page.node.Annots();
    if (!annots) return;
    const removed = new Set();
    const keep = [];
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      let dict;
      try { dict = annots.lookup(i); } catch { keep.push(ref); continue; }
      const st = dict instanceof PDFDict ? dict.lookup(PDFName.of('Subtype'))?.toString() : null;
      if (st && SUBTYPES[st]) {
        const a = parseAnnot(dict, st, pi);
        if (a) { found.push(a); removed.add(ref); continue; }
      }
      keep.push(ref);
    }
    if (!removed.size) return;
    const final = keep.filter((ref) => {
      try {
        const d = doc.context.lookup(ref);
        return !(d instanceof PDFDict && d.lookup(PDFName.of('Subtype'))?.toString() === '/Popup' && removed.has(d.get(PDFName.of('Parent'))));
      } catch { return true; }
    });
    page.node.set(PDFName.of('Annots'), doc.context.obj(final));
  });
  return found;
}

// 打开时：读出已嵌入的标注；若有，则另存一份去掉标注的副本用于渲染，避免与图层重复显示
export async function readEmbedded(bytes) {
  let doc;
  try { doc = await PDFDocument.load(bytes, LOAD_OPTS); } catch (e) {
    console.warn('pdf-lib 无法解析，跳过嵌入标注', e);
    return { annotations: [], renderBytes: null };
  }
  const annotations = stripMarkup(doc);
  if (!annotations.length) return { annotations, renderBytes: null };
  try {
    return { annotations, renderBytes: await doc.save({ useObjectStreams: false }) };
  } catch (e) {
    console.warn(e);
    return { annotations, renderBytes: null };
  }
}

const f = (n) => Number(n.toFixed(2));

function pdfDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

function appearance(ctx, a, bbox, [r, g, b]) {
  const col = `${f(r)} ${f(g)} ${f(b)}`;
  let ops, box = bbox, res;
  if (a.type === 'highlight') {
    ops = `/GS0 gs ${col} rg ` + a.rects.map(([x1, y1, x2, y2]) => `${f(x1)} ${f(y1)} ${f(x2 - x1)} ${f(y2 - y1)} re`).join(' ') + ' f';
    res = { ExtGState: { GS0: { Type: 'ExtGState', BM: 'Multiply', CA: 1, ca: 1 } } };
  } else if (a.type === 'underline') {
    ops = `${col} RG ` + a.rects.map(([x1, y1, x2, y2]) => {
      const w = Math.max(0.6, (y2 - y1) * 0.07);
      return `${f(w)} w ${f(x1)} ${f(y1 + w)} m ${f(x2)} ${f(y1 + w)} l S`;
    }).join(' ');
  } else {
    box = [0, 0, 20, 20];
    ops = `${col} rg 0.35 0.35 0.35 RG 0.6 w 1.5 1.5 17 17 re B 0.25 0.25 0.25 RG 1 w 5 14 m 15 14 l S 5 10.5 m 15 10.5 l S 5 7 m 11 7 l S`;
  }
  const stream = ctx.stream(ops, { Type: 'XObject', Subtype: 'Form', BBox: box, ...(res ? { Resources: res } : {}) });
  return ctx.register(stream);
}

function buildAnnot(doc, a, author) {
  const ctx = doc.context;
  const rgb = hexToRgb(a.color).map((v) => v / 255);
  const xs = a.rects.flatMap((r) => [r[0], r[2]]), ys = a.rects.flatMap((r) => [r[1], r[3]]);
  let bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(f);
  if (a.type === 'note') bbox = [f(bbox[0]), f(bbox[3] - 20), f(bbox[0] + 20), f(bbox[3])];
  const date = pdfDate(new Date(a.modified || Date.now()));
  const dict = {
    Type: 'Annot',
    Subtype: a.type === 'highlight' ? 'Highlight' : a.type === 'underline' ? 'Underline' : 'Text',
    Rect: bbox,
    F: 4,
    C: rgb.map((v) => Number(v.toFixed(4))),
    NM: PDFString.of(a.id),
    M: PDFString.of(date),
    CreationDate: PDFString.of(pdfDate(new Date(a.created || Date.now()))),
    T: PDFHexString.fromText(a.author || author || 'Focus Reader'),
    Contents: PDFHexString.fromText(a.comment || ''),
    AP: { N: appearance(ctx, a, bbox, rgb) },
  };
  if (a.type === 'note') Object.assign(dict, { Name: 'Comment', Open: false });
  else dict.QuadPoints = a.rects.flatMap(([x1, y1, x2, y2]) => [x1, y2, x2, y2, x1, y1, x2, y1]).map(f);
  return ctx.register(ctx.obj(dict));
}

// 保存：在原始字节上去掉旧的标注，写入当前全部标注
export async function writeAnnotations(bytes, annotations, { author } = {}) {
  const doc = await PDFDocument.load(bytes, LOAD_OPTS);
  stripMarkup(doc);
  const pages = doc.getPages();
  for (const a of annotations) {
    const page = pages[a.page];
    if (!page || !a.rects?.length) continue;
    const ref = buildAnnot(doc, a, author);
    let annots = page.node.Annots();
    if (!annots) {
      annots = doc.context.obj([]);
      page.node.set(PDFName.of('Annots'), annots);
    }
    annots.push(ref);
  }
  return doc.save({ useObjectStreams: false });
}
