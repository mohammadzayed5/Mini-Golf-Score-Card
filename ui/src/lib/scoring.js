// Totals and winners, shared by Play, Results and guest storage so every
// screen (and the API's games._standings) agrees.
//
// A hole score of 0 is a real score. An empty hole is null/undefined and is
// not counted. A player with no scores at all can't win: their 0 means "not
// played yet", not "a perfect round".

export const isScore = (v) => typeof v === 'number' && Number.isFinite(v);

export function playerTotal(scores) {
  return (scores ?? []).reduce((sum, v) => sum + (isScore(v) ? v : 0), 0);
}

export function holesScored(scores) {
  return (scores ?? []).filter(isScore).length;
}

// [{ player, total, holesScored }] lowest total first; players with nothing
// scored go last.
export function rankPlayers(game) {
  return (game?.players ?? [])
    .map(player => {
      const scores = game.scores?.[player] ?? [];
      return { player, total: playerTotal(scores), holesScored: holesScored(scores) };
    })
    .sort((a, b) => (a.holesScored === 0) - (b.holesScored === 0) || a.total - b.total);
}

// Everyone tied for the lowest total among players who scored something.
export function winnersOf(ranked) {
  const eligible = ranked.filter(r => r.holesScored > 0);
  if (eligible.length === 0) return [];
  const best = eligible[0].total;
  return eligible.filter(r => r.total === best).map(r => r.player);
}
