"use strict";
/* Screens for an uploaded STEP file: what was recognised, the tool table, the
   film with its safety check, and one program per operation. */

const planMode = () => state.mode === "geometry";
const TOOL_FA = { flat: "فرز تخت", ball: "فرز سرگرد", drill: "مته", chamfer: "فرز پخ" };
const FACE_FA = { plane: "صفحه", cylindrical: "استوانه", conical: "مخروط", toroidal: "گردی", spherical: "کره", other: "سطح آزاد" };
const SIDE = ["X+", "X−", "Y+", "Y−", "Z+", "Z−"];
const toolKey = t => t.type + "|" + t.d;
const toolName = t => `${TOOL_FA[t.type]} ${ltr("⌀" + num2(t.d))}`;
const setupName = s => ({ main: "رویه‌ی اصلی رو به بالا", back: "پشت قطعه رو به بالا", side: "بغل قطعه رو به بالا" })[s.role] + ` (${ltr(SIDE[s.dir])})`;
// numbers keep their own direction inside Persian text
const mix = s => /[آ-ی]/.test(s) ? s.replace(/⌀?[\d.]+/g, ltr) : ltr(s);
const num3 = v => +(+v).toFixed(3);

/* ---------- plan ---------- */
function makePlan() {
  const H = state.profile.heights;
  state.feat = recognizeFeatures(state.geom);
  state.plan = buildPlan(state.feat, { startZ: H.cut_start_z });
  state.sel = state.plan.ops.map(o => { const tool = chooseTool(o, state.tools); return { tool, steps: defaultSteps(o, tool) }; });
  state.cut = {}; state.paths = null; state.check = null; state.jobKey = null; state.simOk = false;
}
const hasPlan = () => planMode() && state.plan && state.plan.ops.length > 0;
function uncovered() {
  const f = state.feat; if (!f.nUnknown) return "";
  const list = Object.entries(f.unknown).map(([k, n]) => `${n} ${FACE_FA[k] || k}`).join("، ");
  return `<div class="banner warn" style="margin-top:14px"><span class="ico">⚠️</span><div><b>${f.nUnknown} سطح از ${f.nFaces} پوشش ندارد</b> (${list}). این قسمت‌ها در فیلم و خروجی تراشیده نمی‌شوند.</div></div>`;
}

function planAnalyze() {
  const g = state.geom, d = dims(g.bbox), p = state.plan, f = state.feat;
  $("#analyzeSub").textContent = (state.upload || "STEP") + (g.unit.name === "inch" ? " · واحد فایل اینچ بود و به میلی‌متر تبدیل شد" : "");
  $("#analyzeStats").innerHTML = statCards([
    ["ابعاد قطعه (X×Y×Z)", ltr([d.x, d.y, d.z].map(num2).join("×")), "mm"],
    ["سطح شناخته‌شده", ltr(`${f.nFaces - f.nUnknown} / ${f.nFaces}`), "سطح"],
    ["بستن", p.setups.length, "بار"],
    ["مرحله", p.ops.length, "مرحله"],
  ]);
  $("#planList").innerHTML = uncovered() + (p.ops.length ? p.setups.map(s => `<div class="setup"><h3>بستن ${s.n} · ${setupName(s)}</h3>` +
    s.ops.map(o => `<div class="op-line"><b>${o.id}</b><div><div>${o.title}</div><small>${o.rows.map(r => `${r[0]}: ${mix(r[1])}`).join(" · ")}</small></div><span>${toolName(state.sel[o.id-1].tool)}</span></div>`).join("") + "</div>").join("")
    : `<div class="banner info" style="margin-top:14px"><span class="ico">ℹ️</span><div>شکلی که با این نرم‌افزار تراشیده شود پیدا نشد.</div></div>`);
  $("#toNext").textContent = "ابزارها ←"; $("#toNext").onclick = () => go(2);
  $("#toNext").disabled = !p.ops.length;
  $("#toFilm").classList.toggle("hidden", !p.ops.length);
}

/* ---------- tool table ---------- */
function planTools() {
  const p = state.plan;
  $("#planOps").innerHTML = p.setups.map(s => `<div class="setup"><h3>بستن ${s.n} · ${setupName(s)}</h3>` + s.ops.map(o => {
    const { tool, steps } = state.sel[o.id-1], i = o.id - 1, depth = tool.type === "drill" ? ["peck", "هر پله"] : steps.ap !== undefined ? ["ap", "گام عمق"] : null;
    const lim = o.exact ? "باید همین قطر باشد" : o.limit && !o.free ? `حداکثر ${ltr("⌀" + num2(o.limit))}` : "قطر آزاد";
    return `<div class="op-row"><b>${o.id}</b><div class="op-t"><div>${o.title}</div><small>${TOOL_FA[tool.type]}${tool.type === "drill" ? ` ${ltr(tool.angle + "°")}` : ""} · ${lim}${tool.inLibrary ? "" : " · در کتابخانه‌ی ابزار نیست"}</small></div>
      <label>قطر<input class="control" type="number" min="0.1" step="0.1" data-op="${i}" data-f="d" value="${tool.d}" ${o.exact ? "disabled" : ""}></label>
      ${depth ? `<label>${depth[1]}<input class="control" type="number" min="0.05" step="0.1" data-op="${i}" data-f="${depth[0]}" value="${steps[depth[0]]}"></label>` : "<span></span>"}</div>`;
  }).join("") + "</div>").join("");
  $$("#planOps input").forEach(el => el.onchange = () => {
    const i = +el.dataset.op, v = parseFloat(el.value), s = state.sel[i];
    if (el.dataset.f === "d") { if (v > 0) { const lib = state.tools.some(t => t.type === LIB_TYPE[s.tool.type] && t.diameter === v); s.tool = Object.assign({}, s.tool, { d: v, inLibrary: lib }); s.steps = defaultSteps(state.plan.ops[i], s.tool); } planTools(); }
    else s.steps[el.dataset.f] = v;
    planCheckQ();
  });
  cutTable(); planCheckQ();
}
function cutTable() {                                   // one row per real tool; blank until the user fills it
  const tools = new Map(); state.sel.forEach((s, i) => { const k = toolKey(s.tool); if (!tools.has(k)) tools.set(k, { tool: s.tool, ops: [] }); tools.get(k).ops.push(i + 1); });
  $("#cutRows").innerHTML = [...tools].map(([k, t]) => {
    const c = state.cut[k] = state.cut[k] || { tip: "", rpm: "", feed: "", plunge: "" };
    const inp = (f, l, st) => `<label>${l}<input class="control" type="number" min="0" step="${st}" data-tool="${k}" data-f="${f}" value="${c[f]}"></label>`;
    return `<div class="cut-row"><div class="op-t"><div>${toolName(t.tool)}</div><small>مرحله ${t.ops.join("، ")}</small></div>
      ${t.tool.type === "flat" ? inp("tip", "شعاع نوک", 0.1) : "<span></span>"}${inp("rpm", "دور S", 100)}${t.tool.type === "drill" ? "<span></span>" : inp("feed", "پیشروی F", 10)}${inp("plunge", "فرورفتن F", 10)}</div>`;
  }).join("");
  $$("#cutRows input").forEach(el => el.oninput = () => { state.cut[el.dataset.tool][el.dataset.f] = el.value; planCheckQ(); });
}
function toolProblems() {
  const bad = [];
  state.plan.ops.forEach((o, i) => { const { tool, steps } = state.sel[i];
    if (!o.exact && !o.free && o.limit && tool.d > o.limit + 1e-6) bad.push(`مرحله ${o.id}: قطر ${num2(tool.d)} جا نمی‌شود؛ حداکثر ${num2(o.limit)}`);
    if (["peck", "ap"].some(k => steps[k] !== undefined && !(steps[k] >= 0.05))) bad.push(`مرحله ${o.id}: گام عمق درست نیست`); });
  return bad;
}
function outputMissing() {                              // everything the user has to supply before output
  const miss = []; if (!state.choices.material) miss.push("جنس");
  const n = f => new Set(state.sel.filter(s => { const c = state.cut[toolKey(s.tool)] || {}; const t = s.tool.type;
    return f === "tip" ? t === "flat" && !(c.tip !== "" && c.tip !== undefined && +c.tip >= 0) : f === "feed" && t === "drill" ? false : !(+c[f] > 0); }).map(s => toolKey(s.tool))).size;
  for (const [f, l] of [["tip", "شعاع نوک"], ["rpm", "دور"], ["feed", "پیشروی"], ["plunge", "پیشروی فرورفتن"]]) { const k = n(f); if (k) miss.push(`${l} (${k} ابزار)`); }
  return miss;
}
function planCheckQ() {
  const bad = toolProblems(), miss = outputMissing(), el = $("#planNote");
  $("#toSim").disabled = bad.length > 0;
  el.className = "banner " + (bad.length ? "danger" : miss.length ? "info" : "ok");
  el.innerHTML = `<span class="ico">${bad.length ? "⛔" : miss.length ? "ℹ️" : "✓"}</span><div>${bad.length ? bad.join("<br>") : miss.length ? `فیلم آماده است. برای خروجی این‌ها مانده: ${miss.join("، ")}.` : "همه‌چیز برای فیلم و خروجی کامل است."}</div>`;
}

/* ---------- film ---------- */
let worker = null;
function startJob() {
  state.sel.forEach(s => { if (s.tool.type === "flat") s.tool.tip = +(state.cut[toolKey(s.tool)] || {}).tip || 0; });
  const key = JSON.stringify([state.upload, state.sel]); if (state.jobKey === key) return;
  state.jobKey = key; state.paths = null; state.check = null; state.simOk = false;
  if (worker) { worker.terminate(); worker = null; }
  Film.load(state.plan, state.sel.map(s => ({ tool: Object.assign({}, s.tool), steps: s.steps })), jobCell(state.plan.bbox));
  const inp = { text: state.geom.text, sel: state.sel, options: { startZ: state.profile.heights.cut_start_z }, safe: state.profile.heights.safe_z };
  const got = m => {
    if (state.jobKey !== key) return;
    if (m.t === "paths") { state.paths = m.paths; Film.setPaths(m.paths); marks(); Film.play(true); }
    else if (m.t === "snap") Film.addSnap(m);
    else if (m.t === "end") Film.addEnd(m);
    else if (m.t === "check") { state.check = m.res; planGate(); }
    else if (m.t === "error") { state.check = { ok: false, error: m.why }; planGate(); }
  };
  const inline = () => setTimeout(() => { try { runJob(inp, got); } catch (e) { got({ t: "error", why: e.message }); } }, 30);
  try { worker = new Worker("job.js"); worker.onmessage = e => got(e.data); worker.onerror = () => { worker = null; if (!state.paths) inline(); }; worker.postMessage(inp); }
  catch (e) { inline(); }
}
function marks() { $("#marks").innerHTML = Film.marks.map((m, k) => `<i style="left:${(m * 100).toFixed(2)}%" title="${state.plan.ops[k].title}"></i>`).join(""); }

function planSim() {
  $("#c").classList.add("hidden"); $("#g").classList.remove("hidden");
  $$(".film-only").forEach(e => e.classList.remove("hidden")); $$(".path-only").forEach(e => e.classList.add("hidden"));
  $("#vHint").classList.add("hidden"); $("#vTransport").classList.remove("hidden"); $("#vLegend").classList.remove("hidden"); $("#toConfirm").classList.remove("hidden");
  $("#vTitle").textContent = "فیلم تراش · " + (state.upload || "");
  $("#simBack").onclick = () => go(2);
  startJob(); planGate(); filmSpeed(); Film.show(); if (Film.ready) Film.play(true);
}
const filmSpeed = () => Film.speed(+$("#speed").value / 80);
let shown = "";
function filmState(s) {
  const o = s.op, su = o.setup, t = state.sel[s.k].tool, id = s.k + "|" + s.flip;
  $("#play").textContent = s.playing ? "⏸" : "▶";
  if (document.activeElement !== $("#scrub") || s.playing) $("#scrub").value = Math.round(s.time / s.total * 1000);
  $("#pos").textContent = `${s.k + 1}/${state.plan.ops.length} · X${s.tip.x.toFixed(1)} Y${s.tip.y.toFixed(1)} Z${s.tip.z.toFixed(1)}`;
  $("#vAuto").classList.toggle("on", s.auto); $("#vCut").classList.toggle("on", s.cut);
  if (id === shown) return; shown = id;
  $("#vInfo").innerHTML = `<div class="card-mini film-card"><div class="k">بستن ${su.n} از ${state.plan.setups.length} · ${setupName(su)}</div>` +
    (s.flip ? `<h3>چرخاندن قطعه</h3>` : `<h3>${o.id}. ${o.title}</h3><div class="row-split"><span>ابزار</span><b>${toolName(t)}</b></div>` +
    o.rows.map(r => `<div class="row-split"><span>${r[0]}</span><b>${mix(r[1])}</b></div>`).join("") + o.notes.map(n => `<p>${mix(n)}</p>`).join("")) + "</div>";
}
// where the tool passes the sides of the block: the clamps are there and nothing checks them
const clampNote = r => r.outside.map(([n, z]) => `مرحله ${n} تا ${ltr("Z" + num2(z))}`).join("، ");
function planGate() {                                   // output stays closed until the check has passed
  const el = $("#simCheck"), r = state.check, miss = outputMissing(); state.simOk = !!(r && r.ok);
  $("#toConfirm").disabled = !(state.simOk && !miss.length && !toolProblems().length);
  const box = (c, i, h) => { el.className = "banner " + c; el.innerHTML = `<span class="ico">${i}</span><div>${h}</div>`; };
  if (!r) return box("info", "⏳", "بررسی برخورد و فرورفتن در قطعه در حال انجام است. خروجی تا پایانش بسته می‌ماند.");
  if (r.error) return box("danger", "⛔", "حساب مسیر این قطعه نشد. خروجی بسته ماند.");
  const why = [];
  if (r.crash > 0.001) why.push(`حرکت سریع در مرحله ${r.crashOp} تا ${num2(r.crash)} mm داخل ماده می‌رود`);
  if (r.gouge > 0.01 || r.edge > 0.03) why.push(`ابزار ${num2(Math.max(r.gouge, r.edge))} mm در قطعه فرو می‌رود`);
  if (r.missed.length) why.push(`ابزار مرحله ${r.missed.join("، ")} در بعضی جاها جا نمی‌شود`);
  if (why.length) return box("danger", "⛔", why.join("؛ ") + ". خروجی بسته شد.");
  const left = (r.corner ? " گوشه‌های تیز به اندازه‌ی شعاع فرز پر می‌مانند." : "") + (r.left > 0.05 ? ` تا ${num2(r.left)} mm ماده روی ${num2(r.leftArea)} mm² می‌ماند.` : "");
  box("ok", "✓", `برخورد و فرورفتن در قطعه پیدا نشد (دقت بررسی ${num2(r.cell)} mm).${left} گیره، نگهدارنده و دنباله‌ی ابزار بررسی نمی‌شوند.` +
    (r.outside.length ? `<br><b>⚠️ ابزار از دور قطعه بیرون می‌رود: ${clampNote(r)}. گیره نباید در این مسیر باشد.</b>` : "") + (miss.length ? ` <br>برای خروجی مانده: ${miss.join("، ")}. <button class="btn ghost sm" id="fillCut">پر کردن</button>` : ""));
  const b = $("#fillCut"); if (b) b.onclick = () => { go(2); $("#cutCard").scrollIntoView({ block: "start" }); };
}

/* ---------- confirm and output ---------- */
function planPrograms() {
  const base = sanitizeName(state.upload), corner = state.choices.zero === "corner";
  return state.plan.ops.map((o, k) => {
    const su = o.setup, t = state.sel[k].tool, c = state.cut[toolKey(t)], a = state.paths[k], f = su.frame, ox = corner ? f.hu : 0, oy = corner ? f.hv : 0, moves = []; let min = 0;
    for (let i = 0; i < a.length; i += 4) {
      const kind = a[i+3] ? "feed" : "rapid", m = { kind, x: num3(a[i] + ox), y: num3(a[i+1] + oy), z: num3(a[i+2]) };
      if (a[i+3]) { m.f = +(a[i+3] === 2 || t.type === "drill" ? c.plunge : c.feed); min += Math.hypot(a[i]-a[i-4], a[i+1]-a[i-3], a[i+2]-a[i-2]) / m.f; }
      moves.push(m);
    }
    const n = su.ops.indexOf(o), name = (base + su.n + String.fromCharCode(65 + n)).slice(0, state.profile.file.name_max_len || 8);
    return { o, t, name, min, tap: post802c(moves, state.profile, { name, rpm: +c.rpm, tool_comment: `SETUP ${su.n} OP ${o.id} ${t.type.toUpperCase()} D${num2(t.d)}` + (t.type === "flat" ? ` R${num2(t.tip)}` : "") }) };
  });
}
function planConfirm() {
  const pr = state.programs = planPrograms(), f = state.feat, min = pr.reduce((s, p) => s + p.min, 0);
  return [["قطعه", state.upload], ["دستگاه", "Siemens 802C"],
    ["صفر قطعه", (state.choices.zero === "corner" ? "گوشه‌ی چپ-پایین" : "مرکز رویه") + " · Z۰ روی رویه‌ی بالا، در هر بستن از نو"],
    ["ماده‌ی خام", ltr([0, 1, 2].map(i => num2(state.plan.bbox[i+3] - state.plan.bbox[i])).join("×")) + " mm، دقیقاً هم‌اندازه‌ی قطعه"],
    ["جنس", (MAT[state.choices.material] || {}).label || "—"], ["بستن", state.plan.setups.length + " بار"], ["فایل", `${pr.length} فایل .tap، هر مرحله یک فایل`],
    ...(state.check.outside.length ? [["⚠️ گیره سر راه نباشد", clampNote(state.check)]] : []),
    ...(f.nUnknown ? [["در خروجی نیست", `${f.nUnknown} سطح ناشناخته`]] : []), ["زمان براده‌برداری", `${Math.ceil(min)} دقیقه (بدون حرکت سریع و تعویض ابزار)`]];
}
function planOutput() {
  const pl = $("#progList"), pr = state.programs;
  $("#outName").textContent = `${pr.length} فایل .tap`; $("#download").classList.add("hidden"); pl.classList.remove("hidden");
  pl.innerHTML = state.plan.setups.map(s => `<div class="setup"><h3>بستن ${s.n} · ${setupName(s)}</h3>` + pr.filter(p => p.o.setup === s).map(p =>
    `<div class="row-split"><span>${p.o.id}. ${p.o.title} · ${toolName(p.t)} · <b>${ltr(p.name + ".tap")}</b> · ${ltr(Math.ceil(p.tap.length / 1024))} کیلوبایت</span><button class="btn ghost sm" data-prog="${pr.indexOf(p)}">⬇ دانلود</button></div>`).join("") + "</div>").join("");
  pl.querySelectorAll("[data-prog]").forEach(b => b.onclick = () => { const p = pr[+b.dataset.prog]; dlText(p.tap, p.name + ".tap"); $("#outCode").textContent = p.tap.slice(0, 4000); });
  $("#outCode").textContent = pr[0].tap.slice(0, 4000); go(5);
}
