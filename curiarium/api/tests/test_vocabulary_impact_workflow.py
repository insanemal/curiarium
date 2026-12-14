"""The `vocabulary-impact` workflow: the ledger, the cursor, the retry and the hooks.

The numbers themselves are proved in `test_placement_vocabulary.py` (the batch against
`_impact_reference()`) and their storage in `test_vocabulary_impact_cache.py`; this file
tests the OPERATION around them - one row per measurement, a cursor that continues
instead of restarting, a moved stamp that chains exactly one retry, a cancel that stops
between chunks, and the three triggers that ask for the refresh at all.

Every run is driven explicitly (`operations_runner.BACKGROUND_ENABLED` is False in
`tests/conftest.py`, and `run_operation` is the same call the pool makes), so a green
here means the ledger did the work, not a background thread nobody watched.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import HTTPException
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
import permissions
import placement_service
import proposal_engine
import vocabulary_service
from db import engine
from migrations import run_migrations
from models import Operation, OperationStep

# Children before parents: `system.maker_id` is a real foreign key, so truncating
# `maker` first fails with `FOREIGN KEY constraint failed` the moment another module
# (or a sibling test) left a system row behind. The order is the truncation order.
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
    """The app with auth off, exactly as `test_operations` runs its door tests."""
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    with TestClient(main.app) as test_client:
        yield test_client


# --- fixtures: a small library with a vocabulary and cached facts -------------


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
    """A small measured library and four vocabulary rows: three makers and one system.

    Three `Print City - <product>` drops in the landing zone are what give a preview a
    NON-ZERO answer: confirming the name proposes moving all three, so the stored
    numbers can be asserted as the 3/3 the batch computes rather than as three zeroes
    that would look the same if nothing were written at all.
    """
    for product in ("Ruins", "Bridge", "Tower"):
        _drop(root, f"import/Print City - {product}")
        _cache(root, f"import/Print City - {product}")
    _drop(root, "import/Kestrel Works - Grid")
    _cache(root, "import/Kestrel Works - Grid")
    with Session(engine) as session:
        for name, status in (
            ("Print City", "suggested"),
            ("Kestrel Works", "suggested"),
            ("MOTH Studios", "rejected"),
        ):
            session.add(
                models.VocabularyMaker(
                    name=name, canonical_name=name, status=status, witness_rows=3,
                )
            )
        session.add(
            models.VocabularySystem(name="Titan Forge", canonical_name="Titan Forge", status="suggested")
        )
        session.commit()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()


def _seed_two_scopes(root: Path) -> None:
    """Two scopes, each holding a measured run, so a scoped trigger can be watched.

    `import/Print City - <product>` is the IN-scope row (`scope="import"`) and
    `zoo/Kestrel Works - <product>` the OUT-of-scope one. THREE drops apiece is what
    gives a preview a non-zero answer (a maker is only proposed from a demonstrated
    run), so a whole-library measurement of `Kestrel Works` is (3 rows, 3 moves) -
    while a batch built from the `import` scope alone has no affected row for it and
    writes (0, 0) under today's stamps.
    """
    for product in ("Ruins", "Bridge", "Tower"):
        _drop(root, f"import/Print City - {product}")
        _cache(root, f"import/Print City - {product}")
        _drop(root, f"zoo/Kestrel Works - {product}")
        _cache(root, f"zoo/Kestrel Works - {product}")
    with Session(engine) as session:
        for name in ("Print City", "Kestrel Works"):
            session.add(
                models.VocabularyMaker(
                    name=name, canonical_name=name, status="suggested", witness_rows=3,
                )
            )
        session.commit()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()


# --- reading helpers ---------------------------------------------------------


def _model(kind: str):
    return models.VocabularyMaker if kind == "maker" else models.VocabularySystem


def _rows(kind: str) -> list[dict]:
    """Every row of one kind as plain dicts, inside the session so nothing is detached."""
    with Session(engine) as session:
        model = _model(kind)
        return [
            {
                "id": int(row.id or 0),
                "name": row.canonical_name,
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
            for row in session.exec(select(model).order_by(model.id)).all()
        ]


def _all_rows() -> list[dict]:
    return _rows("maker") + _rows("system")


def _stamped_names() -> set[str]:
    return {row["name"] for row in _all_rows() if row["impact_as_of"]}


def _impact_numbers() -> dict:
    return {
        (kind, row["name"]): (row["impact_rows"], row["impact_moves"], row["impact_bytes"])
        for kind in ("maker", "system")
        for row in _rows(kind)
    }


def _wipe_ledger() -> None:
    with Session(engine) as session:
        for table in ("operation_step", "operation_lock", "operation"):
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()


def _reset_impact_columns() -> None:
    with Session(engine) as session:
        for table in ("maker", "system"):
            session.execute(
                text(
                    f"UPDATE {table} SET impact_rows = 0, impact_moves = 0, impact_bytes = 0, "
                    "impact_as_of = NULL, impact_vocab_revision = 0, "
                    "impact_system_vocab_revision = 0, impact_rule_stamp = '', "
                    "impact_facts_fingerprint = '', rank_points = 0, rank_stamp = ''"
                )
            )
        session.commit()


def _body(operation_id: str) -> dict:
    with Session(engine) as session:
        operation = session.get(Operation, operation_id)
        steps = list(
            session.exec(
                select(OperationStep)
                .where(OperationStep.operation_id == operation_id)
                .order_by(OperationStep.step_index)
            ).all()
        )
        assert len(steps) == 1, "an impact run is ONE step"
        return {
            "status": operation.status,
            "target": operation.target,
            "idempotency_key": operation.idempotency_key,
            "plan": json.loads(operation.plan_json),
            "steps": [
                {
                    "op": step.op,
                    "status": step.status,
                    "result": json.loads(step.result_json) if step.result_json else None,
                }
                for step in steps
            ],
        }


def _result(operation_id: str) -> dict:
    return _body(operation_id)["steps"][0]["result"] or {}


def _drive(operation_id: str) -> dict:
    """Run the operation the way the worker pool does, then report its body."""
    operations_runner.run_operation(operation_id)
    return _body(operation_id)


def _impact_operations() -> list[dict]:
    with Session(engine) as session:
        rows = session.exec(
            select(Operation)
            .where(Operation.workflow == "vocabulary-impact")
            .order_by(Operation.created_at, Operation.id)
        ).all()
        return [
            {"id": row.id, "key": row.idempotency_key, "target": row.target,
             "plan": json.loads(row.plan_json)}
            for row in rows
        ]


def _submit(cursor: int = 0, retry_depth: int = 0):
    return operations_service.submit_vocabulary_impact("", cursor=cursor, retry_depth=retry_depth)


# --- 1: the registry entry ----------------------------------------------------


def test_the_workflow_is_contribute_and_has_no_undo() -> None:
    assert "vocabulary-impact" in operations_service.WORKFLOWS
    assert operations_service.level_for_workflow("vocabulary-impact") == permissions.CONTRIBUTE
    assert "vocabulary-impact" in operations_service.NO_UNDO_WORKFLOWS, (
        "an undo would have to un-measure a derived number; nothing was destroyed"
    )


def test_the_planner_carries_its_measurement_and_refuses_bad_params(isolated: Path) -> None:
    """One step, the cursor/depth in the args AND the params, the four stamps in the intent."""
    _seed_library(isolated)
    with Session(engine) as session:
        stamps = vocabulary_service.current_stamps(session)
        plan = operations_service.build_plan(
            session, "vocabulary-impact", "", {"cursor": 25, "retry_depth": 0}
        )
    assert [(step["index"], step["op"]) for step in plan.steps] == [(0, "vocabulary-impact")]
    assert plan.steps[0]["args"] == {"cursor": 25, "retry_depth": 0}, (
        "no scope: the run always measures the whole library"
    )
    assert plan.intent["params"] == {"cursor": 25, "retry_depth": 0}
    assert plan.intent["stamps"] == stamps
    assert "bounded chunks" in plan.steps[0]["summary"], "the plan says what the run will do"


@pytest.mark.parametrize(
    "params",
    [
        {"retry_depth": 2},
        {"retry_depth": -1},
        {"retry_depth": 0.5},
        {"cursor": -1},
        {"cursor": "0"},
        {"cursor": True},
        {"nope": 1},
    ],
)
def test_the_planner_refuses_a_second_retry_and_a_bad_cursor(params: dict) -> None:
    """Depth 2 is refused BY NAME, which is what bounds "the stamps moved" to one pass."""
    with Session(engine) as session, pytest.raises(HTTPException) as excinfo:
        operations_service.build_plan(session, "vocabulary-impact", "", params)
    assert excinfo.value.status_code == 400


def test_the_plan_route_serves_the_workflow_through_the_door(client: TestClient) -> None:
    """The generic plan door knows the workflow, and the stamps stay server-side."""
    planned = client.post(
        "/operations/plan", json={"workflow": "vocabulary-impact", "target": "", "params": {}}
    )
    assert planned.status_code == 200, planned.text
    body = planned.json()
    assert body["workflow"] == "vocabulary-impact"
    assert [(step["index"], step["op"]) for step in body["steps"]] == [(0, "vocabulary-impact")]
    assert "stamps" not in body["review"], "the measurement is server-side; the wire drops it"


# --- 2: the run lands the rows ------------------------------------------------


def test_the_run_lands_every_row_with_its_stamps_and_rank(isolated: Path) -> None:
    _seed_library(isolated)
    with Session(engine) as session:
        stamps = vocabulary_service.current_stamps(session)
        rank_stamp = vocabulary_service.signpost_stamp(vocabulary_service.effective_signposts())

    operation, created = _submit()
    assert created is True
    body = _drive(operation.id)
    assert body["status"] == "done", body
    result = body["steps"][0]["result"]
    assert result["exhausted"] is True
    assert result["retry"] is False
    assert result["cursor"] == 4, "every maker row then every system row"
    assert result["computed"] == 4
    assert isinstance(result["seconds"], float)

    rows = _all_rows()
    assert len(rows) == 4
    for row in rows:
        assert row["impact_as_of"], row["name"]
        for key in vocabulary_service.IMPACT_STAMP_KEYS:
            assert row[key] == stamps[key], (row["name"], key)
        assert row["rank_stamp"] == rank_stamp
        assert row["rank_points"] == vocabulary_service.rank_points_for(row["name"])

    print_city = next(row for row in _rows("maker") if row["name"] == "Print City")
    assert (print_city["impact_rows"], print_city["impact_moves"]) == (3, 3), (
        "the stored number is the batch's: confirming Print City moves its three drops"
    )


def test_a_second_invocation_continues_from_its_cursor(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The cursor is an offset into the work list, not a resume hint: nothing repeats."""
    _seed_library(isolated)
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 2)
    monkeypatch.setattr(operations_service, "IMPACT_STEP_BUDGET_SECONDS", 0.0)

    first, _created = _submit()
    _drive(first.id)
    result = _result(first.id)
    assert result["exhausted"] is False
    assert result["cursor"] == 2
    assert len(_stamped_names()) == 2, "one chunk, and only one"

    second, created = _submit(cursor=result["cursor"])
    assert created is True
    assert second.id != first.id
    _drive(second.id)
    final = _result(second.id)
    assert final["exhausted"] is True
    assert final["cursor"] == 4
    assert len(_stamped_names()) == 4


def test_a_chunked_run_stores_the_same_numbers_as_one_run(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The chunk boundary is an implementation detail, never a different answer."""
    _seed_library(isolated)
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 1)
    monkeypatch.setattr(operations_service, "IMPACT_STEP_BUDGET_SECONDS", 0.0)
    cursor = 0
    for _ in range(10):
        operation, _created = _submit(cursor=cursor)
        _drive(operation.id)
        result = _result(operation.id)
        cursor = result["cursor"]
        if result["exhausted"]:
            break
    assert cursor == 4
    chunked = _impact_numbers()
    assert len(chunked) == 4

    # A clean LEDGER as well as clean columns: the same measurement at the same cursor
    # is deliberately one row, so a deliberate second run has to be a new operation -
    # deleting the test's own rows is what a fresh install's second run looks like.
    _wipe_ledger()
    _reset_impact_columns()
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 25)
    monkeypatch.setattr(operations_service, "IMPACT_STEP_BUDGET_SECONDS", 60.0)
    operation, _created = _submit()
    _drive(operation.id)
    assert _result(operation.id)["exhausted"] is True
    assert _impact_numbers() == chunked


# --- 3: the retry and the continuation ---------------------------------------


def test_a_stamp_move_mid_run_chains_exactly_one_retry(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A vocabulary write during the run is DETECTED, reported, and retried once."""
    _seed_library(isolated)
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 2)
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)

    real = vocabulary_service.record_impact
    moved = {"done": False}

    def move_after_first_write(session, kind, name, entry, stamps, signposts=None):
        written = real(session, kind, name, entry, stamps, signposts=signposts)
        if not moved["done"]:
            moved["done"] = True
            session.add(
                models.VocabularyMaker(
                    name="Late Arrival", canonical_name="Late Arrival", status="suggested"
                )
            )
            curator_cache.invalidate_vocab_revision()
        return written

    monkeypatch.setattr(vocabulary_service, "record_impact", move_after_first_write)

    first, created = _submit()
    assert created is True
    _drive(first.id)
    result = _result(first.id)
    assert result["exhausted"] is True
    assert result["retry"] is True, "the stamps read at the end differ from the ones captured"

    operations = _impact_operations()
    assert len(operations) == 2, "the retry is a NEW row, not the finished first pass"
    retry = next(entry for entry in operations if entry["id"] != first.id)
    assert retry["plan"]["intent"]["params"] == {"cursor": 0, "retry_depth": 1}
    assert retry["key"] != first.idempotency_key

    _drive(retry["id"])
    assert _result(retry["id"])["retry"] is False, "one retry, then it is reported"
    assert len(_impact_operations()) == 2, "depth 2 is never submitted: the planner refuses it"
    with pytest.raises(HTTPException) as excinfo:
        _submit(cursor=0, retry_depth=2)
    assert excinfo.value.status_code == 400


def test_the_continuation_hook_submits_the_next_cursor(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed_library(isolated)
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 2)
    monkeypatch.setattr(operations_service, "IMPACT_STEP_BUDGET_SECONDS", 0.0)
    first, _created = _submit()
    _drive(first.id)
    assert _result(first.id)["exhausted"] is False

    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    operations_runner._curator_after_finish(first.id, "vocabulary-impact", "", "done")

    operations = _impact_operations()
    assert len(operations) == 2
    child = next(entry for entry in operations if entry["id"] != first.id)
    assert child["plan"]["intent"]["params"] == {"cursor": 2, "retry_depth": 0}


def test_a_finished_run_asks_for_nothing_more(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed_library(isolated)
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    first, _created = _submit()
    _drive(first.id)
    assert _result(first.id)["exhausted"] is True
    assert _result(first.id)["retry"] is False
    assert len(_impact_operations()) == 1


# --- 4: cancellation ----------------------------------------------------------


def test_cancellation_stops_the_run_between_chunks(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The chunk is the cancel granularity: the chunk in flight commits, then it stops."""
    _seed_library(isolated)
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 1)
    seen = {"checks": 0}

    def cancel_after_the_first_chunk(operation_id: str) -> bool:
        seen["checks"] += 1
        return seen["checks"] > 1

    monkeypatch.setattr(operations_runner, "_cancelled", cancel_after_the_first_chunk)

    operation, _created = _submit()
    _drive(operation.id)
    result = _result(operation.id)
    assert result["exhausted"] is False
    assert result["cursor"] == 2, "the first chunk ran, the second was the last one started"
    assert len(_stamped_names()) == result["cursor"]


# --- 5: idempotency and adoption ---------------------------------------------


def test_only_an_initial_submit_of_the_same_measurement_adopts(isolated: Path) -> None:
    _seed_library(isolated)
    first, created = _submit()
    assert created is True

    same, created = _submit()
    assert created is False, "the in-flight run measures exactly what this trigger would"
    assert same.idempotency_key == first.idempotency_key

    with Session(engine) as session:
        session.add(
            models.VocabularyMaker(name="Kestrel Grid", canonical_name="Kestrel Grid", status="suggested")
        )
        session.commit()
    curator_cache.invalidate_vocab_revision()

    moved, created = _submit()
    assert created is True, "a moved stamp is a different measurement, never an adoption"
    assert moved.idempotency_key != first.idempotency_key

    continuation, created = _submit(cursor=2)
    assert created is True, "a continuation is the next step of a run, never an adoption"
    assert continuation.idempotency_key not in {first.idempotency_key, moved.idempotency_key}


def test_a_cancelled_delivery_never_answers_the_next_trigger(isolated: Path) -> None:
    """The operator's own cancel must not kill the refresh for the rest of the era.

    An initial submit's key is deterministic in the era (`:0:<tag>`), so a CANCELLED
    row under it would answer every later trigger with `created=False`: nothing raises,
    nothing logs, the refresh never runs again and the banner keeps telling the
    operator to press a button that does nothing. The next attempt takes a distinct key
    for the SAME measurement instead.
    """
    _seed_library(isolated)
    dead, created = _submit()
    assert created is True
    with Session(engine) as session:
        row = session.get(Operation, dead.id)
        row.status = operations_service.STATUS_CANCELLED
        row.finished_at = operations_service.now()
        session.add(row)
        session.commit()

    fresh, created = _submit()
    print(
        f"cancelled row {dead.id} owns {dead.idempotency_key!r}; next submit -> "
        f"created={created} id={fresh.id} key={fresh.idempotency_key!r}"
    )
    assert created is True, "a cancelled row is not a measurement; it must not be adopted"
    assert fresh.id != dead.id, "the dead row is NOT the answer"
    assert fresh.idempotency_key == f"{dead.idempotency_key}:attempt1"

    # The attempt row is the era's answer now: the in-flight adoption rule is
    # untouched, so a second trigger of the same measurement still coalesces.
    again, created = _submit()
    assert created is False
    assert again.id == fresh.id


def test_a_failed_delivery_never_answers_the_next_trigger(isolated: Path) -> None:
    """A restart during the ~19 s refresh must not kill it for the rest of the era.

    The real seam, not a hand-set status: the process dies INSIDE the step, so
    `resume_on_startup` -> `_fail_interrupted` leaves the era's key on a FAILED row.
    Same `created=False` trap as a cancel, same attempt key out of it.
    """
    _seed_library(isolated)
    dead, created = _submit()
    assert created is True
    with Session(engine) as session:
        row = session.get(Operation, dead.id)
        row.status = operations_service.STATUS_RUNNING
        row.started_at = operations_service.now()
        session.add(row)
        step = session.exec(
            select(OperationStep).where(OperationStep.operation_id == dead.id)
        ).one()
        step.status = operations_service.STEP_RUNNING
        step.started_at = operations_service.now()
        session.add(step)
        session.commit()

    # `should_run()` is False in tests, so the repair FAILS the interrupted step and
    # never re-runs it: exactly the row a restart leaves behind.
    assert operations_runner.should_run() is False
    operations_runner.resume_on_startup()
    assert _body(dead.id)["status"] == operations_service.STATUS_FAILED

    fresh, created = _submit()
    print(
        f"failed row {dead.id} owns {dead.idempotency_key!r}; next submit -> "
        f"created={created} id={fresh.id} key={fresh.idempotency_key!r}"
    )
    assert created is True, "a failed row is not a measurement; it must not be adopted"
    assert fresh.id != dead.id, "the dead row is NOT the answer"
    assert fresh.idempotency_key == f"{dead.idempotency_key}:attempt1"


def _cancel(operation_id: str) -> None:
    """The operator's own click, as the ledger sees it: CANCELLED before it runs."""
    with Session(engine) as session:
        row = session.get(Operation, operation_id)
        row.status = operations_service.STATUS_CANCELLED
        row.finished_at = operations_service.now()
        session.add(row)
        session.commit()


def _fail_via_restart(operation_id: str) -> None:
    """`resume_on_startup` -> `_fail_interrupted`: the row a crash mid-step leaves."""
    with Session(engine) as session:
        row = session.get(Operation, operation_id)
        row.status = operations_service.STATUS_RUNNING
        row.started_at = operations_service.now()
        session.add(row)
        step = session.exec(
            select(OperationStep).where(OperationStep.operation_id == operation_id)
        ).one()
        step.status = operations_service.STEP_RUNNING
        step.started_at = operations_service.now()
        session.add(step)
        session.commit()
    assert operations_runner.should_run() is False
    operations_runner.resume_on_startup()
    assert _body(operation_id)["status"] == operations_service.STATUS_FAILED


def _drive_to_the_end(operation_id: str, monkeypatch: pytest.MonkeyPatch) -> None:
    """Lift the chunk budget so one invocation measures whatever the cursor has left."""
    monkeypatch.setattr(operations_service, "IMPACT_STEP_BUDGET_SECONDS", 600.0)
    _drive(operation_id)
    result = _result(operation_id)
    assert result["exhausted"] is True, result


def test_a_partial_done_delivery_never_answers_the_next_trigger(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A chunk-budget stop is DONE, but the era is not measured: it must run again.

    The row under `:0:<tag>` says DONE with `exhausted: false`, and the unmeasured tail
    lives in a separately keyed continuation row this test never submits. Before the
    fix that DONE row answered every later trigger with `created=False`: the tail was
    never measured and nothing raised or logged.
    """
    _seed_library(isolated)
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 2)
    monkeypatch.setattr(operations_service, "IMPACT_STEP_BUDGET_SECONDS", 0.0)

    partial, created = _submit()
    assert created is True
    body = _drive(partial.id)
    assert body["status"] == operations_service.STATUS_DONE, "a budget stop is DONE"
    assert body["steps"][0]["result"]["exhausted"] is False
    unmeasured = {"MOTH Studios", "Titan Forge"}
    assert _stamped_names().isdisjoint(unmeasured), "the tail was never measured"

    fresh, created = _submit()
    print(
        f"partial DONE row {partial.id} owns {partial.idempotency_key!r}; next submit -> "
        f"created={created} id={fresh.id} key={fresh.idempotency_key!r}"
    )
    assert created is True, "a DONE row that measured part of the list is not the answer"
    assert fresh.id != partial.id
    assert fresh.idempotency_key == f"{partial.idempotency_key}:attempt1"

    _drive_to_the_end(fresh.id, monkeypatch)
    stamped = _stamped_names()
    tail = sorted(name for name in unmeasured if name in stamped)
    print(f"previously unmeasured rows now stamped: {tail}")
    assert set(tail) == unmeasured, "driving the new delivery stamps the tail it skipped"


def test_a_cancelled_continuation_still_lets_a_fresh_trigger_finish_the_library(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A cancelled cursor row must not keep the tail unmeasured for the rest of the era."""
    _seed_library(isolated)
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 2)
    monkeypatch.setattr(operations_service, "IMPACT_STEP_BUDGET_SECONDS", 0.0)

    partial, _created = _submit()
    _drive(partial.id)
    result = _result(partial.id)
    assert result["exhausted"] is False

    continuation, created = _submit(cursor=result["cursor"])
    assert created is True
    _cancel(continuation.id)

    fresh, created = _submit()
    print(
        f"cancelled continuation {continuation.idempotency_key!r}; next trigger -> "
        f"created={created} key={fresh.idempotency_key!r}"
    )
    assert created is True, "a cancelled continuation is not this era's answer"
    assert fresh.idempotency_key == f"{partial.idempotency_key}:attempt1"

    _drive_to_the_end(fresh.id, monkeypatch)
    assert _stamped_names() == {row["name"] for row in _all_rows()}


def test_a_failed_continuation_still_lets_a_fresh_trigger_finish_the_library(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The `_fail_interrupted` seam on a continuation: same trap, same way out."""
    _seed_library(isolated)
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 2)
    monkeypatch.setattr(operations_service, "IMPACT_STEP_BUDGET_SECONDS", 0.0)

    partial, _created = _submit()
    _drive(partial.id)
    result = _result(partial.id)
    assert result["exhausted"] is False

    continuation, created = _submit(cursor=result["cursor"])
    assert created is True
    _fail_via_restart(continuation.id)

    fresh, created = _submit()
    print(
        f"failed continuation {continuation.idempotency_key!r}; next trigger -> "
        f"created={created} key={fresh.idempotency_key!r}"
    )
    assert created is True, "a failed continuation is not this era's answer"
    assert fresh.idempotency_key == f"{partial.idempotency_key}:attempt1"

    _drive_to_the_end(fresh.id, monkeypatch)
    assert _stamped_names() == {row["name"] for row in _all_rows()}


def test_a_complete_done_delivery_still_answers_the_next_trigger(isolated: Path) -> None:
    """The era IS satisfied by a DONE row whose step measured every row: do not regress."""
    _seed_library(isolated)
    first, created = _submit()
    assert created is True
    _drive(first.id)
    assert _result(first.id)["exhausted"] is True

    again, created = _submit()
    print(f"complete DONE row {first.idempotency_key!r}; next submit -> created={created}")
    assert created is False, "a complete DONE row is this era's answer"
    assert again.id == first.id
    assert again.idempotency_key == first.idempotency_key


def test_two_partial_done_deliveries_do_not_wedge_the_next_attempt(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An attempt key that is only a partial is SKIPPED by the walk, like the base key."""
    _seed_library(isolated)
    monkeypatch.setattr(operations_service, "IMPACT_CHUNK_ROWS", 2)
    monkeypatch.setattr(operations_service, "IMPACT_STEP_BUDGET_SECONDS", 0.0)

    partial, _created = _submit()
    _drive(partial.id)
    assert _result(partial.id)["exhausted"] is False

    second, created = _submit()
    assert created is True
    assert second.idempotency_key == f"{partial.idempotency_key}:attempt1"
    _drive(second.id)
    assert _body(second.id)["status"] == operations_service.STATUS_DONE
    assert _result(second.id)["exhausted"] is False

    third, created = _submit()
    print(
        f"two partial rows {partial.idempotency_key!r} / {second.idempotency_key!r}; "
        f"next submit -> created={created} key={third.idempotency_key!r}"
    )
    assert created is True, "a partial attempt key is skipped exactly like the base key"
    assert third.idempotency_key == f"{partial.idempotency_key}:attempt2"

    _drive_to_the_end(third.id, monkeypatch)
    assert _stamped_names() == {row["name"] for row in _all_rows()}


# --- 6: the three triggers ----------------------------------------------------


def test_a_suggestion_run_submits_a_whole_library_refresh_for_its_scope(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A scoped suggestion run asks for a WHOLE-LIBRARY refresh, and the two coalesce.

    The number a queue row shows is a library-wide fact, so the trigger's scope is
    narration only: the operation's target is `''` whether the run read one folder or
    the whole tree, which is also what makes the two triggers one row instead of two
    passes over the same rows.
    """
    _seed_library(isolated)
    monkeypatch.setattr(vocabulary_service, "suggest", lambda *a, **k: {"suggested": 0, "revision": "x"})

    monkeypatch.setattr(operations_runner, "should_run", lambda: False)
    operations_runner._vocabulary_suggest("op", 0, {"scope": ""})
    assert _impact_operations() == [], "should_run() gates the chain, so tests stay explicit"

    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    operations_runner._vocabulary_suggest("op", 0, {"scope": ""})
    operations = _impact_operations()
    assert len(operations) == 1
    assert operations[0]["target"] == ""
    assert operations[0]["plan"]["intent"]["params"] == {"cursor": 0, "retry_depth": 0}

    # A DIFFERENT scope on the same measurement adopts the row already in flight: the
    # target is normalised to `''` for both, so the key and the plan digest agree.
    operations_runner._vocabulary_suggest("op2", 0, {"scope": "import"})
    coalesced = _impact_operations()
    assert len(coalesced) == 1, "a scoped trigger is not a second whole-library pass"
    assert coalesced[0]["target"] == ""


def test_the_decision_and_undo_triggers_ask_for_the_whole_library(
    isolated: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A decision moves the vocabulary itself, so no scope is a narrower answer."""
    from routers import curator as curator_router

    _seed_library(isolated)
    monkeypatch.setattr(operations_runner, "should_run", lambda: False)
    curator_router._refresh_impact("", "decision")
    assert _impact_operations() == []

    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    curator_router._refresh_impact("", "decision")
    operations = _impact_operations()
    assert len(operations) == 1
    assert operations[0]["target"] == ""

    def explode(*_args, **_kwargs):
        raise RuntimeError("ledger busy")

    monkeypatch.setattr(operations_service, "submit_vocabulary_impact", explode)
    # The trigger is best-effort: the write that committed is the record, so a busy
    # ledger is logged and never turned into a 500 the operator retries.
    curator_router._refresh_impact("", "undo")


# --- 7: the stored number is a LIBRARY-WIDE fact ------------------------------


def test_a_scoped_run_stores_the_whole_library_number_for_a_row_outside_it(
    isolated: Path,
) -> None:
    """A scoped trigger writes the number an unscoped run writes - the SAME number.

    The queue is library-wide and `impact()`'s `scope` always meant "the rows
    considered", not "rows to store", so the refresh builds its batch unscoped. The
    proof is the OUT-of-scope row's stored triple: measured from the whole library it
    is (3 rows, 3 moves) - the drops under `zoo/` that confirming `Kestrel Works` would
    move - and a batch built from the `import` scope alone computes an empty affected
    set and writes (0, 0) under today's stamps.

    Mutation: pass the trigger's scope into `prepare_impact` and the assertion below
    reads `(0, 0, ...)`, served as current, sorted by, and closed into the envelope.
    """
    _seed_two_scopes(isolated)

    scoped, created = operations_service.submit_vocabulary_impact("import")
    assert created is True
    operations_runner.run_operation(scoped.id)
    scoped_numbers = _impact_numbers()
    outside = ("maker", "Kestrel Works")
    assert scoped_numbers[outside][:2] == (3, 3), (
        "the out-of-scope row is measured against the WHOLE library, not the scope's rows"
    )

    # The same world, a fresh ledger and clean columns: only the trigger differs.
    _wipe_ledger()
    _reset_impact_columns()
    unscoped, created = operations_service.submit_vocabulary_impact("")
    assert created is True
    operations_runner.run_operation(unscoped.id)

    assert _impact_numbers() == scoped_numbers, (
        "a scoped trigger and an unscoped one measure the same library-wide numbers"
    )


def test_a_scoped_trigger_plans_a_whole_library_operation(isolated: Path) -> None:
    """The operation, its intent and its step args all speak of the WHOLE library.

    The trigger's scope rides the call for narration and is validated, then dropped:
    two triggers that read different folders are one operation, one key and one pass.
    """
    _seed_library(isolated)

    first, created = operations_service.submit_vocabulary_impact("import")
    assert created is True
    body = _body(first.id)
    assert body["target"] == "", "the target is normalised, never the trigger's scope"
    assert body["plan"]["intent"]["target"] == ""
    assert body["plan"]["steps"][0]["args"] == {"cursor": 0, "retry_depth": 0}, (
        "no `scope` rides the step: the run has only one scope to read"
    )
    assert first.idempotency_key.startswith("vocabulary-impact::"), (
        "the key's target segment is empty, so every trigger scope shares it"
    )

    second, created = operations_service.submit_vocabulary_impact("zoo")
    assert created is False, "a different trigger scope is the SAME whole-library measurement"
    assert second.id == first.id
    assert second.idempotency_key == first.idempotency_key
    assert len(_impact_operations()) == 1, "one operation, not two passes over the same rows"


# --- 8: the proposals panel computes NOTHING -------------------------------


def _seed_moth_pair(root: Path) -> None:
    """Two spellings of one name, three one-level drops each, both rows `suggested`.

    Six cached drops is what makes the pinned number 6 rather than a zero that would
    look the same if nothing had been measured at all.
    """
    for spelling in ("Moth Studio", "MOTH Studios"):
        for product in ("Ruins", "Bridge", "Tower"):
            _drop(root, f"import/{spelling} - {product}")
            _cache(root, f"import/{spelling} - {product}")
    with Session(engine) as session:
        for name in ("Moth Studio", "MOTH Studios"):
            session.add(
                models.VocabularyMaker(
                    name=name, canonical_name=name, status="suggested", witness_rows=3,
                )
            )
        session.commit()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()


def test_the_proposals_panel_computes_nothing_and_serves_the_stored_numbers(
    isolated: Path, monkeypatch: pytest.MonkeyPatch, client: TestClient
) -> None:
    """Mf-gbur SUPERSEDES the one-batch shape: the batch is gone from the read path.

    `vocabulary-impact` is the only thing that ever measures, and it stores each name's
    preview on its row. The panel then opens with `prepare_impact` armed to raise and
    still answers the pinned 6/6 - three cached drops per spelling, one level each -
    because both numbers were already in the rows. `would_move_as_of` is the earliest
    moment the pair was measured and `would_move_stale` is False while the four stamps
    still hold.

    Mutation: let any per-pair measurement back onto the read path and the calls count
    below is 1 instead of 0; return a different pair of rows and the pinned numbers go
    to zero.
    """
    _seed_moth_pair(isolated)

    operation, created = _submit()
    assert created is True
    _drive(operation.id)

    calls: list[str] = []

    def refuse(*_args, **_kwargs):
        calls.append("prepare_impact")
        raise AssertionError("the proposals read path called placement_service.prepare_impact")

    monkeypatch.setattr(placement_service, "prepare_impact", refuse)

    response = client.get("/curator/vocabulary/proposals")
    assert response.status_code == 200, response.text
    pairs = response.json()["pairs"]
    assert len(pairs) == 1
    assert pairs[0]["would_move"] == 6, "three cached drops per spelling, one level each"
    assert pairs[0]["would_move_rows"] == 6
    assert pairs[0]["would_move_as_of"] is not None
    assert pairs[0]["would_move_stale"] is False
    assert calls == [], "the batch is gone entirely: nothing measures on the read path"


def test_a_cold_panel_answers_an_honest_unknown_not_a_zero_claim(
    isolated: Path, client: TestClient
) -> None:
    """A pair whose rows exist and whose impact was never stored is PINNED as unknown.

    `_reset_impact_columns()` is exactly what a migrated install looks like on its
    first read, because migration 23 ships no backfill. The panel answers `0`/`0` with
    `would_move_as_of` null and `would_move_stale` True: it says it does not know what
    a merge would move, which is a different sentence from "it moves nothing".

    Mutation: serve the integers alone and a never-measured pair reads as a measured
    zero - the bug this ticket deletes.
    """
    _seed_moth_pair(isolated)
    _reset_impact_columns()

    response = client.get("/curator/vocabulary/proposals")
    assert response.status_code == 200, response.text
    pairs = response.json()["pairs"]
    assert len(pairs) == 1
    assert pairs[0]["would_move"] == 0
    assert pairs[0]["would_move_rows"] == 0
    assert pairs[0]["would_move_as_of"] is None, "never measured, so it cannot be dated"
    assert pairs[0]["would_move_stale"] is True, "unmeasured is stale by definition"
