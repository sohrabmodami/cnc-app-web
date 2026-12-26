"use strict";
/* CAM engine (browser). Recognises round holes from STEP geometry and plans a
   real drilling toolpath, then posts Siemens 802C .tap — one file per tool
   (per hole diameter), as the controller profile requires.

   Every PATH number is computed: hole positions, diameters and depths come
   straight from the STEP geometry; feeds, spindle rpm and peck depth come from
   the material settings / the user. No number is invented.

   Pockets, contours and slots need true BREP face/offset work (OCCT) and are
   the next engine milestone; this file does drilling only. */

/* ---------- number format (mirror of core/post/numfmt.py) ---------- */
function fmtNum(value, f) {
  const dec = f.decimals | 0;
  const v = +(+value).toFixed(dec);
  if (v === 0) return f.zero_as;
  const neg = v < 0;
  let s = Math.abs(v).toFixed(dec);
  if (f.strip_trailing_zeros && s.indexOf(".") >= 0) {
    s = s.replace(/0+$/, "");
    if (s.endsWith(".") && !f.keep_dot_for_integer) s = s.slice(0, -1);
  }
  if (f.strip_leading_zero && s.startsWith("0.") && s.length > 2) s = s.slice(1);
  if (f.decimal_sep && f.decimal_sep !== ".") s = s.replace(".", f.decimal_sep);
  return neg ? "-" + s : s;
}

/* ---------- 802C post (mirror of core/post/post.py) ---------- */
function post802c(moves, profile, meta) {
  const nf = profile.number_format, ff = profile.feed_number_format || nf;
  const mot = profile.motion, H = profile.heights, num = profile.numbering, fil = profile.file;
  const ctx = { safe_z: fmtNum(H.safe_z, nf), rpm: meta.rpm,
                tool_comment: meta.tool_comment ? (";" + meta.tool_comment) : null };
  const subst = line => {
    let o = line;
    for (const k in ctx) {
      const tok = "{" + k + "}";
      if (o.indexOf(tok) >= 0) { if (ctx[k] == null) return null; o = o.split(tok).join(String(ctx[k])); }
    }
    return o;
  };
  const body = [];
  for (const t of profile.setup_template) { const r = subst(t); if (r != null) body.push(r); }

  const gword = { rapid: mot.rapid, feed: mot.feed };
  let lastG = mot.rapid, lastF = null;
  const lastStr = { x: null, y: null, z: fmtNum(H.safe_z, nf) };
  for (const m of moves) {
    let chunk = ""; const gw = gword[m.kind];
    if (!mot.modal_motion || gw !== lastG) { chunk += gw; lastG = gw; }
    for (const axis of mot.axis_order) {
      const a = axis.toLowerCase(), val = m[a];
      if (val == null) continue;
      const s = fmtNum(val, nf);
      if (!mot.modal_axes || s !== lastStr[a]) { chunk += axis + s; lastStr[a] = s; }
    }
    if (m.kind === "feed" && m.f != null) {
      const fs = fmtNum(m.f, ff);
      if (!mot.modal_feed || fs !== lastF) { chunk += mot.feed_word + fs; lastF = fs; }
    }
    if (chunk === "") continue;
    body.push(chunk);
  }
  for (const t of profile.footer_template) { const r = subst(t); if (r != null) body.push(r); }

  const out = [fil.program_start.replace("{name}", meta.name)];
  let n = num.start;
  for (const line of body) { out.push(num.on_every_line ? (num.prefix + n + line) : line); n += num.step; }
  let txt = out.join(fil.line_ending);
  if (fil.trailing_blank_line) txt += fil.line_ending;
  return txt;
}

/* ---------- hole recognition ---------- */
function recognizeHoles(parse) {
  const circ = parse.circles || [];
  const prin = n => {
    const a = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])];
    const i = a[0] >= a[1] && a[0] >= a[2] ? 0 : (a[1] >= a[2] ? 1 : 2);
    return a[i] > 0.9 ? i : -1;
  };
  const hist = [0, 0, 0];
  for (const c of circ) { const p = prin(c.n); if (p >= 0) hist[p]++; }
  let AX = hist[0] >= hist[1] && hist[0] >= hist[2] ? 0 : (hist[1] >= hist[2] ? 1 : 2);
  if (hist[AX] === 0) AX = 2;
  const perp = [0, 1, 2].filter(i => i !== AX);

  const groups = new Map();
  for (const c of circ) {
    if (prin(c.n) !== AX) continue;
    const k = Math.round(c.c[perp[0]] * 10) / 10 + "," + Math.round(c.c[perp[1]] * 10) / 10 + "|" + Math.round(c.r * 100) / 100;
    let g = groups.get(k);
    if (!g) { g = { px: c.c[perp[0]], py: c.c[perp[1]], r: c.r, al: [] }; groups.set(k, g); }
    g.al.push(c.c[AX]);
  }
  const holes = [];
  for (const g of groups.values()) {
    const top = Math.max(...g.al), bot = Math.min(...g.al), depth = top - bot, dia = 2 * g.r;
    if (depth > 0.5 && dia >= 0.5 && dia <= 80)
      holes.push({ px: g.px, py: g.py, dia: +dia.toFixed(3), top, bot, depth: +depth.toFixed(3) });
  }
  // Drilled in one setup from the top face. A hole is accepted only if it is
  // proven open at that face: it starts there, or a full coaxial ring at least
  // as wide sits on the face directly above a short lead-in chamfer. Anything that
  // starts deeper is reported, never drilled: what lies above it is unknown.
  const faceTop = parse.bbox[AX + 3];
  // total angle covered at the face by edges concentric with the hole
  const ringAt = (h, gap) => {
    let sum = 0;
    for (const poly of parse.edges || []) {
      if (poly.length < 3) continue;
      const v = poly.map(p => [p[perp[0]] - h.px, p[perp[1]] - h.py]), R = Math.hypot(v[0][0], v[0][1]);
      if (R < h.dia / 2 - 1e-3 || R > h.dia / 2 + 2 * gap + 0.05) continue;
      if (!poly.every((p, i) => Math.abs(p[AX] - faceTop) < 0.02 && Math.abs(Math.hypot(v[i][0], v[i][1]) - R) < 0.02)) continue;
      for (let i = 1; i < v.length; i++) sum += Math.abs(Math.atan2(
        v[i - 1][0] * v[i][1] - v[i - 1][1] * v[i][0], v[i - 1][0] * v[i][0] + v[i - 1][1] * v[i][1]));
    }
    return sum;
  };
  for (const h of holes) {
    const gap = faceTop - h.top;
    h.startDepth = +gap.toFixed(3);
    h.reachable = gap <= 0.05 || (gap <= 1 && circ.some(c =>
      prin(c.n) === AX && Math.abs(c.c[AX] - faceTop) < 0.05 && c.r >= h.dia / 2 - 1e-6 &&
      Math.hypot(c.c[perp[0]] - h.px, c.c[perp[1]] - h.py) < 0.05)) ||
      (gap <= 1 && ringAt(h, gap) > 6.1);               // a full ring (2*pi) at the mouth
  }
  return { axis: AX, perp, holes, faceTop };
}

/* ---------- rapid-move safety check ----------
   Returns the number of unsafe moves. For drilling, everything below the top
   face counts as solid until this program has cut it: a rapid may go below the
   face only vertically, in a column already cut to that depth by a tool at
   least as wide. Milling samples: any rapid below the material top is unsafe. */
function checkRapids(part) {
  const pts = part.points, e = 0.001;
  let bad = 0;
  if (part.surface_z == null) {
    const cb = part.cut_bbox || part.bbox, top = cb[5];
    for (let i = 1; i < pts.length; i++) {
      const q = pts[i];
      if (q.k === "rapid" && q.z < top - 0.5 &&
          q.x >= cb[0] - e && q.x <= cb[3] + e && q.y >= cb[1] - e && q.y <= cb[4] + e) bad++;
    }
    return bad;
  }
  const top = part.surface_z, cut = new Map();
  const cleared = (p, d) => (cut.get(p.x + "," + p.y) || [])
    .reduce((z, c) => c.d >= d - e ? Math.min(z, c.z) : z, top);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (Math.min(a.z, b.z) >= top - e) continue;
    const lateral = Math.abs(a.x - b.x) > e || Math.abs(a.y - b.y) > e;
    if (lateral) { bad++; continue; }
    if (b.k === "rapid") { if (b.z < a.z && b.z < cleared(b, b.d) - e) bad++; continue; }
    if (a.z < cleared(b, b.d) - e) { bad++; continue; }
    const k = b.x + "," + b.y;
    if (!cut.has(k)) cut.set(k, []);
    cut.get(k).push({ d: b.d, z: b.z });
  }
  return bad;
}

/* ---------- helpers ---------- */
function nnOrder(hs) {
  if (hs.length < 2) return hs.slice();
  const rem = hs.slice(), out = [rem.shift()];
  while (rem.length) {
    const l = out[out.length - 1]; let bi = 0, bd = Infinity;
    for (let i = 0; i < rem.length; i++) { const d = Math.hypot(rem[i].x - l.x, rem[i].y - l.y); if (d < bd) { bd = d; bi = i; } }
    out.push(rem.splice(bi, 1)[0]);
  }
  return out;
}
function bboxOf(pts) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    if (p.x < b[0]) b[0] = p.x; if (p.y < b[1]) b[1] = p.y; if (p.z < b[2]) b[2] = p.z;
    if (p.x > b[3]) b[3] = p.x; if (p.y > b[4]) b[4] = p.y; if (p.z > b[5]) b[5] = p.z;
  }
  return b;
}
function sanitizeName(s) { return (String(s || "").replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 4)) || "PART"; }

/* ---------- drilling job ---------- */
function buildDrillJob(parse, choices, profile, base) {
  const rec = recognizeHoles(parse);
  const usable = rec.holes.filter(h => h.reachable);
  if (!usable.length) return { empty: true, holes: [] };

  const H = profile.heights, safe = H.safe_z, startZ = H.cut_start_z;
  const peck = +choices.peck, rpm = +choices.rpm, plunge = +choices.plunge;
  if (!(peck >= 0.5 && rpm > 0 && plunge > 0)) return { empty: true, holes: [] };  // never fall back to a guess

  // part -> machine: perp plane -> XY, hole axis -> Z with Z0 on the real top face.
  // (X, Z, +Y) is left-handed, so for a Y axis the second coordinate is negated;
  // without that the part would be machined mirrored.
  const r3 = v => +v.toFixed(3), b = parse.bbox, [i0, i1] = rec.perp;
  const sy = rec.axis === 1 ? -1 : 1, corner = choices.zero === "corner";
  const ox = corner ? b[i0] : (b[i0] + b[i0 + 3]) / 2;
  const oy = corner ? Math.min(sy * b[i1], sy * b[i1 + 3]) : sy * (b[i1] + b[i1 + 3]) / 2;
  const entry = rec.faceTop;
  const mh = usable.map(h => ({ x: r3(h.px - ox), y: r3(sy * h.py - oy), zBot: r3(h.bot - entry), dia: h.dia }));

  // one tool / file per diameter, largest first
  const byDia = new Map();
  for (const h of mh) { const d = h.dia.toFixed(2); if (!byDia.has(d)) byDia.set(d, []); byDia.get(d).push(h); }
  let groups = [...byDia.entries()].map(([d, hs]) => ({ dia: +d, holes: nnOrder(hs) })).sort((a, b) => b.dia - a.dia);
  if (choices.drills && choices.drills.length) {        // only the tools the user kept
    const sel = new Set(choices.drills.map(String));
    groups = groups.filter(g => sel.has(String(g.dia)));
  }
  if (!groups.length) return { empty: true, holes: [] };
  const selHoles = groups.reduce((s, g) => s + g.holes.length, 0);

  const points = [];
  let td = groups[0].dia;                               // tool diameter of the current move
  const push = (x, y, z, k) => points.push({ x: r3(x), y: r3(y), z: r3(z), k, d: td });
  const programs = [];
  const baseName = sanitizeName(base);

  push(groups[0].holes[0].x, groups[0].holes[0].y, safe, "rapid");
  let ti = 0;
  for (const g of groups) {
    ti++; td = g.dia;
    const moves = [];
    for (const h of g.holes) {
      const appr = startZ;                              // clearance above the real top face
      push(h.x, h.y, safe, "rapid");          moves.push({ kind: "rapid", x: h.x, y: h.y, z: safe });
      push(h.x, h.y, appr, "rapid");          moves.push({ kind: "rapid", x: h.x, y: h.y, z: appr });
      let cur = 0;                                      // feed from the clearance plane down
      while (cur > h.zBot + 1e-6) {
        const nx = Math.max(h.zBot, cur - peck);
        push(h.x, h.y, nx, "plunge");         moves.push({ kind: "feed", x: h.x, y: h.y, z: nx, f: plunge });
        cur = nx;
        if (cur > h.zBot + 1e-6) {            // peck retract to clear chips, then dive back
          push(h.x, h.y, appr, "rapid");      moves.push({ kind: "rapid", x: h.x, y: h.y, z: appr });
          const back = cur + Math.min(peck, 1);
          push(h.x, h.y, back, "rapid");      moves.push({ kind: "rapid", x: h.x, y: h.y, z: back });
        }
      }
      push(h.x, h.y, safe, "rapid");          moves.push({ kind: "rapid", x: h.x, y: h.y, z: safe });
    }
    const name = (baseName + "T" + ti).slice(0, profile.file.name_max_len || 8);
    const tap = post802c(moves, profile, { name, rpm, tool_comment: "TOOL D" + g.dia + " DRILL" });
    programs.push({ dia: g.dia, count: g.holes.length, name, tap });
  }

  const bbox = bboxOf(points), cut_bbox = bboxOf(points.filter(p => p.k === "plunge"));
  let cutMM = 0, rapMM = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    if (b.k === "plunge") cutMM += d; else rapMM += d;
  }
  const est = cutMM / plunge + rapMM / 2000 + selHoles * 0.03;

  return {
    name: baseName, title: "دریل از STEP",
    points,
    edges: parse.edges.map(poly => poly.map(p => [r3(p[i0] - ox), r3(sy * p[i1] - oy), r3(p[rec.axis] - entry)])),
    bbox, cut_bbox, rpm, surface_z: 0,
    stats: { moves: points.length, holes: selHoles, est_minutes: +est.toFixed(1) },
    features: groups.map(g => ({ dia: g.dia, count: g.holes.length })),
    programs
  };
}
