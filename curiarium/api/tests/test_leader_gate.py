"""The leader gate (Mf-88az): with more than one worker, exactly one process boots.

Every gate-engaging test holds the lock in a LOCAL `Claim` and never calls
`leader.hold()`: `hold()` sets the module global `_HELD`, which would both fake a
leader and let TestClient's shutdown `release_held()` steal the claim the test
still needs. The lifetime tests that reach the gate point `leader.lock_path` at
their own `tmp_path` so the shared conftest database directory keeps no lock pair
behind for test 1 to trip over.

`leader` and `serve` are the two modules this ticket adds, so each test imports
them where it uses them, keeping a test's failure its own instead of a
whole-module collection error.
"""

import asyncio
import hashlib
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import asset_service
import auth
import config
import db
import main
import oidc
import operations_runner
import readiness
import session_prune
import snapshot_schedule

POLL_SECONDS = 0.02
FOLLOWER_TICK_SECONDS = 0.02


class Spy:
    """A call counter that may call through to the real function."""

    def __init__(self, target=None) -> None:
        self._target = target
        self._lock = threading.Lock()
        self.call_count = 0

    def __call__(self, *args, **kwargs):
        with self._lock:
            self.call_count += 1
        if self._target is None:
            return None
        return self._target(*args, **kwargs)


def _install_singleton_spies(monkeypatch: pytest.MonkeyPatch, *, sweep_calls_through: bool) -> dict:
    """Spy every singleton `_boot_database` starts, through the modules it reads."""
    sweep_target = asset_service.sweep_staging_dir if sweep_calls_through else None
    spies = {
        "run_migrations": Spy(main.run_migrations),
        "backfill_embedded_thumbnails": Spy(),
        "reconcile_thumb_versions": Spy(),
        "backfill_prepared_print_metadata": Spy(),
        "sweep_staging_dir": Spy(sweep_target),
        "operations_run_forever": Spy(),
        "start_mount_import": Spy(),
        "session_prune_run_forever": Spy(),
        "snapshot_run_forever": Spy(),
    }
    monkeypatch.setattr(main, "run_migrations", spies["run_migrations"])
    monkeypatch.setattr(main, "backfill_embedded_thumbnails", spies["backfill_embedded_thumbnails"])
    monkeypatch.setattr(main, "reconcile_thumb_versions", spies["reconcile_thumb_versions"])
    monkeypatch.setattr(main, "backfill_prepared_print_metadata", spies["backfill_prepared_print_metadata"])
    monkeypatch.setattr(asset_service, "sweep_staging_dir", spies["sweep_staging_dir"])
    monkeypatch.setattr(operations_runner, "run_forever", spies["operations_run_forever"])
    monkeypatch.setattr(operations_runner, "start_mount_import", spies["start_mount_import"])
    monkeypatch.setattr(session_prune, "run_forever", spies["session_prune_run_forever"])
    monkeypatch.setattr(snapshot_schedule, "run_forever", spies["snapshot_run_forever"])
    return spies


def _enable_every_singleton(monkeypatch: pytest.MonkeyPatch) -> None:
    """Turn on what conftest pins off, so a boot that ran would start every singleton."""
    monkeypatch.setattr(config, "SNAPSHOT_SCHEDULE_ENABLED", True)
    monkeypatch.setattr(operations_runner, "BACKGROUND_ENABLED", True)
    monkeypatch.setattr(main, "mount_import_should_run", lambda: True)


def _wait_health(client: TestClient, expected_status: int, timeout: float) -> int:
    deadline = time.monotonic() + timeout
    status = client.get("/health").status_code
    while status != expected_status and time.monotonic() < deadline:
        time.sleep(POLL_SECONDS)
        status = client.get("/health").status_code
    return status


def _wait_for_counts(spies: dict, expected: int, timeout: float) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if all(spy.call_count == expected for spy in spies.values()):
            return
        time.sleep(POLL_SECONDS)


# --- 1: the default single-worker path is today's, byte for byte -------------


def test_single_worker_default_takes_no_lock(monkeypatch: pytest.MonkeyPatch) -> None:
    """AC "default=1 unchanged": no lock pair, no claim, migrations still run."""
    import leader

    monkeypatch.delenv("API_WORKERS", raising=False)
    monkeypatch.setattr(config, "API_WORKERS", 1)
    assert leader.leader_needed() is False
    claims: list = []
    real_claim = leader.claim

    def spy_claim(*args, **kwargs):
        claims.append((args, kwargs))
        return real_claim(*args, **kwargs)

    monkeypatch.setattr(leader, "claim", spy_claim)
    migrations = Spy(main.run_migrations)
    monkeypatch.setattr(main, "run_migrations", migrations)

    assert db.DB_URL.startswith("sqlite:///")
    db_dir = Path(db.DB_URL[len("sqlite:///"):]).resolve().parent
    lock_file = db_dir / leader.LOCK_FILENAME
    marker_file = db_dir / leader.READY_FILENAME
    assert not lock_file.exists(), f"a lock file was left behind by an earlier test: {lock_file}"
    assert not marker_file.exists(), f"a ready marker was left behind by an earlier test: {marker_file}"

    with TestClient(main.app) as client:
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["state"] == "ready"

    assert claims == [], "the default single-worker path must never try to claim the lock"
    assert migrations.call_count == 1, f"migrations ran {migrations.call_count} times"
    assert not lock_file.exists(), "the default single-worker path wrote a lock file"
    assert not marker_file.exists(), "the default single-worker path wrote a ready marker"


# --- 2: flock, per open file description ------------------------------------


def test_a_second_claim_in_the_same_process_is_refused(tmp_path: Path) -> None:
    import leader

    lock = tmp_path / leader.LOCK_FILENAME
    first = leader.claim(lock)
    assert first is not None, "the first claim of a free lock must win"
    try:
        assert isinstance(first.fd, int)
        assert first.path == lock
        assert lock.read_text().strip() == str(os.getpid())
        assert leader.claim(lock) is None, "a second claim in the same process must be refused"
    finally:
        first.release()
    first.release()  # idempotent on purpose

    marker = lock.with_name(leader.READY_FILENAME)
    marker.write_text(f"{os.getpid()}\n")
    second = leader.claim(lock)
    assert second is not None, "releasing the claim must let the next claim win"
    try:
        assert second.replacing is True, "a stale .ready marker means this claim replaces a leader"
        assert not marker.exists(), "the new claim must unlink the stale .ready marker"
    finally:
        second.release()

    third = leader.claim(lock)
    assert third is not None
    try:
        assert third.replacing is False
    finally:
        third.release()


# --- 3: the lock lives beside the database ----------------------------------


def test_the_lock_sits_beside_the_database(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    import leader

    assert db.DB_URL.startswith("sqlite:///")
    database = Path(db.DB_URL[len("sqlite:///"):]).resolve()
    assert leader.lock_path() == database.parent / leader.LOCK_FILENAME

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(db, "DB_URL", "sqlite:///./curiarium.db")
    relative = (tmp_path / "curiarium.db").resolve()
    assert leader.lock_path() == relative.parent / leader.LOCK_FILENAME

    monkeypatch.setattr(db, "DB_URL", "sqlite:///:memory:")
    memory_lock = leader.lock_path()
    digest = hashlib.sha1(b"sqlite:///:memory:").hexdigest()[:12]
    assert memory_lock.parent == Path(tempfile.gettempdir())
    assert memory_lock.name == f"curiarium-leader-{digest}.lock"

    monkeypatch.setattr(db, "DB_URL", "postgresql://vault@db/curiarium")
    server_lock = leader.lock_path()
    assert server_lock.parent == Path(tempfile.gettempdir())
    assert server_lock != memory_lock, "two different non-file URLs must not share a lock"


# --- 4: a follower serves and starts no singleton ---------------------------


def test_a_follower_serves_and_starts_no_singleton(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    import leader

    lock = tmp_path / leader.LOCK_FILENAME
    monkeypatch.setattr(leader, "lock_path", lambda: lock)
    monkeypatch.setattr(leader, "leader_needed", lambda: True)
    monkeypatch.setattr(leader, "FOLLOWER_TICK_SECONDS", FOLLOWER_TICK_SECONDS)
    monkeypatch.setattr(config, "OIDC_ENABLED", False)
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    _enable_every_singleton(monkeypatch)
    spies = _install_singleton_spies(monkeypatch, sweep_calls_through=False)

    held = leader.claim(lock)
    assert held is not None
    try:
        marker = lock.with_name(leader.READY_FILENAME)
        marker.write_text(f"{lock.read_text().strip()}\n")
        with TestClient(main.app) as client:
            assert _wait_health(client, 200, 5.0) == 200, "a follower must serve once the leader is booted"
            assert client.get("/bundles/detect").status_code == 200
            for name, spy in spies.items():
                assert spy.call_count == 0, f"a follower started {name} {spy.call_count} time(s)"
            time.sleep(0.2)
            for name, spy in spies.items():
                assert spy.call_count == 0, f"a follower started {name} {spy.call_count} time(s) after settling"
    finally:
        held.release()


def test_the_leader_starts_every_singleton_exactly_once(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """The leader-side companion: each singleton fires exactly once, never twice."""
    import leader

    lock = tmp_path / leader.LOCK_FILENAME
    monkeypatch.setattr(leader, "lock_path", lambda: lock)
    monkeypatch.setattr(leader, "leader_needed", lambda: True)
    monkeypatch.setattr(config, "OIDC_ENABLED", False)
    _enable_every_singleton(monkeypatch)
    spies = _install_singleton_spies(monkeypatch, sweep_calls_through=False)

    with TestClient(main.app) as client:
        _wait_for_counts(spies, 1, 5.0)
        for name, spy in spies.items():
            assert spy.call_count == 1, f"the leader started {name} {spy.call_count} time(s)"
        # A short settle window: a singleton started a second time is caught here.
        time.sleep(0.3)
        for name, spy in spies.items():
            assert spy.call_count == 1, f"the leader started {name} {spy.call_count} time(s) after settling"
        assert client.get("/health").status_code == 200

    marker = lock.with_name(leader.READY_FILENAME)
    assert not marker.exists(), "a graceful stop must unlink the leader's ready marker"


# --- 5: the follower gate: wait for the leader's marker ----------------------


def test_a_follower_waits_for_the_leader_to_boot(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    import leader

    lock = tmp_path / leader.LOCK_FILENAME
    monkeypatch.setattr(leader, "lock_path", lambda: lock)
    monkeypatch.setattr(leader, "leader_needed", lambda: True)
    monkeypatch.setattr(config, "OIDC_ENABLED", False)

    held = leader.claim(lock)
    assert held is not None
    try:
        with TestClient(main.app) as client:
            health = client.get("/health")
            assert health.status_code == 503
            body = health.json()
            assert body["state"] == "starting"
            assert body["reason"] == readiness.WAITING_FOR_LEADER_REASON
            assert health.headers["Retry-After"] == readiness.RETRY_AFTER

            refused = client.get("/bundles/detect")
            assert refused.status_code == 503
            assert refused.headers[readiness.STATE_HEADER] == "starting"

            marker = lock.with_name(leader.READY_FILENAME)
            marker.write_text(f"{lock.read_text().strip()}\n")
            assert _wait_health(client, 200, 2.0) == 200, "/health did not open within 2 s of the marker"
    finally:
        held.release()


def test_a_stale_pair_does_not_open_the_gate(tmp_path: Path) -> None:
    """A matching lock + ready pair with NO holder is stale, not a booted leader."""
    import leader

    lock = tmp_path / leader.LOCK_FILENAME
    marker = lock.with_name(leader.READY_FILENAME)

    held = leader.claim(lock)
    assert held is not None
    try:
        marker.write_text(f"{lock.read_text().strip()}\n")
        assert leader.boot_complete(lock) is True
    finally:
        held.release()

    stale = f"{os.getpid()}\n"
    lock.write_text(stale)
    marker.write_text(stale)
    assert leader.boot_complete(lock) is False, "an unheld lock/ready pair must never read as booted"


# --- 6: a follower takes over when the leader dies ---------------------------


def test_a_follower_takes_over_when_the_leader_dies(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    import leader

    lock = tmp_path / leader.LOCK_FILENAME
    monkeypatch.setattr(leader, "lock_path", lambda: lock)
    monkeypatch.setattr(leader, "leader_needed", lambda: True)
    monkeypatch.setattr(leader, "FOLLOWER_TICK_SECONDS", FOLLOWER_TICK_SECONDS)
    monkeypatch.setattr(leader, "FOLLOWER_RETRY_SECONDS", 0.04)
    monkeypatch.setattr(config, "OIDC_ENABLED", False)
    _enable_every_singleton(monkeypatch)
    spies = _install_singleton_spies(monkeypatch, sweep_calls_through=True)
    expected_once = {name: spy for name, spy in spies.items() if name != "sweep_staging_dir"}

    held = leader.claim(lock)
    assert held is not None
    staging = asset_service.staging_dir()
    staging.mkdir(parents=True, exist_ok=True)
    canary = staging / "canary-upload"
    canary.write_bytes(b"live upload")
    try:
        marker = lock.with_name(leader.READY_FILENAME)
        marker.write_text(f"{lock.read_text().strip()}\n")
        with TestClient(main.app) as client:
            assert _wait_health(client, 200, 3.0) == 200, "the follower must serve while the leader holds the lock"
            held.release()
            _wait_for_counts(expected_once, 1, 10.0)
            for name, spy in expected_once.items():
                assert spy.call_count == 1, f"the takeover started {name} {spy.call_count} time(s)"
            assert spies["sweep_staging_dir"].call_count == 0, (
                "a takeover must not sweep the upload staging directory while siblings serve"
            )
            assert canary.exists(), "the takeover swept a live upload out of .incoming"
            assert client.get("/health").status_code == 200
            time.sleep(0.2)
            for name, spy in expected_once.items():
                assert spy.call_count == 1, f"the takeover started {name} {spy.call_count} time(s) after settling"
            assert spies["sweep_staging_dir"].call_count == 0, (
                "the takeover swept the upload staging directory after settling"
            )
    finally:
        held.release()
        canary.unlink(missing_ok=True)


# --- 7: the kernel releases the lock when the holder dies --------------------


def test_the_lock_is_released_when_the_holder_dies(tmp_path: Path) -> None:
    import leader

    lock = tmp_path / leader.LOCK_FILENAME
    child_output = tmp_path / "flock-child.out"
    script = (
        "import fcntl,os,sys,time;"
        "fd=os.open(sys.argv[1],os.O_CREAT|os.O_RDWR);"
        "fcntl.flock(fd,fcntl.LOCK_EX);"
        "print('ok',flush=True);"
        "time.sleep(60)"
    )
    with open(child_output, "wb") as out_file:
        proc = subprocess.Popen([sys.executable, "-c", script, str(lock)], stdout=out_file, stderr=subprocess.STDOUT)
    try:
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            if "ok" in child_output.read_text(encoding="utf-8", errors="replace"):
                break
            if proc.poll() is not None:
                break
            time.sleep(POLL_SECONDS)
        else:
            raise AssertionError("the flock-holding child never printed 'ok' within 10 s")
        assert "ok" in child_output.read_text(encoding="utf-8", errors="replace"), (
            f"the flock-holding child exited {proc.poll()}: {child_output.read_text(errors='replace')}"
        )
        assert leader.claim(lock) is None, "the lock must be refused while the child holds it"
    finally:
        proc.kill()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)

    deadline = time.monotonic() + 5.0
    acquired = None
    while time.monotonic() < deadline:
        acquired = leader.claim(lock)
        if acquired is not None:
            break
        time.sleep(POLL_SECONDS)
    assert acquired is not None, "the flock was not released when the holder died"
    acquired.release()


# --- 8: serve.py is the one place API_WORKERS becomes --workers --------------


def test_serve_reads_and_validates_api_workers(monkeypatch: pytest.MonkeyPatch) -> None:
    import serve

    assert serve.DEFAULT_PORT == 8000
    monkeypatch.delenv("API_WORKERS", raising=False)
    monkeypatch.setattr(config, "API_WORKERS", 1)
    assert serve.workers() == 1

    monkeypatch.setattr(config, "API_WORKERS", 3)
    assert serve.workers() == 3, "an unset raw env must fall back to config.API_WORKERS"

    monkeypatch.setenv("API_WORKERS", "2")
    assert serve.workers() == 2, "the raw env must win over the imported config value"

    monkeypatch.setenv("API_WORKERS", "3")
    assert serve.workers() == 3

    for bad in ("0", "-1", "four"):
        monkeypatch.setenv("API_WORKERS", bad)
        with pytest.raises(SystemExit):
            serve.workers()


# --- 9: OIDC refuses more than one worker -----------------------------------


def test_oidc_refuses_more_than_one_worker(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    import leader
    import serve

    monkeypatch.setattr(config, "OIDC_ENABLED", True)
    monkeypatch.setattr(config, "API_WORKERS", 2)

    # (a) the lifespan arm
    with pytest.raises(RuntimeError) as excinfo:
        leader.check_worker_compatibility()
    message = str(excinfo.value)
    assert "ADR 0006" in message
    assert "CONFIGURATION.md" in message

    monkeypatch.setattr(config, "API_WORKERS", 1)
    leader.check_worker_compatibility()  # one worker with OIDC stays legal
    monkeypatch.setattr(config, "API_WORKERS", 2)

    # (b) serve.run() refuses BEFORE uvicorn.run, so it never spawns a worker
    monkeypatch.delenv("API_WORKERS", raising=False)
    calls: list = []

    def exploding_run(*args, **kwargs):
        calls.append((args, kwargs))
        raise AssertionError("uvicorn.run must not be reached when API_WORKERS>1 and OIDC_ENABLED")

    monkeypatch.setattr(serve.uvicorn, "run", exploding_run)
    with pytest.raises(SystemExit) as excinfo:
        serve.run(12345)
    assert calls == [], "serve.run spawned uvicorn before refusing the OIDC combination"
    assert "CONFIGURATION.md" in str(excinfo.value)

    # (c) a direct-uvicorn lifespan boot refuses out of main.lifespan before the yield
    monkeypatch.setattr(oidc, "validate_oidc_configuration", lambda: None)
    monkeypatch.setattr(leader, "lock_path", lambda: tmp_path / leader.LOCK_FILENAME)

    async def drive_lifespan() -> None:
        async with main.lifespan(main.app):
            raise AssertionError("the lifespan must refuse before the yield")

    try:
        with pytest.raises(RuntimeError) as excinfo:
            asyncio.run(drive_lifespan())
    finally:
        # The refusal lands before claim(); release anyway so a regression cannot leak.
        leader.release_held()
    message = str(excinfo.value)
    assert "ADR 0006" in message
    assert "CONFIGURATION.md" in message
