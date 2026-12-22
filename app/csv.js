/* RFC 4180 CSV parsing for the workbench (browser + Node).
 *
 * Handles quoted fields containing commas, line breaks and escaped quotes
 * (""), CRLF / LF / CR line endings, a UTF-8 byte-order mark, and blank
 * lines. Leading lines starting with "#" are comments. The delimiter is
 * detected from the header line (comma, semicolon or tab, counted outside
 * quotes) unless given. Tested in tests/test_csv_js.py.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OharaCSV = factory();
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* bytes of a file -> text: UTF-16 by its byte-order mark, else UTF-8, else Windows-1252
     (what Excel's plain "CSV" writes in Western locales) */
  function decode(buffer) {
    var b = new Uint8Array(buffer);
    if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder("utf-16le").decode(b);
    if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder("utf-16be").decode(b);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(b); }
    catch (e) { return new TextDecoder("windows-1252").decode(b); }
  }

  function detectDelimiter(text) {
    var counts = { ",": 0, ";": 0, "\t": 0 }, inQ = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (ch === '"') inQ = !inQ;
      else if (!inQ && (ch === "\n" || ch === "\r")) break;
      else if (!inQ && counts.hasOwnProperty(ch)) counts[ch]++;
    }
    var best = ",";
    Object.keys(counts).forEach(function (d) { if (counts[d] > counts[best]) best = d; });
    return best;
  }

  /* drop leading "#" comment lines; returns [text, number of lines dropped] */
  function stripComments(text) {
    var skipped = 0;
    while (/^[ \t]*#/.test(text)) {
      var m = /\r\n|\n|\r/.exec(text);
      text = m ? text.slice(m.index + m[0].length) : "";
      skipped++;
    }
    return [text, skipped];
  }

  /* each row carries the line of the text it ends on (row.line), as Python's csv.reader counts them */
  function parse(text, delimiter) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    text = stripComments(text)[0];
    var d = delimiter || detectDelimiter(text);
    var rows = [], row = [], field = "", i = 0, inQ = false, n = text.length, line = 1;
    while (i < n) {
      var ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        if (ch === "\n" || (ch === "\r" && text[i + 1] !== "\n")) line++;
        field += ch; i++; continue;
      }
      if (ch === '"' && field === "") { inQ = true; i++; continue; }
      if (ch === d) { row.push(field); field = ""; i++; continue; }
      if (ch === "\r" || ch === "\n") {
        row.push(field); field = "";
        row.line = line++; rows.push(row); row = [];
        if (ch === "\r" && text[i + 1] === "\n") i++;
        i++; continue;
      }
      field += ch; i++;
    }
    if (inQ) throw new Error("unterminated quoted field in CSV");
    if (field !== "" || row.length) { row.push(field); row.line = line; rows.push(row); }
    return rows.filter(function (r) {
      return !(r.length === 1 && r[0].trim() === "");
    });
  }

  /* Rows as objects keyed by the (trimmed) header. */
  function parseObjects(text, delimiter) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var sc = stripComments(text), offset = sc[1];
    var rows = parse(sc[0], delimiter);
    if (!rows.length) return { header: [], records: [] };
    // spreadsheets often export empty columns (no name, no values): leave them out
    var keep = rows[0].map(function (h, j) {
      return h.trim() !== "" || rows.some(function (r) { return r[j] !== undefined && r[j].trim() !== ""; }); });
    if (keep.indexOf(false) >= 0) rows = rows.map(function (r) {
      var s = r.filter(function (_, j) { return j >= keep.length || keep[j]; }); s.line = r.line; return s; });
    // SiO\u2082 is SiO2
    var header = rows[0].map(function (h) { return h.trim().replace(/[\u2080-\u2089]/g, function (d) { return d.charCodeAt(0) - 0x2080; }); });
    var seen = {}, dup = [];
    header.forEach(function (h) {
      var k = h.toLowerCase();
      if (k && seen[k] && dup.indexOf(h) < 0) dup.push(h);
      seen[k] = true;
    });
    if (dup.length) throw new Error("column" + (dup.length > 1 ? "s " : " ") + dup.join(", ")
      + (dup.length > 1 ? " appear" : " appears") + " more than once in the header");
    // rows with separators but no values: the empty rows below a spreadsheet's table
    var records = rows.slice(1).filter(function (r) { return r.some(function (v) { return v.trim() !== ""; }); }).map(function (r) {
      var o = { __line: r.line + offset };
      header.forEach(function (h, j) { o[h] = r[j] === undefined ? "" : r[j]; });
      if (r.length > header.length) o.__extra = r.length - header.length;
      return o;
    });
    return { header: header, records: records };
  }

  return { decode: decode, parse: parse, parseObjects: parseObjects, detectDelimiter: detectDelimiter };
}));
