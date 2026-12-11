"""The Curator's two routes: the status payload and the scoped Refresh.

The permission sweeps cover who may call them; this file covers what they answer -
the engine triple as separate facts, the honest coverage, and a Refresh that
resolves to one operation (adopting a covering pass rather than starting a second).
"""

from pathlib import Path

import pytest
from fastapi import Response
from sqlalchemy import text
from sqlmodel import Session, select

import curator_cache
import db
import library_scan
import operations_service
import permissions
import proposal_engine
from db import engine
from migrations import run_migrations
from models import Operation
from routers import curator as curator_router
from schemas import CuratorMeasureRequest


@pytest.fixture(autouse=True)
def isolated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    storage = tmp_path / "storage"
    (storage / "maker").mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    run_migrations(engine)
    with Session(engine) as session:
        for table in ("operation_step", "operation_lock", "operation", "curator_pass_state",
                      "curator_measure", "curator_assessment", "curator_archive"):
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()
    yield storage
    with Session(engine) as session:
        for table in ("operation_step", "operation_lock", "operation", "curator_pass_state",
                      "curator_measure", "curator_assessment", "curator_archive"):
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()


def test_both_routes_declare_the_matrix_level() -> None:
    matrix = permissions.ROUTE_PERMISSIONS
    assert matrix[("GET", "/curator/status")] == permissions.READ
    assert matrix[("POST", "/curator/measure")] == permissions.CONTRIBUTE
    declared = {
        (method, route.path): permissions.declared_levels(route)
        for route in curator_router.router.routes
        for method in route.methods
    }
    assert declared[("GET", "/curator/status")] == [permissions.READ]
    assert declared[("POST", "/curator/measure")] == [permissions.CONTRIBUTE]


def test_status_reports_the_engine_triple_separately_from_the_product_version() -> None:
    with Session(engine) as session:
        curator_cache.set_pass_state(
            session,
            "",
            resume_token=None,
            backlog=[],
            coverage={"archives_total": 2, "opened": 1, "message": "1 of 2 archive(s) peeked"},
            updated_at=operations_service.now(),
        )
        session.commit()

    # The revision is REAL (`Mf-im8f`), not the 0 stub it used to serve: it is the
    # sha256 of this library's vocabulary rows, so compare against a freshly read
    # one rather than a literal.
    curator_cache.invalidate_vocab_revision()
    expected_revision = curator_cache.vocab_revision()
    assert expected_revision > 0, "a real vocabulary revision is a positive digest prefix"

    status = curator_router.curator_status(_=None)

    assert status["curator_version"] == proposal_engine.CURATOR_VERSION
    assert status["doc_reader_version"] == proposal_engine.DOC_READER_VERSION
    assert status["rule_set_stamp"] == proposal_engine.RULE_SET_STAMP
    assert status["vocab_revision"] == expected_revision
    assert status["coverage"]["opened"] == 1
    assert status["pass_seconds"] > 0
    assert status["last_operation_id"] is None


def test_a_refresh_enqueues_one_operation_and_a_scoped_retry_adopts_it() -> None:
    first = curator_router.curator_measure(CuratorMeasureRequest(path=""), Response(), _=None)
    assert first["adopted"] is False
    assert first["scope"] == ""

    second = curator_router.curator_measure(CuratorMeasureRequest(path="maker"), Response(), _=None)
    assert second["adopted"] is True
    assert second["operation_id"] == first["operation_id"]

    with Session(engine) as session:
        rows = session.exec(select(Operation).where(Operation.workflow == "curator-measure")).all()
    assert len(rows) == 1


def test_a_refresh_outside_the_library_is_a_409() -> None:
    with pytest.raises(Exception) as excinfo:
        curator_router.curator_measure(CuratorMeasureRequest(path="../escape"), Response(), _=None)
    assert getattr(excinfo.value, "status_code", None) == 409
