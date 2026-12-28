"""Mini golf courses near a place, for the connector. Same free OpenStreetMap
services as the app's map (ui/src/lib/osm.js), under the same usage rules: one
request at a time, about a second apart, every answer kept for a day, and
"OpenStreetMap contributors" credited wherever results are shown.
"""
import json
import math
import os
import threading
import time

import requests

from database import get_db

GEOCODE_URL = "https://nominatim.openstreetmap.org/search"
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
# OpenStreetMap asks apps to say who they are. Set OSM_USER_AGENT on the
# server to the app's name and public website.
USER_AGENT = os.environ.get("OSM_USER_AGENT", "mini-golf-course-finder/1.0")
RADIUS_M = 25000
DAY = 24 * 60 * 60
MIN_GAP = 1.1

_lock = threading.Lock()
_last = 0.0


class SearchUnavailable(Exception):
    pass


def _polite(method, url, timeout, **kw):
    global _last
    # Don't let a queue of searches tie up every server thread.
    if not _lock.acquire(timeout=6):
        raise SearchUnavailable()
    try:
        wait = _last + MIN_GAP - time.time()
        if wait > 0:
            time.sleep(wait)
        _last = time.time()
        res = requests.request(method, url, timeout=timeout, headers={"User-Agent": USER_AGENT}, **kw)
        if res.status_code != 200:
            raise SearchUnavailable()
        return res.json()
    except (requests.RequestException, ValueError) as e:
        raise SearchUnavailable() from e
    finally:
        _lock.release()


def _cached(key, fetch):
    now = int(time.time())
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT data FROM osm_cache WHERE cache_key = ? AND fetched_at > ?", (key, now - DAY))
        row = cur.fetchone()
    if row:
        return json.loads(row[0])
    data = fetch()
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM osm_cache WHERE fetched_at <= ?", (now - DAY,))
        cur.execute("INSERT OR REPLACE INTO osm_cache (cache_key, data, fetched_at) VALUES (?, ?, ?)",
                    (key, json.dumps(data), now))
        conn.commit()
    return data


def find_place(text):
    def fetch():
        hits = _polite("GET", GEOCODE_URL, 7, params={"q": text, "format": "jsonv2", "limit": 1})
        if not hits:
            return None
        return {"lat": round(float(hits[0]["lat"]), 2), "lon": round(float(hits[0]["lon"]), 2),
                "label": hits[0].get("display_name")}
    return _cached("geo:" + text.lower(), fetch)


def _miles(lat1, lon1, lat2, lon2):
    a, b = math.radians(lat1), math.radians(lat2)
    h = (math.sin((b - a) / 2) ** 2
         + math.cos(a) * math.cos(b) * math.sin(math.radians(lon2 - lon1) / 2) ** 2)
    return 2 * 3958.8 * math.asin(math.sqrt(h))


def _course(el):
    tags = el.get("tags") or {}
    spot = el if "lat" in el else el.get("center") or {}
    if "lat" not in spot or "lon" not in spot:
        return None
    street = " ".join(filter(None, [tags.get("addr:housenumber"), tags.get("addr:street")]))
    region = " ".join(filter(None, [tags.get("addr:state"), tags.get("addr:postcode")]))
    address = ", ".join(filter(None, [street, tags.get("addr:city"), region])) or tags.get("addr:full")
    holes = tags.get("holes", "")
    return {
        "place_id": f"osm:{el['type']}/{el['id']}",
        "name": tags.get("name") or tags.get("name:en") or "Mini golf course",
        "lat": spot["lat"], "lon": spot["lon"], "address": address or None,
        "hours": tags.get("opening_hours"),
        "phone": tags.get("phone") or tags.get("contact:phone"),
        "website": tags.get("website") or tags.get("contact:website"),
        "holes": int(holes) if holes.isdigit() and 1 <= int(holes) <= 36 else None,
    }


def courses_near(lat, lon):
    """Every course within about 15 miles, nearest first."""
    def fetch():
        q = (f'[out:json][timeout:12];nwr["leisure"="miniature_golf"]'
             f'(around:{RADIUS_M},{lat},{lon});out center tags;')
        data = _polite("POST", OVERPASS_URL, 14, data={"data": q})
        # Overpass reports running out of time inside a 200 reply.
        if "error" in str(data.get("remark", "")).lower():
            raise SearchUnavailable()
        return [c for c in map(_course, data.get("elements") or []) if c]
    found = _cached(f"courses:{lat},{lon}", fetch)
    for c in found:
        c["miles"] = round(_miles(lat, lon, c["lat"], c["lon"]), 1)
    return sorted(found, key=lambda c: c["miles"])
