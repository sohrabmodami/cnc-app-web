"use strict";
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const STEPS = [
  { t: "آپلود", s: "فایل قطعه" },
  { t: "تحلیل", s: "ابعاد و ماده" },
  { t: "تنظیمات", s: "صفر، جنس، ابزار" },
  { t: "فیلم تراش", s: "مسیر و بررسی برخورد" },
  { t: "تأیید", s: "بازبینی نهایی" },
  { t: "خروجی", s: "فایل .tap" },
];

const MAT = {
  alu:      { rpm: 2200, feed: 800,  plunge: 250, label: "آلومینیوم" },
  steel:    { rpm: 1000, feed: 300,  plunge: 80,  label: "فولاد ساختمانی" },
  stainless:{ rpm: 800,  feed: 200,  plunge: 50,  label: "استیل" },
  brass:    { rpm: 2500, feed: 600,  plunge: 200, label: "برنج" },
  plastic:  { rpm: 3000, feed: 1000, plunge: 300, label: "پلاستیک / دلرین" },
  wood:     { rpm: 3000, feed: 1200, plunge: 400, label: "چوب / MDF" },
};

const state = {
  cur: 0,
  mode: null,           // "toolpath" (demo) | "geometry" (uploaded STEP)
  part: null,           // loaded/computed toolpath json {points,bbox,...}
  geom: null,           // parsed STEP geometry {edges,bbox,counts,circles,...}
  feat: null,           // recognised features
  plan: null,           // setups and operations
  profile: null,        // machine profile (data)
  base: null,           // "20" / "18"
  upload: null,         // uploaded filename (STEP)
  tools: [],
  choices: { zero: "center", material: "", tool: "", tip: "", rpm: "", feed: "",
             order: ["rough_first", "holes_last"] },
  verified: false,
};
/* ---------------- stepper ---------------- */
function renderStepper() {
  $("#stepper").innerHTML = STEPS.map((st, i) => `
    <li class="step ${i === state.cur ? "active" : ""} ${i < state.cur ? "done" : ""}">
      <div class="dot">${i < state.cur ? "✓" : i + 1}</div>
      <div class="label"><b>${st.t}</b><span>${st.s}</span></div>
    </li>`).join("");
  $("#mobileSteps").innerHTML = STEPS.map((st, i) =>
    `<div class="m ${i === state.cur ? "active" : ""}">${i + 1}. ${st.t}</div>`).join("");
}
function go(i) {
  if (state.film && i !== 3) Film.hide();
  state.cur = i;
  $$(".screen").forEach(s => s.classList.toggle("hidden", +s.dataset.screen !== i));
  const scr = $(`.screen[data-screen="${i}"]`);
  if (scr) scr.classList.add("fade");
  renderStepper();
  if (i === 1) fillAnalyze();
  if (i === 2) fillQuestions();
  if (i === 3) enterSim();
  if (i === 4) fillConfirm();
  $(".stage").scrollTop = 0;
}

/* ---------------- upload + demos ---------------- */
function handleFile(f) {
  state.upload = f.name;
  const info = $("#uploadInfo");
  info.classList.remove("hidden");
  if (!/\.(step|stp)$/i.test(f.name)) {
    info.innerHTML = `<div class="banner warn"><span class="ico">⚠️</span><div>
      فرمت <b>${f.name}</b> STEP نیست. یک فایل .step/.stp بده یا نمونه انتخاب کن.</div></div>`;
    return;
  }
  info.innerHTML = `<div class="banner info"><span class="ico">⏳</span><div>در حال خواندن <b>${f.name}</b> …</div></div>`;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const g = parseStep(rd.result);
      if (!g.edges.length) throw new Error("no-geometry");
      const stop = g.unit.k === null ? "واحد طول در این فایل نوشته نشده. فایل را با واحد میلی‌متر یا اینچ خروجی بگیر." :
        g.counts.solids > 1 ? `این فایل ${g.counts.solids} قطعه‌ی جدا دارد. هر قطعه را در یک فایل جدا بده.` : "";
      if (stop) { info.innerHTML = `<div class="banner danger"><span class="ico">⛔</span><div>${stop}</div></div>`; $("#toAnalyze").disabled = true; return; }
      g.text = rd.result;
      state.geom = g; state.mode = "geometry"; state.part = null; state.base = null;
      makePlan();
      $("#partBadge").textContent = "قطعه: " + f.name;
      $("#toAnalyze").disabled = false;
      info.innerHTML = `<div class="banner ok"><span class="ico">✓</span><div><b>${f.name}</b> خوانده شد: ${state.plan.ops.length} مرحله در ${state.plan.setups.length} بستن.</div></div>`;
      go(1);
    } catch (err) {
      info.innerHTML = `<div class="banner danger"><span class="ico">⛔</span><div>
        خواندن <b>${f.name}</b> نشد — هندسه‌ی قابل‌استخراج پیدا نشد. فایل دیگری یا یک نمونه امتحان کن.</div></div>`;
    }
  };
  rd.onerror = () => { info.innerHTML = `<div class="banner danger"><span class="ico">⛔</span><div>خطا در خواندن فایل.</div></div>`; };
  rd.readAsText(f);
}
function setupUpload() {
  const dz = $("#dropzone"), fi = $("#fileInput");
  dz.onclick = () => fi.click();
  fi.onchange = e => { if (e.target.files[0]) handleFile(e.target.files[0]); };
  ["dragenter", "dragover"].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); dz.classList.add("drag");
  }));
  ["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); dz.classList.remove("drag");
  }));
  dz.addEventListener("drop", e => { if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });
}
async function loadDemos() {
  const list = await (await fetch("data/index.json")).json();
  $("#demoCard").classList.toggle("hidden", !list.length);
  $("#demoList").innerHTML = list.map(it =>
    `<div class="chip" data-file="${it.file}" data-base="${it.file.replace(".json","")}">${it.title} · ${it.name}</div>`).join("");
  $$("#demoList .chip").forEach(ch => ch.onclick = async () => {
    $$("#demoList .chip").forEach(c => c.classList.remove("sel"));
    ch.classList.add("sel");
    state.mode = "toolpath"; state.geom = null; state.upload = null;
    state.base = ch.dataset.base;
    state.part = await (await fetch("data/" + ch.dataset.file)).json();
    $("#partBadge").textContent = "قطعه: " + (state.part.title || state.part.name);
    $("#toAnalyze").disabled = false;
  });
}

/* ---------------- analyze ---------------- */
function dims(b) { return { x: b[3]-b[0], y: b[4]-b[1], z: b[5]-b[2] }; }
const ltr = s => `<span class="ltr">${s}</span>`;
const statCards = rows => rows.map(s =>
  `<div class="stat"><div class="k">${s[0]}</div><div class="v">${s[1]}</div><div class="u">${s[2]}</div></div>`).join("");
function fillAnalyze() {
  const nextBtn = $("#toNext");
  $("#planList").innerHTML = ""; $("#toFilm").classList.add("hidden"); nextBtn.disabled = false;
  if (planMode()) return planAnalyze();
  const p = state.part, b = p.cut_bbox || p.bbox, d = dims(b), m = 5;
  $("#analyzeSub").textContent = `${p.title || p.name} — برنامه ${p.name}`;
  $("#analyzeStats").innerHTML = statCards([
    ["ابعاد قطعه (X×Y×Z)", ltr(`${d.x.toFixed(1)}×${d.y.toFixed(1)}×${d.z.toFixed(1)}`), "mm"],
    ["ماده‌ی خام پیشنهادی", ltr(`${(d.x+2*m).toFixed(0)}×${(d.y+2*m).toFixed(0)}×${(d.z+m).toFixed(0)}`), "mm (+حاشیه)"],
    ["بیشینه عمق", Math.abs(b[2]).toFixed(2), "mm"],
    ["تعداد حرکت", p.stats.moves, "خط"],
    ["زمان تخمینی", p.stats.est_minutes, "دقیقه"],
  ]);
  nextBtn.textContent = "ادامه به سؤال‌ها ←";
  nextBtn.onclick = () => go(2);
}

/* ---------------- questions ---------------- */
async function fillQuestions() {
  const plan = planMode();
  $("#sampleRows").classList.toggle("hidden", plan); $("#planRows").classList.toggle("hidden", !plan);
  $("#toSim").textContent = plan ? "▶ فیلم تراش" : "شبیه‌سازی ←"; $("#matHint").classList.toggle("hidden", plan);
  if (!plan && !$("#tool").options.length)
    $("#tool").innerHTML = `<option value="">— انتخاب کن —</option>` +
      state.tools.map(x => `<option value="${x.id}">${x.name} (D${x.diameter})</option>`).join("");
  chips("#zeroChips", "zero", false);
  chips("#orderChips", "order", true);
  $("#material").onchange = e => {
    state.choices.material = e.target.value;
    const d = MAT[e.target.value];
    if (d) { $("#rpm").value = d.rpm; $("#feed").value = d.feed;
      state.choices.rpm = d.rpm; state.choices.feed = d.feed; state.choices.plunge = d.plunge; }
    checkQ();
  };
  $("#tool").onchange = e => {
    state.choices.tool = e.target.value;
    const t = state.tools.find(x => x.id === e.target.value);
    if (t) { $("#tipRadius").value = t.tip_radius; state.choices.tip = t.tip_radius; }
    checkQ();
  };
  $("#tipRadius").oninput = e => { state.choices.tip = e.target.value; checkQ(); };
  $("#rpm").oninput = e => { state.choices.rpm = e.target.value; checkQ(); };
  $("#feed").oninput = e => { state.choices.feed = e.target.value; checkQ(); };

  if (plan) return planTools();
  if (state.part && !$("#rpm").value) $("#rpm").value = state.part.rpm;
  checkQ();
}
function chips(sel, key, multi) {
  $$(sel + " .chip").forEach(ch => ch.onclick = () => {
    if (multi) {
      ch.classList.toggle("sel");
      state.choices[key] = $$(sel + " .chip.sel").map(c => c.dataset.v);
    } else {
      $$(sel + " .chip").forEach(c => c.classList.remove("sel"));
      ch.classList.add("sel");
      state.choices[key] = ch.dataset.v;
    }
  });
}
function checkQ() {
  if (planMode()) return planCheckQ();
  const c = state.choices, ok = !!(c.material && c.tool && c.tip !== "" && c.tip !== null);
  $("#toSim").disabled = !ok;
}

/* ---------------- 3D viewer (orbit camera: toolpath film + STEP geometry) --- */
const cv = $("#c"), ctx = cv.getContext("2d");
const COL = { cut:"#3d8bfd", plunge:"#ff5d6c", rapid:"#5b6773", tool:"#ffd23f",
              geom:"#8fb4e0", box:"#33404f" };
const dpr = () => Math.min(2, window.devicePixelRatio || 1);
const DEF = { yaw:-0.62, pitch:0.92 };

let scene = null;    // {kind, pts|edges, bbox, c:[cx,cy,cz], radius, base}
let cam = { yaw:DEF.yaw, pitch:DEF.pitch, zoom:1, px:0, py:0 };
let idx = 0, playing = false, rafOn = false;

const mid  = b => [(b[0]+b[3])/2, (b[1]+b[4])/2, (b[2]+b[5])/2];
const radOf = b => 0.5*Math.hypot(b[3]-b[0], b[4]-b[1], b[5]-b[2]) || 10;

function buildScene() {
  if (state.part && state.part.points) {
    const p = state.part;
    scene = { kind:"toolpath", pts:p.points, edges:p.edges || null, bbox:p.bbox, c:mid(p.bbox), radius:radOf(p.bbox) };
  } else if (state.geom) {
    const g = state.geom;
    scene = { kind:"geometry", edges:g.edges, bbox:g.bbox, c:mid(g.bbox), radius:radOf(g.bbox) };
  }
  fitBase();
}
function fitBase() { if (scene) scene.base = 0.46*Math.min(cv.width,cv.height)/Math.max(1,scene.radius); }

function project(p) {
  const dx=p[0]-scene.c[0], dy=p[1]-scene.c[1], dz=p[2]-scene.c[2];
  const cy=Math.cos(cam.yaw), sy=Math.sin(cam.yaw);
  const x1=dx*cy-dy*sy, y1=dx*sy+dy*cy;
  const z2=y1*Math.sin(cam.pitch)+dz*Math.cos(cam.pitch);
  const s=scene.base*cam.zoom;
  return [ cv.width/2 + x1*s + cam.px, cv.height/2 - z2*s + cam.py ];
}

function drawBox(b) {
  const c=[[b[0],b[1],b[2]],[b[3],b[1],b[2]],[b[3],b[4],b[2]],[b[0],b[4],b[2]],
           [b[0],b[1],b[5]],[b[3],b[1],b[5]],[b[3],b[4],b[5]],[b[0],b[4],b[5]]].map(project);
  const E=[[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  ctx.strokeStyle=COL.box; ctx.lineWidth=1*dpr(); ctx.setLineDash([4*dpr(),4*dpr()]);
  ctx.beginPath();
  for (const [a,z] of E){ ctx.moveTo(c[a][0],c[a][1]); ctx.lineTo(c[z][0],c[z][1]); }
  ctx.stroke(); ctx.setLineDash([]);
}

function drawWire(edges, color, w) {
  ctx.strokeStyle=color; ctx.lineWidth=(w||1.1)*dpr(); ctx.lineJoin="round"; ctx.lineCap="round";
  ctx.beginPath();
  for (const poly of edges) {
    let q=project(poly[0]); ctx.moveTo(q[0],q[1]);
    for (let i=1;i<poly.length;i++){ q=project(poly[i]); ctx.lineTo(q[0],q[1]); }
  }
  ctx.stroke();
}

function draw() {
  if (!scene) return;
  ctx.clearRect(0,0,cv.width,cv.height);
  if (scene.kind === "geometry") {
    drawBox(scene.bbox);
    drawWire(scene.edges, COL.geom, 1.1);
    return;
  }
  // toolpath: faint part wireframe (if from STEP) else a stock box for reference
  if (scene.edges) drawWire(scene.edges, "rgba(143,180,224,.16)", 1);
  else drawBox(scene.bbox);
  const pts=scene.pts, upto=$("#full").checked ? pts.length-1 : idx;
  ctx.lineWidth=1.8*dpr(); ctx.lineJoin="round"; ctx.lineCap="round";
  for (let i=1;i<=upto;i++){
    const k=pts[i].k;
    const A=project([pts[i-1].x,pts[i-1].y,pts[i-1].z]);
    const B=project([pts[i].x,pts[i].y,pts[i].z]);
    ctx.beginPath();
    if (k==="rapid"){ ctx.strokeStyle=COL.rapid; ctx.setLineDash([5*dpr(),5*dpr()]); }
    else { ctx.strokeStyle=COL[k]||COL.cut; ctx.setLineDash([]); }
    ctx.moveTo(A[0],A[1]); ctx.lineTo(B[0],B[1]); ctx.stroke();
  }
  ctx.setLineDash([]);
  const h=pts[idx]||pts[0], t=project([h.x,h.y,h.z]);
  ctx.fillStyle=COL.tool; ctx.beginPath(); ctx.arc(t[0],t[1],6*dpr(),0,7); ctx.fill();
  ctx.strokeStyle="rgba(255,210,63,.35)"; ctx.lineWidth=2*dpr();
  ctx.beginPath(); ctx.arc(t[0],t[1],11*dpr(),0,7); ctx.stroke();
  $("#pos").textContent = `خط ${idx+1}/${pts.length} · X${h.x} Y${h.y} Z${h.z}`;
  $("#scrub").value = Math.round(idx/Math.max(1,pts.length-1)*1000);
}

function tick() {
  if (playing && scene && scene.kind==="toolpath") {
    idx += Math.max(1, Math.round(+$("#speed").value/20));
    if (idx >= scene.pts.length-1){ idx=scene.pts.length-1; playing=false; $("#play").textContent="▶"; }
    draw();
  }
  requestAnimationFrame(tick);
}
function nextLift() {
  const pts=scene.pts, top=scene.bbox[5];
  for (let i=idx+1;i<pts.length;i++) if (pts[i].k==="rapid" && pts[i].z>=top-0.01){ idx=i; draw(); return; }
  idx=pts.length-1; draw();
}

function simCheck() {
  const p=state.part, el=$("#simCheck");
  state.simOk = false; $("#toConfirm").disabled = true;   // closed until this path has passed
  if (!p){ el.classList.add("hidden"); return; }
  const bad=checkRapids(p);
  const own = p.surface_z != null;                 // path computed here, not a workshop sample
  state.simOk = bad===0 || !own;
  $("#toConfirm").disabled = !state.simOk;         // no output while a move is unsafe
  if (bad){ el.className="banner danger"; el.innerHTML=`<span class="ico">⛔</span><div>${own ? `${bad} حرکت ناامن داخل ماده. خروجی بسته شد.` : `${bad} حرکت سریع زیر سطح ماده در این نمونه. فقط اگر آن محل قبلاً خالی شده باشد امن است؛ پیش از اجرا بررسی کن.`}</div>`; }
  else { el.className="banner ok"; el.innerHTML=`<span class="ico">✓</span><div>حرکت سریع داخل ماده پیدا نشد. گیره، نگهدارنده‌ی ابزار و قسمت برش‌نشده بررسی نمی‌شوند. خروجی تا تأیید تو «تأییدنشده» است.</div>`; }
}

function vResize() {
  const r=cv.getBoundingClientRect(); if (!r.width) return;
  cv.width=r.width*dpr(); cv.height=r.height*dpr();
  fitBase(); draw();
}
function home() { cam.yaw=DEF.yaw; cam.pitch=DEF.pitch; cam.zoom=1; cam.px=0; cam.py=0; draw(); }
function setView(v) {
  cam.zoom=1; cam.px=0; cam.py=0;
  if (v==="top"){ cam.yaw=0; cam.pitch=1.553; }
  else if (v==="front"){ cam.yaw=0; cam.pitch=0.02; }
  else { cam.yaw=DEF.yaw; cam.pitch=DEF.pitch; }
  draw();
}
function zoomBy(f) { cam.zoom*=f; draw(); }

function fillInfo() {
  const box=$("#vInfo"), tp=$("#vTransport"), lg=$("#vLegend"), hint=$("#vHint");
  const card=(k,v)=>`<div class="card-mini"><div class="k">${k}</div><div class="v">${v}</div></div>`;
  if (scene.kind==="geometry") {
    const d=dims(scene.bbox), g=state.geom;
    $("#vTitle").textContent = "هندسه‌ی قطعه · " + (state.upload||"STEP");
    box.innerHTML = card("ابعاد (X×Y×Z) mm", ltr(`${d.x.toFixed(1)}×${d.y.toFixed(1)}×${d.z.toFixed(1)}`))
      + card("دایره / سوراخ", g.counts.circles) + card("وجه‌ها", g.counts.faces)
      + card("یال‌ها", g.counts.edges);
    tp.classList.add("hidden"); lg.classList.add("hidden");
    hint.classList.remove("hidden");
    hint.innerHTML = `<span>ℹ️</span><div>این شکل قطعه از فایل STEP است. کارت گرافیک این دستگاه فیلم سه‌بعدی (WebGL2) را پشتیبانی نمی‌کند و خروجی بسته می‌ماند.</div>`;
  } else {
    const p=state.part;
    $("#vTitle").textContent = (p.title||p.name) + " · مسیر ابزار";
    box.innerHTML = card("دستگاه","Siemens 802C")
      + (p.stats.holes ? card("سوراخ", p.stats.holes) : "")
      + card("تعداد حرکت", p.stats.moves)
      + card("زمان تخمینی", p.stats.est_minutes + " دقیقه");
    tp.classList.remove("hidden"); lg.classList.remove("hidden");
    hint.classList.add("hidden");
  }
}

function enterSim() {
  if (hasPlan() && state.film) return planSim();
  $("#c").classList.remove("hidden"); $("#g").classList.add("hidden");
  $$(".film-only").forEach(e => e.classList.add("hidden")); $$(".path-only").forEach(e => e.classList.remove("hidden"));
  simCheck();                                      // before anything can be clicked or drawn
  buildScene();
  cam = { yaw:DEF.yaw, pitch:DEF.pitch, zoom:1, px:0, py:0 };
  idx = 0;
  $("#full").checked = false;
  const geo = scene.kind==="geometry";
  playing = !geo;                                  // auto-play the film
  $("#play").textContent = playing ? "⏸" : "▶";
  $("#toConfirm").classList.toggle("hidden", geo);
  $("#simBack").onclick = () => go(state.part ? 2 : 1);  // geometry-only (no holes) returns to analyze
  requestAnimationFrame(() => { vResize(); fillInfo(); if (!rafOn){ rafOn=true; tick(); } });
}

function setupViewer() {
  const film = () => planMode() && state.film;
  const stop = () => { playing=false; $("#play").textContent="▶"; };
  $("#play").onclick = () => { if (film()) return Film.play(); if (!scene||scene.kind!=="toolpath") return;
    if (idx>=scene.pts.length-1) idx=0;
    playing=!playing; $("#play").textContent=playing?"⏸":"▶"; };
  $("#stepf").onclick = () => { if (film()) return Film.jump(1); stop(); idx=Math.min(scene.pts.length-1,idx+1); draw(); };
  $("#stepb").onclick = () => { if (film()) return Film.jump(-1); stop(); idx=Math.max(0,idx-1); draw(); };
  $("#lift").onclick  = () => { stop(); nextLift(); };
  $("#speed").oninput = () => { if (film()) filmSpeed(); };
  $("#vAuto").onclick = () => Film.setAuto(!$("#vAuto").classList.contains("on"));
  $("#vCut").onclick = () => Film.setCut(!$("#vCut").classList.contains("on"));
  $("#scrub").oninput = e => { if (film()) return Film.seek(e.target.value / 1000); stop(); idx=Math.round(e.target.value/1000*(scene.pts.length-1)); draw(); };
  $("#full").onchange = draw;
  $("#vFit").onclick = $("#home").onclick = () => film() ? Film.look("iso") : home();
  $("#zin").onclick = () => film() ? Film.zoom(0.8) : zoomBy(1.25); $("#zout").onclick = () => film() ? Film.zoom(1.25) : zoomBy(0.8);
  $$("[data-view]").forEach(b => b.onclick = () => film() ? Film.look(b.dataset.view) : setView(b.dataset.view));

  // mouse: drag = orbit, Shift/right-drag = pan, wheel = zoom to cursor
  let drag=null;
  cv.addEventListener("mousedown", e => { drag={x:e.clientX,y:e.clientY,pan:(e.button!==0||e.shiftKey)}; });
  addEventListener("mouseup", () => drag=null);
  addEventListener("mousemove", e => {
    if (!drag) return;
    const dx=e.clientX-drag.x, dy=e.clientY-drag.y; drag.x=e.clientX; drag.y=e.clientY;
    if (drag.pan){ cam.px+=dx*dpr(); cam.py+=dy*dpr(); }
    else { cam.yaw+=dx*0.01; cam.pitch=Math.max(-1.55,Math.min(1.55,cam.pitch+dy*0.01)); }
    draw();
  });
  cv.addEventListener("contextmenu", e => e.preventDefault());
  cv.addEventListener("wheel", e => {
    e.preventDefault();
    const r=cv.getBoundingClientRect();
    const mx=(e.clientX-r.left)*dpr()-cv.width/2, my=(e.clientY-r.top)*dpr()-cv.height/2;
    const f=Math.exp(-e.deltaY*0.0015);
    cam.px=mx-(mx-cam.px)*f; cam.py=my-(my-cam.py)*f; cam.zoom*=f; draw();
  }, { passive:false });

  // touch: 1 finger orbit, 2 finger pinch-zoom + pan
  let tch=null;
  const tdist=t=>Math.hypot(t[0].clientX-t[1].clientX, t[0].clientY-t[1].clientY);
  const tmidp=t=>[(t[0].clientX+t[1].clientX)/2, (t[0].clientY+t[1].clientY)/2];
  cv.addEventListener("touchstart", e => {
    if (e.touches.length===1) tch={m:"orbit",x:e.touches[0].clientX,y:e.touches[0].clientY};
    else if (e.touches.length===2) tch={m:"pinch",d:tdist(e.touches),c:tmidp(e.touches)};
  }, { passive:true });
  cv.addEventListener("touchmove", e => {
    if (!tch) return; e.preventDefault();
    if (tch.m==="orbit" && e.touches.length===1){
      const dx=e.touches[0].clientX-tch.x, dy=e.touches[0].clientY-tch.y;
      tch.x=e.touches[0].clientX; tch.y=e.touches[0].clientY;
      cam.yaw+=dx*0.01; cam.pitch=Math.max(-1.55,Math.min(1.55,cam.pitch+dy*0.01)); draw();
    } else if (tch.m==="pinch" && e.touches.length===2){
      const d=tdist(e.touches), c=tmidp(e.touches), f=d/(tch.d||d);
      const r=cv.getBoundingClientRect();
      const mx=(c[0]-r.left)*dpr()-cv.width/2, my=(c[1]-r.top)*dpr()-cv.height/2;
      cam.px=mx-(mx-cam.px)*f+(c[0]-tch.c[0])*dpr();
      cam.py=my-(my-cam.py)*f+(c[1]-tch.c[1])*dpr();
      cam.zoom*=f; tch.d=d; tch.c=c; draw();
    }
  }, { passive:false });
  cv.addEventListener("touchend", e => { if (!e.touches.length) tch=null; });

  addEventListener("resize", () => { if (state.cur===3 && !film()) vResize(); });
}

/* ---------------- confirm + output ---------------- */
function fillConfirm() {
  const c = state.choices, p = state.part;
  let rows;
  if (planMode()) rows = planConfirm();
  else {
    const tool = state.tools.find(x => x.id === c.tool);
    rows = [
      ["قطعه", p.title || p.name],
      ["فایل ورودی", state.upload || "نمونه‌ی نمایشی"],
      ["دستگاه", "Siemens 802C"],
      ["صفر قطعه", c.zero === "center" ? "مرکز، Z۰ بالا" : "گوشه‌ی چپ-پایین"],
      ["جنس", (MAT[c.material]||{}).label || "—"],
      ["ابزار", tool ? `${tool.name} (D${tool.diameter})` : "—"],
      ["شعاع نوک", c.tip + " mm"],
      ["دور / فید", `S${c.rpm||p.rpm} · F${c.feed||"—"}`],
      ["ترتیب", (c.order||[]).map(o => ({rough_first:"خشن اول",holes_last:"سوراخ آخر",finish_pass:"پرداخت"}[o])).join("، ")],
      ["زمان تخمینی", p.stats.est_minutes + " دقیقه"],
    ];
  }
  $("#confirmSummary").innerHTML = rows.map(r =>
    `<div class="row-split"><span>${r[0]}</span><b>${r[1]}</b></div>`).join("");
}
function dlText(text, filename) {
  const b = new Blob([text], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(b); a.download = filename; a.click();
  URL.revokeObjectURL(a.href);
}
async function doOutput() {
  if (!state.simOk) return;                        // safety check must have passed
  state.verified = true;
  const pl = $("#progList"), single = $("#download");
  if (planMode()) return planOutput();
  single.classList.remove("hidden"); pl.classList.add("hidden");
  $("#outName").textContent = state.part.name + ".tap";
  const txt = await (await fetch("data/" + state.base + ".tap.txt")).text();
  state._tap = txt;
  $("#outCode").textContent = txt.slice(0, 4000) + (txt.length > 4000 ? "\n… (ادامه در فایل)" : "");
  go(5);
}
function download() { dlText(state._tap, state.part.name + ".tap"); }
function restart() {
  state.part = null; state.base = null; state.upload = null; state.verified = false; state.simOk = false;
  state.mode = null; state.geom = null; state.feat = null; state.plan = null; state.jobKey = null; if (state.film) Film.hide();
  $("#partBadge").textContent = "قطعه‌ای انتخاب نشده";
  $("#toAnalyze").disabled = true;
  $("#uploadInfo").classList.add("hidden");
  $$("#demoList .chip").forEach(c => c.classList.remove("sel"));
  go(0);
}

/* ---------------- wire nav ---------------- */
function setupNav() {
  $("#toFilm").onclick = () => go(3);
  $("#toAnalyze").onclick = () => go(1);
  $("#toSim").onclick = () => go(3);
  $("#approve").onclick = doOutput;
  $("#download").onclick = download;
  $("#restart").onclick = restart;
  $$("[data-next]").forEach(b => b.onclick = () => go(+b.dataset.next));
  $$("[data-back]").forEach(b => b.onclick = () => go(state.cur - 1));
}

/* ---------------- init ---------------- */
renderStepper();
setupUpload();
setupNav();
setupViewer();
try { state.film = Film.init($("#g"), filmState); } catch (e) { state.film = false; console.error(e); }
loadDemos();
fetch("data/tools.json").then(r => r.json()).then(t => state.tools = t.tools);
fetch("data/siemens_802c.json").then(r => r.json()).then(p => state.profile = p).catch(() => {});
