/* TetraScope - fractionation and mixing of oxide compositions.
 * Author: Kishan Tiwari
 *
 * MINERALS: fractionating phases whose composition follows one parameter
 *   (Fo of olivine, Mg# of Wo45 clinopyroxene, En of orthopyroxene, An of
 *   plagioclase); ox(x) gives moles of each oxide per formula unit, x in 0..1.
 * wtPercent(moles, MW)        -> oxide wt % of a formula
 * subtract(base, w, f, keys)  -> {ox, short}: the liquid left after removing
 *   the fraction f of the anhydrous mass of `base` as a solid of wt % `w`
 *   (oxides in wt %, not renormalised; `short` lists oxides that ran out)
 * mix(a, b, x, keys)          -> (1 - x) a + x b, oxide by oxide (wt %)
 * steps(max, step)            -> [step, 2 step, ..., max], at most 200 ticks
 * staged(base, stages, wOf, assim, r, step, keys) -> {pts, err}: crystallisation
 *   in successive stages, each removing `amt` % of the parent's anhydrous
 *   mass as an assemblage (`props`: mineral key -> proportion, any scale;
 *   `wOf(key)` gives the mineral's oxide wt %). With an assimilant (oxide wt %)
 *   and r = Ma/Mc > 0, r times the crystallised mass is added at the same time
 *   (AFC). Phases are constant within a stage, so each stage is exact mass
 *   balance (straight in oxide space). pts: one per tick, {f: crystallised %,
 *   a: assimilated %, F: liquid % of the parent, stage, ox}.
 * No DOM access: testable in Node. */
(function (root) {
  "use strict";
  var VOLATILE = { H2O: 1, CO2: 1 };
  var MINERALS = [
    { key: "ol", name: "Ol", mineral: "olivine", param: "Fo", def: 88,
      ox: function (x) { return { MgO: 2 * x, FeO: 2 * (1 - x), SiO2: 1 }; },
      formula: function (x) { return "(Mg" + f2(x) + "Fe" + f2(1 - x) + ")2SiO4"; } },
    { key: "cpx", name: "Cpx", mineral: "clinopyroxene Wo45", param: "Mg#", def: 82,
      ox: function (x) { return { CaO: 0.9, MgO: 1.1 * x, FeO: 1.1 * (1 - x), SiO2: 2 }; },
      formula: function (x) { return "Ca0.9Mg" + f2(1.1 * x) + "Fe" + f2(1.1 * (1 - x)) + "Si2O6"; } },
    { key: "opx", name: "Opx", mineral: "orthopyroxene", param: "En", def: 85,
      ox: function (x) { return { MgO: 2 * x, FeO: 2 * (1 - x), SiO2: 2 }; },
      formula: function (x) { return "Mg" + f2(2 * x) + "Fe" + f2(2 * (1 - x)) + "Si2O6"; } },
    { key: "pl", name: "Pl", mineral: "plagioclase", param: "An", def: 70,
      ox: function (x) { return { CaO: x, Na2O: (1 - x) / 2, Al2O3: (1 + x) / 2, SiO2: 3 - x }; },
      formula: function (x) { return "Ca" + f2(x) + "Na" + f2(1 - x) + "Al" + f2(1 + x) + "Si" + f2(3 - x) + "O8"; } },
    { key: "mt", name: "Mt", mineral: "magnetite", param: null,
      ox: function () { return { FeO: 1, Fe2O3: 1 }; },
      formula: function () { return "Fe3O4"; } }
  ];
  function f2(v) { return String(Math.round(v * 100) / 100); }
  /* "olivine Fo88, (Mg0.88Fe0.12)2SiO4" */
  function title(m, pct) {
    return m.mineral + (m.param ? " " + m.param + Math.round(pct) : "") + ", " + m.formula((m.param ? pct : 0) / 100);
  }

  function wtPercent(moles, MW) {
    var w = {}, t = 0;
    Object.keys(moles).forEach(function (k) { w[k] = moles[k] * MW[k]; t += w[k]; });
    Object.keys(w).forEach(function (k) { w[k] = w[k] / t * 100; });
    return w;
  }
  function subtract(base, w, f, keys) {
    var mass = 0, ox = {}, short = [];
    keys.forEach(function (k) { if (!VOLATILE[k]) mass += base[k] || 0; });
    keys.forEach(function (k) {
      var v = (base[k] || 0) - f * mass * (w[k] || 0) / 100;
      if (v < -1e-9) short.push(k);
      ox[k] = Math.max(0, v);
    });
    return { ox: ox, short: short };
  }
  function mix(a, b, x, keys) {
    var ox = {};
    keys.forEach(function (k) { ox[k] = (1 - x) * (a[k] || 0) + x * (b[k] || 0); });
    return ox;
  }
  function steps(max, step) {
    var out = [];
    if (!(max > 0) || !(step > 0)) return out;
    step = Math.max(step, max / 200);   // at most 200 ticks, evenly spread
    for (var i = 1; i * step < max - 1e-9; i++) out.push(Math.round(i * step * 1e6) / 1e6);
    out.push(max);
    return out;
  }

  function staged(base, stages, wOf, assim, r, step, keys) {
    var mass = 0, aSum = 0, pts = [], f = 0, gone = {};
    keys.forEach(function (k) { if (!VOLATILE[k]) mass += base[k] || 0; });
    r = assim && r > 0 ? r : 0;
    if (r) keys.forEach(function (k) { if (!VOLATILE[k]) aSum += assim[k] || 0; });
    if (!(mass > 0)) return { pts: [], err: "the parent has no oxides" };
    if (r && !(aSum > 0)) return { pts: [], err: "the assimilant has no oxides" };
    for (var s = 0; s < stages.length; s++) {
      var st = stages[s], tot = 0, w = {};
      Object.keys(st.props).forEach(function (m) { if (st.props[m] > 0) tot += st.props[m]; });
      if (!(st.amt > 0) || !(tot > 0)) return { pts: pts, err: "stage " + (s + 1) + " needs an amount and at least one mineral" };
      Object.keys(st.props).forEach(function (m) {   // assemblage composition, wt %
        if (!(st.props[m] > 0)) return;
        var wm = wOf(m);
        Object.keys(wm).forEach(function (k) { w[k] = (w[k] || 0) + wm[k] * st.props[m] / tot; });
      });
      var marks = steps(st.amt, step);
      for (var i = 0; i < marks.length; i++) {
        var fc = f + marks[i], ox = {}, short = [];
        keys.forEach(function (k) {   // per 100 g of parent: crystallised so far out, r times that of assimilant in
          var out = (gone[k] || 0) + marks[i] / 100 * mass * (w[k] || 0) / 100;
          var v = (base[k] || 0) - out + (r && !VOLATILE[k] ? r * fc / 100 * mass * (assim[k] || 0) / aSum : 0);
          if (v < -1e-9) short.push(k);
          ox[k] = Math.max(0, v);
        });
        var F = 100 - fc + r * fc;
        if (short.length) return { pts: pts, err: "too little " + short.join(", ") + " in stage " + (s + 1) + " at " + round(fc) + " % crystallised" };
        if (!(F > 0.5)) return { pts: pts, err: "no liquid left at " + round(fc) + " % crystallised" };
        pts.push({ f: round(fc), a: round(r * fc), F: round(F), stage: s, ox: ox });
      }
      Object.keys(w).forEach(function (k) { gone[k] = (gone[k] || 0) + st.amt / 100 * mass * w[k] / 100; });
      f += st.amt;
    }
    return { pts: pts, err: null };
  }
  function round(v) { return Math.round(v * 1e6) / 1e6; }

  var api = { staged: staged, MINERALS: MINERALS, title: title, wtPercent: wtPercent, subtract: subtract, mix: mix, steps: steps };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OharaPetro = api;
})(this);
