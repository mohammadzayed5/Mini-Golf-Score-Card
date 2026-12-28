// Counts games started and finished (PostHog, set up in index.html).
// Send only counts and yes/no answers: never player names, scores, course
// names or usernames. The privacy policy promises this.
const FINISH_KEY = 'finish_counted';

function send(event, props) {
  // Not set up on local dev servers, and may be blocked; never break a game.
  try { window.posthog?.capture?.(event, props); } catch { /* ignore */ }
}

export function trackGameStarted({ signedIn, holes, players, mapCourse }) {
  try { sessionStorage.removeItem(FINISH_KEY); } catch { /* ignore */ }
  send('game_started', { signed_in: signedIn, holes, player_count: players, map_course: mapCourse });
}

export function trackGameFinished(game) {
  if (game.finished_at) return; // an old game opened again
  const id = String(game.id);
  try {
    // Going back and pressing Finish again is still one game
    if (sessionStorage.getItem(FINISH_KEY) === id) return;
    sessionStorage.setItem(FINISH_KEY, id);
  } catch { /* ignore */ }
  const rows = Object.values(game.scores ?? {});
  const played = Array.from({ length: game.holes }, (_, h) => rows.some(r => r?.[h] != null));
  send('game_finished', {
    signed_in: game.id != null,
    holes: game.holes,
    holes_played: played.filter(Boolean).length,
    player_count: game.players.length,
    map_course: !!game.place_id,
    shared: !!game.share_code,
  });
}
