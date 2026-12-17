// The game currently being played, so it can be reopened after the app is
// closed. Lives in persistent storage (Capacitor Preferences on iOS): the
// WebView's sessionStorage is wiped when iOS kills the app.
import { getItem, setItem, removeItem } from './capacitorStorage';

const KEY = 'activeGame';

// { id, hole } — id is the game id, or null for a guest game.
export async function getActiveGame() {
  const value = await getItem(KEY);
  return value && 'id' in value ? value : null;
}

export async function setActiveGame(id, hole) {
  await setItem(KEY, { id, hole });
}

export async function clearActiveGame() {
  await removeItem(KEY);
}

export function playPath(active) {
  return `/play/${active.id ?? 'null'}`;
}
