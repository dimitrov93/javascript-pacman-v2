// src/Game.js
// -----------------------------------------------------------------------------
// State machine: LOADING → MENU → PLAYING ⇄ (LEVEL_DONE | GAME_OVER) → WIN
//
// Реклами:
//   - preroll         при boot, преди менюто
//   - interstitial    'start' при „Играй", 'next' между нивата и при „Нова игра"
//   - rewarded        continue при Game Over (1 на игра)
//
// Ограничения на двигателя, които този файл заобикаля:
//   - Pacman конструкторът закача keydown listener и никога не го маха
//     → създаваме ЕДИН инстанс и после само ресетваме полетата му.
//   - Enemy няма listeners → нови инстанси на всяко ниво са безопасни.
//   - TileMap.getPackman/getEnemies консумират спавн тайловете → зареждаме
//     нивата сами (сканираме картата, пазим спавновете, зануляваме тайловете).
//   - Score-ът вече се смята тук (точка 10, power dot 50, дух 200), не в
//     TileMap — старата формула се чупеше при повече от една карта.
// -----------------------------------------------------------------------------
import TileMap from "./TileMap.js";
import Pacman from "./Packman.js";
import Enemy from "./Enemy.js";
import ChaserGhost from "./ChaserGhost.js";
import LEVELS from "./levels.js";
import * as Ads from "./ads.js";

const tileSize = 32;
const pacVelocity = 2;

const canvas = document.getElementById("gameCanvas");
const ctx = canvas.getContext("2d");

const tileMap = new TileMap(tileSize);
tileMap.map = LEVELS[0].map.map((row) => [...row]);
tileMap.setCanvasSize(canvas);

// -----------------------------------------------------------------------------
// DOM
// -----------------------------------------------------------------------------
const scoreEl = document.getElementById("scoreNumber");
const levelEl = document.getElementById("levelNumber");
const bestEl = document.getElementById("bestNumber");

const screenLoading = document.getElementById("screenLoading");
const loadBar = document.getElementById("loadBar");
const loadPct = document.getElementById("loadPct");

const screenMenu = document.getElementById("screenMenu");
const btnPlay = document.getElementById("btnPlay");
const btnSound = document.getElementById("btnSound");

const screenInfo = document.getElementById("screenInfo");
const btnInfo = document.getElementById("btnInfo");
const btnInfoBack = document.getElementById("btnInfoBack");

const overlay = document.getElementById("overlay");
const overlayText = document.getElementById("overlayText");
const overlaySub = document.getElementById("overlaySub");
const overlayCountdown = document.getElementById("overlayCountdown");
const btnReward = document.getElementById("btnReward");
const btnRestart = document.getElementById("btnRestart");
const btnMenu = document.getElementById("btnMenu");

const readyHint = document.getElementById("readyHint");

// -----------------------------------------------------------------------------
// Състояние
// -----------------------------------------------------------------------------
const State = {
  LOADING: "loading",
  MENU: "menu",
  PLAYING: "playing",
  LEVEL_DONE: "levelDone",
  GAME_OVER: "gameOver",
  WIN: "win",
};

let state = State.LOADING;
let pacMan = null;
let enemies = [];
let levelIndex = 0;
let score = 0;
let hiScore = Number(localStorage.getItem("pacman-hiscore") || 0);
let continuesUsed = 0;
let adPaused = false;
let soundOn = localStorage.getItem("pacman-sound") !== "off";
let loopStarted = false;

const MAX_CONTINUES = 1;

let pacSpawn = { x: 0, y: 0 };
let enemySpawnList = []; // [{x, y}] за текущото ниво — за rewarded continue

// Токен на текущия "живот": пази ghost respawn таймерите от изтичане
// в грешно ниво / след рестарт.
let runToken = 0;

const GHOST_RESPAWN_MS = 5000;

// Тракери за score (смятаме по разлика между кадрите)
let prevDots = 0;
let prevPowers = 0;
let prevEnemies = 0;

const gameOverSound = new Audio("sounds/gameOver.wav");
const gameWinSound = new Audio("sounds/gameWin.wav");

// -----------------------------------------------------------------------------
// Звук. По време на реклама — винаги mute (политика на H5 Games Ads).
// Извън реклама — каквото е избрал играчът.
// -----------------------------------------------------------------------------
function allSounds() {
  const base = [gameOverSound, gameWinSound];
  if (pacMan) {
    base.push(pacMan.wakaSounds, pacMan.powerDotSound, pacMan.eatGhostSound);
  }
  return base;
}

function applyMute() {
  const mute = adPaused || !soundOn;
  allSounds().forEach((s) => {
    s.muted = mute;
    if (mute) s.pause();
  });
}

function beforeAd() {
  adPaused = true;
  applyMute();
}

function afterAd() {
  adPaused = false;
  applyMute();
}

function updateSoundButton() {
  btnSound.textContent = soundOn ? "🔊 Звук: Вкл" : "🔇 Звук: Изкл";
}

btnSound.addEventListener("click", () => {
  soundOn = !soundOn;
  localStorage.setItem("pacman-sound", soundOn ? "on" : "off");
  updateSoundButton();
  applyMute();
});

// -----------------------------------------------------------------------------
// Екрани
// -----------------------------------------------------------------------------
function showScreen(name) {
  screenLoading.style.display = name === "loading" ? "flex" : "none";
  screenMenu.style.display = name === "menu" ? "flex" : "none";
  screenInfo.style.display = name === "info" ? "flex" : "none";
}

function showOverlay(
  text,
  { sub = "", reward = false, restart = false, menu = false } = {}
) {
  overlayText.textContent = text;
  overlaySub.textContent = sub;
  overlaySub.style.display = sub ? "" : "none";
  overlayCountdown.style.display = "none"; // само onLevelDone го ползва

  btnReward.style.display = reward ? "" : "none";
  btnReward.disabled = false;

  btnRestart.style.display = restart ? "" : "none";
  btnRestart.disabled = false;

  btnMenu.style.display = menu ? "" : "none";
  btnMenu.disabled = false;

  overlay.style.display = "flex";
}

function hideOverlay() {
  overlay.style.display = "none";
}

// -----------------------------------------------------------------------------
// Нива
// -----------------------------------------------------------------------------
function countTiles(value) {
  return tileMap.map.flat().filter((t) => t === value).length;
}

function loadLevel(index) {
  levelIndex = index;
  const lvl = LEVELS[index];

  tileMap.map = lvl.map.map((row) => [...row]);

  // Спавнове: сканираме и зануляваме тайловете сами (виж коментара горе).
  enemySpawnList = [];
  for (let row = 0; row < tileMap.map.length; row++) {
    for (let column = 0; column < tileMap.map[row].length; column++) {
      const tile = tileMap.map[row][column];
      if (tile === 4) {
        pacSpawn = { x: column * tileSize, y: row * tileSize };
        tileMap.map[row][column] = 0;
      } else if (tile === 6) {
        enemySpawnList.push({ x: column * tileSize, y: row * tileSize });
        tileMap.map[row][column] = 0;
      }
    }
  }

  if (!pacMan) {
    pacMan = new Pacman(pacSpawn.x, pacSpawn.y, tileSize, pacVelocity, tileMap);
    applyMute(); // новите Audio обекти да получат текущата mute политика
  }
  pacMan.powerDotDurationMs = lvl.powerMs ?? 6000;
  resetPacman();

  runToken++;
  enemies = spawnGhosts(lvl);

  // Тема на нивото — САМО стените се оцветяват. Hue върху целия canvas
  // прекрасяваше духовете и нормален дух изглеждаше като уплашен → играчът
  // го "яде" и умира.
  applyWallTheme(lvl.hue);
  readyHint.textContent = `Ниво ${index + 1} · ${lvl.name} — натисни стрелка`;

  prevDots = countTiles(0);
  prevPowers = countTiles(7);
  prevEnemies = enemies.length;
  prevGhostList = [...enemies]; // иначе смяната на ниво брои старите за изядени

  updateHud();
}

// Стенният спрайт се тонира веднъж на ниво в offscreen canvas —
// по-евтино от ctx.filter на всеки кадър и не пипа духовете.
let wallOriginal = null;

function applyWallTheme(hue) {
  if (!wallOriginal) wallOriginal = tileMap.wall;

  if (!hue) {
    tileMap.wall = wallOriginal;
    return;
  }

  const off = document.createElement("canvas");
  off.width = tileSize;
  off.height = tileSize;
  const octx = off.getContext("2d");

  const paint = () => {
    octx.clearRect(0, 0, tileSize, tileSize);
    octx.filter = `hue-rotate(${hue}deg)`;
    octx.drawImage(wallOriginal, 0, 0, tileSize, tileSize);
  };

  if (wallOriginal.complete) {
    paint();
  } else {
    wallOriginal.addEventListener("load", paint, { once: true });
  }

  tileMap.wall = off;
}

// Духове по плана на нивото: plan[i] за i-тия спавн, последният се повтаря.
function makeGhost(lvl, spawnIndex) {
  const plan = lvl.ghosts[Math.min(spawnIndex, lvl.ghosts.length - 1)];
  const Ctor = plan.type === "chaser" ? ChaserGhost : Enemy;
  const s = enemySpawnList[spawnIndex];
  const ghost = new Ctor(s.x, s.y, tileSize, plan.velocity, tileMap);
  ghost.spawnIndex = spawnIndex;
  return ghost;
}

function spawnGhosts(lvl) {
  return enemySpawnList.map((_, i) => makeGhost(lvl, i));
}

// Изяден дух се връща от спавна си след няколко секунди — иначе
// power dot-ите изчистват дъската от духове и нивото става тривиално.
function scheduleGhostRespawn(spawnIndex, delay = GHOST_RESPAWN_MS) {
  const token = runToken;
  setTimeout(() => {
    if (token !== runToken || state !== State.PLAYING) return;

    // Не се появява върху играча — пробва пак след секунда.
    const s = enemySpawnList[spawnIndex];
    const tooClose =
      Math.abs(s.x - pacMan.x) < tileSize * 2 &&
      Math.abs(s.y - pacMan.y) < tileSize * 2;
    if (tooClose) {
      scheduleGhostRespawn(spawnIndex, 1000);
      return;
    }

    const ghost = makeGhost(LEVELS[levelIndex], spawnIndex);
    enemies.push(ghost);
    prevEnemies = enemies.length; // да не брои връщането като изяждане
  }, delay);
}

function resetPacman() {
  pacMan.x = pacSpawn.x;
  pacMan.y = pacSpawn.y;
  pacMan.currentMovingDirection = null;
  pacMan.requestedMovingDirection = null;
  pacMan.madeFirstMove = false;
  pacMan.powerDotActive = false;
  pacMan.powerDotAboutToExpire = false;
  pacMan.timers.forEach((t) => clearTimeout(t));
  pacMan.timers = [];
}

// Rewarded continue: изядените точки остават, връщат се само позициите.
function respawnAfterContinue() {
  resetPacman();
  runToken++;
  enemies = spawnGhosts(LEVELS[levelIndex]);
  prevEnemies = enemies.length;
  prevGhostList = [...enemies];
  state = State.PLAYING;
  hideOverlay();
}

function startRun() {
  score = 0;
  continuesUsed = 0;
  loadLevel(0);
  state = State.PLAYING;
  hideOverlay();
  showScreen(null);
}

// -----------------------------------------------------------------------------
// Score
// -----------------------------------------------------------------------------
let prevGhostList = [];

function trackScore() {
  const dots = countTiles(0);
  const powers = countTiles(7);

  if (dots < prevDots) score += (prevDots - dots) * 10;
  if (powers < prevPowers) score += (prevPowers - powers) * 50;

  // Изядени духове: +200 и планирано връщане от спавна.
  const eaten = prevGhostList.filter((g) => !enemies.includes(g));
  if (state === State.PLAYING && eaten.length) {
    score += eaten.length * 200;
    eaten.forEach((g) => scheduleGhostRespawn(g.spawnIndex));
  }
  prevGhostList = [...enemies];

  prevDots = dots;
  prevPowers = powers;
  prevEnemies = enemies.length;

  if (score > hiScore) {
    hiScore = score;
    localStorage.setItem("pacman-hiscore", String(hiScore));
  }
}

function updateHud() {
  scoreEl.textContent = score;
  levelEl.textContent = levelIndex + 1;
  bestEl.textContent = hiScore;
}

// -----------------------------------------------------------------------------
// Game loop
// -----------------------------------------------------------------------------
function pause() {
  return !pacMan.madeFirstMove || state !== State.PLAYING || adPaused;
}

function gameLoop() {
  if (state === State.LOADING || state === State.MENU) return;
  if (!pacMan) return;

  tileMap.draw(ctx);
  pacMan.draw(ctx, pause(), enemies);
  enemies.forEach((enemy) => enemy.draw(ctx, pause(), pacMan));

  trackScore();
  updateHud();

  readyHint.style.display =
    state === State.PLAYING && !pacMan.madeFirstMove && !adPaused ? "" : "none";

  if (state === State.PLAYING) {
    checkGameOver();
    checkLevelDone();
  }
}

function isGameOver() {
  return enemies.some(
    (enemy) => !pacMan.powerDotActive && enemy.collideWith(pacMan)
  );
}

function checkGameOver() {
  if (!isGameOver()) return;

  state = State.GAME_OVER;
  gameOverSound.play();
  onGameOver();
}

function checkLevelDone() {
  if (!tileMap.didWin()) return;

  if (levelIndex + 1 >= LEVELS.length) {
    onWin();
  } else {
    onLevelDone();
  }
}

// -----------------------------------------------------------------------------
// PLACEMENT — interstitial 'next' между нивата
// -----------------------------------------------------------------------------
function onLevelDone() {
  state = State.LEVEL_DONE;
  const next = LEVELS[levelIndex + 1];
  showOverlay(`Ниво ${levelIndex + 1} завършено!`, {
    sub: `Следва: ${next.name} — ${next.desc}`,
  });

  // Видим countdown преди рекламата — играчът да успее да прочете екрана.
  let secs = 5;
  overlayCountdown.textContent = `Реклама след ${secs}…`;
  overlayCountdown.style.display = "block"; // CSS default-ът е none

  const token = runToken;
  const tick = setInterval(() => {
    // рестарт/меню по време на брояча → спираме
    if (state !== State.LEVEL_DONE || token !== runToken) {
      clearInterval(tick);
      return;
    }

    secs--;
    if (secs > 0) {
      overlayCountdown.textContent = `Реклама след ${secs}…`;
      return;
    }

    clearInterval(tick);
    overlayCountdown.style.display = "none";

    Ads.interstitial({
      type: "next",
      name: "pacman-next-level",
      beforeAd,
      afterAd,
      done: () => {
        loadLevel(levelIndex + 1);
        state = State.PLAYING;
        hideOverlay();
      },
    });
  }, 1000);
}

function onWin() {
  state = State.WIN;
  gameWinSound.play();
  showOverlay("Победа! 🏆", {
    sub: `Резултат: ${score}`,
    restart: true,
    menu: true,
  });
}

// -----------------------------------------------------------------------------
// PLACEMENT — rewarded continue на Game Over
// -----------------------------------------------------------------------------
function onGameOver() {
  const sub = `Резултат: ${score}`;

  if (continuesUsed >= MAX_CONTINUES) {
    showOverlay("Game Over", { sub, restart: true, menu: true });
    return;
  }

  Ads.rewarded({
    name: "pacman-continue",

    // Има налична реклама → чак сега показваме бутона.
    onOffer: (showAdFn) => {
      showOverlay("Game Over", { sub, reward: true, restart: true, menu: true });
      btnReward.onclick = () => {
        btnReward.disabled = true;
        showAdFn();
      };
    },

    beforeAd,
    afterAd,

    // ЕДИНСТВЕНОТО място, където се дава наградата.
    onReward: () => {
      continuesUsed++;
      respawnAfterContinue();
    },

    done: (status) => {
      if (status !== "viewed") {
        showOverlay("Game Over", { sub, restart: true, menu: true });
      }
    },
  });
}

// -----------------------------------------------------------------------------
// PLACEMENT — interstitial 'start' / 'next' от бутоните
// -----------------------------------------------------------------------------
btnPlay.addEventListener("click", () => {
  btnPlay.disabled = true;

  Ads.interstitial({
    type: "start",
    name: "pacman-start",
    beforeAd,
    afterAd,
    done: () => {
      btnPlay.disabled = false;
      startRun();
    },
  });
});

btnRestart.addEventListener("click", () => {
  btnRestart.disabled = true;

  Ads.interstitial({
    type: "next",
    name: "pacman-restart",
    beforeAd,
    afterAd,
    done: () => {
      startRun(); // тръгва независимо дали е имало реклама
    },
  });
});

btnMenu.addEventListener("click", () => {
  hideOverlay();
  state = State.MENU;
  showScreen("menu");
});

// Инфо екран за рекламите — достъпен само от менюто, state остава MENU.
btnInfo.addEventListener("click", () => showScreen("info"));
btnInfoBack.addEventListener("click", () => showScreen("menu"));

// -----------------------------------------------------------------------------
// Loading screen — реален preload на асетите
// -----------------------------------------------------------------------------
const ASSETS = [
  "images/wall.png",
  "images/yellowDot.png",
  "images/pinkDot.png",
  "images/pac0.png",
  "images/pac1.png",
  "images/pac2.png",
  "images/ghost.png",
  "images/scaredGhost.png",
  "images/scaredGhost2.png",
  "sounds/waka.wav",
  "sounds/power_dot.wav",
  "sounds/eat_ghost.wav",
  "sounds/gameOver.wav",
  "sounds/gameWin.wav",
];

function preloadAssets(onProgress) {
  let loaded = 0;

  const one = (url) =>
    new Promise((resolve) => {
      const isSound = url.endsWith(".wav");
      const el = isSound ? new Audio() : new Image();
      let settled = false;
      const settle = () => {
        if (settled) return; // event + timeout не бива да броят двойно
        settled = true;
        loaded++;
        onProgress(loaded / ASSETS.length);
        resolve();
      };

      // Грешка при зареждане не спира играта — resolve и в двата случая.
      if (isSound) {
        el.addEventListener("canplaythrough", settle, { once: true });
        el.addEventListener("error", settle, { once: true });
        el.src = url;
        el.load();
      } else {
        el.onload = settle;
        el.onerror = settle;
        el.src = url;
      }

      // Защита: бавен/закачен асет (напр. audio codec) не бави повече от 4 s.
      setTimeout(settle, 4000);
    });

  return Promise.all(ASSETS.map(one));
}

// -----------------------------------------------------------------------------
// Boot: preload → configure → меню.
// Без preroll при зареждане — първата реклама е interstitial 'start' при
// „Играй" (Google placement за старт на игра). По-добро първо впечатление,
// менюто идва веднага.
// -----------------------------------------------------------------------------
function toMenu() {
  if (state !== State.LOADING) return;
  state = State.MENU;
  showScreen("menu");

  if (!loopStarted) {
    loopStarted = true;
    setInterval(gameLoop, 1000 / 75);
  }
}

updateSoundButton();
updateHud();
showScreen("loading");
hideOverlay();

preloadAssets((progress) => {
  const pct = Math.round(progress * 100);
  loadBar.style.width = `${pct}%`;
  loadPct.textContent = `${pct}%`;
}).then(() => {
  Ads.configure({
    sound: "on",
    onReady: toMenu,
  });
});

// Последна защита: каквото и да се обърка в ad стека, менюто се появява.
setTimeout(toMenu, 5000);

// Дев инструменти: отвори game.html?debug за достъп от конзолата.
if (new URLSearchParams(location.search).has("debug")) {
  window.__dbg = {
    get pacMan() { return pacMan; },
    get enemies() { return enemies; },
    get state() { return state; },
    get tileMap() { return tileMap; },
    jump(i) { loadLevel(i); },
    winLevel() {
      tileMap.map = tileMap.map.map((row) =>
        row.map((t) => (t === 0 || t === 7 ? 5 : t))
      );
    },
  };
}
