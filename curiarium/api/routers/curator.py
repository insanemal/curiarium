"""The Curator's resident status, the scoped Refresh, and the vocabulary queue.

The queue reads the CACHE; this router is what a person does beside it:

* `GET /curator/status` - what engine is answering, and what the last pass cost.
* `POST /curator/measure` - "measure this scope now". A Refresh is an OPERATION,
  never a bespoke thread: the same ledger, path lock, cancel and resume machinery
  as every other workflow, and a second request for a scoped subtree adopts the
  covering pass already running.
* the vocabulary queue (`GET /curator/vocabulary`, `.../impact`, and the three
  mutating doors). Which makers and systems THIS library has is data its operator
  confirms - never a table in the engine - so these routes are how that data is
  read, previewed and decided. A decision moves no file: it changes what the
  Curator may PROPOSE, and a proposal still needs a person to accept it in the
  bundle queue.
"""

import json
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlmodel import Session, select

import audit
import config
import curator_cache
import library_scan
import operations_service
import placement_service
import proposal_engine
import vocabulary_service
from auth import AuthContext
from db import engine
from models import Operation, OperationStep
from permissions import require_contribute, require_read
from schemas import (
    CuratorMeasureRequest,
    CuratorMeasureResponse,
    CuratorStatusOut,
    VocabularyDecisionIn,
    VocabularyDecisionOut,
    VocabularyImpactOut,
    VocabularyListOut,
    VocabularyProposalsOut,
    VocabularySuggestIn,
    VocabularySuggestOut,
    VocabularyUndoIn,
    VocabularyUndoOut,
)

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


# --- the vocabulary queue (Mf-im8f) ------------------------------------------


def _actor(context: Optional[AuthContext]) -> str:
    return getattr(context, "username", None) or "system"


@router.get("/curator/vocabulary", response_model=VocabularyListOut)
def vocabulary_queue(
    status: Optional[str] = None,
    _: Optional[AuthContext] = Depends(require_read),
):
    """This library's maker and system rows, with the counts the tabs show.

    `revision` is the sha256 the cache keys freshness on, so the UI can say whether
    what it is showing is still what the pass would decide. It is NOT the product
    version and NOT the engine version: it changes when a DECISION would.
    """
    if status is not None and status not in vocabulary_service.STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of {vocabulary_service.STATUSES}")
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session, status=status)
        # The queue's DEFAULT order is by impact, so the number has to be on the row
        # before anything sorts it. It is computed from the cached facts in one batch
        # (one baseline decision, one preview per name) - no document is read and no
        # archive opened, which is what makes this affordable on every queue open.
        for kind, key in (("maker", "makers"), ("system", "systems")):
            names = [row["canonical_name"] for row in rows[key]]
            if not names:
                continue
            impacts = placement_service.impact_map(session, kind=kind, names=names)
            for row in rows[key]:
                row["impact"] = impacts.get(
                    proposal_engine.fold_name(row["canonical_name"]),
                    row["impact"],
                )
        return rows


@router.get("/curator/vocabulary/proposals", response_model=VocabularyProposalsOut)
def vocabulary_proposals(_: Optional[AuthContext] = Depends(require_read)):
    """Pairs of suggested names that look like the same name, and what a merge would move.

    It reads this library's rows and ONE settings list, and walks nothing: opening the
    panel costs one query per kind plus one BATCHED impact per kind, on any size of
    library, because `impact_map` decides the library once and previews every name
    against it.

    A pair is a QUESTION. Accepting it posts a `merge`; refusing it posts
    `reject_pair`; neither happens here, and this route writes nothing.

    The answer is never a placement change either. A proposal that is accepted merges
    the two ROWS, and that merge is undoable with `POST /curator/vocabulary/undo`. The
    two move counts are the ones a CONFIRM of each name would produce, computed from
    cached facts - `would_move` for the files, `would_move_rows` for the catalogue rows
    - so the panel can say "would move N rows" before anyone clicks.

    A refused pair is stored in `curator.rejected_name_pairs`, which is capped at 1000
    and FIFO-PRUNED: on a library that accumulates more than a thousand refusals the
    very oldest ones can be proposed again. That is the documented cost of keeping the
    list in a bounded settings blob, and it is the one place "never proposed again"
    does not hold absolutely.
    """
    with Session(engine) as session:
        answer = vocabulary_service.proposals(session)
        # The impact seam lives HERE, not in the service: `placement_service` imports
        # `vocabulary_service`, so asking for an impact from inside it would be an
        # import cycle. One batch call per kind, because `impact_map` decides the
        # library once and previews each name against it.
        names_by_kind: dict = {}
        for pair in answer["pairs"]:
            names = names_by_kind.setdefault(pair["kind"], [])
            for name in pair["names"]:
                if name not in names:
                    names.append(name)
        impacts = {
            kind: placement_service.impact_map(session, kind=kind, names=names)
            for kind, names in names_by_kind.items()
        }
        for pair in answer["pairs"]:
            measured = impacts.get(pair["kind"], {})
            entries = [
                measured.get(proposal_engine.fold_name(name)) or {} for name in pair["names"]
            ]
            pair["would_move"] = sum(int(entry.get("moves") or 0) for entry in entries)
            pair["would_move_rows"] = sum(int(entry.get("rows") or 0) for entry in entries)
        return answer


@router.get("/curator/vocabulary/impact", response_model=VocabularyImpactOut)
def vocabulary_impact(
    kind: str = Query("maker"),
    name: List[str] = Query(default=[]),
    with_suggestions: bool = Query(False),
    _: Optional[AuthContext] = Depends(require_read),
):
    """What confirming each name would change, from cached facts only.

    A preview (`with_suggestions=true`) additionally decides with the UNCONFIRMED
    suggestions present, so the queue can show what each would do; the answer is
    marked `hypothetical` and nothing is stored. The pass never sees it.
    """
    if kind not in vocabulary_service.KINDS:
        raise HTTPException(status_code=422, detail=f"kind must be one of {vocabulary_service.KINDS}")
    with Session(engine) as session:
        impact = placement_service.impact(
            session, kind=kind, names=name, with_suggestions=with_suggestions
        )
    return {"hypothetical": bool(with_suggestions), "impact": impact}


@router.post("/curator/vocabulary/suggest", response_model=VocabularySuggestOut)
def vocabulary_suggest(
    body: VocabularySuggestIn,
    request: Request,
    context: Optional[AuthContext] = Depends(require_contribute),
):
    """Propose what the tree demonstrates and nobody has decided yet.

    A NAME-only walk plus the projects' own recorded systems: no document is read and
    no archive is opened. A rejected name cannot come back - it is filtered inside
    the engine's vocabulary pass, not at the report.
    """
    try:
        scope = library_scan.normalise_scope(body.path or "")
    except library_scan.ScanScopeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    with Session(engine) as session:
        result = vocabulary_service.suggest(
            session, audit.context_for(request, context), scope=scope,
            actor=_actor(context),
        )
    return result


@router.post("/curator/vocabulary/decision", response_model=VocabularyDecisionOut)
def vocabulary_decision(
    body: VocabularyDecisionIn,
    request: Request,
    context: Optional[AuthContext] = Depends(require_contribute),
):
    """Apply one of the seven decisions as an audited batch.

    The batch id is the undo handle: every row the decision touched is recorded with
    its `before` and `after`, so `POST /curator/vocabulary/undo` replays a record
    instead of guessing what the operator meant. `reject_pair` is the seventh and the
    only one that moves no row: it records that two names are NOT the same name, in
    the one settings row the proposals panel listens to.
    """
    try:
        with Session(engine) as session:
            return vocabulary_service.apply_decision(
                session,
                audit.context_for(request, context),
                body.model_dump(),
                actor=_actor(context),
            )
    except vocabulary_service.VocabularyError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@router.post("/curator/vocabulary/undo", response_model=VocabularyUndoOut)
def vocabulary_undo(
    body: VocabularyUndoIn,
    request: Request,
    context: Optional[AuthContext] = Depends(require_contribute),
):
    """Replay one batch's `before` state and report every row it could not restore.

    The undo window is the audit log's retention window (200 rows / 30 days, pruned
    by the audit policy), because the journal IS the audit log. A row that cannot be
    restored - a name another decision has since taken - is reported with the reason,
    never silently dropped.
    """
    try:
        with Session(engine) as session:
            return vocabulary_service.undo(
                session,
                audit.context_for(request, context),
                body.batch,
                actor=_actor(context),
            )
    except vocabulary_service.VocabularyError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
