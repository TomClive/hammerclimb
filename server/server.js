// Hammerclimb leaderboard + level-store API — zero-dependency Node HTTP server.
// Persists to JSON files; sits behind nginx at /api/.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = 3018;
const DATA_DIR = process.env.HAMMERCLIMB_DATA || '/var/lib/hammerclimb';
const DATA_FILE = path.join(DATA_DIR, 'scores.json');
const LEVELS_FILE = path.join(DATA_DIR, 'levels.json');

// Secret for the level designer's save endpoint. Unset -> editing disabled.
const EDIT_KEY = process.env.HAMMERCLIMB_EDIT_KEY || '';

const BUILTIN_LEVELS = new Set(['scrapheap', 'hills']);
const MAX_SCORES = 50000; // hard cap on stored rows
const NAME_RE = /^[\p{L}\p{N} _.\-]{1,20}$/u;
const MIN_TIME_MS = 15_000;        // nobody legitimately finishes in under 15s
const MAX_TIME_MS = 2 * 3600_000;  // ...or takes more than two hours

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
let scores = loadJson(DATA_FILE, []);
let customLevels = loadJson(LEVELS_FILE, null); // null => game uses built-in defaults

// A level id is valid for the leaderboard if it's built in or exists in the
// custom set the designer has saved.
function levelExists(id) {
  if (BUILTIN_LEVELS.has(id)) return true;
  return Array.isArray(customLevels) && customLevels.some((l) => l.id === id);
}

/* ---------- edit-key auth ---------- */
// null => editing disabled (no key configured); true/false => match result.
function keyOk(provided) {
  if (!EDIT_KEY) return null;
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(EDIT_KEY);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const authAttempts = new Map();
function authThrottled(ip) {
  const now = Date.now();
  const recent = (authAttempts.get(ip) || []).filter((t) => now - t < 3600_000);
  if (recent.length >= 30) return true; // 30 auth attempts/hour/IP
  recent.push(now);
  authAttempts.set(ip, recent);
  if (authAttempts.size > 5000) authAttempts.clear();
  return false;
}

const saveQueue = new Set();
function persist(file, getData) {
  if (saveQueue.has(file)) return;
  saveQueue.add(file);
  setTimeout(() => {
    saveQueue.delete(file);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(getData()));
    fs.renameSync(tmp, file);
  }, 250);
}
const save = () => persist(DATA_FILE, () => scores);
const saveLevels = () => persist(LEVELS_FILE, () => customLevels);

// Naive per-IP rate limit: 12 submissions per hour.
const submissions = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const recent = (submissions.get(ip) || []).filter((t) => now - t < 3600_000);
  if (recent.length >= 12) return true;
  recent.push(now);
  submissions.set(ip, recent);
  if (submissions.size > 5000) submissions.clear(); // crude memory guard
  return false;
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function json(res, code, body) {
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-Edit-Key',
  });
  res.end(JSON.stringify(body));
}

// Lower time wins; ties broken by who set it first.
function pool(level) {
  return scores
    .filter((s) => s.level === level)
    .sort((a, b) => a.timeMs - b.timeMs || a.ts - b.ts);
}

// Each name appears once, with its best time.
function dedupeBest(sortedPool) {
  const seen = new Set();
  const out = [];
  for (const s of sortedPool) {
    if (seen.has(s.name)) continue;
    seen.add(s.name);
    out.push(s);
  }
  return out;
}

function readBody(req, res, maxLen, cb) {
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > maxLen) req.destroy();
  });
  req.on('end', () => {
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return json(res, 400, { error: 'bad json' });
    }
    cb(parsed);
  });
}

/* ---------- level validation ----------
   Rebuilds each level from only known fields, coercing/clamping numbers, so a
   malformed or hostile payload can never be persisted. Returns a clean array
   or throws with a message. Levels are one of two shapes: blocky (`terrain`
   rectangles) or heightfield (`anchors` curve). */
const isNum = (v) => Number.isFinite(+v);
const inRange = (v, lo, hi) => isNum(v) && +v >= lo && +v <= hi;
const X = [-4000, 20000], Y = [-4000, 8000]; // generous world bounds

function reqArr(v, max, name) {
  if (!Array.isArray(v)) throw new Error(`${name} must be an array`);
  if (v.length > max) throw new Error(`${name} too long (max ${max})`);
  return v;
}
function pt(v, name) {
  if (!inRange(v?.x, X[0], X[1]) || !inRange(v?.y, Y[0], Y[1]))
    throw new Error(`${name} out of range`);
  return { x: +v.x, y: +v.y };
}

function sanitizeLevel(lv, i) {
  const where = `level ${i}`;
  if (!lv || typeof lv !== 'object') throw new Error(`${where} not an object`);
  const id = String(lv.id ?? '');
  if (!/^[a-z0-9-]{1,24}$/.test(id)) throw new Error(`${where}: bad id "${id}"`);
  const name = String(lv.name ?? '').slice(0, 40).trim();
  if (!name) throw new Error(`${where}: name required`);
  const blurb = String(lv.blurb ?? '').slice(0, 400);
  const out = {
    id, name, blurb,
    start: pt(lv.start, `${where}.start`),
    finishX: inRange(lv.finishX, X[0], X[1]) ? +lv.finishX : (() => { throw new Error(`${where}: bad finishX`); })(),
    lavaY: inRange(lv.lavaY, Y[0], Y[1]) ? +lv.lavaY : (() => { throw new Error(`${where}: bad lavaY`); })(),
    killY: inRange(lv.killY, Y[0], Y[1]) ? +lv.killY : (() => { throw new Error(`${where}: bad killY`); })(),
  };

  const kinds = new Set([0, 1, 2, 3, 4, 5]);
  const decor = (arr) => reqArr(arr, 160, `${where}.decor`).map((d) => {
    if (!inRange(d?.[0], X[0], X[1])) throw new Error(`${where}: bad decor x`);
    const type = d[2] === 2 ? 2 : 1;
    return d.length >= 3 && isNum(d[1]) ? [+d[0], +d[1], type] : [+d[0], type];
  });

  if (Array.isArray(lv.terrain)) {
    // blocky level
    out.terrain = reqArr(lv.terrain, 120, `${where}.terrain`).map((t) => {
      if (!inRange(t?.[0], X[0], X[1]) || !inRange(t?.[1], Y[0], Y[1]))
        throw new Error(`${where}: bad terrain pos`);
      if (!inRange(t?.[2], 1, 12000) || !inRange(t?.[3], 1, 12000))
        throw new Error(`${where}: bad terrain size`);
      const kind = kinds.has(+t[4]) ? +t[4] : 0;
      return [+t[0], +t[1], +t[2], +t[3], kind];
    });
    out.rocks = reqArr(lv.rocks ?? [], 120, `${where}.rocks`).map((r) => {
      if (!inRange(r?.[0], X[0], X[1]) || !inRange(r?.[1], Y[0], Y[1]))
        throw new Error(`${where}: bad rock pos`);
      return [+r[0], +r[1], inRange(r[2], 4, 90) ? +r[2] : 16, inRange(r[3], 3, 12) ? +r[3] : 6];
    });
    out.crates = reqArr(lv.crates ?? [], 60, `${where}.crates`).map((c) => {
      if (!inRange(c?.[0], X[0], X[1]) || !inRange(c?.[1], Y[0], Y[1]))
        throw new Error(`${where}: bad crate pos`);
      return [+c[0], +c[1], inRange(c[2], 10, 220) ? +c[2] : 50];
    });
    out.decor = decor(lv.decor ?? []);
  } else if (Array.isArray(lv.anchors)) {
    // heightfield level
    const anchors = reqArr(lv.anchors, 160, `${where}.anchors`);
    if (anchors.length < 2) throw new Error(`${where}: need >=2 anchors`);
    out.anchors = anchors.map((a) => {
      if (!inRange(a?.[0], X[0], X[1]) || !inRange(a?.[1], Y[0], Y[1]))
        throw new Error(`${where}: bad anchor`);
      return [+a[0], +a[1]];
    });
    const f = lv.finish || {};
    if (!inRange(f.x, X[0], X[1]) || !inRange(f.w, 20, 3000) || !inRange(f.h, 5, 3000))
      throw new Error(`${where}: bad finish`);
    out.finish = { x: +f.x, w: +f.w, h: +f.h };
    out.walls = reqArr(lv.walls ?? [], 12, `${where}.walls`).map((w) => {
      if (!inRange(w?.[0], X[0], X[1]) || !inRange(w?.[1], 1, 4000) || !inRange(w?.[2], 1, 8000))
        throw new Error(`${where}: bad wall`);
      return [+w[0], +w[1], +w[2]];
    });
    out.rocksX = reqArr(lv.rocksX ?? [], 200, `${where}.rocksX`).map((r) => {
      if (!inRange(r?.[0], X[0], X[1])) throw new Error(`${where}: bad rockX`);
      return [+r[0], inRange(r[1], 4, 90) ? +r[1] : 16, inRange(r[2], 3, 12) ? +r[2] : 6];
    });
    out.cratesX = reqArr(lv.cratesX ?? [], 60, `${where}.cratesX`).map((c) => {
      if (!inRange(c?.[0], X[0], X[1])) throw new Error(`${where}: bad crateX`);
      return [+c[0], inRange(c[1], 10, 220) ? +c[1] : 50];
    });
    out.decorX = reqArr(lv.decorX ?? [], 160, `${where}.decorX`).map((d) => {
      if (!inRange(d?.[0], X[0], X[1])) throw new Error(`${where}: bad decorX`);
      return [+d[0], d[1] === 2 ? 2 : 1];
    });
  } else {
    throw new Error(`${where}: needs terrain or anchors`);
  }
  return out;
}

function validateLevels(data) {
  const list = Array.isArray(data) ? data : data?.levels;
  if (!Array.isArray(list)) throw new Error('expected a levels array');
  if (list.length < 1 || list.length > 24) throw new Error('need 1–24 levels');
  const seen = new Set();
  const clean = list.map((lv, i) => {
    const c = sanitizeLevel(lv, i);
    if (seen.has(c.id)) throw new Error(`duplicate level id "${c.id}"`);
    seen.add(c.id);
    return c;
  });
  return clean;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-Edit-Key',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    return res.end();
  }

  if (req.method === 'GET' && url.pathname === '/api/scores') {
    const level = url.searchParams.get('level') || 'scrapheap';
    if (!levelExists(level)) return json(res, 400, { error: 'bad level' });
    const limit = Math.min(50, Math.max(1, +url.searchParams.get('limit') || 10));
    const best = dedupeBest(pool(level));
    return json(res, 200, {
      total: best.length,
      scores: best.slice(0, limit).map(({ name, timeMs, date }) => ({ name, timeMs, date })),
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/stats') {
    const byLevel = {};
    for (const s of scores) byLevel[s.level] = (byLevel[s.level] || 0) + 1;
    return json(res, 200, { totalSubmissions: scores.length, byLevel });
  }

  if (req.method === 'POST' && url.pathname === '/api/scores') {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 2000) req.destroy();
    });
    req.on('end', () => {
      if (rateLimited(ip)) return json(res, 429, { error: 'slow down' });
      let p;
      try {
        p = JSON.parse(body);
      } catch {
        return json(res, 400, { error: 'bad json' });
      }
      const name = String(p.name ?? '').trim();
      const level = String(p.level ?? '');
      const timeMs = Math.round(+p.timeMs);
      if (!NAME_RE.test(name)) return json(res, 400, { error: 'bad name' });
      if (!levelExists(level)) return json(res, 400, { error: 'bad level' });
      if (!Number.isFinite(timeMs) || timeMs < MIN_TIME_MS || timeMs > MAX_TIME_MS) {
        return json(res, 400, { error: 'bad time' });
      }

      scores.push({ name, level, timeMs, date: todayKey(), ts: Date.now() });
      if (scores.length > MAX_SCORES) {
        scores.sort((a, b) => a.timeMs - b.timeMs);
        scores.length = MAX_SCORES;
      }
      save();
      const best = dedupeBest(pool(level));
      const rank = best.filter((s) => s.timeMs < timeMs).length + 1;
      return json(res, 200, { rank, total: best.length });
    });
    return;
  }

  // ── levels: public read ─────────────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/levels') {
    return json(res, 200, { levels: customLevels, editing: !!EDIT_KEY });
  }

  // ── levels: verify the edit key (unlocks the designer UI) ────────
  if (req.method === 'POST' && url.pathname === '/api/levels/verify') {
    if (authThrottled(ip)) return json(res, 429, { error: 'slow down' });
    const ok = keyOk(req.headers['x-edit-key']);
    if (ok === null) return json(res, 503, { error: 'editing disabled' });
    return json(res, ok ? 200 : 401, ok ? { ok: true } : { error: 'bad key' });
  }

  // ── levels: save (key-gated) ─────────────────────────────────────
  if (req.method === 'POST' && url.pathname === '/api/levels') {
    if (authThrottled(ip)) return json(res, 429, { error: 'slow down' });
    const ok = keyOk(req.headers['x-edit-key']);
    if (ok === null) return json(res, 503, { error: 'editing disabled' });
    if (!ok) return json(res, 401, { error: 'bad key' });
    return readBody(req, res, 262144, (p) => {
      let clean;
      try {
        clean = validateLevels(p);
      } catch (e) {
        return json(res, 400, { error: String(e.message || e) });
      }
      customLevels = clean;
      saveLevels();
      return json(res, 200, { ok: true, count: clean.length });
    });
  }

  json(res, 404, { error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  const lv = Array.isArray(customLevels) ? `${customLevels.length} custom levels` : 'built-in levels';
  console.log(
    `hammerclimb api on ${PORT}, ${scores.length} scores, ${lv}, ` +
    `editing ${EDIT_KEY ? 'ENABLED' : 'disabled (no HAMMERCLIMB_EDIT_KEY)'}`
  );
});
