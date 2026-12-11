"""The `curator-measure` workflow: adoption, the hooks, and the nightly due check.

The pass itself is tested in `test_curator_pass.py`; this file tests the ledger
around it - which request adopts which, that a root request while a sub-scope runs
does NOT adopt, that the post-scan hook is gated and logged-not-raised, and that a
budget-exhausted step continues as a NEW operation on a deterministic key.
"""

import json
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text
from sqlmodel import Session, select

import curator_cache
import db
import library_scan
import operations_runner
import operations_service
import permissions
from db import engine
from migrations import run_migrations
from models import Operation, OperationStep


@pytest.fixture(autouse=True)
def clean_ledger(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "STORAGE", tmp_path / "storage")
    monkeypatch.setattr(library_scan, "STORAGE", tmp_path / "storage")
    (tmp_path / "storage" / "maker").mkdir(parents=True)
    run_migrations(engine)
    with Session(engine) as session:
        session.execute(text("DELETE FROM operation_step"))
        session.execute(text("DELETE FROM operation_lock"))
        session.execute(text("DELETE FROM operation"))
        session.execute(text("DELETE FROM curator_pass_state"))
        session.execute(text("DELETE FROM curator_measure"))
        session.execute(text("DELETE FROM curator_assessment"))
        session.execute(text("DELETE FROM curator_archive"))
        session.commit()
    yield
    with Session(engine) as session:
        for table in ("operation_step", "operation_lock", "operation", "curator_pass_state",
                      "curator_measure", "curator_assessment", "curator_archive"):
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()


def test_the_workflow_is_contribute_and_has_no_undo() -> None:
    assert "curator-measure" in operations_service.WORKFLOWS
    assert operations_service.level_for_workflow("curator-measure") == permissions.CONTRIBUTE
    assert "curator-measure" in operations_service.NO_UNDO_WORKFLOWS


def test_the_planner_refuses_unknown_params_and_a_missing_scope() -> None:
    with Session(engine) as session:
        with pytest.raises(Exception) as excinfo:
            operations_service.build_plan(session, "curator-measure", "", {"nope": 1})
        assert getattr(excinfo.value, "status_code", None) == 400
        with pytest.raises(Exception) as excinfo:
            operations_service.build_plan(session, "curator-measure", "does/not/exist", {})
        assert getattr(excinfo.value, "status_code", None) == 409


def test_a_root_pass_adopts_a_sub_scope_refresh() -> None:
    with Session(engine):
        root, created = operations_service.submit_curator_measure("", reason="post-scan")
        assert created is True

    adopted, created = operations_service.submit_curator_measure("maker/sub", reason="refresh")
    assert created is False
    assert adopted.id == root.id, "a covering root pass answers a sub-scope refresh"


def test_a_root_request_while_a_sub_scope_runs_queues_behind_the_path_lock() -> None:
    with Session(engine) as session:
        sub, created = operations_service.submit_curator_measure("maker", reason="refresh")
        assert created is True

    root, created = operations_service.submit_curator_measure("", reason="post-scan")
    assert created is True, "a sub-scope does not cover the root"
    assert root.id != sub.id
    with Session(engine) as session:
        queued = session.exec(select(Operation).where(Operation.workflow == "curator-measure")).all()
    assert {operation.id for operation in queued} == {sub.id, root.id}


def test_the_post_scan_hook_submits_only_when_the_runner_is_live(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen = []
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    monkeypatch.setattr(
        operations_service, "submit_curator_measure",
        lambda scope, **kwargs: seen.append((scope, kwargs)) or (None, True),
    )

    operations_runner._curator_after_finish("op", "library-scan", "maker", "done")
    assert seen == [("maker", {"reason": "post-scan"})]

    seen.clear()
    monkeypatch.setattr(operations_runner, "should_run", lambda: False)
    operations_runner._curator_after_finish("op", "library-scan", "maker", "done")
    assert seen == []


def test_a_failing_trigger_is_logged_not_raised(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)

    def explode(*_args, **_kwargs):
        raise RuntimeError("ledger busy")

    monkeypatch.setattr(operations_service, "submit_curator_measure", explode)
    operations_runner._curator_after_finish("op", "library-scan", "", "done")


def test_an_exhausted_pass_continues_on_a_deterministic_resume_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with Session(engine) as session:
        operation = Operation(
            workflow="curator-measure",
            target="",
            plan_json="{}",
            plan_digest="digest",
            idempotency_key="curator-measure::first",
            status=operations_service.STATUS_DONE,
            submitted_by="system",
            request_id="-",
            created_at=operations_service.now(),
            finished_at=operations_service.now(),
        )
        session.add(operation)
        session.add(
            OperationStep(
                operation_id=operation.id,
                step_index=0,
                op="curator-measure",
                args_json="{}",
                status=operations_service.STEP_DONE,
                result_json=json.dumps({"exhausted": True, "scope": ""}),
            )
        )
        session.commit()
        operation_id = operation.id
    with Session(engine) as session:
        curator_cache.set_pass_state(
            session,
            "",
            resume_token="maker/deep",
            backlog=["maker/deep"],
            coverage={},
            updated_at=operations_service.now(),
        )
        session.commit()

    seen = []
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    monkeypatch.setattr(
        operations_service, "submit_curator_measure",
        lambda scope, **kwargs: seen.append((scope, kwargs)) or (None, True),
    )
    operations_runner._curator_after_finish(operation_id, "curator-measure", "", "done")
    assert seen == [("", {"reason": "continue", "resume_token": "maker/deep"})]


def test_a_second_nightly_pass_is_a_new_row_not_the_first_forever() -> None:
    """The trigger key is anchored to the pass it follows, not to the reason."""
    with Session(engine) as session:
        first, created = operations_service.submit_curator_measure("", reason="nightly")
        assert created is True
        first_id = first.id
        first.status = operations_service.STATUS_DONE
        first.finished_at = "2026-12-10T00:00:00+00:00"
        session.add(first)
        session.commit()

    second, created = operations_service.submit_curator_measure("", reason="nightly")
    assert created is True, "the first nightly pass must not be the last one ever queued"
    assert second.id != first_id


def test_the_nightly_due_check_is_one_query_over_done_passes() -> None:
    assert operations_service.curator_measure_due(86400) is True

    with Session(engine) as session:
        session.add(
            Operation(
                workflow="curator-measure",
                target="",
                plan_json="{}",
                plan_digest="digest",
                idempotency_key="curator-measure::nightly",
                status=operations_service.STATUS_DONE,
                submitted_by="system",
                request_id="-",
                created_at=operations_service.now(),
                finished_at=operations_service.now(),
            )
        )
        session.commit()
    assert operations_service.curator_measure_due(86400) is False

    old = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    with Session(engine) as session:
        operation = session.exec(select(Operation)).first()
        operation.finished_at = old
        session.add(operation)
        session.commit()
    assert operations_service.curator_measure_due(86400) is True
