// Leaderboard API client. Fails soft: a static/local copy of the game with no
// backend just hides leaderboard features.

// Local dev copies and the GitHub Pages mirror have no /api — talk to
// production so features still work. ?api=http://127.0.0.1:3018 overrides
// for testing against a local server.
const API =
  new URLSearchParams(location.search).get("api") ??
  (location.hostname === "localhost" ||
  location.hostname === "127.0.0.1" ||
  location.hostname.endsWith("github.io")
    ? "https://hammerclimb.tomlikesrobots.com"
    : "");

export async function fetchScores(level, limit = 10) {
  const r = await fetch(`${API}/api/scores?level=${encodeURIComponent(level)}&limit=${limit}`);
  if (!r.ok) throw new Error("api unavailable");
  return r.json(); // { total, scores: [{name, timeMs, date}] }
}

export async function submitScore({ name, level, timeMs }) {
  const r = await fetch(`${API}/api/scores`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, level, timeMs }),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "submit failed");
  return r.json(); // { rank, total }
}

export function getPlayerName() {
  return localStorage.getItem("hammerclimb.playerName") || "";
}

export function setPlayerName(name) {
  localStorage.setItem("hammerclimb.playerName", name);
}

export function getBest(level) {
  const v = parseFloat(localStorage.getItem(`hammerclimb.best.${level}`));
  return Number.isFinite(v) ? v : null;
}

export function setBest(level, seconds) {
  localStorage.setItem(`hammerclimb.best.${level}`, String(seconds));
}
