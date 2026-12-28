// Nearby mini golf courses from OpenStreetMap.
//
// Data comes from two free public services, each with a usage policy we have
// to respect:
//   - Overpass API (course data):  https://wiki.openstreetmap.org/wiki/Overpass_API
//   - Nominatim (city/ZIP search): https://operations.osmfoundation.org/policies/nominatim/
// So: one request at a time, at most one per ~1.1s, searches only on submit
// (never as-you-type), and every answer cached in memory and in device
// storage for a day. Callers must show "© OpenStreetMap contributors".

import { Capacitor } from '@capacitor/core';
import { getItem, setItem } from './capacitorStorage';

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
export const SEARCH_RADIUS_M = 25000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_KEY = 'osm_cache_v1';
const MAX_CACHE_ENTRIES = 12;
const MIN_GAP_MS = 1100;

// --- Cache: memory first, then device storage (capacitorStorage) ----------
const memory = new Map();
let stored = null; // lazily loaded { [key]: { t, data } }

async function loadStored() {
    if (stored) return stored;
    try {
        stored = (await getItem(CACHE_KEY)) || {};
    } catch {
        stored = {};
    }
    return stored;
}

async function cacheGet(key) {
    const now = Date.now();
    const hit = memory.get(key);
    if (hit && now - hit.t < DAY_MS) return hit.data;
    const all = await loadStored();
    const entry = all[key];
    if (entry && now - entry.t < DAY_MS) {
        memory.set(key, entry);
        return entry.data;
    }
    return undefined;
}

async function cachePut(key, data) {
    const entry = { t: Date.now(), data };
    memory.set(key, entry);
    const all = await loadStored();
    all[key] = entry;
    // Drop expired entries and keep only the newest few so storage stays small.
    const now = Date.now();
    const keep = Object.entries(all)
        .filter(([, v]) => v && now - v.t < DAY_MS)
        .sort((a, b) => b[1].t - a[1].t)
        .slice(0, MAX_CACHE_ENTRIES);
    stored = Object.fromEntries(keep);
    try {
        await setItem(CACHE_KEY, stored);
    } catch {
        // storage full or unavailable: memory cache still works
    }
}

// --- Polite request gate: serial, spaced out ------------------------------
let chain = Promise.resolve();
let lastRequestAt = 0;

function politeFetch(url, init) {
    const run = async () => {
        const wait = lastRequestAt + MIN_GAP_MS - Date.now();
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
        lastRequestAt = Date.now();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        try {
            return await fetch(url, { ...init, signal: controller.signal });
        } finally {
            clearTimeout(timer);
        }
    };
    const result = chain.then(run, run);
    chain = result.catch(() => {});
    return result;
}

// ~1 km grid so tiny GPS jitter reuses the same cached answer.
const round2 = (n) => Math.round(n * 100) / 100;

// --- Overpass: mini golf courses around a point ---------------------------
export async function fetchNearbyCourses(lat, lon) {
    const clat = round2(lat);
    const clon = round2(lon);
    const key = `courses:${clat},${clon}`;
    const cached = await cacheGet(key);
    if (cached) return cached;

    const query =
        `[out:json][timeout:25];` +
        `nwr["leisure"="miniature_golf"](around:${SEARCH_RADIUS_M},${clat},${clon});` +
        `out center tags;`;
    const res = await politeFetch(OVERPASS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
    });
    if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
    const json = await res.json();
    const courses = (json.elements || [])
        .map(toCourse)
        .filter(Boolean);
    await cachePut(key, courses);
    return courses;
}

function toCourse(el) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (lat == null || lon == null) return null;
    const tags = el.tags || {};
    return {
        place_id: `osm:${el.type}/${el.id}`,
        name: tags.name || tags['name:en'] || '',
        lat,
        lon,
        tags,
    };
}

// --- Nominatim: city / ZIP to a center point ------------------------------
export async function geocodePlace(text) {
    const q = text.trim();
    if (!q) return null;
    const key = `geo:${q.toLowerCase()}`;
    const cached = await cacheGet(key);
    if (cached !== undefined) return cached;

    const params = new URLSearchParams({ q, format: 'jsonv2', limit: '1', addressdetails: '0' });
    const res = await politeFetch(`${NOMINATIM_URL}?${params}`, {
        headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
    const list = await res.json();
    const hit = list?.[0];
    const result = hit
        ? { lat: Number(hit.lat), lon: Number(hit.lon), label: hit.display_name }
        : null;
    await cachePut(key, result);
    return result;
}

// --- Device location ------------------------------------------------------
// On iOS/Android use @capacitor/geolocation (native CoreLocation prompt, no
// extra WebView prompt). On the web, or if the plugin isn't synced into the
// native project yet, fall back to navigator.geolocation.
export async function getDeviceLocation() {
    if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Geolocation')) {
        const { Geolocation } = await import('@capacitor/geolocation');
        const pos = await Geolocation.getCurrentPosition({
            enableHighAccuracy: false,
            timeout: 12000,
            maximumAge: 10 * 60 * 1000,
        });
        return { lat: pos.coords.latitude, lon: pos.coords.longitude };
    }
    if (!('geolocation' in navigator)) throw new Error('unavailable');
    return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
            (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
            (err) => reject(err),
            { enableHighAccuracy: false, timeout: 12000, maximumAge: 10 * 60 * 1000 },
        );
    });
}

// --- Helpers for display --------------------------------------------------
export function distanceKm(a, b) {
    const R = 6371;
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLon = ((b.lon - a.lon) * Math.PI) / 180;
    const s =
        Math.sin(dLat / 2) ** 2 +
        Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
}

export function formatDistance(km) {
    const mi = km * 0.621371;
    return mi < 0.1 ? 'nearby' : `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
}

export function courseName(c) {
    return c.name || 'Mini golf course';
}

export function formatAddress(tags = {}) {
    const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');
    const line1 = street || tags['addr:place'] || '';
    const region = [tags['addr:state'], tags['addr:postcode']].filter(Boolean).join(' ');
    const line2 = [tags['addr:city'], region].filter(Boolean).join(', ');
    const full = tags['addr:full'];
    const out = [line1, line2].filter(Boolean).join(', ');
    return out || full || '';
}

export function holesFromTags(tags = {}) {
    const n = parseInt(tags.holes, 10);
    return Number.isInteger(n) && n >= 1 && n <= 36 ? n : null;
}

export function websiteFromTags(tags = {}) {
    const raw = tags.website || tags['contact:website'] || tags.url;
    if (!raw) return null;
    return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}

export function phoneFromTags(tags = {}) {
    const raw = tags.phone || tags['contact:phone'];
    return raw ? raw.split(';')[0].trim() : null;
}

export function directionsUrl(c) {
    const ll = `${c.lat},${c.lon}`;
    const label = encodeURIComponent(courseName(c));
    const platform = Capacitor.getPlatform();
    const isAppleDevice =
        platform === 'ios' ||
        /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (platform === 'ios') return `maps://?daddr=${ll}&q=${label}`;
    if (isAppleDevice) return `https://maps.apple.com/?daddr=${ll}&q=${label}`;
    return `https://www.google.com/maps/dir/?api=1&destination=${ll}`;
}

// A rough "is this place in my time zone?" check, so "Open now" isn't shown
// for a city searched on the other side of the country. Solar offset from
// longitude vs. the device's offset, within two hours.
export function likelySameTimeZone(lon) {
    const deviceOffsetMin = -new Date().getTimezoneOffset();
    const solarOffsetMin = (lon / 15) * 60;
    return Math.abs(deviceOffsetMin - solarOffsetMin) <= 120;
}
