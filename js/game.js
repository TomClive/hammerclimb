// Physics + rendering core. DOM-free apart from the canvas: screen flow and
// HUD live in main.js and talk to this module through hooks/getters.
import { buildLevel } from "./levels.js";

const { Engine, Bodies, Body, Composite, Constraint } = Matter;

/* ============================================================
   TUNING — the interesting knobs, all in one place.
   S = pixels per metre. Motor constants mirror the motorised-
   joint hammer reference code this prototype was adapted from:
   angle error shaped as sign(a)*max(|a|/2, a*a) in DEGREES,
   motor speed = shaped*3, clamped to ±800 deg/s, faded by
   (cursorDist/deadzone)^2. Slider speed = -pd*|pd|*speedFactor
   *dot^4, giving axis-blended extension.
   ============================================================ */
export const S = 40;              // px per metre
const TUNE = {
  reach:        3.4 * S,          // cursor clamp radius around player
  poleMin:      0.9 * S,          // min hammer length
  poleMax:      3.1 * S,          // max hammer length
  angleEpsilon: 2,                // deg — motor deadband
  deadzone:     1.0 * S,          // px — cursor-near-body fade
  motorGain:    3,
  motorMaxDeg:  800,              // ±deg/s clamp
  slideFactor:  11,               // speedFactor ceiling
  slideMaxMS:   7,                // m/s extension rate clamp
  servoGain:    0.85,             // fraction of velocity error corrected per tick
  maxPlayerDv:  1.1,              // px/tick — caps how hard the motor can shove the body
  uprightK:     0.007,            // weeble ballast strength (torque ~ sin(tilt))
  uprightDamp:  0.03,             // light damping — lets him rock a few times
  uprightMax:   0.018,            // max angular correction per tick
  camLerp:      0.06,
};

/* ---------- canvas ---------- */
let canvas, ctx;
let W = 0, H = 0, ZOOM = 1;
function resize(){
  W = canvas.width  = window.innerWidth  * devicePixelRatio;
  H = canvas.height = window.innerHeight * devicePixelRatio;
  canvas.style.width  = window.innerWidth + "px";
  canvas.style.height = window.innerHeight + "px";
  ZOOM = Math.min(1.15, Math.max(0.62, H / (900 * devicePixelRatio))) * devicePixelRatio;
}

/* ---------- physics world ---------- */
const engine = Engine.create();
engine.gravity.y = 1.0;
const world = engine.world;

const noSelfHit = Body.nextGroup(true); // negative group: player & hammer never collide

const player = Bodies.circle(0, 0, 22, {
  density: 0.001, friction: 0.35, frictionStatic: 0.5, restitution: 0,
  frictionAir: 0.012, collisionFilter: { group: noSelfHit }, label: "player"
});
Body.setInertia(player, player.inertia * 6); // heavy pot: resists spinning

const hammer = Bodies.circle(80, -30, 10, {
  density: 0.0012, friction: 1, frictionStatic: 2, restitution: 0,
  frictionAir: 0.02, collisionFilter: { group: noSelfHit }, label: "hammer"
});

let poleLen = 2.2 * S;
const pole = Constraint.create({
  bodyA: player, bodyB: hammer,
  length: poleLen, stiffness: 0.9, damping: 0.08
});

/* ---------- game state ---------- */
let level = null;              // built level (from buildLevel)
let playing = false;           // physics stepping enabled
let won = false;
let runStart = null, runTime = 0;
const cam = { x: 0, y: 0 };
const mouse = { x: 0, y: 0, seen: false };
let cursor = { x: 0, y: 0 };

const hooks = { onTick: null, onWin: null };
export function setHooks(h){ Object.assign(hooks, h); }
export const getRunTime = () => runTime;
export const isWon = () => won;
export const currentLevel = () => level && level.def;
let pausedAt = null;
export function setPlaying(v){
  if (v === playing) return;
  if (!v){
    pausedAt = performance.now();
  } else {
    // don't count time spent in menus against the run clock
    if (pausedAt !== null && runStart !== null) runStart += performance.now() - pausedAt;
    pausedAt = null;
  }
  playing = v;
}

export function fmtTime(s){
  if (s >= 60){
    const m = Math.floor(s / 60);
    return m + ":" + (s - m * 60).toFixed(1).padStart(4, "0");
  }
  return s.toFixed(1);
}

/* ---------- input: mouse position mapped to world, clamped to reach ---------- */
function pointerToWorld(clientX, clientY){
  const cx = clientX * devicePixelRatio, cy = clientY * devicePixelRatio;
  return {
    x: cam.x + (cx - W / 2) / ZOOM,
    y: cam.y + (cy - H / 2) / ZOOM
  };
}
function pointerMove(clientX, clientY){
  const p = pointerToWorld(clientX, clientY);
  mouse.x = p.x; mouse.y = p.y; mouse.seen = true;
  if (playing && !won && runStart === null) runStart = performance.now();
}

/* ---------- the hammer motor, per fixed tick ---------- */
const clamp   = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = v => clamp(v, 0, 1);

function hammerMotor(){
  const pp = player.position, hp = hammer.position;

  // --- fake cursor: mouse pos clamped to reach radius around the player ---
  if (mouse.seen){
    let dx = mouse.x - pp.x, dy = mouse.y - pp.y;
    const d = Math.hypot(dx, dy) || 1e-6;
    if (d > TUNE.reach){ dx *= TUNE.reach / d; dy *= TUNE.reach / d; }
    cursor.x = pp.x + dx; cursor.y = pp.y + dy;
  }

  // pole frame
  let ux = hp.x - pp.x, uy = hp.y - pp.y;
  const rlen = Math.hypot(ux, uy) || 1e-6;
  ux /= rlen; uy /= rlen;
  const tx = -uy, ty = ux;                       // tangential axis

  // --- hinge motor: signed angle from pole to (player -> cursor) ---
  const cx = cursor.x - pp.x, cy = cursor.y - pp.y;
  const cdist = Math.hypot(cx, cy) || 1e-6;
  const cross = ux * cy - uy * cx;
  const dot   = ux * cx + uy * cy;
  const angRaw = Math.atan2(cross, dot) * 180 / Math.PI;   // degrees

  // nonlinear shaping: quadratic when far, halved when near
  let a = Math.sign(angRaw) * Math.max(Math.abs(angRaw) / 2, angRaw * angRaw);
  a *= clamp01(Math.abs(a) / TUNE.angleEpsilon);
  const motorDeg = clamp(
    a * TUNE.motorGain * Math.pow(clamp01(cdist / TUNE.deadzone), 2),
    -TUNE.motorMaxDeg, TUNE.motorMaxDeg
  );
  const omega = motorDeg * Math.PI / 180;        // rad/s

  // velocity servo: correct tangential relative velocity toward omega*r,
  // as equal-and-opposite impulses (this is where the climbing force lives)
  const vh = hammer.velocity, vp = player.velocity;
  const vt   = (vh.x - vp.x) * tx + (vh.y - vp.y) * ty;   // px per tick
  const vtDes = omega * rlen / 60;
  const mh = hammer.mass, mp = player.mass;
  const mu = (mh * mp) / (mh + mp);              // reduced mass
  let J = TUNE.servoGain * (vtDes - vt) * mu;
  const Jmax = TUNE.maxPlayerDv * mp;
  J = clamp(J, -Jmax, Jmax);
  Body.setVelocity(hammer, { x: vh.x + (J / mh) * tx, y: vh.y + (J / mh) * ty });
  Body.setVelocity(player, { x: vp.x - (J / mp) * tx, y: vp.y - (J / mp) * ty });

  // --- slider motor: extension along the pole axis ---
  let tdx = hp.x - cursor.x, tdy = hp.y - cursor.y;       // tipDelta = tip - mw
  const tdLen = Math.hypot(tdx, tdy) || 1e-6;
  const dotProd = (ux * tdx + uy * tdy) / tdLen;
  const posDelta = (tdLen / S) * dotProd;                 // metres, signed
  const axisBlend = Math.pow(dotProd, 4);
  const rate = clamp(-posDelta * Math.abs(posDelta) * TUNE.slideFactor * axisBlend,
                     -TUNE.slideMaxMS, TUNE.slideMaxMS);  // m/s
  poleLen = clamp(poleLen + rate * S / 60, TUNE.poleMin, TUNE.poleMax);
  pole.length = poleLen;
}

/* ---------- self-righting: weeble-wobble ballast ---------- */
// Restoring torque ~ sin(tilt): near-zero when upright (free to lean and
// rock), maximal at 90°, still correct-signed upside down — so he always
// comes back, but never feels pinned.
function selfRight(){
  let a = player.angle % (2 * Math.PI);
  if (a >  Math.PI) a -= 2 * Math.PI;
  if (a < -Math.PI) a += 2 * Math.PI;
  const av = player.angularVelocity;
  const dv = clamp(-Math.sin(a) * TUNE.uprightK - av * TUNE.uprightDamp,
                   -TUNE.uprightMax, TUNE.uprightMax);
  Body.setAngularVelocity(player, av + dv);
}

/* ---------- level load / reset ---------- */
export function loadLevel(def){
  level = buildLevel(def);
  Composite.clear(world, false);
  Composite.add(world, [
    ...level.blocks, ...level.hillBodies, ...level.rocks, ...level.crates,
    player, hammer, pole
  ]);
  resetRun();
  cam.x = def.start.x; cam.y = def.start.y - 160;
}

export function resetRun(){
  const st = level.def.start;
  Body.setPosition(player, { x: st.x, y: st.y });
  Body.setVelocity(player, { x: 0, y: 0 });
  Body.setAngularVelocity(player, 0);
  Body.setAngle(player, 0);
  Body.setPosition(hammer, { x: st.x + 80, y: st.y - 30 });
  Body.setVelocity(hammer, { x: 0, y: 0 });
  poleLen = 2.2 * S; pole.length = poleLen;
  for (const c of level.crates){
    Body.setPosition(c, { x: c.homeX, y: c.homeY });
    Body.setVelocity(c, { x: 0, y: 0 });
    Body.setAngularVelocity(c, 0);
    Body.setAngle(c, 0);
  }
  cursor = { x: st.x + 80, y: st.y - 30 };
  mouse.seen = false;
  won = false;
  runStart = null; runTime = 0;
}

function progressM(){
  return Math.max(0, (player.position.x - level.def.start.x) / S);
}

/* ---------- rendering ---------- */
const rockFill  = { 0:"#3a3550", 1:"#46405e", 2:"#403a58", 3:"#5c4632", 4:"#46405e", 5:"#2e2a42" };
const rockTop   = { 0:"#7c8f5a", 1:"#8aa065", 2:"#8aa065", 3:"#5c4632", 4:"#c9a856", 5:"#2e2a42" };

function rgb(c){ return `rgb(${c[0]|0},${c[1]|0},${c[2]|0})`; }
function lerpColor(a, b, t){ return [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t]; }

function draw(){
  const def = level.def;
  const LAVA_Y = def.lavaY;

  // sky: darkens near ground, warms toward the summit
  const h01 = clamp01(progressM() / ((def.finishX - def.start.x) / S));
  const top = lerpColor([20,16,34], [72,44,80], h01);
  const bot = lerpColor([34,26,54], [16,12,28], h01);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, rgb(top)); g.addColorStop(1, rgb(bot));
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

  // stars, parallax
  ctx.fillStyle = "rgba(240,236,220,.55)";
  for (let i = 0; i < 60; i++){
    const sx = (i * 137.51) % 2400;
    const sy = (i * 71.13) % 2400;
    const px = ((sx - cam.x * 0.15) % 2400 + 2400) % 2400 / 2400 * W;
    const py = ((sy - cam.y * 0.15) % 2400 + 2400) % 2400 / 2400 * H;
    ctx.fillRect(px, py, 2, 2);
  }

  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.scale(ZOOM, ZOOM);
  ctx.translate(-cam.x, -cam.y);

  const t = performance.now();

  // ---- lava: glowing river far below ----
  const glow = ctx.createLinearGradient(0, LAVA_Y - 170, 0, LAVA_Y);
  glow.addColorStop(0, "rgba(255,110,40,0)");
  glow.addColorStop(1, "rgba(255,110,40,.30)");
  ctx.fillStyle = glow;
  ctx.fillRect(-300, LAVA_Y - 170, 6600, 170);
  const lg = ctx.createLinearGradient(0, LAVA_Y, 0, LAVA_Y + 620);
  lg.addColorStop(0, "#ff9440");
  lg.addColorStop(0.25, "#e5551e");
  lg.addColorStop(1, "#5a0e06");
  ctx.fillStyle = lg;
  ctx.beginPath();
  ctx.moveTo(-300, LAVA_Y + 640);
  ctx.lineTo(-300, LAVA_Y);
  for (let x = -300; x <= 6300; x += 60){
    ctx.lineTo(x, LAVA_Y + Math.sin(x * 0.011 + t * 0.0011) * 6
                         + Math.sin(x * 0.031 - t * 0.0007) * 3);
  }
  ctx.lineTo(6300, LAVA_Y + 640);
  ctx.closePath(); ctx.fill();
  // rising embers
  for (let i = 0; i < 34; i++){
    const ex = (i * 547.3) % 6200;
    const cyc = 2600 + (i % 5) * 700;
    const p = ((t * (0.05 + (i % 7) * 0.012) + i * 913) % cyc) / cyc;
    const ey = LAVA_Y + 6 - p * 300;
    const wob = Math.sin(t * 0.002 + i) * 14 * p;
    ctx.fillStyle = `rgba(255,${150 - p * 90 | 0},60,${(1 - p) * 0.75})`;
    ctx.beginPath(); ctx.arc(ex + wob, ey, 2.4 - p, 0, Math.PI * 2); ctx.fill();
  }

  // ---- heightfield surface: one smooth filled shape + grass top ----
  if (level.hillPath){
    const pts = level.hillPath;
    const baseY = def.killY + 300;
    ctx.fillStyle = rockFill[0];
    ctx.beginPath();
    ctx.moveTo(pts[0].x, baseY);
    for (const p of pts) ctx.lineTo(p.x, p.y);
    ctx.lineTo(pts[pts.length - 1].x, baseY);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = rockTop[0]; ctx.lineWidth = 9; ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y + 4);
    for (const p of pts) ctx.lineTo(p.x, p.y + 4);
    ctx.stroke();
  }

  // ---- blocky terrain ----
  for (const b of level.blocks){
    const x = b.position.x - b.w / 2, y = b.position.y - b.h / 2;
    ctx.fillStyle = rockFill[b.kind];
    ctx.fillRect(x, y, b.w, b.h);
    if (b.kind !== 5){
      ctx.fillStyle = rockTop[b.kind];
      ctx.fillRect(x, y, b.w, Math.min(9, b.h));
    }
  }

  // ---- rocks (physical: drawn from their body vertices) ----
  for (const r of level.rocks){
    const vs = r.vertices;
    ctx.fillStyle = "#544e70";
    ctx.beginPath();
    ctx.moveTo(vs[0].x, vs[0].y);
    for (let j = 1; j < vs.length; j++) ctx.lineTo(vs[j].x, vs[j].y);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = "rgba(232,228,216,.16)"; ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(vs[0].x, vs[0].y);
    ctx.lineTo(vs[1].x, vs[1].y);
    ctx.lineTo(vs[2].x, vs[2].y);
    ctx.stroke();
  }

  // ---- crates (physical: pushable) ----
  for (const c of level.crates){
    const s2 = c.cw / 2;
    ctx.save();
    ctx.translate(c.position.x, c.position.y);
    ctx.rotate(c.angle);
    ctx.fillStyle = "#8a6a44";
    ctx.fillRect(-s2, -s2, c.cw, c.cw);
    ctx.strokeStyle = "#5e4630"; ctx.lineWidth = 4;
    ctx.strokeRect(-s2 + 2, -s2 + 2, c.cw - 4, c.cw - 4);
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(-s2 + 4, -s2 + 4); ctx.lineTo(s2 - 4, s2 - 4);
    ctx.moveTo(s2 - 4, -s2 + 4); ctx.lineTo(-s2 + 4, s2 - 4);
    ctx.stroke();
    ctx.fillStyle = "rgba(232,228,216,.08)";
    ctx.fillRect(-s2, -s2, c.cw, 6);
    ctx.restore();
  }

  // ---- plants (decorative) ----
  const decor = level.decor || [];
  for (let i = 0; i < decor.length; i++){
    const [dx, dy, type] = decor[i];
    const sway = Math.sin(t * 0.0012 + dx * 0.05) * 4;
    const hgt = 20 + (i * 11) % 14;
    ctx.strokeStyle = type === 2 ? "#5d7a8c" : "#6d8a55";
    ctx.lineWidth = 2.2; ctx.lineCap = "round";
    for (let s = -1; s <= 1; s++){
      ctx.beginPath();
      ctx.moveTo(dx + s * 4, dy);
      ctx.quadraticCurveTo(dx + s * 6 + sway * 0.5, dy - hgt * 0.6,
                           dx + s * 8 + sway, dy - hgt * (0.8 + Math.abs(s) * 0.15));
      ctx.stroke();
    }
    if (type === 2){
      const pulse = 0.55 + Math.sin(t * 0.003 + dx) * 0.25;
      const bx = dx + 8 + sway, by = dy - hgt * 0.95;
      const rg = ctx.createRadialGradient(bx, by, 0, bx, by, 12);
      rg.addColorStop(0, `rgba(140,230,255,${pulse})`);
      rg.addColorStop(1, "rgba(140,230,255,0)");
      ctx.fillStyle = rg;
      ctx.beginPath(); ctx.arc(bx, by, 12, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#cdeffb";
      ctx.beginPath(); ctx.arc(bx, by, 3, 0, Math.PI * 2); ctx.fill();
    }
  }

  // summit flag
  const summit = level.summit;
  const fx = summit.position.x, fy = summit.position.y - summit.h / 2;
  ctx.strokeStyle = "#d8d4c4"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(fx, fy - 70); ctx.stroke();
  ctx.fillStyle = "#f2a441";
  ctx.beginPath(); ctx.moveTo(fx, fy - 70); ctx.lineTo(fx + 34, fy - 60); ctx.lineTo(fx, fy - 50);
  ctx.closePath(); ctx.fill();

  // pole + hammer head
  const pp = player.position, hp = hammer.position;
  ctx.strokeStyle = "#8a6a44"; ctx.lineWidth = 6; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(pp.x, pp.y); ctx.lineTo(hp.x, hp.y); ctx.stroke();
  const ang = Math.atan2(hp.y - pp.y, hp.x - pp.x);
  ctx.save();
  ctx.translate(hp.x, hp.y); ctx.rotate(ang);
  ctx.fillStyle = "#c8cad4";
  ctx.fillRect(-9, -14, 20, 28);
  ctx.fillStyle = "#9a9cae"; ctx.fillRect(7, -14, 4, 28);
  ctx.restore();

  // the robot in the pot
  ctx.save();
  ctx.translate(pp.x, pp.y); ctx.rotate(player.angle);
  // pot
  ctx.fillStyle = "#5a5a68";
  ctx.beginPath(); ctx.arc(0, 4, 22, 0, Math.PI); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#6c6c7c"; ctx.fillRect(-24, 0, 48, 7);
  // robot head
  ctx.fillStyle = "#c87f3a";
  ctx.fillRect(-13, -22, 26, 24);
  ctx.fillStyle = "#1a1626";
  ctx.fillRect(-9, -15, 7, 7); ctx.fillRect(3, -15, 7, 7);
  ctx.fillStyle = "#f2e9c8";
  ctx.fillRect(-7.5, -13.5, 4, 4); ctx.fillRect(4.5, -13.5, 4, 4);
  // antenna
  ctx.strokeStyle = "#c87f3a"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, -22); ctx.lineTo(0, -30); ctx.stroke();
  ctx.fillStyle = "#f2a441";
  ctx.beginPath(); ctx.arc(0, -32, 3, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // reach ring
  ctx.strokeStyle = "rgba(232,228,216,.08)"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(pp.x, pp.y, TUNE.reach, 0, Math.PI * 2); ctx.stroke();

  // true pointer (unclamped): follows the mouse across the whole screen so
  // you never lose track of it beyond the reach ring. When it's outside the
  // ring, a dashed line ties it back to the clamped hammer aim.
  if (mouse.seen){
    const beyond = Math.hypot(mouse.x - pp.x, mouse.y - pp.y) > TUNE.reach + 2;
    if (beyond){
      ctx.strokeStyle = "rgba(242,164,65,.28)"; ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 6]);
      ctx.beginPath(); ctx.moveTo(cursor.x, cursor.y); ctx.lineTo(mouse.x, mouse.y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(242,164,65,.55)"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 6, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(mouse.x - 10, mouse.y); ctx.lineTo(mouse.x + 10, mouse.y);
      ctx.moveTo(mouse.x, mouse.y - 10); ctx.lineTo(mouse.x, mouse.y + 10);
      ctx.stroke();
    }
  }

  // clamped hammer aim: solid cross that rides the reach ring
  ctx.strokeStyle = "rgba(242,164,65,.85)"; ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cursor.x - 7, cursor.y); ctx.lineTo(cursor.x + 7, cursor.y);
  ctx.moveTo(cursor.x, cursor.y - 7); ctx.lineTo(cursor.x, cursor.y + 7);
  ctx.stroke();

  ctx.restore();
}

/* ---------- main loop: fixed-step physics, rAF render ---------- */
let acc = 0, last = performance.now();
const STEP = 1000 / 60;

function tick(steps){
  // some embedded contexts start at 0×0 and never fire a resize event
  if (canvas.width !== window.innerWidth * devicePixelRatio ||
      canvas.height !== window.innerHeight * devicePixelRatio) resize();
  for (let i = 0; i < steps; i++){
    if (playing && level){
      hammerMotor();
      selfRight();
      Engine.update(engine, STEP);
    }
  }

  if (level){
    // camera follows, biased upward
    cam.x += (player.position.x + 70 - cam.x) * TUNE.camLerp;
    cam.y += (player.position.y - 120 - cam.y) * TUNE.camLerp;

    if (playing && runStart !== null && !won){
      runTime = (performance.now() - runStart) / 1000;
    }

    // win check: standing on (or above) the flag pedestal
    const summit = level.summit;
    if (!won && playing &&
        player.position.y < summit.position.y - summit.h / 2 - 10 &&
        Math.abs(player.position.x - summit.position.x) < summit.w / 2){
      won = true;
      if (hooks.onWin) hooks.onWin(runTime);
    }

    // fell out of the world somehow
    if (player.position.y > level.def.killY) resetRun();

    draw();
  }
  if (hooks.onTick) hooks.onTick(runTime);
}

function frame(now){
  acc += Math.min(50, now - last); last = now;
  const steps = Math.floor(acc / STEP);
  acc -= steps * STEP;
  tick(steps);
  requestAnimationFrame(frame);
}

// Dev/test hook: hidden tabs suspend rAF, so let tooling drive the sim.
window.__hc = {
  step: (frames = 1) => { for (let i = 0; i < frames; i++) tick(1); },
  player, hammer,
};

/* ---------- init ---------- */
export function initGame(canvasEl){
  canvas = canvasEl;
  ctx = canvas.getContext("2d");
  window.addEventListener("resize", resize); resize();

  window.addEventListener("mousemove", e => pointerMove(e.clientX, e.clientY));
  window.addEventListener("touchmove", e => {
    const t = e.touches[0]; if (!t) return;
    pointerMove(t.clientX, t.clientY);
    e.preventDefault();
  }, { passive: false });
  window.addEventListener("touchstart", e => {
    const t = e.touches[0]; if (!t) return;
    const p = pointerToWorld(t.clientX, t.clientY);
    mouse.x = p.x; mouse.y = p.y; mouse.seen = true;
  }, { passive: true });

  requestAnimationFrame(frame);
}
