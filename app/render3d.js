/* TetraScope - 3-D tetrahedron view: drawing, rotation, picking.
 * Author: Kishan Tiwari
 *
 * OharaRender3D(U) is called once by ui.js with the state and helpers the
 * renderer shares with the rest of the workbench, and returns {draw3D, resize}.
 * U carries:
 *   O, LABELS, state, $, cssVar, FX_COLORS, MIX_COLOR, mixTip, LIQ_COLORS, mixLegend,
 *   liqLegend, dataTag, dataColor, dataShape, dataOrder, dotR, legendHTML, hlIndex, setHover, togglePin, download, exportOptions, phaseName, subs */
(function (root) {
"use strict";
root.OharaRender3D = function (U) {
var O = U.O, LABELS = U.LABELS, state = U.state, $ = U.$, cssVar = U.cssVar, FX_COLORS = U.FX_COLORS,
    MIX_COLOR = U.MIX_COLOR, mixTip = U.mixTip, LIQ_COLORS = U.LIQ_COLORS, mixLegend = U.mixLegend,
    liqLegend = U.liqLegend, dataTag = U.dataTag, dataColor = U.dataColor, legendHTML = U.legendHTML,
    hlIndex = U.hlIndex, setHover = U.setHover, togglePin = U.togglePin, phaseName = U.phaseName, subs = U.subs;

// -------------------------------------------------------------------- 3-D
var cv = $("cv"), ctx = cv.getContext("2d");
var DEFAULT_ROT = { x: -0.45, y: 0.7 }, CENTRE = [0.5, 0.29, 0.2], EYE = 3.2;
state.zoom = 1;
var side = 0;                               // where the sample's label sits: an index into SIDES
var SIDES = [[9, -8], [9, 19], [-9, -8], [-9, 19]];      // right or left of the point, above or below it
var legend3 = "";
var pivot = null;                           // after Fit: { p, space }, the point the view turns and zooms about
/* while a figure is saved: { w, h, labels } of the drawing, which then goes to another canvas */
var fig = null;
var hits3d = [], inset = [0, 0], FONT = "sans-serif";
/* the drawing is centred in the band left free by the two floating control
   bars, so the tetrahedron never sits under them on a short or narrow stage */
function hudInsets() {
  var c = cv.getBoundingClientRect(), t = cv.parentNode.querySelector(".hud.tr"), b = cv.parentNode.querySelector(".hud.bl");
  return [t ? Math.max(0, t.getBoundingClientRect().bottom - c.top) : 0, b ? Math.max(0, c.bottom - b.getBoundingClientRect().top) : 0];
}
function resize() {
  var r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  if (!r.width) return;
  inset = hudInsets(); FONT = getComputedStyle(cv).fontFamily || FONT;
  cv.width = r.width * dpr; cv.height = r.height * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); draw3D();
}
window.addEventListener("resize", function () { resize(); });
/* what the projection of every point shares; set at the start of each drawing */
var view = null;
function setView(w, h) {
  var free = h - inset[0] - inset[1];
  view = { cx: Math.cos(state.rotX), sx: Math.sin(state.rotX), cy: Math.cos(state.rotY), sy: Math.sin(state.rotY),
           sc: (fig ? Math.min(w, h) * 0.82 : Math.min(w * 0.62, h * 0.62, free * 0.75)) * state.zoom, x: w / 2, y: inset[0] + free / 2 };
}
function rot(p) {
  var cx = view.cx, sx = view.sx, cy = view.cy, sy = view.sy;
  var o = pivot ? pivot.p : CENTRE, x = p[0] - o[0], y = p[1] - o[1], z = p[2] - o[2];
  var x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
  return [x1, y * cx - z1 * sx, y * sx + z1 * cx];
}
function proj3(p) {
  var r = rot(p), d = view.sc * EYE / (EYE - r[2]);
  return [view.x + r[0] * d, view.y - r[1] * d];
}
/* text with a halo in the panel colour, so labels stay legible over edges and planes */
function label(t, x, y) {
  ctx.save(); ctx.strokeStyle = cssVar("--panel"); ctx.lineWidth = 3; ctx.lineJoin = "round";
  ctx.strokeText(t, x, y); ctx.restore(); ctx.fillText(t, x, y);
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
  var w = fig ? fig.w : cv.clientWidth, h = fig ? fig.h : cv.clientHeight, names = !fig || fig.labels;
  if (!w) return;
  ctx.clearRect(0, 0, w, h);
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();      // a zoomed figure must not run over its legend
  hits3d = [];
  if (pivot && pivot.space !== state.space) { pivot = null; state.zoom = 1; }
  setView(w, h);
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
  ctx.font = "600 14px " + FONT; ctx.fillStyle = ink;
  var cen = proj3(CENTRE), placed3 = [];
  V.forEach(function (v, i) {
    var p = proj3(v), dx = p[0] - cen[0], dy = p[1] - cen[1], n = Math.hypot(dx, dy) || 1,
      lx = p[0] + dx / n * 16, ly = p[1] + dy / n * 16;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    label(labels[i], lx, ly);
    placed3.push({ x0: lx - 8, y0: ly - 9, x1: lx + 8, y1: ly + 9 });
  });
  ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
  /* the sample's own label is drawn last but claims its place first, so
     reference-phase names give way to it rather than sit under it */
  var sxyz = state.sRep && (space === "cmas" ? state.rep.xyzCmas : state.rep.xyzBasalt);
  if (sxyz && names) {
    var s0 = proj3(sxyz); ctx.font = "600 12px " + FONT;
    var sw = ctx.measureText(state.comp.label).width, at = SIDES.map(function (o) {      // kept inside the left and right edges
      return [Math.max(4, Math.min(w - 4 - sw, o[0] > 0 ? s0[0] + o[0] : s0[0] + o[0] - sw)), s0[1] + o[1]]; });
    if (!drag && !$("spin").checked) {       // over as few points as possible; it stays put while the view turns
      var dots3 = state.dataRes.filter(function (d) { return !d.off; }).map(function (d) { var x = space === "cmas" ? d.rep.xyzCmas : d.rep.xyzBasalt; return x && proj3(x); }).filter(Boolean);
      var phases = Object.keys(space === "cmas" ? O.CMAS_ENDMEMBERS : O.BASALT_ENDMEMBERS).map(function (k) { return O.tetraXYZ(O.vec(space, k)); }).filter(Boolean).map(proj3);
      var cost = at.map(function (a) {
        var b = { x0: a[0] - 8, y0: a[1] - 17, x1: a[0] + sw + 8, y1: a[1] + 9 };
        var under = function (d) { return d[0] > b.x0 && d[0] < b.x1 && d[1] > b.y0 && d[1] < b.y1; };
        return dots3.filter(under).length + phases.filter(under).length / 2
          + (placed3.some(function (o) { return LABELS.overlaps(o, b); }) ? 3 : 0);
      });
      side = cost.indexOf(Math.min.apply(null, cost));
    }
    var lab = at[side];
    placed3.push({ x0: Math.min(lab[0] - 4, s0[0] - 7), y0: Math.min(lab[1] - 13, s0[1] - 7), x1: Math.max(lab[0] + sw + 4, s0[0] + 7), y1: Math.max(lab[1] + 5, s0[1] + 7) });
  }
  ctx.font = "11px " + FONT;
  Object.keys(space === "cmas" ? O.CMAS_ENDMEMBERS : O.BASALT_ENDMEMBERS).forEach(function (k) {
    if (labels.indexOf(k) >= 0) return;
    var xyz = O.tetraXYZ(O.vec(space, k)); if (!xyz) return;
    var p = proj3(xyz);
    ctx.fillStyle = ref; ctx.beginPath(); ctx.arc(p[0], p[1], 2.6, 0, 6.3); ctx.fill();
    hits3d.push({ x: p[0], y: p[1], text: phaseName(space, k) });
    if (!names) return;
    var tw = ctx.measureText(subs(k)).width;      // right-above, right-below, left-above, left-below: the first that is free
    [[5, -3], [5, 13], [-5 - tw, -3], [-5 - tw, 13]].some(function (o) {
      var x = p[0] + o[0], y = p[1] + o[1], box = { x0: x - 1, y0: y - 10, x1: x + 1 + tw, y1: y + 2 };
      if (x < 2 || x + tw > w - 2 || placed3.some(function (b) { return LABELS.overlaps(b, box); })) return false;
      placed3.push(box); ctx.fillStyle = muted; label(subs(k), x, y); return true;
    });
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
  var hl = fig ? null : hlIndex(), ringAt = null;
  var marks = [0, 1, 2, 3, 4].map(function (k) { return new Path2D(window.OharaColors.path(k, 0, 0, U.dotR() * 8 / 9)); });
  U.dataOrder().forEach(function (di) {
    var d = state.dataRes[di], xyz = space === "cmas" ? d.rep.xyzCmas : d.rep.xyzBasalt; if (!xyz) return;
    var p = proj3(xyz), tag = dataTag(d); ctx.fillStyle = dataColor(d); ctx.globalAlpha = 0.88;
    ctx.translate(p[0], p[1]); ctx.fill(marks[U.dataShape(d)]); ctx.translate(-p[0], -p[1]); ctx.globalAlpha = 1;
    hits3d.push({ x: p[0], y: p[1], i: di, text: d.label + (tag ? " [" + tag + "]" : "") });
    if (di === hl) ringAt = [p, U.dotR() + 4.5];
  });
  if (state.sRep) {
    var sx = space === "cmas" ? state.rep.xyzCmas : state.rep.xyzBasalt;
    if (sx) {
      var sp = proj3(sx);
      if ($("showline").checked && state.spec && state.spec.space === space) {
        // from one phase: the line runs on through the sample to the plane; from two: a line to each, which span the projection plane
        var from = state.spec.points, reach = from.length > 1 ? 1 : 2.2;
        from.forEach(function (k) {
          var q = O.tetraXYZ(O.vec(space, k)); if (!q) return;
          var a = proj3(q), dir = [sx[0] - q[0], sx[1] - q[1], sx[2] - q[2]];
          var far = proj3([q[0] + dir[0] * reach, q[1] + dir[1] * reach, q[2] + dir[2] * reach]);
          ctx.setLineDash([5, 4]); ctx.strokeStyle = cSample; ctx.lineWidth = 1.3;
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(far[0], far[1]); ctx.stroke(); ctx.setLineDash([]);
          ctx.fillStyle = cSample; ctx.beginPath(); ctx.arc(a[0], a[1], 3.5, 0, 6.3); ctx.fill();
        });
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
        ctx.font = "600 11px " + FONT; if (names) label(v.label || "−" + v.m.name, e[0] + 5, e[1] + 12);
        var lq = v.pts[v.pts.length - 1];
        hits3d.push({ x: e[0], y: e[1], text: lq.tip || "after removing " + lq.f + " % " + v.title });
      });
      ctx.fillStyle = cSample; ctx.strokeStyle = panel; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sp[0], sp[1], 6, 0, 6.3); ctx.fill(); ctx.stroke();
      ctx.font = "600 12px " + FONT;
      if (names) {
      // a soft plate, so no edge or line runs through the sample's name
      ctx.save(); ctx.globalAlpha = 0.85; ctx.fillStyle = panel; ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(lab[0] - 4, lab[1] - 13, sw + 8, 18, 5); else ctx.rect(lab[0] - 4, lab[1] - 13, sw + 8, 18);
      ctx.fill(); ctx.restore();
      ctx.fillStyle = ink; ctx.fillText(state.comp.label, lab[0], lab[1]);
      }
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
  ctx.restore();
  $("cap3d").textContent = (space === "cmas"
    ? "CMAS tetrahedron C-M-A-S with the critical plane of silica undersaturation (Di-Ol-An) and the plane of silica saturation (Di-Hy-An)."
    : "Yoder & Tilley basalt tetrahedron Di-Ol-Ne-Qz with the critical plane of silica undersaturation (Cpx-Ol-Pl) and the plane of silica saturation (Cpx-Opx-Pl).")
    + " Hidden edges are dashed. Drag or use the arrow keys to rotate, + and − to zoom, F to fit the points, R to reset; hover or tap a point for its name, click it to inspect.";
  var legend = '<span><span class="sw" style="background:' + rgba(planeCols[0], 0.7) + '"></span>Critical plane of undersaturation</span>'
    + '<span><span class="sw" style="background:' + rgba(planeCols[1], 0.7) + '"></span>Plane of silica saturation</span>' + legendHTML() + liqLegend() + mixLegend();
  if (legend !== legend3) $("legend3d").innerHTML = legend3 = legend;      // drawn at every turn: a click needs its button to stay
  if (state.spec) $("viewProjKey").textContent = subs(state.spec.points[0]);
}
/* One pointer rotates (a press that does not move pins the point under it);
   two fingers pinch-zoom. Each pointer is followed by its id, so a second
   finger never makes the view jump. */
var drag = null, moved = 0, pts = {}, pinch3 = null;
function pair3() { var k = Object.keys(pts); return k.length === 2 ? [pts[k[0]], pts[k[1]]] : null; }
function hit3d(e) {
  var r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, best = null, bd = 64;
  hits3d.forEach(function (h) { var d = (h.x - x) * (h.x - x) + (h.y - y) * (h.y - y); if (d < bd) { bd = d; best = h; } });
  return best;
}
cv.addEventListener("pointerdown", function (e) {
  pts[e.pointerId] = [e.clientX, e.clientY];
  try { cv.setPointerCapture(e.pointerId); } catch (_) {}
  $("tip3d").classList.add("hidden");
  var t = pair3();
  if (t) { drag = null; pinch3 = { d: Math.hypot(t[0][0] - t[1][0], t[0][1] - t[1][1]) }; return; }
  if (!pinch3) { drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; moved = 0; }
});
cv.addEventListener("pointermove", function (e) {
  if (pts[e.pointerId]) pts[e.pointerId] = [e.clientX, e.clientY];
  if (pinch3) {
    var t = pair3(); if (!t) return;
    var d = Math.hypot(t[0][0] - t[1][0], t[0][1] - t[1][1]);
    if (pinch3.d > 0 && Math.abs(d / pinch3.d - 1) > 0.02) { zoom3d(d / pinch3.d); pinch3.d = d; }
    return;
  }
  if (drag) {
    if (e.pointerId !== drag.id) return;
    moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
    state.rotY += (e.clientX - drag.x) * 0.01; state.rotX += (e.clientY - drag.y) * 0.01;
    drag.x = e.clientX; drag.y = e.clientY; draw3D(); return;
  }
  var best = hit3d(e), tip = $("tip3d");
  setHover(best && best.i !== undefined ? best.i : null);
  if (!best) { tip.classList.add("hidden"); return; }
  tip.textContent = best.text; tip.style.left = best.x + "px"; tip.style.top = best.y + "px"; tip.classList.remove("hidden");
});
function endDrag(e) {
  delete pts[e.pointerId];
  if (pinch3) {                     // the finger left on the screen carries on rotating, without pinning
    pinch3 = null;
    var k = Object.keys(pts)[0];
    drag = k === undefined ? null : { id: +k, x: pts[k][0], y: pts[k][1] }; moved = 99;
    return;
  }
  if (!drag || e.pointerId !== drag.id) return;
  // a press that did not rotate the view is a click: pin the point under it
  if (e.type === "pointerup" && moved < 4) { var best = hit3d(e); if (best && best.i !== undefined) togglePin(best.i); }
  drag = null; draw3D();
}
cv.addEventListener("pointerup", endDrag);
cv.addEventListener("pointercancel", endDrag);
cv.addEventListener("pointerleave", function () { $("tip3d").classList.add("hidden"); setHover(null); });
/* keyboard: arrows rotate, + and - zoom, F fits the points, R or 0 resets, V views from the projection phase */
function zoom3d(f) { state.zoom = Math.min(10, Math.max(0.5, state.zoom * f)); draw3D(); }
/* turn and zoom about the middle of the sample and the dataset, close enough that they fill the view */
function fit3d() {
  var q = [state.sRep].concat(state.dataRes.filter(function (d) { return !d.off; }).map(function (d) { return d.rep; })).filter(Boolean)
    .map(function (r) { return state.space === "cmas" ? r.xyzCmas : r.xyzBasalt; }).filter(Boolean);
  if (!q.length) return;
  var mid = [0, 1, 2].map(function (i) { var c = q.map(function (p) { return p[i]; }); return (Math.min.apply(null, c) + Math.max.apply(null, c)) / 2; });
  var r = Math.max.apply(null, q.map(function (p) { return Math.hypot(p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]); }));
  pivot = { p: mid, space: state.space }; state.zoom = Math.min(10, Math.max(1, 0.6 / Math.max(r, 0.15))); draw3D();
}
cv.addEventListener("keydown", function (e) {
  var k = e.key, step = e.shiftKey ? 0.25 : 0.08;
  if (k === "ArrowLeft") state.rotY -= step; else if (k === "ArrowRight") state.rotY += step;
  else if (k === "ArrowUp") state.rotX -= step; else if (k === "ArrowDown") state.rotX += step;
  else if (k === "+" || k === "=") { e.preventDefault(); zoom3d(1.15); return; }
  else if (k === "-" || k === "_") { e.preventDefault(); zoom3d(1 / 1.15); return; }
  else if (k === "f" || k === "F") { e.preventDefault(); fit3d(); return; }
  else if (k === "r" || k === "R" || k === "0") { e.preventDefault(); $("viewReset").click(); return; }
  else if (k === "v" || k === "V") { e.preventDefault(); viewFromProjection(); return; }
  else return;
  e.preventDefault(); $("spin").checked = false; draw3D();
});
$("zoomIn").addEventListener("click", function () { zoom3d(1.15); });
$("zoomFit").addEventListener("click", fit3d);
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
$("viewReset").addEventListener("click", function () { state.rotX = DEFAULT_ROT.x; state.rotY = DEFAULT_ROT.y; state.zoom = 1; pivot = null; draw3D(); });
var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (reduceMotion) $("spin").disabled = true;
setInterval(function () {
  if ($("spin").checked && !document.hidden && !$("t3d").classList.contains("hidden")) { state.rotY += 0.006; draw3D(); }
}, 50);

/* The view as a PNG for print, with the figure options of the 2-D diagram: light colours, the legend
   below, 440 units across at 85 mm (so the 11-unit names print at 6 pt) and up to 760 on a wider page */
$("dl3d").addEventListener("click", function () {
  var o = U.exportOptions(), mm = o.width === "screen" ? null : Number(o.width), root = document.documentElement,
      prev = root.getAttribute("data-theme"), shown = [ctx, inset, FONT];
  var w = mm ? Math.min(760, Math.max(440, 440 * mm / 85)) : cv.clientWidth, h = mm ? w * 0.9 : cv.clientHeight, k = (mm ? mm / 25.4 * o.dpi : w * o.dpi / 96) / w;
  var c = document.createElement("canvas"), rows = 0, items = [];
  root.setAttribute("data-theme", "light"); FONT = o.font === "times" ? "'Times New Roman', Times, serif" : "Arial, Helvetica, sans-serif";
  try {
    ctx.font = "11px " + FONT;
    if (o.legend) { // measured first: the canvas needs its height
      var x = 14;
      $("legend3d").querySelectorAll(":not(.off) > .sw, .lgtitle").forEach(function (el) {
        var title = el.classList.contains("lgtitle"), t = (title ? el : el.parentNode).textContent.trim(), tw = ctx.measureText(t).width + (title ? 6 : 28);
        if (!rows || x + tw > w - 6) { rows++; x = 14; }
        items.push({ x: x, y: rows, t: t, el: title ? null : el }); x += tw;
      });
    }
    var H = h + (rows ? rows * 17 + 8 : 0);
    c.width = Math.round(w * k); c.height = Math.round(H * k);
    ctx = c.getContext("2d"); inset = [0, 0];
    ctx.setTransform(k, 0, 0, k, 0, 0);
    fig = { w: w, h: h, labels: o.labels };
    draw3D();
    var sws = $("legend3d").querySelectorAll(":not(.off) > .sw, .lgtitle");      // drawn again in the light colours
    ctx.font = "11px " + FONT; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    items.forEach(function (it, i) {
      var y = h + it.y * 17 - 4;
      if (it.el) { ctx.fillStyle = getComputedStyle(sws[i]).backgroundColor; var shape = sws[i].dataset.shape;
        if (shape === undefined) ctx.fillRect(it.x, y - 8, 9, 9); else ctx.fill(new Path2D(window.OharaColors.path(+shape, it.x + 4.5, y - 3.5, 4.5))); }
      ctx.fillStyle = "#334155"; ctx.fillText(it.t, it.x + (it.el ? 13 : 0), y);
    });
    if (o.bg !== "transparent") { ctx.globalCompositeOperation = "destination-over"; ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, H); }
  } finally {
    fig = null; ctx = shown[0]; inset = shown[1]; FONT = shown[2];
    if (prev === null) root.removeAttribute("data-theme"); else root.setAttribute("data-theme", prev);
    draw3D();
  }
  c.toBlob(function (b) {
    b.arrayBuffer().then(function (buf) {
      U.download("tetrascope_3d_" + (state.space === "cmas" ? "CMAS" : "Di-Ol-Ne-Qz") + (mm ? "_" + mm + "mm" : "") + "_" + o.dpi + "dpi.png", "image/png",
        new Blob([window.OharaPNG.withDpi(buf, o.dpi)], { type: "image/png" }));
    });
  }, "image/png");
});

/* the view for a link or a file: [rotX, rotY, zoom] and, after Fit, the three coordinates of the pivot; null where nothing was turned */
function turned() {
  if (state.rotX === DEFAULT_ROT.x && state.rotY === DEFAULT_ROT.y && state.zoom === 1 && !pivot) return null;
  return [state.rotX, state.rotY, state.zoom].concat(pivot ? pivot.p : []).map(function (v) { return Math.round(v * 1000) / 1000; });
}
function turn(v) {
  var ok = Array.isArray(v) && v.length >= 3 && v.every(function (x) { return typeof x === "number" && isFinite(x); });
  state.rotX = ok ? v[0] : DEFAULT_ROT.x; state.rotY = ok ? v[1] : DEFAULT_ROT.y; state.zoom = ok ? Math.min(10, Math.max(0.5, v[2])) : 1;
  pivot = ok && v.length === 6 && v.slice(3).every(function (x) { return Math.abs(x) < 3; }) ? { p: v.slice(3), space: state.space } : null;
}
return { draw3D: draw3D, resize: resize, turned: turned, turn: turn };
};
})(this);
