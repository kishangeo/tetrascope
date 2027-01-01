/* TetraScope - colour scales for dataset points.
 * Author: Kishan Tiwari
 *
 * scale(values, dark, looks) -> {type, entries: [{label, color, shape}], entryOf(value), colorOf(value), shapeOf(value)}
 *   looks: the author's own {label: {c: "#rrggbb", s: shape}} for some of the entries
 *   text values    -> "cat": up to 12 colours in order of first appearance,
 *                     the rest share a grey "other" entry
 *   numeric values -> "num": 6 equal-width bands between min and max
 *   empty values   -> a grey "no value" entry in both cases
 * More than 12 groups: the 11 largest and a grey "other"; names in levels ("A / B / C") are then
 * grouped by the first. sizeOf(value): how many values its group has, Infinity for the grey ones (text columns only).
 * shape: 0 circle, 1 square, 2 triangle, 3 diamond, 4 inverted triangle, so that
 * groups can be told apart without their colour; bands and grey entries are circles.
 * path(shape, x, y, r) gives the outline as SVG path data (also for Path2D).
 * Bands rather than a continuous ramp keep the legend a list of swatches,
 * identical on screen and in exported figures. No DOM access: testable in Node. */
(function (root) {
  "use strict";
  var CAT_LIGHT = ["#1f5fbf", "#0f8a6c", "#8e44ad", "#b8860b", "#c0392b", "#2c7fb8",
                   "#5b7f1d", "#d35400", "#7f3c8d", "#11a579", "#e73f74", "#3969ac"];
  var CAT_DARK = ["#6ea8ff", "#45d1a5", "#c493e6", "#f0c45a", "#ff8a7a", "#7cc4f0",
                  "#a7d46b", "#ffa45c", "#d39ce0", "#4fd8b0", "#ff86ad", "#8fb3f0"];
  // perceptually ordered (viridis-like), dark enough on white / light enough on black
  var SEQ_LIGHT = ["#2c115f", "#3e4a89", "#26828e", "#35a56b", "#7fa82b", "#c98f06"];
  var SEQ_DARK = ["#9d8cf5", "#6aa8e0", "#3fc1c0", "#5fd38d", "#b7dd55", "#fde725"];
  var CAT_SHAPE = [0, 1, 2, 3, 4, 2, 0, 1, 3, 2, 0, 4];      // colours that look alike (the blues, the greens) differ in shape
  var GREY_LIGHT = "#9aa3ad", GREY_DARK = "#6b7480";
  var MAX_CAT = 12, BANDS = 6;
  var NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

  function blank(v) { return v === null || v === undefined || String(v).trim() === ""; }
  function isNum(v) { return typeof v === "number" ? isFinite(v) : NUM_RE.test(String(v).trim()) && isFinite(Number(v)); }   // "1e309" is not
  function short(x, span) {                  // enough digits to tell neighbouring bands apart
    var d = span > 0 ? Math.max(0, Math.min(12, 1 - Math.floor(Math.log10(span / BANDS)))) : 2;
    return x.toFixed(d);
  }

  function scale(values, dark, looks) {
    var grey = dark ? GREY_DARK : GREY_LIGHT, present = values.filter(function (v) { return !blank(v); });
    var anyBlank = present.length < values.length;
    var numeric = present.length > 0 && present.every(isNum);
    var entries = [], none = { label: "", color: grey, shape: 0 };
    function done(s) {
      entries.forEach(function (e) {
        var l = looks && looks.hasOwnProperty(e.label) && looks[e.label] || {};
        e.color = l.c || e.color; e.shape = l.s === undefined ? e.shape || 0 : l.s;
      });
      s.entries = entries;
      s.colorOf = function (v) { return s.entryOf(v).color; }; s.shapeOf = function (v) { return s.entryOf(v).shape; };
      return s;
    }
    if (numeric) {
      var lo = Infinity, hi = -Infinity;          // a loop: Math.min.apply overflows the stack on ~100k rows
      present.forEach(function (v) { v = Number(v); if (v < lo) lo = v; if (v > hi) hi = v; });
      var seq = dark ? SEQ_DARK : SEQ_LIGHT, span = hi - lo;
      if (span === 0) entries.push({ label: short(lo, 0), color: seq[2] });
      else for (var b = 0; b < BANDS; b++)
        entries.push({ label: short(lo + span * b / BANDS, span) + "–" + short(lo + span * (b + 1) / BANDS, span), color: seq[b] });
      if (anyBlank) entries.push({ label: "no value", color: grey });
      return done({ type: "num", min: lo, max: hi, entryOf: function (v) {
        if (blank(v) || !isNum(v)) return anyBlank ? entries[entries.length - 1] : none;
        return entries[span === 0 ? 0 : Math.min(BANDS - 1, Math.max(0, Math.floor((Number(v) - lo) / span * BANDS)))];
      } });
    }
    var pal = dark ? CAT_DARK : CAT_LIGHT, order, count, index, name = function (v) { return String(v).trim(); };
    function group() {
      order = []; count = Object.create(null);           // "constructor" is a value too
      present.forEach(function (v) { var k = name(v); if (k in count) count[k]++; else { count[k] = 1; order.push(k); } });
    }
    group();
    if (order.length > MAX_CAT && order.filter(function (k) { return k.indexOf(" / ") > 0; }).length > order.length / 2) {
      name = function (v) { return String(v).trim().split(" / ")[0]; };       // GEOROC: "HAWAIIAN ISLANDS / HAWAII / MAUNA KEA"
      group();
    }
    var keep = order.length > MAX_CAT ? MAX_CAT - 1 : order.length;
    if (order.length > keep) order = order.map(function (k, i) { return [k, i]; }).sort(function (a, b) { return count[b[0]] - count[a[0]] || a[1] - b[1]; })
      .map(function (a) { return a[0]; });              // too many for the palette: the largest groups get the colours
    index = Object.create(null); order.forEach(function (k, i) { index[k] = i; });
    order.slice(0, keep).forEach(function (k, i) { entries.push({ label: k, color: pal[i], shape: CAT_SHAPE[i] }); });
    var rank = function (v) { var i = blank(v) ? undefined : index[name(v)]; return i !== undefined && i < keep ? i : -1; };    // -1: grey
    if (order.length > keep) entries.push({ label: "other (" + (order.length - keep) + ")" + (anyBlank ? " or no value" : ""), color: grey });
    if (anyBlank && !(order.length > keep)) entries.push({ label: "no value", color: grey });
    return done({ type: "cat", entryOf: function (v) { var i = rank(v); return entries[i < 0 ? keep : i] || none; },
             sizeOf: function (v) { return rank(v) < 0 ? Infinity : count[name(v)]; } });
  }

  /* the shapes cover about the same area as a circle of radius r */
  function path(shape, x, y, r) {
    var n = function (v) { return +v.toFixed(2); };
    if (!shape) return "M" + n(x - r) + " " + n(y) + "a" + n(r) + " " + n(r) + " 0 1 0 " + n(2 * r) + " 0a" + n(r) + " " + n(r) + " 0 1 0 " + n(-2 * r) + " 0Z";
    var pts = shape === 1 ? [[-0.89, -0.89], [0.89, -0.89], [0.89, 0.89], [-0.89, 0.89]]
      : shape === 3 ? [[0, -1.25], [1.25, 0], [0, 1.25], [-1.25, 0]] : [[0, -1.35], [1.17, 0.68], [-1.17, 0.68]];
    return "M" + pts.map(function (p) { return n(x + p[0] * r) + " " + n(y + (shape === 4 ? -1 : 1) * p[1] * r); }).join("L") + "Z";
  }

  var api = { path: path, scale: scale, MAX_CAT: MAX_CAT, BANDS: BANDS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OharaColors = api;
})(this);
