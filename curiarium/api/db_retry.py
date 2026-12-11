"""Second-line defence against SQLite write-lock contention: re-run the unit of work.

`db.py` sets `journal_mode=WAL` and `busy_timeout=10000` on every connection, and
that is the first and by far the cheapest defence: a writer that collides with
another one waits inside SQLite instead of failing. It is not a guarantee. While a
long writer commits (a Curator pass, a library scan, a snapshot) the timeout can be
spent in full, and the next `commit()` raises `OperationalError: database is
locked`. This module is what a writer does then.

Its one rule is that the thing retried is the UNIT OF WORK, never the bare
`commit()` call:

    MEASURED FACT: after a failed `Session.commit()` - the lock is raised by the
    flush/INSERT - SQLAlchemy has already reverted that flush. `session.new` and
    `session.dirty` are EMPTY, so `session.rollback(); session.commit()` persists
    NOTHING and reports success, silently losing the writes. A "retry the commit"
    helper would fire blanks.

That is why the module has two functions rather than one: `retry()` takes a
callable that rebuilds its own writes and runs it again from scratch, and
`commit()`, which retries a bare commit and therefore cannot land anything, is
marked as the second-best path for callers whose lost batch is safe to lose.

When a profile's budget is spent the failure is loud and finite: `DatabaseBusy`
carries a sentence, and `main.py` answers it - and any lock that slips past a
retry site - with a 503 and a `Retry-After` header. Never a 500 with a traceback:
a busy database means "please retry", not "this request is broken".

Every sleep goes through the module attribute `sleep`, so no test ever waits.
"""

from __future__ import annotations

import sqlite3
import time
from dataclasses import dataclass
from typing import Callable, Optional, TypeVar

from sqlalchemy.exc import OperationalError
from sqlmodel import Session

T = TypeVar("T")

# The complete vocabulary SQLite uses for "another connection holds the write
# lock". Matched against the lowercased message, never against the exception type
# alone - see `is_locked`.
LOCKED_MARKERS = ("database is locked", "database table is locked")

BUSY_SENTENCE = "The server's database is busy; please retry in a moment."
RETRY_AFTER = "2"


@dataclass(frozen=True)
class Profile:
    """One retry budget: how many attempts, and the sleep before each retry."""

    name: str
    attempts: int
    delays: tuple[float, ...]  # len(delays) == attempts - 1: a sleep per retry, not per attempt

    def __post_init__(self) -> None:
        if len(self.delays) != self.attempts - 1:
            raise ValueError(
                f"profile {self.name!r} has {len(self.delays)} delays for {self.attempts} attempts; "
                "it needs one delay per retry"
            )


# A request already waited inside SQLite's busy_timeout: one short retry is all a
# browser will sit through, so the worst deliberate sleep here is 0.25 s.
REQUEST = Profile("request", 2, (0.25,))

# A background worker has no user waiting and can afford to outlast a long
# operation: seven attempts, 3.15 s of sleep in total, plus the busy_timeouts.
BACKGROUND = Profile("background", 7, (0.05, 0.1, 0.2, 0.4, 0.8, 1.6))

# A module ATTRIBUTE, not a direct `time.sleep` call at the call sites: tests
# replace it with a recorder so the suite never really sleeps.
sleep = time.sleep


class DatabaseBusy(RuntimeError):
    """The write lock stayed busy for the whole budget; the caller should retry later.

    `str()` always contains `BUSY_SENTENCE`, so a handler can put the message in a
    response body as-is. The profile name and attempt count follow it for the log.
    """

    def __init__(self, profile: Optional[Profile] = None) -> None:
        self.profile = profile
        if profile is None:
            super().__init__(BUSY_SENTENCE)
        else:
            super().__init__(f"{BUSY_SENTENCE} (gave up after {profile.attempts} attempts on the {profile.name!r} profile)")


def is_locked(exc: BaseException) -> bool:
    """True only for an SQLite write-lock error - narrow on purpose.

    Both halves are load-bearing. The type half keeps look-alike messages out: a
    plain `RuntimeError("database is locked")` is a bug or a test double, not a
    lock, and two suites pin that. `tests/test_audit_log.py` injects generic
    `RuntimeError`s at `audit._add` and asserts a fail-closed 500, and
    `tests/test_library_scan.py` raises `RuntimeError("database is locked")` from a
    monkeypatched `Session.commit` and pins the exact attempt counts. Neither may
    become retryable, so those errors must not be recognised here.

    The message half keeps real SQL errors out: `OperationalError("no such table")`
    is a broken query or an unmigrated database, and retrying it only delays the
    500 that names the cause.

    sqlite3 carries the text on `.orig`; SQLAlchemy's own `str()` repeats it, so
    matching on `orig or exc` covers both spellings.
    """
    if not isinstance(exc, (OperationalError, sqlite3.OperationalError)):
        return False
    message = str(getattr(exc, "orig", None) or exc).lower()
    return any(marker in message for marker in LOCKED_MARKERS)


def retry(profile: Profile, unit: Callable[[], T], *, session: Optional[Session] = None) -> T:
    """Run `unit` again from scratch while the database is locked; return its value.

    `unit` must be safe to run again from the beginning: it re-applies its own
    writes, or opens its own `Session`. Pass `session=` when the caller owns the
    session and needs it rolled back between attempts; pass nothing when `unit`
    manages its own.

    Re-running the unit is not a stylistic preference. After a failed `commit()`
    the pending rows are already gone from the session (see the module docstring),
    so only re-applying the writes can land them.

    Errors that are not a lock propagate unchanged and immediately. A spent budget
    raises `DatabaseBusy` chained from the last lock error; the session is rolled
    back before every RETRY, not before that raise - `commit()` below is the one
    caller that also rolls back on the way out.
    """
    attempt = 1
    while True:
        try:
            return unit()
        except Exception as exc:
            if not is_locked(exc):
                raise
            if attempt >= profile.attempts:
                raise DatabaseBusy(profile) from exc
            if session is not None:
                session.rollback()
            sleep(profile.delays[attempt - 1])
            attempt += 1


def commit(session: Session, profile: Profile = REQUEST) -> bool:
    """Retry a BARE `session.commit()`; return True if it rolled back and retried.

    Be clear about what this can and cannot do: a retried bare commit persists
    NOTHING. The failed commit already discarded the pending rows, so a True return
    means a later attempt succeeded with no writes to show for it - the same
    bullets-firing-blanks trap the module docstring describes. It exists only for
    callers whose lost batch is safe: the Curator pass, which rebuilds its in-memory
    mirrors from committed rows and re-measures on its next pass. Never use it on a
    request path where the write must land; use `retry()` with the unit of work
    instead.

    The session is rolled back before every retry and before `DatabaseBusy` is
    raised, so the caller gets a usable session either way.
    """
    rolled_back = False
    attempt = 1
    while True:
        try:
            session.commit()
            return rolled_back
        except Exception as exc:
            if not is_locked(exc):
                raise
            session.rollback()
            if attempt >= profile.attempts:
                raise DatabaseBusy(profile) from exc
            rolled_back = True
            sleep(profile.delays[attempt - 1])
            attempt += 1
