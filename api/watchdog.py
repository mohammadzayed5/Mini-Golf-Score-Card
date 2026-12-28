"""Restarts the server process when a request gets stuck.

On 2026-12-28 requests froze forever on Render, past the 30 s database
timeout. Each one kept a worker thread, and once all four were taken the whole
API stopped answering. gunicorn's --timeout does not catch this: with threaded
workers it only checks that the main loop is alive.

If a request runs longer than LIMIT seconds, this prints where every thread is
(look for "watchdog" in Render's logs) and exits; gunicorn starts a new worker
right away.
"""
import faulthandler
import os
import sys
import threading
import time

# The slowest normal request, a connector course search with both map services
# and the database slow, stays under this.
LIMIT = 90
CHECK_EVERY = 5


class Watchdog:
    def __init__(self, wsgi_app, limit=LIMIT, check_every=CHECK_EVERY):
        self._app = wsgi_app
        self._limit = limit
        self._check_every = check_every
        self._running = {}
        self._lock = threading.Lock()
        threading.Thread(target=self._watch, daemon=True, name="watchdog").start()

    def __call__(self, environ, start_response):
        key = object()
        with self._lock:
            self._running[key] = (time.monotonic(), environ.get("REQUEST_METHOD"), environ.get("PATH_INFO"))
        try:
            return self._app(environ, start_response)
        finally:
            with self._lock:
                del self._running[key]

    def _watch(self):
        while True:
            time.sleep(self._check_every)
            now = time.monotonic()
            with self._lock:
                stuck = [(m, p) for started, m, p in self._running.values() if now - started > self._limit]
            if stuck:
                # Method and first path part only: paths can hold share codes.
                names = ", ".join(f"{m} /{'/'.join((p or '').split('/')[1:3])}" for m, p in stuck)
                print(f"watchdog: stuck over {self._limit}s: {names}. Restarting.", file=sys.stderr, flush=True)
                faulthandler.dump_traceback(all_threads=True)
                os._exit(1)
