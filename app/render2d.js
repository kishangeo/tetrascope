/* TetraScope - 2-D diagram: drawing, zoom and pan, figure export (SVG, PNG).
 * Author: Kishan Tiwari
 *
 * OharaRender2D(U) is called once by ui.js with the state and helpers the
 * renderer shares with the rest of the workbench, and returns {draw2D, shortLabel,
 * exportOptions}.
 * U carries:
 *   O, LABELS, state, $, esc, cssVar, download, FX_COLORS, MIX_COLOR, fxMax, fxStep, mixTip,
 *   LIQ_COLORS, CURVE_STYLE, curvePressures, curveFigs, mixLegend, liqLegend, resultRows,
 *   dataTag, dataColor, dataShape, dataOrder, dataGroup, dotR, legendHTML, ring2D, diagramName, phaseName, subs */
(function (root) {
"use strict";
root.OharaRender2D = function (U) {
var phaseName = U.phaseName, subs = U.subs, O = U.O, LABELS = U.LABELS, state = U.state, $ = U.$, esc = U.esc, cssVar = U.cssVar,
    download = U.download, FX_COLORS = U.FX_COLORS, MIX_COLOR = U.MIX_COLOR, fxMax = U.fxMax,
    fxStep = U.fxStep, mixTip = U.mixTip, LIQ_COLORS = U.LIQ_COLORS, CURVE_STYLE = U.CURVE_STYLE,
    curvePressures = U.curvePressures, curveFigs = U.curveFigs, mixLegend = U.mixLegend,
    liqLegend = U.liqLegend, resultRows = U.resultRows, dataTag = U.dataTag, dataColor = U.dataColor,
    legendHTML = U.legendHTML, ring2D = U.ring2D;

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
/* zoom so that the sample and the dataset fill the view; draw2D knows where the points are */
function fit2d() { state.view2d.fit = true; draw2D(); }
/* the part of the line a-b inside the box, or null */
function clipLine(a, b, box) {
  var t0 = 0, t1 = 1, dx = b[0] - a[0], dy = b[1] - a[1];
  var ok = [[-dx, a[0] - box.x0], [dx, box.x1 - a[0]], [-dy, a[1] - box.y0], [dy, box.y1 - a[1]]].every(function (e) {
    if (Math.abs(e[0]) < 1e-9) return e[1] >= 0;
    var r = e[1] / e[0]; if (e[0] < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
    return t0 < t1;
  });
  return ok ? [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]] : null;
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
      pinch = null;
      var k = Object.keys(touches)[0];            // the finger left on the screen pans on, if zoomed
      if (k !== undefined && state.view2d.z > 1) {
        var t = touches[k], at = { clientX: t.x, clientY: t.y };
        drag = { id: +k, last: svgPoint(at), x: t.x, y: t.y, moved: true };
        wrap.classList.add("panning");
      }
      return;
    }
    if (drag && drag.moved && e.type === "pointerup") {   // the click, if any, follows in the same task
      swallow = true; setTimeout(function () { swallow = false; }, 0);
    }
    drag = null; wrap.classList.remove("panning");
  }
  wrap.addEventListener("pointerup", end);
  wrap.addEventListener("pointercancel", end);
  wrap.addEventListener("click", function (e) { if (swallow) { swallow = false; e.stopPropagation(); } }, true);   // a drag is not a click
  /* a touch screen cannot hover, so a tap shows the name (the SVG <title>) of
     the mark under the finger, or of the nearest point within a fingertip */
  var lastPointer = "mouse";
  wrap.addEventListener("pointerdown", function (e) { lastPointer = e.pointerType; }, true);
  wrap.addEventListener("click", function (e) {
    var tip = $("tip2d"); tip.classList.add("hidden");
    if (lastPointer !== "touch") return;   // a mouse has the native tooltip
    var el = e.target.closest && e.target.closest("svg *"), best = null, bd = 24;
    if (!(el && el.querySelector(":scope > title"))) {
      el = null;
      wrap.querySelectorAll("circle, polygon, ellipse").forEach(function (c) {
        if (!c.querySelector(":scope > title")) return;
        var r = c.getBoundingClientRect(), d = Math.hypot(r.left + r.width / 2 - e.clientX, r.top + r.height / 2 - e.clientY);
        if (d < bd) { bd = d; best = c; }
      });
      el = best;
    }
    if (!el) return;
    var box = wrap.parentNode.getBoundingClientRect();
    tip.textContent = el.querySelector(":scope > title").textContent;
    tip.classList.remove("hidden");
    tip.style.left = Math.max(0, Math.min(e.clientX - box.left, box.width - tip.offsetWidth - 10)) + "px";   // stays inside on a phone
    tip.style.top = (e.clientY - box.top) + "px";
  });
  wrap.addEventListener("keydown", function (e) {
    var k = e.key, st = e.shiftKey ? 120 : 40;
    if (k === "+" || k === "=") zoom2d(1.25);
    else if (k === "-" || k === "_") zoom2d(1 / 1.25);
    else if (k === "f" || k === "F") fit2d();
    else if (k === "0" || k === "r" || k === "R") { state.view2d.z = 1; draw2D(); }
    else if (state.view2d.z > 1 && k.indexOf("Arrow") === 0)
      pan2d(k === "ArrowLeft" ? st : k === "ArrowRight" ? -st : 0, k === "ArrowUp" ? st : k === "ArrowDown" ? -st : 0);
    else return;
    e.preventDefault();
  });
  $("z2in").addEventListener("click", function () { zoom2d(1.25); });
  $("z2out").addEventListener("click", function () { zoom2d(1 / 1.25); });
  $("z2fit").addEventListener("click", fit2d);
  $("z2reset").addEventListener("click", function () { state.view2d.z = 1; draw2D(); });
})();

// -------------------------------------------------------------------- 2-D
var SVG_W = 640, SVG_H = 650, PAD = 74, TOP = 96;
/* On a narrow screen the 640-unit diagram is drawn at about half size, which
   leaves 5 px labels; text is scaled up there (labels are placed at that size,
   so they still avoid each other). Exported figures always use FS = 1. */
var MAX_LABELLED = 300;       // more names than this overlap anyway, and placing them takes seconds
var SCREEN_FACE = "Segoe UI, Arial, sans-serif", FACES = { arial: "Arial, Helvetica, sans-serif", times: "'Times New Roman', Times, serif" }, face = SCREEN_FACE;
var FS = 1, exporting = false, exportFS = 1, fsTimer = null;
window.addEventListener("resize", function () { clearTimeout(fsTimer); fsTimer = setTimeout(draw2D, 200); });  // e.g. a phone turned sideways
function draw2D() {
  var wrap = $("svgwrap"), spec = state.spec;
  $("tip2d").classList.add("hidden");
  if (!spec) { wrap.innerHTML = ""; return; }
  // drawn while its tab is hidden too, so fall back to the width of the pane it will show in
  var ww = wrap.clientWidth || ((wrap.closest(".pane") || wrap).clientWidth - 40);
  FS = exporting ? exportFS : ww <= 0 ? 1 : Math.min(2.2, Math.max(1, 1.15 * SVG_W / ww));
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
  if (V.fit) {
    V.fit = false;
    var all = [state.sRes].concat(state.dataRes.map(function (d) { return d.res; })).filter(Boolean), inside = all.filter(function (r) { return !negative(r); });
    var q = (inside.length ? inside : all)        // a point beyond the edge must not keep the others small
      .map(function (r) { return [PAD + r.xy[0] * side, baseY - (binary ? 0 : r.xy[1]) * side]; })
      .filter(function (p) { return p[0] >= bounds.x0 && p[0] <= bounds.x1 && p[1] >= bounds.y0 && p[1] <= bounds.y1; });
    if (q.length) {
      var lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
      q.forEach(function (p) { [0, 1].forEach(function (i) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]); }); });
      V.z = Math.min(8, Math.max(1, 0.8 * Math.min((bounds.x1 - bounds.x0) / Math.max(1, hi[0] - lo[0]), (bounds.y1 - bounds.y0) / Math.max(1, hi[1] - lo[1]))));
      V.c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
    }
  }
  if (!V.c || V.z === 1) V.c = V.C.slice();
  var ymin = binary ? baseY : baseY - Math.sqrt(3) / 2 * side;
  V.c = [Math.min(PAD + side, Math.max(PAD, V.c[0])), Math.min(baseY, Math.max(ymin, V.c[1]))];
  var Z = V.z;
  function P(x, y) {
    var px = PAD + x * side, py = baseY - y * side;
    return Z === 1 ? [px, py] : [V.C[0] + Z * (px - V.c[0]), V.C[1] + Z * (py - V.c[1])];
  }
  var s = [], reserved = [], items = [], offDiagram = [], ticks = [], markers = [], beyond = [];
  /* a negative component puts the point past an edge of the diagram (it lies outside the
     volume the projection covers); such points are drawn hollow and named in the caption */
  function negative(res) { return Object.keys(res.components).some(function (k) { return res.components[k] < -1e-6; }); }
  /* named layers (Inkscape and Illustrator open them as layers) */
  var layerOpen = false;
  function layer(id, name) {
    s.push((layerOpen ? '</g>' : '') + '<g id="layer-' + id + '" inkscape:groupmode="layer" inkscape:label="' + name + '">');
    layerOpen = true;
  }
  function inView(p) { return p[0] >= bounds.x0 && p[0] <= bounds.x1 && p[1] >= bounds.y0 && p[1] <= bounds.y1; }
  function txt(x, y, t, anchor, size, fill, weight) {
    var px = +(size * FS).toFixed(1), at = '<text x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" text-anchor="' + anchor + '" font-size="' + px + '"' + (weight ? ' font-weight="' + weight + '"' : ""),
      halo = ' stroke="' + panel + '" stroke-width="3" stroke-linejoin="round"';
    if (!exporting) return at + ' fill="' + fill + '"' + halo + ' paint-order="stroke">' + esc(t) + '</text>';
    // Word, Illustrator and others ignore paint-order and would paint the outline over the letters: in a file it is a text of its own, below
    t = lowered(esc(t), px);
    return '<g>' + at + ' fill="' + panel + '"' + halo + '>' + t + '</text>' + at + ' fill="' + fill + '">' + t + '</text></g>';
  }
  function ln(a, b, c, w, dash, op) {
    return '<line x1="' + a[0].toFixed(1) + '" y1="' + a[1].toFixed(1) + '" x2="' + b[0].toFixed(1) + '" y2="' + b[1].toFixed(1)
      + '" stroke="' + c + '" stroke-width="' + w + '"' + (dash ? ' stroke-dasharray="' + dash + '"' : "")
      + (op ? ' stroke-opacity="' + op + '"' : "") + '/>';
  }
  function mix(a, b, f) { return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; }

  s.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + SVG_W + ' ' + H + '" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" font-family="' + face + '" role="img" aria-label="' + esc(spec.title || "projection") + '">');
  s.push('<rect class="bg" width="100%" height="100%" fill="' + panel + '"/>');
  // title block: grows less than the labels, so its three lines still fit above the apex;
  // a line too long for the width is set smaller rather than cut off at the edges
  var k = Math.min(FS, 1.6), hf = k / FS, hy = FS > 1.45 ? [24, 45, 63] : FS > 1 ? [26, 48, 67] : [30, 50, 67];
  function head(y, t, size, col, w) {
    t = subs(t); size *= hf; size = Math.min(size, size * (SVG_W - 24) / Math.max(1, measureText(t, size, w)));
    s.push(txt(SVG_W / 2, y, t, "middle", size, col, w).replace(/^<\w+/, '$& class="hd"'));
  }
  head(hy[0], spec.title || "", 15, ink, 600);
  head(hy[1], "Projected from " + spec.points.join(" + ") + " · weight per cent", 12, muted);
  if (spec.source) head(hy[2], spec.source, 11, muted);
  reserved.push({ x0: 0, y0: 0, x1: SVG_W, y1: 76 });
  if (Z > 1) s.push('<defs><clipPath id="clip2d"><rect x="' + bounds.x0 + '" y="' + bounds.y0 + '" width="' + (bounds.x1 - bounds.x0)
    + '" height="' + (bounds.y1 - bounds.y0) + '"/></clipPath></defs><g clip-path="url(#clip2d)">');
  layer("frame", "Frame");
  // zoomed in, the scale gets finer and the grid lines are named where they leave the view
  var step = Z < 2 ? 10 : Z < 4 ? 5 : 2, every = Z < 2 ? 20 : step, inset = null;

  var vertexPts;
  if (binary) {
    var a = P(0, 0), b = P(1, 0);
    vertexPts = [a, b];
    s.push(ln(a, b, ink, 1.6));
    for (var i = 0; i <= 100; i += step) {
      var p = P(i / 100, 0);
      s.push(ln(p, [p[0], p[1] + 6], ink, 1));
      if (i % every === 0) ticks.push({ x: p[0], y: p[1] + 19, t: String(i), anchor: "middle" });
    }
    s.push(txt(a[0], a[1] - 16, subs(spec.basis[0]), "middle", 14, ink, 600));
    s.push(txt(b[0], b[1] - 16, subs(spec.basis[1]), "middle", 14, ink, 600));
    s.push(txt(SVG_W / 2, a[1] + 42, subs("wt % " + spec.basis[1] + " (of " + spec.basis[0] + " + " + spec.basis[1] + ")"), "middle", 11, muted));
    reserved.push({ x0: 0, y0: a[1] + 2, x1: SVG_W, y1: H });   // labels stay above the axis, clear of the ticks and caption
    // the strip just above the axis: a label there sits on the line and among the leaders
    reserved.push({ x0: a[0], y0: a[1] - 12 * FS, x1: b[0], y1: a[1] + 2 });
    [a, b].forEach(function (v, j) {           // the end labels, at the size they are drawn
      var hw = measureText(subs(spec.basis[j]), 14, 600) / 2 + 4;
      reserved.push({ x0: v[0] - hw, y0: v[1] - 18 - 14 * FS, x1: v[0] + hw, y1: v[1] - 10 });
    });
  } else {
    var v0 = P(0, 0), v1 = P(1, 0), v2 = P(0.5, Math.sqrt(3) / 2);
    vertexPts = [v0, v1, v2];
    var gridNames = [];
    for (var g = step; g < 100; g += step) {
      var f = g / 100;
      // constant third, first and second vertex; each named at its left, lower and upper end
      [[mix(v0, v2, f), mix(v1, v2, f), 2, g], [mix(v0, v2, f), mix(v0, v1, f), 0, 100 - g], [mix(v1, v2, f), mix(v1, v0, f), 1, 100 - g]].forEach(function (l) {
        s.push(ln(l[0], l[1], line, 0.8, "2,3", 0.9));
        if (Z < 1.5) return;
        var c = clipLine(l[0], l[1], bounds); if (!c) return;
        var e = l[2] === 0 ? c[1] : c[0], atL = e[0] < bounds.x0 + 1, atR = e[0] > bounds.x1 - 1, atT = e[1] < bounds.y0 + 1, atB = e[1] > bounds.y1 - 1;
        if (!(atL || atR || atT || atB)) return;        // it ends on an edge of the triangle, which has its own ticks
        var t = subs(spec.basis[l[2]]) + " " + l[3], w = measureText(t, 9.5) + 4, h = 11 * FS;
        var x = Math.min(bounds.x1 - w - 2, Math.max(bounds.x0 + 4, atL ? e[0] : atR ? e[0] - w : e[0] - w / 2));
        var y = atT ? e[1] + h + 1 : atB ? e[1] - 4 : e[1] - 3;
        if (y - h < bounds.y0 || y > bounds.y1 - 2) return;      // cut off by the edge of the view
        gridNames.push({ x0: x - 2, y0: y - h, x1: x + w, y1: y + 3, x: x, y: y, t: t });
      });
    }
    s.push('<polygon points="' + [v0, v1, v2].map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" ")
      + '" fill="none" stroke="' + ink + '" stroke-width="1.6" stroke-linejoin="round"/>');
    // exterior ticks every 10 %, labelled every 20 %, along all three edges;
    // each edge is read as the percentage of the vertex it runs towards
    var edges = [[v0, v1, [0, 1]], [v1, v2, [0.866, -0.5]], [v2, v0, [-0.866, -0.5]]];
    edges.forEach(function (e) {
      for (var t = step; t < 100; t += step) {
        var q = mix(e[0], e[1], t / 100), n = e[2];
        s.push(ln(q, [q[0] + n[0] * 6, q[1] + n[1] * 6], ink, 1));
        if (t % every === 0) ticks.push({ x: q[0] + n[0] * 17, y: q[1] + n[1] * 17 + 3.5, t: String(t),
                                      anchor: n[0] > 0.1 ? "start" : n[0] < -0.1 ? "end" : "middle" });
      }
    });
    if (Z >= 1.5) {
      // where in the triangle the view is: in the corner with the fewest points
      var iw = 92, ih = iw * 0.866 + 14, dots = [state.sRes].concat(state.dataRes.map(function (d) { return d.res; })).filter(Boolean).map(function (r) { return P(r.xy[0], r.xy[1]); });
      inset = [[0, 0], [1, 0], [0, 1], [1, 1]].map(function (c) {
        var b = { x0: c[0] ? bounds.x1 - iw - 12 : bounds.x0 + 12, y0: c[1] ? bounds.y1 - ih - 22 * FS : bounds.y0 + 20 * FS }; b.x1 = b.x0 + iw; b.y1 = b.y0 + ih;
        b.n = dots.filter(function (d) { return d[0] > b.x0 - 8 && d[0] < b.x1 + 8 && d[1] > b.y0 - 8 && d[1] < b.y1 + 8; }).length;
        return b;
      }).sort(function (a, b) { return a.n - b.n; })[0];
      if (inset.n) inset = null; else reserved.push(inset);
      gridNames.forEach(function (g, i) {              // where two would touch, the first stays
        if ((inset && LABELS.overlaps(g, inset)) || dots.some(function (d) { return LABELS.overlaps(g, { x0: d[0] - 6, y0: d[1] - 6, x1: d[0] + 6, y1: d[1] + 6 }); }) || gridNames.some(function (o, j) { return j < i && o.on && LABELS.overlaps(o, g); })) return;
        g.on = true; s.push(txt(g.x, g.y, g.t, "start", 9.5, muted)); reserved.push(g);
      });
    }
    // outside the corners, but never past the edge of the drawing (large text on phones and small figures)
    var c0 = v0[0] - 10, c1 = v1[0] + 10;
    if (Z === 1) {
      c0 = Math.max(c0, measureText(subs(spec.basis[0]), 14, 600) + 4);
      c1 = Math.min(c1, SVG_W - measureText(subs(spec.basis[1]), 14, 600) - 4);
    }
    s.push(txt(c0, v0[1] + 34, subs(spec.basis[0]), "end", 14, ink, 600));
    s.push(txt(c1, v1[1] + 34, subs(spec.basis[1]), "start", 14, ink, 600));
    s.push(txt(v2[0], v2[1] - 14, subs(spec.basis[2]), "middle", 14, ink, 600));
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
      + esc(phaseName(spec.space, k)) + '</title></circle>');
    if (!atVertex && !dup) items.push({ x: p[0], y: p[1], text: subs(k), size: 10.5, r: 3, priority: 1, fill: cRef });
    else reserved.push({ x0: p[0] - 4, y0: p[1] - 4, x1: p[0] + 4, y1: p[1] + 4 });
  });

  var wanted = $("showDataLabels").checked, showDataLabels = wanted && state.dataRes.filter(function (d) {
    return d.res && inView(binary ? P(d.res.xy[0], 0) : P(d.res.xy[0], d.res.xy[1])); }).length <= MAX_LABELLED;
  layer("data", "Data");
  var R = U.dotR(), inGroup = null;         // each group of a text column is an object of its own in the figure
  U.dataOrder().forEach(function (di) {
    var d = state.dataRes[di];
    if (!d.res) return;
    var p = binary ? P(d.res.xy[0], 0) : P(d.res.xy[0], d.res.xy[1]);
    if (!inView(p)) { offDiagram.push(d.label); return; }
    var col = dataColor(d);
    var g = U.dataGroup(d);
    if (g !== inGroup) { s.push((inGroup === null ? "" : "</g>") + (g === null ? "" : '<g id="data-' + esc(g.replace(/[^\wÀ-ɏ-]+/g, "_")) + '" inkscape:label="' + esc(g) + '">')); inGroup = g; }
    markers.push({ x: p[0], y: p[1], r: R });
    var tag = dataTag(d), out = negative(d.res);
    if (out) beyond.push(d.label);
    var shape = U.dataShape(d), tagName = shape ? "path" : "circle";
    s.push('<' + tagName + ' data-i="' + di + (shape ? '" data-x="' + p[0].toFixed(1) + '" data-y="' + p[1].toFixed(1) + '" stroke-linejoin="round" d="' + window.OharaColors.path(shape, p[0], p[1], R)
      : '" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="' + R) + '" fill="' + (out ? panel : esc(col))
      + '" fill-opacity="0.85" stroke="' + (out ? esc(col) : panel) + '" stroke-width="' + (out ? 1.8 : 0.8) + '"><title>' + esc(d.label + (tag ? " [" + tag + "]" : "") + ": "
      + Object.keys(d.res.components).map(function (k) { return k + " " + d.res.components[k].toFixed(1); }).join(", ")) + '</title></' + tagName + '>');
    if (showDataLabels) items.push({ x: p[0], y: p[1], text: shortLabel(d.label), size: 10, r: R, priority: 2, fill: col });
    else reserved.push({ x0: p[0] - R - 1, y0: p[1] - R - 1, x1: p[0] + R + 1, y1: p[1] + R + 1 });
  });
  if (inGroup !== null) s.push("</g>");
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
  if (state.sRes) {
    var sp = binary ? P(state.res.xy[0], 0) : P(state.res.xy[0], state.res.xy[1]);
    if (negative(state.res)) beyond.unshift(state.comp.label + " (sample)");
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
  items.forEach(function (it) { it.size = (it.size || 11) * FS; });
  LABELS.place(items, reserved, bounds, { measure: function (t, size, w) { return measureText(t, size / FS, w); }, segments: segs });
  layer("labels", "Labels");
  items.forEach(function (it) {
    if (!it.placed) return;
    if (it.leader) {
      var bx = Math.min(Math.max(it.x, it.box.x0), it.box.x1), by = Math.min(Math.max(it.y, it.box.y0), it.box.y1);
      s.push('<g class="plabel">' + ln([it.x, it.y], [bx, by], it.fill, 0.8) + '</g>');
    }
    s.push('<g class="plabel">' + txt(it.lx, it.ly, it.text, "start", it.size / FS, it.fill, it.weight) + '</g>');
  });
  if (Z >= 1.5) {
    layer("view", "View");
    var box = function (b, extra) { return '<rect x="' + b.x0.toFixed(1) + '" y="' + b.y0.toFixed(1) + '" width="' + (b.x1 - b.x0).toFixed(1) + '" height="' + (b.y1 - b.y0).toFixed(1) + '" ' + extra + '/>'; };
    s.push(box({ x0: bounds.x0 + 0.5, y0: bounds.y0 + 0.5, x1: bounds.x1 - 0.5, y1: bounds.y1 - 0.5 }, 'fill="none" stroke="' + muted + '" stroke-width="1"'));
    if (inset) {
      var sc = (inset.x1 - inset.x0 - 12) / side, ix = inset.x0 + 6, iy = inset.y1 - 7,
        I = function (x, y) { return [ix + (x - PAD) * sc, iy + (y - baseY) * sc]; },
        a0 = I(V.c[0] + (bounds.x0 - V.C[0]) / Z, V.c[1] + (bounds.y0 - V.C[1]) / Z), a1 = I(V.c[0] + (bounds.x1 - V.C[0]) / Z, V.c[1] + (bounds.y1 - V.C[1]) / Z);
      s.push(box(inset, 'rx="4" fill="' + panel + '" stroke="' + line + '"'));
      s.push('<path d="M' + [I(PAD, baseY), I(PAD + side, baseY), I(PAD + side / 2, baseY - side * Math.sqrt(3) / 2)].map(function (p) { return p[0].toFixed(1) + " " + p[1].toFixed(1); }).join("L") + 'Z" fill="none" stroke="' + ink + '" stroke-linejoin="round"/>');
      s.push(box({ x0: Math.max(inset.x0 + 1, a0[0]), y0: Math.max(inset.y0 + 1, a0[1]), x1: Math.min(inset.x1 - 1, a1[0]), y1: Math.min(inset.y1 - 1, a1[1]) },
        'fill="' + cSample + '" fill-opacity="0.18" stroke="' + cSample + '"'));
    }
  }
  s.push('</g>' + (Z > 1 ? '</g>' : '') + '</svg>');
  wrap.innerHTML = s.join("");
  ring2D();
  $("z2out").disabled = $("z2reset").disabled = Z === 1;
  wrap.classList.toggle("zoomed", Z > 1);      // touch drags pan the diagram instead of scrolling the page
  $("legend2d").innerHTML = legendHTML(true) + liqLegend()
    + (state.curves && state.curves.match.length ? '<span><span class="sw" style="background:var(--ink);opacity:.75"></span>O&rsquo;Hara (1968) boundaries, ' + esc(curvePressures().join(", ")) + '</span>' : "")
    + mixLegend();

  var cap = (spec.source ? spec.source + ". " : "") + "Grey points are the reference phases of the system in this projection (hover or tap for names)."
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
  if (beyond.length) cap += " " + (beyond.length === 1 ? beyond[0] + " has" : beyond.length + " points have") + " a negative component and"
    + (beyond.length === 1 ? " plots" : " plot") + " beyond the edge of the diagram, outside the volume this projection covers"
    + (beyond.length > 1 ? " (" + beyond.slice(0, 6).join(", ") + (beyond.length > 6 ? " and " + (beyond.length - 6) + " more" : "") + ")" : "")
    + (beyond.some(function (l) { return !/ \(sample\)$/.test(l); }) ? "; dataset points of this kind are drawn hollow." : ".");
  var near = state.dataRes.filter(function (d) { return d.near; }), n1 = near.length === 1;
  if (near.length) cap += " " + near.length + " dataset point" + (n1 ? " is" : "s are") + " almost the projection point itself, with less than 10 % of the composition left in the diagram"
    + " (" + near.slice(0, 3).map(function (d) { return d.label; }).join(", ") + (near.length > 3 ? " and " + (near.length - 3) + " more" : "") + "): "
    + (state.hideNear ? "left out of this diagram, its table and its CSV file."
      : (n1 ? "its position is" : "their positions are") + " mostly analytical error; choose another projection for " + (n1 ? "it" : "them") + ", or leave " + (n1 ? "it" : "them") + " out of this one.");
  var hidden = items.filter(function (i) { return !i.placed; }).length;
  if (hidden) cap += " " + hidden + " label(s) omitted to avoid overlaps; hover or tap the points.";
  if (wanted && !showDataLabels) cap += " More than " + MAX_LABELLED + " dataset points are in view, too many to label; zoom in to see their names.";
  if (Z > 1) cap += " Zoomed ×" + (Math.round(Z * 10) / 10) + " (Ctrl + wheel or + and − to zoom, drag or arrow keys to pan, 0 to reset)"
    + (offDiagram.length ? "; " + offDiagram.length + " point(s) outside the view" : "") + ".";
  else if (offDiagram.length) cap += " Outside the visible diagram: " + offDiagram.slice(0, 6).join(", ")
    + (offDiagram.length > 6 ? " and " + (offDiagram.length - 6) + " more" : "") + " (see the results table).";
  $("cap2d").innerHTML = esc(cap).replace(/\b(Fo|En|An|Wo)(\d+)\b/g, "$1<sub>$2</sub>")        // mineral formulae, not the names of samples
    .replace(/[(A-Z][A-Za-z0-9.()]*Si[\d.]*O\d|\bFe3O4\b/g, function (f) { return f.replace(/([A-Za-z)])(\d[\d.]*)/g, "$1<sub>$2</sub>"); })
    + (near.length ? ' <button type="button" class="btn ghost sm" id="nearOut">' + (state.hideNear ? (n1 ? "Plot it too" : "Plot them too") : (n1 ? "Leave it out" : "Leave them out")) + "</button>" : "");
}
var measureCtx = document.createElement("canvas").getContext("2d");
function measureText(text, size, weight) {
  measureCtx.font = (weight || 400) + " " + size * FS + "px " + face;
  return measureCtx.measureText(String(text)).width;
}
/* subscript digits as lowered ordinary ones, for figure files: Arial has no characters for them. html: escaped text */
function lowered(html, px) {
  var by = (0.2 * px).toFixed(1);
  return html.replace(/([\u2080-\u2089]+)([^\u2080-\u2089]*)/g, function (m, d, rest) {
    return '<tspan dy="' + by + '" font-size="' + (0.7 * px).toFixed(1) + '">' + d.replace(/./g, function (c) { return c.charCodeAt(0) - 0x2080; }) + '</tspan>' + (rest ? '<tspan dy="-' + by + '">' + rest + '</tspan>' : ""); });
}
function shortLabel(l) { l = String(l); return l.length > 22 ? l.slice(0, 21) + "…" : l; }

// --------------------------------------------------------------- exports
/* Figure options: physical width (journal column), PNG resolution,
   background and what to include. Exports are always drawn with the light
   palette, so a figure made in dark mode is still print-ready. */
var EXPORT_KEY = "tetrascope.exportOptions";
function exportOptions() {
  return { width: $("expWidth").value, dpi: Number($("expDpi").value), bg: $("expBg").value,
           font: $("expFont").value, title: $("expTitle").checked, labels: $("expLabels").checked, legend: $("expLegend").checked, count: $("expCount").checked };
}
function setExportOptions(saved) {
  if (!saved) return;
  [["expWidth", saved.width], ["expDpi", saved.dpi], ["expBg", saved.bg], ["expFont", saved.font]].forEach(function (x) {
    var el = $(x[0]), was = el.value; if (x[1]) el.value = String(x[1]); if (el.selectedIndex < 0) el.value = was; });
  $("expTitle").checked = saved.title !== false;
  if (typeof saved.labels === "boolean") $("expLabels").checked = saved.labels;
  if (typeof saved.legend === "boolean") $("expLegend").checked = saved.legend;
  $("expCount").checked = saved.count === true;
  storeExportOptions();
}
function storeExportOptions() { try { localStorage.setItem(EXPORT_KEY, JSON.stringify(exportOptions())); } catch (e) { /* private mode */ } }
(function () {
  var saved = null;
  try { saved = JSON.parse(localStorage.getItem(EXPORT_KEY) || "null"); } catch (e) { saved = null; }
  setExportOptions(saved);
  ["expWidth", "expDpi", "expBg", "expFont", "expTitle", "expLabels", "expLegend", "expCount"].forEach(function (id) {
    $(id).addEventListener("change", storeExportOptions);
  });
})();
/* Returns {svg: string, w, h (viewBox units), mm (width or null)} or null. */
function exportFigure(o) {
  if (!state.spec) return null;
  var root = document.documentElement, prev = root.getAttribute("data-theme"), legend = [];
  root.setAttribute("data-theme", "light");
  var mm = o.width === "screen" ? null : Number(o.width);
  /* printed at mm wide, one viewBox unit is mm / SVG_W millimetres; enlarge the text so the
     smallest (9.5-unit tick numbers) is at least MIN_PT in print (journals ask for 6-7 pt) */
  var MIN_PT = 6, ptPerUnit = mm ? mm / SVG_W / (25.4 / 72) : 0;
  exportFS = mm ? Math.min(2.2, Math.max(1, MIN_PT / (9.5 * ptPerUnit))) : 1;
  try {
    exporting = true; face = FACES[o.font]; draw2D();
    if (o.legend) Array.prototype.forEach.call($("legend2d").querySelectorAll(":not(.off) > .sw, .lgtitle"), function (sw) {
      if (sw.classList.contains("lgtitle")) legend.push({ c: null, t: sw.textContent.trim() });
      else legend.push({ c: getComputedStyle(sw).backgroundColor, shape: sw.dataset.shape, t: sw.parentNode.textContent.trim(), grouped: sw.parentNode.classList.contains("lgin") });
    });
    var svg = document.querySelector("#svgwrap svg"), bottom = 0, top = Infinity, hdBot = 0;
    svg = svg ? svg.cloneNode(true) : null;
    /* lowest drawn element (ignoring the background), so the figure does not carry the
       empty band the screen keeps for labels pushed below the diagram; measured in an
       off-screen box because the 2-D panel may be hidden behind another tab */
    if (svg) {
      var probe = document.createElement("div");
      probe.style.cssText = "position:fixed;left:-10000px;top:0;width:" + SVG_W + "px;visibility:hidden";
      probe.appendChild(svg); document.body.appendChild(probe);
      Array.prototype.forEach.call(svg.querySelectorAll("text, line, circle, ellipse, path, polygon, polyline"), function (el) {
        if (o.labels || !el.closest(".plabel")) {
          var b = el.getBBox(); if (!b.width && !b.height) return;
          if (el.closest(".hd")) { hdBot = Math.max(hdBot, b.y + b.height); return; }
          bottom = Math.max(bottom, b.y + b.height); top = Math.min(top, b.y);
        }
      });
      probe.remove(); probe.removeChild(svg);
    }
  } finally {
    exporting = false; face = SCREEN_FACE;
    if (prev === null) root.removeAttribute("data-theme"); else root.setAttribute("data-theme", prev);
    draw2D();
  }
  if (!svg) return null;
  var vb = svg.viewBox.baseVal, w = vb.width, h = vb.height;
  /* a binary diagram sits low on screen to leave room for stacked labels; in a figure the
     unused part of that room is closed up so the axis follows the title block */
  var lift = hdBot > 0 && top < Infinity ? top - hdBot - 18 * exportFS : 0, view = svg.querySelector("#clip2d rect");
  if (!o.title) {                            // the diagram, or the frame of a zoomed one, moves up to the edge
    Array.prototype.forEach.call(svg.querySelectorAll(".hd"), function (el) { el.remove(); });
    if (view) { top = +view.getAttribute("y"); bottom = top + +view.getAttribute("height"); }
    lift = top - 8;
  }
  if (lift > 0) {
    Array.prototype.forEach.call(svg.children, function (el) {
      if (el.tagName !== "defs" && !el.classList.contains("bg") && !el.classList.contains("hd")) el.setAttribute("transform", "translate(0 " + (-lift).toFixed(1) + ")");
    });
    bottom -= lift;
  }
  if (bottom > 0 && bottom + 10 < h) {
    h = Math.ceil(bottom + 10); svg.setAttribute("viewBox", "0 0 " + w + " " + h);
    var bgr = svg.querySelector("rect.bg"); if (bgr) bgr.setAttribute("height", h);
  }
  if (!o.labels) Array.prototype.forEach.call(svg.querySelectorAll(".plabel"), function (g) { g.remove(); });
  var ring = svg.querySelector("#hlring"); if (ring) ring.remove();     // the on-screen selection is not part of a figure
  var bg = svg.querySelector("rect.bg");
  if (bg) { if (o.bg === "transparent") bg.remove(); else bg.setAttribute("fill", "#ffffff"); }
  if (legend.length) {
    var NS = "http://www.w3.org/2000/svg", k = exportFS, per = k > 1.4 ? 2 : 3, colW = (w - 40) / per, rowH = 20 * k, y0 = h + 4;
    var g = document.createElementNS(NS, "g");
    g.setAttribute("id", "layer-legend"); g.setAttribute("inkscape:groupmode", "layer"); g.setAttribute("inkscape:label", "Legend");
    g.setAttribute("font-size", +(12 * k).toFixed(1)); g.setAttribute("fill", "#334155");
    /* a heading gets its own row, its entries follow beneath it, and the next ungrouped
       entry starts a fresh row; an entry too long for one column takes two or three */
    var row = 0, col = 0, inGroup = false;
    function newRow() { if (col > 0) { row++; col = 0; } }
    measureCtx.font = 12 * k + "px " + FACES[o.font];
    legend.forEach(function (it) {
      var span = it.c ? Math.min(per, Math.ceil((15 * k + measureCtx.measureText(it.t).width + 8) / colW)) : per;
      if (!it.c || (inGroup && !it.grouped)) newRow();
      if (col + span > per) newRow();
      inGroup = !it.c || !!it.grouped;
      var x = 20 + col * colW, y = y0 + row * rowH;
      col += span; if (col >= per) newRow();
      var r = document.createElementNS(NS, it.shape === undefined ? "rect" : "path");
      if (it.shape !== undefined) r.setAttribute("d", window.OharaColors.path(+it.shape, x + 5 * k, y + 9 * k, 4.8 * k));
      else r.setAttribute("x", x); if (it.shape === undefined) { r.setAttribute("y", y + 4 * k); r.setAttribute("width", 10 * k); r.setAttribute("height", 10 * k); r.setAttribute("rx", 2); }
      r.setAttribute("fill", it.c);
      var t = document.createElementNS(NS, "text");
      t.setAttribute("x", it.c ? x + 15 * k : x); t.setAttribute("y", y + 13 * k); t.innerHTML = lowered(esc(it.t), 12 * k);
      if (it.c) g.appendChild(r); else t.setAttribute("font-weight", "600");
      g.appendChild(t);
    });
    svg.appendChild(g);
    h = y0 + (row + (col > 0 ? 1 : 0)) * rowH + 6 * k;
    svg.setAttribute("viewBox", "0 0 " + w + " " + h);
    if (bg) bg.setAttribute("height", h);
  }
  if (mm) { svg.setAttribute("width", mm + "mm"); svg.setAttribute("height", (mm * h / w).toFixed(2) + "mm"); }
  else { svg.setAttribute("width", w); svg.setAttribute("height", h); }
  return { svg: new XMLSerializer().serializeToString(svg), w: w, h: h, mm: mm };
}
var pngWithDpi = window.OharaPNG.withDpi;
function figureName(ext) {
  var o = exportOptions();
  return "tetrascope_" + U.diagramName() + (o.width === "screen" ? "" : "_" + o.width + "mm") + (ext === "png" ? "_" + o.dpi + "dpi" : "") + "." + ext;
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

return { draw2D: draw2D, shortLabel: shortLabel, exportOptions: exportOptions, setExportOptions: setExportOptions };
};
})(this);
