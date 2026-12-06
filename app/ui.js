/* Workbench user interface. All science lives in ohara.js; this file only
 * reads inputs, calls the engine and draws results. */
(function () {
"use strict";

var O = window.Ohara, CSV = window.OharaCSV, LABELS = window.OharaLabels;
var DATA = window.OHARA_DATASETS || {};
var CONFIG = window.OHARA_CONFIG || {};
var CLOUD = window.OharaCloud;
var cloudOn = !!(CLOUD && CLOUD.init(CONFIG.firebase));
var OXIDE_FIELDS = ["SiO2", "TiO2", "Al2O3", "Cr2O3", "Fe2O3", "FeO", "FeO*", "MnO",
                    "NiO", "MgO", "CaO", "Na2O", "K2O", "P2O5"];
var NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
var KEY_THEME = "ohara_theme_preference", KEY_COLL = "ohara_collection_v1",
    KEY_FB = "ohara_feedback_history_v1";

var state = { view2d: { z: 1, c: null, key: "" }, comp: null, rep: null, res: null, err: null, spec: null, dataset: [],
              datasetName: "", dataRes: [], space: "cmas", custom: false,
              rotX: -0.45, rotY: 0.7 };

function $(id) { return document.getElementById(id); }
function esc(s) {
  return String(s).replace(/[<>&"']/g, function (c) {
    return { "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function fmt(v, d) { return (v === null || v === undefined || !isFinite(v)) ? "-" : v.toFixed(d === undefined ? 2 : d); }
function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function store(key, val) {
  try {
    if (val === undefined) return JSON.parse(localStorage.getItem(key) || "null");
    localStorage.setItem(key, JSON.stringify(val));
  } catch (e) { return null; }
}
function toast(msg) {
  var t = document.createElement("div");
  t.className = "toast"; t.textContent = msg; t.setAttribute("role", "status");
  document.body.appendChild(t);
  setTimeout(function () { t.remove(); }, 2400);
}
function copyText(text) {
  function fallback() {
    var ta = document.createElement("textarea"), ok = false;
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    ta.remove();
    toast(ok ? "Copied" : "Copy failed - select and copy manually");
  }
  if (navigator.clipboard && window.isSecureContext)
    return navigator.clipboard.writeText(text).then(function () { toast("Copied"); }, fallback);
  fallback();
  return Promise.resolve();
}
function download(name, type, data) {
  var a = document.createElement("a");
  a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type: type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
}
/* CSV cell, quoted when needed; text that a spreadsheet would run as a
 * formula (=, +, -, @ at the start, and not a number) gets a leading quote */
function csvCell(s) {
  s = String(s);
  if (/^[=+\-@]/.test(s) && !NUMBER_RE.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
/* "Al2O3" -> "Al<sub>2</sub>O<sub>3</sub>" for display */
function chemHTML(s) {
  return esc(s).replace(/([A-Za-z\)])(\d+)/g, "$1<sub>$2</sub>").replace(/\*$/, "*");
}

// ------------------------------------------------------------------- theme
function effectiveTheme() {
  var t = document.documentElement.getAttribute("data-theme");
  if (t === "light" || t === "dark") return t;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
var SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
var MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
function syncThemeSwitch() {
  var dark = effectiveTheme() === "dark", sw = $("themeSwitch");
  sw.setAttribute("aria-pressed", dark ? "true" : "false");
  sw.title = "Switch to " + (dark ? "light" : "dark") + " mode";
  $("themeThumb").innerHTML = dark ? SUN : MOON;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#111827" : "#ffffff");
}
$("themeSwitch").addEventListener("click", function () {
  var next = effectiveTheme() === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem(KEY_THEME, next); } catch (e) {}
  syncThemeSwitch(); draw3D(); draw2D();
});
if (window.matchMedia) {
  var mq = window.matchMedia("(prefers-color-scheme: dark)");
  var onScheme = function () { syncThemeSwitch(); draw3D(); draw2D(); };
  if (mq.addEventListener) mq.addEventListener("change", onScheme); else if (mq.addListener) mq.addListener(onScheme);
}

// ------------------------------------------------------------ input modes
function setMode(mode) {
  document.querySelectorAll("[data-mode]").forEach(function (b) {
    b.setAttribute("aria-selected", b.dataset.mode === mode ? "true" : "false");
  });
  $("modeSample").classList.toggle("hidden", mode !== "sample");
  $("modeDataset").classList.toggle("hidden", mode !== "dataset");
  $("modeCollection").classList.toggle("hidden", mode !== "collection");
}
document.querySelectorAll("[data-mode]").forEach(function (b) {
  b.addEventListener("click", function () { setMode(b.dataset.mode); });
});

// ------------------------------------------------------------ input panel
var grid = $("oxgrid");
OXIDE_FIELDS.forEach(function (ox) {
  var id = "ox_" + ox.replace("*", "T");
  var lab = document.createElement("label");
  lab.className = "cell"; lab.setAttribute("for", id);
  lab.innerHTML = '<span class="f"' + (ox === "FeO*" ? ' title="total iron as FeO"' : "") + '>'
    + (ox === "FeO*" ? "FeO<sup>T</sup>" : chemHTML(ox)) + '</span>'
    + '<input id="' + id + '" data-ox="' + ox + '" inputmode="decimal" placeholder="0" autocomplete="off" spellcheck="false">';
  grid.appendChild(lab);
});
var NOT_DETECTED = /^(n\.?d\.?|b\.?d\.?l\.?|tr\.?|trace|nil|-|<\s*(\d+\.?\d*|\.\d+))$/i;
function updateTotal() {
  var tot = 0, vol = 0, n = 0, bad = false;
  grid.querySelectorAll("input").forEach(function (i) {
    var v = i.value.trim();
    if (!v || NOT_DETECTED.test(v)) return;
    if (!NUMBER_RE.test(v)) { bad = true; return; }
    var x = parseFloat(v); n++;
    if (i.dataset.ox === "H2O" || i.dataset.ox === "CO2") vol += x; else tot += x;
  });
  var bar = $("totalbar"), lo = O.DEFS.validation.total_min, hi = O.DEFS.validation.total_max;
  bar.className = "totalbar" + (n ? (tot >= lo && tot <= hi && !bad ? " ok" : " warn") : "");
  bar.firstElementChild.textContent = n ? "Anhydrous " + tot.toFixed(2) + " wt%" : "Total —";
  bar.lastElementChild.textContent = !n ? "" : bad ? "check value"
    : (tot >= lo && tot <= hi ? lo + "–" + hi + " ✓" : "outside " + lo + "–" + hi);
  bar.title = n ? "Anhydrous total " + tot.toFixed(2) + " wt% (accepted range " + lo + "–" + hi + " wt%)" : "";
  // the Fe3+ ratio only matters when total iron is entered
  var hasTotal = $("ox_FeOT").value.trim() !== "";
  $("feratio").disabled = !hasTotal;
  $("feChips").querySelectorAll("button").forEach(function (b) {
    b.disabled = !hasTotal;
    b.setAttribute("aria-pressed", Math.abs(Number(b.dataset.fe) - Number($("feratio").value)) < 1e-9 ? "true" : "false");
  });
}
var calcTimer = null;
function scheduleCalc() {
  clearTimeout(calcTimer);
  calcTimer = setTimeout(function () { calculate(); }, 350);
}
grid.addEventListener("input", function (e) {
  var v = e.target.value.trim();
  e.target.setAttribute("aria-invalid", v !== "" && !NOT_DETECTED.test(v) && (!NUMBER_RE.test(v) || parseFloat(v) < 0) ? "true" : "false");
  updateTotal(); scheduleCalc();
});
$("label").addEventListener("input", scheduleCalc);
/* short option text in the selects; the full definition is the option's
   title, shown as the select's tooltip and in a hint line where there is one */
function syncSelectHints() {
  ["space", "plagmode", "vweights"].forEach(function (id) {
    var sel = $(id), opt = sel.options[sel.selectedIndex], t = (opt && opt.title) || "";
    sel.title = t;
    var h = document.querySelector('[data-hint-for="' + id + '"]'); if (h) h.textContent = t;
  });
}
["space", "plagmode", "vweights"].forEach(function (id) { $(id).addEventListener("change", syncSelectHints); });
syncSelectHints();
$("feChips").addEventListener("click", function (e) {
  var b = e.target.closest("button"); if (!b || b.disabled) return;
  $("feratio").value = b.dataset.fe; redoxSource = null; updateTotal(); calculate();
});

var EXAMPLES = {};
((DATA.examples && DATA.examples.rows) || []).forEach(function (r) { EXAMPLES[r.label] = r.oxides; });
((DATA.yoder_tilley_1962 && DATA.yoder_tilley_1962.rows) || []).forEach(function (r) { EXAMPLES[r.label] = r.oxides; });
((DATA.tilley_yoder_schairer && DATA.tilley_yoder_schairer.rows) || []).forEach(function (r) { EXAMPLES[r.label] = r.oxides; });
Object.keys(EXAMPLES).forEach(function (k) {
  var o = document.createElement("option"); o.value = k; o.textContent = k; $("examples").appendChild(o);
});

function readOxides() {
  var out = {};
  grid.querySelectorAll("input").forEach(function (i) { if (i.value.trim() !== "") out[i.dataset.ox] = i.value.trim(); });
  return out;
}
function writeOxides(ox) {
  redoxSource = null;                    // a new composition: the fO2-derived ratio no longer applies
  grid.querySelectorAll("input").forEach(function (i) {
    var v = ox[i.dataset.ox];
    i.value = (v !== undefined && v !== null) ? v : "";
    i.setAttribute("aria-invalid", "false");
  });
  updateTotal();
}
function readOptions() {
  var fr = $("feratio").value.trim();
  return { label: $("label").value.trim() || "sample",
           feRatio: fr === "" ? NaN : Number(fr),
           plagMode: $("plagmode").value, vertexWeights: $("vweights").value };
}
function showInputError(msg) {
  var el = $("inputError");
  if (!msg) { el.classList.add("hidden"); el.textContent = ""; return; }
  el.textContent = msg; el.classList.remove("hidden");
}

function fillProjections() {
  var sel = $("proj"), prev = sel.value;
  sel.innerHTML = "";
  O.PROJECTIONS.filter(function (p) { return p.space === state.space; }).forEach(function (p) {
    var o = document.createElement("option"); o.value = p.id; o.textContent = p.title; sel.appendChild(o);
  });
  if (Array.prototype.some.call(sel.options, function (o) { return o.value === prev; })) sel.value = prev;
  var keys = Object.keys(state.space === "cmas" ? O.CMAS_ENDMEMBERS : O.BASALT_ENDMEMBERS);
  ["p1", "p2", "b1", "b2", "b3"].forEach(function (id) {
    var s = $(id); s.innerHTML = "";
    if (id === "p2" || id === "b3") {
      var none = document.createElement("option"); none.value = ""; none.textContent = "(none)"; s.appendChild(none);
    }
    keys.forEach(function (k) {
      var o = document.createElement("option"); o.value = k;
      o.textContent = k + " - " + O.endmemberName(state.space, k); s.appendChild(o);
    });
  });
  var defs = state.space === "cmas" ? ["M2S", "", "CS", "MS", "A"] : ["Di", "", "Ol", "Ne", "Qz"];
  ["p1", "p2", "b1", "b2", "b3"].forEach(function (id, i) { $(id).value = defs[i]; });
  updateCustomNote();
}
function currentSpec() {
  if (!state.custom) {
    var id = $("proj").value;
    return O.PROJECTIONS.filter(function (p) { return p.id === id; })[0];
  }
  var pts = [$("p1").value]; if ($("p2").value) pts.push($("p2").value);
  var basis = [$("b1").value, $("b2").value]; if ($("b3").value) basis.push($("b3").value);
  return { space: state.space, points: pts, basis: basis, id: "custom", source: "user-defined",
           title: "from " + pts.join(" + ") + " into " + basis.join("-") };
}
function updateCustomNote() {
  var spec = currentSpec(); if (!state.custom || !spec) return;
  var n = spec.points.length + spec.basis.length;
  $("customnote").textContent = n === 4
    ? "valid shape: " + spec.points.length + " projection point(s) + " + spec.basis.length + " target vertices"
    : "a projection needs four reference points in total (currently " + n + ")";
}

// ------------------------------------------------------------ calculation
function calculate(silent) {
  syncSelectHints();                     // selects may have been set from a saved sample or a link
  var opts = readOptions(), ox = readOxides();
  try {
    state.comp = new O.Composition(ox, opts);
  } catch (e) {
    if (e.name !== "InputError") throw e;
    state.comp = null; state.rep = null; state.res = null;
    showInputError(e.message);
    renderAll();
    return false;
  }
  showInputError(null);
  state.rep = O.report(state.comp);
  runProjection();
  if (!silent) writeHash();
  return true;
}

function runProjection() {
  var spec = currentSpec();
  state.spec = spec;
  if (state.comp) {
    try { state.res = O.projectSpec(state.comp, spec); state.err = null; }
    catch (e) { if (e.name !== "ProjectionError") throw e; state.res = null; state.err = e.message; }
  }
  state.dataRes = state.dataset.map(function (d) {
    var r = null, err = null;
    try { r = O.projectSpec(d.comp, spec); } catch (e) { err = e.message; }
    return { label: d.label, comp: d.comp, res: r, err: err, rep: d.rep, group: d.group, color: d.color, meta: d.meta };
  });
  state.mc = monteCarlo(spec);
  fillMix();
  state.fx = fractionationVectors(spec);
  var staged = stagedPath(spec);
  if (staged) state.fx.push(staged);
  state.staged = staged;
  $("stCsv").disabled = !(staged && staged.pts.length);
  state.mix = mixingCurve(spec);
  state.liq = liquidOverlay(spec);
  state.curves = curveOverlay(spec);
  renderAll();
}

// --------------------------------------------------------------- overlays
/* Minerals for fractionation vectors: ideal formula units as moles of oxide */
var PETRO = window.OharaPetro, MINERALS = PETRO.MINERALS;
var FX_COLORS = { model: "#c2185b", ol: "#2e9e5b", cpx: "#1f7fbf", opx: "#9a6b1f", pl: "#8e5bd0", mt: "#666666" };
var MIX_COLOR = "#d97706";
$("fxChips").innerHTML = MINERALS.map(function (m) {
  return '<button type="button" data-fx="' + m.key + '" aria-pressed="false">' + m.name + '</button>';
}).join("");
$("fxComp").innerHTML = MINERALS.filter(function (m) { return m.param; }).map(function (m) {
  return '<label>' + m.name + ' ' + m.param + '<input id="fxp_' + m.key + '" type="number" min="0" max="100" step="1" value="' + m.def + '"></label>';
}).join("");
function mineralPct(m) {
  if (!m.param) return 0;
  var v = Number($("fxp_" + m.key).value);
  return v >= 0 && v <= 100 ? v : m.def;
}
function mineralTitle(m) { return PETRO.title(m, mineralPct(m)); }
function syncFxTitles() {
  MINERALS.forEach(function (m) { $("fxChips").querySelector('[data-fx="' + m.key + '"]').title = mineralTitle(m); });
}
syncFxTitles();
function activeMinerals() {
  return MINERALS.filter(function (m) { return $("fxChips").querySelector('[data-fx="' + m.key + '"]').getAttribute("aria-pressed") === "true"; });
}
function fxMax() { return Number($("fxPct").value); }
function fxStep() { var st = Number($("fxStep").value), mx = fxMax(); return st > 0 && st < mx ? st : mx; }
/* The liquid left after removing up to fxMax % of the sample's anhydrous
   mass as the mineral, at every tick (fxStep %), projected */
function fractionationVectors(spec) {
  var max = fxMax(), list = activeMinerals();
  if (!state.comp || !state.res || !list.length || !(max > 0 && max <= 90)) return [];
  var base = state.comp.oxides, opts = readOptions(), fs = PETRO.steps(max, fxStep());
  return list.map(function (m) {
    var w = PETRO.wtPercent(m.ox(mineralPct(m) / 100), O.MW), pts = [], err = null;
    for (var i = 0; i < fs.length && !err; i++) {
      var r = PETRO.subtract(base, w, fs[i] / 100, O.OXIDES);
      if (r.short.length) { err = "too little " + r.short.join(", ") + " to remove " + fs[i] + " % " + m.name; break; }
      try {
        var c = new O.Composition(r.ox, { label: m.name, feRatio: 0.15, plagMode: opts.plagMode, vertexWeights: opts.vertexWeights });
        pts.push({ f: fs[i], res: O.projectSpec(c, spec), xyzC: O.tetraXYZ(c.cmasVec), xyzB: O.tetraXYZ(c.basaltVec) });
      } catch (e) { err = e.message; }
    }
    var last = pts[pts.length - 1];
    return { m: m, title: mineralTitle(m), pts: pts,
             err: err && last ? err + " (path stops at " + last.f + " %)" : err,
             res: last && last.res, xyzC: last && last.xyzC, xyzB: last && last.xyzB };
  });
}
/* Mixing: (1 - x) A + x B in wt %, for x = 0, 0.05 ... 1; A and B are the
   sample or any dataset row */
function mixEnds() {
  var out = [];
  if (state.comp) out.push({ key: "s", label: "Sample: " + state.comp.label, comp: state.comp });
  state.dataset.forEach(function (d, i) { out.push({ key: "d" + i, label: d.label, comp: d.comp }); });
  return out;
}
function fillMix() {
  var ends = mixEnds(), asm = $("stAsm"), was = asm.value;
  asm.innerHTML = '<option value="">None (FC)</option>' + ends.map(function (e) { return '<option value="' + e.key + '">' + esc(shortLabel(e.label)) + '</option>'; }).join("");
  if (ends.some(function (e) { return e.key === was; })) asm.value = was;
  ["mixA", "mixB"].forEach(function (id, j) {
    var sel = $(id), prev = sel.value;
    sel.innerHTML = ends.map(function (e) { return '<option value="' + e.key + '">' + esc(shortLabel(e.label)) + '</option>'; }).join("");
    if (ends.some(function (e) { return e.key === prev; })) sel.value = prev;
    else if (ends[j]) sel.value = ends[j].key;
  });
}
function mixingCurve(spec) {
  if (!$("mixOn").checked) return null;
  var ends = mixEnds(), pick = function (k) { return ends.filter(function (e) { return e.key === k; })[0]; };
  var a = pick($("mixA").value), b = pick($("mixB").value);
  if (!a || !b) return { err: "load a dataset to choose a second composition" };
  if (a.key === b.key) return { err: "choose two different compositions" };
  var opts = readOptions(), pts = [];
  for (var i = 0; i <= 20; i++) {
    var x = i / 20, ox = PETRO.mix(a.comp.oxides, b.comp.oxides, x, O.OXIDES);
    try {
      var c = new O.Composition(ox, { label: "mix", feRatio: 0.15, plagMode: opts.plagMode, vertexWeights: opts.vertexWeights }), res = null;
      try { res = O.projectSpec(c, spec); } catch (e) { res = null; }
      pts.push({ x: x, res: res, xyzC: O.tetraXYZ(c.cmasVec), xyzB: O.tetraXYZ(c.basaltVec) });
    } catch (e) { /* a mixture the model cannot read is left out */ }
  }
  return { a: a, b: b, pts: pts };
}
/* Multi-stage path: stages of crystallisation of mineral assemblages, with
   optional assimilation (AFC); the arithmetic is PETRO.staged */
var MIN_BY_KEY = {};
MINERALS.forEach(function (m) { MIN_BY_KEY[m.key] = m; });
var stages = [{ amt: 15, props: { ol: 1 } }, { amt: 25, props: { pl: 1, cpx: 1 } }];
function renderStages() {
  $("stRows").innerHTML = stages.map(function (st, i) {
    return '<div class="strow"><span>' + (i + 1) + '</span><input type="number" min="0" max="95" step="1" data-st="' + i + '" data-k="amt" value="' + st.amt
      + '" aria-label="Stage ' + (i + 1) + ': per cent of the parent crystallised">'
      + MINERALS.map(function (m) {
        return '<input type="number" min="0" step="any" data-st="' + i + '" data-k="' + m.key + '" value="' + (st.props[m.key] || "")
          + '" aria-label="Stage ' + (i + 1) + ': proportion of ' + m.mineral + '">';
      }).join("")
      + '<button type="button" class="btn ghost sm" data-del="' + i + '" title="Remove stage ' + (i + 1) + '" aria-label="Remove stage ' + (i + 1) + '"'
      + (stages.length < 2 ? " disabled" : "") + '>×</button></div>';
  }).join("");
  $("stAdd").disabled = stages.length >= 6;
}
function readStages() {
  Array.prototype.forEach.call($("stRows").querySelectorAll("input"), function (el) {
    var st = stages[+el.dataset.st], v = Number(el.value);
    if (el.dataset.k === "amt") st.amt = v; else st.props[el.dataset.k] = el.value.trim() === "" ? 0 : v;
  });
}
function stageText(st) {
  var tot = 0, keys = MINERALS.filter(function (m) { return st.props[m.key] > 0; });
  keys.forEach(function (m) { tot += st.props[m.key]; });
  return st.amt + " % " + keys.map(function (m) { return m.name + (keys.length > 1 ? " " + Math.round(st.props[m.key] / tot * 100) : ""); }).join(" + ");
}
function stagedPath(spec) {
  if (!$("stOn").checked || !state.comp || !state.res) return null;
  var step = Number($("fxStep").value), r = Number($("stR").value), opts = readOptions();
  var asm = mixEnds().filter(function (e) { return e.key === $("stAsm").value; })[0];
  if (!(r > 0)) asm = null;
  var out = PETRO.staged(state.comp.oxides, stages, function (k) {
    return PETRO.wtPercent(MIN_BY_KEY[k].ox(mineralPct(MIN_BY_KEY[k]) / 100), O.MW);
  }, asm ? asm.comp.oxides : null, asm ? r : 0, step > 0 ? step : 10, O.OXIDES);
  var name = asm ? "AFC" : "FC", pts = [], err = out.err;
  out.pts.forEach(function (q) {
    try {
      var c = new O.Composition(q.ox, { label: name, feRatio: 0.15, plagMode: opts.plagMode, vertexWeights: opts.vertexWeights });
      pts.push({ f: q.f, a: q.a, F: q.F, stage: q.stage, ox: q.ox, res: O.projectSpec(c, spec), xyzC: O.tetraXYZ(c.cmasVec), xyzB: O.tetraXYZ(c.basaltVec),
                 tip: name + ": " + q.f + " % crystallised (stage " + (q.stage + 1) + ", " + stageText(stages[q.stage]) + ")"
                   + (asm ? ", " + q.a + " % assimilated" : "") + ", liquid " + q.F + " % of the parent" });
    } catch (e) { err = err || e.message; }
  });
  var last = pts[pts.length - 1];
  var title = name + ": " + stages.map(stageText).join(", then ") + " (per cent of the parent)"
    + (asm ? ", assimilating " + asm.label + " at r = " + r : "");
  return { m: { key: "model", name: name }, model: true, label: name, title: title, pts: pts,
           err: err && last ? err + " (path stops at " + last.f + " %)" : err,
           res: last && last.res, xyzC: last && last.xyzC, xyzB: last && last.xyzB };
}
/* The modelled liquid line of descent as CSV: the parent, then one row per tick.
   Oxides are the liquid renormalised to 100 wt %, as MELTS and Petrolog report them. */
function stagedCSV(v) {
  var ox = O.OXIDES, keys = Object.keys(state.res.components);
  var head = ["step", "stage", "assemblage", "crystallised_pct_of_parent", "assimilated_pct_of_parent", "liquid_pct_of_parent"]
    .concat(ox.map(function (k) { return k + "_wt%"; }), keys.map(function (k) { return "proj_" + k; }), ["x", "y"]);
  var rows = [{ f: 0, a: 0, F: 100, stage: -1, ox: state.comp.oxides, res: state.res }].concat(v.pts);
  var out = [csvCell("# " + v.title + "; projection: " + state.res.title), head.map(csvCell).join(",")];
  rows.forEach(function (q, i) {
    var t = 0; ox.forEach(function (k) { t += q.ox[k] || 0; });
    out.push([i, q.stage + 1, q.stage < 0 ? "parent" : stageText(stages[q.stage]), q.f, q.a, q.F]
      .concat(ox.map(function (k) { return ((q.ox[k] || 0) / t * 100).toFixed(3); }),
              keys.map(function (k) { return q.res.components[k].toFixed(4); }),
              [q.res.xy[0].toFixed(5), q.res.xy[1].toFixed(5)]).map(csvCell).join(","));
  });
  return out.join("\r\n");
}
function mixTip(q, m) {
  var p = Math.round(q.x * 100);
  return p + " % " + m.b.label + " + " + (100 - p) + " % " + m.a.label;
}
/* Experimental CMAS liquids: compositions are reduced once, projected per diagram */
var LIQ_GROUPS = { solidus: ["solidus"], join: ["pierce_fo", "pierce_an"], gpa2: ["gpa2_path", "gpa2_points"], gpa3: ["gpa3_points"] };
var LIQ_COLORS = { solidus: "#d1495b", pierce_fo: "#00798c", pierce_an: "#3d9bd1", gpa2_path: "#c98b12", gpa2_points: "#c98b12", gpa3_points: "#5b8c3a" };
var LIQ_AUTHORS = { presnall1978: "Presnall et al. 1978", presnall1979: "Presnall et al. 1979",
                    liu2000: "Liu & Presnall 2000", milholland1998: "Milholland & Presnall 1998" };
var LIQ = (DATA.cmas_liquids ? DATA.cmas_liquids.series : []).map(function (s) {
  return { id: s.id, kind: s.kind, name: s.name, points: s.points.map(function (p) {
    var c = new O.Composition(p.oxides, { label: p.label });
    var tip = p.label + ": " + p.assemblage + ", " + (p.p_gpa < 0.01 ? "1 atm" : p.p_gpa + " GPa")
      + (p.t_c ? ", " + p.t_c + " °C" : "") + " (" + (LIQ_AUTHORS[p.source] || p.source) + ", " + p.table + ")";
    return { p: p, comp: c, tip: tip, xyzC: O.tetraXYZ(c.cmasVec), xyzB: O.tetraXYZ(c.basaltVec) };
  }) };
});
function activeLiquids() {
  var on = [];
  Array.prototype.forEach.call($("liqChips").querySelectorAll("button"), function (b) {
    if (b.getAttribute("aria-pressed") === "true") on = on.concat(LIQ_GROUPS[b.dataset.liq] || []);
  });
  return LIQ.filter(function (s) { return on.indexOf(s.id) >= 0; });
}
function liquidOverlay(spec) {
  return activeLiquids().map(function (s) {
    return { s: s, pts: s.points.map(function (q) {
      var r = null; try { r = O.projectSpec(q.comp, spec); } catch (e) { r = null; }
      return { q: q, res: r };
    }) };
  });
}
/* O'Hara (1968) boundary curves: stored as projected coordinates, so they are
   drawn only in a diagram with the same projection points and basis */
var CURVE_STYLE = { boundary: "", limit: "", tie: "2 3", natural: "7 4" };
function curveOverlay(spec) {
  var b = document.querySelector('#liqChips [data-liq="ohara1968"]');
  $("pressChips").classList.toggle("hidden", !b || b.getAttribute("aria-pressed") !== "true");
  if (!b || b.getAttribute("aria-pressed") !== "true" || !DATA.ohara_1968_curves) return null;
  var shown = [];
  Array.prototype.forEach.call($("pressChips").querySelectorAll("button"), function (p) {
    if (p.getAttribute("aria-pressed") === "true") shown.push(p.dataset.p);
  });
  var same = function (id) {
    var d = O.PROJECTIONS.filter(function (q) { return q.id === id; })[0];
    return d && d.space === spec.space && d.points.join() === spec.points.join() && d.basis.join() === spec.basis.join();
  };
  return { match: DATA.ohara_1968_curves.curves.filter(function (c) { return same(c.projection) && shown.indexOf(c.pressure) >= 0; }),
           any: DATA.ohara_1968_curves.curves.some(function (c) { return same(c.projection); }) };
}
/* one chip per pressure, all on at start; O'Hara drew 1 atm to 30 kb */
(function () {
  var ps = [];
  ((DATA.ohara_1968_curves && DATA.ohara_1968_curves.curves) || []).forEach(function (c) { if (ps.indexOf(c.pressure) < 0) ps.push(c.pressure); });
  ps.sort(function (a, b) { return (a === "1 atm" ? 0 : parseInt(a, 10)) - (b === "1 atm" ? 0 : parseInt(b, 10)); });
  $("pressChips").innerHTML = ps.map(function (p) {
    return '<button type="button" data-p="' + esc(p) + '" aria-pressed="true" title="Show O&#39;Hara&#39;s boundaries at ' + esc(p) + '">' + esc(p) + '</button>';
  }).join("");
  $("pressChips").addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true");
    runProjection();
  });
})();
function curvePressures() {
  var seen = [];
  (state.curves ? state.curves.match : []).forEach(function (c) { if (seen.indexOf(c.pressure) < 0) seen.push(c.pressure); });
  return seen.sort(function (a, b) { return (a === "1 atm" ? 0 : parseInt(a, 10)) - (b === "1 atm" ? 0 : parseInt(b, 10)); });
}
function curveFigs() {
  var seen = [];
  (state.curves ? state.curves.match : []).forEach(function (c) { if (seen.indexOf(c.figure) < 0) seen.push(c.figure); });
  return seen.sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b); });
}
function mixLegend() {
  var m = state.mix;
  return m && !m.err ? '<span><span class="sw" style="background:' + MIX_COLOR + '"></span>Mixing ' + esc(shortLabel(m.a.label)) + ' – '
    + esc(shortLabel(m.b.label)) + ' (ticks every 10 %)</span>' : "";
}
function liqLegend() {
  return (state.liq || []).map(function (L) {
    return '<span><span class="sw" style="background:' + LIQ_COLORS[L.s.id] + '"></span>' + esc(L.s.name) + '</span>';
  }).join("");
}
/* Seeded so the cloud does not jump on every redraw */
function rng(seed) {
  return function () {
    seed = (seed + 0x6D2B79F5) | 0;
    var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r) { var u = 0; while (!u) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); }
function monteCarlo(spec) {
  if (!$("mcOn").checked || !state.comp) return null;
  var sig = Number($("mcSig").value) / 100, n = Math.round(Number($("mcN").value));
  if (!(sig > 0 && sig <= 0.5) || !(n >= 10 && n <= 5000)) return { error: "uncertainty: 1σ must be 0.1–50 % and draws 10–5000" };
  var raw = readOxides(), opts = readOptions(), r = rng(20261204), pts = [], groups = {}, fails = 0;
  for (var i = 0; i < n; i++) {
    var ox = {};
    Object.keys(raw).forEach(function (k) {
      var v = raw[k];
      ox[k] = NUMBER_RE.test(v) ? Math.max(0, Number(v) * (1 + sig * gauss(r))) : v;
    });
    try {
      var c = new O.Composition(ox, opts), res = null;
      try { res = state.res ? O.projectSpec(c, spec) : null; } catch (e) { res = null; }
      pts.push({ res: res, xyzC: O.tetraXYZ(c.cmasVec), xyzB: O.tetraXYZ(c.basaltVec) });
      groups[c.ytGroup] = (groups[c.ytGroup] || 0) + 1;
    } catch (e) { fails++; }
  }
  var stats = {}, xy = pts.filter(function (p) { return p.res; }).map(function (p) { return p.res.xy; });
  if (state.res) Object.keys(state.res.components).forEach(function (k) {
    var v = pts.filter(function (p) { return p.res; }).map(function (p) { return p.res.components[k]; });
    if (!v.length) return;                     // no draw reached the plane
    var mean = v.reduce(function (a, b) { return a + b; }, 0) / v.length;
    var sd = Math.sqrt(v.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / Math.max(1, v.length - 1));
    stats[k] = { mean: mean, sd: sd };
  });
  return { n: n, sig: sig, pts: pts, groups: groups, fails: fails, stats: stats, ellipse: ellipse95(xy) };
}
/* 95 % confidence ellipse of 2-D points: centre, semi-axes, angle (rad) */
function ellipse95(xy) {
  if (xy.length < 10) return null;
  var mx = 0, my = 0; xy.forEach(function (p) { mx += p[0]; my += p[1]; }); mx /= xy.length; my /= xy.length;
  var sxx = 0, syy = 0, sxy = 0;
  xy.forEach(function (p) { var dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; });
  var k = xy.length - 1; sxx /= k; syy /= k; sxy /= k;
  var tr = (sxx + syy) / 2, det = Math.sqrt(Math.max(0, (sxx - syy) * (sxx - syy) / 4 + sxy * sxy));
  var l1 = tr + det, l2 = Math.max(0, tr - det), chi = 5.991;      // chi-square, 2 d.f., p = 0.95
  return { cx: mx, cy: my, a: Math.sqrt(chi * l1), b: Math.sqrt(chi * l2), angle: 0.5 * Math.atan2(2 * sxy, sxx - syy) };
}
function renderMC() {
  var el = $("mcout"), mc = state.mc;
  if (!mc) { el.innerHTML = ""; return; }
  if (mc.error) { el.innerHTML = '<div class="callout">' + esc(mc.error) + '</div>'; return; }
  var h = '<h2 class="sec">Uncertainty <small>' + mc.n + ' draws, 1σ ' + (mc.sig * 100).toFixed(1) + ' % of each oxide</small></h2>';
  if (Object.keys(mc.stats).length) {
    h += '<table><tr><th>Component</th><th class="n">mean</th><th class="n">± 1σ</th></tr>';
    Object.keys(mc.stats).forEach(function (k) {
      h += '<tr><td>' + chemHTML(k) + '</td><td class="n">' + fmt(mc.stats[k].mean, 2) + '</td><td class="n">' + fmt(mc.stats[k].sd, 2) + '</td></tr>';
    });
    h += '</table>';
  }
  var total = mc.n - mc.fails, g = Object.keys(mc.groups).sort(function (a, b) { return mc.groups[b] - mc.groups[a]; });
  h += '<div class="sub" style="margin-top:4px">Yoder &amp; Tilley group across the draws: ' + g.map(function (k) {
    return esc(k.split(" (")[0]) + " " + (100 * mc.groups[k] / total).toFixed(0) + " %";
  }).join("; ") + (mc.fails ? " (" + mc.fails + " draws unusable)" : "") + '</div>';
  el.innerHTML = h;
}

// ------------------------------------------------------- help bubbles
/* .helptip[data-tip]: shown on hover, keyboard focus or tap; Esc, blur, a
   tap elsewhere or scrolling hides it. One shared bubble, role=tooltip. */
var bubble = document.createElement("div"), bubbleFor = null, bubbleSticky = false;
bubble.id = "helpbubble"; bubble.className = "helpbubble hidden"; bubble.setAttribute("role", "tooltip");
document.body.appendChild(bubble);
function showHelp(el, sticky) {
  bubble.textContent = el.getAttribute("data-tip"); bubble.classList.remove("hidden");
  var r = el.getBoundingClientRect(), w = Math.min(320, window.innerWidth - 32);
  bubble.style.width = w + "px";
  bubble.style.left = Math.max(16, Math.min(r.left, window.innerWidth - 16 - w)) + "px";
  var top = r.bottom + 6, bh = bubble.offsetHeight;
  if (top + bh > window.innerHeight - 8) top = Math.max(8, r.top - 6 - bh);
  bubble.style.top = top + "px";
  if (bubbleFor && bubbleFor !== el) bubbleFor.removeAttribute("aria-describedby");
  el.setAttribute("aria-describedby", "helpbubble"); bubbleFor = el; bubbleSticky = !!sticky;
}
function hideHelp() {
  bubble.classList.add("hidden");
  if (bubbleFor) bubbleFor.removeAttribute("aria-describedby");
  bubbleFor = null; bubbleSticky = false;
}
function helpEl(t) { return t && t.closest ? t.closest(".helptip[data-tip]") : null; }
document.addEventListener("mouseover", function (e) { var h = helpEl(e.target); if (h && h !== bubbleFor) showHelp(h, false); });
document.addEventListener("mouseout", function (e) {
  var h = helpEl(e.target); if (h && h === bubbleFor && !bubbleSticky && !h.contains(e.relatedTarget)) hideHelp();
});
document.addEventListener("focusin", function (e) { var h = helpEl(e.target); if (h) showHelp(h, false); });
document.addEventListener("focusout", function (e) { if (helpEl(e.target) === bubbleFor) hideHelp(); });
document.addEventListener("click", function (e) {
  var h = helpEl(e.target);
  if (h) { if (h === bubbleFor && bubbleSticky) hideHelp(); else showHelp(h, true); }
  else if (bubbleFor) hideHelp();
});
document.addEventListener("keydown", function (e) {
  var h = helpEl(e.target);
  var fig = e.key === "Escape" && !bubbleFor && document.querySelector("details.expopts[open]");
  if (fig) { fig.open = false; fig.querySelector("summary").focus(); return; }
  if (e.key === "Escape" && bubbleFor) hideHelp();
  else if (h && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); if (bubbleFor === h) hideHelp(); else showHelp(h, true); }
});
// scrolling (including the scroll that brings a focused label into view) moves the bubble with its label
window.addEventListener("scroll", function () {
  if (!bubbleFor) return;
  if (document.contains(bubbleFor)) showHelp(bubbleFor, bubbleSticky); else hideHelp();
}, true);

// -------------------------------------------------------------- rendering
function renderAll() {
  hideHelp();
  renderClass(); renderWarnings(); renderProj(); renderMC(); renderComp(); renderAssume(); renderTable();
  draw3D(); draw2D(); renderInspector();
}
function groupNumber(g) { var m = /^(\d)\./.exec(g || ""); return m ? m[1] : "0"; }
function renderClass() {
  var r = state.rep, el = $("classout");
  if (!r) { el.innerHTML = '<span class="muted">Enter a composition.</span>'; return; }
  var g = r.ytGroup, short = g.replace(/^\d\.\s*/, "");
  var h = '<b class="badge g' + groupNumber(g) + '" title="Yoder & Tilley (1962) normative group">' + esc(short) + '</b>'
    + '<div class="sub">CMAS subvolume: ' + esc(r.cmasSubspace) + '</div>'
    + '<table class="planes" style="margin-top:8px"><tr><th>Dividing plane</th><th class="n">side</th><th>meaning</th></tr>';
  (state.space === "cmas" ? r.cmasPlanes : r.basaltPlanes).forEach(function (p) {
    h += '<tr><td>' + esc(p.plane) + '</td><td class="n">' + esc(p.sign) + '</td><td>' + esc(p.side) + '</td></tr>';
  });
  el.innerHTML = h + '</table>';
}
/* warnings surface as callouts; routine assumptions stay in the drawer */
function renderWarnings() {
  var out = [];
  if (state.rep) state.rep.assumptions.forEach(function (a) { if (/^WARNING/.test(a)) out.push(["", a.replace(/^WARNING:\s*/, "")]); });
  if (state.res) state.res.warnings.forEach(function (w) { out.push(["", w]); });
  if (state.err) out.push(["bad", state.err]);
  $("warnout").innerHTML = out.map(function (w) {
    return '<div class="callout ' + w[0] + '" role="note">&#9888; ' + esc(w[1]) + '</div>';
  }).join("");
}
function renderProj() {
  var el = $("projout");
  if (state.err) { el.innerHTML = '<div class="bad">' + esc(state.err) + '</div>'; return; }
  var r = state.res; if (!r) { el.innerHTML = "&mdash;"; return; }
  var h = '<div><b style="font-weight:600">' + esc(r.title) + '</b></div>' + (r.source ? '<div class="sub" style="margin-top:2px">' + esc(r.source) + '</div>' : "")
    + '<table style="margin-top:6px"><tr><th>Component</th><th class="n">wt %</th><th class="n">formula units ' + copyBtn("proj") + '</th></tr>';
  Object.keys(r.components).forEach(function (k) {
    h += '<tr><td>' + chemHTML(k) + '</td><td class="n">' + fmt(r.components[k], 3) + '</td><td class="n">' + fmt(r.formulaUnits[k], 4) + '</td></tr>';
  });
  h += '</table><div class="sub">Plot x = ' + fmt(r.xy[0], 4) + ', y = ' + fmt(r.xy[1], 4)
    + ' (unit-side ' + (r.diagram === "ternary" ? "triangle" : "join") + ') &middot; <span class="helptip" tabindex="0" role="button" data-tip="'
    + esc("How strongly errors in the analysis are amplified by solving for the projection. Near 1-10: well conditioned. Above "
      + O.COND_WARN + ": the projection points and plane are nearly dependent and the result is flagged as unreliable.")
    + '">condition number</span> ' + fmt(r.conditionNumber, 1) + '</div>';
  r.projectionLine.forEach(function (l) {
    h += '<div class="sub helptip" tabindex="0" role="button" style="margin-top:2px" data-tip="' + esc("Amount of the projection phase (formula units per 100 g)"
      + " added to or subtracted from the sample to reach the plane. Negative: the phase is added, i.e. the sample lies on the far side of the plane"
      + " from that phase. Its size says how far the sample is from the plane, not how good the result is.") + '">' + esc(l) + '</div>';
  });
  if (r.note) h += '<div class="sub">' + esc(r.note) + '</div>';
  el.innerHTML = h;
}
var FELSIC = ["quartz", "orthoclase", "albite", "anorthite", "nepheline", "leucite", "kalsilite", "acmite", "sodium_metasilicate", "corundum"];
var MAFIC = ["diopside", "hypersthene", "olivine", "wollastonite", "larnite", "magnetite", "ilmenite", "chromite", "hematite", "apatite", "rutile"];
function mineralName(k) { k = k.replace(/_/g, " "); return k.charAt(0).toUpperCase() + k.slice(1); }
/* one-click copy of a result block as tab-separated text (pastes into a spreadsheet as two rows) */
function copyBtn(what) {
  return ' <button type="button" class="copytsv" data-copy="' + what + '" title="Copy as tab-separated values" aria-label="Copy as tab-separated values">TSV</button>';
}
function resultTSV(what) {
  var r = state.rep, p = state.res, keys, vals, lab = (state.comp && state.comp.label) || "sample";
  if (what === "cmas") { keys = ["C", "M", "A", "S"]; vals = keys.map(function (k) { return r.cmasPct[k]; }); }
  else if (what === "basalt") { keys = ["Di", "Ol", "Ne", "Qz"]; vals = keys.map(function (k) { return r.basaltPct[k]; }); }
  else { keys = Object.keys(p.components); vals = keys.map(function (k) { return p.components[k]; }); }
  return ["label"].concat(keys).join("\t") + "\n" + [lab].concat(vals.map(function (v) { return v.toFixed(4); })).join("\t") + "\n";
}
document.addEventListener("click", function (e) {
  var b = e.target.closest && e.target.closest("button.copytsv"); if (!b) return;
  try { copyText(resultTSV(b.dataset.copy)); } catch (err) { toast("Nothing to copy yet"); }
});
function renderComp() {
  var r = state.rep, el = $("compout");
  if (!r) { el.innerHTML = "&mdash;"; return; }
  var h = '<div class="strip"><div class="box"><h3>CMAS (wt %)' + copyBtn("cmas") + '</h3>';
  ["C", "M", "A", "S"].forEach(function (k) { h += '<div class="kv"><span>' + k + '</span><span>' + fmt(r.cmasPct[k], 2) + '</span></div>'; });
  h += '</div><div class="box"><h3>Di-Ol-Ne-Qz (wt %)' + copyBtn("basalt") + '</h3>';
  ["Di", "Ol", "Ne", "Qz"].forEach(function (k) { h += '<div class="kv"><span>' + k + '</span><span>' + fmt(r.basaltPct[k], 2) + '</span></div>'; });
  h += '</div></div>';
  function col(keys) {
    var rows = keys.filter(function (k) { return r.norm[k] > 0.005; });
    return '<table><tr><th>' + (keys === FELSIC ? "Felsic" : "Mafic and accessory") + '</th><th class="n">wt %</th></tr>'
      + (rows.length ? rows.map(function (k) { return '<tr><td>' + esc(mineralName(k)) + '</td><td class="n">' + fmt(r.norm[k], 2) + '</td></tr>'; }).join("")
                     : '<tr><td class="muted">none</td><td></td></tr>') + '</table>';
  }
  var total = 0; Object.keys(r.norm).forEach(function (k) { total += r.norm[k]; });
  h += '<div class="norm2" style="margin-top:10px">' + col(FELSIC) + col(MAFIC) + '</div>'
    + '<div class="sub">CIPW norm total ' + fmt(total, 2) + ' wt%</div>';
  el.innerHTML = h;
}
function renderAssume() {
  var el = $("assumeout");
  if (!state.rep) { el.innerHTML = "&mdash;"; $("assumeSum").textContent = "Assumptions applied"; return; }
  var list = state.rep.assumptions.filter(function (a) { return !/^WARNING/.test(a); });
  $("assumeSum").textContent = "Assumptions applied (" + list.length + ")";
  el.innerHTML = list.length ? '<ul>' + list.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul>'
    : '<span class="muted">None beyond the standard reduction.</span>';
}
function resultRows() {
  var rows = [];
  if (state.res) rows.push({ i: -1, label: state.comp.label, rep: state.rep, res: state.res, group: "" });
  state.dataRes.forEach(function (d, i) { if (d.res) rows.push({ i: i, label: d.label, rep: d.rep, res: d.res, group: dataTag(d), color: dataColor(d) }); });
  return rows;
}
function renderTable() {
  var el = $("tabout"), rows = resultRows(), skipped = state.dataRes.filter(function (d) { return d.err; });
  var note = skipped.length ? '<div class="callout">' + skipped.length
    + ' dataset composition(s) cannot be shown in this projection: ' + esc(skipped[0].err) + '</div>' : "";
  if (!rows.length) { el.innerHTML = '<div class="muted">Nothing calculated yet.</div>' + note; return; }
  var keys = Object.keys(rows[0].res.components), groups = rows.some(function (r) { return r.group; });
  var h = '<table><tr><th>Sample</th>' + (groups ? '<th>' + esc(colorLabel()) + '</th>' : "") + keys.map(function (k) { return '<th class="n">' + chemHTML(k) + '</th>'; }).join("")
    + '<th class="n">x</th><th class="n">y</th><th>Yoder &amp; Tilley group</th></tr>';
  rows.forEach(function (r) {
    h += '<tr data-i="' + r.i + '" tabindex="0"><td>' + esc(r.label) + '</td>'
      + (groups ? '<td>' + (r.i >= 0 ? '<span class="sw" style="background:' + esc(r.color) + '"></span>' : "") + esc(r.group) + '</td>' : "")
      + keys.map(function (k) { return '<td class="n">' + fmt(r.res.components[k], 2) + '</td>'; }).join("")
      + '<td class="n">' + fmt(r.res.xy[0], 4) + '</td><td class="n">' + fmt(r.res.xy[1], 4) + '</td><td>' + esc(r.rep.ytGroup.split(" (")[0]) + '</td></tr>';
  });
  el.innerHTML = h + '</table>' + note;
  markTable();
}

// --------------------------------------------------------- dataset colours
/* state.colorBy: "" one colour | "__color" the CSV colour column |
   "__mg" Mg# | any CSV column (text -> categories, numbers -> 6 bands) */
var COLORS = window.OharaColors, scaleCache = null;
function mgNumber(comp) {
  var mg = (comp.oxides.MgO || 0) / 40.304, fe = (comp.oxides.FeO || 0) / 71.844;
  return mg + fe > 0 ? 100 * mg / (mg + fe) : "";
}
function colorValue(d) {
  var c = state.colorBy;
  if (c === "__mg") return mgNumber(d.comp);
  if (!c || c === "__color") return d.group || "";
  return d.meta && d.meta[c] !== undefined && d.meta[c] !== null ? d.meta[c] : "";
}
function colorLabel() {
  return state.colorBy === "__mg" ? "Mg#" : !state.colorBy || state.colorBy === "__color" ? "Group" : state.colorBy;
}
function dataTag(d) {
  var v = colorValue(d);
  return typeof v === "number" ? v.toFixed(1) : String(v);
}
function colorScale() {
  if (!state.colorBy || state.colorBy === "__color" || !COLORS) return null;
  var dark = effectiveTheme() === "dark";
  if (scaleCache && scaleCache.ds === state.dataset && scaleCache.by === state.colorBy && scaleCache.dark === dark) return scaleCache.s;
  scaleCache = { ds: state.dataset, by: state.colorBy, dark: dark, s: COLORS.scale(state.dataset.map(colorValue), dark) };
  return scaleCache.s;
}
function dataColor(d) {
  var sc = colorScale();
  if (sc) return sc.colorOf(colorValue(d));
  if (state.colorBy === "__color" && d.color) return d.color;
  return cssVar("--data");
}
function legendHTML() {
  var h = '<span><span class="sw" style="background:var(--sample)"></span>Sample</span>';
  if (state.dataRes.length) {
    var sc = colorScale();
    if (sc) {
      h += '<span class="lgtitle">' + esc(colorLabel()) + (sc.type === "num" ? " (equal bands)" : "") + ':</span>';
      sc.entries.forEach(function (e) { h += '<span><span class="sw" style="background:' + esc(e.color) + '"></span>' + esc(e.label) + '</span>'; });
    } else if (state.colorBy === "__color") {
      var seen = {};
      state.dataRes.forEach(function (d) {
        var c = dataColor(d); if (seen[c]) return; seen[c] = 1;
        h += '<span><span class="sw" style="background:' + esc(c) + '"></span>' + esc(d.group || "Dataset") + '</span>';
      });
    } else h += '<span><span class="sw" style="background:var(--data)"></span>Dataset</span>';
  }
  return h + '<span><span class="sw" style="background:var(--ref)"></span>Reference phases</span>';
}
function fillColorBy(columns, hasColor, groupKey) {
  var sel = $("colorBy"), opts = [["", "One colour"]];
  if (hasColor) opts.push(["__color", "Colour column of the file"]);
  opts.push(["__mg", "Mg# (molar, Fe\u00b2\u207a)"]);
  columns.forEach(function (c) { opts.push([c, c]); });
  sel.innerHTML = opts.map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join("");
  state.colorBy = hasColor ? "__color" : groupKey || "";
  sel.value = state.colorBy;
  $("colorByRow").classList.toggle("hidden", !state.dataset.length);
}

// ------------------------------------------------------- linked selection
/* One highlighted composition across the 3-D view, the projected diagram
   and the results table: i = index into state.dataRes, -1 = the sample.
   Hover highlights; a click pins it and opens the inspector. */
state.hover = null; state.pin = null;
function hlIndex() { return state.hover !== null ? state.hover : state.pin; }
function hlRow(i) {
  if (i === -1) return state.comp ? { label: state.comp.label, comp: state.comp, rep: state.rep, res: state.res, err: state.err, sample: true } : null;
  return i === null ? null : state.dataRes[i] || null;
}
function setHover(i) {
  if (i === undefined) i = null;
  if (i === state.hover) return;
  state.hover = i; applyHL(false);
}
function togglePin(i) { state.pin = state.pin === i ? null : i; state.hover = null; applyHL(true); }
function ring2D() {
  var old = $("hlring"); if (old) old.remove();
  var i = hlIndex(), svg = document.querySelector("#svgwrap svg");
  if (i === null || !svg) return;
  var pt = svg.querySelector('[data-i="' + i + '"]'); if (!pt) return;
  var c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  c.id = "hlring"; c.setAttribute("cx", pt.getAttribute("cx")); c.setAttribute("cy", pt.getAttribute("cy"));
  c.setAttribute("r", i === -1 ? 11 : 9); c.setAttribute("fill", "none"); c.setAttribute("stroke", cssVar("--ink"));
  c.setAttribute("stroke-width", "2"); c.setAttribute("pointer-events", "none");
  svg.appendChild(c);
}
function markTable() {
  var i = hlIndex();
  document.querySelectorAll("#tabout tr[data-i]").forEach(function (tr) {
    var on = Number(tr.dataset.i) === i;
    tr.classList.toggle("hl", on); tr.setAttribute("aria-selected", Number(tr.dataset.i) === state.pin ? "true" : "false");
  });
}
function renderInspector() {
  var el = $("inspector"), i = state.pin, row = i === null ? null : hlRow(i);
  if (!row) { el.classList.add("hidden"); el.innerHTML = ""; if (i !== null) state.pin = null; return; }
  var ox = row.comp.oxides, oxs = OXIDE_FIELDS.filter(function (k) { return ox[k] > 0; })
    .map(function (k) { return chemHTML(k) + "&nbsp;" + fmt(ox[k], 2); }).join(" &middot; ");
  var tag = row.sample ? "sample" : dataTag(row), mg = mgNumber(row.comp);
  var h = '<div class="insp-head"><b>' + esc(row.label) + '</b>' + (tag ? ' <span class="muted">[' + esc(tag) + ']</span>' : "")
    + '<button class="btn ghost sm" id="inspClose" aria-label="Clear the selection">&times;</button></div>';
  h += '<div>' + esc(row.rep.ytGroup) + (mg !== "" ? ' &middot; Mg# ' + fmt(mg, 1) : "") + '</div>';
  if (row.res) {
    h += '<div>Plot x = ' + fmt(row.res.xy[0], 4) + ', y = ' + fmt(row.res.xy[1], 4) + ' &middot; '
      + Object.keys(row.res.components).map(function (k) { return chemHTML(k) + " " + fmt(row.res.components[k], 1) + " %"; }).join(", ") + '</div>';
    (row.res.projectionLine || []).forEach(function (l) { h += '<div class="muted">' + esc(l) + '</div>'; });
  } else h += '<div class="warn">Not in this projection' + (row.err ? ": " + esc(row.err) : "") + '</div>';
  h += '<div class="muted insp-ox">' + oxs + ' <span class="muted">(wt %, as used)</span></div>';
  el.innerHTML = h; el.classList.remove("hidden");
}
function applyHL(pinChanged) {
  ring2D(); markTable(); draw3D();
  if (pinChanged) renderInspector();
}
$("inspector").addEventListener("click", function (e) { if (e.target.closest("#inspClose")) togglePin(state.pin); });
document.addEventListener("keydown", function (e) {
  if (e.key === "Escape" && state.pin !== null && !document.querySelector("dialog[open]")) togglePin(state.pin);
});
(function () {
  var wrap = $("svgwrap"), tab = $("tabout");
  function idx(t) { var el = t.closest && t.closest("[data-i]"); return el ? Number(el.dataset.i) : null; }
  wrap.addEventListener("mouseover", function (e) { setHover(idx(e.target)); });
  wrap.addEventListener("mouseleave", function () { setHover(null); });
  wrap.addEventListener("click", function (e) { var i = idx(e.target); if (i !== null) togglePin(i); });
  tab.addEventListener("mouseover", function (e) { setHover(idx(e.target)); });
  tab.addEventListener("mouseleave", function () { setHover(null); });
  tab.addEventListener("click", function (e) { var i = idx(e.target); if (i !== null) togglePin(i); });
  tab.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    var i = idx(e.target); if (i === null) return;
    e.preventDefault(); togglePin(i);
  });
})();

/* 2-D zoom and pan: Ctrl + wheel (or a trackpad pinch) or a two-finger pinch about the pointer,
   + and - keys or buttons about the centre; drag or arrow keys pan */
function zoom2d(f, at) {
  var V = state.view2d, z = Math.min(8, Math.max(1, V.z * f));
  if (z === V.z || !V.C) return;
  if (at) {                                  // keep the diagram point under the pointer in place
    var w = [V.c[0] + (at[0] - V.C[0]) / V.z, V.c[1] + (at[1] - V.C[1]) / V.z];
    V.c = [w[0] - (at[0] - V.C[0]) / z, w[1] - (at[1] - V.C[1]) / z];
  }
  V.z = z; draw2D();
}
function pan2d(dx, dy) { var V = state.view2d; if (V.z === 1) return; V.c = [V.c[0] - dx / V.z, V.c[1] - dy / V.z]; draw2D(); }
(function () {
  var wrap = $("svgwrap"), drag = null, swallow = false, frame = 0, touches = {}, pinch = null;
  function touchPair() { var k = Object.keys(touches); return k.length === 2 ? [touches[k[0]], touches[k[1]]] : null; }
  function svgPoint(e) {
    var svg = wrap.querySelector("svg"), m = svg && svg.getScreenCTM(); if (!m) return null;
    var p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; p = p.matrixTransform(m.inverse());
    return [p.x, p.y];
  }
  wrap.addEventListener("wheel", function (e) {
    if (!(e.ctrlKey || e.metaKey)) return;     // a plain wheel still scrolls the page
    e.preventDefault(); zoom2d(e.deltaY < 0 ? 1.2 : 1 / 1.2, svgPoint(e));
  }, { passive: false });
  wrap.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "touch") {            // two fingers pinch-zoom about their midpoint
      touches[e.pointerId] = { x: e.clientX, y: e.clientY };
      var t = touchPair();
      if (t) {
        drag = null; wrap.classList.remove("panning");
        Object.keys(touches).forEach(function (id) { try { wrap.setPointerCapture(+id); } catch (_) {} });
        pinch = { d: Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y) };
        return;
      }
    }
    if (state.view2d.z === 1 || e.button !== 0) return;
    drag = { id: e.pointerId, last: svgPoint(e), x: e.clientX, y: e.clientY, moved: false };
  });
  wrap.addEventListener("pointermove", function (e) {
    if (touches[e.pointerId]) { touches[e.pointerId] = { x: e.clientX, y: e.clientY }; }
    if (pinch && touches[e.pointerId]) {
      var t = touchPair(); if (!t) return;
      var d = Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y);
      if (pinch.d > 0 && Math.abs(d / pinch.d - 1) > 0.02) {
        zoom2d(d / pinch.d, svgPoint({ clientX: (t[0].x + t[1].x) / 2, clientY: (t[0].y + t[1].y) / 2 }));
        pinch.d = d; pinch.used = true;
      }
      return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
    if (!drag.moved) { drag.moved = true; wrap.setPointerCapture(e.pointerId); wrap.classList.add("panning"); }
    var p = svgPoint(e); if (!p || !drag.last) return;
    var V = state.view2d, d = [p[0] - drag.last[0], p[1] - drag.last[1]];
    V.c = [V.c[0] - d[0] / V.z, V.c[1] - d[1] / V.z];
    drag.last = p;                               // the frame is fixed in SVG units, so the next point stays comparable
    if (!frame) frame = requestAnimationFrame(function () { frame = 0; draw2D(); });
  });
  function end(e) {
    delete touches[e.pointerId];
    if (pinch) {                                // lifting one finger ends the pinch; no click from it
      if (pinch.used) { swallow = true; setTimeout(function () { swallow = false; }, 0); }
      pinch = null; return;
    }
    if (drag && drag.moved && e.type === "pointerup") {   // the click, if any, follows in the same task
      swallow = true; setTimeout(function () { swallow = false; }, 0);
    }
    drag = null; wrap.classList.remove("panning");
  }
  wrap.addEventListener("pointerup", end);
  wrap.addEventListener("pointercancel", end);
  wrap.addEventListener("click", function (e) { if (swallow) { swallow = false; e.stopPropagation(); } }, true);   // a drag is not a click
  wrap.addEventListener("keydown", function (e) {
    var k = e.key, st = e.shiftKey ? 120 : 40;
    if (k === "+" || k === "=") zoom2d(1.25);
    else if (k === "-" || k === "_") zoom2d(1 / 1.25);
    else if (k === "0" || k === "r" || k === "R") { state.view2d.z = 1; draw2D(); }
    else if (state.view2d.z > 1 && k.indexOf("Arrow") === 0)
      pan2d(k === "ArrowLeft" ? st : k === "ArrowRight" ? -st : 0, k === "ArrowUp" ? st : k === "ArrowDown" ? -st : 0);
    else return;
    e.preventDefault();
  });
  $("z2in").addEventListener("click", function () { zoom2d(1.25); });
  $("z2out").addEventListener("click", function () { zoom2d(1 / 1.25); });
  $("z2reset").addEventListener("click", function () { state.view2d.z = 1; draw2D(); });
})();

// -------------------------------------------------------------------- 2-D
var SVG_W = 640, SVG_H = 650, PAD = 74, TOP = 96;
function draw2D() {
  var wrap = $("svgwrap"), spec = state.spec;
  if (!spec) { wrap.innerHTML = ""; return; }
  var ink = cssVar("--ink"), muted = cssVar("--muted"), line = cssVar("--line"), panel = cssVar("--panel");
  var cSample = cssVar("--sample"), cRef = cssVar("--ref");
  var side = SVG_W - 2 * PAD, binary = spec.basis.length === 2;
  var baseY = binary ? TOP + 220 : TOP + (Math.sqrt(3) / 2) * side + 10;
  var H = binary ? TOP + 330 : SVG_H;
  /* zoom: z about the view centre V.c (unzoomed diagram units), drawn at the
     centre of the plot area; points, lines and labels keep their size */
  var bounds = { x0: 4, y0: TOP - 10, x1: SVG_W - 4, y1: H - 4 };
  var V = state.view2d, vkey = spec.space + spec.points.join() + "|" + spec.basis.join();
  if (V.key !== vkey) { V.key = vkey; V.z = 1; V.c = null; }
  V.C = [SVG_W / 2, (bounds.y0 + bounds.y1) / 2];
  if (!V.c || V.z === 1) V.c = V.C.slice();
  var ymin = binary ? baseY : baseY - Math.sqrt(3) / 2 * side;
  V.c = [Math.min(PAD + side, Math.max(PAD, V.c[0])), Math.min(baseY, Math.max(ymin, V.c[1]))];
  var Z = V.z;
  function P(x, y) {
    var px = PAD + x * side, py = baseY - y * side;
    return Z === 1 ? [px, py] : [V.C[0] + Z * (px - V.c[0]), V.C[1] + Z * (py - V.c[1])];
  }
  var s = [], reserved = [], items = [], offDiagram = [], ticks = [], markers = [];
  /* named layers (Inkscape and Illustrator open them as layers) */
  var layerOpen = false;
  function layer(id, name) {
    s.push((layerOpen ? '</g>' : '') + '<g id="layer-' + id + '" inkscape:groupmode="layer" inkscape:label="' + name + '">');
    layerOpen = true;
  }
  function inView(p) { return p[0] >= bounds.x0 && p[0] <= bounds.x1 && p[1] >= bounds.y0 && p[1] <= bounds.y1; }
  function txt(x, y, t, anchor, size, fill, weight) {
    return '<text x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" text-anchor="' + anchor + '" font-size="' + size
      + '" fill="' + fill + '"' + (weight ? ' font-weight="' + weight + '"' : "")
      + ' stroke="' + panel + '" stroke-width="3" stroke-linejoin="round" paint-order="stroke">' + esc(t) + '</text>';
  }
  function ln(a, b, c, w, dash, op) {
    return '<line x1="' + a[0].toFixed(1) + '" y1="' + a[1].toFixed(1) + '" x2="' + b[0].toFixed(1) + '" y2="' + b[1].toFixed(1)
      + '" stroke="' + c + '" stroke-width="' + w + '"' + (dash ? ' stroke-dasharray="' + dash + '"' : "")
      + (op ? ' stroke-opacity="' + op + '"' : "") + '/>';
  }
  function mix(a, b, f) { return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; }

  s.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + SVG_W + ' ' + H + '" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" font-family="Segoe UI, Arial, sans-serif" role="img" aria-label="' + esc(spec.title || "projection") + '">');
  s.push('<rect class="bg" width="100%" height="100%" fill="' + panel + '"/>');
  s.push(txt(SVG_W / 2, 30, spec.title || "", "middle", 15, ink, 600));
  s.push(txt(SVG_W / 2, 50, "Projected from " + spec.points.join(" + ") + " · weight per cent", "middle", 12, muted));
  if (spec.source) s.push(txt(SVG_W / 2, 67, spec.source, "middle", 11, muted));
  reserved.push({ x0: 0, y0: 0, x1: SVG_W, y1: 76 });
  if (Z > 1) s.push('<defs><clipPath id="clip2d"><rect x="' + bounds.x0 + '" y="' + bounds.y0 + '" width="' + (bounds.x1 - bounds.x0)
    + '" height="' + (bounds.y1 - bounds.y0) + '"/></clipPath></defs><g clip-path="url(#clip2d)">');
  layer("frame", "Frame");

  var vertexPts;
  if (binary) {
    var a = P(0, 0), b = P(1, 0);
    vertexPts = [a, b];
    s.push(ln(a, b, ink, 1.6));
    for (var i = 0; i <= 10; i++) {
      var p = P(i / 10, 0);
      s.push(ln(p, [p[0], p[1] + 6], ink, 1));
      if (i % 2 === 0) ticks.push({ x: p[0], y: p[1] + 19, t: String(i * 10), anchor: "middle" });
    }
    s.push(txt(a[0], a[1] - 16, spec.basis[0], "middle", 14, ink, 600));
    s.push(txt(b[0], b[1] - 16, spec.basis[1], "middle", 14, ink, 600));
    s.push(txt(SVG_W / 2, a[1] + 42, "wt % " + spec.basis[1] + " (of " + spec.basis[0] + " + " + spec.basis[1] + ")", "middle", 11, muted));
    reserved.push({ x0: 0, y0: a[1] + 2, x1: SVG_W, y1: a[1] + 48 });
    [a, b].forEach(function (v) { reserved.push({ x0: v[0] - 20, y0: v[1] - 32, x1: v[0] + 20, y1: v[1] - 10 }); });
  } else {
    var v0 = P(0, 0), v1 = P(1, 0), v2 = P(0.5, Math.sqrt(3) / 2);
    vertexPts = [v0, v1, v2];
    for (var g = 1; g < 10; g++) {
      var f = g / 10;
      s.push(ln(mix(v0, v2, f), mix(v1, v2, f), line, 0.8, "2,3", 0.9));
      s.push(ln(mix(v0, v1, f), mix(v0, v2, f), line, 0.8, "2,3", 0.9));
      s.push(ln(mix(v1, v0, f), mix(v1, v2, f), line, 0.8, "2,3", 0.9));
    }
    s.push('<polygon points="' + [v0, v1, v2].map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" ")
      + '" fill="none" stroke="' + ink + '" stroke-width="1.6" stroke-linejoin="round"/>');
    // exterior ticks every 10 %, labelled every 20 %, along all three edges;
    // each edge is read as the percentage of the vertex it runs towards
    var edges = [[v0, v1, [0, 1]], [v1, v2, [0.866, -0.5]], [v2, v0, [-0.866, -0.5]]];
    edges.forEach(function (e) {
      for (var t = 1; t < 10; t++) {
        var q = mix(e[0], e[1], t / 10), n = e[2];
        s.push(ln(q, [q[0] + n[0] * 6, q[1] + n[1] * 6], ink, 1));
        if (t % 2 === 0) ticks.push({ x: q[0] + n[0] * 17, y: q[1] + n[1] * 17 + 3.5, t: String(t * 10),
                                      anchor: n[0] > 0.1 ? "start" : n[0] < -0.1 ? "end" : "middle" });
      }
    });
    s.push(txt(v0[0] - 10, v0[1] + 34, spec.basis[0], "end", 14, ink, 600));
    s.push(txt(v1[0] + 10, v1[1] + 34, spec.basis[1], "start", 14, ink, 600));
    s.push(txt(v2[0], v2[1] - 14, spec.basis[2], "middle", 14, ink, 600));
    reserved.push({ x0: 0, y0: v0[1] + 4, x1: SVG_W, y1: v0[1] + 40 });
    reserved.push({ x0: v2[0] - 40, y0: v2[1] - 32, x1: v2[0] + 40, y1: v2[1] - 6 });
  }

  var tickInsert = s.length;                // edge numbers are inserted here, inside the frame layer
  layer("reference-phases", "Reference phases");
  var keys = Object.keys(spec.space === "cmas" ? O.CMAS_ENDMEMBERS : O.BASALT_ENDMEMBERS);
  var refMarks = [];
  keys.forEach(function (k) {
    var fake = { vector: function () { return O.vec(spec.space, k); }, assumptions: [] };
    var r; try { r = O.projectSpec(fake, spec); } catch (e) { return; }
    var p = binary ? P(r.xy[0], 0) : P(r.xy[0], r.xy[1]);
    if (!inView(p)) return;
    var atVertex = vertexPts.some(function (v) { return Math.abs(v[0] - p[0]) < 4 && Math.abs(v[1] - p[1]) < 4; });
    var dup = refMarks.some(function (m) { return Math.abs(m.p[0] - p[0]) < 1 && Math.abs(m.p[1] - p[1]) < 1; });
    refMarks.push({ p: p, k: k });
    markers.push({ x: p[0], y: p[1], r: 3 });
    s.push('<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3" fill="' + cRef + '"><title>'
      + esc(k + " - " + O.endmemberName(spec.space, k)) + '</title></circle>');
    if (!atVertex && !dup) items.push({ x: p[0], y: p[1], text: k, size: 10.5, r: 3, priority: 1, fill: cRef });
    else reserved.push({ x0: p[0] - 4, y0: p[1] - 4, x1: p[0] + 4, y1: p[1] + 4 });
  });

  var showDataLabels = $("showDataLabels").checked;
  layer("data", "Data");
  state.dataRes.forEach(function (d, di) {
    if (!d.res) return;
    var p = binary ? P(d.res.xy[0], 0) : P(d.res.xy[0], d.res.xy[1]);
    if (!inView(p)) { offDiagram.push(d.label); return; }
    var col = dataColor(d);
    markers.push({ x: p[0], y: p[1], r: 4.5 });
    var tag = dataTag(d);
    s.push('<circle data-i="' + di + '" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="4.5" fill="' + esc(col)
      + '" fill-opacity="0.85" stroke="' + panel + '" stroke-width="0.8"><title>' + esc(d.label + (tag ? " [" + tag + "]" : "") + ": "
      + Object.keys(d.res.components).map(function (k) { return k + " " + d.res.components[k].toFixed(1); }).join(", ")) + '</title></circle>');
    if (showDataLabels) items.push({ x: p[0], y: p[1], text: shortLabel(d.label), size: 10, r: 4.5, priority: 2, fill: col });
    else reserved.push({ x0: p[0] - 5.5, y0: p[1] - 5.5, x1: p[0] + 5.5, y1: p[1] + 5.5 });
  });
  layer("boundaries", "O'Hara 1968 boundaries");
  if (state.curves) state.curves.match.forEach(function (c) {
    var pts = c.vertices.map(function (v) { var xy = O.ternaryXY(v); return P(xy[0], xy[1]); });
    s.push('<polyline points="' + pts.map(function (p) { return p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(" ")
      + '" fill="none" stroke="' + ink + '" stroke-width="' + (c.kind === "limit" ? 2.2 : 1.3) + '" stroke-opacity="0.75"'
      + (CURVE_STYLE[c.kind] ? ' stroke-dasharray="' + CURVE_STYLE[c.kind] + '"' : "") + ' stroke-linejoin="round"><title>'
      + esc(c.name + " (O'Hara 1968, Fig. " + c.figure + ")") + '</title></polyline>');
  });
  layer("liquids", "Experimental liquids");
  (state.liq || []).forEach(function (L) {
    var col = LIQ_COLORS[L.s.id], pts = L.pts.filter(function (t) { return t.res; }).map(function (t) {
      return { t: t, p: binary ? P(t.res.xy[0], 0) : P(t.res.xy[0], t.res.xy[1]) };
    }).filter(function (o) { return inView(o.p); });
    if (L.s.kind === "line" && pts.length > 1)
      s.push('<polyline points="' + pts.map(function (o) { return o.p[0].toFixed(1) + "," + o.p[1].toFixed(1); }).join(" ")
        + '" fill="none" stroke="' + col + '" stroke-width="1.6" stroke-linejoin="round" stroke-opacity="0.9"/>');
    pts.forEach(function (o) {
      var x = o.p[0], y = o.p[1];
      s.push('<rect x="' + (x - 3).toFixed(1) + '" y="' + (y - 3).toFixed(1) + '" width="6" height="6" transform="rotate(45 '
        + x.toFixed(1) + ' ' + y.toFixed(1) + ')" fill="' + col + '" stroke="' + panel + '" stroke-width="0.8"><title>'
        + esc(o.t.q.tip) + '</title></rect>');
      markers.push({ x: x, y: y, r: 4 });
      items.push({ x: x, y: y, text: o.t.q.p.label, size: 9.5, r: 4, priority: 3, fill: col });
    });
  });
  layer("uncertainty", "Uncertainty");
  if (state.mc && state.mc.pts) {
    s.push('<g fill="' + cSample + '" fill-opacity="0.22">');
    state.mc.pts.forEach(function (q) {
      if (!q.res) return;
      var p = binary ? P(q.res.xy[0], 0) : P(q.res.xy[0], q.res.xy[1]);
      if (inView(p)) s.push('<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="1.6"/>');
    });
    s.push('</g>');
    var el95 = state.mc.ellipse;
    if (el95 && !binary) {
      var c95 = P(el95.cx, el95.cy);
      s.push('<ellipse cx="' + c95[0].toFixed(1) + '" cy="' + c95[1].toFixed(1) + '" rx="' + Math.max(0.5, el95.a * side * Z).toFixed(1)
        + '" ry="' + Math.max(0.5, el95.b * side * Z).toFixed(1) + '" transform="rotate(' + (-el95.angle * 180 / Math.PI).toFixed(2) + ' '
        + c95[0].toFixed(1) + ' ' + c95[1].toFixed(1) + ')" fill="none" stroke="' + cSample + '" stroke-width="1.2" stroke-dasharray="4,3"><title>95 % confidence ellipse</title></ellipse>');
    }
  }
  function XY(res) { return binary ? P(res.xy[0], 0) : P(res.xy[0], res.xy[1]); }
  function poly(pts) { return pts.map(function (p) { return p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(" "); }
  /* short mark across a path at pts[i], perpendicular to its neighbours */
  function tick(pts, i, col, tip) {
    var a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], tx = b[0] - a[0], ty = b[1] - a[1], tl = Math.hypot(tx, ty);
    if (tl < 1e-6) return "";
    var nx = -ty / tl * 4.5, ny = tx / tl * 4.5, p = pts[i];
    return '<line x1="' + (p[0] - nx).toFixed(1) + '" y1="' + (p[1] - ny).toFixed(1) + '" x2="' + (p[0] + nx).toFixed(1) + '" y2="' + (p[1] + ny).toFixed(1)
      + '" stroke="' + col + '" stroke-width="1.6"><title>' + esc(tip) + '</title></line>';
  }
  var overlayLines = [];
  layer("mixing", "Mixing");
  if (state.mix && state.mix.pts) {
    var mq = state.mix.pts.filter(function (q) { return q.res; }), mp = mq.map(function (q) { return XY(q.res); });
    if (mp.length > 1) {
      s.push('<polyline points="' + poly(mp) + '" fill="none" stroke="' + MIX_COLOR + '" stroke-width="1.6" stroke-dasharray="6 3"><title>'
        + esc("Mixing " + state.mix.a.label + " – " + state.mix.b.label) + '</title></polyline>');
      mq.forEach(function (q, i) { if (q.x > 0 && q.x < 1 && Math.round(q.x * 20) % 2 === 0) s.push(tick(mp, i, MIX_COLOR, mixTip(q, state.mix))); });
      overlayLines.push(mp);
    }
  }
  layer("fractionation", "Fractionation");
  if (state.res && state.fx) state.fx.forEach(function (v) {
    if (!v.pts || !v.pts.length) return;
    var col = FX_COLORS[v.m.key], path = [XY(state.res)].concat(v.pts.map(function (q) { return XY(q.res); }));
    var a1 = path[path.length - 1], a0 = path[0], dx = a1[0] - a0[0], dy = a1[1] - a0[1], L = Math.hypot(dx, dy);
    if (L < 1.5) return;
    var pre = path[path.length - 2], sx = a1[0] - pre[0], sy = a1[1] - pre[1], SL = Math.hypot(sx, sy);
    if (SL > 1) { dx = sx; dy = sy; L = SL; }
    var ux = dx / L, uy = dy / L, hx = a1[0] - ux * 8, hy = a1[1] - uy * 8, last = v.pts[v.pts.length - 1];
    s.push('<polyline points="' + poly(path) + '" fill="none" stroke="' + col + '" stroke-width="2" stroke-linejoin="round"/>');
    v.pts.slice(0, -1).forEach(function (q, i) { s.push(tick(path, i + 1, col, q.tip || "−" + q.f + " % " + v.title)); });
    s.push('<polygon points="' + a1[0].toFixed(1) + ',' + a1[1].toFixed(1) + ' ' + (hx - uy * 4).toFixed(1) + ',' + (hy + ux * 4).toFixed(1)
      + ' ' + (hx + uy * 4).toFixed(1) + ',' + (hy - ux * 4).toFixed(1) + '" fill="' + col + '"><title>' + esc(last.tip || "−" + last.f + " % " + v.title) + '</title></polygon>');
    markers.push({ x: a1[0], y: a1[1], r: 4 });
    items.push({ x: a1[0], y: a1[1], text: v.label || "−" + v.m.name, size: 10.5, r: 4, priority: 5, fill: col, weight: 600 });
    overlayLines.push(path);
  });
  layer("sample", "Sample");
  if (state.res) {
    var sp = binary ? P(state.res.xy[0], 0) : P(state.res.xy[0], state.res.xy[1]);
    if (inView(sp)) {
      markers.push({ x: sp[0], y: sp[1], r: 7 });
      s.push('<circle data-i="-1" cx="' + sp[0].toFixed(1) + '" cy="' + sp[1].toFixed(1) + '" r="6.5" fill="' + cSample
        + '" stroke="' + panel + '" stroke-width="2.2"><title>' + esc(state.comp.label) + '</title></circle>');
      items.push({ x: sp[0], y: sp[1], text: state.comp.label, size: 12.5, r: 7, priority: 10, required: true, fill: cSample, weight: 600 });
    } else offDiagram.unshift(state.comp.label + " (sample)");
  }

  ticks.forEach(function (tk) {
    var w = measureText(tk.t, 9.5), x0 = tk.anchor === "start" ? tk.x : tk.anchor === "end" ? tk.x - w : tk.x - w / 2;
    var box = { x0: x0 - 1, y0: tk.y - 10, x1: x0 + w + 1, y1: tk.y + 2 };
    var hit = markers.some(function (m) { return LABELS.overlaps(box, { x0: m.x - m.r, y0: m.y - m.r, x1: m.x + m.r, y1: m.y + m.r }); });
    if (!hit) { s.splice(tickInsert, 0, txt(tk.x, tk.y, tk.t, tk.anchor, 9.5, muted)); reserved.push(box); }
  });
  // labels keep clear of the diagram edges and of the overlay curves where they can
  var segs = [];
  function addPolyline(pts) { for (var i = 1; i < pts.length; i++) segs.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]]); }
  if (binary) addPolyline([P(0, 0), P(1, 0)]);
  else addPolyline([P(0, 0), P(1, 0), P(0.5, Math.sqrt(3) / 2), P(0, 0)]);
  if (state.curves) state.curves.match.forEach(function (c) {
    addPolyline(c.vertices.map(function (v) { var xy = O.ternaryXY(v); return P(xy[0], xy[1]); }));
  });
  overlayLines.forEach(addPolyline);
  LABELS.place(items, reserved, bounds, { measure: measureText, segments: segs });
  layer("labels", "Labels");
  items.forEach(function (it) {
    if (!it.placed) return;
    if (it.leader) {
      var bx = Math.min(Math.max(it.x, it.box.x0), it.box.x1), by = Math.min(Math.max(it.y, it.box.y0), it.box.y1);
      s.push('<g class="plabel">' + ln([it.x, it.y], [bx, by], it.fill, 0.8) + '</g>');
    }
    s.push('<g class="plabel">' + txt(it.lx, it.ly, it.text, "start", it.size, it.fill, it.weight) + '</g>');
  });
  s.push('</g>' + (Z > 1 ? '</g>' : '') + '</svg>');
  wrap.innerHTML = s.join("");
  ring2D();
  $("z2out").disabled = $("z2reset").disabled = Z === 1;
  wrap.classList.toggle("zoomed", Z > 1);      // touch drags pan the diagram instead of scrolling the page
  $("legend2d").innerHTML = legendHTML() + liqLegend()
    + (state.curves && state.curves.match.length ? '<span><span class="sw" style="background:var(--ink);opacity:.75"></span>O&rsquo;Hara (1968) boundaries, ' + esc(curvePressures().join(", ")) + '</span>' : "")
    + mixLegend();

  var cap = (spec.source ? spec.source + ". " : "") + "Grey points are the reference phases of the system in this projection (hover for names)."
    + (binary ? "" : " Each edge is graduated in per cent of the vertex it runs towards.")
    + (state.dataRes.length ? " Click a point to inspect it; it is highlighted in every view." : "");
  if (state.mc && state.mc.pts) cap += " Small dots: " + state.mc.n + " Monte Carlo draws with each oxide varied by " + (state.mc.sig * 100).toFixed(1)
    + " % (1σ, relative)" + (binary ? "." : "; dashed ellipse: 95 % confidence region.");
  var single = (state.fx || []).filter(function (v) { return !v.model; }), model = (state.fx || []).filter(function (v) { return v.model; })[0];
  if (single.length) cap += " Arrows: the liquid left after removing up to " + fxMax() + " wt % of the mineral (fractionation path"
      + (fxStep() < fxMax() ? ", ticks every " + fxStep() + " %" : "") + "): "
      + single.map(function (v) { return v.title; }).join("; ") + ".";
  if (model) cap += " Magenta path: " + (model.m.name === "AFC" ? "assimilation with fractional crystallisation, " : "fractional crystallisation in stages, ")
      + model.title.replace(/^\w+: /, "") + "; hover a tick for the amounts and the liquid left.";
  if (state.fx && state.fx.length) {
    state.fx.forEach(function (v) {
      if (v.err) cap += " " + v.m.name + ": " + v.err + ".";
      else if (Math.hypot(v.res.xy[0] - state.res.xy[0], v.res.xy[1] - state.res.xy[1]) < 1e-4)
        cap += " " + v.m.name + ": removing it does not move the point in this projection (it lies on the projection line).";
    });
  }
  if (state.mix) cap += state.mix.err ? " Mixing: " + state.mix.err + "."
    : " Dashed orange line: mixtures of " + state.mix.a.label + " and " + state.mix.b.label + " in weight proportions, ticks every 10 %;"
      + " equal steps of mixing need not be equally spaced on the diagram.";
  if (state.liq && state.liq.length) cap += " Diamonds: experimental liquids in CMAS, projected like any composition (hover for assemblage, P, T and source)."
    + " Lines join successive compositions in each series; between invariant points the real boundary curves need not be straight.";
  if (state.curves) cap += state.curves.match.length
    ? " Grey lines: phase boundaries digitised from O'Hara (1968) Fig" + (curveFigs().length > 1 ? "s " : ". ") + curveFigs().join(", ")
      + " at " + curvePressures().join(", ")
      + "; solid = field boundary, thick = solid-solution limit, dotted = tie triangle, dashed = probable boundary in natural compositions. Hover a line for its name and pressure."
    : state.curves.any ? " O'Hara (1968) boundaries: no pressure selected."
    : " O'Hara (1968) boundaries are drawn only in his projections from olivine into CS–MS–A (Figs 4, 9) and from orthopyroxene into M₂S–C₂S₃–A₂S₃ (Figs 5, 10).";
  var hidden = items.filter(function (i) { return !i.placed; }).length;
  if (hidden) cap += " " + hidden + " label(s) omitted to avoid overlaps; hover the points.";
  if (Z > 1) cap += " Zoomed ×" + (Math.round(Z * 10) / 10) + " (Ctrl + wheel or + and − to zoom, drag or arrow keys to pan, 0 to reset)"
    + (offDiagram.length ? "; " + offDiagram.length + " point(s) outside the view" : "") + ".";
  else if (offDiagram.length) cap += " Outside the visible diagram: " + offDiagram.slice(0, 6).join(", ")
    + (offDiagram.length > 6 ? " and " + (offDiagram.length - 6) + " more" : "") + " (see the results table).";
  $("cap2d").textContent = cap;
}
var measureCtx = document.createElement("canvas").getContext("2d");
function measureText(text, size, weight) {
  measureCtx.font = (weight || 400) + " " + size + "px Segoe UI, Arial, sans-serif";
  return measureCtx.measureText(String(text)).width;
}
function shortLabel(l) { l = String(l); return l.length > 22 ? l.slice(0, 21) + "…" : l; }

// -------------------------------------------------------------------- 3-D
var cv = $("cv"), ctx = cv.getContext("2d");
var DEFAULT_ROT = { x: -0.45, y: 0.7 }, CENTRE = [0.5, 0.29, 0.2], EYE = 3.2;
state.zoom = 1;
var hits3d = [];
function resize() {
  var r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  if (!r.width) return;
  cv.width = r.width * dpr; cv.height = r.height * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); draw3D();
}
window.addEventListener("resize", function () { resize(); });
function rot(p) {
  var cx = Math.cos(state.rotX), sx = Math.sin(state.rotX), cy = Math.cos(state.rotY), sy = Math.sin(state.rotY);
  var x = p[0] - CENTRE[0], y = p[1] - CENTRE[1], z = p[2] - CENTRE[2];
  var x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
  return [x1, y * cx - z1 * sx, y * sx + z1 * cx];
}
function proj3(p) {
  var r = rot(p), w = cv.clientWidth, h = cv.clientHeight, sc = Math.min(w, h) * 0.62 * state.zoom, d = EYE / (EYE - r[2]);
  return [w / 2 + r[0] * sc * d, h / 2 - r[1] * sc * d];
}
function rgba(triplet, a) { return "rgba(" + triplet + "," + a + ")"; }
function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
/* An edge is hidden when both faces that meet along it face away from the
 * eye; hidden edges are drawn dashed and faint (no Necker-cube ambiguity). */
function frontFaces(V) {
  var R = V.map(rot), c = [0, 0, 0];
  R.forEach(function (p) { c[0] += p[0] / 4; c[1] += p[1] / 4; c[2] += p[2] / 4; });
  var faces = [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]];
  return faces.map(function (f) {
    var a = R[f[0]], b = R[f[1]], d = R[f[2]];
    var n = cross3(sub3(b, a), sub3(d, a)), fc = [(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3, (a[2] + b[2] + d[2]) / 3];
    if (dot3(n, sub3(fc, c)) < 0) n = [-n[0], -n[1], -n[2]];
    return { v: f, front: dot3(n, sub3([0, 0, EYE], fc)) > 0 };
  });
}
function draw3D() {
  var w = cv.clientWidth, h = cv.clientHeight;
  if (!w) return;
  ctx.clearRect(0, 0, w, h);
  hits3d = [];
  var space = state.space, V = O.TETRA_VERTS;
  var labels = space === "cmas" ? ["C", "M", "A", "S"] : ["Di", "Ol", "Ne", "Qz"];
  var ink = cssVar("--ink"), muted = cssVar("--muted"), ref = cssVar("--ref"), panel = cssVar("--panel");
  var planeCols = [cssVar("--plane1"), cssVar("--plane2")];
  if ($("showplanes").checked) {
    var planes = space === "cmas" ? O.CMAS_PLANES.slice(0, 2) : O.BASALT_PLANES;
    planes.forEach(function (pl, i) {
      var pts = pl.plane.map(function (k) { return O.tetraXYZ(O.vec(space, k)); });
      if (pts.some(function (p) { return !p; })) return;
      var q = pts.map(proj3);
      ctx.beginPath(); ctx.moveTo(q[0][0], q[0][1]); ctx.lineTo(q[1][0], q[1][1]); ctx.lineTo(q[2][0], q[2][1]); ctx.closePath();
      ctx.fillStyle = rgba(planeCols[i % 2], 0.16); ctx.fill();
      ctx.strokeStyle = rgba(planeCols[i % 2], 0.75); ctx.lineWidth = 1; ctx.stroke();
    });
  }
  var faces = frontFaces(V);
  [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]].forEach(function (e) {
    var visible = faces.some(function (f) { return f.front && f.v.indexOf(e[0]) >= 0 && f.v.indexOf(e[1]) >= 0; });
    var a = proj3(V[e[0]]), b = proj3(V[e[1]]);
    ctx.save();
    ctx.strokeStyle = ink;
    if (visible) { ctx.lineWidth = 1.6; ctx.setLineDash([]); }
    else { ctx.lineWidth = 1; ctx.setLineDash([4, 4]); ctx.globalAlpha = 0.35; }
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ctx.restore();
  });
  ctx.font = "600 14px Segoe UI, sans-serif"; ctx.fillStyle = ink;
  var cen = proj3(CENTRE);
  V.forEach(function (v, i) {
    var p = proj3(v), dx = p[0] - cen[0], dy = p[1] - cen[1], n = Math.hypot(dx, dy) || 1;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(labels[i], p[0] + dx / n * 16, p[1] + dy / n * 16);
  });
  ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
  ctx.font = "11px Segoe UI, sans-serif";
  var placed3 = [];
  Object.keys(space === "cmas" ? O.CMAS_ENDMEMBERS : O.BASALT_ENDMEMBERS).forEach(function (k) {
    if (labels.indexOf(k) >= 0) return;
    var xyz = O.tetraXYZ(O.vec(space, k)); if (!xyz) return;
    var p = proj3(xyz);
    ctx.fillStyle = ref; ctx.beginPath(); ctx.arc(p[0], p[1], 2.6, 0, 6.3); ctx.fill();
    hits3d.push({ x: p[0], y: p[1], text: k + " - " + O.endmemberName(space, k) });
    var box = { x0: p[0] + 4, y0: p[1] - 13, x1: p[0] + 6 + ctx.measureText(k).width, y1: p[1] - 1 };
    if (!placed3.some(function (b) { return LABELS.overlaps(b, box); })) {
      placed3.push(box); ctx.fillStyle = muted; ctx.fillText(k, p[0] + 5, p[1] - 3);
    }
  });
  (state.liq || []).forEach(function (L) {
    var col = LIQ_COLORS[L.s.id], pts = L.s.points.map(function (q) {
      var x = space === "cmas" ? q.xyzC : q.xyzB; return x ? { q: q, p: proj3(x) } : null;
    }).filter(Boolean);
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.6;
    if (L.s.kind === "line" && pts.length > 1) {
      ctx.beginPath(); pts.forEach(function (o, i) { if (i) ctx.lineTo(o.p[0], o.p[1]); else ctx.moveTo(o.p[0], o.p[1]); }); ctx.stroke();
    }
    pts.forEach(function (o) {
      ctx.save(); ctx.translate(o.p[0], o.p[1]); ctx.rotate(Math.PI / 4); ctx.fillRect(-2.8, -2.8, 5.6, 5.6); ctx.restore();
      hits3d.push({ x: o.p[0], y: o.p[1], text: o.q.tip });
    });
  });
  var cSample = cssVar("--sample");
  var hl = hlIndex(), ringAt = null;
  state.dataRes.forEach(function (d, di) {
    var xyz = space === "cmas" ? d.rep.xyzCmas : d.rep.xyzBasalt; if (!xyz) return;
    var p = proj3(xyz), tag = dataTag(d); ctx.fillStyle = dataColor(d); ctx.globalAlpha = 0.88;
    ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 6.3); ctx.fill(); ctx.globalAlpha = 1;
    hits3d.push({ x: p[0], y: p[1], i: di, text: d.label + (tag ? " [" + tag + "]" : "") });
    if (di === hl) ringAt = [p, 9];
  });
  if (state.rep) {
    var sx = space === "cmas" ? state.rep.xyzCmas : state.rep.xyzBasalt;
    if (sx) {
      var sp = proj3(sx);
      if ($("showline").checked && state.spec && state.spec.space === space) {
        var q = O.tetraXYZ(O.vec(space, state.spec.points[0]));
        if (q) {
          var a = proj3(q), dir = [sx[0] - q[0], sx[1] - q[1], sx[2] - q[2]];
          var far = proj3([q[0] + dir[0] * 2.2, q[1] + dir[1] * 2.2, q[2] + dir[2] * 2.2]);
          ctx.setLineDash([5, 4]); ctx.strokeStyle = cSample; ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(far[0], far[1]); ctx.stroke(); ctx.setLineDash([]);
          ctx.fillStyle = cSample; ctx.beginPath(); ctx.arc(a[0], a[1], 3.5, 0, 6.3); ctx.fill();
        }
      }
      if (state.mc && state.mc.pts) {
        ctx.fillStyle = cSample; ctx.globalAlpha = 0.25;
        state.mc.pts.forEach(function (q) {
          var x = space === "cmas" ? q.xyzC : q.xyzB; if (!x) return;
          var p = proj3(x); ctx.beginPath(); ctx.arc(p[0], p[1], 1.5, 0, 6.3); ctx.fill();
        });
        ctx.globalAlpha = 1;
      }
      (state.fx || []).forEach(function (v) {
        var x = v.res && (space === "cmas" ? v.xyzC : v.xyzB); if (!x) return;
        var e = proj3(x), dx = e[0] - sp[0], dy = e[1] - sp[1], L = Math.hypot(dx, dy); if (L < 1.5) return;
        var ux = dx / L, uy = dy / L, col = FX_COLORS[v.m.key];
        ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(sp[0], sp[1]);
        v.pts.forEach(function (q) { var t = space === "cmas" ? q.xyzC : q.xyzB; if (t) { var pp = proj3(t); ctx.lineTo(pp[0], pp[1]); } });
        ctx.stroke();
        v.pts.slice(0, -1).forEach(function (q) {
          var t = space === "cmas" ? q.xyzC : q.xyzB; if (!t) return;
          var pp = proj3(t); ctx.beginPath(); ctx.arc(pp[0], pp[1], 2.2, 0, 6.3); ctx.fill();
          hits3d.push({ x: pp[0], y: pp[1], text: q.tip || "after removing " + q.f + " % " + v.title });
        });
        ctx.beginPath(); ctx.moveTo(e[0], e[1]); ctx.lineTo(e[0] - ux * 8 - uy * 4, e[1] - uy * 8 + ux * 4);
        ctx.lineTo(e[0] - ux * 8 + uy * 4, e[1] - uy * 8 - ux * 4); ctx.closePath(); ctx.fill();
        ctx.font = "600 11px Segoe UI, sans-serif"; ctx.fillText(v.label || "−" + v.m.name, e[0] + 5, e[1] + 12);
        var lq = v.pts[v.pts.length - 1];
        hits3d.push({ x: e[0], y: e[1], text: lq.tip || "after removing " + lq.f + " % " + v.title });
      });
      ctx.fillStyle = cSample; ctx.strokeStyle = panel; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sp[0], sp[1], 6, 0, 6.3); ctx.fill(); ctx.stroke();
      ctx.fillStyle = ink; ctx.font = "600 12px Segoe UI, sans-serif";
      ctx.fillText(state.comp.label, sp[0] + 9, sp[1] - 8);
      hits3d.push({ x: sp[0], y: sp[1], i: -1, text: state.comp.label + " (sample)" });
      if (hl === -1) ringAt = [sp, 11];
    }
  }
  if (state.mix && state.mix.pts) {
    var m3 = state.mix.pts.map(function (q) { var t = space === "cmas" ? q.xyzC : q.xyzB; return t ? { q: q, p: proj3(t) } : null; }).filter(Boolean);
    if (m3.length > 1) {
      ctx.strokeStyle = MIX_COLOR; ctx.fillStyle = MIX_COLOR; ctx.lineWidth = 1.6; ctx.setLineDash([6, 3]);
      ctx.beginPath(); m3.forEach(function (o, i) { if (i) ctx.lineTo(o.p[0], o.p[1]); else ctx.moveTo(o.p[0], o.p[1]); }); ctx.stroke();
      ctx.setLineDash([]);
      m3.forEach(function (o) {
        if (!(o.q.x > 0 && o.q.x < 1 && Math.round(o.q.x * 20) % 2 === 0)) return;
        ctx.beginPath(); ctx.arc(o.p[0], o.p[1], 2, 0, 6.3); ctx.fill();
        hits3d.push({ x: o.p[0], y: o.p[1], text: mixTip(o.q, state.mix) });
      });
    }
  }
  if (ringAt) {
    ctx.strokeStyle = ink; ctx.lineWidth = 2; ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(ringAt[0][0], ringAt[0][1], ringAt[1], 0, 6.3); ctx.stroke();
  }
  $("cap3d").textContent = (space === "cmas"
    ? "CMAS tetrahedron C-M-A-S with the critical plane of silica undersaturation (Di-Ol-An) and the plane of silica saturation (Di-Hy-An)."
    : "Yoder & Tilley basalt tetrahedron Di-Ol-Ne-Qz with the critical plane of silica undersaturation (Cpx-Ol-Pl) and the plane of silica saturation (Cpx-Opx-Pl).")
    + " Hidden edges are dashed. Drag or use the arrow keys to rotate, + and − to zoom, R to reset; hover a point for its name, click it to inspect.";
  $("legend3d").innerHTML =
    '<span><span class="sw" style="background:' + rgba(planeCols[0], 0.7) + '"></span>Critical plane of undersaturation</span>'
    + '<span><span class="sw" style="background:' + rgba(planeCols[1], 0.7) + '"></span>Plane of silica saturation</span>' + legendHTML() + liqLegend() + mixLegend();
  if (state.spec) $("viewProjKey").textContent = state.spec.points[0];
}
var drag = null, moved = 0;
function hit3d(e) {
  var r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, best = null, bd = 64;
  hits3d.forEach(function (h) { var d = (h.x - x) * (h.x - x) + (h.y - y) * (h.y - y); if (d < bd) { bd = d; best = h; } });
  return best;
}
cv.addEventListener("pointerdown", function (e) { drag = [e.clientX, e.clientY]; moved = 0; cv.setPointerCapture(e.pointerId); $("tip3d").classList.add("hidden"); });
cv.addEventListener("pointermove", function (e) {
  if (drag) {
    moved += Math.abs(e.clientX - drag[0]) + Math.abs(e.clientY - drag[1]);
    state.rotY += (e.clientX - drag[0]) * 0.01; state.rotX += (e.clientY - drag[1]) * 0.01;
    drag = [e.clientX, e.clientY]; draw3D(); return;
  }
  var best = hit3d(e), tip = $("tip3d");
  setHover(best && best.i !== undefined ? best.i : null);
  if (!best) { tip.classList.add("hidden"); return; }
  tip.textContent = best.text; tip.style.left = best.x + "px"; tip.style.top = best.y + "px"; tip.classList.remove("hidden");
});
function endDrag(e) {
  // a press that did not rotate the view is a click: pin the point under it
  if (drag && e && e.type === "pointerup" && moved < 4) { var best = hit3d(e); if (best && best.i !== undefined) togglePin(best.i); }
  drag = null;
}
cv.addEventListener("pointerup", endDrag);
cv.addEventListener("pointercancel", endDrag);
cv.addEventListener("pointerleave", function () { $("tip3d").classList.add("hidden"); setHover(null); });
/* keyboard: arrows rotate, + and - zoom, R or 0 resets, V views from the projection phase */
function zoom3d(f) { state.zoom = Math.min(3, Math.max(0.5, state.zoom * f)); draw3D(); }
cv.addEventListener("keydown", function (e) {
  var k = e.key, step = e.shiftKey ? 0.25 : 0.08;
  if (k === "ArrowLeft") state.rotY -= step; else if (k === "ArrowRight") state.rotY += step;
  else if (k === "ArrowUp") state.rotX -= step; else if (k === "ArrowDown") state.rotX += step;
  else if (k === "+" || k === "=") { e.preventDefault(); zoom3d(1.15); return; }
  else if (k === "-" || k === "_") { e.preventDefault(); zoom3d(1 / 1.15); return; }
  else if (k === "r" || k === "R" || k === "0") { e.preventDefault(); $("viewReset").click(); return; }
  else if (k === "v" || k === "V") { e.preventDefault(); viewFromProjection(); return; }
  else return;
  e.preventDefault(); $("spin").checked = false; draw3D();
});
$("zoomIn").addEventListener("click", function () { zoom3d(1.15); });
$("zoomOut").addEventListener("click", function () { zoom3d(1 / 1.15); });
/* turn the tetrahedron so the line from the projection phase to the centre
 * of the target plane points straight into the screen */
function viewFromProjection() {
  var spec = state.spec; if (!spec || spec.space !== state.space) return;
  var p = O.tetraXYZ(O.vec(state.space, spec.points[0]));
  var t = spec.basis.map(function (k) { return O.tetraXYZ(O.vec(state.space, k)); });
  if (!p || t.some(function (q) { return !q; })) return;
  var c = [0, 0, 0];
  t.forEach(function (q) { for (var i = 0; i < 3; i++) c[i] += q[i] / t.length; });
  var d = sub3(c, p), L = Math.hypot(d[0], d[2]);
  state.rotY = Math.atan2(-d[0], d[2]);
  state.rotX = Math.atan2(-d[1], -L);
  $("spin").checked = false; draw3D();
}
$("viewProj").addEventListener("click", viewFromProjection);
$("viewReset").addEventListener("click", function () { state.rotX = DEFAULT_ROT.x; state.rotY = DEFAULT_ROT.y; state.zoom = 1; draw3D(); });
var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (reduceMotion) $("spin").disabled = true;
setInterval(function () {
  if ($("spin").checked && !document.hidden && !$("t3d").classList.contains("hidden")) { state.rotY += 0.006; draw3D(); }
}, 50);

// -------------------------------------------------------------- datasets
/* records: [{label, oxides, line?, error?, opts?: {feRatio, plagMode,
 * vertexWeights}, group?, color?}]; a record's own settings override the
 * form's (CSV columns fe_ratio / plag_mode / vertex_weights, or the settings
 * saved with a collection item) */
function loadRecords(records, name) {
  var opts = readOptions(), skipped = [];
  if (!(opts.feRatio >= 0 && opts.feRatio <= 1)) opts.feRatio = 0.15;
  state.dataset = [];
  records.forEach(function (rec, i) {
    var label = rec.label || ("row " + (i + 1));
    try {
      if (rec.error) throw { name: "InputError", message: rec.error };
      var o = rec.opts || {};
      var c = new O.Composition(rec.oxides, { label: label,
        feRatio: o.feRatio !== undefined ? o.feRatio : opts.feRatio,
        plagMode: o.plagMode || opts.plagMode, vertexWeights: o.vertexWeights || opts.vertexWeights,
        lenient: $("csvLenient").checked });
      state.dataset.push({ label: label, comp: c, rep: O.report(c), group: rec.group || "", color: rec.color || "",
                           meta: rec.meta || rec.oxides || {} });
    } catch (e) {
      if (e.name !== "InputError") throw e;
      skipped.push((rec.line ? "line " + rec.line : label) + ": " + e.message);
    }
  });
  state.datasetName = name;
  state.pin = null; state.hover = null;
  var cols = records.columns || records.reduce(function (acc, r) {
    Object.keys(r.oxides || {}).forEach(function (k) { if (acc.indexOf(k) < 0) acc.push(k); }); return acc; }, []);
  fillColorBy(cols, !!records.hasColor, records.groupKey || "");
  $("csvReport").innerHTML = esc(name) + ": " + state.dataset.length + " plotted"
    + (skipped.length ? ', <span class="warn">' + skipped.length + " skipped</span><ul>"
      + skipped.slice(0, 8).map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("")
      + (skipped.length > 8 ? "<li>and " + (skipped.length - 8) + " more</li>" : "") + "</ul>" : "");
  runProjection();
}
var METADATA = O.DEFS.metadata_columns.map(function (c) { return c.toLowerCase(); });
var LABEL_COLS = ["label", "sample", "sample name", "name", "id", "no", "no."];
var COLOR_RE = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|[a-z]{3,20})$/i;
/* Column mapping from the preview: {header: target}, target = an oxide
 * name, "__label", or "__meta" (descriptive: left out of the chemistry,
 * kept for Colour points by). Returns the renamed table. */
function mapColumns(parsed, map) {
  if (!map) return { parsed: parsed, extraMeta: [] };
  var names = {}, extra = [], header = [], seen = {};
  parsed.header.forEach(function (h) {
    var t = map[h], n = h;
    if (t === "__label") n = "label";
    else if (t === "__meta") extra.push(h.toLowerCase());
    else if (t) n = t;
    names[h] = n; header.push(n);
  });
  header.forEach(function (n) {
    var k = n.toLowerCase();
    if (seen[k]) throw new Error("two columns are read as " + n + "; choose one of them");
    seen[k] = 1;
  });
  var records = parsed.records.map(function (r) {
    var o = { __line: r.__line };
    if (r.__extra) o.__extra = r.__extra;
    parsed.header.forEach(function (h) { o[names[h]] = r[h]; });
    return o;
  });
  return { parsed: { header: header, records: records }, extraMeta: extra };
}
/* Same column rules as the command line: metadata columns are skipped; any
 * other unknown column opens the mapping preview (error.unknown) unless
 * "lenient" is ticked or a mapping is given. */
function recordsFromCSV(text, map) {
  var mapped = mapColumns(CSV.parseObjects(text), map), parsed = mapped.parsed, lenient = $("csvLenient").checked;
  var lower = parsed.header.map(function (h) { return h.toLowerCase(); });
  function col(names) {
    for (var i = 0; i < names.length; i++) { var j = lower.indexOf(names[i]); if (j >= 0) return parsed.header[j]; }
    return null;
  }
  var labelKey = col(LABEL_COLS), feKey = col(["fe_ratio"]), plagKey = col(["plag_mode"]),
      vwKey = col(["vertex_weights"]), groupKey = col(["group"]), colorKey = col(["color", "colour"]);
  var use = parsed.header.filter(function (h) {
    var k = h.toLowerCase(); return METADATA.indexOf(k) < 0 && mapped.extraMeta.indexOf(k) < 0; });
  var bad = O.unknownColumns(use);
  if (bad.length && !lenient) {
    var err = new Error("unrecognised column" + (bad.length > 1 ? "s " : " ") + bad.map(function (b) {
      return "'" + b[0] + "'" + (b[1] ? " (did you mean " + b[1] + "?)" : ""); }).join(", "));
    err.unknown = bad;
    throw err;
  }
  var out = parsed.records.map(function (r) {
    var ox = {}, opts = {}, err = null;
    use.forEach(function (h) { if (r[h] !== undefined && String(r[h]).trim() !== "") ox[h] = r[h]; });
    if (feKey && String(r[feKey]).trim() !== "") {
      var fv = String(r[feKey]).trim();
      if (NUMBER_RE.test(fv)) opts.feRatio = Number(fv); else err = "fe_ratio '" + fv + "' is not a number";
    }
    if (plagKey && String(r[plagKey]).trim() !== "") opts.plagMode = String(r[plagKey]).trim();
    if (vwKey && String(r[vwKey]).trim() !== "") opts.vertexWeights = String(r[vwKey]).trim();
    var color = colorKey ? String(r[colorKey]).trim() : "";
    var rec = { label: labelKey ? r[labelKey] : null, oxides: ox, line: r.__line, opts: opts, meta: r,
                group: groupKey ? String(r[groupKey]).trim() : "", color: COLOR_RE.test(color) ? color : "" };
    if (r.__extra) rec.error = r.__extra + " more field(s) than the header (unquoted comma?)";
    else if (err) rec.error = err;
    return rec;
  });
  // every column can colour the points, except the label and the colour itself
  out.columns = parsed.header.filter(function (h) { return h !== labelKey && h !== colorKey; });
  out.hasColor = !!colorKey;
  // default colouring: the group column, else the first suite-like column
  out.groupKey = groupKey || col(["suite", "series", "unit", "formation", "rock type", "rock", "lithology", "type",
                                  "locality", "location", "region", "province", "volcano", "site"]) || "";
  return out;
}
function importText(text, name) {
  try { loadRecords(recordsFromCSV(text), name); }
  catch (e) {
    if (e.unknown) { openMapDialog(text, name); return; }
    $("csvReport").innerHTML = '<span class="bad">' + esc(e.message) + '</span>';
  }
}

// --------------------------------------------------- column mapping preview
var OXIDE_TARGETS = [];
var TOTAL_IRON = { "FeO*": "total iron as FeO (FeOT)", "Fe2O3*": "total iron as Fe2O3 (Fe2O3T)" };
Object.keys(O.DEFS.aliases).forEach(function (k) {
  var v = O.DEFS.aliases[k]; if (OXIDE_TARGETS.indexOf(v) < 0) OXIDE_TARGETS.push(v);
});
/* best guess for a header the alias table does not know: drop units such as
   "(wt%)", "wt.%", "_wt", "[%]", "%", then look the name up again */
function guessColumn(h) {
  var k = String(h).toLowerCase().replace(/\s+/g, "")
    .replace(/\[[^\]]*\]/g, "").replace(/\((wt\.?%?|mass%|m%|%|pct)\)/g, "")
    .replace(/[_\-.]?(wt\.?%?|mass%|pct|percent|%)$/, "").replace(/[_\-.]+$/, "");
  if (Object.prototype.hasOwnProperty.call(O.DEFS.aliases, k)) return O.DEFS.aliases[k];
  var s = O.suggest(k);
  if (s) return s;
  if (/^(sample|name|label|id|analysis|spot|point)([_\-.#]?(id|no\.?|nr|name|number|#))?$/.test(k)) return "__label";
  return "__meta";
}
function roleText(h) {
  var k = h.toLowerCase(), a = O.DEFS.aliases[k.replace(/\s+/g, "")];
  if (LABEL_COLS.indexOf(k) >= 0) return "sample label";
  if (k === "fe_ratio" || k === "plag_mode" || k === "vertex_weights") return "setting for this row";
  if (k === "color" || k === "colour") return "point colour";
  if (METADATA.indexOf(k) >= 0) return "descriptive";
  if (typeof a === "string") return TOTAL_IRON[a] ? esc(TOTAL_IRON[a]) : chemHTML(a);
  return "not used by the model";
}
var pendingImport = null;
function openMapDialog(text, name) {
  var parsed = CSV.parseObjects(text);
  var unknown = O.unknownColumns(parsed.header.filter(function (h) { return METADATA.indexOf(h.toLowerCase()) < 0; }))
    .map(function (b) { return b[0]; });
  var opts = function (sel) {
    return [["__meta", "descriptive (not used; can colour points)"], ["__label", "sample label"]]
      .concat(OXIDE_TARGETS.map(function (o) { return [o, (TOTAL_IRON[o] || o) + " (wt %)"]; }))
      .map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === sel ? " selected" : "") + '>' + esc(o[1]) + '</option>'; }).join("");
  };
  var h = '<table class="maptable"><tr><th>Column</th><th>First values</th><th>Read as</th></tr>';
  parsed.header.forEach(function (c, j) {
    var ex = parsed.records.map(function (r) { return String(r[c] === undefined ? "" : r[c]).trim(); })
      .filter(Boolean).slice(0, 3).join(", ");
    var unk = unknown.indexOf(c) >= 0;
    h += '<tr' + (unk ? ' class="unk"' : "") + '><td><code>' + esc(c) + '</code></td><td class="muted">' + esc(ex) + '</td><td>'
      + (unk ? '<select data-col="' + j + '" aria-label="Read column ' + esc(c) + ' as">' + opts(guessColumn(c)) + '</select>' : roleText(c))
      + '</td></tr>';
  });
  $("mapBody").innerHTML = h + '</table>';
  $("mapIntro").textContent = name + ": " + parsed.records.length + " row(s). " + unknown.length + " column(s) are not recognised"
    + " (highlighted). Choose how to read them; the guesses ignore units such as (wt%).";
  $("mapErr").textContent = "";
  pendingImport = { text: text, name: name, header: parsed.header };
  openDialog("dlgMap");
}
$("mapGo").addEventListener("click", function () {
  if (!pendingImport) return;
  var map = {};
  $("mapBody").querySelectorAll("select[data-col]").forEach(function (s) { map[pendingImport.header[+s.dataset.col]] = s.value; });
  try {
    var recs = recordsFromCSV(pendingImport.text, map);
    $("dlgMap").close();
    loadRecords(recs, pendingImport.name);
    pendingImport = null;
  } catch (e) { $("mapErr").textContent = e.message; }
});

function importFile(f) {
  if (!f) return;
  if (/\.(xlsx?|ods|numbers)$/i.test(f.name)) { toast("Save the spreadsheet as CSV (comma or tab separated) and use that file"); return; }
  setMode("dataset");
  var reader = new FileReader();
  reader.onload = function () { importText(String(reader.result), f.name); };
  reader.readAsText(f);
}
$("loadcsv").addEventListener("click", function () {
  var text = $("csv").value;
  if (!text.trim()) { toast("Paste CSV text first"); return; }
  importText(text, "pasted CSV");
});
$("csvFile").addEventListener("change", function () { importFile(this.files && this.files[0]); this.value = ""; });
(function () {
  var dz = $("dropzone");
  ["dragenter", "dragover"].forEach(function (ev) {
    dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add("over"); });
  });
  ["dragleave", "drop"].forEach(function (ev) {
    dz.addEventListener(ev, function () { dz.classList.remove("over"); });
  });
})();
/* a file dropped anywhere on the workbench is imported as a dataset */
(function () {
  var ov = $("dropOverlay"), depth = 0;
  function hasFiles(e) {
    var t = e.dataTransfer && e.dataTransfer.types;
    return !!t && Array.prototype.indexOf.call(t, "Files") >= 0;
  }
  function hide() { depth = 0; ov.classList.add("hidden"); }
  document.addEventListener("dragenter", function (e) { if (!hasFiles(e)) return; e.preventDefault(); depth++; ov.classList.remove("hidden"); });
  document.addEventListener("dragover", function (e) { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
  document.addEventListener("dragleave", function (e) { if (hasFiles(e) && --depth <= 0) hide(); });
  document.addEventListener("drop", function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault(); hide();
    var files = e.dataTransfer.files;
    if (!files || !files.length) return;
    if (files.length > 1) toast("Several files dropped: importing " + files[0].name);
    importFile(files[0]);
  });
})();
$("dropcsv").addEventListener("click", function () {
  state.dataset = []; state.pin = null; state.hover = null; $("csvReport").textContent = "";
  $("colorByRow").classList.add("hidden"); runProjection(); renderInspector();
});
$("colorBy").addEventListener("change", function () { state.colorBy = this.value; renderAll(); });
$("loadYT").addEventListener("click", function () {
  loadRecords(DATA.yoder_tilley_1962.rows.map(function (r) { return { label: r.label, oxides: r.oxides }; }),
              "Yoder & Tilley (1962) Table 2");
});
$("showDataLabels").addEventListener("change", draw2D);
$("csvGuideToggle").addEventListener("click", function () {
  var open = $("csvGuide").classList.toggle("hidden") === false;
  this.setAttribute("aria-expanded", open ? "true" : "false");
  this.textContent = open ? "Hide column guide" : "Column guide";
});

// ------------------------------------------------------------ collection
var MAX_COLLECTION = 500, KEY_TOMB = "ohara_collection_deleted_v1";
function collection() {
  var list = store(KEY_COLL) || [];
  if (CLOUD && CLOUD.ensureIds(list)) store(KEY_COLL, list);
  return list;
}
function tombstones() { return store(KEY_TOMB) || []; }
function cloudUser() { return cloudOn ? CLOUD.currentUser() : null; }
function itemSettings(it) {
  var fr = typeof it.feRatio === "number" && isFinite(it.feRatio) ? it.feRatio : 0.15;
  return { feRatio: fr, plagMode: it.plagMode === "ab" ? "ab" : "plag", vertexWeights: it.vertexWeights === "femg" ? "femg" : "mg" };
}
function renderCollection() {
  var list = collection(), ul = $("collection");
  $("collectionEmpty").textContent = cloudUser()
    ? "Saved compositions are kept in this browser and in your account."
    : "Saved compositions stay in this browser only" + (cloudOn ? ". Sign in to keep them in your account." : ".");
  $("collectionEmpty").classList.toggle("hidden", list.length > 0);
  $("collectionActions").classList.toggle("hidden", list.length === 0);
  ul.innerHTML = list.map(function (it, i) {
    var st = itemSettings(it);
    return '<li><span title="' + esc(it.label) + '">' + esc(it.label)
      + ' <span class="meta">Fe ' + st.feRatio.toFixed(2) + ' &middot; ' + st.plagMode + (st.vertexWeights === "femg" ? " &middot; Fe-Mg" : "")
      + (it.redox ? ' &middot; <span title="Fe³⁺/ΣFe from Kress &amp; Carmichael (1991)">' + esc(redoxText(it.redox)) + '</span>' : "") + '</span></span>'
      + '<span style="display:flex;gap:4px;flex:none"><button class="btn ghost sm" data-load="' + i + '">Load</button>'
      + '<button class="btn ghost sm" data-del="' + i + '" aria-label="Delete ' + esc(it.label) + '">&times;</button></span></li>';
  }).join("");
}
$("collection").addEventListener("click", function (e) {
  var t = e.target.closest("button"); if (!t) return;
  var list = collection();
  if (t.dataset.load !== undefined) {
    applySaved(list[+t.dataset.load]); calculate();
  } else if (t.dataset.del !== undefined) {
    var gone = list.splice(+t.dataset.del, 1)[0]; store(KEY_COLL, list); renderCollection();
    toast("Removed " + gone.label);
    // remember the deletion so a later sync does not bring the item back
    var tomb = tombstones(); if (gone.id && tomb.indexOf(gone.id) < 0) { tomb.push(gone.id); store(KEY_TOMB, tomb.slice(-MAX_COLLECTION)); }
    if (cloudUser()) CLOUD.deleteSample(gone.id).then(function () {
      store(KEY_TOMB, tombstones().filter(function (id) { return id !== gone.id; }));
    }).catch(function (err) { toast("Removed here; it will be removed from your account at the next sync (" + err.message + ")"); });
  }
});
/* conditions of the Fe3+/total Fe in the field, if it came from fO2; any
   manual edit of the field drops them (they are saved with the sample) */
var redoxSource = null;
function redoxText(r) {
  return "QFM" + (r.dqfm >= 0 ? "+" : "") + r.dqfm + ", " + r.tC + " °C, " + r.pBar + " bar";
}
function applySaved(it) {
  var st = itemSettings(it);
  writeOxides(it.oxides); $("label").value = it.label;
  redoxSource = it.redox || null;
  if (redoxSource) { $("rxT").value = redoxSource.tC; $("rxDQ").value = redoxSource.dqfm; $("rxP").value = redoxSource.pBar;
    $("rxOut").textContent = "Saved Fe³⁺/ΣFe was computed at " + redoxText(redoxSource) + "."; }
  $("feratio").value = st.feRatio; $("plagmode").value = st.plagMode; $("vweights").value = st.vertexWeights;
  updateTotal();
}
$("saveSample").addEventListener("click", function () {
  if (!calculate(true)) return;
  var list = collection(), o = readOptions();
  var item = { label: o.label, oxides: readOxides(), feRatio: o.feRatio, plagMode: o.plagMode,
               vertexWeights: o.vertexWeights, savedAt: new Date().toISOString() };
  if (redoxSource) item.redox = redoxSource;
  if (CLOUD) CLOUD.ensureIds([item]);
  list.unshift(item);
  if (list.length > MAX_COLLECTION) toast("The collection keeps the newest " + MAX_COLLECTION + " compositions");
  store(KEY_COLL, list.slice(0, MAX_COLLECTION)); renderCollection();
  if (cloudUser()) {
    CLOUD.putSample(item).then(function () { toast("Saved " + o.label + " to your account"); })
      .catch(function (e) { toast("Saved in this browser; not synced: " + e.message); });
  } else toast("Saved " + o.label);
});
$("plotCollection").addEventListener("click", function () {
  loadRecords(collection().map(function (it) { return { label: it.label, oxides: it.oxides, opts: itemSettings(it) }; }), "my collection");
});
$("exportCollection").addEventListener("click", function () {
  var list = collection(), cols = ["label"].concat(OXIDE_FIELDS, ["fe_ratio", "plag_mode", "vertex_weights", "saved_at"]);
  var rows = [cols.map(function (c) { return c === "FeO*" ? "FeOT" : c; }).join(",")].concat(list.map(function (it) {
    var st = itemSettings(it);
    return cols.map(function (c) {
      var v = c === "label" ? it.label : c === "fe_ratio" ? st.feRatio : c === "plag_mode" ? st.plagMode
        : c === "vertex_weights" ? st.vertexWeights : c === "saved_at" ? (it.savedAt || "") : (it.oxides[c] || "");
      return csvCell(v);
    }).join(",");
  }));
  download("tetrascope_collection.csv", "text/csv", rows.join("\r\n"));
});

// ------------------------------------------------------------ validation
var VAL_CASES = [
  { name: "diopside from olivine into CS-MS-A", em: "CMS2", points: ["M2S"], basis: ["CS", "MS", "A"], expect: [53.64, 46.36, 0], why: "CMS2 = CS + MS exactly" },
  { name: "anorthite from olivine into CS-MS-A", em: "CAS2", points: ["M2S"], basis: ["CS", "MS", "A"], expect: [27.73, 47.93, 24.34], why: "CAS2 + M2S = CS + 2 MS + A" },
  { name: "pyrope from olivine into CS-MS-A", em: "M3AS3", points: ["M2S"], basis: ["CS", "MS", "A"], expect: [0, 74.7, 25.3], why: "M3AS3 = 3 MS + A" },
  { name: "enstatite is the MS apex", em: "MS", points: ["M2S"], basis: ["CS", "MS", "A"], expect: [0, 100, 0], why: "by definition" },
  { name: "forsterite is the M2S apex from enstatite", em: "M2S", points: ["MS"], basis: ["M2S", "C2S3", "A2S3"], expect: [100, 0, 0], why: "by definition" },
  { name: "diopside from enstatite", em: "CMS2", points: ["MS"], basis: ["M2S", "C2S3", "A2S3"], expect: [32.49, 67.51, 0], why: "CMS2 = 0.5 M2S + 0.5 C2S3" },
  { name: "pyrope from enstatite", em: "M3AS3", points: ["MS"], basis: ["M2S", "C2S3", "A2S3"], expect: [52.35, 0, 47.65], why: "M3AS3 = 1.5 M2S + 0.5 A2S3" }
];
var NORM_MAP = { Qz: "quartz", Or: "orthoclase", Ab: "albite", Ne: "nepheline", An: "anorthite", Di: "diopside",
                 Hy: "hypersthene", Ol: "olivine", Mt: "magnetite", Il: "ilmenite", Ap: "apatite", Cs: "larnite", Ks: "kalsilite" };
var MT_IL_SWAPPED = { "10": 1, "11": 1, "12": 1, "13": 1 }, BORDERLINE = { "16": 1, "22": 1 };
function runValidation() {
  var bad = 0, h = '<h4 style="margin:12px 0 4px">A. Projected positions of pure phases (weight %)</h4><div class="tablewrap"><table><tr><th>check</th><th class="n">expected</th><th class="n">calculated</th><th></th></tr>';
  VAL_CASES.forEach(function (c) {
    var fake = { vector: function () { return O.vec("cmas", c.em); }, assumptions: [] };
    var r = O.projectSpec(fake, { space: "cmas", points: c.points, basis: c.basis });
    var got = c.basis.map(function (k) { return r.components[k]; });
    var ok = got.every(function (v, i) { return Math.abs(v - c.expect[i]) < 0.01; });
    if (!ok) bad++;
    h += '<tr><td>' + esc(c.name) + '<div class="muted">' + esc(c.why) + '</div></td><td class="n">' + c.expect.map(function (v) { return fmt(v); }).join(" / ")
      + '</td><td class="n">' + got.map(function (v) { return fmt(v); }).join(" / ") + '</td><td class="' + (ok ? "ok" : "bad") + '">' + (ok ? "pass" : "FAIL") + '</td></tr>';
  });
  h += '</table></div><h4 style="margin:14px 0 4px">B. CIPW norm against Yoder &amp; Tilley (1962) Table 2</h4>'
    + '<div class="muted">Tolerances: 0.8 wt% felsic minerals, 1.8 wt% Di/Hy/Ol (hand rounding of the 1962 norms), 0.4 wt% Mt/Il. '
    + 'For analyses 10&ndash;13 the printed Mt and Il are transposed in the original and are compared crosswise. '
    + '16 and 22 lie on the critical plane (deciding mineral &lt; 1 wt% in both norms).</div>'
    + '<div class="tablewrap"><table><tr><th>no.</th><th>rock</th><th>group (this norm)</th><th>group (published norm)</th><th class="n">largest |&Delta;| wt%</th><th></th></tr>';
  (DATA.yoder_tilley_1962 ? DATA.yoder_tilley_1962.rows : []).forEach(function (row) {
    var n = O.cipwNorm(O.parseOxides(row.oxides).oxides).norm, pub = row.published_norm, worst = 0, worstK = "", ok = true;
    Object.keys(NORM_MAP).forEach(function (k) {
      var mine = n[NORM_MAP[k]] || 0;
      if (MT_IL_SWAPPED[row.no] && k === "Mt") mine = n.ilmenite || 0;
      if (MT_IL_SWAPPED[row.no] && k === "Il") mine = n.magnetite || 0;
      var d = Math.abs(mine - (pub[k] || 0));
      var tol = (k === "Di" || k === "Hy" || k === "Ol") ? 1.8 : (k === "Mt" || k === "Il") ? 0.4 : 0.8;
      if (d > tol) ok = false;
      if (d > worst) { worst = d; worstK = k; }
    });
    function sig(q, hy, ol, ne) { return ["Qz", "Hy", "Ol", "Ne"].filter(function (_, i) { return [q, hy, ol, ne][i] > 0.005; }).join("+") || "-"; }
    var me = sig(n.quartz || 0, n.hypersthene || 0, n.olivine || 0, n.nepheline || 0);
    var pb = sig(pub.Qz || 0, pub.Hy || 0, pub.Ol || 0, pub.Ne || 0);
    var groupOk = me === pb || BORDERLINE[row.no];
    if (!groupOk) ok = false;
    if (!ok) bad++;
    h += '<tr><td>' + esc(row.no) + '</td><td>' + esc(row.rock) + '</td><td>' + esc(me) + '</td><td>' + esc(pb)
      + (BORDERLINE[row.no] && me !== pb ? ' <span class="muted">(on plane)</span>' : "") + '</td><td class="n">'
      + fmt(worst) + ' ' + esc(worstK) + '</td><td class="' + (ok ? "ok" : "bad") + '">' + (ok ? "pass" : "FAIL") + '</td></tr>';
  });
  h += '</table></div>';
  var fig = figureValidation();
  bad += fig.bad;
  h += fig.html;
  h += '<div style="margin-top:8px" class="' + (bad ? "bad" : "ok") + '">'
    + (bad ? bad + " check(s) failed" : "all checks pass") + '</div>';
  $("valout").innerHTML = h;
}

/* Part C: points digitised from O'Hara's own figures. Each figure is
 * calibrated by a least-squares affine map fitted to its printed ticks only
 * (same method as tools/figure_check.py), then compared with the engine. */
function solve3(A, b) {                       // 3x3 Gaussian elimination
  var M = A.map(function (r, i) { return r.concat([b[i]]); });
  for (var c = 0; c < 3; c++) {
    var p = c;
    for (var r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    var t = M[c]; M[c] = M[p]; M[p] = t;
    for (var r2 = c + 1; r2 < 3; r2++) {
      var f = M[r2][c] / M[c][c];
      for (var k = c; k < 4; k++) M[r2][k] -= f * M[c][k];
    }
  }
  var x = [0, 0, 0];
  for (var i = 2; i >= 0; i--) {
    var acc = M[i][3];
    for (var j = i + 1; j < 3; j++) acc -= M[i][j] * x[j];
    x[i] = acc / M[i][i];
  }
  return x;
}
function lsq(rows, target) {                  // least squares via normal equations
  var AtA = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], Atb = [0, 0, 0];
  rows.forEach(function (r, n) {
    for (var i = 0; i < 3; i++) { Atb[i] += r[i] * target[n]; for (var j = 0; j < 3; j++) AtA[i][j] += r[i] * r[j]; }
  });
  return solve3(AtA, Atb);
}
function figureValidation() {
  var F = DATA.ohara_1968_figures;
  if (!F) return { bad: 0, html: "" };
  var byFig = {}, order = [];
  F.rows.forEach(function (r) { if (!byFig[r.figure]) { byFig[r.figure] = []; order.push(r.figure); } byFig[r.figure].push(r); });
  var bad = 0, h = '<h4 style="margin:14px 0 4px">C. Positions digitised from O’Hara (1968) Figs 4A, 4B, 4C, 5, 9, 10, 11</h4>'
    + '<div class="muted">Each figure is calibrated only from its own printed tick marks; the plotted diopside, pyrope and '
    + 'diopside-pyrope mixtures (labelled by wt% pyrope), and natural basalts whose analyses are in the Yoder & Tilley (1962) '
    + 'and Tilley, Yoder & Schairer (1963, 1964) tables, are then read in O’Hara’s coordinates. The Fig. 5 “1921” point is a '
    + 'documented discrepancy in the original (it matches Yoder & Tilley analysis 12, not the cited analysis 14) and is not scored. Tolerance '
    + F.point_tolerance + ' wt% per point (about 1.5 mm on the printed page), ' + F.mean_tolerance + ' wt% mean per figure.</div>'
    + '<div class="tablewrap"><table><tr><th>fig.</th><th>point</th><th>read from figure</th><th>this engine</th><th class="n">max |&Delta;| wt%</th><th></th></tr>';
  order.forEach(function (fg) {
    var rows = byFig[fg], spec = O.PROJECTIONS.filter(function (p) { return p.id === rows[0].projection; })[0];
    var ticks = rows.filter(function (r) { return r.kind === "tick"; });
    var n1 = ticks[0].c1, n2 = ticks[0].c2, third = spec.basis.filter(function (b) { return b !== n1 && b !== n2; })[0];
    var A = ticks.map(function (t) { var v = {}; v[t.c1] = +t.v1; v[t.c2] = +t.v2; return [1, v[n1], v[n2]]; });
    var px = lsq(A, ticks.map(function (t) { return +t.x_px; })), py = lsq(A, ticks.map(function (t) { return +t.y_px; }));
    var det = px[1] * py[2] - px[2] * py[1], sum = 0, cnt = 0;
    rows.filter(function (r) { return r.kind === "point"; }).forEach(function (r) {
      var scored = (r.status || "validate") === "validate";
      var dx = +r.x_px - px[0], dy = +r.y_px - py[0], read = {};
      read[n1] = (py[2] * dx - px[2] * dy) / det; read[n2] = (-py[1] * dx + px[1] * dy) / det;
      read[third] = 100 - read[n1] - read[n2];
      var eng = O.projectSpec(new O.Composition(F.compositions[r.composition]), spec).components;
      var worst = Math.max.apply(null, spec.basis.map(function (k) { return Math.abs(read[k] - eng[k]); }));
      var ok = worst <= F.point_tolerance;
      if (scored) { sum += worst; cnt++; if (!ok) bad++; }
      function show(o) { return spec.basis.map(function (k) { return k + " " + fmt(o[k], 1); }).join(", "); }
      h += '<tr><td>' + esc(fg) + '</td><td>' + esc(r.label) + '</td><td>' + esc(show(read)) + '</td><td>' + esc(show(eng))
        + '</td><td class="n">' + fmt(worst) + '</td>'
        + (scored ? '<td class="' + (ok ? "ok" : "bad") + '">' + (ok ? "pass" : "FAIL") + '</td>'
                  : '<td class="warn" title="documented discrepancy in the original figure; not scored">noted</td>') + '</tr>';
    });
    var mean = sum / cnt, okm = mean <= F.mean_tolerance; if (!okm) bad++;
    h += '<tr><td></td><td colspan="3" class="muted">Fig. ' + esc(fg) + ': mean |&Delta;| over ' + cnt + ' points</td><td class="n">'
      + fmt(mean) + '</td><td class="' + (okm ? "ok" : "bad") + '">' + (okm ? "pass" : "FAIL") + '</td></tr>';
  });
  return { bad: bad, html: h + '</table></div>' };
}

// --------------------------------------------------------- share / state
function b64urlEncode(str) {
  return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
  return decodeURIComponent(escape(atob(s)));
}
function stateSnapshot(withData) {
  var o = readOptions(), snap = { v: 1, sp: state.space };
  if (state.custom) { var sp = currentSpec(); snap.cu = { p: sp.points, b: sp.basis }; }
  else snap.pr = $("proj").value;
  if (withData) { snap.l = o.label; snap.o = readOxides(); snap.f = o.feRatio; snap.m = o.plagMode; snap.w = o.vertexWeights; }
  return snap;
}
function writeHash() {
  try { history.replaceState(null, "", "#s=" + b64urlEncode(JSON.stringify(stateSnapshot(true)))); } catch (e) {}
}
function readHash() {
  var m = /[#&]s=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (!m) return false;
  var snap;
  try { snap = JSON.parse(b64urlDecode(m[1])); } catch (e) { toast("The shared link could not be read"); return false; }
  if (!snap || snap.v !== 1) return false;
  if (snap.sp === "cmas" || snap.sp === "basalt") { state.space = snap.sp; $("space").value = snap.sp; }
  fillProjections();
  if (snap.cu && snap.cu.p && snap.cu.b) {
    setCustom(true);
    $("p1").value = snap.cu.p[0] || ""; $("p2").value = snap.cu.p[1] || "";
    $("b1").value = snap.cu.b[0] || ""; $("b2").value = snap.cu.b[1] || ""; $("b3").value = snap.cu.b[2] || "";
    updateCustomNote();
  } else if (snap.pr) { $("proj").value = snap.pr; }
  if (snap.o && typeof snap.o === "object") {
    writeOxides(snap.o);
    $("label").value = typeof snap.l === "string" ? snap.l.slice(0, 120) : "shared sample";
    if (typeof snap.f === "number") $("feratio").value = snap.f;
    if (snap.m === "plag" || snap.m === "ab") $("plagmode").value = snap.m;
    if (snap.w === "mg" || snap.w === "femg") $("vweights").value = snap.w;
    updateTotal();
    return true;
  }
  return "diagram-only";
}
function shareBase() {
  var base = CONFIG.appUrl || (location.origin + location.pathname);
  if (location.protocol === "file:") base = location.href.split("#")[0];
  return base;
}
function shareLink() {
  var withData = $("shareWithData").checked;
  return shareBase() + "#s=" + b64urlEncode(JSON.stringify(stateSnapshot(withData)));
}
function summaryText() {
  if (!state.rep) return "O'Hara projection workbench - basalt tetrahedron and CMAS projections.";
  var lines = [state.comp.label + ": " + state.rep.ytGroup,
               "CMAS: " + ["C", "M", "A", "S"].map(function (k) { return k + " " + state.rep.cmasPct[k].toFixed(2); }).join(", ")];
  if (state.res) lines.push(state.res.title + ": " + Object.keys(state.res.components).map(function (k) {
    return k + " " + state.res.components[k].toFixed(2); }).join(", ") + " (wt%)");
  return lines.join("\n");
}
function refreshShare() {
  var link = shareLink(), text = summaryText();
  $("shareLink").value = link; $("shareText").value = text + "\n" + link;
  var enc = encodeURIComponent;
  $("shEmail").href = "mailto:?subject=" + enc("O'Hara projection: " + (state.comp ? state.comp.label : "workbench")) + "&body=" + enc(text + "\n\n" + link);
  $("shWhatsApp").href = "https://wa.me/?text=" + enc(text + "\n" + link);
  $("shX").href = "https://twitter.com/intent/tweet?text=" + enc(text.split("\n")[0]) + "&url=" + enc(link);
  $("shLinkedIn").href = "https://www.linkedin.com/sharing/share-offsite/?url=" + enc(link);
  var local = location.protocol === "file:" || /^(localhost|127\.)/.test(location.hostname);
  $("shareNote").textContent = local && !CONFIG.appUrl
    ? "This copy is running on your own computer, so the link only opens here. Publish the app folder (or set appUrl in config.js) to share it with others."
    : "Anyone with the link sees the same composition, options and diagram; nothing is stored on a server.";
  $("nativeShare").classList.toggle("hidden", !navigator.share);
  $("qr").innerHTML = "";
}
$("shareWithData").addEventListener("change", refreshShare);
$("copyLink").addEventListener("click", function () { copyText($("shareLink").value); });
$("copyText").addEventListener("click", function () { copyText($("shareText").value); });
$("nativeShare").addEventListener("click", function () {
  if (!navigator.share) return;
  navigator.share({ title: "O'Hara projection workbench", text: summaryText(), url: shareLink() })
    .catch(function (e) { if (e && e.name !== "AbortError") toast("Sharing failed"); });
});
$("shQR").addEventListener("click", function () {
  var box = $("qr"); box.innerHTML = '<span class="muted">loading&hellip;</span>';
  function draw() {
    box.innerHTML = "";
    try { new window.QRCode(box, { text: shareLink(), width: 220, height: 220, correctLevel: window.QRCode.CorrectLevel.L }); }
    catch (e) { box.innerHTML = '<span class="warn">The link is too long for a QR code; untick "include the composition" or copy the link instead.</span>'; }
  }
  if (window.QRCode) return draw();
  // bundled, version-pinned copy (app/vendor/VENDOR.json); the integrity pin
  // is enforced when served over http(s) - browsers cannot check it on file://
  var s = document.createElement("script");
  s.src = "vendor/qrcode-1.0.0.min.js";
  if (/^https?:$/.test(location.protocol)) s.integrity = QR_SRI;
  s.onload = draw;
  s.onerror = function () { box.innerHTML = '<span class="warn">The bundled QR code library failed to load or its integrity check failed.</span>'; };
  document.head.appendChild(s);
});

var QR_SRI = "sha512-CNgIRecGo7nphbeZ04Sc13ka07paqdeTu0WR1IM4kNcpmBAUSHSQX0FslNhTDadL4O5SAGapGt4FodqL8My0mA==";

// --------------------------------------------------------------- dialogs
function openDialog(id) {
  var d = $(id);
  document.querySelectorAll("details.expopts[open]").forEach(function (x) { x.open = false; });
  if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", "");
}
document.querySelectorAll("dialog").forEach(function (d) {
  d.addEventListener("click", function (e) { if (e.target === d || e.target.hasAttribute("data-close")) d.close(); });
});
$("btnShare").addEventListener("click", function () { refreshShare(); openDialog("dlgShare"); });
$("btnFeedback").addEventListener("click", openFeedback);
$("footFeedback").addEventListener("click", openFeedback);
$("btnHelp").addEventListener("click", function () { showDoc("manual"); openDialog("dlgDocs"); });
$("footPrivacy").addEventListener("click", function () { showDoc("privacy"); openDialog("dlgDocs"); });
$("footCite").addEventListener("click", function () { showDoc("cite"); openDialog("dlgDocs"); });
function showDoc(name) {
  document.querySelectorAll("[data-doc]").forEach(function (b) { b.setAttribute("aria-selected", b.dataset.doc === name ? "true" : "false"); });
  document.querySelectorAll("[data-docpane]").forEach(function (p) { p.classList.toggle("hidden", p.dataset.docpane !== name); });
}
document.querySelectorAll("[data-doc]").forEach(function (b) { b.addEventListener("click", function () { showDoc(b.dataset.doc); }); });
var TODAY = new Date().toISOString().slice(0, 10);
// keep TOOL_VERSION equal to pyproject.toml (tools/build_definitions.py checks it);
// TOOL_DOI is the Zenodo concept DOI, which resolves to the latest version
var TOOL_VERSION = "0.15.0", TOOL_DOI = "10.5281/zenodo.24820778";
var TOOL_CITE = "Tiwari, K. (2026). TetraScope: O'Hara projection workbench (version " + TOOL_VERSION + ") [Software]. Zenodo. https://doi.org/" + TOOL_DOI;
/* Version badge and What's new (release notes bundled by tools/build_definitions.py) */
(function () {
  var b = $("verBadge"), seen = null;
  b.textContent = "v" + TOOL_VERSION;
  $("footNews").textContent = "What's new in v" + TOOL_VERSION;
  try { seen = localStorage.getItem("tetrascope.seenVersion"); } catch (e) { seen = null; }
  if (seen !== TOOL_VERSION) b.classList.add("fresh");
  function open() {
    $("newsBody").innerHTML = (DATA.release_notes || []).map(function (r) {
      return "<h4>Version " + esc(r.version) + (r.version === TOOL_VERSION ? " (this version)" : "") + "</h4>" + r.html;
    }).join("") + '<p class="muted" style="margin-top:12px">Full history: <a href="https://github.com/kishangeo/tetrascope/releases" target="_blank" rel="noopener">GitHub releases</a></p>';
    b.classList.remove("fresh");
    try { localStorage.setItem("tetrascope.seenVersion", TOOL_VERSION); } catch (e) { /* private mode */ }
    openDialog("dlgNews");
  }
  b.addEventListener("click", open);
  $("footNews").addEventListener("click", open);
})();
$("citeTool").textContent = TOOL_CITE;
/* Keyboard for every tab bar (WAI-ARIA tabs): only the selected tab is in the
   Tab order; arrow keys, Home and End move between tabs and select them. */
document.querySelectorAll('[role="tablist"]').forEach(function (list) {
  var tabs = [].slice.call(list.querySelectorAll('[role="tab"]'));
  function roving() { tabs.forEach(function (t) { t.tabIndex = t.getAttribute("aria-selected") === "true" ? 0 : -1; }); }
  roving();
  new MutationObserver(roving).observe(list, { subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
  list.addEventListener("keydown", function (e) {
    var i = tabs.indexOf(document.activeElement), n = tabs.length, j;
    if (i < 0) return;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") j = (i + 1) % n;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = (i - 1 + n) % n;
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = n - 1;
    else return;
    e.preventDefault(); tabs[j].focus(); tabs[j].click();
  });
});
$("copyCite").addEventListener("click", function () {
  copyText("O'Hara, M. J. (1968). The bearing of phase equilibria studies in synthetic and natural systems on the origin and evolution of basic and ultrabasic rocks. Earth-Science Reviews, 4, 69-133.\n"
    + "Yoder, H. S. & Tilley, C. E. (1962). Origin of basalt magmas: an experimental study of natural and synthetic rock systems. Journal of Petrology, 3, 342-532.\n" + TOOL_CITE);
});
$("copyBib").addEventListener("click", function () {
  copyText("@article{OHara1968,\n  author = {O'Hara, M. J.},\n  title = {The bearing of phase equilibria studies in synthetic and natural systems on the origin and evolution of basic and ultrabasic rocks},\n  journal = {Earth-Science Reviews}, volume = {4}, pages = {69--133}, year = {1968}\n}\n"
    + "@article{YoderTilley1962,\n  author = {Yoder, H. S. and Tilley, C. E.},\n  title = {Origin of basalt magmas: an experimental study of natural and synthetic rock systems},\n  journal = {Journal of Petrology}, volume = {3}, pages = {342--532}, year = {1962}\n}\n"
    + "@software{TetraScope,\n  author = {Tiwari, Kishan},\n  title = {TetraScope: O'Hara projection workbench},\n  version = {" + TOOL_VERSION + "},\n"
    + "  publisher = {Zenodo}, year = {2026},\n  doi = {" + TOOL_DOI + "},\n  url = {https://doi.org/" + TOOL_DOI + "}\n}\n");
});
$("privacyCloud").textContent = (cloudOn ? "Google sign-in is available on this site. " : "Google sign-in is not set up on this site. ") + (CONFIG.firebase
  ? "This deployment sends feedback to a cloud database (project " + CONFIG.firebase.projectId + ")."
  : "This deployment has no cloud database configured: feedback stays in your browser.");

// -------------------------------------------------------------- feedback
var fbState = { category: "feature", rating: 5 };
(function buildStars() {
  var box = $("fbStars");
  for (var i = 1; i <= 5; i++) {
    var b = document.createElement("button");
    b.type = "button"; b.dataset.r = i; b.innerHTML = "&#9733;";
    b.setAttribute("role", "radio"); b.setAttribute("aria-label", i + " star" + (i > 1 ? "s" : ""));
    box.appendChild(b);
  }
  box.addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    fbState.rating = +b.dataset.r; paintStars();
  });
})();
function paintStars() {
  $("fbStars").querySelectorAll("button").forEach(function (b) {
    var on = +b.dataset.r <= fbState.rating;
    b.classList.toggle("on", on); b.setAttribute("aria-checked", +b.dataset.r === fbState.rating ? "true" : "false");
  });
}
$("fbCats").addEventListener("click", function (e) {
  var b = e.target.closest("button"); if (!b) return;
  fbState.category = b.dataset.cat;
  $("fbCats").querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
});
$("fbMsg").addEventListener("input", function () { $("fbCount").textContent = this.value.length + " / 3000"; });
function openFeedback() {
  paintStars(); renderFbHistory(); $("fbStatus").textContent = "";
  if (cloudUser() && !$("fbEmail").value) $("fbEmail").value = cloudUser().email || "";
  openDialog("dlgFeedback");
}
function fbHistory() { return store(KEY_FB) || []; }
function renderFbHistory() {
  var list = fbHistory();
  $("fbHistory").innerHTML = list.length ? "<ul>" + list.slice(0, 10).map(function (f) {
    return "<li>" + esc(f.createdAt.slice(0, 10)) + " &middot; " + esc(f.category) + " &middot; " + "&#9733;".repeat(f.rating)
      + " &middot; " + esc(f.message.slice(0, 80)) + (f.message.length > 80 ? "&hellip;" : "")
      + ' <span class="' + (f.cloudSynced ? "ok" : "muted") + '">(' + (f.cloudSynced ? "sent" : "saved locally") + ")</span></li>";
  }).join("") + "</ul>" : "none yet";
}
function sampleContext() {
  if (!$("fbContext").checked) return undefined;
  var o = readOxides(), parts = ["[O'Hara workbench]"];
  parts.push("label=" + readOptions().label);
  parts.push("oxides=" + Object.keys(o).map(function (k) { return k + ":" + o[k]; }).join(","));
  parts.push("space=" + state.space + " projection=" + (state.spec ? (state.spec.id + " " + state.spec.points.join("+") + "->" + state.spec.basis.join("-")) : "-"));
  if (state.rep) parts.push("group=" + state.rep.ytGroup.split(" (")[0]);
  if (state.err) parts.push("error=" + state.err);
  return parts.join(" | ").slice(0, 1000);
}
function firestoreFields(rec) {
  var f = {};
  Object.keys(rec).forEach(function (k) {
    var v = rec[k]; if (v === undefined) return;
    f[k] = typeof v === "number" ? { integerValue: String(v) } : { stringValue: String(v) };
  });
  return f;
}
function sendToCloud(rec) {
  var fb = CONFIG.firebase;
  if (!fb || !fb.apiKey || !fb.projectId) return Promise.resolve(false);
  var url = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(fb.projectId) + "/databases/"
    + encodeURIComponent(fb.databaseId || "(default)") + "/documents/feedback?documentId=" + encodeURIComponent(rec.id)
    + "&key=" + encodeURIComponent(fb.apiKey);
  // signed in: the rules accept rec.userId == uid only with the caller's ID token attached
  var u = cloudUser();
  return (u ? u.raw.getIdToken() : Promise.resolve(null)).then(function (token) {
    var headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    return fetch(url, { method: "POST", headers: headers, body: JSON.stringify({ fields: firestoreFields(rec) }) });
  }).then(function (r) {
    if (!r.ok) r.text().then(function (t) { console.warn("feedback not sent (" + r.status + "): " + t.slice(0, 200)); });
    return r.ok;
  }).catch(function (e) { console.warn("feedback not sent:", e); return false; });
}
$("fbForm").addEventListener("submit", function (e) {
  e.preventDefault();
  var msg = $("fbMsg").value.trim(), email = $("fbEmail").value.trim();
  if (msg.length < 3) { $("fbStatus").innerHTML = '<span class="bad">Please write at least 3 characters.</span>'; return; }
  if (email && !$("fbEmail").checkValidity()) { $("fbStatus").innerHTML = '<span class="bad">That email address does not look valid.</span>'; return; }
  // same document schema as RockMin ID's feedback collection (firestore.rules: isValidFeedback)
  var rec = { id: "fb_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8), userId: "anonymous",
              category: fbState.category, rating: Math.max(1, Math.min(5, Math.round(fbState.rating))),
              message: msg.slice(0, 3000), createdAt: new Date().toISOString() };
  if (email) rec.userEmail = email.slice(0, 200);
  if (cloudUser()) rec.userId = cloudUser().uid;
  var ctx = sampleContext(); if (ctx) rec.sampleContext = ctx;
  $("fbSubmit").disabled = true; $("fbStatus").textContent = "Saving…";
  sendToCloud(rec).then(function (synced) {
    var hist = fbHistory(); rec.cloudSynced = synced; hist.unshift(rec); store(KEY_FB, hist.slice(0, 50));
    $("fbSubmit").disabled = false;
    $("fbStatus").innerHTML = synced
      ? '<span class="ok">Thank you! Your feedback has been sent.</span>'
      : '<span class="ok">Thank you! Your feedback is saved in this browser.</span>'
        + (CONFIG.firebase ? ' <span class="warn">It could not be sent right now (see the browser console).</span>'
                           : ' <span class="muted">This copy has no cloud inbox configured; use "Download my feedback" to pass it on.</span>');
    $("fbMsg").value = ""; $("fbCount").textContent = "0 / 3000";
    renderFbHistory();
  });
});
$("fbExport").addEventListener("click", function () {
  download("ohara_feedback.json", "application/json", JSON.stringify(fbHistory(), null, 2));
});

// --------------------------------------------------------------- exports
/* Figure options: physical width (journal column), PNG resolution,
   background and what to include. Exports are always drawn with the light
   palette, so a figure made in dark mode is still print-ready. */
var EXPORT_KEY = "tetrascope.exportOptions";
function exportOptions() {
  return { width: $("expWidth").value, dpi: Number($("expDpi").value), bg: $("expBg").value,
           labels: $("expLabels").checked, legend: $("expLegend").checked };
}
(function () {
  var saved = null;
  try { saved = JSON.parse(localStorage.getItem(EXPORT_KEY) || "null"); } catch (e) { saved = null; }
  if (saved) {
    if (saved.width) $("expWidth").value = saved.width;
    if (saved.dpi) $("expDpi").value = String(saved.dpi);
    if (saved.bg) $("expBg").value = saved.bg;
    if (typeof saved.labels === "boolean") $("expLabels").checked = saved.labels;
    if (typeof saved.legend === "boolean") $("expLegend").checked = saved.legend;
  }
  ["expWidth", "expDpi", "expBg", "expLabels", "expLegend"].forEach(function (id) {
    $(id).addEventListener("change", function () {
      try { localStorage.setItem(EXPORT_KEY, JSON.stringify(exportOptions())); } catch (e) { /* private mode */ }
    });
  });
})();
/* Returns {svg: string, w, h (viewBox units), mm (width or null)} or null. */
function exportFigure(o) {
  if (!state.spec) return null;
  var root = document.documentElement, prev = root.getAttribute("data-theme"), legend = [];
  root.setAttribute("data-theme", "light");
  try {
    draw2D();
    if (o.legend) Array.prototype.forEach.call($("legend2d").querySelectorAll(".sw, .lgtitle"), function (sw) {
      if (sw.classList.contains("lgtitle")) legend.push({ c: null, t: sw.textContent.trim() });
      else legend.push({ c: getComputedStyle(sw).backgroundColor, t: sw.parentNode.textContent.trim() });
    });
    var svg = document.querySelector("#svgwrap svg");
    svg = svg ? svg.cloneNode(true) : null;
  } finally {
    if (prev === null) root.removeAttribute("data-theme"); else root.setAttribute("data-theme", prev);
    draw2D();
  }
  if (!svg) return null;
  var vb = svg.viewBox.baseVal, w = vb.width, h = vb.height;
  if (!o.labels) Array.prototype.forEach.call(svg.querySelectorAll(".plabel"), function (g) { g.remove(); });
  var ring = svg.querySelector("#hlring"); if (ring) ring.remove();     // the on-screen selection is not part of a figure
  var bg = svg.querySelector("rect.bg");
  if (bg) { if (o.bg === "transparent") bg.remove(); else bg.setAttribute("fill", "#ffffff"); }
  if (legend.length) {
    var NS = "http://www.w3.org/2000/svg", per = 3, colW = (w - 40) / per, rowH = 20, y0 = h + 4;
    var g = document.createElementNS(NS, "g");
    g.setAttribute("id", "layer-legend"); g.setAttribute("inkscape:groupmode", "layer"); g.setAttribute("inkscape:label", "Legend");
    g.setAttribute("font-size", "12"); g.setAttribute("fill", "#334155");
    legend.forEach(function (it, i) {
      var x = 20 + (i % per) * colW, y = y0 + Math.floor(i / per) * rowH;
      var r = document.createElementNS(NS, "rect");
      r.setAttribute("x", x); r.setAttribute("y", y + 4); r.setAttribute("width", 10); r.setAttribute("height", 10);
      r.setAttribute("rx", 2); r.setAttribute("fill", it.c);
      var t = document.createElementNS(NS, "text");
      t.setAttribute("x", it.c ? x + 15 : x); t.setAttribute("y", y + 13); t.textContent = it.t;
      if (it.c) g.appendChild(r); else t.setAttribute("font-weight", "600");
      g.appendChild(t);
    });
    svg.appendChild(g);
    h = y0 + Math.ceil(legend.length / per) * rowH + 6;
    svg.setAttribute("viewBox", "0 0 " + w + " " + h);
    if (bg) bg.setAttribute("height", h);
  }
  var mm = o.width === "screen" ? null : Number(o.width);
  if (mm) { svg.setAttribute("width", mm + "mm"); svg.setAttribute("height", (mm * h / w).toFixed(2) + "mm"); }
  else { svg.setAttribute("width", w); svg.setAttribute("height", h); }
  return { svg: new XMLSerializer().serializeToString(svg), w: w, h: h, mm: mm };
}
var pngWithDpi = window.OharaPNG.withDpi;
function figureName(ext) {
  var o = exportOptions();
  return "ohara_projection" + (o.width === "screen" ? "" : "_" + o.width + "mm") + (ext === "png" ? "_" + o.dpi + "dpi" : "") + "." + ext;
}
$("dlsvg").addEventListener("click", function () {
  var f = exportFigure(exportOptions()); if (f) download(figureName("svg"), "image/svg+xml", f.svg);
});
$("dlpng").addEventListener("click", function () {
  var o = exportOptions(), f = exportFigure(o); if (!f) return;
  // pixel size from the physical width; "screen" keeps the on-screen size at the chosen dpi (96 px = 1 inch)
  var pxW = Math.round(f.mm ? f.mm / 25.4 * o.dpi : f.w * o.dpi / 96), pxH = Math.round(pxW * f.h / f.w);
  var img = new Image(), url = URL.createObjectURL(new Blob([f.svg], { type: "image/svg+xml" }));
  img.onload = function () {
    var c = document.createElement("canvas"); c.width = pxW; c.height = pxH;
    var g = c.getContext("2d");
    if (o.bg !== "transparent") { g.fillStyle = "#ffffff"; g.fillRect(0, 0, pxW, pxH); }
    g.drawImage(img, 0, 0, pxW, pxH); URL.revokeObjectURL(url);
    c.toBlob(function (b) {
      b.arrayBuffer().then(function (buf) { download(figureName("png"), "image/png", new Blob([pngWithDpi(buf, o.dpi)], { type: "image/png" })); });
    }, "image/png");
  };
  img.src = url;
});
$("dlcsv").addEventListener("click", function () {
  var rows = resultRows(); if (!rows.length) return;
  var keys = Object.keys(rows[0].res.components);
  var out = [["label"].concat(keys, ["x", "y", "condition_number", "yoder_tilley_group", "projection"]).map(csvCell).join(",")];
  rows.forEach(function (r) {
    out.push([r.label].concat(keys.map(function (k) { return r.res.components[k].toFixed(4); }),
      [r.res.xy[0].toFixed(5), r.res.xy[1].toFixed(5), r.res.conditionNumber.toFixed(2), r.rep.ytGroup, r.res.title]).map(csvCell).join(","));
  });
  download("ohara_coordinates.csv", "text/csv", out.join("\r\n"));
});

// -------------------------------------------------------------- account
var GOOGLE_G = $("accountIcon").innerHTML;
function syncCollection(quiet) {
  if (!cloudUser()) return Promise.resolve();
  $("accStatus").textContent = "Syncing\u2026";
  return CLOUD.sync(collection(), tombstones()).then(function (r) {
    store(KEY_COLL, r.merged.slice(0, MAX_COLLECTION));
    if (r.removed.length) store(KEY_TOMB, tombstones().filter(function (id) { return r.removed.indexOf(id) < 0; }));
    renderCollection();
    var msg = "Collection synced: " + r.merged.length + " composition(s)"
      + (r.uploaded ? ", " + r.uploaded + " uploaded" : "") + (r.downloaded ? ", " + r.downloaded + " added from your account" : "") + "."
      + (r.failed ? " " + r.failed + " change(s) could not be sent and will be retried at the next sync." : "");
    $("accStatus").textContent = msg;
    if (!quiet || r.uploaded || r.downloaded || r.failed) toast(msg);
  }).catch(function (e) {
    $("accStatus").innerHTML = '<span class="bad">' + esc(e.message) + '</span>';
    toast("Could not sync: " + e.message);
  });
}
function renderAccount(user) {
  var b = $("btnAccount");
  b.classList.toggle("hidden", !cloudOn);
  if (!user) {
    $("accountIcon").innerHTML = GOOGLE_G; $("accountLabel").textContent = "Sign in";
    b.title = "Sign in with Google to keep your collection in your account";
  } else {
    $("accountIcon").innerHTML = user.photo ? '<img src="' + esc(user.photo) + '" alt="" referrerpolicy="no-referrer">' : GOOGLE_G;
    $("accountLabel").textContent = (user.name || user.email).split(" ")[0];
    b.title = "Signed in as " + (user.email || user.name);
    $("accName").textContent = user.name || ""; $("accEmail").textContent = user.email || "";
    $("accPhoto").style.display = user.photo ? "block" : "none";
    if (user.photo) $("accPhoto").src = user.photo;
  }
  renderCollection();
}
var lastUid = null;
if (cloudOn) {
  CLOUD.onChange(function (user) {
    renderAccount(user);
    var uid = user ? user.uid : null;
    if (uid && uid !== lastUid) syncCollection(true);
    lastUid = uid;
  });
}
function signInError(e) {
  var code = (e && e.code) || "";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return;
  var msg = code === "auth/unauthorized-domain"
    ? "This site is not yet authorised for Google sign-in (Firebase \u2192 Authentication \u2192 Settings \u2192 Authorised domains)."
    : (e && e.message) || "Sign-in failed";
  toast(msg);
}
$("btnAccount").addEventListener("click", function () {
  if (cloudUser()) { $("accStatus").textContent = ""; openDialog("dlgAccount"); return; }
  var b = this; b.disabled = true; $("accountLabel").textContent = "Signing in\u2026";
  CLOUD.signIn().catch(signInError).then(function () { b.disabled = false; renderAccount(cloudUser()); });
});
$("accSync").addEventListener("click", function () { syncCollection(false); });
$("accSignOut").addEventListener("click", function () {
  CLOUD.signOut().then(function () { $("dlgAccount").close(); toast("Signed out. Your collection stays in this browser."); });
});
renderAccount(null);

// ------------------------------------------------------------------ PWA
var deferredInstall = null;
window.addEventListener("beforeinstallprompt", function (e) {
  e.preventDefault(); deferredInstall = e; $("btnInstall").classList.remove("hidden");
});
$("btnInstall").addEventListener("click", function () {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  deferredInstall.userChoice.then(function () { deferredInstall = null; $("btnInstall").classList.add("hidden"); });
});
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register("sw.js").catch(function () {});
}

// ---------------------------------------------------------------- events
$("calc").addEventListener("click", function () { calculate(); });
$("clear").addEventListener("click", function () { writeOxides({}); showInputError(null); });
$("loadex").addEventListener("click", function () {
  var k = $("examples").value; writeOxides(EXAMPLES[k]); $("label").value = k; calculate();
});
$("vweights").addEventListener("change", function () { if (state.comp) calculate(); });
$("space").addEventListener("change", function () { state.space = this.value; fillProjections(); runProjection(); writeHash(); });
$("proj").addEventListener("change", function () { runProjection(); writeHash(); });
["p1", "p2", "b1", "b2", "b3"].forEach(function (id) {
  $(id).addEventListener("change", function () { updateCustomNote(); runProjection(); writeHash(); });
});
function setCustom(on) {
  state.custom = on;
  $("custom").classList.toggle("hidden", !on);
  $("proj").disabled = on;
  $("togglecustom").textContent = on ? "Use a preset diagram" : "Build a custom projection";
  $("togglecustom").setAttribute("aria-expanded", on ? "true" : "false");
}
$("togglecustom").addEventListener("click", function () { setCustom(!state.custom); updateCustomNote(); runProjection(); writeHash(); });
$("plagmode").addEventListener("change", function () { if (state.comp) calculate(); });
$("feratio").addEventListener("change", function () { updateTotal(); if (state.comp) calculate(); });
["showplanes", "showline"].forEach(function (id) { $(id).addEventListener("change", draw3D); });
document.querySelectorAll(".tabs [data-tab]").forEach(function (b) {
  b.addEventListener("click", function () {
    document.querySelectorAll(".tabs [data-tab]").forEach(function (x) { x.setAttribute("aria-selected", x === b ? "true" : "false"); });
    ["t3d", "t2d", "ttab", "tval"].forEach(function (t) { $(t).classList.toggle("hidden", t !== b.dataset.tab); });
    if (b.dataset.tab === "t3d") resize();
    if (b.dataset.tab === "tval") runValidation();
  });
});
window.addEventListener("hashchange", function () { if (readHash() === true) calculate(true); else runProjection(); });

// ----------------------------------------------------------------- start
syncThemeSwitch();
fillProjections();
renderCollection();
renderStages();
$("stRows").addEventListener("change", function () { readStages(); if (state.comp) runProjection(); });
$("stRows").addEventListener("click", function (e) {
  var b = e.target.closest("[data-del]"); if (!b) return;
  readStages(); stages.splice(+b.dataset.del, 1); renderStages(); if (state.comp) runProjection();
});
$("stCsv").addEventListener("click", function () {
  var v = state.staged; if (!v || !v.pts.length) return;
  download("tetrascope_" + v.label.toLowerCase() + "_path.csv", "text/csv", stagedCSV(v));
});
$("stAdd").addEventListener("click", function () {
  readStages(); stages.push({ amt: 10, props: {} }); renderStages();
  $("stRows").lastElementChild.querySelector("input").focus();
});
["mcOn", "mcSig", "mcN", "fxPct", "fxStep", "mixOn", "mixA", "mixB", "stOn", "stAsm", "stR"].forEach(function (id) {
  $(id).addEventListener("change", function () { if (state.comp || state.dataset.length) runProjection(); });
});
$("fxComp").addEventListener("change", function () { syncFxTitles(); if (state.comp) runProjection(); });
$("liqChips").addEventListener("click", function (e) {
  var b = e.target.closest("button"); if (!b) return;
  b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true");
  runProjection();
});
$("fxChips").addEventListener("click", function (e) {
  var b = e.target.closest("button"); if (!b) return;
  b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true");
  if (state.comp) runProjection();
});
$("feratio").addEventListener("input", function () { redoxSource = null; });
$("rxApply").addEventListener("click", function () {
  try {
    var r = O.feRatioFromFo2(readOxides(), Number($("rxT").value), Number($("rxDQ").value), Number($("rxP").value));
    $("feratio").value = r.ratio.toFixed(3);
    redoxSource = { tC: Number($("rxT").value), dqfm: Number($("rxDQ").value), pBar: Number($("rxP").value) };
    $("rxOut").textContent = "Fe³⁺/ΣFe = " + r.ratio.toFixed(3) + " (log fO₂ " + r.logFo2.toFixed(2) + ")"
      + (readOxides()["FeO*"] === undefined ? "; applies only when iron is entered as FeO*" : "");
    updateTotal(); calculate();
  } catch (e) {
    if (e.name !== "InputError") throw e;
    $("rxOut").textContent = e.message;
  }
});
var restored = readHash();
if (restored !== true) {
  var first = "Y&T 14* Olivine tholeiite";
  writeOxides(EXAMPLES[first] || EXAMPLES[Object.keys(EXAMPLES)[0]]);
  $("label").value = EXAMPLES[first] ? first : Object.keys(EXAMPLES)[0];
  $("examples").value = $("label").value;
}
updateTotal();
resize();
calculate(true);
})();
