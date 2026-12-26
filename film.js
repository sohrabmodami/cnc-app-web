"use strict";
/* Machining film: the solid block, cut live by the real tool paths, drawn with
   WebGL2. The part is the space below one height map per setup, so the picture
   is the material simulation itself, not a prepared animation. */

const FILM_FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray; precision highp usampler2DArray;
uniform sampler2DArray uH, uC; uniform usampler2DArray uI;
uniform int uN, uS, uAA, uCur, uShadow;
uniform mat3 uM[6]; uniform vec3 uHalf[6]; uniform vec2 uCell[6]; uniform ivec2 uDim[6];
uniform vec2 uRes; uniform float uF, uGround, uHatch;
uniform vec3 uEye, uR, uU, uW;
uniform vec3 uCut;                       // plane y, kept side, on
uniform vec4 uTip;                       // tip x y z, visible
uniform vec4 uTool;                      // radius, type, tan(half angle), flute length
uniform vec3 uHold;                      // shank end, holder radius, holder end (above the tip)
out vec4 outC;
const float E = 2e-3; const int T = 16;
uniform vec3 uL;                         // towards the light, turns with the picture and not with the part
vec3 O[6]; vec3 D[6];

void rays(vec3 ro, vec3 rd) {
  for (int s = 0; s < uN; s++) { O[s] = uM[s] * (ro + vec3(0, 0, uHalf[uS].z)) - vec3(0, 0, uHalf[s].z); D[s] = uM[s] * rd; }
}
ivec2 cellAt(int s, vec2 p) { return clamp(ivec2(floor((p + uHalf[s].xy) / uCell[s])), ivec2(0), uDim[s] - 1); }
float leave(vec3 q, vec3 d, vec2 lo, vec2 hi, float z) {
  float x = d.x > 0. ? (hi.x - q.x) / d.x : d.x < 0. ? (lo.x - q.x) / d.x : 1e9;
  float y = d.y > 0. ? (hi.y - q.y) / d.y : d.y < 0. ? (lo.y - q.y) / d.y : 1e9;
  return max(0., min(min(x, y), d.z < 0. ? (z - q.z) / d.z : 1e9));
}
// Walks cell by cell through the removed material until something solid is met.
bool march(float t, float t1, int limit, out float hit, out int hs) {
  hs = -1;
  for (int i = 0; i < limit; i++) {
    float adv = -1.;
    for (int s = 0; s < uN; s++) {
      vec3 q = O[s] + D[s] * t; ivec2 c = cellAt(s, q.xy), k = c / T;
      float z = texelFetch(uC, ivec3(k, s), 0).r, e = -1.;
      if (q.z > z + E) e = leave(q, D[s], vec2(k * T) * uCell[s] - uHalf[s].xy, vec2((k + 1) * T) * uCell[s] - uHalf[s].xy, z);
      else { z = texelFetch(uH, ivec3(c, s), 0).r; if (q.z > z + E) e = leave(q, D[s], vec2(c) * uCell[s] - uHalf[s].xy, vec2(c + 1) * uCell[s] - uHalf[s].xy, z); }
      if (e > adv) { adv = e; hs = s; }
    }
    if (adv < 0.) { hit = t; return true; }
    t += adv + 1e-3;
    if (t >= t1) return false;
  }
  hit = t; return true;
}
bool slab(vec3 ro, vec3 rd, vec3 lo, vec3 hi, out float t0, out float t1, out vec3 n) {
  vec3 a = (lo - ro) / rd, b = (hi - ro) / rd, m = min(a, b), M = max(a, b);
  t0 = max(m.x, max(m.y, m.z)); t1 = min(M.x, min(M.y, M.z));
  n = t0 == m.x ? vec3(-sign(rd.x), 0, 0) : t0 == m.y ? vec3(0, -sign(rd.y), 0) : vec3(0, 0, -sign(rd.z));
  return t1 > max(t0, 0.);
}
float hAt(int s, ivec2 c) { return texelFetch(uH, ivec3(clamp(c, ivec2(0), uDim[s] - 1), s), 0).r; }
vec3 surfaceN(int s, vec3 q, vec3 d) {   // normal from the height map around the hit
  ivec2 c = cellAt(s, q.xy + d.xy * 2e-3); float w = uCell[s].x, h = hAt(s, c);
  bool top = h < q.z + 2. * E, steep = false; vec2 g = vec2(0);
  if (abs(h - q.z) < 2.5 * w) {
    for (int a = 0; a < 2; a++) { ivec2 o = a == 0 ? ivec2(1, 0) : ivec2(0, 1); float p = hAt(s, c + o) - h, m = h - hAt(s, c - o);
      bool P = abs(p) < 2.5 * w, M = abs(m) < 2.5 * w; if (top ? !P && !M : !P || !M) steep = true; float v = P && M ? .5 * (p + m) : P ? p : M ? m : 0.; if (a == 0) g.x = v / uCell[s].x; else g.y = v / uCell[s].y; }
    if (!steep) return normalize(vec3(-g, 1));
  }
  vec2 n = vec2(0);
  for (int j = -4; j <= 4; j++) for (int i = -4; i <= 4; i++) if (i * i + j * j <= 18) n += vec2(i, j) * (hAt(s, c + ivec2(i, j)) > q.z + E ? -1. : 1.);
  return dot(n, n) > 0. ? vec3(normalize(n), 0) : normalize(-vec3(d.xy, 0) + vec3(0, 0, 1e-4));
}
// Tool: tip, flutes, shank and holder as bodies of revolution. 0 = missed.
void cyl(vec3 p, vec3 d, float r, float a, float b, int id, inout float t, inout vec3 n, inout int m) {
  float A = dot(d.xy, d.xy), B = dot(p.xy, d.xy), C = dot(p.xy, p.xy) - r * r, q = B * B - A * C;
  if (A > 1e-9 && q > 0.) { float u = (-B - sqrt(q)) / A, z = p.z + d.z * u; if (u > 0. && u < t && z >= a && z <= b) { t = u; n = vec3((p.xy + d.xy * u) / r, 0); m = id; } }
  if (abs(d.z) > 1e-6) for (int k = 0; k < 2; k++) { float h = k == 0 ? a : b, u = (h - p.z) / d.z; vec2 e = p.xy + d.xy * u; if (u > 0. && u < t && dot(e, e) <= r * r) { t = u; n = vec3(0, 0, k == 0 ? -1 : 1); m = id; } }
}
int toolHit(vec3 ro, vec3 rd, out float t, out vec3 n) {
  int m = 0; t = 1e9; if (uTip.w < .5) return 0;
  vec3 p = ro - uTip.xyz; float r = uTool.x, z0 = 0.; int ty = int(uTool.y);
  if (ty == 1) { z0 = r; vec3 c = p - vec3(0, 0, r); float B = dot(c, rd), q = B * B - dot(c, c) + r * r; if (q > 0.) { float u = -B - sqrt(q), z = c.z + rd.z * u; if (u > 0. && z <= 0.) { t = u; n = (c + rd * u) / r; m = 1; } } }
  if (ty >= 2) { float k = uTool.z; z0 = r / k; float A = dot(rd.xy, rd.xy) - k*k*rd.z*rd.z, B = dot(p.xy, rd.xy) - k*k*p.z*rd.z, C = dot(p.xy, p.xy) - k*k*p.z*p.z, q = B*B - A*C;
    if (q > 0. && abs(A) > 1e-9) for (int j = 0; j < 2; j++) { float u = (-B + (j == 0 ? -1. : 1.) * sqrt(q)) / A, z = p.z + rd.z * u; if (u > 0. && u < t && z >= 0. && z <= z0) { t = u; vec3 h = p + rd * u; n = normalize(vec3(h.xy / max(length(h.xy), 1e-6), -k)); m = 1; } } }
  cyl(p, rd, r, z0, uTool.w, 1, t, n, m); cyl(p, rd, r * .985, uTool.w, uHold.x, 2, t, n, m); cyl(p, rd, uHold.y, uHold.x, uHold.z, 3, t, n, m);
  return m;
}
vec3 light(vec3 col, vec3 n, vec3 v, float sh, float amb, float sp) {
  vec3 l = uL; float k = max(dot(n, l), 0.), f = max(dot(n, v), 0.);
  return col * (amb * (.62 + .38 * n.z) + .62 * k * sh + .20 * f) + sp * sh * pow(max(dot(reflect(-l, n), v), 0.), 24.);
}
vec4 trace(vec3 ro, vec3 rd) {
  vec3 hb = uHalf[uS], lo = vec3(-hb.xy, -2. * hb.z), hi = vec3(hb.xy, 0), nb, nt; float t0, t1, tt, th = 1e9; int hs = -1; bool solid = false, sect = false, open = false;
  if (uCut.z > .5) { if (uCut.y > 0.) lo.y = max(lo.y, uCut.x); else hi.y = min(hi.y, uCut.x); }
  int tm = toolHit(ro, rd, tt, nt);
  rays(ro, rd);
  if (slab(ro, rd, lo, hi, t0, t1, nb)) { float s = max(t0, 0.) + 1e-4; solid = march(s, t1, 420, th, hs); open = solid && hs >= 0; if (!solid) th = 1e9; else if (!open) sect = uCut.z > .5 && abs(ro.y + rd.y * th - uCut.x) < 2e-2 && abs(nb.y) > .5; }
  if (tm > 0 && tt < th) {
    vec3 p = ro + rd * tt - uTip.xyz, c = tm == 1 ? vec3(.86, .70, .34) : tm == 2 ? vec3(.66, .69, .74) : vec3(.25, .28, .33);
    if (tm == 1) { float a = atan(p.y, p.x) / 6.2832; c *= fract(p.z / max(uTool.x * 5., 3.) - a * 1. + (a > 0. ? 0. : 0.)) < .5 ? 1. : .55; }
    return vec4(light(c, nt, -rd, 1., .52, .25), 1);
  }
  if (solid) {
    vec3 p = ro + rd * th, n = nb, c = vec3(.66, .69, .735); float amb = .46, sp = .10;
    if (open) {
      vec3 q = O[hs] + D[hs] * th; n = transpose(uM[hs]) * surfaceN(hs, q, D[hs]);
      vec3 b = O[hs] + D[hs] * (th - 3e-3); uint id = texelFetch(uI, ivec3(cellAt(hs, b.xy), hs), 0).r;
      if (int(id) == uCur) { c = vec3(.98, .64, .20); sp = .06; } else c = vec3(.74, .765, .80);
      float dep = min(min(-p.z, p.z + 2. * hb.z), min(hb.x - abs(p.x), hb.y - abs(p.y)));
      amb *= .62 + .38 * exp(-max(dep, 0.) / 14.);
    } else if (sect) { n = vec3(0, -sign(uCut.y), 0); c = vec3(.27, .49, .76) * (fract((p.x + p.z) / uHatch) < .5 ? 1. : .88); amb = .62; }
    else if (nb.z > .5) { ivec2 k = cellAt(uS, p.xy); if (hAt(uS, k) < -E) n = surfaceN(uS, p, rd); }
    float sh = 1.;
    if (uShadow > 0 && dot(n, uL) > 0. && !sect) {
      vec3 l = uL, s = p + n * max(uCell[uS].x * .6, .05), x; float a, b, h; int j; vec3 m;
      if (toolHit(s, l, a, x) > 0) sh = .45;
      else { rays(s, l); if (slab(s, l, vec3(-hb.xy, -2. * hb.z), vec3(hb.xy, 0), a, b, m) && march(0., b, 90, h, j) && h > .05) sh = .45; }
    }
    return vec4(light(c, n, -rd, sh, amb, sp), 1);
  }
  if (uGround > 0. && rd.z < 0.) {        // soft contact shadow below the block
    float t = (-2. * hb.z - ro.z) / rd.z; vec2 p = (ro + rd * t).xy, d = max(abs(p) - hb.xy, 0.);
    if (t > 0.) return vec4(0, 0, 0, uGround * .5 * exp(-length(d) / (hb.x * .12)));
  }
  return vec4(0);
}
void main() {
  vec4 a = vec4(0);
  for (int j = 0; j < uAA; j++) for (int i = 0; i < uAA; i++) {
    vec2 p = (gl_FragCoord.xy + (vec2(i, j) + .5) / float(uAA) - .5 - .5 * uRes) / uF;
    vec4 c = trace(uEye, normalize(uW + uR * p.x + uU * p.y)); a += vec4(c.rgb * c.a, c.a);
  }
  outC = a / float(uAA * uAA);
}`;
const FILM_VS = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0, 1); }`;

const Film = (() => {
  const TILE = 16, FLIP = 1.7, RAPID = 0.25, HOME = { yaw: 0.6, pitch: 0.78 };
  const TOOLTYPE = { flat: 0, ball: 1, drill: 2, chamfer: 3 };
  let cv, gl, prog, U = {}, tex, job = null, onState = () => {};
  let time = 0, playing = false, speed = 1, last = 0, raf = 0, dirty = true, still = 0, scale = 1, slow = 0;
  let view = null, goal = null, auto = true, wantCut = true, cutOn = 0, cutAt = 0;

  /* ----- WebGL ----- */
  function init(canvas, cb) {
    cv = canvas; onState = cb;
    gl = cv.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "high-performance" });
    if (!gl) return false;
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, FILM_VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FILM_FS)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const k = gl.getActiveUniform(prog, i).name.replace("[0]", ""); U[k] = gl.getUniformLocation(prog, k); }
    gl.bindVertexArray(gl.createVertexArray()); input(); return true;
  }
  function texture(fmt, w, h, n) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, fmt, w, h, n);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, p, gl.NEAREST);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, p, gl.CLAMP_TO_EDGE);
    return t;
  }
  function upload(n, box) {                             // changed rectangle of one setup
    const S = job.S[n], [i0, j0, i1, j1] = box, w = i1 - i0 + 1, h = j1 - j0 + 1; if (w <= 0 || h <= 0) return;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_ROW_LENGTH, S.nu); gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, S.nv); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, i0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, j0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex.H); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, i0, j0, n, w, h, 1, gl.RED, gl.FLOAT, S.H);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex.I); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, i0, j0, n, w, h, 1, gl.RED_INTEGER, gl.UNSIGNED_BYTE, S.id);
    const cw = Math.ceil(S.nu / TILE), ch = Math.ceil(S.nv / TILE);
    for (let b = j0 >> 4; b <= j1 >> 4; b++) for (let a = i0 >> 4; a <= i1 >> 4; a++) {
      let m = -1e9; for (let j = b * TILE; j < Math.min(S.nv, (b + 1) * TILE); j++) for (let i = a * TILE, e = Math.min(S.nu, i + TILE); i < e; i++) { const v = S.H[j * S.nu + i]; if (v > m) m = v; }
      S.C[b * cw + a] = m;
    }
    for (const p of [gl.UNPACK_ROW_LENGTH, gl.UNPACK_IMAGE_HEIGHT, gl.UNPACK_SKIP_PIXELS, gl.UNPACK_SKIP_ROWS]) gl.pixelStorei(p, 0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex.C); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, n, cw, ch, 1, gl.RED, gl.FLOAT, S.C);
  }
  const whole = n => upload(n, [0, 0, job.S[n].nu - 1, job.S[n].nv - 1]);

  /* ----- job: setups, operations and the time line ----- */
  const mul = (A, v) => A.map(r => r[0]*v[0] + r[1]*v[1] + r[2]*v[2]);
  function load(plan, sel, cell) {
    const S = plan.setups.map(s => { const k = makeStock(s.frame, cell); k.id = new Uint8Array(k.H.length); k.C = new Float32Array(Math.ceil(k.nu / TILE) * Math.ceil(k.nv / TILE)); return k; });
    job = { plan, sel, S, snap: [], end: [], paths: null, seg: [], total: 0, cur: { op: -1, i: 0, s: 0 }, state: S.map(() => "zero") };
    if (tex) for (const t of Object.values(tex)) gl.deleteTexture(t);
    const W = Math.max(...S.map(s => s.nu)), H = Math.max(...S.map(s => s.nv));
    tex = { H: texture(gl.R32F, W, H, S.length), C: texture(gl.R32F, Math.ceil(W / TILE), Math.ceil(H / TILE), S.length), I: texture(gl.R8UI, W, H, S.length) };
    S.forEach((_, n) => whole(n));
    time = 0; view = null; auto = true; cutOn = 0; dirty = true;
  }
  function setPaths(paths) {
    job.paths = paths.map((p, k) => {
      const n = p.length / 4, cum = new Float64Array(n), op = job.plan.ops[k]; let first = 0;
      for (let i = 1; i < n; i++) {
        cum[i] = cum[i-1] + Math.hypot(p[i*4]-p[i*4-4], p[i*4+1]-p[i*4-3], p[i*4+2]-p[i*4-2]) * (p[i*4+3] ? 1 : RAPID);
        // the first hole or pocket is shown slowly, the rest quickly
        if (!first && op.targets.length > 1 && i > 3 && !p[i*4+3] && (p[i*4] !== p[i*4-4] || p[i*4+1] !== p[i*4-3])) first = cum[i-1];
      }
      return { p, cum, L: cum[n-1] || 0, first, n };
    });
    let t = 0; job.seg = [];
    job.plan.ops.forEach((o, k) => {
      const su = o.setup.n - 1, q = job.paths[k], f = k > 0 && job.plan.ops[k-1].setup !== o.setup;
      if (f) { job.seg.push({ flip: true, su, k, t0: t, d: FLIP }); t += FLIP; }
      const d = Math.min(18, 4.5 + 1.8 * Math.log2(1 + q.L / 400)); job.seg.push({ su, k, t0: t, d }); t += d;
    });
    job.total = t; dirty = true;
  }
  const segAt = t => { let g = job.seg[0]; for (const s of job.seg) if (s.t0 <= t + 1e-9) g = s; return g; };
  const opStart = k => job.seg.find(s => s.k === k && !s.flip).t0;

  /* ----- material state ----- */
  const fillFrom = (n, a) => { const S = job.S[n]; if (a) { S.H.set(a.H); S.id.set(a.id); } else { S.H.fill(0); S.id.fill(0); } };
  const pt = (q, i) => ({ x: q.p[i*4], y: q.p[i*4+1], z: q.p[i*4+2] });
  function cutTo(k, s, box) {                           // continue operation k up to path length s
    const q = job.paths[k], c = job.cur, S = job.S[job.plan.ops[k].setup.n - 1], tool = job.sel[k].tool; S.cur = k + 1;
    const pos = (i, v) => { const w = q.cum[i+1] - q.cum[i], f = w > 0 ? (v - q.cum[i]) / w : 1, a = pt(q, i), b = pt(q, i+1); return { x: a.x+(b.x-a.x)*f, y: a.y+(b.y-a.y)*f, z: a.z+(b.z-a.z)*f }; };
    while (c.i < q.n - 1) {
      const e = Math.min(s, q.cum[c.i+1]);
      if (q.p[(c.i+1)*4+3] && (e > c.s || e === q.cum[c.i+1])) sweep(S, tool, pos(c.i, c.s), e === q.cum[c.i+1] ? pt(q, c.i+1) : pos(c.i, e), true, box);
      c.s = Math.max(c.s, e); if (e < q.cum[c.i+1]) break; c.i++;
      if (q.cum[c.i] >= s && c.i < q.n - 1 && q.cum[c.i+1] > s) break;
    }
  }
  function endOf(n) {                                   // finished state of a setup
    if (job.end[n]) return job.end[n];
    const ops = job.plan.setups[n].ops, k = ops[ops.length-1].id - 1; startOf(k); cutTo(k, Infinity);
    return job.end[n] = { H: job.S[n].H.slice(), id: job.S[n].id.slice() };
  }
  function startOf(k) {                                 // brings the map to the state before operation k
    const o = job.plan.ops[k], n = o.setup.n - 1, first = o.setup.ops[0] === o;
    if (!first && !job.snap[k]) { startOf(k - 1); cutTo(k - 1, Infinity); job.snap[k] = { H: job.S[n].H.slice(), id: job.S[n].id.slice() }; }
    fillFrom(n, first ? null : job.snap[k]); job.cur = { op: k, i: 0, s: 0 };
  }
  function lengthAt(g, t) {                             // time inside an operation -> path length
    const q = job.paths[g.k], u = Math.min(1, Math.max(0, (t - g.t0) / g.d)), a = q.L ? q.first / q.L : 0;
    if (!a || a > 0.5) return q.L * u;
    return u < 0.5 ? q.first * u * 2 : q.first + (q.L - q.first) * (u - 0.5) * 2;
  }
  function sync() {                                     // material and tool for the current time
    const g = segAt(time), k = g.k, n = g.su; let want = g.flip ? 0 : lengthAt(g, time);
    if (!g.flip && time >= g.t0 + g.d - 1e-6) want = Infinity;
    job.S.forEach((S, m) => { const w = m < n ? "end" : m > n ? "zero" : "live"; if (w !== "live" && job.state[m] !== w) { const c = job.cur; fillFrom(m, w === "end" ? endOf(m) : null); job.cur = m === n ? { op: -1, i: 0, s: 0 } : c; whole(m); } job.state[m] = w; });
    const box = [1e9, 1e9, -1, -1];
    if (job.cur.op !== k || job.cur.s > want) { startOf(k); cutTo(k, want); whole(n); }
    else { cutTo(k, want, box); if (box[2] >= 0) upload(n, box); }
    const q = job.paths[k], c = job.cur; let tip = pt(q, Math.min(c.i, q.n - 1));
    if (c.i < q.n - 1 && want !== Infinity) { const w = q.cum[c.i+1] - q.cum[c.i], f = w > 0 ? Math.min(1, Math.max(0, (want - q.cum[c.i]) / w)) : 0, b = pt(q, c.i+1); tip = { x: tip.x+(b.x-tip.x)*f, y: tip.y+(b.y-tip.y)*f, z: tip.z+(b.z-tip.z)*f }; }
    return { g, k, n, tip, flip: g.flip ? Math.min(1, (time - g.t0) / g.d) : 1, first: !g.flip && q.first && time - g.t0 < g.d * 0.5 };
  }

  /* ----- camera ----- */
  const frameR = n => { const f = job.plan.setups[n].frame; return [f.u, f.v, f.w]; };
  const T = A => [0, 1, 2].map(i => [0, 1, 2].map(j => A[j][i])), mm = (A, B) => A.map(r => [0, 1, 2].map(j => r[0]*B[0][j] + r[1]*B[1][j] + r[2]*B[2][j]));
  function turn(A, f) {                                 // the rotation A, a fraction f of the way
    const c = Math.max(-1, Math.min(1, (A[0][0]+A[1][1]+A[2][2]-1)/2)), th = Math.acos(c); if (th < 1e-6) return [[1,0,0],[0,1,0],[0,0,1]];
    let a = [A[2][1]-A[1][2], A[0][2]-A[2][0], A[1][0]-A[0][1]];
    if (Math.PI - th < 1e-3) { const B = A.map((r, i) => r.map((v, j) => (v + (i === j ? 1 : 0)) / 2)), k = [0,1,2].reduce((m, i) => B[i][i] > B[m][m] ? i : m, 0); a = B.map(r => r[k]); }
    const l = Math.hypot(...a), [x, y, z] = a.map(v => v / l), s = Math.sin(th*f), q = Math.cos(th*f), t = 1 - q;
    return [[t*x*x+q, t*x*y-s*z, t*x*z+s*y], [t*x*y+s*z, t*y*y+q, t*y*z-s*x], [t*x*z-s*y, t*y*z+s*x, t*z*z+q]];
  }
  const fit = n => { const f = job.plan.setups[n].frame; return Math.hypot(f.hu, f.hv, f.depth / 2) * 3.8; };
  function wanted(st) {
    const f = job.plan.setups[st.n].frame, o = job.plan.ops[st.k], base = { x: 0, y: 0, z: -f.depth / 2 - fit(st.n) * 0.02, d: fit(st.n), yaw: view ? view.yaw : HOME.yaw, pitch: view ? view.pitch : HOME.pitch, cut: false, cy: 0 };
    if (!auto) return Object.assign({}, view, { cut: false });
    if (st.first && ["drill", "bore", "rough", "finish"].includes(o.kind)) {
      const t = { x: st.tip.x, y: st.tip.y }, a = nearestTarget(o, t), size = Math.max(o.depth * 1.5, (o.mouth || o.limit || 10) * 2.2, 10);
      Object.assign(base, { x: a.x, y: a.y, z: a.z0 - Math.min(o.depth, size) * 0.42, d: Math.min(base.d, size * 5.2), pitch: 0.34, yaw: 0.3, cut: true, cy: a.y });
    } else Object.assign(base, HOME);
    return base;
  }
  const nearestTarget = (o, t) => o.targets.reduce((b, q) => Math.hypot(q.x-t.x, q.y-t.y) < Math.hypot(b.x-t.x, b.y-t.y) ? q : b);
  function camera(st, dt, jump) {
    const w = wanted(st); if (!view || jump) { view = Object.assign({}, w); }
    else if (auto) { const a = 1 - Math.exp(-dt * 3.2); for (const k of ["x", "y", "z", "yaw", "pitch"]) view[k] += (w[k] - view[k]) * a; view.d *= Math.pow(w.d / view.d, a); }
    const f = job.plan.setups[st.n].frame, show = wantCut && (w.cut || !auto && st.k >= 0 && manualCut !== null), at = w.cut ? w.cy : manualCut === null ? 0 : manualCut;
    const start = -f.hv - 1, target = show ? at : start; if (cutOn !== st.n + 1) { cutAt = start; cutOn = st.n + 1; }
    cutAt = jump ? target : cutAt + (target - cutAt) * (1 - Math.exp(-dt * 4));
  }
  let manualCut = null;

  /* ----- drawing ----- */
  function draw(st, moving) {
    const dpr = Math.min(2, window.devicePixelRatio || 1) * scale, r = cv.getBoundingClientRect(); if (!r.width) return;
    const W = Math.max(2, Math.round(r.width * dpr)), H = Math.max(2, Math.round(r.height * dpr)); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const su = job.plan.setups[st.n], f = su.frame, M = frameR(st.n), o = job.plan.ops[st.k], tool = job.sel[st.k].tool, c = [0, 0, -f.depth / 2];
    const e = st.flip, ease = e < .5 ? 2*e*e : 1 - 2*(1-e)*(1-e), Q = T(st.flip < 1 && st.n > 0 ? turn(mm(frameR(st.n - 1), T(M)), 1 - ease) : [[1,0,0],[0,1,0],[0,0,1]]);
    const cp = Math.cos(view.pitch), sp = Math.sin(view.pitch), sy = Math.sin(view.yaw), cy = Math.cos(view.yaw), off = [sy*cp, -cy*cp, sp], R = [cy, sy, 0], Fw = off.map(v => -v);
    const Up = [R[1]*Fw[2]-R[2]*Fw[1], R[2]*Fw[0]-R[0]*Fw[2], R[0]*Fw[1]-R[1]*Fw[0]];
    const eye = mul(Q, [view.x - c[0] + off[0]*view.d, view.y - c[1] + off[1]*view.d, view.z - c[2] + off[2]*view.d]).map((v, i) => v + c[i]);
    gl.viewport(0, 0, W, H); gl.useProgram(prog); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    [["uH", tex.H], ["uC", tex.C], ["uI", tex.I]].forEach(([k, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.uniform1i(U[k], i); });
    const N = job.S.length, m9 = [], hf = [], ce = [], di = [];
    job.plan.setups.forEach((s, i) => { const A = mm(frameR(i), T(M)); m9.push(...T(A).flat()); hf.push(s.frame.hu, s.frame.hv, s.frame.depth / 2); ce.push(job.S[i].cu, job.S[i].cv); di.push(job.S[i].nu, job.S[i].nv); });
    gl.uniformMatrix3fv(U.uM, false, m9); gl.uniform3fv(U.uHalf, hf); gl.uniform2fv(U.uCell, ce); gl.uniform2iv(U.uDim, di);
    gl.uniform1i(U.uN, N); gl.uniform1i(U.uS, st.n); gl.uniform1i(U.uAA, moving ? 1 : 2); gl.uniform1i(U.uCur, st.k + 1); gl.uniform1i(U.uShadow, scale > 0.45 ? 1 : 0);
    gl.uniform2f(U.uRes, W, H); gl.uniform1f(U.uF, H * 1.75); gl.uniform1f(U.uHatch, view.d * 0.014); gl.uniform1f(U.uGround, st.flip < 1 ? ease * ease : 1);
    gl.uniform3fv(U.uEye, eye); gl.uniform3fv(U.uL, mul(Q, [-0.42, -0.55, 0.72].map(v => v / Math.hypot(0.42, 0.55, 0.72)))); gl.uniform3fv(U.uR, mul(Q, R)); gl.uniform3fv(U.uU, mul(Q, Up)); gl.uniform3fv(U.uW, mul(Q, Fw));
    const front = off[1] < 0; gl.uniform3f(U.uCut, cutAt, front ? 1 : -1, cutAt > -f.hv - 0.5 && front ? 1 : 0);
    const rad = tool.d / 2, fl = Math.max(o.depth + 5, tool.d * 2.5), sh = fl + Math.max(tool.d, 6);
    gl.uniform4f(U.uTip, st.tip.x, st.tip.y, st.tip.z, st.flip < 1 ? 0 : 1);
    gl.uniform4f(U.uTool, rad, TOOLTYPE[tool.type], tool.angle ? Math.tan(tool.angle * Math.PI / 360) : 1, fl);
    gl.uniform3f(U.uHold, sh, Math.max(rad * 1.6, Math.min(16, f.hu * 0.16)), sh + Math.max(40, f.hu * 0.6));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function frame(now) {
    raf = requestAnimationFrame(frame); if (!job || !job.paths) return;
    const dt = Math.min(0.1, (now - last) / 1000 || 0); last = now;
    if (playing) { time += dt * speed; if (time >= job.total) { time = job.total; playing = false; } dirty = true; }
    if (!dirty && still > 2) return;
    const st = sync(), before = view && JSON.stringify([view, cutAt]);
    camera(st, dt, !view); const moved = playing || dirty || Math.abs(diff(before, JSON.stringify([view, cutAt]))) > 0;
    still = moved ? 0 : still + 1; dirty = false;
    draw(st, moved || still < 2); onState(info(st));
    // weak graphics cards: draw fewer pixels instead of dropping frames
    if (playing) { slow = slow * 0.9 + dt * 0.1; if (slow > 0.055 && scale > 0.3) { scale = Math.max(0.3, scale * 0.75); slow = 0.03; } }
  }
  const diff = (a, b) => { if (!a) return 1; const p = JSON.parse(a).flatMap(v => typeof v === "object" ? Object.values(v).map(Number) : v), q = JSON.parse(b).flatMap(v => typeof v === "object" ? Object.values(v).map(Number) : v); return p.reduce((s, v, i) => Math.max(s, Math.abs(v - q[i]) > 1e-3 ? 1 : 0), 0); };
  const info = st => ({ op: job.plan.ops[st.k], k: st.k, tip: st.tip, time, total: job.total, playing, auto, cut: wantCut, flip: st.flip < 1 });

  /* ----- mouse and touch ----- */
  function input() {
    let ps = new Map(), pinch = 0;
    const pan = (dx, dy) => { const k = view.d / (cv.clientHeight * 1.75), cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), sp = Math.sin(view.pitch), cp = Math.cos(view.pitch); view.x -= dx*k*cy + dy*k*sy*sp; view.y -= dx*k*sy - dy*k*cy*sp; view.z += dy*k*cp; };
    const hands = () => { if (auto) { auto = false; manualCut = null; } dirty = true; };
    const zoom = (f, x, y) => { const r = cv.getBoundingClientRect(), dx = x - r.left - r.width/2, dy = y - r.top - r.height/2; pan(-dx * (1 - f), -dy * (1 - f)); view.d = Math.min(5000, Math.max(3, view.d * f)); };
    cv.addEventListener("pointerdown", e => { cv.setPointerCapture(e.pointerId); ps.set(e.pointerId, { x: e.clientX, y: e.clientY, pan: e.button !== 0 || e.shiftKey }); pinch = 0; });
    const up = e => { ps.delete(e.pointerId); pinch = 0; }; cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
    cv.addEventListener("pointermove", e => {
      const p = ps.get(e.pointerId); if (!p || !view) return; const dx = e.clientX - p.x, dy = e.clientY - p.y; if (!dx && !dy) return; hands(); p.x = e.clientX; p.y = e.clientY;
      if (ps.size === 2) { const [a, b] = [...ps.values()], d = Math.hypot(a.x-b.x, a.y-b.y); if (pinch) zoom(pinch / d, (a.x+b.x)/2, (a.y+b.y)/2); pan(dx / 2, dy / 2); pinch = d; }
      else if (p.pan) pan(dx, dy); else { view.yaw -= dx * 0.008; view.pitch = Math.max(-1.5, Math.min(1.55, view.pitch + dy * 0.008)); }
    });
    cv.addEventListener("contextmenu", e => e.preventDefault());
    cv.addEventListener("wheel", e => { e.preventDefault(); if (!view) return; hands(); zoom(Math.exp(e.deltaY * 0.0012), e.clientX, e.clientY); }, { passive: false });
    addEventListener("resize", () => { dirty = true; });
  }

  return {
    init, load, setPaths,
    addSnap: m => { if (job && !job.snap[m.k]) job.snap[m.k] = m; }, addEnd: m => { if (job && !job.end[m.n]) job.end[m.n] = m; },
    show() { cancelAnimationFrame(raf); last = performance.now(); dirty = true; raf = requestAnimationFrame(frame); }, hide() { cancelAnimationFrame(raf); playing = false; },
    play(v) { playing = v === undefined ? !playing : v; if (playing && time >= job.total - 1e-6) time = 0; dirty = true; },
    seek(f) { time = Math.max(0, Math.min(job.total, f * job.total)); playing = false; dirty = true; },
    jump(d) { const g = segAt(time), k = d < 0 && time - opStart(g.k) > 1 ? g.k : Math.max(0, Math.min(job.plan.ops.length - 1, g.k + d)); time = opStart(k) + 1e-6; dirty = true; },
    goto(k) { time = opStart(k) + 1e-6; dirty = true; },
    speed(v) { speed = v; }, setAuto(v) { auto = v; if (v) manualCut = null; dirty = true; },
    setCut(v) { wantCut = v; manualCut = v && !auto && job ? nearestCut() : null; dirty = true; },
    zoom(f) { if (view) { auto = false; view.d *= f; dirty = true; } },
    look(v) { if (!view) return; auto = false; const n = segAt(time).su, f = job.plan.setups[n].frame; Object.assign(view, { x: 0, y: 0, z: -f.depth / 2, d: fit(n) }, v === "top" ? { yaw: 0, pitch: 1.55 } : v === "front" ? { yaw: 0, pitch: 0.02 } : HOME); manualCut = null; dirty = true; },
    get ready() { return !!(job && job.paths); }, get marks() { return job ? job.plan.ops.map((o, k) => opStart(k) / job.total) : []; },
    render() { if (job && job.paths) { const st = sync(); camera(st, 0, true); draw(st, false); onState(info(st)); } },     // one finished frame, for tests
    at(k, u) { const g = job.seg.find(s => s.k === k && !s.flip); time = g.t0 + g.d * u; playing = false; view = null; this.render(); },
  };
  function nearestCut() { const st = sync(), o = job.plan.ops[st.k]; return o.targets.length ? nearestTarget(o, st.tip).y : st.tip.y; }
})();
