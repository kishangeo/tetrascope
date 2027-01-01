/* Workbench user interface. All science lives in ohara.js; this file only
 * reads inputs, calls the engine and draws results. The 2-D diagram (with
 * zoom, pan and figure export) is in render2d.js and the 3-D view in
 * render3d.js; both are set up below with the state and helpers they share. */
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
  // control characters (a stray one in a spreadsheet cell) are not allowed in an SVG file
  return String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").replace(/[<>&"']/g, function (c) {
    return { "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
/* the diagram on view, for file names: from-M2S_CS-MS-A */
function diagramName() { return ("from-" + state.spec.points.join("-") + "_" + state.spec.basis.join("-")).replace(/[^\w\-]/g, ""); }
function fmt(v, d) { return (v === null || v === undefined || !isFinite(v)) ? "-" : v.toFixed(d === undefined ? 2 : d); }
function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function store(key, val) {
  try {
    if (val === undefined) return JSON.parse(localStorage.getItem(key) || "null");
    localStorage.setItem(key, JSON.stringify(val));
    return true;                                    // null: storage is blocked or full
  } catch (e) { return null; }
}
function toast(msg, ms, action, run) {       // action, run: a button in the message and what it does
  var t = document.createElement("div");
  t.className = "toast"; t.textContent = msg; t.setAttribute("role", "status");
  if (action) {
    document.querySelectorAll(".toast").forEach(function (x) { x.remove(); });    // the button must not lie under another message
    var b = document.createElement("button");
    b.type = "button"; b.className = "btn ghost sm"; b.textContent = action; b.style.marginLeft = "10px"; b.style.pointerEvents = "auto";
    b.addEventListener("click", function () { t.remove(); run(); });
    t.appendChild(b);
  }
  document.body.appendChild(t);
  setTimeout(function () { t.remove(); }, ms || 2400);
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
  toast("Downloaded " + name);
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
  return esc(s).replace(/([A-Za-z])(\d)\+/g, "$1<sup>$2+</sup>")   // Fe3+ is a charge, not a count
    .replace(/([A-Za-z\)])(\d+)/g, "$1<sub>$2</sub>").replace(/\*$/, "*").replace(/ -&gt; /g, " → ");   // engine notes keep ASCII (parity with Python)
}

// ------------------------------------------------------------------- theme
var darkSystem = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)");
function effectiveTheme() {
  var t = document.documentElement.getAttribute("data-theme");
  if (t === "light" || t === "dark") return t;
  return darkSystem && darkSystem.matches ? "dark" : "light";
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

// print on white, with the assumptions open, whatever is on the screen
var printUndo = null;
window.addEventListener("beforeprint", function () {
  if (printUndo) return;
  var root = document.documentElement, was = root.getAttribute("data-theme"), box = $("assumeBox"), open = box.open;
  root.setAttribute("data-theme", "light"); box.open = true; draw3D(); draw2D();
  printUndo = function () {
    if (was === null) root.removeAttribute("data-theme"); else root.setAttribute("data-theme", was);
    box.open = open; draw3D(); draw2D();
  };
});
window.addEventListener("afterprint", function () { if (printUndo) { printUndo(); printUndo = null; } });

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
var NOT_DETECTED = O.NOT_DETECTED_RE;
function updateTotal() {
  var tot = 0, vol = 0, n = 0, bad = false;
  grid.querySelectorAll("input").forEach(function (i) {
    var v = i.value.trim();
    if (!v || NOT_DETECTED.test(v)) return;
    if (badValue(v)) { bad = true; return; }   // left out of the total, like text and values over 100
    var x = parseFloat(v); n++;
    if (i.dataset.ox === "H2O" || i.dataset.ox === "CO2") vol += x; else tot += x;
  });
  var bar = $("totalbar"), lo = O.DEFS.validation.total_min, hi = O.DEFS.validation.total_max;
  bar.className = "totalbar" + (n || bad ? (tot >= lo && tot <= hi && !bad ? " ok" : " warn") : "");
  // a rejected value is left out of the sum, so no sum is shown until it is fixed
  bar.firstElementChild.textContent = bad ? "Anhydrous total —" : n ? "Anhydrous " + tot.toFixed(2) + " wt%" : "Total —";
  bar.lastElementChild.textContent = !n && !bad ? "" : bad ? "fix the outlined value"
    : (tot >= lo && tot <= hi ? lo + "–" + hi + " ✓" : "outside " + lo + "–" + hi);
  bar.title = n && !bad ? "Anhydrous total " + tot.toFixed(2) + " wt% (accepted range " + lo + "–" + hi + " wt%)" : "";
  // the Fe3+ ratio only matters when total iron is entered
  var hasTotal = $("ox_FeOT").value.trim() !== "";
  $("feratio").disabled = !hasTotal;
  $("feChips").querySelectorAll("button").forEach(function (b) {
    b.disabled = !hasTotal;
    b.setAttribute("aria-pressed", Math.abs(Number(b.dataset.fe) - Number($("feratio").value)) < 1e-9 ? "true" : "false");
  });
}
/* analyses are wt%: a value over 100 (101.5: a quartz can add up to a little more) is a typo (4916 for 49.16), not one to
   normalise away. The engine itself allows it, as mineral end-members pass formula masses. */
function checkWtPercent(ox) {
  Object.keys(ox).forEach(function (k) {
    if (NUMBER_RE.test(String(ox[k])) && parseFloat(ox[k]) > O.DEFS.validation.oxide_max)
      throw Object.assign(new Error(k + " is " + ox[k] + " wt%; an oxide content cannot exceed 100 wt%"), { name: "InputError" });
  });
}
function badReason(v) {
  if (v === "" || NOT_DETECTED.test(v)) return null;
  return !NUMBER_RE.test(v) ? "not a number" : parseFloat(v) < -O.DEFS.validation.negative_as_zero ? "negative" : parseFloat(v) > O.DEFS.validation.oxide_max ? "over 100 wt%" : null;
}
function badValue(v) { return !!badReason(v); }
var calcTimer = null;
function scheduleCalc() {
  clearTimeout(calcTimer);
  calcTimer = setTimeout(function () { calculate(); }, 350);
}
/* typing over an example: the oxides not yet overwritten still hold the
   example's values and enter the calculation. A note lists them, with a
   button to remove them, until each is overwritten or removed. */
var edited = false;                      // typed since the last save of the session (see pagehide)
var editingExample = null, touched = {};  // example in the form; oxides typed since it was loaded
function oxName(k) { return k.replace(/\d/g, function (d) { return "₀₁₂₃₄₅₆₇₈₉"[d]; }); }
/* formula digits in projection names and phase labels as subscripts (M2S to M₂S); never used on sample names */
function subs(t) { return String(t).replace(/([A-Za-z])(\d+)/g, function (m, a, d) { return a + oxName(d); }); }
function exampleLeft() {
  return Array.prototype.filter.call(grid.querySelectorAll("input"), function (i) {
    return !touched[i.dataset.ox] && i.value.trim() !== "";
  });
}
function updateExNote() {
  var left = editingExample && Object.keys(touched).length ? exampleLeft() : [];
  $("exNote").classList.toggle("hidden", !left.length);
  if (left.length) $("exNote").firstElementChild.textContent = "Still from the example " + editingExample + ": "
    + left.map(function (i) { return oxName(i.dataset.ox) + " " + i.value.trim(); }).join(", ") + ".";
}
$("exDrop").addEventListener("click", function () {
  exampleLeft().forEach(function (i) { i.value = ""; i.setAttribute("aria-invalid", "false"); });
  editingExample = null; touched = {}; updateExNote(); updateTotal(); calculate();
});
grid.addEventListener("input", function (e) {
  if (editingExample) { touched[e.target.dataset.ox] = true; updateExNote(); }
  $("examples").value = "";               // the form no longer holds the example as loaded
  edited = true;
  // a decimal comma ("50,5", European keyboards and spreadsheets) is read as a point
  if (/^\d*,\d*$/.test(e.target.value.trim())) e.target.value = e.target.value.trim().replace(",", ".");
  e.target.setAttribute("aria-invalid", badValue(e.target.value.trim()) ? "true" : "false");
  updateTotal(); scheduleCalc();
});
/* cells copied from a spreadsheet: a header row with values below it, or names beside values, replace the
   analysis; values alone fill the fields in their order, from the one pasted into */
grid.addEventListener("paste", function (e) {
  var text = e.clipboardData && e.clipboardData.getData("text");
  if (!text || !/[\t\n]/.test(text.trim())) return;                   // one value: an ordinary paste
  var rows = text.replace(/\r\n?/g, "\n").split("\n").filter(function (l) { return l.trim() !== ""; })
    .map(function (l) { return l.split("\t").map(function (c) { return CSV.value(c); }); });
  e.preventDefault();
  var said, table = null;
  if (rows.length > 1 && CSV.layout(rows, isOxideHeader)) {          // with the names, read as a file would be
    try { table = readTable(text); } catch (err) { toast(err.message, 6000); return; }
  }
  if (table && table.records.length) {
    var ox = {}, label = "", left = [];
    table.header.forEach(function (h) {
      var k = guessColumn(h), v = CSV.value(table.records[0][h]);
      if (k === "__label" || h === "") label = label || v;
      else if (!v || (k === "H2O" && /^[-\u2212]/.test(v))) return;          // a gain on ignition: no water
      else if (k === "Fe2O3*" && NUMBER_RE.test(v)) ox["FeO*"] = (Number(v) * 2 * O.MW.FeO / O.MW.Fe2O3).toFixed(3);
      else if (OXIDE_FIELDS.indexOf(k) >= 0) ox[k] = v;
      else left.push(h);
    });
    writeOxides(ox); $("label").value = label || "pasted sample";
    said = "Pasted " + Object.keys(ox).length + " oxides" + (left.length ? "; not used: " + left.slice(0, 5).join(", ") + (left.length > 5 ? "…" : "") : "")
      + (table.records.length > 1 ? ". Only the first of " + table.records.length + " analyses: use Batch CSV for all" : "");
  } else {
    var cells = [].concat.apply([], rows), ins = [].slice.call(grid.querySelectorAll("input")), at = ins.indexOf(e.target);
    ins = ins.slice(at, at + cells.length);
    ins.forEach(function (i, j) { i.value = cells[j]; touched[i.dataset.ox] = true; });
    said = "Pasted into " + oxName(ins[0].dataset.ox) + " to " + oxName(ins[ins.length - 1].dataset.ox) + ": check that your columns are in this order";
  }
  $("examples").value = ""; edited = true; updateExNote();
  grid.querySelectorAll("input").forEach(function (i) { i.setAttribute("aria-invalid", badValue(i.value.trim()) ? "true" : "false"); });
  updateTotal(); calculate(); toast(said, 6000);
});
$("label").addEventListener("input", function () { edited = true; scheduleCalc(); });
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
(function () {                           // shown once the form no longer holds an example
  var o = document.createElement("option"); o.value = ""; o.textContent = "Examples…"; o.disabled = true; $("examples").appendChild(o);
})();
Object.keys(EXAMPLES).forEach(function (k) {
  var o = document.createElement("option"); o.value = k; o.textContent = k; $("examples").appendChild(o);
});

function readOxides() {
  var out = {};
  grid.querySelectorAll("input").forEach(function (i) { if (i.value.trim() !== "") out[i.dataset.ox] = i.value.trim(); });
  return out;
}
function writeOxides(ox) {
  editingExample = null; touched = {}; $("exNote").classList.add("hidden");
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
var OXIDE_RE = new RegExp("'?\\b(" + OXIDE_FIELDS.slice().sort(function (a, b) { return b.length - a.length; })
  .map(function (k) { return k.replace(/[*]/g, "\\*"); }).join("|") + ")(?![A-Za-z0-9])'?", "g");
function showInputError(msg) {
  var el = $("inputError");
  if (!msg) { el.classList.add("hidden"); el.textContent = ""; return; }
  // formulae as in the input fields (SiO₂, not 'SiO2')
  msg = msg.replace("(got NaN)", "(it is empty)").replace(OXIDE_RE, function (m, k) { return oxName(k); });
  el.textContent = msg; el.classList.remove("hidden");
}

function fillProjections() {
  var sel = $("proj"), prev = sel.value;
  sel.innerHTML = "";
  O.PROJECTIONS.filter(function (p) { return p.space === state.space; }).forEach(function (p) {
    var o = document.createElement("option"); o.value = p.id; o.textContent = subs(p.title); sel.appendChild(o);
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
      o.textContent = subs(phaseName(state.space, k)); s.appendChild(o);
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
    ? (spec.points.length === 1 ? "Ternary diagram: projected from one phase onto three vertices."
                                : "Binary section: projected from two phases onto a join of two vertices.")
    : "A projection needs four reference points in total; " + n + " are chosen.";
}

// ------------------------------------------------------------ calculation
function calculate(silent) {
  syncSelectHints();                     // selects may have been set from a saved sample or a link
  var opts = readOptions(), ox = readOxides();
  try {
    checkWtPercent(ox);
    state.comp = new O.Composition(ox, opts);
  } catch (e) {
    if (e.name !== "InputError") throw e;
    state.comp = null; state.rep = null; state.res = null;
    // the engine stops at the first bad value: name the others too, and outline them all
    var others = [];
    grid.querySelectorAll("input").forEach(function (i) {
      var why = badReason(i.value.trim());
      i.setAttribute("aria-invalid", why ? "true" : "false");
      if (why && e.message.indexOf(i.dataset.ox + " ") !== 0 && e.message.indexOf("'" + i.dataset.ox + "'") < 0)
        others.push(i.dataset.ox + " (" + why + ")");
    });
    showInputError(e.message + (others.length ? "; also check " + others.join(", ") : ""));
    runProjection();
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
  if (state.raw && state.raw.key !== optionsKey(dataOptions())) buildDataset();
  if (state.comp) {
    try { state.res = O.projectSpec(state.comp, spec); state.err = null; }
    catch (e) { if (e.name !== "ProjectionError") throw e; state.res = null; state.err = e.message; }
  }
  state.dataRes = state.dataset.map(function (d) {
    var r = null, err = null;
    if (d.rec.off) return { label: d.label, comp: d.comp, res: null, off: true, err: "hidden", rep: d.rep, group: d.group, color: d.color, meta: d.meta };
    try { r = O.projectSpec(d.comp, spec); } catch (e) { err = e.message; }
    var near = !!r && r.left < O.LEFT_WARN;  // olivine projected from olivine: mostly analytical error
    if (near && state.hideNear) { r = null; err = "almost the projection point itself"; }
    return { label: d.label, comp: d.comp, res: r, near: near, err: err, rep: d.rep, group: d.group, color: d.color, meta: d.meta };
  });
  state.mc = monteCarlo(spec);
  fillMix();
  state.fx = fractionationVectors(spec);
  var staged = stagedPath(spec);
  if (staged) state.fx.push(staged);
  state.staged = staged;
  var shown = sampleShown();
  $("withSample").checked = shown;
  if (!shown) { state.mc = null; state.fx = []; state.staged = staged = null; if (state.pin === -1) state.pin = null; }
  state.sRes = shown ? state.res : null; state.sRep = shown ? state.rep : null;      // what the diagrams, table and exports show
  $("stCsv").disabled = !(staged && staged.pts.length);
  state.mix = mixingCurve(spec);
  state.liq = liquidOverlay(spec);
  state.curves = curveOverlay(spec);
  renderAll();
}

/* With a dataset, the single sample is plotted as the switch says; until it is used, all but an unchanged built-in
   example (the one the workbench opens with), which is not part of the user's data. */
function sampleShown() {
  if (!state.comp || !state.dataset.length) return !!state.comp;
  if (state.showSample !== undefined) return state.showSample;
  if (state.mc || state.fx.length) return true;
  var ex = EXAMPLES[state.comp.label], c = ex && new O.Composition(ex, readOptions()).oxides;
  return !ex || O.OXIDES.some(function (k) { return (c[k] || 0) !== (state.comp.oxides[k] || 0); });
}
$("withSample").addEventListener("change", function () { state.showSample = this.checked; keepView("sample", this.checked); runProjection(); });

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
  if (!state.comp || !state.res || !list.length) return [];
  if (!(max > 0 && max <= 90)) return list.map(function (m) { return { m: m, title: mineralTitle(m), pts: [], err: "the amount removed must be between 1 and 90 %" }; });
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
var mixNames = null;
function fillMix() {
  var ends = mixEnds(), asm = $("stAsm"), was = asm.value, names = ends.map(function (e) { return e.key + e.label; }).join("\n");
  if (names === mixNames && !Object.keys(pendingSelect).length) return;      // the menus are as they were
  mixNames = names;
  asm.innerHTML = '<option value="">None (FC)</option>' + ends.map(function (e) { return '<option value="' + e.key + '">' + esc(shortLabel(e.label)) + '</option>'; }).join("");
  if (pendingSelect.stAsm !== undefined) { was = pendingSelect.stAsm; delete pendingSelect.stAsm; }
  if (ends.some(function (e) { return e.key === was; })) asm.value = was;
  ["mixA", "mixB"].forEach(function (id, j) {
    var sel = $(id), prev = sel.value;
    if (pendingSelect[id] !== undefined) { prev = pendingSelect[id]; delete pendingSelect[id]; }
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
  if (!(sig > 0 && sig <= 0.5) || !(n >= 50 && n <= 2000)) return { error: "uncertainty: 1σ must be 0.1–50 % and draws 50–2000" };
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
  renderYT(); renderClass(); renderWarnings(); renderProj(); renderMC(); renderComp(); renderAssume(); renderTable();
  draw3D(); draw2D(); renderInspector();
}
function groupNumber(g) { var m = /^(\d)\./.exec(g || ""); return m ? m[1] : "0"; }
function renderClass() {
  var r = state.rep, el = $("classout");
  if (!r) {
    var err = $("inputError").textContent;    // say why there is no result, not just "enter a composition"
    el.innerHTML = err ? '<div class="bad">No result: ' + esc(err) + '</div>' : '<span class="muted">Enter a composition.</span>';
    return;
  }
  var g = r.ytGroup, short = g.replace(/^\d\.\s*/, "");
  var h = '<div class="sub" id="classFor" style="margin-bottom:6px">for <span style="font-weight:600">' + esc(state.comp.label) + '</span>' + (state.sRep ? "" : " (not plotted)") + '</div>'
    + '<b class="badge g' + groupNumber(g) + '" title="Yoder & Tilley (1962) normative group">' + esc(short) + '</b>'
    + '<div class="sub">CMAS subvolume: ' + esc(r.cmasSubspace) + '</div>' + schemeNote(groupNumber(g), r.cmasSubspace)
    + (editingExample && Object.keys(touched).length && exampleLeft().length   // see the note under the oxides
      ? '<div class="warn" style="margin-top:6px">Includes values left from the example: '
        + esc(exampleLeft().map(function (i) { return oxName(i.dataset.ox) + " " + i.value.trim(); }).join(", ")) + '.</div>' : "")
    + '<table class="planes" style="margin-top:8px"><tr><th>Dividing plane</th><th class="n">side</th><th>meaning</th></tr>';
  (state.space === "cmas" ? r.cmasPlanes : r.basaltPlanes).forEach(function (p) {
    h += '<tr><td>' + esc(p.plane) + '</td><td class="n">' + esc(p.sign).replace("-", "\u2212") + '</td><td>' + esc(p.side) + '</td></tr>';
  });
  el.innerHTML = h + '</table>';
}
/* The dataset by Yoder & Tilley group: how many analyses of each legend entry fall in each. Hidden rows are left out. */
var YT = ["1. tholeiite, oversaturated", "2. tholeiite, saturated / hypersthene basalt", "3. olivine tholeiite, undersaturated", "4. olivine basalt", "5. alkali basalt"];
var YT_NORM = ["Qz", "Hy", "Ol+Hy", "Ol", "Ne", "other"];      // the normative minerals that define them
function ytName(rep) { return rep.ytGroup.split(" (")[0]; }
function countYT() {
  var sc = state.colorBy !== "__yt" && colorScale(), split = sc || state.colorBy === "__color", rows = Object.create(null), all = [0, 0, 0, 0, 0, 0], n = 0;
  if (sc) sc.entries.forEach(function (e) { rows[e.label] = null; });           // in the order of the legend
  state.dataset.forEach(function (d) {
    if (d.rec.off) return;
    var g = (Number(groupNumber(d.rep.ytGroup)) || 6) - 1, k = split ? entryKey(d) : "", r = rows[k] = rows[k] || { n: 0, of: [0, 0, 0, 0, 0, 0], color: dataColor(d), shape: dataShape(d) };
    r.of[g]++; r.n++; all[g]++; n++;
  });
  return { n: n, all: all, used: all.map(function (_, i) { return i; }).filter(function (i) { return all[i]; }),
           rows: split ? Object.keys(rows).filter(function (k) { return rows[k]; }).map(function (k) { rows[k].name = entryText(k); return rows[k]; }) : [] };
}
function renderYT() {
  $("ytBox").classList.toggle("hidden", state.dataset.length < 2);
  if (state.dataset.length < 2) return;
  var t = countYT(), cells = function (of) { return t.used.map(function (i) { return '<td class="n">' + (of[i] || "&ndash;") + '</td>'; }).join(""); };
  $("ytSum").textContent = "Dataset: " + t.n + " analys" + (t.n === 1 ? "is" : "es");
  $("ytout").innerHTML = !t.n ? '<span class="muted">All rows are hidden.</span>' : '<table class="planes"><tr><th>' + esc(t.rows.length ? colorLabel() : "") + '</th>'
    + t.used.map(function (i) { return '<th class="n" title="' + esc(YT[i] || "outside the five groups") + '">' + YT_NORM[i] + '</th>'; }).join("") + '<th class="n">n</th></tr>'
    + t.rows.map(function (r) { return '<tr><td><span class="sw" data-shape="' + r.shape + '" style="background:' + esc(r.color) + '"></span>' + esc(r.name) + '</td>' + cells(r.of) + '<td class="n">' + r.n + '</td></tr>'; }).join("")
    + (t.rows.length === 1 ? "" : '<tr class="sum"><td>All</td>' + cells(t.all) + '<td class="n">' + t.n + '</td></tr>')
    + '<tr><td>%</td>' + cells(t.all.map(function (v) { return !v ? 0 : 2000 * v < t.n ? "&lt;0.1" : (100 * v / t.n).toFixed(t.n < 100 ? 0 : 1); })) + '<td></td></tr></table>'
    + '<div class="sub">Yoder &amp; Tilley groups by their normative minerals: '
    + t.used.map(function (i) { return YT_NORM[i] + " = " + (YT[i] ? esc(YT[i].slice(3)) : "outside the five groups"); }).join("; ") + '. ' + copyBtn("yt") + '</div>';
}
/* The norm group and the CMAS subvolume can disagree near a dividing plane:
   say why instead of leaving two contradicting labels. Groups 2 and 4 lie on
   the planes themselves, so either neighbouring subvolume agrees with them. */
function schemeNote(ng, sub) {
  var key = /^critically/.test(sub) ? "c" : /^oversaturated/.test(sub) ? "o" : /^undersaturated/.test(sub) ? "u" : null;
  var fits = { c: "45", o: "12", u: "234" };
  if (!key || ng === "0" || fits[key].indexOf(ng) >= 0) return "";
  return '<div class="sub" role="note" id="schemeNote" style="margin-top:6px">&#9432; The normative group and the CMAS subvolume differ here. '
    + "The CIPW norm puts iron into magnetite and ilmenite and keeps it apart from MgO, while CMAS adds FeO to MgO, so a composition "
    + "close to a dividing plane can fall on different sides in the two schemes. The group follows the norm; the subvolume follows the projection.</div>";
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
  var h = '<div><b style="font-weight:600">' + chemHTML(r.title) + '</b></div>' + (r.source ? '<div class="sub" style="margin-top:2px">' + esc(r.source) + '</div>' : "")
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
      + " from that phase. Its size says how far the sample is from the plane, not how good the result is.") + '">' + chemHTML(l) + '</div>';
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
  if (what === "yt") {
    var t = countYT(), line = function (name, of, n) { return [name].concat(t.used.map(function (i) { return of[i]; }), n).join("\t"); };
    return [line(t.rows.length ? colorLabel() : "", YT.concat("outside the five groups"), "n")].concat(t.rows.map(function (x) { return line(x.name, x.of, x.n); }), line("All", t.all, t.n)).join("\n") + "\n";
  }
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
  function keep(a) { return !/^WARNING/.test(a); }
  var list = state.rep.assumptions.filter(keep);
  $("assumeSum").textContent = "Assumptions applied (" + list.length + ")";
  if (!list.length) { el.innerHTML = '<span class="muted">None beyond the standard reduction.</span>'; return; }
  // by calculation step, so the CMAS and tetrahedron reductions are not read as one list
  var HEAD = { input: "Reading the analysis", cmas: "CMAS projection (O'Hara 1968)",
               norm: "CIPW norm", tetra: "Basalt tetrahedron (Yoder & Tilley 1962)" };
  el.innerHTML = (state.comp.assumptionSteps || [["", list]]).map(function (st) {
    var items = st[1].filter(keep); if (!items.length) return "";
    return (HEAD[st[0]] ? '<h4 class="asmhead">' + esc(HEAD[st[0]]) + '</h4>' : "")
      + '<ul>' + items.map(function (a) { return '<li>' + chemHTML(a) + '</li>'; }).join("") + '</ul>';
  }).join("");
}
function resultRows() {
  var rows = [];
  if (state.sRes) rows.push({ i: -1, label: state.comp.label, rep: state.rep, res: state.res, group: "" });
  state.dataRes.forEach(function (d, i) { if (d.res) rows.push({ i: i, label: d.label, rep: d.rep, res: d.res, group: dataTag(d), color: dataColor(d), shape: dataShape(d) }); });
  return rows;
}
/* results table order: a click on a heading sorts up, the next down, the next back to the order of the file */
var tableSort = null;         // { c: column, d: 1 or -1 }
function sortValue(r, c) {
  return c === "label" ? r.label : c === "group" ? (r.i < 0 ? "" : colorValue(state.dataRes[r.i])) : c === "yt" ? r.rep.ytGroup
    : c === "x" ? r.res.xy[0] : c === "y" ? r.res.xy[1] : r.res.components[c];
}
function sortRows(rows) {
  var s = tableSort;
  if (!s || sortValue(rows[0], s.c) === undefined) return rows;      // e.g. a component of another projection
  return rows.map(function (r) { var v = sortValue(r, s.c); return { r: r, v: typeof v === "string" && s.c !== "label" && NUMBER_RE.test(v.trim()) ? Number(v) : v }; }).sort(function (a, b) {
    var ea = a.v === "" || a.v === undefined, eb = b.v === "" || b.v === undefined;
    if (ea || eb) return ea - eb;                                    // blanks last, either way
    return s.d * (typeof a.v === "number" && typeof b.v === "number" ? a.v - b.v
      : String(a.v).localeCompare(String(b.v), undefined, { numeric: true }));
  }).map(function (o) { return o.r; });
}
function sortHead(c, html, cls) {
  var on = tableSort && tableSort.c === c;
  return '<th' + (cls ? ' class="' + cls + '"' : "") + ' aria-sort="' + (on ? (tableSort.d > 0 ? "ascending" : "descending") : "none")
    + '"><button type="button" class="sortb" data-sort="' + esc(c) + '" title="Sort by this column">' + html + '</button></th>';
}
var TABLE_ROWS = 1000, tableAll = false;       // ten thousand rows take seconds to lay out
$("tabout").addEventListener("click", function (e) {
  if (e.target.id === "tableAll") { tableAll = true; renderTable(); $("tabout").querySelector("[data-sort]").focus(); return; }
  var b = e.target.closest("[data-sort]"); if (!b) return;
  var c = b.dataset.sort, s = tableSort;
  tableSort = !s || s.c !== c ? { c: c, d: 1 } : s.d > 0 ? { c: c, d: -1 } : null;
  renderTable();
  [].forEach.call(this.querySelectorAll("[data-sort]"), function (x) { if (x.dataset.sort === c) x.focus(); });
});
$("find").addEventListener("input", function () { renderTable(); });
var tableStale = false;       // a long table is made when its tab is opened, not at every change
function renderTable() {
  tableStale = state.dataRes.length > 500 && $("ttab").classList.contains("hidden");
  if (tableStale) { $("tabout").innerHTML = ""; return; }
  var el = $("tabout"), rows = resultRows(), skipped = state.dataRes.filter(function (d) { return d.err && !d.near && !d.off; });
  var note = skipped.length ? '<div class="callout">' + skipped.length
    + ' dataset composition(s) cannot be shown in this projection: ' + esc(skipped[0].err) + '</div>' : "";
  if (hiddenRows()) note = '<div class="callout">' + hiddenRows() + ' row(s) hidden in the legend or the inspector: not in the diagrams, this table and its CSV files. ' + SHOW_ALL + 'Show all</button></div>' + note;
  if (!rows.length) { $("find").classList.add("hidden"); $("findN").textContent = ""; el.innerHTML = (note ? "" : '<div class="muted">Nothing calculated yet.</div>') + note; return; }
  var all = rows.length, q = all > 1 ? $("find").value.trim().toLowerCase() : "";
  $("find").classList.toggle("hidden", all < 2);
  if (q) rows = rows.filter(function (r) { return (r.label + "\n" + (r.group || "")).toLowerCase().indexOf(q) >= 0; });
  $("findN").textContent = q ? rows.length + " of " + all : "";
  if (!rows.length) { el.innerHTML = '<div class="muted">No sample or group with this text.</div>' + note; return; }
  var keys = Object.keys(rows[0].res.components), byYT = state.colorBy === "__yt", groups = !byYT && rows.some(function (r) { return r.group; });
  var mark = function (r) { return r.i >= 0 ? '<span class="sw" data-shape="' + r.shape + '" style="background:' + esc(r.color) + '"></span>' : ""; };
  var h = '<table><tr>' + sortHead("label", "Sample") + (groups ? sortHead("group", esc(colorLabel())) : "") + keys.map(function (k) { return sortHead(k, chemHTML(k), "n"); }).join("")
    + sortHead("x", "x", "n xy") + sortHead("y", "y", "n xy") + sortHead("yt", "Yoder &amp; Tilley group") + '</tr>';
  var more = !tableAll && rows.length > TABLE_ROWS, short = shortNames(rows.filter(function (r) { return r.i >= 0; }).map(function (r) { return r.group; }));
  sortRows(rows).slice(0, more ? TABLE_ROWS : rows.length).forEach(function (r) {
    h += '<tr data-i="' + r.i + '" tabindex="0"><td>' + esc(r.label) + '</td>'
      + (groups ? '<td>' + mark(r) + esc(short(r.group || "")) + '</td>' : "")
      + keys.map(function (k) { return '<td class="n">' + fmt(r.res.components[k], 2) + '</td>'; }).join("")
      + '<td class="n xy">' + fmt(r.res.xy[0], 4) + '</td><td class="n xy">' + fmt(r.res.xy[1], 4) + '</td><td>' + (byYT ? mark(r) : "") + esc(ytName(r.rep)) + '</td></tr>';
  });
  el.innerHTML = (more ? '<div class="callout">First ' + TABLE_ROWS + ' of ' + rows.length + ' rows, in the order chosen. The CSV has them all. <button type="button" class="btn ghost sm" id="tableAll">Show all</button></div>' : "") + h + '</table>' + note;
  markTable();
}

// --------------------------------------------------------- dataset colours
/* state.colorBy: "" one colour | "__color" the CSV colour column |
   "__mg" Mg# | "__yt" Yoder & Tilley group | any CSV column (text -> categories, numbers -> 6 bands) */
var COLORS = window.OharaColors, scaleCache = null;
function mgNumber(comp) {
  var mg = (comp.oxides.MgO || 0) / O.MW.MgO, fe = (comp.oxides.FeO || 0) / O.MW.FeO;
  return mg + fe > 0 ? 100 * mg / (mg + fe) : "";
}
function colorValue(d) {
  var c = state.colorBy;
  if (c === "__mg") return mgNumber(d.comp);
  if (c === "__yt") return ytName(d.rep);
  if (!c || c === "__color") return d.group || "";
  return d.meta && d.meta[c] !== undefined && d.meta[c] !== null ? d.meta[c] : "";
}
function colorLabel() {
  return state.colorBy === "__mg" ? "Mg#" : state.colorBy === "__yt" ? "Yoder & Tilley group" : !state.colorBy || state.colorBy === "__color" ? "Group" : state.colorBy;
}
function dataTag(d) {
  var v = colorValue(d);
  return typeof v === "number" ? v.toFixed(1) : String(v);
}
function colorScale() {
  if (!state.colorBy || state.colorBy === "__color" || !COLORS) return null;
  var dark = effectiveTheme() === "dark";
  if (scaleCache && scaleCache.ds === state.dataset && scaleCache.by === state.colorBy && scaleCache.dark === dark) return scaleCache.s;
  scaleCache = { ds: state.dataset, by: state.colorBy, dark: dark,
    s: COLORS.scale((state.colorBy === "__yt" ? YT : []).concat(state.dataset.map(colorValue)), dark, state.looks) };    // a group of Yoder & Tilley has its colour in every dataset
  return scaleCache.s;
}
function dataColor(d) {
  var sc = colorScale();
  if (sc) return sc.colorOf(colorValue(d));
  if (state.colorBy === "__color" && d.color) return d.color;
  if (state.colorBy !== "__color" && state.looks.Dataset && state.looks.Dataset.c) return state.looks.Dataset.c;
  var dark = effectiveTheme();             // read once per theme: a computed style for each of 10 000 points is slow
  if (!plainColor || plainColor.dark !== dark) plainColor = { dark: dark, c: cssVar("--data") };
  return plainColor.c;
}
var plainColor = null;
/* the dataset in drawing order, as indices: grey points first, then the groups from the largest to the smallest,
   so that a few samples are not hidden by the thousands of a database */
function dataOrder() {
  var sc = colorScale(), all = state.dataRes.map(function (_, i) { return i; }), on = function (i) { return !state.dataRes[i].off; };
  if (!sc || !sc.sizeOf) return all.filter(on);
  var size = all.map(function (i) { return sc.sizeOf(colorValue(state.dataRes[i])); });
  var at = all.map(function (i) { return sc.entries.indexOf(sc.entryOf(colorValue(state.dataRes[i]))); });
  return all.filter(on).sort(function (a, b) { return size[a] === size[b] ? at[a] - at[b] || a - b : size[b] - size[a]; });
}
/* the legend entry a dataset point belongs to, and its name in a figure where the points of an entry are drawn together */
function legendKey(d) {
  var sc = colorScale();
  return sc ? sc.entryOf(colorValue(d)).label : state.colorBy === "__color" ? dataColor(d) : "Dataset";
}
function entryKey(d) { return state.colorBy === "__color" ? d.group || "Dataset" : legendKey(d); }      // with the key of its text
function entryText(k) {
  var sc = colorScale();
  return own(state.names, k) ? state.names[k] : sc ? shortNames(sc.entries.map(function (e) { return e.label; }))(k) : k;
}
function dataGroup(d) {
  var sc = colorScale(), k = sc && sc.sizeOf && legendKey(d);
  return k ? entryText(k) : null;
}
function dotR() { return Number($("dotSize").value); }
function symbolsOn() { return $("symbols").checked; }
function dataShape(d) {
  var sc = symbolsOn() && colorScale();
  return sc ? sc.shapeOf(colorValue(d)) : symbolsOn() && !state.colorBy && state.looks.Dataset && state.looks.Dataset.s || 0;
}
/* data-shape: drawn as this shape on the page (apple.css) and in exported legends. state.names holds the texts
   changed under "Figure...", by the text they replace ("title:" and the column for the heading); state.looks the
   colours and symbols chosen there, {text of the file: {c: "#rrggbb", s: shape}}. */
state.names = {}; state.looks = {};
/* names of source files as short as they stay clear: no file extension, and of the sheets of one workbook the sheet alone */
function bookOf(labels) {
  var book = /^.*, sheet /.exec(labels[0] || "");
  return book && labels.every(function (l) { return !l || l.indexOf(book[0]) === 0; }) ? book : null;
}
function shortNames(labels) {
  if (state.colorBy !== SOURCE) return String;
  var book = bookOf(labels);
  return function (l) { return (book ? l.slice(book[0].length) : l).replace(/\.(csv|tsv|txt|xlsx|xlsm)\b/i, ""); };
}
var legendTexts = [];                      // [key, text, colour, shape] of the last legend, for the fields under "Figure..."
function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }       // a group may be called "constructor"
var SHOW_ALL = '<button type="button" class="btn ghost sm" data-showall>';
function hiddenRows() { return state.dataRes.filter(function (d) { return d.off; }).length; }
/* an entry of the dataset is a switch: it hides its points and brings them back (data-key: see legendKey) */
function legendHTML(flat) {                  // flat: the diagram, where points near the projection point may be left out
  var tally = Object.create(null), count = $("expCount").checked, h = "";       // by entry: rows, those not hidden, those in this diagram
  state.dataRes.forEach(function (d) {
    if (flat && state.hideNear && d.near) return;
    var k = legendKey(d), t = tally[k] = tally[k] || { all: 0, on: 0, n: 0 };
    t.all++; if (!d.off) t.on++; if (!d.err) t.n++;
  });
  function named(key, text, color, shape) { var t = own(state.names, key) ? state.names[key] : text; legendTexts.push([key, t, color, shape]); return t; }
  function item(key, color, shape, cls, text, of) {
    var t = named(key, text || key, of && state.colorBy !== "__color" ? color : "", shape), n = of && tally[of];
    h += (n ? '<button type="button" class="lgb ' + (cls || "") + (n.on ? "" : " off") + '" data-key="' + esc(of) + '" aria-pressed="' + !!n.on + '" title="'
        + (n.on ? "Click to hide these points, double-click to show only these" : "Hidden; click to show these points") + '">' : '<span' + (cls ? ' class="' + cls + '"' : "") + '>')
      + '<span class="sw" data-shape="' + shape + '" style="background:' + esc(color) + '"></span>'
      + esc(t) + (count && n && n.n ? " (n = " + n.n + ")" : "") + (n ? '</button>' : '</span>');
  }
  legendTexts = [];
  if (state.sRep) item("Sample", "var(--sample)", 0);
  if (state.dataRes.length) {
    var sc = colorScale();
    if (sc) {
      var title = named("title:" + state.colorBy, colorLabel() + (sc.type === "num" ? " (equal bands)" : ""));
      if (title) h += '<span class="lgtitle">' + esc(title) + ':</span>';
      var short = shortNames(sc.entries.map(function (e) { return e.label; }));
      sc.entries.forEach(function (e) {
        if (tally[e.label] || sc.type === "num" && !(flat && state.hideNear)) item(e.label, e.color, symbolsOn() && e.shape || 0, "lgin", short(e.label), e.label); });
    } else if (state.colorBy === "__color") {
      var seen = {};
      state.dataRes.forEach(function (d) { var c = dataColor(d); if (!seen[c]) { seen[c] = 1; item(d.group || "Dataset", c, 0, "", "", c); } });
    } else item("Dataset", (state.looks.Dataset || {}).c || "var(--data)", dataShape(state.dataRes[0]), "", "", "Dataset");
  }
  item("Reference phases", "var(--ref)", 0);
  if (hiddenRows()) h += '<button type="button" class="lgb" data-showall title="Show the hidden points again">Show all (' + hiddenRows() + ' hidden)</button>';
  return h;
}
/* Hidden rows are marked in the records of the file, so they stay out when the colours or a setting change. */
function showRows(shown) {
  state.dataset.forEach(function (d) { d.rec.off = !shown(d) || undefined; });
  keepOff();
  if (state.pin >= 0 && state.pin !== null && state.dataset[state.pin].rec.off) state.pin = null;
  runProjection(); renderInspector();
}
function keepOff() { keepView("off", state.raw.records.map(function (r, i) { return r.off ? i : -1; }).filter(function (i) { return i >= 0; })); }
function everyRow() { return true; }
var alone = false;                           // the entry clicked was the only one on view (before the first click of two)
["legend2d", "legend3d"].forEach(function (id) { $(id).addEventListener("click", function (e) {
  if (e.target.closest("[data-showall]")) { showRows(everyRow); var first = $(id).querySelector("[data-key]"); if (first) first.focus(); return; }
  var b = e.target.closest("[data-key]"); if (!b || e.detail > 2) return;
  var k = b.dataset.key, mine = function (d) { return legendKey(d) === k; }, hide = b.getAttribute("aria-pressed") === "true";
  if (e.detail < 2) alone = hide && state.dataset.every(function (d) { return d.rec.off || mine(d); });
  showRows(e.detail === 2 || e.shiftKey ? (alone ? everyRow : mine) : function (d) { return mine(d) ? !hide : !d.rec.off; });
  [].forEach.call($(id).querySelectorAll("[data-key]"), function (x) { if (x.dataset.key === k) x.focus(); });
}); });
$("tabout").addEventListener("click", function (e) { if (e.target.closest("[data-showall]")) showRows(everyRow); });
var SYMBOLS = ["\u25cf", "\u25a0", "\u25b2", "\u25c6", "\u25bc"];      // the shapes of path() in colors.js
function fillLegendTexts() {
  $("expNames").innerHTML = legendTexts.map(function (x) {
    var k = ' data-key="' + esc(x[0]) + '"', of = esc(x[0]);
    return '<div class="lgrow">' + (x[2] ? '<input type="color"' + k + ' data-look="c" value="' + esc(/^#/.test(x[2]) ? x[2] : cssVar("--data")) + '" aria-label="Colour of ' + of + '">'
      + (symbolsOn() ? '<select' + k + ' data-look="s" aria-label="Symbol of ' + of + '">' + SYMBOLS.map(function (s, i) {
        return '<option value="' + i + '"' + (i === x[3] ? " selected" : "") + '>' + s + '</option>'; }).join("") + '</select>' : "") : "")
      + '<input type="text"' + k + ' value="' + esc(x[1]) + '" aria-label="' + (/^title:/.test(x[0]) ? "Heading of the groups" : "Legend text for " + of) + '"></div>'; }).join("")
    + (Object.keys(state.looks).length || Object.keys(state.names).length ? '<button type="button" class="btn ghost sm" id="looksReset">Back to the original legend</button>' : "");
}
$("expNamesBox").addEventListener("toggle", function () { if (this.open) fillLegendTexts(); });
$("expNames").addEventListener("click", function (e) {
  if (e.target.id !== "looksReset") return;
  state.names = {}; state.looks = {}; scaleCache = null; keepView("names", {}); keepView("looks", {}); renderAll(); fillLegendTexts();
});
$("expNames").addEventListener("change", function (e) {
  var k = e.target.dataset.key, v = e.target.value.trim(), look = e.target.dataset.look;
  if (look) {
    if (!own(state.looks, k)) state.looks[k] = {};
    state.looks[k][look] = look === "c" ? v : Number(v);
    scaleCache = null; keepView("looks", state.looks); renderAll(); return;
  }
  if (v || /^title:/.test(k)) state.names[k] = v; else delete state.names[k];       // an empty field: the text of the file again
  keepView("names", state.names); renderAll();
  if (!v) fillLegendTexts();
});
$("expCount").addEventListener("change", function () { renderAll(); });
document.querySelector("details.expopts").addEventListener("toggle", function () {      // its panel hangs from the right end of the button: kept inside the pane
  var p = this.querySelector(".expopts-panel"); p.style.right = "";
  var over = p.getBoundingClientRect().left - this.closest(".pane").getBoundingClientRect().left - 8;
  if (this.open && over < 0) p.style.right = over + "px";
});
document.addEventListener("click", function (e) {      // a click elsewhere closes the figure options, except on the buttons that use them (isTrusted: not the link of a download)
  var box = document.querySelector("details.expopts[open]");
  if (box && e.isTrusted && !e.target.closest("details.expopts, #dlsvg, #dlpng, #dl3d")) box.open = false;
}, true);                                    // before the legend makes its buttons again
function fillColorBy(columns, hasColor, groupKey) {
  var sel = $("colorBy"), opts = [["", "One colour"]];
  if (hasColor) opts.push(["__color", "Colour column of the file"]);
  opts.push(["__mg", "Mg# (molar, Fe\u00b2\u207a)"], ["__yt", "Yoder & Tilley group (from the norm)"]);
  columns.forEach(function (c) { opts.push([c, c]); });
  sel.innerHTML = opts.map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join("");
  state.colorBy = hasColor && groupKey !== SOURCE ? "__color" : groupKey || "";
  sel.value = state.colorBy;
  $("colorByRow").classList.toggle("hidden", !state.dataset.length);
  ["addRow", "addCollection"].forEach(function (id) { $(id).classList.toggle("hidden", !state.dataset.length); });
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
  c.id = "hlring"; c.setAttribute("cx", pt.getAttribute("cx") || pt.dataset.x); c.setAttribute("cy", pt.getAttribute("cy") || pt.dataset.y);
  c.setAttribute("r", i === -1 ? 11 : dotR() + 4.5); c.setAttribute("fill", "none"); c.setAttribute("stroke", cssVar("--ink"));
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
  var tag = row.sample ? "sample" : state.colorBy === "__yt" ? "" : dataTag(row), mg = mgNumber(row.comp);
  var h = '<div class="insp-head"><b>' + esc(row.label) + '</b>' + (tag ? ' <span class="muted">[' + esc(tag) + ']</span>' : "")
    + '<button class="btn ghost sm" id="inspClose" aria-label="Clear the selection">&times;</button></div>';
  h += '<div>' + esc(row.rep.ytGroup) + (mg !== "" ? ' &middot; Mg# ' + fmt(mg, 1) : "") + '</div>';
  if (row.res) {
    h += '<div>Plot x = ' + fmt(row.res.xy[0], 4) + ', y = ' + fmt(row.res.xy[1], 4) + ' &middot; '
      + Object.keys(row.res.components).map(function (k) { return chemHTML(k) + " " + fmt(row.res.components[k], 1) + " %"; }).join(", ") + '</div>';
    (row.res.projectionLine || []).forEach(function (l) { h += '<div class="muted">' + esc(l) + '</div>'; });
  } else h += '<div class="warn">Not in this projection' + (row.err ? ": " + esc(row.err) : "") + '</div>';
  h += '<div class="muted insp-ox">' + oxs + ' <span class="muted">(wt %, as used)</span></div>'
    + (row.sample ? "" : '<button type="button" class="btn ghost sm" id="inspOpen" style="margin-top:6px" title="Full norm, classification, fractionation paths and uncertainty of this analysis">Open as single sample</button>'
      + ' <button type="button" class="btn ghost sm" id="inspHide" style="margin-top:6px" title="Leave this point out of the diagrams, the table and the CSV files">Hide this point</button>');
  el.innerHTML = h; el.classList.remove("hidden");
}
/* a row of the dataset into the form, with the settings of the form; total iron stays total iron, so that the
   Fe3+ ratio of the form still applies, unless the row has its own */
function openAsSample(d) {
  var was = { ox: readOxides(), label: $("label").value, ex: editingExample, redox: redoxSource, show: state.showSample }, ox = {}, given = {};
  Object.keys(d.comp.oxides).forEach(function (k) { if (d.comp.oxides[k]) ox[k] = +d.comp.oxides[k].toFixed(4); });
  Object.keys(d.rec.oxides).forEach(function (h) { if (parseFloat(d.rec.oxides[h]) > 0) given[O.DEFS.aliases[O.normKey(h)]] = 1; });
  if ((given["FeO*"] || given["Fe2O3*"]) && !given.FeO && !given.Fe2O3 && (d.rec.opts || {}).feRatio === undefined) {
    ox["FeO*"] = +((d.comp.oxides.FeO || 0) + (d.comp.oxides.Fe2O3 || 0) * 2 * O.MW.FeO / O.MW.Fe2O3).toFixed(4); delete ox.FeO; delete ox.Fe2O3;
  }
  function show(v) { state.showSample = v; keepView("sample", v); }
  writeOxides(ox); $("label").value = d.label; show(true); calculate();
  var own = d.rec.opts || {}, o = readOptions(), other = [own.plagMode && own.plagMode !== o.plagMode ? "feldspar" : "",
    own.vertexWeights && own.vertexWeights !== o.vertexWeights ? "vertex" : ""].filter(Boolean).join(" and ");
  toast(d.label + " is now the single sample" + (other ? ", with the " + other + " setting of the form, not its own" : ""), 6000, "Undo", function () {
    writeOxides(was.ox); $("label").value = was.label; editingExample = was.ex; redoxSource = was.redox; show(was.show);
    if (Object.keys(was.ox).length) calculate(); else $("clear").click();
  });
}
function applyHL(pinChanged) {
  ring2D(); markTable(); draw3D();
  if (pinChanged) renderInspector();
}
$("inspector").addEventListener("click", function (e) {
  if (e.target.closest("#inspClose")) togglePin(state.pin);
  else if (e.target.closest("#inspOpen")) openAsSample(state.dataset[state.pin]);
  else if (e.target.closest("#inspHide")) {
    var rec = state.dataset[state.pin].rec, name = state.dataset[state.pin].label;
    showRows(function (d) { return d.rec !== rec && !d.rec.off; });
    toast(name + " is hidden", 6000, "Undo", function () { showRows(function (d) { return d.rec === rec || !d.rec.off; }); });
  }
});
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

// ---------------------------------------------- 2-D diagram (render2d.js)
/* "M2S - olivine / forsterite (Mg₂SiO₄)": plain text (menus, tooltips) cannot carry
   <sub>, so formula digits inside the brackets become Unicode subscripts. Only digits
   after an element or a bracket: coefficients such as 3CaO or .1.5SiO2 stay as they are. */
function phaseName(space, k) {
  var n = O.endmemberName(space, k);
  return (n.indexOf(k + " ") === 0 ? "" : k + " - ") + n.replace(/\(([^)]*)\)/g, function (m, f) {
    return "(" + f.replace(/([A-Za-z)])(\d+)/g, function (x, a, d) {
      return a + d.replace(/\d/g, function (c) { return "₀₁₂₃₄₅₆₇₈₉"[c]; });
    }) + ")";
  });
}
var R2D = window.OharaRender2D({
  O: O, LABELS: LABELS, state: state, $: $, esc: esc, cssVar: cssVar, download: download,
  FX_COLORS: FX_COLORS, MIX_COLOR: MIX_COLOR, fxMax: fxMax, fxStep: fxStep, mixTip: mixTip,
  LIQ_COLORS: LIQ_COLORS, CURVE_STYLE: CURVE_STYLE, curvePressures: curvePressures, curveFigs: curveFigs,
  mixLegend: mixLegend, liqLegend: liqLegend, resultRows: resultRows, dataTag: dataTag,
  dataColor: dataColor, dataShape: dataShape, dataOrder: dataOrder, dataGroup: dataGroup, dotR: dotR, legendHTML: legendHTML, ring2D: ring2D, diagramName: diagramName, phaseName: phaseName, subs: subs
});
var draw2D = R2D.draw2D, shortLabel = R2D.shortLabel;

// --------------------------------------------- 3-D view (render3d.js)
var R3D = window.OharaRender3D({
  O: O, LABELS: LABELS, state: state, $: $, cssVar: cssVar, FX_COLORS: FX_COLORS, MIX_COLOR: MIX_COLOR,
  mixTip: mixTip, LIQ_COLORS: LIQ_COLORS, mixLegend: mixLegend, liqLegend: liqLegend, dataTag: dataTag,
  dataColor: dataColor, dataShape: dataShape, dataOrder: dataOrder, dotR: dotR, legendHTML: legendHTML, hlIndex: hlIndex, setHover: setHover,
  togglePin: togglePin, download: download, exportOptions: R2D.exportOptions, phaseName: phaseName, subs: subs
});
var draw3D = R3D.draw3D, resize = R3D.resize;

// -------------------------------------------------------------- datasets
/* records: [{label, oxides, line?, error?, opts?: {feRatio, plagMode,
 * vertexWeights}, group?, color?}]; a record's own settings override the
 * form's (CSV columns fe_ratio / plag_mode / vertex_weights, or the settings
 * saved with a collection item) */
function dataOptions() {
  var o = readOptions();
  if (!(o.feRatio >= 0 && o.feRatio <= 1)) o.feRatio = 0.15;
  return o;
}
function optionsKey(o) { return [o.feRatio, o.plagMode, o.vertexWeights].join(); }
/* state.raw holds the rows as read; the compositions are made again when a setting of the form
   changes (see runProjection), so the sample and the dataset are always reduced the same way */
function buildDataset() {
  var bad = 0, raw = state.raw, records = raw.records, opts = dataOptions(), skipped = [], plotted = [], was = state.dataset.length;
  raw.key = optionsKey(opts);
  var need = {};                           // the major oxides each file has, for "Leave these out"
  if (records.whole) records.forEach(function (r) { if (r.line) Object.keys(givenIn(r)).forEach(function (k) { need[(r.from || "") + k] = 1; }); });
  var range = records.totals || TOTALS; $("totMin").value = range[0]; $("totMax").value = range[1];
  state.dataset = [];
  var book = bookOf(records.map(function (r) { return r.from; })), of = function (from) { return from ? " of " + (book ? "sheet " + from.slice(book[0].length) : from) : ""; };
  var firsts = {}, again = [];             // rows with the oxide values of an earlier one, in this file or another
  records.forEach(function (rec, i) {
    var label = rec.label || ("row " + (i + 1));
    try {
      if (rec.error) throw { name: "InputError", message: rec.error };
      var o = rec.opts || {};
      var c = new O.Composition(rec.oxides, { label: label,
        feRatio: o.feRatio !== undefined ? o.feRatio : opts.feRatio,
        plagMode: o.plagMode || opts.plagMode, vertexWeights: o.vertexWeights || opts.vertexWeights,
        lenient: raw.lenient });
      checkWtPercent(c.oxides);           // recognised oxides only: a Total or ppm column is not checked
      if (rec.line) {                      // database rows with K2O or TiO2 alone, sums of other units, the author's own limits
        var sum = +Object.keys(c.oxides).reduce(function (s, k) { return s + (k === "H2O" || k === "CO2" ? 0 : c.oxides[k]); }, 0).toFixed(6);
        if (sum < range[0]) throw { name: "InputError", message: "the oxides add up to less than " + range[0] + " wt%" + (range[0] <= TOTALS[0] ? ": not a full analysis" : "") };
        if (sum > range[1]) throw { name: "InputError", message: "the oxides add up to more than " + range[1] + " wt%" + (range[1] >= TOTALS[1] ? ": not an analysis in wt%" : "") };
      }
      if (rec.line && records.whole) {
        var given = givenIn(rec);
        if (MAJOR.some(function (k) { return !given[k] && need[(rec.from || "") + k]; })) throw { name: "InputError", message: "no value for a major oxide" };
      }
      if (rec.line) {
        var values = Object.keys(c.oxides).filter(function (k) { return c.oxides[k]; });
        var key = values.sort().map(function (k) { return k + c.oxides[k]; }).join() + JSON.stringify(o);
        if (values.length > 4 && firsts[key]) {
          if (records.once) throw { name: "InputError", message: "the same oxide values as an earlier row" };
          again.push([rec, firsts[key]]);
        } else firsts[key] = rec;
        plotted.push(rec);
      }
      state.dataset.push({ label: label, comp: c, rep: O.report(c), group: rec.group || "", color: rec.color || "",
                           meta: rec.meta || rec.oxides || {}, rec: rec });
    } catch (e) {
      if (e.name !== "InputError") throw e;
      var same = skipped.filter(function (s) { return s.why === e.message && s.from === rec.from; })[0];
      if (!same) skipped.push(same = { why: e.message, at: [], from: rec.from, turned: rec.from ? rec.turned : records.turned });
      same.at.push(rec.line ? String(rec.line) : label); same.line = !!rec.line; bad++;
    }
  });
  if (state.dataset.length !== was) { state.pin = null; state.hover = null; }     // the row numbers have moved
  var missing = plotted.map(function (r) { return r.from; }).filter(function (f, i, all) { return all.indexOf(f) === i; }).map(function (f) {
    var part = plotted.filter(function (r) { return r.from === f; }); return missingNote(part, f ? part[0].turned : !!records.turned, of(f)); }).join("");
  // a major oxide that no row of a file has: every point of it lies on one side of the diagrams
  var absent = []; plotted.forEach(function (r) { var f = r.from || "", a = absent.filter(function (x) { return x.from === f; })[0];
    if (!a) absent.push(a = { from: f, lack: MAJOR.slice() });
    var g = givenIn(r); a.lack = a.lack.filter(function (k) { return !g[k]; }); });
  absent = absent.filter(function (a) { return a.lack.length; }).map(function (a) {
    return '<div class="warn">' + esc("no value for " + a.lack.join(" or ") + " in any row" + of(a.from) + ", read as 0; check where these points plot") + "</div>"; }).join("");
  var files = records.groupKey === SOURCE, note = records.note ? esc(records.note) : "";        // several files: the reasons are folded
  var place = function (r) { return (r.from ? r.turned : records.turned) ? "column " + r.line : "line " + r.line; };
  var repeats = again.length ? "<div>" + esc(again.length + (again.length > 1 ? " analyses have" : " analysis has") + " the oxide values of an earlier one and " + (again.length > 1 ? "are" : "is") + " plotted twice: "
    + firstOf(again.map(function (p) { return place(p[0]) + of(p[0].from) + " as " + place(p[1]) + (p[1].from !== p[0].from ? of(p[1].from) : ""); }))) + "</div>" : "";
  var iron = state.dataset.filter(function (d) { return d.comp.assumptions.some(function (a) { return /difference between the total iron/.test(a); }); }).length;
  iron = iron ? "<div>" + esc(iron + (iron > 1 ? " analyses have" : " analysis has") + " total iron beside FeO or Fe2O3 alone; the other one is the difference") + "</div>" : "";
  var button = function (id, on, back, out) { return '<button type="button" class="btn ghost sm" id="' + id + '" style="margin:4px 6px 0 0">' + (on ? back : out) + "</button>"; };
  $("csvReport").innerHTML = esc(raw.name) + ": " + state.dataset.length + " plotted" + (note && !files ? " (" + note + ")" : "")
    + (skipped.length ? ', <span class="warn">' + bad + " skipped</span>" : "")
    + (files && (note || skipped.length) ? "<details><summary>What was left out</summary>" + note : "")
    + (skipped.length ? "<ul>"
      + skipped.slice(0, 8).map(function (s) {
        return "<li>" + esc((s.line ? (s.turned ? "column" : "line") + (s.at.length > 1 ? "s " : " ") : "") + firstOf(s.at) + of(s.from) + ": " + s.why) + "</li>"; }).join("")
      + (skipped.length > 8 ? "<li>and " + (skipped.length - 8) + " more reasons</li>" : "") + "</ul>" : "")
    + (files && (note || skipped.length) ? "</details>" : "")
    + iron + absent + missing + (missing || records.whole ? button("wholeOnly", records.whole, "Plot the rows without a major oxide too", "Leave these out") : "")
    + repeats + (repeats || records.once ? button("onceOnly", records.once, "Plot the repeated analyses too", "Plot each once") : "")
    + (lastImport && lastImport.of === records ? button("columnsAgain", false, "", "Check the columns") : "")
    + (raw.lost ? TOO_LARGE : "")
    + (records.length ? "" : ' <span class="warn">(no rows below the header line)</span>');
}
var TOTALS = O.DEFS.validation.batch_total;
var TOO_LARGE = "<div>Too large to keep: open the file again after reloading the page.</div>";
function firstOf(list) { return list.slice(0, 3).join(", ") + (list.length > 3 ? " and " + (list.length - 3) + " more" : ""); }
/* rows without a value for a major oxide that the file does have: read as 0, which moves their points */
var MAJOR = ["SiO2", "Al2O3", "MgO", "CaO"], oxideOf = {};
function givenIn(r) {
  var o = {}; Object.keys(r.oxides).forEach(function (h) { o[oxideOf[h] = oxideOf[h] || O.DEFS.aliases[O.normKey(h)] || h] = 1; }); return o; }
function missingNote(recs, turned, from) {
  var has = recs.map(givenIn);
  var major = MAJOR.filter(function (k) { return has.some(function (o) { return o[k]; }); }), lack = {}, at = [];
  has.forEach(function (o, i) {
    var m = major.filter(function (k) { return !o[k]; }); m.forEach(function (k) { lack[k] = 1; });
    if (m.length) at.push(recs[i].line); });
  return at.length ? '<div class="warn">' + esc((turned ? "column" : "line") + (at.length > 1 ? "s " : " ") + firstOf(at) + from + ": no value for "
    + major.filter(function (k) { return lack[k]; }).join(" or ") + ", read as 0; check where " + (at.length > 1 ? "these points plot" : "this point plots")) + '</div>' : "";
}
/* The rows of a dataset and of one more file, told apart by the column "source file". Columns of the same oxide or
   the same name (LOCATION, Location) become one. */
var SOURCE = "source file";
function joined(old, records, name) {
  var names = {}, base = name, n = 2, have = {}, first = old.records.groupKey === SOURCE;
  old.records.forEach(function (r) { names[r.from || old.name] = 1; });
  while (names[name]) name = base + " (" + n++ + ")";
  names[name] = 1;
  var key = function (h) { var a = O.DEFS.aliases[O.normKey(h)]; return typeof a === "string" && a !== "H2O" && a !== "CO2" ? a : h.toLowerCase(); };
  old.columns.forEach(function (c) { have[key(c)] = c; });
  function part(list, from) {
    return list.map(function (r) {
      var o = {}, meta = {}, was = r.meta || r.oxides;
      Object.keys(r).forEach(function (k) { o[k] = r[k]; });
      Object.keys(was).forEach(function (h) { meta[have[key(h)] || h] = was[h]; });
      o.from = r.from || from; o.turned = r.from ? r.turned : !!list.turned; meta[SOURCE] = meta[SOURCE] || o.from; o.meta = meta;
      return o;
    });
  }
  var note = function (list, from) { return list.note ? (list.groupKey === SOURCE ? "" : from + ": ") + list.note : ""; };
  var both = (first ? old.records : part(old.records, old.name)).concat(part(records, name)), all = Object.keys(names);
  both.columns = old.columns.concat(columnsOf(records).filter(function (c) { return !have[key(c)]; })).filter(function (c) { return c !== SOURCE; }).concat(SOURCE);
  both.hasColor = old.records.hasColor || records.hasColor; both.groupKey = SOURCE; both.whole = !!(old.records.whole || records.whole); both.once = !!(old.records.once || records.once); both.totals = old.records.totals || records.totals;
  both.sameNames = old === state.raw || !!old.records.sameNames;       // added to what is on the screen
  both.note = [note(old.records, old.name), note(records, name)].filter(Boolean).join("; ");
  return { records: both, columns: both.columns, name: all.length > 3 ? all[0] + " and " + (all.length - 1) + " more" : all.join(" + ") };
}
/* plot the rows, on their own or with the dataset that is loaded */
function openRecords(records, name, add) {
  var old = add && state.dataset.length ? state.raw : null, d = old ? joined(old, records, name) : { records: records, name: name };
  loadRecords(d.records, d.name, $("csvLenient").checked || !!old && old.lenient);
}
function columnsOf(records) {
  return records.columns || records.reduce(function (acc, r) {
    Object.keys(r.oxides || {}).forEach(function (k) { if (acc.indexOf(k) < 0) acc.push(k); }); return acc; }, []);
}
function loadRecords(records, name, lenient, kept) {
  if (lenient === undefined) lenient = $("csvLenient").checked;
  var cols = columnsOf(records);
  state.raw = { records: records, name: name, lenient: lenient, columns: cols };
  state.pin = null; state.hover = null; $("find").value = "";
  if (!kept) keepDataset(datasetParts());
  if (!kept && records.whole) keepView("whole", true);
  if (!kept && records.once) keepView("once", true);
  if (!kept && state.hideNear) keepView("hideNear", true);
  if (!kept && records.totals) keepView("totals", records.totals);
  if (!kept) {
    if (records.sameNames) { keepView("names", state.names); keepView("looks", state.looks); } else { state.names = {}; state.looks = {}; }
    if (state.showSample !== undefined) keepView("sample", state.showSample);
    keepSwitches(); keepOff();
  }
  buildDataset();
  fillColorBy(cols, !!records.hasColor, records.groupKey || "");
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
  header.forEach(function (n, i) {         // a chosen oxide may already be there under another spelling, "SiO2 (wt%)"
    var ox = O.DEFS.aliases[O.normKey(n)], k = (ox && ox !== "H2O" && ox !== "CO2" ? ox : n).toLowerCase(), chosen = map[parsed.header[i]];
    if (seen[k] && (chosen || seen[k].chosen)) throw new Error("two columns are read as " + (ox || n) + "; choose one of them");
    seen[k] = { chosen: chosen };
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
function recordsFromCSV(table, map) {
  var mapped = mapColumns(table, map), parsed = mapped.parsed, lenient = $("csvLenient").checked;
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
  var beside = "", besides = 0;           // values given with their uncertainty
  var out = parsed.records.map(function (r) {
    var ox = {}, opts = {}, err = null;
    // a decimal comma (semicolon or tab files from European spreadsheets) is read as a point
    function dec(v) { v = String(v).trim(); return /^\d*,\d+$/.test(v) ? v.replace(",", ".") : v; }
    use.forEach(function (h) { if (r[h] !== undefined && String(r[h]).trim() !== "") {
      var bare = h.replace(/\s*(?:[\[(]\s*(?:wt\.?\s*%?|mass\s*%|%)\s*[\])]|[_,]?\s*(?:wt\.?\s*%|mass\s*%))$/i, "");       // "SiO2 (wt%)" is kept as SiO2
      var v = CSV.value(r[h]);
      if (v !== dec(r[h]) && /[(\u00b1]|\+\/-/.test(r[h]) && isOxideHeader(h)) { beside = beside || String(r[h]).trim(); besides++; }
      ox[ox.hasOwnProperty(bare) ? h : bare] = v; } });
    var meta = {}; parsed.header.forEach(function (h) { var v = dec(r[h]); if (v !== "") meta[h] = v; });
    if (feKey && String(r[feKey]).trim() !== "") {
      var fv = dec(r[feKey]);
      if (NUMBER_RE.test(fv)) opts.feRatio = Number(fv); else err = "fe_ratio '" + fv + "' is not a number";
    }
    if (plagKey && String(r[plagKey]).trim() !== "") opts.plagMode = String(r[plagKey]).trim();
    if (vwKey && String(r[vwKey]).trim() !== "") opts.vertexWeights = String(r[vwKey]).trim();
    var color = colorKey ? String(r[colorKey]).trim() : "";
    var rec = { label: labelKey ? String(r[labelKey]).replace(/^'(?=[=+\-@])/, "") : null, oxides: ox, line: r.__line, opts: opts, meta: meta,
                group: groupKey ? String(r[groupKey]).trim() : "", color: COLOR_RE.test(color) ? color : "" };
    if (r.__extra) rec.error = r.__extra + " more field(s) than the header (unquoted comma?)";
    else if (err) rec.error = err;
    return rec;
  });
  // section headings and footnotes: rows without a value for any oxide
  var ox = use.filter(isOxideHeader), blank = [], full = out.filter(function (r) {
    return r.error || ox.some(function (h) { return r.meta[h] !== undefined; }) || !blank.push(r); });
  if (full.length) out = full; else blank = [];
  out.turned = !!table.turned;
  var sets = table.sets || [];
  out.note = [out.turned ? "one sample per column" : "", sets.length ? "of " + sets.length + " sets of oxides, " + sets[table.set].name + " is read" : "",
    (table.moved || []).length ? "the header comes again with other columns in line" + (table.moved.length > 1 ? "s " : " ") + firstOf(table.moved) + ", and the rows below follow it" : "",
    table.copies ? table.copies + " column(s) that come again further down with the same oxide values are read once" : "",
    table.below ? "another table, from line " + table.below + " down, is not read" : "",
    table.headed ? table.headed + " section headings are read as the column group" : "",
    besides ? "the uncertainty in " + besides + " value(s) such as " + beside + " is not used" : "",
    table.errors ? table.errors + (out.turned ? " column(s)" : " row(s)") + " of uncertainties or statistics left out" : "",
    table.blocks ? table.blocks + " group(s) without a full analysis (cations, moles) left out" : "", blank.length ? blank.length + (out.turned ? " column(s)" : " row(s)") + " without oxide values left out"
    + (function (n) { return n.length ? ": " + n.slice(0, 3).join(", ") + (n.length > 3 ? ", \u2026" : "") : ""; })(blank.map(function (r) { return String(r.label || "").trim(); }).filter(Boolean)) : ""].filter(Boolean).join("; ");
  // every column can colour the points, except the label and the colour itself
  out.columns = parsed.header.filter(function (h) { return h !== labelKey && h !== colorKey; });
  out.hasColor = !!colorKey;
  // default colouring: the group column, else the first suite-like column
  // (one that has more than one value, if there is any)
  var like = ["suite", "series", "unit", "formation", "rock type", "rock", "lithology", "type",
              "locality", "location", "region", "province", "volcano", "site", "rock name", "tectonic setting"].map(function (n) { return col([n]); }).filter(Boolean);
  // or the mineral a microprobe file notes with each point ("Comment": Ol, Opx), where the notes repeat
  var noted = ["phase", "mineral", "phase/mineral", "mineral/phase", "mineral phase", "comment", "comments"].map(function (n) { return col([n]); })
    .concat(out.turned ? parsed.header.filter(function (h) { return /^row \d+$/.test(h); }) : []).filter(function (h) {
    var n = {}, k = 0; if (h) out.forEach(function (r) { var v = r.meta[h]; if (v && !n["=" + v]) { n["=" + v] = 1; k++; } });
    return k > 1 && k <= 12 && k <= out.length / 2; });
  // a group made of section headings or sample names comes after a column the author has made
  out.groupKey = (table.headed || table.named ? "" : groupKey) || like.filter(function (h) {
    return out.some(function (r) { return r.meta[h] && r.meta[h] !== out[0].meta[h]; }); })[0] || noted[0] || groupKey || like[0] || "";
  return out;
}
/* a reload (F5, or a phone dropping the page) brings the dataset and the open tab back; sessionStorage, so
   nothing is left on the device once the tab is closed. A few thousand analyses exceed what a tab may store
   (5 MB): those are kept compressed, about a fifth of the size. */
var KEY_DATA = "tetrascope.dataset", KEY_VIEW = "tetrascope.view", KEY_TAB = "tetrascope.tab", views = {};     // views: as in KEY_VIEW
function datasetParts() {
  var raw = state.raw, r = raw.records;
  return { name: raw.name, records: r, columns: raw.columns, hasColor: !!r.hasColor, groupKey: r.groupKey || "", turned: !!r.turned, note: r.note || "", lenient: raw.lenient };
}
function keepDataset(d) {
  var raw = state.raw, text = JSON.stringify(d); views = {};
  try { sessionStorage.removeItem(KEY_DATA); sessionStorage.removeItem(KEY_VIEW); if (d) sessionStorage.setItem(KEY_DATA, text); return; } catch (e) {}
  if (!d) return;
  new Promise(function (done) { done(new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).blob()); })
    .then(function (gz) { return new Promise(function (done, fail) {
      var f = new FileReader(); f.onload = function () { done(f.result); }; f.onerror = fail; f.readAsDataURL(gz); }); })
    .then(function (url) { if (state.raw === raw) sessionStorage.setItem(KEY_DATA, url); })
    .catch(function () { raw.lost = true; if (state.raw === raw) $("csvReport").insertAdjacentHTML("beforeend", TOO_LARGE); });
}
function keptDataset() {
  var s = sessionStorage.getItem(KEY_DATA);
  if (!s || s.slice(0, 5) !== "data:") return Promise.resolve(JSON.parse(s));
  var bin = atob(s.slice(s.indexOf(",") + 1)), b = new Uint8Array(bin.length);
  for (var i = 0; i < b.length; i++) b[i] = bin.charCodeAt(i);
  return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}
function keepView(name, value) {
  views[name] = value;
  try { sessionStorage.setItem(KEY_VIEW, JSON.stringify(views)); } catch (e) {}
}
/* a dataset and its view as they were kept, in this tab or in a file (which may have been edited) */
function reopen(d, view) {
  var r = d.records, two = view.totals, off = {}, looks = {}, names = {}, old = view.names || {}, pick = view.looks || {};
  Object.keys(old).forEach(function (k) { names[k] = String(old[k]); });
  Object.keys(pick).forEach(function (k) { var c = (pick[k] || {}).c, s = (pick[k] || {}).s; looks[k] = {};
    if (/^#[0-9a-f]{6}$/i.test(c)) looks[k].c = c; if (typeof s === "number" && SYMBOLS[s]) looks[k].s = s; });
  if (Array.isArray(view.off)) view.off.forEach(function (i) { off[i] = 1; });
  r.forEach(function (x, i) { x.off = !!off[i] || undefined; if (!COLOR_RE.test(x.color)) x.color = ""; });
  r.columns = d.columns.map(String); r.hasColor = !!d.hasColor; r.groupKey = d.groupKey; r.turned = !!d.turned; r.note = d.note; r.whole = !!view.whole; r.once = !!view.once;
  r.totals = Array.isArray(two) && two[0] >= 0 && two[1] > two[0] ? [Number(two[0]), Number(two[1])] : undefined;
  view.names = names; view.looks = looks; views = view; state.names = names; state.looks = looks; state.showSample = view.sample; state.hideNear = !!view.hideNear;
  $("symbols").checked = !view.plain; $("showDataLabels").checked = !!view.labels;
  $("dotSize").value = view.size; if ($("dotSize").selectedIndex < 0) $("dotSize").value = "4.5";
  loadRecords(r, d.name, !!d.lenient, true);
  var by = $("colorBy"), first = by.value;
  if (view.colorBy !== undefined && view.colorBy !== first) {
    by.value = view.colorBy; if (by.selectedIndex < 0) by.value = first;
    state.colorBy = by.value; renderAll();
  }
}
function restoreAfterReload() {
  var nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0], tab;
  if (!nav || (nav.type !== "reload" && nav.type !== "back_forward")) return;
  var view = null;                           // read at once: a large dataset takes a moment to unpack
  try { tab = sessionStorage.getItem(KEY_TAB); view = JSON.parse(sessionStorage.getItem(KEY_VIEW)); } catch (e) {}
  new Promise(function (done) { done(keptDataset()); }).then(function (d) {
    if (!d || !Array.isArray(d.records) || state.raw) return;      // or a file was opened in the meantime
    reopen(d, view || {});
  }).catch(function (e) { if (window.console) console.warn("dataset not restored", e); });
  var b = tab && [].filter.call(document.querySelectorAll("[data-tab]"), function (x) { return x.dataset.tab === tab; })[0];
  if (b) b.click();
}
document.addEventListener("click", function (e) {
  var b = e.target.closest && e.target.closest("[data-tab]");
  if (b) try { sessionStorage.setItem(KEY_TAB, b.dataset.tab); } catch (err) {}
});
/* files (or {csv: text, name}), one after the other: a table with columns that may be a misspelt or missing oxide, or with
   several sets of oxides, is shown in the column check, once for all files with the same header line; other unknown columns
   are descriptive. Plotted together at the end. again: the last import, with the column check for each table. */
var importing = false, lastImport = null;
function openFiles(files) { if (files.length === 1 && WORK_RE.test(files[0].name) && !importing) openWork(files[0]); else importAll(files); }
function importAll(sources, again) {
  sources = [].slice.call(sources);
  if (!sources.length) return;
  if (importing) { toast("Finish the import that is still open first"); return; }
  importing = true; setMode("dataset");
  var old = again ? again.old : $("csvAdd").checked && state.dataset.length ? state.raw : null, got = old, failed = [], answers = {}, read = [], quiet = 0, before = $("csvReport").innerHTML;
  var each = function (list, run) { return list.reduce(function (before, x) {
    return before.then(function () { return run(x); }).catch(function (e) { failed.push(x.name + ": " + e.message); }); }, Promise.resolve()); };
  each(sources, function (f) {
    $("csvReport").textContent = "Reading " + f.name + (sources.length > 1 ? " (" + (sources.indexOf(f) + 1) + " of " + sources.length + ")" : "") + " \u2026";
    return Promise.resolve(f.csv !== undefined ? [f] : readFile(f)).then(function (tables) { return each(tables, function (d) {
      var table = readTable(d.csv), key = table.header.join("\n"), add = function (r) {
        got = got ? joined(got, r, d.name) : { records: r, name: d.name, columns: columnsOf(r) }; };
      var known = answers[key], g = known ? { columns: [] } : guesses(table); read.push(d);
      if (g.columns.length && !again && !doubtful(table.header, g.columns).length && !(table.sets || []).some(function (s, i) { return s.full && i !== table.set; })) {
        var r = recordsFromCSV(table, g.map), rest = g.columns.filter(function (c) { return c && g.map[c] === "__meta"; }), name = g.columns.filter(function (c) { return g.map[c] === "__label"; });
        r.note = [r.note, name.length ? "sample names from " + (name[0] || "the column without a name") : "", rest.length ? rest.length + " column(s) kept as descriptive: " + firstOf(rest) : ""].filter(Boolean).join("; ");
        quiet++; add(r); return;
      }
      try { if (again && g.columns.length) throw { unknown: true }; add(known ? recordsFromCSV(table.again(known.set), known.map) : recordsFromCSV(table)); }
      catch (e) {
        if (!e.unknown) throw e;
        return checkColumns(table, d.name).then(function (a) {
          if (a) { answers[key] = a; add(a.records); }
          else if (sources.length > 1 || tables.length > 1) failed.push(d.name + ": left out");
        });
      }
    }); });
  }).then(function () {
    importing = false;
    if (got !== old) lastImport = quiet || again ? { tables: read, old: old, of: got.records } : null;
    if (got !== old) loadRecords(got.records, got.name, $("csvLenient").checked || !!old && old.lenient);
    var h = failed.map(function (m) { return '<div class="bad">' + esc(m) + '</div>'; }).join("");
    if (got !== old) $("csvReport").insertAdjacentHTML("beforeend", h); else $("csvReport").innerHTML = h || before;
  });
}
function readFile(f) {
  if (WORK_RE.test(f.name)) return Promise.reject(new Error("open a file of saved work on its own, without other files"));
  if (/\.(xls|xlsb|ods|numbers)$/i.test(f.name)) return Promise.reject(new Error("save the table as .xlsx or CSV and use that file"));
  return f.arrayBuffer().then(function (buf) {
    if (/^PK\u0003\u0004/.test(String.fromCharCode.apply(null, new Uint8Array(buf, 0, Math.min(4, buf.byteLength)))))    // a zip archive: .xlsx
      return window.OharaXLSX.toCSV(buf, function (rows) { return !!CSV.layout(rows, isOxideHeader); }).then(function (x) {
        return chooseSheets(f.name, x.tables.map(function (t) { return { csv: t.text, sheet: t.sheet, name: f.name + (x.sheets > 1 ? ", sheet " + t.sheet : "") }; })); });
    var text = CSV.decode(buf);
    if (text.indexOf("\u0000") >= 0) throw new Error("not a text file; save the table as CSV first");
    return [{ csv: text, name: f.name }];
  });
}
/* the sheets of a workbook to plot, where more than one holds a table; none when the dialog is cancelled */
function chooseSheets(name, tables) {
  if (tables.length < 2) return tables;
  $("sheetIntro").textContent = name + " has " + tables.length + " sheets with a table of oxides. Choose those to plot; the points can be coloured by sheet.";
  $("sheetList").innerHTML = tables.map(function (t, i) {
    var n = 0; try { n = readTable(t.csv).records.length; } catch (e) {}       // said when it is imported
    return '<label class="check"><input type="checkbox" value="' + i + '"' + (i ? "" : " checked") + '> ' + esc(t.sheet) + (n ? ' <span class="muted">(' + n + ')</span>' : "") + '</label>'; }).join("");
  $("sheetGo").disabled = false; openDialog("dlgSheets");
  return new Promise(function (done) {
    var chosen = [];
    $("sheetGo").onclick = function () {
      chosen = [].filter.call($("sheetList").querySelectorAll("input"), function (b) { return b.checked; }).map(function (b) { return tables[+b.value]; });
      $("dlgSheets").close(); };
    $("dlgSheets").addEventListener("close", function () { done(chosen); }, { once: true });
  });
}
$("sheetList").addEventListener("change", function () { $("sheetGo").disabled = !this.querySelector("input:checked"); });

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
    .replace(/[_\-.]?(wt\.?%?|mass%|pct|percent|%)$/, "").replace(/[_\-.:]+$/, "");
  k = O.normKey(k);
  if (Object.prototype.hasOwnProperty.call(O.DEFS.aliases, k)) return O.DEFS.aliases[k];
  var s = O.suggest(k);
  if (s) return s;
  if (/^(#|sample|name|label|id|analysis|spot|spectrum|run|exp|expt|experiment|[a-z]id|(dataset\/)?point)([_\-.#]?(id|no\.?|nr|num|name|number|#))?$/.test(k)) return "__label";
  return "__meta";
}
function readTable(text) {
  function read(set) {                     // set: which of several sets of oxides, melt or feldspar
    var t = CSV.parseObjects(text, null, isOxideHeader, function (h) { return LABEL_COLS.indexOf(h.toLowerCase()) >= 0 || guessColumn(h) === "__label"; }, set);
    t.again = read; return t;
  }
  return read();
}
function isOxideHeader(h) { var k = guessColumn(h); return OXIDE_FIELDS.indexOf(k) >= 0 || k === "Fe2O3*"; }
function roleText(h) {
  var k = h.toLowerCase(), a = O.DEFS.aliases[O.normKey(h)];
  if (LABEL_COLS.indexOf(k) >= 0) return "sample label";
  if (k === "fe_ratio" || k === "plag_mode" || k === "vertex_weights") return "setting for this row";
  if (k === "color" || k === "colour") return "point colour";
  if (METADATA.indexOf(k) >= 0) return "descriptive";
  if (typeof a === "string") return TOTAL_IRON[a] ? esc(TOTAL_IRON[a]) : chemHTML(a);
  return "not used by the model";
}
/* the unknown columns of a table and how they are read by default: {columns, map} */
function guesses(parsed) {
  var unknown = O.unknownColumns(parsed.header.filter(function (h) { return METADATA.indexOf(h.toLowerCase()) < 0; }))
    .map(function (b) { return b[0]; }), map = {};
  // a column without a name before the oxides holds the sample names, as a rule
  var labelled = parsed.header.some(function (h) { return LABEL_COLS.indexOf(h.toLowerCase()) >= 0 || (h && guessColumn(h) === "__label"); });
  // one sample label is enough; water and CO2 are not used, so a second column of them (LOI beside H2O) need not be asked about
  var once = {}; parsed.header.forEach(function (h) { if (unknown.indexOf(h) < 0) once[LABEL_COLS.indexOf(h.toLowerCase()) >= 0 ? "__label" : O.DEFS.aliases[O.normKey(h)]] = 1; });
  unknown.forEach(function (c) {
    var g = c === "" && !labelled && parsed.header.indexOf("") < parsed.header.findIndex(isOxideHeader) ? "__label" : guessColumn(c);
    if (g === "__label" || g === "H2O" || g === "CO2") { if (once[g]) g = "__meta"; else once[g] = 1; }
    map[c] = g;
  });
  return { columns: unknown, map: map };
}
/* the unknown columns that may hold an oxide the points would then lack: a name like that of an oxide, an oxide or iron
   that no other column gives, or any of them where a major oxide is not found (as _doubtful in ohara/cli.py) */
var OXIDE_OF = { si: "SiO2", ti: "TiO2", al: "Al2O3", cr: "Cr2O3", fe: "FeO", mn: "MnO", mg: "MgO", ni: "NiO", ca: "CaO", na: "Na2O", k: "K2O", p: "P2O5" };
function doubtful(header, unknown) {
  var has = {};
  header.forEach(function (h) { var a = O.DEFS.aliases[O.normKey(h)]; if (a) has[/^Fe/.test(a) ? "FeO" : a] = 1; });
  if (!MAJOR.every(function (k) { return has[k]; })) return unknown;
  return unknown.filter(function (h) {
    return isOxideHeader(h) || !has.FeO && /fe(?![a-z])|fe[ot]|iron/i.test(h)
      || (h.match(/(si|ti|al|cr|fe|mn|mg|ni|ca|na|k|p)\d?o(?![a-z])/gi) || []).some(function (m) { return !has[OXIDE_OF[m.toLowerCase().replace(/\d?o$/, "")]]; }); });
}
var pendingImport = null;
/* shows the column check; gives {records, map}, or null when it is cancelled */
function checkColumns(parsed, name) {
  var guess = guesses(parsed), unknown = guess.columns;
  var opts = function (sel) {
    return [["__meta", "descriptive (not used; can colour points)"], ["__label", "sample label"]]
      .concat(OXIDE_TARGETS.map(function (o) { return [o, (TOTAL_IRON[o] || o) + " (wt %)"]; }))
      .map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === sel ? " selected" : "") + '>' + esc(o[1]) + '</option>'; }).join("");
  };
  var found = {}, used = [], rest = [];
  var rows = parsed.header.map(function (c, j) {
    var first = [];
    parsed.records.some(function (r) { var v = String(r[c] === undefined ? "" : r[c]).trim(); if (v) first.push(v); return first.length === 3; });
    var unk = unknown.indexOf(c) >= 0, g = unk ? guess.map[c] : "", a = unk ? g : O.DEFS.aliases[O.normKey(c)];
    if (a) found[a] = 1;
    var row = '<tr' + (unk ? ' class="unk"' : "") + '><td><code>' + esc(c) + '</code></td><td class="muted">' + esc(first.join(", ")) + '</td><td>'
      + (unk ? '<select data-col="' + j + '" aria-label="Read column ' + esc(c) + ' as">' + opts(g) + '</select>' : roleText(c))
      + '</td></tr>';
    (unk ? g === "__meta" : /^(descriptive|not used)/.test(roleText(c))) ? rest.push(row) : used.push(row);
    return row;
  });
  var table = function (r) { return '<table class="maptable"><tr><th>Column</th><th>First values</th><th>Read as</th></tr>' + r.join("") + '</table>'; };
  // a database file has a hundred columns the model does not use: folded, unless a major oxide may be among them
  var fold = rest.length > 12, whole = ["SiO2", "Al2O3", "MgO", "CaO"].every(function (k) { return found[k]; });
  $("mapBody").innerHTML = fold ? table(used) + '<details' + (whole ? "" : " open") + '><summary>' + rest.length + ' other columns, kept as descriptive</summary>' + table(rest) + '</details>' : table(rows);
  $("mapIntro").textContent = name + ": " + parsed.records.length + (parsed.turned ? " sample(s), one per column. " : " row(s). ")
    + (fold ? "Check how the columns are read. " + (whole ? "" : "Not every major oxide was found; look for it among the other columns. ")
            : unknown.length + " column(s) are not recognised (highlighted). Choose how to read them; the guesses ignore units such as (wt%).");
  $("mapErr").textContent = "";
  $("mapSet").innerHTML = (parsed.sets || []).map(function (s, i) {
    return s.full || i === parsed.set ? '<option value="' + i + '"' + (i === parsed.set ? " selected" : "") + '>' + esc(s.name + " (" + s.full + " analyses)") + '</option>' : ""; }).join("");
  $("mapSetRow").classList.toggle("hidden", $("mapSet").options.length < 2);
  if (pendingImport) { pendingImport.table = parsed; return; }       // another set of the same table
  openDialog("dlgMap");
  return new Promise(function (done) { pendingImport = { table: parsed, name: name, done: done, answer: null }; });
}
$("mapSet").addEventListener("change", function () { checkColumns(pendingImport.table.again(+this.value), pendingImport.name); });
$("dlgMap").addEventListener("close", function () {
  var p = pendingImport; pendingImport = null; if (p) p.done(p.answer);
});
$("mapGo").addEventListener("click", function () {
  if (!pendingImport) return;
  var map = {};
  $("mapBody").querySelectorAll("select[data-col]").forEach(function (s) { map[pendingImport.table.header[+s.dataset.col]] = s.value; });
  try {
    pendingImport.answer = { records: recordsFromCSV(pendingImport.table, map), map: map, set: pendingImport.table.set };
    $("dlgMap").close();
  } catch (e) { $("mapErr").textContent = e.message; }
});

$("loadcsv").addEventListener("click", function () {
  var text = $("csv").value;
  if (!text.trim()) { toast("Paste CSV text first"); return; }
  importAll([{ csv: text, name: "pasted CSV" }]);
});
$("csvFile").addEventListener("change", function () { openFiles(this.files); this.value = ""; });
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
    openFiles(e.dataTransfer.files);
  });
})();
$("dropcsv").addEventListener("click", function () {
  state.dataset = []; state.raw = null; state.showSample = undefined; state.hideNear = false; state.pin = null; state.hover = null; $("csvReport").textContent = ""; keepDataset(null);
  ["colorByRow", "addRow", "addCollection"].forEach(function (id) { $(id).classList.add("hidden"); }); $("csvAdd").checked = false; runProjection(); renderInspector();
});
$("csvReport").addEventListener("click", function (e) {
  if (e.target.id === "columnsAgain") { importAll(lastImport.tables, lastImport); return; }
  var id = e.target.id, k = { wholeOnly: "whole", onceOnly: "once" }[id]; if (!k) return;
  var r = state.raw.records; r[k] = !r[k]; keepView(k, r[k]);
  state.raw.key = null; runProjection(); renderInspector(); if ($(id)) $(id).focus();
});
["totMin", "totMax"].forEach(function (id) { $(id).addEventListener("change", function () {
  var lo = parseFloat($("totMin").value), hi = parseFloat($("totMax").value), r = state.raw && state.raw.records; if (!r) return;
  if (lo >= 0 && hi > lo) keepView("totals", r.totals = [lo, hi]);      // otherwise the fields go back to what is in use
  state.raw.key = null; runProjection(); renderInspector();
}); });
$("cap2d").addEventListener("click", function (e) {
  if (e.target.id !== "nearOut") return;
  state.hideNear = !state.hideNear; keepView("hideNear", state.hideNear); runProjection(); renderInspector(); if ($("nearOut")) $("nearOut").focus();
});
function keepSwitches() { keepView("plain", !$("symbols").checked); keepView("labels", $("showDataLabels").checked); keepView("size", $("dotSize").value); }
["symbols", "dotSize"].forEach(function (id) { $(id).addEventListener("change", function () { renderAll(); keepSwitches(); }); });
$("colorBy").addEventListener("change", function () {
  state.colorBy = this.value; renderAll(); keepView("colorBy", this.value);
});
$("loadYT").addEventListener("click", function () {
  openRecords(DATA.yoder_tilley_1962.rows.map(function (r) { return { label: r.label, oxides: r.oxides }; }),
              "Yoder & Tilley (1962) Table 2", $("csvAdd").checked);
});
$("showDataLabels").addEventListener("change", function () { draw2D(); keepSwitches(); });
$("csvGuideToggle").addEventListener("click", function () {
  var open = $("csvGuide").classList.toggle("hidden") === false;
  this.setAttribute("aria-expanded", open ? "true" : "false");
  this.textContent = open ? "Hide column guide" : "Column guide";
});

// ------------------------------------------------------------ collection
var MAX_COLLECTION = 500, KEY_TOMB = "ohara_collection_deleted_v1";
function collection() {
  var list = store(KEY_COLL);              // whatever else the browser holds under this name must not stop the start-up
  list = Array.isArray(list) ? list.filter(function (it) { return it && it.oxides && typeof it.oxides === "object"; }) : [];
  if (CLOUD && CLOUD.ensureIds(list)) store(KEY_COLL, list);
  return list;
}
function tombstones() { return store(KEY_TOMB) || []; }
/* ids this browser has seen in the account, by user: one that is gone from the account later was deleted on
   another device, one never seen there still has to be uploaded */
var KEY_SYNCED = "ohara_collection_synced_v1";
function syncedIds(uid, ids) {
  var all = store(KEY_SYNCED); if (!all || typeof all !== "object") all = {};
  if (ids) { all[uid] = ids; store(KEY_SYNCED, all); }
  return Array.isArray(all[uid]) ? all[uid] : [];
}
/* save one item to the account; until that has succeeded it does not count as seen there */
function putInAccount(item) {
  var uid = cloudUser().uid, others = syncedIds(uid).filter(function (id) { return id !== item.id; });
  syncedIds(uid, others);
  return CLOUD.putSample(item).then(function () { syncedIds(uid, syncedIds(uid).concat(item.id)); });
}
function cloudUser() { return cloudOn ? CLOUD.currentUser() : null; }
/* the Fe3+/total Fe setting only matters when the analysis gives total iron */
function hasTotalIron(ox) {
  return Object.keys(ox || {}).some(function (k) { return /^(FeO\*|FeOT|FeOt|Fe2O3\*|Fe2O3T|Fe2O3t)$/.test(k) && parseFloat(ox[k]) > 0; });
}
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
      + ' <span class="meta">' + (hasTotalIron(it.oxides) && !it.redox ? "Fe³⁺/ΣFe " + st.feRatio.toFixed(2) + " &middot; " : "") + st.plagMode + (st.vertexWeights === "femg" ? " &middot; Fe-Mg" : "")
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
    var at = +t.dataset.del, gone = list.splice(at, 1)[0], sent = Promise.resolve(); store(KEY_COLL, list); renderCollection();
    toast("Removed " + gone.label, 6000, "Undo", function () {
      var now = collection(); now.splice(at, 0, gone);
      if (!store(KEY_COLL, now)) { toast("Could not put it back: this browser blocks storage or has run out of it"); return; }
      store(KEY_TOMB, tombstones().filter(function (id) { return id !== gone.id; })); renderCollection();
      // after the deletion has reached the account, so the two cannot cross
      if (cloudUser()) sent.then(function () { return putInAccount(gone); }).catch(function (err) { toast("Put back in this browser; not synced: " + err.message); });
    });
    // remember the deletion so a later sync does not bring the item back
    var tomb = tombstones(); if (gone.id && tomb.indexOf(gone.id) < 0) { tomb.push(gone.id); store(KEY_TOMB, tomb.slice(-MAX_COLLECTION)); }
    if (cloudUser()) sent = CLOUD.deleteSample(gone.id).then(function () {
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
  // a second click (or double-click) on the same composition and settings saves nothing new
  var same = function (it) { return it && JSON.stringify([it.label, it.oxides, it.feRatio, it.plagMode, it.vertexWeights, it.redox])
    === JSON.stringify([item.label, item.oxides, item.feRatio, item.plagMode, item.vertexWeights, item.redox]); };
  if (same(list[0])) { toast(o.label + " is already saved"); return; }
  if (CLOUD) CLOUD.ensureIds([item]);
  list.unshift(item);
  if (list.length > MAX_COLLECTION) toast("The collection keeps the newest " + MAX_COLLECTION + " compositions");
  var kept = store(KEY_COLL, list.slice(0, MAX_COLLECTION)), lost = "this browser blocks storage or has run out of it"; renderCollection();
  if (cloudUser()) {
    putInAccount(item).then(function () { toast("Saved " + o.label + " to your account"); })
      .catch(function (e) { toast((kept ? "Saved in this browser; not synced: " : "Not saved: " + lost + ", and the account did not answer: ") + e.message, kept ? 0 : 6000); });
  } else if (kept) toast("Saved " + o.label);
  else toast("Not saved: " + lost + ". A share link keeps the composition.", 6000);
});
["plotCollection", "addCollection"].forEach(function (id) {
  $(id).addEventListener("click", function () {
    openRecords(collection().map(function (it) { return { label: it.label, oxides: it.oxides, opts: itemSettings(it) }; }), "my collection", id === "addCollection");
  });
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
  snap.ov = overlaySnapshot();
  return snap;
}
/* Overlays and the 2-D zoom in a share link: Monte Carlo, fractionation
   vectors and mineral compositions, the multi-stage path, mixing, liquids,
   O'Hara's boundaries by pressure. Dataset rows are not in a link, so a
   mixing end or assimilant that is a dataset row falls back to the default. */
function pressedIn(id, attr) {
  return Array.prototype.map.call($(id).querySelectorAll('button[aria-pressed="true"]'), function (b) { return b.dataset[attr]; });
}
function overlaySnapshot() {
  readStages();
  var ov = { mc: [$("mcOn").checked ? 1 : 0, Number($("mcSig").value), Number($("mcN").value)],
             fx: [Number($("fxPct").value), Number($("fxStep").value)], fm: pressedIn("fxChips", "fx"), fc: {},
             lq: pressedIn("liqChips", "liq"), pp: pressedIn("pressChips", "p") };
  MINERALS.forEach(function (m) { if (m.param) ov.fc[m.key] = mineralPct(m); });
  if ($("stOn").checked) ov.st = { s: stages, a: $("stAsm").value, r: Number($("stR").value) };
  if ($("mixOn").checked) ov.mx = [$("mixA").value, $("mixB").value];
  if (R3D.turned()) ov.v3 = R3D.turned();
  var V = state.view2d;
  if (V.z > 1 && V.c) ov.z = [Math.round(V.z * 1000) / 1000, Math.round(V.c[0] * 10) / 10, Math.round(V.c[1] * 10) / 10];
  return ov;
}
var pendingSelect = {};      // select values from a link, applied once fillMix has made the options
function applyOverlays(ov, spec) {
  if (!ov || typeof ov !== "object") return;
  function num(v, lo, hi) { v = Number(v); return isFinite(v) && v >= lo && v <= hi ? v : null; }
  function setNum(id, v, lo, hi) { v = num(v, lo, hi); if (v !== null) $(id).value = String(v); }
  function setChips(id, attr, list) {
    if (!Array.isArray(list)) return;
    Array.prototype.forEach.call($(id).querySelectorAll("button"), function (b) {
      b.setAttribute("aria-pressed", list.indexOf(b.dataset[attr]) >= 0 ? "true" : "false");
    });
  }
  if (Array.isArray(ov.mc)) { $("mcOn").checked = !!ov.mc[0]; setNum("mcSig", ov.mc[1], 0.1, 50); setNum("mcN", ov.mc[2], 50, 2000); }
  if (Array.isArray(ov.fx)) { setNum("fxPct", ov.fx[0], 1, 90); setNum("fxStep", ov.fx[1], 1, 90); }
  setChips("fxChips", "fx", ov.fm);
  if (ov.fc && typeof ov.fc === "object") MINERALS.forEach(function (m) { if (m.param && ov.fc[m.key] !== undefined) setNum("fxp_" + m.key, ov.fc[m.key], 0, 100); });
  syncFxTitles();
  setChips("liqChips", "liq", ov.lq);
  setChips("pressChips", "p", ov.pp);
  $("stOn").checked = !!ov.st;
  if (ov.st && Array.isArray(ov.st.s) && ov.st.s.length) {
    var got = ov.st.s.slice(0, 6).map(function (st) {
      var props = {};
      if (st && st.props && typeof st.props === "object") Object.keys(st.props).forEach(function (k) {
        var v = num(st.props[k], 0, 1e6); if (MIN_BY_KEY[k] && v) props[k] = v;
      });
      return { amt: num(st && st.amt, 0, 95) || 0, props: props };
    });
    stages.length = 0; got.forEach(function (st) { stages.push(st); }); renderStages();
    setNum("stR", ov.st.r, 0, 2);
    if (typeof ov.st.a === "string") pendingSelect.stAsm = ov.st.a;
  }
  $("mixOn").checked = !!ov.mx;
  if (Array.isArray(ov.mx)) { pendingSelect.mixA = String(ov.mx[0]); pendingSelect.mixB = String(ov.mx[1]); }
  R3D.turn(ov.v3);
  if (Array.isArray(ov.z) && spec) {
    var z = num(ov.z[0], 1, 8), cx = num(ov.z[1], -1e4, 1e4), cy = num(ov.z[2], -1e4, 1e4);
    if (z && cx !== null && cy !== null)
      state.view2d = { z: z, c: [cx, cy], key: spec.space + spec.points.join() + "|" + spec.basis.join() };
  } else state.view2d = { z: 1, c: null, key: "" };
}
var KEY_LAST = "tetrascope.lastSession";
// leaving the page (Back, closing the tab) before Calculate still keeps what was typed
addEventListener("pagehide", function () { if (edited) writeHash(); });
function writeHash() {
  edited = false;
  var h = "#s=" + b64urlEncode(JSON.stringify(stateSnapshot(true)));
  try { history.replaceState(null, "", h); } catch (e) {}
  try { localStorage.setItem(KEY_LAST, h); } catch (e) { /* private mode */ }
}
function readHash() {
  var m = /[#&]s=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (!m) return false;
  var snap;
  try { snap = JSON.parse(b64urlDecode(m[1])); } catch (e) { toast("The shared link could not be read"); return false; }
  return applySnapshot(snap);
}
function applySnapshot(snap) {
  if (!snap || snap.v !== 1) return false;
  if (snap.sp === "cmas" || snap.sp === "basalt") { state.space = snap.sp; $("space").value = snap.sp; }
  fillProjections();
  // a diagram this version does not know (damaged link, or a session of another version) falls back to the first one
  var pick = function (id, v) { $(id).value = v || ""; return $(id).value === (v || "") && !!(v || id === "p2" || id === "b3"); }, known = true;
  if (snap.cu && snap.cu.p && snap.cu.b) {
    known = [["p1", snap.cu.p[0]], ["p2", snap.cu.p[1]], ["b1", snap.cu.b[0]], ["b2", snap.cu.b[1]], ["b3", snap.cu.b[2]]]
      .map(function (q) { return pick(q[0], q[1]); }).every(Boolean);
  } else if (snap.pr) known = pick("proj", snap.pr);
  if (!known) { fillProjections(); if (!$("proj").value) $("proj").selectedIndex = 0; toast("The diagram in this link is not known here; the first preset is shown", 5000); }
  setCustom(known && !!(snap.cu && snap.cu.p && snap.cu.b));
  updateCustomNote();
  applyOverlays(snap.ov, currentSpec());
  if (snap.o && typeof snap.o === "object") {
    writeOxides(snap.o);
    $("label").value = typeof snap.l === "string" ? snap.l.slice(0, 120) : "shared sample";
    if (typeof snap.f === "number") $("feratio").value = snap.f;
    if (snap.m === "plag" || snap.m === "ab") $("plagmode").value = snap.m;
    if (snap.w === "mg" || snap.w === "femg") $("vweights").value = snap.w;
    updateTotal();
    $("examples").value = EXAMPLES[$("label").value] ? $("label").value : "";
    return true;
  }
  return "diagram-only";
}
/* The work as a file: what a link holds (composition, overlays, diagram), the dataset with its legend, and the
   figure options. It is opened like a data file. Above 5 MB of text it is compressed. */
var WORK_RE = /\.json(\.gz)?$/i;
function workNow() {
  return { tetrascope: TOOL_VERSION, saved: new Date().toISOString(), state: stateSnapshot(true), dataset: state.raw ? datasetParts() : null,
           view: JSON.parse(JSON.stringify(views)), figure: R2D.exportOptions() };
}
function saveWork() {
  var text = JSON.stringify(workNow(), null, 1), name = (state.raw ? state.raw.name.replace(/(, sheet .*|\.\w+| and \d+ more)$/, "") : $("label").value || "sample");
  name = "tetrascope_" + name.replace(/[^\w\u00c0-\u024f-]+/g, "_").slice(0, 60) + "_" + new Date().toISOString().slice(0, 10) + ".json";
  if (text.length < 5e6 || !window.CompressionStream) { download(name, "application/json", text); return; }
  new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).blob().then(function (b) { download(name + ".gz", "application/gzip", b); });
}
function openWork(f) {
  f.arrayBuffer().then(function (buf) {
    var b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength)), body = new Blob([buf]);
    return new Response(b[0] === 0x1f && b[1] === 0x8b ? body.stream().pipeThrough(new DecompressionStream("gzip")) : body).json();
  }).then(function (w) {
    var d = w && w.dataset, ok = w && w.tetrascope && w.state && w.state.v === 1;
    if (!ok || d && !(Array.isArray(d.records) && Array.isArray(d.columns) && d.records.every(function (r) { return r && typeof r.oxides === "object" && r.oxides; }))) throw new Error("not a file of saved work");
    var was = workNow();
    try { resumeWork(w); } catch (e) { resumeWork(was); throw e; }
    toast(f.name + " is open, in place of what was here", 8000, "Undo", function () { resumeWork(was); });
  }).catch(function (e) { if (window.console) console.warn(e); toast(f.name + ": not a file saved by TetraScope, or damaged", 6000); });
}
function resumeWork(w) {
  var d = w.dataset;
  applySnapshot(w.state);
  state.dataset = []; state.raw = null;
  if (d) {
    d.name = String(d.name); reopen(d, w.view || {});
    var v = views; keepDataset(datasetParts()); views = v; keepSwitches();      // for a reload
  } else $("dropcsv").click();
  R2D.setExportOptions(w.figure);
  setMode(d ? "dataset" : "sample");
  if (w.state.o && Object.keys(w.state.o).length) calculate(); else $("clear").click();
}
["saveWork", "saveWork2"].forEach(function (id) { $(id).addEventListener("click", saveWork); });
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
  if (!state.rep) return "TetraScope: basalt tetrahedron and CMAS projections.";
  var lines = [state.comp.label + ": " + state.rep.ytGroup.replace(/^\d\.\s*/, ""),
               "CMAS: " + ["C", "M", "A", "S"].map(function (k) { return k + " " + state.rep.cmasPct[k].toFixed(2); }).join(", ")];
  if (state.res) lines.push(state.res.title + ": " + Object.keys(state.res.components).map(function (k) {
    return k + " " + state.res.components[k].toFixed(2); }).join(", ") + " (wt%)");
  return lines.join("\n");
}
function refreshShare() {
  var link = shareLink(), text = summaryText();
  $("shareLink").value = link; $("shareText").value = text + "\n" + link;
  var enc = encodeURIComponent;
  $("shEmail").href = "mailto:?subject=" + enc("TetraScope: " + (state.comp ? state.comp.label : "workbench")) + "&body=" + enc(text + "\n\n" + link);
  $("shWhatsApp").href = "https://wa.me/?text=" + enc(text + "\n" + link);
  $("shX").href = "https://twitter.com/intent/tweet?text=" + enc(text.split("\n")[0]) + "&url=" + enc(link);
  $("shLinkedIn").href = "https://www.linkedin.com/sharing/share-offsite/?url=" + enc(link);
  var local = location.protocol === "file:" || /^(localhost|127\.)/.test(location.hostname);
  $("shareNote").textContent = local && !CONFIG.appUrl
    ? "This copy is running on your own computer, so the link only opens here. Publish the app folder (or set appUrl in config.js) to share it with others."
    : "Anyone with the link sees the same composition, options and diagram; nothing is stored on a server.";
  if (state.dataset.length) $("shareNote").textContent += " The " + state.dataset.length
    + " dataset compositions are not in the link: save the work to a file and send that.";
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
// keep TOOL_VERSION equal to pyproject.toml and TOOL_YEAR to the release date in CITATION.cff (tools/build_definitions.py checks both);
// TOOL_DOI is the Zenodo concept DOI, which resolves to the latest version
var TOOL_VERSION = "0.26.0", TOOL_DOI = "10.5281/zenodo.24820778", TOOL_YEAR = "2026";
var TOOL_CITE = "Tiwari, K. (" + TOOL_YEAR + "). TetraScope: O'Hara projection workbench (version " + TOOL_VERSION + ") [Software]. Zenodo. https://doi.org/" + TOOL_DOI;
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
    + "  publisher = {Zenodo}, year = {" + TOOL_YEAR + "},\n  doi = {" + TOOL_DOI + "},\n  url = {https://doi.org/" + TOOL_DOI + "}\n}\n");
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

/* the descriptive columns of the dataset's file (suite, locality; not its oxides), added after the results in both
   CSV files; one named like a result column gets " (file)". head: the result columns */
function ownColumns(head) {
  var cols = state.dataset.length && state.raw && state.raw.records.columns || [], low = head.map(function (h) { return h.toLowerCase(); });
  cols = cols.filter(function (c) { return c && !isOxideHeader(c); });
  return { names: cols.map(function (c) { return low.indexOf(c.toLowerCase()) < 0 ? c : c + " (file)"; }),
           of: function (d) { return cols.map(function (c) { var v = d && d.meta && d.meta[c]; return v === undefined || v === null ? "" : v; }); } };
}
function sayHidden() { var n = hiddenRows(); if (n) toast(n + " hidden row" + (n > 1 ? "s are" : " is") + " not in the file", 4000); }
$("dlcsv").addEventListener("click", function () {
  var rows = resultRows(); if (!rows.length) return;
  sayHidden();
  var keys = Object.keys(rows[0].res.components);
  var head = ["label"].concat(keys, ["x", "y", "condition_number", "left_percent", "yoder_tilley_group", "projection"]), own = ownColumns(head);
  var out = [head.concat(own.names).map(csvCell).join(",")];
  rows.forEach(function (r) {
    out.push([r.label].concat(keys.map(function (k) { return r.res.components[k].toFixed(4); }),
      [r.res.xy[0].toFixed(5), r.res.xy[1].toFixed(5), r.res.conditionNumber.toFixed(2), (100 * r.res.left).toFixed(2), r.rep.ytGroup, r.res.title], own.of(state.dataRes[r.i])).map(csvCell).join(","));
  });
  download("tetrascope_" + diagramName() + "_coordinates.csv", "text/csv", out.join("\r\n"));
});

/* components, norm and Mg# of every composition, whatever the projection; the columns of `ohara --table`
   without a projection (_print_components in ohara/cli.py) */
$("dlnorm").addEventListener("click", function () {
  var rows = (state.sRep ? [{ label: state.comp.label, comp: state.comp, rep: state.rep }] : []).concat(state.dataset.filter(function (d) { return !d.rec.off; }));
  if (!rows.length) { toast("Nothing calculated yet"); return; }
  sayHidden();
  var norm = FELSIC.concat(MAFIC), cm = ["C", "M", "A", "S"], bt = ["Di", "Ol", "Ne", "Qz"], n4 = function (v) { return ((v || 0) + 0).toFixed(4); };
  var head = ["label", "yoder_tilley_group", "cmas_subvolume"].concat(cm.map(function (k) { return "CMAS_" + k; }), bt.map(function (k) { return "tetra_" + k; }), norm, ["mg_number"]), own = ownColumns(head);
  var out = [head.concat(own.names).map(csvCell).join(",")];
  rows.forEach(function (r) {
    var mg = mgNumber(r.comp);
    out.push([r.label, r.rep.ytGroup, r.rep.cmasSubspace].concat(cm.map(function (k) { return n4(r.rep.cmasPct[k]); }),
      bt.map(function (k) { return n4(r.rep.basaltPct[k]); }), norm.map(function (k) { return n4(r.rep.norm[k]); }), [mg === "" ? "" : mg.toFixed(2)], own.of(r)).map(csvCell).join(","));
  });
  download("tetrascope_norms.csv", "text/csv", out.join("\r\n"));
});

// -------------------------------------------------------------- account
var GOOGLE_G = $("accountIcon").innerHTML;
function syncCollection(quiet) {
  if (!cloudUser()) return Promise.resolve();
  $("accStatus").textContent = "Syncing\u2026";
  var uid = cloudUser().uid, before = collection(), known = syncedIds(uid);
  var has = function (list, id) { return list.some(function (x) { return x.id === id; }); };
  return CLOUD.sync(before, tombstones(), known).then(function (r) {
    // compositions saved or deleted here while the account was answering
    var now = collection(), added = now.filter(function (x) { return !has(before, x.id) && !has(r.merged, x.id); });
    r.merged = added.concat(r.merged.filter(function (x) { return !has(before, x.id) || has(now, x.id); }));
    store(KEY_COLL, r.merged.slice(0, MAX_COLLECTION));
    syncedIds(uid, r.known.concat(syncedIds(uid).filter(function (id) { return known.indexOf(id) < 0 && r.known.indexOf(id) < 0; })));
    if (r.removed.length) store(KEY_TOMB, tombstones().filter(function (id) { return r.removed.indexOf(id) < 0; }));
    renderCollection();
    var msg = "Collection synced: " + r.merged.length + " composition(s)"
      + (r.uploaded ? ", " + r.uploaded + " uploaded" : "") + (r.downloaded ? ", " + r.downloaded + " added from your account" : "")
      + (r.dropped.length ? ", " + r.dropped.length + " removed (deleted on another device)" : "") + "."
      + (r.failed ? " " + r.failed + " change(s) could not be sent and will be retried at the next sync." : "");
    $("accStatus").textContent = msg;
    if (r.dropped.length) toast(msg, 15000, "Undo", function () {
      if (!store(KEY_COLL, r.dropped.concat(collection()))) { toast("Could not put it back: this browser blocks storage or has run out of it"); return; }
      renderCollection(); syncCollection(false);          // uploads them again
    });
    else if (!quiet || r.uploaded || r.downloaded || r.failed) toast(msg);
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
$("calc").addEventListener("click", function () {
  // results update as you type; on a phone (stacked panes) the button's visible effect is to bring the diagram up
  var d = document.querySelector('section[aria-label="Diagram"]');
  if (calculate() && d && d.getBoundingClientRect().top > innerHeight / 2)
    d.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
});
$("clear").addEventListener("click", function () {
  writeOxides({}); $("label").value = ""; showInputError(null);
  state.comp = null; state.rep = null; state.res = null;   // no stale result for the cleared form
  $("examples").value = "";
  runProjection(); writeHash();
  try { localStorage.removeItem(KEY_LAST); } catch (e) {}   // the next visit opens on the example again
});
$("loadex").addEventListener("click", function () {
  var k = $("examples").value; if (!EXAMPLES[k]) return;
  writeOxides(EXAMPLES[k]); $("label").value = k; editingExample = k; calculate();
});
/* a setting changed: calculate again unless the form is empty; also after an error, which the change may have put right */
function recalc() { if (Object.keys(readOxides()).length) calculate(); else runProjection(); }
$("vweights").addEventListener("change", recalc);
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
$("plagmode").addEventListener("change", recalc);
$("feratio").addEventListener("change", function () { updateTotal(); recalc(); });
["showplanes", "showline"].forEach(function (id) { $(id).addEventListener("change", draw3D); });
["dlsvg", "dlpng"].forEach(function (id) {
  $(id).addEventListener("click", function () {
    if (state.spec && !$("t3d").classList.contains("hidden")) toast("Saved the projected diagram. For the 3-D view, use Save PNG under it.");
  });
});
document.querySelectorAll(".tabs [data-tab]").forEach(function (b) {
  b.addEventListener("click", function () {
    document.querySelectorAll(".tabs [data-tab]").forEach(function (x) { x.setAttribute("aria-selected", x === b ? "true" : "false"); });
    ["t3d", "t2d", "ttab", "tval"].forEach(function (t) { $(t).classList.toggle("hidden", t !== b.dataset.tab); });
    if (b.dataset.tab === "t3d") resize();
    if (b.dataset.tab === "ttab" && tableStale) renderTable();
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
["mcOn", "mcSig", "mcN", "fxPct", "fxStep", "mixOn", "mixA", "mixB", "stOn", "stAsm", "stR", "stRows", "fxComp"].forEach(function (id) {
  $(id).addEventListener("change", function () { writeHash(); });       // after the handlers above
});
["liqChips", "fxChips", "pressChips", "stRows", "stAdd"].forEach(function (id) {
  $(id).addEventListener("click", function (e) { if (e.target.closest("button")) setTimeout(writeHash, 0); });
});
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
// a visit with no link in the address picks up the last session on this device
var lastSession = null;
if (!/[#&]s=/.test(location.hash)) {
  try { lastSession = localStorage.getItem(KEY_LAST); } catch (e) {}
  if (lastSession) try { history.replaceState(null, "", lastSession); } catch (e) { lastSession = null; }
}
var restored = readHash();
if (restored === true && lastSession) toast("Your last session is back. Clear starts afresh.", 4000);
if (restored !== true) {
  var first = "Y&T 14* Olivine tholeiite";
  writeOxides(EXAMPLES[first] || EXAMPLES[Object.keys(EXAMPLES)[0]]);
  $("label").value = EXAMPLES[first] ? first : Object.keys(EXAMPLES)[0];
  $("examples").value = $("label").value;
  editingExample = $("label").value;
}
updateTotal();
// stacked panes: unused overlay controls stay folded, so the diagram is not a long scroll away
if (matchMedia("(max-width:1099px)").matches && !document.querySelector("#ovBox input:checked, #ovBox [aria-pressed=true]:not(#pressChips *)"))
  $("ovBox").open = false;
resize();
calculate(true);
restoreAfterReload();
window.tetrascopeReady = true;           // boot.js: start-up finished
})();
