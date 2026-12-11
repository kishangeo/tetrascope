/* Collision-free label placement for the 2-D diagrams (browser + Node).
 *
 * Greedy placement in priority order. Each label tries eight positions
 * around its point at increasing distances; a position is accepted only if
 * its box overlaps no marker, no already-placed label, no reserved region
 * (vertex labels, title) and stays inside the drawing bounds. Among those,
 * a position that crosses no diagram line, leader or label wins, nearest
 * first. Labels that had to move away from their point get a leader line;
 * optional labels that cannot be placed are dropped (their point keeps a
 * hover tooltip). A repair pass then moves any label whose leader still
 * runs through another label or crosses another leader to a better spot.
 * Tested in tests/test_labels_js.py.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OharaLabels = factory();
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DIRS = [[1, -1], [1, 1], [-1, -1], [-1, 1], [1, 0], [-1, 0], [0, -1], [0, 1]];

  function textWidth(text, size) { return 0.58 * size * String(text).length + 2; }

  function overlaps(a, b) {
    return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  }

  /* does the segment s = [x1, y1, x2, y2] cross or touch box b? (Liang-Barsky) */
  function segmentHitsBox(s, b) {
    var x = s[0], y = s[1], dx = s[2] - s[0], dy = s[3] - s[1], t0 = 0, t1 = 1;
    var p = [-dx, dx, -dy, dy], q = [x - b.x0, b.x1 - x, y - b.y0, b.y1 - y];
    for (var i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return false; continue; }
      var t = q[i] / p[i];
      if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
      else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
    return true;
  }

  /* do segments s and t cross? (shared end points, i.e. leaders from the same point, do not count) */
  function segmentsCross(s, t) {
    function side(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }
    var d1 = side(t[0], t[1], t[2], t[3], s[0], s[1]), d2 = side(t[0], t[1], t[2], t[3], s[2], s[3]),
        d3 = side(s[0], s[1], s[2], s[3], t[0], t[1]), d4 = side(s[0], s[1], s[2], s[3], t[2], t[3]);
    return d1 * d2 < 0 && d3 * d4 < 0;
  }

  /* items: [{x, y, text, size, r (marker radius), priority (higher first),
   *          required (never drop)}]
   * reserved: [{x0,y0,x1,y1}]  bounds: {x0,y0,x1,y1}
   * opts.measure(text, size, weight) -> rendered width in px (the browser
   * passes a canvas measureText; the width estimate is only a fallback).
   * opts.segments: [[x1,y1,x2,y2]] lines (diagram edges, curves) that a
   * label should not cross; used when some position avoids them all.
   * returns items with {lx, ly, anchor, box, leader, placed} filled in. */
  function place(items, reserved, bounds, opts) {
    var measure = (opts && opts.measure) || function (t, size) { return textWidth(t, size); };
    var boxes = (reserved || []).slice(), leaders = [];
    /* a leader runs from the point to the nearest point of its label (as render2d draws it) */
    function leaderOf(x, y, b) { return [x, y, Math.min(Math.max(x, b.x0), b.x1), Math.min(Math.max(y, b.y0), b.y1)]; }
    items.forEach(function (it) {
      var r = (it.r || 3) + 1;
      boxes.push({ x0: it.x - r, y0: it.y - r, x1: it.x + r, y1: it.y + r, marker: true });
    });
    var order = items.map(function (_, i) { return i; }).sort(function (a, b) {
      return (items[b].priority || 0) - (items[a].priority || 0);
    });
    /* candidate boxes of item idx, nearest ring first */
    function candidates(idx, fn, rings) {
      var it = items[idx], size = it.size || 11, w = measure(it.text, size, it.weight) + 3, h = Math.ceil(size * 1.4);
      for (var ring = 0; ring < (rings || 5); ring++) {
        var gap = (it.r || 3) + 3 + ring * (size * 0.9);
        for (var k = 0; k < DIRS.length; k++) {
          var dx = DIRS[k][0], dy = DIRS[k][1], cx = it.x + dx * gap, cy = it.y + dy * gap;
          var x0 = dx > 0 ? cx : dx < 0 ? cx - w : cx - w / 2, y0 = dy > 0 ? cy : dy < 0 ? cy - h : cy - h / 2;
          var box = { x0: x0, y0: y0, x1: x0 + w, y1: y0 + h };
          if (bounds && (box.x0 < bounds.x0 || box.x1 > bounds.x1 || box.y0 < bounds.y0 || box.y1 > bounds.y1)) continue;
          if (fn(box, ring) === false) return;
        }
      }
    }
    /* crossings of a label of item idx in box: Infinity if it covers a marker, a reserved
       region or another label; else each diagram line it crosses counts 1, and each leader
       through it, its own leader through another label, or two leaders crossing count 100 */
    function cost(idx, box, ring) {
      var it = items[idx], c = 0, own = ring > 0 ? leaderOf(it.x, it.y, box) : null, j;
      for (j = 0; j < boxes.length; j++) {
        if (boxes[j].owner === idx) continue;
        if (overlaps(box, boxes[j])) return Infinity;
        if (own && boxes[j].label && segmentHitsBox(own, boxes[j])) c += 100;
      }
      for (j = 0; j < segs.length; j++) if (segmentHitsBox(segs[j], box)) c += 1;
      for (j = 0; j < leaders.length; j++) {
        if (leaders[j].owner === idx) continue;
        if (segmentHitsBox(leaders[j], box)) c += 100;
        if (own && segmentsCross(own, leaders[j])) c += 100;
      }
      return c;
    }
    function put(idx, box, ring) {
      box.owner = idx; box.label = true; boxes.push(box);
      if (ring > 0) { var l = leaderOf(items[idx].x, items[idx].y, box); l.owner = idx; leaders.push(l); }
      items[idx].box = box; items[idx].ring = ring; items[idx].placed = true;
    }
    function lift(idx) {
      boxes = boxes.filter(function (b) { return b.owner !== idx; });
      leaders = leaders.filter(function (l) { return l.owner !== idx; });
    }
    var segs = (opts && opts.segments) || [];
    /* greedy, in priority order: the nearest spot with no crossings, else (allowing the diagram
       lines) the nearest with no leader trouble, else the free spot with the fewest crossings */
    order.forEach(function (idx) {
      var it = items[idx], best = null, clear = null, fb = null;
      candidates(idx, function (box, ring) {
        var c = cost(idx, box, ring);
        if (c === 0) { best = { box: box, ring: ring }; return false; }
        if (c < 100 && !clear) clear = { box: box, ring: ring };
        if (c < Infinity && (!fb || c < fb.c)) fb = { box: box, ring: ring, c: c };
      });
      best = best || clear || fb;
      if (!best && it.required) {
        // last resort: straight above, clamped into bounds
        var size = it.size || 11, w = measure(it.text, size, it.weight) + 3, h = Math.ceil(size * 1.4);
        var bx = Math.min(Math.max(it.x - w / 2, bounds ? bounds.x0 : -1e9), (bounds ? bounds.x1 : 1e9) - w);
        var by = Math.max(it.y - (it.r || 3) - 4 - h, bounds ? bounds.y0 : -1e9);
        best = { box: { x0: bx, y0: by, x1: bx + w, y1: by + h }, ring: 5 };
      }
      if (best) put(idx, best.box, best.ring); else it.placed = false;
    });
    /* repair: a label that still crosses something moves to its cheapest free spot (looking a
       little farther out), now that every other label is known; a few sweeps settle it */
    for (var sweep = 0; sweep < 4; sweep++) {
      var moved = false;
      order.forEach(function (idx) {
        var it = items[idx];
        if (!it.placed || it.ring > 7) return;
        var now = cost(idx, it.box, it.ring);
        if (now === 0) return;
        var best = null;
        candidates(idx, function (box, ring) {
          var c = cost(idx, box, ring) + ring * 0.01;
          if (c < now - 0.5 && (!best || c < best.c)) best = { box: box, ring: ring, c: c };
        }, 8);
        if (best) { lift(idx); put(idx, best.box, best.ring); moved = true; }
      });
      if (!moved) break;
    }
    items.forEach(function (it) {
      if (!it.placed) return;
      it.lx = it.box.x0 + 1.5;
      it.ly = it.box.y0 + (it.size || 11) * 1.1;
      it.anchor = "start";
      it.leader = it.ring > 0;
    });
    return items;
  }

  function anyOverlap(items) {
    var placed = items.filter(function (i) { return i.placed; });
    for (var a = 0; a < placed.length; a++)
      for (var b = a + 1; b < placed.length; b++)
        if (overlaps(placed[a].box, placed[b].box)) return [placed[a].text, placed[b].text];
    return null;
  }

  return { place: place, textWidth: textWidth, overlaps: overlaps, anyOverlap: anyOverlap,
           segmentHitsBox: segmentHitsBox, segmentsCross: segmentsCross };
}));
