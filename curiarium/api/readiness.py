"""Process readiness: is this API booted far enough to answer a request?

Two states, and only two:

- ``starting``: the process is up and the socket may already be bound, but the
  database-dependent boot tail (migrations first) has not finished. Every route
  except ``/health`` answers 503 with the reason and a ``Retry-After``; ``/health``
  answers 503 with the same reason in its body.
- ``ready``: the boot tail finished; every request is served normally.

Why this module exists at all: plain uvicorn (uvicorn[standard]==0.52.1) runs
``lifespan.startup()`` BEFORE ``loop.create_server``, so today a request is never
served before boot finishes and "listening but not ready" does not exist. That is
also why the container starts through ``api/serve.py``, which still calls
``uvicorn.run("main:app", ...)`` and relies on the same ordering: nothing can
connect until the lifespan returns. The threaded boot below
is what creates a listening-but-not-ready window, and this middleware is what
makes that window safe - nothing reaches a route until the state is ``ready``.
The state is only meaningful because of the pair: a gate with nothing behind it
(or a thread with no gate) would let a request read a half-migrated database.

``BOOT_INLINE`` is a module CONSTANT and must NEVER become an env read. A new
operator-tunable key would fail
``tests/test_deploy_manifest_env.py::test_every_operator_tunable_api_key_is_forwarded``,
and an env-default-ON with no Dockerfile ``ENV`` would make the threaded boot
dead code in production. The suite pins it to ``True`` in ``tests/conftest.py``
so the ~377 ``with TestClient(app)`` sites keep booting inline.
"""

import threading

from fastapi.responses import JSONResponse

STARTING = "starting"
READY = "ready"
STARTING_REASON = "The API is starting up: the database is not ready yet."
# A follower worker under `API_WORKERS > 1` (Mf-88az): it serves requests, and
# this is why it cannot answer yet. The leader's boot marker opens the gate.
WAITING_FOR_LEADER_REASON = (
    "The API is starting up: waiting for the leading worker to finish the schema migrations."
)
RETRY_AFTER = "2"
HEALTH_PATH = "/health"

# Shipped default: boot on one daemon thread so the socket can bind while the
# migrations run. Tests flip this constant to ``True``; see the module docstring.
BOOT_INLINE = False

# Header markers for the readiness 503. They exist because the web client's
# ``assertOk`` is synchronous and cannot read a response body, so the middleware
# mirrors the body's ``state``/``detail`` into these two headers. ``Retry-After``
# cannot be the marker: the DatabaseBusy 503 sends it too.
STATE_HEADER = "X-API-State"
REASON_HEADER = "X-API-Reason"

# A threading.Lock, not asyncio: the boot thread and the event loop both touch
# this state, so the guard has to be process-wide, not loop-local.
_lock = threading.Lock()
_state = STARTING
_reason = STARTING_REASON


def mark_starting(reason: str) -> None:
    """Record that the process is not ready yet, and why."""
    global _state, _reason
    with _lock:
        _state = STARTING
        _reason = reason


def mark_ready() -> None:
    """Record that the boot tail finished; the gate opens."""
    global _state, _reason
    with _lock:
        _state = READY
        _reason = ""


def snapshot() -> tuple[str, str]:
    """The state and its reason, read as one pair.

    One reader shared by the middleware and ``/health`` so the two can never
    disagree about the same moment. The reason is ``""`` when ready.
    """
    with _lock:
        return _state, _reason


def _latin1_safe(value: str) -> str:
    """Header values must be latin-1 safe; fall back to ascii when they are not."""
    try:
        value.encode("latin-1")
    except UnicodeEncodeError:
        return value.encode("ascii", "replace").decode("ascii")
    return value


class ReadinessMiddleware:
    """Answer 503 on every route but ``/health`` until the boot tail finishes.

    A 503 is "not now", never 500: the request was fine, the process is not.
    Login/refresh/first-run are gated too - they read the users/sessions tables
    that ``run_migrations`` creates.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        if scope["path"] == HEALTH_PATH:
            # Health always answers: it IS the "why can nothing else answer".
            await self.app(scope, receive, send)
            return
        state, reason = snapshot()
        if state == READY:
            await self.app(scope, receive, send)
            return
        response = JSONResponse(
            status_code=503,
            content={"detail": reason, "state": STARTING},
            headers={
                "Retry-After": RETRY_AFTER,
                STATE_HEADER: STARTING,
                REASON_HEADER: _latin1_safe(reason),
            },
        )
        await response(scope, receive, send)


# Import enters `starting`: the process is not ready until the boot tail says so.
mark_starting(STARTING_REASON)
