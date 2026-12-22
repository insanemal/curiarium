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

import config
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
    # Mf-lgfm: a finished scan offered an Undo that always answered 409.
    assert operations_service.undo_state_after("library-scan", 1) == operations_service.UNDO_NONE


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


# --- automatic vocabulary suggestions after a final pass (Mf-hjl5) ------------


def _vocabulary_suggestion_operations() -> list[Operation]:
    with Session(engine) as session:
        return list(session.exec(
            select(Operation).where(Operation.workflow == "vocabulary-suggest")
        ))


def _deliver_curator_result(
    operation_id: str,
    *,
    exhausted: bool = False,
    status: str = operations_service.STATUS_DONE,
) -> None:
    """Put a triggered pass at its terminal delivery boundary without running a walk."""
    with Session(engine) as session:
        operation = session.get(Operation, operation_id)
        step = session.exec(
            select(OperationStep).where(OperationStep.operation_id == operation_id)
        ).one()
        operation.status = status
        operation.finished_at = operations_service.now()
        step.status = operations_service.STEP_DONE
        step.result_json = json.dumps({"exhausted": exhausted, "scope": operation.target})
        session.add(operation)
        session.add(step)
        session.commit()


def _only_curator_pass() -> Operation:
    with Session(engine) as session:
        return session.exec(
            select(Operation).where(Operation.workflow == "curator-measure")
        ).one()


def test_post_scan_final_curator_completion_submits_one_same_scope_suggestion(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    operations_runner._curator_after_finish("scan-post", "library-scan", "maker", "done")
    curator = _only_curator_pass()
    assert "post-scan" in curator.idempotency_key
    _deliver_curator_result(curator.id)

    operations_runner._curator_after_finish(curator.id, "curator-measure", "maker", "done")
    # A repeated terminal delivery is the same trigger, not another intentional run.
    operations_runner._curator_after_finish(curator.id, "curator-measure", "maker", "done")

    suggestions = _vocabulary_suggestion_operations()
    assert len(suggestions) == 1
    assert suggestions[0].target == "maker"
    assert suggestions[0].submitted_by == "system"


def test_nightly_final_curator_completion_submits_one_same_scope_suggestion(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    monkeypatch.setattr(operations_runner, "_next_nightly_check", 0.0)
    monkeypatch.setattr(config, "CURATOR_NIGHTLY_INTERVAL_SECONDS", 86400)
    monkeypatch.setattr(config, "CURATOR_PASS_SCOPES", ("maker",))
    operations_runner._maybe_submit_nightly_curator()
    curator = _only_curator_pass()
    assert "nightly" in curator.idempotency_key
    _deliver_curator_result(curator.id)

    operations_runner._curator_after_finish(curator.id, "curator-measure", "maker", "done")

    suggestions = _vocabulary_suggestion_operations()
    assert len(suggestions) == 1
    assert suggestions[0].target == "maker"


def test_an_exhausted_curator_pass_has_only_a_continuation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    curator, created = operations_service.submit_curator_measure("maker", reason="nightly")
    assert created is True
    with Session(engine) as session:
        curator_cache.set_pass_state(
            session,
            "maker",
            resume_token="maker/deep",
            backlog=["maker/deep"],
            coverage={},
            updated_at=operations_service.now(),
        )
        session.commit()
    _deliver_curator_result(curator.id, exhausted=True)
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)

    operations_runner._curator_after_finish(curator.id, "curator-measure", "maker", "done")
    operations_runner._curator_after_finish(curator.id, "curator-measure", "maker", "done")

    with Session(engine) as session:
        passes = list(session.exec(
            select(Operation).where(Operation.workflow == "curator-measure")
        ))
    continuations = [operation for operation in passes if operation.id != curator.id]
    assert len(continuations) == 1
    assert "maker/deep" in continuations[0].idempotency_key
    assert _vocabulary_suggestion_operations() == []


@pytest.mark.parametrize(
    "status",
    [operations_service.STATUS_FAILED, operations_service.STATUS_CANCELLED],
)
def test_an_unsuccessful_curator_pass_never_submits_suggestions(
    status: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    curator, created = operations_service.submit_curator_measure("maker", reason="nightly")
    assert created is True
    _deliver_curator_result(curator.id, status=status)
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)

    operations_runner._curator_after_finish(curator.id, "curator-measure", "maker", status)

    assert _vocabulary_suggestion_operations() == []


def test_a_failed_automatic_suggestion_hook_is_logged_without_damaging_the_pass(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    curator, created = operations_service.submit_curator_measure("maker", reason="nightly")
    assert created is True
    _deliver_curator_result(curator.id)
    monkeypatch.setattr(operations_runner, "should_run", lambda: True)
    original_insert = operations_service.insert_operation

    def fail_suggestion_insert(session, plan, *args, **kwargs):
        if plan.intent["workflow"] == "vocabulary-suggest":
            raise RuntimeError("suggestion ledger busy")
        return original_insert(session, plan, *args, **kwargs)

    monkeypatch.setattr(operations_service, "insert_operation", fail_suggestion_insert)
    caplog.set_level("ERROR")
    caplog.clear()
    operations_runner._curator_after_finish(curator.id, "curator-measure", "maker", "done")

    assert caplog.records, "a failed automatic suggestion submission must be logged"
    with Session(engine) as session:
        finished = session.get(Operation, curator.id)
        step = session.exec(
            select(OperationStep).where(OperationStep.operation_id == curator.id)
        ).one()
        assert finished.status == operations_service.STATUS_DONE
        assert json.loads(step.result_json) == {"exhausted": False, "scope": "maker"}
    assert _vocabulary_suggestion_operations() == []
