"""The proposals panel's numbers are the ROWS', and this file PROVES it.

Mf-hzk7 made the `vocabulary-impact` run measure every row's impact once and store it
on the row; Mf-gbur makes the proposals panel read those stored scalars back instead
of building a `prepare_impact` batch on the request thread (measured: 13.182 s for 2
pairs at live scale). The claim that the panel's number is the preview the route used
to compute is PROVED here, never argued: the writer is driven for real, and its stored
triple is compared item for item against `placement_service._impact_reference()` - the
same oracle `test_placement_vocabulary.py` holds the batch against.

Two halves can break, and a red says which one:

* the WRITER stored a different number than the per-name reference computes, caught by
  test (a) per row;
* the READER measured anything at all - or summed the wrong pair - caught by test (b)
  with every `placement_service.impact*` door armed to raise, and by test (c) pinning
  all four freshness eras of one pair through the ROUTE.

Every run is driven explicitly (`operations_runner.BACKGROUND_ENABLED` is False in
`tests/conftest.py`, and `run_operation` is the same call the pool makes), so a green
here means the ledger measured, not a background thread nobody watched.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import Session, select

import auth
import curator_cache
import db
import library_scan
import main
import models
import operations_runner
import operations_service
import placement_service
import proposal_engine
from db import engine
from migrations import run_migrations

STUDIO = "Moth Studio"
STUDIOS = "MOTH Studios"
SOLO = "Zephyrine Atelier"

# `Moth Studio` gets THREE drops and `MOTH Studios` FOUR, deliberately. A symmetric
# fixture stores the same number on both rows, so a reader that sums `left + right`
# and one that sums `2 x left` answer the same, and this file's whole job is that they
# do not. The pinned pair sum is 7/7 for exactly this reason. The smaller side cannot
# be 2: `proposal_engine.PLACEMENT_MIN_SIBLINGS` is 3, so a spelling witnessed by two
# drops at one position is not a maker container at all and its stored impact is 0/0 -
# an asymmetry of 3/2 would pin `3 + 0`, not `3 + 2`.
DROP_PRODUCTS = {
    STUDIO: ("Ruins", "Bridge", "Tower"),
    STUDIOS: ("Ruins", "Bridge", "Tower", "Warden"),
}
# The solo row's drops, likewise three: two would store 0/0 and a reader summing the
# pair plus this row would answer the pinned 7/7 instead of a detectable 10/10.
SOLO_PRODUCTS = ("Relic", "Sigil", "Crown")

# Children before parents: `system.maker_id` is a real foreign key, so truncating
# `maker` first fails the moment another module (or a sibling test) left a system row
# behind. The order is the truncation order.
_TABLES = ("operation_step", "operation_lock", "operation", "curator_measure", "system", "maker")


def _wipe() -> None:
    with Session(engine) as session:
        for table in _TABLES:
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()
    # The revisions and the facts fingerprint are memoised per process. A test that
    # seeds a vocabulary with SQL must forget what the previous test measured, or it
    # asserts against an era of its own invention.
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()


@pytest.fixture(autouse=True)
def isolated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    storage = tmp_path / "storage"
    storage.mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    run_migrations(engine)
    _wipe()
    yield storage
    _wipe()


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch):
    """The app with auth off, exactly as `test_vocabulary_routes` runs its door tests."""
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    with TestClient(main.app) as test_client:
        yield test_client


def _drop(root: Path, rel: str) -> None:
    folder = root / rel
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "model.stl").write_text("solid\n", encoding="utf-8")


def _cache(root: Path, rel: str) -> None:
    """One measured directory, written as the row a Curator pass leaves behind.

    The same seam the pass uses (`proposal_engine.measure` then
    `curator_cache.upsert_measure`), because the impact path is only allowed to read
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


def _seed_library(root: Path) -> None:
    """One name typed two ways with ASYMMETRIC drops, plus a solo row in no pair.

    `Moth Studio` stores 3 moves and `MOTH Studios` 4, so the pair is pinned at 7/7.
    The asymmetry is there to kill a mutant, not for variety: a symmetric fixture
    cannot tell `left + right` from `2 x left`, and this file's whole job is that it
    can - doubling either row answers 6/6 or 8/8 and goes red. Three drops at the
    least is also what gives a preview a NON-ZERO answer (`PLACEMENT_MIN_SIBLINGS`),
    so the stored numbers can be compared as the reference computes them rather than
    as zeroes that would look the same if nothing were written at all.

    `Zephyrine Atelier` is a fourth `suggested` row in NO pair, with its own three
    drops so its stored impact is a non-zero 3/3: a reader that summed "every
    suggested row of the kind" rather than the pair's two rows answers 10/10 instead
    of the pinned 7/7. It is far enough from both spellings that the pair walk still
    proposes exactly one pair.
    """
    for spelling, products in (*DROP_PRODUCTS.items(), (SOLO, SOLO_PRODUCTS)):
        for product in products:
            _drop(root, f"import/{spelling} - {product}")
            _cache(root, f"import/{spelling} - {product}")
    with Session(engine) as session:
        for name in (*DROP_PRODUCTS, SOLO):
            session.add(
                models.VocabularyMaker(
                    name=name, canonical_name=name, status="suggested", witness_rows=3,
                )
            )
        session.commit()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()


def _measure_everything() -> None:
    """Drive the REAL writer: the `vocabulary-impact` run that stores every row."""
    operation, created = operations_service.submit_vocabulary_impact("")
    assert created is True, "the first trigger of a fresh library always creates the run"
    operations_runner.run_operation(operation.id)
    with Session(engine) as session:
        finished = session.get(models.Operation, operation.id)
        assert finished is not None
        assert finished.status == operations_service.STATUS_DONE, finished.error


def _proposal_pair(client: TestClient) -> dict:
    response = client.get("/curator/vocabulary/proposals")
    assert response.status_code == 200, response.text
    pairs = response.json()["pairs"]
    assert len(pairs) == 1, "one pair, because the queue found one name typed two ways"
    return pairs[0]


def _stored_state() -> dict[str, dict]:
    """The two rows' stored numbers, dates and rule stamp, read inside a session."""
    with Session(engine) as session:
        return {
            row.canonical_name: {
                "impact_rows": int(row.impact_rows or 0),
                "impact_moves": int(row.impact_moves or 0),
                "impact_as_of": row.impact_as_of,
                "impact_rule_stamp": str(row.impact_rule_stamp or ""),
            }
            for row in session.exec(select(models.VocabularyMaker)).all()
        }


def _write_one(name: str, attribute: str, value) -> None:
    """A plain attribute write: exactly what a stamp move looks like from the reader's side."""
    with Session(engine) as session:
        row = session.exec(
            select(models.VocabularyMaker).where(
                models.VocabularyMaker.canonical_name == name
            )
        ).first()
        assert row is not None, name
        setattr(row, attribute, value)
        session.add(row)
        session.commit()


# --- (a) the writer's stored number IS the preview the route used to compute ---


def test_the_stored_row_numbers_are_the_preview_the_route_used_to_compute(
    isolated: Path,
) -> None:
    """Every row's stored triple equals the per-name reference, ITEM FOR ITEM.

    `_impact_reference()` is the route's old per-name compute, retained verbatim as the
    oracle. A red here names the WRITER half: the run stored a different number than a
    confirm of that name would produce, and the panel would quote it as fact.
    """
    _seed_library(isolated)
    _measure_everything()

    with Session(engine) as session:
        rows = list(
            session.exec(
                select(models.VocabularyMaker).order_by(models.VocabularyMaker.id)
            ).all()
        )
        assert [row.canonical_name for row in rows] == [STUDIO, STUDIOS, SOLO], (
            "every `suggested` row is in the run's work list, the solo one included"
        )
        for row in rows:
            reference = placement_service._impact_reference(
                session, kind="maker", names=[row.canonical_name]
            )[0]
            stored = (
                int(row.impact_rows or 0),
                int(row.impact_moves or 0),
                int(row.impact_bytes or 0),
            )
            assert stored == (reference["rows"], reference["moves"], reference["bytes"]), (
                f"the stored impact of {row.canonical_name!r} is not the reference preview"
            )


# --- (b) the panel computes NOTHING ------------------------------------------


def test_the_proposals_panel_computes_nothing(
    isolated: Path, monkeypatch: pytest.MonkeyPatch, client: TestClient
) -> None:
    """With every impact door armed to raise, the panel still answers the stored sum.

    The expected numbers are captured DISARMED, from the same per-name reference the
    writer was proved against, and then `impact`, `impact_map`, `prepare_impact` and
    `_impact_reference` are made to raise. A 200 with the right sum is the proof that
    the read path measures nothing: any call at all would be the `AssertionError` that
    names the door.
    """
    _seed_library(isolated)
    _measure_everything()

    expected: dict[str, tuple[int, int]] = {}
    with Session(engine) as session:
        for name in (STUDIO, STUDIOS):
            entry = placement_service._impact_reference(session, kind="maker", names=[name])[0]
            expected[name] = (int(entry["moves"]), int(entry["rows"]))

    def refuse(door: str):
        def armed(*_args, **_kwargs):
            raise AssertionError(f"the proposals read path called placement_service.{door}")

        return armed

    for door in ("impact", "impact_map", "prepare_impact", "_impact_reference"):
        monkeypatch.setattr(placement_service, door, refuse(door))

    pair = _proposal_pair(client)
    assert pair["would_move"] == sum(moves for moves, _rows in expected.values()), (
        "the sum of the two rows' stored moves, measured nowhere on this path"
    )
    assert pair["would_move_rows"] == sum(rows for _moves, rows in expected.values())
    assert pair["would_move_as_of"] is not None, "both rows were measured before the read"
    assert pair["would_move_stale"] is False


# --- (c) the pair's date is CONSERVATIVE across the four era states ----------


def test_a_pair_dates_itself_conservatively_across_the_four_era_states(
    isolated: Path, client: TestClient
) -> None:
    """All four eras, pinned through the ROUTE and reached by plain row writes.

    The order below is the ticket's list with the never-measured pair last, because
    that is the one era a plain write cannot put back: the date it clears is the one
    only the writer can re-stamp.

    1. both never measured: `0`/`0`, `as_of` null, `stale` True - not a claim that a
       merge moves nothing;
    2. both current: the sum of the ASYMMETRIC rows, `7`/`7`, `as_of` the minimum of
       the two dates, `stale` False;
    2b. both current, but one row's date plain-written a DAY LATER than the other's:
       the pair is still dated by the EARLIER row, the one expected value `max`
       cannot produce;
    3. one stale: the date does NOT move and `stale` says so;
    4. one never measured: `as_of` null and `stale` True, while the integers stay the
       stored sum.

    Mutation: date the pair from the NEWEST row and era 2b moves its date to the
    bumped row; sum `2 x` the left row and era 2's pinned `7`/`7` becomes `6`/`6`,
    because the fixture stores 3 on one side and 4 on the other; sum every suggested
    row of the kind and the solo row's stored 3 pushes the same pin to `10`/`10`;
    sentinel the integers to zero (or null) when one row is unmeasured and era 4
    stops being the stored sum.
    """
    _seed_library(isolated)

    # 1. Both never measured. No operation has run, so nothing was ever stored.
    cold = _proposal_pair(client)
    assert cold["would_move"] == 0
    assert cold["would_move_rows"] == 0
    assert cold["would_move_as_of"] is None, "an unmeasured pair cannot be dated"
    assert cold["would_move_stale"] is True, "unmeasured is stale by definition"
    names = cold["names"]

    # The writer is the only thing that measures, and now the number is a FACT.
    _measure_everything()
    measured = _stored_state()
    earliest = min(measured[name]["impact_as_of"] for name in names)

    # 2. Both current: the dates agree with the rows, and the pair is dated.
    current = _proposal_pair(client)
    assert current["would_move"] == 7, "3 drops on one spelling, 4 on the other, one level each"
    assert current["would_move_rows"] == 7
    assert current["would_move_as_of"] == earliest, "the earliest moment the whole sum was true"
    assert current["would_move_stale"] is False

    # 2b. MIN, not MAX: one row's date is plain-written a day LATER than the other's,
    # so the two strategies disagree and only the conservative one answers the
    # untouched row's date. `max` would answer the bumped one.
    bumped = (
        datetime.fromisoformat(measured[names[1]]["impact_as_of"]) + timedelta(days=1)
    ).isoformat()
    _write_one(names[0], "impact_as_of", bumped)
    skewed = _proposal_pair(client)
    assert skewed["would_move_as_of"] == measured[names[1]]["impact_as_of"], (
        "a sum is only as current as its OLDEST half, so the later date must not win"
    )
    assert skewed["would_move_as_of"] != bumped
    assert (skewed["would_move"], skewed["would_move_rows"]) == (7, 7), (
        "dating a row anew does not change the stored sum"
    )
    # Put the real date back with the same kind of plain write, so era 3 starts from
    # the state the writer left.
    _write_one(names[0], "impact_as_of", measured[names[0]]["impact_as_of"])
    assert _proposal_pair(client)["would_move_as_of"] == earliest

    # 3. One stale: one row's rule stamp moved, so the pair is no longer current.
    _write_one(names[0], "impact_rule_stamp", "stale")
    stale = _proposal_pair(client)
    assert stale["would_move_as_of"] == earliest, "a moved stamp dates nothing anew"
    assert stale["would_move_stale"] is True
    assert stale["would_move"] == 7

    # Put the stamp back with the same kind of plain write, then drop ONE date.
    _write_one(names[0], "impact_rule_stamp", measured[names[0]]["impact_rule_stamp"])

    # 4. One never measured: a sum containing a placeholder zero cannot be dated.
    _write_one(names[1], "impact_as_of", None)
    half = _proposal_pair(client)
    assert half["would_move_as_of"] is None
    assert half["would_move_stale"] is True, "an unmeasured row is stale by definition"
    assert (half["would_move"], half["would_move_rows"]) == (7, 7), (
        "the integers stay the STORED sum; only the DATE is withheld"
    )
