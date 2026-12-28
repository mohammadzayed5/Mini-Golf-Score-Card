"""Connector tests: sign-in, isolation between accounts, confirmations, tools.
Runs against a throwaway SQLite file and never touches the network.

  cd api && python -m unittest discover tests
"""
import base64
import hashlib
import json
import os
import pathlib
import sys
import tempfile
import time
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlsplit

for k in ("TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"):
    os.environ[k] = ""   # an empty value also stops .env from filling it in
os.environ["FLASK_SECRET_KEY"] = os.environ["JWT_SECRET_KEY"] = "test-only-secret-that-is-long-enough"
ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import database
database.DATABASE_PATH = os.path.join(tempfile.mkdtemp(), "test.db")
database.init_db()
import app as app_module
app_module._init_done = True
import mcp_tools
import oauth
import osm_search
import store
from rate_limits import limiter

app = app_module.create_app()
limiter.enabled = False
web = app.test_client()
BACK = "https://claude.ai/api/mcp/auth_callback"
VERIFIER = "v" * 50
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()
_n = 0


def sql(q, *a):
    with database.get_db() as c:
        rows = c.execute(q, a).fetchall()
        c.commit()
        return [tuple(r) for r in rows]


def new_user():
    global _n
    _n += 1
    r = web.post("/api/register", json={"username": f"user{_n}", "password": "test-password"}).get_json()
    return r["user"]["id"], r["token"]


def new_client(uris=(BACK,), name="Claude"):
    return web.post("/oauth/register", json={"client_name": name, "redirect_uris": list(uris)})


def ask(client_id, **kw):
    return {"client_id": client_id, "redirect_uri": BACK, "response_type": "code", "state": "s&1",
            "code_challenge": CHALLENGE, "code_challenge_method": "S256", "resource": oauth.RESOURCE, **kw}


def decide(app_token, client_id, allow=True, **kw):
    return web.post("/api/oauth/decision", json={**ask(client_id, **kw), "allow": allow},
                    headers={"Authorization": f"Bearer {app_token}"})


def code_for(app_token, client_id, **kw):
    return parse_qs(urlsplit(decide(app_token, client_id, **kw).get_json()["redirect_to"]).query)["code"][0]


def swap(code, client_id, **kw):
    return web.post("/oauth/token", data={"grant_type": "authorization_code", "code": code, "client_id": client_id,
                                          "redirect_uri": BACK, "code_verifier": VERIFIER, **kw})


def refresh(token, client_id):
    return web.post("/oauth/token", data={"grant_type": "refresh_token", "refresh_token": token,
                                          "client_id": client_id})


def rpc(token, method, params=None, **msg):
    h = {"Authorization": f"Bearer {token}"} if token else {}
    return web.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}, **msg},
                    headers=h)


class Person:
    def __init__(self):
        self.id, self.app_token = new_user()
        self.client_id = new_client().get_json()["client_id"]
        self.tokens = swap(code_for(self.app_token, self.client_id), self.client_id).get_json()

    def raw(self, tool, **args):
        return rpc(self.tokens["access_token"], "tools/call", {"name": tool, "arguments": args}).get_json()["result"]

    def do(self, tool, **args):
        r = self.raw(tool, **args)
        assert not r.get("isError"), r
        assert json.loads(r["content"][0]["text"]) == r["structuredContent"]
        return r["structuredContent"]

    def err(self, tool, **args):
        r = self.raw(tool, **args)
        assert r.get("isError"), r
        return r["content"][0]["text"]

    def agreed(self, tool, **args):
        first = self.do(tool, **args)
        assert first["needs_confirmation"] and first["changed_nothing"], first
        return self.do(tool, confirm_code=first["confirm_code"], **args)

    def wins(self):
        return {p["name"]: p["wins"] for p in store.list_players(self.id)}

    def game(self, players=("Sam", "Ana"), holes=3, **kw):
        return self.do("start_game", holes=holes, players=list(players), **kw)["game"]["game_id"]

    def score(self, gid, **rows):
        return self.do("enter_scores", game_id=gid, scores=[
            {"player": p, "hole": i + 1, "score": s} for p, r in rows.items() for i, s in enumerate(r)])


class SignIn(unittest.TestCase):
    def setUp(self):
        self.p = Person()

    def test_happy_path_and_headers(self):
        t = self.p.tokens
        self.assertEqual(t["token_type"], "Bearer")
        r = rpc(t["access_token"], "initialize", {"protocolVersion": "2025-06-18"})
        self.assertEqual(r.get_json()["result"]["protocolVersion"], "2025-06-18")
        self.assertEqual(rpc(t["access_token"], "initialize", {"protocolVersion": "1999"}).get_json()
                         ["result"]["protocolVersion"], "2025-11-25")

    def test_no_or_bad_token_is_challenged(self):
        for tok in (None, "nope", self.p.app_token, self.p.tokens["refresh_token"]):
            r = rpc(tok, "tools/list")
            self.assertEqual(r.status_code, 401)
            self.assertIn("/.well-known/oauth-protected-resource/mcp", r.headers["WWW-Authenticate"])

    def test_connector_token_useless_on_the_app_api(self):
        h = {"Authorization": f"Bearer {self.p.tokens['access_token']}"}
        self.assertEqual(web.get("/api/me", headers=h).status_code, 401)
        self.assertEqual(web.delete("/api/delete-account", headers=h).status_code, 401)
        self.assertEqual(web.get("/api/connections", headers=h).status_code, 401)
        self.assertEqual(web.get("/api/games", headers=h).get_json(), [])

    def test_nothing_secret_stored(self):
        code = code_for(self.p.app_token, self.p.client_id)
        dump = json.dumps(sql("SELECT * FROM oauth_tokens") + sql("SELECT * FROM oauth_codes"))
        for secret in (code, self.p.tokens["access_token"], self.p.tokens["refresh_token"]):
            self.assertNotIn(secret, dump)

    def test_code_reuse_ends_the_connection(self):
        code = code_for(self.p.app_token, self.p.client_id)
        t = swap(code, self.p.client_id).get_json()
        self.assertEqual(rpc(t["access_token"], "ping").status_code, 200)
        self.assertEqual(swap(code, self.p.client_id).status_code, 400)
        self.assertEqual(rpc(t["access_token"], "ping").status_code, 401)
        self.assertEqual(rpc(self.p.tokens["access_token"], "ping").status_code, 200)

    def test_code_is_bound(self):
        other = new_client().get_json()["client_id"]
        code = code_for(self.p.app_token, self.p.client_id)
        for bad in ({"client_id": other}, {"redirect_uri": BACK + "/x"}, {"code_verifier": "w" * 50},
                    {"code_verifier": ""}, {"code": "guess"}, {"resource": "https://evil.example/mcp"}):
            r = swap(**{"code": code, "client_id": self.p.client_id, **bad})
            self.assertEqual(r.status_code, 400, bad)
        self.assertEqual(swap(code, self.p.client_id).status_code, 200)

    def test_code_expires(self):
        code = code_for(self.p.app_token, self.p.client_id)
        with mock.patch("oauth.time.time", return_value=time.time() + 301):
            self.assertEqual(swap(code, self.p.client_id).status_code, 400)

    def test_access_expires_and_refresh_rotates(self):
        t0 = self.p.tokens
        now = time.time()
        with mock.patch("oauth.time.time", return_value=now + 3700):
            self.assertEqual(rpc(t0["access_token"], "ping").status_code, 401)
            t1 = refresh(t0["refresh_token"], self.p.client_id).get_json()
            self.assertEqual(rpc(t1["access_token"], "ping").status_code, 200)
            # a lost reply: the same token right away still works
            self.assertEqual(refresh(t0["refresh_token"], self.p.client_id).status_code, 200)
            self.assertEqual(refresh(t1["refresh_token"], "mgc_other").status_code, 400)
        with mock.patch("oauth.time.time", return_value=now + 3900):
            self.assertEqual(rpc(t1["access_token"], "ping").status_code, 200)
            self.assertEqual(refresh(t0["refresh_token"], self.p.client_id).status_code, 400)
            self.assertEqual(rpc(t1["access_token"], "ping").status_code, 401)
            self.assertEqual(refresh(t1["refresh_token"], self.p.client_id).status_code, 400)

    def test_access_token_is_not_a_refresh_token(self):
        self.assertEqual(refresh(self.p.tokens["access_token"], self.p.client_id).status_code, 400)

    def test_bad_return_addresses(self):
        for uri in ("javascript:alert(1)", "data:text/html,x", "http://evil.example/cb", "https://a@evil.example/",
                    "https://x.example/#f", "https://x.example/ y", "https:///nohost", "//x", "", None, 5,
                    "https://x.example\\@evil.example/", "http://localhost.evil.example/"):
            self.assertEqual(new_client([uri]).status_code, 400, uri)
        for uri in ("https://chatgpt.com/connector_platform_oauth_redirect", "http://localhost:1234/cb",
                    "cursor://anysphere.cursor-mcp/oauth/callback"):
            self.assertEqual(new_client([uri]).status_code, 201, uri)

    def test_request_must_match_registration(self):
        c = self.p.client_id
        for bad in ({"redirect_uri": "https://evil.example/"}, {"redirect_uri": BACK + "?x=1"},
                    {"client_id": "nope"}, {"client_id": {"a": 1}}, {"code_challenge_method": "plain"},
                    {"code_challenge": ""}, {"response_type": "token"}, {"resource": "https://evil.example"}):
            self.assertEqual(web.post("/api/oauth/request", json={**ask(c), **bad}).status_code, 400, bad)
            r = web.post("/api/oauth/decision", json={**ask(c), **bad, "allow": True},
                         headers={"Authorization": f"Bearer {self.p.app_token}"})
            self.assertEqual(r.status_code, 400, bad)
            self.assertNotIn("redirect_to", r.get_json())

    def test_localhost_port_may_change(self):
        c = new_client(["http://127.0.0.1:1111/cb"]).get_json()["client_id"]
        ok = lambda u: web.post("/api/oauth/request", json=ask(c, redirect_uri=u)).status_code
        self.assertEqual(ok("http://127.0.0.1:2222/cb"), 200)
        self.assertEqual(ok("http://127.0.0.1:2222/other"), 400)

    def test_deny_and_signed_out(self):
        q = parse_qs(urlsplit(decide(self.p.app_token, self.p.client_id, allow=False).get_json()["redirect_to"]).query)
        self.assertEqual((q["error"], q["state"], q["iss"]), (["access_denied"], ["s&1"], [oauth.ISSUER]))
        for v in ("true", 1, None):
            self.assertNotIn("code=", decide(self.p.app_token, self.p.client_id, allow=v).get_json()["redirect_to"])
        self.assertEqual(web.post("/api/oauth/decision", json={**ask(self.p.client_id), "allow": True}).status_code, 401)

    def test_name_is_cleaned_and_host_is_shown(self):
        c = new_client(["https://evil.example/cb"], "<b>Claude</b>\n" + "x" * 200).get_json()
        self.assertNotIn("<", c["client_name"])
        self.assertLessEqual(len(c["client_name"]), 60)
        d = web.post("/api/oauth/request", json=ask(c["client_id"], redirect_uri="https://evil.example/cb")).get_json()
        self.assertEqual(d["returns_to"], "evil.example")

    def test_disconnect_revoke_and_delete_account(self):
        h = {"Authorization": f"Bearer {self.p.app_token}"}
        other = Person()
        mine = web.get("/api/connections", headers=h).get_json()
        self.assertEqual([c["name"] for c in mine], ["Claude"])
        oh = {"Authorization": f"Bearer {other.app_token}"}
        self.assertEqual(web.delete(f"/api/connections/{mine[0]['id']}", headers=oh).status_code, 404)
        self.assertEqual(rpc(self.p.tokens["access_token"], "ping").status_code, 200)
        self.assertEqual(web.delete(f"/api/connections/{mine[0]['id']}", headers=h).status_code, 204)
        self.assertEqual(rpc(self.p.tokens["access_token"], "ping").status_code, 401)
        self.assertEqual(refresh(self.p.tokens["refresh_token"], self.p.client_id).status_code, 400)

        self.assertEqual(web.post("/oauth/revoke", data={"token": other.tokens["refresh_token"]}).status_code, 200)
        self.assertEqual(rpc(other.tokens["access_token"], "ping").status_code, 401)
        self.assertEqual(web.post("/oauth/revoke", data={"token": "x"}).status_code, 200)

        gone = Person()
        pending = code_for(gone.app_token, gone.client_id)
        web.delete("/api/delete-account", headers={"Authorization": f"Bearer {gone.app_token}"})
        self.assertEqual(rpc(gone.tokens["access_token"], "ping").status_code, 401)
        self.assertEqual(swap(pending, gone.client_id).status_code, 400)
        self.assertEqual(decide(gone.app_token, gone.client_id).status_code, 401)

    def test_static_documents_match(self):
        d = ROOT.parent / "app-view/public/connector"
        for name, path in (("protected-resource", "/.well-known/oauth-protected-resource/mcp"),
                           ("authorization-server", "/.well-known/oauth-authorization-server")):
            self.assertEqual(json.loads((d / f"{name}.json").read_text()), web.get(path).get_json())


class Protocol(unittest.TestCase):
    def setUp(self):
        self.p = Person()

    def test_messages(self):
        tok = self.p.tokens["access_token"]
        h = {"Authorization": f"Bearer {tok}"}
        self.assertEqual(web.get("/mcp", headers=h).status_code, 405)
        self.assertEqual(web.options("/mcp").status_code, 204)
        self.assertEqual(web.post("/mcp", data="{", headers=h).status_code, 400)
        self.assertEqual(web.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                                  headers=h).status_code, 202)
        for body in ([], [1], 5, {"id": 1}):
            self.assertEqual(web.post("/mcp", json=body, headers=h).get_json()["error"]["code"], -32600)
        self.assertEqual(rpc(tok, "nope").get_json()["error"]["code"], -32601)
        self.assertTrue(rpc(tok, "tools/call", {"name": "nope"}).get_json()["result"]["isError"])
        self.assertTrue(rpc(tok, "tools/call", {"name": ["x"], "arguments": [1]}).get_json()["result"]["isError"])

    def test_tool_list(self):
        tools = rpc(self.p.tokens["access_token"], "tools/list").get_json()["result"]["tools"]
        self.assertEqual(len(tools), 18)
        for t in tools:
            self.assertFalse(t["annotations"]["readOnlyHint"] and t["annotations"]["destructiveHint"])
            self.assertTrue(t["description"] and t["title"])
            self.assertLessEqual(len(t["name"]), 64)

    def test_crash_gives_no_details(self):
        with mock.patch("store.list_games", side_effect=RuntimeError("secret detail")), mock.patch("builtins.print"):
            self.assertNotIn("secret", self.p.err("list_games"))

    def test_limit_is_per_connection(self):
        other = Person()
        limiter.enabled = True
        try:
            limiter.reset()
            codes = [rpc(self.p.tokens["access_token"], "ping").status_code for _ in range(125)]
            self.assertEqual((codes[0], codes[-1]), (200, 429))
            self.assertEqual(rpc(other.tokens["access_token"], "ping").status_code, 200)
        finally:
            limiter.enabled = False


class Isolation(unittest.TestCase):
    def test_other_peoples_games_do_not_exist(self):
        a, b = Person(), Person()
        gid = a.game()
        a.score(gid, Sam=[1, 2, 3], Ana=[2, 2, 2])
        before = store.get_game(gid)
        for tool, args in (("get_scorecard", {}), ("share_game", {}), ("finish_game", {}), ("delete_game", {}),
                           ("enter_scores", {"scores": [{"player": "Sam", "hole": 1, "score": 9}]}),
                           ("edit_game", {"name": "Mine"})):
            self.assertIn("no game with that id", b.err(tool, game_id=gid, **args))
        self.assertEqual(store.get_game(gid), before)
        self.assertEqual(b.do("list_games")["games"], [])
        self.assertEqual(b.do("get_player_stats")["players"], [])
        self.assertEqual(b.do("get_overview")["games_total"], 0)

    def test_confirm_code_is_personal(self):
        a, b = Person(), Person()
        args = {"date": "2026-07-04", "holes": 2, "players": [{"name": "Sam", "scores": [1, 2]}]}
        code = a.do("add_past_game", **args)["confirm_code"]
        self.assertTrue(b.do("add_past_game", confirm_code=code, **args)["needs_confirmation"])


class Tools(unittest.TestCase):
    def setUp(self):
        self.p = Person()

    def test_play_a_game(self):
        p = self.p
        store.create_player("Sam", user_id=p.id)
        r = p.do("start_game", holes=3, players=["sam", "Ana"], course="Pirate's Cove", place_id="osm:way/1")
        self.assertEqual(r["new_players_saved"], ["Ana"])
        g = r["game"]
        self.assertEqual((g["name"], g["course"], [x["player"] for x in g["players"]]),
                         ("Pirate's Cove Round", "Pirate's Cove", ["Sam", "Ana"]))
        gid = g["game_id"]
        s = p.score(gid, SAM=[0, 2], Ana=[3, 1])
        self.assertEqual(s["game"]["scores"], {"Sam": [0, 2, None], "Ana": [3, 1, None]})
        s = p.do("enter_scores", game_id=gid, scores=[{"player": "Ana", "hole": 1, "score": None},
                                                      {"player": "Sam", "hole": 1, "score": 4}])
        self.assertEqual(len(s["replaced"]), 2)
        code = p.do("share_game", game_id=gid)["code"]
        self.assertEqual(web.get(f"/api/shared/{code}").status_code, 200)
        first = p.do("finish_game", game_id=gid)
        self.assertIn("3 scores are still empty", first["summary"])
        self.assertIsNone(store.get_game(gid)["finished_at"])
        # a friend scores in between: the old agreement no longer counts
        web.patch(f"/api/shared/{code}/score", json={"player": "Ana", "hole": 3, "score": 9})
        again = p.do("finish_game", game_id=gid, confirm_code=first["confirm_code"])
        self.assertTrue(again["needs_confirmation"])
        done = p.do("finish_game", game_id=gid, confirm_code=again["confirm_code"])
        self.assertEqual(done["game"]["winners"], ["Sam"])
        self.assertTrue(p.do("finish_game", game_id=gid)["already_finished"])
        self.assertEqual(p.wins(), {"Sam": 1, "Ana": 0})
        self.assertIn("finished", p.err("share_game", game_id=gid))
        self.assertEqual(web.patch(f"/api/shared/{code}/score",
                                   json={"player": "Ana", "hole": 3, "score": 1}).status_code, 410)

    def test_changing_a_finished_game_moves_the_win(self):
        p = self.p
        gid = p.game()
        p.score(gid, Sam=[1, 1, 1], Ana=[2, 2, 2])
        p.agreed("finish_game", game_id=gid)
        self.assertEqual(p.wins(), {"Sam": 1, "Ana": 0})
        p.agreed("enter_scores", game_id=gid, scores=[{"player": "Sam", "hole": 1, "score": 9}])
        self.assertEqual(p.wins(), {"Sam": 0, "Ana": 1})
        p.agreed("edit_game", game_id=gid, rename_players=[{"from": "Ana", "to": "Anna"}])
        self.assertEqual((p.wins()["Ana"], p.wins()["Anna"]), (0, 1))
        p.agreed("delete_game", game_id=gid)
        self.assertEqual(set(p.wins().values()), {0})
        self.assertEqual(sql("SELECT COUNT(*) FROM scores WHERE game_id = ?", gid), [(0,)])

    def test_edit(self):
        p = self.p
        gid = p.game()
        p.score(gid, Sam=[1, 2, 3], Ana=[2, 2, 2])
        g = p.do("edit_game", game_id=gid, name="Friday", holes=5, add_players=["Lee"],
                 rename_players=[{"from": "Sam", "to": "Samir"}])["game"]
        self.assertEqual(g["scores"], {"Samir": [1, 2, 3, None, None], "Ana": [2, 2, 2, None, None], "Lee": [None] * 5})
        self.assertEqual(g["name"], "Friday")
        first = p.do("edit_game", game_id=gid, holes=2)
        self.assertIn("erases 2 scores", first["summary"])
        self.assertEqual(store.get_game(gid)["holes"], 5)
        p.do("edit_game", game_id=gid, holes=2, confirm_code=first["confirm_code"])
        self.assertEqual(store.get_game(gid)["scores"]["Ana"], [2, 2])
        for bad in ({"add_players": ["ana"]}, {"rename_players": [{"from": "Ana", "to": "lee"}]}, {},
                    {"rename_players": [{"from": "Ana", "to": "Lee"}, {"from": "Lee", "to": "Ana"}]},
                    {"rename_players": [{"from": "Zed", "to": "Z"}]}):
            p.err("edit_game", game_id=gid, **bad)
        self.assertEqual(p.do("edit_game", game_id=gid, rename_players=[{"from": "Ana", "to": "ANA"}])
                         ["game"]["scores"]["ANA"], [2, 2])

    def test_past_game(self):
        p = self.p
        args = {"date": "2026-07-04", "holes": 3, "course": "Mel's",
                "players": [{"name": "Sam", "scores": [1, None, 3]}, {"name": "Ana", "scores": [2, 2, 2]}]}
        first = p.do("add_past_game", **args)
        self.assertIn("Sam: 1 - 3 (total 4)", first["summary"])
        self.assertEqual(p.do("list_games")["total_matching"], 0)
        self.assertEqual(p.wins(), {})
        changed = json.loads(json.dumps(args))
        changed["players"][0]["scores"][0] = 9
        self.assertTrue(p.do("add_past_game", confirm_code=first["confirm_code"], **changed)["needs_confirmation"])
        g = p.do("add_past_game", confirm_code=first["confirm_code"], **args)["game"]
        self.assertEqual((g["date"], g["status"], g["winners"]), ("2026-07-04", "finished", ["Sam"]))
        self.assertTrue(p.do("add_past_game", confirm_code=first["confirm_code"], **args)["already_saved"])
        self.assertEqual(p.wins(), {"Sam": 1, "Ana": 0})
        for bad in ({"date": "2999-01-01"}, {"date": "July 4"}, {"holes": 4}, {"holes": 37}, {"players": []},
                    {"players": [{"name": "A", "scores": [None] * 3}]}, {"players": ["Sam"]}):
            p.err("add_past_game", **{**args, **bad})

    def test_stats(self):
        p = self.p
        self.assertIn("no finished games", p.err("get_records"))
        for sam, ana in (([5, 5], [2, 2]), ([4, 4], [2, 2]), ([1, 2], [2, 2]), ([2, 2], [2, 2])):
            gid = p.game(holes=2, name="Local")
            p.score(gid, Sam=sam, Ana=ana)
            p.agreed("finish_game", game_id=gid)
        c = p.do("compare_players", player_a="sam", player_b="ANA")
        self.assertEqual((c["a_ahead"], c["b_ahead"], c["ties"], c["games_together"]), (1, 2, 1, 4))
        self.assertEqual(c["closest_games"][0]["difference"], 0)
        r = p.do("get_records")
        self.assertEqual((r["best_rounds"][0]["player"], r["best_rounds"][0]["total"]), ("Sam", 3))
        self.assertEqual(r["holes_in_one"], [{"player": "Sam", "count": 1}])
        self.assertEqual({t["player"]: t["direction"] for t in r["trends"]}, {"Sam": "improving", "Ana": "steady"})
        self.assertEqual((r["toughest_holes"][0]["hole"], r["toughest_holes"][0]["times_played"]), (2, 8))
        s = p.do("get_player_stats", player="Sam")["players"][0]
        self.assertEqual((s["wins"], s["finished_games"], s["average_per_hole"]), (2, 4, 3.12))
        self.assertEqual(p.do("list_games", player="ana", limit=1, status="finished")["total_matching"], 4)
        self.assertIn("no player", p.err("get_player_stats", player="Zed"))

    def test_courses(self):
        p, q = self.p, Person()
        a = p.do("save_course", name="Mel's", holes=18)
        self.assertEqual(p.do("save_course", name="mel's", holes=18)["course_id"], a["course_id"])
        self.assertEqual(len(p.do("list_my_courses")["courses"]), 1)
        self.assertEqual(q.do("list_my_courses")["courses"], [])
        pid = "osm:way/77"
        p.do("rate_course", place_id=pid, stars=5, course="Mel's")
        p.do("rate_course", place_id=pid, stars=3)
        r = q.do("rate_course", place_id=pid, stars=4)
        self.assertEqual((r["average_stars"], r["ratings"]), (3.5, 2))
        gid = p.game(holes=2, place_id=pid, course="Mel's")
        p.score(gid, Sam=[1, 1], Ana=[2, 2])
        p.agreed("finish_game", game_id=gid)
        info = q.do("get_course_info", place_id=pid)
        self.assertEqual((info["name"], info["my_stars"], info["leaderboard"]["entries"]), ("Mel's", 4, []))
        web.patch(f"/api/games/{gid}/leaderboard", json={"opt_in": True},
                  headers={"Authorization": f"Bearer {p.app_token}"})
        self.assertEqual(q.do("get_course_info", place_id=pid)["leaderboard"]["entries"][0]["player_name"], "Sam")
        p.err("rate_course", place_id="'; DROP", stars=3)
        p.err("rate_course", place_id=pid, stars=6)

    def test_find_courses(self):
        calls = []

        def fake(method, url, timeout, **kw):
            calls.append(url)
            if "nominatim" in url:
                return [] if kw["params"]["q"] == "zzz" else [{"lat": "33.69", "lon": "-78.89", "display_name": "MB"}]
            return {"elements": [
                {"type": "way", "id": 2, "center": {"lat": 33.8, "lon": -78.8}, "tags": {"name": "Far"}},
                {"type": "node", "id": 1, "lat": 33.70, "lon": -78.89, "tags": {"name": "Near", "holes": "18",
                                                                                "addr:city": "MB"}},
                {"type": "way", "id": 3}]}
        with mock.patch("osm_search._polite", side_effect=fake):
            r = self.p.do("find_courses_near", place="Myrtle  Beach")
            self.p.do("find_courses_near", place="myrtle beach", limit=1)
            self.assertEqual(len(calls), 2)
            self.assertIn("Couldn't find", self.p.err("find_courses_near", place="zzz"))
        self.assertEqual([c["name"] for c in r["courses"]], ["Near", "Far"])
        self.assertEqual((r["courses"][0]["miles"], r["courses"][0]["holes"], r["courses"][0]["address"]), (0.7, 18, "MB"))
        self.assertIn("OpenStreetMap", r["credit"])
        with mock.patch("osm_search._polite", side_effect=osm_search.SearchUnavailable):
            self.assertIn("isn't answering", self.p.err("find_courses_near", place="Elsewhere"))

    def test_bad_input_is_refused_cleanly(self):
        p = self.p
        gid = p.game()
        ok = {"player": "Sam", "hole": 1, "score": 2}
        for bad in ([], "x", [1], [{**ok, "score": -1}], [{**ok, "score": 100}], [{**ok, "score": "2"}],
                    [{**ok, "score": True}], [{**ok, "score": 2.5}], [{**ok, "hole": 0}], [{**ok, "hole": 4}],
                    [{**ok, "player": "Zed"}], [ok, ok], [{"player": "Sam", "hole": 1}], [ok, {**ok, "hole": 9}]):
            p.err("enter_scores", game_id=gid, scores=bad)
        self.assertEqual(store.get_game(gid)["scores"]["Sam"], [None] * 3)
        for tool, args in (("start_game", {"holes": 3, "players": []}), ("start_game", {"holes": 0, "players": ["A"]}),
                           ("start_game", {"holes": 3, "players": ["A", "a"]}),
                           ("start_game", {"holes": 3, "players": [str(i) for i in range(21)]}),
                           ("start_game", {"holes": 3, "players": ["x" * 61]}),
                           ("start_game", {"holes": 3, "players": [{"n": 1}]}),
                           ("get_scorecard", {"game_id": "1"}), ("get_scorecard", {"game_id": 10**30}),
                           ("get_scorecard", {}), ("list_games", {"user_id": 1}), ("list_games", {"status": "x"}),
                           ("list_games", {"limit": 999}), ("find_courses_near", {"place": " "})):
            msg = p.err(tool, **args)
            self.assertNotIn("unexpected problem", msg, (tool, args))

    def test_biggest_card(self):
        names = [f"P{i}" for i in range(20)]
        gid = self.p.game(players=names, holes=36)
        self.p.score(gid, **{n: [2] * 36 for n in names})
        self.assertEqual(self.p.do("get_scorecard", game_id=gid)["players"][0]["total"], 72)


if __name__ == "__main__":
    unittest.main()
