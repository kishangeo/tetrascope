/* TetraScope - reads the cells of an Excel workbook (.xlsx, .xlsm) as CSV text.
 * Author: Kishan Tiwari
 *
 * toCSV(arrayBuffer, isTable) -> Promise of {sheets, tables: [{text, sheet}]}:
 *   the sheets for which isTable(rows) holds; without one, the first sheet with
 *   cells. Empty rows are written as empty lines, so line numbers in messages
 *   are the row numbers of the sheet. Formulas give their stored results.
 * An .xlsx file is a zip archive of XML files; the browser inflates them
 * (DecompressionStream), so no library is needed. */
(function (root) {
  "use strict";
  var MAX = 100e6;                           // inflated bytes of one part: far above any table of analyses

  /* {name: function () -> Promise of text} from the central directory of a zip archive */
  function unzip(buf) {
    var v = new DataView(buf), n = buf.byteLength, e = n - 22, out = {};
    while (e >= 0 && e > n - 65558 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0 || e <= n - 65558) throw new Error(n > 3 && v.getUint32(0, true) === 0x04034b50
      ? "the workbook is incomplete, the end of the file is missing" : "not an Excel workbook");
    var count = v.getUint16(e + 10, true), p = v.getUint32(e + 16, true), i;
    for (i = 0; i < count; i++) {
      if (v.getUint32(p, true) !== 0x02014b50) throw new Error("the workbook is damaged");
      var nameLen = v.getUint16(p + 28, true);
      out[new TextDecoder().decode(new Uint8Array(buf, p + 46, nameLen))] =
        part(v.getUint16(p + 10, true), v.getUint32(p + 20, true), v.getUint32(p + 24, true), v.getUint32(p + 42, true));
      p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    function part(method, size, full, at) {
      return function () {
        if (full > MAX) return Promise.reject(new Error("the sheet is too large"));
        var bytes = new Uint8Array(buf, at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), size);
        if (method === 0) return Promise.resolve(new TextDecoder().decode(bytes));
        return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
      };
    }
    return out;
  }
  function xml(t) { return new DOMParser().parseFromString(t, "application/xml"); }
  function all(el, tag) { return Array.prototype.slice.call(el.getElementsByTagNameNS("*", tag)); }
  function child(el, tag) {                  // the first child of that name; all() is slow for a hundred thousand cells
    for (var n = el.firstElementChild; n; n = n.nextElementSibling) if (n.localName === tag) return n;
  }
  /* text of a string item: its runs joined (SiO + subscript 2), without phonetic guides */
  function str(el) { return all(el, "t").filter(function (t) { return t.parentNode.localName !== "rPh"; }).map(function (t) { return t.textContent; }).join(""); }
  function column(ref) {                     // "AB12" -> 27
    var c = 0, m = /^[A-Z]+/.exec(ref || ""); if (!m) return -1;
    for (var i = 0; i < m[0].length; i++) c = c * 26 + m[0].charCodeAt(i) - 64;
    return c - 1;
  }
  function rowsOf(doc, strings) {
    var rows = [], at = -1;
    all(doc, "row").forEach(function (r) {
      at = Number(r.getAttribute("r")) ? Number(r.getAttribute("r")) - 1 : at + 1;
      var cells = [], j = -1;
      all(r, "c").forEach(function (c) {
        var k = column(c.getAttribute("r")); j = k >= 0 ? k : j + 1;
        var t = c.getAttribute("t"), v = child(c, "v"), s = v ? v.textContent : "";
        if (t === "s") s = strings[Number(s)] || "";
        else if (t === "inlineStr") s = str(c);
        else if (t === "b") s = s === "1" ? "TRUE" : "FALSE";
        else if (t === "e") s = "";                                     // #N/A, #DIV/0!: no value
        else if (t !== "str" && s !== "") s = String(Number(Number(s).toPrecision(12)));   // 49.160000000000004
        cells[j] = s.replace(/\s+/g, " ").trim();
      });
      for (var i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = "";
      while (cells.length && !cells[cells.length - 1]) cells.pop();      // formatted but empty
      if (cells.length) rows[at] = cells;
    });
    for (var i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
    return rows;
  }
  /* a text in a cell merged over several columns stands for each of them: the cells it covers get it behind the mark
     U+E000, which parse() in csv.js reads as an empty cell that knows its text */
  function merged(rows, doc) {
    var w = rows.reduce(function (n, r) { return Math.max(n, r.length); }, 0);
    all(doc, "mergeCell").forEach(function (m) {
      var ref = (m.getAttribute("ref") || "").split(":"), n = (/\d+$/.exec(ref[0]) || [0])[0], r = rows[n - 1], a = column(ref[0]), b = Math.min(column(ref[1]), w - 1);
      if (!r || (/\d+$/.exec(ref[1] || "") || [0])[0] !== n || !r[a] || !isNaN(r[a])) return;
      for (var j = a + 1; j <= b; j++) if (!r[j]) { while (r.length < j) r.push(""); r[j] = "\uE000" + r[a]; }
    });
    return rows;
  }
  function quote(s) { return /[",;\t]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function csv(rows) {
    var w = rows.reduce(function (n, r) { return Math.max(n, r.length); }, 0);      // notes to the right of the last heading are a column without a name
    return rows.map(function (r, i) {
      return r.some(Boolean) ? r.concat(i < 60 && w < 1000 ? new Array(w - r.length).fill("") : []).map(quote).join(",") : "";
    }).join("\n");
  }

  function toCSV(buf, isTable) {
    var zip, strings = [];
    try { zip = unzip(buf); } catch (e) { return Promise.reject(e instanceof RangeError ? new Error("the workbook is damaged") : e); }
    if (!zip["xl/workbook.xml"]) return Promise.reject(new Error("not an Excel workbook"));
    if (typeof DecompressionStream === "undefined") return Promise.reject(new Error("this browser cannot open Excel files; save the table as CSV"));
    var read = function (name) {             // inside then(): an error thrown while unpacking is a rejection too
      return Promise.resolve().then(function () { return zip[name] ? zip[name]() : null; })
        .then(function (t) { return t === null ? null : xml(t); }, function (e) { throw /too large/.test(e.message) ? e : new Error("the workbook is damaged"); });
    };
    return Promise.all([read("xl/workbook.xml"), read("xl/_rels/workbook.xml.rels"), read("xl/sharedStrings.xml")]).then(function (d) {
      var target = {};
      if (d[1]) all(d[1], "Relationship").forEach(function (r) { target[r.getAttribute("Id")] = r.getAttribute("Target").replace(/^\/xl\/|^\//, ""); });
      if (d[2]) strings = all(d[2], "si").map(str);
      var sheets = all(d[0], "sheet").filter(function (s) { return !/idden/.test(s.getAttribute("state") || ""); }).map(function (s) {
        var id = Array.prototype.filter.call(s.attributes, function (a) { return a.localName === "id" && a.name !== "id"; })[0];
        return { name: s.getAttribute("name"), file: "xl/" + (id ? target[id.value] : "") };
      }).filter(function (s) { return zip[s.file]; });
      var first = null, tables = [];
      function next(i) {
        if (i >= sheets.length) {
          if (!first) throw new Error("the workbook has no cells with values");
          return { sheets: sheets.length, tables: tables.length ? tables : [first] };
        }
        return read(sheets[i].file).then(function (doc) {
          var rows = rowsOf(doc, strings);
          var table = isTable(rows);
          if (table || !first && rows.some(function (r) { return r.some(Boolean); })) {
            var t = { text: csv(merged(rows, doc)), sheet: sheets[i].name };
            first = first || t; if (table) tables.push(t);
          }
          return next(i + 1);
        });
      }
      return next(0);
    });
  }

  root.OharaXLSX = { toCSV: toCSV };
})(window);
