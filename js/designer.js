// Visual level designer. Edits the same level-def objects the game consumes,
// saves them to the server (key-gated) or exports JSON. Reuses the terrain
// sampler from levels.js so the preview matches the real geometry.
import { LEVELS as DEFAULT_LEVELS, sampleHeightfield, surfaceYAt } from "./levels.js";
import { fetchLevels, verifyEditKey, saveLevels } from "./api.js";

const $ = (id) => document.getElementById(id);
const clone = (o) => JSON.parse(JSON.stringify(o));
const clampN = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

let levels = [];
let li = 0;                 // active level index
let tool = "select";
let sel = null;            // { kind, index }
let editKey = "";
let canSave = false;
let drag = null;

const cam = { x: 0, y: 0, zoom: 0.2 };
const canvas = $("edcanvas");
const ctx = canvas.getContext("2d");
let W = 0, H = 0;
const dpr = () => window.devicePixelRatio || 1;

/* ---------- level-type accessors (heightfield vs blocky) ---------- */
const isHF = (lv) => Array.isArray(lv.anchors);
const rocksArr  = (lv) => (isHF(lv) ? lv.rocksX  : lv.rocks)  || [];
const cratesArr = (lv) => (isHF(lv) ? lv.cratesX : lv.crates) || [];
const decorArr  = (lv) => (isHF(lv) ? lv.decorX  : lv.decor)  || [];

const rockX = (lv, r) => r[0];
const rockY = (lv, r, pts) => (isHF(lv) ? surfaceYAt(pts, r[0]) : r[1]);
const rockR = (lv, r) => (isHF(lv) ? r[1] : r[2]);
const rockN = (lv, r) => (isHF(lv) ? r[2] : r[3]);
const setRockX = (lv, r, x) => { r[0] = Math.round(x); };
const setRockR = (lv, r, v) => { if (isHF(lv)) r[1] = v; else r[2] = v; };
const setRockN = (lv, r, v) => { if (isHF(lv)) r[2] = v; else r[3] = v; };

const crX = (c) => c[0];
const crY = (lv, c, pts) => (isHF(lv) ? surfaceYAt(pts, c[0]) : c[1]);
const crSz = (lv, c) => (isHF(lv) ? c[1] : c[2]);
const setCrSz = (lv, c, v) => { if (isHF(lv)) c[1] = v; else c[2] = v; };

const plX = (d) => d[0];
const plY = (lv, d, pts) => (isHF(lv) ? surfaceYAt(pts, d[0]) : d[1]);
const plType = (lv, d) => (isHF(lv) ? d[1] : d[2]);
const setPlType = (lv, d, v) => { if (isHF(lv)) d[1] = +v; else d[2] = +v; };

const curLevel = () => levels[li];
const curPts = () => { const lv = curLevel(); return isHF(lv) ? sampleHeightfield(lv.anchors) : null; };

/* ---------- coordinate transforms ---------- */
function resize(){
  const wrap = $("canvas-wrap");
  W = canvas.width = Math.max(1, wrap.clientWidth) * dpr();
  H = canvas.height = Math.max(1, wrap.clientHeight) * dpr();
}
const w2s = (wx, wy) => [ (wx - cam.x) * cam.zoom + W / 2, (wy - cam.y) * cam.zoom + H / 2 ];
const s2w = (sx, sy) => [ cam.x + (sx - W / 2) / cam.zoom, cam.y + (sy - H / 2) / cam.zoom ];
function evPos(e){
  const r = canvas.getBoundingClientRect();
  return [ (e.clientX - r.left) / r.width * canvas.width,
           (e.clientY - r.top) / r.height * canvas.height ];
}
const dist = (q, sx, sy) => Math.hypot(q[0] - sx, q[1] - sy);

function levelBounds(lv){
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  const inc = (x, y) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); };
  if (isHF(lv)) for (const [x, y] of lv.anchors) inc(x, y);
  if (lv.terrain) for (const [x, y, w, h] of lv.terrain){ inc(x - w / 2, y - h / 2); inc(x + w / 2, y + h / 2); }
  inc(lv.start.x, lv.start.y);
  if (minX > maxX){ minX = 0; maxX = 1000; minY = 0; maxY = 1000; }
  return { minX, maxX, minY, maxY };
}
function fitView(){
  const b = levelBounds(curLevel());
  const bw = (b.maxX - b.minX) || 1000, bh = (b.maxY - b.minY) || 1000;
  cam.zoom = clampN(Math.min(W / (bw * 1.15), H / (bh * 1.4)), 0.03, 1);
  cam.x = (b.minX + b.maxX) / 2; cam.y = (b.minY + b.maxY) / 2;
}

/* ---------- rendering ---------- */
function draw(){
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#0f0c1a"; ctx.fillRect(0, 0, W, H);
  const lv = curLevel();
  const pts = curPts();
  drawGrid();

  // lava + kill guide lines
  guideLine(lv.lavaY, "rgba(255,90,40,.55)", "lava");
  guideLine(lv.killY, "rgba(120,120,150,.35)", "kill");

  // terrain
  if (isHF(lv)){
    ctx.fillStyle = "#2a2540"; ctx.beginPath();
    let s = w2s(pts[0].x, lv.killY + 300); ctx.moveTo(s[0], s[1]);
    for (const p of pts){ const q = w2s(p.x, p.y); ctx.lineTo(q[0], q[1]); }
    let e = w2s(pts[pts.length - 1].x, lv.killY + 300); ctx.lineTo(e[0], e[1]);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "#7c8f5a"; ctx.lineWidth = Math.max(2, 6 * cam.zoom); ctx.lineJoin = "round";
    ctx.beginPath();
    pts.forEach((p, i) => { const q = w2s(p.x, p.y); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
    ctx.stroke();
  }
  if (lv.terrain){
    const fillK = { 0: "#3a3550", 1: "#46405e", 2: "#403a58", 3: "#5c4632", 4: "#46405e", 5: "#2e2a42" };
    lv.terrain.forEach(([x, y, w, h, kind], idx) => {
      const a = w2s(x - w / 2, y - h / 2), sw = w * cam.zoom, sh = h * cam.zoom;
      ctx.fillStyle = fillK[kind] || "#3a3550"; ctx.fillRect(a[0], a[1], sw, sh);
      if (kind !== 5){ ctx.fillStyle = "#7c8f5a"; ctx.fillRect(a[0], a[1], sw, Math.min(9 * cam.zoom, sh)); }
      if (sel && sel.kind === "terrain" && sel.index === idx){
        ctx.strokeStyle = "#f2a441"; ctx.lineWidth = 2; ctx.strokeRect(a[0], a[1], sw, sh);
      }
    });
  }

  // crates
  cratesArr(lv).forEach((c, idx) => {
    const q = w2s(crX(c), crY(lv, c, pts)); const s2 = crSz(lv, c) / 2 * cam.zoom;
    ctx.fillStyle = "#8a6a44"; ctx.fillRect(q[0] - s2, q[1] - s2, s2 * 2, s2 * 2);
    ctx.strokeStyle = sel && sel.kind === "crate" && sel.index === idx ? "#f2a441" : "#5e4630";
    ctx.lineWidth = sel && sel.kind === "crate" && sel.index === idx ? 3 : 2;
    ctx.strokeRect(q[0] - s2, q[1] - s2, s2 * 2, s2 * 2);
  });

  // rocks
  rocksArr(lv).forEach((r, idx) => {
    const q = w2s(rockX(lv, r), rockY(lv, r, pts));
    drawPoly(q[0], q[1], rockR(lv, r) * cam.zoom, rockN(lv, r), sel && sel.kind === "rock" && sel.index === idx);
  });

  // plants
  decorArr(lv).forEach((d, idx) => {
    const q = w2s(plX(d), plY(lv, d, pts)); const active = sel && sel.kind === "plant" && sel.index === idx;
    const h = 22 * cam.zoom;
    ctx.strokeStyle = plType(lv, d) === 2 ? "#5d7a8c" : "#6d8a55"; ctx.lineWidth = Math.max(1.5, 2.2 * cam.zoom);
    ctx.beginPath(); ctx.moveTo(q[0], q[1]); ctx.lineTo(q[0], q[1] - h); ctx.stroke();
    if (plType(lv, d) === 2){ ctx.fillStyle = "#cdeffb"; ctx.beginPath(); ctx.arc(q[0], q[1] - h, Math.max(2, 4 * cam.zoom), 0, 7); ctx.fill(); }
    if (active){ ctx.strokeStyle = "#f2a441"; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(q[0], q[1] - h / 2, Math.max(8, h * 0.6), 0, 7); ctx.stroke(); }
  });

  // anchors (drawn on top so they're grabbable)
  if (isHF(lv)) lv.anchors.forEach(([x, y], idx) => {
    const q = w2s(x, y); drawHandle(q[0], q[1], sel && sel.kind === "anchor" && sel.index === idx);
  });

  // finish flag
  const fp = finishPos(lv, pts);
  if (fp){ const q = w2s(fp[0], fp[1]); drawFlag(q[0], q[1], sel && sel.kind === "finish"); }

  // start marker
  { const q = w2s(lv.start.x, lv.start.y);
    ctx.beginPath(); ctx.arc(q[0], q[1], Math.max(6, 22 * cam.zoom), 0, 7);
    ctx.fillStyle = "rgba(200,127,58,.5)"; ctx.fill();
    ctx.strokeStyle = sel && sel.kind === "start" ? "#f2a441" : "#c87f3a"; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = "#f2e9c8"; ctx.font = `${12 * dpr()}px monospace`; ctx.textAlign = "center";
    ctx.fillText("START", q[0], q[1] - Math.max(10, 26 * cam.zoom)); ctx.textAlign = "left";
  }
}

function guideLine(worldY, color, label){
  const y = w2s(0, worldY)[1];
  ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash([8, 6]);
  ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = color; ctx.font = `${11 * dpr()}px monospace`; ctx.fillText(label, 6 * dpr(), y - 4 * dpr());
}
function drawGrid(){
  ctx.strokeStyle = "rgba(232,228,216,.05)"; ctx.lineWidth = 1;
  const step = 500;
  const tl = s2w(0, 0), br = s2w(W, H);
  for (let x = Math.floor(tl[0] / step) * step; x < br[0]; x += step){ const sx = w2s(x, 0)[0]; ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, H); ctx.stroke(); }
  for (let y = Math.floor(tl[1] / step) * step; y < br[1]; y += step){ const sy = w2s(0, y)[1]; ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(W, sy); ctx.stroke(); }
}
function drawHandle(x, y, active){
  ctx.beginPath(); ctx.arc(x, y, (active ? 7 : 5) * dpr(), 0, 7);
  ctx.fillStyle = active ? "#f2a441" : "#1c1730"; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = "#f2a441"; ctx.stroke();
}
function drawPoly(x, y, r, sides, active){
  r = Math.max(3, r); ctx.beginPath();
  for (let i = 0; i < sides; i++){ const a = i / sides * Math.PI * 2; const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); }
  ctx.closePath(); ctx.fillStyle = "#544e70"; ctx.fill();
  ctx.strokeStyle = active ? "#f2a441" : "rgba(232,228,216,.35)"; ctx.lineWidth = active ? 3 : 1.5; ctx.stroke();
}
function drawFlag(x, y, active){
  ctx.strokeStyle = active ? "#f2a441" : "#d8d4c4"; ctx.lineWidth = active ? 4 : 3;
  const hh = Math.max(24, 70 * cam.zoom);
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - hh); ctx.stroke();
  ctx.fillStyle = "#f2a441";
  ctx.beginPath(); ctx.moveTo(x, y - hh); ctx.lineTo(x + hh * 0.5, y - hh * 0.85); ctx.lineTo(x, y - hh * 0.7); ctx.closePath(); ctx.fill();
}
function finishPos(lv, pts){
  if (lv.finish) return [lv.finish.x, surfaceYAt(pts, lv.finish.x)];
  if (lv.terrain){ const t = lv.terrain.find((r) => r[4] === 4); if (t) return [t[0], t[1] - t[3] / 2]; }
  return null;
}

/* ---------- hit testing ---------- */
function hitTest(sx, sy){
  const lv = curLevel(); const pts = curPts(); const R = 10 * dpr();
  if (isHF(lv)) for (let i = lv.anchors.length - 1; i >= 0; i--){ const q = w2s(lv.anchors[i][0], lv.anchors[i][1]); if (dist(q, sx, sy) < R) return { kind: "anchor", index: i }; }
  const rocks = rocksArr(lv); for (let i = rocks.length - 1; i >= 0; i--){ const q = w2s(rockX(lv, rocks[i]), rockY(lv, rocks[i], pts)); if (dist(q, sx, sy) < Math.max(R, rockR(lv, rocks[i]) * cam.zoom)) return { kind: "rock", index: i }; }
  const crates = cratesArr(lv); for (let i = crates.length - 1; i >= 0; i--){ const q = w2s(crX(crates[i]), crY(lv, crates[i], pts)); if (dist(q, sx, sy) < Math.max(R, crSz(lv, crates[i]) * 0.6 * cam.zoom)) return { kind: "crate", index: i }; }
  const dec = decorArr(lv); for (let i = dec.length - 1; i >= 0; i--){ const q = w2s(plX(dec[i]), plY(lv, dec[i], pts) - 11 * cam.zoom); if (dist(q, sx, sy) < R) return { kind: "plant", index: i }; }
  { const q = w2s(lv.start.x, lv.start.y); if (dist(q, sx, sy) < R + 6) return { kind: "start", index: 0 }; }
  { const fp = finishPos(lv, pts); if (fp){ const q = w2s(fp[0], fp[1]); if (dist(q, sx, sy) < R + 6) return { kind: "finish", index: 0 }; } }
  if (lv.terrain){ const [wx, wy] = s2w(sx, sy); for (let i = lv.terrain.length - 1; i >= 0; i--){ const [x, y, w, h] = lv.terrain[i]; if (Math.abs(wx - x) < w / 2 && Math.abs(wy - y) < h / 2) return { kind: "terrain", index: i }; } }
  return null;
}

/* ---------- editing ---------- */
function resortAnchors(){
  const lv = curLevel(); const moved = drag && drag.ref;
  lv.anchors.sort((a, b) => a[0] - b[0]);
  if (moved){ const ni = lv.anchors.indexOf(moved); if (sel && sel.kind === "anchor") sel.index = ni; if (drag) drag.index = ni; }
}
function moveSel(sx, sy){
  const lv = curLevel(); const [wx, wy] = s2w(sx, sy); const pts = curPts();
  const k = drag.kind, i = drag.index;
  if (k === "anchor"){ lv.anchors[i][0] = Math.round(wx); lv.anchors[i][1] = Math.round(wy); drag.ref = lv.anchors[i]; resortAnchors(); }
  else if (k === "rock"){ const r = rocksArr(lv)[i]; r[0] = Math.round(wx); if (!isHF(lv)) r[1] = Math.round(wy); }
  else if (k === "crate"){ const c = cratesArr(lv)[i]; c[0] = Math.round(wx); if (!isHF(lv)) c[1] = Math.round(wy); }
  else if (k === "plant"){ const d = decorArr(lv)[i]; d[0] = Math.round(wx); if (!isHF(lv)) d[1] = Math.round(wy); }
  else if (k === "start"){ lv.start.x = Math.round(wx); lv.start.y = Math.round(wy); }
  else if (k === "finish"){ if (lv.finish) lv.finish.x = Math.round(wx); else { const t = lv.terrain.find((r) => r[4] === 4); if (t){ t[0] = Math.round(wx); t[1] = Math.round(wy); } } }
  else if (k === "terrain"){ lv.terrain[i][0] = Math.round(wx); lv.terrain[i][1] = Math.round(wy); }
  renderInspector(); draw();
}
function addAt(t, sx, sy, shift){
  const lv = curLevel(); const [wx, wy] = s2w(sx, sy); const x = Math.round(wx), y = Math.round(wy);
  if (t === "anchor"){
    if (isHF(lv)){ const a = [x, y]; lv.anchors.push(a); lv.anchors.sort((p, q) => p[0] - q[0]); sel = { kind: "anchor", index: lv.anchors.indexOf(a) }; }
    else { lv.terrain.push([x, y, 160, 120, 2]); sel = { kind: "terrain", index: lv.terrain.length - 1 }; }
  } else if (t === "rock"){
    if (isHF(lv)) lv.rocksX.push([x, 16, 6]); else lv.rocks.push([x, y, 16, 6]);
    sel = { kind: "rock", index: rocksArr(lv).length - 1 };
  } else if (t === "crate"){
    if (isHF(lv)) lv.cratesX.push([x, 50]); else lv.crates.push([x, y, 50]);
    sel = { kind: "crate", index: cratesArr(lv).length - 1 };
  } else if (t === "plant"){
    const type = shift ? 2 : 1;
    if (isHF(lv)) lv.decorX.push([x, type]); else lv.decor.push([x, y, type]);
    sel = { kind: "plant", index: decorArr(lv).length - 1 };
  }
  renderInspector(); draw();
}
function deleteSel(){
  if (!sel) return;
  const lv = curLevel(); const { kind, index } = sel;
  if (kind === "anchor"){ if (lv.anchors.length <= 2){ setStatus("need at least 2 terrain points", "err"); return; } lv.anchors.splice(index, 1); }
  else if (kind === "rock") rocksArr(lv).splice(index, 1);
  else if (kind === "crate") cratesArr(lv).splice(index, 1);
  else if (kind === "plant") decorArr(lv).splice(index, 1);
  else if (kind === "terrain"){ lv.terrain.splice(index, 1); }
  else { setStatus("start/finish can't be deleted", "err"); return; }
  sel = null; renderInspector(); draw();
}

/* ---------- canvas events ---------- */
canvas.addEventListener("mousedown", (e) => {
  const [sx, sy] = evPos(e);
  const hit = hitTest(sx, sy);
  if (tool === "select"){
    if (hit){ sel = hit; drag = { type: "obj", ...hit, moved: false }; }
    else { sel = null; drag = { type: "pan", sx, sy, camx: cam.x, camy: cam.y }; }
  } else {
    if (hit && hit.kind === tool){ sel = hit; drag = { type: "obj", ...hit }; }
    else if (hit && (hit.kind === "start" || hit.kind === "finish")){ sel = hit; drag = { type: "obj", ...hit }; }
    else { addAt(tool, sx, sy, e.shiftKey); drag = { type: "obj", ...sel }; }
  }
  renderInspector(); draw();
});
canvas.addEventListener("mousemove", (e) => {
  if (!drag) return;
  const [sx, sy] = evPos(e);
  if (drag.type === "pan"){ cam.x = drag.camx - (sx - drag.sx) / cam.zoom; cam.y = drag.camy - (sy - drag.sy) / cam.zoom; draw(); }
  else if (drag.type === "obj"){ moveSel(sx, sy); }
});
window.addEventListener("mouseup", () => { drag = null; });
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const [sx, sy] = evPos(e); const [wx, wy] = s2w(sx, sy);
  cam.zoom = clampN(cam.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), 0.03, 2);
  const [nx, ny] = s2w(sx, sy); cam.x += wx - nx; cam.y += wy - ny;
  draw();
}, { passive: false });
window.addEventListener("keydown", (e) => {
  const tag = e.target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if ((e.key === "Delete" || e.key === "Backspace") && sel){ deleteSel(); e.preventDefault(); }
  else if (e.key === "Escape"){ sel = null; renderInspector(); draw(); }
  else if (e.key === "v") setTool("select");
  else if (e.key === "t") setTool("anchor");
  else if (e.key === "r") setTool("rock");
  else if (e.key === "p") setTool("plant");
  else if (e.key === "c") setTool("crate");
});

/* ---------- inspector + level panels ---------- */
function numRow(label, val, onset){
  const div = document.createElement("div"); div.className = "field";
  const l = document.createElement("label"); l.textContent = label;
  const inp = document.createElement("input"); inp.type = "number"; inp.value = Math.round(val);
  inp.oninput = () => { const v = parseFloat(inp.value); if (Number.isFinite(v)){ onset(v); draw(); } };
  div.append(l, inp); return div;
}
function textRow(label, val, onset){
  const div = document.createElement("div"); div.className = "field";
  const l = document.createElement("label"); l.textContent = label;
  const inp = document.createElement("input"); inp.type = "text"; inp.value = val;
  inp.oninput = () => onset(inp.value);
  div.append(l, inp); return div;
}
function areaRow(label, val, onset){
  const div = document.createElement("div"); div.className = "field full";
  const l = document.createElement("label"); l.textContent = label;
  const t = document.createElement("textarea"); t.value = val;
  t.oninput = () => onset(t.value);
  div.append(l, t); return div;
}
function selRow(label, val, opts, onset){
  const div = document.createElement("div"); div.className = "field";
  const l = document.createElement("label"); l.textContent = label;
  const s = document.createElement("select");
  for (const [v, txt] of opts){ const o = document.createElement("option"); o.value = v; o.textContent = txt; if (+v === +val) o.selected = true; s.append(o); }
  s.onchange = () => { onset(s.value); draw(); };
  div.append(l, s); return div;
}
function renderInspector(){
  const box = $("inspector"); box.innerHTML = "";
  const lv = curLevel();
  if (!sel){ box.innerHTML = '<div id="sel-none">nothing selected</div>'; return; }
  const { kind, index } = sel; const rows = [];
  if (kind === "anchor"){ const a = lv.anchors[index]; rows.push(numRow("x", a[0], (v) => { a[0] = v; drag = { kind: "anchor", index, ref: a }; resortAnchors(); })); rows.push(numRow("y", a[1], (v) => a[1] = v)); }
  else if (kind === "rock"){ const r = rocksArr(lv)[index]; rows.push(numRow("x", rockX(lv, r), (v) => setRockX(lv, r, v))); if (!isHF(lv)) rows.push(numRow("y", r[1], (v) => r[1] = v)); rows.push(numRow("radius", rockR(lv, r), (v) => setRockR(lv, r, clampN(v, 4, 90)))); rows.push(numRow("sides", rockN(lv, r), (v) => setRockN(lv, r, clampN(Math.round(v), 3, 12)))); }
  else if (kind === "crate"){ const c = cratesArr(lv)[index]; rows.push(numRow("x", c[0], (v) => c[0] = v)); if (!isHF(lv)) rows.push(numRow("y", c[1], (v) => c[1] = v)); rows.push(numRow("size", crSz(lv, c), (v) => setCrSz(lv, c, clampN(v, 10, 220)))); }
  else if (kind === "plant"){ const d = decorArr(lv)[index]; rows.push(numRow("x", d[0], (v) => d[0] = v)); if (!isHF(lv)) rows.push(numRow("y", d[1], (v) => d[1] = v)); rows.push(selRow("type", plType(lv, d), [[1, "grass"], [2, "glow"]], (v) => setPlType(lv, d, v))); }
  else if (kind === "terrain"){ const t = lv.terrain[index]; rows.push(numRow("x", t[0], (v) => t[0] = v)); rows.push(numRow("y", t[1], (v) => t[1] = v)); rows.push(numRow("width", t[2], (v) => t[2] = clampN(v, 1, 12000))); rows.push(numRow("height", t[3], (v) => t[3] = clampN(v, 1, 12000))); rows.push(selRow("kind", t[4], [[0, "ground"], [2, "block"], [4, "finish"], [5, "wall"]], (v) => t[4] = +v)); }
  else if (kind === "start"){ rows.push(numRow("x", lv.start.x, (v) => lv.start.x = v)); rows.push(numRow("y", lv.start.y, (v) => lv.start.y = v)); }
  else if (kind === "finish"){ if (lv.finish){ rows.push(numRow("x", lv.finish.x, (v) => lv.finish.x = v)); rows.push(numRow("width", lv.finish.w, (v) => lv.finish.w = clampN(v, 20, 3000))); rows.push(numRow("height", lv.finish.h, (v) => lv.finish.h = clampN(v, 5, 3000))); } else rows.push(labelRow("finish is a block — select it as terrain")); }
  const head = document.createElement("div"); head.style.color = "var(--accent)"; head.style.marginBottom = "6px"; head.textContent = kind;
  box.append(head, ...rows);
  if (["rock", "crate", "plant", "anchor", "terrain"].includes(kind)){
    const del = document.createElement("button"); del.className = "del-btn"; del.textContent = "delete (Del)"; del.onclick = deleteSel; box.append(del);
  }
}
function labelRow(txt){ const d = document.createElement("div"); d.className = "field"; d.style.color = "var(--dim)"; d.textContent = txt; return d; }

function renderLevelProps(){
  const box = $("level-props"); box.innerHTML = ""; const lv = curLevel();
  box.appendChild(textRow("id", lv.id, (v) => { if (/^[a-z0-9-]{1,24}$/.test(v)){ lv.id = v; buildLevelSelect(); setStatus(""); } else setStatus("id: a–z 0–9 - only", "err"); }));
  box.appendChild(textRow("name", lv.name, (v) => { lv.name = v.slice(0, 40); buildLevelSelect(); }));
  box.appendChild(areaRow("blurb", lv.blurb || "", (v) => lv.blurb = v.slice(0, 400)));
  box.appendChild(numRow("finishX", lv.finishX, (v) => { lv.finishX = v; draw(); }));
  box.appendChild(numRow("lavaY", lv.lavaY, (v) => { lv.lavaY = v; draw(); }));
  box.appendChild(numRow("killY", lv.killY, (v) => { lv.killY = v; draw(); }));
  const type = document.createElement("div"); type.className = "field"; type.style.color = "var(--dim)";
  type.textContent = isHF(lv) ? "type: heightfield (curved)" : "type: blocky (rectangles)";
  box.appendChild(type);
}

/* ---------- toolbar ---------- */
function setTool(t){ tool = t; document.querySelectorAll(".tbtn").forEach((b) => b.classList.toggle("active", b.dataset.tool === t)); updateHint(); }
function updateHint(){
  const hints = {
    select: "drag empty space to pan · wheel to zoom · click to select & move · Del to delete",
    anchor: "click to add a terrain point · drag to shape the ground",
    rock: "click to drop a rock (a handhold) · drag to move",
    plant: "click to add a plant · shift-click for a glow plant",
    crate: "click to add a pushable crate",
  };
  $("hintbar").textContent = hints[tool] || "";
}
document.querySelectorAll(".tbtn").forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });

function buildLevelSelect(){
  const s = $("level-select");
  s.innerHTML = levels.map((l, i) => `<option value="${i}">${l.name || l.id}</option>`).join("");
  s.value = li;
}
$("level-select").onchange = (e) => { li = +e.target.value; sel = null; fitView(); renderInspector(); renderLevelProps(); draw(); };
$("add-level").onclick = () => {
  const id = uniqueId("level");
  levels.push({ id, name: "NEW LEVEL", blurb: "", start: { x: 300, y: 1976 }, finishX: 3000, lavaY: 2210, killY: 2450,
    anchors: [[-100, 2000], [300, 2000], [3000, 1800], [3300, 1800]], finish: { x: 3000, w: 300, h: 40 },
    walls: [[-40, 60, 1400], [3360, 60, 1600]], rocksX: [[560, 18, 6]], cratesX: [], decorX: [] });
  li = levels.length - 1; sel = null; buildLevelSelect(); fitView(); renderInspector(); renderLevelProps(); draw();
  setStatus("new level added — rename it in the level panel", "ok");
};
$("del-level").onclick = () => {
  if (levels.length <= 1){ setStatus("can't delete the last level", "err"); return; }
  if (!confirm(`Delete level "${curLevel().name}"?`)) return;
  levels.splice(li, 1); li = Math.max(0, li - 1); sel = null; buildLevelSelect(); fitView(); renderInspector(); renderLevelProps(); draw();
};
function uniqueId(base){ let i = 1, id; do { id = base + i; i++; } while (levels.some((l) => l.id === id)); return id; }

$("save").onclick = async () => {
  if (!canSave){ setStatus("offline — use download, then send the file to Claude", "err"); return; }
  setStatus("saving…");
  try { const { count } = await saveLevels(levels, editKey); setStatus(`saved ${count} levels — live now`, "ok"); }
  catch (e){ setStatus("save failed: " + e.message, "err"); }
};
$("download").onclick = () => {
  const blob = new Blob([JSON.stringify({ levels }, null, 2)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = "hammerclimb-levels.json"; a.click();
  setStatus("downloaded hammerclimb-levels.json — send it to Claude to commit", "ok");
};
$("load").onclick = () => $("file").click();
$("file").onchange = (e) => {
  const f = e.target.files[0]; if (!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const data = JSON.parse(rd.result); const arr = Array.isArray(data) ? data : data.levels;
      if (!Array.isArray(arr) || !arr.length) throw new Error("no levels array");
      levels = arr; li = 0; sel = null; buildLevelSelect(); fitView(); renderInspector(); renderLevelProps(); draw();
      setStatus(`imported ${arr.length} levels`, "ok");
    } catch (err){ setStatus("import failed: " + err.message, "err"); }
  };
  rd.readAsText(f); e.target.value = "";
};
$("playtest").onclick = () => {
  localStorage.setItem("hammerclimb.preview", JSON.stringify(levels));
  const params = new URLSearchParams(); params.set("preview", "1");
  const api = new URLSearchParams(location.search).get("api"); if (api) params.set("api", api);
  window.open("index.html?" + params.toString(), "_blank");
  setStatus("opened play test in a new tab (unsaved preview)", "ok");
};

function setStatus(t, cls){ const s = $("status"); s.textContent = t; s.className = cls || ""; }

/* ---------- gate + boot ---------- */
async function loadLevels(){
  try { const { levels: srv } = await fetchLevels(); levels = (Array.isArray(srv) && srv.length) ? clone(srv) : clone(DEFAULT_LEVELS); }
  catch { levels = clone(DEFAULT_LEVELS); }
  li = 0;
}
async function enter(withKey){
  canSave = withKey;
  $("gate").style.display = "none";
  $("ed").style.visibility = "visible";
  await loadLevels();
  resize(); fitView(); buildLevelSelect(); renderInspector(); renderLevelProps(); updateHint(); draw();
  if (!withKey){ $("save").disabled = true; $("save").title = "offline — export instead"; }
  setStatus(withKey ? "unlocked — saving enabled" : "offline mode — edit & export only", "ok");
}
function gateMsg(t, err){ const m = $("gate-msg"); m.textContent = t; m.className = err ? "err" : ""; }
async function unlock(){
  const key = $("gate-key").value;
  if (!key){ gateMsg("enter the key", true); return; }
  gateMsg("checking…", false);
  const res = await verifyEditKey(key).catch(() => "error");
  if (res === "ok"){ editKey = key; enter(true); }
  else if (res === "bad-key") gateMsg("wrong key", true);
  else if (res === "disabled"){ gateMsg("saving isn't enabled on the server yet — you can still edit & export", false); $("gate-offline").style.display = "block"; }
  else { gateMsg("couldn't reach the server", true); $("gate-offline").style.display = "block"; }
}
$("gate-unlock").onclick = unlock;
$("gate-key").addEventListener("keydown", (e) => { if (e.key === "Enter") unlock(); });
$("gate-offline-link").onclick = () => enter(false);
window.addEventListener("resize", () => { if ($("ed").style.visibility === "visible"){ resize(); draw(); } });
$("gate-key").focus();
