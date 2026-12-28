import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch, getDeviceId, getToken, placePath } from '../lib/api';
import '../pages/shared.css';

/**
 * Results-page panel for a game played at a real course (game.place_id):
 *  - "Post scores to the course leaderboard" toggle (signed-in owner only)
 *  - "Rate this course" 1-5 stars (guests too, when online)
 *  - link to the course leaderboard
 *
 * props: game, canPost (signed-in owner's game), onGameChange(updatedGame)
 */
export default function CoursePanel({ game, canPost, onGameChange }) {
    const navigate = useNavigate();
    const placeId = game.place_id;
    const placeName = game.place_name || 'this course';

    const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
    const [summary, setSummary] = useState(null);
    const [hover, setHover] = useState(0);
    const [ratingBusy, setRatingBusy] = useState(false);
    const [ratingMsg, setRatingMsg] = useState('');
    const [optIn, setOptIn] = useState(!!game.leaderboard_opt_in);
    const [optBusy, setOptBusy] = useState(false);
    const [optMsg, setOptMsg] = useState('');

    useEffect(() => {
        const up = () => setOnline(true);
        const down = () => setOnline(false);
        window.addEventListener('online', up);
        window.addEventListener('offline', down);
        return () => {
            window.removeEventListener('online', up);
            window.removeEventListener('offline', down);
        };
    }, []);

    useEffect(() => { setOptIn(!!game.leaderboard_opt_in); }, [game.leaderboard_opt_in]);

    // Load the course's rating (and the stars this user/device already gave)
    useEffect(() => {
        if (!online || !placeId) return;
        let stop = false;
        (async () => {
            try {
                const token = await getToken();
                const query = token ? '' : `?device_id=${encodeURIComponent(await getDeviceId())}`;
                const res = await apiFetch(placePath(placeId, `summary${query}`), { timeout: 15000 });
                if (!res.ok) return;
                const data = await res.json();
                if (!stop) setSummary(data);
            } catch {
                // Rating is a nice extra; the results page works without it
            }
        })();
        return () => { stop = true; };
    }, [placeId, online]);

    const rate = async (stars) => {
        if (ratingBusy || !online) return;
        setRatingBusy(true);
        setRatingMsg('');
        const before = summary;
        setSummary(s => ({ ...(s || {}), my_rating: stars })); // show the tap straight away
        try {
            const token = await getToken();
            const body = { stars, place_name: game.place_name || undefined };
            if (!token) body.device_id = await getDeviceId();
            const res = await apiFetch(placePath(placeId, 'rating'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                timeout: 15000,
            });
            if (!res.ok) throw new Error(res.status === 429 ? 'slow' : `HTTP ${res.status}`);
            setSummary(await res.json());
            setRatingMsg('Thanks for rating!');
        } catch (e) {
            setSummary(before);
            setRatingMsg(e.message === 'slow'
                ? 'Too many ratings at once. Try again in a minute.'
                : 'Could not save your rating. Check your connection.');
        } finally {
            setRatingBusy(false);
        }
    };

    const toggleOptIn = async (next) => {
        setOptBusy(true);
        setOptMsg('');
        setOptIn(next);
        try {
            const res = await apiFetch(`/api/games/${game.id}/leaderboard`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ opt_in: next }),
                timeout: 15000,
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const updated = await res.json();
            onGameChange?.(updated);
            setOptMsg(next ? 'Posted. Complete rounds now show on the course leaderboard.' : 'Removed from the course leaderboard.');
        } catch {
            setOptIn(!next);
            setOptMsg('Could not update. Check your connection and try again.');
        } finally {
            setOptBusy(false);
        }
    };

    const myStars = summary?.my_rating ?? 0;
    const shown = hover || myStars;

    return (
        <section className="course-panel" aria-label={`Course: ${placeName}`}>
            <div className="panel-title">AT {placeName.toUpperCase()}</div>

            {canPost && (
                <label className={`course-optin ${optBusy ? 'busy' : ''}`}>
                    <input
                        type="checkbox"
                        checked={optIn}
                        disabled={optBusy || !online}
                        onChange={(e) => toggleOptIn(e.target.checked)}
                    />
                    <span>
                        <strong>Post scores to the course leaderboard</strong>
                        <small>Shows each player’s name and total publicly for this course. Only players who scored every hole are listed.</small>
                    </span>
                </label>
            )}
            {optMsg && <p className="course-msg" role="status">{optMsg}</p>}

            <div className="course-rate">
                <div className="course-rate-label">
                    Rate this course
                    {summary?.rating_count > 0 && (
                        <span className="course-rate-avg">
                            ★ {summary.rating_avg.toFixed(1)} · {summary.rating_count} {summary.rating_count === 1 ? 'rating' : 'ratings'}
                        </span>
                    )}
                </div>
                {online ? (
                    <div className="stars" role="radiogroup" aria-label="Rate this course from 1 to 5 stars"
                        onMouseLeave={() => setHover(0)}>
                        {[1, 2, 3, 4, 5].map(n => (
                            <button
                                key={n}
                                type="button"
                                role="radio"
                                aria-checked={myStars === n}
                                aria-label={`${n} star${n === 1 ? '' : 's'}`}
                                className={`star ${n <= shown ? 'on' : ''}`}
                                disabled={ratingBusy}
                                onMouseEnter={() => setHover(n)}
                                onClick={() => rate(n)}
                            >★</button>
                        ))}
                    </div>
                ) : (
                    <p className="course-msg">Connect to the internet to rate this course.</p>
                )}
                {ratingMsg && <p className="course-msg" role="status">{ratingMsg}</p>}
            </div>

            <button
                type="button"
                className="cta course-lb-link"
                onClick={() => navigate(`/course/${encodeURIComponent(placeId)}/leaderboard`, { state: { placeName: game.place_name } })}
            >
                🏆 Course leaderboard
            </button>
        </section>
    );
}
