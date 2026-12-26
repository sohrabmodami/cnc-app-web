"use strict";
/* Minimal in-browser STEP (AP203/AP214) reader.
   Extracts REAL geometry only — no invented numbers:
   - straight edges  -> exact segment between the two vertex points
   - circular edges  -> arc sampled from the circle's center/radius/axis
   Returns { edges:[[ [x,y,z], ... ], ...], bbox:[minx,miny,minz,maxx,maxy,maxz],
             counts:{faces,circles,lines,edges,cyl} }.
   - b-spline edges  -> evaluated from their control points and knots
   Other curve types fall back to a straight chord (counted in counts.approx).
   Everything is returned in millimetres; `unit.k` is the scale that was applied,
   null when the file does not say which unit it uses. */

function stepUnit(text) {
  const SI = { MILLI: 1, CENTI: 10, DECI: 100, MICRO: 0.001, $: 1000 }, scale = def => {
    const c = /CONVERSION_BASED_UNIT\s*\(\s*'([^']*)'/i.exec(def), s = /SI_UNIT\s*\(\s*(?:\.([A-Z]+)\.|(\$))\s*,\s*\.METRE\.\s*\)/.exec(def);
    if (c) return { INCH: 25.4, FOOT: 304.8, MILLIMETRE: 1, MILLIMETER: 1 }[c[1].toUpperCase()] || null;
    return s ? SI[s[1] || s[2]] || null : null;
  };
  const isLength = d => /\bLENGTH_UNIT\b/.test(d), ids = new Set();
  for (const m of text.matchAll(/GLOBAL_UNIT_ASSIGNED_CONTEXT\s*\(\s*\(([^)]*)\)/g)) for (const r of m[1].match(/\d+/g) || []) ids.add(r);
  let defs = [...ids].map(i => (new RegExp("#" + i + "\\s*=\\s*([^;]*);").exec(text) || [])[1] || "").filter(isLength);
  if (!defs.length) defs = [...text.matchAll(/#\d+\s*=\s*(\([^;]*\bLENGTH_UNIT\b[^;]*);/g)].map(m => m[1]);
  const ks = [...new Set(defs.map(scale))], k = ks.length === 1 ? ks[0] : null;
  return { k, name: k === 25.4 ? "inch" : k === 1 ? "mm" : k ? "other" : "unknown" };
}

function parseStep(text) {
  const d0 = text.indexOf("DATA;");
  const d1 = text.indexOf("ENDSEC;", d0 < 0 ? 0 : d0);
  const body = text.slice(d0 < 0 ? 0 : d0 + 5, d1 < 0 ? text.length : d1);
  const recs = body.split(";");

  const P = Object.create(null);   // id -> [x,y,z]
  const D = Object.create(null);   // id -> [x,y,z]
  const VP = Object.create(null);  // id -> point id
  const A2P = Object.create(null); // id -> {loc, ax, rf}
  const CIR = Object.create(null); // id -> {pl, r}
  const CYL = Object.create(null); // id -> {pl, r}
  const BSP = Object.create(null); // id -> {deg, cps, knots}
  const SURF = Object.create(null);  // id -> {type, pl, par}
  const EL = Object.create(null);    // edge loop id -> oriented edge ids
  const OE = Object.create(null);    // oriented edge id -> edge curve id
  const BND = Object.create(null);   // face bound id -> loop id
  const faceRows = [];
  const edgeRows = [];
  const counts = { faces: 0, circles: 0, lines: 0, edges: 0, cyl: 0 };

  const num = /[-+]?[0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?/;
  const refId = s => { const m = /#(\d+)/.exec(s || ""); return m ? +m[1] : null; };
  const tuple = a => {
    const t = /\(([^()]*)\)/.exec(a);
    if (!t) return null;
    const n = t[1].split(",").map(parseFloat);
    return [n[0] || 0, n[1] || 0, n[2] || 0];
  };

  for (let r of recs) {
    r = r.trim();
    if (!r || r[0] !== "#") continue;
    const m = /^#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([\s\S]*)\)\s*$/.exec(r);
    if (!m) continue;
    const id = +m[1], type = m[2], args = m[3];

    switch (type) {
      case "CARTESIAN_POINT": P[id] = tuple(args); break;
      case "DIRECTION":       D[id] = tuple(args); break;
      case "VERTEX_POINT":    VP[id] = refId(args); break;
      case "AXIS2_PLACEMENT_3D": {
        const p = args.split(",");
        A2P[id] = { loc: refId(p[1]), ax: refId(p[2]), rf: refId(p[3]) };
        break;
      }
      case "CIRCLE": {
        const refs = args.match(/#\d+/g) || [];
        const last = refs[refs.length - 1] || "#0";
        const after = args.slice(args.lastIndexOf(last) + last.length);
        const rm = num.exec(after);
        CIR[id] = { pl: refs[0] ? +refs[0].slice(1) : null, r: rm ? parseFloat(rm[0]) : 0 };
        counts.circles++;
        break;
      }
      case "LINE": counts.lines++; break;
      case "B_SPLINE_CURVE_WITH_KNOTS": {
        // 'name', degree, (#cp,...), .form., .closed., .self., (mult,...), (knot,...), .spec.
        const lists = [...args.matchAll(/\(([^()]*)\)/g)].map(x => x[1]);
        const deg = /,\s*(\d+)\s*,\s*\(/.exec(args);
        if (deg && lists.length === 3) {
          const mult = lists[1].split(",").map(Number), kv = lists[2].split(",").map(parseFloat), knots = [];
          mult.forEach((n, i) => { for (let j = 0; j < n; j++) knots.push(kv[i]); });
          BSP[id] = { deg: +deg[1], cps: (lists[0].match(/#\d+/g) || []).map(refId), knots };
        }
        break;
      }
      case "ADVANCED_FACE": {
        const refs = (args.match(/#\d+/g) || []).map(x => +x.slice(1));
        faceRows.push({ bounds: refs.slice(0, -1), surf: refs[refs.length - 1], same: /\.T\.\s*$/.test(args) });
        counts.faces++;
        break;
      }
      case "FACE_OUTER_BOUND":
      case "FACE_BOUND": BND[id] = refId(args); break;
      case "EDGE_LOOP": EL[id] = (args.match(/#\d+/g) || []).map(x => +x.slice(1)); break;
      case "ORIENTED_EDGE": OE[id] = refId(args); break;
      case "PLANE":
      case "CONICAL_SURFACE":
      case "TOROIDAL_SURFACE":
      case "SPHERICAL_SURFACE": {
        const pl = refId(args), at = args.indexOf("#" + pl) + String(pl).length + 1;
        SURF[id] = { type: type.split("_")[0].toLowerCase(), pl,
                     par: args.slice(at).split(",").map(parseFloat).filter(v => !isNaN(v)) };
        break;
      }
      case "CYLINDRICAL_SURFACE": {
        const refs = args.match(/#\d+/g) || [];
        const last = refs[refs.length - 1] || "#0";
        const rm = num.exec(args.slice(args.lastIndexOf(last) + last.length));
        CYL[id] = { pl: refs[0] ? +refs[0].slice(1) : null, r: rm ? parseFloat(rm[0]) : 0 };
        counts.cyl++;
        break;
      }
      case "EDGE_CURVE": {
        const refs = (args.match(/#\d+/g) || []).map(x => +x.slice(1));
        edgeRows.push({ id, v1: refs[0], v2: refs[1], cv: refs[2], sense: /\.T\.\s*$/.test(args) });
        counts.edges++;
        break;
      }
    }
  }

  const unit = stepUnit(text), K = unit.k || 1;          // bring every length to millimetres
  if (K !== 1) {
    for (const id in P) P[id] = P[id].map(v => v * K);
    for (const id in CIR) CIR[id].r *= K;
    for (const id in CYL) CYL[id].r *= K;
    for (const id in SURF) { const s = SURF[id]; s.par = s.par.map((v, i) => s.type === "conical" && i ? v : v * K); }
  }
  counts.solids = (body.match(/=\s*MANIFOLD_SOLID_BREP\s*\(/g) || []).length;

  // vector helpers
  const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
  const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const len = a => Math.hypot(a[0], a[1], a[2]);
  const norm = a => { const l = len(a) || 1; return [a[0]/l, a[1]/l, a[2]/l]; };
  const ortho = z => Math.abs(z[0]) < 0.9 ? norm(cross(z, [1,0,0])) : norm(cross(z, [0,1,0]));

  function arc(c, p1, p2, closed, sense) {
    const pl = A2P[c.pl] || {};
    const ctr = P[pl.loc] || [0,0,0];
    let z = pl.ax != null && D[pl.ax] ? norm(D[pl.ax]) : [0,0,1];
    let xr = pl.rf != null && D[pl.rf] ? D[pl.rf] : ortho(z);
    xr = sub(xr, [z[0]*dot(xr,z), z[1]*dot(xr,z), z[2]*dot(xr,z)]);
    if (len(xr) < 1e-9) xr = ortho(z);
    xr = norm(xr);
    const y = cross(z, xr);
    const ang = p => { const dv = sub(p, ctr); return Math.atan2(dot(dv, y), dot(dv, xr)); };
    const a1 = ang(p1);
    let delta;
    if (closed) delta = 2 * Math.PI;
    else {
      delta = ang(p2) - a1;
      if (sense) { if (delta <= 1e-9) delta += 2 * Math.PI; }
      else       { if (delta >= -1e-9) delta -= 2 * Math.PI; }
    }
    const steps = Math.max(4, Math.ceil(Math.abs(delta) / (Math.PI / 18)));
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const a = a1 + delta * i / steps, ca = Math.cos(a) * c.r, sa = Math.sin(a) * c.r;
      out.push([ ctr[0] + ca*xr[0] + sa*y[0],
                 ctr[1] + ca*xr[1] + sa*y[1],
                 ctr[2] + ca*xr[2] + sa*y[2] ]);
    }
    return out;
  }

  // de Boor evaluation of a non-rational B-spline over its whole domain
  function spline(s) {
    const cp = s.cps.map(i => P[i]), p = s.deg, U = s.knots, n = cp.length - 1;
    if (cp.some(c => !c) || U.length !== n + p + 2) return null;
    const steps = Math.max(16, 4 * n), out = [];
    for (let q = 0; q <= steps; q++) {
      const u = U[p] + (U[n + 1] - U[p]) * q / steps;
      let k = p; while (k < n && u >= U[k + 1]) k++;
      const d = []; for (let j = 0; j <= p; j++) d.push(cp[k - p + j].slice());
      for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
        const i = k - p + j, w = U[i + p - r + 1] - U[i], a = w ? (u - U[i]) / w : 0;
        for (let c = 0; c < 3; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
      }
      out.push(d[p]);
    }
    return out;
  }
  // use the curve only if it really runs between the edge's two vertices
  function splineEdge(s, p1, p2) {
    const c = spline(s); if (!c) return null;
    const near = (a, b) => len(sub(a, b)) < 0.01, a = c[0], b = c[c.length - 1];
    return (near(a, p1) && near(b, p2)) || (near(a, p2) && near(b, p1)) ? c : null;
  }

  counts.approx = 0;               // edges drawn as a straight chord (unsupported curve)
  const lineIds = new Set();
  for (const m of body.matchAll(/#(\d+)\s*=\s*LINE\s*\(/g)) lineIds.add(+m[1]);
  const edges = [], edgeAt = Object.create(null);   // edge curve id -> index in edges
  const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const grow = p => {
    if (p[0] < bb[0]) bb[0] = p[0]; if (p[1] < bb[1]) bb[1] = p[1]; if (p[2] < bb[2]) bb[2] = p[2];
    if (p[0] > bb[3]) bb[3] = p[0]; if (p[1] > bb[4]) bb[4] = p[1]; if (p[2] > bb[5]) bb[5] = p[2];
  };

  for (const e of edgeRows) {
    const p1 = P[VP[e.v1]], p2 = P[VP[e.v2]];
    if (!p1 || !p2) continue;
    let poly;
    if (CIR[e.cv]) poly = arc(CIR[e.cv], p1, p2, e.v1 === e.v2, e.sense);
    else {
      poly = BSP[e.cv] ? splineEdge(BSP[e.cv], p1, p2) : null;
      if (!poly) { poly = [p1, p2]; if (!lineIds.has(e.cv)) counts.approx++; }
    }
    for (const q of poly) grow(q);
    edgeAt[e.id] = edges.length;
    edges.push(poly);
  }

  if (!isFinite(bb[0])) bb.splice(0, 6, 0, 0, 0, 0, 0, 0);

  // surfaces for feature recognition (centre, axis, radius)
  const placed = (map, zdefault) => {
    const out = [];
    for (const id in map) {
      const s = map[id], pl = A2P[s.pl];
      if (!pl) continue;
      const c = P[pl.loc]; if (!c) continue;
      const n = (pl.ax != null && D[pl.ax]) ? norm(D[pl.ax]) : zdefault;
      out.push({ c, n, r: s.r });
    }
    return out;
  };
  const circles = placed(CIR, [0, 0, 1]);
  const cylinders = placed(CYL, [0, 0, 1]);

  // faces with their surface, orientation and boundary polylines
  for (const id in CYL) SURF[id] = { type: "cylindrical", pl: CYL[id].pl, par: [CYL[id].r] };
  const faces = faceRows.map(f => {
    const s = SURF[f.surf], pl = s && A2P[s.pl];
    const loops = f.bounds.map(b => (EL[BND[b]] || []).map(o => edges[edgeAt[OE[o]]]).filter(Boolean));
    if (!s || !pl || !P[pl.loc]) return { type: "other", same: f.same, loops };
    return { type: s.type, c: P[pl.loc], n: pl.ax != null && D[pl.ax] ? norm(D[pl.ax]) : [0, 0, 1], par: s.par, same: f.same, loops };
  });
  // plane angle unit: STEP stores cone angles in the unit the file declares
  const deg = /CONVERSION_BASED_UNIT\s*\(\s*'DEGREE'/i.test(text);
  if (deg) for (const f of faces) if (f.type === "conical") f.par = [f.par[0], f.par[1] * Math.PI / 180];

  return { edges, bbox: bb, counts, circles, cylinders, faces, unit };
}
