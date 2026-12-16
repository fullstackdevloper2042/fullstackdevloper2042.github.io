// Minimal, dependency-free PDF text extractor for the simple PDFs this project handles
// (ReportLab and scripts/build-resume.mjs output: Type1 fonts, ASCII85 and/or Flate or plain content streams).
// It is a QA aid, not a general PDF parser. Binary streams it cannot decode are skipped.
import zlib from 'node:zlib';

const WIN = { 0x80: '€', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x99: '™' };
const decodeByte = (b) => WIN[b] || String.fromCharCode(b);

function a85(buf) {
  let s = buf.toString('latin1').trim();
  if (s.startsWith('<~')) s = s.slice(2);
  if (s.endsWith('~>')) s = s.slice(0, -2);
  s = s.replace(/\s+/g, '');
  const out = []; let group = [];
  const flush = (n) => { let v = 0; for (let i = 0; i < 5; i++) v = v * 85 + ((group[i] === undefined ? 84 : group[i])); const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; out.push(...bytes.slice(0, n - 1)); };
  for (const ch of s) {
    if (ch === 'z' && group.length === 0) { out.push(0, 0, 0, 0); continue; }
    const c = ch.charCodeAt(0) - 33; if (c < 0 || c > 84) throw new Error('bad ascii85');
    group.push(c); if (group.length === 5) { flush(5); group = []; }
  }
  if (group.length) flush(group.length);
  return Buffer.from(out);
}

export function contentStreams(pdf) {
  const d = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
  const s = d.toString('latin1'), out = [];
  const re = /<<((?:(?!endobj)[\s\S])*?)>>\s*stream\r?\n/g; let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length, end = s.indexOf('endstream', start); if (end < 0) break;
    let data = d.subarray(start, end); const dict = m[1];
    try {
      if (/ASCII85Decode/.test(dict)) data = a85(data);
      if (/FlateDecode/.test(dict)) data = zlib.inflateSync(data);
      out.push(data.toString('latin1'));
    } catch { /* not a text content stream */ }
    re.lastIndex = end;
  }
  return out;
}

function literal(str, i) { // str[i] === '(' ; returns [text, nextIndex]
  let depth = 0, out = '';
  for (; i < str.length; i++) {
    const c = str[i];
    if (c === '\\') {
      const n = str[++i];
      if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(str[i + 1])) o += str[++i]; out += decodeByte(parseInt(o, 8)); }
      else out += { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[n] ?? (n === '\n' ? '' : n);
    } else if (c === '(') { if (depth++) out += c; }
    else if (c === ')') { if (--depth === 0) return [out, i + 1]; out += c; }
    else out += decodeByte(c.charCodeAt(0));
  }
  return [out, i];
}

/** Returns the text lines of the document, one per BT..ET block, in content order. */
export function pdfLines(pdf) {
  const lines = [];
  for (const c of contentStreams(pdf)) {
    const re = /BT\b([\s\S]*?)\bET\b/g; let m;
    while ((m = re.exec(c))) {
      const body = m[1]; let text = '';
      for (let i = 0; i < body.length;) { if (body[i] === '(') { const [t, n] = literal(body, i); text += t; i = n; } else i++; }
      if (text) lines.push(text);
    }
  }
  return lines;
}

export const pdfText = (pdf) => pdfLines(pdf).join('\n');
export const normalize = (s) => String(s).replace(/\s+/g, ' ').trim();
export const controlChars = (s) => (s.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g) || []);
export const pdfInfo = (pdf) => { const s = (Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf)).toString('latin1'); const g = (k) => { const m = s.match(new RegExp('/' + k + '\\s*\\(((?:\\\\.|[^\\\\)])*)\\)')); return m ? m[1].replace(/\\(.)/g, '$1') : null; }; return { title: g('Title'), author: g('Author'), lang: (s.match(/\/Lang\s*\(([^)]*)\)/) || [])[1] || null, pages: (s.match(/\/Type\s*\/Page\b(?!s)/g) || []).length }; };
