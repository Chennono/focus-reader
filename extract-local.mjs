// 从上传的文件里取文字（问 AI 上传本地文件用）：Word / PowerPoint / Excel / OpenDocument / EPUB / RTF / HTML。
// PDF 和纯文本在浏览器里直接读，不经过这里。不依赖第三方库：自己读 zip 目录，用 zlib 解压。
import zlib from 'node:zlib';

import { t as __ } from './i18n-server.mjs';
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// ---------- 最小的 zip 读取 ----------
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw bad(__('文件已损坏，或者不是这种格式'));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    files.set(name, () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + csize);
      if (method === 0) return raw.toString('utf8');
      if (method === 8) return zlib.inflateRawSync(raw).toString('utf8');
      throw bad(__('不支持这种压缩方式'));
    });
  }
  return files;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m));
const tidy = (s) => s.replace(/\r\n?/g, '\n').replace(/ +/g, ' ').replace(/ *\t */g, '\t').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const byNum = (a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1] || 0) - Number(/(\d+)\.xml$/.exec(b)?.[1] || 0);

function docx(files) {
  const read = (n) => files.get(n)?.() || '';
  const part = (xml) => decode(xml
    .replace(/<\/w:p>\s*<\/w:tc>/g, '</w:tc>').replace(/<w:tab\/>/g, '\t').replace(/<w:(br|cr)\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n').replace(/<\/w:tc>/g, '\t').replace(/<\/w:tr>/g, '\n')
    .replace(/<w:delText[^>]*>[\s\S]*?<\/w:delText>/g, '') // 修订里删掉的字
    .replace(/<[^>]+>/g, ''));
  const notes = ['word/footnotes.xml', 'word/endnotes.xml'].map((n) => part(read(n))).filter((t) => t.trim()).join('\n');
  return tidy(part(read('word/document.xml')) + (notes.trim() ? __`\n\n【脚注 / 尾注】\n${notes}` : ''));
}
function pptx(files) {
  const slides = [...files.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort(byNum);
  return tidy(slides.map((n, i) => __`[第${i + 1}页幻灯片]\n${decode(files.get(n)().replace(/<\/a:p>/g, '\n').replace(/<a:br\/>/g, '\n').replace(/<[^>]+>/g, ''))}`).join('\n\n'));
}
function xlsx(files) {
  const shared = [];
  const ss = files.get('xl/sharedStrings.xml')?.() || '';
  for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(decode(m[1].replace(/<rPh[\s\S]*?<\/rPh>/g, '').replace(/<[^>]+>/g, '')));
  const wb = files.get('xl/workbook.xml')?.() || '';
  const names = [...wb.matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => decode(m[1]));
  const sheets = [...files.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort(byNum);
  return tidy(sheets.map((n, i) => {
    const rows = [...files.get(n)().matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((r) => [...r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
      const t = /t="(\w+)"/.exec(c[1])?.[1], v = /<v>([\s\S]*?)<\/v>/.exec(c[2] || '')?.[1];
      if (t === 's') return shared[Number(v)] ?? '';
      if (t === 'inlineStr') return decode((c[2] || '').replace(/<[^>]+>/g, ''));
      return v != null ? decode(v) : '';
    }).join('\t'));
    return __`[工作表 ${names[i] || i + 1}]\n${rows.join('\n')}`;
  }).join('\n\n'));
}
const html = (s) => tidy(decode(String(s)
  .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h\d|li|tr|section|blockquote)>/gi, '\n').replace(/<\/t[dh]>/gi, '\t')
  .replace(/<[^>]+>/g, '')));
function odf(files) {
  return tidy(decode((files.get('content.xml')?.() || '')
    .replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n').replace(/<text:s(?: text:c="(\d+)")?\/>/g, (m, n) => ' '.repeat(Number(n || 1)))
    .replace(/<\/text:(p|h)>/g, '\n').replace(/<\/table:table-cell>/g, '\t').replace(/<\/table:table-row>/g, '\n')
    .replace(/<[^>]+>/g, '')));
}
function epub(files) {
  const container = files.get('META-INF/container.xml')?.() || '';
  const opfPath = /full-path="([^"]+)"/.exec(container)?.[1];
  const opf = opfPath ? files.get(opfPath)?.() || '' : '';
  const base = opfPath ? opfPath.replace(/[^/]*$/, '') : '';
  const items = new Map([...opf.matchAll(/<item\b[^>]*>/g)].map((m) => [/id="([^"]+)"/.exec(m[0])?.[1], /href="([^"]+)"/.exec(m[0])?.[1]]));
  let order = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)].map((m) => base + decodeURIComponent(items.get(m[1]) || ''));
  if (!order.length) order = [...files.keys()].filter((n) => /\.x?html?$/i.test(n)).sort();
  return tidy(order.filter((n) => files.has(n)).map((n) => html(files.get(n)())).join('\n\n'));
}
function rtf(s) {
  return tidy(s
    .replace(/\\'([0-9a-f]{2})/gi, (m, x) => String.fromCharCode(parseInt(x, 16)))
    .replace(/\\u(-?\d+)\??/g, (m, n) => String.fromCharCode((Number(n) + 65536) % 65536))
    .replace(/\{\\\*[^{}]*\}/g, '').replace(/\{\\(fonttbl|colortbl|stylesheet|info)[\s\S]*?\}\s*\}/g, '')
    .replace(/\\(par|line)\b ?/g, '\n').replace(/\\tab\b ?/g, '\t')
    .replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, ''));
}

// 返回 { text }；name 用来判断格式
export function extractText(name, buf) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  let text;
  if (ext === 'docx' || ext === 'docm' || ext === 'dotx') text = docx(unzip(buf));
  else if (ext === 'pptx' || ext === 'ppsx') text = pptx(unzip(buf));
  else if (ext === 'xlsx' || ext === 'xlsm') text = xlsx(unzip(buf));
  else if (ext === 'odt' || ext === 'odp' || ext === 'ods') text = odf(unzip(buf));
  else if (ext === 'epub') text = epub(unzip(buf));
  else if (ext === 'rtf') text = rtf(buf.toString('latin1'));
  else if (ext === 'html' || ext === 'htm' || ext === 'xhtml') text = html(buf.toString('utf8'));
  else if (ext === 'doc' || ext === 'ppt' || ext === 'xls') throw bad(__`旧版 .${ext} 格式读不了，请在 Word / PowerPoint / Excel 里另存为 .${ext}x 再上传`, 415);
  else throw bad(__`不支持 .${ext} 文件`, 415);
  if (!text.trim()) throw bad(__('这个文件里没有读到文字'));
  return { text };
}
