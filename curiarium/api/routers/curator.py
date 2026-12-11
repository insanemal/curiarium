"""The Curator's resident status and the scoped Refresh (Mf-nogz).

The queue reads the CACHE; this router is the two controls a person needs beside
it: what engine is answering (`GET /curator/status`) and "measure this scope now"
(`POST /curator/measure`). A Refresh is an OPERATION, never a bespoke thread: it
goes through the same ledger, path lock, cancel and resume machinery as every
other workflow, and a second request for a scoped subtree adopts the covering
pass that is already running.
"""

import json
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlmodel import Session, select

import config
import curator_cache
import library_scan
import operations_service
import proposal_engine
from auth import AuthContext
from db import engine
from models import Operation, OperationStep
from permissions import require_contribute, require_read
from schemas import CuratorMeasureRequest, CuratorMeasureResponse, CuratorStatusOut

router = APIRouter()


@router.get("/curator/status", response_model=CuratorStatusOut)
def curator_status(_: Optional[AuthContext] = Depends(require_read)):
    """The running engine's triple and the resident pass's last cost and coverage.

    Reads the database only. The Settings footer shows these beside the product
    version as SEPARATE facts, which is why the engine triple is served here and
    not from `/health`.
    """
    coverage = {}
    last_cost = None
    last_operation_id = None
    last_finished_at = None
    with Session(engine) as session:
        latest = session.exec(
            select(Operation)
            .where(Operation.workflow == "curator-measure")
            .order_by(Operation.created_at.desc(), Operation.id.desc())
        ).first()
        if latest is not None:
            last_operation_id = latest.id
            last_finished_at = latest.finished_at
            step = session.exec(
                select(OperationStep)
                .where(OperationStep.operation_id == latest.id)
                .order_by(OperationStep.step_index)
            ).first()
            if step is not None and step.result_json:
                try:
                    parsed = json.loads(step.result_json)
                except (TypeError, ValueError):
                    parsed = None
                if isinstance(parsed, dict):
                    last_cost = parsed
        state = curator_cache.get_pass_state(session, (latest.target if latest else "") or "")
        if state is not None:
            try:
                coverage = json.loads(state.get("coverage_json") or "{}")
            except (TypeError, ValueError):
                coverage = {}
    return {
        "curator_version": int(proposal_engine.CURATOR_VERSION),
        "doc_reader_version": int(proposal_engine.DOC_READER_VERSION),
        "rule_set_stamp": str(proposal_engine.RULE_SET_STAMP),
        "vocab_revision": int(curator_cache.vocab_revision()),
        "pass_seconds": int(config.CURATOR_PASS_SECONDS),
        "pass_archives": int(config.CURATOR_PASS_ARCHIVES),
        "pass_peek_bytes": int(config.CURATOR_PASS_PEEK_BYTES),
        "scopes": list(config.CURATOR_PASS_SCOPES),
        "nightly_interval_seconds": int(config.CURATOR_NIGHTLY_INTERVAL_SECONDS),
        "post_scan_enabled": bool(config.CURATOR_POST_SCAN_ENABLED),
        "coverage": coverage,
        "last_operation_id": last_operation_id,
        "last_finished_at": last_finished_at,
        "last_cost": last_cost,
    }


@router.post("/curator/measure", response_model=CuratorMeasureResponse, status_code=202)
def curator_measure(
    body: CuratorMeasureRequest,
    response: Response,
    _: Optional[AuthContext] = Depends(require_contribute),
):
    """Enqueue a scoped pass, or adopt the covering one already in flight."""
    try:
        scope = library_scan.normalise_scope(body.path or "")
    except library_scan.ScanScopeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    operation, created = operations_service.submit_curator_measure(scope, reason="refresh")
    return {"operation_id": operation.id, "adopted": not created, "scope": scope}
