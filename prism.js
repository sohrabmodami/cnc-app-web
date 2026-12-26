"use strict";
/* Pockets, slots, steps, islands and outlines: everything with walls parallel to
   the tool. The part is cut by planes between its height levels; each cut is a
   closed set of exact lines and arcs. A spot is reachable from a side only when
   it is free in every cut above it, so undercuts are refused, not guessed.

   Segment: {a, b, n} line or {c, r, a0, a1, hollow} arc; both point to the void. */

const EPS_SEG = 0.03;

function wallOf(q, fr) {
  const loops = q.f.loops.map(l => l.map(e => e.map(fr.to)));
  const size = l => { let m = [1e9,1e9,1e9], M = [-1e9,-1e9,-1e9]; for (const e of l) for (const p of e) for (let i = 0; i < 3; i++) { m[i] = Math.min(m[i], p[i]); M[i] = Math.max(M[i], p[i]); } return Math.hypot(M[0]-m[0], M[1]-m[1], M[2]-m[2]); };
  const outer = loops.reduce((b, l) => !b || size(l) > size(b) ? l : b, null);       // inner loops are mouths of side holes
  const pts = outer.flat(), hs = outer.flatMap(e => [e[0][2], e[e.length - 1][2]]);
  const w = { edges: outer, hs, lo: Math.min(...pts.map(p => p[2])), hi: Math.max(...pts.map(p => p[2])) };
  const k = q.f.same ? 1 : -1;
  if (q.f.type === "plane") {
    const n3 = q.f.n, n = [k * v3dot(n3, fr.u), k * v3dot(n3, fr.v)], l = Math.hypot(n[0], n[1]);
    w.n = [n[0] / l, n[1] / l]; w.t = [-w.n[1], w.n[0]]; w.o = pts[0];
    w.par = p => (p[0] - w.o[0]) * w.t[0] + (p[1] - w.o[1]) * w.t[1];
  } else {
    const c = fr.to(q.f.c); w.c = [c[0], c[1]]; w.r = q.f.par[0]; w.hollow = !q.f.same;
    const s = pts.map(p => Math.atan2(p[1] - c[1], p[0] - c[0])).sort((a, b) => a - b);
    let gap = s[0] + 2 * Math.PI - s[s.length - 1], from = s[0];
    for (let i = 1; i < s.length; i++) if (s[i] - s[i-1] > gap) { gap = s[i] - s[i-1]; from = s[i]; }
    w.par = p => { let a = Math.atan2(p[1] - c[1], p[0] - c[0]) - from; while (a < -1e-6) a += 2 * Math.PI; while (a >= 2 * Math.PI - 1e-6) a -= 2 * Math.PI; return a; };
    w.from = from;
  }
  return w;
}
/* Pieces of one wall at height z. */
function cutWall(w, z) {
  if (z <= w.lo || z >= w.hi) return [];
  const t = [];
  for (const e of w.edges) for (let i = 1; i < e.length; i++) {
    const p = e[i-1], q = e[i];
    if ((p[2] - z) * (q[2] - z) < 0) { const k = (z - p[2]) / (q[2] - p[2]); t.push(w.par([p[0] + (q[0]-p[0])*k, p[1] + (q[1]-p[1])*k])); }
  }
  t.sort((a, b) => a - b);
  const out = [];
  if (w.c && t.length === 2 && t[1] - t[0] < 1e-6) return [{ c: w.c, r: w.r, a0: 0, a1: 2 * Math.PI, hollow: w.hollow, w }];
  for (let i = 0; i + 1 < t.length; i += 2) {
    if (t[i+1] - t[i] < 1e-6) continue;
    if (w.c) out.push({ c: w.c, r: w.r, a0: w.from + t[i], a1: w.from + t[i+1], hollow: w.hollow, w });
    else out.push({ a: [w.o[0] + w.t[0]*t[i], w.o[1] + w.t[1]*t[i]], b: [w.o[0] + w.t[0]*t[i+1], w.o[1] + w.t[1]*t[i+1]], n: w.n, w });
  }
  return out;
}
const arcPt = (s, a) => [s.c[0] + s.r * Math.cos(a), s.c[1] + s.r * Math.sin(a)];
const segEnds = s => s.c ? [arcPt(s, s.a0), arcPt(s, s.a1)] : [s.a, s.b];
const fullArc = s => s.c && s.a1 - s.a0 > 2 * Math.PI - 1e-6;

function makeSection(segs) {
  const ends = segs.flatMap(s => fullArc(s) ? [] : segEnds(s));
  const closed = ends.every((p, i) => ends.some((q, j) => i !== j && Math.hypot(p[0]-q[0], p[1]-q[1]) < EPS_SEG));
  const lines = [];                                     // chords, only for the inside test
  for (const s of segs) {
    if (!s.c) { lines.push([s.a, s.b]); continue; }
    const n = Math.max(4, Math.ceil((s.a1 - s.a0) / 0.03));
    for (let i = 0; i < n; i++) lines.push([arcPt(s, s.a0 + (s.a1-s.a0)*i/n), arcPt(s, s.a0 + (s.a1-s.a0)*(i+1)/n)]);
  }
  return { segs, closed, lines };
}
function insideSection(S, x, y) {                       // true = material
  let c = false; y += 1.234e-6;
  for (const [a, b] of S.lines) if ((a[1] > y) !== (b[1] > y) && x < a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) c = !c;
  return c;
}
function segDist(s, x, y) {
  if (!s.c) {
    const dx = s.b[0]-s.a[0], dy = s.b[1]-s.a[1], t = Math.min(1, Math.max(0, ((x-s.a[0])*dx + (y-s.a[1])*dy) / (dx*dx + dy*dy)));
    return Math.hypot(x - s.a[0] - dx*t, y - s.a[1] - dy*t);
  }
  let a = Math.atan2(y - s.c[1], x - s.c[0]); while (a < s.a0) a += 2 * Math.PI;
  if (a <= s.a1 + 1e-9) return Math.abs(Math.hypot(x - s.c[0], y - s.c[1]) - s.r);
  const [p, q] = segEnds(s); return Math.min(Math.hypot(x-p[0], y-p[1]), Math.hypot(x-q[0], y-q[1]));
}

/* All prismatic shapes. Marks the faces it explains in `used`. */
function recognizePrisms(info, used, bb) {
  const out = [], undercut = [];
  const axes = [0, 1, 2].sort((a, b) => (bb[a+3]-bb[a]) - (bb[b+3]-bb[b]));          // plate thickness first
  for (const a of axes) {
    const isWall = q => q.a !== a && q.f.type === "plane" ? Math.abs(q.f.n[a]) < 1e-5 : q.f.type === "cylindrical" && q.a === a;
    const isFloor = q => q.f.type === "plane" && q.a === a;
    if (!info.some((q, i) => !used[i] && q.pts.length && (isWall(q) || isFloor(q)))) continue;
    const mark = new Set();
    for (const dir of [2 * a, 2 * a + 1]) {
      const fr = sideFrame(dir, bb), sg = dir & 1 ? -1 : 1, walls = [], floors = [];
      info.forEach((q, i) => {
        if (!q.pts.length) return;
        if (isWall(q) && (!used[i] || used[i] === "block")) walls.push(Object.assign(wallOf(q, fr), { i }));
        else if (isFloor(q) && !used[i] && q.f.n[a] * (q.f.same ? 1 : -1) * sg > 0.9) floors.push({ i, h: fr.to(q.pts[0])[2], loops: q.f.loops.map(l => chainLoop(l.map(e => e.map(p => fr.to(p).slice(0, 2))))) });
      });
      const cuts = [0, -fr.depth, ...floors.map(f => f.h), ...walls.flatMap(w => w.hs)].sort((x, y) => y - x).filter((h, k, A) => !k || A[k-1] - h > 0.01);
      const S = [];
      for (let k = 1; k < cuts.length; k++) { const z = (cuts[k-1] + cuts[k]) / 2; S.push(Object.assign(makeSection(walls.flatMap(w => cutWall(w, z))), { z, top: cuts[k-1], bot: cuts[k] })); }
      const free = (x, y, k) => { for (let j = 0; j <= k; j++) if (!S[j].closed || insideSection(S[j], x, y)) return false; return true; };
      const okFloors = [];
      for (const f of floors) {
        const k = S.findIndex(s => Math.abs(s.bot - f.h) < 0.011), P = makeSection([]);
        for (const l of f.loops) for (let j = 0; j < l.length; j++) P.lines.push([l[j], l[(j+1) % l.length]]);
        const xs = f.loops.flat().map(p => p[0]), ys = f.loops.flat().map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        let n = 0, ok = k >= 0;
        for (let u = 0; u < 24 && ok; u++) for (let v = 0; v < 24; v++) {
          const x = x0 + (x1-x0)*(u+.5)/24, y = y0 + (y1-y0)*(v+.5)/24;
          if (!insideSection(P, x, y)) continue;
          n++; if (!free(x, y, k)) { ok = false; break; }
        }
        if (ok && n) { okFloors.push(f); mark.add(f.i); }
      }
      const okWalls = [];
      for (const w of walls) {
        if (used[w.i]) continue;
        let n = 0, ok = true;
        S.forEach((s, k) => s.segs.forEach(g => {
          if (g.w !== w || !ok) return;
          const am = g.c && (g.a0 + g.a1) / 2, p = g.c ? arcPt(g, am) : [(g.a[0]+g.b[0])/2, (g.a[1]+g.b[1])/2];
          const v = g.c ? [Math.cos(am) * (g.hollow ? -1 : 1), Math.sin(am) * (g.hollow ? -1 : 1)] : g.n, e = g.c && g.hollow ? Math.min(0.05, g.r / 2) : 0.05;
          n++; ok = free(p[0] + v[0]*e, p[1] + v[1]*e, k);
        }));
        if (ok && n) { okWalls.push(w); mark.add(w.i); }
      }
      if (!okFloors.length && !okWalls.length) continue;
      const through = S[S.length-1].closed && okWalls.some(w => w.lo < -fr.depth + TOL);
      const lv = okFloors.map(f => f.h).sort((x, y) => y - x).filter((h, k, A) => !k || A[k-1] - h > 0.01);
      const levels = lv.map(h => ({ h, k: S.findIndex(s => Math.abs(s.bot - h) < 0.011) }));
      if (levels.length || through) out.push(Object.assign({ dir, axis: a, frame: fr, S, levels, through, faces: okFloors.length + okWalls.length }, reachLimit(S, [...levels.map(l => l.k), ...(through ? [S.length-1] : [])], fr)));
    }
    mark.forEach(i => used[i] = "prism");
  }
  return out;
}

/* Largest cutter that touches every wall. Sharp inside corners can never be
   reached by a round tool; they are reported and left out of the limit. */
function reachLimit(S, ks, fr) {
  const cap = Math.max(fr.hu, fr.hv), sharpAt = [];
  let R = cap;
  for (const k of ks) {
    const all = S.slice(0, k + 1).flatMap(s => s.segs), segs = S[k].segs;
    for (const g of segs) {
      const skip = new Set();
      if (!fullArc(g)) segEnds(g).forEach((p, e) => {
        for (const h of all) {
          if (h === g || fullArc(h) || (h.w === g.w)) continue;
          const f = segEnds(h).findIndex(q => Math.hypot(p[0]-q[0], p[1]-q[1]) < EPS_SEG);
          if (f < 0) continue;
          const nv = (s, i) => { if (!s.c) return s.n; const a = i ? s.a1 : s.a0, m = s.hollow ? -1 : 1; return [Math.cos(a)*m, Math.sin(a)*m]; };
          const n1 = nv(g, e), n2 = nv(h, f), into = (s, i) => { if (!s.c) { const o = i ? s.a : s.b, me = i ? s.b : s.a, l = Math.hypot(o[0]-me[0], o[1]-me[1]); return [(o[0]-me[0])/l, (o[1]-me[1])/l]; } const a = i ? s.a1 : s.a0, d = i ? 1 : -1; return [Math.sin(a)*d, -Math.cos(a)*d]; };
          const d = into(h, f);
          if (n1[0]*n2[0] + n1[1]*n2[1] < 0.985 && d[0]*n1[0] + d[1]*n1[1] > 0.05) { skip.add(h); if (!sharpAt.some(q => Math.hypot(q[0]-p[0], q[1]-p[1]) < EPS_SEG)) sharpAt.push(p); }
        }
      });
      const near = all.filter(h => !skip.has(h)), N = g.c ? 5 : 9;
      for (let i = 0; i < N; i++) {
        const t = (i + .5) / N, an = g.c && g.a0 + (g.a1-g.a0)*t, p = g.c ? arcPt(g, an) : [g.a[0]+(g.b[0]-g.a[0])*t, g.a[1]+(g.b[1]-g.a[1])*t];
        const v = g.c ? [Math.cos(an) * (g.hollow ? -1 : 1), Math.sin(an) * (g.hollow ? -1 : 1)] : g.n;
        if (Math.abs(p[0] + v[0]*0.05) > fr.hu || Math.abs(p[1] + v[1]*0.05) > fr.hv) continue;       // outside face of the block
        const fits = r => near.every(h => segDist(h, p[0]+v[0]*r, p[1]+v[1]*r) >= r - 1e-3);
        if (fits(R)) continue;
        let lo = 0, hi = R; for (let j = 0; j < 30; j++) { const m = (lo+hi)/2; if (fits(m)) lo = m; else hi = m; }
        R = lo;
      }
    }
  }
  return { limit: R >= cap ? null : 2 * R, sharp: sharpAt };
}
