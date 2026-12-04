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
 * steps(max, step)            -> [step, 2 step, ..., max]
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
    for (var i = 1; i * step < max - 1e-9 && out.length < 200; i++) out.push(Math.round(i * step * 1e6) / 1e6);
    out.push(max);
    return out;
  }

  var api = { MINERALS: MINERALS, title: title, wtPercent: wtPercent, subtract: subtract, mix: mix, steps: steps };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OharaPetro = api;
})(this);
