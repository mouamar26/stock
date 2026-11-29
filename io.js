/* Excel (.xlsx) / CSV reading and writing, without any outside library.
   Reading .xlsx needs DecompressionStream (Chrome/Edge 103+, Safari 16.4+). */
(function (root) {
'use strict';

/* ---------- hash (stable ids, same result on every device) ---------- */
function hash(str) {
  var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (var i = 0; i < str.length; i++) { var c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/* ---------- CRC32 for zip ---------- */
var CRC = (function () { var t = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { var c = 0xFFFFFFFF; for (var i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

/* ---------- zip reader ---------- */
function u16(b, o) { return b[o] | (b[o + 1] << 8); }
function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('nodecomp'));
  var ds = new DecompressionStream('deflate-raw');
  var stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Response(stream).arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
}
function unzip(buf) {
  var b = new Uint8Array(buf), eocd = -1;
  for (var i = b.length - 22; i >= Math.max(0, b.length - 66000); i--) { if (u32(b, i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) throw new Error('zip');
  var count = u16(b, eocd + 10), off = u32(b, eocd + 16), files = {};
  for (var n = 0; n < count; n++) {
    if (u32(b, off) !== 0x02014b50) throw new Error('zip');
    var method = u16(b, off + 10), csize = u32(b, off + 20), nlen = u16(b, off + 28), xlen = u16(b, off + 30), clen = u16(b, off + 32), loff = u32(b, off + 42);
    var name = new TextDecoder().decode(b.subarray(off + 46, off + 46 + nlen));
    var start = loff + 30 + u16(b, loff + 26) + u16(b, loff + 28);
    files[name] = { method: method, data: b.subarray(start, start + csize) };
    off += 46 + nlen + xlen + clen;
  }
  return {
    has: function (n) { return !!files[n]; },
    text: function (n) {
      var f = files[n]; if (!f) return Promise.resolve(null);
      var p = f.method === 0 ? Promise.resolve(f.data) : f.method === 8 ? inflateRaw(f.data) : Promise.reject(new Error('zipmethod'));
      return p.then(function (u) { return new TextDecoder('utf-8').decode(u); });
    }
  };
}

/* ---------- xlsx reader: first sheet -> array of rows (arrays of strings) ---------- */
function xml(s) { return new DOMParser().parseFromString(s, 'application/xml'); }
function els(node, tag) { return Array.prototype.slice.call(node.getElementsByTagNameNS('*', tag)); }
function colIndex(ref) { var m = /^([A-Z]+)/.exec(ref || ''), n = 0; if (!m) return -1; for (var i = 0; i < m[1].length; i++) n = n * 26 + m[1].charCodeAt(i) - 64; return n - 1; }
function readXlsx(buf) {
  var z = unzip(buf);
  return Promise.all([z.text('xl/workbook.xml'), z.text('xl/_rels/workbook.xml.rels'), z.text('xl/sharedStrings.xml')]).then(function (r) {
    var path = 'xl/worksheets/sheet1.xml';
    if (r[0] && r[1]) {
      var sh = els(xml(r[0]), 'sheet')[0];
      var rid = sh && (sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sh.getAttribute('r:id'));
      els(xml(r[1]), 'Relationship').forEach(function (x) {
        if (x.getAttribute('Id') === rid) { var tg = x.getAttribute('Target'); path = tg.charAt(0) === '/' ? tg.slice(1) : 'xl/' + tg.replace(/^\.\//, ''); }
      });
    }
    var shared = r[2] ? els(xml(r[2]), 'si').map(function (si) { return els(si, 't').filter(function (t) { return !t.parentNode || t.parentNode.localName !== 'rPh'; }).map(function (t) { return t.textContent; }).join(''); }) : [];
    return z.text(path).then(function (s) {
      if (s == null) throw new Error('nosheet');
      var rows = [];
      els(xml(s), 'row').forEach(function (rw, ri) {
        var rn = Number(rw.getAttribute('r')) || (ri + 1), row = [];
        els(rw, 'c').forEach(function (c, ci) {
          var idx = colIndex(c.getAttribute('r')); if (idx < 0) idx = ci;
          var type = c.getAttribute('t'), v = els(c, 'v')[0], val = '';
          if (type === 's') val = shared[Number(v && v.textContent)] || '';
          else if (type === 'inlineStr') val = els(c, 't').map(function (t) { return t.textContent; }).join('');
          else if (type === 'b') val = v && v.textContent === '1' ? 'TRUE' : 'FALSE';
          else val = v ? v.textContent : '';
          row[idx] = val;
        });
        for (var k = 0; k < row.length; k++) if (row[k] == null) row[k] = '';
        rows[rn - 1] = row;
      });
      for (var k = 0; k < rows.length; k++) if (!rows[k]) rows[k] = [];
      return rows;
    });
  });
}

/* ---------- CSV reader ---------- */
function decodeText(buf) {
  var b = new Uint8Array(buf);
  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b);
  var s = new TextDecoder('utf-8').decode(b);
  if (s.indexOf('�') >= 0) { try { s = new TextDecoder('windows-1256').decode(b); } catch (e) {} }
  return s.replace(/^﻿/, '');
}
function parseCsv(s) {
  s = s.replace(/^sep=.\r?\n/i, '');
  var first = s.split(/\r?\n/)[0] || '', cand = [';', ',', '\t'], d = ',', best = -1;
  cand.forEach(function (c) { var n = first.split(c).length; if (n > best) { best = n; d = c; } });
  var rows = [], row = [], cell = '', q = false;
  for (var i = 0; i < s.length; i++) {
    var ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === d) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/* file -> Promise<{rows, hash}> */
function readTable(file) {
  return file.arrayBuffer().then(function (buf) {
    var b = new Uint8Array(buf), fh = hash(String(b.length) + ':' + Array.prototype.slice.call(b, 0, 4096).join(',') + ':' + Array.prototype.slice.call(b, -4096).join(','));
    var p;
    if (b[0] === 0x50 && b[1] === 0x4B) p = readXlsx(buf);
    else if (b[0] === 0xD0 && b[1] === 0xCF) return Promise.reject(new Error('xls'));
    else p = Promise.resolve(parseCsv(decodeText(buf)));
    return p.then(function (rows) { return { rows: rows.map(function (r) { return r.map(function (c) { return String(c == null ? '' : c).trim(); }); }), hash: fh }; });
  });
}

/* ---------- xlsx writer (stored zip, no compression) ---------- */
function xe(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''); }
function colName(i) { var s = ''; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
function sheetXml(rows, rtl) {
  var widths = [];
  rows.forEach(function (r) { r.forEach(function (v, i) { var l = String(v == null ? '' : v).length; widths[i] = Math.min(60, Math.max(widths[i] || 8, l + 2)); }); });
  var cols = widths.length ? '<cols>' + widths.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') + '</cols>' : '';
  var body = rows.map(function (r, ri) {
    return '<row r="' + (ri + 1) + '">' + r.map(function (v, ci) {
      var ref = colName(ci) + (ri + 1);
      if (v == null || v === '') return '';
      if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"' + (ri === 0 ? ' s="1"' : '') + '><v>' + v + '</v></c>';
      return '<c r="' + ref + '" t="inlineStr"' + (ri === 0 ? ' s="1"' : '') + '><is><t xml:space="preserve">' + xe(v) + '</t></is></c>';
    }).join('') + '</row>';
  }).join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"' + (rtl ? ' rightToLeft="1"' : '') + '><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' + cols + '<sheetData>' + body + '</sheetData></worksheet>';
}
function zipStore(files) {
  var enc = new TextEncoder(), parts = [], central = [], off = 0;
  files.forEach(function (f) {
    var name = enc.encode(f.name), data = enc.encode(f.data), crc = crc32(data);
    var lh = new Uint8Array(30 + name.length), dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); dv.setUint16(8, 0, true);
    dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true); dv.setUint16(26, name.length, true);
    lh.set(name, 30);
    var ch = new Uint8Array(46 + name.length), cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, name.length, true); cv.setUint32(42, off, true);
    ch.set(name, 46);
    parts.push(lh, data); central.push(ch); off += lh.length + data.length;
  });
  var csize = central.reduce(function (a, c) { return a + c.length; }, 0), end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, csize, true); ev.setUint32(16, off, true);
  var all = parts.concat(central, [end]), total = all.reduce(function (a, c) { return a + c.length; }, 0), out = new Uint8Array(total), p = 0;
  all.forEach(function (c) { out.set(c, p); p += c.length; });
  return out;
}
/* sheets: [{ name, rows, rtl }] -> Uint8Array */
function writeXlsx(sheets) {
  var files = [
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheets.map(function (s, i) { return '<sheet name="' + xe(String(s.name || 'Sheet' + (i + 1)).replace(/[\\\/?*\[\]:]/g, ' ').slice(0, 31)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') + '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/styles.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' }
  ];
  sheets.forEach(function (s, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: sheetXml(s.rows, s.rtl) }); });
  return zipStore(files);
}

root.IO = { hash: hash, readTable: readTable, readXlsx: readXlsx, parseCsv: parseCsv, writeXlsx: writeXlsx, unzip: unzip };
})(typeof window !== 'undefined' ? window : globalThis);
