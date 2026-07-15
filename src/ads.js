// src/ads.js — PROTOTYPE A (spec: own-games-adtech)
// -----------------------------------------------------------------------------
// LupyAds shim, вариант A: рекламата се РЕНДЕРИРА ВЪТРЕ в frame-а.
// Родителят (порталът) не участва в рендването — получава само контракта:
//
//   frame → parent:  lupy:ready, lupy:ad-break-request, lupy:event (телеметрия)
//   parent → frame:  lupy:config, lupy:tcf-consent
//
// Рекламният "мотор" вътре засега е Google adBreak (test mode) — държи
// мястото на IMA/GPT/prebid, които спецът иска да се тестват. Смяната на
// мотора пипа САМО този файл; Game.js говори през същите функции.
//
// Правило номер едно остава: играта НИКОГА не спира да работи заради
// реклами — нито при липсващ SDK, нито при липсващ портал, нито при
// увиснал ad break (failsafe 8 s по спеца).
// -----------------------------------------------------------------------------
import * as Bus from "./lupy-bus.js";

const hasSdk = typeof window.adBreak === "function";

if (!hasSdk) {
  console.warn("[ads] Ad SDK липсва — играта върви без реклами.");
}

// Failsafe по спеца: ако ad break-ът не даде признак на живот за 8 s,
// приключваме го принудително и играта продължава.
const AD_TIMEOUT_MS = 8000;

// Получени от портала при handshake (Prototype A ги ползва информативно;
// при IMA/GPT мотор adConfig ще носи VAST tag / ad unit кодове).
let portalConfig = null;
let tcfConsent = null;

Bus.onMessage((type, payload) => {
  if (type === "lupy:config") {
    const firstConfig = portalConfig === null;
    portalConfig = payload;
    if (firstConfig) {
      telemetry("config_received", { publisherId: payload.publisherId });
    }
  } else if (type === "lupy:tcf-consent") {
    tcfConsent = payload;
    telemetry("consent_received", { gdprApplies: payload.gdprApplies });
  }
});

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
