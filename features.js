"use strict";
/* Feature recognition from STEP faces. Pure geometry, no guesses.

   Recognised: round features (any stack of coaxial cylinders, cones and fillets,
   open at a face of the block or on a floor), half-round channels cut into a
   face, and prismatic shapes (prism.js).
   Every other face is counted in `unknown`, so the app can say what it does
   not cover instead of silently leaving it out.

   A side of the block is a direction index: 0:+X 1:-X 2:+Y 3:-Y 4:+Z 5:-Z. */

const DIRS = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
const TOL = 0.02;
const v3dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const v3cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];

/* Right-handed frame of a side: w = outward normal, u = longer edge, v = w x u.
   Local coordinates are centred on the face, height 0 at the face. */
function sideFrame(dir, bbox) {
  const w = DIRS[dir], ax = dir >> 1, [a, b] = [0, 1, 2].filter(i => i !== ax);
  const L = i => bbox[i + 3] - bbox[i], iu = L(a) >= L(b) ? a : b;
  const u = [0, 0, 0]; u[iu] = 1;
  const v = v3cross(w, u), iv = v.findIndex(x => Math.abs(x) > 0.5);
  const o = [0, 1, 2].map(i => i === ax ? (dir & 1 ? bbox[i] : bbox[i + 3]) : (bbox[i] + bbox[i + 3]) / 2);
  return { dir, u, v, w, o, hu: L(iu) / 2, hv: L(iv) / 2, depth: L(ax),
    to: p => { const d = [p[0]-o[0], p[1]-o[1], p[2]-o[2]]; return [v3dot(d, u), v3dot(d, v), v3dot(d, w)]; },
    from: q => [0, 1, 2].map(i => o[i] + u[i]*q[0] + v[i]*q[1] + w[i]*q[2]) };
}

function recognizeFeatures(parse) {
  const bb = parse.bbox, faces = parse.faces || [], used = new Array(faces.length).fill(null);
  const axisOf = n => { for (let i = 0; i < 3; i++) if (Math.abs(n[i]) > 0.99999) return i; return -1; };
  const ptsOf = f => { const o = []; for (const l of f.loops) for (const e of l) for (const p of e) o.push(p); return o; };
  const info = faces.map(f => ({ f, a: f.n ? axisOf(f.n) : -1, pts: ptsOf(f) }));

  // ---- outer faces of the block ----
  info.forEach((q, i) => {
    if (q.f.type !== "plane" || q.a < 0 || !q.pts.length) return;
    for (const lim of [bb[q.a], bb[q.a + 3]])
      if (q.pts.every(p => Math.abs(p[q.a] - lim) < TOL)) used[i] = "block";
  });

  // ---- half-round channels: cylinders and bends whose centre lies on a face ----
  const channels = [];
  const chanOf = (dir, r) => {
    let c = channels.find(c => c.dir === dir && Math.abs(c.r - r) < 1e-3);
    if (!c) channels.push(c = { dir, r, frame: sideFrame(dir, bb), lines: [], arcs: [], floors: [] });
    return c;
  };
  const level = dir => dir & 1 ? bb[dir >> 1] : bb[(dir >> 1) + 3];
  const within = (q, dir, r) => q.pts.every(p => {     // stays between the face and depth r
    const h = (p[dir >> 1] - level(dir)) * (dir & 1 ? -1 : 1); return h < TOL && h > -r - TOL; });
  info.forEach((q, i) => {
    if (used[i] || q.f.same || q.a < 0 || !q.pts.length) return;
    if (q.f.type === "cylindrical") {
      const r = q.f.par[0], c = q.f.c;
      for (let dir = 0; dir < 6; dir++) {
        if (dir >> 1 === q.a || Math.abs(c[dir >> 1] - level(dir)) > TOL || !within(q, dir, r)) continue;
        const ch = chanOf(dir, r), A = c.slice(), B = c.slice();
        A[q.a] = Math.min(...q.pts.map(p => p[q.a])); B[q.a] = Math.max(...q.pts.map(p => p[q.a]));
        ch.lines.push([ch.frame.to(A), ch.frame.to(B)]); used[i] = ch; break;
      }
    } else if (q.f.type === "toroidal") {
      const [R, r] = q.f.par, dir = [2 * q.a, 2 * q.a + 1].find(d => Math.abs(q.f.c[q.a] - level(d)) < TOL);
      if (dir === undefined || !within(q, dir, r)) return;
      const ch = chanOf(dir, r), cc = ch.frame.to(q.f.c);
      const s = q.pts.map(p => { const l = ch.frame.to(p); return Math.atan2(l[1] - cc[1], l[0] - cc[0]); }).sort((a, b) => a - b);
      let gap = s[0] + 2 * Math.PI - s[s.length - 1], from = s[0];
      for (let k = 1; k < s.length; k++) if (s[k] - s[k - 1] > gap) { gap = s[k] - s[k - 1]; from = s[k]; }
      ch.arcs.push({ x: cc[0], y: cc[1], R, a0: from, a1: from + 2 * Math.PI - gap }); used[i] = ch;
    }
  });
  info.forEach((q, i) => {                              // round ends and flat floors of the bends
    if (used[i] || !q.pts.length) return;
    if (q.f.type === "spherical" && !q.f.same) {
      const ch = channels.find(c => { const l = c.frame.to(q.f.c);
        return Math.abs(l[2]) < TOL && Math.abs(q.f.par[0] - c.r) < 1e-3 &&
          c.lines.some(s => s.some(e => Math.hypot(e[0] - l[0], e[1] - l[1]) < TOL)); });
      if (ch) used[i] = ch;
    } else if (q.f.type === "plane" && q.a >= 0) {
      const ch = channels.find(c => c.dir >> 1 === q.a && q.pts.every(p => Math.abs(c.frame.to(p)[2] + c.r) < TOL));
      if (ch) { ch.floors.push(q.f.loops.map(l => chainLoop(l.map(e => e.map(p => ch.frame.to(p).slice(0, 2)))))); used[i] = ch; }
    }
  });
  for (const c of channels) c.lines = mergeLines(c.lines);

  // ---- round features: coaxial cylinders, cones and fillets ----
  const groups = [], rounds = [], rejected = [];
  info.forEach((q, i) => {
    if (used[i] || q.a < 0 || !["cylindrical", "conical", "toroidal"].includes(q.f.type) || !q.pts.length) return;
    const [i0, i1] = [0, 1, 2].filter(k => k !== q.a);
    let g = groups.find(g => g.a === q.a && Math.hypot(g.x - q.f.c[i0], g.y - q.f.c[i1]) < TOL);
    if (!g) groups.push(g = { a: q.a, i0, i1, x: q.f.c[i0], y: q.f.c[i1], items: [] });
    g.items.push(i);
  });
  for (const g of groups) {
    const r = buildRound(g, info, bb);
    if (r.error) { rejected.push({ why: r.error, items: g.items }); continue; }
    g.items.forEach(i => used[i] = r); rounds.push(r);
  }
  info.forEach((q, i) => {                              // flat shelves inside a round feature
    if (used[i] || q.f.type !== "plane" || q.a < 0 || !q.pts.length) return;
    const r = rounds.find(r => r.a === q.a && q.pts.every(p => {
      const d = Math.hypot(p[r.i0] - r.x, p[r.i1] - r.y);
      return r.wall.some(w => Math.abs(w[1] - p[q.a]) < TOL && Math.abs(w[0] - d) < TOL); }));
    if (r) { used[i] = r; r.shelves.push(q.pts[0][q.a]); }
  });

  const prisms = recognizePrisms(info, used, bb);

  const unknown = {};
  let nUnknown = 0;
  info.forEach((q, i) => { if (!used[i]) { unknown[q.f.type] = (unknown[q.f.type] || 0) + 1; nUnknown++; } });
  // keep only refusals that nothing else explained
  const open = rejected.filter(r => r.items.some(i => !used[i])).map(r => ({ why: r.why, faces: r.items.length }));
  return { bbox: bb, rounds, channels, prisms, unknown, nUnknown, nFaces: faces.length, rejected: open };
}

/* Join edge polylines of one loop end to end. */
function chainLoop(parts) {
  const left = parts.map(p => p.slice()), out = left.shift() || [], near = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1]) < TOL;
  const canFlip = left.length && !left.some(p => near(p[0], out[out.length - 1]) || near(p[p.length - 1], out[out.length - 1]));
  if (canFlip) out.reverse();
  while (left.length) {
    const e = out[out.length - 1];
    let i = left.findIndex(p => near(p[0], e)), rev = false;
    if (i < 0) { i = left.findIndex(p => near(p[p.length - 1], e)); rev = true; }
    if (i < 0) break;
    const p = left.splice(i, 1)[0]; if (rev) p.reverse();
    out.push(...p.slice(1));
  }
  return out;
}

/* Two halves of a channel give the same centre line twice; keep the union. */
function mergeLines(lines) {
  const by = new Map();
  for (const [a, b] of lines) {
    const k = Math.abs(a[0] - b[0]) > Math.abs(a[1] - b[1]) ? 0 : 1, key = k + "|" + a[1 - k].toFixed(2);
    if (!by.has(key)) by.set(key, { k, c: a[1 - k], iv: [] });
    by.get(key).iv.push([Math.min(a[k], b[k]), Math.max(a[k], b[k])]);
  }
  const out = [];
  for (const { k, c, iv } of by.values()) {
    iv.sort((p, q) => p[0] - q[0]);
    let cur = iv[0].slice();
    const flush = () => { const A = [0, 0], B = [0, 0]; A[k] = cur[0]; B[k] = cur[1]; A[1 - k] = B[1 - k] = c; out.push([A, B]); };
    for (const s of iv.slice(1)) { if (s[0] <= cur[1] + TOL) cur[1] = Math.max(cur[1], s[1]); else { flush(); cur = s.slice(); } }
    flush();
  }
  return out;
}

/* Wall of a coaxial group as segments ordered along the axis, bottom to top.
   Refused unless it is a complete, connected round hole that a straight tool
   can reach from a face of the block. */
function buildRound(g, info, bb) {
  const { a, i0, i1 } = g, segs = [], BINS = 72;
  let inward = 0;
  for (const i of g.items) {
    const { f, pts } = info[i], hs = pts.map(p => p[a]), rad = p => Math.hypot(p[i0] - g.x, p[i1] - g.y);
    const lo = Math.min(...hs), hi = Math.max(...hs);
    let rOf, kind, key, radius = null, half = null;
    if (f.type === "cylindrical") {
      if (f.same) return { error: "برجستگی گرد" };
      const r = f.par[0]; rOf = () => r; kind = "cyl"; key = "y" + r.toFixed(3); inward++;
    } else if (f.type === "conical") {
      if (f.same) return { error: "مخروط بیرونی" };
      const t = Math.tan(f.par[1]) * Math.sign(f.n[a]), r0 = f.par[0], c = f.c[a];
      rOf = h => Math.max(0, r0 + t * (h - c)); kind = "cone"; inward++;
      key = "o" + t.toFixed(4) + "|" + (r0 - t * c).toFixed(2); half = Math.abs(f.par[1]) * 180 / Math.PI;
    } else {
      const [R, m] = f.par, c = f.c[a];
      const side = pts.reduce((s, p) => s + rad(p) - R, 0) >= 0 ? 1 : -1;
      if (R < m || hs.some(h => Math.abs(h - c) > m + TOL)) return { error: "چنبره‌ی نامتعارف" };
      rOf = h => R + side * Math.sqrt(Math.max(0, m * m - (h - c) * (h - c))); kind = "fillet"; radius = m;
      key = "t" + R.toFixed(3) + "|" + c.toFixed(2) + "|" + side;
    }
    const bins = new Uint8Array(BINS);                  // angular coverage from the face boundary
    for (const l of f.loops) for (const e of l) for (let k = 1; k < e.length; k++) {
      if (rad(e[k - 1]) < 1e-3 || rad(e[k]) < 1e-3) continue;
      const p = Math.atan2(e[k-1][i1] - g.y, e[k-1][i0] - g.x);
      let d = Math.atan2(e[k][i1] - g.y, e[k][i0] - g.x) - p;
      if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
      for (let s = 0, n = Math.ceil(Math.abs(d) / 0.04); s < n; s++)
        bins[Math.floor(((p + d * (s + .5) / n) / (2 * Math.PI) + 2) % 1 * BINS)] = 1;
    }
    const s = segs.find(s => s.key === key && lo <= s.hi + TOL && hi >= s.lo - TOL);
    if (s) { s.lo = Math.min(s.lo, lo); s.hi = Math.max(s.hi, hi); for (let k = 0; k < BINS; k++) s.bins[k] |= bins[k]; }
    else segs.push({ key, kind, lo, hi, rOf, bins, radius, half, concave: kind === "fillet" && !f.same });
  }
  if (!inward) return { error: "سطح بیرونی" };
  for (const s of segs) if (s.bins.reduce((x, y) => x + y, 0) < BINS - 2) return { error: "گرد کامل نیست" };
  segs.sort((p, q) => p.lo - q.lo || p.hi - q.hi);
  for (let k = 1; k < segs.length; k++) if (Math.abs(segs[k].lo - segs[k - 1].hi) > 0.03) return { error: "پیوسته نیست" };

  const wall = [];                                      // [r, h, segment index]
  segs.forEach((s, k) => {
    const n = s.kind === "fillet" ? 48 : 1;
    for (let j = 0; j <= n; j++) {                      // cosine spacing: accurate near tangency
      const u = n > 1 ? (1 - Math.cos(Math.PI * j / n)) / 2 : j, h = s.lo + (s.hi - s.lo) * u;
      wall.push([s.rOf(h), h, k]);
    }
  });
  // a mouth lies on a face of the block or on a flat floor or step facing the same way
  const mouth = (h, r, sg) => Math.abs(h - (sg > 0 ? bb[a + 3] : bb[a])) < TOL || info.some(q => q.f.type === "plane" && q.a === a &&
    q.f.n[a] * (q.f.same ? 1 : -1) * sg > 0.9 && q.pts.some(p => Math.abs(p[a] - h) < TOL && Math.abs(Math.hypot(p[i0] - g.x, p[i1] - g.y) - r) < TOL));
  const sL = segs[0], sH = segs[segs.length - 1], openLo = mouth(sL.lo, sL.rOf(sL.lo), -1), openHi = mouth(sH.hi, sH.rOf(sH.hi), 1);
  if (!openLo && !openHi) return { error: "دهانه‌اش روی هیچ رویه‌ای نیست" };
  const rMin = s => Math.min(s.rOf(s.lo), s.rOf(s.hi));
  let neck = 0;                                         // narrowest part; on a tie the bore, not its chamfer
  segs.forEach((s, k) => { const d = rMin(s) - rMin(segs[neck]); if (d < -1e-3 || (d < 1e-3 && s.kind === "cyl" && segs[neck].kind !== "cyl")) neck = k; });
  const mono = (from, to, dir) => {
    let p = null;
    for (const w of wall) { if (w[2] < from || w[2] > to) continue; if (p !== null && dir * (w[0] - p) < -0.005) return false; p = w[0]; }
    return true;
  };
  const N = segs.length - 1;
  const reach = openLo && openHi ? mono(neck, N, 1) && mono(0, neck, -1) : openHi ? mono(0, N, 1) : mono(0, N, -1);
  if (!reach) return { error: "زیربرش" };
  return { a, i0, i1, x: g.x, y: g.y, segs, wall, openLo, openHi, neck, shelves: [] };
}
