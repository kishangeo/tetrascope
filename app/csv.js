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

  /* drop leading "#" comment lines, not a header whose first column is named "#"; returns [text, number of lines dropped] */
  function stripComments(text) {
    var skipped = 0;
    while (/^[ \t]*#(?![ \t]*(no\.?|nr\.?|id)?[ ]*([,;\t])[^\r\n]*[^\s,;][^\r\n]*\2)/i.test(text)) {
      var m = /\r\n|\n|\r/.exec(text);
      text = m ? text.slice(m.index + m[0].length) : "";
      skipped++;
    }
    return [text, skipped];
  }

  /* each row carries the line of the text it ends on (row.line), as Python's csv.reader counts them */
  var SHEET_ERROR = /^#(N\/A|NV|DIV\/0!|[A-Z]+[!?])$/;
  function parse(text, delimiter) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    text = stripComments(text)[0];
    var d = delimiter || detectDelimiter(text);
    var rows = [], row = [], field = "", i = 0, inQ = false, n = text.length, line = 1;
    function add() {                         // a cell covered by a merged one (see xlsx.js) is empty, its text is kept aside
      if (field[0] === "#" && SHEET_ERROR.test(field)) field = "";                 // no value, as in xlsx.js
      if (field[0] === "\uE000") { (row.merged = row.merged || {})[row.length] = field.slice(1); field = ""; }
      row.push(field); field = "";
    }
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
      if (ch === d) { add(); i++; continue; }
      if (ch === "\r" || ch === "\n") {
        add();
        row.line = line++; rows.push(row); row = [];
        if (ch === "\r" && text[i + 1] === "\n") i++;
        i++; continue;
      }
      field += ch; i++;
    }
    if (inQ) throw new Error("unterminated quoted field in CSV");
    if (field !== "" || row.length) { add(); row.line = line; rows.push(row); }
    return rows.filter(function (r) {
      return !(r.length === 1 && r[0].trim() === "");
    });
  }

  function plain(h) {                      // SiO\u2082 is SiO2
    return String(h === undefined ? "" : h).trim().replace(/[\u2080-\u2089]/g, function (d) { return d.charCodeAt(0) - 0x2080; });
  }
  /* isOxide with each text looked up once: a sheet can have a million cells, most of them empty */
  function once(isOxide) {
    if (isOxide.known) return isOxide;
    var known = new Map(), f = function (h) {
      if (!h) return false;
      if (!known.has(h)) known.set(h, !!isOxide(h));
      return known.get(h); };
    f.known = known; return f;
  }
  function number(v) { return parseFloat(String(v).replace(",", ".")); }
  /* a value with its uncertainty: 53.87 (1.06), 39.6(5), 50.1 \u00b1 0.3 */
  var WITH_ERROR = /^([<~]?\s*[-+\u2212]?(?:\d+[.,\u00b7]?\d*|[.,\u00b7]\d+))\s*(?:\(\s*<?\s*[\d.,\u00b7]+\s*\)?|(?:\u00b1|\+\/-)\s*[\d.,\u00b7]+)$/;
  /* the text of an oxide cell as the engine reads it: without a footnote mark, % or the uncertainty, with a point for a decimal comma or a
     raised point, and with an ordinary minus sign */
  function value(v) {
    v = String(v === undefined ? "" : v).trim().replace(/([\d)])\s*(?:%|[*\u2020\u2021\u00a7]+)$/, "$1");
    var m = WITH_ERROR.exec(v); if (m) v = m[1];
    return /^[-\u2212]?\d*[,\u00b7]\d+$/.test(v) ? v.replace(/[,\u00b7]/, ".").replace("\u2212", "-") : /^\u2212[\d.]+$/.test(v) ? "-" + v.slice(1) : v;
  }
  function isNumber(v) { v = String(v).trim(); return /^[<~]?\s*[-+\u2212]?\d*[.,]?\d+$/.test(v) || WITH_ERROR.test(v); }
  /* Where the oxide names of a table are: {row: i} for a header row (two or more different names, and not more
     numbers than names), {col: j} for a table with one sample per column (three or more names down one of the
     first columns), or null. */
  function layout(rows, isOxide) {
    var i, j; isOxide = once(isOxide);
    for (i = 0; i < Math.min(rows.length, 60); i++) {
      var names = {}; rows[i].forEach(function (c) { if (isOxide(plain(c))) names[plain(c).toLowerCase()] = 1; });
      var n = Object.keys(names).length;
      if (n < 2 || rows[i].filter(isNumber).length > n) continue;
      for (j = 0; j < 3; j++) if (namesIn(rows.slice(0, i), j, isOxide) > Math.max(n, 2))
        return { col: j, below: namesIn(rows.slice(i), j, isOxide) ? undefined : i };      // a summary below, or one beside it
      return { row: i };
    }
    for (j = 0; j < 3; j++) if (namesIn(rows, j, isOxide) > 2) return { col: j };
    return null;
  }
  function namesIn(rows, j, isOxide) {
    return rows.slice(0, 200).filter(function (r) { return r.length > j && isOxide(plain(r[j])); }).length;
  }
  var UNIT = /^[(\[]?(wt\.?[ -]?%|wt\.? ?percent|mass ?%|weight ?%|%|ppm|ppb|\u00b5g\/g|\u03bcg\/g|mg\/kg)[)\]]?$/i;
  var ERROR_NAME = /^\(?(\u00b1 ?|\+\/- ?)?([12][ -]?(s|\u03c3|sigma|sd|s\.d\.|se|s\.e\.)|\u03c3|sigma|sd|s\.d\.|s\.?e\.?m\.?|e\.?s\.?d\.?|st(andar)?d?\.? ?(dev(iation)?|err(or)?)\.?|stdv|std|error|err\.?|uncertainty|uncert\.?|unc\.)( ?\([12] ?(s|\u03c3|sigma|sd)\))?\)?$|^(\u00b1|\+\/-)$/i;
  var RELATIVE = /^([12] ?)?rsd$|^rel(\.|ative) ?(st(andar)?d?\.? ?dev(iation)?|error|err|dev|deviation|uncertainty)\.?$|^(detection limits?|limits? of detection|det\.? ?lim\.?)$/i;
  var OF_N = /\s*[(\[]?\s*\bn\s*=\s*\d+\s*[)\]]?$/i, PERCENT = /^%\s*|\s*[(\[]?(%|pct)[)\]]?$/ig;       // "Mean (n = 5)", "1s (%)"
  /* 3: a label of relative uncertainties, in %, or of detection limits, whose sum says nothing; 2: of uncertainties;
     1: one that ends like that ("4451 2SD") */
  function errorLabel(l) {
    var bare = l.replace(PERCENT, ""), end = bare.replace(/^.*[\s_](?=[^\s_]*$)/, "");
    return RELATIVE.test(bare) || RELATIVE.test(end) || bare !== l && ERROR_NAME.test(bare) ? 3 : ERROR_NAME.test(l) ? 2 : ERROR_NAME.test(end) ? 1 : 0;
  }
  var MINIMUM = /^min(\.|imum)?$/i, MAXIMUM = /^max(\.|imum)?$/i, AVERAGE = /^(average|avg?\.?|ave\.?|mean)$/i, SOME_MEAN = /(^|[\s_([])(average|avg|ave|mean)($|[\s_)\].:])/i;
  /* Which of the analyses (cells under names) are no analyses but statistics of the others, by their labels:
     uncertainties (absolute ones with too little in sum for an analysis), minimum and maximum (where a table has both) with their
     average, and an average that is the mean of the analyses before it. One of analyses not listed is kept. */
  function statistics(labels, table, names, isOxide) {
    var ox = [], run = [], closed = false;
    names.forEach(function (h, i) { if (isOxide(plain(h))) ox.push(i); });
    labels = labels.map(function (l) { return String(l || "").trim().replace(OF_N, ""); });
    var range = labels.some(function (l) { return MINIMUM.test(l); }) && labels.some(function (l) { return MAXIMUM.test(l); });
    return table.map(function (r, i) {
      var l = labels[i], sum = ox.reduce(function (s, k) { return s + (number(r[k]) || 0); }, 0);
      var e = errorLabel(l), no = e > 2 || e && sum < 50 || e > 1 && range || range && (MINIMUM.test(l) || MAXIMUM.test(l)) || AVERAGE.test(l) && range && run.length > 0 || SOME_MEAN.test(l) && isMean(r);
      no = !!no; if (no) closed = true;
      else if (sum && !SOME_MEAN.test(l)) { if (closed) { run = []; closed = false; } run.push(r); }
      return no;
    });
    function isMean(r) {
      var same = 0;
      return run.length > 1 && ox.every(function (k) {
        if (!run.every(function (q) { return isNumber(q[k]); }) || !isNumber(r[k])) return true;
        same++;
        return Math.abs(run.reduce(function (s, q) { return s + number(q[k]); }, 0) / run.length - number(r[k])) < 0.02;
      }) && same > 1;
    }
  }
  /* the name of an oxide without its unit: "SiO2 (wt.%)" and "SiO2 wt%" are sio2 */
  function sameOxide(h) { return plain(h).toLowerCase().replace(/\s+/g, "").replace(/[\[(](wt|mass|%)[^)\]]*[)\]]|(wt\.?|mass)?%$/g, ""); }
  /* The oxides given more than once in a header row, as melt | feldspar | cations: [{name, at: [columns], full: rows
     that add up to an analysis}], or [] (an oxide given twice by mistake is no set). Named by the cell above. */
  function setsOf(rows, i, isOxide) {
    var sets = [], now = null, head = rows[i].map(plain), used = {};
    head.forEach(function (h, j) {
      if (!isOxide(h)) return;
      if (!now || now.seen[sameOxide(h)]) sets.push(now = { seen: {}, at: [] });
      now.seen[sameOxide(h)] = 1; now.at.push(j);
    });
    if (sets.length < 2 || sets[0].at.length < 3) return [];
    return sets.map(function (s, n) {
      var from = n ? sets[n - 1].at.slice(-1)[0] + 1 : 1, to = s.at[s.at.length - 1], name = "";
      for (var k = i - 1; k >= 0 && !name; k--) name = rows[k].slice(from, to + 1).map(plain).filter(function (c) { return c && !UNIT.test(c); })[0] || "";
      name = name.slice(0, 40); if (!name || used[name.toLowerCase()] || isOxide("SiO2 (" + name + ")")) name = "set " + (n + 1);
      used[name.toLowerCase()] = 1;
      return { name: name, at: s.at, full: rows.slice(i + 1).filter(function (r) {
        return s.at.reduce(function (t, j) { return t + (number(r[j]) || 0); }, 0) >= 50; }).length };
    });
  }
  /* The rows of a turned table with its names in column j and its samples up to column end, cut where the oxides begin
     again (one mineral below the other): at the line after the nearest gap, or at a row of words just above. */
  function sections(body, j, end, isOxide) {
    var cuts = [0], seen = {}, last = 0;
    function count(from) {
      var n = {}; for (var i = from; i < body.length; i++) { var h = plain(body[i][j]).toLowerCase(); if (!isOxide(h)) continue; if (n[h]) break; n[h] = 1; }
      return Object.keys(n).length;
    }
    body.forEach(function (r, i) {
      var h = plain(r[j]).toLowerCase(); if (!isOxide(h)) return;
      if (seen[h] && count(i) > 2) {
        var from = i; while (from > last + 1 && body[from].line === body[from - 1].line + 1) from--;
        if (from === last + 1 && body[from].line === body[last].line + 1) from = i - 1 > last && words(body[i - 1], j + 1, end) ? i - 1 : i;
        cuts.push(from); seen = {};
      }
      seen[h] = 1; last = i;
    });
    return cuts.map(function (c, n) { return body.slice(c, cuts[n + 1]); });
  }
  function words(r, from, to) {              // how many different texts that are no numbers
    var w = {}; r.slice(from, to).forEach(function (c) { if (c.trim() && !isNumber(c)) w[c.trim()] = 1; });
    return Object.keys(w).length;
  }
  /* A table with one sample per column as one with a sample per row. Groups side by side or below each other may
     have names of their own; samples without a name are counted on from the one before (merged cells). */
  function turn(rows, j, isOxide, isLabel) {
    var w = Math.max.apply(null, rows.map(function (r) { return r.length; })), starts = [j], k;
    for (k = j + 1; k < w; k++) if (namesIn(rows, k, isOxide) > 2) starts.push(k);
    var names = [], at = {}, errors = 0, blocks = [], out = [], line = 0, groups = {};
    starts.forEach(function (start, b) {
      var end = starts[b + 1] || w, body = rows.filter(function (r) { return r.slice(start + 1, end).some(function (c) {      // no title, no row of "wt%"
        return c.trim() !== "" && !/^\W?(wt|mass|weight)?[. -]*%\W?$/i.test(c.trim()); }); });
      if (!namesIn(body, start, isOxide)) return;
      line = line || body[0].line;
      sections(body, start, end, isOxide).forEach(function (part) {
        var first = 0; while (!isOxide(plain(part[first][start]))) first++;
        var lab = part.findIndex(function (r) { var h = plain(r[start]) || plain(r[j]); return h && isLabel(h); }), most = -1;
        if (lab < 0) part.slice(0, first).forEach(function (r, i) { var n = words(r, start + 1, end); if (n > most) { most = n; lab = i; } });
        var count = {}, to = part.map(function (r, i) {
          var h = i === lab ? "label" : plain(r[start]) || "row " + r.line, l = h.toLowerCase(), id = l + "\n" + (count[l] = (count[l] || 0) + 1);
          if (at[id] === undefined) { at[id] = names.length; names.push(h); }
          return at[id]; });
        var list = [], labels = [];
        for (k = start + 1; k < end; k++) {
          var s = []; s.over = {}; part.forEach(function (r, i) { s[to[i]] = r[k] === undefined ? "" : r[k];
            if (r.merged && r.merged[k] && i !== lab && !isOxide(names[to[i]])) s.over[to[i]] = r.merged[k]; });       // "HR" over 29 samples
          s.line = k + 1; list.push(s); labels.push(lab < 0 ? "" : part[lab][k]);
        }
        var no = statistics(labels, list, names, isOxide), last = "", n = 1, block = [], filled = false;
        // the group of the samples: the name they share, or what stands above the oxides ("Olivine | 1 | 2")
        var head = lab < 0 ? "" : plain(part[lab][start]); if (isLabel(head) || isNumber(head) || /^oxides?$/i.test(head)) head = "";
        block.full = list.some(function (s) { return names.reduce(function (t, h, i) { return t + (isOxide(h) && number(s[i]) || 0); }, 0) >= 50; });
        list.forEach(function (s, i) {
          var l = String(labels[i] || "").trim(), some = s.some(function (c) { return c && c.trim(); });
          if (l) { last = no[i] ? "" : l; n = 1; }
          else if (last && some) { s[at["label\n1"]] = last + " " + ++n; filled = true; }
          s.group = last;
          if (no[i]) errors++; else if (some) { Object.keys(s.over).forEach(function (n) { s[n] = s[n] || s.over[n]; }); block.push(s); }
        });
        if (!filled) block.forEach(function (s) { s.group = head; });
        if (block.length) blocks.push(block);
      });
    });
    if (!blocks.length) return null;
    var full = blocks.filter(function (b) { return b.full; });       // the others give cations or moles
    if (!full.length) full = blocks;
    var had = {}, copies = 0;               // the same column again further down with the same oxides: copied there for a calculation
    full.forEach(function (b) { b.forEach(function (s) {
      var key = names.map(function (h, i) { return isOxide(h) && number(s[i]) || ""; }).join(), at = s.line + ":" + key;
      if (had[at]) { copies++; return; } had[at] = /\d/.test(key);
      var r = names.map(function (_, i) { return s[i] === undefined ? "" : s[i]; }); r.line = s.line; out.push(r); if (s.group) groups["=" + s.group] = 1; r.group = s.group || ""; }); });
    var k2 = Object.keys(groups).length;
    var named = k2 > 1 && k2 <= out.length / 2 && !names.some(function (h) { return /^group$/i.test(h); });
    if (named) {
      names.push("group"); out.forEach(function (r) { r.push(r.group); });
    }
    names.line = line;
    return { rows: [names].concat(out), errors: errors, blocks: blocks.length - full.length, copies: copies, named: named };
  }
  /* Tables as published: titles above the header, samples in columns, a row of units, error columns that
     all have the same name, several sets of oxides (set: the number of the one to read). isLabel(name) tells
     which row of a turned table holds the sample names. */
  /* A header row that comes again below: the rows after it follow its own order of the oxides (columns of the first
     header: used). Returns {rows, moved: the lines of headers with another order}. */
  function reheaded(rows, used, isOxide, sets) {
    var key = sameOxide, head = rows[0], cols = [], where = {}, names = {}, map = null, moved = [], after = false, out = [head];
    used.forEach(function (u, j) { if (u) { cols.push(j); where[key(head[j])] = j; } });
    var lo = sets ? cols[0] : 0, hi = sets ? cols[cols.length - 1] : Infinity;
    rows.slice(1).forEach(function (r) {
      var at = {}, n = 0, twice = false;
      r.forEach(function (c, j) { if (j >= lo && j <= hi && isOxide(plain(c))) { twice = twice || at.hasOwnProperty(key(c)); at[key(c)] = j; names[key(c)] = plain(c); n++; } });
      if (n > 2 && !twice && !cols.some(function (j) { return isNumber(r[j] || ""); })) {
        map = Object.keys(at).length === cols.length && Object.keys(at).every(function (k) { return where[k] === at[k]; }) ? null : at;
        if (map) moved.push(r.line);
        after = true; return;
      }
      if (after && r.filter(function (c) { return UNIT.test(c.trim()); }).length > 1 && !cols.some(function (j) { return isNumber(r[j] || ""); })) { after = false; return; }
      after = false;
      if (map) {
        var s = r.slice(); s.line = r.line;
        cols.forEach(function (j) { s[j] = ""; });
        Object.keys(map).forEach(function (k) { s[map[k]] = ""; });
        Object.keys(map).forEach(function (k) {
          var c = r[map[k]] || "";
          if (!where.hasOwnProperty(k)) { if (!c.trim()) return; if (head === rows[0]) { head = head.slice(); head.line = rows[0].line; } where[k] = head.length; head.push(names[k]); }
          while (s.length < where[k]) s.push("");
          s[where[k]] = c;
        });
        r = s;
      }
      out.push(r);
    });
    out[0] = head;
    return { rows: out, moved: moved };
  }
  /* Section headings (Peridotites | Gabbros), rows with one text alone, as a column "group" of the rows below them;
     above: the row over the header. null where there are fewer than two, less than two analyses for each, or mostly
     names without a word: samples without values. */
  function headings(rows, above, ox) {
    var first = Math.max(1, ox.indexOf(true)), now = "", used = [], names = {}, n = 0, group = [], at = -1, unused = {};
    var title = function (r) {
      var c = (r || []).filter(function (x) { return x.trim(); }), t = c.length === 1 ? plain(c[0]) : "";
      return t && t.length <= 60 && !isNumber(t) && r.slice(0, first).some(function (x) { return x.trim(); }) ? t : ""; };
    if (rows[0].some(function (h) { return plain(h).toLowerCase() === "group"; })) return null;
    now = title(above); if (/^(suppl\S* |online )?(table|appendix|data)\b/i.test(now)) now = "";
    var open = now;
    rows.slice(1).forEach(function (r, i) {
      var t = title(r); if (t) { open = now = t; group[i] = null; unused[at = i] = 1; return; }
      group[i] = now;
      if (!ox.some(function (u, j) { return u && isNumber(r[j] || ""); })) return;
      n++; if (open) { used.push(open); names[open.toLowerCase()] = 1; open = ""; delete unused[at]; }
    });
    if (Object.keys(names).length < 2 || used.length * 2 > n || used.filter(function (t) { return /[a-z\u00c0-\u024f]{4}/i.test(t); }).length * 2 < used.length) return null;
    var width = rows[0].length, out = [rows[0].concat("group")]; out[0].line = rows[0].line;
    rows.slice(1).forEach(function (r, i) {
      if (group[i] === null && !unused[i]) return;                   // without analyses below: reported as a row without values
      if (r.length > width) { out.push(r); return; }                 // a field too many: refused later
      var s = r.slice(); while (s.length < width) s.push(""); s.push(group[i] || ""); s.line = r.line; out.push(s);
    });
    out.used = used.length; return out;
  }
  function arrange(rows, isOxide, isLabel, set) {
    var at = layout(rows, isOxide), turned = false, errors = 0, blocks = 0, sets = [], out, t = {};
    if (!at) return { rows: rows, turned: false, errors: 0, sets: [] };
    if (at.row !== undefined) {
      out = rows.slice(at.row); sets = setsOf(rows, at.row, isOxide);
      if (sets.length) {
        if (set === undefined) set = Math.max(0, sets.findIndex(function (s) { return s.full; }));
        var h0 = out[0].map(plain); h0.line = out[0].line;
        sets.forEach(function (s, n) { if (n !== set) s.at.forEach(function (j) { h0[j] += " (" + s.name + ")"; }); });
        out[0] = h0;
      }
    } else {
      t = turn(rows.slice(0, at.below), at.col, isOxide, isLabel);
      if (!t) return { rows: rows, turned: false, errors: 0, sets: [] };
      turned = true; out = t.rows; errors = t.errors; blocks = t.blocks;
    }
    var head = out[0].map(plain), ox = head.map(isOxide), u = out[1];
    if (u && u.filter(function (c) { return UNIT.test(c.trim()); }).length > 1
        && head.every(function (h, i) { var c = (u[i] || "").trim(); return !ox[i] || c === "" || UNIT.test(c); })) {
      head = head.map(function (h, i) {       // an oxide in ppm must not be read as wt %
        var c = (u[i] || "").trim(); return ox[i] && c && !/%|percent/i.test(c) ? h + " (" + c.replace(/[()\[\]]/g, "") + ")" : h; });
      out.splice(1, 1);
    }
    var moved = [];
    if (!turned) {
      var re = reheaded(out, ox, isOxide, sets.length > 0); out = re.rows; moved = re.moved;
      while (head.length < out[0].length) { ox.push(true); head.push(out[0][head.length]); }
    }
    if (!turned) {                            // rows of statistics: named so in the sample column
      var names1 = out[0].map(plain), lc = names1.findIndex(function (h) { return h && isLabel(h); });
      if (lc < 0) lc = ox[0] ? -1 : 0;
      if (lc >= 0) {
        var no = statistics(out.slice(1).map(function (r) {      // or in another column before the oxides, where that is empty
          return plain(r[lc] || "") || r.slice(0, Math.max(0, ox.indexOf(true))).filter(function (c) { return c.trim(); })[0]; }), out.slice(1), names1, isOxide);
        out = out.filter(function (r, i) { var bad = i > 0 && no[i - 1]; if (bad) errors++; return !bad; });
      }
    }
    var headed = turned ? null : headings(out, rows[at.row - 1], ox);
    if (headed) { out = headed; head.push("group"); ox.push(false); }
    var seen = {}, last = "";
    head = head.map(function (h, i) {
      var k = h.toLowerCase(), n = 2, name = h;
      if (ox[i]) { last = h; seen[k] = 1; return h; }         // an oxide given twice stays an error
      if (h && (seen[k] || out[0].filter(function (x) { return plain(x).toLowerCase() === k; }).length > 1) && last) name = h + " (" + last + ")";
      while (name && seen[name.toLowerCase()]) name = h + " (" + n++ + ")";
      seen[name.toLowerCase()] = 1; return name;
    });
    head.line = out[0].line; out[0] = head;
    return { rows: out, turned: turned, errors: errors, blocks: blocks, sets: sets, set: set, moved: moved, headed: headed ? headed.used : 0, copies: t.copies, named: t.named, below: at.below && rows[at.below].line };
  }

  /* Rows as objects keyed by the (trimmed) header. With isOxide(name) and isLabel(name), the table is
     arranged first; `turned` then tells that __line is a column of the file. */
  function parseObjects(text, delimiter, isOxide, isLabel, set) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var sc = stripComments(text), offset = sc[1];
    var rows = parse(sc[0], delimiter), turned = false, errors = 0, blocks = 0, sets = [], moved = [], headed = 0, copies = 0, named = false, below = 0;
    if (!rows.length) return { header: [], records: [] };
    if (isOxide) {
      isOxide = once(isOxide);
      if (!layout(rows, isOxide)) [",", ";", "\t"].some(function (d) {       // a title line hides the delimiter
        var r; try { r = parse(sc[0], d); } catch (e) { return false; }
        if (!layout(r, isOxide)) return false;
        rows = r; return true;
      });
      var a = arrange(rows, isOxide, isLabel, set); rows = a.rows; turned = a.turned; errors = a.errors; blocks = a.blocks; sets = a.sets; set = a.set; moved = a.moved || []; headed = a.headed || 0; copies = a.copies || 0; named = !!a.named; below = a.below || 0;
      if (below) below += offset;
      if (turned) offset = 0;
    }
    // spreadsheets often export empty columns (no name, no values): leave them out
    var full = []; rows.forEach(function (r) { r.forEach(function (c, j) { if (!full[j] && c.trim() !== "") full[j] = true; }); });
    var keep = rows[0].map(function (h, j) { return !!full[j]; });
    if (keep.indexOf(false) >= 0) rows = rows.map(function (r) {
      var s = r.filter(function (_, j) { return j >= keep.length || keep[j]; }); s.line = r.line; return s; });
    var unnamed = 0, header = rows[0].map(function (h, j) {          // the first one may hold the sample names
      return plain(h) || (unnamed++ ? "unnamed " + unnamed : ""); });
    var seen = {}, dup = [];
    header.forEach(function (h) {
      var k = h.toLowerCase();
      if (k && seen[k] && dup.indexOf(h) < 0) dup.push(h);
      seen[k] = true;
    });
    if (dup.length && isOxide && !header.some(isOxide)) throw new Error("no row or column with the names of oxides (SiO2, MgO) in this table");
    if (dup.length) throw new Error("column" + (dup.length > 1 ? "s " : " ") + dup.join(", ")
      + (dup.length > 1 ? " appear" : " appears") + " more than once in the header");
    // rows with separators but no values: the empty rows below a spreadsheet's table
    var records = rows.slice(1).filter(function (r) { return r.some(function (v) { return v.trim() !== ""; }); }).map(function (r) {
      var o = { __line: r.line + offset };
      header.forEach(function (h, j) { o[h] = r[j] === undefined ? "" : r[j]; });
      if (r.length > header.length) o.__extra = r.length - header.length;
      return o;
    });
    return { header: header, records: records, turned: turned, errors: errors, blocks: blocks, sets: sets, set: set, headed: headed, copies: copies, named: named, below: below, moved: moved.map(function (l) { return l + offset; }) };
  }

  return { value: value, decode: decode, parse: parse, parseObjects: parseObjects, layout: layout, detectDelimiter: detectDelimiter };
}));
