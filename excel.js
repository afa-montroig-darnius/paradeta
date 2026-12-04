// Fa un fitxer d'Excel (.xlsx) amb diverses pestanyes, sense cap llibreria.
// Un .xlsx és un zip amb uns quants XML; aquí el zip es fa sense comprimir (és petit igualment).
//
// Excel.llibre([{ nom: 'Resum', amples: [30, 12], files: [[cel·la, ...], ...] }, ...]) → Blob
// Cel·les: text, número, null (buida), o un objecte:
//   { e: cèntims }  import en euros (es pot sumar a l'Excel)
//   { t: 'text', b: true }  en negreta;  { e: 1250, b: true }  import en negreta
//   { t: 'Títol', h: true }  títol gran
var Excel = (function () {
  'use strict';

  var CRC = (function () {
    var t = [];
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(b) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // zip sense compressió: [{ nom, dades: Uint8Array }] → Uint8Array
  function zip(fitxers) {
    var parts = [], central = [], pos = 0, enc = new TextEncoder();
    function u16(v) { return [v & 0xFF, (v >>> 8) & 0xFF]; }
    function u32(v) { return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]; }
    fitxers.forEach(function (f) {
      var nom = enc.encode(f.nom), d = f.dades, crc = crc32(d);
      var comu = [].concat(u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(d.length), u32(d.length), u16(nom.length), u16(0));
      var cap = new Uint8Array([].concat(u32(0x04034b50), comu));
      parts.push(cap, nom, d);
      central.push(new Uint8Array([].concat(u32(0x02014b50), u16(20), comu, u16(0), u16(0), u16(0), u32(0), u32(pos))), nom);
      pos += cap.length + nom.length + d.length;
    });
    var midaCentral = central.reduce(function (s, x) { return s + x.length; }, 0);
    var fi = new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0), u16(fitxers.length), u16(fitxers.length), u32(midaCentral), u32(pos), u16(0)));
    var tot = parts.concat(central, [fi]), mida = tot.reduce(function (s, x) { return s + x.length; }, 0);
    var out = new Uint8Array(mida), o = 0;
    tot.forEach(function (x) { out.set(x, o); o += x.length; });
    return out;
  }

  function xml(s) {
    return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function col(i) { var s = ''; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }

  // estils: 0 normal, 1 negreta, 2 euros, 3 euros en negreta, 4 títol
  var ESTILS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/></numFmts>' +
    '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' +
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  function cela(v, ref) {
    if (v == null || v === '') return '';
    if (typeof v === 'number') return isFinite(v) ? '<c r="' + ref + '"><v>' + v + '</v></c>' : '';
    if (typeof v === 'object') {
      if (v.e != null) return '<c r="' + ref + '" s="' + (v.b ? 3 : 2) + '"><v>' + (Math.round(v.e) / 100) + '</v></c>';
      if (v.n != null) return '<c r="' + ref + '" s="' + (v.b ? 1 : 0) + '"><v>' + v.n + '</v></c>';
      if (v.t == null || v.t === '') return '';
      return '<c r="' + ref + '" t="inlineStr" s="' + (v.h ? 4 : v.b ? 1 : 0) + '"><is><t xml:space="preserve">' + xml(v.t) + '</t></is></c>';
    }
    return '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + xml(v) + '</t></is></c>';
  }

  function full(f) {
    var cols = (f.amples || []).map(function (a, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + a + '" customWidth="1"/>'; }).join('');
    var files = f.files.map(function (fila, r) {
      return '<row r="' + (r + 1) + '">' + (fila || []).map(function (v, c) { return cela(v, col(c) + (r + 1)); }).join('') + '</row>';
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      (cols ? '<cols>' + cols + '</cols>' : '') + '<sheetData>' + files + '</sheetData></worksheet>';
  }

  // Excel no accepta noms de pestanya amb []:*?/\ ni de més de 31 caràcters
  function nomFull(n) { return String(n).replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 31) || 'Full'; }

  function llibre(fulls) {
    var enc = new TextEncoder(), f = [];
    function afegeix(nom, text) { f.push({ nom: nom, dades: enc.encode(text) }); }
    afegeix('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      fulls.map(function (_, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') +
      '</Types>');
    afegeix('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
    afegeix('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      fulls.map(function (x, i) { return '<sheet name="' + xml(nomFull(x.nom)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') +
      '</sheets></workbook>');
    afegeix('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      fulls.map(function (_, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (fulls.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
    afegeix('xl/styles.xml', ESTILS);
    fulls.forEach(function (x, i) { afegeix('xl/worksheets/sheet' + (i + 1) + '.xml', full(x)); });
    return new Blob([zip(f)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  return { llibre: llibre, zip: zip, crc32: crc32 };
})();
if (typeof module !== 'undefined') module.exports = Excel;
