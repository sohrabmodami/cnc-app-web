"use strict";
/* Tool paths. Coordinates are those of the side being machined: x, y centred on
   the block, z = 0 on its face. Every position is computed from the geometry;
   curves are split into chords no further than CHORD from the true curve. */

const CHORD = 0.005, RAMP = 0.05;                       // 1:20 ramp, about 3 degrees

function makePath(H) {
  const p = [], at = () => p[p.length - 1];
  return { p,
    go: (k, x, y, z) => { const l = at(); if (l && l.x === x && l.y === y && l.z === z) return; p.push({ x, y, z, k }); },
    over(x, y, z) { if (at()) this.go("rapid", at().x, at().y, H.safe); this.go("rapid", x, y, H.safe); this.go("rapid", x, y, z); },
    end() { if (at()) this.go("rapid", at().x, at().y, H.safe); return p; } };
}

function buildPath(op, tool, st, O, H) {
  const W = makePath(H), kind = op.kind;
  if (op.prism) prismPath(W, op, tool, st, O);
  else if (kind === "drill") for (const t of nnOrder(op.targets)) drillPath(W, op, tool, st, O, t);
  else if (kind === "channel") channelPath(W, op.channel, tool, st, O);
  else if (kind === "chamfer") for (const t of nnOrder(op.targets)) chamferPath(W, tool, t, O);
  else for (const t of nnOrder(op.targets)) roundPath(W, op, tool, st, O, t);
  const p = W.end(); p.missed = W.missed || 0;          // places this tool does not fit
  return p;
}

function drillPath(W, op, tool, st, O, t) {
  const tip = tool.d / 2 / Math.tan(tool.angle * Math.PI / 360), top = t.z0 + t.top;
  const end = t.z0 + t.bot - tip - (op.through && !op.split || t.pre ? O.through : 0);
  W.over(t.x, t.y, top + O.startZ);
  for (let z = top; z > end + 1e-6;) {
    const n = Math.max(end, z - st.peck);
    W.go("plunge", t.x, t.y, n); z = n;
    W.go("rapid", t.x, t.y, top + O.startZ);
    if (z > end + 1e-6) W.go("rapid", t.x, t.y, z + Math.min(0.5, st.peck / 2));
  }
}

const turnSteps = s => Math.max(16, Math.ceil(Math.PI / Math.acos(1 - Math.min(0.5, CHORD / Math.max(s, 0.01)))));

function roundPath(W, op, tool, st, O, t) {
  const { x, y, z0 } = t, P = op.P, a = O.allow, soft = r => P(r + a) + (op.flat || op.kind !== "bore" ? 0 : 0);
  const deepest = op.fullLim !== undefined ? op.lim : op.lim, at = (s, an, z, k) => W.go(k || "feed", x + s * Math.cos(an), y + s * Math.sin(an), z0 + z);
  const helix = (s, zA, zB) => {                        // climb: counter-clockwise inside a hole
    const n = turnSteps(s), turns = Math.max(1, Math.ceil((zA - zB) / Math.max(0.05, 2 * Math.PI * s * RAMP)));
    for (let i = 1; i <= n * turns; i++) at(s, 2 * Math.PI * i / n, zA + (zB - zA) * i / (n * turns));
    for (let i = 1; i <= n; i++) at(s, 2 * Math.PI * i / n, zB);
  };
  const spiral = (s0, s1, z) => {
    const ae = tool.d * 0.35, turns = Math.max(1, Math.ceil((s1 - s0) / ae)), n = turnSteps(s1);
    if (s1 - s0 > 1e-4) for (let i = 1; i <= n * turns; i++) at(s0 + (s1 - s0) * i / (n * turns), 2 * Math.PI * i / n, z);
    for (let i = 1; i <= n; i++) at(s1, 2 * Math.PI * i / n, z);
  };
  // clear the round space layer by layer; `Q` is the wall to stay away from
  const clear = (Q, from, to) => {
    const zs = []; for (let z = from; z > to + 1e-6;) { const n = Math.max(to, z - st.ap), h = op.shelves.find(h => h < z - 1e-3 && h > n + 1e-3); z = h !== undefined ? h : n; zs.push(z); }
    let prev = from, started = false;
    for (const z of zs) {
      const s = sMax(Q, tool, z, to); if (s < 0) break;
      const rh = Math.min(s, tool.d * 0.45), top = started ? prev : Math.min(O.startZ, prev + O.startZ);
      if (!started) { W.over(x + (s < 0.02 ? 0 : rh), y, z0 + top); started = true; }
      if (s < 0.02) { W.go("plunge", x, y, z0 + z); }
      else { if (W.p[W.p.length-1].x !== x + rh) { at(rh, 0, prev + 0.2, "feed"); } helix(rh, prev + (prev === from ? 0.2 : 0.2), z); spiral(rh, s, z); }
      prev = z;
    }
    if (started) { W.go("feed", x, y, z0 + prev); W.go("rapid", x, y, z0 + O.startZ); }
  };
  if (op.kind === "rough") { clear(soft, 0, deepest + a); return; }
  if (sMax(P, tool, op.lim, op.lim) < 0.02) {           // cutter as wide as the hole: straight down
    if (op.kind === "finish") clear(P, op.roughLim || 0, op.lim);
    else { W.over(x, y, z0 + O.startZ); for (let z = 0; z > op.lim + 1e-6;) { z = Math.max(op.lim, z - st.ap); W.go("plunge", x, y, z0 + z); W.go("rapid", x, y, z0 + O.startZ); if (z > op.lim + 1e-6) W.go("rapid", x, y, z0 + z + 0.2); } return; }
  } else clear(soft, op.kind === "finish" ? op.roughLim + a : 0, op.lim + (op.through ? 0 : 0));
  // finishing: follow the wall down, clear every shelf and the floor
  const step = op.simple ? st.ap : st.step, zs = new Set(op.shelves.concat(op.lim));
  for (let z = -step; z > op.lim; z -= step) zs.add(+z.toFixed(4));
  const sAt = z => Math.max(0, sMax(P, tool, z, op.lim)), base = [...zs].sort((p, q) => q - p), list = [base[0]];
  const refineZ = (a, b, sa, sb) => {                   // closer passes where the wall leans or curves
    if (sa - sb > 0.02 && a - b > 0.02) { const m = (a + b) / 2, sm = sAt(m); refineZ(a, m, sa, sm); refineZ(m, b, sm, sb); } else list.push(b); };
  for (let i = 1; i < base.length; i++) refineZ(base[i-1], base[i], sAt(base[i-1]), sAt(base[i]));
  W.over(x, y, z0 + O.startZ);
  list.forEach((z, i) => {
    const s = sMax(P, tool, z, op.lim); if (s < 0) return;
    const nx = list[i + 1], below = nx === undefined ? 0 : Math.max(0, sMax(P, tool, nx, op.lim));
    const wide = s - below > tool.d * 0.35 || nx === undefined && !op.through;       // a shelf or the floor
    const from = wide ? Math.min(below, s) : s;
    const up = i ? list[i-1] : z + 0.2;                 // move inwards first, then down: never slantwise into the wall
    if (i === 0) W.go("feed", x, y, z0 + up);
    at(from, 0, up);
    if (wide) { at(from, 0, z); spiral(from, s, z); }
    else { const n = turnSteps(s); at(s, 0, z); for (let j = 1; j <= n; j++) at(s, 2 * Math.PI * j / n, z); }
    if (wide || i === list.length - 1) at(Math.max(0, Math.min(s, below) - 0.1), 0, z);
  });
  W.go("feed", x, y, z0 + op.lim); W.go("rapid", x, y, z0 + O.startZ);
}

function chamferPath(W, tool, t, O) {
  // how far down the cone to work: the cutter must also clear the walls above and below
  const k = Math.tan(tool.angle * Math.PI / 360), top = Math.min(t.r1, tool.d / 2);
  let m = Math.min(top, t.r1 - t.r2 + 1);
  while (m <= top && tipAt(t.P, tool, t.r1 - m, -1e6) > t.h1 - m / k + 1e-3) m += 0.1;
  if (m > top) { W.missed = (W.missed || 0) + 1; return; }
  const s = t.r1 - m, z = t.z0 + t.h1 - m / k;
  if (s < 0.02) { W.over(t.x, t.y, t.z0 + O.startZ); W.go("plunge", t.x, t.y, z); W.go("rapid", t.x, t.y, t.z0 + O.startZ); return; }
  const n = turnSteps(s);
  W.over(t.x, t.y, t.z0 + O.startZ); W.go("plunge", t.x, t.y, z);
  for (let i = 0; i <= n; i++) W.go("feed", t.x + s * Math.cos(2 * Math.PI * i / n), t.y + s * Math.sin(2 * Math.PI * i / n), z);
  W.go("feed", t.x, t.y, z); W.go("rapid", t.x, t.y, t.z0 + O.startZ);
}

function channelPath(W, c, tool, st, O) {
  const runs = c.lines.map(l => l.map(p => p.slice(0, 2)));
  for (const a of c.arcs) { const n = Math.max(4, Math.ceil((a.a1 - a.a0) / (2 * Math.acos(1 - CHORD / a.R)))); runs.push(Array.from({ length: n + 1 }, (_, i) => [a.x + a.R * Math.cos(a.a0 + (a.a1-a.a0)*i/n), a.y + a.R * Math.sin(a.a0 + (a.a1-a.a0)*i/n)])); }
  const fill = [];                                      // flat floors in the bends: close parallel passes
  for (const f of c.floors) {
    const S = makeSection([]); for (const l of f) for (let i = 0; i < l.length; i++) S.lines.push([l[i], l[(i+1) % l.length]]);
    const ys = f.flat().map(p => p[1]), y0 = Math.min(...ys), y1 = Math.max(...ys);
    for (let y = y0 + 0.1; y < y1; y += 0.25) {
      const xs = S.lines.filter(([a, b]) => (a[1] > y) !== (b[1] > y)).map(([a, b]) => a[0] + (y-a[1])*(b[0]-a[0])/(b[1]-a[1])).sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i+1] - xs[i] > 0.1) fill.push([[xs[i] + 0.03, y], [xs[i+1] - 0.03, y]]);   // the floor outline is made of chords
    }
  }
  const follow = (list, z, zPrev) => {
    const left = list.slice(); let cur = null;
    while (left.length) {
      let b = 0, rev = false, bd = Infinity;
      left.forEach((r, i) => { for (const e of [0, 1]) { const q = e ? r[r.length-1] : r[0], d = cur ? Math.hypot(q[0]-cur[0], q[1]-cur[1]) : i + e; if (d < bd) { bd = d; b = i; rev = !!e; } } });
      let r = left.splice(b, 1)[0]; if (rev) r = r.slice().reverse();
      if (!cur || bd > 0.4) { W.over(r[0][0], r[0][1], O.startZ); W.go("plunge", r[0][0], r[0][1], zPrev);
        const L = r.reduce((s, p, i) => i ? s + Math.hypot(p[0]-r[i-1][0], p[1]-r[i-1][1]) : 0, 0), k = Math.min(1, (zPrev - z) / Math.max(L, 1e-6)); let d = 0;   // ramp in along the run, then come back
        if (L * RAMP * 4 > zPrev - z) { r.forEach((p, i) => { if (i) { d += Math.hypot(p[0]-r[i-1][0], p[1]-r[i-1][1]); W.go("feed", p[0], p[1], zPrev - d * k); } }); r = r.slice().reverse(); }
        else W.go("plunge", r[0][0], r[0][1], z); }
      r.forEach(p => W.go("feed", p[0], p[1], z)); cur = r[r.length-1];
    }
  };
  let prev = 0;
  for (let z = 0; z > -c.r + 1e-6;) { z = Math.max(-c.r, z - st.ap); follow(runs, z, prev); prev = z; }
  if (fill.length) follow(fill, -c.r, -c.r);
}

/* Lowest height at which the tool reaches past the sides of the block, where
   the clamps are; null when it stays inside. */
function leavesBlock(path, tool, frame) {
  let z = null;
  for (const p of path) if (p.z < 0 && Math.max(Math.abs(p.x) - frame.hu, Math.abs(p.y) - frame.hv) + tool.d / 2 > 0.01 && (z === null || p.z < z)) z = p.z;
  return z;
}

/* ---------- pockets and outlines: paths parallel to the walls ---------- */
function prismPath(W, op, tool, st, O) {
  const q = op.prism, fr = q.frame, R = tool.d / 2, S = q.S;
  let start = 0;
  for (const L of op.levels) {
    const seen = new Set(), segs = [];                  // walls standing above this floor
    for (let j = 0; j <= L.k; j++) for (const g of S[j].segs) { const e = segEnds(g), id = e.flat().concat(g.c ? g.r : 0).map(v => v.toFixed(3)).join(); if (!seen.has(id)) { seen.add(id); segs.push(g); } }
    const dist = (x, y) => { let m = Infinity; for (const g of segs) { const d = segDist(g, x, y); if (d < m) m = d; } return m; };
    const cell = Math.min(1, Math.max(R / 5, Math.max(fr.hu, fr.hv) / 300)), M = R + 3 * cell;
    const nx = Math.ceil(2 * (fr.hu + M) / cell) + 1, ny = Math.ceil(2 * (fr.hv + M) / cell) + 1, X = i => -fr.hu - M + i * cell, Y = j => -fr.hv - M + j * cell;
    const D = new Float32Array(nx * ny), need = new Uint8Array(nx * ny), rad = Math.ceil(R / cell);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = X(i), y = Y(j); let solid = false; for (let k = 0; k <= L.k && !solid; k++) solid = insideSection(S[k], x, y);
      D[j*nx+i] = solid ? -1 : dist(x, y);
      if (solid || D[j*nx+i] < 1e-3 || Math.abs(x) > fr.hu || Math.abs(y) > fr.hv ||   // a point on the wall itself holds no material
        (L.part && q.label(x, y) !== L.part)) continue;
      const lim = (R + cell * 0.5) ** 2;                // tool centres that remove this spot
      if (i % 2 === j % 2 || D[j*nx+i] < R) for (let v = -rad; v <= rad; v++) for (let u = -rad; u <= rad; u++) if ((u*u + v*v) * cell * cell <= lim) need[(j+v)*nx+i+u] = 1;
    }
    const bottom = L.thr ? L.h - O.through : L.h;
    const contours = off => levelSet(D, nx, ny, X, Y, off, dist, cell).flatMap(c => keepNeeded(c, (x, y) => { const i = Math.round((x+fr.hu+M)/cell), j = Math.round((y+fr.hv+M)/cell); return i >= 0 && j >= 0 && i < nx && j < ny && need[j*nx+i]; }));
    let mx = 0; for (let i = 0; i < D.length; i++) if (need[i] && D[i] > mx) mx = D[i];
    const rough = []; for (let off = R + O.allow; off <= mx; off += st.ae) rough.push(...contours(off).map(c => Object.assign(c, { off })));
    const clear = (a, b, lim) => { const n = Math.ceil(Math.hypot(b[0]-a[0], b[1]-a[1]) / (cell / 2)); for (let i = 0; i <= n; i++) { const x = a[0]+(b[0]-a[0])*i/n, y = a[1]+(b[1]-a[1])*i/n; if (dist(x, y) < lim - 2e-3 || S.some((s, k) => k <= L.k && insideSection(s, x, y))) return false; } return true; };
    let prev = start;
    while (prev > bottom + 1e-6) { const z = Math.max(bottom, prev - st.ap); layer(W, rough, z, prev, R + O.allow, clear, O); prev = z; }
    const wall = contours(R).map(c => Object.assign(c, { off: R }));
    prev = start;
    while (prev > bottom + 1e-6) { const z = Math.max(bottom, prev - st.ap * 2); layer(W, wall, z, prev, R, clear, O); prev = z; }
    start = L.h;
  }
}
function layer(W, loops, z, prev, lim, clear, O) {
  const left = loops.slice().sort((a, b) => b.off - a.off); let cur = null;
  const near = (c, p) => { if (!c.closed) { const a = c.pts[0], b = c.pts[c.pts.length-1], da = Math.hypot(a[0]-p[0], a[1]-p[1]), db = Math.hypot(b[0]-p[0], b[1]-p[1]); return { d: Math.min(da, db), i: da <= db ? 0 : -1 }; }
    let d = Infinity, i = 0; c.pts.forEach((q, k) => { const e = Math.hypot(q[0]-p[0], q[1]-p[1]); if (e < d) { d = e; i = k; } }); return { d, i }; };
  while (left.length) {
    let pick = 0, i0 = 0, link = false;
    if (cur) {
      const c = left.map((l, k) => Object.assign(near(l, cur), { k })).sort((a, b) => a.d - b.d).slice(0, 4);
      for (const e of c) { const l = left[e.k], q = l.pts[e.i < 0 ? l.pts.length-1 : e.i]; if (e.d < 60 && clear(cur, q, lim)) { pick = e.k; i0 = e.i; link = true; break; } }
    }
    const c = left.splice(pick, 1)[0];
    let pts = c.closed ? c.pts.slice(i0 < 0 ? 0 : i0).concat(c.pts.slice(0, i0 < 0 ? 0 : i0)) : i0 < 0 ? c.pts.slice().reverse() : c.pts.slice();
    if (c.closed) pts.push(pts[0]);
    if (link) W.go("feed", pts[0][0], pts[0][1], z);
    else {                                              // ramp in along the path itself
      W.over(pts[0][0], pts[0][1], Math.max(prev, 0) + O.startZ); W.go("plunge", pts[0][0], pts[0][1], prev + 0.2);
      let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1]);
      if (L < 0.5) W.go("plunge", pts[0][0], pts[0][1], z);
      else { let h = prev + 0.2, guard = 0;
        while (h > z + 1e-6 && guard++ < 400) { for (let i = 1; i < pts.length; i++) { h = Math.max(z, h - RAMP * Math.hypot(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1])); W.go("feed", pts[i][0], pts[i][1], h); } if (!c.closed) pts.reverse(); } }
    }
    for (const p of pts) W.go("feed", p[0], p[1], z);
    cur = pts[pts.length-1];
  }
}
function keepNeeded(c, ok) {                            // drop stretches that cut nothing
  let pts = [];                                         // long straight runs are tested along their length too
  c.pts.forEach((p, i) => { pts.push(p); const q = c.pts[i+1] || (c.closed ? c.pts[0] : null); if (!q) return;
    const n = Math.ceil(Math.hypot(q[0]-p[0], q[1]-p[1])); for (let k = 1; k < n; k++) pts.push([p[0]+(q[0]-p[0])*k/n, p[1]+(q[1]-p[1])*k/n]); });
  const f = pts.map(p => ok(p[0], p[1])); if (f.every(Boolean)) return [c];
  if (!f.some(Boolean)) return [];
  let g = f;
  if (c.closed) { const s = f.indexOf(false); pts = pts.slice(s).concat(pts.slice(0, s)); g = f.slice(s).concat(f.slice(0, s)); }
  const out = []; let run = [];
  pts.forEach((p, i) => { if (g[i]) run.push(p); else { if (run.length > 1) out.push({ pts: thin(run), closed: false }); run = []; } });
  if (run.length > 1) out.push({ pts: thin(run), closed: false });
  return out;
}
/* Curve where the distance to the walls equals `v`: marching squares on the
   grid, then every vertex is moved onto the exact distance. Larger distance on
   the left, i.e. the wall on the right: climb milling with M3. */
function levelSet(D, nx, ny, X, Y, v, dist, cell) {
  const next = new Map(), pos = new Map(), ends = new Set();
  const pt = (i, j, e) => {
    const [a, b, id] = e === 0 ? [[i,j],[i+1,j],2*(j*nx+i)] : e === 1 ? [[i+1,j],[i+1,j+1],2*(j*nx+i+1)+1] : e === 2 ? [[i,j+1],[i+1,j+1],2*((j+1)*nx+i)] : [[i,j],[i,j+1],2*(j*nx+i)+1];
    if (!pos.has(id)) {
      let p = [X(a[0]), Y(a[1])], q = [X(b[0]), Y(b[1])]; if (D[a[1]*nx+a[0]] < v) [p, q] = [q, p];              // p on the far side
      const solidQ = D[(p[0] === X(a[0]) && p[1] === Y(a[1]) ? b[1]*nx+b[0] : a[1]*nx+a[0])] < 0;
      let lo = 0, hi = 1; if (solidQ) { for (let k = 1; k <= 16; k++) if (dist(p[0]+(q[0]-p[0])*k/16, p[1]+(q[1]-p[1])*k/16) < v) { hi = k / 16; break; } }
      for (let k = 0; k < 18; k++) { const m = (lo+hi)/2; if (dist(p[0]+(q[0]-p[0])*m, p[1]+(q[1]-p[1])*m) >= v) lo = m; else hi = m; }
      pos.set(id, [p[0]+(q[0]-p[0])*lo, p[1]+(q[1]-p[1])*lo]);
    }
    return id;
  };
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const c = [D[j*nx+i], D[j*nx+i+1], D[(j+1)*nx+i+1], D[(j+1)*nx+i]].map(d => d >= v), n = c[0] + c[1] + c[2] + c[3];
    if (n === 0 || n === 4) continue;
    const add = (s, e) => { const a = pt(i, j, s), b = pt(i, j, e); next.set(a, b); ends.add(b); };
    const hl = [], lh = []; for (let e = 0; e < 4; e++) if (c[e] && !c[(e+1)%4]) hl.push(e); else if (!c[e] && c[(e+1)%4]) lh.push(e);
    if (hl.length === 1) add(hl[0], lh[0]);
    else { const mid = dist((X(i)+X(i+1))/2, (Y(j)+Y(j+1))/2) >= v; for (const s of hl) add(s, mid ? (s+1)%4 : (s+3)%4); }
  }
  const out = [], take = (s) => { const ids = [s]; let k = s; while (next.has(k)) { const n = next.get(k); next.delete(k); if (n === s) return { ids, closed: true }; ids.push(n); k = n; } return { ids, closed: false }; };
  for (const s of [...next.keys()]) if (next.has(s) && !ends.has(s)) out.push(take(s));
  for (const s of [...next.keys()]) if (next.has(s)) out.push(take(s));
  return out.filter(o => o.ids.length > 1).map(o => ({ closed: o.closed, pts: refine(o.ids.map(i => pos.get(i)), o.closed, v, dist, cell) }));
}
function refine(pts, closed, v, dist, cell) {
  const out = [], onto = p => { for (let k = 0; k < 4; k++) { const e = 1e-4, d = dist(p[0], p[1]), gx = (dist(p[0]+e, p[1]) - d) / e, gy = (dist(p[0], p[1]+e) - d) / e, l = Math.hypot(gx, gy); if (Math.abs(d - v) < 5e-4 || l < 0.3) break; p = [p[0] + (v-d)*gx/l, p[1] + (v-d)*gy/l]; } return p; };
  const split = (a, b, n) => { if (n > 5) return; const m = [(a[0]+b[0])/2, (a[1]+b[1])/2], d = dist(m[0], m[1]); if (Math.abs(d - v) < CHORD) return; const q = onto(m); if (Math.hypot(q[0]-m[0], q[1]-m[1]) > cell || dist(q[0], q[1]) < v - CHORD) return; split(a, q, n+1); out.push(q); split(q, b, n+1); };
  for (let i = 0; i < pts.length; i++) { out.push(pts[i]); const b = pts[i+1] || (closed ? pts[0] : null); if (b) split(pts[i], b, 0); }
  return thin(out);
}
function thin(out) {                                    // drop points that lie on a straight run
  const keep = [out[0]]; let a = 0;
  for (let i = 1; i < out.length; i++) { const A = out[a], B = out[i+1]; if (!B) { keep.push(out[i]); break; }
    const l = Math.hypot(B[0]-A[0], B[1]-A[1]); let ok = l > 1e-9 && i - a < 400; for (let k = a + 1; ok && k <= i; k++) ok = Math.abs((out[k][0]-A[0])*(B[1]-A[1]) - (out[k][1]-A[1])*(B[0]-A[0])) / l < 0.002; if (!ok) { keep.push(out[i]); a = i; } }
  return keep;
}
