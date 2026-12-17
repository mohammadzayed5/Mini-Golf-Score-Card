import { useEffect, useState} from 'react'
import { useParams, useNavigate} from 'react-router-dom'
import {guestApiFetch} from '../lib/guestApi'
import { getGuestData } from '../lib/storage'
import { setSessionItem } from '../lib/capacitorStorage'
import { sameName, applyGameEdit, firstOpenHole } from '../lib/gameEdit'
import EditGameSheet from '../components/EditGameSheet'
import { getActiveGame, setActiveGame, clearActiveGame } from '../lib/activeGame'


export default function Play() {
    //Read ":id" param from URL (ex: /play/1 -> id = 1")
    const { id } = useParams()

    //Back navigation helper
    const navigate = useNavigate()

    //Local state to hold loaded game and possible error text
    const [game, setGame] = useState(null)
    const [error, setError] = useState('')
    const [hole, setHole] = useState(1); //1-based
    const [showLeaderboard, setShowLeaderboard] = useState(false);
    const [showEdit, setShowEdit] = useState(false); //add/remove players, change holes
    const [failedScores, setFailedScores] = useState([]); //scores that didn't reach the API

    useEffect(() => {
        //Small check to avoid setting state after unmount
        let stopped = false;
        const load = async () => {
            setError(''); //clear Errors before trying
            try{
                //Get api/games/:id to fetch the game details from Flask
                const res = await guestApiFetch(`/api/games/${id}`);

                if(!res.ok) {
                  //Deleted or not ours: stop reopening it on every launch
                  if (res.status === 404 || res.status === 403) {
                    const active = await getActiveGame();
                    if (active && String(active.id) === String(id)) await clearActiveGame();
                  }
                  throw new Error(`HTTP ${res.status}`);
                }

                const data = await res.json();
                if(!stopped) {
                  let loaded = data;

                  //For guest games, restore any scores saved in guest storage.
                  //Must go through getGuestData: on iOS guest data lives in
                  //Capacitor Preferences, not the WebView's sessionStorage.
                  if (data.id == null) {
                    const gamesData = await getGuestData('games');
                    const updatedGame = gamesData.find(g => g.id === null);
                    if (updatedGame && updatedGame.scores) {
                      loaded = {...data, scores: updatedGame.scores};
                    }
                  }
                  if (stopped) return;
                  setGame(loaded);

                  //Return to the hole they were on. With nothing remembered
                  //(new game, or resumed from History) go to the first hole
                  //that still needs a score.
                  //sessionStorage is gone after iOS closes the app, so fall back
                  //to the hole kept with the active game.
                  const active = await getActiveGame();
                  if (stopped) return;
                  const sameGame = active && String(active.id) === String(loaded.id);
                  let savedHole = parseInt(sessionStorage.getItem(`game_${id}_currentHole`), 10);
                  if (!Number.isFinite(savedHole) && sameGame) savedHole = parseInt(active.hole, 10);
                  const startHole = Number.isFinite(savedHole) ? savedHole : (firstOpenHole(loaded) ?? 1);
                  const clamped = Math.min(Math.max(1, startHole), loaded.holes ?? 18);
                  setHole(clamped);

                  //Remember this game so reopening the app brings it back.
                  //A finished game is not "in progress" any more.
                  if (loaded.finished_at) {
                    if (sameGame) clearActiveGame();
                  } else {
                    setActiveGame(loaded.id, clamped);
                  }
                }
            } catch(e) {
              console.error(e)
              if(!stopped) setError('Could not load game.');
        
            }
        };
        load();

        //Cleanup: if componenet unmounts, prevent state updates
        return () => { stopped = true };
    } , [id]);
    //Helper for score
    const setScore = async (player, hole1, value) => {
      if (!game) return;
      const hi = hole1 - 1;

      setGame(g => ({
        ...g,
        scores: {
          ...g.scores,
          [player]: g.scores[player].map((v, i) => (i === hi ? value : v)), 
        },
      }));
    // persist to API only for logged-in games (guest games have id === null)
    if (game.id !== null) {
      try {
        const res = await guestApiFetch(`/api/games/${game.id}/score`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ player, hole: hole1, score: value }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (e) {
        console.error(e);
        // Queue for retry (latest value per player+hole wins); UI stays usable.
        setFailedScores(q => [
          ...q.filter(f => !(f.player === player && f.hole === hole1)),
          { player, hole: hole1, score: value },
        ]);
      }
    } else {
      // Guest games persist to local guest storage via guestApiFetch
      try {
        await guestApiFetch(`/api/games/null/score`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ player, hole: hole1, score: value }),
        });
      } catch (e) {
        console.error('Guest score save error:', e);
      }
    }
  };

  const retryFailedScores = async () => {
    const queue = failedScores;
    setFailedScores([]);
    const stillFailed = [];
    for (const entry of queue) {
      try {
        const res = await guestApiFetch(`/api/games/${game.id}/score`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(entry),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        stillFailed.push(entry);
      }
    }
    if (stillFailed.length > 0) setFailedScores(q => [...stillFailed, ...q]);
  };

  const bump = (player, delta) => {
    const curr = game?.scores?.[player]?.[hole - 1];
    const before = typeof curr === 'number' ? curr : 0;
    const next = Math.max(0, before + delta);
    setScore(player, hole, next);
  };

  //Save a mid-game change to the players or the hole count. Existing scores
  //are kept. Throws if it could not be stored so the sheet can say so.
  const saveGameEdit = async ({ players, holes }) => {
    const body = {};
    if (players) body.players = players;
    if (holes) body.holes = holes;
    //Signed-in games go to PATCH /api/games/:id; guest games (id null) are
    //updated in local guest storage by guestApiFetch.
    const res = await guestApiFetch(`/api/games/${game.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const next = applyGameEdit(game, { players, holes });
    //Apply to the latest state so score taps made meanwhile are not lost
    setGame(g => applyGameEdit(g, { players, holes }));
    //Drop queued retries for players or holes that no longer exist
    setFailedScores(q => q.filter(f => next.players.includes(f.player) && f.hole <= next.holes));
    if (hole > next.holes) {
      rememberHole(next.holes);
    }
    setShowEdit(false);
    if (players) rememberNewPlayers(players.filter(p => !game.players.includes(p)));
  };

  //Someone added mid-game should also show up in the saved Players list next
  //time. Best effort in the background: the game itself is already saved.
  const rememberNewPlayers = async (names) => {
    if (names.length === 0) return;
    try {
      const res = await guestApiFetch('/api/players');
      if (!res.ok) return;
      const known = await res.json();
      for (const name of names) {
        if (known.some(k => sameName(k.name, name))) continue;
        await guestApiFetch('/api/players', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
      }
    } catch (e) {
      console.warn('Could not save new players to the list:', e);
    }
  };
  //Show a hole and remember it, both for this session and across app restarts
  const rememberHole = (newHole) => {
    setHole(newHole);
    sessionStorage.setItem(`game_${id}_currentHole`, newHole);
    if (game && !game.finished_at) setActiveGame(game.id, newHole);
  };
  const prevHole = () => rememberHole(Math.max(1, hole - 1));
  const nextHole = () => rememberHole(Math.min(game?.holes ?? 18, hole + 1));
  const lastHole = game?.holes ?? 18;
    //Render an error view if loading failed
    if (!game && !error) {
        return (
          <main className="page">
            <button className="secondary" onClick={() => navigate(-1)}>← Back</button>
            <p>Loading game...</p>
          </main>
        );
      }
// If there is a game, reder the basic info (Scores will go here later)

      if(error) {
        return (
          <main className="page">
            <button className="secondary" onClick={() => navigate(-1)}>← Back</button>
            <p className="error">{error}</p>
          </main>
        )
      }

      return (
        <main className="page play">
          {/* Non-blocking banner when score saves fail (network hiccup etc.) */}
          {failedScores.length > 0 && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.75rem',
                padding: '0.6rem 0.9rem',
                marginBottom: '0.75rem',
                borderRadius: '12px',
                background: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid rgba(239, 68, 68, 0.45)',
                color: 'var(--text)',
                fontSize: '0.875rem',
              }}
            >
              <span style={{ flex: 1 }}>
                {failedScores.length === 1
                  ? '1 score didn’t save.'
                  : `${failedScores.length} scores didn’t save.`}
              </span>
              <button
                onClick={retryFailedScores}
                style={{
                  padding: '0.35rem 0.9rem',
                  borderRadius: '999px',
                  border: '1px solid var(--mint)',
                  background: 'transparent',
                  color: 'var(--mint)',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Retry
              </button>
              <button
                onClick={() => setFailedScores([])}
                aria-label="Dismiss"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text)',
                  opacity: 0.6,
                  fontSize: '1.25rem',
                  cursor: 'pointer',
                  padding: '0 0.25rem',
                }}
              >
                ×
              </button>
            </div>
          )}

          {/* Header: Previous | Hole X | game name | Next */}
          <header className="holebar">
            <button className="holebtn" onClick={prevHole} disabled={hole === 1} aria-label="Previous hole">← Previous</button>
            <div className="holecenter">
              <div className="holelabel">Hole</div>
              <div className="holenumber">{hole}</div>
            </div>
            <button className="holebtn right" onClick={nextHole} disabled= {hole === lastHole} aria-label="Next hole">Next →</button>
            <div className="coursename">
              <span aria-label="Round name">{game.name} · {lastHole} holes</span>
              <button className="editgame-btn" onClick={() => setShowEdit(true)}>
                Players &amp; holes
              </button>
            </div>
          </header>
    
          {/* Player cards */}
          <section className="play-list">
            {game.players.map((p) => {
              const s = game.scores[p]?.[hole - 1];
              const holeScore = typeof s === 'number' ? s : 0;
              const totalAll = (game.scores[p] ?? []).reduce(
                (sum, v) => sum + (typeof v === 'number' ? v : 0),
                0
              );
              return (
                <article className="play-card" key={p}>
                  <div className="play-info">
                    <div className="play-name">{p}</div>
                    <div className="play-score">Score: {totalAll}</div>
                  </div>
    
                  <div className="play-controls" aria-label={`Adjust score for ${p}`}>
                    <button className="pill round" onClick={() => bump(p, -1)} aria-label={`Decrease ${p}'s score`}>−</button>
                    {/* Display only: tapping this used to wipe the score to 0 */}
                    <div className="pill round score-value" aria-label={`${p}'s score on this hole`}>
                      {holeScore}
                    </div>
                    <button className="pill round" onClick={() => bump(p, +1)} aria-label={`Increase ${p}'s score`}>+</button>
                  </div>
                </article>
              );
            })}
          </section>
    
          {/* Bottom CTA buttons */}
          <div className="leaderboard-cta-wrap">
            {/* Always show View Leaderboard button */}
            <button
              className="leaderboard-cta secondary"
              onClick={() => setShowLeaderboard(true)}
              style={{
                background: 'linear-gradient(135deg, rgba(94, 234, 212, 0.15), rgba(20, 184, 166, 0.15))',
                border: '2px solid var(--mint)',
                color: 'var(--mint)',
                marginBottom: hole === lastHole ? '0.75rem' : '0'
              }}
            >
              📊 View Leaderboard
            </button>

            {/*Only show Finish Game on the last hole*/}
            {hole === lastHole && (
              <button
                className="leaderboard-cta"
                onClick={async () => {
                  //The round is over; stop offering to resume it
                  await clearActiveGame();
                  if (game?.id === null) {
                    // Back up guest game data in cross-platform session storage
                    // (survives iOS WebView restarts) before navigating.
                    await setSessionItem('guestGameData', game);
                    navigate('/results/guest', { state: { gameData: game } });
                  } else {
                    // Logged-in game - use normal route
                    navigate(`/results/${game.id}`);
                  }
                }}
              >
                Finish Game
              </button>
            )}
          </div>

          {showEdit && (
            <EditGameSheet game={game} onSave={saveGameEdit} onClose={() => setShowEdit(false)} />
          )}

          {/* Leaderboard Modal */}
          {showLeaderboard && (
            <div
              style={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                background: 'rgba(0, 0, 0, 0.85)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 1000,
                padding: '1rem',
                backdropFilter: 'blur(8px)'
              }}
              onClick={() => setShowLeaderboard(false)}
            >
              <div
                style={{
                  background: 'var(--bg)',
                  borderRadius: '20px',
                  padding: '2rem',
                  maxWidth: '500px',
                  width: '100%',
                  maxHeight: '80vh',
                  overflowY: 'auto',
                  boxShadow: '0 20px 60px rgba(0, 0, 0, 0.5)',
                  border: '2px solid rgba(94, 234, 212, 0.3)'
                }}
                onClick={(e) => e.stopPropagation()}
              >
                {/* Header */}
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '1.5rem'
                }}>
                  <h2 style={{
                    margin: 0,
                    fontSize: '1.75rem',
                    background: 'linear-gradient(135deg, #5eead4, #14b8a6)',
                    WebkitBackgroundClip: 'text',
                    WebkitTextFillColor: 'transparent',
                    fontWeight: 'bold'
                  }}>
                    🏆 Live Leaderboard
                  </h2>
                  <button
                    onClick={() => setShowLeaderboard(false)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      fontSize: '2rem',
                      cursor: 'pointer',
                      color: 'var(--text)',
                      opacity: 0.6,
                      padding: 0,
                      width: '40px',
                      height: '40px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}
                    aria-label="Close leaderboard"
                  >
                    ×
                  </button>
                </div>

                {/* Game Info */}
                <div style={{
                  background: 'rgba(94, 234, 212, 0.1)',
                  padding: '1rem',
                  borderRadius: '12px',
                  marginBottom: '1.5rem',
                  textAlign: 'center'
                }}>
                  <p style={{
                    margin: 0,
                    color: 'var(--text)',
                    opacity: 0.8,
                    fontSize: '0.875rem'
                  }}>
                    {game.name} • Through Hole {hole} of {lastHole}
                  </p>
                </div>

                {/* Standings */}
                <div style={{ display: 'grid', gap: '0.75rem' }}>
                  {game.players
                    .map(player => {
                      const scores = game.scores[player] ?? [];
                      const total = scores.reduce(
                        (sum, v) => sum + (typeof v === 'number' ? v : 0),
                        0
                      );
                      const scoredHoles = scores.filter((v, idx) => idx < hole && typeof v === 'number').length;
                      return { player, total, scoredHoles };
                    })
                    .sort((a, b) => a.total - b.total)
                    .map((data, idx) => {
                      const isLeader = idx === 0;
                      return (
                        <div
                          key={data.player}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '1rem',
                            padding: '1rem 1.25rem',
                            background: isLeader
                              ? 'linear-gradient(135deg, rgba(251, 191, 36, 0.15), rgba(245, 158, 11, 0.15))'
                              : 'rgba(100, 116, 139, 0.08)',
                            borderRadius: '12px',
                            border: isLeader ? '2px solid #f59e0b' : '2px solid transparent',
                            transition: 'all 0.2s ease'
                          }}
                        >
                          {/* Position */}
                          <div style={{
                            fontSize: '1.5rem',
                            fontWeight: 'bold',
                            color: isLeader ? '#f59e0b' : 'var(--mint)',
                            minWidth: '40px',
                            textAlign: 'center'
                          }}>
                            {isLeader ? '🥇' : `${idx + 1}.`}
                          </div>

                          {/* Player Info */}
                          <div style={{ flex: 1 }}>
                            <div style={{
                              fontSize: '1.125rem',
                              fontWeight: isLeader ? 'bold' : '600',
                              color: 'var(--text)',
                              marginBottom: '0.25rem'
                            }}>
                              {data.player}
                            </div>
                            <div style={{
                              fontSize: '0.75rem',
                              color: 'var(--text)',
                              opacity: 0.6
                            }}>
                              {data.scoredHoles} of {hole} holes scored
                            </div>
                          </div>

                          {/* Score */}
                          <div style={{
                            fontSize: '1.75rem',
                            fontWeight: 'bold',
                            color: isLeader ? '#f59e0b' : 'var(--mint)',
                            minWidth: '60px',
                            textAlign: 'right'
                          }}>
                            {data.total}
                          </div>
                        </div>
                      );
                    })}
                </div>

                {/* Close Button */}
                <button
                  onClick={() => setShowLeaderboard(false)}
                  className="cta"
                  style={{
                    width: '100%',
                    marginTop: '1.5rem',
                    padding: '1rem'
                  }}
                >
                  Continue Playing
                </button>
              </div>
            </div>
          )}
        </main>
      );
    }