"""Course places: ratings and leaderboards for real mini golf courses.

A place is a real course from OpenStreetMap, identified by a string id such as
"osm:node/123456" (the Courses map sends it with POST /api/games). Nothing
here needs an account:

  GET  /api/places/<place_id>/summary      rating average/count, plus my_rating
  POST /api/places/<place_id>/rating       {stars 1-5, place_name, device_id}
  GET  /api/places/<place_id>/leaderboard  ?period=week|all&holes=N

Leaderboard design
------------------
Only finished games whose host opted in (games.leaderboard_opt_in = 1) are
used, and only player rounds where every hole has a score. Totals are only
comparable for the same number of holes, so the leaderboard is per hole
count: the response lists the hole counts that have rounds
(`available_holes`) and ranks one of them (`holes`). Pass ?holes=N to pick;
by default it's the hole count with the most rounds (ties go to the larger
count, usually the full course). Top 20, lowest total first; equal totals are
ordered by who got there first. Only player names, totals and dates are
returned.
"""
import re

from flask import Blueprint, request, jsonify

from jwt_utils import optional_token
from rate_limits import limiter, PLACE_READ_LIMITS, PLACE_RATING_LIMITS
from store import place_summary, upsert_place_rating, place_leaderboard_rows, place_display_name

bp = Blueprint("places", __name__)

LEADERBOARD_SIZE = 20

# osm:node/123, osm:way/456 ... and leave room for other providers later.
_PLACE_ID_RE = re.compile(r"^[A-Za-z0-9_.\-]{1,20}:[A-Za-z0-9_.:/\-]{1,100}$")
_DEVICE_ID_RE = re.compile(r"^[A-Za-z0-9_\-]{8,64}$")


def parse_place_id(value) -> str | None:
    text = str(value or "").strip()
    return text if _PLACE_ID_RE.match(text) else None


def parse_place_name(value) -> str | None:
    text = " ".join(str(value or "").split())
    return text[:120] or None


def _parse_device_id(value) -> str | None:
    text = str(value or "").strip()
    return text if _DEVICE_ID_RE.match(text) else None


def _bad_place():
    return jsonify({"errors": {"place_id": "Invalid place id."}}), 400


@bp.get("/places/<path:place_id>/summary")
@limiter.limit(PLACE_READ_LIMITS)
@optional_token
def get_place_summary(current_user, place_id):
    pid = parse_place_id(place_id)
    if not pid:
        return _bad_place()
    user_id = current_user["user_id"] if current_user else None
    # Guests may pass ?device_id= to see the stars they gave from this device.
    device_id = None if user_id else _parse_device_id(request.args.get("device_id"))
    return jsonify(place_summary(pid, user_id=user_id, device_id=device_id))


@bp.post("/places/<path:place_id>/rating")
@limiter.limit(PLACE_RATING_LIMITS)
@optional_token
def post_place_rating(current_user, place_id):
    pid = parse_place_id(place_id)
    if not pid:
        return _bad_place()
    data = request.get_json(silent=True) or {}
    stars = data.get("stars")
    if isinstance(stars, bool) or not isinstance(stars, int) or not (1 <= stars <= 5):
        return jsonify({"errors": {"stars": "Stars must be a whole number from 1 to 5."}}), 400

    user_id = current_user["user_id"] if current_user else None
    device_id = None
    if user_id is None:
        device_id = _parse_device_id(data.get("device_id"))
        if not device_id:
            return jsonify({"errors": {"device_id": "A device id is required to rate as a guest."}}), 400

    upsert_place_rating(pid, stars, place_name=parse_place_name(data.get("place_name")),
                        user_id=user_id, device_id=device_id)
    return jsonify(place_summary(pid, user_id=user_id, device_id=device_id))


def build_leaderboard(pid: str, period: str, holes: int | None) -> dict:
    """Shared by the route below and the connector (mcp_tools.py)."""
    rows = place_leaderboard_rows(pid, period)

    counts: dict[int, int] = {}
    for r in rows:
        counts[r["holes"]] = counts.get(r["holes"], 0) + 1
    if holes is None and counts:
        holes = max(counts, key=lambda h: (counts[h], h))

    entries = sorted(
        (r for r in rows if r["holes"] == holes),
        key=lambda r: (r["total"], r["played_at"] or ""),
    )[:LEADERBOARD_SIZE]

    return {
        "place_id": pid,
        "place_name": place_display_name(pid),
        "period": period,
        "holes": holes,
        "available_holes": sorted(counts),
        "entries": entries,
    }


@bp.get("/places/<path:place_id>/leaderboard")
@limiter.limit(PLACE_READ_LIMITS)
def get_place_leaderboard(place_id):
    pid = parse_place_id(place_id)
    if not pid:
        return _bad_place()
    period = request.args.get("period", "all")
    if period not in ("week", "all"):
        return jsonify({"errors": {"period": "period must be week or all"}}), 400

    holes = request.args.get("holes")
    try:
        holes = int(holes) if holes not in (None, "") else None
    except ValueError:
        return jsonify({"errors": {"holes": "holes must be a number"}}), 400
    return jsonify(build_leaderboard(pid, period, holes))
