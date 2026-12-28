// The game currently being played, so it can be reopened after the app is
// closed. Lives in persistent storage (Capacitor Preferences on iOS): the
// WebView's sessionStorage is wiped when iOS kills the app.
import { getItem, setItem, removeItem } from './capacitorStorage';

const KEY = 'activeGame';

// { id, hole, code? } — id is the game id, or null for a guest game.
// `code` is set when this phone joined someone else's shared game with a
// join code; that game is reopened through /join/<code>, not /play/<id>.
export async function getActiveGame() {
  const value = await getItem(KEY);
  return value && 'id' in value ? value : null;
}

export async function setActiveGame(id, hole, { code } = {}) {
  await setItem(KEY, code ? { id, hole, code } : { id, hole });
}

export async function clearActiveGame() {
  await removeItem(KEY);
}

export function playPath(active) {
  if (active.code) return `/join/${active.code}`;
  return `/play/${active.id ?? 'null'}`;
}
