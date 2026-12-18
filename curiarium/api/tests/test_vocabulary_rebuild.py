"""M0 for Mf-zlfy: the `vocabulary-rebuild` operation and the undo that reverses it.

The rebuild re-derives the WHOLE suggestion queue under the current rules (all the
admission rules, not only the name gates), clears every `suggested` row the rules no
longer propose, renames/absorbs/refreshes the ones they do, never touches confirmed or
rejected rows, and skips the two classes it cannot judge. `_plan_rebuild` is the ONE
source of the counts and the decisions: the pre-confirm sentence is computed from the
same simulation `rebuild()` executes, so preview equals actual.

The tests below are the durable measurement this ticket is accepted on:
* the synthetic 1,283-row queue: exact counts, the single audited journal event, the
  marker, the revision, and the byte-for-byte undo proof (`restored == clear + merge +
  updated + create`, `skipped == []`, literal full-column dump before == after undo);
* the three guards (decided rows never touched, `system.maker_id` targets skipped,
  uncoverable-evidence rows skipped) and `_place_coverable`'s one predicate;
* preview == actual on a mixed fixture, journal order, and both id orders of the
  protected-duplicate/absorption cases (the latent FK hole `suggest()` shared);
* honest cancel at both check points (rollback, no journal, no marker);
* the legacy-snapshot replay and the `_ascii_nocase` == SQLite COLLATE NOCASE guard;
* the operations layer: planner refusals, the batch gate on undo_state, the ops-undo
  leg, the double-door guards, the supersede pins;
* the `build_report_tree` case on the real topology + facts: `Arid Hills Gaming`
  created with document evidence, `Future Worlds` cleared, placement rows
  byte-identical before and after.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import Session, select

import audit
import auth
import curator_cache
import db
import library_scan
import main
import models
import operations_runner
import operations_service
import permissions
import proposal_engine
import vocabulary_service
from db import engine
from migrations import run_migrations
from models import Operation, OperationStep

# Children before parents: `system.maker_id` and `project.cover_asset_id` are real
# foreign keys, so truncating parents first fails with FOREIGN KEY constraint failed.
_TABLES = (
    "project_asset", "project", "assetfile", "asset", "curator_measure", "folder",
    "system", "maker", "operation_step", "operation_lock", "operation",
)


def _wipe() -> None:
    with Session(engine) as session:
        for table in _TABLES:
            session.execute(text(f"DELETE FROM {table}"))
        for key in (vocabulary_service.REJECTED_PAIRS_KEY, vocabulary_service.SUGGESTION_RUN_KEY):
            session.execute(text("DELETE FROM appconfig WHERE key = :key"), {"key": key})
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


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    with TestClient(main.app) as test_client:
        yield test_client


def _ctx(username: str = "operator") -> audit.AuditContext:
    return audit.AuditContext(
        actor=audit.Actor(username, "admin", "user", None),
        request_id="test",
        method="POST",
        path="/operations",
    )


def _dump() -> list:
    """A literal full-column dump of BOTH vocabulary tables, ordered by id."""
    with Session(engine) as session:
        rows: list = []
        for table, model in (
            ("maker", models.VocabularyMaker),
            ("system", models.VocabularySystem),
        ):
            for row in session.exec(select(model).order_by(model.id)).all():
                rows.append({"table": table, **row.model_dump()})
        return rows


def _names(kind: str = "maker") -> list[str]:
    model = models.VocabularyMaker if kind == "maker" else models.VocabularySystem
    with Session(engine) as session:
        return [row.canonical_name for row in session.exec(select(model).order_by(model.id)).all()]


def _folders(paths: list[str]) -> None:
    with Session(engine) as session:
        for path in paths:
            session.add(models.Folder(name=path.rsplit("/", 1)[-1], storage_path=path))
        session.commit()


def _maker(name: str, *, status: str = "suggested", witness_rows: int = 1,
           evidence: list | None = None, aliases: list | None = None,
           decided_by: str | None = None, decided_at: str | None = None) -> int:
    with Session(engine) as session:
        row = models.VocabularyMaker(
            name=name, canonical_name=name, status=status,
            aliases_json=json.dumps(sorted(aliases or []), sort_keys=True),
            evidence_json=json.dumps(evidence or [], sort_keys=True),
            witness_rows=witness_rows, decided_by=decided_by, decided_at=decided_at,
        )
        session.add(row)
        session.commit()
        return int(row.id or 0)


def _system(name: str, *, status: str = "suggested", maker_id: int | None = None) -> int:
    with Session(engine) as session:
        row = models.VocabularySystem(
            name=name, canonical_name=name, status=status,
            evidence_json="[]", witness_rows=1, maker_id=maker_id,
        )
        session.add(row)
        session.commit()
        return int(row.id or 0)


def _proposal_folders(*names: str) -> None:
    """Three drops per name at the root, so each is proposed with a witness count of 3."""
    _folders([f"{name} - Drop {index}" for name in names for index in (1, 2, 3)])


def _plan_counts() -> dict:
    with Session(engine) as session:
        return dict(vocabulary_service._plan_rebuild(session)["counts"])


def _rebuild(*, should_stop=None, operation_id: str = "op-rebuild") -> dict:
    with Session(engine) as session:
        return vocabulary_service.rebuild(
            session, _ctx(), actor="operator", operation_id=operation_id,
            should_stop=should_stop,
        )


def _audit_rows(batch: str) -> list[dict]:
    with Session(engine) as session:
        rows = session.execute(
            text(
                "SELECT detail_json FROM audit_events WHERE action = 'vocabulary.decision' "
                "AND json_extract(detail_json, '$.batch') = :batch ORDER BY created_at, id"
            ),
            {"batch": batch},
        ).fetchall()
    return [json.loads(detail or "{}") for (detail,) in rows]


def _undo_count(batch: str) -> list[dict]:
    with Session(engine) as session:
        rows = session.execute(
            text(
                "SELECT detail_json FROM audit_events WHERE action = 'vocabulary.undo' "
                "AND json_extract(detail_json, '$.batch') = :batch"
            ),
            {"batch": batch},
        ).fetchall()
    return [json.loads(detail or "{}") for (detail,) in rows]


# --- 1: the synthetic 1,283-row queue and the byte-for-byte undo proof -------


def test_the_1283_row_queue_undo_restores_every_row_byte_for_byte() -> None:
    """The ticket's headline: 1,283 rows in, a rebuild under current rules, undo back.

    The queue seeds 1,283 suggested makers: two are proposed (and refreshed), one
    proposal is new (created), and the remaining 1,281 are cleared because the current
    rules no longer propose them. Undo must put every row back byte-for-byte and remove
    the created row again.
    """
    _proposal_folders("Grimhollow Forge", "MOTH Studios", "Kestrel Works")
    _maker("Grimhollow Forge", witness_rows=1)
    _maker("MOTH Studios", witness_rows=1)
    with Session(engine) as session:
        for index in range(1, 1282):
            name = f"Noise Maker {index:04d}"
            extra = {}
            if index == 1:
                # A cleared row with NON-DEFAULT derived columns, so the literal dump
                # equality independently proves all ten derived columns survive the
                # delete/restore round in `_snapshot`/`_apply_snapshot`.
                extra = {
                    "impact_rows": 7,
                    "impact_moves": 3,
                    "impact_bytes": 1234,
                    "impact_as_of": "2026-01-01T00:00:00+00:00",
                    "impact_vocab_revision": 11,
                    "impact_system_vocab_revision": 12,
                    "impact_rule_stamp": "stamp",
                    "impact_facts_fingerprint": "fp",
                    "rank_points": 5,
                    "rank_stamp": "rs",
                }
            session.add(models.VocabularyMaker(
                name=name, canonical_name=name, status="suggested",
                evidence_json="[]", witness_rows=1, **extra,
            ))
        session.commit()
    assert len(_dump()) == 1283

    before = _dump()
    with Session(engine) as session:
        before_revision = vocabulary_service.revision(session)

    result = _rebuild(operation_id="op-1283")

    assert set(result) == {
        "clear", "merge", "create", "updated", "keep", "keep_makers", "keep_systems",
        "by_tier", "skipped_pointed_at", "skipped_uncovered", "batch", "revision",
        "cancelled",
    }
    assert result["cancelled"] is False
    assert result["clear"] == 1281
    assert result["merge"] == 0
    assert result["create"] == 1
    assert result["updated"] == 2
    assert result["keep"] == result["keep_makers"] + result["keep_systems"] == 3
    assert result["skipped_pointed_at"] == 0
    assert result["skipped_uncovered"] == 0
    assert sum(result["by_tier"].values()) == result["keep_makers"] == 3
    assert result["by_tier"]["tree"] == 3
    assert len(result["batch"]) == 32 and set(result["batch"]) <= set("0123456789abcdef")
    assert result["revision"] != before_revision, "a create/clear moves the revision"

    after_rebuild = _dump()
    assert after_rebuild != before, "the rebuild really changed the queue"
    assert sorted(_names()) == ["Grimhollow Forge", "Kestrel Works", "MOTH Studios"]

    # ONE audited batch and its journal shape.
    events = _audit_rows(result["batch"])
    assert len(events) == 1, "one batch, one event"
    detail = events[0]
    assert detail["action"] == "rebuild"
    assert detail["kind"] == "maker"
    assert detail["operation_id"] == "op-1283"
    assert detail["keep"] == 3 and detail["keep_makers"] == 3 and detail["keep_systems"] == 0
    assert detail["by_tier"] == result["by_tier"]
    assert len(detail["rows"]) == (
        detail["clear"] + detail["merge"] + detail["updated"] + detail["create"]
    ) == 1284
    kinds = [(entry["action"], entry.get("before", {}).get("kind") if entry.get("before") else None)
             for entry in detail["rows"]]
    # Forward order: system deletes, maker deletes, updates, creates.
    seen_delete = [kind for action, kind in kinds if action == "delete"]
    assert set(seen_delete) <= {"maker", "system"}
    update_index = next(i for i, (action, _k) in enumerate(kinds) if action == "update")
    create_index = next(i for i, (action, _k) in enumerate(kinds) if action == "create")
    delete_indexes = [i for i, (action, _k) in enumerate(kinds) if action == "delete"]
    assert max(delete_indexes) < update_index < create_index
    assert kinds[create_index][0] == "create" and detail["rows"][create_index]["before"] is None
    assert detail["rows"][create_index]["after"]["canonical_name"] == "Kestrel Works"

    # The completion marker is written (and survives the undo).
    with Session(engine) as session:
        marker = vocabulary_service.suggestion_run(session)
    assert marker is not None and set(marker) == {"completed_at"}

    # The undo proof: literal full-column dump before == after undo.
    with Session(engine) as session:
        undone = vocabulary_service.undo(session, _ctx(), result["batch"], actor="operator")
    assert undone == {"restored": 1284, "skipped": []}
    assert undone["restored"] == (
        result["clear"] + result["merge"] + result["updated"] + result["create"]
    )
    assert _dump() == before, "the full-column dump before and after undo must be identical"
    assert "Kestrel Works" not in _names(), "the created row is gone again"
    with Session(engine) as session:
        assert vocabulary_service.revision(session) == before_revision


def test_unprotected_absorption_keeps_the_lowest_id_in_both_id_orders() -> None:
    for first, second, label in (
        ("Vellmoor Forge", "V3LLM00R Forge", "plain first"),
        ("V3LLM00R Forge", "Vellmoor Forge", "leet first"),
    ):
        _wipe()
        _proposal_folders("Vellmoor Forge")
        low = _maker(first, witness_rows=1)
        high = _maker(second, witness_rows=1)
        before = _dump()
        result = _rebuild()
        assert result["merge"] == 1, label
        assert low in {row["id"] for row in _dump()}, label
        assert high not in {row["id"] for row in _dump()}, label
        with Session(engine) as session:
            survivor = session.get(models.VocabularyMaker, low)
            assert survivor.canonical_name == "Vellmoor Forge", label
            undone = vocabulary_service.undo(session, _ctx(), result["batch"], actor="operator")
        assert undone["skipped"] == [], label
        assert _dump() == before, label


def test_an_update_only_rebuild_keeps_the_revision() -> None:
    """Evidence/rank-only refresh: same witnesses, same canonical, same revision."""
    _proposal_folders("Grimhollow Forge")
    _maker("Grimhollow Forge", witness_rows=3, evidence=[])
    with Session(engine) as session:
        before_revision = vocabulary_service.revision(session)
    before = _dump()

    result = _rebuild()
    assert (result["clear"], result["merge"], result["create"]) == (0, 0, 0)
    assert result["keep"] == 1
    assert result["revision"] == before_revision, "evidence_json is not decision-affecting"
    assert _dump() != before, "the evidence and rank columns were refreshed"
    assert _audit_rows(result["batch"]), "an update-only rebuild is still one batch"


# --- 2: preview == actual, journal order, one sentence -----------------------


def test_preview_counts_equal_the_counts_the_rebuild_executes() -> None:
    """The sentence the operator confirms is about the run that will happen."""
    _proposal_folders("Grimhollow Forge", "MOTH Studios")
    # absorption + protected duplicate + a decided row + guards + a system creation
    pointed = _maker("V3LLM00R Forge", witness_rows=1)  # leet twin, protected below
    _maker("Grimhollow Forge", witness_rows=1)
    _maker("MOTH Studios", witness_rows=1)
    _maker("Noise One", evidence=[])
    _maker("Deep Witness", evidence=[{"kind": "folder", "where": "a/b/c/d", "detail": ""}])
    _maker("Root Witness", evidence=[{"kind": "folder", "where": "the library root", "detail": ""}])
    _maker("Shallow Witness", evidence=[{"kind": "folder", "where": "a/b/c", "detail": ""}])
    _maker("Absent Absolute", evidence=[{"kind": "folder", "where": "/etc/passwd", "detail": ""}])
    _system("Catalogue System", status="confirmed", maker_id=pointed)
    with Session(engine) as session:
        session.execute(
            text(
                "INSERT INTO project (id, name, systems_json, origin, metadata_json, "
                "created_at, updated_at) VALUES "
                "('p-sys', 'Mireglass Gate', :systems, 'own', '{}', '2026-01-01', '2026-01-01')"
            ),
            {"systems": json.dumps(["Kestrel Grid", "   "])},
        )
        session.commit()

    with Session(engine) as session:
        preview = dict(vocabulary_service._plan_rebuild(session)["counts"])
        plan = operations_service.build_plan(session, "vocabulary-rebuild", "", {})
    review = plan.review["rebuild"]
    for key in ("clear", "merge", "create", "updated", "keep", "keep_makers",
                "keep_systems", "skipped_pointed_at", "skipped_uncovered"):
        assert review[key] == preview[key], key
    assert review["by_tier"] == preview["by_tier"]

    result = _rebuild(operation_id="op-preview")
    for key in ("clear", "merge", "create", "updated", "keep", "keep_makers",
                "keep_systems", "skipped_pointed_at", "skipped_uncovered"):
        assert result[key] == preview[key], key
    assert result["by_tier"] == preview["by_tier"]

    # The whitespace-only system entry created nothing; the real name was created.
    assert "Kestrel Grid" in _names("system")
    assert "" not in _names("system")

    # The journal reconciles with the counts exactly.
    detail = _audit_rows(result["batch"])[0]
    rows = detail["rows"]
    deletes = [entry for entry in rows if entry["action"] == "delete"]
    updates = [entry for entry in rows if entry["action"] == "update"]
    creates = [entry for entry in rows if entry["action"] == "create"]
    assert len(deletes) == detail["clear"] + detail["merge"]
    assert len(updates) == detail["updated"]
    assert len(creates) == detail["create"]

    # The sentence carries the counts and the merge/create/updated clauses.
    assert review["sentence"].startswith(
        f"This would clear {review['clear']} suggestions the current rules no longer "
        f"propose and keep {review['keep']}; confirmed and rejected names are untouched."
    )
    if review["merge"]:
        assert f"{review['merge']} duplicate spellings are merged" in review["sentence"]
    if review["create"]:
        assert f"{review['create']} new suggestions the rules now propose are added." in review["sentence"]
    if review["updated"]:
        assert f"{review['updated']} suggestions keep their place with refreshed evidence." in review["sentence"]


def test_plan_sentence_clauses_and_nothing_reason_on_an_empty_library() -> None:
    with Session(engine) as session:
        plan = operations_service.build_plan(session, "vocabulary-rebuild", "", {})
    review = plan.review["rebuild"]
    assert review["sentence"] == (
        "This would clear 0 suggestions the current rules no longer propose and keep 0; "
        "confirmed and rejected names are untouched."
    )
    assert review["nothing_reason"] == (
        "Nothing would change: no suggestion would be cleared, merged or added."
    )
    # Same state -> same digest (no timestamps ride the review).
    with Session(engine) as session:
        again = operations_service.build_plan(session, "vocabulary-rebuild", "", {})
    assert again.digest == plan.digest


# --- 3: the three guards ------------------------------------------------------


def test_a_decided_match_declines_the_upsert_and_keeps_the_suggested_twin() -> None:
    """If any match is decided, the whole upsert declines and touches nothing."""
    _proposal_folders("Vellmoor Forge")
    confirmed = _maker("Vellmoor Forge", status="confirmed", witness_rows=1,
                       decided_by="operator", decided_at="2026-01-01T00:00:00+00:00")
    twin = _maker("V3LLM00R Forge", witness_rows=2)
    before = {row["id"]: row for row in _dump()}

    result = _rebuild()
    assert result["clear"] == 0 and result["merge"] == 0 and result["create"] == 0
    assert result["keep"] == 1
    assert result["by_tier"]["unjudged"] == 1
    after = {row["id"]: row for row in _dump()}
    assert after[confirmed]["status"] == "confirmed"
    assert after[twin]["canonical_name"] == "V3LLM00R Forge"
    assert after[twin]["witness_rows"] == 2
    assert after[twin]["evidence_json"] == before[twin]["evidence_json"]


def test_confirmed_and_rejected_rows_are_never_touched() -> None:
    _proposal_folders("Grimhollow Forge", "MOTH Studios")
    confirmed = _maker("Grimhollow Forge", status="confirmed", witness_rows=1,
                       decided_by="operator", decided_at="2026-01-01T00:00:00+00:00")
    rejected = _maker("MOTH Studios", status="rejected", witness_rows=1,
                      decided_by="operator", decided_at="2026-01-01T00:00:00+00:00")
    _maker("Noise Maker")
    before = {row["id"]: row for row in _dump()}

    result = _rebuild()
    assert result["clear"] == 1
    assert result["keep"] == 0, "decided rows are not part of the suggested queue"
    after = {row["id"]: row for row in _dump()}
    for row_id in (confirmed, rejected):
        assert after[row_id]["canonical_name"] == before[row_id]["canonical_name"]
        assert after[row_id]["status"] == before[row_id]["status"]
        assert after[row_id]["decided_by"] == before[row_id]["decided_by"]
        assert after[row_id]["decided_at"] == before[row_id]["decided_at"]
        assert after[row_id]["aliases_json"] == before[row_id]["aliases_json"]
        assert after[row_id]["evidence_json"] == before[row_id]["evidence_json"]
        assert after[row_id]["witness_rows"] == before[row_id]["witness_rows"]
    rank_stamp = vocabulary_service.signpost_stamp(vocabulary_service.effective_signposts())
    assert after[confirmed]["rank_stamp"] == rank_stamp
    assert after[rejected]["rank_stamp"] == rank_stamp


def test_a_pointed_at_maker_is_skipped_on_clear_and_protected_on_absorb() -> None:
    """`system.maker_id` has no ON DELETE: the maker survives in both id orders."""
    for pointed_name, other_name, fold in (
        ("Vellmoor Forge", "V3LLM00R Forge", "pointed first"),
        ("V3LLM00R Forge", "Vellmoor Forge", "pointed last"),
    ):
        _wipe()
        _proposal_folders("Vellmoor Forge")
        pointed_id = _maker(pointed_name, witness_rows=1)  # id order depends on `fold`
        other_id = _maker(other_name, witness_rows=1)
        system_id = _system("Catalogue System", status="confirmed", maker_id=pointed_id)
        before = _dump()
        result = _rebuild()
        assert result["merge"] == 1, fold
        assert pointed_id in {row["id"] for row in _dump()}, fold
        assert other_id not in {row["id"] for row in _dump()}, fold
        with Session(engine) as session:
            survivor = session.get(models.VocabularyMaker, pointed_id)
            system = session.get(models.VocabularySystem, system_id)
            assert survivor is not None and survivor.canonical_name == "Vellmoor Forge", fold
            assert system is not None and system.maker_id == pointed_id, fold
        with Session(engine) as session:
            undone = vocabulary_service.undo(session, _ctx(), result["batch"], actor="operator")
        assert undone["skipped"] == [], fold
        assert _dump() == before, fold
        # `suggest()` must not raise the FK error the unconditional absorb left behind.
        with Session(engine) as session:
            suggested = vocabulary_service.suggest(session, _ctx())
        assert "suggested" in suggested


def test_a_non_proposed_pointed_at_row_is_skipped_pointed_at() -> None:
    pointed_id = _maker("Pointed Noise", evidence=[])
    _system("Catalogue System", status="confirmed", maker_id=pointed_id)
    result = _rebuild()
    assert result["skipped_pointed_at"] == 1
    assert result["clear"] == 0
    assert pointed_id in {row["id"] for row in _dump()}
    assert result["by_tier"]["unjudged"] == 1


def test_uncoverable_evidence_is_skipped_and_shallow_visible_is_cleared() -> None:
    _maker("Deep Witness", evidence=[{"kind": "folder", "where": "a/b/c/d", "detail": ""}])
    _maker("Hidden Witness", evidence=[{"kind": "folder", "where": "a/.hidden/x", "detail": ""}])
    _maker("Absent Absolute", evidence=[{"kind": "folder", "where": "/etc/passwd", "detail": ""}])
    _maker("Root Witness", evidence=[{"kind": "folder", "where": "the library root", "detail": ""}])
    _maker("Dot Root", evidence=[{"kind": "folder", "where": ".", "detail": ""}])
    _maker("Shallow Witness", evidence=[{"kind": "folder", "where": "a/b/c", "detail": ""}])
    _maker("No Evidence")
    _maker("Document Only", evidence=[{"kind": "document", "where": "flyer.pdf p2", "detail": ""}])

    result = _rebuild()
    assert result["skipped_uncovered"] == 3
    assert result["clear"] == 5
    assert sorted(_names()) == ["Absent Absolute", "Deep Witness", "Hidden Witness"]


def test_place_coverable_is_the_one_predicate() -> None:
    coverable = vocabulary_service._place_coverable
    assert coverable("") is True
    assert coverable(".") is True
    assert coverable("the library root") is True
    assert coverable("a/b/c") is True, "a shallow visible stale path is coverable"
    assert coverable("a/b/c/d") is False, "deeper than PLACEMENT_SCAN_DEPTH"
    assert coverable("/a/b") is False, "an absolute path is not inside the scope"
    assert coverable("a/.hidden/b") is False
    assert coverable("thumbs/a") is False, "APP_OWNED is not coverable"
    assert coverable("a/../b") is False


# --- 4: cancel is honest at both check points --------------------------------


def test_cancel_after_derivation_rolls_back_with_no_journal_marker_or_commit() -> None:
    _proposal_folders("Grimhollow Forge")
    _maker("Grimhollow Forge")
    _maker("Noise Maker")
    before = _dump()
    calls = {"n": 0}

    def stop() -> bool:
        calls["n"] += 1
        return True

    result = _rebuild(should_stop=stop, operation_id="op-cancel-after-derivation")
    assert calls["n"] == 1, "checked after the derivation"
    assert result["cancelled"] is True and result["batch"] == ""
    assert _dump() == before
    with Session(engine) as session:
        assert vocabulary_service.suggestion_run(session) is None
    assert _audit_rows_by_operation("op-cancel-after-derivation") == []


def test_cancel_before_commit_rolls_back_every_mutation() -> None:
    _proposal_folders("Grimhollow Forge")
    _maker("Grimhollow Forge")
    _maker("Noise Maker")
    before = _dump()
    calls = {"n": 0}

    def stop() -> bool:
        calls["n"] += 1
        return calls["n"] >= 2

    result = _rebuild(should_stop=stop, operation_id="op-cancel-before-commit")
    assert calls["n"] == 2, "the second check is before the journal/marker/commit"
    assert result["cancelled"] is True and result["batch"] == ""
    assert _dump() == before, "the rollback discards every in-memory mutation"
    with Session(engine) as session:
        assert vocabulary_service.suggestion_run(session) is None
    assert _audit_rows_by_operation("op-cancel-before-commit") == []


def _audit_rows_by_operation(operation_id: str) -> list[dict]:
    with Session(engine) as session:
        rows = session.execute(
            text(
                "SELECT detail_json FROM audit_events WHERE action = 'vocabulary.decision' "
                "AND json_extract(detail_json, '$.action') = 'rebuild' "
                "AND json_extract(detail_json, '$.operation_id') = :op"
            ),
            {"op": operation_id},
        ).fetchall()
    return [json.loads(detail or "{}") for (detail,) in rows]


# --- 5: the two guards in undo space: legacy replay + COLLATE NOCASE ---------


def test_a_legacy_snapshot_without_the_derived_columns_still_replays() -> None:
    """Older audit events carry none of the ten derived keys and must still restore."""
    noise_id = _maker("Noise Maker")
    _maker("Kept Maker")
    with Session(engine) as session:
        row = session.get(models.VocabularyMaker, noise_id)
        legacy_snapshot = {
            "kind": "maker", "id": noise_id, "name": row.name, "canonical_name": row.canonical_name,
            "aliases": [], "status": "suggested", "evidence": [], "witness_rows": 1,
            "decided_by": None, "decided_at": None, "maker_id": None,
        }
        session.delete(row)
        session.commit()
    legacy = audit.Event(
        audit.VOCABULARY_DECISION,
        "withdraw:.",
        {"batch": "legacy-batch", "action": "withdraw", "kind": "maker",
         "rows": [{"action": "delete", "before": legacy_snapshot}]},
    )
    with Session(engine) as session:
        audit.stage(session, _ctx(), legacy)
        session.commit()
        undone = vocabulary_service.undo(session, _ctx(), "legacy-batch", actor="operator")
    assert undone == {"restored": 1, "skipped": []}
    with Session(engine) as session:
        restored = session.get(models.VocabularyMaker, noise_id)
        assert restored is not None and restored.canonical_name == "Noise Maker"
        # Missing derived keys leave the column defaults rather than zeroing from absence.
        assert restored.impact_rows == 0 and restored.impact_as_of is None
        assert restored.rank_points == 0 and restored.rank_stamp == ""


def test_ascii_nocase_matches_sqlite_collate_nocase() -> None:
    pairs = [
        ("Vellmoor Forge", "VELLMOOR FORGE"),
        ("V3LLM00R Forge", "v3llm00r forge"),
        ("Straße", "STRASSE"),
        ("Ärger", "ärger"),
        ("MOTH Studios", "moth studios"),
    ]
    with Session(engine) as session:
        for left, right in pairs:
            equal = session.execute(
                text("SELECT :left = :right COLLATE NOCASE"), {"left": left, "right": right}
            ).scalar()
            assert (vocabulary_service._ascii_nocase(left) == vocabulary_service._ascii_nocase(right)) == bool(equal), (
                left, right
            )


def test_a_leet_twin_undo_uses_the_nocase_guard_and_skips_nothing() -> None:
    _proposal_folders("Vellmoor Forge")
    a = _maker("Vellmoor Forge", witness_rows=1)
    b = _maker("V3LLM00R Forge", witness_rows=1)
    before = _dump()
    result = _rebuild()
    assert result["merge"] == 1
    assert a in {row["id"] for row in _dump()} or b in {row["id"] for row in _dump()}
    with Session(engine) as session:
        undone = vocabulary_service.undo(session, _ctx(), result["batch"], actor="operator")
    assert undone["skipped"] == []
    assert _dump() == before


# --- 6: planner refusals, route count, stale plan ----------------------------


def test_the_planner_refuses_params_and_any_folder_target() -> None:
    with Session(engine) as session:
        plan = operations_service.build_plan(session, "vocabulary-rebuild", "", {})
        assert plan.declared_paths == [""]
        assert [step["op"] for step in plan.steps] == ["vocabulary-rebuild"]
        assert plan.steps[0]["args"] == {}
        assert plan.review["target"] == ""
        assert plan.review["rebuild"]["sentence"]
        with pytest.raises(HTTPException) as params_error:
            operations_service.build_plan(session, "vocabulary-rebuild", "", {"x": 1})
        assert params_error.value.status_code == 400
        with pytest.raises(HTTPException) as target_error:
            operations_service.build_plan(session, "vocabulary-rebuild", "import", {})
        assert target_error.value.status_code == 409


def test_there_is_no_curator_vocabulary_rebuild_route_and_the_register_is_pinned() -> None:
    assert "vocabulary-rebuild" in operations_service.WORKFLOWS
    assert operations_service.level_for_workflow("vocabulary-rebuild") == permissions.CONTRIBUTE
    assert "vocabulary-rebuild" not in operations_service.NO_UNDO_WORKFLOWS
    # The rebuild adds no HTTP route of its own: it goes through the generic
    # operation door. Mf-769p's acknowledgement trio moved the matrix total to 112
    # without adding a rebuild route, and Mf-jj3f's two Review queue reads moved it
    # to 114 the same way, which is what the absence assertion below keeps.
    assert len(permissions.ROUTE_PERMISSIONS) == 114, "the new door adds no HTTP route"
    assert not any(
        path == "/curator/vocabulary/rebuild" for (_method, path) in permissions.ROUTE_PERMISSIONS
    )


def test_a_moved_queue_between_plan_and_confirm_is_a_stale_plan() -> None:
    with Session(engine) as session:
        plan = operations_service.build_plan(session, "vocabulary-rebuild", "", {})
    plan_id = operations_service.encode_plan_id(plan.intent, plan.digest)
    _maker("A late row the preview did not count")
    with pytest.raises(HTTPException) as stale:
        operations_service.recompute_plan(plan_id)
    assert stale.value.status_code == 409
    assert stale.value.detail == operations_service.STALE_PLAN_MESSAGE


# --- 7: the operations layer: batch gate, undo leg, double door, supersede ---


def _insert_operation(
    operation_id: str,
    workflow: str = "vocabulary-rebuild",
    *,
    status: str = "done",
    undo_state: str = "available",
    created_at: str = "2026-12-15T00:00:00.000000+00:00",
    paths: list | None = None,
    step_result: dict | None = None,
) -> Operation:
    with Session(engine) as session:
        operation = Operation(
            id=operation_id,
            workflow=workflow,
            target="",
            plan_json=json.dumps({"paths": paths if paths is not None else [""],
                                  "intent": {}, "steps": [], "review": {}}),
            plan_digest="d" * 64,
            idempotency_key=f"key-{operation_id}",
            status=status,
            submitted_by="system",
            submitted_by_id=None,
            request_id="-",
            created_at=created_at,
            started_at=created_at,
            finished_at=created_at,
            undo_state=undo_state,
        )
        session.add(operation)
        session.add(OperationStep(
            operation_id=operation_id,
            step_index=0,
            op="vocabulary-rebuild",
            args_json="{}",
            status="done",
            result_json=json.dumps(step_result or {}, sort_keys=True),
        ))
        session.commit()
        session.refresh(operation)
        return operation


def test_the_batch_gate_never_advertises_an_undo_a_batchless_rebuild_cannot_honour() -> None:
    with_batch = _insert_operation("op-with-batch", step_result={"batch": "a" * 32, "cancelled": False})
    without_batch = _insert_operation("op-no-batch", step_result={"batch": "", "cancelled": True})
    with Session(engine) as session:
        op1 = session.get(Operation, with_batch.id)
        op2 = session.get(Operation, without_batch.id)
        assert operations_service.undo_state_for_operation(session, op1, 1) == "available"
        assert operations_service.undo_state_for_operation(session, op2, 1) == "none"
    # A normal workflow is unaffected.
    relocate = _insert_operation("op-relocate-undo-state", workflow="relocate")
    with Session(engine) as session:
        row = session.get(Operation, relocate.id)
        assert operations_service.undo_state_for_operation(session, row, 1) == "available"


def test_the_ops_undo_leg_restores_through_the_same_batch_and_reports_it(monkeypatch) -> None:
    _proposal_folders("Grimhollow Forge")
    _maker("Grimhollow Forge")
    _maker("Noise Maker")
    before = _dump()
    result = _rebuild(operation_id="op-leg")
    _insert_operation(
        "op-leg-order",
        step_result={"batch": result["batch"], "cancelled": False,
                     "clear": result["clear"], "keep": result["keep"], "create": result["create"]},
    )
    submitted: list[str] = []
    monkeypatch.setattr(operations_service, "submit_vocabulary_impact", lambda target: submitted.append(target))
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    with Session(engine) as session:
        payload = operations_service.undo(session, "op-leg-order", _ctx())
        operation = session.get(Operation, "op-leg-order")
        assert operation.undo_state == "undone"
        events = session.execute(
            text("SELECT detail_json FROM audit_events WHERE action = 'operation.undo' AND target = :id"),
            {"id": "op-leg-order"},
        ).fetchall()
    assert payload["undone"] is True
    assert payload["restored"] == result["clear"] + result["merge"] + result["updated"] + result["create"]
    assert payload["skipped"] == []
    assert payload["project_id"] is None and payload["records_kept"] is None
    assert submitted == [""], "a committed rebuild undo refreshes impact for the whole library"
    assert len(events) == 1
    assert _dump() == before


def test_the_double_door_guard_refuses_a_batch_already_undone_through_the_other() -> None:
    _proposal_folders("Grimhollow Forge")
    _maker("Grimhollow Forge")
    first = _rebuild(operation_id="op-door-1")
    _insert_operation("op-door-1", step_result={"batch": first["batch"], "cancelled": False})
    # Ops door first, then the vocabulary door refuses and the op is marked undone.
    with Session(engine) as session:
        payload = operations_service.undo(session, "op-door-1", _ctx())
    assert payload["restored"] > 0
    with Session(engine) as session, pytest.raises(vocabulary_service.VocabularyError):
        vocabulary_service.undo(session, _ctx(), first["batch"], actor="operator")
    with Session(engine) as session, pytest.raises(HTTPException) as again:
        operations_service.undo(session, "op-door-1", _ctx())
    assert again.value.status_code == 409
    assert "already been undone" in str(again.value.detail)

    # Vocabulary door first, then the ops door refuses and flips the row to undone.
    second = _rebuild(operation_id="op-door-2")
    _insert_operation("op-door-2", step_result={"batch": second["batch"], "cancelled": False})
    with Session(engine) as session:
        vocabulary_service.undo(session, _ctx(), second["batch"], actor="operator")
    with Session(engine) as session, pytest.raises(HTTPException) as ops_refused:
        operations_service.undo(session, "op-door-2", _ctx())
    assert ops_refused.value.status_code == 409
    assert ops_refused.value.detail == "this rebuild has already been undone"
    with Session(engine) as session:
        assert session.get(Operation, "op-door-2").undo_state == "undone"


def test_supersede_pins_rebuild_only_supersedes_older_rebuilds() -> None:
    assert operations_service.SUPERSEDING_WORKFLOWS == {
        "create-project", "split-and-create", "relocate", "adopt",
        "extract-and-create", "extract", "import-link", "import-zip", "enrich",
    }
    import inspect

    source = inspect.getsource(operations_service.undo)
    for workflow in operations_service.SUPERSEDING_WORKFLOWS:
        assert f'operation.workflow == "{workflow}"' in source, (
            f"{workflow} is in SUPERSEDING_WORKFLOWS but undo() has no leg for it"
        )

    older = _insert_operation(
        "op-older-rebuild", created_at="2026-12-15T00:00:00.000000+00:00",
        step_result={"batch": "b" * 32, "cancelled": False},
    )
    _insert_operation(
        "op-newer-rebuild", created_at="2026-12-15T00:01:00.000000+00:00",
        step_result={"batch": "c" * 32, "cancelled": False},
    )
    _insert_operation(
        "op-relocate", workflow="relocate", created_at="2026-12-14T00:00:00.000000+00:00",
        paths=["import"],
    )
    with Session(engine) as session:
        new_row = session.get(Operation, "op-newer-rebuild")
        superseded = operations_service.supersede_after(session, new_row)
        session.commit()
    assert superseded == [older.id]
    with Session(engine) as session:
        assert session.get(Operation, "op-older-rebuild").undo_state == "superseded"
        assert session.get(Operation, "op-older-rebuild").superseded_by == "op-newer-rebuild"
        assert session.get(Operation, "op-relocate").undo_state == "available", (
            "a rebuild never supersedes a non-vocabulary operation"
        )

    # A batchless (cancelled/failed) rebuild supersedes nothing.
    batchless = _insert_operation(
        "op-batchless", created_at="2026-12-15T00:02:00.000000+00:00",
        status="cancelled", step_result={"batch": "", "cancelled": True},
    )
    with Session(engine) as session:
        row = session.get(Operation, batchless.id)
        assert operations_service.supersede_after(session, row) == []
        session.commit()
    with Session(engine) as session:
        assert session.get(Operation, "op-newer-rebuild").undo_state == "available"

    # The workflows with no undo leg supersede NOTHING, even with a whole-library path.
    for workflow in ("vocabulary-impact", "curator-measure", "library-scan",
                     "regenerate-thumbs", "mount-import", "vocabulary-suggest"):
        op = _insert_operation(f"op-non-superseding-{workflow}", workflow=workflow,
                               created_at="2026-12-15T00:03:00.000000+00:00", paths=[""])
        with Session(engine) as session:
            row = session.get(Operation, op.id)
            assert operations_service.supersede_after(session, row) == [], workflow
            session.commit()
    with Session(engine) as session:
        assert session.get(Operation, "op-newer-rebuild").undo_state == "available"
        assert session.get(Operation, "op-relocate").undo_state == "available"


def test_a_committed_rebuild_chains_impact_and_leaves_a_relocate_undo_available(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The chained impact reaches DONE and retires no other operation's undo."""
    _proposal_folders("Grimhollow Forge")
    _maker("Grimhollow Forge")
    _maker("Noise Maker")
    _insert_operation(
        "op-older-relocate", workflow="relocate", undo_state="available",
        created_at="2026-12-14T00:00:00.000000+00:00", paths=["import"],
    )
    with Session(engine) as session:
        plan = operations_service.build_plan(session, "vocabulary-rebuild", "", {})
        plan_id = operations_service.encode_plan_id(plan.intent, plan.digest)
        operation, created = operations_service.submit(
            session, plan_id, "rebuild-chain-key", ctx=_ctx(),
            submitted_by="operator", submitted_by_id=None,
        )
    assert created is True
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    operations_runner.run_operation(operation.id)
    with Session(engine) as session:
        rebuild = session.get(Operation, operation.id)
        assert rebuild.status == "done"
        assert rebuild.undo_state == "available"
        impact = session.exec(
            select(Operation).where(Operation.workflow == "vocabulary-impact")
        ).first()
        assert impact is not None, "the rebuild committed a batch and chained impact"
    operations_runner.run_operation(impact.id)
    with Session(engine) as session:
        impact = session.get(Operation, impact.id)
        assert impact.status == "done"
        assert session.get(Operation, "op-older-relocate").undo_state == "available", (
            "the chained impact and the rebuild never retire a relocate undo"
        )
        assert session.get(Operation, operation.id).undo_state == "available"


def test_the_rebuild_step_submits_the_impact_chain_only_on_a_committed_batch(monkeypatch) -> None:
    _proposal_folders("Grimhollow Forge")
    _maker("Grimhollow Forge")
    submitted: list[str] = []
    monkeypatch.setattr(operations_service, "submit_vocabulary_impact", lambda target: submitted.append(target))
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    operations_runner._vocabulary_rebuild("op-direct", 0, {})
    assert submitted == [""]
    submitted.clear()
    monkeypatch.setattr(operations_runner, "should_run", lambda: False)
    operations_runner._vocabulary_rebuild("op-direct", 0, {})
    assert submitted == []


# --- 8: the generic operations route is the one door -------------------------


def test_the_plan_and_submit_routes_are_the_one_door(client: TestClient) -> None:
    _proposal_folders("Grimhollow Forge")
    _maker("Grimhollow Forge")
    _maker("Noise Maker")
    assert client.post("/curator/vocabulary/rebuild", json={}).status_code in (404, 405)

    planned = client.post(
        "/operations/plan",
        json={"workflow": "vocabulary-rebuild", "target": "", "params": {}},
    )
    assert planned.status_code == 200, planned.text
    body = planned.json()
    assert body["review"]["rebuild"]["sentence"]
    assert [step["op"] for step in body["steps"]] == ["vocabulary-rebuild"]
    assert client.post(
        "/operations/plan",
        json={"workflow": "vocabulary-rebuild", "target": "", "params": {"x": 1}},
    ).status_code == 400
    assert client.post(
        "/operations/plan",
        json={"workflow": "vocabulary-rebuild", "target": "import", "params": {}},
    ).status_code == 409

    submitted = client.post(
        "/operations",
        json={"plan_id": body["plan_id"], "idempotency_key": "rebuild-key-1"},
    )
    assert submitted.status_code == 202, submitted.text
    operation_id = submitted.json()["id"]
    operations_runner.run_operation(operation_id)
    with Session(engine) as session:
        operation = session.get(Operation, operation_id)
        assert operation.status == "done"
        assert operation.undo_state == "available"
    undone = client.post(f"/operations/{operation_id}/undo")
    assert undone.status_code == 200, undone.text
    payload = undone.json()
    assert payload["undone"] is True
    assert payload["restored"] >= 1
    assert payload["skipped"] == []


# --- 9: build_report_tree on a real topology + facts -------------------------


def test_build_report_tree_rebuild_creates_arid_hills_with_document_evidence(
    isolated: Path,
) -> None:
    """The ticket's own tree, read through the DB cache path.

    `Arid Hills Gaming` is created as a documented ancestor (source == "document" on
    its document evidence), `Future Worlds` is cleared, and the placement rows are
    byte-identical before and after - the rebuild moves no file.
    """
    from test_maker_signposts import build_report_tree, report_projects

    storage = isolated
    build_report_tree(storage)
    placement_before = json.dumps(
        proposal_engine.placement_rows(str(storage))["rows"], sort_keys=True, default=str
    )

    # Cache the tree as rows: every directory is a folder row, and the PDF's facts bag
    # is a curator_measure row the queue reads through curator_cache.facts_from_json.
    _folders([
        path.relative_to(storage).as_posix()
        for path in sorted(storage.rglob("*"))
        if path.is_dir()
    ])
    pdf_rel = "Arid Hills Gaming/Future Worlds Alien Pod"
    facts = proposal_engine.measure(str(storage / pdf_rel), pdf_rel)
    decision = {
        "kind": "facts",
        "reading": "bundle",
        "facts": curator_cache.facts_to_json(facts),
        "options": [],
    }
    with Session(engine) as session:
        curator_cache.upsert_measure(
            session,
            path=pdf_rel,
            decision_json=json.dumps(decision, sort_keys=True, separators=(",", ":")),
            facts_json=json.dumps(decision["facts"], sort_keys=True),
        )
        for index, rel in enumerate(sorted(report_projects(storage))):
            session.add(models.Project(
                name=f"Report project {index}",
                origin="imported",
                metadata_json=json.dumps(
                    {"_bundle": {"key": rel, "detector": "engine:one-project"}}
                ),
                created_at="2026-01-01T00:00:00+00:00",
                updated_at="2026-01-01T00:00:00+00:00",
            ))
        session.commit()
    _maker("Future Worlds", evidence=[])
    _maker("Hand L", evidence=[])
    _maker("Artisan Guild", witness_rows=1)

    result = _rebuild(operation_id="op-report")
    assert result["create"] == 1
    assert result["updated"] == 1
    assert result["clear"] == 2
    assert result["by_tier"]["documented"] == 1
    assert result["by_tier"]["sibling"] == 1
    assert sum(result["by_tier"].values()) == result["keep_makers"] == 2

    names = sorted(_names())
    assert "Future Worlds" not in names
    assert "Hand L" not in names
    assert "Arid Hills Gaming" in names
    assert "Artisan Guild" in names
    with Session(engine) as session:
        arid = session.exec(
            select(models.VocabularyMaker).where(
                models.VocabularyMaker.canonical_name == "Arid Hills Gaming"
            )
        ).first()
        assert arid is not None
        evidence = json.loads(arid.evidence_json or "[]")
    assert any(
        entry.get("source") == "document" and entry.get("kind") in ("document", "handle")
        for entry in evidence
    ), evidence

    placement_after = json.dumps(
        proposal_engine.placement_rows(str(storage))["rows"], sort_keys=True, default=str
    )
    assert placement_after == placement_before, "the placement rows are byte-identical"


# --- 10: `Mf-y6hs` retires the ancestor tier, and the rebuild is what deletes it -


def test_the_tier_tables_replace_ancestor_with_container() -> None:
    """AC-5: `container` is a tier; `ancestor` is not, in either table.

    The suggestion tier map and the rebuild's own tier order are two literals that have
    to agree about which answers exist: a key in one and not the other files a row
    under a `by_tier` bucket nobody counts, and a surviving `ancestor` key is the
    2026-12-15 regression's rule still able to admit a folder that merely held a
    project.
    """
    assert "container" in proposal_engine._SUGGESTION_TIER
    assert "ancestor" not in proposal_engine._SUGGESTION_TIER
    assert "container" in vocabulary_service._REBUILD_TIER_ORDER
    assert "ancestor" not in vocabulary_service._REBUILD_TIER_ORDER
    assert proposal_engine.suggestion_admission(
        "Arid Hills Gaming", frozenset(["Arid Hills Gaming/Future Worlds"])
    ) is None, "a folder ABOVE a project is a container at best, never a scope answer"


def test_rebuild_deletes_stale_ancestor_rows_under_import_and_reports_skipped() -> None:
    """AC-5: a stale `source: 'ancestor'` row under `import/` is CLEARED, not skipped.

    The row an older build stored (`source: "ancestor"`, evidence under `import/`)
    is one the current rules no longer propose, so the rebuild's delete pass removes it
    - and it is removed rather than reported `skipped_uncovered`, because `import` is
    still VISIBLE and COVERABLE for placement (`MAKER_APP_OWNED` is queue-only, and
    `Mf-csfr` took `import` out of that set entirely). The census counts the buckets it
    knows: `container` present, `ancestor` gone.

    Mutation: add `import` to `APP_OWNED` instead of defining `MAKER_APP_OWNED` and
    `_place_coverable("import")` turns False, so this row is SKIPPED (skipped_uncovered
    becomes 1) and the folder keeps a row forever.
    """
    _folders(["import", "import/OutOfMarbles"])
    _maker("Sablebridge Ancients", evidence=[
        {"kind": "folder", "where": "import", "detail": "3 drops in the staging belt",
         "source": "ancestor", "projects": 3},
        {"kind": "folder", "where": "import/OutOfMarbles",
         "detail": "1 drop in a staging folder", "source": "ancestor", "projects": 3},
    ])

    result = _rebuild(operation_id="op-stale-ancestor")
    assert result["clear"] == 1, result
    assert result["skipped_uncovered"] == 0, "import stays coverable for placement"
    assert result["skipped_pointed_at"] == 0
    assert "container" in result["by_tier"]
    assert "ancestor" not in result["by_tier"]
    assert "Sablebridge Ancients" not in _names()


def test_suggest_alone_leaves_a_stale_ancestor_row_until_rebuild() -> None:
    """AC-5: `suggest()` is upsert-only, so the stale row survives it and rebuild is it.

    The operator's documented upgrade path is the whole-library rebuild, and this is
    the difference stated as an executable fact: a suggestion run refreshes what the
    rules still PROPOSE and never withdraws a row they stopped proposing, so the
    ancestor row under `import/` is still in the queue after `suggest()` and gone only
    after `rebuild()`.

    Mutation: make `suggest()` delete every row it did not propose and this pin reds -
    which would be a much larger change than the ticket asks for, because it would also
    have to answer for rows the operator confirmed.
    """
    _folders(["import", "import/OutOfMarbles"])
    _maker("Sablebridge Ancients", evidence=[
        {"kind": "folder", "where": "import", "detail": "3 drops in the staging belt",
         "source": "ancestor", "projects": 3},
    ])

    with Session(engine) as session:
        vocabulary_service.suggest(session, _ctx(), scope="", actor="operator")
    assert "Sablebridge Ancients" in _names(), "suggest() is upsert-only: it withdraws nothing"
    with Session(engine) as session:
        stored = session.exec(
            select(models.VocabularyMaker).where(
                models.VocabularyMaker.canonical_name == "Sablebridge Ancients"
            )
        ).one()
        assert json.loads(stored.evidence_json or "[]")[0]["source"] == "ancestor"

    _rebuild(operation_id="op-stale-ancestor-after-suggest")
    assert "Sablebridge Ancients" not in _names(), "the rebuild is what deletes it"


# --- 11: `Mf-qvn9` drop-shaped containers and the rebuild as the fixpoint ---

#: Five direct archive names, so a folder holding them is a container at the floor.
_ARCHIVE_NAMES = ("Atlas", "Beacon", "Cinder", "Dusk", "Ember")
#: Distinct from `_ARCHIVE_NAMES` because `asset.name` is unique per folder at the
#: root (`idx_asset_folder_name_unique`): two root containers cannot share a filename.
_DROP_ARCHIVE_NAMES = ("Falcon", "Glacier", "Harbor", "Ivory", "Jasper")


def _archive_container(name: str, products: tuple[str, ...] = _ARCHIVE_NAMES) -> None:
    """One container folder row and five direct managed archive `asset` rows.

    The cached facts `_derive()` reads: a Folder for the folder itself and five
    managed `Asset` rows (`storage_path` set, `source_path` NULL) sitting directly in
    it, which `container_counts()` scores as five drops. No real file is written
    because `suggest()` and `rebuild()` read cached rows only.
    """
    _folders([name])
    with Session(engine) as session:
        for product in products:
            session.add(models.Asset(
                name=product,
                filename=f"{product}.zip",
                mime="application/octet-stream",
                size=10,
                storage_path=f"{name}/{product}.zip",
            ))
        session.commit()


def test_suggest_leaves_a_stored_drop_row_and_rebuild_clears_it_while_the_parent_is_proposed() -> None:
    """AC-5 (`Mf-qvn9`): the drop-prefix rule stops PROPOSING; the rebuild is the delete.

    `Grimhollow Forge` holds five direct managed archives and its drop-shaped sibling
    `Grimhollow Forge - 2026 - Extra` holds five more; a stored `suggested` row for the
    drop already sits in the queue with container evidence (which is what exempts it
    from the Mf-994l withdrawal pass in `suggest()`). Both containers derive as
    proposals on HEAD, and `suggest()` is upsert-only, so the stored drop row survives
    that pass; the whole-library rebuild then deletes it in ONE pass while the parent
    whole-name container is created and kept.

    Mutation: leave the drop in the suggestion set and the rebuild matches the stored
    row and keeps it (`clear == 0`, the drop stays in the queue); delete the stored row
    from `suggest()` and the withdrawal count would red instead.
    """
    parent = "Grimhollow Forge"
    drop = "Grimhollow Forge - 2026 - Extra"
    _archive_container(parent)
    _archive_container(drop, _DROP_ARCHIVE_NAMES)
    _maker(drop, witness_rows=1, evidence=[
        {
            "kind": "folder", "where": drop,
            "detail": (
                "5 drops - folders or archives - share this run; the signpost score is 0"
            ),
            "source": "container", "projects": 5,
        },
    ])

    with Session(engine) as session:
        vocabulary_service.suggest(session, _ctx(), scope="", actor="operator")
    assert drop in _names(), "suggest() is upsert-only: the stored drop row survives it"
    assert parent in _names(), "the parent container is proposed on the same run"
    assert _plan_counts()["clear"] == 1, (
        "the rebuild's delete pass clears the row the rules no longer propose"
    )

    result = _rebuild(operation_id="op-drop-after-suggest")
    assert result["clear"] == 1, result
    assert result["by_tier"]["container"] == 1, result["by_tier"]
    names = _names()
    assert parent in names, "the parent whole-name container is proposed"
    assert drop not in names, "the rebuild removed the drop-shaped row"


def test_a_stale_shortened_row_confers_no_authority_and_the_whole_name_is_proposed() -> None:
    """GREEN-BEFORE guard (anchor AC-5): a stored shortened `suggested` row is not a maker.

    `Grimhollow of the Forge` is a container (five direct managed archives) whose
    whole folder name carries a packaging word; the queue already holds a stored
    `suggested` row `Grimhollow of` from an earlier build (evidence source `container`,
    so the Mf-994l withdrawal pass leaves it alone). Under Option B a stored
    `suggested` row confers NO prefix authority, so the whole name is still proposed -
    `Grimhollow of` is not in the known set - and the rebuild clears the stale row in
    the same pass. This passes on HEAD because HEAD has no drop rule at all and its
    whole-name container rule (`Mf-tysi`) already proposes the folder WHOLE; it pins
    Option B: reading stored suggested rows as authority would let `Grimhollow of`
    drop the whole-name container and keep the stale row for ever.

    Mutation: seed the known prefix set from stored `suggested` rows and
    `Grimhollow of the Forge` stops being proposed (and the stale row is kept).
    """
    whole = "Grimhollow of the Forge"
    stale = "Grimhollow of"
    _archive_container(whole)
    _maker(stale, witness_rows=3, evidence=[
        {
            "kind": "folder", "where": whole,
            "detail": (
                "5 drops - folders or archives - share this run; the signpost score is 0"
            ),
            "source": "container", "projects": 5,
        },
    ])

    with Session(engine) as session:
        vocabulary_service.suggest(session, _ctx(), scope="", actor="operator")
    names = _names()
    assert whole in names, "the whole-name container is proposed"
    assert stale in names, "suggest() is upsert-only: the stale row is left in the queue"
    with Session(engine) as session:
        row = session.exec(
            select(models.VocabularyMaker).where(
                models.VocabularyMaker.canonical_name == whole
            )
        ).one()
        stored_evidence = json.loads(row.evidence_json or "[]")
    assert stored_evidence and stored_evidence[0]["source"] == "container", stored_evidence
    assert _plan_counts()["clear"] == 1, (
        "the stale shortened row is what the rebuild clears"
    )

    result = _rebuild(operation_id="op-stale-shortened")
    assert result["clear"] == 1, result
    assert whole in _names(), "the whole-name container survives the rebuild"
    assert stale not in _names(), "the stale shortened row is gone"

