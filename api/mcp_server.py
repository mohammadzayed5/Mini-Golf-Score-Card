"""The connector endpoint: Model Context Protocol over Streamable HTTP at /mcp.

Stateless: each POST carries one JSON-RPC message and gets one JSON reply. GET
returns 405, which the spec allows for a server that never streams. Sign-in is
in oauth.py, the tools are in mcp_tools.py.
"""
import hashlib
import json
import traceback

from flask import Blueprint, Response, request

from mcp_tools import ToolError, call_tool, tool_list
from oauth import ISSUER, user_for_access_token
from rate_limits import limiter, MCP_LIMITS

bp = Blueprint("mcp", __name__)

SUPPORTED_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")

INSTRUCTIONS = (
    "Mini Golf Score Tracker keeps score for mini golf (putt-putt, crazy golf, adventure golf). "
    "Through this connection you work with the signed-in person's own games, players and saved "
    "courses, plus public course ratings and leaderboards. The lowest total wins and ties share "
    "the win. The account has one login but many player names: if you need to know which player "
    "is the person themselves, ask. Holes are numbered from 1; null means a hole has no score "
    "yet, and 0 is a real score. Finishing or deleting a game, adding a past game, and edits that "
    "erase scores or change a finished game take two steps: the first call changes nothing and "
    "returns a summary and a confirm_code. Show the summary, and only after the person agrees "
    "call again with the same arguments plus the code. For a photo of a paper scorecard, read it, "
    "use add_past_game, send null for any score you can't read instead of guessing, and point out any "
    "number you were unsure of. Rate a course only with the stars the person chose. Times are UTC. Course "
    "listings come from OpenStreetMap contributors; credit them when you show course details."
)

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": ("authorization, content-type, accept, mcp-protocol-version, "
                                     "mcp-session-id, last-event-id"),
    "Access-Control-Expose-Headers": "www-authenticate, mcp-session-id, mcp-protocol-version",
    "Access-Control-Max-Age": "86400",
}


def _json(body, status=200, headers=None):
    return Response(json.dumps(body), status=status, mimetype="application/json",
                    headers={**CORS, "Cache-Control": "no-store", **(headers or {})})


def _challenge(description=None):
    www = f'Bearer resource_metadata="{ISSUER}/.well-known/oauth-protected-resource/mcp", scope="minigolf"'
    if description:
        www += f', error="invalid_token", error_description="{description}"'
    return _json({"error": "invalid_token" if description else "unauthorized",
                  "error_description": description or "Sign in to Mini Golf Score Tracker to use this connector."},
                 401, {"WWW-Authenticate": www})


def _connection_key():
    """Count requests per connection: everyone's arrive from the same few
    addresses, so counting by address would make strangers share one limit."""
    header = request.headers.get("Authorization") or ""
    return "mcp:" + hashlib.sha256(header.encode("utf-8", "replace")).hexdigest()


def _reply(msg_id, result):
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def _fail(msg_id, code, message):
    return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}}


def _tool_error(msg_id, text):
    return _reply(msg_id, {"content": [{"type": "text", "text": text}], "isError": True})


def _handle(user, msg):
    """One JSON-RPC message in, one reply out, or None for a notification."""
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
        return _fail(msg.get("id") if isinstance(msg, dict) else None, -32600, "Invalid request")
    if "id" not in msg:
        return None
    method, msg_id = msg["method"], msg["id"]
    params = msg.get("params") if msg.get("params") is not None else {}
    if not isinstance(params, dict):
        return _fail(msg_id, -32602, "params must be an object")
    if method == "initialize":
        asked = params.get("protocolVersion")
        return _reply(msg_id, {
            "protocolVersion": asked if asked in SUPPORTED_VERSIONS else SUPPORTED_VERSIONS[0],
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "mini-golf-score-tracker", "title": "Mini Golf Score Tracker",
                           "version": "1.0.0", "websiteUrl": ISSUER,
                           "icons": [
                               {"src": f"{ISSUER}/icon-192.png", "mimeType": "image/png", "sizes": ["192x192"]},
                               {"src": f"{ISSUER}/icon-512.png", "mimeType": "image/png", "sizes": ["512x512"]},
                           ]},
            "instructions": INSTRUCTIONS,
        })
    if method == "ping":
        return _reply(msg_id, {})
    if method == "tools/list":
        return _reply(msg_id, {"tools": tool_list()})
    if method == "tools/call":
        name = params.get("name")
        args = params.get("arguments") if params.get("arguments") is not None else {}
        try:
            result = call_tool(user, name, args)
        except ToolError as e:
            return _tool_error(msg_id, str(e))
        except Exception:
            # The traceback goes to the server log only.
            print(f"connector tool {name!r} failed: {traceback.format_exc()}", flush=True)
            return _tool_error(msg_id, "Mini Golf Score Tracker hit an unexpected problem. "
                                       "Check whether the change was saved before trying again.")
        return _reply(msg_id, {"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
                               "structuredContent": result})
    return _fail(msg_id, -32601, f"Method not found: {method[:80]}")


@bp.route("/mcp", methods=["GET", "POST", "DELETE", "OPTIONS"], strict_slashes=False)
@limiter.limit(MCP_LIMITS, key_func=_connection_key)
def endpoint():
    if request.method == "OPTIONS":
        return Response(status=204, headers=CORS)
    scheme, _, token = (request.headers.get("Authorization") or "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return _challenge()
    user = user_for_access_token(token.strip())
    if not user:
        return _challenge("This connection has expired or was ended. Connect again.")
    if request.method != "POST":
        return Response(status=405, headers={**CORS, "Allow": "POST"})
    try:
        msg = json.loads(request.get_data(as_text=True))
    except ValueError:
        return _json(_fail(None, -32700, "Parse error"), 400)
    reply = _handle(user, msg)
    return Response(status=202, headers=CORS) if reply is None else _json(reply)
