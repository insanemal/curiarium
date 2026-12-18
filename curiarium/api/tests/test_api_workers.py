"""Two real worker processes (Mf-88az): one leader boots, both serve.

`serve.py` starts uvicorn with `workers=2`; the workers elect one leader by an
flock beside the SQLite file, and only the leader runs the boot: migrations, the
mount import, the runners and the backfills. These tests drive the real
subprocess and read its log, its database and its storage; every wait is a
bounded deadline loop so a hung server fails loudly instead of hanging the suite.

Teardown kills the WHOLE process group (`start_new_session=True`): killing
`serve.py` alone would orphan uvicorn's spawned workers on the port, the flock
and the per-test database for the rest of the suite.
"""

import os
import signal
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Optional
from uuid import uuid4

import httpx
import pytest

from asset_service import STAGING_DIRNAME

API_ROOT = Path(__file__).resolve().parents[1]
READY_TIMEOUT_SECONDS = 60.0
LOAD_TARGET_SECONDS = 2.5
STL_BYTES = b"solid cube\nendsolid cube\n"
MAKER = "Grimhollow Forge"
BULK_MAKER = "Tidewater Works"
BULK_FOLDERS = 175

SEED_SCRIPT = '''\
"""Seed the server's library in its own process, against the server's env."""

import json
import os
import sys
from pathlib import Path
from uuid import uuid4

sys.path.insert(0, os.getcwd())

from sqlmodel import Session, select  # noqa: E402

import curator_cache  # noqa: E402
import library_scan  # noqa: E402
import proposal_engine  # noqa: E402
from db import engine  # noqa: E402
from models import Folder, VocabularyMaker  # noqa: E402

storage = Path(sys.argv[1])
maker = sys.argv[2]
relatives = sys.argv[3:]

state = library_scan.scan_storage_root()
assert state.failed == 0, state.errors
with Session(engine) as session:
    existing = {folder.storage_path or "" for folder in session.exec(select(Folder))}
    directories = sorted(
        (
            path.relative_to(storage).as_posix()
            for path in storage.rglob("*")
            if path.is_dir() and path.relative_to(storage).as_posix().split("/", 1)[0] != "thumbs"
        ),
        key=lambda relative: (relative.count("/"), relative),
    )
    for relative in directories:
        if relative in existing:
            continue
        parent_id = None
        if "/" in relative:
            parent = session.exec(
                select(Folder).where(Folder.storage_path == relative.rsplit("/", 1)[0])
            ).first()
            parent_id = parent.id if parent is not None else None
        session.add(
            Folder(
                id=str(uuid4()),
                name=relative.rsplit("/", 1)[-1],
                tags_json="[]",
                parent_id=parent_id,
                storage_path=relative,
            )
        )
        session.flush()
        existing.add(relative)
    session.add(
        VocabularyMaker(
            name=maker,
            canonical_name=maker,
            status="confirmed",
            evidence_json="[]",
        )
    )
    session.commit()

with Session(engine) as session:
    for relative in relatives:
        facts = proposal_engine.measure(str(storage / relative), relative)
        decision = {
            "kind": "facts",
            "reading": "bundle",
            "facts": curator_cache.facts_to_json(facts),
            "options": [],
        }
        curator_cache.upsert_measure(
            session,
            path=relative,
            decision_json=json.dumps(decision, sort_keys=True, separators=(",", ":")),
        )
    session.commit()
'''


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _wait_until(
    predicate: Callable[[], bool],
    timeout: float,
    message: str,
    interval: float = 0.05,
) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(interval)
    raise AssertionError(message)


def _rows(db_path: Path, sql: str, params: tuple = ()) -> list[dict]:
    connection = sqlite3.connect(str(db_path), timeout=10.0)
    connection.row_factory = sqlite3.Row
    try:
        return [dict(row) for row in connection.execute(sql, params).fetchall()]
    finally:
        connection.close()


def _write_bundle(storage: Path, relative: str, files: int = 1) -> Path:
    folder = storage / relative
    folder.mkdir(parents=True, exist_ok=True)
    for index in range(files):
        name = "model.stl" if index == 0 else f"part-{index}.stl"
        (folder / name).write_bytes(STL_BYTES)
    return folder


class ServerProcess:
    """One `serve.py` subprocess with API_WORKERS=2 and its own data/storage/mount."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.data_dir = root / "data"
        self.storage_dir = root / "storage"
        self.mount_dir = root / "mount"
        self.log_path = root / "server.log"
        self.db_path = self.data_dir / "test.db"
        self.lock_path = self.data_dir / "curiarium-leader.lock"
        self.marker_path = self.data_dir / "curiarium-leader.ready"
        self.port = _free_port()
        self.env = self._build_env()
        self.proc: Optional[subprocess.Popen] = None
        self.pgid: Optional[int] = None

    def _build_env(self) -> dict[str, str]:
        env = dict(os.environ)
        env.update({
            "API_WORKERS": "2",
            "PYTHONUNBUFFERED": "1",
            "DB_URL": f"sqlite:///{self.db_path}",
            "FILE_STORAGE": str(self.storage_dir),
            "AUTH_MODE": "off",
            "AUTH_ALLOW_INSECURE_DEFAULTS": "1",
            "AUTH_FIRST_RUN_SETUP": "0",
            # A developer's exported OIDC_ENABLED must not make serve.run() refuse
            # the two-worker boot this fixture depends on.
            "OIDC_ENABLED": "false",
            "SNAPSHOT_SCHEDULE_ENABLED": "false",
            "IMPORT_MOUNT_PATH": str(self.mount_dir),
            "IMPORT_MOUNT_ON_STARTUP": "true",
        })
        return env

    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def client(self, timeout: float = 5.0) -> httpx.Client:
        return httpx.Client(base_url=self.url(), timeout=timeout)

    def log_text(self) -> str:
        if not self.log_path.exists():
            return ""
        return self.log_path.read_text(encoding="utf-8", errors="replace")

    def start(self) -> None:
        for directory in (self.data_dir, self.storage_dir, self.mount_dir):
            directory.mkdir(parents=True, exist_ok=True)
        for name in ("first", "second"):
            folder = self.mount_dir / name
            folder.mkdir(parents=True, exist_ok=True)
            (folder / "model.stl").write_bytes(STL_BYTES)
        with open(self.log_path, "wb") as log_file:
            self.proc = subprocess.Popen(
                [sys.executable, "serve.py", str(self.port)],
                cwd=str(API_ROOT),
                env=self.env,
                stdout=log_file,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
        self.pgid = self.proc.pid
        self._wait_ready()

    def _wait_ready(self) -> None:
        with self.client() as client:
            def ready() -> bool:
                assert self.proc is not None
                if self.proc.poll() is not None:
                    raise AssertionError(
                        f"serve.py exited with {self.proc.returncode} before becoming ready:\n"
                        f"{self.log_text()[-3000:]}"
                    )
                try:
                    response = client.get("/health")
                except httpx.HTTPError:
                    return False
                if response.status_code != 200:
                    return False
                return response.json().get("state") == "ready"

            _wait_until(
                ready,
                READY_TIMEOUT_SECONDS,
                f"the API did not become ready within {READY_TIMEOUT_SECONDS} s:\n{self.log_text()[-3000:]}",
            )

    def stop(self) -> None:
        if self.proc is None:
            return
        proc = self.proc
        self.proc = None
        try:
            os.killpg(self.pgid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        try:
            os.killpg(self.pgid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass


@pytest.fixture(scope="module")
def shared_server(tmp_path_factory: pytest.TempPathFactory) -> Iterator[ServerProcess]:
    server = ServerProcess(tmp_path_factory.mktemp("api-workers-shared"))
    try:
        server.start()
        yield server
    finally:
        server.stop()


@pytest.fixture()
def kill_server(tmp_path: Path) -> Iterator[ServerProcess]:
    server = ServerProcess(tmp_path)
    try:
        server.start()
        yield server
    finally:
        server.stop()


def _seed_library(server: ServerProcess, maker: str, relatives: list[str]) -> None:
    """Run the seed recipe in a subprocess with the server's exact environment."""
    script_path = server.root / "seed_fixture.py"
    script_path.write_text(SEED_SCRIPT, encoding="utf-8")
    completed = subprocess.run(
        [sys.executable, str(script_path), str(server.storage_dir), maker, *relatives],
        env=server.env,
        cwd=str(API_ROOT),
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert completed.returncode == 0, (
        f"the seed subprocess failed with {completed.returncode}:\n"
        f"{completed.stdout[-2000:]}\n{completed.stderr[-2000:]}"
    )


def _plan_relocate(client: httpx.Client) -> dict:
    response = client.post("/operations/plan", json={"workflow": "relocate", "target": "", "params": {}})
    assert response.status_code == 200, response.text
    return response.json()


def _wait_operation(client: httpx.Client, operation_id: str, timeout: float) -> dict:
    deadline = time.monotonic() + timeout
    last: Optional[dict] = None
    while time.monotonic() < deadline:
        response = client.get(f"/operations/{operation_id}")
        if response.status_code == 200:
            last = response.json()
            if last["status"] in {"done", "failed", "cancelled"}:
                return last
        time.sleep(0.05)
    raise AssertionError(f"operation {operation_id} never reached a terminal status in {timeout} s; last={last}")


def _timed_get(base_url: str, path: str) -> tuple[int, float]:
    with httpx.Client(base_url=base_url, timeout=5.0) as client:
        started = time.perf_counter()
        response = client.get(path)
        return response.status_code, time.perf_counter() - started


def _probe(base_url: str, path: str) -> int:
    """One request on a FRESH connection (httpx client per call), status or 0 on error."""
    try:
        status, _ = _timed_get(base_url, path)
    except httpx.HTTPError:
        return 0
    return status


def _read_pid(path: Path) -> Optional[int]:
    try:
        return int(path.read_text().strip())
    except (OSError, ValueError):
        return None


# --- 1: one leader line, one mount import ------------------------------------


def test_one_leader_one_mount_import(shared_server: ServerProcess) -> None:
    server = shared_server

    def mount_import_finished() -> bool:
        rows = _rows(server.db_path, "SELECT id, status FROM operation WHERE workflow = 'mount-import'")
        return bool(rows) and all(row["status"] not in {"queued", "running", "cancelling"} for row in rows)

    _wait_until(mount_import_finished, timeout=30.0, message="the boot mount import never finished within 30 s")
    rows = _rows(server.db_path, "SELECT id, workflow, status, target FROM operation WHERE workflow = 'mount-import'")
    assert len(rows) == 1, f"expected exactly one mount-import operation, found {rows}"
    assert rows[0]["status"] == "done", rows[0]
    assert rows[0]["target"] == str(server.mount_dir)

    log_text = server.log_text()
    startup_lines = [line for line in log_text.splitlines() if "startup leader:" in line]
    assert len(startup_lines) == 1, f"expected exactly one 'startup leader:' line, found {startup_lines}"
    assert log_text.count("owns the startup lock") == 1, startup_lines
    assert log_text.count("took over the startup lock") == 0, startup_lines


# --- 2: an operation is claimed and executed once ----------------------------


def test_an_operation_is_claimed_and_executed_once(shared_server: ServerProcess) -> None:
    server = shared_server
    relative = f"import/{MAKER}/Lamp"
    _write_bundle(server.storage_dir, relative)
    _seed_library(server, MAKER, [relative])

    with server.client() as client:
        plan = _plan_relocate(client)
        submit = client.post("/operations", json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex})
        assert submit.status_code == 202, submit.text
        operation_id = submit.json()["id"]
        body = _wait_operation(client, operation_id, timeout=30.0)
        assert body["status"] == "done", body

    assert (server.storage_dir / MAKER / "Lamp" / "model.stl").is_file(), "the relocated files never landed"
    assert not (server.storage_dir / relative).exists(), "the source folder is still in the import area"

    operations = _rows(server.db_path, "SELECT id, status FROM operation WHERE id = ?", (operation_id,))
    assert len(operations) == 1, operations
    assert operations[0]["status"] == "done"
    ledger = _rows(
        server.db_path,
        "SELECT intent, applied, undone FROM move_ledger WHERE intent = ?",
        (f"operation:{operation_id}:move",),
    )
    assert len(ledger) == 1, ledger
    assert ledger[0]["applied"] == 1, ledger[0]
    assert ledger[0]["undone"] == 0, ledger[0]
    steps = _rows(server.db_path, "SELECT id, status FROM operation_step WHERE operation_id = ?", (operation_id,))
    assert len(steps) == 1, steps
    assert steps[0]["status"] == "done"


# --- 3: /health and /bundles/detect answer while the runner is busy ----------


def test_health_and_bundles_detect_answer_while_the_runners_run(shared_server: ServerProcess) -> None:
    server = shared_server
    relatives = [f"import/{BULK_MAKER}/drop-{index:03d}" for index in range(BULK_FOLDERS)]
    for relative in relatives:
        _write_bundle(server.storage_dir, relative, files=5)
    _seed_library(server, BULK_MAKER, relatives)

    stop = threading.Event()
    errors: list[str] = []
    progress = {"rounds": 0, "elapsed": 0.0}

    def loader() -> None:
        try:
            with server.client(timeout=60.0) as client:
                started = time.monotonic()
                rounds = 0
                while time.monotonic() - started < LOAD_TARGET_SECONDS:
                    plan = _plan_relocate(client)
                    submit = client.post(
                        "/operations",
                        json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex},
                    )
                    if submit.status_code != 202:
                        errors.append(f"submitting relocate answered {submit.status_code}: {submit.text[:400]}")
                        return
                    operation_id = submit.json()["id"]
                    body = _wait_operation(client, operation_id, timeout=60.0)
                    if body["status"] != "done":
                        errors.append(f"operation {operation_id} ended {body['status']}: {body.get('error')}")
                        return
                    undo = client.post(f"/operations/{operation_id}/undo")
                    if undo.status_code != 200 or not undo.json().get("undone"):
                        errors.append(f"undoing {operation_id} answered {undo.status_code}: {undo.text[:400]}")
                        return
                    rounds += 1
                progress["elapsed"] = time.monotonic() - started
                progress["rounds"] = rounds
        except Exception as exc:
            errors.append(f"the loader thread failed: {exc!r}")
        finally:
            stop.set()

    with server.client() as warmup:
        consecutive = 0
        deadline = time.monotonic() + 30.0
        while consecutive < 10 and time.monotonic() < deadline:
            try:
                if warmup.get("/health").status_code == 200:
                    consecutive += 1
                else:
                    consecutive = 0
            except httpx.HTTPError:
                consecutive = 0
            time.sleep(0.02)
        assert consecutive >= 10, "the server never answered 10 consecutive /health 200s"

    worker = threading.Thread(target=loader, name="api-workers-loader", daemon=True)
    worker.start()

    health_statuses: list[int] = []
    health_latencies: list[float] = []
    detect_statuses: list[int] = []
    iteration = 0
    loop_deadline = time.monotonic() + 60.0
    while time.monotonic() < loop_deadline:
        if stop.is_set() and not worker.is_alive():
            break
        try:
            status, latency = _timed_get(server.url(), "/health")
            health_statuses.append(status)
            health_latencies.append(latency)
            if iteration % 3 == 0:
                detect_status, _detect_latency = _timed_get(server.url(), "/bundles/detect")
                detect_statuses.append(detect_status)
        except httpx.HTTPError as exc:
            errors.append(f"a poll failed: {exc!r}")
            break
        iteration += 1
        time.sleep(0.02)

    worker.join(timeout=60)
    assert not worker.is_alive(), "the load thread did not finish within 60 s"
    assert not errors, errors
    assert progress["elapsed"] >= 2.0, (
        f"the load was too small to prove anything: {progress['rounds']} round(s) in "
        f"{progress['elapsed']:.3f} s (needs >= 2.0 s)"
    )
    assert health_latencies, "no /health sample was taken while the load ran"
    assert detect_statuses, "no /bundles/detect sample was taken while the load ran"
    assert all(status < 500 for status in health_statuses), f"5xx answers on /health: {health_statuses}"
    assert all(status < 500 for status in detect_statuses), f"5xx answers on /bundles/detect: {detect_statuses}"

    ordered = sorted(health_latencies)
    p95 = ordered[max(0, int(len(ordered) * 0.95) - 1)]
    worst = ordered[-1]
    print(
        f"/health n={len(ordered)} p95={p95:.4f}s max={worst:.4f}s; "
        f"/bundles/detect n={len(detect_statuses)}; rounds={progress['rounds']} "
        f"load={progress['elapsed']:.3f}s"
    )
    assert p95 < 0.5, f"/health p95 {p95:.4f} s is not under 0.5 s (max {worst:.4f} s)"


# --- 4: a killed leader is replaced and the workers keep serving -------------


def test_a_killed_leader_is_replaced_and_workers_keep_serving(kill_server: ServerProcess) -> None:
    """Both workers serve before the kill, re-election emits only 200/503, then recovery.

    Strong evidence that: the lock/marker pair names a leader; both workers answer ten
    consecutive /health 200s on fresh connections before the kill (fresh connections
    distribute across the workers - evidence, not a proof, that neither is still
    behind the readiness gate); after SIGKILL no /health probe returns anything but
    200 or 503 while the stack re-elects; a new leader publishes the lock+marker pair
    within 20 s; ten consecutive 200s return within 10 s; a route works; and the
    staging canary survives the replacement leader's boot.
    """
    server = kill_server
    staging = server.storage_dir / STAGING_DIRNAME
    staging.mkdir(parents=True, exist_ok=True)
    canary = staging / "canary-upload"
    canary.write_bytes(b"live upload")
    assert canary.exists()

    _wait_until(
        lambda: _read_pid(server.lock_path) is not None
        and _read_pid(server.marker_path) == _read_pid(server.lock_path),
        timeout=5.0,
        message="the leader never published a ready marker naming the lock's pid",
    )
    old_pid = _read_pid(server.lock_path)
    assert old_pid is not None, f"the lock file holds no pid: {server.log_text()[-2000:]}"

    # A follower opens its gate on its own 0.25 s tick after the leader publishes,
    # so the kill must not race that tick: wait a tick, then require ten consecutive
    # 200s on FRESH connections (which distribute across both workers).
    time.sleep(0.5)
    consecutive = 0
    deadline = time.monotonic() + 30.0
    while consecutive < 10 and time.monotonic() < deadline:
        consecutive = consecutive + 1 if _probe(server.url(), "/health") == 200 else 0
        time.sleep(0.05)
    assert consecutive >= 10, (
        "both workers must be serving /health before the leader is killed: "
        f"{server.log_text()[-2000:]}"
    )

    os.kill(old_pid, signal.SIGKILL)

    # Re-election: uvicorn respawns the killed worker (it claims the free flock), or a
    # follower's 5 s retry takes over. Until the new leader publishes, a request that
    # lands on a booting worker sees the readiness gate (503) - never a 500 and never a
    # refused connection.
    deadline = time.monotonic() + 20.0
    new_pid: Optional[int] = None
    observed: list[int] = []
    while time.monotonic() < deadline:
        status = _probe(server.url(), "/health")
        observed.append(status)
        if status == 200:
            lock_pid = _read_pid(server.lock_path)
            marker_pid = _read_pid(server.marker_path)
            if lock_pid is not None and lock_pid != old_pid and marker_pid == lock_pid:
                new_pid = lock_pid
                break
        time.sleep(0.1)

    assert new_pid is not None, (
        "no replacement leader published the lock pair within 20 s; "
        f"statuses={observed}\n{server.log_text()[-2000:]}"
    )
    assert new_pid != old_pid
    assert all(status in (200, 503) for status in observed), (
        f"/health answered something other than 200/503 while the stack re-elected: {observed}"
    )

    # Recovery without a human: ten consecutive 200s again.
    consecutive = 0
    deadline = time.monotonic() + 10.0
    while consecutive < 10 and time.monotonic() < deadline:
        consecutive = consecutive + 1 if _probe(server.url(), "/health") == 200 else 0
        time.sleep(0.02)
    assert consecutive >= 10, (
        "the API did not come back to ten consecutive /health 200s within 10 s of the replacement leader; "
        f"statuses={observed}\n{server.log_text()[-2000:]}"
    )

    assert _probe(server.url(), "/bundles/detect") == 200, "a route stopped working after the takeover"
    assert canary.exists(), "the replacing leader swept the live staging file while siblings serve"

