"use strict";
/* The heavy part of a job: paths, material removal and the safety check. Runs in
   a worker so the film stays smooth; the page can also call runJob directly.
   Messages: paths -> snap (state before each operation) / end (state after each
   setup) -> check. */

function runJob(inp, post) {
  const g = parseStep(inp.text), plan = buildPlan(recognizeFeatures(g), inp.options), O = plan.options, sel = inp.sel;
  const paths = plan.ops.map((o, i) => buildPath(o, sel[i].tool, sel[i].steps, O, { safe: inp.safe }));
  post({ t: "paths", paths: paths.map(p => { const a = new Float64Array(p.length * 4); p.forEach((q, i) => a.set([q.x, q.y, q.z, q.k === "rapid" ? 0 : q.k === "feed" ? 1 : 2], i * 4)); return a; }) });

  const res = { crash: 0, crashOp: 0, gouge: 0, gougeSetup: 0, left: 0, leftArea: 0, corner: 0, edge: 0, missed: [], outside: [], cell: jobCell(plan.bbox) }, stocks = [];
  let k = 0;
  plan.setups.forEach((su, n) => {
    const S = makeStock(su.frame, res.cell); S.id = new Uint8Array(S.H.length); stocks.push(S);
    let R = 0;
    su.ops.forEach((o, j) => {
      if (j) { const H = S.H.slice(), id = S.id.slice(); post({ t: "snap", k, H, id }, [H.buffer, id.buffer]); }
      S.cur = k + 1;
      const r = runPath(S, sel[k].tool, paths[k]);
      if (r.crash > res.crash) { res.crash = r.crash; res.crashOp = k + 1; }
      if (paths[k].missed || paths[k].length < 3) res.missed.push(k + 1);
      const z = leavesBlock(paths[k], sel[k].tool, su.frame); if (z !== null) res.outside.push([k + 1, z]);
      if (o.prism) R = Math.max(R, sel[k].tool.d / 2);
      k++;
    });
    const H = S.H.slice(), id = S.id.slice(); post({ t: "end", n, H, id }, [H.buffer, id.buffer]);
    const c = compareStock(S, su, O, R);
    if (c.gouge > res.gouge) { res.gouge = c.gouge; res.gougeSetup = n + 1; }
    res.left = Math.max(res.left, c.left); res.leftArea += c.left > 0.05 ? c.area : 0; res.corner += c.corner;
  });
  res.edge = edgeCheck(g, stocks).worst;
  res.ok = res.crash <= 0.001 && res.gouge <= 0.01 && res.edge <= 0.03 && !res.missed.length;
  post({ t: "check", res });
}
const jobCell = b => Math.max(0.1, Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 1000);

if (typeof importScripts === "function") {
  importScripts("step.js", "cam.js", "features.js", "prism.js", "plan.js", "paths.js", "stock.js");
  onmessage = e => { try { runJob(e.data, (m, tr) => postMessage(m, tr || [])); } catch (x) { postMessage({ t: "error", why: String(x && x.message || x) }); } };
}
