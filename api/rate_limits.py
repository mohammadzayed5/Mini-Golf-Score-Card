"""
Rate limiting for the API.

The limiter lives in its own module so blueprints (auth.py) can import it
without importing app.py, which would be a circular import.

Counters are kept in memory. That is correct for how this API runs on Render:
one gunicorn worker (`-k gthread -w 1`), so every request sees the same
counters. If the API ever runs more than one worker or instance, point
RATELIMIT_STORAGE_URI at Redis so the workers share one set of counters.
"""
import os

from flask import jsonify
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address

# Applies to every route that does not set its own limit. High enough that a
# group scoring a round on one shared connection never reaches it.
DEFAULT_LIMITS = ["120 per minute"]

# Sign-up and login are the routes a stranger can call without a token, and
# both run PBKDF2, which is slow on purpose. Keep them much tighter.
REGISTER_LIMITS = "5 per minute; 20 per hour"
LOGIN_LIMITS = "10 per minute; 50 per hour"

# Live shared scorecards. Every phone in a group polls GET /api/shared/<code>
# every ~3.5s (about 17 a minute each), and a group on one Wi-Fi shares one
# IP, so these get their own, roomier limits instead of DEFAULT_LIMITS.
# A route with its own limit is not also counted against the default.
# Guessing codes stays hopeless: 31^6 is ~890 million codes.
SHARED_READ_LIMITS = "300 per minute"
SHARED_WRITE_LIMITS = "200 per minute"
SHARE_CREATE_LIMITS = "20 per minute"

# Course places. Reads are cheap; ratings are writes anyone can make.
PLACE_READ_LIMITS = "60 per minute"
PLACE_RATING_LIMITS = "10 per minute; 60 per hour"

# Connector. Requests arrive through minigolfscoretracker.com and from the
# assistants' own servers, so many people share one address. Sign-in codes and
# tokens are too long to guess; /mcp is counted per connection (mcp_server.py).
OAUTH_LIMITS = "120 per minute"
MCP_LIMITS = "120 per minute"

limiter = Limiter(
    key_func=get_remote_address,
    default_limits=DEFAULT_LIMITS,
    storage_uri=os.environ.get("RATELIMIT_STORAGE_URI", "memory://"),
    # Send X-RateLimit-* and Retry-After so the app can tell the user when to retry.
    headers_enabled=True,
)


def init_limits(app):
    """Attach the limiter to the app and return JSON, not HTML, on a 429."""
    limiter.init_app(app)

    @app.errorhandler(429)
    def too_many_requests(e):
        return jsonify({"error": "Too many attempts. Please wait a minute and try again."}), 429
