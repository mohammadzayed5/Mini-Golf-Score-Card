// Persistence + scoring helpers for Daily and Arcade. No React.

import { getItem, setItem } from '../lib/capacitorStorage.js';
import { localDateKey, addDaysToKey, dateFromKey } from './random.js';

const DAILY_KEY = 'miniGolfGame:daily:v1';
const ARCADE_KEY = 'miniGolfGame:arcade:v1';

export const DAILY_HOLES = 3;
export const ARCADE_HOLES = 9;

const emptyDaily = () => ({
  streak: 0,
  bestStreak: 0,
  lastCompletedDate: null,
  played: 0,
  results: {}, // { [date]: { scores: [], pars: [] } }, last ~30 days
  progress: null, // { date, scores: [] } for a run that's under way
});

export async function loadDaily() {
  try {
    const v = await getItem(DAILY_KEY);
    return { ...emptyDaily(), ...(v || {}) };
  } catch {
    return emptyDaily();
  }
}

export async function saveDaily(state) {
  await setItem(DAILY_KEY, state);
}

/** Streak as it stands today: it's broken if the last finish was before yesterday. */
export function currentStreak(state, today = localDateKey()) {
  if (!state.lastCompletedDate) return 0;
  if (state.lastCompletedDate === today || state.lastCompletedDate === addDaysToKey(today, -1)) return state.streak;
  return 0;
}

export function saveProgress(state, date, scores) {
  return { ...state, progress: { date, scores: scores.slice() } };
}

export function recordDailyResult(state, date, scores, pars) {
  if (state.results[date]) return state; // already counted
  const continues = state.lastCompletedDate === addDaysToKey(date, -1);
  const streak = continues ? state.streak + 1 : 1;
  const results = { ...state.results, [date]: { scores: scores.slice(), pars: pars.slice() } };
  // keep the last 30 entries
  const keys = Object.keys(results).sort();
  while (keys.length > 30) delete results[keys.shift()];
  return {
    ...state,
    streak,
    bestStreak: Math.max(state.bestStreak, streak),
    lastCompletedDate: date,
    played: state.played + 1,
    results,
    progress: null,
  };
}

export async function loadArcade() {
  try {
    const v = await getItem(ARCADE_KEY);
    return { best: null, runs: 0, ...(v || {}) };
  } catch {
    return { best: null, runs: 0 };
  }
}

/** Saves the run and returns { state, isBest }. Best = lowest score vs par, ties to fewer strokes. */
export async function recordArcadeRun(scores, pars) {
  const state = await loadArcade();
  const strokes = sum(scores);
  const par = sum(pars);
  const toPar = strokes - par;
  const run = { strokes, par, toPar, date: localDateKey() };
  const isBest = !state.best || toPar < state.best.toPar || (toPar === state.best.toPar && strokes < state.best.strokes);
  const next = { runs: (state.runs || 0) + 1, best: isBest ? run : state.best };
  await setItem(ARCADE_KEY, next);
  return { state: next, isBest };
}

export function sum(a) {
  return a.reduce((s, v) => s + v, 0);
}

export function formatToPar(n) {
  if (n === 0) return 'E';
  return n > 0 ? `+${n}` : `${n}`;
}

export function scoreName(strokes, par) {
  if (strokes === 1) return 'Hole in one!';
  const d = strokes - par;
  if (d <= -3) return 'Albatross!';
  if (d === -2) return 'Eagle!';
  if (d === -1) return 'Birdie!';
  if (d === 0) return 'Par';
  if (d === 1) return 'Bogey';
  if (d === 2) return 'Double bogey';
  return `+${d}`;
}

export function scoreEmoji(strokes, par) {
  const d = strokes - par;
  if (d < 0) return '🟩';
  if (d === 0) return '🟨';
  if (d === 1) return '🟧';
  return '🟥';
}

export function shortDate(dateKey) {
  return dateFromKey(dateKey).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** e.g. "Mini Golf Daily · Dec 27 · 7 (-2) ⛳️🟩🟨🟩 minigolfscoretracker.com" */
export function buildShareText(dateKey, scores, pars) {
  const total = sum(scores);
  const toPar = total - sum(pars);
  const squares = scores.map((s, i) => scoreEmoji(s, pars[i])).join('');
  return `Mini Golf Daily · ${shortDate(dateKey)} · ${total} (${formatToPar(toPar)}) ⛳️${squares} minigolfscoretracker.com`;
}

/** Share sheet if available, else clipboard. Resolves 'shared' | 'copied' | 'cancelled' | 'failed'. */
export async function shareText(text) {
  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({ text });
      return 'shared';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
      // fall through to copy
    }
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch {
    /* try the old way */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok ? 'copied' : 'failed';
  } catch {
    return 'failed';
  }
}

export function msUntilLocalMidnight(now = new Date()) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next - now;
}

export function formatCountdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
