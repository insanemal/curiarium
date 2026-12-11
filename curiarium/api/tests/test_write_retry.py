"""The write-retry contract: re-run the unit of work, answer 503 when it cannot land."""

import json
import sqlite3

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlmodel import Session

import db_retry
import main


class ProbeBase(DeclarativeBase):
    """A metadata of its own, so the probe table never joins the app's models."""


class ProbeRow(ProbeBase):
    __tablename__ = "probe_row"
    id: Mapped[str] = mapped_column(primary_key=True)
    v: Mapped[str]


def locked_error() -> OperationalError:
    """What SQLite hands SQLAlchemy when another connection holds the write lock."""
    return OperationalError("COMMIT", {}, sqlite3.OperationalError("database is locked"))


def not_a_lock_error() -> OperationalError:
    """A genuine SQL error of the same class: broken query, not contention."""
    return OperationalError("SELECT 1", {}, sqlite3.OperationalError("no such table: nope"))


def record_sleeps(monkeypatch) -> list[float]:
    """Replace the module's sleep so the suite never waits, and keep the ladder."""
    sleeps: list[float] = []
    monkeypatch.setattr(db_retry, "sleep", sleeps.append)
    return sleeps


class FakeSession:
    """A session whose commit collides with a lock `failures` times, then succeeds."""

    def __init__(self, failures: int) -> None:
        self.failures = failures
        self.commits = 0
        self.rollbacks = 0

    def commit(self) -> None:
        self.commits += 1
        if self.commits <= self.failures:
            raise locked_error()

    def rollback(self) -> None:
        self.rollbacks += 1


def test_a_locked_commit_is_retried_to_success(monkeypatch):
    sleeps = record_sleeps(monkeypatch)
    fake = FakeSession(failures=2)

    assert db_retry.commit(fake, db_retry.BACKGROUND) is True
    assert fake.commits == 3
    assert fake.rollbacks == 2
    assert sleeps == [0.05, 0.1]


def test_a_retried_unit_actually_lands_its_row(tmp_path, monkeypatch):
    """The non-vacuous companion: a retry must WRITE something, not just stop raising."""
    db_file = tmp_path / "probe.db"
    holder = sqlite3.connect(db_file, isolation_level=None)
    holder.execute("PRAGMA journal_mode=WAL")
    holder.execute("CREATE TABLE probe_row (id TEXT PRIMARY KEY, v TEXT)")
    holder.execute("BEGIN IMMEDIATE")
    holder.execute("INSERT INTO probe_row (id, v) VALUES ('held', 'by the other writer')")

    engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def _fail_at_once(dbapi_connection, _record):
        # db.py's busy_timeout=10000 is the production first defence; here the
        # collision must surface as "locked" at once instead of waiting 10 s.
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA busy_timeout=0")
        finally:
            cursor.close()

    pending_after_the_lock: list[tuple[int, int]] = []

    def unit() -> None:
        # The INSERT is flushed BY the commit, which is the path that matters: it is
        # the one where SQLAlchemy discards the pending row and a bare-commit retry
        # therefore saves nothing.
        with Session(engine) as session:
            session.add(ProbeRow(id="probe", v="landed"))
            try:
                session.commit()
            except OperationalError:
                pending_after_the_lock.append((len(session.new), len(session.dirty)))
                raise

    sleeps: list[float] = []

    def releasing_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        # The other writer finishes while this one waits, exactly like the holder
        # of the lock releasing it: this is the moment the retry can land.
        holder.execute("COMMIT")

    monkeypatch.setattr(db_retry, "sleep", releasing_sleep)

    try:
        db_retry.retry(db_retry.BACKGROUND, unit)
    finally:
        holder.close()

    # Exactly one retry, so attempt 1 really did hit the lock, and the measured
    # fact held: the failed flush had already emptied the pending rows.
    assert sleeps == [0.05]
    assert pending_after_the_lock == [(0, 0)]
    with Session(engine) as session:
        ids = [row[0] for row in session.execute(text("SELECT id FROM probe_row"))]
    # THIS is the assertion a commit-only retry fails: it would return without
    # raising and leave the table holding only the other writer's row, because the
    # failed flush had already discarded the pending INSERT.
    assert sorted(ids) == ["held", "probe"]


@pytest.mark.parametrize(
    ("profile", "expected_attempts", "expected_sleep"),
    [(db_retry.REQUEST, 2, 0.25), (db_retry.BACKGROUND, 7, 3.15)],
    ids=["request", "background"],
)
def test_the_budget_attempts_and_sleeps_are_exactly_the_ladder(profile, expected_attempts, expected_sleep, monkeypatch):
    sleeps = record_sleeps(monkeypatch)
    calls = []

    def unit() -> None:
        calls.append(1)
        raise locked_error()

    with pytest.raises(db_retry.DatabaseBusy):
        db_retry.retry(profile, unit)

    assert profile.attempts == expected_attempts
    assert len(profile.delays) == profile.attempts - 1
    assert len(calls) == expected_attempts
    assert sleeps == list(profile.delays)
    assert sum(sleeps) == pytest.approx(expected_sleep)


def test_exhaustion_raises_database_busy(monkeypatch):
    record_sleeps(monkeypatch)

    def unit() -> None:
        raise locked_error()

    with pytest.raises(db_retry.DatabaseBusy) as excinfo:
        db_retry.retry(db_retry.REQUEST, unit)

    assert db_retry.BUSY_SENTENCE in str(excinfo.value)
    assert isinstance(excinfo.value.__cause__, OperationalError)


@pytest.mark.parametrize(
    "error",
    [not_a_lock_error(), RuntimeError("database is locked")],
    ids=["operational-error-no-such-table", "runtime-error-saying-locked"],
)
def test_a_non_lock_error_is_not_retried(error, monkeypatch):
    # The type half of `is_locked` is what keeps the tests that inject a plain
    # RuntimeError - test_audit_log's 500s, test_library_scan's pinned counts -
    # out of the retry path.
    assert db_retry.is_locked(error) is False
    sleeps = record_sleeps(monkeypatch)
    calls = []

    def unit() -> None:
        calls.append(1)
        raise error

    with pytest.raises(type(error)) as excinfo:
        db_retry.retry(db_retry.BACKGROUND, unit)

    assert excinfo.value is error
    assert len(calls) == 1
    assert sleeps == []


def test_a_busy_database_is_a_503_with_retry_after():
    # The full HTTP round trip (CORS headers included) is covered in
    # test_auth_users / test_operations; here the registered handlers are what is
    # pinned, and they ignore their request argument, so None is enough.
    handler = main.app.exception_handlers[db_retry.DatabaseBusy]
    response = handler(None, db_retry.DatabaseBusy())
    assert response.status_code == 503
    assert response.headers["Retry-After"] == "2"
    assert json.loads(response.body)["detail"] == db_retry.BUSY_SENTENCE

    backstop = main.app.exception_handlers[OperationalError]
    response = backstop(None, locked_error())
    assert response.status_code == 503
    assert response.headers["Retry-After"] == "2"
    assert json.loads(response.body)["detail"] == db_retry.BUSY_SENTENCE

    with pytest.raises(OperationalError):
        backstop(None, not_a_lock_error())
