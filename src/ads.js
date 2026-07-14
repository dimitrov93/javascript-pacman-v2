// src/ads.js
// -----------------------------------------------------------------------------
// Тънък wrapper около Google H5 Games Ads (Ad Placement API).
//
// Правило номер едно: играта НИКОГА не спира да работи заради реклами.
// Ако SDK-то липсва (adblock, блокирана мрежа, неодобрен акаунт), всички
// функции тук стават no-op и извикват своя done() веднага. Реален процент
// от трафика ви е с adblock — те трябва да могат да играят.
// -----------------------------------------------------------------------------

const hasSdk = typeof window.adBreak === "function";

if (!hasSdk) {
  console.warn("[ads] Ad Placement API липсва — играта върви без реклами.");
}

/**
 * Инициализира API-то. Извиква onReady(), когато adBreak() е готов.
 * onReady() НЕ е гарантиран от Google → винаги има timeout, иначе играта
 * може изобщо да не тръгне.
 */
export function configure({ sound = "on", onReady = () => {} } = {}) {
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
 * Preroll — реклама преди играта да е заредила UI-а си.
 * done() се извиква ВИНАГИ, дори когато няма реклама.
 */
export function preroll({ name = "preroll", done = () => {} } = {}) {
  if (!hasSdk) {
    done("noSdk");
    return;
  }

  window.adBreak({
    type: "preroll",
    name,
    adBreakDone: (info) => done(info.breakStatus),
  });
}

/**
 * Interstitial — пълноекранна реклама на естествен преход.
 * type: 'next' (между нива) | 'pause' | 'browse' | 'start'
 *
 * Внимание: beforeAd/afterAd се извикват САМО ако има реклама. Ако разчитате
 * на afterAd да размутите звука, при 'frequencyCapped' играта остава мутната
 * завинаги. Затова тук има защита в adBreakDone.
 */
export function interstitial({
  type = "next",
  name = "interstitial",
  beforeAd = () => {},
  afterAd = () => {},
  done = () => {},
} = {}) {
  if (!hasSdk) {
    done("noSdk");
    return;
  }

  let inAd = false;

  window.adBreak({
    type,
    name,
    beforeAd: () => {
      inAd = true;
      beforeAd();
    },
    afterAd: () => {
      inAd = false;
      afterAd();
    },
    adBreakDone: (info) => {
      if (inAd) {
        // afterAd() не е дошъл, но играта е паузирана — размутваме насила.
        inAd = false;
        afterAd();
      }
      done(info.breakStatus);
    },
  });
}

/**
 * Rewarded — доброволна реклама срещу награда.
 *
 * Потокът е:
 *   beforeReward(showAdFn) → ти показваш бутон → играчът кликва → showAdFn()
 *   → beforeAd() → [реклама] → adViewed() ИЛИ adDismissed() → afterAd()
 *   → adBreakDone()
 *
 * КРИТИЧНО: наградата се дава САМО в onReward (= adViewed).
 * Ако я дадете в adBreakDone без проверка на breakStatus, играчите ще я
 * вземат, като затворят рекламата на секунда едно.
 *
 * Ако beforeReward изобщо не се извика → няма rewarded реклама налична.
 * Тогава идва само done() със статус 'notReady' / 'noAdPreloaded' и играта
 * трябва да продължи без наградата.
 */
export function rewarded({
  name = "reward",
  onOffer = () => {},
  beforeAd = () => {},
  afterAd = () => {},
  onReward = () => {},
  done = () => {},
} = {}) {
  if (!hasSdk) {
    done("noSdk");
    return;
  }

  let inAd = false;

  window.adBreak({
    type: "reward",
    name,
    beforeReward: (showAdFn) => onOffer(showAdFn),
    beforeAd: () => {
      inAd = true;
      beforeAd();
    },
    adViewed: () => onReward(),
    adDismissed: () => {
      /* гледал е недостатъчно — НИКАКВА награда */
    },
    afterAd: () => {
      inAd = false;
      afterAd();
    },
    adBreakDone: (info) => {
      if (inAd) {
        inAd = false;
        afterAd();
      }
      done(info.breakStatus);
    },
  });
}
