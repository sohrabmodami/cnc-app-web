"use strict";
/* Process planner: turns recognised features into setups, operations and tool
   paths. Everything is a fixed geometric rule; sizes and depths come from the
   STEP geometry. Tool sizes are limits computed from the geometry; the actual
   tool, speed and feed are the user's. */

/* Hole sizes that match a thread's core hole (ISO metric coarse, ISO 228 pipe).
   Only ever shown as a hint to check on the drawing. */
const THREADS = [[2.5,"M3"],[3.3,"M4"],[4.2,"M5"],[5,"M6"],[6.8,"M8"],[8.5,"M10"],[10.2,"M12"],[14,"M16"],[17.5,"M20"],
                 [8.566,"G1/8"],[11.445,"G1/4"],[14.95,"G3/8"],[18.631,"G1/2"]];
const threadHint = d => (THREADS.find(t => Math.abs(t[0] - d) < 0.012) || [])[1] || null;

const PLAN_DEFAULTS = { maxDrill: 13, through: 0.5, allow: 0.2, startZ: 2, deepRatio: 10 };
const opp = d => d ^ 1;
const num2 = v => String(+(+v).toFixed(2));

/* ---------- profiles seen from one side ----------
   pts: [radius, height] from the deepest point to the mouth; heights <= 0. */
function sidePart(rd, dir, from, to, open) {
  const up = !(dir & 1), face = up ? rd.segs[rd.segs.length - 1].hi : rd.segs[0].lo, z = h => up ? h - face : face - h;
  let pts = rd.wall.filter(w => w[2] >= from && w[2] <= to).map(w => [w[0], z(w[1])]);
  if (!up) pts.reverse();
  for (let i = 1; i < pts.length; i++) { pts[i][0] = Math.max(pts[i][0], pts[i-1][0]); pts[i][1] = Math.max(pts[i][1], pts[i-1][1]); }
  const segs = rd.segs.slice(from, to + 1).map(s => {
    const a = [s.rOf(s.hi), z(s.hi)], b = [s.rOf(s.lo), z(s.lo)], [T, B] = up ? [a, b] : [b, a];
    return { kind: s.kind, r1: T[0], h1: T[1], r2: B[0], h2: B[1], half: s.half, radius: s.radius, concave: s.concave };
  });
  if (up) segs.reverse();                               // mouth first
  return { pts, open, segs };
}
function profileAt(p, r) {
  const P = p.pts, n = P.length;
  if (r >= P[n - 1][0] - 1e-9) return 0;
  if (r < P[0][0] - 1e-9) return p.open ? -Infinity : P[0][1];
  let lo = 0, hi = n - 1;                               // last point with radius <= r
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (P[m][0] <= r + 1e-9) lo = m; else hi = m - 1; }
  const a = P[lo], b = P[lo + 1];
  if (!b) return a[1];
  const dr = b[0] - a[0];
  return dr < 1e-9 ? b[1] : a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, (r - a[0]) / dr));
}

/* ---------- tools ---------- */
function toolProfile(t, r) {                            // height of the tool bottom at radius r
  const R = t.d / 2;
  if (t.type === "ball") return R - Math.sqrt(Math.max(0, R * R - r * r));
  if (t.type === "drill") return r / Math.tan((t.angle || 118) * Math.PI / 360);
  if (t.type === "chamfer") return r / Math.tan((t.angle || 90) * Math.PI / 360);
  const c = t.tip || 0;                                 // flat or bull nose
  return r <= R - c ? 0 : c - Math.sqrt(Math.max(0, c * c - (r - R + c) * (r - R + c)));
}
/* Lowest tip height that does not cut into the profile (drop cutter). */
function tipAt(P, t, s, lim) {
  let m = lim; const R = t.d / 2, n = 40;
  for (let k = 0; k <= n; k++) { const r = R * k / n, h = P(s + r) - toolProfile(t, r); if (h > m) m = h; }
  return m;
}
function sMax(P, t, z, lim) {                           // furthest offset from the axis at height z
  if (tipAt(P, t, 0, lim) > z + 1e-6) return -1;
  let a = 0, b = 200;
  for (let i = 0; i < 44; i++) { const m = (a + b) / 2; if (tipAt(P, t, m, lim) <= z + 1e-6) a = m; else b = m; }
  return a;
}
/* Largest flat cutter that still reaches depth z on the axis. */
function maxCutter(P, z) {
  let a = 0, b = 200;
  for (let i = 0; i < 44; i++) { const m = (a + b) / 2; if (P(m - 1e-7) <= z + 1e-4) a = m; else b = m; }
  return 2 * a;
}

/* ---------- plan ---------- */
function buildPlan(feat, options) {
  const O = Object.assign({}, PLAN_DEFAULTS, options), bb = feat.bbox;
  const isChamfer = s => s.kind === "cone" && Math.abs(s.half - 45) < 1;
  const steps = (rd, dir) => rd.segs.filter((s, k) => dir & 1 ? k < rd.neck : k > rd.neck);

  // main side = the one with cavities and channels; it is machined last
  const score = [0, 0, 0, 0, 0, 0];
  for (const c of feat.channels) score[c.dir] += 1000;
  for (const q of feat.prisms) score[q.dir] += q.levels.length * 100;
  for (const r of feat.rounds) for (const d of [2 * r.a, 2 * r.a + 1]) {
    if (!(d & 1 ? r.openLo : r.openHi)) continue;
    const S = r.openLo && r.openHi ? steps(r, d) : r.segs;
    score[d] += 1 + S.reduce((n, s) => n + (s.kind === "fillet" ? 10 : s.kind === "cone" && s.half < 40 ? 10 : isChamfer(s) ? 0 : 2), 0);
  }
  const area = d => { const f = sideFrame(d, bb); return f.hu * f.hv; };
  const main = [4, 2, 0, 5, 3, 1].reduce((b, d) => score[d] > score[b] || (score[d] === score[b] && area(d) > area(b) * 1.001) ? d : b, 4);

  // sides that must be worked anyway
  const need = new Set(feat.channels.map(c => c.dir));
  const cutThrough = new Set();                         // through shapes: once, from the side already in use
  for (const q of feat.prisms) if (q.levels.length) need.add(q.dir);
  for (let a = 0; a < 3; a++) {
    const c = feat.prisms.filter(q => q.axis === a && q.through); if (!c.length) continue;
    const q = c.find(q => q.dir === main) || c.find(q => q.levels.length) || c[0]; cutThrough.add(q); need.add(q.dir);
  }
  for (const r of feat.rounds) {
    if (!(r.openLo && r.openHi)) { need.add(2 * r.a + (r.openLo ? 1 : 0)); continue; }
    for (const d of [2 * r.a, 2 * r.a + 1]) if (steps(r, d).length) need.add(d);
  }
  const setups = new Map(), at = d => { if (!setups.has(d)) setups.set(d, { dir: d, frame: sideFrame(d, bb), ops: [], parts: [] }); return setups.get(d); };

  const addPart = (rd, dir, from, to, open, extra) => {
    const su = at(dir), c = [0, 0, 0]; c[rd.i0] = rd.x; c[rd.i1] = rd.y; c[rd.a] = su.frame.o[rd.a];
    const l = su.frame.to(c), p = sidePart(rd, dir, from, to, open);
    c[rd.a] = dir & 1 ? rd.segs[0].lo : rd.segs[rd.segs.length - 1].hi;
    su.parts.push(Object.assign({ rd, x: l[0], y: l[1], z0: +su.frame.to(c)[2].toFixed(4), prof: p, through: false }, extra));
  };
  for (const r of feat.rounds) {
    const hi = 2 * r.a, lo = hi + 1, N = r.segs.length - 1;
    if (!(r.openLo && r.openHi)) { addPart(r, r.openHi ? hi : lo, 0, N, false); continue; }
    const pair = [hi, lo], wants = pair.filter(d => need.has(d));
    const nk = r.segs[r.neck], L = nk.hi - nk.lo, ratio = L / (2 * nk.rOf(nk.lo));
    const both = steps(r, hi).length && steps(r, lo).length;
    if (both && nk.kind === "cyl" && ratio > O.deepRatio && !pair.includes(main)) {   // long hole: from both ends
      addPart(r, hi, r.neck, N, true, { through: true, split: L / 2, ratio }); addPart(r, lo, 0, r.neck, true, { through: true, split: L / 2, ratio });
      continue;
    }
    let d = wants.length === 1 ? wants[0] : wants.length === 2 ? (pair.includes(main) ? opp(main) : hi) : pair.includes(main) ? main : hi;
    if (d === hi) { addPart(r, hi, r.neck, N, true, { through: true }); if (r.neck > 0) addPart(r, lo, 0, r.neck - 1, true); }
    else { addPart(r, lo, 0, r.neck, true, { through: true }); if (r.neck < N) addPart(r, hi, r.neck + 1, N, true); }
  }

  for (const q of feat.prisms) if (q.levels.length || cutThrough.has(q)) at(q.dir).prism = { q, through: cutThrough.has(q) };
  for (const su of setups.values()) planSetup(su, O, isChamfer);
  for (const c of feat.channels) {
    const len = c.lines.reduce((s, l) => s + Math.hypot(l[0][0] - l[1][0], l[0][1] - l[1][1]), 0);
    at(c.dir).ops.push({ kind: "channel", type: "ball", limit: 2 * c.r, exact: true, depth: c.r, channel: c, n: 1, len, rank: 3, targets: [] });
  }
  const list = [...setups.values()].filter(s => s.ops.length);
  const order = s => s.dir === main ? 3 : s.dir === opp(main) ? 0 : 1 + s.dir / 10;
  list.sort((a, b) => order(a) - order(b));
  let id = 0;
  list.forEach((s, i) => {
    s.n = i + 1; s.role = s.dir === main ? "main" : s.dir === opp(main) ? "back" : "side";
    s.ops = sortOps(s.ops); s.ops.forEach(o => { o.id = ++id; o.setup = s; describeOp(o, s, list, O); });
  });
  return { setups: list, main, ops: list.flatMap(s => s.ops), options: O, bbox: bb };
}

/* Split every part of a setup into operations and merge equal ones. */
function planSetup(su, O, isChamfer) {
  const ops = new Map();
  const add = (key, make, target) => {
    if (!ops.has(key)) ops.set(key, Object.assign({ targets: [], after: new Set() }, make));
    const o = ops.get(key); o.targets.push(target); o.key = key; return o;
  };
  for (const part of su.parts) {
    const S = part.prof.segs, P = r => profileAt(part.prof, r), done = new Set(), chain = [];
    part.cuts = [];
    // drilled sections, found from the shape under each cylinder
    // a through hole that ends just short of the far face (chamfer there) is cut
    // past that face, so no skin is left for the next setup
    const far = -su.frame.depth - part.z0, end = h => h - far <= 2 ? far : h;
    const drills = [];
    S.forEach((s, i) => {
      if (s.kind !== "cyl") return;
      const nx = S[i + 1], D = 2 * s.r1, last = i === S.length - 1;
      const cone = nx && nx.kind === "cone" && nx.half > 48 && nx.half < 76;
      if (cone) { drills.push({ i, D, angle: 2 * nx.half, top: s.h1, bot: s.h2 }); done.add(i); done.add(i + 1); }
      else if (last && part.through && D <= O.maxDrill) { drills.push({ i, D, angle: null, top: s.h1, bot: part.split ? s.h1 - part.split : end(s.h2), through: true }); done.add(i); }
    });
    const chamfers = []; S.forEach((s, i) => { if (!done.has(i) && isChamfer(s)) { chamfers.push(s); done.add(i); } });
    const rest = S.map((s, i) => i).filter(i => !done.has(i));

    if (rest.length) {
      const deep = S[rest[rest.length - 1]], thr = part.through && rest[rest.length - 1] === S.length - 1;
      const lim = thr ? end(deep.h2) - O.through : deep.h2, simple = rest.every(i => S[i].kind === "cyl");
      let tipMax = Infinity, sharp = false; const shelves = [];
      rest.forEach((i, k) => {
        const s = S[i], nr = i + 1 < S.length ? S[i + 1].r1 : 0, flat = s.r2 - nr > TOL && !(thr && k === rest.length - 1);
        if (s.concave) tipMax = Math.min(tipMax, s.radius);
        if (flat) { shelves.push(s.h2); if (!s.concave) sharp = true; }
      });
      // free of the drilled neck below: the floor is what the cutter has to reach
      const floorP = r => Math.max(P(r), lim), full = maxCutter(floorP, lim);
      const sig = rest.map(i => S[i].kind + num2(S[i].r1) + "," + num2(S[i].r2) + "," + num2(S[i].h2)).join(";");
      const base = { P: floorP, lim, shelves, tipMax: sharp ? 0 : tipMax, depth: -lim, simple, through: thr, sig, mouth: 2 * S[rest[0]].r1,
                     dias: rest.filter(i => S[i].kind === "cyl").map(i => ({ d: 2 * S[i].r1, h: -S[i].h2 })), flat: !thr };
      const T = { x: part.x, y: part.y, z0: part.z0 };
      if (simple) chain.push(add("bore|" + sig, Object.assign({ kind: "bore", type: "flat", limit: full, rank: 1 }, base), T));
      else {
        // roughing cutter: the widest one that still reaches a deep shelf
        let rl = full, rz = lim;
        for (const z of shelves) { const c = maxCutter(floorP, z); if (z > lim + 0.5 && c > rl * 1.3 && -z > 0.5 * -lim) { rl = c; rz = z; } }
        chain.push(add("rough|" + sig, Object.assign({ kind: "rough", type: "flat", limit: rl, rank: 1 }, base, { lim: rz, depth: -rz, fullLim: lim }), T));
        chain.push(add("finish|" + sig, Object.assign({ kind: "finish", type: "flat", limit: full, rank: 2 }, base, { roughLim: rz }), T));
      }
    }
    for (const d of drills) {
      const o = add("drill|" + num2(d.D) + "|" + (d.angle ? d.angle.toFixed(0) : "t") + "|" + num2(d.bot), { kind: "drill", type: "drill", limit: d.D, exact: true, angle: d.angle, rank: 0, through: !!d.through,
        depth: -d.bot, from: -d.top, split: part.split ? part.ratio : 0 }, { x: part.x, y: part.y, z0: part.z0, top: d.top, bot: d.bot });
      chain.push(o); d.op = o;
    }
    chain.sort((a, b) => (a.kind === "drill" ? a.from : 0) - (b.kind === "drill" ? b.from : 0));
    for (let i = 1; i < chain.length; i++) chain[i].after.add(chain[i - 1]);
    for (const c of chamfers) {
      const o = add("chamfer", { kind: "chamfer", type: "chamfer", angle: 90, limit: null, rank: 5, depth: 0 }, { x: part.x, y: part.y, z0: part.z0, r1: c.r1, r2: c.r2, h1: c.h1, P: r => Math.max(P(r), -1e6) });
      chain.forEach(q => o.after.add(q));
    }
  }
  // large through bores start from a hole made with a drill this setup uses anyway
  const list = [...ops.values()], dr = list.filter(o => o.kind === "drill" && o.through && !o.split).sort((a, b) => b.limit - a.limit);
  for (const b of list) if (b.kind === "bore" && b.through) {
    const d = dr.find(q => q.limit < b.limit * 0.6 && q.limit > b.limit * 0.3 && !q.after.size);
    if (d) { b.targets.forEach(t => d.targets.push({ x: t.x, y: t.y, z0: t.z0, top: 0, bot: b.lim + O.through, pre: true })); b.after.add(d); d.pre = b; }
  }
  for (const o of list) o.n = o.targets.filter(t => !t.pre).length;
  if (su.prism) {
    const { q, through } = su.prism, S = q.S, last = S.length - 1, L = q.limit;
    const lim = L ? (L > 2.5 ? L - 0.5 : L * 0.8) : 20, border = through ? borderVoid(q) : null;
    const lv = q.levels.map(l => ({ h: l.h, k: l.k })), base = { type: "flat", limit: lim, free: !L, prism: q, targets: [], n: 1, sharp: q.sharp.length };
    if (through && border.inner) lv.push({ h: -q.frame.depth, k: last, part: "inner", thr: true });
    if (lv.length) {
      const p = Object.assign({ kind: "pocket", rank: 0.5, levels: lv, depth: -lv[lv.length-1].h }, base);
      list.filter(o => o.targets.some(t => t.z0 < -TOL)).forEach(o => (o.after = o.after || new Set()).add(p));
      list.push(p);
    }
    if (through && border.outer) list.push(Object.assign({ kind: "outline", rank: 9, levels: [{ h: -q.frame.depth, k: last, part: "outer", thr: true }], depth: q.frame.depth }, base));
  }
  su.ops = list;
}

/* Void of the lowest cut: does it touch the rim of the block (outline), is
   some of it enclosed (openings)? `label` tells which one a point belongs to. */
function borderVoid(q) {
  const { hu, hv } = q.frame, n = 220, S = q.S, k = S.length - 1, g = new Int8Array(n * n), st = [];
  const free = (x, y) => S.every((s, j) => j > k || !insideSection(s, x, y));
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (free(hu * (2*(i+.5)/n - 1), hv * (2*(j+.5)/n - 1))) { g[j*n+i] = 1; if (!i || !j || i === n-1 || j === n-1) { g[j*n+i] = 2; st.push(j*n+i); } }
  while (st.length) { const c = st.pop(), i = c % n; for (const [d, ok] of [[1, i < n-1], [-1, i > 0], [n, c < n*n-n], [-n, c >= n]]) if (ok && g[c+d] === 1) { g[c+d] = 2; st.push(c+d); } }
  q.label = (x, y) => { const i = Math.floor((x/hu+1)/2*n), j = Math.floor((y/hv+1)/2*n); let m = 0;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) if (i+u >= 0 && j+v >= 0 && i+u < n && j+v < n) m = Math.max(m, g[(j+v)*n+i+u]); return m === 2 ? "outer" : "inner"; };
  return { inner: g.includes(1), outer: g.includes(2) };
}

function sortOps(ops) {                                 // respect dependencies, then rank, then size
  const left = ops.slice(), out = [];
  while (left.length) {
    const ready = left.filter(o => ![...(o.after || [])].some(a => left.includes(a)));
    const pick = (ready.length ? ready : left).sort((a, b) => a.rank - b.rank || (b.limit || 0) - (a.limit || 0))[0];
    out.push(pick); left.splice(left.indexOf(pick), 1);
  }
  return out;
}

/* Titles and reasons, all derived from the rule that produced the operation. */
function describeOp(o, su, list, O) {
  const D = o.limit ? "⌀" + num2(o.limit) : "", rows = [], notes = [];
  if (o.kind === "drill") {
    o.title = o.through ? "سوراخ راه‌به‌در" : "سوراخ کور"; if (o.split) o.title = "سوراخ بلند، از این سر";
    rows.push(["سوراخ", `${o.n} × ${D}`], ["تا عمق", num2(o.depth)]);
    if (o.pre) rows.push(["پیش‌سوراخ", `${o.pre.targets.length} جا، برای ⌀${num2(o.pre.limit)}`]);
    if (o.split) notes.push(`طول سوراخ ${Math.round(o.split)} برابر قطر است؛ از دو سر زده می‌شود.`);
    const t = threadHint(o.limit); if (t) notes.push(`قطر به رزوه‌ی ${t} می‌خورد؛ از نقشه مطمئن شو.`);
  } else if (o.kind === "bore") {
    const same = o.dias.length === 1;
    o.title = o.through ? (same ? "بورینگ" : "بورینگ پله‌ای") : same ? "سوراخ کف‌تخت" : "خزینه";
    rows.push(["تعداد", String(o.n)], ["قطر و عمق", o.dias.map(d => `⌀${num2(d.d)} تا ${num2(d.h)}`).join("، ")]);
    if (o.flat) notes.push("ته سوراخ تخت است؛ مته کف را مخروطی می‌کند.");
    if (!same) notes.push("همه‌ی قطرها در یک بستن، تا هم‌مرکز بمانند.");
  } else if (o.kind === "rough") {
    o.title = "خشن‌کاری حفره"; rows.push(["تعداد", String(o.n)], ["تا عمق", num2(o.depth)]);
    notes.push(`${num2(O.allow)} میلی‌متر برای پرداخت می‌ماند.`);
  } else if (o.kind === "finish") {
    o.title = "پرداخت حفره"; rows.push(["تعداد", String(o.n)], ["تا عمق", num2(o.depth)]);
    notes.push(o.tipMax === 0 ? "گوشه‌ی تیز دارد؛ شعاع نوک ابزار باید صفر باشد." : isFinite(o.tipMax) ? `کوچک‌ترین گوشه R${num2(o.tipMax)} است.` : "");
    notes.push(`گلوی ابزار باید بلندتر از ${num2(o.depth)} باشد.`);
  } else if (o.kind === "channel") {
    o.title = "شیار نیم‌گرد"; rows.push(["طول", num2(o.len)], ["عمق", num2(o.depth)]);
    notes.push(`شعاع فرز سرگرد باید دقیقاً ${num2(o.channel.r)} باشد.`);
  } else if (o.kind === "pocket") {
    const thr = o.levels.some(l => l.thr), d = o.levels.filter(l => !l.thr).map(l => num2(-l.h));
    o.title = d.length ? "پاکت" : "بازشوی راه‌به‌در";
    rows.push(["تا عمق", d.concat(thr ? ["راه‌به‌در"] : []).join("، ")]);
    if (o.sharp) notes.push(`${o.sharp} گوشه‌ی تیز دارد؛ فرز گرد است و به اندازه‌ی شعاعش در گوشه جا می‌ماند.`);
  } else if (o.kind === "outline") {
    o.title = "دور قطعه"; rows.push(["تا عمق", num2(o.depth)]);
    notes.push("آخر این مرحله قطعه از بلوک جدا می‌شود؛ قبلش باید مهار شده باشد.");
  } else {
    o.title = "پخ لبه‌ها"; const w = [...new Set(o.targets.map(t => num2(t.r1 - t.r2)))];
    rows.push(["تعداد", String(o.targets.length)], ["اندازه", w.join("، ")]);
  }
  o.rows = rows; o.notes = notes.filter(Boolean);
  if (o === su.ops[0]) {
    if (su.role === "back" && list.length > 1) o.notes.unshift("اول پشت قطعه؛ رویه‌ی اصلی آخر زده می‌شود تا سالم بماند.");
    if (su.role === "main" && list.length > 1) o.notes.unshift("رویه‌ی اصلی آخر از همه، تا در بستن‌های دیگر خط نیفتد.");
  }
}

/* ---------- tool choice ----------
   Largest library tool that fits; otherwise the size the geometry asks for,
   marked so the user knows the library does not have it. */
const LIB_TYPE = { flat: "endmill_flat", ball: "ballnose", drill: "drill", chamfer: "chamfer" };
function chooseTool(op, library) {
  const lib = (library || []).filter(t => t.type === LIB_TYPE[op.type] && +t.diameter > 0);
  let hit;
  if (op.free && !lib.length) return { type: "flat", d: 10, tip: 0, angle: null, inLibrary: false };
  if (op.exact) hit = lib.find(t => Math.abs(t.diameter - op.limit) < 0.011);
  else if (op.kind === "chamfer") hit = lib[0];
  else hit = lib.filter(t => t.diameter <= op.limit + 1e-6 && t.diameter > op.limit * 0.25).sort((a, b) => b.diameter - a.diameter)[0];
  const down = v => v >= 1 ? Math.floor(v * 2 + 1e-6) / 2 : +v.toFixed(2);
  const d = hit ? +hit.diameter : op.exact ? +op.limit.toFixed(3) : op.kind === "chamfer" ? 10 : Math.min(down(op.limit), 20);
  return { type: op.type, d, tip: 0, angle: op.type === "drill" ? (op.angle ? Math.round(op.angle * 10) / 10 : (hit && hit.point_angle) || 118) : op.type === "chamfer" ? 90 : null, inLibrary: !!hit };
}
/* Working steps, shown to the user as editable suggestions. */
function defaultSteps(op, tool) {
  if (op.type === "drill") return { peck: +Math.max(0.5, tool.d).toFixed(1) };
  if (op.type === "chamfer") return {};
  if (op.type === "ball") return { ap: +(tool.d / 4).toFixed(2) };
  if (op.prism) return { ap: +(tool.d / 4).toFixed(2), ae: +(tool.d * 0.35).toFixed(2) };
  return op.kind === "finish" ? { ap: +(tool.d / 5).toFixed(2), step: 0.2 } : { ap: +(tool.d / 4).toFixed(2) };
}
