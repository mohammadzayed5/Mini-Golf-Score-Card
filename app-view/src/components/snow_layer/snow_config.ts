/**
 * Festive snow settings. Look and behavior follow the December snow on
 * Mohammad's other sites (ported from Macro Caulculator's landing/assets/snow.js).
 *
 * To remove the effect: delete the <SnowLayer /> mount in app/(main)/page.tsx
 * (and this folder). To switch it off but keep the code: set `enabled: false`.
 * Preview outside the window: add ?snow=on to the URL. ?snow=off forces it off.
 */
export const SNOW_CONFIG = {
  enabled: true,
  /** [month, day], every year, inclusive. Nothing runs outside it. */
  window: { from: [12, 1], to: [12, 31] },
  /** The one element the snow piles up on (top edge). Needs a solid background. */
  pileTarget: "[data-snow-pile]",
  /** 1 = about 60 flakes on desktop, 30 on a phone. */
  density: 1,
  /** 1 = flakes fall 20 to 50 px per second. */
  speed: 1,
  /** px; about half after 30 s, nearly all after a minute. */
  maxPile: 26,
  colors: {
    light: { flake: "#8A93A0", pile: "#FDFDFB", edge: "rgba(26,24,37,.22)", grain: "rgba(26,24,37,.07)" },
    dark: { flake: "#E8E8E6", pile: "#EEF1EF", edge: "", grain: "rgba(90,90,100,.18)" },
  },
  ball: {
    maxDiameter: 24, // px
    gravity: 1700, // px/s²
    maxThrow: 1800, // px/s
    pullRadius: 150, // px: flakes this close to a held ball drift into it
    mouseHoldMs: 130, // a press shorter than this is a plain click, no snowball
    touchHoldMs: 220, // long-press on touch, so normal scrolling still works
    touchSlop: 10, // px of finger movement that cancels the long-press
  },
  storageKey: "snow",
} as const;

export type SnowPalette = (typeof SNOW_CONFIG.colors)[keyof typeof SNOW_CONFIG.colors];

/** Is the date inside SNOW_CONFIG.window? Handles a window that wraps the new year. */
export function isInSnowWindow(date: Date): boolean {
  const now = (date.getMonth() + 1) * 100 + date.getDate();
  const a = SNOW_CONFIG.window.from[0] * 100 + SNOW_CONFIG.window.from[1];
  const b = SNOW_CONFIG.window.to[0] * 100 + SNOW_CONFIG.window.to[1];
  return a <= b ? now >= a && now <= b : now >= a || now <= b;
}

/** "on" / "off" from ?snow=…, or null. */
export function snowUrlOverride(): "on" | "off" | null {
  const v = new URLSearchParams(window.location.search).get("snow");
  return v === "on" || v === "off" ? v : null;
}
