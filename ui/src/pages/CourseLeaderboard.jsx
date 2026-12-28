import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { apiFetch, placePath } from '../lib/api';
import './shared.css';

// Wired as a splat route, /course/*, because React Router may decode the
// "%2F" in an encoded place id ("osm%3Anode%2F123") before matching, which
// would break a /course/:placeId/leaderboard pattern. The splat holds
// "<place id>/leaderboard", encoded or not; a :placeId param also works.
// A place id never contains "%" itself, so decoding when we see one is safe.
function readPlaceId(params) {
    let value = params.placeId ?? (params['*'] ?? '').replace(/\/leaderboard\/?$/, '');
    try {
        if (value.includes('%')) value = decodeURIComponent(value);
    } catch {
        // leave as-is
    }
    return value;
}

function formatDate(value) {
    if (!value) return '';
    // API timestamps are UTC "YYYY-MM-DD HH:MM:SS"
    const d = new Date(String(value).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Best rounds at one real course: /course/:placeId/leaderboard
 * Only games whose host chose "Post scores to the course leaderboard", and
 * only complete rounds. Totals are compared per hole count (9 vs 18 holes
 * etc.), so there's a hole-count picker when a course has more than one.
 */
export default function CourseLeaderboard() {
    const params = useParams();
    const placeId = readPlaceId(params);
    const navigate = useNavigate();
    const location = useLocation();

    const [period, setPeriod] = useState('week');
    const [holes, setHoles] = useState(null); // null = let the API pick
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let stop = false;
        (async () => {
            setLoading(true);
            setError('');
            try {
                const query = new URLSearchParams({ period });
                if (holes) query.set('holes', String(holes));
                const res = await apiFetch(placePath(placeId, `leaderboard?${query}`));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const body = await res.json();
                if (!stop) setData(body);
            } catch (e) {
                console.error(e);
                if (!stop) setError(navigator.onLine === false
                    ? 'You’re offline. Connect to see the leaderboard.'
                    : 'Could not load the leaderboard.');
            } finally {
                if (!stop) setLoading(false);
            }
        })();
        return () => { stop = true; };
    }, [placeId, period, holes]);

    const name = data?.place_name || location.state?.placeName || 'Course leaderboard';
    const entries = data?.entries ?? [];
    const available = data?.available_holes ?? [];

    return (
        <main className="page course-lb">
            <button className="secondary" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}>← Back</button>
            <h1 className="title course-lb-title">{name}</h1>
            <p className="course-lb-sub">Best rounds posted by players. Lower is better.</p>

            <div className="lb-tabs" role="tablist" aria-label="Time period">
                {[['week', 'This week'], ['all', 'All time']].map(([value, label]) => (
                    <button
                        key={value}
                        role="tab"
                        aria-selected={period === value}
                        className={`lb-tab ${period === value ? 'active' : ''}`}
                        onClick={() => setPeriod(value)}
                    >{label}</button>
                ))}
            </div>

            {available.length > 1 && (
                <div className="lb-holes" role="group" aria-label="Number of holes">
                    {available.map(h => (
                        <button
                            key={h}
                            className={`lb-chip ${data?.holes === h ? 'active' : ''}`}
                            aria-pressed={data?.holes === h}
                            onClick={() => setHoles(h)}
                        >{h} holes</button>
                    ))}
                </div>
            )}

            {error && <p className="error" role="alert">{error}</p>}
            {loading && !data && !error && <p className="course-lb-sub">Loading…</p>}

            {!error && data && entries.length === 0 && (
                <div className="lb-empty">
                    <p><strong>No rounds yet{period === 'week' ? ' this week' : ''}.</strong></p>
                    <p>Finish a game here and tick “Post scores to the course leaderboard” on the results screen.</p>
                </div>
            )}

            {!error && entries.length > 0 && (
                <>
                    {available.length <= 1 && data?.holes && (
                        <p className="course-lb-sub">{data.holes}-hole rounds</p>
                    )}
                    <ol className="lb-list">
                        {entries.map((e, i) => (
                            <li key={`${e.player_name}-${e.played_at}-${i}`} className={`lb-row ${i === 0 ? 'first' : ''}`}>
                                <span className="lb-rank">{i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : i + 1}</span>
                                <span className="lb-who">
                                    <span className="lb-name">{e.player_name}</span>
                                    <span className="lb-date">{formatDate(e.played_at)}</span>
                                </span>
                                <span className="lb-total">{e.total}</span>
                            </li>
                        ))}
                    </ol>
                </>
            )}
        </main>
    );
}
