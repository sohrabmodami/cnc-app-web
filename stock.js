"use strict";
/* Material removal. Each side of the block has its own height map; the part is
   what lies below all of them. Cutting moves lower the map, rapid moves are
   checked against it, and the result is compared with the target shape. */

function makeStock(fr, cell) {
  const nu = Math.ceil(2 * fr.hu / cell), nv = Math.ceil(2 * fr.hv / cell);
  return { fr, nu, nv, cu: 2 * fr.hu / nu, cv: 2 * fr.hv / nv, H: new Float32Array(nu * nv) };
}
/* Moves the tool from a to b. cut: lowers the map. Otherwise returns how deep
   the tool would run into material. `box` collects the changed cells. */
function sweep(S, tool, a, b, cut, box) {
  const R = tool.d / 2, { nu, nv, cu, cv, H } = S, { hu, hv } = S.fr;
  if (!(tool.type === "flat" && !tool.tip) && a.z !== b.z && (a.x !== b.x || a.y !== b.y)) {     // sloped move of a shaped tool: short level steps
    const n = Math.ceil(Math.hypot(b.x-a.x, b.y-a.y) / (cu * 0.7)); let w = 0, p = a;
    for (let i = 1; i <= n; i++) { const q = { x: a.x+(b.x-a.x)*i/n, y: a.y+(b.y-a.y)*i/n, z: a.z+(b.z-a.z)*i/n }, z = cut ? Math.max(p.z, q.z) : Math.min(p.z, q.z); w = Math.max(w, sweep(S, tool, { x: p.x, y: p.y, z }, { x: q.x, y: q.y, z }, cut, box)); p = q; }
    return w;
  }
  const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - R + hu) / cu)), i1 = Math.min(nu - 1, Math.floor((Math.max(a.x, b.x) + R + hu) / cu));
  const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - R + hv) / cv)), j1 = Math.min(nv - 1, Math.floor((Math.max(a.y, b.y) + R + hv) / cv));
  if (i1 < i0 || j1 < j0) return 0;
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx*dx + dy*dy, R2 = R * R + 1e-9, flat = tool.type === "flat" && !tool.tip, lo = Math.min(a.z, b.z); let hit = 0;
  if (lo >= 0) return 0;
  for (let j = j0; j <= j1; j++) { const y = (j + .5) * cv - hv - a.y;
    for (let i = i0; i <= i1; i++) { const x = (i + .5) * cu - hu - a.x; let z;
      if (L2 < 1e-12) { const r2 = x*x + y*y; if (r2 > R2) continue; z = flat ? lo : lo + toolProfile(tool, Math.sqrt(r2)); }
      else { const t = (x*dx + y*dy) / L2, px = x - dx*t, py = y - dy*t, h2 = px*px + py*py; if (h2 > R2) continue;
        if (flat) { const s = Math.sqrt((R2 - h2) / L2), t0 = Math.max(0, t - s), t1 = Math.min(1, t + s); if (t0 > t1) continue; z = Math.min(a.z + (b.z-a.z)*t0, a.z + (b.z-a.z)*t1); }
        else { const c = Math.min(1, Math.max(0, t)), r2 = (x-dx*c)**2 + (y-dy*c)**2; if (r2 > R2) continue; z = lo + toolProfile(tool, Math.sqrt(r2)); } }
      const k = j * nu + i;
      if (H[k] > z) { if (cut) { H[k] = z; if (S.id) S.id[k] = S.cur; if (box) { if (i < box[0]) box[0] = i; if (j < box[1]) box[1] = j; if (i > box[2]) box[2] = i; if (j > box[3]) box[3] = j; } } else hit = Math.max(hit, H[k] - z); }
    } }
  return hit;
}
/* Whole operation; returns the deepest rapid move into material. */
function runPath(S, tool, path) {
  let crash = 0, at = null;
  for (let i = 1; i < path.length; i++) { const cut = path[i].k !== "rapid", w = sweep(S, tool, path[i-1], path[i], cut); if (w > crash) { crash = w; at = i; } }
  return { crash, at };
}
/* Target height of a side at (x, y), straight from the recognised shapes.
   deep = true: lowest height the tool may reach, holes that go through count as
   open. deep = false: the height this setup has to reach, null = made elsewhere. */
function targetOf(su, O) {
  const D = su.frame.depth, ch = su.ops.filter(o => o.channel).map(o => o.channel);
  const floors = ch.map(c => c.floors.map(f => { const S = makeSection([]); for (const l of f) for (let i = 0; i < l.length; i++) S.lines.push([l[i], l[(i+1) % l.length]]); return S; }));
  const lv = su.prism ? su.prism.q.levels.map(l => ({ h: l.h, k: l.k })).concat(su.prism.through ? [{ h: -D, k: su.prism.q.S.length - 1 }] : []) : [];
  return (x, y, deep) => {
    let h = 0;
    for (const p of su.parts) {
      const P = p.prof.pts, r = Math.hypot(x - p.x, y - p.y); if (r > P[P.length-1][0]) continue;
      if (!deep && p.prof.open && !p.through && r < P[0][0]) return null;
      let z = p.z0 + profileAt(p.prof, r); if (p.split && !deep) z = Math.max(z, p.z0 + p.prof.segs[p.prof.segs.length-1].h1 - p.split);
      if (!deep && p.prof.open) z = Math.max(z, p.z0 + P[0][1]);                 // the rest is opened from the other side
      if (z < h) h = z;
    }
    ch.forEach((c, i) => { const cap = d => { if (d < c.r) h = Math.min(h, -Math.sqrt(c.r*c.r - d*d)); };
      for (const l of c.lines) cap(segDist({ a: l[0], b: l[1] }, x, y));
      for (const a of c.arcs) cap(segDist({ c: [a.x, a.y], r: a.R, a0: a.a0, a1: a.a1 }, x, y));
      for (const S of floors[i]) if (insideSection(S, x, y)) h = Math.min(h, -c.r); });
    if (lv.length) { const S = su.prism.q.S; let k = 0; for (const l of lv) { while (k <= l.k && !insideSection(S[k], x, y)) k++; if (k <= l.k) break; h = Math.min(h, l.h); } }
    return Math.max(h, -D);
  };
}
/* Compares the machined map with the target. `side` is the sideways tolerance:
   on a steep wall a cell on the edge may belong to either side of it. */
function compareStock(S, su, O, toolR) {
  const T = targetOf(su, O), D = su.frame.depth, side = 0.02, sharp = su.prism ? su.prism.q.sharp : [];
  const around = [[0,0],[side,0],[-side,0],[0,side],[0,-side],[side,side],[side,-side],[-side,side],[-side,-side]];
  const res = { gouge: 0, at: null, left: 0, leftAt: null, corner: 0, area: 0 };
  for (let j = 0; j < S.nv; j++) for (let i = 0; i < S.nu; i++) {
    const x = (i+.5)*S.cu - S.fr.hu, y = (j+.5)*S.cv - S.fr.hv, h = Math.max(-D, S.H[j*S.nu+i]);
    if (h < 0 && T(x, y, true) - h > 0.005) {
      const g = Math.min(...around.map(o => T(x+o[0], y+o[1], true))) - h; if (g > res.gouge) { res.gouge = g; res.at = [x, y, h]; }
    }
    const t = T(x, y, false); if (t === null || h - t <= 0.02) continue;
    const l = h - Math.max(...around.map(o => { const v = T(x+o[0], y+o[1], false); return v === null ? 0 : v; })); if (l <= 0.02) continue;
    if (sharp.some(p => Math.hypot(p[0]-x, p[1]-y) < (toolR || 0))) { res.corner++; continue; }        // a round tool cannot fill a sharp corner
    res.area += S.cu * S.cv; if (l > res.left) { res.left = l; res.leftAt = [x, y, h, t]; }
  }
  return res;
}
/* Independent check: every edge of the STEP file must still be on the part. */
function edgeCheck(parse, stocks) {
  let worst = 0, n = 0;
  for (const e of parse.edges) for (const p of e) { n++;
    for (const S of stocks) { const [x, y, h] = S.fr.to(p), i = Math.floor((x + S.fr.hu) / S.cu), j = Math.floor((y + S.fr.hv) / S.cv); let m = -Infinity;
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const a = i + u, b = j + v; m = Math.max(m, a < 0 || b < 0 || a >= S.nu || b >= S.nv ? 0 : S.H[b*S.nu+a]); }
      if (h - m > worst) worst = h - m; } }
  return { worst, n };
}
