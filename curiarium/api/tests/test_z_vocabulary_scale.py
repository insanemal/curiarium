"""A 1,200-name vocabulary queue pages, sorts and refreshes without computing on read.

``CURIARIUM_VOCAB_SCALE`` sets how many maker rows the fixture seeds. The default
1,200 keeps the normal suite cheap; the ticket's acceptance run is

    CURIARIUM_QUEUE_ACCEPTANCE=1 python -m pytest tests/test_z_vocabulary_scale.py -q

which adds the two wall-clock sentences the ticket is judged on (a cold page under
30 s, a warm one under 1 s). Everything else runs either way, because it is a claim
about SHAPE and not about speed: the read path calls no `placement_service` door at
all, the pager's denominator is the unpaged count, the two stored orders come from
columns a run wrote, a moved stamp goes stale without computing anything, and
`/health` answers while the refresh is running.

The spy is the ticket's Oracle condition 6 made executable: `placement_service.impact`,
`impact_map`, `prepare_impact` and `_impact_reference` are replaced with functions that
RAISE, and every vocabulary read below is taken with that spy ARMED - so a single
preview reaching the request path is a red rather than "it looked fast on this
machine". The refresh in between is the one caller that may compute, which is the
whole point of the ticket, so the patched doors delegate to the originals while it runs.

The refresh is driven explicitly (`operations_runner.BACKGROUND_ENABLED` is False in
`tests/conftest.py`; `run_operation` is the same call the pool makes), one invocation
after another, which is also how the cursor and the chain are exercised. Everything
is written to a pytest temp root, so nothing here touches a real mount. The database
is shared for the whole session and this file is the suite's LAST `test_z_` module, so
`_cleanup` runs at the start as well as in ``finally``.
"""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Optional

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, text
from sqlmodel import Session, select

import curator_cache
import db
import library_scan
import main
import models
import operations_runner
import operations_service
import placement_service
import proposal_engine
import vocabulary_service
from db import engine
from migrations import run_migrations
from models import Operation, OperationLock, OperationStep

VOCAB_ROWS = int(os.getenv("CURIARIUM_VOCAB_SCALE", "1200"))
ACCEPTANCE = os.getenv("CURIARIUM_QUEUE_ACCEPTANCE") == "1"

# Every row this test seeds starts with this, so a residue is recognisable by name.
NAME_PREFIX = "Zzscale"
# The one name that has measured drops behind it, so its stored impact can be
# asserted as a NON-ZERO number: a page of zeroes would sort identically if the run
# wrote nothing at all.
WITNESS_NAME = f"{NAME_PREFIX} House"
DROP_PRODUCTS = ("Ruins", "Bridge", "Tower")
# The house words the signpost lexicon knows, so `rank_points` is a real order and
# not 1,200 zeroes in a row.
HOUSE_WORDS = ("Studios", "Forge", "Works", "Atelier")

PAGE_LIMIT = 100
MAX_PAGE = 500  # the route's `le=500`
IMPACT_WORKFLOW = "vocabulary-impact"
MAX_INVOCATIONS = 400  # the chain is chunked; a bound, not an expectation

# The three wall-clock sentences. The two that are the ticket's acceptance numbers are
# behind the knob; the /health one is NOT, because it is a shape claim ("one request
# must not starve the API") and 5 s is far above a stall of the length the incident
# measured.
COLD_DEADLINE_SECONDS = 30.0
WARM_DEADLINE_SECONDS = 1.0
HEALTH_DEADLINE_SECONDS = 5.0
HEALTH_POLL_SECONDS = 0.02


def _auth_header(client: TestClient) -> dict:
    health = client.get("/health").json()
    if not health.get("auth_required"):
        return {}
    token = client.post("/login", json={"username": "admin", "password": "super-secret"}).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def _drop(root: Path, rel: str) -> None:
    folder = root / rel
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "model.stl").write_text("solid\n", encoding="utf-8")


def _cache(root: Path, rel: str) -> None:
    """One measured directory, written as the row a Curator pass leaves behind.

    The same seam the pass uses (`proposal_engine.measure` then
    `curator_cache.upsert_measure`), because the impact run is only allowed to read
    rows a pass actually wrote; a parallel shape here would test a cache the app never
    produces.
    """
    facts = proposal_engine.measure(str(root / rel), rel)
    decision = {
        "kind": "facts",
        "reading": "bundle",
        "facts": curator_cache.facts_to_json(facts),
        "options": [],
    }
    with Session(engine) as session:
        curator_cache.upsert_measure(
            session,
            path=rel,
            decision_json=json.dumps(decision, sort_keys=True, separators=(",", ":")),
        )
        session.commit()


def _name(index: int) -> str:
    """One filler maker name: unique, ASCII, and one in four carries a house word."""
    return f"{NAME_PREFIX} Maker {index:04d} {HOUSE_WORDS[index % len(HOUSE_WORDS)]}"


def _seed(root: Path, rows: int) -> None:
    """`rows` maker rows (plus one witness name with drops) and one system row.

    `witness_rows` ascends with the index so the rank order's witness tie-break is a
    real order too, and statuses are split between `suggested` and `confirmed` so the
    page's leading `status` term is exercised rather than constant.
    """
    for product in DROP_PRODUCTS:
        _drop(root, f"import/{WITNESS_NAME} - {product}")
        _cache(root, f"import/{WITNESS_NAME} - {product}")
    with Session(engine) as session:
        session.add(
            models.VocabularyMaker(
                name=WITNESS_NAME,
                canonical_name=WITNESS_NAME,
                status="suggested",
                witness_rows=len(DROP_PRODUCTS),
            )
        )
        session.add(
            models.VocabularySystem(
                name=f"{NAME_PREFIX} System", canonical_name=f"{NAME_PREFIX} System",
                status="suggested",
            )
        )
        for index in range(1, rows + 1):
            name = _name(index)
            session.add(
                models.VocabularyMaker(
                    name=name,
                    canonical_name=name,
                    status="suggested" if index % 3 else "confirmed",
                    witness_rows=index % 7,
                )
            )
        session.commit()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()


def _clear_the_vocabulary() -> None:
    """Start from an empty vocabulary, whatever another module left behind.

    Run at the START only. The database is shared for the whole session, so a leftover
    `maker` or `system` row would make the pager's denominator a number this test never
    seeded - and the assertion here is `totals.makers == the rows this test wrote`, the
    UNPAGED count. A leftover `vocabulary-impact` operation is worse than noise:
    `submit_vocabulary_impact` ADOPTS an in-flight run planned under the same stamps,
    so a residue would hand this test a finished operation and measure nothing.
    """
    with Session(engine) as session:
        stale = session.exec(select(Operation.id).where(Operation.workflow == IMPACT_WORKFLOW)).all()
        if stale:
            session.execute(delete(OperationStep).where(OperationStep.operation_id.in_(stale)))
            session.execute(delete(OperationLock).where(OperationLock.operation_id.in_(stale)))
            session.execute(delete(Operation).where(Operation.id.in_(stale)))
        # Children before parents: `system.maker_id` points at `maker.id`.
        session.execute(delete(models.VocabularySystem))
        session.execute(delete(models.VocabularyMaker))
        # A cached `curator_measure` row is a FACT the next impact answer is decided
        # from, so one left behind is a drop this test never seeded.
        session.execute(text("DELETE FROM curator_measure"))
        session.commit()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()


def _delete_seeded_rows() -> None:
    """Delete what THIS test wrote, by name prefix, whatever state the run ended in.

    The prefix and not `DELETE FROM maker`: the database is shared for the whole
    session, so the cleanup deletes this file's rows and nobody else's. The cached
    `curator_measure` rows of the three drops go with them, and so does the
    `vocabulary-impact` ledger (see `_delete_operations`).
    """
    with Session(engine) as session:
        session.execute(
            delete(models.VocabularySystem).where(models.VocabularySystem.name.like(f"{NAME_PREFIX}%"))
        )
        session.execute(
            delete(models.VocabularyMaker).where(models.VocabularyMaker.name.like(f"{NAME_PREFIX}%"))
        )
        session.execute(
            text("DELETE FROM curator_measure WHERE path LIKE :prefix"),
            {"prefix": f"import/{NAME_PREFIX}%"},
        )
        session.commit()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()


def _delete_operations(operation_ids: list[str]) -> None:
    if not operation_ids:
        return
    with Session(engine) as session:
        session.execute(delete(OperationStep).where(OperationStep.operation_id.in_(operation_ids)))
        session.execute(delete(OperationLock).where(OperationLock.operation_id.in_(operation_ids)))
        session.execute(delete(Operation).where(Operation.id.in_(operation_ids)))
        session.commit()


class _ImpactSpy:
    """A tripwire over `placement_service`'s four impact doors.

    Oracle condition 6: no stored-impact read may call `placement_service.impact*`.

    ARMED ONLY WHILE A READ RUNS, because the refresh is the one caller that may and
    must compute - it is the thing this ticket moved off the request path. Each patched
    door raises while armed and delegates to the original while not, and every
    vocabulary read in this file goes through `_page`, which arms around the request
    and disarms in `finally`. So the spy covers the cold page, the warm page, both
    stored orders and the read after a stamp moved, and the run in between is the only
    code that ever computes.

    `prepare_impact` and `_impact_reference` are armed as well, because either one is a
    full batch build: the shape of the regression was a build PER REQUEST, not a
    particular function name.
    """

    DOORS = ("impact", "impact_map", "prepare_impact", "_impact_reference")

    def __init__(self) -> None:
        self.armed = False
        self.blocked = 0

    def install(self, monkeypatch: pytest.MonkeyPatch) -> "_ImpactSpy":
        for name in self.DOORS:
            monkeypatch.setattr(placement_service, name, self._door(name, getattr(placement_service, name)))
        return self

    def _door(self, name: str, original):
        def door(*args, **kwargs):
            if self.armed:
                self.blocked += 1
                raise AssertionError(f"the vocabulary READ PATH called placement_service.{name}")
            return original(*args, **kwargs)

        return door


def _queued_impact() -> Optional[str]:
    with Session(engine) as session:
        row = session.exec(
            select(Operation)
            .where(Operation.workflow == IMPACT_WORKFLOW, Operation.status == operations_service.STATUS_QUEUED)
            .order_by(Operation.created_at, Operation.id)
        ).first()
    return row.id if row is not None else None


def _run_chain(driven: list[str]) -> None:
    """Run every queued `vocabulary-impact` invocation, chain included, to its end."""
    for _ in range(MAX_INVOCATIONS):
        operation_id = _queued_impact()
        if operation_id is None:
            return
        operations_runner.run_operation(operation_id)
        driven.append(operation_id)
    raise AssertionError(f"the impact chain did not settle in {MAX_INVOCATIONS} invocations")


def _page(client: TestClient, headers: dict, spy: _ImpactSpy, **params) -> tuple[dict, float]:
    """One queue page, READ WITH THE IMPACT DOORS ARMED, and how long it took."""
    spy.armed = True
    try:
        started = time.monotonic()
        answer = client.get("/curator/vocabulary", params=params, headers=headers)
        elapsed = time.monotonic() - started
    finally:
        spy.armed = False
    assert answer.status_code == 200, answer.text
    return answer.json(), elapsed


def _all_names(client: TestClient, headers: dict, spy: _ImpactSpy, order: str) -> list[str]:
    """Every served name under one order, paged at the route's own maximum."""
    names: list[str] = []
    offset = 0
    while True:
        body, _elapsed = _page(
            client, headers, spy, kind="maker", order=order, limit=MAX_PAGE, offset=offset
        )
        assert len(body["makers"]) <= MAX_PAGE
        assert body["systems"] == [], "kind=maker must leave the systems array empty"
        names.extend(row["name"] for row in body["makers"])
        offset += MAX_PAGE
        if offset >= body["totals"]["makers"]:
            return names


def _stored_makers() -> list[dict]:
    """The maker rows as plain dicts, inside the session so nothing is detached."""
    with Session(engine) as session:
        return [
            {
                "id": int(row.id or 0),
                "name": row.name,
                "status": row.status,
                "witness_rows": int(row.witness_rows or 0),
                "impact_rows": int(row.impact_rows or 0),
                "impact_moves": int(row.impact_moves or 0),
                "impact_as_of": row.impact_as_of,
                "rank_points": int(row.rank_points or 0),
                "rank_stamp": str(row.rank_stamp or ""),
                "impact_vocab_revision": int(row.impact_vocab_revision or 0),
                "impact_system_vocab_revision": int(row.impact_system_vocab_revision or 0),
                "impact_rule_stamp": str(row.impact_rule_stamp or ""),
                "impact_facts_fingerprint": str(row.impact_facts_fingerprint or ""),
            }
            for row in session.exec(select(models.VocabularyMaker).order_by(models.VocabularyMaker.id)).all()
        ]


def _expected(stored: list[dict], order: str) -> list[str]:
    """The names the route must serve, in the order migration 23's indexes provide.

    One branch per `order`, mirroring `vocabulary_service._order_by` term for term: the
    leading `status`, then the stored column, then the witness fallback, then the
    NOCASE name tie-break that makes paging total.
    """
    if order == "impact":
        keyed = sorted(
            stored,
            key=lambda row: (
                row["status"],
                -row["impact_moves"],
                -row["impact_rows"],
                -row["witness_rows"],
                row["name"].casefold(),
            ),
        )
    else:
        keyed = sorted(
            stored,
            key=lambda row: (
                row["status"],
                -row["rank_points"],
                -row["witness_rows"],
                row["name"].casefold(),
            ),
        )
    return [row["name"] for row in keyed]


def test_a_1200_name_queue_pages_sorts_and_refreshes_without_computing_on_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    storage = tmp_path / "storage"
    storage.mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    run_migrations(engine)
    _clear_the_vocabulary()
    _seed(storage, VOCAB_ROWS)
    spy = _ImpactSpy().install(monkeypatch)

    driven: list[str] = []
    try:
        with TestClient(main.app) as client:
            headers = _auth_header(client)

            # --- 1. the COLD page: a plain read, with every impact door armed to raise.
            cold, cold_seconds = _page(client, headers, spy, kind="maker", limit=PAGE_LIMIT)
            assert len(cold["makers"]) == PAGE_LIMIT, "the page is exactly `limit` rows, not the library"
            assert len(cold["makers"]) <= PAGE_LIMIT
            assert cold["systems"] == []
            assert cold["limit"] == PAGE_LIMIT and cold["offset"] == 0
            assert cold["totals"]["makers"] == VOCAB_ROWS + 1, "the pager's own denominator"
            assert cold["totals"]["systems"] == 0
            assert cold["impact"]["computed"] == 0 and cold["impact"]["stale"] is True
            assert cold["impact"]["stale_reasons"] == ["never-computed"]
            for row in cold["makers"]:
                assert row["impact"]["computed_at"] is None, row["name"]
                assert row["impact"]["stale"] is True, row["name"]
            if ACCEPTANCE:
                assert cold_seconds < COLD_DEADLINE_SECONDS, f"cold page took {cold_seconds:.3f} s"
            print(f"\tcold page ({PAGE_LIMIT} of {cold['totals']['makers']}): {cold_seconds:.3f} s")

            # --- 2. the REFRESH runs as an operation while the main thread reads /health.
            submitted, created = operations_service.submit_vocabulary_impact("")
            assert created is True, "a fresh scope must plan a new run, never adopt one"
            started = time.monotonic()
            worker = threading.Thread(target=_run_chain, args=(driven,), daemon=True)
            worker.start()
            samples: list[float] = []
            while True:
                alive = worker.is_alive()
                probe = time.monotonic()
                health = client.get("/health")
                samples.append(time.monotonic() - probe)
                assert health.status_code == 200, health.text
                if not alive:
                    break
                time.sleep(HEALTH_POLL_SECONDS)
            worker.join(timeout=HEALTH_DEADLINE_SECONDS * 60)
            assert not worker.is_alive(), "the refresh did not finish"
            refresh_seconds = time.monotonic() - started
            assert max(samples) < HEALTH_DEADLINE_SECONDS, (
                f"/health took {max(samples):.3f} s while the refresh ran; that number being "
                "minutes is exactly the incident this ticket fixes"
            )
            print(
                f"\trefresh: {refresh_seconds:.3f} s in {len(driven)} invocation(s); "
                f"/health max {max(samples):.3f} s over {len(samples)} samples"
            )

            with Session(engine) as session:
                operation = session.get(Operation, submitted.id)
            assert operation.status == operations_service.STATUS_DONE, operation.status
            assert driven and driven[0] == submitted.id

            stored = _stored_makers()
            assert len(stored) == VOCAB_ROWS + 1
            assert all(row["impact_as_of"] for row in stored), "the run stamps every row"
            witness = next(row for row in stored if row["name"] == WITNESS_NAME)
            assert witness["impact_moves"] > 0, "the witness name's stored impact is a real number"
            assert max(row["impact_moves"] for row in stored) == witness["impact_moves"]
            assert any(row["rank_points"] for row in stored), "the rank order is a real order"

            with Session(engine) as session:
                stamps = vocabulary_service.current_stamps(session)
            for row in stored:
                for key in vocabulary_service.IMPACT_STAMP_KEYS:
                    assert row[key] == stamps[key], (row["name"], key)

            # --- 3. the WARM page: still no computation, and every row says so.
            warm, warm_seconds = _page(client, headers, spy, kind="maker", limit=PAGE_LIMIT)
            assert warm["impact"]["computed"] == warm["impact"]["total"] == VOCAB_ROWS + 1
            assert warm["impact"]["stale"] is False and warm["impact"]["pending"] == 0
            assert warm["impact"]["as_of"], "a fully current queue quotes the moment it was measured"
            for row in warm["makers"]:
                assert row["impact"]["stale"] is False, row["name"]
                assert row["impact"]["computed_at"], row["name"]
            if ACCEPTANCE:
                assert warm_seconds < WARM_DEADLINE_SECONDS, f"warm page took {warm_seconds:.3f} s"
            print(f"\twarm page ({PAGE_LIMIT} of {warm['totals']['makers']}): {warm_seconds:.3f} s")

            # --- 4. both stored orders, read in SQL, against the columns the run wrote.
            assert _all_names(client, headers, spy, "impact") == _expected(stored, "impact")
            rank_stamp = {row["rank_stamp"] for row in stored}
            assert len(rank_stamp) == 1 and "" not in rank_stamp
            assert _all_names(client, headers, spy, "rank") == _expected(stored, "rank")

            # --- 5. a moved stamp goes STALE without computing anything.
            moved = f"{NAME_PREFIX} Moved Maker"
            with Session(engine) as session:
                session.add(
                    models.VocabularyMaker(name=moved, canonical_name=moved, status="suggested", witness_rows=1)
                )
                session.commit()
            curator_cache.invalidate_vocab_revision()
            stale, _elapsed = _page(client, headers, spy, kind="maker", limit=PAGE_LIMIT)
            assert stale["impact"]["stale"] is True
            assert "vocabulary-changed" in stale["impact"]["stale_reasons"]
            assert stale["impact"]["as_of"] is None, "a mixed queue quotes no single moment"
            for row in stale["makers"]:
                assert row["impact"]["stale"] is True, row["name"]
                if row["name"] != moved:
                    assert row["impact"]["computed_at"], "the LAST number is still served, with its age"
            assert stale["totals"]["makers"] == VOCAB_ROWS + 2
    finally:
        try:
            _delete_operations(driven)
        finally:
            _delete_seeded_rows()
