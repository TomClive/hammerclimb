// Screen flow, HUD, and leaderboard UI. The game itself lives in game.js.
import { LEVELS as DEFAULT_LEVELS } from "./levels.js";
import {
  initGame, loadLevel, resetRun, setPlaying, fmtTime, currentLevel, setHooks,
} from "./game.js";
import {
  fetchScores, submitScore, getPlayerName, setPlayerName, getBest, setBest, fetchLevels,
} from "./api.js";

const $ = (id) => document.getElementById(id);

// Active level set — resolved at boot: designer preview > server > built-in.
let LEVELS = DEFAULT_LEVELS;

async function resolveLevels(){
  // Designer "play test" opens the game with ?preview=1 and stashes the set
  // in localStorage (shared across tabs). Only honoured with the flag, so
  // normal play never picks it up.
  try {
    if (new URLSearchParams(location.search).get("preview")){
      const parsed = JSON.parse(localStorage.getItem("hammerclimb.preview"));
      if (Array.isArray(parsed) && parsed.length) return parsed;
    }
  } catch { /* ignore */ }
  // Otherwise use the server's saved levels, falling back to the built-ins.
  try {
    const { levels } = await fetchLevels();
    if (Array.isArray(levels) && levels.length) return levels;
  } catch { /* offline / no backend */ }
  return DEFAULT_LEVELS;
}

/* ---------- screens ---------- */
const SCREENS = ["menu", "board", "win"];
function show(name){
  for (const s of SCREENS) $(s).classList.toggle("hidden", s !== name);
  const inRun = name === null;
  $("hud").classList.toggle("hidden", !inRun && name !== "win");
  $("runBtns").classList.toggle("hidden", !inRun);
}
function showNone(){ show(null); }

/* ---------- menu ---------- */
let hintShown = false;

function renderMenu(){
  const list = $("level-list");
  list.innerHTML = "";
  for (const def of LEVELS){
    const best = getBest(def.id);
    const card = document.createElement("button");
    card.className = "level-card";
    card.innerHTML = `
      <div class="lv-name">${def.name}</div>
      <div class="lv-blurb">${def.blurb}</div>
      <div class="lv-best">${best === null ? "not yet climbed" : "best " + fmtTime(best)}</div>`;
    card.addEventListener("click", () => startLevel(def));
    list.appendChild(card);
  }
  $("btn-continue").classList.toggle("hidden", !pausedRun);
}

let pausedRun = false;

function startLevel(def){
  loadLevel(def);
  pausedRun = false;
  showNone();
  setPlaying(true);
  updateBestHud();
  if (!hintShown){
    hintShown = true;
    const hint = $("hint");
    hint.classList.remove("hidden");
    hint.style.opacity = 1;
    setTimeout(() => hint.style.opacity = 0, 9000);
  }
}

function toMenu(){
  setPlaying(false);
  pausedRun = currentLevel() !== null;
  renderMenu();
  show("menu");
}

$("btn-continue").addEventListener("click", () => {
  showNone();
  setPlaying(true);
});

/* ---------- in-run controls ---------- */
$("resetBtn").addEventListener("click", () => resetRun());
$("menuBtn").addEventListener("click", toMenu);
window.addEventListener("keydown", (e) => {
  const inRun = $("menu").classList.contains("hidden") &&
                $("board").classList.contains("hidden") &&
                $("win").classList.contains("hidden");
  if (e.key === "Escape" && inRun) toMenu();
  if ((e.key === "r" || e.key === "R") && inRun) resetRun();
});

/* ---------- HUD ---------- */
function updateBestHud(){
  const def = currentLevel();
  const best = def ? getBest(def.id) : null;
  $("best").textContent = best === null ? "—" : fmtTime(best);
}
setHooks({
  onTick(runTime){
    $("time").textContent = fmtTime(runTime);
  },
  onWin(timeSec){
    onWin(timeSec);
  },
});

/* ---------- win flow ---------- */
let lastRun = null; // { level, timeSec }

function onWin(timeSec){
  const def = currentLevel();
  lastRun = { level: def.id, timeSec };
  const prevBest = getBest(def.id);
  const newBest = prevBest === null || timeSec < prevBest;
  if (newBest) setBest(def.id, timeSec);
  updateBestHud();

  $("win-time").textContent = fmtTime(timeSec);
  $("win-newbest").textContent = newBest ? "★ new personal best" : "";
  $("player-name").value = getPlayerName();
  $("submit-row").classList.remove("hidden");
  $("submit-result").textContent = "";
  $("btn-submit").disabled = false;
  $("btn-submit").textContent = "🏆 submit";

  // linger a beat so the flag moment lands before the overlay
  setTimeout(() => {
    setPlaying(false);
    show("win");
  }, 1200);
}

$("btn-again").addEventListener("click", () => {
  resetRun();
  showNone();
  setPlaying(true);
});
$("btn-win-menu").addEventListener("click", () => {
  pausedRun = false;
  renderMenu();
  show("menu");
});
$("btn-win-board").addEventListener("click", () => {
  boardReturn = "win";
  openBoard(lastRun ? lastRun.level : LEVELS[0].id);
});

$("btn-submit").addEventListener("click", async () => {
  if (!lastRun) return;
  const name = $("player-name").value.trim();
  if (!name){ $("player-name").focus(); return; }
  setPlayerName(name);
  const btn = $("btn-submit");
  btn.disabled = true;
  try {
    const { rank, total } = await submitScore({
      name, level: lastRun.level, timeMs: Math.round(lastRun.timeSec * 1000),
    });
    $("submit-row").classList.add("hidden");
    $("submit-result").textContent =
      `Ranked #${rank} of ${total}${rank === 1 ? " — 👑 top of the board!" : ""}`;
  } catch {
    btn.disabled = false;
    btn.textContent = "⚠️ failed — retry?";
    setTimeout(() => (btn.textContent = "🏆 submit"), 1800);
  }
});

/* ---------- leaderboard screen ---------- */
let boardReturn = "menu";

function renderBoardTabs(active){
  const tabs = $("board-tabs");
  tabs.innerHTML = "";
  for (const def of LEVELS){
    const b = document.createElement("button");
    b.textContent = def.name.toLowerCase();
    b.classList.toggle("active", def.id === active);
    b.addEventListener("click", () => {
      renderBoardTabs(def.id);
      loadBoard(def.id);
    });
    tabs.appendChild(b);
  }
}

async function loadBoard(levelId){
  const list = $("board-list");
  list.innerHTML = '<div class="board-empty">Loading…</div>';
  try {
    const { scores, total } = await fetchScores(levelId, 10);
    if (!scores.length){
      list.innerHTML = '<div class="board-empty">No times yet — be the first!</div>';
      return;
    }
    const mine = getPlayerName();
    list.innerHTML = scores
      .map((row, i) => `
        <div class="board-row${row.name === mine ? " me" : ""}">
          <span class="br-rank">${i + 1}</span>
          <span class="br-name">${row.name.replace(/</g, "&lt;")}</span>
          <span class="br-time">${fmtTime(row.timeMs / 1000)}</span>
        </div>`)
      .join("") +
      `<div class="board-empty" style="padding:10px 0 0">${total} runs recorded</div>`;
  } catch {
    list.innerHTML = '<div class="board-empty">Leaderboard unavailable offline.</div>';
  }
}

function openBoard(levelId){
  renderBoardTabs(levelId);
  loadBoard(levelId);
  show("board");
}

$("btn-board").addEventListener("click", () => {
  boardReturn = "menu";
  openBoard(LEVELS[0].id);
});
$("btn-board-close").addEventListener("click", () => show(boardReturn));

/* ---------- boot ---------- */
initGame($("game"));
renderMenu();       // paint immediately with built-ins so there's no flash
show("menu");
resolveLevels().then((levels) => {
  LEVELS = levels;
  renderMenu();     // repaint with the resolved set (server/preview) if different
});
