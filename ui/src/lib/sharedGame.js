// Helpers for live shared scorecards (join codes, links, merging polls).

// Same alphabet as the API (store.SHARE_CODE_ALPHABET): no 0/O, 1/I/L.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;

// How often every phone on a shared game refreshes the card.
export const POLL_MS = 3500;

// Upper-case and drop anything that can't be in a code. People type "o" for
// "0" and so on, but those are simply not in the alphabet, so they're dropped.
export function cleanCode(value) {
  return String(value ?? '')
    .toUpperCase()
    .split('')
    .filter(c => CODE_ALPHABET.includes(c))
    .join('')
    .slice(0, CODE_LENGTH);
}

export const isValidCode = (code) => cleanCode(code).length === CODE_LENGTH;

// Links must open the website, even when shared from the iOS app (whose
// origin is capacitor://localhost). On the web the React app lives under the
// router basename (/web on Netlify, see netlify.toml); local dev keeps its own
// origin and no basename.
export const WEB_APP_URL = 'https://minigolfscoretracker.com/web';
export function joinLink(code) {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const isNative = typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.();
  if (!isNative && /^https?:\/\//.test(origin)) {
    const basename = (import.meta.env.VITE_ROUTER_BASENAME || '').replace(/\/+$/, '');
    return `${origin}${basename}/join/${code}`;
  }
  return `${WEB_APP_URL}/join/${code}`;
}

export const cellKey = (player, hole1) => `${player}\u0000${hole1}`;

/**
 * Merge a freshly polled game into what's on screen.
 *
 * The server copy wins (it has everyone's taps, and any player/hole changes
 * the host made) except for cells this phone is still saving, or saved after
 * the poll request left: those keep the local value so a tap never flickers
 * back to an older number.
 *
 * pending: Map(cellKey -> { player, hole, value, doneAt })
 * pollStartedAt: Date.now() taken just before the poll request was sent.
 * Entries the server has definitely seen (saved before this poll started)
 * are removed from `pending`.
 */
export function mergePolledGame(incoming, pending, pollStartedAt) {
  const scores = {};
  for (const player of incoming.players ?? []) {
    scores[player] = [...(incoming.scores?.[player] ?? [])];
  }
  for (const [key, entry] of pending) {
    if (entry.doneAt && entry.doneAt < pollStartedAt) {
      pending.delete(key);
      continue;
    }
    const row = scores[entry.player];
    if (row && entry.hole >= 1 && entry.hole <= row.length) {
      row[entry.hole - 1] = entry.value;
    }
  }
  return { ...incoming, scores };
}
