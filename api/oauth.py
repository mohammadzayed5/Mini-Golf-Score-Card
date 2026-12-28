"""OAuth 2.1 sign-in for the connector (Claude, ChatGPT and other assistants).

Mini Golf has its own usernames and passwords, so it is its own authorization
server. The flow:

  1. The assistant registers itself           POST /oauth/register   (RFC 7591)
  2. It sends the person to                   GET  /oauth/authorize
     which forwards to our page /web/connect. The person signs in there with
     the normal app login and presses Allow.
  3. That page calls                          POST /api/oauth/decision
     with the person's normal app token, and gets the address to go back to,
     carrying a one-time code.
  4. The assistant swaps the code             POST /oauth/token      (PKCE S256)

Safety rules:
  * The assistant never sees the password.
  * Codes and tokens are random strings, stored only as SHA-256 hashes. They
    are not JWTs, so the rest of the API can't accept them: a connector token
    works at /mcp and nowhere else.
  * Codes last 5 minutes and work once. Refresh tokens are replaced on every
    use. Re-using a spent code or refresh token ends the whole connection.
  * A person can end a connection at any time (Account Settings), and deleting
    the account deletes its connections.
"""
import hashlib
import base64
import json
import os
import re
import secrets
import time
from urllib.parse import urlencode, urlsplit, urlunsplit, parse_qsl

from flask import Blueprint, Response, jsonify, redirect, request

from database import get_db
from jwt_utils import token_required
from rate_limits import limiter, OAUTH_LIMITS

bp = Blueprint("oauth", __name__)          # mounted at /
api_bp = Blueprint("oauth_api", __name__)  # mounted at /api

ISSUER = os.environ.get("OAUTH_ISSUER", "https://minigolfscoretracker.com").rstrip("/")
RESOURCE = os.environ.get("MCP_PUBLIC_URL", ISSUER + "/mcp").rstrip("/")
CONNECT_PAGE = os.environ.get("OAUTH_CONNECT_PAGE", ISSUER + "/web/connect")
SCOPE = "minigolf"

CODE_SECONDS = 5 * 60
ACCESS_SECONDS = 60 * 60
REFRESH_SECONDS = 90 * 24 * 60 * 60
# If the reply to a refresh is lost on the way, the assistant retries with the
# same token. Allow that briefly instead of treating it as theft.
REFRESH_RETRY_SECONDS = 60

LOOPBACK = ("localhost", "127.0.0.1", "::1")
APP_SCHEMES = ("cursor", "vscode", "vscode-insiders")
_CHALLENGE_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")
_VERIFIER_RE = re.compile(r"^[A-Za-z0-9._~-]{43,128}$")

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type, accept, mcp-protocol-version",
    "Access-Control-Max-Age": "86400",
}


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _json(body, status=200, cache="no-store"):
    return Response(json.dumps(body), status=status, mimetype="application/json",
                    headers={**CORS, "Cache-Control": cache})


def _error(code, description, status=400):
    return _json({"error": code, "error_description": description}, status)


def _preflight():
    return Response(status=204, headers=CORS)


# --- Discovery documents -----------------------------------------------------
# minigolfscoretracker.com serves static copies of both (app-view/public/
# connector/*.json) so they answer even while this API is asleep.
# tests/test_connector.py fails if the copies drift.

def protected_resource_metadata():
    return {
        "resource": RESOURCE,
        "authorization_servers": [ISSUER],
        "scopes_supported": [SCOPE],
        "bearer_methods_supported": ["header"],
        "resource_name": "Mini Golf Score Tracker",
        "resource_documentation": ISSUER + "/connect",
    }


def authorization_server_metadata():
    return {
        "issuer": ISSUER,
        "authorization_endpoint": ISSUER + "/oauth/authorize",
        "token_endpoint": ISSUER + "/oauth/token",
        "registration_endpoint": ISSUER + "/oauth/register",
        "revocation_endpoint": ISSUER + "/oauth/revoke",
        "scopes_supported": [SCOPE],
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none"],
        "revocation_endpoint_auth_methods_supported": ["none"],
        "code_challenge_methods_supported": ["S256"],
        "authorization_response_iss_parameter_supported": True,
        "service_documentation": ISSUER + "/connect",
    }


@bp.route("/.well-known/oauth-protected-resource", methods=["GET", "OPTIONS"])
@bp.route("/.well-known/oauth-protected-resource/mcp", methods=["GET", "OPTIONS"])
def protected_resource():
    if request.method == "OPTIONS":
        return _preflight()
    return _json(protected_resource_metadata(), cache="public, max-age=3600")


@bp.route("/.well-known/oauth-authorization-server", methods=["GET", "OPTIONS"])
def authorization_server():
    if request.method == "OPTIONS":
        return _preflight()
    return _json(authorization_server_metadata(), cache="public, max-age=3600")


# --- Registration ------------------------------------------------------------

def _redirect_uri_ok(uri) -> bool:
    """https anywhere, http only to this computer, or a known desktop app.
    Everything else (javascript:, data:, plain http) is refused."""
    if not isinstance(uri, str) or not 0 < len(uri) <= 1000 or re.search(r"[\s\\\x00-\x1f\x7f]", uri):
        return False
    try:
        parts = urlsplit(uri)
        host = parts.hostname
        parts.port  # raises on a bad port
    except ValueError:
        return False
    if parts.fragment or "#" in uri or "@" in parts.netloc or not host:
        return False
    if parts.scheme == "https":
        return True
    if parts.scheme == "http":
        return host in LOOPBACK
    return parts.scheme in APP_SCHEMES


def _redirect_uri_matches(registered: list, uri) -> bool:
    if not _redirect_uri_ok(uri):
        return False
    if uri in registered:
        return True
    # A desktop client picks a free port each time (RFC 8252 section 7.3).
    asked = urlsplit(uri)
    if asked.scheme != "http":
        return False
    for known in map(urlsplit, registered):
        if (known.scheme == "http" and known.hostname == asked.hostname
                and known.path == asked.path and known.query == asked.query):
            return True
    return False


@bp.route("/oauth/register", methods=["POST", "OPTIONS"])
@limiter.limit(OAUTH_LIMITS)
def register_client():
    if request.method == "OPTIONS":
        return _preflight()
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _error("invalid_client_metadata", "Send a JSON object.")
    uris = data.get("redirect_uris")
    if not isinstance(uris, list) or not 1 <= len(uris) <= 10 or not all(map(_redirect_uri_ok, uris)):
        return _error("invalid_redirect_uri", "redirect_uris must be 1 to 10 https or localhost addresses.")
    name = re.sub(r"[^\w .,()&'+/-]", "", " ".join(str(data.get("client_name") or "").split()))[:60].strip()
    name = name or "An assistant"
    client_id = "mgc_" + secrets.token_urlsafe(24)
    now = int(time.time())
    with get_db() as conn:
        conn.cursor().execute(
            "INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)",
            (client_id, name, json.dumps(uris), now))
        conn.commit()
    return _json({
        "client_id": client_id,
        "client_id_issued_at": now,
        "client_name": name,
        "redirect_uris": uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
        "scope": SCOPE,
    }, 201)


def _get_client(client_id):
    if not isinstance(client_id, str) or not client_id:
        return None
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = ?",
                    (client_id,))
        row = cur.fetchone()
    return {"client_id": row[0], "client_name": row[1], "redirect_uris": json.loads(row[2])} if row else None


# --- Asking the person -------------------------------------------------------

@bp.get("/oauth/authorize")
def authorize():
    """Only forwards to the page. minigolfscoretracker.com does the same
    redirect itself (netlify.toml), so this is for running locally."""
    return redirect(CONNECT_PAGE + "?" + request.query_string.decode("latin-1"), 302)


def _with_params(uri, params):
    parts = urlsplit(uri)
    query = parse_qsl(parts.query, keep_blank_values=True) + [(k, v) for k, v in params.items() if v]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))


def _resource_ok(value) -> bool:
    return not value or (isinstance(value, str) and value.rstrip("/") in (RESOURCE, ISSUER))


def _check_request(p):
    """(client, problem). A problem here is shown to the person and never sent
    anywhere: until client and redirect_uri check out, the address isn't
    trusted. The other checks could go back to the assistant, but every
    assistant in use sends them correctly, so one rule keeps this simple."""
    client = _get_client(p.get("client_id"))
    if not client:
        return None, "This connection request isn't one we know. Go back to your assistant and connect again."
    if not _redirect_uri_matches(client["redirect_uris"], p.get("redirect_uri")):
        return None, "This connection request has the wrong return address, so we stopped it."
    if p.get("response_type") != "code":
        return None, "This connection request isn't a kind we support."
    if p.get("code_challenge_method") != "S256" or not _CHALLENGE_RE.match(str(p.get("code_challenge") or "")):
        return None, "This connection request is missing a security check, so we stopped it."
    if not _resource_ok(p.get("resource")):
        return None, "This connection request is for a different service."
    if len(str(p.get("state") or "")) > 4000:
        return None, "This connection request is too long."
    return client, None


@api_bp.post("/oauth/request")
def describe_request():
    """What the approval page shows. No sign-in needed: nothing private."""
    p = request.get_json(silent=True)
    client, problem = _check_request(p if isinstance(p, dict) else {})
    if problem:
        return jsonify({"error": problem}), 400
    parts = urlsplit(p["redirect_uri"])
    local = parts.hostname in LOOPBACK or parts.scheme in APP_SCHEMES
    return jsonify({
        "client_name": client["client_name"],
        # The name is whatever the assistant called itself. The address is
        # where the access really goes, so the page shows both.
        "returns_to": "an app on this computer" if local else parts.hostname,
    })


@api_bp.post("/oauth/decision")
@token_required
def decide(current_user):
    p = request.get_json(silent=True)
    p = p if isinstance(p, dict) else {}
    client, problem = _check_request(p)
    if problem:
        return jsonify({"error": problem}), 400
    back = {"state": p.get("state"), "iss": ISSUER}
    if p.get("allow") is not True:
        return jsonify({"redirect_to": _with_params(p["redirect_uri"], {"error": "access_denied", **back})})
    code = secrets.token_urlsafe(32)
    now = int(time.time())
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT 1 FROM users WHERE id = ?", (current_user["user_id"],))
        if cur.fetchone() is None:
            return jsonify({"error": "That account no longer exists."}), 401
        # Old enough that a replayed code is worthless anyway.
        cur.execute("DELETE FROM oauth_codes WHERE expires_at < ?", (now - 86400,))
        cur.execute(
            "INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (_hash(code), client["client_id"], current_user["user_id"], p["redirect_uri"],
             p["code_challenge"], now + CODE_SECONDS))
        conn.commit()
    return jsonify({"redirect_to": _with_params(p["redirect_uri"], {"code": code, **back})})


# --- Tokens ------------------------------------------------------------------

def _end_grant(cur, grant_id):
    cur.execute("DELETE FROM oauth_tokens WHERE grant_id = ?", (grant_id,))
    cur.execute("DELETE FROM oauth_grants WHERE id = ?", (grant_id,))


def _issue(cur, grant_id, now):
    access, refresh = "mga_" + secrets.token_urlsafe(32), "mgr_" + secrets.token_urlsafe(32)
    cur.execute("DELETE FROM oauth_tokens WHERE grant_id = ? AND expires_at < ?", (grant_id, now))
    cur.execute(
        "INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, 'access', ?), "
        "(?, ?, 'refresh', ?)",
        (_hash(access), grant_id, now + ACCESS_SECONDS, _hash(refresh), grant_id, now + REFRESH_SECONDS))
    return {"access_token": access, "token_type": "Bearer", "expires_in": ACCESS_SECONDS,
            "refresh_token": refresh, "scope": SCOPE}


@bp.route("/oauth/token", methods=["POST", "OPTIONS"])
@limiter.limit(OAUTH_LIMITS)
def token():
    if request.method == "OPTIONS":
        return _preflight()
    f = request.form
    if not _resource_ok(f.get("resource")):
        return _error("invalid_target", "That token is for a different service.")
    if f.get("grant_type") == "authorization_code":
        return _swap_code(f)
    if f.get("grant_type") == "refresh_token":
        return _refresh(f)
    return _error("unsupported_grant_type", "Use authorization_code or refresh_token.")


def _swap_code(f):
    bad = lambda: _error("invalid_grant", "That code is not valid. Connect again.")
    code_hash, now = _hash(f.get("code") or ""), int(time.time())
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT client_id, user_id, redirect_uri, code_challenge, expires_at, grant_id "
                    "FROM oauth_codes WHERE code_hash = ?", (code_hash,))
        row = cur.fetchone()
        if not row:
            return bad()
        client_id, user_id, redirect_uri, challenge, expires_at, _ = row
        verifier = f.get("code_verifier") or ""
        computed = base64.urlsafe_b64encode(
            hashlib.sha256(verifier.encode("utf-8")).digest()).rstrip(b"=").decode()
        if (now > expires_at or f.get("client_id") != client_id or f.get("redirect_uri") != redirect_uri
                or not _VERIFIER_RE.match(verifier) or not secrets.compare_digest(computed, challenge)):
            return bad()
        grant_id = "g_" + secrets.token_urlsafe(16)
        # One statement claims the code, so two swaps racing can't both win.
        cur.execute("UPDATE oauth_codes SET grant_id = ? WHERE code_hash = ? AND grant_id IS NULL",
                    (grant_id, code_hash))
        if cur.rowcount != 1:
            conn.rollback()
            cur.execute("SELECT grant_id FROM oauth_codes WHERE code_hash = ?", (code_hash,))
            used = cur.fetchone()
            if used and used[0]:
                _end_grant(cur, used[0])
                conn.commit()
            return bad()
        cur.execute("INSERT INTO oauth_grants (id, user_id, client_id, created_at, last_used_at) "
                    "VALUES (?, ?, ?, ?, ?)", (grant_id, user_id, client_id, now, now))
        tokens = _issue(cur, grant_id, now)
        conn.commit()
    return _json(tokens)


def _refresh(f):
    bad = lambda: _error("invalid_grant", "This connection has ended. Connect again.")
    token_hash, now = _hash(f.get("refresh_token") or ""), int(time.time())
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT t.grant_id, t.expires_at, g.client_id FROM oauth_tokens t "
                    "JOIN oauth_grants g ON g.id = t.grant_id "
                    "WHERE t.token_hash = ? AND t.kind = 'refresh'", (token_hash,))
        row = cur.fetchone()
        if not row or now > row[1] or f.get("client_id") != row[2]:
            return bad()
        grant_id = row[0]
        cur.execute("UPDATE oauth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL",
                    (now, token_hash))
        if cur.rowcount != 1:
            cur.execute("SELECT used_at FROM oauth_tokens WHERE token_hash = ?", (token_hash,))
            used = cur.fetchone()
            if not used or now - used[0] > REFRESH_RETRY_SECONDS:
                _end_grant(cur, grant_id)
                conn.commit()
                return bad()
        tokens = _issue(cur, grant_id, now)
        conn.commit()
    return _json(tokens)


@bp.route("/oauth/revoke", methods=["POST", "OPTIONS"])
@limiter.limit(OAUTH_LIMITS)
def revoke():
    """RFC 7009: always 200, so it can't be used to test tokens."""
    if request.method == "OPTIONS":
        return _preflight()
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT grant_id FROM oauth_tokens WHERE token_hash = ?",
                    (_hash(request.form.get("token") or ""),))
        row = cur.fetchone()
        if row:
            _end_grant(cur, row[0])
            conn.commit()
    return _json({})


def user_for_access_token(token_value: str):
    """{user_id, username} for a live connector token, else None."""
    now = int(time.time())
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT u.id, u.username, g.id, g.last_used_at FROM oauth_tokens t "
                    "JOIN oauth_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id "
                    "WHERE t.token_hash = ? AND t.kind = 'access' AND t.expires_at >= ?",
                    (_hash(token_value), now))
        row = cur.fetchone()
        if not row:
            return None
        if now - (row[3] or 0) > 3600:  # hourly is plenty for "last used"
            cur.execute("UPDATE oauth_grants SET last_used_at = ? WHERE id = ?", (now, row[2]))
            conn.commit()
    return {"user_id": row[0], "username": row[1]}


# --- Account Settings: see and end connections -------------------------------

@api_bp.get("/connections")
@token_required
def list_connections(current_user):
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT g.id, c.client_name, g.created_at, g.last_used_at FROM oauth_grants g "
                    "JOIN oauth_clients c ON c.client_id = g.client_id "
                    "WHERE g.user_id = ? AND EXISTS (SELECT 1 FROM oauth_tokens t "
                    "WHERE t.grant_id = g.id AND t.expires_at >= ?) ORDER BY g.created_at DESC",
                    (current_user["user_id"], int(time.time())))
        rows = cur.fetchall()
    return jsonify([{"id": r[0], "name": r[1], "connected_at": r[2], "last_used_at": r[3]} for r in rows])


@api_bp.delete("/connections/<grant_id>")
@token_required
def end_connection(current_user, grant_id):
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT 1 FROM oauth_grants WHERE id = ? AND user_id = ?",
                    (grant_id, current_user["user_id"]))
        if cur.fetchone() is None:
            return jsonify({"error": "Not found"}), 404
        _end_grant(cur, grant_id)
        conn.commit()
    return "", 204
