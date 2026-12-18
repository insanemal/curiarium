"""The leader gate (Mf-88az): with more than one worker, exactly one process boots.

Above `API_WORKERS=1` uvicorn spawns N worker processes that all run the same
lifespan. Today N processes would race: N migration runs, N snapshot schedulers,
the mount import copied N times, duplicated backfills, the nightly Curator
due-check N times. This module makes one of them the leader: it boots (the
migrations and every per-process singleton), publishes a marker when its boot
finished, and the followers serve requests only, opening their readiness gate
when the leader's marker appears.

The election is an `flock` on a lock file beside the database file - the one
directory that is always mounted read-write - so the kernel releases the lock
the instant the holder dies. No heartbeat to tune, no table, no schema change.

The gate is engaged only when `leader_needed()` is true, so the default
single-worker path (`API_WORKERS=1`, not under uvicorn's `--workers`) takes no
lock, writes no marker and starts no extra thread: today's behaviour bit for
bit.

Every caller goes through the module attribute (`leader.claim`, not a
from-import) so a test can monkeypatch the public surface below.
"""

import fcntl
import hashlib
import logging
import multiprocessing
import os
import tempfile
from pathlib import Path
from typing import Optional

import config
import db
import readiness

log = logging.getLogger(__name__)

LOCK_FILENAME = "curiarium-leader.lock"  # content: the leader's pid
READY_FILENAME = "curiarium-leader.ready"  # content: the pid whose boot finished
FOLLOWER_TICK_SECONDS = 0.25  # readiness poll
FOLLOWER_RETRY_SECONDS = 5.0  # lock re-try (takeover)

# The claim this process holds, if any. A module global (not a per-call value)
# because the leader's claim is taken in the lifespan and released on shutdown,
# while a follower's takeover claim is taken on the follower thread.
_HELD: Optional["Claim"] = None


def leader_needed() -> bool:
    """True when this process must contend for the lock.

    `multiprocessing.parent_process()` is not None under uvicorn's `--workers`
    (it spawns children with the spawn context), so a hand-rolled
    `uvicorn main:app --workers 3` is gated too; a single-process uvicorn and
    pytest both have `parent_process() is None`.
    """
    return config.API_WORKERS > 1 or multiprocessing.parent_process() is not None


def check_worker_compatibility() -> None:
    """Refuse the one combination that cannot work across processes: SSO.

    The OIDC pending-state and handoff-code stores are in-process dicts, so two
    workers would split `/auth/oidc/start` and `/auth/oidc/callback` across
    processes that cannot see each other's state and the flow would fail at
    random. This is the lifespan arm; `serve.run()` refuses the same combination
    before it spawns any worker.
    """
    if config.API_WORKERS > 1 and config.OIDC_ENABLED:
        raise RuntimeError(
            "API_WORKERS>1 cannot be used with OIDC_ENABLED: the SSO pending-state and "
            "handoff stores are in-process, so two workers cannot share an in-flight "
            "login (see docs/architecture/CONFIGURATION.md, SSO, and ADR 0006). "
            "Set API_WORKERS=1 or OIDC_ENABLED=false."
        )


def lock_path() -> Path:
    """Beside the database file: the one directory that is always writable.

    A relative sqlite URL is resolved, not dropped to /tmp; a non-file URL
    (:memory:, a server) hashes the URL into a distinct temp name so two dev
    instances never share a lock.
    """
    url = db.DB_URL
    if url.startswith("sqlite:///"):
        file = Path(url[len("sqlite:///"):])
        if str(file) != ":memory:":
            return file.resolve().parent / LOCK_FILENAME
    digest = hashlib.sha1(url.encode()).hexdigest()[:12]
    return Path(tempfile.gettempdir()) / f"curiarium-leader-{digest}.lock"


class Claim:
    """One held flock: the open fd, the path it locks and whether it replaces a leader."""

    def __init__(self, fd: int, path: Path, replacing: bool = False) -> None:
        self.fd = fd
        self.path = path
        # True when a `.ready` marker already existed at claim time: this claim
        # is replacing a previous leader of this stack.
        self.replacing = replacing
        self._released = False

    def release(self) -> None:
        """Drop the flock and close the fd; a second call is a no-op."""
        if self._released:
            return
        self._released = True
        fcntl.flock(self.fd, fcntl.LOCK_UN)
        os.close(self.fd)


def _unlink_quietly(path: Path) -> None:
    try:
        path.unlink()
    except FileNotFoundError:
        pass


def _open_lock(path: Path) -> int:
    """Open the lock file, replacing one a previous PUID left behind (once)."""
    try:
        return os.open(path, os.O_CREAT | os.O_RDWR, 0o644)
    except PermissionError:
        # A lock file owned by a previous PUID: recreate it, and if that fails
        # the data directory is not writable, which must refuse the boot loudly.
        _unlink_quietly(path)
        return os.open(path, os.O_CREAT | os.O_RDWR, 0o644)


def claim(path: Optional[Path] = None) -> Optional["Claim"]:
    """Try to become the leader. None means somebody else already is."""
    p = path or lock_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    fd = _open_lock(p)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        return None
    # Nothing between the successful flock and these four statements: the old
    # pid and marker pair must stop matching as early as possible.
    marker = p.with_name(READY_FILENAME)
    replacing = marker.exists()
    _unlink_quietly(marker)
    os.ftruncate(fd, 0)
    os.write(fd, f"{os.getpid()}\n".encode())
    return Claim(fd, p, replacing)


def hold(claim: "Claim") -> None:
    """Keep this claim in the module global so shutdown can release it."""
    global _HELD
    _HELD = claim


def release_held() -> None:
    """Release this process's claim and its own ready marker, on graceful stop.

    A no-op when this process holds no claim, so a follower shutting down never
    deletes the leader's marker; and the marker is unlinked only when it names
    this pid.
    """
    global _HELD
    held = _HELD
    if held is None:
        return
    _HELD = None
    marker = held.path.with_name(READY_FILENAME)
    try:
        marker_owner = marker.read_text().strip()
    except OSError:
        marker_owner = ""
    if marker_owner == str(os.getpid()):
        _unlink_quietly(marker)
    held.release()


def publish_ready() -> None:
    """Write the marker naming this pid, at the end of `_boot_database`.

    A no-op unless this process holds the lock, so the single-worker path writes
    nothing. Written atomically (temp file + os.replace) so a follower never
    reads half a pid.
    """
    if _HELD is None:
        return
    target = _HELD.path.with_name(READY_FILENAME)
    temp = target.with_name(target.name + f".{os.getpid()}.tmp")
    temp.write_text(f"{os.getpid()}\n")
    os.replace(temp, target)


def boot_complete(path: Optional[Path] = None) -> bool:
    """True when the CURRENT lock holder has finished its boot.

    The pid match alone is not enough: a lock and ready pair left on the volume
    by a crash would let a follower open the gate before the new leader has even
    claimed. So the lock must be HELD right now: try LOCK_EX|LOCK_NB, and if we
    get it nobody holds it, so the pair is stale.
    """
    p = path or lock_path()
    # Probe the lock first, then read the pair: a claimer that takes the lock and
    # unlinks the marker between a read and the probe can then never be read as
    # "complete", and a lock file that vanishes before the open is a plain False.
    try:
        fd = os.open(p, os.O_RDWR)
    except OSError:
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        held = True  # somebody holds it: a live leader, checked below
    else:
        fcntl.flock(fd, fcntl.LOCK_UN)
        held = False  # unheld: any lock/ready pair is stale
    finally:
        os.close(fd)
    if not held:
        return False
    try:
        leader_pid = p.read_text().strip()
        ready_pid = p.with_name(READY_FILENAME).read_text().strip()
    except OSError:
        return False
    return bool(leader_pid) and ready_pid == leader_pid


def _retry_ticks() -> int:
    """How many follower ticks between takeover attempts, read off the module."""
    return max(1, round(FOLLOWER_RETRY_SECONDS / FOLLOWER_TICK_SECONDS))


def follow(stop, operations_stop, session_prune_stop) -> None:
    """The follower loop: gate on the leader's marker, then take over if it dies.

    One loop, so a leader that dies BEFORE the schema is ready is still
    replaced. The `announced` flag is a local, never `_HELD`: a claim held
    elsewhere in this process must not be mistaken for a marker we published.
    """
    from main import _boot_database_thread  # deferred: main imports this module

    retry_in = _retry_ticks()
    announced = False
    while not stop.wait(FOLLOWER_TICK_SECONDS):
        if not announced and boot_complete():
            readiness.mark_ready()
            announced = True
        if retry_in > 0:
            retry_in -= 1
            continue
        retry_in = _retry_ticks()
        # NOT `claim = claim()`: that binds `claim` local and raises
        # UnboundLocalError on the call.
        acquired = claim()
        if acquired is None:
            continue
        if stop.is_set():
            # A stop landing between the wait and the lock acquisition releases
            # the claim at once and never publishes a fresh marker.
            acquired.release()
            return
        hold(acquired)
        log.info("startup leader: this process took over the startup lock")
        _boot_database_thread(operations_stop, session_prune_stop, False)
        return
