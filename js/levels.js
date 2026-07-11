// Level definitions + world builder.
// Two terrain styles:
//   - blocky rects: [cx, cy, w, h, kind]  kind: 0 ground, 2 block, 4 finish, 5 wall
//   - heightfield: Catmull-Rom curve through anchor points, built as a strip of
//     rotated static rectangles (physics) + one smooth filled path (rendering)

const { Bodies, Body } = Matter;

export const LEVELS = [
  {
    id: "scrapheap",
    name: "THE SCRAPHEAP",
    blurb: "A little robot in a cooking pot. A sledgehammer. A long road to the right with some things in the way. Stairs first. Small boxes next. Bigger ones after.",
    start: { x: 400, y: 1976 },
    finishX: 5500,
    lavaY: 2140,
    killY: 2400,
    // terrain: [cx, cy, w, h, kind]
    // Left-to-right course. Every obstacle is isolated on flat ground with
    // 350px+ of clear run-up either side, so there's always room to swing.
    terrain: [
      [ 750, 2045, 1560,  90, 0],   // lower ground, top 2000
      // --- staircase (risers 55px, treads 160px deep) ---
      [1580, 1972, 160,  55, 2],    // top 1945
      [1740, 1945, 160, 110, 2],    // top 1890
      [1900, 1917, 160, 165, 2],    // top 1835
      [2060, 1890, 160, 220, 2],    // top 1780
      // --- upper plateau ---
      [4170, 1890, 4060, 220, 0],   // top 1780, x 2140 -> 6200
      // --- small obstacles ---
      [2600, 1745,  90,  70, 2],    // top 1710  (hop:  70)
      [3050, 1735, 110,  90, 2],    // top 1690  (hop:  90)
      [3500, 1730, 160, 100, 2],    // top 1680  (hop: 100)
      // --- bigger obstacles ---
      [4000, 1715, 150, 130, 2],    // top 1650  (hook the lip: 130)
      [4450, 1725, 260, 110, 2],    // two-tier: lower, top 1670
      [4480, 1615, 140, 110, 2],    //           upper, top 1560
      // --- finish ---
      [5500, 1760, 300,  40, 4],    // flag pedestal, top 1740
      // --- bounds ---
      [ -20, 1500,  60, 1400, 5],   // left wall
      [5920, 1400,  60, 1600, 5],   // right wall
    ],
    // [x, surfaceTopY, type]  type: 1 plant, 2 glowplant
    decor: [
      [ 560, 2000, 1], [ 720, 2000, 2], [1290, 2000, 1],
      [1600, 1945, 1],
      [2420, 1780, 1], [2790, 1780, 2],
      [3320, 1780, 1], [3540, 1680, 1],
      [3760, 1780, 1], [4210, 1780, 2],
      [4700, 1780, 1], [5140, 1780, 1],
      [5330, 1780, 2], [5660, 1780, 1],
    ],
    // rocks: static anchors — reliable grip. [x, surfaceTopY, circumradius, sides]
    rocks: [
      [ 250, 2000, 16, 6],
      [1010, 2000, 20, 5],
      [2260, 1780, 15, 7],
      [3240, 1780, 22, 6],
      [3860, 1780, 14, 5],
      [4360, 1780, 18, 6],
      [4890, 1780, 24, 7],
    ],
    // crates: dynamic — push them where you need a step. [x, surfaceTopY, size]
    crates: [
      [ 850, 2000, 56],
      [4120, 1780, 56],
      [4560, 1780, 44],
    ],
  },

  {
    id: "hills",
    name: "ROLLING HILLS",
    blurb: "Past the scrapheap the ground turns green and stops being flat. Long rolling slopes, a deep valley over the lava, and one last hillside that does not want you on it.",
    start: { x: 300, y: 1976 },
    finishX: 5450,
    lavaY: 2210,
    killY: 2450,
    // heightfield anchors: [x, surfaceY] — smoothed with Catmull-Rom
    anchors: [
      [-100, 2000], [ 300, 2000], [ 650, 2000],   // flat start
      [1000, 1930], [1250, 1975],                 // warm-up bump
      [1650, 1800], [1900, 1815],                 // first real hill + crest
      [2250, 2050], [2450, 2065],                 // the valley, low over the lava
      [2620, 1990], [2800, 1915],                 // two shelves stair-stepping out of the valley
      [3000, 1845], [3200, 1855],                 // second-hill crest (eased), then
      [3400, 1930],                               // descend
      [3650, 1830], [3900, 1945], [4150, 1790],   // rolling doubles
      [4450, 1660], [4750, 1545],                 // the wall
      [5050, 1520], [5600, 1515], [5900, 1515],   // summit plateau
    ],
    finish: { x: 5450, w: 300, h: 40 },           // pedestal placed on the surface
    walls: [ [-40, 60, 1400], [5860, 60, 1600] ], // [cx, w, h] kind-5 bounds
    // resolved against the surface at build time
    decorX: [
      [ 480, 1], [ 800, 2], [1180, 1], [1420, 1], [1560, 1], [1740, 2],
      [1980, 2], [2350, 1], [2620, 1], [2820, 2], [3050, 2], [3520, 1],
      [3820, 1], [3960, 1], [4080, 2], [4380, 1], [4520, 1], [4700, 2],
      [4900, 1], [5250, 2], [5650, 1],
    ],
    // rocks are the real handholds — plants are just scenery. Dense on the
    // steep valley climb-out and the final wall so there's always a hold.
    rocksX: [
      [ 560, 18, 6],   // flat start — practice grip
      [1400, 16, 6],   // early on the first climb
      [1520, 20, 5],   // on the first climb
      [1720, 15, 5],   // near the first crest
      [2180, 16, 7],   // into the valley
      [2450, 18, 6],   // base of the second-hill climb
      [2535, 15, 5],   // ladder hold
      [2620, 22, 6],   // shelf 1 — handhold
      [2710, 15, 5],   // ladder hold
      [2800, 22, 6],   // shelf 2 — handhold
      [2890, 15, 5],   // ladder hold
      [2980, 16, 5],   // at the crest
      [3720, 15, 5],   // over the rolling doubles
      [3920, 16, 6],   //   "
      [4080, 14, 5],   //   "
      [4300, 20, 6],   // foot of the wall
      [4470, 17, 6],   // low on the wall
      [4620, 24, 7],   // mid-wall anchor — the crux hold
      [4720, 16, 6],   // high on the wall, before the plateau
    ],
    cratesX: [
      [ 900, 56],
      [3250, 48],      // between hills
      [4230, 56],      // shove to the wall's base
    ],
  },
];

/* ---------- heightfield helpers ---------- */

// Catmull-Rom through anchors, sampled roughly every `step` px of x.
export function sampleHeightfield(anchors, step = 45){
  const pts = [];
  for (let i = 0; i < anchors.length - 1; i++){
    const p0 = anchors[Math.max(0, i - 1)], p1 = anchors[i],
          p2 = anchors[i + 1], p3 = anchors[Math.min(anchors.length - 1, i + 2)];
    const span = p2[0] - p1[0];
    const n = Math.max(1, Math.round(span / step));
    for (let j = 0; j < n; j++){
      const t = j / n, t2 = t * t, t3 = t2 * t;
      const y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t +
        (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
        (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      pts.push({ x: p1[0] + span * t, y });
    }
  }
  const last = anchors[anchors.length - 1];
  pts.push({ x: last[0], y: last[1] });
  return pts;
}

export function surfaceYAt(pts, x){
  if (x <= pts[0].x) return pts[0].y;
  for (let i = 1; i < pts.length; i++){
    if (pts[i].x >= x){
      const a = pts[i - 1], b = pts[i];
      const t = (x - a.x) / (b.x - a.x || 1e-6);
      return a.y + (b.y - a.y) * t;
    }
  }
  return pts[pts.length - 1].y;
}

// Physics strip: one rotated static rectangle per sample segment, top edge on
// the curve, slightly overlapped so there are no seams.
function hillStrip(pts){
  const TH = 70;
  const bodies = [];
  for (let i = 0; i < pts.length - 1; i++){
    const a = pts[i], b = pts[i + 1];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const len = Math.hypot(b.x - a.x, b.y - a.y) + 8;
    const nx = -Math.sin(ang), ny = Math.cos(ang);   // down-perpendicular
    const body = Bodies.rectangle(
      (a.x + b.x) / 2 + nx * TH / 2, (a.y + b.y) / 2 + ny * TH / 2, len, TH,
      { isStatic: true, friction: 1, frictionStatic: 1.4, restitution: 0, label: "terrain" }
    );
    Body.rotate(body, ang);
    body.kind = -1;   // physics only — rendered as one smooth path instead
    bodies.push(body);
  }
  return bodies;
}

/* ---------- world builder ---------- */

function rect([x, y, w, h, kind]){
  const b = Bodies.rectangle(x, y, w, h, {
    isStatic: true, friction: 1, frictionStatic: 1.4, restitution: 0, label: "terrain"
  });
  b.kind = kind; b.w = w; b.h = h;
  return b;
}

function makeRock([x, sy, r, n], i){
  const b = Bodies.polygon(x, sy - r + 4, n, r, {
    isStatic: true, friction: 1, frictionStatic: 1.6, restitution: 0, label: "rock"
  });
  Body.rotate(b, (i * 0.9) % Math.PI);
  return b;
}

function makeCrate([x, sy, sz]){
  const b = Bodies.rectangle(x, sy - sz / 2 - 1, sz, sz, {
    density: 0.0015, friction: 0.9, frictionStatic: 1.2, restitution: 0,
    frictionAir: 0.01, label: "crate"
  });
  b.cw = sz;
  b.homeX = b.position.x; b.homeY = b.position.y;
  return b;
}

// Returns everything game.js needs: bodies to add plus render data.
export function buildLevel(def){
  const out = {
    def,
    blocks: [],      // rect bodies drawn as rects (kind >= 0)
    hillBodies: [],  // heightfield strip (not drawn individually)
    hillPath: null,  // smooth surface points for rendering
    rocks: [],
    crates: [],
    summit: null,
  };

  if (def.terrain){
    out.blocks = def.terrain.map(rect);
    out.rocks = (def.rocks || []).map(makeRock);
    out.crates = (def.crates || []).map(makeCrate);
    out.decor = def.decor || [];
  }

  if (def.anchors){
    const pts = sampleHeightfield(def.anchors);
    out.hillPath = pts;
    out.hillBodies = hillStrip(pts);
    // finish pedestal sits on the surface
    const f = def.finish;
    const fy = surfaceYAt(pts, f.x);
    out.blocks.push(rect([f.x, fy - f.h / 2, f.w, f.h, 4]));
    for (const [cx, w, h] of def.walls || []){
      out.blocks.push(rect([cx, 1500, w, h, 5]));
    }
    out.rocks = (def.rocksX || []).map(([x, r, n], i) =>
      makeRock([x, surfaceYAt(pts, x), r, n], i));
    out.crates = (def.cratesX || []).map(([x, sz]) =>
      makeCrate([x, surfaceYAt(pts, x), sz]));
    out.decor = (def.decorX || []).map(([x, type]) => [x, surfaceYAt(pts, x), type]);
  }

  out.summit = out.blocks.find(b => b.kind === 4);
  return out;
}
