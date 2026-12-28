#This file creates/fetches games here using database (store.py)
#Data storage is in store.py


from flask import Blueprint, request, jsonify
from store import (create_game, list_games, get_game, update_game, get_player, set_score,
                   update_player_wins, delete_game, decrement_player_wins, mark_game_finished,
                   ensure_share_code, clear_share_code, get_game_id_by_share_code,
                   normalize_share_code, finished_within, set_leaderboard_opt_in)
from jwt_utils import optional_token
from rate_limits import limiter, SHARED_READ_LIMITS, SHARED_WRITE_LIMITS, SHARE_CREATE_LIMITS
from places import parse_place_id, parse_place_name


bp = Blueprint("games", __name__)

# Highest score a single hole accepts. 0 is allowed (users asked for it).
MAX_HOLE_SCORE = 99

# How long joiners can still read a finished shared game (to show results).
# Scoring through the code stops the moment the host finishes.
SHARED_RESULTS_HOURS = 24


class ScoreError(ValueError):
    pass


def _parse_score(value):
    """None clears a hole. Otherwise an integer 0..MAX_HOLE_SCORE.

    0 is a real score and is kept; an empty hole is None. Booleans and
    fractions are rejected rather than silently converted.
    """
    if value is None:
        return None
    if isinstance(value, bool):
        raise ScoreError("Score must be a whole number")
    if isinstance(value, float):
        if not value.is_integer():
            raise ScoreError("Score must be a whole number")
        value = int(value)
    if isinstance(value, str):
        text = value.strip()
        if text == "":
            return None
        if not text.isdigit():
            raise ScoreError("Score must be a whole number")
        value = int(text)
    if not isinstance(value, int):
        raise ScoreError("Score must be a whole number")
    if not (0 <= value <= MAX_HOLE_SCORE):
        raise ScoreError(f"Score must be between 0 and {MAX_HOLE_SCORE}")
    return value


def _hole_scores(scores) -> list[int]:
    # 0 counts; None (not played yet) does not. bool is an int subclass, skip it.
    return [v for v in (scores or []) if isinstance(v, int) and not isinstance(v, bool)]


def _standings(game: dict):
    """Totals, ranked lowest first, and the winners (ties share the win).

    A player with no scores at all can't win: their total of 0 means "not
    played", not "a perfect round". If nobody has a score there is no winner.
    """
    rows = []
    for player in game.get("players", []):
        vals = _hole_scores(game.get("scores", {}).get(player))
        rows.append({"player": player, "total": sum(vals), "holes_scored": len(vals)})
    rows.sort(key=lambda r: (r["holes_scored"] == 0, r["total"]))
    eligible = [r for r in rows if r["holes_scored"] > 0]
    best = eligible[0]["total"] if eligible else None
    winners = [r["player"] for r in eligible if r["total"] == best]
    return rows, winners, best


def _public_game(game: dict) -> dict:
    """A game as anyone holding its join code may see it: no owner id."""
    out = {k: v for k, v in game.items() if k != "user_id"}
    out["shared"] = True
    return out

def _parse_players(value) -> list[str]:
    #Accepts list, string, None, returns a cleaned list of non-empty names
    if value is None:
        return []
    if isinstance(value,list):
        raw = value
    elif isinstance(value, str):
        raw = value.split(",")
    else:
        raw = [value]


    # Clean + de-dup (preserve order)
    seen = set()
    cleaned = []
    for p in raw:
        name = str(p).strip()
        if name and name not in seen:
            seen.add(name)
            cleaned.append(name)
    return cleaned


def _names_from_ids(ids) -> list[str]:
    #Convert a list of player ids (as ints or string) into a list of player NAMES
    #Looks up data from players.PLAYERS
    #Build a quick lookup dict id->name from current players list.
    names, seen = [], set()
    for v in (ids or []):
        try:
            pid = int(v)
        except (TypeError, ValueError):
            #skip values that aren't valid input
            continue
        #Map ids -> names, skipping unknown ids.
        p = get_player(pid)
        if p:
            n = p["name"]
            if n not in seen:
                seen.add(n)
                names.append(n)
    return names



@bp.post("/games")
@optional_token
def post_game(current_user):
    """POST /api/games - Create a new game"""
    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    holes = data.get("holes", None)

    #Players can come either as list or as a CSV string
    #Option A: explicit names (list or CSV string)
    players = _parse_players(data.get("players", data.get("players_csv")))

    #Option B: ids-> names (only if no names provided)
    if not players and "playerIds" in data:
        players = _names_from_ids(data.get("playerIds"))

    #Validate inputs
    errors = {}
    if not name:
        errors["name"] = "Game name is required."
    try:
        holes = int(holes)
        if not (1 <= holes <= 36):
            errors["holes"] = "Holes must be between 1 and 36."
    except (TypeError, ValueError):
        errors["holes"] = "Holes must be an integer between 1 and 36."

    # Optional real course (from the Courses map / player select)
    place_id = place_name = None
    if data.get("place_id") not in (None, ""):
        place_id = parse_place_id(data.get("place_id"))
        if not place_id:
            errors["place_id"] = "Invalid place id."
        else:
            place_name = parse_place_name(data.get("place_name"))

    if errors:
        return jsonify({"errors": errors}), 400

    if current_user:
        # Logged in - save to database
        user_id = current_user['user_id']
        game = create_game(name=name, holes=holes, players=players, user_id=user_id,
                           place_id=place_id, place_name=place_name)
        return jsonify(game), 201
    else:
        # Guest mode - return mock game (frontend handles storage)
        scores = {player: [None] * holes for player in players}
        return jsonify({
            "id": None,
            "name": name,
            "holes": holes,
            "players": players,
            "scores": scores,
            "user_id": None,
            "created_at": None,
            "place_id": place_id,
            "place_name": place_name,
        }), 201

@bp.get("/games")
@optional_token
def get_games(current_user):
    """GET /api/games - List all games for current user"""
    if current_user:
        # Logged in - return their games
        user_id = current_user['user_id']
        return jsonify(list_games(user_id=user_id))
    else:
        # Guest mode - return empty list (frontend handles guest data)
        return jsonify([])

@bp.get("/games/<int:game_id>")
@optional_token
def get_games_by_id(current_user, game_id: int):
    """GET /api/games/<id> - Get a single game (owner only)"""
    if not current_user:
        # Guest games never live in the DB; the frontend serves them locally.
        return jsonify(error="Not found"), 404
    game = get_game(game_id, current_user['user_id'])
    if not game:
        return jsonify(error="Not found"), 404
    return jsonify(game)


@bp.patch("/games/<int:game_id>")
@optional_token
def patch_game(current_user, game_id: int):
    """PATCH /api/games/<id> - Update a game"""
    data = request.get_json(silent=True) or {}
    name = data.get("name", None)
    holes = data.get("holes", None)
    players = None
    if "players" in data or "players_csv" in data:
        players = _parse_players(data.get("players", data.get("players_csv")))

    # Validate holes if given
    if holes is not None:
        try:
            holes = int(holes)
            if not (1 <= holes <= 36):
                return jsonify({"errors": {"holes": "Holes must be 1..36"}}), 400
        except (TypeError, ValueError):
            return jsonify({"errors": {"holes": "Holes must be an integer"}}), 400

    if current_user:
        # Logged in - update in database (owner only)
        game = update_game(game_id, name=name, holes=holes, players=players,
                           user_id=current_user['user_id'])
        if not game:
            return jsonify({"error": "Not found"}), 404
        return jsonify(game)
    else:
        # Guest mode - return success (frontend handles updates)
        return jsonify({"success": True}), 200

@bp.patch("/games/<int:game_id>/score")
@optional_token
def patch_score(current_user, game_id: int):
    """PATCH /api/games/<id>/score - Update a score for a player"""
    data = request.get_json(silent=True) or {}
    player = data.get("player")
    hole = data.get("hole")            # 1-based
    try:
        score = _parse_score(data.get("score", None))   # null clears; 0 is a score
    except ScoreError as e:
        return jsonify({"errors": {"score": str(e)}}), 400
    try:
        hi = int(hole) - 1
    except (TypeError, ValueError):
        return jsonify({"errors": {"hole": "Hole must be an integer 1..N"}}), 400

    if current_user:
        # Logged in - update in database (owner only)
        updated = set_score(game_id, player, hi, score, user_id=current_user['user_id'])
        if not updated:
            return jsonify({"error": "Invalid game/player/hole"}), 400
        return jsonify(updated)
    else:
        # Guest mode - return success (frontend handles scoring)
        return jsonify({"success": True}), 200

@bp.post("/games/<int:game_id>/finish")
@optional_token
def finish_game(current_user, game_id: int):
    """POST /api/games/<id>/finish - Finish a game and record wins (owner only)"""
    if not current_user:
        # Guest games never live in the DB; the frontend computes guest results locally.
        return jsonify({"success": True}), 200

    user_id = current_user['user_id']
    game = get_game(game_id, user_id)
    if not game:
        return jsonify({"error": "Game not found"}), 404

    #Calculate winners (same logic as Results.jsx / lib/scoring.js)
    totals, winners, best_score = _standings(game)
    if not totals:
        return jsonify({"error": "No players found"}), 400

    # Award wins only the first time a game is finished. The results page
    # calls this on every visit, including visits from History. Finishing
    # also ends the shared scorecard: its join code stops accepting scores.
    if mark_game_finished(game_id, user_id):
        for winner in winners:
            update_player_wins(winner, user_id)

    return jsonify({
        "winners": winners,
        "best_score": best_score,
        "final_standings": totals
    })

@bp.delete("/games/<int:game_id>")
@optional_token
def delete_game_route(current_user, game_id: int):
    """DELETE /api/games/<id> - Delete a game and update win counts (owner only)"""
    if not current_user:
        # Guest mode - return success (frontend handles deletion)
        return '', 204

    user_id = current_user['user_id']

    # Get the game first (ownership-scoped) to calculate winners
    game = get_game(game_id, user_id)
    if not game:
        return jsonify({"error": "Game not found"}), 404

    # Only a finished game has had a win counted, so only then take one back
    if game.get("finished_at"):
        _totals, winners, _best = _standings(game)
        for winner in winners:
            decrement_player_wins(winner, user_id)

    # Delete the game
    if delete_game(game_id, user_id):
        return '', 204
    else:
        return jsonify({"error": "Failed to delete game"}), 500

# --- Live shared scorecard ----------------------------------------------------
# The host (signed in, owns the game) creates a 6-character join code. Anyone
# with the code can read the live scorecard and enter scores, no account
# needed. The code stops working for scoring once the game is finished, and
# entirely once the game is deleted or the host stops sharing.

@bp.post("/games/<int:game_id>/share")
@limiter.limit(SHARE_CREATE_LIMITS)
@optional_token
def share_game(current_user, game_id: int):
    """POST /api/games/<id>/share - Get (or create) the join code. Owner only."""
    if not current_user:
        return jsonify({"error": "Sign in to play together."}), 401
    game = get_game(game_id, current_user['user_id'])
    if not game:
        return jsonify({"error": "Not found"}), 404
    if game.get("finished_at"):
        return jsonify({"error": "This game is finished."}), 409
    code = ensure_share_code(game_id, current_user['user_id'])
    if not code:
        return jsonify({"error": "Not found"}), 404
    return jsonify({"code": code, "game_id": game_id})


@bp.delete("/games/<int:game_id>/share")
@limiter.limit(SHARE_CREATE_LIMITS)
@optional_token
def unshare_game(current_user, game_id: int):
    """DELETE /api/games/<id>/share - Stop sharing; the old code stops working."""
    if not current_user:
        return jsonify({"error": "Not found"}), 404
    if not clear_share_code(game_id, current_user['user_id']):
        return jsonify({"error": "Not found"}), 404
    return '', 204


def _shared_game_or_error(code):
    """Resolve a join code. Returns (game, None) for a live game, or
    (None, (response, status)) for unknown/finished codes."""
    clean = normalize_share_code(code)
    game_id = get_game_id_by_share_code(clean) if clean else None
    game = get_game(game_id) if game_id else None
    if not game:
        return None, (jsonify({"error": "not_found",
                               "message": "That code doesn't match a game in progress."}), 404)
    if game.get("finished_at"):
        # Finished: no more scoring, but joiners can still read the final
        # card for a while so "See results" works on their phone.
        if finished_within(game, SHARED_RESULTS_HOURS):
            return None, (jsonify({"error": "finished",
                                   "message": "This game is finished.",
                                   "game": _public_game(game)}), 410)
        return None, (jsonify({"error": "not_found",
                               "message": "That code doesn't match a game in progress."}), 404)
    return game, None


@bp.get("/shared/<code>")
@limiter.limit(SHARED_READ_LIMITS)
def get_shared_game(code):
    """GET /api/shared/<code> - The live scorecard. Polled every few seconds."""
    game, err = _shared_game_or_error(code)
    if err:
        return err
    return jsonify(_public_game(game))


@bp.patch("/shared/<code>/score")
@limiter.limit(SHARED_WRITE_LIMITS)
def patch_shared_score(code):
    """PATCH /api/shared/<code>/score - {player, hole (1-based), score|null}"""
    game, err = _shared_game_or_error(code)
    if err:
        return err
    data = request.get_json(silent=True) or {}
    try:
        score = _parse_score(data.get("score", None))
    except ScoreError as e:
        return jsonify({"errors": {"score": str(e)}}), 400
    try:
        hi = int(data.get("hole")) - 1
    except (TypeError, ValueError):
        return jsonify({"errors": {"hole": "Hole must be an integer 1..N"}}), 400

    updated = set_score(game["id"], data.get("player"), hi, score)
    if not updated:
        return jsonify({"error": "Invalid player/hole"}), 400
    return jsonify(_public_game(updated))


# --- Course leaderboard opt-in --------------------------------------------------

@bp.patch("/games/<int:game_id>/leaderboard")
@optional_token
def patch_leaderboard_opt_in(current_user, game_id: int):
    """PATCH /api/games/<id>/leaderboard - {opt_in: bool}. Owner only.

    Player names are free text, so a game is never on a course leaderboard
    unless the host ticked "Post scores to the course leaderboard".
    """
    if not current_user:
        return jsonify({"error": "Sign in to post to the leaderboard."}), 401
    data = request.get_json(silent=True) or {}
    opt_in = data.get("opt_in")
    if not isinstance(opt_in, bool):
        return jsonify({"errors": {"opt_in": "opt_in must be true or false"}}), 400
    game = get_game(game_id, current_user['user_id'])
    if not game:
        return jsonify({"error": "Not found"}), 404
    if opt_in and not game.get("place_id"):
        return jsonify({"error": "This game isn't linked to a course."}), 400
    updated = set_leaderboard_opt_in(game_id, current_user['user_id'], opt_in)
    return jsonify(updated)
