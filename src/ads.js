// src/ads.js — LupyAds shim, Track A + Track B (spec: own-games-adtech)
// -----------------------------------------------------------------------------
// Играта НЕ знае и не я интересува къде се рендерира рекламата. Изборът на
// track идва от портала през lupy:config:
//
//   adConfig.mode === "portal"  → TRACK B: порталът рендерира. Играта праща
//     lupy:ad-break-request и реагира на ad-break-start/end, reward-granted,
//     ad-error. Google изобщо не участва.
//   иначе                       → TRACK A: рекламата се рендерира in-frame.
//     Моторът засега е Google adBreak (test mode) — държи мястото на
//     IMA/GPT/prebid. Standalone (без портал) винаги е Track A.
//
//   frame → parent:  lupy:ready, lupy:ad-break-request, lupy:event
//   parent → frame:  lupy:config, lupy:tcf-consent, lupy:ad-break-start,
//                    lupy:ad-break-end, lupy:reward-granted, lupy:ad-error
//
// Правило номер едно: играта НИКОГА не спира да работи заради реклами —
// нито без SDK, нито без портал, нито при увиснал break (failsafe 8 s).
// Game.js говори само през configure/interstitial/rewarded — не се пипа.
// -----------------------------------------------------------------------------
import * as Bus from "./lupy-bus.js";

const hasSdk = typeof window.adBreak === "function";

if (!hasSdk) {
  console.warn("[ads] Ad SDK липсва — играта върви без реклами.");
}

// Failsafe по спеца: ако ad break-ът не даде признак на живот за 8 s,
// приключваме го принудително и играта продължава.
const AD_TIMEOUT_MS = 8000;

// Получени от портала при handshake.
let portalConfig = null;
let tcfConsent = null;

// TRACK B: текущият чакащ/активен break, воден от портала.
let portalBreak = null;

function isPortalMode() {
  return portalConfig?.adConfig?.mode === "portal";
}

Bus.onMessage((type, payload) => {
  if (type === "lupy:config") {
    const firstConfig = portalConfig === null;
    portalConfig = payload;
    if (firstConfig) {
      telemetry("config_received", {
        publisherId: payload.publisherId,
        mode: payload.adConfig?.mode ?? "in-frame",
      });
    }
    return;
  }

  if (type === "lupy:tcf-consent") {
    tcfConsent = payload;
    telemetry("consent_received", { gdprApplies: payload.gdprApplies });
    return;
  }

  // --- TRACK B lifecycle от портала -----------------------------------------
  if (!portalBreak || payload.breakId !== portalBreak.breakId) return;

  if (type === "lupy:ad-break-start") {
    portalBreak.started = true;
    clearTimeout(portalBreak.waitTimer);
    portalBreak.beforeAd();
  } else if (type === "lupy:reward-granted") {
    portalBreak.rewarded = true;
    portalBreak.onReward();
  } else if (type === "lupy:ad-break-end") {
    finishPortalBreak(portalBreak.rewarded ? "viewed" : "shown");
  } else if (type === "lupy:ad-error") {
    // Играта ЗАДЪЛЖИТЕЛНО продължава при грешка от портала.
    finishPortalBreak(payload.reason ?? "error");
  }
});

function finishPortalBreak(status) {
  const brk = portalBreak;
  if (!brk) return;
  portalBreak = null;
  clearTimeout(brk.waitTimer);
  if (brk.started) {
    brk.afterAd();
  }
  brk.done(status);
}

// Общ Track B поток: заявка към портала + failsafe, ако той не отговори.
function requestPortalBreak({ type, placement, beforeAd, afterAd, onReward, done }) {
  const breakId = Bus.uuid();

  portalBreak = {
    breakId,
    beforeAd,
    afterAd,
    onReward,
    done,
    started: false,
    rewarded: false,
    waitTimer: setTimeout(() => {
      telemetry("ad_error", { breakId, reason: "portal-timeout" });
      finishPortalBreak("timeout");
    }, AD_TIMEOUT_MS),
  };

  Bus.send("lupy:ad-break-request", { breakId, type, placement });
  telemetry("ad_break_requested", { breakId, type, placement, track: "B" });
}

function telemetry(name, data = {}) {
  Bus.send("lupy:event", { name, data });
}

// Порталът може да закачи listener-а си СЛЕД като frame-ът е зареден
// (бавна hydration) — единичен lupy:ready се губи. Повтаряме анонса,
// докато не дойде lupy:config, с таван да не спамим вечно.
function announceReadyUntilConfigured() {
  if (!Bus.isEmbedded()) return;

  let attempts = 0;
  const MAX_ATTEMPTS = 15;

  Bus.send("lupy:ready");
  const timer = setInterval(() => {
    if (portalConfig || ++attempts >= MAX_ATTEMPTS) {
      clearInterval(timer);
      return;
    }
    Bus.send("lupy:ready");
  }, 1000);
}

export function getPortalConfig() {
  return portalConfig;
}

export function getConsent() {
  return tcfConsent;
}

/**
 * Инициализация: обявява lupy:ready на портала, вдига ad SDK-то.
 * onReady() НЕ е гарантиран от SDK-то → винаги има timeout.
 */
export function configure({ sound = "on", onReady = () => {} } = {}) {
  announceReadyUntilConfigured();
  telemetry("session_start", {
    embedded: Bus.isEmbedded(),
    page: location.pathname,
  });

  if (!hasSdk) {
    onReady();
    return;
  }

  let fired = false;
  const fire = () => {
    if (!fired) {
      fired = true;
      onReady();
    }
  };

  window.adConfig({ preloadAdBreaks: "on", sound, onReady: fire });
  setTimeout(fire, 3000);
}

/**
 * Общ скелет за един ad break: заявка към портала, failsafe, guard срещу
 * двойно приключване. Връща помощници, които конкретният формат ползва.
 */
function openBreak({ type, placement, beforeAd, afterAd, done }) {
  const breakId = Bus.uuid();

  Bus.send("lupy:ad-break-request", { breakId, type, placement });
  telemetry("ad_break_requested", { breakId, type, placement });

  let finished = false;
  let inAd = false;

  // Failsafe: маха се щом рекламата даде признак на живот (beforeAd) или
  // приключи нормално. Не бива да тече ПО ВРЕМЕ на реклама — потребителят
  // може легитимно да я гледа по-дълго от 8 s.
  const failsafe = setTimeout(() => {
    telemetry("ad_error", { breakId, reason: "timeout" });
    finish("timeout");
  }, AD_TIMEOUT_MS);

  const onAdStarted = () => {
    clearTimeout(failsafe);
    inAd = true;
    telemetry("ad_started", { breakId, type });
    beforeAd();
  };

  const onAdEnded = () => {
    inAd = false;
    telemetry("ad_ended", { breakId, type });
    afterAd();
  };

  function finish(status) {
    if (finished) return;
    finished = true;
    clearTimeout(failsafe);
    if (inAd) {
      // afterAd() не дойде от SDK-то — играта е мутната/паузирана → насила.
      onAdEnded();
    }
    telemetry("ad_break_done", { breakId, type, status });
    done(status);
  }

  const disarmFailsafe = () => clearTimeout(failsafe);

  return { breakId, onAdStarted, onAdEnded, finish, disarmFailsafe };
}

/**
 * Interstitial — пълноекранна реклама на естествен преход.
 * type: 'next' | 'start' | 'pause' | 'browse'
 */
export function interstitial({
  type = "next",
  name = "interstitial",
  beforeAd = () => {},
  afterAd = () => {},
  done = () => {},
} = {}) {
  // TRACK B: порталът рендерира — никакъв Google.
  if (isPortalMode()) {
    requestPortalBreak({ type: "interstitial", placement: name, beforeAd, afterAd, onReward: () => {}, done });
    return;
  }

  const brk = openBreak({ type: "interstitial", placement: name, beforeAd, afterAd, done });

  if (!hasSdk) {
    telemetry("ad_error", { breakId: brk.breakId, reason: "noSdk" });
    brk.finish("noSdk");
    return;
  }

  window.adBreak({
    type,
    name,
    beforeAd: brk.onAdStarted,
    afterAd: brk.onAdEnded,
    adBreakDone: (info) => brk.finish(info.breakStatus),
  });
}

/**
 * Rewarded — доброволна реклама срещу награда.
 * КРИТИЧНО: наградата се дава САМО в onReward (= adViewed).
 */
export function rewarded({
  name = "reward",
  onOffer = () => {},
  beforeAd = () => {},
  afterAd = () => {},
  onReward = () => {},
  done = () => {},
} = {}) {
  // TRACK B: офертата се показва веднага; заявката тръгва чак при клик.
  // Ако порталът няма реклама (no-fill) → done !== 'viewed' → играта
  // показва само "Нова игра", както при Track A dismissed.
  if (isPortalMode()) {
    onOffer(() => {
      requestPortalBreak({ type: "rewarded", placement: name, beforeAd, afterAd, onReward, done });
    });
    return;
  }

  const brk = openBreak({ type: "rewarded", placement: name, beforeAd, afterAd, done });

  if (!hasSdk) {
    telemetry("ad_error", { breakId: brk.breakId, reason: "noSdk" });
    brk.finish("noSdk");
    return;
  }

  window.adBreak({
    type: "reward",
    name,
    beforeReward: (showAdFn) => {
      // Оферта има → failsafe-ът не важи, играчът решава кога (и дали).
      brk.disarmFailsafe();
      telemetry("reward_offered", { breakId: brk.breakId });
      onOffer(showAdFn);
    },
    beforeAd: brk.onAdStarted,
    adViewed: () => {
      telemetry("reward_granted", { breakId: brk.breakId });
      onReward();
    },
    adDismissed: () => {
      telemetry("reward_dismissed", { breakId: brk.breakId });
      /* гледал е недостатъчно — НИКАКВА награда */
    },
    afterAd: brk.onAdEnded,
    adBreakDone: (info) => brk.finish(info.breakStatus),
  });
}

// -----------------------------------------------------------------------------
// Spec-shaped promise API (LupyAds) — тънки обвивки върху горните функции.
// Изложено и на window за инспекция/тестове от конзолата.
// -----------------------------------------------------------------------------
export const LupyAds = {
  requestInterstitial(placement) {
    return new Promise((resolve) => {
      interstitial({ name: placement, done: () => resolve() });
    });
  },

  requestRewarded(placement, { onOffer, beforeAd, afterAd } = {}) {
    return new Promise((resolve) => {
      let rewardedFlag = false;
      rewarded({
        name: placement,
        onOffer,
        beforeAd,
        afterAd,
        onReward: () => {
          rewardedFlag = true;
        },
        done: () => resolve({ rewarded: rewardedFlag }),
      });
    });
  },
};

window.LupyAds = LupyAds;
