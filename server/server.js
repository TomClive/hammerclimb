// Hammerclimb leaderboard API — zero-dependency Node HTTP server.
// Persists to a JSON file; sits behind nginx at /api/.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 3018;
const DATA_DIR = process.env.HAMMERCLIMB_DATA || '/var/lib/hammerclimb';
const DATA_FILE = path.join(DATA_DIR, 'scores.json');

const LEVELS = new Set(['scrapheap', 'hills']);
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
    'Access-Control-Allow-Headers': 'Content-Type',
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

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    return res.end();
  }

  if (req.method === 'GET' && url.pathname === '/api/scores') {
    const level = url.searchParams.get('level') || 'scrapheap';
    if (!LEVELS.has(level)) return json(res, 400, { error: 'bad level' });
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
      if (!LEVELS.has(level)) return json(res, 400, { error: 'bad level' });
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

  json(res, 404, { error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`hammerclimb api on ${PORT}, ${scores.length} scores loaded`);
});
