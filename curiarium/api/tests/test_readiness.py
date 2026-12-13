"""The readiness gate: starting, ready - and what a client can tell apart.

Three states exist for a client, and this module pins the two that are ours:

1. not listening - no socket, the shell shows "unreachable" (uvicorn's own bind);
2. listening but not ready - the socket is bound while the boot thread runs the
   migrations, every route but ``/health`` answers 503 with a reason;
3. ready - everything answers normally.

A fourth state, a busy database, is `db_retry`'s 503 (+ ``Retry-After``) and not
this module's; that is exactly why the readiness 503 also carries
``X-API-State: starting``, so a client can tell the two apart without a body.

A failure in these tests would mean the shipped threaded boot either lets a
request read a half-migrated database (the gate is not closed) or never opens
(the boot thread never reaches ``mark_ready``).
"""

import threading
import time

from fastapi.testclient import TestClient

import main
import readiness
from version import __version__

START_DEADLINE_SECONDS = 10.0
POLL_SECONDS = 0.02


def test_the_gate_closes_while_booting_and_opens_when_ready(monkeypatch) -> None:
    """AC-1 + AC-2 in one process: 503 with the reason, then 200 with no restart."""
    monkeypatch.setattr(readiness, "BOOT_INLINE", False)
    gate = threading.Event()
    # The boot thread resolves `main.run_migrations` at call time, so this patch
    # is what holds the boot in "starting". The real migrations still run once
    # the gate opens: the rest of the boot tail (`resume_on_startup`, the prunes)
    # reads the tables they create.
    real_run_migrations = main.run_migrations

    def gated_run_migrations(engine_arg) -> None:
        gate.wait(30)
        real_run_migrations(engine_arg)

    monkeypatch.setattr(main, "run_migrations", gated_run_migrations)
    readiness.mark_starting(readiness.STARTING_REASON)
    try:
        # The lifespan yields immediately in threaded mode, so the client is up
        # before the (blocked) boot finishes.
        with TestClient(main.app) as client:
            refused = client.get("/assets", headers={"Origin": "http://localhost:5173"})
            assert refused.status_code == 503
            body = refused.json()
            assert body["state"] == "starting"
            assert body["detail"]
            headers = refused.headers
            assert headers["Retry-After"] == readiness.RETRY_AFTER
            # The CORS middleware is outside Readiness, so even this 503 the
            # browser can show.
            assert headers["access-control-allow-origin"] == "http://localhost:5173"
            assert headers["X-Request-ID"]
            assert headers[readiness.STATE_HEADER] == "starting"

            starting_health = client.get("/health")
            assert starting_health.status_code == 503
            starting_body = starting_health.json()
            assert starting_body["ok"] is False
            assert starting_body["state"] == "starting"
            assert isinstance(starting_body["reason"], str) and starting_body["reason"]
            assert starting_body["version"] == __version__

            gate.set()
            deadline = time.monotonic() + START_DEADLINE_SECONDS
            while time.monotonic() < deadline:
                ready_health = client.get("/health")
                if ready_health.status_code == 200:
                    break
                time.sleep(POLL_SECONDS)
            assert ready_health.status_code == 200
            assert ready_health.json() == {
                "ok": True,
                "state": "ready",
                "auth_required": True,
                "version": __version__,
            }
            # Same process, no restart: the gate is open.
            assert client.get("/assets").status_code == 401
    finally:
        # A failure must never leave the boot thread blocked on the gate: it
        # would outlive the test and hang the suite.
        gate.set()


def test_the_ready_state_is_invisible_on_the_wire(monkeypatch) -> None:
    """The inline boot (the tests' pinned path) reports ready and nothing else."""
    # `monkeypatch` restored BOOT_INLINE to the conftest pin (True) after the
    # previous test; a fresh inline boot must end `ready`.
    assert readiness.BOOT_INLINE is True
    with TestClient(main.app) as client:
        health = client.get("/health")
        assert health.status_code == 200
        body = health.json()
        assert body["state"] == "ready"
        assert "reason" not in body
        assert client.get("/assets").status_code != 503
