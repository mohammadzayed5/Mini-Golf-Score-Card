// "Near me": real mini golf courses from OpenStreetMap around the user's
// location (or a searched city/ZIP), on a map and in a list.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CourseMap from './CourseMap';
import CourseDetailsSheet from './CourseDetailsSheet';
import {
    fetchNearbyCourses, geocodePlace, getDeviceLocation,
    distanceKm, formatDistance, courseName, formatAddress, holesFromTags,
} from '../lib/osm';
import './NearbyCourses.css';

// Survives switching tabs / pages for this app session so we don't re-ask
// for location or re-query every time the tab is opened.
let lastSession = null; // { center, userLocation, courses }

export default function NearbyCourses() {
    const [center, setCenter] = useState(lastSession?.center ?? null);
    const [userLocation, setUserLocation] = useState(lastSession?.userLocation ?? null);
    const [courses, setCourses] = useState(lastSession?.courses ?? []);
    const [status, setStatus] = useState(lastSession ? 'ready' : 'idle');
    // idle | locating | loading | ready | error | needSearch
    const [message, setMessage] = useState('');
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState(null);
    const [movedTo, setMovedTo] = useState(null);
    const [lastAttempt, setLastAttempt] = useState(null);
    // Locating doesn't block a search: the person can type a city while the
    // location prompt is still up (the newer request wins).
    const busy = status === 'loading';
    const reqId = useRef(0);

    const loadAround = useCallback(async (c) => {
        const id = ++reqId.current;
        setCenter(c);
        setMovedTo(null);
        setStatus('loading');
        setMessage('');
        setLastAttempt({ kind: 'courses', center: c });
        try {
            const found = await fetchNearbyCourses(c.lat, c.lon);
            if (id !== reqId.current) return;
            setCourses(found);
            setStatus('ready');
        } catch (e) {
            if (id !== reqId.current) return;
            console.warn('Overpass request failed:', e);
            setStatus('error');
            setMessage("Couldn't load courses from OpenStreetMap right now. It's a free public service and is sometimes busy.");
        }
    }, []);

    const locateMe = useCallback(async () => {
        setStatus('locating');
        setMessage('');
        setLastAttempt({ kind: 'locate' });
        const id = ++reqId.current;
        try {
            const loc = await getDeviceLocation();
            if (id !== reqId.current) return; // a search replaced this
            setUserLocation(loc);
            await loadAround({ ...loc, source: 'gps', label: 'Your location' });
        } catch (e) {
            if (id !== reqId.current) return;
            const denied = e?.code === 1 || /denied|permission/i.test(e?.message || '');
            setStatus('needSearch');
            setMessage(denied
                ? 'Location is turned off for this app. Search a city or ZIP code instead.'
                : "Couldn't get your location. Search a city or ZIP code instead.");
        }
    }, [loadAround]);

    const search = async (e) => {
        e.preventDefault();
        const q = query.trim();
        if (!q || busy) return;
        setStatus('loading');
        setMessage('');
        setLastAttempt({ kind: 'search', q });
        const id = ++reqId.current;
        try {
            const hit = await geocodePlace(q);
            if (id !== reqId.current) return;
            if (!hit) {
                setStatus(center ? 'ready' : 'needSearch');
                setMessage(`No place found for "${q}". Try a city and state, or a ZIP code.`);
                return;
            }
            await loadAround({ lat: hit.lat, lon: hit.lon, source: 'search', label: hit.label });
        } catch (err) {
            if (id !== reqId.current) return;
            console.warn('Nominatim request failed:', err);
            setStatus('error');
            setMessage("Couldn't search right now. Check your connection and try again.");
        }
    };

    const retry = () => {
        if (!lastAttempt) return locateMe();
        if (lastAttempt.kind === 'courses') return loadAround(lastAttempt.center);
        if (lastAttempt.kind === 'search') return search({ preventDefault() {} });
        return locateMe();
    };

    // First open of the tab: ask for location once (the user just chose
    // "Near me", so the prompt has context).
    useEffect(() => {
        if (!lastSession) locateMe();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (status === 'ready' && center) lastSession = { center, userLocation, courses };
    }, [status, center, userLocation, courses]);

    // Offer "Search this area" once the map has been panned well away.
    const onMoved = useCallback((c) => {
        setMovedTo(prev => {
            if (!center) return prev;
            return distanceKm(center, c) > 8 ? c : null;
        });
    }, [center]);

    const origin = userLocation || center;
    const sorted = useMemo(() => {
        if (!origin) return courses;
        return courses
            .map(c => ({ ...c, km: distanceKm(origin, c) }))
            .sort((a, b) => (a.name ? 0 : 1) - (b.name ? 0 : 1) || a.km - b.km);
    }, [courses, origin]);

    return (
        <section className="mg-nearby" aria-label="Mini golf courses near you">
            <form className="mg-search" onSubmit={search} role="search">
                <input
                    className="holes-custom"
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="City or ZIP code"
                    aria-label="Search a city or ZIP code"
                    autoComplete="off"
                    enterKeyHint="search"
                    maxLength={80}
                />
                <button type="submit" className="mg-btn primary" disabled={!query.trim() || busy}>Search</button>
            </form>
            <button type="button" className="mg-linkbtn" onClick={locateMe} disabled={busy || status === 'locating'}>
                ◎ Use my location
            </button>

            {status === 'locating' && <p className="hint">Finding your location…</p>}
            {status === 'loading' && <p className="hint">Looking for mini golf courses…</p>}
            {message && (
                <div className={status === 'error' ? 'mg-alert' : 'hint'} role={status === 'error' ? 'alert' : undefined}>
                    <span>{message}</span>
                    {status === 'error' && (
                        <button type="button" className="mg-btn ghost small" onClick={retry}>Try again</button>
                    )}
                </div>
            )}

            {center && (
                <>
                    {center.label && center.source === 'search' && (
                        <p className="mg-where">Near {center.label.split(',').slice(0, 3).join(',')}</p>
                    )}
                    <div className="mg-map-shell">
                        <CourseMap
                            center={center}
                            userLocation={userLocation}
                            courses={sorted}
                            selectedId={selected?.place_id}
                            onSelect={setSelected}
                            onMoved={onMoved}
                        />
                        {movedTo && !busy && (
                            <button
                                type="button"
                                className="mg-btn primary small mg-area-btn"
                                onClick={() => loadAround({ ...movedTo, source: 'search', label: '' })}
                            >
                                Search this area
                            </button>
                        )}
                    </div>
                </>
            )}

            {status === 'ready' && courses.length === 0 && (
                <p className="hint">No mini golf courses on OpenStreetMap within 15 miles. Try another city.</p>
            )}

            {sorted.length > 0 && (
                <>
                    <p className="mg-count">{sorted.length} course{sorted.length === 1 ? '' : 's'} within 15 miles</p>
                    <ul className="players-list mg-list">
                        {sorted.slice(0, 60).map(c => {
                            const addr = formatAddress(c.tags);
                            const holes = holesFromTags(c.tags);
                            return (
                                <li key={c.place_id}>
                                    <button type="button" className="player-card mg-row" onClick={() => setSelected(c)}>
                                        <div className="avatar mg-avatar" aria-hidden>⛳</div>
                                        <div className="player-meta">
                                            <div className="player-name">{courseName(c)}</div>
                                            <div className="player-stats">
                                                {[c.km != null ? formatDistance(c.km) : null, holes ? `${holes} holes` : null, addr]
                                                    .filter(Boolean).join(' · ')}
                                            </div>
                                        </div>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </>
            )}

            <p className="mg-osm-credit">
                Course data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>.
                Missing a course? Anyone can add it on OpenStreetMap.
            </p>

            {selected && (
                <CourseDetailsSheet
                    course={selected}
                    trustLocalTime={!!userLocation && distanceKm(userLocation, selected) < 150}
                    distanceLabel={selected.km != null ? formatDistance(selected.km) : null}
                    onClose={() => setSelected(null)}
                />
            )}
        </section>
    );
}
