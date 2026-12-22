import atexit
import os
import re
import shutil
import tempfile
from pathlib import Path

import pytest

_SQLITE_PREFIX = "sqlite:///"


def _worktree_name() -> str:
    """Name of the worktree this checkout lives in.

    The API image flattens the layout (/app/tests), so there is no worktree to
    find there and the pid alone has to be enough - which it is, because each
    container has its own /tmp.
    """
    for parent in Path(__file__).resolve().parents:
        if (parent / ".git").exists():
            return parent.name
    return ""


def _run_id() -> str:
    """One id per verification run.

    MV_RUN_ID is exported by the Makefile for a whole run, so a lane's DB,
    storage, image tags and ports all share it. Without it the pid keeps
    concurrent runs apart, including two runs in the same worktree.
    """
    raw = os.environ.get("MV_RUN_ID") or f"{os.getpid()}-{_worktree_name()}"
    # pytest-xdist workers are separate processes that inherit one MV_RUN_ID, so
    # each adds its own id or they would share a database.
    worker = os.environ.get("PYTEST_XDIST_WORKER")
    if worker:
        raw = f"{raw}-{worker}"
    # One path component and nothing else: no separators, and no dot, so a
    # caller-supplied "." or ".." cannot climb out of the run root and reach
    # another run's tree.
    return re.sub(r"[^a-z0-9_-]", "-", raw.lower()) or str(os.getpid())


def _sqlite_file(db_url: str) -> Path | None:
    """The database file behind a sqlite URL, or None for anything else."""
    if not db_url.startswith(_SQLITE_PREFIX):
        return None
    path = Path(db_url[len(_SQLITE_PREFIX):])
    return path if path.is_absolute() else None


# Tests must not depend on the developer's environment, and they must run
# without a reverse proxy in front of them. Everything here is set before any
# test module imports the application.
#
# Paths are per run: the run root carries the run id, so a second pytest run
# can never delete the first one's database mid-flight (Mf-ly4o).
#
# Under pytest-xdist the controller imports this file first, and its workers inherit
# the paths it chose. They are dropped here so each worker makes its own; paths the
# caller supplied are not marked and are left alone.
if os.environ.get("PYTEST_XDIST_WORKER"):
    for name in os.environ.pop("MV_TEST_DEFAULTED", "").split():
        os.environ.pop(name, None)
os.environ["MV_TEST_DEFAULTED"] = " ".join(
    name for name in ("DB_URL", "FILE_STORAGE") if name not in os.environ
)
owns_database = "DB_URL" not in os.environ
run_root = Path(tempfile.gettempdir()) / "curiarium-tests" / _run_id()
run_root.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("DB_URL", f"{_SQLITE_PREFIX}{run_root / 'test.db'}")
os.environ.setdefault("FILE_STORAGE", str(run_root / "storage"))
os.environ.setdefault("IMPORT_MOUNT_ON_STARTUP", "false")
# The login paths under test are the legacy ones; a developer's AUTH_MODE must
# not change which suite behaviour is being asserted.
os.environ.setdefault("AUTH_MODE", "auto")
# The first-run setup window is opt-in and off by default (ADR 0009); a developer
# who exported it to try it must not flip the permission and audit sweeps' pins,
# which expect both routes to answer 404.
os.environ.setdefault("AUTH_FIRST_RUN_SETUP", "false")
# The scheduled-snapshot thread is opt-in in production and must never start
# inside the suite: a hard assignment, not setdefault, so an exported
# SNAPSHOT_SCHEDULE_ENABLED=true cannot make a test tick behind its back.
os.environ["SNAPSHOT_SCHEDULE_ENABLED"] = "false"

# The published sample credentials (admin / super-secret) are what the smoke
# test logs in with; opt out of the insecure-defaults startup guard for tests
# only. The guard itself is covered explicitly in test_hardening.py.
os.environ.setdefault("AUTH_ALLOW_INSECURE_DEFAULTS", "1")

# A stale database from a previous run would break "library starts empty"
# assertions, so start from a clean slate - but only delete a database this run
# created; an explicitly supplied DB_URL belongs to whoever supplied it.
database_file = _sqlite_file(os.environ["DB_URL"])
if owns_database and database_file is not None:
    for suffix in ("", "-wal", "-shm"):
        Path(f"{database_file}{suffix}").unlink(missing_ok=True)

# storage is owned by the test run: start from an empty tree so scans and
# uploads only ever see what the current test created
storage_root = Path(os.environ["FILE_STORAGE"])
if storage_root.exists():
    shutil.rmtree(storage_root)
storage_root.mkdir(parents=True, exist_ok=True)

# A run that created its own root owns it; do not leave it behind in /tmp.
if owns_database:
    atexit.register(shutil.rmtree, run_root, ignore_errors=True)

# The operations runner's dispatcher thread must never start inside the suite: a
# background pass would execute whatever an earlier test left queued, against the
# wrong storage root. A module constant, not an env var, so a developer's shell
# cannot flip it and no new operator-tunable config key appears (see
# tests/test_deploy_manifest_env.py). `dispatch_once()` stays callable so a test
# drives execution explicitly.
import operations_runner  # noqa: E402  (after the environment above)

operations_runner.BACKGROUND_ENABLED = False

# The ~377 `with TestClient(app)` sites assert today's inline boot byte-for-byte: a
# threaded boot would let the first request race `run_migrations`. Pin it as a
# module constant, not an env var, so a developer's shell cannot flip it and no new
# operator-tunable config key appears (see tests/test_deploy_manifest_env.py).
import readiness  # noqa: E402  (after the environment above)

readiness.BOOT_INLINE = True


import db  # noqa: E402  (after the environment above)
from migrations import run_migrations  # noqa: E402


@pytest.fixture(scope="module", autouse=True)
def _fresh_database_per_file():
    """Every test file starts with an empty, migrated database.

    Files share one database per worker and each cleans up only what it knows about, so
    a leftover queued operation or setting used to decide whether a LATER file passed,
    and which file is later depends on how the workers deal them out. A database the
    caller supplied is never deleted.
    """
    if owns_database and database_file is not None:
        operations_runner.wait_idle(timeout=15)
        db.engine.dispose()
        for suffix in ("", "-wal", "-shm"):
            Path(f"{database_file}{suffix}").unlink(missing_ok=True)
        run_migrations(db.engine)
    yield
