// src/lupy-bus.js
// -----------------------------------------------------------------------------
// LupyAds message bus — frame страната на контракта (spec: own-games-adtech).
//
// Envelope: { v: 1, type: "lupy:...", id: "<uuid>", payload: { ... } }
//
// Security по спеца:
//   - всеки входящ message се проверява срещу origin allowlist ПРЕДИ действие;
//   - envelope-ът се schema-валидира (v, type, id, payload);
//   - изходящите постове са с изричен targetOrigin, никога "*";
//   - първият валиден parent origin се "заключва" — после само той.
//
// Ако играта е отворена директно (без iframe), всичко тук е no-op —
// играта НИКОГА не зависи от портала.
// -----------------------------------------------------------------------------

const ALLOWED_PARENT_ORIGINS = [
  ...new Set([
    window.location.origin, // same-origin embed (локален dev, GitHub Pages)
    "http://localhost:8080",
    "http://localhost:3000", // портал dev (lupygames frontend)
    "https://dimitrov93.github.io",
    "https://lupygames.com",
    "https://www.lupygames.com",
    "https://games.lupygames.com",
  ]),
];

const inIframe = window.parent !== window;

let parentOrigin = null; // заключва се при първото валидно съобщение

// Преди handshake: document.referrer сочи родителската страница — ако
// нейният origin е в allowlist-а, пращаме директно до него вместо
// broadcast до целия списък (който пълни конзолата с warning-и).
let candidateOrigin = null;
try {
  if (inIframe && document.referrer) {
    const refOrigin = new URL(document.referrer).origin;
    if (ALLOWED_PARENT_ORIGINS.includes(refOrigin)) candidateOrigin = refOrigin;
  }
} catch {
  /* невалиден referrer — оставаме на broadcast */
}
const listeners = new Set();

export const uuid = () =>
  crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2);

function validEnvelope(d) {
  return (
    d != null &&
    d.v === 1 && // непозната версия → reject
    typeof d.type === "string" &&
    d.type.startsWith("lupy:") &&
    typeof d.id === "string" &&
    typeof d.payload === "object" &&
    d.payload !== null
  );
}

window.addEventListener("message", (event) => {
  if (!ALLOWED_PARENT_ORIGINS.includes(event.origin)) return; // allowlist първо
  if (event.source !== window.parent) return; // само от родителя
  if (!validEnvelope(event.data)) return;

  if (parentOrigin === null) {
    parentOrigin = event.origin;
  } else if (event.origin !== parentOrigin) {
    return;
  }

  listeners.forEach((fn) => fn(event.data.type, event.data.payload));
});

/** Слушател за parent → frame съобщения: fn(type, payload). */
export function onMessage(fn) {
  listeners.add(fn);
}

/**
 * frame → parent. Преди handshake не знаем кой е родителят, затова пращаме
 * до всеки origin от allowlist-а — браузърът доставя само на съвпадащия
 * (postMessage с несъвпадащ targetOrigin се отхвърля тихо). След заключване
 * пращаме само до реалния parent.
 */
export function send(type, payload = {}) {
  if (!inIframe) return;

  const msg = { v: 1, type, id: uuid(), payload };

  const target = parentOrigin ?? candidateOrigin;
  if (target) {
    window.parent.postMessage(msg, target);
    return;
  }
  ALLOWED_PARENT_ORIGINS.forEach((origin) => {
    try {
      window.parent.postMessage(msg, origin);
    } catch {
      /* невалиден origin string — пропусни */
    }
  });
}

export function isEmbedded() {
  return inIframe;
}
