"""The operations ledger: server-computed plans, one queue, one in-process runner.

The server computes every plan. A client cannot invent a step list: `POST
/operations` accepts a `plan_id` and an `idempotency_key` and no steps, and the
`plan_id` is a signed-by-construction `(intent, digest)` pair the server issued.
The plan is recomputed at submit, so a stale plan - one whose steps no longer
match the library - is refused with a 409 instead of running something nobody
reviewed.

The database is the truth and the runner is in-process (`operations_runner`).
An `operation` row is the durable record of an intent; the runner is one thread
pool that reads queued rows, takes prefix locks and executes steps. There is one
shared queue, attributed to the submitting user - not a queue per user - so two
operations over the same paths serialise instead of racing.

This module owns the plan codec, the workflow planners (`create-project`,
`split-and-create`, `adopt`, `extract-and-create`, `extract`, `library-scan`,
`import-link`, `import-zip`, `enrich` and `regenerate-thumbs`), submit, the
reads, cancel, undo, supersede and prune. It never executes a workflow: the
runner does, and the routes only ever write a row.

`import-link` and `import-zip` are the two ingest doors without their doors: the
same primitives (`import_service.import_asset_from_url`,
`zip_service.extract_zip_entries_to_assets`) now run inside a step body, and the
plan is the review the one-call route never had. Planning an import fetches
nothing: `normalize_import_url` resolves DNS, so the planner keeps to string
checks and the paid/gated table, and the fetch happens once, at run time. When a
plan names a project, its single step is `attach-project` instead of
`fetch`/`fetch-zip`: the gated outcome is a property of the fetch and its page
together, so splitting it would reimplement `import_into_project`'s decision.

`extract` is the in-place archive door without its door: the deleted
`POST /import/archive` and `GET /import/archive/entries` are one plan and two
steps (`extract`, `register`), and the review's `excluded` is the listing's junk
verdict. It is not `extract-and-create`: it files no archive, creates no project
and is not idempotent at plan time, because a second extract is a fact about the
disk the operator must see rather than a zero-step answer.

`split-and-create` is a COMPOSITION, not a second implementation of anything: it
plans `move_service.preflight_refusals` over the hoists `proposal_engine` implies
and then one `create-project` per hoisted folder, using the same member rule and
the same create verb `create-project` uses. Its undo folds the move ledger back
and deletes only the projects its own create steps reported creating.

`enrich` is the deleted `POST /bundles/enrich` door without its door: one step
calls `bundle_service.enrich_bundles` unchanged, so the per-key vocabulary, the
ONE cache write per call and the partial-success rule are still the primitive's.
Its target is deliberately empty - the workflow's target is a WORKING SET named
by `params["keys"]`, not one page - and its undo removes only the cache records
that run itself wrote.

`extract-and-create` is the same kind of composition, and it is what replaced the
deleted one-call `POST /import/archive/project`: `archive_service.plan_extraction`
reads the archive's listing once and names every file the run would write (and
every member it would leave out), `archive_service.extract_out` writes them, the
`move` step moves the archive under `<twin>/_source/<archive>`, a `register`
step registers EXACTLY the planned paths and refuses a partial result naming
every miss, and the `create-project` step creates the project from the register
step's verified set. The
archive's new home is `_source`, not the review queue, because the review row for
an archive is how the door is offered; moving it beside its twin is the owner's
existing rule for an archive that became a folder.

`regenerate-thumbs` is the missing half of a restored library: `library-scan`
skips an already-registered file by contract, so a thumbnail a copy did not bring
can never come back on its own - the row exists, so the scan passes it by, and
only an operation that starts from the rows can fill the `thumbs/*.png` the
backup left out. Its target is a library SCOPE, normalised by the scan's own
`normalise_scope`, so `''` is the whole library and a folder names exactly what a
folder scan would walk. Its `members` is a DOCUMENTED semantic borrow: it means
"rows this run would write now", not "files to adopt", so a review of 0 means
nothing to do. It writes only `thumbs/*.png` - no library file is touched, no row
is created - which is why it has no undo: there is nothing to fold back.
"""

import base64
import hashlib
import json
import logging
import math
import os
import posixpath
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import AbstractSet, Dict, List, Mapping, NamedTuple, Optional, Sequence, Tuple
from urllib.parse import urlparse

from fastapi import HTTPException, Request
from pydantic import ValidationError
from sqlalchemy import func, text
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, delete, select

import adopt_service
import archive_service
import audit
import bundle_drift
import bundle_enrich
import bundle_service
import db_retry
import folder_service
import import_policy
import library_scan
import marker_paths
import mount_import
import move_service
import permissions
import placement_service
import project_create_service
import project_service
import proposal_engine
import schemas
import seams
import settings_service
import thumb_regenerate
import trash_service
import vocabulary_service
import zip_service
from auth import AuthContext
from db import engine
from file_utils import is_model_path
from models import Asset, Folder, Operation, OperationLock, OperationStep, Project, ProjectAsset

log = logging.getLogger(__name__)

PLAN_VERSION = 1
WORKFLOWS = (
    "create-project",
    "split-and-create",
    "relocate",
    "adopt",
    "extract-and-create",
    "extract",
    "library-scan",
    "import-link",
    "import-zip",
    "enrich",
    "regenerate-thumbs",
    "curator-measure",
    "vocabulary-suggest",
    "vocabulary-impact",
    "vocabulary-rebuild",
)

# The two shapes a split can enact, and the one it defaults to.
DEFAULT_SPLIT_SHAPE = "split-top-folders"
# The declared cap, the same number the arrange declared: a plan above it is
# refused by name, before any byte moves.
MAX_SPLIT_MOVES = 400
# Placement's declared cap, the same number the arrange and the split declared: a
# plan above it is refused by name, before any byte moves.
MAX_RELOCATE_MOVES = 400
# The one parameter `relocate` takes: an explicit selection. An unknown parameter
# is a 400 that names it, because a client that misspells one is asking for a
# different plan than the one it gets.
RELOCATE_PARAMS = frozenset({"paths"})

# The owner's rubric, 2026-11-27 (the Mf-215n amendment): an operation is
# CONTRIBUTE unless it can REMOVE data with this action - destruction is not a
# contributor's job, uploading and organising are. The owner's words: "can they
# REMOVE data with this action".
#
# `WORKFLOWS` names the workflows that actually run. A row in `WORKFLOW_LEVELS`
# below for a workflow that is not here is a DECLARATION FOR THE RECORD, not a
# claim that the workflow runs - but the two lists must not disagree about what
# exists: `split-and-create` and `adopt` have planners, so they are in both.
#
# Fails closed: `level_for_workflow` refuses a workflow with no row rather than
# defaulting it to CONTRIBUTE, because an unclassified workflow is a bug.
#
# `library-scan` is CONTRIBUTE: the rubric's answer (Mf-gciy, 2026-11-27) - a
# scan removes nothing. Its capacity consequence - an unbounded whole-root walk -
# is paid for with bounded work in the planner instead of a higher rank:
# `LIBRARY_SCAN_COOLDOWN_SECONDS` bounds the whole-root case and the plan's
# `target` already carries a folder scope for the bounded one.
WORKFLOW_LEVELS: dict[str, str] = {
    "create-project": permissions.CONTRIBUTE,
    "adopt": permissions.CONTRIBUTE,
    "extract-and-create": permissions.CONTRIBUTE,
    "import-folder": permissions.CONTRIBUTE,
    "import-zip": permissions.CONTRIBUTE,
    "import-link": permissions.CONTRIBUTE,
    "extract": permissions.CONTRIBUTE,
    "enrich": permissions.CONTRIBUTE,
    "split-and-create": permissions.CONTRIBUTE,
    "relocate": permissions.CONTRIBUTE,
    "library-scan": permissions.CONTRIBUTE,
    # The rubric's answer again (Mf-ywky): a thumbnail fill removes nothing - it
    # writes only a `thumbs/*.png` it found missing, and, in `regenerate-stale`,
    # only re-encodes a thumb stored below the current preview ceiling. Its
    # whole-library case is bounded by the folder scope, not a cooldown: a fill is
    # idempotent, so a second one is a zero-step plan.
    "regenerate-thumbs": permissions.CONTRIBUTE,
    # The Curator pass removes nothing: it walks, reads, and writes only its own
    # cache/history rows. CONTRIBUTE by the owner's rubric (Mf-nogz).
    "curator-measure": permissions.CONTRIBUTE,
    # A suggestion run is UPSERT-ONLY for admitted names, so it does not remove a
    # row the gates merely rank lower; since Mf-994l it withdraws only a `suggested`
    # row whose own NAME the gates refuse (never a decided row, never a maker a system
    # points at), reversibly. CONTRIBUTE by the rubric (Mf-hjl5) - the contributor who
    # can walk the library is exactly the person allowed to ask what is in it.
    "vocabulary-suggest": permissions.CONTRIBUTE,
    # A rebuild re-derives the WHOLE suggestion queue under the current rules and
    # deletes every `suggested` row the rules no longer propose (a `suggested` row is
    # an unconfirmed proposal; a merge decision and Mf-994l's withdrawal already delete
    # suggested rows at CONTRIBUTE, and `vocabulary/undo` is CONTRIBUTE). WRITE would
    # also deny a contributor CANCEL, since cancel escalates on `level_for_workflow`.
    "vocabulary-rebuild": permissions.CONTRIBUTE,
    # The impact refresh removes nothing: it computes a PREVIEW for every name and
    # writes only its own derived columns (`impact_*`, `rank_*`) on this library's
    # vocabulary rows. CONTRIBUTE by the owner's rubric - the person who may ask what
    # a name would move is the person who may confirm it.
    "vocabulary-impact": permissions.CONTRIBUTE,
    # The mount import is submitted by the SERVER at boot, never by a client: it is
    # deliberately absent from `WORKFLOWS` so `build_plan`/`decode_plan_id` refuse
    # it, and "can the server walk an arbitrary path" stays unanswerable. The row
    # here is not decoration - it is what `level_for_workflow`/`authorize_workflow`
    # resolve for CANCEL and UNDO on an existing row. CONTRIBUTE by the owner's
    # rubric: the walk removes nothing.
    "mount-import": permissions.CONTRIBUTE,
}

# Every workflow this build can SERVE a row for, which is what a `?workflow=`
# filter may name: the plan-able ones plus the ones that exist only as a row (a
# boot-submitted or for-the-record workflow). It must NOT become the gate the
# planners use - `build_plan` and `decode_plan_id` keep refusing anything outside
# `WORKFLOWS`, which is what makes `POST /operations{,/plan}` unable to start work
# this server does not let a client ask for.
KNOWN_WORKFLOWS = frozenset(WORKFLOWS) | frozenset(WORKFLOW_LEVELS)


def level_for_workflow(workflow: str) -> str:
    """The level `workflow` needs; a workflow with no row is refused outright.

    Never defaults to CONTRIBUTE: an unclassified workflow is a bug and must not
    run, so this refuses every role - an admin included - with the WRITE denial
    detail rather than guessing what a stranger's workflow would do. The detail
    names WRITE because that is the strictest level a workflow can require; the
    refusal itself is unconditional.
    """
    if workflow not in WORKFLOW_LEVELS:
        raise HTTPException(status_code=403, detail=permissions.DENY_DETAIL[permissions.WRITE])
    return WORKFLOW_LEVELS[workflow]


def authorize_workflow(request: Request, context: Optional[AuthContext], workflow: str) -> None:
    """One decision point: resolve the workflow's level and ask permissions.authorize."""
    permissions.authorize(request, context, level_for_workflow(workflow))


STATUS_QUEUED = "queued"
STATUS_RUNNING = "running"
STATUS_CANCELLING = "cancelling"
STATUS_CANCELLED = "cancelled"
STATUS_DONE = "done"
STATUS_FAILED = "failed"
TERMINAL_STATUSES = frozenset({STATUS_CANCELLED, STATUS_DONE, STATUS_FAILED})
STATUSES = frozenset(
    {STATUS_QUEUED, STATUS_RUNNING, STATUS_CANCELLING, STATUS_CANCELLED, STATUS_DONE, STATUS_FAILED}
)

# Acknowledgement (Mf-769p). An acknowledgement is a FACT, not a deletion: the row
# keeps its error, its finished_at and its steps, and both stamps stay NULL until a
# contributor acknowledges it.
ACKNOWLEDGED_FALSE = "false"
ACKNOWLEDGED_TRUE = "true"
ACKNOWLEDGED_BOTH = "both"
# ABSENT MEANS BOTH, DELIBERATELY NOT FALSE: the other readers of this queue (the
# settings library-scan and mount-import reads, the scan door, the operation panel,
# the imports queue) must not lose an acknowledged failed row. Only the values below
# are vocabulary; anything else is a 400.
ACKNOWLEDGED_FILTERS = frozenset({ACKNOWLEDGED_FALSE, ACKNOWLEDGED_TRUE, ACKNOWLEDGED_BOTH})
# The same limit the work chip reads (`curiarium/web/src/ui/operations/useActiveWork.ts`
# FAILED_WORK_LIMIT): a bulk `all_failed` acknowledgement addresses exactly the rows
# the chip counted, so the two constants must never drift.
ACKNOWLEDGE_LIMIT = 50

STEP_PENDING = "pending"
STEP_RUNNING = "running"
STEP_DONE = "done"
STEP_FAILED = "failed"
STEP_SKIPPED = "skipped"

UNDO_NONE = "none"
UNDO_AVAILABLE = "available"
UNDO_UNDONE = "undone"
UNDO_SUPERSEDED = "superseded"

# Workflows whose undo nobody owns, so it is never advertised (Mf-i9ko). A mount
# import's undo would have to delete the rows AND the copied bytes a run wrote - a
# delete workflow at WRITE that no ticket owns, the same answer `library-scan`
# gets. A thumbnail fill's undo would have to delete the `thumbs/*.png` files it
# wrote, which is derived data nobody wants an undo to remove. The set is the seam
# a later ticket adds a workflow to. Only a workflow that CANNOT be undone belongs
# here: an undoable one (`relocate`, the splits, the creates) deliberately stays
# out, because a workflow added here answers 409 to every undo it is offered.
# A suggestion run belongs here for the same reason a scan does (Mf-hjl5): its undo
# would have to delete `suggested` rows an operator may already be reading, and
# the run is UPSERT-ONLY by design - "the queue shrank" is not a state anyone asked
# to restore. Nothing was destroyed, so `vocabulary/undo` remains the door for the
# decisions a person made.
NO_UNDO_WORKFLOWS = frozenset(
    {
        "mount-import",
        # A scan records files that were already there; un-recording them is a delete.
        "library-scan",
        "regenerate-thumbs",
        "curator-measure",
        "vocabulary-suggest",
        # An undo of the impact refresh would have to UN-MEASURE a derived number, and
        # nothing was destroyed to restore: the previous value is not a state anyone
        # wants back, it is a number from an older vocabulary. The next run is the undo.
        "vocabulary-impact",
    }
)


# The workflows whose undo legs are the ONLY ones that may supersede another
# operation's undo - exactly `undo()`'s nine dispatch workflows. A workflow outside
# this set (vocabulary-suggest, vocabulary-impact, curator-measure,
# regenerate-thumbs, mount-import, library-scan) supersedes nothing, because its own
# undo is not advertised and its declared `[""]` path would otherwise retire every
# available undo in the system. Pinned by `test_every_superseding_workflow_has_an_undo_leg`.
SUPERSEDING_WORKFLOWS = frozenset(
    {
        "create-project",
        "split-and-create",
        "relocate",
        "adopt",
        "extract-and-create",
        "extract",
        "import-link",
        "import-zip",
        "enrich",
    }
)


def undo_state_after(workflow: str, done_count: int) -> str:
    """The undo state a finished row gets: `available` only when it can be honoured.

    A scan's undo, like a mount import's, would be a delete workflow nobody owns, so
    neither is ever advertised.
    """
    if done_count > 0 and workflow not in NO_UNDO_WORKFLOWS:
        return UNDO_AVAILABLE
    return UNDO_NONE

PRUNE_KEEP_NEWEST = 200
PRUNE_MAX_AGE_DAYS = 30

STALE_PLAN_MESSAGE = "the library changed since this plan was reviewed; review it again"
BAD_PLAN_MESSAGE = "plan_id is not a plan this server issued"


class Plan(NamedTuple):
    """One computed plan: the intent, its steps, the review and the digest.

    `steps` is a list of `{"index", "op", "summary", "args"}`; `args` stay
    server-side and `plan_response()` drops them.
    """

    intent: dict
    steps: list
    review: dict
    digest: str
    declared_paths: List[str]


# The plan id codec ------------------------------------------------------------


def _canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _unb64(text: str) -> bytes:
    padded = text + "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(padded.encode())


def plan_digest(intent: dict, steps: list, review: dict) -> str:
    return hashlib.sha256(_canonical({"intent": intent, "steps": steps, "review": review})).hexdigest()


def encode_plan_id(intent: dict, digest: str) -> str:
    return f"{_b64(_canonical(intent))}.{digest}"


def decode_plan_id(plan_id: str) -> Tuple[dict, str]:
    """Decode a plan id back to `(intent, digest)`; anything malformed is a 400."""
    try:
        encoded, digest = (plan_id or "").split(".", 1)
        intent = json.loads(_unb64(encoded))
    except Exception:
        raise HTTPException(status_code=400, detail=BAD_PLAN_MESSAGE) from None
    if (
        not isinstance(intent, dict)
        or intent.get("v") != PLAN_VERSION
        or intent.get("workflow") not in WORKFLOWS
        or not isinstance(intent.get("target"), str)
    ):
        # A well-formed blob that names a workflow this build does not serve was
        # not issued by this server, so it is a 400 and never an "unknown
        # workflow" 400 dressed up as a request error.
        raise HTTPException(status_code=400, detail=BAD_PLAN_MESSAGE)
    return intent, digest


def workflow_for_plan_id(plan_id: str) -> str:
    """The workflow a server-issued plan_id names, before anything is written."""
    # The submit handler decides the level before a row is inserted, without
    # recomputing the plan on disk twice.
    intent, _digest = decode_plan_id(plan_id)
    return intent["workflow"]


# Planning ---------------------------------------------------------------------


def build_plan(session: Session, workflow: str, target: str, params: Optional[dict] = None) -> Plan:
    """Compute the plan for `workflow` over `target`; never writes anything."""
    if workflow not in WORKFLOWS:
        raise HTTPException(status_code=400, detail=f"unknown workflow {workflow!r}")
    # The intent carries the NORMALISED target, so two spellings of one directory
    # are one plan and `Operation.target` reads the way `declared_paths` does. An
    # import's target is a URL, whose path a directory-shaped strip would falsify:
    # `https://example.com/model/` and `https://example.com/model` are two pages.
    normalized = (target or "").strip()
    if workflow not in ("import-link", "import-zip"):
        normalized = normalized.strip("/")
    if workflow == "extract":
        # An extract names a library path, and a path is not a directory spelling:
        # a leading space is part of the file name, so nothing is trimmed here.
        # `archive_service` normalises the path itself, containment included.
        normalized = target or ""
    if workflow == "enrich":
        # An enrich's target is a WORKING SET, not one page: `params["keys"]`
        # names it, so a page-shaped target is not part of the plan and two
        # spellings of the same request digest alike.
        normalized = ""
    intent = {"v": PLAN_VERSION, "workflow": workflow, "target": normalized, "params": params or {}}
    if workflow == "create-project":
        steps, review, declared = _plan_create_project(session, normalized, params or {})
    elif workflow == "split-and-create":
        steps, review, declared = _plan_split_and_create(session, normalized, params or {})
    elif workflow == "relocate":
        steps, review, declared = _plan_relocate(session, normalized, params or {})
    elif workflow == "adopt":
        steps, review, declared = _plan_adopt(session, normalized, params or {})
    elif workflow == "extract-and-create":
        steps, review, declared = _plan_extract_and_create(session, normalized, params or {})
    elif workflow == "extract":
        steps, review, declared = _plan_extract(session, normalized, params or {})
    elif workflow == "library-scan":
        steps, review, declared = _plan_library_scan(session, normalized, params or {})
    elif workflow == "import-link":
        steps, review, declared = _plan_import_link(session, normalized, params or {})
    elif workflow == "import-zip":
        steps, review, declared = _plan_import_zip(session, normalized, params or {})
    elif workflow == "enrich":
        steps, review, declared = _plan_enrich(session, normalized, params or {})
    elif workflow == "regenerate-thumbs":
        steps, review, declared = _plan_regenerate_thumbs(session, normalized, params or {})
    elif workflow == "curator-measure":
        steps, review, declared = _plan_curator_measure(session, normalized, params or {})
    elif workflow == "vocabulary-suggest":
        steps, review, declared = _plan_vocabulary_suggest(session, normalized, params or {})
    elif workflow == "vocabulary-impact":
        steps, review, declared = _plan_vocabulary_impact(session, normalized, params or {})
        # The stored number is a LIBRARY-WIDE fact, so the operation's target is ''
        # whatever scope the trigger named: a scoped trigger and an unscoped one are ONE
        # operation, one idempotency key and one pass over the rows. Mutation: leave the
        # trigger's scope in the target and the same whole-library pass is queued twice,
        # while the declared path narrows a lock the write does not honour.
        intent["target"] = ""
        # The four stamps the run was planned under ride the INTENT (and so the stored
        # plan_json), because `submit_vocabulary_impact` compares them with
        # `current_stamps()` to tell "the same measurement, already in flight" from "the
        # vocabulary moved under it". Mutation: leave them out and the adoption test
        # - the only reason a repeated trigger is not a second run - cannot be answered.
        intent["stamps"] = dict(review.get("stamps") or {})
    elif workflow == "vocabulary-rebuild":
        steps, review, declared = _plan_vocabulary_rebuild(session, normalized, params or {})
    else:  # pragma: no cover - decode/`WORKFLOWS` refuse this before it can be built
        raise HTTPException(status_code=400, detail=f"unknown workflow {workflow!r}")
    digest = plan_digest(intent, steps, review)
    return Plan(intent=intent, steps=steps, review=review, digest=digest, declared_paths=declared)


def plan_response(plan: Plan) -> dict:
    return {
        "plan_id": encode_plan_id(plan.intent, plan.digest),
        "workflow": plan.intent["workflow"],
        "target": plan.intent["target"],
        "steps": [
            {"index": step["index"], "op": step["op"], "summary": step["summary"]}
            for step in plan.steps
        ],
        "review": plan.review,
    }


def recompute_plan(plan_id: str) -> Plan:
    """Rebuild a plan from a fresh session and refuse it if it changed."""
    intent, digest = decode_plan_id(plan_id)
    with Session(engine) as session:
        plan = build_plan(session, intent.get("workflow"), intent.get("target"), intent.get("params") or {})
    if plan.digest != digest:
        raise HTTPException(status_code=409, detail=STALE_PLAN_MESSAGE)
    return plan


def _group_of(rel_path: str) -> str:
    """The first path segment of a bundle-relative path, or `""` for the root."""
    return rel_path.split("/", 1)[0] if "/" in rel_path else ""


def excluded_members(
    key: str,
    entries: Sequence,
    *,
    known_keys: AbstractSet[str],
    missing_ids: AbstractSet[str],
    owners: Mapping[str, Tuple[str, str]],
    project_id: Optional[str],
) -> Tuple[list, List[dict]]:
    """THE member rule, pure: which of a path's registered files a create would leave out.

    Extracted from the `create-project` planner so ONE rule serves both planners -
    a split's per-folder review and a whole-folder create must not be able to
    disagree about whether a file is a member - and the batched adopt census in
    `review_queue_service`, which hands in the same facts read once for the whole
    library instead of once per project. Three exclusions, in this order:

      1. a first-level group that is already its own project is excluded wholesale;
      2. a file the last scan flagged missing is not a member;
      3. a file already a member of ANOTHER project is not a member of a second
         one. The project this plan's own create would dedupe to is not "another"
         - its members are exactly what a re-run attaches.

    `known_keys` is the set of storage-relative project keys, `missing_ids` the
    asset ids the last scan flagged missing, `owners` the asset id -> (project id,
    project name) membership map and `project_id` the project this plan would
    extend (None for a create). Nothing here reads a row: the same four facts are
    what make the batched census cost no statements per project.

    Returns `(kept entries, excluded)`; `kept` is ordered by the asset's storage
    path (asset id as tie-break) so the planners and the batched census agree on
    the order, and `excluded` carries the current storage path (what the operator
    sees on disk now) and a human reason.
    """
    excluded: List[dict] = []

    # 1. A group that is already its own project is excluded wholesale.
    groups = {_group_of(entry.rel_path) for entry in entries}
    excluded_groups = {group_name for group_name in groups if group_name and f"{key}/{group_name}" in known_keys}
    for group_name in sorted(excluded_groups):
        excluded.append(
            {"path": f"{key}/{group_name}", "reason": "this directory is already its own project"}
        )
    remaining = [entry for entry in entries if _group_of(entry.rel_path) not in excluded_groups]

    # 2. A file the last scan flagged missing is not a member.
    missing_removed = set()
    for entry in remaining:
        if entry.asset.id in missing_ids:
            excluded.append(
                {
                    "path": entry.asset.path,
                    "reason": "the file is missing from disk (flagged by the last scan)",
                }
            )
            missing_removed.add(entry.asset.id)
    after_missing = [entry for entry in remaining if entry.asset.id not in missing_removed]

    # 3. A file already a member of ANOTHER project is not a member of a second
    #    one. The project this plan's own create would dedupe to is not "another":
    #    its members are exactly what a re-run attaches, so excluding them would
    #    make a second review of the same row answer "nothing to create".
    member_removed = set()
    for entry in after_missing:
        owner = owners.get(entry.asset.id)
        if owner is None or (project_id is not None and owner[0] == project_id):
            continue
        excluded.append(
            {
                "path": entry.asset.path,
                "reason": f"already a member of project {owner[1]!r}",
            }
        )
        member_removed.add(entry.asset.id)
    kept = [entry for entry in after_missing if entry.asset.id not in member_removed]
    kept.sort(key=lambda entry: (entry.asset.path, entry.asset.id))
    return kept, excluded


def _excluded_members(
    session: Session, key: str, entries: Sequence, existing
) -> Tuple[list, List[dict]]:
    """`excluded_members` over a session: the four facts the rule needs, read once."""
    member_ids = [entry.asset.id for entry in entries]
    missing_ids: AbstractSet[str] = (
        set(session.exec(select(Asset.id).where(Asset.missing_since.is_not(None))))
        if member_ids
        else frozenset()
    )
    owners: Dict[str, Tuple[str, str]] = {}
    if member_ids:
        statement = (
            select(ProjectAsset.asset_id, Project.id, Project.name)
            .join(Project, Project.id == ProjectAsset.project_id)
            .where(ProjectAsset.asset_id.in_(member_ids))
        )
        for asset_id, project_id, project_name in session.exec(statement):
            owners[asset_id] = (project_id, project_name)
    return excluded_members(
        key,
        entries,
        known_keys=bundle_service.known_project_keys(session),
        missing_ids=missing_ids,
        owners=owners,
        project_id=existing.project.id if existing is not None else None,
    )


# The whole param surface of `create-project`: the project's name, and the
# detection row's own fields when the operator confirmed a bundle. A parameter
# this planner never reads must not become part of the reviewed digest, so an
# unknown key is refused rather than carried.
CREATE_PROJECT_PARAMS = frozenset({"name", "bundle"})
# The bundle fields the deleted `POST /bundles/create` item used to declare, in one
# place: the plan door is where a client's confirmation arrives now, so this is
# where each one is checked to be the type the create reads.
BUNDLE_ITEM_FIELDS = frozenset({"shape", "name_only", "exclude_groups", "auto", "cover", "metadata", "systems"})


def _bundle_item_params(bundle: object) -> dict:
    """The confirmed bundle's own fields, validated as a request, or a 400 naming it.

    The deleted route validated these through a pydantic item; this door takes
    `params` as opaque JSON, so the same shape has to be checked here - a cover that
    is not an object is a malformed request, never a 500 from a `.get` on a string.
    """
    if not isinstance(bundle, dict):
        raise HTTPException(
            status_code=400,
            detail=f"create-project's bundle must be an object of the row's own fields, not {type(bundle).__name__}",
        )
    unknown = sorted(set(bundle) - BUNDLE_ITEM_FIELDS)
    if unknown:
        raise HTTPException(
            status_code=400,
            detail=f"a bundle takes only {sorted(BUNDLE_ITEM_FIELDS)}: {unknown} are not part of this workflow",
        )
    cover = bundle.get("cover")
    if cover is not None and not isinstance(cover, dict):
        raise HTTPException(
            status_code=400, detail="a bundle's cover must be an object: {mode, asset_id} or absent"
        )
    metadata = bundle.get("metadata")
    if metadata is not None and not isinstance(metadata, dict):
        raise HTTPException(
            status_code=400,
            detail="a bundle's metadata must be an object of field -> value, or absent",
        )
    exclude_groups = bundle.get("exclude_groups")
    if exclude_groups is not None and not isinstance(exclude_groups, list):
        raise HTTPException(
            status_code=400, detail="a bundle's exclude_groups must be a list of group names"
        )
    # `systems` is validated like `exclude_groups` and for the same reason: a bare
    # string is iterable, so writing it through would store one system per CHARACTER.
    # A non-list/tuple, or any non-str element, is a malformed request naming the
    # field - never a 500 from a later `tuple(...)`. The `or` short-circuits, so a
    # string is refused without being iterated.
    systems = bundle.get("systems")
    if systems is not None and (
        not isinstance(systems, (list, tuple))
        or any(not isinstance(value, str) for value in systems)
    ):
        raise HTTPException(
            status_code=400, detail="a bundle's systems must be a list of system names"
        )
    return bundle


def _plan_create_project(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `create-project` planner: one library-relative directory key in, three steps out.

    Two modes over one key. The DIRECTORY mode is the original: every registered
    file under the folder is a member unless the member rule excludes it, the name
    comes from `params["name"]` or the folder, and the cover is the engine's pick.
    The BUNDLE mode (`params["bundle"]`) is the confirmed detection row: the whole
    read half of the deleted `POST /bundles/create` door runs at plan time, so its
    refusals - an archive row, an unmet auto gate, an unoffered shape, an exclusion
    that cannot be honoured - are 409s the operator reads BEFORE submitting, and the
    members the run attaches are the ones the review named.
    """
    # A parameter this planner never reads must not become part of the reviewed
    # digest: the library-scan planner refuses unknown fields for the same reason.
    unknown = sorted(set(params) - CREATE_PROJECT_PARAMS)
    if unknown:
        raise HTTPException(
            status_code=400,
            detail=f"create-project takes only name and bundle: {unknown} are not part of this workflow",
        )
    key = (target or "").strip().strip("/")
    if not key:
        raise HTTPException(
            status_code=409,
            detail="the target must be a library-relative directory key (not the library root)",
        )
    if params.get("bundle") is not None:
        return _plan_create_project_from_bundle(session, key, params)

    assets = bundle_service.registered_assets(session, key)
    if not assets:
        raise HTTPException(status_code=409, detail=f"no registered files under {key!r}")
    # The one owner of the member rule, through its public name (Mf-215n promoted
    # the alias, so this door no longer reaches for a private one).
    member_set = bundle_service.members_of(key, assets)
    entries = list(member_set.entries)

    groups: dict = {}
    for entry in entries:
        group_name = _group_of(entry.rel_path)
        group = groups.setdefault(group_name, {"name": group_name, "members": 0, "models": 0})
        group["members"] += 1
        if entry.role == library_scan.MODEL:
            group["models"] += 1
    group_list = list(groups.values())

    # Named and deduped FIRST: the "already a member" exclusion needs to know which
    # project this plan's own create would answer, so it never excludes the members
    # of that project.
    name = (params.get("name") or "").strip() or key.rsplit("/", 1)[-1]
    existing = project_create_service.find_existing_project(session, key=key, name=name)
    _refuse_taken_name(session, existing, name)

    members, excluded = _excluded_members(session, key, entries, existing)

    if not members:
        raise HTTPException(
            status_code=409, detail=f"nothing to create from {key!r}: every file under it is excluded"
        )

    cover = bundle_service.cover_for_registered([entry.asset for entry in members], None)

    count = len(members)
    asset_ids = [entry.asset.id for entry in members]
    cover_asset_id = cover.get("asset_id")
    steps = [
        {
            "index": 0,
            "op": "create-project",
            "summary": f"create project {name!r} from {count} member file(s)",
            "args": {
                "key": key,
                "name": name,
                "members": [
                    {"asset_id": entry.asset.id, "path": entry.asset.path} for entry in members
                ],
                "cover_asset_id": cover_asset_id,
            },
        },
        {
            "index": 1,
            "op": "verify-members",
            "summary": f"verify {count} member file(s) landed in the project",
            "args": {"project_step": 0, "asset_ids": asset_ids},
        },
        {
            "index": 2,
            "op": "verify-cover",
            "summary": "verify the project's cover",
            "args": {"project_step": 0, "cover_asset_id": cover_asset_id},
        },
    ]
    review = {
        "workflow": "create-project",
        "target": key,
        "moves": 0,
        "creates": 0 if existing else 1,
        "adopts": count,
        "deletes": 0,
        "members": count,
        "groups": group_list,
        "cover": {
            "asset_id": cover.get("asset_id"),
            "rel_path": cover.get("rel_path"),
            "reason": cover.get("reason"),
        }
        if cover.get("asset_id")
        else None,
        "excluded": excluded,
        # The create's NAME has exactly one source: this plan. The one project the
        # create would make is emitted (or, when it dedupes against an existing
        # project, an empty list) in ALL FOUR mode x case combinations - both
        # planners, existing and not - so the reviewed digest moves once, now, and
        # never again when only one branch starts emitting it.
        "projects": [] if existing else [{"name": name, "root": key, "members": count}],
        "existing_project_id": existing.project.id if existing else None,
        "existing_project_name": existing.project.name if existing else None,
    }
    return steps, review, [key]


def _refuse_taken_name(
    session: Session, existing: Optional[project_create_service.ExistingProject], name: str
) -> None:
    """Refuse at review time a name another project holds.

    A group left out of a project can suggest that project's own name, because both
    were read from one README. Left to the run, the clash fails after the folder moved.
    """
    if existing is None and project_create_service.find_existing_project(session, name=name) is not None:
        raise HTTPException(
            status_code=409, detail=f"a project named {name!r} already exists; choose another name"
        )


def _plan_create_project_from_bundle(session: Session, key: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The confirmed-detection-row mode of `create-project`: the click, without its door.

    Every refusal is the create's own, raised at PLAN time: ``resolve_create`` reads
    the row, the auto gate, the metadata map, the cover request, the exclusions and
    the member set exactly as the deleted route did, and its ``refusal`` becomes this
    plan's 409. Nothing is written by planning, and the run executes the member list
    the review named - the operator approves a file set, not a folder to re-read.

    The steps are the directory mode's steps with the bundle's own facts handed in:
    `model_ids`, `groups` and `marker` are what the row measured, `metadata` is what
    the operator accepted, `dedupe` is the identity this door holds (the key, the
    twin archive, the vendor URL, the name and the MODEL containment set) and
    `refuse` is the contains-bundles belt. `create_origin`/`project_origin` are the
    detection door's pair, so a project made here is the project the deleted route
    made.

    Scope B: this is the ONE import door that moves at import time. It knows its
    destination before it writes anything, so `_bundle_filing` answers whether the
    folder moves and why not, and a `move` step is PREPENDED when it does - both
    the step list and the review then name the paths the files will LAND at, not
    the ones they sit at now. The placement block's `unconfirmed` entry carries the
    filing's own disposition and note: `refused` for a row held back under an
    unconfirmed maker, or `top-level` with the confirm-maker note for a row the
    engine lifted out of the import area. Blast radius, stated: every bundle plan
    gains the `placement` block and therefore a new `plan_digest`; when nothing
    moves the steps and every other review key are unchanged, and the block says why.
    """
    bundle = _bundle_item_params(params.get("bundle"))
    item = bundle_service.BundleCreateItem(
        key=key,
        name=params.get("name"),
        shape=bundle.get("shape"),
        name_only=bool(bundle.get("name_only")),
        exclude_groups=tuple(bundle.get("exclude_groups") or ()),
        auto=bool(bundle.get("auto")),
        cover=bundle.get("cover"),
        metadata=bundle.get("metadata"),
        # An ABSENT `systems` is not an empty one: absent lets `auto` decide, empty says
        # the operator accepted nothing at all.
        systems=None if bundle.get("systems") is None else tuple(bundle["systems"]),
    )
    lookup = bundle_service.bundle_lookup(key)
    if lookup is None:
        # The split planner's own sentence: a key no row names is not a folder to
        # plan against, whatever the client typed.
        raise HTTPException(status_code=409, detail=f"unknown bundle: {key}")
    asset_index = project_create_service.project_assets_index(session)
    resolution = bundle_service.resolve_create(session, item, lookup, asset_index=asset_index)
    if resolution.refusal is not None:
        raise HTTPException(status_code=409, detail=resolution.refusal)

    name = resolution.name or ""
    existing = project_create_service.find_existing_project(session, key=key, name=name)
    _refuse_taken_name(session, existing, name)
    # Scope B: a bundle create knows its destination before it writes anything, so
    # it MOVES at import time - the move step is part of the reviewed plan, not a
    # second operation the operator has to remember to run afterwards.
    answer = placement_service.decide(session, key)
    filing = _bundle_filing(session, key, existing, answer)
    pair = filing["pair"]
    move = None if pair is None else {"from": pair.source, "to": pair.target, "kind": "dir"}
    moves = [] if move is None else [move]
    destination = os.path.dirname(pair.target) if pair is not None else ""
    # A destination AT the library root needs no folder row: `creates` is what the
    # run would make, and the root is not a directory that has to be created. The
    # sentence says "the top level" rather than "under /", which names nothing.
    destinations = [destination] if destination not in ("", ".") else []
    placement_sentence = (
        f"will be moved under {destination}/"
        if destinations
        else "will be moved to the top level of the library"
    )
    # `archive_reads.cached` is the rows this plan answered FROM THE CACHE. It is
    # deliberately not read off the decision's own `harvest`: `proposal_engine
    # .placement()` declares that key as None and only `placement_rows` fills it, so
    # reading it here would be a counter that is structurally always zero. What the
    # wire says is what happened - one cached row, no bytes read.
    cached_reads = 0 if answer is None else 1

    # The census is the member rule's own answer, over exactly the files the
    # resolution kept: `resolution.members` decides WHO, `members_of` names WHAT each
    # one is, and the two cannot disagree because the second call classifies the very
    # rows the first one selected.
    entries = {
        entry.asset.id: entry
        for entry in bundle_service.members_of(
            key, bundle_service.registered_assets(session, key)
        ).entries
    }
    groups: dict = {}
    by_role = {
        role: 0
        for role in (
            library_scan.MODEL,
            library_scan.IMAGE,
            library_scan.TEXT,
            library_scan.ARCHIVE,
            library_scan.OTHER,
        )
    }
    for member in resolution.members:
        entry = entries.get(member.asset_id)
        if entry is None:  # pragma: no cover - both sides read the same rows
            raise RuntimeError(
                f"the plan resolved member {member.path!r} that the member rule does not register"
            )
        group_name = _group_of(entry.rel_path)
        group = groups.setdefault(group_name, {"name": group_name, "members": 0, "models": 0})
        group["members"] += 1
        if entry.role == library_scan.MODEL:
            group["models"] += 1
        by_role[entry.role] = by_role.get(entry.role, 0) + 1
    group_list = list(groups.values())
    count = len(resolution.members)
    if sum(group["members"] for group in group_list) != count or sum(by_role.values()) != count:
        raise RuntimeError(
            f"the bundle review census diverged: {count} members against "
            f"{sum(group['members'] for group in group_list)} grouped and "
            f"{sum(by_role.values())} by role"
        )

    # Every group the operator excluded, named with its reason. The create will not
    # attach it and no project will hold it: it stays a bundle ROW of its own, which
    # is what makes the exclusion meaningful rather than a deletion.
    excluded = [
        {
            "path": f"{key}/{group_name}",
            "reason": "you left this out, so it comes back to Review as a row of its own",
        }
        for group_name in sorted(resolution.excluded_names)
    ]

    members = [
        {"asset_id": member.asset_id, "path": _move_path(member.path, moves)}
        for member in resolution.members
    ]
    cover_asset_id = (resolution.cover or {}).get("asset_id")
    # The cover's path is projected for the same reason every other path is: the
    # review names where the file will LAND, and the fold moves it there.
    cover_rel_path = (resolution.cover or {}).get("rel_path")
    if isinstance(cover_rel_path, str):
        cover_rel_path = _move_path(cover_rel_path, moves)
    dedupe = resolution.dedupe
    # A COPY, never the resolution's own dict: `move_marker` returns a fresh one.
    # The same helper the RUN applies, so the reviewed plan and the run cannot
    # disagree - a `cover.rel_path` (or an archive inside the moved subtree) is
    # projected in the review exactly as the move will project it.
    marker = marker_paths.move_marker(
        resolution.marker or {},
        [(move["from"], move["to"], move["kind"]) for move in moves],
    )
    # The move step, when there is one, is index 0 and every other index follows
    # it: the create's own `project_step` references must agree with the numbering.
    base = 1 if moves else 0
    steps: List[dict] = []
    if moves:
        steps.append(
            {
                "index": 0,
                "op": "move",
                "summary": f"move the project folder under {destination!r}"
                if destinations
                else "move the project folder to the top level of the library",
                "args": {
                    "key": key,
                    "pairs": [
                        [entry["from"], entry["to"], entry["kind"]] for entry in moves
                    ],
                    "creates": destinations,
                    # The SOURCE parent's rows, snapshotted before anything moves: the
                    # move retires a row whose directory it emptied, and a scan never
                    # deletes rows, so nothing else would.
                    "folders": _folders_of(session, [os.path.dirname(key)]),
                },
            }
        )
    steps.append(
        {
            "index": base,
            "op": "create-project",
            "summary": f"create project {name!r} from {count} member file(s)",
            "args": {
                "key": _move_path(key, moves),
                "name": name,
                "members": members,
                # What the row measured, handed in rather than re-read: the marker's
                # `attached` counts and the group block are only honest when both
                # come from the reviewed plan.
                "model_ids": list(resolution.model_ids),
                "marker": marker,
                # The group list and the operator's exclusions, so the marker's group
                # block is rebuilt from the SAME two inputs `resolve_create` stamped
                # it with - the excluded names are what make `included: False`
                # survive the verb's own group merge.
                "groups": list(resolution.groups),
                "excluded_groups": sorted(resolution.excluded_names),
                "cover_asset_id": cover_asset_id,
                "metadata": resolution.metadata,
                # The catalogue systems the review accepted. Part of the reviewed step
                # so the run writes what the operator approved, and in the SAME create
                # step so undo takes the project and its systems together.
                "systems": list(resolution.systems or ()),
                # The dedupe identity, JSON-safe: the runner rebuilds the same
                # `Dedupe` from it, so the run asks the question the review described.
                # Its key is the PROJECTED one: the folder moves before the
                # create asks whether a project already owns it.
                "dedupe": {
                    "key": _move_path(dedupe.key, moves) if dedupe else None,
                    "archive": dedupe.archive if dedupe else None,
                    "source_url": dedupe.source_url if dedupe else None,
                    "name": dedupe.name if dedupe else None,
                    "assets": True,
                    "containment": list(dedupe.containment or ()) if dedupe else [],
                },
                "refuse": resolution.refuse,
                "create_origin": project_create_service.ORIGIN_DETECTION,
                "project_origin": "imported",
            },
        }
    )
    steps.append(
        {
            "index": base + 1,
            "op": "verify-members",
            "summary": f"verify {count} member file(s) landed in the project",
            "args": {"project_step": base, "asset_ids": [member["asset_id"] for member in members]},
        }
    )
    steps.append(
        {
            "index": base + 2,
            "op": "verify-cover",
            "summary": "verify the project's cover",
            "args": {"project_step": base, "cover_asset_id": cover_asset_id},
        }
    )
    review = {
        "workflow": "create-project",
        "target": key,
        "moves": len(moves),
        "creates": 0 if existing else 1,
        "adopts": count,
        "deletes": 0,
        "members": count,
        "groups": group_list,
        "by_role": by_role,
        "cover": {
            "asset_id": (resolution.cover or {}).get("asset_id"),
            "rel_path": cover_rel_path,
            "reason": (resolution.cover or {}).get("reason"),
        }
        if cover_asset_id
        else None,
        # NOT projected: these are bundle rows that STAY where they are, and a
        # review naming a path the plan never wrote would be a lie.
        "excluded": excluded,
        "existing_project_id": existing.project.id if existing else None,
        "existing_project_name": existing.project.name if existing else None,
        "move_list": [
            {
                "source": entry["from"],
                "target": entry["to"],
                "kind": entry["kind"],
                "action": "move",
            }
            for entry in moves
        ],
        # The create's NAME has exactly one source: this plan. The one project the
        # create would make is emitted (or, when it dedupes against an existing
        # project, an empty list) in ALL FOUR mode x case combinations - both
        # planners, existing and not - so the reviewed digest moves once, now, and
        # never again when only one branch starts emitting it.
        "projects": []
        if existing
        else [{"name": name, "root": _move_path(key, moves), "members": count}],
        # The placement block is served for a bundle create too: the operator
        # reads "will be moved under X/" BEFORE approving, and when nothing moves
        # the same block says why. Every other key above is unchanged when there
        # is no move, so the only thing a bundle plan with no move changes on the
        # wire is this block - and, with it, the plan digest.
        "placement": _placement_block(
            moves=len(moves),
            stays=0,
            refused=0,
            folders=destinations if moves else [],
            sentence=placement_sentence if moves else filing["reason"],
            nothing_reason=None if moves else filing["reason"],
            unconfirmed=[
                {
                    "path": key,
                    "name": filing["name"],
                    "href": filing["href"],
                    "disposition": filing.get("disposition", "refused"),
                    "note": filing.get("note", ""),
                }
            ]
            if filing.get("href")
            else [],
            cached_reads=cached_reads,
        ),
    }
    return steps, review, [key]


# --- split-and-create --------------------------------------------------------


def _move_path(path: str, moves: Sequence[dict]) -> str:
    """Where a storage-relative path will live once the move list has run, in order.

    A thin delegate on purpose: `marker_paths.move_path` is the ONE owner of the
    rule, so the review's member paths, step keys, dedupe key and project root
    are projected by the same code the run uses for the marker.
    """
    return marker_paths.move_path(
        path, [(move["from"], move["to"], move["kind"]) for move in moves]
    )


def _under(path: str, root: str) -> bool:
    """Whether `path` is `root` or sits below it, on a segment boundary."""
    return path == root or path.startswith(root + "/")


def _folder_snapshot(session: Session, key: str) -> List[dict]:
    """The folder rows at or below `key`, as the move step's retirement scope.

    Read BEFORE anything moves, and its ids are the only ids the step is entitled
    to retire: `move()` retires nothing by default, and an unscoped sweep would
    delete a row another request had just created. The whole row travels (id,
    name, tags_json, parent_id, storage_path) because the emptied container row
    IS deleted, and `move_ledger`'s reversal rewrites rows it finds - it cannot
    recreate one that is gone.
    """
    rows: List[dict] = []
    for folder in session.exec(select(Folder)):
        path = folder.storage_path or ""
        if not path or not _under(path, key):
            continue
        rows.append(
            {
                "id": folder.id,
                "name": folder.name,
                "tags_json": folder.tags_json,
                "parent_id": folder.parent_id,
                "storage_path": folder.storage_path,
            }
        )
    rows.sort(key=lambda entry: ((entry["storage_path"] or ""), entry["id"]))
    return rows


def _folders_of(session: Session, keys: Sequence[str]) -> List[dict]:
    """`_folder_snapshot` for several keys at once, deduped by row id.

    A relocate snapshots the SOURCE directories of its moves, not the
    destination: the move retires a row whose directory it emptied, and a scan
    never deletes rows, so nothing else would. Two moves out of one folder must
    not snapshot it twice.
    """
    rows: dict = {}
    for key in sorted({item for item in keys if item}):
        for entry in _folder_snapshot(session, key):
            rows.setdefault(entry["id"], entry)
    return sorted(rows.values(), key=lambda entry: ((entry["storage_path"] or ""), entry["id"]))


def _project_root_above(session: Session, path: str) -> Optional[Tuple[str, str]]:
    """The project whose folder is at or above `path`, as `(name, root)`.

    A project's root is the `_bundle` marker's key - and, for an archive extract,
    the folder it was built from, which the marker keeps as `rel_dir`. A project a
    human made by hand carries no marker and therefore no recorded root: it cannot
    be seen here, and the plan says so in its risks rather than guessing a root
    from asset prefixes, which would refuse ordinary moves.
    """
    for project in session.exec(select(Project)):
        marker = project_create_service.marker_of(project.metadata_json)
        for candidate in (marker.get("key"), marker.get("rel_dir")):
            root = str(candidate or "").strip().strip("/")
            if root and (path == root or path.startswith(root + "/")):
                return project.name, root
    return None


def _bundle_filing(session: Session, key: str, existing, answer) -> dict:
    """Whether a bundle create should move its folder first, and why not when it does not.

    `answer` is `placement_service.decide(session, key)` handed IN rather than taken
    here, so one plan decides the library once: the caller reads the same answer for
    its `archive_reads` counter and for the review.

    A bundle create is the one import door that knows its destination before it
    writes anything, so the review can say `will be moved under Artisan Guild/`
    BEFORE the operator approves. Every reason it does not move is stated in the
    same answer: a review that shows no move step and no reason is the false state
    this shape exists to prevent.

    The consent boundary is `_plan_relocate`'s, for the same reason: a maker who is
    only a suggestion never names a folder this create moves into, and the boundary
    only holds when the destination is actually UNDER that maker (the engine's
    import-area filing lifts an unconfirmed row strictly inside the configured area
    to the top level, `rule == "import-area"`, which is not a move under the
    suggestion). A row the engine lifted to the top level therefore MOVES and
    carries the unconfirmed-maker entry with disposition `top-level` and the
    confirm-maker note, so the create-project `placement` block says why the folder
    left the import area. It is asked of a MOVE, not of a name - `not answer.in_place`,
    exactly as the relocate planner asks it (`Mf-1ifv`), because a row the engine
    leaves where it is has nothing to refuse and the engine's own sentence is the
    reason to show. A move placement wants but the pair questions refuse is a
    plan-time 409 - never a `Clobbered` at run time, after the create step has
    already written a project.
    """
    if existing is not None:
        return {
            "pair": None,
            "reason": "the project already exists, so nothing is moved - the folder stays where it is",
        }
    if answer is None or answer.state == placement_service.STATE_NEVER_MEASURED:
        return {
            "pair": None,
            "reason": "the Curator has not measured this bundle, so it is created where it is and nothing is moved",
        }
    decision = answer.decision or {}
    if answer.state == placement_service.STATE_NOT_CANDIDATE:
        return {
            "pair": None,
            "reason": (
                "the row is inside another bundle's tree, so it is not moved separately; "
                "it is created where it is and nothing is moved"
            ),
        }
    if answer.error is not None:
        return {
            "pair": None,
            "reason": (
                "the Curator stored facts this bundle cannot be decided from "
                f"({answer.error}); it is created where it is and nothing is moved"
            ),
        }
    if decision.get("archive_only"):
        return {
            "pair": None,
            "reason": f'"{key}" is an archive, not a folder; it is created where it is and nothing is moved',
        }
    if decision.get("kind") == "undecided":
        return {
            "pair": None,
            "reason": f'the Curator could not decide "{key}": {decision.get("evidence") or ""}',
        }
    blocker = placement_service.unconfirmed_maker_blocker(answer)
    if blocker is not None:
        maker = blocker["maker"]
        return {
            "pair": None,
            "reason": (
                f'"{key}" would be moved under "{maker}" if "{maker}" were '
                "confirmed, but it is only a suggestion, so nothing moves - confirm the "
                "maker first at /review/vocabulary"
            ),
            "name": maker,
            "href": blocker["href"],
            "disposition": "refused",
            "note": "",
        }
    if answer.in_place:
        return {
            "pair": None,
            "reason": (
                f'already in place: "{key}" is where placement wants it '
                f'({decision.get("rule") or ""})'
            ),
        }
    pair = move_service.Pair(key, str(decision.get("proposed") or ""), "dir")
    inside = _project_root_above(session, pair.target)
    if inside is not None:
        raise HTTPException(
            status_code=409,
            detail=(
                f'the destination "{pair.target}" is inside the project "{inside[0]}" '
                f"({inside[1]}); a project is never moved into another project"
            ),
        )
    findings = move_service.preflight_refusals([pair], session, move_service.storage_root())
    if findings:
        raise HTTPException(status_code=findings[0]["status"], detail=findings[0]["detail"])
    filing = {"pair": pair, "reason": None}
    proposed = str(decision.get("proposed") or "")
    if (
        decision.get("rule") == "import-area"
        and answer.maker
        and not answer.confirmed
        and "/" not in proposed
    ):
        filing.update({
            "name": answer.maker,
            "href": "/review/vocabulary",
            "disposition": "top-level",
            "note": f"confirm '{answer.maker}' and re-run to file it under the maker",
        })
    return filing


def _detection_marker(row: dict, shape: str, root_rel: str) -> dict:
    """The detection marker a hoisted folder's project carries.

    The SAME vocabulary the detected-bundle arrange wrote, and read from the
    container's own row through `bundle_service.row_for_key`: the project this
    creates was made from that folder, so its provenance is the row the operator
    saw, not a second reading of the disk.
    """
    archive = row.get("archive") or {}
    rule = None
    for match in row.get("matches") or []:
        if isinstance(match, dict) and match.get("shape") == shape:
            rule = match.get("rule")
            break
    return {
        "key": root_rel,
        "detector": row.get("detector") or "",
        "confidence": row.get("confidence") or "",
        "shape": shape,
        "rule": rule or row.get("detector") or "",
        "rel_dir": root_rel,
        "archive": archive.get("rel_path"),
        "twin_verified": archive.get("twin_verified") if row.get("archive") else None,
    }


def _hoisted_groups(facts: proposal_engine.Facts, key: str, root: str) -> List[dict]:
    """A hoisted folder's OWN groups, read off the container's single walk.

    The engine measured the container, so the hoisted child's subdirectories are
    already in `facts.groups` as the children of the node whose path is the child.
    They are what the project's marker must carry: the container's own group list
    would name folders that are now siblings of the project, not parts of it.
    """
    child = root[len(key) + 1:] if root.startswith(key + "/") else ""
    if not child:
        return []
    stack = list(facts.groups)
    while stack:
        node = stack.pop()
        if node.get("path") == child:
            return bundle_service.wire_groups(node.get("children") or [])
        stack.extend(node.get("children") or [])
    return []


def _plan_split_and_create(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `split-and-create` planner: hoist a container's folders, then create one project each.

    A COMPOSITION, and every plan-time refusal is the primitive's own:
    `proposal_engine` decides which moves the shape implies,
    `move_service.preflight_refusals` answers every question about a pair, and the
    member rule is the one `_excluded_members` shares with `create-project`.
    Nothing here re-implements a question another module owns.

    The step order is `move` FIRST and the creates after - deliberately the
    reverse of the detected-bundle arrange, whose projects-first order existed to
    keep its own marker ledger durable before a byte moved. Here the operation's
    step rows are that record, and the semantics this workflow owes are that a
    refusal at the move step stops before any project exists, which the mover's
    batch pre-flight makes structural rather than conventional.

    The review carries the move list AND the projects, because the operator
    approves both halves in one action: the moves are what the app will do, and
    the projects are the outcome they named.
    """
    key = (target or "").strip().strip("/")
    if not key:
        raise HTTPException(
            status_code=409,
            detail="the target must be a library-relative directory key (not the library root)",
        )
    shape = (params.get("shape") or "").strip() or DEFAULT_SPLIT_SHAPE
    if shape not in proposal_engine.SPLIT_SHAPES:
        raise HTTPException(
            status_code=409,
            detail=(
                f"{shape!r} is not a split shape; this workflow enacts "
                + ", ".join(repr(known) for known in proposal_engine.SPLIT_SHAPES)
            ),
        )

    row = bundle_service.row_for_key(key)
    if row is None:
        raise HTTPException(status_code=409, detail=f"unknown bundle: {key}")
    if row.get("blocked_reason") == bundle_service.ARCHIVE_ONLY:
        raise HTTPException(
            status_code=409,
            detail=(
                "this row is an archive: extract it first with the extract operation "
                "(POST /operations/plan with workflow 'extract'), then split the folder it "
                "produced (the split never copies or unpacks)"
            ),
        )

    root_path = Path(bundle_service.STORAGE)
    facts = proposal_engine.measure(str(root_path / key), key)
    moves = proposal_engine.arrange_moves(facts, shape)
    if not moves:
        raise HTTPException(
            status_code=409,
            detail=(
                f"this shape would change nothing: {key!r} has no top folder holding models to hoist; "
                "a folder that is already one product is created, not split"
            ),
        )
    if len(moves) > MAX_SPLIT_MOVES:
        raise HTTPException(
            status_code=409,
            detail=(
                f"{key!r} needs {len(moves)} moves, above the declared cap of {MAX_SPLIT_MOVES}; "
                "nothing moved"
            ),
        )
    if seams.scan_status().get("running"):
        raise HTTPException(
            status_code=409,
            detail=f"a library scan is running; nothing was moved for {key!r}. Try again when it finishes",
        )

    pairs = [move_service.Pair(move["from"], move["to"], move["kind"]) for move in moves]
    refusals = move_service.preflight_refusals(pairs, session, root_path)
    if refusals:
        # The primitive's own sentence and its own status, never a second copy of
        # the rule: a plan that says a different thing from the run is the drift
        # this delegation exists to prevent.
        first = refusals[0]
        raise HTTPException(status_code=first["status"], detail=first["detail"])

    roots: List[str] = []
    for move in moves:
        if move["kind"] != "dir" or move["to"] in roots:
            continue
        roots.append(move["to"])
    if not roots:
        raise HTTPException(
            status_code=409, detail=f"{key!r} has no folder to hoist into a project"
        )

    # The member rule asked ONCE over the registered files, then every path
    # projected through the move list: a member's path on the wire is the path it
    # will HAVE, because the create step executes the set the operator reviewed.
    entries = list(bundle_service.members_of(key, bundle_service.registered_assets(session, key)).entries)
    projected = [(entry, _move_path(entry.asset.path, moves)) for entry in entries]

    creates = sorted({os.path.dirname(move["to"]) for move in moves} - {"", "."})

    projects: List[dict] = []
    excluded: List[dict] = []
    create_steps: List[dict] = []
    assigned: set = set()
    dropped: set = set()
    for position, root in enumerate(roots):
        name = proposal_engine.folder_title(os.path.basename(root))
        existing = project_create_service.find_existing_project(session, key=root, name=name)
        if existing is not None:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"a project already covers {root!r}; the split would hoist a folder onto it, so "
                    "nothing was planned"
                ),
            )
        bucket = [entry for entry, path in projected if _under(path, root)]
        kept, root_excluded = _excluded_members(session, root, bucket, existing)
        excluded.extend(root_excluded)
        if not kept:
            raise HTTPException(
                status_code=409,
                detail=f"nothing to create from {root!r}: every file under it is excluded",
            )
        kept_ids = {entry.asset.id for entry in kept}
        # Two different silences: a file the MEMBER RULE dropped already carries its
        # own reason above, and a file no root would hold is named below. Keeping the
        # two apart is what stops one path being served twice with contradictory
        # reasons.
        dropped.update({entry.asset.id for entry in bucket} - kept_ids)
        members = [
            (entry, path) for entry, path in projected if _under(path, root) and entry.asset.id in kept_ids
        ]
        assigned.update(kept_ids)
        cover = bundle_service.cover_for_registered([entry.asset for entry in kept], None)
        groups = _hoisted_groups(facts, key, root)
        projects.append({"name": name, "root": root, "members": len(members)})
        create_index = 1 + 2 * position
        create_steps.append(
            {
                "index": create_index,
                "op": "create-project",
                "summary": f"create project {name!r} from {len(members)} member file(s)",
                "args": {
                    "key": root,
                    "name": name,
                    "members": [
                        {"asset_id": entry.asset.id, "path": path} for entry, path in members
                    ],
                    "model_ids": [
                        entry.asset.id for entry, _path in members if entry.role == library_scan.MODEL
                    ],
                    "groups": groups,
                    "marker": _detection_marker(row, shape, root),
                    "cover_asset_id": cover.get("asset_id"),
                },
            }
        )
        create_steps.append(
            {
                "index": create_index + 1,
                "op": "verify-members",
                "summary": f"verify {len(members)} member file(s) landed in project {name!r}",
                "args": {
                    "project_step": create_index,
                    "asset_ids": [entry.asset.id for entry, _path in members],
                },
            }
        )

    # Everything the split leaves behind is NAMED, with a reason: a registered file
    # that sits at the container's root is not under any folder the shape hoists, so
    # no project would ever hold it, and the operator must not have to discover that
    # from a member count.
    for entry, path in projected:
        if entry.asset.id in assigned or entry.asset.id in dropped:
            continue
        excluded.append(
            {
                "path": path,
                "reason": "not inside one of the folders the split hoists, so no project would hold it",
            }
        )

    steps = [
        {
            "index": 0,
            "op": "move",
            "summary": f"move {len(moves)} top folder(s) out of {key!r}",
            "args": {
                "key": key,
                "pairs": [[pair.source, pair.target, pair.kind] for pair in pairs],
                "creates": creates,
                "folders": _folder_snapshot(session, key),
            },
        },
        *create_steps,
    ]
    review = {
        "workflow": "split-and-create",
        "target": key,
        "moves": len(moves),
        "creates": len(projects),
        "adopts": 0,
        "deletes": 0,
        "members": sum(project["members"] for project in projects),
        "groups": [],
        "cover": None,
        "excluded": excluded,
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [
            {
                "source": move["from"],
                "target": move["to"],
                "kind": move["kind"],
                "action": move["action"],
            }
            for move in moves
        ],
        "projects": projects,
    }
    return steps, review, [key, *roots]


def _relocate_selection(target: str, params: dict) -> Optional[List[str]]:
    """The paths a relocate acts on when the operator NAMED them, else None.

    `paths` is a FILTER over the library-wide answer, never a re-scope: a
    placement destination is a top-level folder, so deciding a row inside a scope
    would propose `import/Pool/Artisan Guild/x`. An explicitly named path that no
    pass has measured is still selected - and refused by name later - because the
    operator asked about that path and silence would be a lie.
    """
    if "paths" not in params:
        return None
    given = params.get("paths")
    if not isinstance(given, (list, tuple)) or not all(isinstance(item, str) for item in given):
        raise HTTPException(
            status_code=400,
            detail="relocate takes 'paths' as a list of library-relative paths",
        )
    return sorted({item.strip().strip("/") for item in given if item.strip().strip("/")})


# `placement_service` owns WHICH state a cached row is in; this module owns every
# word the operator reads about it. All three sentences are PATH-FREE on purpose:
# identical reasons group into one line, and a sentence carrying a path could
# never group.
NOT_CANDIDATE_REASON = "inside the project's own tree, so it is not moved separately"
NEVER_MEASURED_REASON = "the Curator has not measured this yet - run a pass"
UNREADABLE_REASON = (
    "the Curator stored facts this row cannot be decided from ({error}); the plan does not guess"
)


def _relocate_sentence(
    moves: int,
    stays: int,
    refused: int,
    not_candidates: int = 0,
    out_of_import: int = 0,
) -> str:
    """The review's one sentence, so the counts and the reason cannot disagree.

    A plan with no moves ALWAYS states why, and the two zeros are two different
    facts: nothing to do is not the same as nothing permitted. A row that is not a
    candidate was never a question, so its count is its own clause rather than a
    refusal. Moves whose source sits inside the configured import area are the
    import-area filing, so when any are present the sentence says how many of the
    moves leave the import area.
    """
    if moves and out_of_import == moves:
        return (
            f"{moves} project{'' if moves == 1 else 's'} move out of the import area, "
            f"{stays} stay, {refused} refused - each refusal names the path and the "
            "reason it cannot move"
        )
    if moves and 0 < out_of_import < moves:
        return (
            f"{moves} project{'' if moves == 1 else 's'} move ({out_of_import} out of the "
            f"import area), {stays} stay, {refused} refused - each refusal names the path "
            "and the reason it cannot move"
        )
    if moves:
        return (
            f"{moves} project{'' if moves == 1 else 's'} move, {stays} stay, {refused} refused - "
            "each refusal names the path and the reason it cannot move"
        )
    if refused:
        return f"nothing can be moved: {refused} row(s) are refused, each with its reason below"
    if not_candidates:
        return (
            f"nothing to move: {stays} row(s) are already where placement wants them; "
            f"{not_candidates} row(s) are inside the project's own tree and are not "
            "moved separately"
        )
    return f"nothing to move: {stays} row(s) are already where placement wants them"


def _grouped(entries: Sequence[dict]) -> List[dict]:
    """Identical reasons collapsed into one line, in first-seen (sorted) order."""
    groups: dict = {}
    for entry in entries:
        group = groups.get(entry["reason"])
        if group is None:
            groups[entry["reason"]] = {
                "path": entry["path"],
                "reason": entry["reason"],
                "count": 1,
                "paths": [entry["path"]],
            }
            continue
        group["paths"].append(entry["path"])
        group["count"] = len(group["paths"])
    return list(groups.values())


def _placement_block(
    *,
    moves: int,
    stays: int,
    refused: int,
    folders: Sequence[str],
    sentence: str,
    nothing_reason: Optional[str],
    stay: Sequence[dict] = (),
    unconfirmed: Sequence[dict] = (),
    cached_reads: int = 0,
    not_candidates: int = 0,
) -> dict:
    """The review's placement block, assembled in ONE place.

    Two workflows carry it - `relocate` over a selection, and a bundle create that
    will be moved - and a block assembled twice is a block whose key sets drift
    while the schema keeps the union. `archive_reads` is on the wire so "this plan
    opened nothing" is a fact the operator can check, not a claim in a comment.
    """
    return {
        "moves": moves,
        "stays": stays,
        "refused": refused,
        "not_candidates": not_candidates,
        "folders": list(folders),
        "sentence": sentence,
        "nothing_reason": nothing_reason,
        "stay": list(stay),
        "unconfirmed": list(unconfirmed),
        "archive_reads": {"read": 0, "cached": cached_reads},
    }


def _plan_relocate(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """Move project folders under the maker and site folders placement proposes.

    Everything here is READ off the Curator's cached decision, never recomputed and
    never inferred: `moves` and `in_place` come from the engine's own field, the
    destination is the engine's `proposed`, and every question about a PAIR
    (destination taken, case-only collision, pinned row, cross-device, missing
    source, hidden destination) is `move_service.preflight_refusals`' answer with
    its own sentence. The one rule this planner owns is placement's own: a maker
    who is only a SUGGESTION does not get to name a folder.

    That refusal is load-bearing rather than belt-and-braces, and it is about MOVES.
    The engine may propose `parent=<a name nobody has confirmed>, moves == 1` - the
    `creator` rule does exactly that for a metadata creator that need not be a
    vocabulary member - so a planner that acted on `proposed` alone would invent a
    folder named after a suggestion. The refusal therefore holds where the action is,
    and only when the destination is actually UNDER the unconfirmed maker: the
    engine's import-area filing (`Mf-snso`) lifts a row inside the configured import
    area to the library top level, and a top-level `import/Foo -> Foo` is not a move
    under `Foo`.

    It does NOT hold for a row that is already in place, and that distinction is the
    whole of `Mf-1ifv`. Before it, the engine's `ancestor-maker` branch proposed the
    spelling of the folder a row sat in, so a row nested under an UNCONFIRMED container
    came back with `moves == 1` for a folder that had to be created, and this guard was
    the only thing stopping it. The engine now proposes the row's own parent for that
    case - `proposed == current`, `moves == 0` - and its own evidence sentence ("...so
    no new folder is named: the row belongs in the folder it is already in") is true by
    construction. Such a row belongs in `stays` with that sentence, so the guard is
    gated on `not answer.in_place`: refusing it here would replace a true
    explanation with a fresh falsehood ("would be moved under X") and hide the
    sentence the row's operator is owed.

    Rows strictly inside the configured import area are filed OUT of it by the
    engine: a confirmed maker files under its folder, an unconfirmed maker or no
    evidence files at the top level (`rule == "import-area"`). A top-level lift with
    an unconfirmed maker is recorded in `placement.unconfirmed` with disposition
    `top-level` and the confirm-maker note, alongside the refused rows that carry an
    href (disposition `refused`), deduped and sorted by path. `placement.unconfirmed`
    therefore lists both the refused unconfirmed-maker rows and the top-level lifts,
    and the review sentence and step summary name the import-area moves.

    A zero-move plan is served 200 WITH its review: the review is what the operator
    needs to read, and a 409 could not carry it.
    """
    unknown = sorted(set(params) - RELOCATE_PARAMS)
    if unknown:
        raise HTTPException(
            status_code=400,
            detail=f"relocate takes only paths: {unknown} are not part of this workflow",
        )
    key = (target or "").strip().strip("/")
    named = _relocate_selection(key, params)

    # The configured import area, resolved ONCE for the plan: a move whose SOURCE
    # sits inside it is the filing override (`import-area`).
    area = vocabulary_service.tunables(session).import_area

    answers = placement_service.decisions(session)
    if named is None:
        selected = sorted(path for path in answers if key == "" or _under(path, key))
    else:
        selected = named

    moves: List[move_service.Pair] = []
    stays: List[dict] = []
    refused: List[dict] = []
    not_candidates: List[dict] = []
    # Top-level lifts of unconfirmed makers, keyed by path: recorded here and
    # surfaced in `placement.unconfirmed` only for the pairs that survive the
    # cap/intra-plan/preflight checks.
    lifted: dict = {}
    cached_reads = 0
    for path in selected:
        answer = answers.get(path)
        if answer is None:
            # No row in the cache at all and a stub with no facts are one
            # operator-facing fact: nothing has measured this path yet.
            refused.append({"path": path, "reason": NEVER_MEASURED_REASON})
            continue
        decision = answer.decision or {}
        # One row answered from the cache, zero bytes read. `archive_reads.cached`
        # is deliberately NOT read off the decision's own `harvest`:
        # `proposal_engine.placement()` declares that key as None and only
        # `placement_rows` fills it, so reading it would be a counter that is
        # structurally always zero.
        cached_reads += 1
        # The state is branched on FIRST: an archive or member answer carries no
        # `archive_only` key and no `proposed`, so the branches below would plan a
        # `Pair(path, "")` out of it.
        if answer.state == placement_service.STATE_NOT_CANDIDATE:
            not_candidates.append({"path": path, "reason": NOT_CANDIDATE_REASON})
            continue
        if answer.state == placement_service.STATE_NEVER_MEASURED:
            refused.append({"path": path, "reason": NEVER_MEASURED_REASON})
            continue
        if answer.state == placement_service.STATE_UNREADABLE:
            refused.append({
                "path": path,
                "reason": UNREADABLE_REASON.format(error=answer.error),
            })
            continue
        if answer.error is not None:
            refused.append({
                "path": path,
                "reason": UNREADABLE_REASON.format(error=answer.error),
            })
            continue
        if decision.get("archive_only"):
            refused.append({
                "path": path,
                "reason": (
                    f'"{path}" is an archive, not a folder; extract it first and the '
                    "folder it makes can be placed"
                ),
            })
            continue
        if decision.get("kind") == "undecided":
            refused.append({
                "path": path,
                "reason": f'the Curator could not decide "{path}": {decision.get("evidence") or ""}',
            })
            continue
        blocker = placement_service.unconfirmed_maker_blocker(answer)
        if blocker is not None:
            # See the docstring: the consent boundary for a row the engine wants to
            # MOVE. An in-place row is never a move, whatever named its folder, and
            # a destination NOT under the maker (a top-level import-area lift) is
            # not a move under the suggestion either.
            maker = blocker["maker"]
            refused.append({
                "path": path,
                "reason": (
                    f'"{path}" would be moved under "{maker}" if "{maker}" '
                    "were confirmed, but it is only a suggestion, so nothing moves - "
                    "confirm the maker first at /review/vocabulary"
                ),
                "name": maker,
                "href": blocker["href"],
                "disposition": "refused",
                "note": "",
            })
            continue
        if answer.in_place:
            # "No evidence" is never a silent move: the row stays and its reason is
            # the engine's own sentence, verbatim.
            stays.append({"path": path, "reason": decision.get("evidence") or ""})
            continue
        proposed = str(decision.get("proposed") or "")
        if (
            decision.get("rule") == "import-area"
            and answer.maker
            and not answer.confirmed
            and "/" not in proposed
        ):
            lifted[path] = {
                "path": path,
                "name": answer.maker,
                "href": "/review/vocabulary",
                "disposition": "top-level",
                "note": f"confirm '{answer.maker}' and re-run to file it under the maker",
            }
        moves.append(move_service.Pair(path, proposed, "dir"))

    if len(moves) > MAX_RELOCATE_MOVES:
        raise HTTPException(
            status_code=409,
            detail=(
                f"this plan needs {len(moves)} moves, above the declared cap of "
                f"{MAX_RELOCATE_MOVES}; nothing moved - narrow the scope or name fewer paths"
            ),
        )

    # The pair questions are the primitive's, asked ONE PAIR AT A TIME so a
    # refusal keeps its own path and its own sentence: the batch answer names the
    # paths only inside prose, and the review has to list them. Sorted by source
    # first so an outer folder is seen before anything nested inside it, and the
    # two intra-plan questions are asked before the primitive's own.
    moves.sort(key=lambda pair: pair.source)
    root_path = move_service.storage_root()
    allowed: List[move_service.Pair] = []
    seen_targets: dict = {}
    for pair in moves:
        outer = next(
            (other for other in allowed if pair.source.startswith(other.source + "/")),
            None,
        )
        if outer is not None:
            refused.append({
                "path": pair.source,
                "reason": (
                    f'"{pair.source}" is inside the project folder "{outer.source}", and '
                    "a project whose folder holds another project is never moved separately"
                ),
            })
            continue
        target_key = pair.target.casefold()
        earlier = seen_targets.get(target_key)
        if earlier is not None:
            refused.append({
                "path": pair.source,
                "reason": (
                    f'"{pair.source}" and "{earlier.source}" would both move to '
                    f'"{pair.target}"; two projects cannot share one destination folder'
                ),
            })
            continue
        inside = _project_root_above(session, pair.target)
        if inside is not None:
            refused.append({
                "path": pair.source,
                "reason": (
                    f'the destination "{pair.target}" is inside the project "{inside[0]}" '
                    f"({inside[1]}); a project is never moved into another project"
                ),
            })
            continue
        findings = move_service.preflight_refusals([pair], session, root_path)
        if findings:
            refused.append({"path": pair.source, "reason": findings[0]["detail"]})
            continue
        seen_targets[target_key] = pair
        allowed.append(pair)
    moves = sorted(allowed, key=lambda pair: pair.source)
    stays.sort(key=lambda entry: entry["path"])
    refused.sort(key=lambda entry: entry["path"])
    not_candidates.sort(key=lambda entry: entry["path"])

    creates = sorted({os.path.dirname(pair.target) for pair in moves} - {"", "."})
    out_of_import = sum(
        1 for pair in moves if placement_service.inside_import_area(pair.source, area)
    )
    sentence = _relocate_sentence(
        len(moves), len(stays), len(refused), len(not_candidates), out_of_import
    )
    steps: List[dict] = []
    if moves:
        if out_of_import == len(moves):
            move_summary = f"move {len(moves)} project folder(s) out of the import area"
        elif out_of_import:
            move_summary = (
                f"move {len(moves)} project folder(s) under their maker and site folders "
                "and out of the import area"
            )
        else:
            move_summary = f"move {len(moves)} project folder(s) under their maker and site folders"
        steps.append({
            "index": 0,
            "op": "move",
            "summary": move_summary,
            "args": {
                # `key` is the SCOPE the operator asked about, kept for the record;
                # the moves themselves are absolute pairs.
                "key": key,
                "pairs": [[pair.source, pair.target, pair.kind] for pair in moves],
                "creates": creates,
                # Snapshotting the SOURCE parents is what lets the run retire a row
                # whose folder it emptied - a scan never deletes rows, so nothing
                # else would.
                "folders": _folders_of(session, [os.path.dirname(pair.source) for pair in moves]),
            },
        })
    accepted_sources = {pair.source for pair in moves}
    unconfirmed_entries = {
        entry["path"]: {
            "path": entry["path"],
            "name": entry["name"],
            "href": entry["href"],
            "disposition": entry.get("disposition", "refused"),
            "note": entry.get("note", ""),
        }
        for entry in refused
        if entry.get("href")
    }
    for path, entry in lifted.items():
        if path in accepted_sources:
            unconfirmed_entries.setdefault(path, entry)
    review = {
        "workflow": "relocate",
        "target": key,
        "moves": len(moves),
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": 0,
        "groups": [],
        "cover": None,
        "excluded": _grouped(refused + not_candidates),
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [
            {"source": pair.source, "target": pair.target, "kind": pair.kind, "action": "move"}
            for pair in moves
        ],
        "projects": [],
        # `creates` ARE the destination folders of the moves, so one list serves
        # both the step's args and the block the operator reads.
        "placement": _placement_block(
            moves=len(moves),
            stays=len(stays),
            refused=len(refused),
            not_candidates=len(not_candidates),
            folders=creates,
            sentence=sentence,
            nothing_reason=None if moves else sentence,
            stay=stays,
            unconfirmed=[unconfirmed_entries[path] for path in sorted(unconfirmed_entries)],
            cached_reads=cached_reads,
        ),
    }
    # NEVER the target scope: `paths_overlap("", x)` is True, so declaring "" would
    # supersede every undoable operation in the system.
    declared = sorted(
        {pair.source for pair in moves} | {pair.target for pair in moves} | set(creates)
    )
    return steps, review, declared


# The sentence an undo answers with, and the reason it is a sentence rather than a
# silent fact: an undo that restored the archive but left 467 MB of extracted
# bytes on disk has not undone the run, and the operator is owed that in words.
RELOCATE_PAYLOAD_RESIDUE = (
    "the maker folders stay if anything is still in them: an empty one is removed with "
    "its row, and a folder another operation has since put work in is left alone"
)
EXTRACT_PAYLOAD_RESIDUE = (
    "the extracted files stay: no ledger records those bytes, and un-extracting would "
    "delete registered assets; only the project and the archive's move are undone"
)


# --- extract-and-create -------------------------------------------------------


def _archive_listing(selection) -> List[dict]:
    """The archive's own member list for a review, or a plan-time 400 naming the format.

    This is the listing the deleted ``GET /import/archive/entries`` served, restored
    onto both extract reviews: read through the engine's streaming seam, so a `.7z`
    or a `.rar` shows its members and the workflow is offerable at all.

    A listing that cannot be read is a REFUSAL, never a 500: ``ArchiveReadError``
    carries the engine's own ``reason`` word (``no-backend`` is a fact about this
    host), and the sentence names the format so the operator knows which archive
    the plan refused.
    """
    try:
        return zip_service.list_archive_entries(archive_service.source_archive(selection.path))
    except proposal_engine.ArchiveReadError as error:
        ext = posixpath.splitext(selection.path)[1].lower()
        detail = f"{ext} archive could not be read: {error.reason}"
        if error.detail:
            detail += f" ({error.detail})"
        raise HTTPException(status_code=400, detail=detail) from None


def _plan_extract_and_create(
    session: Session, target: str, params: dict
) -> Tuple[list, dict, List[str]]:
    """The `extract-and-create` planner: an archive in, extract + move + register + create out.

    This is the workflow that replaced `POST /import/archive/project`. The order
    below is the contract:

      1. the DEDUPE is asked FIRST, before the zip is opened, so a second click
         answers the zero-step already-created plan even after the archive has been
         moved under `_source` and deleted. Nothing in this plan reads the disk
         before this question: the answer that survives the run's own side effects
         is what keeps a re-plan from a 404;
      2. the archive is resolved - the declared path, else the copy an earlier run
         already moved to `<twin>/_source/<basename>` - so a re-plan after a failed
         register or create answers the two remaining steps instead of 404ing on a
         file the run itself moved;
      3. the listing is read ONCE, through `archive_service.plan_extraction`, which
         is the extractor's own rule (`entry_policy`) and the extractor's own
         refusals; the plan's members and exclusions are that listing;
      4. the archive's move is pre-flighted by `move_service.preflight_refusals`, so
         a blocked destination refuses before the extraction writes a byte.

    Every count in the review is the listing's: `members` is the number of files the
    extract would write, `groups` is the listing's own subdirectories below its
    common root (with `""` for the files sitting directly in it, the same loose
    bucket `create-project` uses), the cover is the first planned model PATH, and
    `excluded` names every member the extractor would leave out. The cover is a
    path rather than an id because no asset row exists until the register step has
    run; register resolves it from the listing's planned order.

    The step order is extract -> move -> register -> create-project, and the
    planned list is the ONE list: it names the extract's entries, the register
    step's paths, the review's `members` and the create's provenance. There is no
    discovery step left in this workflow: a file dropped elsewhere between the plan
    and the run is a rescan's job, never this operation's, and that rescan is the
    `library-scan` workflow over `library_scan.scan_subtree`, so the walk stays one
    primitive behind one route.

    The review also carries the archive's own listing (`entries`), which is the
    deleted `GET /import/archive/entries` restored onto the plan, sizes included,
    so the entry picker has a source; it is the listing the plan actually read,
    never a second and differently-filtered read.
    """
    archive = (target or "").strip().strip("/")
    if not archive:
        raise HTTPException(
            status_code=409, detail="the target must be a library-relative archive path"
        )
    entries = params.get("entries")
    if entries is not None and (
        not isinstance(entries, list) or any(not isinstance(name, str) for name in entries)
    ):
        # A selection is a list of archive-relative names; a bare string would be
        # iterated character by character and a number would die inside the
        # normaliser, so the shape is checked before the zip is opened.
        raise HTTPException(
            status_code=400, detail="params.entries must be a list of entry paths, or omitted"
        )

    existing = project_create_service.find_existing_project(session, archive=archive)
    twin_rel: Optional[str] = None
    if existing is None:
        # The SECOND identity this door holds, and the one Mf-yhjo built this dedupe
        # for: a folder the detection door already made into a project carries the
        # twin as its marker key, so the archive beside it answers already-created
        # rather than becoming a second product with a second name. The archive
        # leg is asked first because it is the one that survives the archive's own
        # move and deletion; the twin leg needs only a name, so neither opens the
        # archive.
        try:
            twin_rel = archive_service.twin_rel_for(archive)
        except HTTPException:
            twin_rel = None
        if twin_rel is not None:
            existing = project_create_service.find_existing_project(session, key=twin_rel)
    if existing is not None:
        # A ZERO-STEP plan: the run this click asks for has already happened. This
        # is what a second plan answers, and it is asked before the archive is
        # opened, so it also answers after the archive was moved and deleted.
        return [], _extract_already_created_review(archive, existing), [archive]

    if seams.scan_status().get("running"):
        raise HTTPException(
            status_code=409,
            detail=(
                f"a library scan is running; nothing was planned for {archive!r}. "
                "Try again when it finishes"
            ),
        )

    twin_rel = twin_rel or archive_service.twin_rel_for(archive)
    home = posixpath.join(twin_rel, "_source", posixpath.basename(archive))
    selection, filed = _resolve_extract_source(archive, twin_rel, home, entries)
    planned = list(selection.planned)
    if not planned:
        raise HTTPException(
            status_code=409,
            detail=(
                f"nothing to create from {archive!r}: every selected entry is junk, a directory "
                "member, or a name the library scan would never register"
            ),
        )

    name = (params.get("name") or "").strip() or posixpath.basename(selection.twin)
    moves: List[dict] = []
    if not filed:
        refusal = move_service.preflight_refusals(
            [move_service.Pair(archive, home, "file")], session, Path(bundle_service.STORAGE)
        )
        if refusal:
            # The mover's own sentence and its own status: a plan that said a
            # different thing from the run would be the drift this delegation exists
            # to prevent.
            raise HTTPException(
                status_code=refusal[0]["status"], detail=refusal[0]["detail"]
            )
        moves = [
            {"source": archive, "target": home, "kind": "file", "action": "file-archive"}
        ]

    cover = next((entry for entry in planned if is_model_path(entry.rel_path)), None)
    source_dir = posixpath.join(selection.twin, "_source")
    paths = [{"path": entry.rel_path, "entry": entry.entry} for entry in planned]
    member_paths = [pair["path"] for pair in paths]
    grouped_members = sum(group.members for group in selection.groups)
    if grouped_members != len(member_paths) or len(set(member_paths)) != len(member_paths):
        # A SERVER bug, not an operator refusal: the listing's own groups and its own
        # planned list are the same fact counted twice, and a plan where they differ
        # would show one number in the review and write another set on disk.
        raise RuntimeError(
            f"the archive listing's groups name {grouped_members} file(s) but its planned "
            f"list names {len(member_paths)} "
            f"({len(member_paths) - len(set(member_paths))} duplicate path(s)): the review "
            "and the run would disagree about the members, so no steps were built"
        )
    steps: List[dict] = []
    if not filed:
        steps.append(
            {
                "index": 0,
                "op": "extract",
                "summary": (
                    f"extract {len(planned)} file(s) from {posixpath.basename(archive)!r} "
                    f"into {selection.twin!r}"
                ),
                # The PLANNED entries, not the raw selection: the review says what
                # this run writes, so the extract writes exactly that - a hidden or
                # junk member the plan excluded is not written behind the operator's
                # back. And registration is the next-but-one step's job: an extract
                # that started its own walk would register the tree while the archive
                # was still beside it.
                "args": {
                    "path": archive,
                    "entries": [entry.entry for entry in planned],
                    "twin": selection.twin,
                },
            }
        )
        steps.append(
            {
                "index": 1,
                "op": "move",
                "summary": (
                    f"move {posixpath.basename(archive)!r} under {source_dir!r} "
                    "so the twin owns its archive"
                ),
                "args": {
                    "key": selection.twin,
                    "pairs": [[archive, home, "file"]],
                    "creates": [source_dir],
                    # The rows that already existed at `_source`: undo may delete the
                    # row this run made, and only if it was not one of these.
                    "folders": _folder_snapshot(session, source_dir),
                },
            }
        )

    register_index = len(steps)
    steps.append(
        {
            "index": register_index,
            "op": "register",
            "summary": (
                f"register the {len(planned)} planned file(s) the extraction wrote "
                f"under {selection.twin!r}"
            ),
            # The ONE list: these are the listing's planned paths, in listing
            # order, and the register step writes a row for exactly these. The
            # archive's new home rides along because today's scan left a row there
            # and a filed archive without one would be a silent regression - it is
            # NOT a member, since the create reads only `paths`.
            "args": {"key": selection.twin, "paths": paths, "archive_path": home},
        }
    )
    steps.append(
        {
            "index": register_index + 1,
            "op": "create-project",
            "summary": f"create project {name!r} from {len(planned)} member file(s)",
            "args": {
                # The reviewed set is the REGISTER step's verified set, never a
                # second resolve: a file that appeared between the review and the
                # run must not be attached without approval.
                "resolve_from": register_index,
                "key": selection.twin,
                "name": name,
                "archive": archive,
                "create_origin": project_create_service.ORIGIN_ARCHIVE_EXTRACT,
                "provenance": {
                    "archive": archive,
                    "twin": selection.twin,
                    "planned": len(member_paths),
                    "fingerprint": selection.fingerprint,
                    "common_root": selection.common_root,
                    "groups": [
                        {"name": group.name, "count": group.members}
                        for group in selection.groups
                    ],
                },
            },
        }
    )

    # The archive's own listing, restored onto the review: this is what the
    # deleted `GET /import/archive/entries` served, sizes included. It is read from
    # the archive the plan actually opened - the filed copy under `_source` for a
    # re-plan - through the engine's seam, so every declared format lists, and it
    # writes nothing.
    listing = _archive_listing(selection)
    review = {
        "workflow": "extract-and-create",
        "target": archive,
        "moves": len(moves),
        "creates": 1,
        "adopts": 0,
        "deletes": 0,
        "members": len(member_paths),
        "groups": [
            {"name": group.name, "members": group.members, "models": group.models}
            for group in selection.groups
        ],
        # A PATH, not an id: the register step resolves the cover from the listing's
        # planned order. An id here would be a client-visible value nothing has
        # produced yet.
        "cover": (
            {
                "asset_id": None,
                "rel_path": cover.rel_path,
                "reason": "the first model file in the listing",
            }
            if cover is not None
            else None
        ),
        "excluded": list(selection.excluded),
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": moves,
        "projects": [{"name": name, "root": selection.twin, "members": len(planned)}],
        "entries": listing,
    }
    return steps, review, [archive, selection.twin]


def _resolve_extract_source(
    archive: str, twin_rel: str, home: str, entries: Optional[list]
) -> Tuple[archive_service.ExtractionPlan, bool]:
    """The archive's listing, from its declared path or the copy a run already moved.

    A 404 on the declared path is the ONLY status that falls through: the archive
    may already be at `<twin>/_source/<basename>` because an earlier run's register
    or create step failed after the move. Any other refusal (400, 413, 415) is the
    extractor's own and is re-raised untouched - a plan must never paper over a
    broken archive by looking somewhere else for it.
    """
    try:
        return archive_service.plan_extraction(archive, entries), False
    except HTTPException as error:
        if error.status_code != 404:
            raise
        missing = error
    try:
        return archive_service.plan_extraction(home, entries, twin=twin_rel), True
    except HTTPException as fallback:
        raise missing from fallback


def _extract_already_created_review(
    archive: str, existing: project_create_service.ExistingProject
) -> dict:
    """The review of a plan with nothing to do, naming the project that answers it."""
    return {
        "workflow": "extract-and-create",
        "target": archive,
        "moves": 0,
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": 0,
        "groups": [],
        "cover": None,
        "excluded": [],
        "existing_project_id": existing.project.id,
        "existing_project_name": existing.project.name,
        "move_list": [],
        "projects": [],
        "entries": [],
    }


# --- adopt -------------------------------------------------------------------


def _plan_adopt(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `adopt` planner: add a folder's registered files to the project they belong to.

    The target IS the project id, not a bundle key: a bundle key is not an
    identity, because two projects may name one key, so a plan that addressed a
    folder would not know which project to extend. The project's own marker names
    the folder (`rel_dir`, else the detection door's `key`), so the folder comes
    from the row rather than from the request.

    Every refusal happens BEFORE any row exists, and each is one sentence an
    operator can act on. The disk-minus-registered check is the one that must not
    be softened: adopting past it would leave the unregistered files out and the
    next plan would call the project "already complete".

    `declared_paths` is the walk root, so the prefix lock serialises two adopts of
    one folder and `supersede_overlapping` retires an older one - the paths, not
    the project id, are what the runner must hold.
    """
    if not target:
        raise HTTPException(status_code=409, detail="the target must be a project id")
    project = session.get(Project, target)
    if project is None:
        raise HTTPException(status_code=409, detail=f"unknown project: {target}")
    marker = project_service.bundle_marker_of(project.metadata_json)
    if not marker:
        raise HTTPException(
            status_code=409,
            detail=(
                f"project {project.name!r} has no bundle marker: it was not made from a folder, "
                "so there is nothing to adopt"
            ),
        )

    candidate = bundle_drift.walk_root(marker)
    registered = bundle_service.registered_assets(session, candidate) if candidate else []
    state, root = bundle_drift.classify(
        marker,
        root_present=lambda probe: bundle_drift.has_rows_under(
            [(asset.id, asset.path, asset.size) for asset in registered], probe
        ),
    )
    if state != bundle_drift.DRIFT_KNOWN or root is None:
        raise HTTPException(
            status_code=409,
            detail=(
                f"project {project.name!r} has a bundle marker that names no folder this library "
                f"still holds ({marker.get('key')!r}); its drift cannot be measured, so nothing "
                "was planned"
            ),
        )

    if seams.scan_status().get("running"):
        raise HTTPException(
            status_code=409,
            detail=(
                f"a library scan is running; nothing was planned for {project.name!r}. "
                "Try again when it finishes"
            ),
        )

    entries = list(bundle_service.members_of(root, registered).entries)

    missing = adopt_service.unregistered_under(session, root)
    if missing:
        raise HTTPException(
            status_code=409,
            detail=(
                f"{missing} file(s) under {root!r} are on disk but not in the library; "
                "rescan the library, then plan again"
            ),
        )

    # Excluded groups subtract FIRST: `str.startswith(())` is False, so an empty
    # tuple drops nothing and a group the operator excluded is named before the
    # member rule ever sees it.
    prefixes = bundle_drift.excluded_prefixes(root, marker)
    locked = [entry for entry in entries if entry.asset.path.startswith(prefixes)]
    excluded: List[dict] = [
        {"path": entry.asset.path, "reason": "this group is excluded from the project"}
        for entry in locked
    ]
    candidates = [entry for entry in entries if not entry.asset.path.startswith(prefixes)]

    existing = project_create_service.ExistingProject(project, project_create_service.MATCH_MARKER)
    members, excluded_rule = _excluded_members(session, root, candidates, existing)
    excluded.extend(excluded_rule)

    # The plan resolves the DELTA: a membership the project already holds is not
    # something this adopt would ADD, so it must not inflate the count the
    # operator approves - and a project that already holds every file under the
    # folder has nothing to plan at all.
    held = set(
        session.exec(select(ProjectAsset.asset_id).where(ProjectAsset.project_id == project.id))
    )
    members = [entry for entry in members if entry.asset.id not in held]

    if not members:
        raise HTTPException(
            status_code=409, detail=f"{project.name!r} already holds every file under {root!r}"
        )

    # The census is STRUCTURAL, not conventional: one bucket per kept member in the
    # same pass that counts them, and the post-condition below is the proof that
    # `sum(groups) == members` can never be a sentence without a number behind it.
    groups: dict = {}
    by_role = {
        role: 0
        for role in (
            library_scan.MODEL,
            library_scan.IMAGE,
            library_scan.TEXT,
            library_scan.ARCHIVE,
            library_scan.OTHER,
        )
    }
    for entry in members:
        name = _group_of(entry.rel_path)
        group = groups.setdefault(name, {"name": name, "members": 0, "models": 0})
        group["members"] += 1
        if entry.role == library_scan.MODEL:
            group["models"] += 1
        by_role[entry.role] = by_role.get(entry.role, 0) + 1
    group_list = list(groups.values())
    counted = sum(group["members"] for group in group_list)
    if counted != len(members) or sum(by_role.values()) != len(members):
        raise RuntimeError(
            f"adopt review census diverged: {counted} grouped and {sum(by_role.values())} by role, "
            f"against {len(members)} members"
        )

    # The engine's groups, ONE walk, and the engine's own list handed to the run:
    # the adopt step's `facts` shim answers `facts.groups` from it, so the marker is
    # refreshed from the measurement the operator reviewed rather than from a
    # second walk of the disk. The wire shape is derived at run time by
    # `marker_groups`, the one place that shape is built.
    facts = proposal_engine.measure(str(Path(bundle_service.STORAGE) / root), root)
    wire = bundle_service.wire_groups(facts.groups)

    member_ids = [entry.asset.id for entry in members]
    count = len(members)
    steps = [
        {
            "index": 0,
            "op": "adopt",
            "summary": f"add {count} file(s) to project {project.name!r}",
            "args": {"project_id": project.id, "key": root, "member_ids": member_ids, "groups": facts.groups},
        },
        {
            "index": 1,
            "op": "refresh-groups",
            "summary": f"refresh the project's {len(wire)} group(s) from the folder",
            "args": {"project_step": 0},
        },
        {
            "index": 2,
            "op": "verify-members",
            "summary": f"verify {count} member file(s) landed in the project",
            "args": {"project_step": 0, "asset_ids": member_ids},
        },
    ]
    review = {
        "workflow": "adopt",
        "target": project.id,
        "moves": 0,
        "creates": 0,
        "adopts": count,
        "deletes": 0,
        "members": count,
        "groups": group_list,
        "cover": None,
        "excluded": excluded,
        "existing_project_id": project.id,
        "existing_project_name": project.name,
        "move_list": [],
        "projects": [],
        "by_role": by_role,
    }
    return steps, review, [root]


# --- extract ------------------------------------------------------------------


INPLACE_EXTRACT_PAYLOAD_RESIDUE = (
    "the extracted files stay: they are library content now and their asset rows are the "
    "library's, so only the empty folder rows this run created are removed"
)


def _plan_extract(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `extract` planner: the deleted in-library archive door as two steps.

    This is the workflow that replaced `POST /import/archive` and
    `GET /import/archive/entries` together: the listing is the review, and the
    write is the run. `archive_service.plan_extraction` reads the archive ONCE
    and is the one source of both the planned list and the junk verdict, so the
    review's `excluded` is exactly the listing the deleted GET served.

    That deleted listing is restored ONTO this review, sizes included: `entries`
    is the archive's whole member list (`zip_service.list_archive_entries`, the
    engine's streaming seam and the same `junk` verdict, sorted by path), so the
    entry picker a client restores has a source without a second route. The
    listing is deliberately NOT narrowed by the selection: an operator who planned
    a narrow review must still be able to widen it.

    The extract step writes the CALLER'S SELECTION - `params["entries"]` when it
    is a list, else the whole archive - which is the write set the deleted door
    had, so no member it would have written is lost: a hidden member the review
    excludes is still written to disk. The REGISTER step names only the `planned`
    paths, because the scan's own naming rules are what turn files into rows; a
    written file the scan would never register therefore gets no row.

    There is deliberately NO zero-step plan here, unlike `extract-and-create`: a
    second extract of the same archive is not a run that already happened, it is
    a run whose answer is `already_present`. The operator asked to extract and
    the workflow must report that it looked - a zero-step plan would hide the
    idempotent answer behind an empty step list.

    The scan-running guard is the extract-and-create planner's, sentence for
    sentence: `library_scan.register` rewrites rows a concurrent walk also
    writes, so the register step waits for the walk exactly as that workflow's
    register step does.
    """
    archive = target or ""
    if not archive:
        raise HTTPException(
            status_code=409, detail="the target must be a library-relative archive path"
        )
    entries = params.get("entries")
    if entries is not None and (
        not isinstance(entries, list) or any(not isinstance(name, str) for name in entries)
    ):
        # A selection is a list of archive-relative names; a bare string would be
        # iterated character by character and a number would die inside the
        # normaliser, so the shape is checked before the zip is opened.
        raise HTTPException(
            status_code=400, detail="params.entries must be a list of entry paths, or omitted"
        )
    if seams.scan_status().get("running"):
        raise HTTPException(
            status_code=409,
            detail=(
                f"a library scan is running; nothing was planned for {archive!r}. "
                "Try again when it finishes"
            ),
        )

    selection = archive_service.plan_extraction(archive, entries)
    planned = list(selection.planned)
    if not planned:
        raise HTTPException(
            status_code=409,
            detail=(
                f"nothing to extract from {archive!r}: every selected entry is junk, a "
                "directory member, or a name the library scan would never register"
            ),
        )

    cover = next((entry for entry in planned if is_model_path(entry.rel_path)), None)
    steps = [
        {
            "index": 0,
            "op": "extract",
            "summary": (
                f"extract {len(planned)} file(s) from {posixpath.basename(archive)!r} "
                f"into {selection.twin!r} ({len(selection.excluded)} left out of the listing)"
            ),
            # `audit_ctx` is the ONE difference from extract-and-create's extract
            # step: this extract IS the operator's own action, so the primitive's
            # `archive.extract` row is written under the runner's context. The
            # composition records itself through its own steps instead.
            #
            # The SELECTION, not the planned list: the deleted door wrote whatever
            # it was handed (`extract_out` re-derives `plan_selection` itself and
            # drops junk), so passing the planned list would lose every member the
            # review excludes on the scan's account - a hidden file would exist on
            # disk after the door and stop existing after this workflow.
            "args": {
                "path": archive,
                "entries": entries if isinstance(entries, list) else None,
                "audit_ctx": True,
                "folders": _folder_snapshot(session, selection.twin),
            },
        },
        {
            "index": 1,
            "op": "register",
            "summary": (
                f"register the {len(planned)} file(s) the extraction wrote "
                f"under {selection.twin!r}"
            ),
            # The archive path rides along so the archive keeps the row a scan
            # would have left at its own path; it is not a member.
            "args": {
                "key": selection.twin,
                "paths": [{"path": entry.rel_path, "entry": entry.entry} for entry in planned],
                "archive_path": archive,
                "folders": _folder_snapshot(session, selection.twin),
            },
        },
    ]
    # The archive's own listing, restored onto the review: this is what the
    # deleted `GET /import/archive/entries` served, sizes included. It is read from
    # the same archive the planner just opened - the filed copy under `_source` for
    # a re-plan - through the engine's seam, and it writes nothing.
    listing = _archive_listing(selection)
    review = {
        "workflow": "extract",
        "target": archive,
        "moves": 0,
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": len(planned),
        "groups": [
            {"name": group.name, "members": group.members, "models": group.models}
            for group in selection.groups
        ],
        # A PATH, not an id: the register step resolves the cover from the
        # planned order, because no asset row exists until it runs.
        "cover": (
            {
                "asset_id": None,
                "rel_path": cover.rel_path,
                "reason": "the first model file in the listing",
            }
            if cover is not None
            else None
        ),
        "excluded": list(selection.excluded),
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [],
        "projects": [],
        "entries": listing,
    }
    return steps, review, [archive, selection.twin]


# --- library-scan -------------------------------------------------------------

# One whole-library walk per window, charged to the LIBRARY rather than to the
# submitter: a demoted account cannot reset its own allowance by losing its role,
# and N contributors do not get N walks. The budget is charged on SUBMISSION, so
# it bounds the queue as well as the disk. It is whole-root only
# (`target == ""`): a folder walk is bounded by the folder, is serialised by its
# declared path, never runs the library-wide folder backfill, and is the bounded
# alternative the refusal names.
LIBRARY_SCAN_COOLDOWN_SECONDS = 600

# Every status a row can hold while it still counts against the window. A
# cancelled scan charges only when it started: one cancelled before it ran walked
# nothing and costs nothing.
CHARGING_SCAN_STATUSES = frozenset(
    {STATUS_QUEUED, STATUS_RUNNING, STATUS_CANCELLING, STATUS_DONE, STATUS_FAILED}
)


def _charges_the_library_scan_budget(operation: Operation) -> bool:
    """Whether one `library-scan` row spent part of the library's scan allowance."""
    if operation.status in CHARGING_SCAN_STATUSES:
        return True
    return operation.status == STATUS_CANCELLED and operation.started_at is not None


def whole_root_scan_blocker(session: Session) -> Optional[Tuple[Operation, int]]:
    """The newest whole-root scan inside the cooldown, and the seconds remaining.

    `None` when a whole-root scan may be planned now. Rows are walked newest-first
    and the walk stops at the first row that is either outside the window
    (everything older is outside it too) or charges; a row inside the window that
    spent nothing is skipped, because it spent nothing.
    """
    current = datetime.fromisoformat(now())
    statement = (
        select(Operation)
        .where(Operation.workflow == "library-scan")
        .where(Operation.target == "")
        .order_by(Operation.created_at.desc(), Operation.id.desc())
    )
    for operation in session.exec(statement):
        age = (current - datetime.fromisoformat(operation.created_at)).total_seconds()
        if age >= LIBRARY_SCAN_COOLDOWN_SECONDS:
            return None
        if _charges_the_library_scan_budget(operation):
            return operation, math.ceil(LIBRARY_SCAN_COOLDOWN_SECONDS - age)
    return None


def refuse_whole_root_scan_inside_cooldown(session: Session) -> None:
    """Refuse a whole-root scan while the library's last one is inside the window.

    A 429 rather than a 409: in this module a 409 means "the library changed,
    re-review" or "no such folder", a different and actionable fact, while a rate
    limit is its own fact and `Retry-After` is what a client honours. Raised from
    the PLANNER, so both doors - `POST /operations/plan` and the submit-time
    `recompute_plan` - refuse before a row exists.
    """
    blocker = whole_root_scan_blocker(session)
    if blocker is None:
        return
    operation, remaining = blocker
    elapsed = datetime.fromisoformat(now()) - datetime.fromisoformat(operation.created_at)
    age = max(0, int(elapsed.total_seconds()))
    raise HTTPException(
        status_code=429,
        headers={"Retry-After": str(remaining)},
        detail=(
            f"a whole-library scan was submitted by {operation.submitted_by} {age} s ago, and "
            f"one whole-library scan per {LIBRARY_SCAN_COOLDOWN_SECONDS // 60} minutes is the limit: "
            f"the next one is allowed in {remaining} s. A folder scan has no cooldown."
        ),
    )


def _plan_library_scan(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `library-scan` planner: one `scan` step over the whole library or a folder.

    The target is the scope: ``''`` is the whole library, anything else is a
    library-relative folder that must exist, refused as a 409 before a step is
    planned. The scope is normalised through ``library_scan.normalise_scope`` so a
    plan and the primitive refuse the same strings.

    `members` is 0 ON PURPOSE: a plan must never walk the tree. The walk IS the
    operation, and a second walk at plan time would double the cost and make the
    plan digest depend on the disk rather than on the request, so the review
    cannot count files. What it can name is the pruning policy, which is fixed.

    `declared_paths` is `[scope]`, so a whole-root scan declares `['']` - which
    ``paths_overlap`` already treats as overlapping everything. That means a
    queued root scan serialises with every operation, and the whole-root case is
    ALSO rate-limited by ``LIBRARY_SCAN_COOLDOWN_SECONDS``: one walk per window,
    charged to the library on submission, because serialisation alone bounds
    concurrency and not frequency.
    """
    # A parameter this planner never reads must not become part of the reviewed
    # digest: the import planners refuse unknown fields for the same reason, and
    # a scan's only input is its scope.
    if params:
        raise HTTPException(
            status_code=400,
            detail=f"a library scan takes no params: {sorted(params)} are not part of this workflow",
        )
    try:
        scope = library_scan.normalise_scope(target or "")
    except library_scan.ScanScopeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if scope and not (Path(library_scan.STORAGE) / scope).is_dir():
        raise HTTPException(
            status_code=409,
            detail=f"no folder {scope!r} in the library: nothing was planned",
        )
    # A scoped plan is never rate-limited: the folder bounds the walk and its
    # declared path serialises it. The bad-scope 409 above keeps its precedence,
    # so a caller is never told "too soon" about a folder that does not exist.
    if not scope:
        refuse_whole_root_scan_inside_cooldown(session)

    steps = [
        {
            "index": 0,
            "op": "scan",
            "summary": (
                f"scan {scope or 'the whole library'}: register the files it finds "
                "and stamp the ones it cannot"
            ),
            "args": {"scope": scope},
        }
    ]
    review = {
        "workflow": "library-scan",
        "target": scope,
        "moves": 0,
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": 0,
        "groups": [],
        "cover": None,
        "excluded": library_scan.skip_rules(scope),
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [],
        "projects": [],
    }
    return steps, review, [scope]


def _plan_regenerate_thumbs(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `regenerate-thumbs` planner: one `regenerate-thumbs` step over a scope.

    The target is a library SCOPE, normalised by the scan's own `normalise_scope`
    so `''` is the whole library and a folder names exactly what a folder scan
    would walk; a scope that is not a folder inside the library is the same 409 a
    scan answers, raised before any step is planned.

    SEMANTIC BORROW, stated because `OperationReviewOut` is shared with the
    planners that mean something else by it: `members` here is the number of ROWS
    THIS RUN WOULD WRITE NOW - a row whose thumbnail is missing and whose bytes
    are still there - so a review of 0 means "nothing to do", not "nothing was
    inspected". `by_role` is that same set's census in the five role keys, zeros
    included, so `sum(by_role.values()) == members` holds exactly as it does for
    `adopt`.

    A plan with nothing to write has NO steps: the operation the operator would
    submit has no work, and the review is the whole answer. Nothing here decodes
    an image (see `thumb_regenerate.plan`), and a second plan after a run counts
    only the remainder - which is the honest answer to "this cannot resume".

    The MODE is deliberately NOT in `review`: `OperationReviewOut` is shared with
    every other planner and is out of this ticket's touch set, and its OpenAPI
    contract fixture must not move. The mode reaches the operator through the step
    SUMMARY (which names it in words, one spelling per mode in
    `thumb_regenerate.MODE_LABELS`) and through the step RESULT's `mode` key, while
    the client already knows the mode it asked for.
    """
    # A parameter this planner never reads must not become part of the reviewed
    # digest: `mode` is the one input the workflow has, and its value decides
    # which rows are written.
    unknown = set(params) - {"mode"}
    if unknown:
        raise HTTPException(
            status_code=400,
            detail=f"a thumbnail fill takes only a `mode` param: {sorted(unknown)} are not part of this workflow",
        )
    try:
        mode = thumb_regenerate.mode_from(params)
    except thumb_regenerate.UnsupportedMode as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    try:
        scope = library_scan.normalise_scope(target or "")
    except library_scan.ScanScopeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if scope and not (Path(library_scan.STORAGE) / scope).is_dir():
        raise HTTPException(
            status_code=409,
            detail=f"no folder {scope!r} in the library: nothing was planned",
        )
    tally = thumb_regenerate.plan(scope, mode)
    steps = []
    if tally.members > 0:
        steps.append(
            {
                "index": 0,
                "op": "regenerate-thumbs",
                "summary": thumb_regenerate.dry_run_summary(scope, tally, mode),
                "args": {"scope": scope, "mode": mode},
            }
        )
    review = {
        "workflow": "regenerate-thumbs",
        "target": scope,
        "moves": 0,
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": tally.members,
        "groups": [],
        "cover": None,
        "excluded": [],
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [],
        "projects": [],
        "by_role": dict(tally.by_role),
    }
    return steps, review, [scope]


def _plan_mount_import(root: str) -> Plan:
    """The `mount-import` planner: one step, built from CONFIG ONLY, never the disk.

    Unlike every other planner this one is not reachable through `build_plan`,
    because `mount-import` is deliberately absent from `WORKFLOWS`: the walk is
    submitted by the server at boot, and a client that could name it could make
    the server walk a path of its choosing.

    It reads a setting or an env var and nothing more, for `_plan_library_scan`'s
    reason: the walk IS the operation, so a plan-time walk would double the cost
    and make the digest depend on the disk. What the review can honestly name is
    the POLICY - the mode, whether hidden entries are included, and whether the
    extension list is all of them or a count of configured ones - never a count of
    files.

    `declared_paths` is `['']`: in copy mode the walk writes rows AND bytes
    anywhere under the storage root, so it overlaps everything and serialises with
    every queued operation, exactly as a whole-root scan already does.
    """
    copy_files = mount_import.get_mount_import_copy(mount_import.MOUNT_IMPORT_COPY)
    # `parse_mount_import_exts` answers `None` for "all extensions", a set
    # otherwise; `DEFAULT_MOUNT_IMPORT_EXTS` means the list is always non-empty.
    extensions = mount_import.parse_mount_import_exts(mount_import.MOUNT_IMPORT_EXTS_RAW)
    steps = [
        {
            "index": 0,
            "op": "mount-import",
            "summary": "Walk the mounted folder and register what it holds",
            "args": {},
        }
    ]
    review = {
        "workflow": "mount-import",
        "target": root,
        "mode": "copy" if copy_files else "reference",
        "include_hidden": bool(mount_import.MOUNT_IMPORT_INCLUDE_HIDDEN),
        "extensions": "all" if extensions is None else f"{len(extensions)} configured",
    }
    intent = {"v": PLAN_VERSION, "workflow": "mount-import", "target": root, "params": {}}
    digest = plan_digest(intent, steps, review)
    return Plan(intent=intent, steps=steps, review=review, digest=digest, declared_paths=[""])


# --- import-link / import-zip -------------------------------------------------

# The fields the deleted doors read off `ImportRequest`. `url` is deliberately
# not one of them: it is the workflow's target and travels as the step's own
# argument, so a plan cannot be asked to fetch one URL and described by another.
IMPORT_REQUEST_FIELDS = (
    "title",
    "notes",
    "tags",
    "filename",
    "makerworld_cookie",
    "thingiverse_cookie",
    "folder_id",
)


def _import_url(target: str) -> str:
    """The page URL a plan is for, checked with string operations only.

    A pure check on the parsed scheme: the planner must never open a socket, and
    asking DNS whether a host exists is exactly the double fetch the review is
    there to prevent (the file would arrive once at plan time and again at run
    time, and the digest would depend on the network rather than on the request).
    """
    url = (target or "").strip()
    if not url:
        raise HTTPException(
            status_code=409, detail="the target must be the page URL to import from"
        )
    if urlparse(url).scheme not in ("http", "https"):
        raise HTTPException(status_code=409, detail="the target must be an http(s) URL")
    return url


def _import_body(url: str, params: dict, *, extra: Sequence[str] = ()) -> schemas.ImportRequest:
    """The typed import request a step will carry, validated before a step exists.

    A plan is the server's, so the only field a client controls is `params`: a key
    outside this list is refused (a client cannot smuggle anything in beside the
    request it names, a step list included), and a value the schema would refuse
    is a 400 here rather than a step that cannot run.
    """
    allowed = set(IMPORT_REQUEST_FIELDS) | set(extra)
    unknown = sorted(set(params) - allowed)
    if unknown:
        raise HTTPException(
            status_code=400,
            detail=(
                f"unknown import parameter(s) {', '.join(unknown)}: an import takes "
                f"{', '.join(IMPORT_REQUEST_FIELDS)}"
            ),
        )
    values = {key: params[key] for key in IMPORT_REQUEST_FIELDS if key in params}
    try:
        return schemas.ImportRequest(url=url, **values)
    except ValidationError as error:
        first = error.errors()[0]
        field = first["loc"][-1] if first["loc"] else "the request"
        raise HTTPException(
            status_code=400, detail=f"the import request is not valid: {field} {first['msg']}"
        ) from None


def _import_destination(session: Session, params: dict) -> Tuple[List[str], str]:
    """Where an import lands: the paths it declares and the review's own label.

    The folder is checked HERE, before a step exists, so a stale plan is refused at
    plan time with the door's own sentence rather than as a failed run, and the
    declared path is the folder's own `storage_path` because that is the prefix a
    lock can honestly serialise. A folder with no `storage_path` yet - one a zip
    import created, whose path is derived from its ancestors - cannot name a
    prefix, so the import declares the empty path and serialises with everything,
    exactly as a whole-root scan does.
    """
    folder_id = params.get("folder_id") or None
    if not folder_id:
        return [""], "the library root"
    try:
        folder_service.validate_parent_folder(session, folder_id)
    except HTTPException as error:
        raise HTTPException(status_code=409, detail=str(error.detail)) from error
    folder = session.get(Folder, folder_id)
    if folder is None:  # pragma: no cover - the check above just read the row
        raise HTTPException(status_code=409, detail="Parent folder not found")
    return [folder.storage_path or ""], f"the folder {folder.name!r}"


def _import_exclusions(url: str, destination: str, *, zip_entries: bool) -> List[dict]:
    """What an import will NOT do, as review prose with a reason per rule.

    The door is gone but its prohibitions are not: a plan cannot know the bytes it
    has not fetched, so the review has to name the refusals the step will apply
    instead of leaving the operator to guess what a blank page means.
    """
    rules = [
        {
            "path": url,
            "reason": (
                "the file is fetched at RUN time and not at plan time, so its "
                "filename and size are unknown here"
            ),
        },
        {
            "path": url,
            "reason": "a paid or account-gated page is refused before any request is made",
        },
        {
            "path": url,
            "reason": (
                "one file is capped by IMPORT_MAX_BYTES (IMPORT_MAX_MB), and every "
                "redirect hop is SSRF-validated"
            ),
        },
        {
            "path": url,
            "reason": "a session cookie is sent only to a credentialed host (makerworld, thingiverse)",
        },
    ]
    if zip_entries:
        rules.extend(
            [
                {
                    "path": url,
                    "reason": "a junk member (OS metadata) is reported in failed[] and never written",
                },
                {
                    "path": url,
                    "reason": (
                        "the entry list is fixed by this plan; the archive's own listing "
                        "is what POST /import/zip/entries answers"
                    ),
                },
                {
                    "path": destination,
                    "reason": (
                        "each member is capped by IMPORT_MAX_BYTES and the whole "
                        "selection by IMPORT_ZIP_MAX_BYTES (IMPORT_ZIP_MAX_MB)"
                    ),
                },
                {
                    "path": destination,
                    "reason": "a member that fails alone does not fail the others",
                },
            ]
        )
    return rules


def _project_target(session: Session, params: dict) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """The project an import attaches to: (id, requested name, existing name).

    An explicit `project_id` is proved to EXIST here, at plan time, so a stale
    target is refused before the plan exists instead of after the fetch has
    downloaded something. The primitive's 404 becomes a 409 because this is the
    plan refusing - not an import discovering a missing row mid-run - and the
    sentence is the primitive's own. A `project_name` is only checked for not
    being blank: a name is a NAME, so a collision and its suffix are decided by
    the run that creates the row, never guessed here.
    """
    project_id = params.get("project_id") or None
    project_name = params.get("project_name")
    if project_name is not None:
        if not isinstance(project_name, str) or not project_name.strip():
            raise HTTPException(status_code=400, detail="params.project_name must not be blank")
    existing_name: Optional[str] = None
    if project_id:
        if not isinstance(project_id, str):
            raise HTTPException(status_code=400, detail="params.project_id must be a project id")
        try:
            project_service.require_project(project_id)
        except HTTPException as error:
            raise HTTPException(status_code=409, detail=str(error.detail)) from error
        project = session.get(Project, project_id)
        existing_name = project.name if project is not None else None
    return project_id, project_name, existing_name


def _import_review(
    workflow: str,
    url: str,
    destination: str,
    *,
    creates: int,
    members: int,
    zip_entries: bool,
    existing_project_id: Optional[str] = None,
    existing_project_name: Optional[str] = None,
) -> dict:
    """The standard review key set, with the import's own prohibitions as `excluded`."""
    return {
        "workflow": workflow,
        "target": url,
        "moves": 0,
        "creates": creates,
        "adopts": 0,
        "deletes": 0,
        "members": members,
        "groups": [],
        "cover": None,
        "excluded": _import_exclusions(url, destination, zip_entries=zip_entries),
        "existing_project_id": existing_project_id,
        "existing_project_name": existing_project_name,
        "move_list": [],
        "projects": [],
    }


def _plan_import_link(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `import-link` planner: the deleted link door as ONE step.

    The target IS the page URL. The paid/gated refusal runs FIRST and its 403 is
    the door's own sentence - it is a URL-only check, so it precedes the one call
    that would resolve DNS (`normalize_import_url`, which the runner makes at run
    time and this planner never makes at all).

    When `params` name a project the one step is `attach-project`, not `fetch`,
    and the plan's `[fetch, attach-project]` split is deliberately refused: the
    gated outcome (a 401/403 with a readable page, the page's own gated flag, and
    a `CredentialRefusal` never being gated) is ONE decision `import_into_project`
    makes from the attempt AND its page together. Splitting the fetch from the
    attach would reimplement `attempt.page`, `parse_page_metadata`, `_is_gated`
    and the details-only `{'_files'}` marker, which is exactly the rewrite the
    ticket forbids. One step keeps the primitive whole.

    `creates` is 1 because the single-file import always creates exactly one asset
    row; a zip selection inside a project creates one per selected entry. A name
    collision is the 409 the door answered, not a plan-time count to reconcile.
    """
    url = _import_url(target)
    import_policy.refuse_paid_or_gated(url)
    body = _import_body(url, params, extra=("project_id", "project_name", "entries"))
    declared, destination = _import_destination(session, params)
    request = body.model_dump(exclude={"url"}, exclude_none=True)
    project_id, project_name, existing_name = _project_target(session, params)
    entries = params.get("entries")
    if entries is not None and (
        not isinstance(entries, list) or not all(isinstance(entry, str) for entry in entries)
    ):
        raise HTTPException(status_code=400, detail="entries must be a list of zip entry paths")
    if entries is not None and not (project_id or project_name):
        # A link selection exists only to choose which members a PROJECT import
        # extracts; a plain link import has no member list, so accepting one and
        # ignoring it would be a plan that does not say what the run will do.
        raise HTTPException(
            status_code=400, detail="entries is only valid when the import names a project"
        )
    host = urlparse(url).hostname or url

    if project_id or project_name:
        label = project_name or project_id
        if entries is None:
            summary = f"fetch {host} and attach it to project {label}"
        else:
            summary = f"fetch {host} and attach {len(entries)} file(s) to project {label}"
        steps = [
            {
                "index": 0,
                "op": "attach-project",
                "summary": summary,
                "args": {
                    "url": url,
                    "request": request,
                    "entries": list(entries) if entries is not None else None,
                    "project_id": project_id,
                    "project_name": project_name,
                },
            }
        ]
        creates = 1 if entries is None else len(entries)
        review = _import_review(
            "import-link",
            url,
            destination,
            creates=creates,
            members=len(entries) if entries is not None else 0,
            zip_entries=entries is not None,
            existing_project_id=project_id,
            existing_project_name=existing_name,
        )
        return steps, review, declared

    steps = [
        {
            "index": 0,
            "op": "fetch",
            "summary": (
                f"fetch {urlparse(url).hostname or url} and import it into {destination}"
            ),
            "args": {"url": url, "request": request, "created_via": "link-import"},
        }
    ]
    review = _import_review(
        "import-link", url, destination, creates=1, members=0, zip_entries=False
    )
    return steps, review, declared


def _plan_import_zip(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `import-zip` planner: the deleted zip door as ONE step.

    The entry list is required and validated at PLAN time: it is the selection the
    operator confirmed in the entries modal, so an archive's own listing can never
    silently become the run's selection, and a `str` or a list holding a non-string
    is a 400 rather than a step that fails on a member it cannot name.

    ONE step and not the plan's `[fetch, extract-entries]` pair, on purpose: the
    door downloads to a temp file and deletes it in a `finally`. Splitting the
    download from the extraction would hand that temp path across a step boundary
    that no step owns, so a cancelled or failed operation would leak it - one body
    keeps the door's guarantee that the temp file is always deleted.

    When `params` name a project the one step is `attach-project`, for the reason
    `_plan_import_link` records: the gated outcome and its page are one decision
    inside `import_into_project`, so the primitive stays whole.
    """
    url = _import_url(target)
    import_policy.refuse_paid_or_gated(url)
    body = _import_body(url, params, extra=("entries", "project_id", "project_name"))
    entries = params.get("entries")
    if not isinstance(entries, list) or not all(isinstance(entry, str) for entry in entries):
        raise HTTPException(status_code=400, detail="entries must be a list of zip entry paths")
    declared, destination = _import_destination(session, params)
    request = body.model_dump(exclude={"url"}, exclude_none=True)
    project_id, project_name, existing_name = _project_target(session, params)
    host = urlparse(url).hostname or url

    if project_id or project_name:
        label = project_name or project_id
        steps = [
            {
                "index": 0,
                "op": "attach-project",
                "summary": f"fetch {host} and attach {len(entries)} file(s) to project {label}",
                "args": {
                    "url": url,
                    "request": request,
                    "entries": list(entries),
                    "project_id": project_id,
                    "project_name": project_name,
                },
            }
        ]
        review = _import_review(
            "import-zip",
            url,
            destination,
            creates=len(entries),
            members=len(entries),
            zip_entries=True,
            existing_project_id=project_id,
            existing_project_name=existing_name,
        )
        return steps, review, declared

    noun = "entry" if len(entries) == 1 else "entries"
    steps = [
        {
            "index": 0,
            "op": "fetch-zip",
            "summary": (
                f"fetch {urlparse(url).hostname or url} and import {len(entries)} "
                f"selected zip {noun} into {destination}"
            ),
            "args": {
                "url": url,
                "request": request,
                "entries": list(entries),
                "created_via": "zip-import",
            },
        }
    ]
    review = _import_review(
        "import-zip", url, destination, creates=len(entries), members=len(entries), zip_entries=True
    )
    return steps, review, declared


# --- enrich -------------------------------------------------------------------

# The fields the deleted enrich door read off `BundleEnrichRequest`. `keys` is
# the workflow's working set and travels in `params`; `refresh` and the cookie
# ride beside it into the one step's args.
ENRICH_PARAM_FIELDS = ("keys", "refresh", "thingiverse_cookie")


def _enrich_keys(params: dict) -> List[str]:
    """The bundle keys a plan names, checked before a step exists.

    A key is a storage-root-relative bundle path, so the list is refused unless
    it is a non-empty list of non-blank strings: a bare string would be iterated
    character by character, a blank key would declare the whole library with
    nothing to read, and an empty list is the zeroness the deleted door answered
    with an empty result - a plan with nothing to do is a 400, never a no-op.

    The cap is `bundle_service.ENRICH_MAX_KEYS` and its refusal is the
    primitive's own sentence, so the plan and a direct call refuse alike.
    """
    unknown = sorted(set(params) - set(ENRICH_PARAM_FIELDS))
    if unknown:
        raise HTTPException(
            status_code=400,
            detail=(
                f"unknown enrich parameter(s) {', '.join(unknown)}: an enrich takes "
                f"{', '.join(ENRICH_PARAM_FIELDS)}"
            ),
        )
    keys = params.get("keys")
    if (
        not isinstance(keys, list)
        or not keys
        or any(not isinstance(key, str) or not key.strip() for key in keys)
    ):
        raise HTTPException(status_code=400, detail="keys must be a list of bundle keys")
    if len(keys) > bundle_service.ENRICH_MAX_KEYS:
        raise HTTPException(
            status_code=400,
            detail=f"enrich at most {bundle_service.ENRICH_MAX_KEYS} bundles at a time",
        )
    if not isinstance(params.get("refresh", False), bool):
        raise HTTPException(status_code=400, detail="params.refresh must be true or false")
    cookie = params.get("thingiverse_cookie")
    if cookie is not None and not isinstance(cookie, str):
        raise HTTPException(
            status_code=400, detail="params.thingiverse_cookie must be a Cookie header string"
        )
    return [key.strip() for key in keys]


def _enrich_exclusions() -> List[dict]:
    """What an enrich will and will not do, as review prose with a reason per rule.

    The door is gone but its contract is not: the plan cannot read a page without
    fetching it, so the review has to name the rules the step will apply instead
    of leaving the operator to discover them in the results.
    """
    return [
        {
            "path": "",
            "reason": (
                "only an EMPTY provenance field is filled: a truthy creator, licence or "
                "licence URL the row already holds is never overwritten"
            ),
        },
        {
            "path": "",
            "reason": (
                "the licence and its URL are ONE pair, taken together or not at all, so a "
                "row with a licence token and no link keeps both"
            ),
        },
        {
            "path": "",
            "reason": (
                "the licence only ever comes from the page: there is no default and no "
                "guess, and a page that states none leaves the licence null"
            ),
        },
        {
            "path": "",
            "reason": (
                "a refusal (401/403/404 or a page with no metadata) is a per-bundle RESULT "
                "with the vendor's remedy sentence, never a failed step, so one rate-limited "
                "page does not fail the others"
            ),
        },
        {
            "path": "",
            "reason": (
                "a fresh cache record answers without a request, and the report reads the "
                "same cache and never fetches"
            ),
        },
        {
            "path": "",
            "reason": "`refresh` re-reads a page the cache already answered, and caches the newer record",
        },
        {
            "path": "",
            "reason": (
                f"at most {bundle_service.ENRICH_MAX_KEYS} bundles per operation, refused at "
                "plan time above that"
            ),
        },
    ]


def _plan_enrich(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `enrich` planner: the deleted enrichment door as ONE step.

    The primitive (`bundle_service.enrich_bundles`) is unchanged and is the only
    thing that fetches. Planning is therefore NETWORK-FREE for the import
    planner's reason: a plan may not fetch, because it would read every page
    twice - once to grade the review, once to write the cache - and its digest
    would depend on the network rather than on the request.

    The whole working set is ONE operation, not one step per key, because the
    primitive writes the cache ONCE per call: a step per bundle would be a
    settings write per bundle and a lost entry under concurrency.

    The target is deliberately `""`: the workflow's target is a WORKING SET, not
    one page, and `params["keys"]` names it. The keys are also the
    `declared_paths`, so the prefix lock serialises an enrich with any operation
    touching the same folder, and an empty selection is refused rather than
    planned as nothing to do.
    """
    keys = _enrich_keys(params)
    refresh = bool(params.get("refresh", False))
    cookie = params.get("thingiverse_cookie")
    summary = f"read the source page(s) for {len(keys)} bundle(s)"
    if refresh:
        summary += " again, ignoring the cache"
    steps = [
        {
            "index": 0,
            "op": "enrich",
            "summary": summary,
            # The cookie goes INSIDE `request` so `operations_runner._scrub_cookies`
            # redacts it in the persisted step args and plan, exactly as it does
            # for an import; the body reads it from the in-memory args first.
            "args": {
                "keys": keys,
                "refresh": refresh,
                "request": ({"thingiverse_cookie": cookie} if cookie is not None else {}),
            },
        }
    ]
    review = {
        "workflow": "enrich",
        "target": "",
        "moves": 0,
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": 0,
        "groups": [],
        "cover": None,
        "excluded": _enrich_exclusions(),
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [],
        "projects": [],
    }
    return steps, review, keys


def _plan_curator_measure(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `curator-measure` planner: one budgeted pass over a scope.

    The target is the scope, normalised by the scan's own ``normalise_scope`` so
    ``''`` is the whole library and a folder names exactly what a folder scan
    would walk. The plan never walks and never measures: the pass IS the operation
    and a second walk at plan time would double the cost and make the digest depend
    on the disk.

    ``resume_token`` is the only param, and it is the previous pass's checkpoint.
    A continuation is a NEW operation with a deterministic idempotency key derived
    from this token, so two triggers for the same resume point are one row.
    """
    unknown = set(params) - {"resume_token"}
    if unknown:
        raise HTTPException(
            status_code=400,
            detail=f"a curator pass takes only a `resume_token` param: {sorted(unknown)} are not part of this workflow",
        )
    try:
        scope = library_scan.normalise_scope(target or "")
    except library_scan.ScanScopeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if scope and not (Path(library_scan.STORAGE) / scope).is_dir():
        raise HTTPException(
            status_code=409,
            detail=f"no folder {scope!r} in the library: nothing was planned",
        )
    steps = [
        {
            "index": 0,
            "op": "curator-measure",
            "summary": (
                f"measure {scope or 'the whole library'}: reuse fresh rows, re-measure only "
                "what moved, and peek the archives the queue has not seen"
            ),
            "args": {"scope": scope},
        }
    ]
    review = {
        "workflow": "curator-measure",
        "target": scope,
        "moves": 0,
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": 0,
        "groups": [],
        "cover": None,
        "excluded": [],
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [],
        "projects": [],
    }
    return steps, review, [scope]


def _plan_vocabulary_suggest(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `vocabulary-suggest` planner: one run over a scope, from cached facts.

    The target is the scope a Curator pass just finished, normalised the same way the
    scan normalises one, so `''` is the whole library and the run's `declared_paths`
    is the scope it read rather than a list of every row it may write - the rows are
    vocabulary rows, and no library file moves.

    There is deliberately NO directory check here, unlike the Curator pass beside it:
    a suggestion run reads CACHED rows, so a scope whose folder has since been renamed
    away still has an answerable question. The plan cannot tell how many suggestions
    there will be without running the run (the whole point of the pass is that the
    answer is computed once), so the review declares no moves and no members.
    """
    if params:
        raise HTTPException(
            status_code=400,
            detail=(
                "a suggestion run takes no params: "
                f"{sorted(params)} are not part of this workflow"
            ),
        )
    try:
        scope = library_scan.normalise_scope(target or "")
    except library_scan.ScanScopeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    steps = [
        {
            "index": 0,
            "op": "vocabulary-suggest",
            "summary": (
                f"find makers and systems in {scope or 'the whole library'} from the "
                "cached facts: no folder is listed, no document is read and no "
                "archive is opened"
            ),
            "args": {"scope": scope},
        }
    ]
    review = {
        "workflow": "vocabulary-suggest",
        "target": scope,
        "moves": 0,
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": 0,
        "groups": [],
        "cover": None,
        "excluded": [],
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [],
        "projects": [],
    }
    return steps, review, [scope]


# How many rows one invocation measures before its runaway bound stops it. The bound
# is deliberately generous - the whole 1,283-name refresh is expected to take 15-20 s
# - so one invocation normally finishes the list: this is the number that keeps a
# pathological library from holding the API forever, not the expected cost.
IMPACT_STEP_BUDGET_SECONDS = 60.0
# One chunk is one preview batch call, one write set and one commit. 25 is small
# enough that a cancelled run loses a fraction of a second of work and large enough
# that the per-chunk overhead (a commit) stays noise beside the per-name cost.
IMPACT_CHUNK_ROWS = 25
# The ONE retry a stamp move is allowed to chain. Deeper is refused by name rather than
# clamped: a library whose vocabulary cannot hold still for one pass is a bug to
# report, not a loop to spin on.
MAX_IMPACT_RETRY_DEPTH = 1


def _plan_vocabulary_impact(session: Session, target: str, params: dict) -> Tuple[list, dict, List[str]]:
    """The `vocabulary-impact` planner: one resumable preview refresh over the WHOLE library.

    The number a queue row shows is a LIBRARY-WIDE fact, so this run always measures
    every `maker` row and every `system` row; `target` is the TRIGGER's scope, and it is
    validated (a malformed path is still a 409, not a silently ignored argument) and
    then ignored. Mutation: let the target carry the trigger's scope and a scoped
    suggestion run measures only the rows it read, stamping `rows=0, moves=0` on every
    row outside it as if that were today's answer - and a scoped trigger and an
    unscoped one become two operations over the same rows.

    `cursor` is an integer offset into the work list (every `maker` row then every
    `system` row, ordered by kind and id), and `retry_depth` counts the passes a moved
    stamp has chained; both ride the step args AND the plan intent.

    The plan never computes a preview: the run IS the operation, and a preview at plan
    time would be the request-path cost this ticket deletes. It does read the FOUR
    stamps (four memoised integers/digests), because those are the intent's way of
    saying which measurement this is.

    The refusals are the chain's integrity: a negative or non-integer cursor would
    address a row the list does not have, and a depth above one would let a library
    that keeps changing measure itself round and round instead of reporting it once.
    """
    unknown = set(params) - {"cursor", "retry_depth"}
    if unknown:
        raise HTTPException(
            status_code=400,
            detail=(
                "a vocabulary impact run takes only `cursor` and `retry_depth` params: "
                f"{sorted(unknown)} are not part of this workflow"
            ),
        )
    cursor = params.get("cursor", 0)
    retry_depth = params.get("retry_depth", 0)
    # `bool` is an `int` in Python and `True` as a cursor is a caller mistake, not "1".
    if isinstance(cursor, bool) or not isinstance(cursor, int) or cursor < 0:
        raise HTTPException(
            status_code=400,
            detail=f"a vocabulary impact run needs a non-negative integer `cursor`, not {cursor!r}",
        )
    if (
        isinstance(retry_depth, bool)
        or not isinstance(retry_depth, int)
        or retry_depth < 0
        or retry_depth > MAX_IMPACT_RETRY_DEPTH
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                f"a vocabulary impact run refuses retry_depth {retry_depth!r}: the vocabulary "
                f"moving under a run chains at most {MAX_IMPACT_RETRY_DEPTH} more pass, and a "
                "library that cannot hold still for one is a fault to report, not a loop"
            ),
        )
    try:
        # The trigger's scope is VALIDATED here and then ignored: this run is a
        # whole-library refresh whatever the trigger read. Keeping the check means a
        # malformed path is still the 409 it has always been.
        library_scan.normalise_scope(target or "")
    except library_scan.ScanScopeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    steps = [
        {
            "index": 0,
            "op": "vocabulary-impact",
            "summary": (
                "compute what confirming each name would move in the whole library, "
                "in bounded chunks: every maker and system row is previewed from the cached "
                "facts, no folder is listed and no file moves"
            ),
            "args": {"cursor": cursor, "retry_depth": retry_depth},
        }
    ]
    review = {
        "workflow": "vocabulary-impact",
        # The stored number is library-wide, so the review's target is too: the same
        # reason the operation's target is '', one level down.
        "target": "",
        "moves": 0,
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": 0,
        "groups": [],
        "cover": None,
        "excluded": [],
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [],
        "projects": [],
        # The measurement's identity, copied into the intent by `build_plan`.
        "stamps": vocabulary_service.current_stamps(session),
    }
    return steps, review, [""]


def _rebuild_sentence(counts: dict) -> str:
    """The pre-confirm sentence, computed BEFORE the confirm from the decisions."""
    sentence = (
        f"This would clear {counts['clear']} suggestions the current rules no longer "
        f"propose and keep {counts['keep']}; confirmed and rejected names are untouched."
    )
    if counts["merge"] > 0:
        sentence += (
            f" {counts['merge']} duplicate spellings are merged into names the rules "
            "still propose."
        )
    if counts["create"] > 0:
        sentence += f" {counts['create']} new suggestions the rules now propose are added."
    if counts["updated"] > 0:
        sentence += f" {counts['updated']} suggestions keep their place with refreshed evidence."
    return sentence


def _plan_vocabulary_rebuild(
    session: Session, target: str, params: dict
) -> Tuple[list, dict, List[str]]:
    """The `vocabulary-rebuild` planner: re-derive the whole queue under current rules.

    Takes NO params and ONLY the whole library: "the current rules propose nothing
    here" is a claim about every level, so a non-empty target is refused with 409
    rather than narrowed. The counts and the sentence come from `_plan_rebuild`, the
    SAME decision `rebuild()` executes, so the sentence the operator confirms is about
    the run that will happen. No timestamps ride the review, so the plan digest is
    stable and a moved queue between plan and confirm is a 409 STALE_PLAN.
    """
    if params:
        raise HTTPException(
            status_code=400,
            detail=(
                "a vocabulary rebuild takes no params: "
                f"{sorted(params)} are not part of this workflow"
            ),
        )
    try:
        scope = library_scan.normalise_scope(target or "")
    except library_scan.ScanScopeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if scope:
        raise HTTPException(
            status_code=409,
            detail=(
                "a vocabulary rebuild re-derives the WHOLE library: it runs only on the "
                "whole library, not a folder"
            ),
        )
    counts = vocabulary_service._plan_rebuild(session)["counts"]
    sentence = _rebuild_sentence(counts)
    skipped = counts["skipped_pointed_at"] + counts["skipped_uncovered"]
    nothing_reason = "Nothing would change: no suggestion would be cleared, merged or added."
    if skipped > 0:
        nothing_reason += (
            f" {skipped} suggestions cannot be judged by the rebuild and are left alone."
        )
    rebuild = {
        "clear": counts["clear"],
        "merge": counts["merge"],
        "create": counts["create"],
        "updated": counts["updated"],
        "keep": counts["keep"],
        "keep_makers": counts["keep_makers"],
        "keep_systems": counts["keep_systems"],
        "by_tier": counts["by_tier"],
        "skipped_pointed_at": counts["skipped_pointed_at"],
        "skipped_uncovered": counts["skipped_uncovered"],
        "sentence": sentence,
        "nothing_reason": nothing_reason,
    }
    steps = [
        {
            "index": 0,
            "op": "vocabulary-rebuild",
            "summary": (
                "re-derive the whole suggestion queue under the current rules from the "
                "cached facts, clearing every suggested row the rules no longer propose "
                "and keeping decided rows untouched"
            ),
            "args": {},
        }
    ]
    review = {
        "workflow": "vocabulary-rebuild",
        "target": "",
        "moves": 0,
        "creates": 0,
        "adopts": 0,
        "deletes": 0,
        "members": 0,
        "groups": [],
        "cover": None,
        "excluded": [],
        "existing_project_id": None,
        "existing_project_name": None,
        "move_list": [],
        "projects": [],
        "rebuild": rebuild,
    }
    return steps, review, [""]


# Submit -----------------------------------------------------------------------


def _existing_or_conflict(existing: Operation, intent: dict, digest: str, key: str) -> Tuple[Operation, bool]:
    if existing.plan_digest == digest:
        return existing, False
    raise HTTPException(
        status_code=409,
        detail=(
            f"idempotency_key {key!r} was already used for workflow {existing.workflow!r} "
            f"on target {existing.target!r} with plan digest {existing.plan_digest}; "
            f"this plan is workflow {intent['workflow']!r} on target "
            f"{intent['target']!r} with plan digest {digest}"
        ),
    )


def insert_operation(
    session: Session,
    plan: Plan,
    key: str,
    *,
    ctx: Optional[audit.AuditContext],
    submitted_by: str,
    submitted_by_id: Optional[str],
) -> Tuple[Operation, bool]:
    """Insert one queued operation and its steps under an already-claimed key.

    The ONE insert seam, shared by the client's `submit()` and the server's
    `submit_mount_import()`, so a boot-submitted row is the same row shape as a
    requested one. Callers do the idempotency lookup and plan recompute; nothing
    here re-reads the disk.

    FAIL-CLOSED: the audit row is staged in the same transaction as the
    operation row, so an audit insert failure rolls the operation back too. A
    write lock retries the WHOLE insert once under the `REQUEST` budget; only a
    lock that survives that retry becomes a 503, and it still leaves no row.
    """

    def insert_unit() -> Operation:
        """Rebuild and commit the whole insert; the retry re-runs this from scratch.

        The operation and its steps are reconstructed on every attempt because
        the failed transaction's pending rows are already gone. `operation.id` is
        a Python-side `uuid4`, so a retried attempt is a new row - nothing from
        the failed attempt has committed.
        """
        operation = Operation(
            workflow=plan.intent["workflow"],
            target=plan.intent["target"],
            plan_json=json.dumps(
                {
                    "intent": plan.intent,
                    "paths": plan.declared_paths,
                    "steps": plan.steps,
                    "review": plan.review,
                },
                sort_keys=True,
            ),
            plan_digest=plan.digest,
            idempotency_key=key,
            status=STATUS_QUEUED,
            submitted_by=submitted_by,
            submitted_by_id=submitted_by_id,
            request_id=ctx.request_id if ctx is not None else "-",
            created_at=now(),
        )
        session.add(operation)
        for step in plan.steps:
            session.add(
                OperationStep(
                    operation_id=operation.id,
                    step_index=step["index"],
                    op=step["op"],
                    args_json=_canonical(step["args"]).decode(),
                    status=STEP_PENDING,
                )
            )
        audit.stage(
            session,
            ctx,
            audit.Event(
                audit.OPERATION_SUBMIT,
                operation.id,
                {
                    "workflow": operation.workflow,
                    "target": operation.target,
                    "steps": len(plan.steps),
                    "idempotency_key": key,
                },
            ),
        )
        session.commit()
        return operation

    try:
        operation = db_retry.retry(db_retry.REQUEST, insert_unit, session=session)
    except IntegrityError:
        # A concurrent racer won the unique idempotency index; answer like the
        # "existing" case, or the 409 when the digest differs.
        session.rollback()
        existing = session.exec(select(Operation).where(Operation.idempotency_key == key)).first()
        if existing is None:
            raise
        return _existing_or_conflict(existing, plan.intent, plan.digest, key)
    session.refresh(operation)
    return operation, True


def submit(
    session: Session,
    plan_id: str,
    idempotency_key: str,
    *,
    ctx: Optional[audit.AuditContext],
    submitted_by: str,
    submitted_by_id: Optional[str],
) -> Tuple[Operation, bool]:
    """Insert one queued operation and its steps, or answer an existing one.

    This is the CLIENT door: the workflow must be one `WORKFLOWS` names, because
    the plan is decoded (`decode_plan_id`) and then recomputed before it is
    inserted. `insert_operation` is the shared write, so the audit row is staged
    in the same transaction as the operation row and an audit insert failure rolls
    the operation back too.
    """
    key = (idempotency_key or "").strip()
    if not key:
        raise HTTPException(status_code=400, detail="idempotency_key is required")
    # The key is asked FIRST, before the plan is recomputed, because a retry
    # after a timeout must reach the row it already made. `recompute_plan`
    # refuses a plan whose digest moved, and `create-project`'s review carries
    # `existing_project_id` and `creates`, which move as a consequence of the
    # operation itself - so recomputing first made every replay of a finished
    # operation a dead-end 409, and re-planning then yields a different digest
    # that the same key refuses too. This is safe because a replay that answers
    # here resolves to a row that already exists, so no new work is queued and
    # no second operation is created, while the stale-plan guard still runs for
    # every key that finds no row - which is the only place a stale plan could
    # queue unreviewed work.
    intent, digest = decode_plan_id(plan_id)

    existing = session.exec(select(Operation).where(Operation.idempotency_key == key)).first()
    if existing is not None:
        return _existing_or_conflict(existing, intent, digest, key)

    plan = recompute_plan(plan_id)
    return insert_operation(
        session,
        plan,
        key,
        ctx=ctx,
        submitted_by=submitted_by,
        submitted_by_id=submitted_by_id,
    )


def _scope_covers(running: str, requested: str) -> bool:
    """Whether an in-flight pass at ``running`` already covers ``requested``.

    The empty scope is the whole library and covers everything. A sub-scope does
    NOT cover its root or a sibling, which is the amendment's second direction: a
    root request while a sub-scope runs queues behind the path lock instead of
    adopting a pass that will not measure the rest of the tree.
    """
    return running == "" or running == requested or requested.startswith(running + "/")


def submit_curator_measure(
    scope: str,
    *,
    reason: str,
    resume_token: Optional[str] = None,
) -> Tuple[Operation, bool]:
    """Submit (or adopt) one Curator pass, from the server rather than a client.

    Adoption is one-directional and that direction is the point: an in-flight ROOT
    pass adopts a sub-scope Refresh; a root request while a SUB-SCOPE runs does not
    adopt and is queued, where the prefix path lock serialises it. The idempotency
    key is deterministic for a resume point, so a retriggered continuation is the
    same row; a fresh trigger names its reason and the day so a nightly pass is a
    new row every night rather than an answer forever.
    """
    with Session(engine) as session:
        in_flight = list(
            session.exec(
                select(Operation)
                .where(Operation.workflow == "curator-measure")
                .where(Operation.status.in_((STATUS_QUEUED, STATUS_RUNNING, STATUS_CANCELLING)))
                .order_by(Operation.created_at.desc(), Operation.id.desc())
            )
        )
        for operation in in_flight:
            if _scope_covers(operation.target or "", scope):
                return operation, False
        plan = build_plan(session, "curator-measure", scope, {"resume_token": resume_token} if resume_token else {})
        if resume_token:
            bucket = resume_token
        else:
            # A trigger is deterministic for the PASS IT FOLLOWS, not forever: the
            # newest finished pass for this scope anchors the key, so a retry of
            # the same trigger is one row and the next night's/post-scan's pass is
            # genuinely a new one. A reason-only key made the first nightly pass
            # the last one ever queued.
            latest = session.exec(
                select(Operation)
                .where(Operation.workflow == "curator-measure")
                .where(Operation.target == scope)
                .where(Operation.status.in_((STATUS_DONE, STATUS_FAILED, STATUS_CANCELLED)))
                .order_by(Operation.finished_at.desc(), Operation.id.desc())
            ).first()
            anchor = (latest.finished_at if latest is not None and latest.finished_at else "initial")
            bucket = f"{reason}-{anchor.replace(':', '').replace('+', '')}"
        key = f"curator-measure:{scope}:{bucket}"
        existing = session.exec(select(Operation).where(Operation.idempotency_key == key)).first()
        if existing is not None:
            return existing, False
        return insert_operation(
            session,
            plan,
            key,
            ctx=audit.system_context(),
            submitted_by="system",
            submitted_by_id=None,
        )


def submit_vocabulary_suggest(scope: str, *, anchor: str) -> Tuple[Operation, bool]:
    """Submit (or adopt) one suggestion run, from the server rather than a client.

    The anchor is the Curator pass whose completion asked for this run, so the
    idempotency key is deterministic FOR THAT PASS: the runner delivers a terminal
    row once, but a retried delivery (or a restart's repair) must answer the same row
    instead of queueing a second run over the same scope. A later pass anchors its
    own key, which is what makes "one run per finished pass" true in both
    directions - a repeated trigger is not a second run, and the next pass is not an
    answer the first one already gave.

    Submitted as `system`, like every other server trigger: no person clicked this.
    """
    with Session(engine) as session:
        plan = build_plan(session, "vocabulary-suggest", scope, {})
        key = f"vocabulary-suggest:{plan.intent['target']}:{anchor}"
        existing = session.exec(select(Operation).where(Operation.idempotency_key == key)).first()
        if existing is not None:
            return existing, False
        return insert_operation(
            session,
            plan,
            key,
            ctx=audit.system_context(),
            submitted_by="system",
            submitted_by_id=None,
        )


def _intent_stamps(operation: Operation) -> dict:
    """The four stamps an operation was planned under, from its stored plan_json.

    Empty for a row this build did not write (a pre-migration row, a hand-made test
    row), which is exactly why "no stamps" can never adopt: an adoption compares four
    values and an empty dict equals none of them.
    """
    try:
        intent = (json.loads(operation.plan_json or "{}") or {}).get("intent") or {}
    except (TypeError, ValueError):
        return {}
    return dict(intent.get("stamps") or {})


def _vocabulary_impact_key(target: str, cursor: int, retry_depth: int, stamps: dict) -> str:
    """The idempotency key of one impact delivery: target, cursor, measurement, retry.

    The CURSOR is what makes a continued delivery a new row instead of a 409 from
    `_existing_or_conflict`, and the STAMP TAG is what makes a genuinely new
    measurement a new row too: the first pass of a later era uses the same cursor 0, so
    a keyed-on-the-cursor-alone row would answer the finished earlier pass and the
    refresh would never run again. The tag is a digest of the four stamps, so two
    deliveries of the SAME measurement are one row and a moved vocabulary is a new one.

    The DEPTH names the one retry a mid-run stamp move may chain. It is separate from
    the tag because the retry's tag is the moved-era tag while its parent's is the old
    one - the two already differ - and stating it keeps "which pass is this" readable
    in the ledger rather than inferable from a hash.
    """
    tag = hashlib.sha256(_canonical(stamps)).hexdigest()[:16]
    key = f"vocabulary-impact:{target}:{int(cursor)}:{tag}"
    if int(retry_depth) > 0:
        key = f"{key}:retry{int(retry_depth)}"
    return key


def _delivery_completes(session: Session, operation: Operation) -> bool:
    """Whether `operation` finished THIS era's whole measurement, from its own result.

    `STATUS_DONE` alone is not enough: a run that stops on its chunk budget also
    finishes DONE, and the rest of the list then lives in a separately keyed
    continuation row. Only the step's `exhausted` flag says every row was measured
    under these stamps, so a DONE row without it is a PARTIAL and answers no trigger.
    An unreadable, absent or empty step result counts as NOT complete - the safe
    direction, because the cost of being wrong is a refresh that never runs again.
    """
    if operation.status != STATUS_DONE:
        return False
    step = session.exec(
        select(OperationStep)
        .where(OperationStep.operation_id == operation.id)
        .order_by(OperationStep.step_index.desc())
    ).first()
    return bool(_result_of(step).get("exhausted"))


def _live_delivery_key(
    session: Session, dead_key: str
) -> Tuple[str, Optional[Operation]]:
    """The key this attempt claims when a DEAD row owns `dead_key`, and its row if any.

    A key is TAKEN only when the row under it is either LIVE (`queued`, `running`,
    `cancelling`) or COMPLETE by `_delivery_completes` - a DONE row whose step
    reported `exhausted`. A row that is CANCELLED, FAILED, or DONE without
    `exhausted` is SKIPPED, never returned: each of those answers less than the whole
    era, so a walk that stopped on one would wedge the next attempt exactly as the
    base key wedged the trigger. A cancelled, failed or partial delivery is not a
    measurement (see `submit_vocabulary_impact`), so the next attempt takes a distinct
    key for the SAME plan: the digest still agrees, so the row that IS this era's
    answer - a live or complete one - is still adopted, or still 409s a genuinely
    different plan. The walk stops at the first key that is free, live or complete, so
    a second dead delivery is a THIRD key, never a second 409. `None` as the row means
    the key is free.
    """
    parts = dead_key.rsplit(":attempt", 1)
    base = parts[0]
    attempt = int(parts[1]) + 1 if len(parts) == 2 else 1
    while True:
        key = f"{base}:attempt{attempt}"
        existing = session.exec(select(Operation).where(Operation.idempotency_key == key)).first()
        if existing is None:
            return key, None
        if existing.status in (STATUS_QUEUED, STATUS_RUNNING, STATUS_CANCELLING):
            return key, existing
        if _delivery_completes(session, existing):
            return key, existing
        attempt += 1


def submit_vocabulary_impact(
    target: str,
    *,
    cursor: int = 0,
    retry_depth: int = 0,
) -> Tuple[Operation, bool]:
    """Submit (or adopt) one impact refresh, from the server rather than a client.

    `target` is the TRIGGER's scope, and only narration: it is validated by the plan
    and then normalised away, so the operation, its idempotency key and its adoption
    all speak of the WHOLE library. The number a queue row shows is a library-wide
    fact, so a scoped suggestion run has to refresh every row; normalising the target
    is also what makes a scoped trigger and an unscoped one ONE operation instead of
    two passes over the same rows.

    INITIAL-SUBMIT ADOPTION, and only there: a trigger (`cursor == 0`,
    `retry_depth == 0`) adopts an in-flight `vocabulary-impact` operation for the same
    target when that operation's intent stamps EQUAL the current four. Equal stamps
    mean the in-flight run is measuring exactly what this trigger would measure, so a
    second row would compute the same numbers twice; unequal stamps mean the library
    moved, and the moved-era tag makes this trigger a genuinely new row instead. A
    continuation (`cursor > 0`) and a retry (`retry_depth > 0`) NEVER adopt: they are
    the next step of a run already in progress, and answering them with an older row
    would silently drop the rest of the list.

    A CANCELLED, FAILED OR PARTIAL DONE ROW UNDER THIS ERA'S KEY IS NOT A MEASUREMENT,
    and is never adopted. A cancel is the operator's own click; a failure is
    `_fail_interrupted`, a server restart during a multi-chunk refresh; and a DONE row
    only answers the era when its step reported `exhausted` (see
    `_delivery_completes`) - a run that stopped on its chunk budget finishes DONE with
    the rest of the list in a separately keyed continuation row, so it measured only
    part of the library. Any of them would answer every later trigger with
    `created=False`, so the refresh would never run again and the banner would keep
    telling the operator to press a button that does nothing. The era does not move
    (nothing was written to the vocabulary), so the SAME key comes back on the next
    trigger - and the row that is less than the whole era must not be the answer. The
    attempt gets a distinct key for the SAME measurement (see `_live_delivery_key`), so
    this is a new delivery of this era, not a new era.

    Submitted as `system`, like every other server trigger: no person clicked this, and
    the audit row says so.
    """
    with Session(engine) as session:
        plan = build_plan(
            session,
            "vocabulary-impact",
            target,
            {"cursor": cursor, "retry_depth": retry_depth},
        )
        # ONE stamp source: the plan just read them, and the key, the adoption and the
        # step body all have to be talking about the same measurement.
        stamps = dict(plan.intent.get("stamps") or {})
        if int(cursor) == 0 and int(retry_depth) == 0:
            in_flight = list(
                session.exec(
                    select(Operation)
                    .where(Operation.workflow == "vocabulary-impact")
                    .where(Operation.target == plan.intent["target"])
                    .where(Operation.status.in_((STATUS_QUEUED, STATUS_RUNNING, STATUS_CANCELLING)))
                    .order_by(Operation.created_at.desc(), Operation.id.desc())
                )
            )
            for operation in in_flight:
                if _intent_stamps(operation) == stamps:
                    return operation, False
        key = _vocabulary_impact_key(plan.intent["target"], cursor, retry_depth, stamps)
        existing = session.exec(select(Operation).where(Operation.idempotency_key == key)).first()
        live = existing is not None and existing.status in (
            STATUS_QUEUED, STATUS_RUNNING, STATUS_CANCELLING
        )
        if existing is not None and not live and not _delivery_completes(session, existing):
            # A dead or partial delivery is not a measurement: skip it, never adopt it.
            key, existing = _live_delivery_key(session, key)
        if existing is not None:
            return _existing_or_conflict(existing, plan.intent, plan.digest, key)
        return insert_operation(
            session,
            plan,
            key,
            ctx=audit.system_context(),
            submitted_by="system",
            submitted_by_id=None,
        )


def curator_measure_due(interval_seconds: int) -> bool:
    """One cheap query: has a DONE pass finished inside the nightly interval?"""
    with Session(engine) as session:
        latest = session.exec(
            select(Operation)
            .where(Operation.workflow == "curator-measure")
            .where(Operation.status == STATUS_DONE)
            .order_by(Operation.finished_at.desc(), Operation.id.desc())
        ).first()
    if latest is None or not latest.finished_at:
        return True
    try:
        finished = datetime.fromisoformat(latest.finished_at)
        current = datetime.fromisoformat(now())
    except ValueError:
        return True
    return (current - finished).total_seconds() >= interval_seconds


def submit_mount_import() -> Tuple[Operation, bool]:
    """Submit the boot's one mount import, or answer the row already in flight.

    The submitter is the SERVER, and the row says so: `submitted_by` reads
    `"system"` and the audit row carries `audit.system_context()`, so the
    operation and its audit row name the same principal.

    An existing `queued`/`running`/`cancelling` row for the SAME target is
    answered instead of inserting a second one. The walk is idempotent, and after
    a mid-walk crash `resume_on_startup` re-queues the old row - one row in flight
    is the ledger fact we want, and a second submit would only race that repair.

    The idempotency key names the boot (`mount-import:<root>:<uuid4>`) ON PURPOSE:
    a key derived from the root alone would make the SECOND boot answer the first
    boot's row and never walk again, which is the one thing a startup import must
    not do. That is also why nothing here keeps a fixed number of rows: growth is
    bounded by the ledger's own `prune()` (newest `PRUNE_KEEP_NEWEST` terminal rows
    union `PRUNE_MAX_AGE_DAYS` days), not by a bespoke KEEP.
    """
    root = mount_import.MOUNT_IMPORT_PATH
    plan = _plan_mount_import(root)
    with Session(engine) as session:
        in_flight = session.exec(
            select(Operation)
            .where(Operation.workflow == plan.intent["workflow"])
            .where(Operation.target == root)
            .where(Operation.status.in_((STATUS_QUEUED, STATUS_RUNNING, STATUS_CANCELLING)))
            .order_by(Operation.created_at.desc(), Operation.id.desc())
        ).first()
        if in_flight is not None:
            return in_flight, False
        return insert_operation(
            session,
            plan,
            f"mount-import:{root}:{uuid.uuid4()}",
            ctx=audit.system_context(),
            submitted_by=audit.ACTOR_SYSTEM_USERNAME,
            submitted_by_id=None,
        )


# Reads ------------------------------------------------------------------------


def get_operation(session: Session, operation_id: str) -> Operation:
    operation = session.get(Operation, operation_id)
    if operation is None:
        raise HTTPException(status_code=404, detail="Operation not found")
    return operation


def steps_for(session: Session, operation_id: str) -> List[OperationStep]:
    statement = (
        select(OperationStep)
        .where(OperationStep.operation_id == operation_id)
        .order_by(OperationStep.step_index)
    )
    return list(session.exec(statement))


def _step_payload(step: OperationStep) -> dict:
    return {
        "index": step.step_index,
        "op": step.op,
        "status": step.status,
        "result": json.loads(step.result_json) if step.result_json else None,
        "error": step.error,
        "started_at": step.started_at,
        "finished_at": step.finished_at,
    }


def operation_payload(session: Session, operation: Operation) -> dict:
    """The `OperationOut` shape, steps included; `args_json` is never exposed."""
    return {
        "id": operation.id,
        "workflow": operation.workflow,
        "target": operation.target,
        "status": operation.status,
        "submitted_by": operation.submitted_by,
        "created_at": operation.created_at,
        "started_at": operation.started_at,
        "finished_at": operation.finished_at,
        "error": operation.error,
        "undo_state": operation.undo_state,
        "superseded_by": operation.superseded_by,
        "acknowledged_at": operation.acknowledged_at,
        "acknowledged_by": operation.acknowledged_by,
        "steps": [_step_payload(step) for step in steps_for(session, operation.id)],
    }


def list_operations(
    session: Session,
    state: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
    workflow: Optional[str] = None,
    target: Optional[str] = None,
    submitted_by: Optional[str] = None,
    acknowledged: Optional[str] = None,
) -> Tuple[List[Operation], int]:
    """One newest-first page of the queue, narrowed by the filters the UI asks with.

    `state` and `workflow` are vocabulary and are therefore validated: an unknown
    value is a client bug, refused with the list it should have used.

    `workflow` is checked against `KNOWN_WORKFLOWS`, not `WORKFLOWS`: a
    boot-submitted row has to be readable (`GET /operations?workflow=mount-import`
    is how the browser reads the newest walk), while `build_plan`/`decode_plan_id`
    keep refusing it, so a readable workflow is not a startable one.

    `target` and `submitted_by` are exact-match and deliberately NOT validated.
    They exist because two questions are properties of the whole ledger, not of a
    page: "is there an operation for THIS target I can resume" must be one exact
    question rather than a client-side scan of a truncated page, and "only mine"
    must be a server filter rather than a lie about a page. An unknown target or
    submitter answers `[]`, the honest answer, and neither can become an existence
    oracle: this route is READ and `GET /operations/{operation_id}` already
    answers the same question to the same caller.

    An EMPTY filter is an ABSENT filter: `""` for `state`, `workflow` or
    `submitted_by` means "no filter" and is dropped BEFORE the vocabulary check
    below, so `?state=` and `?workflow=` answer the unfiltered page instead of a
    400. The client's own default filters are `""` for all three, and an empty
    submitter is not a legal value, so refusing them would turn a blank queue red
    where a third-party client passing an empty select value would break.
    `?target=` is the one exception and keeps meaning the library root.

    `acknowledged` is the third vocabulary filter (Mf-769p): `false` asks for the rows
    nobody has acknowledged, `true` for the acknowledged ones, `both` for the whole
    ledger. ABSENT MEANS `both`, deliberately not `false`: the other readers of this
    queue (the settings scans, the scan door, the operation panel, the imports queue)
    must not lose an acknowledged failure. Only the work chip and the queue ask
    explicitly, so both readers say what they mean without breaking anyone else.
    """
    state = state or None
    workflow = workflow or None
    submitted_by = submitted_by or None
    acknowledged = acknowledged or None
    if state is not None and state not in STATUSES:
        raise HTTPException(status_code=400, detail="unknown state")
    if workflow is not None and workflow not in KNOWN_WORKFLOWS:
        raise HTTPException(status_code=400, detail="unknown workflow")
    if acknowledged is not None and acknowledged not in ACKNOWLEDGED_FILTERS:
        raise HTTPException(status_code=400, detail="unknown acknowledged")
    filters = []
    if state:
        filters.append(Operation.status == state)
    if workflow:
        filters.append(Operation.workflow == workflow)
    if acknowledged == ACKNOWLEDGED_FALSE:
        filters.append(Operation.acknowledged_at.is_(None))
    elif acknowledged == ACKNOWLEDGED_TRUE:
        filters.append(Operation.acknowledged_at.is_not(None))
    # `is not None`, never truthiness: `""` is the library root, a legal target.
    if target is not None:
        filters.append(Operation.target == target)
    if submitted_by:
        filters.append(Operation.submitted_by == submitted_by)
    total = session.exec(select(func.count()).select_from(Operation).where(*filters)).one()
    statement = (
        select(Operation)
        .where(*filters)
        .order_by(Operation.created_at.desc(), Operation.id.desc())
        .offset(offset)
        .limit(limit)
    )
    return list(session.exec(statement)), int(total)


# Cancel -----------------------------------------------------------------------


def _cancel_detail(previous: str, result: str) -> dict:
    """The one detail shape a cancel row carries, for BOTH branches.

    `previous` is the state the caller found the operation in and `result` is
    what it is now, both plain strings (`queued`/`cancelled` for a queued
    operation, `running`/`cancelling` for a running one). One name for the pair
    is what keeps the two branches from drifting apart - the row is read by an
    operator, so the two answers must be spelled the same way.
    """
    return {"previous": previous, "result": result}


def cancel(session: Session, operation_id: str, ctx: Optional[audit.AuditContext]) -> Operation:
    operation = get_operation(session, operation_id)
    if operation.status in TERMINAL_STATUSES:
        raise HTTPException(status_code=409, detail=f"the operation is already {operation.status}")
    if operation.status == STATUS_CANCELLING:
        raise HTTPException(status_code=409, detail="the operation is already being cancelled")
    if operation.status == STATUS_QUEUED:

        def cancel_queued() -> None:
            """Re-apply the whole queued cancel; a rollback would otherwise lose it."""
            if operation.status != STATUS_QUEUED:
                # The decision that sent us here is stale: the runner promoted the
                # row while this attempt held (or lost) the lock. Write nothing
                # rather than cancel a row that is now running - the caller gets
                # the row back and the response tells the truth about its status.
                return
            operation.status = STATUS_CANCELLED
            operation.finished_at = now()
            operation.undo_state = UNDO_NONE
            session.exec(delete(OperationLock).where(OperationLock.operation_id == operation.id))
            audit.stage(
                session,
                ctx,
                audit.Event(
                    audit.OPERATION_CANCEL, operation.id, _cancel_detail("queued", "cancelled")
                ),
            )
            session.add(operation)
            session.commit()

        db_retry.retry(db_retry.REQUEST, cancel_queued, session=session)
    elif operation.status == STATUS_RUNNING:
        # The runner finishes the running step and skips the rest.

        def cancel_running() -> None:
            """Re-apply the whole running cancel; a rollback would otherwise lose it."""
            if operation.status != STATUS_RUNNING:
                # Same staleness guard as `cancel_queued`: a retried attempt must
                # not overwrite a status the runner moved on to.
                return
            operation.status = STATUS_CANCELLING
            audit.stage(
                session,
                ctx,
                audit.Event(
                    audit.OPERATION_CANCEL, operation.id, _cancel_detail("running", "cancelling")
                ),
            )
            session.add(operation)
            session.commit()

        db_retry.retry(db_retry.REQUEST, cancel_running, session=session)
    return operation


# Acknowledgement (Mf-769p) -----------------------------------------------------


def _acknowledge_detail(operation: Operation, *, bulk: bool) -> dict:
    """The detail one acknowledgement row carries.

    `target` is the operation's own target (the library root or path it acted on),
    the same pair `operation.submit` records; `bulk` says whether the row came from
    POST /operations/acknowledge or from the single-row route, which is the one
    thing a reader of the audit log cannot reconstruct afterwards.
    """
    return {
        "workflow": operation.workflow,
        "target": operation.target,
        "status": operation.status,
        "bulk": bulk,
    }


def acknowledge(
    session: Session, operation_id: str, ctx: Optional[audit.AuditContext]
) -> Operation:
    """Acknowledge one finished operation; the failure itself is never rewritten.

    The 409 is decided before the write unit so the sentence can name the status the
    caller found; the write itself runs inside `db_retry.retry`, the `cancel()`
    precedent: a locked commit is re-applied from scratch, with a staleness re-check
    so a retried attempt never stamps a row that has left the terminal states.

    Acknowledging twice is ONE fact: the second call is a 200 that rewrites neither
    stamp and stages no second audit row.
    """
    operation = get_operation(session, operation_id)
    if operation.status not in TERMINAL_STATUSES:
        raise HTTPException(
            status_code=409,
            detail=(
                f"the operation is still {operation.status}; "
                "only a finished operation can be acknowledged"
            ),
        )

    def acknowledge_terminal() -> None:
        """Re-apply the whole acknowledgement; a rollback would otherwise lose it."""
        if operation.status not in TERMINAL_STATUSES:
            # The decision that sent us here is stale; write nothing rather than
            # stamp a row whose state is no longer the one the caller was told.
            return
        if operation.acknowledged_at is not None:
            # Already acknowledged: the stamps stay as the first ack wrote them.
            return
        operation.acknowledged_at = now()
        operation.acknowledged_by = ctx.actor.username if ctx is not None else None
        audit.stage(
            session,
            ctx,
            audit.Event(
                audit.OPERATION_ACKNOWLEDGE, operation.id, _acknowledge_detail(operation, bulk=False)
            ),
        )
        session.add(operation)
        session.commit()

    db_retry.retry(db_retry.REQUEST, acknowledge_terminal, session=session)
    return operation


def unacknowledge(
    session: Session, operation_id: str, ctx: Optional[audit.AuditContext]
) -> Operation:
    """Reverse an acknowledgement; the acknowledgement stays in the audit log.

    The WHOLE unit - the load, the no-op check, the cleared fields, the audit row
    and the commit - runs inside `db_retry.retry`, so a locked commit re-loads and
    re-checks the no-op instead of reversing a fact a concurrent caller already
    reversed. There is deliberately no terminal check: reversing an acknowledgement
    on a row that carries none is a 200 no-op with no audit row.
    """

    def unacknowledge_unit() -> Operation:
        operation = get_operation(session, operation_id)
        if operation.acknowledged_at is None:
            return operation
        previous_at = operation.acknowledged_at
        previous_by = operation.acknowledged_by
        operation.acknowledged_at = None
        operation.acknowledged_by = None
        audit.stage(
            session,
            ctx,
            audit.Event(
                audit.OPERATION_UNACKNOWLEDGE,
                operation.id,
                {
                    "workflow": operation.workflow,
                    "target": operation.target,
                    "status": operation.status,
                    "previous_acknowledged_at": previous_at,
                    "previous_acknowledged_by": previous_by,
                },
            ),
        )
        session.add(operation)
        session.commit()
        return operation

    return db_retry.retry(db_retry.REQUEST, unacknowledge_unit, session=session)


def acknowledge_many(
    session: Session,
    *,
    ids: Optional[Sequence[str]] = None,
    all_failed: bool = False,
    ctx: Optional[audit.AuditContext],
) -> Tuple[List[str], List[str], List[str]]:
    """Acknowledge up to `ACKNOWLEDGE_LIMIT` finished operations in one commit.

    `all_failed` names exactly the rows the work chip counted - failed AND
    unacknowledged, newest first, bounded by `ACKNOWLEDGE_LIMIT` - so the chip and
    this sweep cannot disagree about which failures were swept. `ids` names rows
    explicitly, duplicate ids deduped order-preserving.

    Returns `(acknowledged, already_acknowledged, skipped)`: what this call stamped,
    what already carried a stamp (one fact, so no second audit row), and everything
    else - an id with no row, or an operation that has not finished. The SELECT
    itself runs inside the retried unit, because a rollback must re-select and
    re-apply rather than trust a list read under a lock that was lost.
    """
    requested = list(dict.fromkeys(ids or [])) if not all_failed else []
    acknowledged: List[str] = []
    already_acknowledged: List[str] = []
    skipped: List[str] = []

    def acknowledge_batch() -> None:
        """The SELECT and every write are one unit: a retry starts both again."""
        acknowledged.clear()
        already_acknowledged.clear()
        skipped.clear()
        statement = select(Operation).order_by(
            Operation.created_at.desc(), Operation.id.desc()
        )
        if all_failed:
            statement = statement.where(
                Operation.status == STATUS_FAILED, Operation.acknowledged_at.is_(None)
            ).limit(ACKNOWLEDGE_LIMIT)
        else:
            statement = statement.where(Operation.id.in_(requested))
        rows = list(session.exec(statement))
        stamp = now()
        acknowledged_by = ctx.actor.username if ctx is not None else None
        for operation in rows:
            if operation.status not in TERMINAL_STATUSES:
                skipped.append(operation.id)
                continue
            if operation.acknowledged_at is not None:
                already_acknowledged.append(operation.id)
                continue
            operation.acknowledged_at = stamp
            operation.acknowledged_by = acknowledged_by
            audit.stage(
                session,
                ctx,
                audit.Event(
                    audit.OPERATION_ACKNOWLEDGE,
                    operation.id,
                    _acknowledge_detail(operation, bulk=True),
                ),
            )
            session.add(operation)
            acknowledged.append(operation.id)
        if not all_failed:
            found = {operation.id for operation in rows}
            skipped.extend(operation_id for operation_id in requested if operation_id not in found)
        session.commit()

    db_retry.retry(db_retry.REQUEST, acknowledge_batch, session=session)
    return acknowledged, already_acknowledged, skipped


# Undo -------------------------------------------------------------------------


def _step_of(session: Session, operation_id: str, op: str) -> Optional[OperationStep]:
    """The first step of `op`, or `None`; the steps table is the record, not the plan."""
    statement = (
        select(OperationStep)
        .where(OperationStep.operation_id == operation_id, OperationStep.op == op)
        .order_by(OperationStep.step_index)
    )
    return session.exec(statement).first()


def _project_step(session: Session, operation_id: str) -> Optional[OperationStep]:
    return _step_of(session, operation_id, "create-project")


def undo(session: Session, operation_id: str, ctx: Optional[audit.AuditContext]) -> dict:
    """Undo one finished operation, workflow by workflow.

    The guards below are the shared ones - a superseded, already-undone, unfinished
    or nothing-changed operation answers the same 409 whichever workflow it was -
    and only the body is workflow-shaped.

    `library-scan` is `UNDO_NONE`, so the shared nothing-changed guard fires before
    any workflow body runs: a scan writes no bytes and its rows are the library's
    own files, so undoing it would mean deleting rows - a delete workflow, which is
    WRITE and not this ticket. The deleted door had no undo either.

    `import-link` and `import-zip` undo the one asset row (and bytes) their fetch
    step created, and the zip leg also deletes the folder rows the mirrored tree
    created - never a folder that predated the run, and never a file it did not
    write. What neither leg does is put the remote file back: there is nothing on
    the library side to restore, so the undo removes what the run added. A plan
    whose step attached the import to a project delegates to the attach leg
    first, which removes the memberships and only the project the run created.

    `extract` removes only the empty folder rows its register step measured
    creating, and never the bytes: the extracted files are library content now,
    and its response says so.

    `enrich` drops only the cache records its own run fetched, and only while
    they are still its own; it edits no bundle row and no project, because this
    step never wrote one.

    `relocate` folds the folder moves back - the retired rows first, then the
    ledger, then the destination rows the move created - and deletes no project,
    because a relocate creates none.
    """
    operation = get_operation(session, operation_id)
    if operation.undo_state == UNDO_SUPERSEDED:
        raise HTTPException(
            status_code=409,
            detail={
                "reason": f"a later operation ({operation.superseded_by}) changed the same paths after this one",
                "superseded_by": operation.superseded_by,
                "undo_state": "superseded",
            },
        )
    if operation.undo_state == UNDO_UNDONE:
        raise HTTPException(status_code=409, detail="the operation has already been undone")
    if operation.status not in TERMINAL_STATUSES:
        raise HTTPException(status_code=409, detail="the operation has not finished")
    if operation.undo_state == UNDO_NONE:
        raise HTTPException(
            status_code=409, detail="this operation changed nothing that can be undone"
        )

    if operation.workflow == "create-project":
        return _undo_create_project(session, operation, ctx)
    if operation.workflow == "split-and-create":
        return _undo_split_and_create(session, operation, ctx)
    if operation.workflow == "relocate":
        return _undo_relocate(session, operation, ctx)
    if operation.workflow == "adopt":
        return _undo_adopt(session, operation, ctx)
    if operation.workflow == "extract-and-create":
        return _undo_extract_and_create(session, operation, ctx)
    if operation.workflow == "extract":
        return _undo_extract(session, operation, ctx)
    if operation.workflow == "import-link":
        return _undo_import_link(session, operation, ctx)
    if operation.workflow == "import-zip":
        return _undo_import_zip(session, operation, ctx)
    if operation.workflow == "enrich":
        return _undo_enrich(session, operation, ctx)
    if operation.workflow == "vocabulary-rebuild":
        return _undo_vocabulary_rebuild(session, operation, ctx)
    raise HTTPException(
        status_code=409, detail=f"undo is not implemented for workflow {operation.workflow!r}"
    )


def _undo_create_project(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """The create-project undo: fold any move this plan prepended, then the project.

    A bundle create may have PREPENDED a `move` step (Scope B: it files its folder
    at import time), so the fold runs first and is resumable, not atomic: the
    retired folder rows are recreated, the ledger is folded (it is keyed by the
    operation's deterministic intent, so it is findable even if the step died
    before writing its result, and a fold that already happened - `AlreadyUndone` -
    leaves the bytes back), and the destination rows the move created are dropped
    while they are still empty. Only then is the project deleted - the audit row,
    the `undo_state` flip and the two deleted tables are one atomic fact inside
    `delete_project`, but they are the SECOND fact of this undo, not the only one.
    """
    step = _project_step(session, operation.id)
    result = json.loads(step.result_json) if step and step.result_json else {}
    if not result.get("created"):
        operation.undo_state = UNDO_NONE
        session.add(operation)
        session.commit()
        raise HTTPException(
            status_code=409,
            detail="nothing to undo: the project already existed before this operation",
        )
    project = session.get(Project, result.get("project_id"))
    if project is None:
        raise HTTPException(
            status_code=409, detail="the project this operation created is already gone"
        )

    project_id = project.id
    project_name = project.name
    move_step = _step_of(session, operation.id, "move")
    move_result = _result_of(move_step)
    # The retired rows FIRST, for the split's reason: the fold takes each moved
    # folder's `parent_id` from the row at its old parent path, so a row restored
    # afterwards would leave every child pointing at the grandparent.
    retired = move_result.get("retired") or []
    if retired:
        _restore_retired(retired)
    # The move step this workflow may have prepended is folded next: its ledger is
    # keyed by the operation's deterministic intent, so it is findable even if the
    # step died before writing its result. An absent ledger (the overwhelmingly
    # common case - most creates file nothing) is not an error.
    ledger_id = move_result.get("ledger_id") or move_service.ledger_id_for_intent(
        move_intent(operation.id)
    )
    if ledger_id:
        try:
            move_service.undo_ledger(ledger_id, ctx=ctx)
        except move_service.AlreadyUndone:
            # A resumed undo, or a run that folded and died: the bytes are back.
            pass
    # The destination rows this run's move created are dropped only while their
    # directory is gone or empty: a folder another operation has since put work in
    # keeps its row.
    _retire_created_folders(move_result)
    # Staged BEFORE the delete on purpose: `delete_project` commits once, so the
    # audit row, the `undo_state` flip and the two deleted tables are one atomic
    # fact - an injected audit failure leaves the project alive. The files are
    # never touched, and `audit_ctx=None` keeps `project.delete` out of this
    # ledger (the undo row is the operation's own record).
    operation.undo_state = UNDO_UNDONE
    audit.stage(
        session,
        ctx,
        audit.Event(
            audit.OPERATION_UNDO,
            operation.id,
            {"project_id": project_id, "project_name": project_name},
        ),
    )
    session.add(operation)
    project_service.delete_project(session, project, audit_ctx=None)
    return {
        "operation_id": operation.id,
        "undone": True,
        "project_id": project_id,
        "project_name": project_name,
    }


def _undo_relocate(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Fold a relocate back: the retired rows, the moves, the emptied folders, the state.

    The order is the split's, and it is load-bearing for the split's reason:

      1. the folder rows the move step retired are recreated FIRST. The move fold's
         row rewrite takes each moved folder's `parent_id` from the row at its old
         parent path, so restoring afterwards would leave every child pointing at
         the grandparent - rows that are not byte-identical to the pre-plan
         snapshot, which is exactly what this undo owes;
      2. `move_service.undo_ledger` folds the landed pairs back and the
         `operation.undo` audit row is staged INTO that transaction, so the record
         commits with `undone = 1`. `AlreadyUndone` is tolerated: a run that folded
         and died leaves a retry to finish the rest;
      3. the folder rows for the directories the move CREATED (`creates`) are
         retired. Only a row whose directory is gone or empty is removed - a folder
         another operation has since put work in is left alone, and the response's
         `payload_residue` says so;
      4. `undo_state = undone` is stamped LAST, in its own session.

    There are no projects to delete: a relocate moves folders and re-points rows,
    it creates nothing. Resumable, not atomic - every step above is idempotent, so a
    crash between the fold and the stamp is repaired by the next attempt.
    """
    steps = steps_for(session, operation.id)
    move_step = next((step for step in steps if step.op == "move"), None)
    move_result = _result_of(move_step)
    ledger_id = move_result.get("ledger_id") or move_service.ledger_id_for_intent(
        move_intent(operation.id)
    )

    _restore_retired(move_result.get("retired") or [])

    folded = 0
    if ledger_id:
        try:
            outcome = move_service.undo_ledger(
                ledger_id,
                ctx=ctx,
                events=(
                    audit.Event(
                        audit.OPERATION_UNDO,
                        operation.id,
                        {"moves": int(move_result.get("landed") or 0)},
                    ),
                ),
            )
            folded = len(outcome.pairs)
        except move_service.AlreadyUndone:
            # The row was written by the fold that already happened; staging it
            # again would be a second record of one act.
            folded = int(move_result.get("landed") or 0)

    removed = _retire_created_folders(move_result)
    with Session(engine) as final:
        current = final.get(Operation, operation.id)
        if current is not None:
            current.undo_state = UNDO_UNDONE
            final.add(current)
            final.commit()

    return _undo_payload(
        operation,
        moves=folded,
        # A COUNT, never the ids: `folders_removed` is the two import legs' COUNT of
        # removed rows on one wire model, and one key cannot be a list in one leg
        # and a number in another.
        folders_removed=len(removed),
        payload_residue=RELOCATE_PAYLOAD_RESIDUE,
    )


def _retire_created_folders(move_result: dict) -> List[str]:
    """Drop the folder rows for the directories this run's move CREATED, and name them.

    Read off the step result's own `creates`, so this undo never guesses which
    folders it made, and `move_service.retire_gone_folders` only removes a row
    whose directory is gone or empty - a folder another operation has since put
    work in is left alone. The ids that no longer exist come back sorted, so a
    caller can say what went; `folders_removed` on the wire is a COUNT, so the leg
    that serves it reports `len(...)`.
    """
    creates = [path for path in (move_result.get("creates") or []) if isinstance(path, str)]
    if not creates:
        return []
    with Session(engine) as folder_session:
        ids = [
            folder.id
            for folder in folder_session.exec(
                select(Folder).where(Folder.storage_path.in_(creates))
            )
        ]
        move_service.retire_gone_folders(folder_session, move_service.storage_root(), ids)
        folder_session.commit()
        present = {
            folder.id
            for folder in folder_session.exec(select(Folder).where(Folder.id.in_(ids)))
        }
    return sorted(set(ids) - present)


def move_intent(operation_id: str) -> str:
    """The intent the split's move step used; deterministic, so it is findable later."""
    return f"operation:{operation_id}:move"


def _result_of(step: Optional[OperationStep]) -> dict:
    """One step's stored result, or `{}` for a step that has none or a broken one."""
    if step is None or not step.result_json:
        return {}
    try:
        payload = json.loads(step.result_json)
    except (TypeError, ValueError):
        return {}
    return payload if isinstance(payload, dict) else {}


def _restore_retired(entries: Sequence) -> int:
    """Recreate the folder rows the move step's retirement deleted.

    Shallowest path first, because `folder.parent_id` is a real foreign key: a row
    whose parent is not there yet cannot be inserted. A row that already exists is
    left alone, which is what makes a resumed undo a no-op here.
    """
    ordered = sorted(
        (entry for entry in entries if isinstance(entry, dict) and entry.get("id")),
        key=lambda entry: (
            (entry.get("storage_path") or "").count("/"),
            entry.get("storage_path") or "",
            entry["id"],
        ),
    )
    restored = 0
    with Session(engine) as session:
        for entry in ordered:
            if session.get(Folder, entry["id"]) is not None:
                continue
            session.add(
                Folder(
                    id=entry["id"],
                    name=entry.get("name") or "",
                    tags_json=entry.get("tags_json") or "[]",
                    parent_id=entry.get("parent_id"),
                    storage_path=entry.get("storage_path"),
                )
            )
            session.flush()
            restored += 1
        session.commit()
    return restored


def _undo_split_and_create(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Fold the split back: the retired rows, the moves, the projects, the state.

    The order is the contract and it is NOT the create-project one:

      1. the folder rows the move step retired are recreated first. The move fold's
         row rewrite takes each hoisted folder's `parent_id` from the row at its old
         parent path, so restoring afterwards would leave every child pointing at
         the grandparent - rows that are not byte-identical to the pre-plan
         snapshot, which is exactly what this undo owes;
      2. `move_service.undo_ledger` folds the landed pairs back and writes the
         rows, and the `operation.undo` audit row is staged INTO that transaction
         so the record commits with `undone = 1`;
      3. only the projects whose create step reported `created: true` are deleted.
         A create that answered "already created" raced the plan and is KEPT:
         deleting a project this operation did not make would destroy somebody
         else's work, and the audit detail names it as kept;
      4. `undo_state = undone` is stamped LAST.

    It is resumable, not atomic. `AlreadyUndone` from the fold is tolerated - a run
    that folded and died leaves the ledger undone, and the retry finishes the
    deletes and the stamp - and every step above is idempotent. What it is not is
    a single transaction: a crash between the fold and the deletes leaves a project
    whose bytes are back, which the next undo attempt repairs.
    """
    steps = steps_for(session, operation.id)
    move_step = next((step for step in steps if step.op == "move"), None)
    move_result = _result_of(move_step)
    ledger_id = move_result.get("ledger_id") or move_service.ledger_id_for_intent(
        move_intent(operation.id)
    )

    created: List[str] = []
    kept: List[str] = []
    for step in steps:
        if step.op != "create-project":
            continue
        result = _result_of(step)
        project_id = result.get("project_id")
        if not isinstance(project_id, str) or not project_id:
            continue
        (created if result.get("created") else kept).append(project_id)

    retired = move_result.get("retired") or []
    _restore_retired(retired)

    folded = 0
    if ledger_id:
        try:
            outcome = move_service.undo_ledger(
                ledger_id,
                ctx=ctx,
                events=(
                    audit.Event(
                        audit.OPERATION_UNDO,
                        operation.id,
                        {
                            # What the fold does, and what the undo will act on: both
                            # lists are read off the step rows, which are the record.
                            "moves": int(move_result.get("landed") or 0),
                            "projects_removed": created,
                            "projects_kept": kept,
                        },
                    ),
                ),
            )
            folded = len(outcome.pairs)
        except move_service.AlreadyUndone:
            # The undo is resumable, not atomic: this run is finishing a fold that
            # already happened, and the audit row it wrote says so.
            folded = int(move_result.get("landed") or 0)

    removed: List[str] = []
    for project_id in created:
        with Session(engine) as delete_session:
            project = delete_session.get(Project, project_id)
            if project is None:
                # Already gone: a resumed undo, or an operator deleted it. Either
                # way there is nothing to remove and nothing to report.
                continue
            project_service.delete_project(delete_session, project, audit_ctx=None)
        removed.append(project_id)

    with Session(engine) as final:
        current = final.get(Operation, operation.id)
        if current is not None:
            current.undo_state = UNDO_UNDONE
            final.add(current)
            final.commit()

    return {
        "operation_id": operation.id,
        "undone": True,
        "moves": folded,
        "projects_removed": removed,
    }


def _undo_extract_and_create(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Fold the archive back, delete only this run's project, and say what stays.

    The order is the split's, for the split's reason:

      1. `move_service.undo_ledger` folds the archive back beside its twin - bytes,
         then the asset row's `storage_path`, then `undone = 1` - and the
         `operation.undo` row is staged INTO that transaction, so the record and
         the fold commit together. `AlreadyUndone` is tolerated: a run that folded
         and died leaves a retry to finish the rest;
      2. the `_source` folder row this run created is deleted, but ONLY when its
         path is one of the step's own `creates` and was not in the plan's folder
         snapshot, AND the directory is gone from disk. The second condition is the
         measured one: `undo_ledger` prunes an emptied directory, so a directory
         that still exists holds something this undo did not put there and its row
         is not ours to delete;
      3. only projects whose create step reported `created: true` are deleted. A
         create that answered `already_created` raced the plan and is KEPT;
      4. `undo_state = undone` is stamped LAST, one commit. A two-step re-plan (the
         archive was already moved by an earlier operation) has no ledger of its
         own: the audit row is staged into that final commit instead, so there is
         exactly one `operation.undo` row either way.

    What it does NOT do is un-extract. No ledger records those bytes, and removing
    registered assets is not an undo - so the payload stays, and both the audit row
    and the response say so in words. A two-step re-plan also cannot fold the
    EARLIER operation's move (that operation owns it, and this run is superseded by
    it the moment it finishes), so the archive stays put; the response's
    `payload_residue` names the files, and the module docstring names the archive.

    Resumable, not atomic, exactly like the split's undo: EVERY step above is
    idempotent, so a crash between the fold and the deletes is repaired by the next
    attempt.
    """
    steps = steps_for(session, operation.id)
    move_step = next((step for step in steps if step.op == "move"), None)
    move_result = _result_of(move_step)
    ledger_id = move_result.get("ledger_id") or move_service.ledger_id_for_intent(
        move_intent(operation.id)
    )

    created: List[str] = []
    kept: List[str] = []
    for step in steps:
        if step.op != "create-project":
            continue
        result = _result_of(step)
        project_id = result.get("project_id")
        if not isinstance(project_id, str) or not project_id:
            continue
        (created if result.get("created") else kept).append(project_id)

    folded = 0
    undo_event = audit.Event(
        audit.OPERATION_UNDO,
        operation.id,
        {
            "moves": int(move_result.get("landed") or 0),
            "projects_removed": created,
            "projects_kept": kept,
            "payload_residue": EXTRACT_PAYLOAD_RESIDUE,
        },
    )
    if ledger_id:
        try:
            outcome = move_service.undo_ledger(ledger_id, ctx=ctx, events=(undo_event,))
            folded = len(outcome.pairs)
        except move_service.AlreadyUndone:
            # The row was written by the fold that already happened; staging it
            # again would be a second record of one act.
            folded = int(move_result.get("landed") or 0)

    folders_removed = _remove_created_directories(move_step, move_result)

    removed: List[str] = []
    for project_id in created:
        with Session(engine) as delete_session:
            project = delete_session.get(Project, project_id)
            if project is None:
                continue
            project_service.delete_project(delete_session, project, audit_ctx=None)
        removed.append(project_id)

    with Session(engine) as final:
        current = final.get(Operation, operation.id)
        if current is not None:
            if not ledger_id:
                # No move of its own to join: the row commits with the stamp.
                audit.stage(final, ctx, undo_event)
            current.undo_state = UNDO_UNDONE
            final.add(current)
            final.commit()

    return {
        "operation_id": operation.id,
        "undone": True,
        "moves": folded,
        "projects_removed": removed,
        # The PATHS this run's move created and the undo pruned, deliberately not
        # called `folders_removed`: that name on the wire is an import undo's COUNT
        # of mirrored folder rows, and one name cannot be a list in one leg and a
        # number in another. This leg's list is not part of `OperationUndoOut`; the
        # route serves the pair above and the residue sentence below.
        "directories_removed": folders_removed,
        "payload_residue": EXTRACT_PAYLOAD_RESIDUE,
    }


def _remove_created_directories(move_step: Optional[OperationStep], move_result: dict) -> List[str]:
    """Delete the folder rows for directories THIS operation's move created.

    Two conditions, both measured rather than assumed: the path must be in the
    step's own `creates` and absent from the plan's folder snapshot (so an
    operator's pre-existing `_source` row is never deleted), and the directory
    must be gone from disk (so a directory that still holds someone else's bytes
    keeps its row - the undo pruned only what it emptied).
    """
    if move_step is None:
        return []
    try:
        args = json.loads(move_step.args_json or "{}")
    except (TypeError, ValueError):
        return []
    pre_existing = {
        entry.get("storage_path")
        for entry in args.get("folders") or []
        if isinstance(entry, dict)
    }
    root = Path(bundle_service.STORAGE)
    removed: List[str] = []
    for relative in move_result.get("creates") or []:
        if not isinstance(relative, str) or relative in pre_existing:
            continue
        if (root / relative).exists():
            continue
        with Session(engine) as session:
            folder = session.exec(
                select(Folder).where(Folder.storage_path == relative)
            ).first()
            if folder is None:
                continue
            session.delete(folder)
            session.commit()
        removed.append(relative)
    return removed


def _undo_adopt(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Take back exactly the memberships the adopt step recorded, then restore its groups.

    The entry IS the ledger: it is the adopt step's stored result, and
    `undo_entry` takes back only what that entry snapshotted - so a membership an
    operator added after the adopt survives. A group the entry never recorded (no
    `groups_before` key) is never touched, and a recorded `None` removes the
    marker's `groups` key.

    ONE commit at the end, so the memberships, the group snapshot, the audit row
    and the `undo_state` flip are one fact. An adopt that added nothing answers a
    409 WITHOUT touching `undo_state`: it stays `available`, because there is
    nothing to undo and the next attempt should say the same thing.
    """
    statement = (
        select(OperationStep)
        .where(OperationStep.operation_id == operation.id, OperationStep.op == "adopt")
        .order_by(OperationStep.step_index)
    )
    step = session.exec(statement).first()
    result = _result_of(step)
    entry = result.get("entry") if isinstance(result.get("entry"), dict) else {}
    members = entry.get("members") or []
    if not members:
        raise HTTPException(
            status_code=409, detail="nothing to undo: this adopt added no memberships"
        )

    removed = adopt_service.undo_entry(session, entry)

    project_id = entry.get("id") or result.get("project_id")
    project = session.get(Project, project_id) if project_id else None
    name = project.name if project else None
    audit.stage(
        session,
        ctx,
        audit.Event(
            audit.OPERATION_UNDO,
            operation.id,
            {
                "project_id": project_id,
                "project_name": name,
                "members_removed": removed,
                "groups_restored": adopt_service.ENTRY_GROUPS_BEFORE in entry,
            },
        ),
    )
    operation.undo_state = UNDO_UNDONE
    session.add(operation)
    session.commit()
    return {
        "operation_id": operation.id,
        "undone": True,
        "project_id": project_id,
        "project_name": name,
        "members_removed": removed,
    }


# Supersede and prune ----------------------------------------------------------


def _import_undo_event(operation: Operation, detail: dict) -> audit.Event:
    """The one `operation.undo` row an import undo writes, with its own detail."""
    return audit.Event(audit.OPERATION_UNDO, operation.id, detail)


def _undo_payload(operation: Operation, **own) -> dict:
    """The whole `OperationUndoOut` shape, with one import leg's own keys filled in.

    Every leg answers the same key set so the wire body never depends on which
    workflow ran: the keys this leg has nothing to say about are explicitly null
    (never a fabricated zero), and the route hands the dict straight to the
    response model. A leg that removed what the run added and told the client only
    `undone: True` is the false state this shape exists to prevent - the operator's
    next question is always "what went", and the answer is here.
    """
    payload = {
        "operation_id": operation.id,
        "undone": True,
        "project_id": None,
        "project_name": None,
        "moves": None,
        "projects_removed": None,
        "members_removed": None,
        "asset_id": None,
        "filename": None,
        "assets_removed": None,
        "folders_removed": None,
        "entries_failed": None,
        "project_removed": None,
        "payload_residue": None,
        "records_dropped": None,
        "records_kept": None,
        "restored": None,
        "skipped": None,
    }
    payload.update(own)
    return payload


def _undo_extract(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Remove only the empty folder rows the `register` step measured creating.

    The register step records `created_folders` as the ids after minus the ids
    before its own call, so a folder that already existed is not in the list and
    is never a candidate. The ids are then tried deepest first and only while
    empty: a folder that holds a child or an asset (the extraction's own files, or
    anything an operator put there later) keeps its row. This is the same pass the
    zip import's undo uses, because it answers the same question.

    It NEVER un-extracts. The extracted bytes are library content now, their asset
    rows are the library's, and removing them would be a delete workflow rather
    than an undo - so the response says the payload stays, in words. A resumed
    undo finds the folders already gone and still writes its one row.
    """
    result = _result_of(_step_of(session, operation.id, "register"))
    created_folders = [
        folder_id for folder_id in result.get("created_folders") or [] if isinstance(folder_id, str)
    ]
    folders_removed = _remove_created_import_folders(created_folders)

    event = _import_undo_event(
        operation,
        {
            "folders_removed": folders_removed,
            "payload_residue": INPLACE_EXTRACT_PAYLOAD_RESIDUE,
        },
    )
    with Session(engine) as final:
        current = final.get(Operation, operation.id)
        if current is not None:
            audit.stage(final, ctx, event)
            current.undo_state = UNDO_UNDONE
            final.add(current)
            final.commit()

    return _undo_payload(
        operation,
        folders_removed=len(folders_removed),
        payload_residue=INPLACE_EXTRACT_PAYLOAD_RESIDUE,
    )


def _undo_attach_project(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Take back exactly the memberships the `attach-project` step added.

    `added` in the step's result IS the list of memberships the run created, so a
    membership an operator added afterwards is not in it and survives. The project
    row is deleted only when that same result says the step CREATED it: an import
    into a project the operator already had must leave that project alone, and the
    `created` flag is the step's own answer, re-read rather than recomputed.

    The shared supersede guard has already run before this body: a project a later
    operation adopted makes this operation `superseded`, so the delete is as safe
    as the row it names.

    One `operation.undo` row, staged into the same commit as the delete; a resumed
    undo finds the memberships and the project already gone and still records the
    act.
    """
    result = _result_of(_step_of(session, operation.id, "attach-project"))
    project_id = result.get("project_id")
    if not isinstance(project_id, str) or not project_id:
        raise HTTPException(
            status_code=409, detail="nothing to undo: this import attached no project"
        )
    created = bool(result.get("created"))
    added = [asset_id for asset_id in result.get("added") or [] if isinstance(asset_id, str)]

    removed = 0
    with Session(engine) as member_session:
        present = [
            member.asset_id
            for member in member_session.exec(
                select(ProjectAsset).where(
                    ProjectAsset.project_id == project_id,
                    ProjectAsset.asset_id.in_(added),
                )
            )
        ] if added else []
        if present:
            member_session.exec(
                delete(ProjectAsset).where(
                    ProjectAsset.project_id == project_id,
                    ProjectAsset.asset_id.in_(present),
                )
            )
            member_session.commit()
        removed = len(present)

    project_removed = False
    project_name: Optional[str] = None
    with Session(engine) as final:
        project = final.get(Project, project_id)
        if project is not None:
            project_name = project.name
        event = _import_undo_event(
            operation,
            {
                "project_id": project_id,
                "project_name": project_name,
                "members_removed": removed,
                "project_removed": created and project is not None,
            },
        )
        audit.stage(final, ctx, event)
        current = final.get(Operation, operation.id)
        if current is not None:
            current.undo_state = UNDO_UNDONE
            final.add(current)
        if created and project is not None:
            # `delete_project` commits once, so the membership delete, the audit
            # row, the `undo_state` flip and the project's two tables are one fact.
            project_service.delete_project(final, project, audit_ctx=None)
            project_removed = True
        else:
            final.commit()

    return _undo_payload(
        operation,
        project_id=project_id,
        project_name=project_name,
        members_removed=removed,
        project_removed=project_removed,
    )


def _undo_import_link(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Delete the one asset row the `fetch` step created, and its bytes with it.

    `trash_service.trash_asset` is the ONE primitive that removes an asset row and
    moves its bytes to the trash (`bulk_service.delete_assets` is that primitive
    per item; `routers/uploads.delete_asset_row_only` deliberately leaves foreign
    bytes alone and is the wrong one here, because the bytes at that managed path
    are ours). The asset is re-read in this session first, so a resumed undo of a
    row that is already gone is a no-op rather than a 404.

    The `operation.undo` row is staged into the SAME session as the delete, so the
    record and the removal commit together, and `audit_ctx=None` keeps
    `asset.delete` out of this ledger - the undo row is the operation's own record.

    What it does NOT do is restore anything from the remote: nothing came from the
    library, so nothing is put back. A path a later operation has taken is already
    refused by the shared superseded guard, which runs before this body.
    """
    if _step_of(session, operation.id, "attach-project") is not None:
        return _undo_attach_project(session, operation, ctx)
    result = _result_of(_step_of(session, operation.id, "fetch"))
    asset_id = result.get("asset_id")
    filename = result.get("filename")
    if not result.get("created") or not asset_id:
        raise HTTPException(
            status_code=409, detail="nothing to undo: this import created no asset"
        )

    event = _import_undo_event(operation, {"asset_id": asset_id, "filename": filename})
    asset = session.get(Asset, asset_id)
    removed = 0
    if asset is not None:
        audit.stage(session, ctx, event)
        trash_service.trash_asset(session, asset, audit_ctx=None)
        removed = 1

    with Session(engine) as final:
        current = final.get(Operation, operation.id)
        if current is not None:
            if asset is None:
                # The row is already gone (a resumed undo, or an operator deleted
                # it): the row still commits, so this act has its own record.
                audit.stage(final, ctx, event)
            current.undo_state = UNDO_UNDONE
            final.add(current)
            final.commit()

    # `assets_removed` is what this act actually removed, not what the run wrote: a
    # resumed undo of an already-deleted row answers 0 and the row it names.
    return _undo_payload(
        operation, asset_id=asset_id, filename=filename, assets_removed=removed
    )


def _folder_depth(session: Session, folder: Folder) -> int:
    """How deep a folder row sits, from its parent chain; the delete order key."""
    depth = 0
    seen = set()
    parent_id = folder.parent_id
    while parent_id and parent_id not in seen:
        seen.add(parent_id)
        depth += 1
        parent = session.get(Folder, parent_id)
        parent_id = parent.parent_id if parent is not None else None
    return depth


def _folder_is_empty(session: Session, folder_id: str) -> bool:
    """Whether no folder and no asset row still points at `folder_id`."""
    child = session.exec(select(Folder.id).where(Folder.parent_id == folder_id)).first()
    if child is not None:
        return False
    member = session.exec(select(Asset.id).where(Asset.folder_id == folder_id)).first()
    return member is None


def _remove_created_import_folders(folder_ids: Sequence[str]) -> List[str]:
    """Delete the folder rows a zip run created, deepest first, only when empty.

    Deepest first because `Folder.parent_id` is a real foreign key and a parent
    with a child row cannot be deleted; empty-only because a row that still holds
    a child or an asset is not this undo's to remove - it holds something the run
    did not put there. Every id is attempted and a missing row is skipped, so a
    resumed undo is a no-op.

    The answer is which of `folder_ids` are GONE once this returns, read back off
    the table rather than the list this loop deleted: trashing the last asset under
    a mirrored folder retires that folder row itself
    (`trash_service.trash_asset`), so the pass finds it already gone and a list of
    its own deletes would tell the operator one row left the sidebar when two did.
    """
    with Session(engine) as session:
        ordered = []
        for folder_id in folder_ids:
            folder = session.get(Folder, folder_id)
            if folder is not None:
                ordered.append((_folder_depth(session, folder), folder_id))
    for _depth, folder_id in sorted(ordered, reverse=True):
        with Session(engine) as session:
            folder = session.get(Folder, folder_id)
            if folder is None or not _folder_is_empty(session, folder_id):
                continue
            session.delete(folder)
            session.commit()
    with Session(engine) as session:
        surviving = set(session.exec(select(Folder.id).where(Folder.id.in_(list(folder_ids)))))
    return [folder_id for folder_id in folder_ids if folder_id not in surviving]


def _undo_import_zip(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Remove exactly what the `fetch-zip` step reported creating, and nothing else.

    The step's result is the ledger: `created` is the asset ids it wrote and
    `created_folders` is the folder rows the mirrored tree made, measured around
    the extract so a folder that already existed is not in it. In this order:

      1. every asset id in `created` that still exists is removed with its bytes,
         through `trash_service.trash_asset` (the one row+bytes deleter);
      2. every folder in `created_folders` is deleted, deepest first, and only
         when nothing points at it any more;
      3. the ONE `operation.undo` row is staged into the first commit that had
         something to write, or into the final stamp when nothing did.

    `failed` echoes the entry names the run itself could not write, so the
    operator's retry list survives the undo.

    What it does NOT do is un-import anything from the remote, and it does not
    touch an asset or a folder this operation did not create - an operator's
    folder at the same name keeps its row. Resumable, not atomic: every step is
    idempotent, so a crash between the deletes is repaired by the next attempt.
    """
    if _step_of(session, operation.id, "attach-project") is not None:
        return _undo_attach_project(session, operation, ctx)
    result = _result_of(_step_of(session, operation.id, "fetch-zip"))
    created = [asset_id for asset_id in result.get("created") or [] if isinstance(asset_id, str)]
    created_folders = [
        folder_id for folder_id in result.get("created_folders") or [] if isinstance(folder_id, str)
    ]
    failed = [name for name in result.get("failed") or [] if isinstance(name, str)]
    if not created and not created_folders:
        raise HTTPException(
            status_code=409, detail="nothing to undo: this import created nothing"
        )

    event = _import_undo_event(
        operation, {"assets_removed": created, "folders_removed": created_folders, "failed": failed}
    )
    removed: List[str] = []
    staged = False
    for asset_id in created:
        with Session(engine) as delete_session:
            asset = delete_session.get(Asset, asset_id)
            if asset is None:
                continue
            if not staged:
                audit.stage(delete_session, ctx, event)
                staged = True
            trash_service.trash_asset(delete_session, asset, audit_ctx=None)
        removed.append(asset_id)

    folders_removed = _remove_created_import_folders(created_folders)

    with Session(engine) as final:
        current = final.get(Operation, operation.id)
        if current is not None:
            if not staged:
                audit.stage(final, ctx, event)
            current.undo_state = UNDO_UNDONE
            final.add(current)
            final.commit()

    return _undo_payload(
        operation,
        assets_removed=len(removed),
        folders_removed=len(folders_removed),
        entries_failed=failed,
    )


def _undo_enrich(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Drop only the cache records this run fetched, and only while they are still its own.

    MEASURED: this step writes NO library row. `bundle_service.enrich_bundles`
    fills the REPORT (computed from disk and the cache) and writes the enrichment
    cache plus one `bundle.enrich` audit row per page that answered. A project's
    marker copies those fields only when a LATER create runs, and that copy is
    that operation's own record. So the truthful inverse is to remove what this
    run cached - and only what it cached: a `cached`, `refused`, `unavailable` or
    `unknown` result wrote nothing here. This undo never edits a bundle row or a
    project.

    The stamp is the ownership check: a record is dropped only while its
    `fetched_at` still equals the `fetched_at` this step reported, because a
    later enrich's newer record belongs to that operation and not to this one. A
    record that is already gone (a resumed undo) is a no-op and is counted
    neither way, and the cache write, the one `operation.undo` row and the
    `undo_state` flip commit together.
    """
    result = _result_of(_step_of(session, operation.id, "enrich"))
    records = bundle_service.get_enrichments()
    dropped: List[str] = []
    kept = 0
    for entry in result.get("results") or []:
        if not isinstance(entry, dict) or entry.get("status") != bundle_enrich.STATUS_FETCHED:
            continue
        cache_key = bundle_enrich.cache_key(entry.get("source_url"))
        record = records.get(cache_key) if cache_key is not None else None
        if record is None:
            continue
        if record.get("fetched_at") != entry.get("fetched_at"):
            kept += 1
            continue
        del records[cache_key]
        dropped.append(cache_key)
    if dropped:
        settings_service.set_setting(
            settings_service.BUNDLE_ENRICHMENTS_KEY,
            json.dumps(records, sort_keys=True),
            session=session,
        )
    audit.stage(
        session,
        ctx,
        audit.Event(
            audit.OPERATION_UNDO,
            operation.id,
            {"records_dropped": dropped, "records_kept": kept},
        ),
    )
    operation.undo_state = UNDO_UNDONE
    session.add(operation)
    session.commit()
    return _undo_payload(operation, records_dropped=len(dropped), records_kept=kept)


def _undo_vocabulary_rebuild(
    session: Session, operation: Operation, ctx: Optional[audit.AuditContext]
) -> dict:
    """Undo one vocabulary rebuild through the operations door.

    A committed rebuild wrote exactly one `vocabulary.decision` batch, and this leg
    replays it through `vocabulary_service.undo` so the two undo doors share one
    implementation. The double-door guard is symmetric: a batch already undone through
    `POST /curator/vocabulary/undo` flips this operation to `undone` and answers 409
    rather than replaying it twice. A batchless rebuild (cancelled or failed before
    the commit) has nothing to undo and flips to `none`.
    """
    batch = _rebuild_batch(session, operation.id)
    already = None
    if batch:
        already = session.execute(
            text(
                "SELECT 1 FROM audit_events WHERE action = :action "
                "AND json_extract(detail_json, '$.batch') = :batch LIMIT 1"
            ),
            {"action": audit.VOCABULARY_UNDO, "batch": batch},
        ).first()
    if batch and already is not None:
        operation.undo_state = UNDO_UNDONE
        session.add(operation)
        session.commit()
        raise HTTPException(status_code=409, detail="this rebuild has already been undone")
    if not batch:
        operation.undo_state = UNDO_NONE
        session.add(operation)
        session.commit()
        raise HTTPException(
            status_code=409, detail="this operation changed nothing that can be undone"
        )
    operation.undo_state = UNDO_UNDONE
    session.add(operation)
    audit.stage(
        session,
        ctx,
        audit.Event(
            audit.OPERATION_UNDO,
            operation.id,
            {"workflow": operation.workflow, "batch": batch},
        ),
    )
    actor = ctx.actor.username if ctx is not None else "system"
    try:
        result = vocabulary_service.undo(session, ctx, batch, actor=actor)
    except vocabulary_service.VocabularyError as error:
        session.rollback()
        raise HTTPException(status_code=409, detail=str(error)) from error
    # Restoring rows moved the vocabulary, so the stored impact is stale again. Best
    # effort, deferred import (the runner imports this module): a failure here must not
    # fail the undo whose own work already committed.
    import operations_runner

    if operations_runner.should_run():
        try:
            submit_vocabulary_impact("")
        except Exception:
            log.exception(
                "vocabulary impact after rebuild undo %s was not submitted", operation.id
            )
    return _undo_payload(operation, restored=result["restored"], skipped=result["skipped"])


def declared_paths(operation: Operation) -> List[str]:
    """The library paths this operation declared it would touch, from `plan_json`."""
    try:
        plan = json.loads(operation.plan_json)
    except (TypeError, ValueError):
        return []
    paths = plan.get("paths")
    if not isinstance(paths, list):
        return []
    return [path for path in paths if isinstance(path, str)]


def paths_overlap(a: str, b: str) -> bool:
    """Equal prefixes, or one nested in the other; the empty path overlaps everything."""
    a = (a or "").strip("/")
    b = (b or "").strip("/")
    if not a or not b:
        return True
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")


def _rebuild_batch(session: Session, operation_id: str) -> str:
    """The rebuild batch id from step 0's result, or '' when the run committed none.

    A cancelled or failed rebuild has no batch, and `undo_state_for_operation` and
    `supersede_after` both read this so such a row never advertises an undo it cannot
    honour and never retires an older rebuild's undo.
    """
    step = session.exec(
        select(OperationStep)
        .where(
            OperationStep.operation_id == operation_id,
            OperationStep.op == "vocabulary-rebuild",
        )
        .order_by(OperationStep.step_index)
    ).first()
    batch = _result_of(step).get("batch")
    return batch if isinstance(batch, str) else ""


def undo_state_for_operation(session: Session, operation: Operation, done_count: int) -> str:
    """`undo_state_after`, with the rebuild batch gate applied.

    A vocabulary-rebuild is undoable ONLY when it committed a batch: a cancelled or
    failed rebuild has nothing to restore, so advertising `available` would give the
    operator a false 409 and retire older undos for nothing.
    """
    state = undo_state_after(operation.workflow, done_count)
    if state == UNDO_AVAILABLE and operation.workflow == "vocabulary-rebuild":
        if not _rebuild_batch(session, operation.id):
            return UNDO_NONE
    return state


def supersede_after(session: Session, operation: Operation) -> List[str]:
    """The ONE place that decides who may supersede whom; the caller commits.

    A vocabulary rebuild supersedes only OLDER available rebuilds (a second rebuild
    makes the first's undo a no-op), and only when it committed a batch. A non-rebuild
    workflow supersedes another operation's undo only when it finished DONE, is in
    `SUPERSEDING_WORKFLOWS` (exactly undo()'s nine dispatch workflows), and the other
    row is not a rebuild - so the chained vocabulary-impact, a whole-root
    curator-measure, library-scan, regenerate-thumbs or mount-import supersedes
    nothing, and no non-vocabulary operation ever retires a rebuild's undo.
    """
    if operation.workflow == "vocabulary-rebuild":
        if not _rebuild_batch(session, operation.id):
            return []
        statement = (
            select(Operation)
            .where(
                Operation.id != operation.id,
                Operation.workflow == "vocabulary-rebuild",
                Operation.status.in_(tuple(TERMINAL_STATUSES)),
                Operation.undo_state == UNDO_AVAILABLE,
            )
            .order_by(Operation.created_at.desc(), Operation.id.desc())
        )
        superseded: List[str] = []
        for other in session.exec(statement):
            if (other.created_at, other.id) < (operation.created_at, operation.id):
                other.undo_state = UNDO_SUPERSEDED
                other.superseded_by = operation.id
                session.add(other)
                superseded.append(other.id)
        return superseded
    if operation.status != STATUS_DONE:
        return []
    if operation.workflow not in SUPERSEDING_WORKFLOWS:
        return []
    return supersede_overlapping(session, operation)


def supersede_overlapping(session: Session, operation: Operation) -> List[str]:
    """Mark every other undoable operation over these paths as superseded.

    Called by `supersede_after` in the transaction that marks `operation` terminal.
    It commits nowhere; the caller does. A vocabulary rebuild is deliberately excluded
    from the candidates: only `supersede_after`'s rebuild arm may supersede one.
    """
    this_paths = declared_paths(operation)
    statement = select(Operation).where(
        Operation.id != operation.id,
        Operation.status.in_(tuple(TERMINAL_STATUSES)),
        Operation.undo_state == UNDO_AVAILABLE,
        Operation.workflow != "vocabulary-rebuild",
    )
    superseded: List[str] = []
    for other in session.exec(statement):
        other_paths = declared_paths(other)
        if any(paths_overlap(a, b) for a in this_paths for b in other_paths):
            other.undo_state = UNDO_SUPERSEDED
            other.superseded_by = operation.id
            session.add(other)
            superseded.append(other.id)
    return superseded


def _ordering_key(operation: Operation) -> str:
    return operation.finished_at or operation.created_at


def _cutoff() -> str:
    """The prune boundary in the same ISO-8601 format the rows are written with."""
    return (datetime.now(timezone.utc) - timedelta(days=PRUNE_MAX_AGE_DAYS)).isoformat(
        timespec="microseconds"
    )


def prune(session: Optional[Session] = None) -> int:
    """Delete old terminal rows, keeping a recent window and the newest 200.

    Keeps `(terminal rows finished within the last 30 days) union (the newest 200
    terminal rows older than 30 days)`. Steps and locks are deleted explicitly,
    never relying on the FK pragma, and a `queued`/`running`/`cancelling` row is
    never touched. Uses the caller's session when given and commits inside only
    when it opened its own.
    """
    owns_session = session is None
    if session is None:
        session = Session(engine)
    try:
        cutoff = _cutoff()
        terminal = list(
            session.exec(select(Operation).where(Operation.status.in_(tuple(TERMINAL_STATUSES))))
        )
        older = [operation for operation in terminal if _ordering_key(operation) < cutoff]
        older.sort(key=_ordering_key, reverse=True)
        doomed = older[PRUNE_KEEP_NEWEST:]
        ids = [operation.id for operation in doomed]
        if ids:
            session.exec(delete(OperationStep).where(OperationStep.operation_id.in_(ids)))
            session.exec(delete(OperationLock).where(OperationLock.operation_id.in_(ids)))
            session.exec(delete(Operation).where(Operation.id.in_(ids)))
            if owns_session:
                session.commit()
        return len(ids)
    finally:
        if owns_session:
            session.close()


def now() -> str:
    """ISO-8601 UTC with a fixed precision, so lexical order is time order.

    Public because the runner stamps the step and operation rows it writes with
    the same clock; a second spelling of "now" in another module would make the
    prune's lexicographic window and the rows it bounds disagree.
    """
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")
