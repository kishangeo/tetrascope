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

  function plain(h) {                      // SiO\u2082 is SiO2
    return String(h === undefined ? "" : h).trim().replace(/[\u2080-\u2089]/g, function (d) { return d.charCodeAt(0) - 0x2080; });
  }
  /* Where the oxide names of a table are: {row: i} for a header row (two or more names), {col: j} for a
     table with one sample per column (three or more names down one of the first columns), or null. */
  function layout(rows, isOxide) {
    var i, j, n;
    for (i = 0; i < Math.min(rows.length, 60); i++) if (rows[i].filter(function (c) { return isOxide(plain(c)); }).length > 1) return { row: i };
    for (j = 0; j < 3; j++) {
      n = rows.slice(0, 200).filter(function (r) { return r.length > j + 1 && isOxide(plain(r[j])); }).length;
      if (n > 2) return { col: j };
    }
    return null;
  }
  var UNIT = /^[(\[]?(wt\.?[ -]?%|wt\.? ?percent|mass ?%|weight ?%|%|ppm|ppb|\u00b5g\/g|\u03bcg\/g|mg\/kg)[)\]]?$/i;
  var ERROR_NAME = /^\(?(\u00b1 ?|\+\/- ?)?([12] ?(s|\u03c3|sigma|sd|s\.d\.|se|s\.e\.)|\u03c3|sd|s\.d\.|st\.? ?dev\.?|stdev|std|error|err\.?)\)?$|^(\u00b1|\+\/-)$/i;
  /* named like an uncertainty, and the oxides (names[i] of r[i]) add up to too little for an analysis */
  function isError(name, r, names, isOxide) {
    return ERROR_NAME.test(String(name || "").trim()) && r.reduce(function (s, v, i) {
      return s + (isOxide(plain(names[i])) && parseFloat(String(v).replace(",", ".")) || 0); }, 0) < 20;
  }
  /* Tables as published: titles above the header, samples in columns, a row of units, error columns that
     all have the same name. isLabel(name) tells which row of a turned table holds the sample names. */
  function arrange(rows, isOxide, isLabel) {
    var at = layout(rows, isOxide), turned = false, errors = 0, out;
    if (!at) return { rows: rows, turned: false, errors: 0 };
    if (at.row !== undefined) out = rows.slice(at.row);
    else {
      turned = true;
      var j = at.col, body = rows.filter(function (r) { return r.slice(j + 1).some(function (c) { return c.trim() !== "" && !/^\W?(wt|mass|weight)?[. -]*%\W?$/i.test(c.trim()); }); });   // no title, no row of "wt%"
      var first = 0; while (!isOxide(plain(body[first][j]))) first++;
      var names = body.map(function (r, i) { return plain(r[j]) || (i < first ? "" : "row " + r.line); }), lab = -1;
      names.forEach(function (h, i) { if (lab < 0 && h && isLabel(h)) lab = i; });
      if (lab < 0 && first > 0) lab = 0;
      if (lab >= 0) names[lab] = "label";
      names = names.map(function (h, i) { return h || "row " + body[i].line; });
      out = [names];
      for (var k = j + 1, w = Math.max.apply(null, body.map(function (r) { return r.length; })); k < w; k++) {
        var s = body.map(function (r) { return r[k] === undefined ? "" : r[k]; });
        if (lab >= 0 && isError(s[lab], s, names, isOxide)) { errors++; continue; }       // a column of uncertainties is no sample
        s.line = k + 1; out.push(s);
      }
    }
    var head = out[0].map(plain), ox = head.map(isOxide), u = out[1];
    if (u && u.filter(function (c) { return UNIT.test(c.trim()); }).length > 1
        && head.every(function (h, i) { var c = (u[i] || "").trim(); return !ox[i] || c === "" || UNIT.test(c); })) {
      head = head.map(function (h, i) {       // an oxide in ppm must not be read as wt %
        var c = (u[i] || "").trim(); return ox[i] && c && !/%|percent/i.test(c) ? h + " (" + c.replace(/[()\[\]]/g, "") + ")" : h; });
      out.splice(1, 1);
    }
    if (!turned) {                            // rows of uncertainties: named so in the sample column
      var names1 = out[0].map(plain), lc = names1.findIndex(function (h) { return h && isLabel(h); });
      if (lc < 0) lc = ox[0] ? -1 : 0;
      if (lc >= 0) out = out.filter(function (r, i) {
        var bad = i > 0 && isError(r[lc], r, names1, isOxide); if (bad) errors++; return !bad; });
    }
    var seen = {}, last = "";
    head = head.map(function (h, i) {
      var k = h.toLowerCase(), n = 2, name = h;
      if (ox[i]) { last = h; seen[k] = 1; return h; }         // an oxide given twice stays an error
      if (h && (seen[k] || out[0].filter(function (x) { return plain(x).toLowerCase() === k; }).length > 1) && last) name = h + " (" + last + ")";
      while (name && seen[name.toLowerCase()]) name = h + " (" + n++ + ")";
      seen[name.toLowerCase()] = 1; return name;
    });
    head.line = out[0].line; out[0] = head;
    return { rows: out, turned: turned, errors: errors };
  }

  /* Rows as objects keyed by the (trimmed) header. With isOxide(name) and isLabel(name), the table is
     arranged first; `turned` then tells that __line is a column of the file. */
  function parseObjects(text, delimiter, isOxide, isLabel) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var sc = stripComments(text), offset = sc[1];
    var rows = parse(sc[0], delimiter), turned = false, errors = 0;
    if (!rows.length) return { header: [], records: [] };
    if (isOxide) {
      if (!layout(rows, isOxide)) [",", ";", "\t"].some(function (d) {       // a title line hides the delimiter
        var r; try { r = parse(sc[0], d); } catch (e) { return false; }
        if (!layout(r, isOxide)) return false;
        rows = r; return true;
      });
      var a = arrange(rows, isOxide, isLabel); rows = a.rows; turned = a.turned; errors = a.errors;
      if (turned) offset = 0;
    }
    // spreadsheets often export empty columns (no name, no values): leave them out
    var keep = rows[0].map(function (h, j) {
      return h.trim() !== "" || rows.some(function (r) { return r[j] !== undefined && r[j].trim() !== ""; }); });
    if (keep.indexOf(false) >= 0) rows = rows.map(function (r) {
      var s = r.filter(function (_, j) { return j >= keep.length || keep[j]; }); s.line = r.line; return s; });
    var header = rows[0].map(plain);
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
    return { header: header, records: records, turned: turned, errors: errors };
  }

  return { decode: decode, parse: parse, parseObjects: parseObjects, layout: layout, detectDelimiter: detectDelimiter };
}));
