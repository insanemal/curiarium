"""The STORED impact contract: what the writer writes, and what the read path does not.

`vocabulary_service.record_impact` is the only writer of the ten columns migration 23
adds, and `list_rows`/`row_out`/`row_staleness` are readers that COMPARE them and never
repair them. This file is the seam between the two: the number and the era on the row
are exactly what the run computed, a stamp move makes the row stale without touching a
single stored value, and the queue's envelope closes (`computed == total`, `as_of`
non-null) once every row has been measured.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlmodel import Session, select

import curator_cache
import db
import library_scan
import models
import operations_runner
import operations_service
import proposal_engine
import settings_service
import vocabulary_service
from db import engine
from migrations import run_migrations


def _wipe() -> None:
    with Session(engine) as session:
        for table in ("operation_step", "operation_lock", "operation", "curator_measure", "system", "maker"):
            session.execute(text(f"DELETE FROM {table}"))
        session.execute(
            text("DELETE FROM appconfig WHERE key = :key"),
            {"key": settings_service.CURATOR_IMPORT_AREA_KEY},
        )
        session.commit()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()
    vocabulary_service.invalidate_current()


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


def _seed_library(root: Path) -> None:
    """Three measured drops in the landing zone and four vocabulary rows."""
    for product in ("Ruins", "Bridge", "Tower"):
        folder = root / "import" / f"Print City - {product}"
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")
        rel = f"import/Print City - {product}"
        facts = proposal_engine.measure(str(folder), rel)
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
    with Session(engine) as session:
        session.add(
            models.VocabularyMaker(name="Print City", canonical_name="Print City", status="suggested", witness_rows=3)
        )
        session.add(
            models.VocabularyMaker(name="Kestrel Works", canonical_name="Kestrel Works", status="suggested", witness_rows=3)
        )
        session.add(
            models.VocabularyMaker(name="MOTH Studios", canonical_name="MOTH Studios", status="rejected")
        )
        session.add(
            models.VocabularySystem(name="Titan Forge", canonical_name="Titan Forge", status="suggested")
        )
        session.commit()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()


def _maker(name: str) -> dict:
    with Session(engine) as session:
        row = session.exec(select(models.VocabularyMaker)).all()
        found = next(each for each in row if each.canonical_name == name)
        return {
            "impact_rows": int(found.impact_rows or 0),
            "impact_moves": int(found.impact_moves or 0),
            "impact_bytes": int(found.impact_bytes or 0),
            "impact_as_of": found.impact_as_of,
            "impact_vocab_revision": int(found.impact_vocab_revision or 0),
            "impact_system_vocab_revision": int(found.impact_system_vocab_revision or 0),
            "impact_rule_stamp": str(found.impact_rule_stamp or ""),
            "impact_facts_fingerprint": str(found.impact_facts_fingerprint or ""),
            "rank_points": int(found.rank_points or 0),
            "rank_stamp": str(found.rank_stamp or ""),
        }


def test_record_impact_writes_the_computed_entry_and_the_captured_stamps(isolated: Path) -> None:
    """The row says what the batch said, under the era the run captured, and nothing else."""
    _seed_library(isolated)
    with Session(engine) as session:
        stamps = vocabulary_service.current_stamps(session)
        entry = {
            "kind": "maker",
            "name": "Print City",
            "rows": 7,
            "moves": 3,
            "bytes": 4096,
            "hypothetical": False,
        }
        assert vocabulary_service.record_impact(session, "maker", "Print City", entry, stamps) is True
        session.commit()

    row = _maker("Print City")
    assert (row["impact_rows"], row["impact_moves"], row["impact_bytes"]) == (7, 3, 4096)
    assert row["impact_as_of"], "a measured row carries the moment it was measured"
    for key in vocabulary_service.IMPACT_STAMP_KEYS:
        assert row[key] == stamps[key], key
    assert row["rank_stamp"] == vocabulary_service.signpost_stamp(vocabulary_service.effective_signposts())
    assert row["rank_points"] == vocabulary_service.rank_points_for("Print City")


def test_record_impact_declines_a_name_no_row_carries(isolated: Path) -> None:
    """Nothing is invented for a name that moved between the work list and the write."""
    _seed_library(isolated)
    with Session(engine) as session:
        stamps = vocabulary_service.current_stamps(session)
        assert (
            vocabulary_service.record_impact(
                session, "maker", "Nobody At All", {"rows": 1, "moves": 0, "bytes": 0}, stamps
            )
            is False
        )


def test_a_stamp_move_makes_the_row_stale_and_repairs_nothing(isolated: Path) -> None:
    """The read path compares and names the reason; it never recomputes or rewrites."""
    _seed_library(isolated)
    with Session(engine) as session:
        stamps = vocabulary_service.current_stamps(session)
        entry = {"kind": "maker", "name": "Print City", "rows": 3, "moves": 3, "bytes": 24}
        vocabulary_service.record_impact(session, "maker", "Print City", entry, stamps)
        session.commit()
    before = _maker("Print City")

    # A vocabulary edit: one more name exists, so every number measured before it is
    # stale. The revision cache is cleared exactly as the writer would clear it.
    with Session(engine) as session:
        session.add(
            models.VocabularyMaker(name="Late Arrival", canonical_name="Late Arrival", status="suggested")
        )
        session.commit()
    curator_cache.invalidate_vocab_revision()

    with Session(engine) as session:
        moved = vocabulary_service.current_stamps(session)
        row = session.exec(
            select(models.VocabularyMaker).where(models.VocabularyMaker.canonical_name == "Print City")
        ).one()
        stale, reasons = vocabulary_service.row_staleness(row, moved)
    assert stale is True
    assert reasons == ["vocabulary-changed"], "one reason, and the one that actually moved"

    with Session(engine) as session:
        page = vocabulary_service.list_rows(session, limit=100, offset=0)
    assert page["impact"]["stale"] is True
    assert page["impact"]["as_of"] is None, "a minimum over a mixture describes none of them"
    assert page["impact"]["computed"] == 0
    assert page["impact"]["total"] == 5
    assert page["impact"]["pending"] == 5
    assert set(page["impact"]["stale_reasons"]) == {"never-computed", "vocabulary-changed"}
    served = next(row for row in page["makers"] if row["canonical_name"] == "Print City")
    assert served["impact"]["stale"] is True
    assert served["impact"]["rows"] == 3, "the LAST measurement is still served"

    assert _maker("Print City") == before, "a read repairs nothing: every stored value is untouched"


# The era stamp a row measured by the PRE-FIX engine carries. `Mf-1ifv` moved
# `PLACEMENT_VERSION` 3 -> 4 and `CURATOR_VERSION` 5 -> 6, so `impact_rule_stamp`
# (`f"{CURATOR_VERSION}:{PLACEMENT_RULE_SET_STAMP}"`) was this string when those
# numbers were measured. It is spelled as a literal on purpose: it is a published
# era, like a surface pin, and it must not follow the engine arithmetically.
ERA_BEFORE_MF_1IFV = "5:cca1b9e8ce91ebf287be86ff29ef06012adc2591fb1fb1f4109cd62be6514af1"


def test_a_row_measured_before_the_placement_fix_reads_stale_at_read_time(
    isolated: Path,
) -> None:
    """`Mf-1ifv` changed a CODE path, so BOTH versions had to move to move the era.

    `impact_rule_stamp` is `f"{CURATOR_VERSION}:{PLACEMENT_RULE_SET_STAMP}"`, and
    `placement_rule_set_stamp()` hashes `placement_tables()` - constants. A fix inside
    `placement()` therefore moves no table and no stamp by itself, and a stored impact
    number measured under the old `ancestor-maker` branch would go on being served
    with `stale: false` while describing a decision the engine no longer makes. That
    is why `PLACEMENT_VERSION` and `CURATOR_VERSION` were bumped in the same commit:
    the pair is what makes a code-only rule change invalidate the stored numbers.

    No migration is involved - migration 23 already added the columns - and nothing is
    repaired here: the read path COMPARES, names `rules-changed`, and serves the last
    number it has.
    """
    _seed_library(isolated)
    with Session(engine) as session:
        stamps = vocabulary_service.current_stamps(session)
    assert stamps["impact_rule_stamp"] == (
        f"{proposal_engine.CURATOR_VERSION}:{proposal_engine.PLACEMENT_RULE_SET_STAMP}"
    )
    assert stamps["impact_rule_stamp"] != ERA_BEFORE_MF_1IFV, (
        "a code-only rule change has to move the era, or stored numbers never expire"
    )

    # The numbers the PRE-FIX engine measured, stamped with the era it measured under.
    with Session(engine) as session:
        vocabulary_service.record_impact(
            session,
            "maker",
            "Print City",
            {"kind": "maker", "name": "Print City", "rows": 3, "moves": 1, "bytes": 24},
            {**stamps, "impact_rule_stamp": ERA_BEFORE_MF_1IFV},
        )
        session.commit()
    before = _maker("Print City")

    with Session(engine) as session:
        current = vocabulary_service.current_stamps(session)
        row = session.exec(
            select(models.VocabularyMaker).where(
                models.VocabularyMaker.canonical_name == "Print City"
            )
        ).one()
        stale, reasons = vocabulary_service.row_staleness(row, current)
        page = vocabulary_service.list_rows(session, limit=100, offset=0)

    assert stale is True
    assert reasons == ["rules-changed"], "the rule era moved, and nothing else did"
    served = next(entry for entry in page["makers"] if entry["canonical_name"] == "Print City")
    assert served["impact"]["stale"] is True
    assert served["impact"]["rows"] == 3, "the LAST measurement is still served, dated"
    assert served["impact"]["moves"] == 1
    assert "rules-changed" in page["impact"]["stale_reasons"]
    assert _maker("Print City") == before, "a read repairs nothing"


def test_the_queue_serves_the_stored_numbers_and_closes_its_envelope(isolated: Path) -> None:
    """After a finished refresh the page is the stored answer, and the envelope says so."""
    _seed_library(isolated)
    operation, created = operations_service.submit_vocabulary_impact("")
    assert created is True
    operations_runner.run_operation(operation.id)

    with Session(engine) as session:
        page = vocabulary_service.list_rows(session, limit=100, offset=0)
    assert page["impact"]["computed"] == page["impact"]["total"] == 4
    assert page["impact"]["pending"] == 0
    assert page["impact"]["as_of"], "every row is measured, so the minimum is a real moment"
    assert page["impact"]["stale"] is False
    assert page["impact"]["stale_reasons"] == []

    for served in page["makers"] + page["systems"]:
        stored_row = _maker(served["canonical_name"]) if served["kind"] == "maker" else _system(
            served["canonical_name"]
        )
        assert served["impact"]["computed_at"] == stored_row["impact_as_of"]
        assert served["impact"]["rows"] == stored_row["impact_rows"]
        assert served["impact"]["moves"] == stored_row["impact_moves"]
        assert served["impact"]["bytes"] == stored_row["impact_bytes"]
        assert served["impact"]["stale"] is False, "the row's own stamps match the current ones"

    print_city = next(row for row in page["makers"] if row["canonical_name"] == "Print City")
    assert print_city["impact"]["moves"] == 3
    assert print_city["rank_points"] == vocabulary_service.rank_points_for("Print City")
    assert print_city["rank_points"] == _maker("Print City")["rank_points"]


def _system(name: str) -> dict:
    with Session(engine) as session:
        row = session.exec(
            select(models.VocabularySystem).where(models.VocabularySystem.canonical_name == name)
        ).one()
        return {
            "impact_rows": int(row.impact_rows or 0),
            "impact_moves": int(row.impact_moves or 0),
            "impact_bytes": int(row.impact_bytes or 0),
            "impact_as_of": row.impact_as_of,
            "impact_vocab_revision": int(row.impact_vocab_revision or 0),
            "impact_system_vocab_revision": int(row.impact_system_vocab_revision or 0),
            "impact_rule_stamp": str(row.impact_rule_stamp or ""),
            "impact_facts_fingerprint": str(row.impact_facts_fingerprint or ""),
            "rank_points": int(row.rank_points or 0),
            "rank_stamp": str(row.rank_stamp or ""),
        }


def test_an_import_area_change_makes_stored_impact_stale_without_touching_numbers(
    isolated: Path,
) -> None:
    """The per-library import area is a DECISION input: both vocabulary axes move.

    `Mf-10ov` added `import_area` to `_revision_payload()`, so a setting change makes
    every stored impact answer stale with `vocabulary-changed` AND
    `system-vocabulary-changed`; a row whose era was also seeded from before the
    current rule stamp adds `rules-changed`. The read path COMPARES, names the
    reasons, and serves the last stored numbers unchanged - it repairs nothing.

    Mutation: leave `import_area` out of `_revision_payload()` and a library that
    renamed its drop zone keeps serving impact numbers computed for the old walk.
    """
    _seed_library(isolated)
    with Session(engine) as session:
        stamps = vocabulary_service.current_stamps(session)
        vocabulary_service.record_impact(
            session,
            "maker",
            "Print City",
            {"kind": "maker", "name": "Print City", "rows": 7, "moves": 3, "bytes": 4096},
            stamps,
        )
        vocabulary_service.record_impact(
            session,
            "system",
            "Titan Forge",
            {"kind": "system", "name": "Titan Forge", "rows": 4, "moves": 2, "bytes": 2048},
            stamps,
        )
        vocabulary_service.record_impact(
            session,
            "maker",
            "Kestrel Works",
            {"kind": "maker", "name": "Kestrel Works", "rows": 2, "moves": 0, "bytes": 24},
            {**stamps, "impact_rule_stamp": ERA_BEFORE_MF_1IFV},
        )
        session.commit()
    before_maker = _maker("Print City")
    before_system = _system("Titan Forge")
    before_kestrel = _maker("Kestrel Works")

    try:
        settings_service.set_import_area("inbox")
        curator_cache.invalidate_vocab_revision()
        vocabulary_service.invalidate_current()

        with Session(engine) as session:
            current = vocabulary_service.current_stamps(session)
            maker_row = session.exec(
                select(models.VocabularyMaker).where(
                    models.VocabularyMaker.canonical_name == "Print City"
                )
            ).one()
            system_row = session.exec(
                select(models.VocabularySystem).where(
                    models.VocabularySystem.canonical_name == "Titan Forge"
                )
            ).one()
            old_era_row = session.exec(
                select(models.VocabularyMaker).where(
                    models.VocabularyMaker.canonical_name == "Kestrel Works"
                )
            ).one()
            maker_stale, maker_reasons = vocabulary_service.row_staleness(maker_row, current)
            system_stale, system_reasons = vocabulary_service.row_staleness(system_row, current)
            era_stale, era_reasons = vocabulary_service.row_staleness(old_era_row, current)
            page = vocabulary_service.list_rows(session, limit=100, offset=0)

        assert current["impact_rule_stamp"] == (
            f"{proposal_engine.CURATOR_VERSION}:{proposal_engine.PLACEMENT_RULE_SET_STAMP}"
        )
        assert maker_stale is True
        assert maker_reasons == ["vocabulary-changed", "system-vocabulary-changed"]
        assert system_stale is True
        assert system_reasons == ["vocabulary-changed", "system-vocabulary-changed"]
        assert era_stale is True
        assert era_reasons == [
            "vocabulary-changed", "system-vocabulary-changed", "rules-changed",
        ]

        assert _maker("Print City") == before_maker, "a read repairs nothing"
        assert _system("Titan Forge") == before_system, "a read repairs nothing"
        assert _maker("Kestrel Works") == before_kestrel, "a read repairs nothing"
        served = next(
            entry for entry in page["makers"] if entry["canonical_name"] == "Print City"
        )
        assert served["impact"]["stale"] is True
        assert served["impact"]["rows"] == 7, "the last stored number is still served"
        assert served["impact"]["moves"] == 3
        assert served["impact"]["bytes"] == 4096
        assert page["impact"]["stale"] is True
        assert "vocabulary-changed" in page["impact"]["stale_reasons"]
        assert "system-vocabulary-changed" in page["impact"]["stale_reasons"]
        assert "rules-changed" in page["impact"]["stale_reasons"]
    finally:
        with Session(engine) as session:
            session.execute(
                text("DELETE FROM appconfig WHERE key = :key"),
                {"key": settings_service.CURATOR_IMPORT_AREA_KEY},
            )
            session.commit()
        curator_cache.invalidate_vocab_revision()
        curator_cache.invalidate_facts_fingerprint()
        vocabulary_service.invalidate_current()
