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
import logging
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlmodel import Session, select

import audit
import config
import curator_cache
import library_scan
import operations_runner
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

log = logging.getLogger(__name__)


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


def _refresh_impact(scope: str, reason: str) -> None:
    """Ask for the stored-impact refresh after a write that moved the vocabulary.

    A confirm, rename, merge, split, suggestion run or undo moves what the engine may
    propose, so every stored impact number is stale - and the queue serves stored
    numbers. The refresh is an OPERATION through `submit_vocabulary_impact`, exactly
    like the measure -> suggest chain: the same ledger, path lock, cancel and resume,
    never a bespoke thread.

    `scope` is the trigger's own scope, and only narration: the refresh is a
    WHOLE-LIBRARY pass whatever it says, because the number a queue row shows is a
    library-wide fact (see `operations_service._plan_vocabulary_impact`). A scoped
    suggestion run therefore still re-measures every row; passing the scope along
    keeps the trigger's own comment honest without narrowing what is written.

    Best-effort by design: the write that just committed is the record, so a refresh
    that could not be queued is logged and the request still answers. Raising here
    would turn a successful decision into a 500 the operator retries - and re-decides.
    """
    if not operations_runner.should_run():
        return
    try:
        operations_service.submit_vocabulary_impact(scope)
    except Exception:
        log.exception("vocabulary impact after %s was not submitted", reason)


@router.get("/curator/vocabulary", response_model=VocabularyListOut)
def vocabulary_queue(
    status: Optional[str] = None,
    kind: Optional[str] = None,
    order: str = Query("rank"),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    _: Optional[AuthContext] = Depends(require_read),
):
    """One page of this library's maker and system rows, and the counts beside it.

    A PLAIN SQL READ. The status filter, the ORDER BY and the LIMIT/OFFSET all happen in
    the database, over migration 23's indexes; the route calls `list_rows` and nothing
    else. The `impact` on each row is the number the `vocabulary-impact` run STORED
    (it is fed by the suggestion run and its chained refresh), together with the moment
    it was measured (`computed_at`) and whether its four stamps still match (`stale`).
    A cold or stale queue therefore serves the last number with its age instead of
    computing a fresh one while the operator waits, and opening the queue costs a page
    of SQL rather than one `placement` preview per name.

    `order=rank` sorts by the STORED `rank_points`, which is the value this route
    returns on the row; the `signpost` annotation stays LIVE, so a lexicon edit
    reorders the queue at the next run. Rank order drops `_suggestion_order`'s tier and
    "fewest tokens" tie-breaks: those are PROPOSAL-SELECTION rules (which run the
    engine would propose as a name) and were never a queue order. The other two orders
    are the numbers an operator can see - impact moved/rows, then name.

    `revision` is the sha256 the cache keys freshness on, so the UI can say whether
    what it is showing is still what the pass would decide. It is NOT the product
    version and NOT the engine version: it changes when a DECISION would.
    """
    if status is not None and status not in vocabulary_service.STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of {vocabulary_service.STATUSES}")
    if kind is not None and kind not in vocabulary_service.KINDS:
        raise HTTPException(status_code=422, detail=f"kind must be one of {vocabulary_service.KINDS}")
    if order not in vocabulary_service.ORDERS:
        raise HTTPException(status_code=422, detail=f"order must be one of {vocabulary_service.ORDERS}")
    with Session(engine) as session:
        return vocabulary_service.list_rows(
            session, status=status, kind=kind, order=order, limit=limit, offset=offset
        )


@router.get("/curator/vocabulary/proposals", response_model=VocabularyProposalsOut)
def vocabulary_proposals(_: Optional[AuthContext] = Depends(require_read)):
    """Pairs of suggested names that look like the same name, and what a merge would move.

    It reads this library's rows, ONE settings list and one stamp: opening the panel
    costs two row reads plus one settings list and computes NOTHING, on any size of
    library. Each pair's numbers are the two rows' STORED measurements summed, with
    `would_move_as_of` the earlier moment the two rows were measured and
    `would_move_stale` saying whether they still hold. A pair whose rows were never
    measured answers `0`/`0` with `would_move_as_of` null - the honest "not measured",
    not a claim that a merge moves nothing.

    The one computing preview door in this module is still `GET /curator/vocabulary/impact`;
    it is untouched and out of scope here.

    A pair is a QUESTION. Accepting it posts a `merge`; refusing it posts
    `reject_pair`; neither happens here, and this route writes nothing.

    The answer is never a placement change either. A proposal that is accepted merges
    the two ROWS, and that merge is undoable with `POST /curator/vocabulary/undo`. The
    two move counts are the ones a CONFIRM of each name would produce - `would_move`
    for the files, `would_move_rows` for the catalogue rows - so the panel can say
    "would move N rows" before anyone clicks.

    A refused pair is stored in `curator.rejected_name_pairs`, which is capped at 1000
    and FIFO-PRUNED: on a library that accumulates more than a thousand refusals the
    very oldest ones can be proposed again. That is the documented cost of keeping the
    list in a bounded settings blob, and it is the one place "never proposed again"
    does not hold absolutely.
    """
    with Session(engine) as session:
        return vocabulary_service.proposals(session)


@router.get("/curator/vocabulary/impact", response_model=VocabularyImpactOut)
def vocabulary_impact(
    kind: str = Query("maker"),
    name: List[str] = Query(default=[], max_length=200),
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
    # The run CREATED the rows whose impact nobody has computed; the refresh is what
    # fills them in, off the request path. It is a whole-library refresh even when this
    # run read one folder: an impact number is measured against the whole library.
    _refresh_impact(scope, "suggest")
    return result


@router.post("/curator/vocabulary/decision", response_model=VocabularyDecisionOut)
def vocabulary_decision(
    body: VocabularyDecisionIn,
    request: Request,
    context: Optional[AuthContext] = Depends(require_contribute),
):
    """Apply one of the eight decisions as an audited batch.

    The batch id is the undo handle: every row the decision touched is recorded with
    its `before` and `after`, so `POST /curator/vocabulary/undo` replays a record
    instead of guessing what the operator meant. `add_list` types many new names in
    one paste under one batch and one undo, reporting what it did with every line.
    `reject_pair` is the eighth and the only one that moves no row: it records that
    two names are NOT the same name, in the one settings row the proposals panel
    listens to.
    """
    try:
        with Session(engine) as session:
            answer = vocabulary_service.apply_decision(
                session,
                audit.context_for(request, context),
                body.model_dump(),
                actor=_actor(context),
            )
    except vocabulary_service.VocabularyError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    # A decision that landed moved the vocabulary itself, so every stored number is
    # stale library-wide: the refresh is asked for the whole library, not a scope.
    _refresh_impact("", "decision")
    return answer


@router.post("/curator/vocabulary/undo", response_model=VocabularyUndoOut)
def vocabulary_undo(
    body: VocabularyUndoIn,
    request: Request,
    context: Optional[AuthContext] = Depends(require_contribute),
):
    """Replay one batch's `before` state and report every row it could not restore.

    The journal IS the audit log, which is append-only and never pruned
    (`migrations.py` refuses UPDATE and DELETE on `audit_events`), so a batch stays
    replayable for the life of the install. A row that cannot be restored - a name
    another decision has since taken - is reported with the reason, never silently
    dropped.
    """
    try:
        with Session(engine) as session:
            answer = vocabulary_service.undo(
                session,
                audit.context_for(request, context),
                body.batch,
                actor=_actor(context),
            )
    except vocabulary_service.VocabularyError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    # An undo restores rows, so it moves the vocabulary exactly as the decision did; the
    # stored impact of the rows it touched (and of every row that paired with them) is
    # stale again and the whole library is re-measured.
    _refresh_impact("", "undo")
    return answer
