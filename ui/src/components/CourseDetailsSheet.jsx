// Bottom sheet with one OSM course's details: address, hours, contact,
// directions, community rating, leaderboard link and "Play here".
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import {
    courseName, formatAddress, holesFromTags, websiteFromTags, phoneFromTags,
    directionsUrl, likelySameTimeZone,
} from '../lib/osm';
import { formatOpeningHours, openStatus, formatMinutes } from '../lib/openingHours';
import './NearbyCourses.css';

// Ratings come from our API (GET /api/places/<place_id>/summary). Anyone can
// read them; a signed-in user's token adds my_rating. Fails quietly: no
// stars shown if the endpoint is missing or the API is asleep.
const summaryCache = new Map();
async function fetchPlaceSummary(placeId) {
    if (summaryCache.has(placeId)) return summaryCache.get(placeId);
    try {
        const res = await apiFetch(`/api/places/${encodeURIComponent(placeId)}/summary`, { timeout: 15000 });
        if (!res.ok) return null;
        const data = await res.json();
        if (data && typeof data === 'object') summaryCache.set(placeId, data);
        return data;
    } catch {
        return null;
    }
}

function Stars({ value }) {
    const full = Math.round(value * 2) / 2;
    return (
        <span className="mg-stars" aria-hidden>
            {[1, 2, 3, 4, 5].map(i => (
                <span key={i} className={i <= full ? 'on' : i - 0.5 === full ? 'half' : ''}>★</span>
            ))}
        </span>
    );
}

export default function CourseDetailsSheet({ course, trustLocalTime, distanceLabel, onClose }) {
    const navigate = useNavigate();
    const [summary, setSummary] = useState(null);
    const tags = course.tags || {};
    const name = courseName(course);
    const address = formatAddress(tags);
    const hoursRaw = tags.opening_hours;
    const hoursLines = formatOpeningHours(hoursRaw);
    const status = hoursRaw && (trustLocalTime || likelySameTimeZone(course.lon)) ? openStatus(hoursRaw) : null;
    const website = websiteFromTags(tags);
    const phone = phoneFromTags(tags);
    const holes = holesFromTags(tags);
    const directions = directionsUrl(course);

    useEffect(() => {
        let cancelled = false;
        setSummary(null);
        fetchPlaceSummary(course.place_id).then(s => { if (!cancelled) setSummary(s); });
        return () => { cancelled = true; };
    }, [course.place_id]);

    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const playHere = () => {
        navigate('/playerSelect', {
            state: {
                course: {
                    name,
                    holes: holes ?? 18,
                    place_id: course.place_id,
                    place_name: name,
                },
            },
        });
    };

    const ratingCount = Number(summary?.rating_count) || 0;
    const ratingAvg = Number(summary?.rating_avg) || 0;

    return createPortal(
        <div className="mg-sheet-backdrop" onClick={onClose}>
            <div
                className="mg-sheet"
                role="dialog"
                aria-modal="true"
                aria-label={name}
                onClick={(e) => e.stopPropagation()}
            >
                <div className="mg-sheet-grab" aria-hidden />
                <div className="mg-sheet-head">
                    <div>
                        <h2 className="mg-sheet-title">{name}</h2>
                        <div className="mg-sheet-sub">
                            {distanceLabel && <span>{distanceLabel}</span>}
                            {holes && <span>{holes} holes</span>}
                            {status && (
                                <span className={status.open ? 'mg-open' : 'mg-closed'}>
                                    {status.open
                                        ? (status.until != null ? `Open now · until ${formatMinutes(status.until)}` : 'Open now')
                                        : status.next != null
                                            ? `Closed · opens ${formatMinutes(status.next)}`
                                            : 'Closed now'}
                                </span>
                            )}
                        </div>
                    </div>
                    <button className="mg-sheet-close" onClick={onClose} aria-label="Close">×</button>
                </div>

                {summary && (
                    <div className="mg-rating">
                        {ratingCount > 0 ? (
                            <>
                                <Stars value={ratingAvg} />
                                <span className="mg-rating-num">{ratingAvg.toFixed(1)}</span>
                                <span className="mg-rating-count">({ratingCount} rating{ratingCount === 1 ? '' : 's'})</span>
                            </>
                        ) : (
                            <span className="mg-rating-count">No ratings yet</span>
                        )}
                        {summary.my_rating != null && (
                            <span className="mg-rating-mine">You rated {summary.my_rating}★</span>
                        )}
                    </div>
                )}

                <dl className="mg-facts">
                    {address && (<><dt>Address</dt><dd>{address}</dd></>)}
                    {hoursLines.length > 0 && (
                        <>
                            <dt>Hours</dt>
                            <dd>{hoursLines.map((l, i) => <div key={i}>{l}</div>)}</dd>
                        </>
                    )}
                    {phone && (<><dt>Phone</dt><dd><a href={`tel:${phone.replace(/[^\d+]/g, '')}`}>{phone}</a></dd></>)}
                    {website && (
                        <>
                            <dt>Website</dt>
                            <dd><a href={website} target="_blank" rel="noopener noreferrer">{website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</a></dd>
                        </>
                    )}
                    {!address && hoursLines.length === 0 && !phone && !website && (
                        <dd className="mg-muted">No address or hours listed on OpenStreetMap yet.</dd>
                    )}
                </dl>

                <div className="mg-sheet-actions">
                    <a
                        className="mg-btn ghost"
                        href={directions}
                        // maps:// is handed straight to the Maps app; only web links need a new tab
                        {...(directions.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                    >
                        Directions
                    </a>
                    <Link className="mg-btn ghost" to={`/course/${encodeURIComponent(course.place_id)}/leaderboard`}>
                        Leaderboard
                    </Link>
                </div>
                <button className="mg-btn primary mg-play" onClick={playHere}>⛳️ Play here</button>
            </div>
        </div>,
        document.body
    );
}
