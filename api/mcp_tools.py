"""The connector's tools. Every function takes the signed-in user first and
only touches games, players and courses with that user's id. Nothing here can
see passwords, delete an account, or post names to a public leaderboard.

Tools that finish, delete or erase something answer in two steps: the first
call changes nothing and returns a summary with a confirm_code; the second
call, with the same arguments and the code, does it.
"""
import hashlib
import hmac
import json
import time
from datetime import date, datetime, timedelta, timezone

import store
from games import MAX_HOLE_SCORE, _standings
from jwt_utils import SECRET_KEY
from osm_search import SearchUnavailable, courses_near, find_place
from places import build_leaderboard, parse_place_id, parse_place_name

MAX_HOLES = 36
MAX_PLAYERS = 20
MAX_NAME = 60


class ToolError(Exception):
    """A message for the assistant to act on or show."""


# --- Reading arguments -------------------------------------------------------

def _int(args, key, low, high, default=None):
    v = args.get(key)
    if v is None:
        if default is None:
            raise ToolError(f"{key} is required.")
        return default
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    if isinstance(v, bool) or not isinstance(v, int) or not low <= v <= high:
        raise ToolError(f"{key} must be a whole number from {low} to {high}.")
    return v


def _text(args, key, limit=MAX_NAME, required=False):
    v = args.get(key)
    if v is not None and not isinstance(v, str):
        raise ToolError(f"{key} must be text.")
    v = " ".join((v or "").split())
    if required and not v:
        raise ToolError(f"{key} is required.")
    if len(v) > limit:
        raise ToolError(f"{key} can be at most {limit} characters.")
    return v or None


def _names(args, key):
    raw = args.get(key) or []
    if not isinstance(raw, list):
        raise ToolError(f"{key} must be a list of names.")
    out = [_text({key: n}, key, required=True) for n in raw]
    if len({n.casefold() for n in out}) != len(out):
        raise ToolError(f"{key} has the same name twice. Give each player a different name.")
    return out


def _score(v, where):
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    if isinstance(v, bool) or not isinstance(v, int) or not 0 <= v <= MAX_HOLE_SCORE:
        raise ToolError(f"{where}: a score must be a whole number from 0 to {MAX_HOLE_SCORE}, "
                        "or null for no score.")
    return v


def _place(args, required=False):
    v = args.get("place_id")
    if v is None and not required:
        return None
    pid = parse_place_id(v)
    if not pid:
        raise ToolError("place_id isn't valid. Get one from find_courses_near.")
    return pid


def _game(user, args):
    game = store.get_game(_int(args, "game_id", 1, 2**53), user["user_id"])
    if not game:
        raise ToolError("There is no game with that id in this account. Use list_games to find it.")
    return game


def _pick(names, asked):
    """The stored spelling of a player's name, ignoring capitals."""
    exact = [n for n in names if n == asked]
    loose = exact or [n for n in names if n.casefold() == asked.casefold()]
    return loose[0] if len(loose) == 1 else None


def _player_in(game, asked):
    name = _pick(game["players"], asked)
    if not name:
        raise ToolError(f"{asked} isn't in this game. The players are {', '.join(game['players'])}.")
    return name


# --- Confirming --------------------------------------------------------------

def _confirm(user, tool, args, summary):
    """None once the person has agreed, else the "ask first" answer. The code
    is tied to the person, the tool, the arguments and the summary they saw, so
    if the game changes in between they are asked again. Lasts 10-20 minutes."""
    plain = {k: v for k, v in args.items() if k != "confirm_code"}
    window = int(time.time() // 600)

    def code(w):
        text = json.dumps([user["user_id"], tool, plain, summary, w], sort_keys=True)
        return hmac.new(("connector-confirm:" + SECRET_KEY).encode(), text.encode(),
                        hashlib.sha256).hexdigest()[:20]

    given = args.get("confirm_code")
    if isinstance(given, str) and given.isascii() and any(
            hmac.compare_digest(given, code(w)) for w in (window, window - 1)):
        return None
    return {
        "needs_confirmation": True, "changed_nothing": True, "summary": summary,
        "confirm_code": code(window),
        "next_step": "Show the person this summary. Only if they agree, call this tool again "
                     "with exactly the same arguments plus this confirm_code.",
    }


# --- Shaping answers ---------------------------------------------------------

def _played(scores):
    return [s for s in scores if s is not None]


def _day(game):
    return str(game.get("created_at") or "")[:10]


def _brief(game):
    rows, winners, _ = _standings(game)
    done = bool(game.get("finished_at"))
    return {
        "game_id": game["id"], "name": game["name"], "course": game.get("place_name"),
        "date": _day(game), "holes": game["holes"], "status": "finished" if done else "in progress",
        "winners" if done else "leading": winners,
        "players": [{"player": r["player"], "total": r["total"] if r["holes_scored"] else None,
                     "holes_scored": r["holes_scored"]} for r in rows],
    }


def _card(game):
    out = _brief(game)
    out["place_id"] = game.get("place_id")
    out["scores"] = game["scores"]
    out["holes_without_a_score"] = {
        p: gaps for p in game["players"]
        if (gaps := [h + 1 for h, s in enumerate(game["scores"][p]) if s is None])}
    if game.get("share_code") and not game.get("finished_at"):
        out["share_code"] = game["share_code"]
    return out


def _totals_text(game):
    rows, _, _ = _standings(game)
    return ", ".join(f"{r['player']} {r['total'] if r['holes_scored'] else 'no scores'}" for r in rows)


def _winners_text(game):
    _, winners, _ = _standings(game)
    if not winners:
        return "Nobody has a score, so there is no winner."
    return f"{' and '.join(winners)} {'win' if len(winners) == 1 else 'tie'}" + ("s." if len(winners) == 1 else ".")


def _move_wins(user, before, after):
    """A finished game changed: keep the win counts right."""
    old, new = _standings(before)[1], _standings(after)[1]
    for p in old:
        if p not in new:
            store.decrement_player_wins(p, user["user_id"])
    for p in new:
        if p not in old:
            store.update_player_wins(p, user["user_id"])


def _use_known_names(user, names):
    """Reuse the spelling on the Players tab ("sam" -> "Sam") and add anyone
    new there, as the app does before a game."""
    known = [p["name"] for p in store.list_players(user["user_id"])]
    out, added = [], []
    for n in names:
        match = _pick(known, n)
        if not match:
            if not any(k.casefold() == n.casefold() for k in known):
                added.append(n)
            match = n
        out.append(match)
    return out, added


def _add_players(user, added):
    for n in added:
        store.create_player(n, user_id=user["user_id"])


# --- Reading -----------------------------------------------------------------

def get_overview(user, args):
    games = store.list_games(user["user_id"])
    live = [g for g in games if not g.get("finished_at")]
    done = sorted((g for g in games if g.get("finished_at")), key=lambda g: str(g["created_at"]))
    players = sorted(store.list_players(user["user_id"]), key=lambda p: -p["wins"])
    return {
        "username": user["username"],
        "today_utc": datetime.now(timezone.utc).date().isoformat(),
        "games_total": len(games), "games_finished": len(done), "games_in_progress": len(live),
        "in_progress": [_brief(g) for g in live[-5:][::-1]],
        "last_finished": _brief(done[-1]) if done else None,
        "most_wins": [{"player": p["name"], "wins": p["wins"]} for p in players[:5] if p["wins"]],
        "players": len(players), "saved_courses": len(store.list_courses(user["user_id"])),
    }


def _filter_games(user, args, finished_only=False):
    games = store.list_games(user["user_id"])
    status = "finished" if finished_only else args.get("status") or "all"
    if status not in ("all", "finished", "in_progress"):
        raise ToolError("status must be all, finished or in_progress.")
    if status != "all":
        games = [g for g in games if bool(g.get("finished_at")) == (status == "finished")]
    course = _text(args, "course", 120)
    if course:
        c = course.casefold()
        games = [g for g in games if c in f"{g['name']} {g.get('place_name') or ''}".casefold()]
    player = _text(args, "player")
    if player:
        games = [g for g in games if any(p.casefold() == player.casefold() for p in g["players"])]
    return sorted(games, key=lambda g: (str(g["created_at"]), g["id"]), reverse=True)


def list_games(user, args):
    limit, offset = _int(args, "limit", 1, 50, 10), _int(args, "offset", 0, 10**6, 0)
    games = _filter_games(user, args)
    return {"total_matching": len(games), "games": [_brief(g) for g in games[offset:offset + limit]]}


def get_scorecard(user, args):
    return _card(_game(user, args))


def _rounds(games, wanted=None):
    """Player name (lowercased) -> their rounds, newest first."""
    out = {}
    for g in games:
        _, winners, _ = _standings(g)
        for p in g["players"]:
            played = _played(g["scores"][p])
            if played and (wanted is None or p.casefold() == wanted):
                out.setdefault(p.casefold(), []).append({
                    "player": p, "game": g, "total": sum(played), "holes": len(played),
                    "full": len(played) == g["holes"], "won": p in winners, "scores": g["scores"][p]})
    return out


def _average(rounds):
    holes = sum(r["holes"] for r in rounds)
    return round(sum(r["total"] for r in rounds) / holes, 2) if holes else None


def _round_info(r):
    g = r["game"]
    return {"player": r["player"], "total": r["total"], "holes": g["holes"], "game_id": g["id"],
            "game": g["name"], "date": _day(g)}


def _best_rounds(rounds):
    """The lowest full round for each game length; totals over different
    numbers of holes can't be compared."""
    best = {}
    for r in rounds:
        if r["full"] and (r["game"]["holes"] not in best or r["total"] <= best[r["game"]["holes"]]["total"]):
            best[r["game"]["holes"]] = r
    return [_round_info(best[h]) for h in sorted(best)]


def get_player_stats(user, args):
    asked = _text(args, "player")
    rounds = _rounds(_filter_games(user, {}, finished_only=True), asked and asked.casefold())
    saved = store.list_players(user["user_id"])
    names = {k: v[0]["player"] for k, v in rounds.items()}
    for p in saved:
        if not asked or p["name"].casefold() == asked.casefold():
            names.setdefault(p["name"].casefold(), p["name"])
    if asked and not names:
        raise ToolError(f"There is no player called {asked} in this account.")
    wins = {}
    for p in saved:
        wins[p["name"].casefold()] = wins.get(p["name"].casefold(), 0) + p["wins"]
    out = []
    for k, name in names.items():
        rs = rounds.get(k, [])
        out.append({"player": name, "wins": wins.get(k, 0), "finished_games": len(rs),
                    "average_per_hole": _average(rs),
                    "holes_in_one": sum(r["scores"].count(1) for r in rs), "best_rounds": _best_rounds(rs)})
    out.sort(key=lambda p: (-p["wins"], p["average_per_hole"] or 999))
    return {"players": out[:50], "total_players": len(out),
            "note": "wins is the count on the app's Players tab. It can include games since deleted "
                    "or be missing games that were never finished."}


def compare_players(user, args):
    a, b = _text(args, "player_a", required=True), _text(args, "player_b", required=True)
    if a.casefold() == b.casefold():
        raise ToolError("Give two different players.")
    rounds = _rounds(_filter_games(user, {}, finished_only=True))
    for n in (a, b):
        if n.casefold() not in rounds:
            raise ToolError(f"{n} has no finished games in this account.")
    of_b = {r["game"]["id"]: r for r in rounds[b.casefold()]}
    pairs = [(ra, of_b[ra["game"]["id"]]) for ra in rounds[a.casefold()] if ra["game"]["id"] in of_b]
    fair = [(x, y) for x, y in pairs if x["full"] and y["full"]]
    na, nb = rounds[a.casefold()][0]["player"], rounds[b.casefold()][0]["player"]

    def row(x, y):
        return {"game_id": x["game"]["id"], "game": x["game"]["name"], "date": _day(x["game"]),
                "holes": x["game"]["holes"], na: x["total"], nb: y["total"],
                "difference": abs(x["total"] - y["total"])}
    return {
        "player_a": na, "player_b": nb, "games_together": len(pairs), "games_compared": len(fair),
        "a_ahead": sum(x["total"] < y["total"] for x, y in fair),
        "b_ahead": sum(y["total"] < x["total"] for x, y in fair),
        "ties": sum(x["total"] == y["total"] for x, y in fair),
        "a_average_per_hole": _average([x for x, _ in pairs]),
        "b_average_per_hole": _average([y for _, y in pairs]),
        "closest_games": [row(x, y) for x, y in sorted(fair, key=lambda p: abs(p[0]["total"] - p[1]["total"]))[:3]],
        "latest_games": [row(x, y) for x, y in fair[:5]],
        "note": "Head to head: who had the lower total of these two, whoever else played. Only "
                "finished games where both have a score on every hole are compared.",
    }


def get_records(user, args):
    games = _filter_games(user, args, finished_only=True)
    player = _text(args, "player")
    rounds = _rounds(games, player and player.casefold())
    if not rounds:
        raise ToolError("There are no finished games that match, so there are no records yet.")
    every = [r for rs in rounds.values() for r in rs]
    aces = sorted(((rs[0]["player"], sum(r["scores"].count(1) for r in rs)) for rs in rounds.values()),
                  key=lambda x: -x[1])

    holes = {}   # course -> hole -> scores
    names = {}
    for r in every:
        g = r["game"]
        key = (g.get("place_id") or g["name"].casefold(), g["holes"])
        names.setdefault(key, g.get("place_name") or g["name"])
        for h, s in enumerate(r["scores"]):
            if s is not None:
                holes.setdefault(key, {}).setdefault(h + 1, []).append(s)
    tough = []
    for key, by_hole in holes.items():
        hole, scores = max(by_hole.items(), key=lambda kv: sum(kv[1]) / len(kv[1]))
        tough.append({"course": names[key], "course_holes": key[1], "hole": hole,
                      "average": round(sum(scores) / len(scores), 2), "times_played": len(scores)})
    tough.sort(key=lambda t: -t["times_played"])

    trends = []
    for rs in rounds.values():   # newest first
        if len(rs) >= 4:
            n = min(5, len(rs) // 2)
            now, before = _average(rs[:n]), _average(rs[n:2 * n])
            trends.append({"player": rs[0]["player"], "games_in_each_half": n,
                           "recent_average_per_hole": now, "earlier_average_per_hole": before,
                           "direction": "improving" if now < before else "slipping" if now > before else "steady"})
    return {"finished_games": len(games), "best_rounds": _best_rounds(every),
            "holes_in_one": [{"player": p, "count": n} for p, n in aces if n][:10],
            "toughest_holes": tough[:10], "trends": trends[:10],
            "note": "Lower is better. A trend needs at least 4 finished games, and different "
                    "courses can move it as much as skill does."}


def list_my_courses(user, args):
    return {"courses": [{"course_id": c["id"], "name": c["name"], "holes": c["holes"]}
                        for c in store.list_courses(user["user_id"])]}


def get_course_info(user, args):
    pid = _place(args, required=True)
    period = args.get("period") or "all"
    if period not in ("all", "week"):
        raise ToolError("period must be all or week.")
    holes = _int(args, "holes", 1, MAX_HOLES) if args.get("holes") is not None else None
    s = store.place_summary(pid, user_id=user["user_id"])
    board = build_leaderboard(pid, period, holes)
    return {"place_id": pid, "name": board["place_name"], "average_stars": s["rating_avg"],
            "ratings": s["rating_count"], "my_stars": s["my_rating"],
            "leaderboard": {k: board[k] for k in ("period", "holes", "available_holes", "entries")},
            "note": "The leaderboard is public and has only rounds people chose to post."}


def find_courses_near(user, args):
    place = _text(args, "place", 120, required=True)
    limit = _int(args, "limit", 1, 25, 10)
    try:
        spot = find_place(place)
        if not spot:
            raise ToolError(f"Couldn't find a place called {place}. Try a city and state, or a ZIP code.")
        found = courses_near(spot["lat"], spot["lon"])
    except SearchUnavailable:
        raise ToolError("The course map isn't answering right now. Try again in a minute.")
    shown = found[:limit]
    ratings = store.ratings_for_places([c["place_id"] for c in shown])
    out = []
    for c in shown:
        avg, n = ratings.get(c["place_id"], (None, 0))
        out.append({**{k: v for k, v in c.items() if k not in ("lat", "lon") and v is not None},
                    "average_stars": avg, "ratings": n,
                    "map": f"https://www.google.com/maps/search/?api=1&query={c['lat']},{c['lon']}"})
    return {"near": spot["label"], "within_miles": 15, "total_found": len(found), "courses": out,
            "credit": "Course data © OpenStreetMap contributors",
            "note": "Volunteers keep these listings, so hours can be missing or out of date. Suggest "
                    "checking with the course before a trip."}


# --- Changing ----------------------------------------------------------------

def _new_game_args(user, args):
    place_id = _place(args)
    course = parse_place_name(_text(args, "course", 120))
    holes = _int(args, "holes", 1, MAX_HOLES)
    name = _text(args, "name") or (f"{course[:MAX_NAME - 6]} Round" if course else "New Round")
    return name, holes, place_id, course if place_id else None


def _check_player_count(players):
    if not 1 <= len(players) <= MAX_PLAYERS:
        raise ToolError(f"A game needs 1 to {MAX_PLAYERS} players.")


def start_game(user, args):
    name, holes, place_id, place_name = _new_game_args(user, args)
    players = _names(args, "players")
    _check_player_count(players)
    players, added = _use_known_names(user, players)
    game = store.create_scorecard(user["user_id"], name, holes, players,
                                  place_id=place_id, place_name=place_name)
    _add_players(user, added)
    return {"started": True, "new_players_saved": added, "game": _card(game)}


def enter_scores(user, args):
    game = _game(user, args)
    raw = args.get("scores")
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_HOLES * MAX_PLAYERS:
        raise ToolError("scores must be a list of {player, hole, score}.")
    rows = {}
    for item in raw:
        if not isinstance(item, dict) or "score" not in item:
            raise ToolError("Each score needs a player, a hole and a score (null clears it).")
        player = _player_in(game, _text(item, "player", required=True))
        hole = _int(item, "hole", 1, game["holes"])
        if (player, hole - 1) in rows:
            raise ToolError(f"{player} has two scores for hole {hole}. Send one.")
        rows[(player, hole - 1)] = _score(item["score"], f"{player}, hole {hole}")
    after = {**game, "scores": {p: list(s) for p, s in game["scores"].items()}}
    replaced = []
    for (p, h), s in rows.items():
        was = game["scores"][p][h]
        if was is not None and was != s:
            replaced.append({"player": p, "hole": h + 1, "was": was, "now": s})
        after["scores"][p][h] = s
    if game.get("finished_at"):
        if after["scores"] == game["scores"]:
            return {"saved": True, "replaced": [], "game": _card(game)}
        ask = _confirm(user, "enter_scores", args,
                       f"{game['name']} ({_day(game)}) is already finished. This changes the totals from "
                       f"{_totals_text(game)} to {_totals_text(after)}. {_winners_text(after)}")
        if ask:
            return ask
    store.set_scores(game["id"], [(p, h, s) for (p, h), s in rows.items()])
    game_now = store.get_game(game["id"], user["user_id"])
    if game.get("finished_at"):
        _move_wins(user, game, game_now)
    return {"saved": True, "replaced": replaced, "game": _card(game_now)}


def share_game(user, args):
    game = _game(user, args)
    if game.get("finished_at"):
        raise ToolError("This game is finished, so it can't be shared for scoring.")
    code = store.ensure_share_code(game["id"], user["user_id"])
    return {"code": code, "how_to_join": f"Open the app or minigolfscoretracker.com/web/join/{code}. "
                                         "No account needed.",
            "note": "Anyone with this code can see this scorecard and enter scores until the game "
                    "is finished."}


def finish_game(user, args):
    game = _game(user, args)
    if game.get("finished_at"):
        return {"finished": True, "already_finished": True, "game": _card(game)}
    empty = sum(s is None for p in game["players"] for s in game["scores"][p])
    summary = f"Finish {game['name']} ({game['holes']} holes): {_totals_text(game)}. {_winners_text(game)}"
    if empty:
        summary += f" {empty} score{'s are' if empty > 1 else ' is'} still empty."
    if game.get("share_code"):
        summary += " Friends using the share code can't enter scores after this."
    ask = _confirm(user, "finish_game", args, summary)
    if ask:
        return ask
    if store.mark_game_finished(game["id"], user["user_id"]):
        game = store.get_game(game["id"], user["user_id"])
        for w in _standings(game)[1]:
            store.update_player_wins(w, user["user_id"])
    return {"finished": True, "game": _card(store.get_game(game["id"], user["user_id"]))}


def save_course(user, args):
    name, holes = _text(args, "name", required=True), _int(args, "holes", 1, MAX_HOLES)
    for c in store.list_courses(user["user_id"]):
        if c["name"].casefold() == name.casefold() and c["holes"] == holes:
            return {"saved": True, "already_saved": True, "course_id": c["id"], "name": c["name"], "holes": holes}
    c = store.create_course(name, holes, user_id=user["user_id"])
    return {"saved": True, "course_id": c["id"], "name": c["name"], "holes": c["holes"]}


def rate_course(user, args):
    pid, stars = _place(args, required=True), _int(args, "stars", 1, 5)
    store.upsert_place_rating(pid, stars, place_name=parse_place_name(_text(args, "course", 120)),
                              user_id=user["user_id"])
    s = store.place_summary(pid, user_id=user["user_id"])
    return {"saved": True, "my_stars": s["my_rating"], "average_stars": s["rating_avg"], "ratings": s["rating_count"]}


def edit_game(user, args):
    game = _game(user, args)
    name = _text(args, "name")
    holes = _int(args, "holes", 1, MAX_HOLES) if args.get("holes") is not None else None
    raw = args.get("rename_players") or []
    if not isinstance(raw, list) or not all(isinstance(r, dict) for r in raw):
        raise ToolError("rename_players must be a list of {from, to}.")
    renames = [(_player_in(game, _text(r, "from", required=True)), _text(r, "to", required=True)) for r in raw]
    if len({old for old, _ in renames}) != len(renames):
        raise ToolError("rename_players has the same player twice.")
    renames = [(old, new) for old, new in renames if old != new]
    add, added = _use_known_names(user, _names(args, "add_players"))
    if not (name or holes or renames or add):
        raise ToolError("Say what to change: name, holes, add_players or rename_players.")

    mapping = dict(renames)
    final = [mapping.get(p, p) for p in game["players"]] + add
    _check_player_count(final)
    if len({p.casefold() for p in final}) != len(final):
        raise ToolError("Two players in this game would have the same name.")
    # Renames run one at a time, so a swap (A to B, B to A) would merge them.
    if any(new in game["players"] and new != old for old, new in renames):
        raise ToolError("Rename one player at a time when the new name is already in this game.")

    lost = sum(s is not None for p in game["players"] for s in game["scores"][p][holes or game["holes"]:])
    reasons = []
    if lost:
        reasons.append(f"Going from {game['holes']} to {holes} holes erases {lost} score{'s' if lost > 1 else ''}, "
                       "and that can't be undone.")
    if game.get("finished_at") and (renames or add or holes not in (None, game["holes"])):
        reasons.append("This game is already finished, so win counts may change.")
    if reasons:
        changes = [f"rename it to {name}"] * bool(name) + [f"set it to {holes} holes"] * bool(holes)
        changes += [f"rename {o} to {n}" for o, n in renames] + [f"add {p}" for p in add]
        ask = _confirm(user, "edit_game", args,
                       f"Change {game['name']} ({_day(game)}): {', '.join(changes)}. {' '.join(reasons)}")
        if ask:
            return ask
    store.edit_scorecard(game, name=name, holes=holes, add_players=add, renames=renames)
    now = store.get_game(game["id"], user["user_id"])
    if game.get("finished_at"):
        _move_wins(user, game, now)
    _add_players(user, added)
    return {"saved": True, "game": _card(now)}


def add_past_game(user, args):
    name, holes, place_id, place_name = _new_game_args(user, args)
    raw = args.get("players")
    if not isinstance(raw, list) or not all(isinstance(p, dict) for p in raw):
        raise ToolError("players must be a list of {name, scores}.")
    names = _names({"players": [p.get("name") for p in raw]}, "players")
    _check_player_count(names)
    names, added = _use_known_names(user, names)
    scores = {}
    for n, p in zip(names, raw):
        row = p.get("scores")
        if not isinstance(row, list) or len(row) != holes:
            got = len(row) if isinstance(row, list) else 0
            raise ToolError(f"{n} needs exactly {holes} scores, one per hole, and has {got}. Use null for a "
                            "hole with no score.")
        scores[n] = [_score(s, f"{n}, hole {i + 1}") for i, s in enumerate(row)]
    if not any(_played(s) for s in scores.values()):
        raise ToolError("There are no scores to save.")
    try:
        day = date.fromisoformat(_text(args, "date", required=True))
    except ValueError:
        raise ToolError("date must look like 2026-07-04.")
    today = datetime.now(timezone.utc).date()
    if not date(1950, 1, 1) <= day <= today + timedelta(days=1):
        raise ToolError("date can't be in the future.")
    # Noon UTC is the same calendar day across the Americas, Europe and Africa.
    played_at = min(datetime(day.year, day.month, day.day, 12),
                    datetime.now(timezone.utc).replace(tzinfo=None)).strftime("%Y-%m-%d %H:%M:%S")

    for g in store.list_games(user["user_id"]):
        if g["name"] == name and _day(g) == played_at[:10] and g["scores"] == scores and g.get("finished_at"):
            return {"saved": True, "already_saved": True, "game": _card(g)}
    draft = {"players": names, "scores": scores, "holes": holes}
    lines = "; ".join(f"{n}: {' '.join('-' if s is None else str(s) for s in scores[n])} "
                      f"(total {sum(_played(scores[n]))})" for n in names)
    ask = _confirm(user, "add_past_game", args,
                   f"Save {name}, {holes} holes, played {day.isoformat()}. {lines}. {_winners_text(draft)}")
    if ask:
        return ask
    game = store.create_scorecard(user["user_id"], name, holes, names, scores=scores, place_id=place_id,
                                  place_name=place_name, played_at=played_at)
    _add_players(user, added)
    for w in _standings(game)[1]:
        store.update_player_wins(w, user["user_id"])
    return {"saved": True, "new_players_saved": added, "game": _card(game)}


def delete_game(user, args):
    game = _game(user, args)
    summary = f"Permanently delete {game['name']} from {_day(game)}: {_totals_text(game)}. This can't be undone."
    if game.get("finished_at") and _standings(game)[1]:
        summary += " The win from this game is taken back too."
    ask = _confirm(user, "delete_game", args, summary)
    if ask:
        return ask
    if store.delete_game(game["id"], user["user_id"]) and game.get("finished_at"):
        for w in _standings(game)[1]:
            store.decrement_player_wins(w, user["user_id"])
    return {"deleted": True, "game_id": game["id"]}


# --- What the assistant sees -------------------------------------------------

def _s(d, **kw):
    return {"type": "string", "description": d, **kw}


def _i(d, low, high):
    return {"type": "integer", "description": d, "minimum": low, "maximum": high}


def _list(d, items, high):
    return {"type": "array", "description": d, "items": items, "minItems": 1, "maxItems": high}


def _obj(required=(), **props):
    return {"type": "object", "properties": props, "required": list(required), "additionalProperties": False}


GAME_ID = _i("From list_games or get_overview.", 1, 2**53)
PLACE_ID = _s("A real course's id from find_courses_near, such as osm:way/123.")
HOLES = _i("How many holes.", 1, MAX_HOLES)
CODE = _s("Only on the second call, after the person agreed to the summary.")
COURSE = _s("Course name.", maxLength=120)
SCORE = {"type": ["integer", "null"], "minimum": 0, "maximum": MAX_HOLE_SCORE,
         "description": "Strokes, or null for no score."}
NAME = _s("Player name.", maxLength=MAX_NAME)

READ, WRITE, REPLACE = "read", "write", "replace"
# name, title, function, kind, reaches beyond this account, description, input
TOOLS = [
    ("get_overview", "My overview", get_overview, READ, False,
     "A quick look at the account: games in progress, the last finished game, and who has the most wins. "
     "A good first call.", _obj()),
    ("list_games", "My games", list_games, READ, False,
     "Lists the person's games, newest first, with each player's total. Can filter by status, player or course.",
     _obj(status=_s("Which games.", enum=["all", "in_progress", "finished"]), player=NAME, course=COURSE,
          limit=_i("Default 10.", 1, 50), offset=_i("Skip this many.", 0, 10**6))),
    ("get_scorecard", "Scorecard", get_scorecard, READ, False,
     "The full scorecard for one game: every score by player and hole, totals, and holes still empty.",
     _obj(["game_id"], game_id=GAME_ID)),
    ("get_player_stats", "Player stats", get_player_stats, READ, False,
     "Wins, finished games, average per hole, holes in one and best rounds for one player or everyone.",
     _obj(player=NAME)),
    ("compare_players", "Head to head", compare_players, READ, False,
     "Compares two players over the finished games they both played: who was ahead, ties, averages and the "
     "closest games.", _obj(["player_a", "player_b"], player_a=NAME, player_b=NAME)),
    ("get_records", "Records and trends", get_records, READ, False,
     "Best rounds, holes in one, the toughest hole at each course, and whether players are improving. Can be "
     "limited to one player or course.", _obj(player=NAME, course=COURSE)),
    ("list_my_courses", "My saved courses", list_my_courses, READ, False,
     "The courses the person saved, with their number of holes.", _obj()),
    ("get_course_info", "Course rating and leaderboard", get_course_info, READ, False,
     "The star rating and public leaderboard for a real course, plus the person's own rating.",
     _obj(["place_id"], place_id=PLACE_ID, period=_s("Leaderboard period.", enum=["all", "week"]),
          holes=_i("Leaderboard for rounds of this many holes.", 1, MAX_HOLES))),
    ("find_courses_near", "Find courses near a place", find_courses_near, READ, True,
     "Finds mini golf courses within 15 miles of a city, ZIP code or landmark, with distance, address, hours when "
     "listed, and star ratings. Sends only the place text to OpenStreetMap.",
     _obj(["place"], place=_s("City and state, ZIP code, or landmark.", maxLength=120),
          limit=_i("Default 10.", 1, 25))),
    ("start_game", "Start a game", start_game, WRITE, False,
     "Starts a new scorecard that shows up in the app. New player names are also added to the Players tab. For a "
     "game that was already played, use add_past_game.",
     _obj(["holes", "players"], holes=HOLES, players=_list("Player names.", NAME, MAX_PLAYERS),
          name=_s("Game name. Defaults to the course name.", maxLength=MAX_NAME), course=COURSE, place_id=PLACE_ID)),
    ("enter_scores", "Enter scores", enter_scores, REPLACE, False,
     "Saves one or more scores in a game. A score already on that hole is replaced, and null clears it. If the game "
     "is finished, it asks for confirmation first.",
     _obj(["game_id", "scores"], game_id=GAME_ID, confirm_code=CODE, scores=_list(
         "The scores to save.", _obj(["player", "hole", "score"], player=NAME,
                                     hole=_i("Hole number, from 1.", 1, MAX_HOLES), score=SCORE), 720))),
    ("share_game", "Share a game", share_game, WRITE, True,
     "Gets the 6-character code friends use to follow a game and enter scores from their own phones. Anyone with the "
     "code can do that until the game is finished.", _obj(["game_id"], game_id=GAME_ID)),
    ("finish_game", "Finish a game", finish_game, REPLACE, False,
     "Ends a game and counts the win. Asks for confirmation first, with the final totals.",
     _obj(["game_id"], game_id=GAME_ID, confirm_code=CODE)),
    ("save_course", "Save a course", save_course, WRITE, False,
     "Adds a course to the person's saved courses.",
     _obj(["name", "holes"], name=_s("Course name.", maxLength=MAX_NAME), holes=HOLES)),
    ("rate_course", "Rate a course", rate_course, REPLACE, True,
     "Gives a real course 1 to 5 stars. It counts toward the public average, without a name, and replaces the "
     "person's earlier rating. Use only the number of stars the person chose.",
     _obj(["place_id", "stars"], place_id=PLACE_ID, stars=_i("Stars.", 1, 5), course=COURSE)),
    ("edit_game", "Fix a game", edit_game, REPLACE, False,
     "Renames a game, adds a player who joined late, corrects a player's name in that game, or changes the number of "
     "holes. Asks for confirmation first if scores would be erased or the game is finished.",
     _obj(["game_id"], game_id=GAME_ID, confirm_code=CODE, name=_s("New game name.", maxLength=MAX_NAME),
          holes=HOLES, add_players=_list("Players to add.", NAME, MAX_PLAYERS),
          rename_players=_list("Names to correct.", _obj(["from", "to"], **{"from": NAME, "to": NAME}), MAX_PLAYERS))),
    ("add_past_game", "Add a past game", add_past_game, WRITE, False,
     "Saves a whole finished game at once, for example from a photo of a paper scorecard. Asks for confirmation first "
     "and shows every score it read. Never guess a score you can't read: use null and say so.",
     _obj(["date", "holes", "players"], date=_s("Day it was played, YYYY-MM-DD."), holes=HOLES,
          players=_list("Everyone who played.", _obj(["name", "scores"], name=NAME, scores=_list(
              "One score per hole, in order.", SCORE, MAX_HOLES)), MAX_PLAYERS),
          name=_s("Game name. Defaults to the course name.", maxLength=MAX_NAME), course=COURSE, place_id=PLACE_ID,
          confirm_code=CODE)),
    ("delete_game", "Delete a game", delete_game, REPLACE, False,
     "Permanently deletes one game and its scores. Asks for confirmation first.",
     _obj(["game_id"], game_id=GAME_ID, confirm_code=CODE)),
]
_BY_NAME = {t[0]: t for t in TOOLS}


def tool_list():
    return [{
        "name": name, "title": title, "description": description, "inputSchema": schema,
        "annotations": {"title": title, "readOnlyHint": kind == READ, "destructiveHint": kind == REPLACE,
                        "idempotentHint": name not in ("start_game", "add_past_game"), "openWorldHint": outside},
    } for name, title, _, kind, outside, description, schema in TOOLS]


def call_tool(user, name, args):
    tool = _BY_NAME.get(name) if isinstance(name, str) else None
    if not tool:
        raise ToolError("There is no tool with that name.")
    if not isinstance(args, dict):
        raise ToolError("arguments must be an object.")
    unknown = set(args) - set(tool[6]["properties"])
    if unknown:
        raise ToolError(f"{name} doesn't take {', '.join(sorted(map(str, unknown)))[:200]}.")
    return tool[2](user, args)
