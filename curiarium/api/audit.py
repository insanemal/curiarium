"""Append-only audit log: one taxonomy, one emission point, one drift guard.

Failure semantics (the ticket's crux):
  * Row-mutating actions are FAIL-CLOSED. The audit row is inserted in the same
    session and transaction as the mutation and committed with it, so a failed
    audit write rolls the mutation back and the caller sees an error. The audit
    row and the row set it describes are one atomic fact.
  * Filesystem-only actions are FAIL-LOUD. `POST /trash/purge` destroys things
    that carry no DB row, so there is nothing to roll back. Its row is written
    immediately after the action and a failure raises a 500, after logging. The
    bytes are already gone; that residual window is documented, not hidden.

The emission point is the action site, not `permissions.authorize()`. Those are
two different things: `authorize()` is the *authorization* choke point (who may
call what) and sees no target, and it runs before the mutation, so it cannot
know whether anything changed or succeeded. An *event* is what happened, and
only the handler/service that performed it knows that. Every audited route
declares its actions in `ROUTE_ACTIONS`; `assert_audit_coverage()` (called from
`main.lifespan` right after `permissions.assert_routes_classified`) refuses to
boot when a mutating route is neither audited nor exempt. That guard, not a
comment, is what keeps a future route from silently escaping the log.

A request that changes nothing writes nothing: no-op rename, same-folder move,
same-role PATCH and tag-only folder edits stage zero events.
"""

import json
import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import Request
from sqlalchemy import func
from sqlmodel import Session, select

import db_retry
import request_id
from auth import AuthContext
from db import engine
from models import AuditEvent

log = logging.getLogger(__name__)

ACTOR_DISABLED_USERNAME = "local"
ACTOR_DISABLED_ROLE = "auth-disabled"
# The first-run setup actor (Mf-lyj2): nobody authenticated to create that account,
# so the row must not claim a user did it. The username is a sentinel, the role says
# plainly that this was unauthenticated, and `actor_user_id` stays NULL.
ACTOR_FIRST_RUN = "first-run-setup"
ACTOR_FIRST_RUN_KIND = "first-run"
ACTOR_FIRST_RUN_ROLE = "unauthenticated"
# The operations runner's own thread (Mf-5t30). A row it writes has no request
# and no principal, so the actor says plainly that a background thread wrote it.
ACTOR_RUNNER_USERNAME = "operations-runner"
ACTOR_RUNNER_ROLE = "system"
ACTOR_RUNNER_KIND = "system"
# The server's own boot submit (Mf-i9ko). A mount import is submitted by the
# SERVER at startup - not by a request, and not by the runner - so its actor is
# the fixed `system` principal rather than the runner's `operations-runner`: the
# actor that SUBMITS the operation row and the actor stamped on the audit row
# must be the same principal, and `runner_context()`'s actor is the thing that
# EXECUTES a row, not the thing that submits one.
ACTOR_SYSTEM_USERNAME = "system"
ACTOR_SYSTEM_ROLE = "system"
ACTOR_SYSTEM_KIND = "system"

ASSET_CREATE = "asset.create"
ASSET_DELETE = "asset.delete"
ASSET_RENAME = "asset.rename"
ASSET_MOVE = "asset.move"
ASSET_FILE_DELETE = "asset.file.delete"
ASSET_FILE_RENAME = "asset.file.rename"
ASSET_FILE_REORDER = "asset.file.reorder"
ASSET_PREPARED_PRINT_DELETE = "asset.prepared_print.delete"
# An archive already in the library extracted in place into its twin directory
# (Mf-1zmd). One row per successful extract; an idempotent no-op writes none.
ARCHIVE_EXTRACT = "archive.extract"
FOLDER_DELETE = "folder.delete"
FOLDER_RENAME = "folder.rename"
FOLDER_MOVE = "folder.move"
PROJECT_DELETE = "project.delete"
PROJECT_RENAME = "project.rename"
# Dismissing a bundle is a report filter, but a reversible one worth reading back.
# A bundle CREATE owns no action here: it is an operation, and `operation.submit`
# plus the run's own lifecycle rows are its record (ADR 0015).
BUNDLE_DISMISS = "bundle.dismiss"
# The act is an outbound fetch plus a stored claim about a model's licence, so it
# is recorded; a refusal changes nothing and is reported per item instead.
BUNDLE_ENRICH = "bundle.enrich"
TRASH_PURGE = "trash.purge"
SETTINGS_STORAGE_UPDATE = "settings.storage.update"
SETTINGS_MOUNT_IMPORT_UPDATE = "settings.mount_import.update"
SETTINGS_SNAPSHOT_RETENTION_UPDATE = "settings.snapshot_retention.update"
USER_CREATE = "user.create"
USER_ROLE_CHANGE = "user.role_change"
USER_DISABLE = "user.disable"
USER_ENABLE = "user.enable"
# The admin password reset (Mf-bj51). One row for a re-credential write plus the
# session revocations it caused; never a password or a hash.
USER_PASSWORD_RESET = "user.password_reset"
# Retiring an account (Mf-rnrn): irreversible, so it gets its own row rather than
# riding on `user.disable`. The target username is the snapshot the audit rows it
# already wrote keep, and the detail names the row that is gone.
USER_DELETE = "user.delete"
LOGIN_SUCCEEDED = "login.succeeded"
# An SSO login is its own action pair rather than a `kind` on login.succeeded:
# the exchange route is the only mutation, and the callback is the only place a
# rejection can be recorded, so both need a name an operator can filter on.
LOGIN_OIDC_SUCCEEDED = "login.oidc.succeeded"
LOGIN_OIDC_FAILED = "login.oidc.failed"
SNAPSHOT_CREATE = "snapshot.create"
SNAPSHOT_PRUNE = "snapshot.prune"
SNAPSHOT_DELETE = "snapshot.delete"
SNAPSHOT_RESTORE = "snapshot.restore"
# The scheduler's skip and failure rows are ACTIONS-only: they come from a
# background thread with no route to declare and no request context, so
# ROUTE_ACTIONS must not list them. A successful tick writes no new action; the
# provider's own snapshot.create/snapshot.prune rows cover it.
SNAPSHOT_SCHEDULE_SKIPPED = "snapshot.schedule.skipped"
SNAPSHOT_SCHEDULE_FAILED = "snapshot.schedule.failed"
DESTRUCTIVE_SNAPSHOT_TAKEN = "destructive.snapshot_taken"
DESTRUCTIVE_SNAPSHOT_MISSED = "destructive.snapshot_missed"
SESSION_REVOKE = "session.revoke"
SESSION_ADMIN_REVOKE = "session.admin_revoke"
# A normal refresh changes nothing worth a row: the same session, a fresh token.
# Only the two decisions that matter - the grace window being used and a
# previous-generation token being replayed - write anything. Both carry the
# client ip and the sid, never a token or a hash.
SESSION_REFRESH_GRACED = "session.refresh_graced"
SESSION_REFRESH_REPLAYED = "session.refresh_replayed"
# ACTIONS-only, like the scheduler's pair: `session_prune.run_once` is a
# background thread with no route, so no ROUTE_ACTIONS tuple may name it.
SESSION_PRUNE = "session.prune"
# MFA (Mf-lg02). Every one of these is a decision an operator may want to read
# back: the seed was minted, the factor was confirmed, a factor was presented
# (or failed), a recovery code was spent, or the admin policy moved.
MFA_ENROL_START = "mfa.enrol.start"
MFA_ENROL = "mfa.enrol"
MFA_VERIFY_SUCCEEDED = "mfa.verify.succeeded"
MFA_VERIFY_FAILED = "mfa.verify.failed"
MFA_RECOVERY_CODE_USED = "mfa.recovery_code.used"
MFA_STEP_UP = "mfa.step_up"
MFA_DISABLE = "mfa.disable"
MFA_RECOVERY_CODES_REGENERATE = "mfa.recovery_codes.regenerate"
SETTINGS_MFA_REQUIRE_ADMIN_UPDATE = "settings.mfa_require_admin.update"
# The library's vocabulary (Mf-im8f). One event per DECISION BATCH, carrying the batch
# id and the `before`/`after` of every row it touched - which is both the audit trail
# and the undo journal, so an undo is a replay of a record rather than a second guess
# at what the operator meant.
VOCABULARY_DECISION = "vocabulary.decision"
VOCABULARY_UNDO = "vocabulary.undo"
SETTINGS_CURATOR_UPDATE = "settings.curator.update"
# The first-run setup window (Mf-lyj2). One row for the administrator row it created
# plus the break-glass sessions it killed; never a password or a hash.
FIRST_RUN_SETUP = "first_run.setup"
# Operations (Mf-5t30). `submit`, `cancel`, `undo`, `acknowledge` and `unacknowledge`
# are route-carried and FAIL-CLOSED: each is staged in the transaction of the
# mutation it describes, so a failed audit write rolls the mutation back. `done` and
# `failed` are written by the runner's own thread, which has no request transaction
# to join, so they go through `record_system()` after the status commit with a
# `system` actor, and a failure there is logged, never raised - the residual window
# is that a committed terminal status may briefly have no matching audit row.
# The acknowledgement pair (Mf-769p) records a FACT, not a deletion: the row keeps
# its error and its result, and `unacknowledge` carries the stamps it reversed so
# the acknowledgement stays in the log even after it is undone.
OPERATION_SUBMIT = "operation.submit"
OPERATION_CANCEL = "operation.cancel"
OPERATION_UNDO = "operation.undo"
OPERATION_ACKNOWLEDGE = "operation.acknowledge"
OPERATION_UNACKNOWLEDGE = "operation.unacknowledge"
OPERATION_DONE = "operation.done"
OPERATION_FAILED = "operation.failed"

ACTIONS: frozenset[str] = frozenset({
    ASSET_CREATE,
    ASSET_DELETE,
    ASSET_RENAME,
    ASSET_MOVE,
    ASSET_FILE_DELETE,
    ASSET_FILE_RENAME,
    ASSET_FILE_REORDER,
    ASSET_PREPARED_PRINT_DELETE,
    ARCHIVE_EXTRACT,
    FOLDER_DELETE,
    FOLDER_RENAME,
    FOLDER_MOVE,
    PROJECT_DELETE,
    PROJECT_RENAME,
    BUNDLE_DISMISS,
    BUNDLE_ENRICH,
    TRASH_PURGE,
    SETTINGS_STORAGE_UPDATE,
    SETTINGS_MOUNT_IMPORT_UPDATE,
    SETTINGS_SNAPSHOT_RETENTION_UPDATE,
    USER_CREATE,
    USER_ROLE_CHANGE,
    USER_DISABLE,
    USER_ENABLE,
    USER_PASSWORD_RESET,
    USER_DELETE,
    LOGIN_SUCCEEDED,
    LOGIN_OIDC_SUCCEEDED,
    LOGIN_OIDC_FAILED,
    SNAPSHOT_CREATE,
    SNAPSHOT_PRUNE,
    SNAPSHOT_DELETE,
    SNAPSHOT_RESTORE,
    SNAPSHOT_SCHEDULE_SKIPPED,
    SNAPSHOT_SCHEDULE_FAILED,
    DESTRUCTIVE_SNAPSHOT_TAKEN,
    DESTRUCTIVE_SNAPSHOT_MISSED,
    SESSION_REVOKE,
    SESSION_ADMIN_REVOKE,
    SESSION_REFRESH_GRACED,
    SESSION_REFRESH_REPLAYED,
    SESSION_PRUNE,
    MFA_ENROL_START,
    MFA_ENROL,
    MFA_VERIFY_SUCCEEDED,
    MFA_VERIFY_FAILED,
    MFA_RECOVERY_CODE_USED,
    MFA_STEP_UP,
    MFA_DISABLE,
    MFA_RECOVERY_CODES_REGENERATE,
    SETTINGS_MFA_REQUIRE_ADMIN_UPDATE,
    VOCABULARY_DECISION,
    VOCABULARY_UNDO,
    SETTINGS_CURATOR_UPDATE,
    FIRST_RUN_SETUP,
    OPERATION_SUBMIT,
    OPERATION_CANCEL,
    OPERATION_UNDO,
    OPERATION_ACKNOWLEDGE,
    OPERATION_UNACKNOWLEDGE,
    OPERATION_DONE,
    OPERATION_FAILED,
})


@dataclass(frozen=True)
class Actor:
    """Who acted, copied at write time so the row survives a changed or deleted user."""

    username: str
    role: str
    kind: str
    user_id: Optional[str] = None


@dataclass(frozen=True)
class AuditContext:
    """Everything one request contributes to every row it writes."""

    actor: Actor
    request_id: str
    method: str
    path: str


@dataclass(frozen=True)
class Event:
    """One action on one target; `detail` is small JSON-safe context, never a secret."""

    action: str
    target: str
    detail: Optional[dict] = None


def context_for_actor(request: Request, actor: Actor) -> AuditContext:
    """Build the request-scoped context for an actor that is already known."""
    return AuditContext(
        actor=actor,
        request_id=request_id.get(request),
        method=request.method,
        path=request.url.path,
    )


def context_for(request: Request, context: Optional[AuthContext]) -> AuditContext:
    """The audit context for this request; never raises.

    `context is None` means authentication is disabled for this deployment, so
    the actor is the fixed `local` principal. That mode must keep working and a
    missing principal must never turn an audited action into a 500.
    """
    if context is None:
        return context_for_actor(request, Actor(ACTOR_DISABLED_USERNAME, ACTOR_DISABLED_ROLE, ACTOR_DISABLED_ROLE, None))
    return context_for_actor(request, Actor(context.username, context.role, context.kind, context.user_id))


def runner_context() -> AuditContext:
    """The context for a row written by the operations runner's own thread."""
    return AuditContext(
        actor=Actor(ACTOR_RUNNER_USERNAME, ACTOR_RUNNER_ROLE, ACTOR_RUNNER_KIND, None),
        request_id="-",
        method="RUNNER",
        path="/operations",
    )


def system_context() -> AuditContext:
    """The context for work the SERVER submits at boot: not a request, not the runner."""
    return AuditContext(
        actor=Actor(ACTOR_SYSTEM_USERNAME, ACTOR_SYSTEM_ROLE, ACTOR_SYSTEM_KIND, None),
        request_id="-",
        method="BOOT",
        path="/operations",
    )


def _write(events: tuple[Event, ...], ctx: AuditContext) -> None:
    """One audit unit of work: open a session, stage the rows, commit.

    `db_retry.retry` re-runs this whole call on a write lock, so the rows are
    rebuilt from scratch instead of relying on a failed transaction that
    SQLAlchemy has already discarded.
    """
    with Session(engine) as session:
        stage(session, ctx, *events)
        session.commit()


def record_system(action: str, target: str, detail: Optional[dict] = None) -> None:
    """One ACTIONS-only row from a background thread: log a failure, never raise.

    Unlike `record()`, this must not raise: the operation has already committed
    its terminal status, and a raised exception here would be a lie about the
    operation's outcome. A write lock retries the whole row under the
    `BACKGROUND` budget; when that budget is spent, the `DatabaseBusy` failure is
    logged and swallowed like any other, because the operation's outcome is not
    allowed to turn into the audit row's problem.
    """
    try:
        db_retry.retry(
            db_retry.BACKGROUND,
            lambda: _write((Event(action, target, detail),), runner_context()),
        )
    except Exception:
        log.exception("Audit write failed for %s (target %s)", action, target)


def _now() -> str:
    """ISO-8601 UTC with a fixed precision, so lexical order is time order."""
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def _add(session: Session, row: AuditEvent) -> None:
    """The single insert seam. Tests inject a failure here, nowhere else."""
    session.add(row)


def _row(ctx: AuditContext, event: Event) -> AuditEvent:
    return AuditEvent(
        created_at=_now(),
        actor=ctx.actor.username,
        actor_user_id=ctx.actor.user_id,
        actor_role=ctx.actor.role,
        actor_kind=ctx.actor.kind,
        action=event.action,
        target=event.target,
        detail_json=None if event.detail is None else json.dumps(event.detail, sort_keys=True),
        request_id=ctx.request_id,
        method=ctx.method,
        path=ctx.path,
    )


def stage(session: Session, ctx: Optional[AuditContext], *events: Event) -> None:
    """Add one row per event to the caller's session; NEVER commits.

    `ctx is None` is a no-op for callers that are not on a request path (library
    maintenance threads). Nothing else is swallowed: an insert failure is the
    caller's commit failure and rolls its mutation back with it.
    """
    if ctx is None:
        return
    for event in events:
        _add(session, _row(ctx, event))


def record(*events: Event, ctx: AuditContext) -> None:
    """Write events that have no transaction to join; log and raise on failure.

    Only for actions whose effect is outside the database (`trash.purge`) and
    for a row written by shared services that own their own sessions
    (`bundle.dismiss`).
    There is nothing here to roll back: for the filesystem actions the residual
    window is the action itself, and a dismissal's own write is a setting that
    has already committed before this call. The failure must still be visible,
    never swallowed.

    A write lock re-runs the whole row under the `REQUEST` budget. When the
    budget is spent, `DatabaseBusy` is raised exactly like any other failure - it
    is logged here and re-raised, so `main.py` can answer it with a 503 instead
    of a 500. Errors that are not a lock are never retried.
    """
    try:
        db_retry.retry(db_retry.REQUEST, lambda: _write(events, ctx))
    except Exception:
        log.exception("Audit write failed for %s", ", ".join(event.action for event in events))
        raise


def asset_create_event(asset_id: str, created_via: str, name: str) -> Event:
    """The creation row: `target` IS the asset id, so `GET /audit?target=<id>`
    cross-links the asset to the request that made it. `via` mirrors the stored
    `asset.created_via` column; `name` is the stored model name."""
    return Event(ASSET_CREATE, target=asset_id, detail={"via": created_via, "name": name})


def _normalise_bound(value: str, *, upper: bool) -> str:
    """A bare YYYY-MM-DD means the whole day; anything else is compared as given."""
    candidate = value.strip()
    if len(candidate) == 10 and candidate[4] == "-" and candidate[7] == "-":
        return f"{candidate}T23:59:59.999999+00:00" if upper else f"{candidate}T00:00:00"
    return candidate


def _escape_like(value: str) -> str:
    """Escape LIKE metacharacters so a target filter is a literal substring."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def list_events(
    session: Session,
    *,
    actor: Optional[str] = None,
    action: Optional[str] = None,
    target: Optional[str] = None,
    since: Optional[str] = None,
    until: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[List[AuditEvent], int]:
    """Newest-first page of events and the total that matches the filters."""
    filters = []
    if actor:
        filters.append(func.lower(AuditEvent.actor) == actor.strip().lower())
    if action:
        filters.append(AuditEvent.action == action)
    if target:
        filters.append(AuditEvent.target.like(f"%{_escape_like(target)}%", escape="\\"))
    if since:
        filters.append(AuditEvent.created_at >= _normalise_bound(since, upper=False))
    if until:
        filters.append(AuditEvent.created_at <= _normalise_bound(until, upper=True))

    total = session.exec(select(func.count()).select_from(AuditEvent).where(*filters)).one()
    statement = (
        select(AuditEvent)
        .where(*filters)
        .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
        .offset(offset)
        .limit(limit)
    )
    return list(session.exec(statement)), int(total)


# The audited routes and the actions each one may write. Keys are the FastAPI
# path templates exactly as declared, so this table can be checked against the
# permission matrix without guessing.
ROUTE_ACTIONS: dict[tuple[str, str], tuple[str, ...]] = {
    ("POST", "/login"): (LOGIN_SUCCEEDED,),
    # First-run setup is a login *and* an account creation, and the one row says
    # both: the actor is the sentinel `first-run-setup`, the target is the chosen
    # username, and the detail names the user id it made.
    ("POST", "/auth/first-run/setup"): (FIRST_RUN_SETUP,),
    # The one mutating OIDC route. `GET /auth/oidc/callback` also writes
    # `login.oidc.failed`, but it is a GET and records through `audit.record`
    # with its own transaction, so it has no entry here by design.
    ("POST", "/auth/oidc/exchange"): (LOGIN_OIDC_SUCCEEDED,),
    # Creation is audited too (Mf-0u1y): the event's target IS the new asset id,
    # so `GET /audit?target=<id>` cross-links an asset to the request that made it.
    ("POST", "/upload"): (ASSET_CREATE,),
    # An in-library extract writes files but no asset rows: the next scan is what
    # registers them, so this is the operator's record of the extraction itself.
    # An asset delete that empties a folder's directory also retires that
    # folder's row (Mf-sdnj), so both routes below may write `folder.delete`
    # alongside their own `asset.delete`.
    ("DELETE", "/asset/{asset_id}"): (ASSET_DELETE, FOLDER_DELETE),
    ("POST", "/assets/batch/delete"): (ASSET_DELETE, FOLDER_DELETE, DESTRUCTIVE_SNAPSHOT_TAKEN, DESTRUCTIVE_SNAPSHOT_MISSED),
    ("POST", "/asset/{asset_id}/rename"): (ASSET_RENAME,),
    ("POST", "/asset/{asset_id}/meta"): (ASSET_RENAME,),
    ("POST", "/asset/{asset_id}/folder"): (ASSET_MOVE,),
    ("POST", "/assets/batch/folder"): (ASSET_MOVE,),
    ("DELETE", "/asset/{asset_id}/files/{file_id}"): (ASSET_FILE_DELETE,),
    ("PATCH", "/asset/{asset_id}/files/{file_id}"): (ASSET_FILE_RENAME,),
    ("PUT", "/asset/{asset_id}/files/order"): (ASSET_FILE_REORDER,),
    ("DELETE", "/asset/{asset_id}/prepared-print"): (ASSET_PREPARED_PRINT_DELETE,),
    ("PATCH", "/folder/{folder_id}"): (FOLDER_RENAME, FOLDER_MOVE),
    ("DELETE", "/folder/{folder_id}"): (FOLDER_DELETE, DESTRUCTIVE_SNAPSHOT_TAKEN, DESTRUCTIVE_SNAPSHOT_MISSED),
    ("PATCH", "/project/{project_id}"): (PROJECT_RENAME,),
    ("DELETE", "/project/{project_id}"): (PROJECT_DELETE,),
    # A bundle create is NOT here: it is the `create-project` operation, and its
    # record is `operation.submit` plus the run's own lifecycle rows (ADR 0015).
    ("POST", "/bundles/dismiss"): (BUNDLE_DISMISS,),
    ("POST", "/trash/purge"): (TRASH_PURGE, DESTRUCTIVE_SNAPSHOT_TAKEN, DESTRUCTIVE_SNAPSHOT_MISSED),
    ("POST", "/settings/storage"): (SETTINGS_STORAGE_UPDATE,),
    ("POST", "/settings/mount-import"): (SETTINGS_MOUNT_IMPORT_UPDATE,),
    # With the HTTP surface in place these four make the provider's own snapshot
    # actions route actions: POST /snapshots hands the provider a context.
    ("POST", "/snapshots"): (SNAPSHOT_CREATE, SNAPSHOT_PRUNE),
    ("DELETE", "/snapshots/{name}"): (SNAPSHOT_DELETE,),
    ("POST", "/snapshots/{name}/restore"): (SNAPSHOT_RESTORE,),
    ("POST", "/snapshots/retention"): (SETTINGS_SNAPSHOT_RETENTION_UPDATE,),
    ("POST", "/users"): (USER_CREATE,),
    ("PATCH", "/users/{user_id}"): (USER_ROLE_CHANGE, USER_DISABLE, USER_ENABLE),
    # Retiring an account is its own action: nothing about it is a patch, and the
    # rows it already wrote keep their `actor` snapshot (Mf-rnrn).
    ("DELETE", "/users/{user_id}"): (USER_DELETE,),
    # A sub-resource rather than a `password` field on the PATCH: one route, one
    # action, one row (Mf-bj51).
    ("POST", "/users/{user_id}/password"): (USER_PASSWORD_RESET,),
    # Silent on the normal path, audited on the two paths that say something
    # happened: the grace window was used, or a previous-generation token was
    # replayed and the session revoked.
    ("POST", "/refresh"): (SESSION_REFRESH_GRACED, SESSION_REFRESH_REPLAYED),
    ("DELETE", "/me/sessions/{session_id}"): (SESSION_REVOKE,),
    ("DELETE", "/sessions/{session_id}"): (SESSION_ADMIN_REVOKE,),
    # MFA (Mf-lg02). `/mfa/verify` can write a success, a recovery-code use or
    # a committed failure row; the router picks exactly one per request.
    ("POST", "/mfa/enrol"): (MFA_ENROL_START,),
    ("POST", "/mfa/confirm"): (MFA_ENROL,),
    ("POST", "/mfa/verify"): (MFA_VERIFY_SUCCEEDED, MFA_VERIFY_FAILED, MFA_RECOVERY_CODE_USED),
    ("POST", "/mfa/step-up"): (MFA_STEP_UP,),
    ("DELETE", "/mfa"): (MFA_DISABLE,),
    ("POST", "/mfa/recovery-codes"): (MFA_RECOVERY_CODES_REGENERATE,),
    ("POST", "/settings/mfa"): (SETTINGS_MFA_REQUIRE_ADMIN_UPDATE,),
    # The Curator's four placement tunables are ADMIN, like every other settings row,
    # and the event names what moved so a diff of the audit log answers "who made the
    # Curator propose this?".
    ("POST", "/settings/curator"): (SETTINGS_CURATOR_UPDATE,),
    # Vocabulary decisions are CONTRIBUTE, not WRITE: they move no file. They change
    # what the Curator may PROPOSE, and a proposal still needs a person to accept it
    # in the bundle queue, so the destructive act has its own guard one step later.
    ("POST", "/curator/vocabulary/suggest"): (VOCABULARY_DECISION,),
    ("POST", "/curator/vocabulary/decision"): (VOCABULARY_DECISION,),
    ("POST", "/curator/vocabulary/undo"): (VOCABULARY_UNDO,),
    # Operations (Mf-5t30): the six route-carried actions. The runner's own
    # `operation.done`/`operation.failed` rows have no route and are ACTIONS-only.
    # The bulk acknowledge route and the single-row acknowledge route write the same
    # action; the bulk one stages one row per row it stamped.
    ("POST", "/operations"): (OPERATION_SUBMIT,),
    ("POST", "/operations/{operation_id}/cancel"): (OPERATION_CANCEL,),
    ("POST", "/operations/{operation_id}/undo"): (OPERATION_UNDO,),
    ("POST", "/operations/acknowledge"): (OPERATION_ACKNOWLEDGE,),
    ("POST", "/operations/{operation_id}/acknowledge"): (OPERATION_ACKNOWLEDGE,),
    ("POST", "/operations/{operation_id}/unacknowledge"): (OPERATION_UNACKNOWLEDGE,),
}

# Mutating routes that are deliberately NOT audited, each with the reason. The
# drift guard prints these, so "not audited" is a decision with a sentence, not
# an omission.
EXEMPT_ROUTES: dict[tuple[str, str], str] = {
    ("POST", "/import/inspect"): "outbound fetch, no mutation",
    ("POST", "/import/zip/entries"): "outbound fetch, no mutation",
    ("POST", "/asset/{asset_id}/files"): "uploads a supporting file",
    ("POST", "/asset/{asset_id}/thumbnail-generated"): "derived cache artifact",
    ("POST", "/asset/{asset_id}/tags"): "metadata edit; rename and move are the audited edits",
    ("POST", "/assets/batch/tags"): "metadata edit; rename and move are the audited edits",
    ("POST", "/assets/batch/meta"): "creator/notes metadata edit; rename and move are the audited edits",
    ("POST", "/folders"): "creates a folder",
    ("POST", "/projects"): "creates a project",
    ("POST", "/project/{project_id}/assets"): "membership edit; deletes no files or asset rows",
    ("DELETE", "/project/{project_id}/assets"): "membership edit; deletes no files or asset rows",
    ("POST", "/logout"): "session-token bookkeeping",
    ("POST", "/download/zip"): "streams a temp zip; stores nothing",
    ("POST", "/file-grants"): "mints a short-lived read-only file grant; mutates nothing",
    ("POST", "/operations/plan"): "computes and returns a plan; writes nothing",
    # A scoped Refresh submits a `curator-measure` operation; that submission is
    # audited as `operation.submit` by the ledger insert itself, and the pass's own
    # lifecycle rows are the runner's. A second action here would double-record it.
    ("POST", "/curator/measure"): "submits a curator-measure operation; operation.submit audits it",
}


def assert_audit_coverage() -> dict[tuple[str, str], tuple[str, ...]]:
    """Prove the audited routes and the permission matrix agree; return ROUTE_ACTIONS.

    Runs at startup (`main.lifespan`, immediately after
    `permissions.assert_routes_classified`) so a new mutating route that forgets
    to emit fails to boot. Every problem is collected before raising, mirroring
    the permission guard, so one startup log line shows the whole drift.
    """
    # Imported lazily: `permissions` imports `auth`, and `main` imports both.
    import permissions

    problems: list[str] = []

    for method, path in sorted(permissions.ROUTE_PERMISSIONS):
        if method == "GET":
            continue
        key = (method, path)
        if key not in ROUTE_ACTIONS and key not in EXEMPT_ROUTES:
            problems.append(
                f"{method} {path} mutates but is neither in ROUTE_ACTIONS nor EXEMPT_ROUTES; "
                "record its actions or state why it is not audited"
            )

    for method, path in sorted(ROUTE_ACTIONS):
        if (method, path) not in permissions.ROUTE_PERMISSIONS:
            problems.append(f"{method} {path} is in ROUTE_ACTIONS but no such route exists")
        if (method, path) in EXEMPT_ROUTES:
            problems.append(f"{method} {path} is in both ROUTE_ACTIONS and EXEMPT_ROUTES")

    for method, path in sorted(EXEMPT_ROUTES):
        if (method, path) not in permissions.ROUTE_PERMISSIONS:
            problems.append(f"{method} {path} is in EXEMPT_ROUTES but no such route exists")
        if not EXEMPT_ROUTES[(method, path)].strip():
            problems.append(f"{method} {path} is exempt without a reason")

    for method, path in sorted(ROUTE_ACTIONS):
        for action in ROUTE_ACTIONS[(method, path)]:
            if action not in ACTIONS:
                problems.append(f"{method} {path} declares unknown action {action!r}")

    if problems:
        raise RuntimeError("audit coverage does not match the routes:\n  - " + "\n  - ".join(problems))
    return ROUTE_ACTIONS
