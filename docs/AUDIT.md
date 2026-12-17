# Audit log (Mf-s3z0)

Curiarium records every destructive, administrative and identity-changing action
in one append-only table. The table is the record; the API is the only writer.

## What it is

One mechanism, in three parts:

| Part | Where | What it does |
|---|---|---|
| one table | `audit_events`, created by migration 006 (`curiarium/api/migrations.py`, `_migration_006_audit_log`) | every row is one action on one target, never updated or deleted |
| one emission point | `audit.stage(session, ctx, *events)` in `curiarium/api/audit.py` | adds the row(s) to the mutation's own session; the caller commits |
| one drift guard | `audit.assert_audit_coverage()` in `main.lifespan` | refuses to boot when a mutating route is neither audited nor exempt with a reason |

`audit.record(*events, ctx=...)` is the second emission function and exists for
the actions whose effect is outside the database (`trash.purge`,
`snapshot.create`, `snapshot.prune`, `snapshot.delete`,
`snapshot.restore`, the two `snapshot.schedule.*` actions the scheduler thread
writes, the two `destructive.snapshot_*` actions the snapshot guard writes, and
`login.oidc.failed`, which is written from a `GET` that has no transaction to
join); it opens its own session and commits. There is no third way to write a
row.

**The emission point is the action site, not `permissions.authorize()`.**
Authorization and events are different facts. `permissions.authorize()` decides
who may call a route: it runs before the mutation, has no target, and cannot see
what changed or whether the request succeeded. An event says what happened to
which target, and only the handler or service that performed the mutation knows
that. `authorize()` therefore stays the single *authorization* choke point and
emits nothing; the coverage table below plus `assert_audit_coverage()` is what
keeps a future route from escaping the log.

Files involved:

| File | Role |
|---|---|
| `curiarium/api/audit.py` | taxonomy, `ROUTE_ACTIONS`, `EXEMPT_ROUTES`, `stage`, `record`, `list_events`, the drift guard |
| `curiarium/api/request_id.py` | one request id per request (`X-Request-ID` middleware) |
| `curiarium/api/models.py` | `AuditEvent`, describing the migration-created table (no `create_all` in this codebase) |
| `curiarium/api/schemas/audit_log.py` | `AuditEventOut`, `AuditListOut` |
| `curiarium/api/main.py` | `GET /audit`, the lifespan guard, and the emission call sites |
| `curiarium/web/src/ui/AuditLog.tsx` | the admin view behind the sidebar "Audit log" button |

## Why migration 6 was needed

The log is a new persistent store. No existing table carries these columns -
`Asset`, `Folder`, `AssetFile`, `User`, `UserSession` and `AppConfig` all describe
current state, not history - and `schema_migration` is the only ledger in this
codebase, so the only honest way to add a table is a new immutable version.
Migrations 1-5 are untouched; 006 is appended to `MIGRATIONS`.

`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS` and
`CREATE TRIGGER IF NOT EXISTS` are used for every object, so applying 006 to a
database that already has these objects is harmless: it changes nothing that
exists. The ledger is what normally prevents a second application (the runner
skips a version already recorded in `schema_migration`, which is why
`python -m migrations` on an already-migrated database is a no-op); `IF NOT
EXISTS` covers the state the ledger cannot describe - objects present, ledger row
missing - so a partially or hand-applied schema cannot turn a recoverable state
into a boot failure. `tests/test_migration_006.py::test_migration_006_is_idempotent`
asserts both: a second `run_migrations` and a direct `migration.apply` leave the
rows and triggers unchanged.

There is no backfill: nothing happened before the log existed that the database
could honestly reconstruct.

## The action taxonomy

`audit.ACTIONS` holds exactly these 62 strings. Action names are stable and
`namespace.verb`; a reader of a row does not need the code to know what it means.

| Action | Route(s) that emit it | `target` | `detail` | Failure |
|---|---|---|---|---|
| `asset.create` | `POST /upload`; the `import-link` and `import-zip` operations' `fetch`/`fetch-zip`/`attach-project` steps (one row per created asset) | the new asset id, so `GET /audit?target=<id>` finds it | `{"via", "name"}` | fail-closed: staged in the same transaction as the insert |
| `archive.extract` | the `extract` operation's `extract` step (through `archive_service.extract_out`, the primitive the deleted `POST /import/archive` called) | the library-relative archive path | `{"destination", "files", "bytes", "scan_started"}` | fail-loud: the files are already published when the row is written |
| `asset.delete` | `DELETE /asset/{asset_id}`; `POST /assets/batch/delete` (one row per asset) | asset id | `{"filename"}` | fail-closed |
| `asset.rename` | `POST /asset/{asset_id}/rename`; `POST /asset/{asset_id}/meta` (only when the name changes) | asset id | `{"from", "to"}` names | fail-closed |
| `asset.move` | `POST /asset/{asset_id}/folder`; `POST /assets/batch/folder` (one row per asset) | asset id | `{"folder_id"}` (new folder, or `null` for the root) | fail-closed |
| `asset.file.delete` | `DELETE /asset/{asset_id}/files/{file_id}` | asset id | `{"file_id", "filename"}` | fail-closed |
| `asset.file.rename` | `PATCH /asset/{asset_id}/files/{file_id}` (only when the name changes) | asset id | `{"file_id", "from", "to"}` names | fail-closed |
| `asset.file.reorder` | `PUT /asset/{asset_id}/files/order` (only when the order changes) | asset id | `{"order"}` - the file ids in their new order | fail-closed |
| `asset.prepared_print.delete` | `DELETE /asset/{asset_id}/prepared-print` | asset id | none | fail-closed |
| `folder.delete` | `DELETE /folder/{folder_id}` | folder id | `{"name", "folders", "assets", "bytes"}` counted before the delete | fail-closed |
| `folder.rename` | `PATCH /folder/{folder_id}` (only when the name changes) | folder id | `{"from", "to"}` names | fail-closed |
| `folder.move` | `PATCH /folder/{folder_id}` (only when the parent changes) | folder id | `{"from", "to"}` parent ids | fail-closed |
| `project.delete` | `DELETE /project/{project_id}` | project id | `{"name"}` | fail-closed |
| `project.rename` | `PATCH /project/{project_id}` (only when the name changes) | project id | `{"from", "to"}` names | fail-closed |
| `bundle.dismiss` | `POST /bundles/dismiss` (one row per key that actually changed) | the bundle key | `{"dismissed"}` - `true` for a dismissal, `false` for its undo | fail-loud: the map lives in the appconfig store, which commits in its own session |
| `bundle.enrich` | the `enrich` operations workflow (one row per bundle whose page answered) | the bundle key | `{"thing_id", "source_url", "fields"}` - which fields the page supplied, never the page body or the cookie | fail-loud: the record lives in the appconfig store, which commits in its own session; a refusal writes no row |
| `trash.purge` | `POST /trash/purge` | `"trash"` | `{"purged", "bytes", "failed"}` from `trash_service.purge()` | fail-loud |
| `settings.storage.update` | `POST /settings/storage` | `"storage_path_template"` | `{"from", "to"}` templates | fail-closed |
| `settings.mount_import.update` | `POST /settings/mount-import` | `"mount_import"` | `{"enabled", "copy_files"}` | fail-closed |
| `settings.snapshot_retention.update` | `POST /snapshots/retention` | `"snapshot_retention"` | `{"from", "to"}` retention policies, each an object of the four policy fields | fail-closed |
| `user.create` | `POST /users` | new username | `{"role", "user_id"}` | fail-closed |
| `user.role_change` | `PATCH /users/{user_id}` (only when the role changes) | username | `{"from", "to"}` roles | fail-closed |
| `user.disable` | `PATCH /users/{user_id}` (only when `disabled` goes false -> true) | username | `{"from", "to"}` booleans | fail-closed |
| `user.enable` | `PATCH /users/{user_id}` (only when `disabled` goes true -> false) | username | `{"from", "to"}` booleans | fail-closed |
| `user.password_reset` | `POST /users/{user_id}/password` | username | `{"user_id", "sessions_revoked", "reset_disabled", "granted_local_login"}` - per the target's state before the write; never the password or a hash | fail-closed |
| `user.delete` | `DELETE /users/{user_id}` | username | `{"role", "user_id"}` of the retired account; never a password or a hash | fail-closed |
| `login.succeeded` | `POST /login` | the real username | `{"kind", "client_ip"}` | fail-closed |
| `first_run.setup` | `POST /auth/first-run/setup` | the username the setup chose | `{"user_id", "username", "role", "source", "break_glass_sessions_revoked", "flag"}` | fail-closed |
| `login.oidc.succeeded` | `POST /auth/oidc/exchange` | the real username | `{"kind", "client_ip", "issuer"}` | fail-closed |
| `login.oidc.failed` | no route: written by `GET /auth/oidc/callback` through `audit.record` when the IdP response is rejected | the issuer | `{"kind", "client_ip", "issuer", "sso_error"}` | fail-loud |
| `snapshot.create` | `POST /snapshots` (the route hands the provider an audit context, so the provider writes the row) | snapshot name | `{"reason", "method", "pruned"}` | fail-loud |
| `snapshot.prune` | `POST /snapshots` (emitted by retention inside `create()` in `snapshots.py`, one row per pruned snapshot) | pruned snapshot name | `{"rule", "trigger"}` | fail-loud |
| `snapshot.delete` | `DELETE /snapshots/{name}` | snapshot name | `{"method"}` | fail-loud |
| `snapshot.restore` | `POST /snapshots/{name}/restore` | snapshot name | `{"path", "destination", "files", "bytes", "scan_started"}` | fail-loud |
| `destructive.snapshot_taken` | `DELETE /folder/{folder_id}`; `POST /trash/purge`; `POST /assets/batch/delete`; written by `snapshot_guard.guard` | the operation's subject: the folder id, `"trash"` or `"assets"` | `{"reason", "policy", "name", "method", "pruned", "reused"}` - `name` is the snapshot's exact name and `pruned` is how many snapshots this create's retention removed; `reused` is `true` when this request reused a snapshot an immediately preceding folder delete took, and `pruned` is then `0` | fail-loud |
| `destructive.snapshot_missed` | the same three routes, when no snapshot was taken | the same subject | `{"reason", "policy", "cause", "error"}` - `cause` is `"unavailable"` or `"failed"`, `error` is the exception text or `null` | fail-loud |
| `snapshot.schedule.skipped` | written by `snapshot_schedule.run_once` when the scheduled tick was due but the volume cannot snapshot; no route emits it | `"snapshot_schedule"` | `{"cause", "method", "hours"}` | logged; the tick continues |
| `snapshot.schedule.failed` | the same tick, when taking the snapshot raised; no route emits it | `"snapshot_schedule"` | `{"cause", "method", "hours"}` | logged; the tick continues |
| `session.revoke` | `DELETE /me/sessions/{session_id}` | session id | `{"username", "kind"}` | fail-closed |
| `session.admin_revoke` | `DELETE /sessions/{session_id}` | session id | `{"username", "kind"}` | fail-closed |
| `session.refresh_graced` | `POST /refresh` (only when a superseded token is presented inside the 60-second grace window) | session id | `{"client_ip"}` | fail-closed |
| `session.refresh_replayed` | `POST /refresh` (only when a previous-generation token is presented after the window; the session is revoked in the same transaction) | session id | `{"client_ip"}` | fail-closed |
| `session.prune` | no route emits it; written by `session_prune.run_once` | `"session_prune"` | `{"count"}` | fail-closed; a failed tick is logged and the thread continues |
| `mfa.enrol.start` | `POST /mfa/enrol` | the real username | `{"stage": "start"}` | fail-closed |
| `mfa.enrol` | `POST /mfa/confirm` | the real username | `{"recovery_codes": 10}` | fail-closed |
| `mfa.verify.succeeded` | `POST /mfa/verify` (a TOTP code) | the user id | `{"kind", "method", "client_ip"}` | fail-closed |
| `mfa.verify.failed` | `POST /mfa/verify` (a wrong code, or an unknown/disabled account) | the user id | `{"method", "reason", "client_ip"}` | fail-closed; committed before the 401 |
| `mfa.recovery_code.used` | `POST /mfa/verify` (a recovery code instead of a TOTP code) | the user id | `{"kind", "method", "client_ip"}` | fail-closed |
| `mfa.step_up` | `POST /mfa/step-up` | session id | `{"username"}` | fail-closed |
| `mfa.disable` | `DELETE /mfa` | the real username | `{"recovery_codes_deleted"}` | fail-closed |
| `mfa.recovery_codes.regenerate` | `POST /mfa/recovery-codes` | the real username | `{"count": 10}` | fail-closed |
| `settings.mfa_require_admin.update` | `POST /settings/mfa` | `"mfa_require_admin"` | `{"from", "to"}` booleans | fail-closed |
| `vocabulary.decision` | `POST /curator/vocabulary/decision` (and `POST /curator/vocabulary/suggest`, which records the run) | `"<kind>:<batch>"`, or `"suggest:<scope>"` for a suggestion run | `{"batch", "action", "kind", "actor", "rows", "after"}` - `action` is `add_list` for a list of typed names, whose `rows` carries one `{"action": "create", "before": null, "after"}` entry per added name under ONE `batch` - each entry of `rows` is `{"action": "update"|"create"|"delete", "before", "after"}` with the row's FULL state, and `after` is the batch's resulting rows | fail-closed |
| `vocabulary.undo` | `POST /curator/vocabulary/undo` | `"batch:<batch>"` | `{"batch", "actor", "restored", "skipped"}` - `skipped` names every row the undo could not restore and why | fail-closed |
| `settings.curator.update` | `POST /settings/curator` | `"curator"` | `{"from", "to"}` - the five placement tunables, the optional signposts and the optional import area folder, covering only the keys provided on the request | fail-closed |
| `operation.submit` | `POST /operations` | the new operation id | `{"workflow", "target", "steps", "idempotency_key"}` | fail-closed: staged in the same transaction as the operation row, so a failed audit write leaves no operation |
| `operation.cancel` | `POST /operations/{operation_id}/cancel` | operation id | `{"previous", "result"}` - `previous` is `queued` or `running` and `result` is `cancelled` or `cancelling` | fail-closed |
| `operation.undo` | `POST /operations/{operation_id}/undo` | operation id | `{"project_id", "project_name"}`, the project row that was deleted | fail-closed: staged before the delete, so the two deleted tables, the `undo_state` flip and the row commit together, and the member files are never touched |
| `operation.acknowledge` | `POST /operations/acknowledge`; `POST /operations/{operation_id}/acknowledge` | operation id | `{"workflow", "target", "status", "bulk"}` - `bulk` is `true` for a bulk acknowledgement and `false` for a single row | fail-closed |
| `operation.unacknowledge` | `POST /operations/{operation_id}/unacknowledge` | operation id | `{"workflow", "target", "status", "previous_acknowledged_at", "previous_acknowledged_by"}` - the previous ack stamps, so the reversal leaves the fact in the log | fail-closed |
| `operation.done` | no route: the runner's own thread | operation id | `{"workflow", "target", "steps"}` | fail-loud: the terminal status is already committed, so the row is written after it under the `operations-runner` system actor and a failure is logged, never raised |
| `operation.failed` | no route: the runner's own thread | operation id | `{"error", "workflow", "target"}` - `error` names the step and the count of steps not started when a step was caught mid-flight | fail-loud, same residual window |

The snapshot actions are route actions now that `POST /snapshots` and
`DELETE /snapshots/{name}` exist. Those two routes hand the provider an audit
context, which is why `snapshot.create`, `snapshot.prune` and `snapshot.delete`
appear in `ROUTE_ACTIONS`; the provider still writes their rows with
`audit.record`, because a snapshot is a filesystem object with no row to roll
back. What remains true is that on the three *destructive* routes the guard
hands the provider no context and writes exactly one `destructive.snapshot_*`
row instead. The snapshot actions are fail-loud for the same reason as
`trash.purge`.

The two `destructive.*` actions are also written with `audit.record`, by
`snapshot_guard.guard`, for exactly the same reason: a snapshot is a filesystem
fact with no transaction to join. They are the one pair of actions in
`ROUTE_ACTIONS` whose rows are written before their route's mutation, and the
snapshot's exact name is in their `detail`. The guard hands the provider no audit
context, so a route owns exactly one snapshot fact: a create whose retention then
prunes writes no `snapshot.prune` row on that path, and the name and the `pruned`
count in the `destructive.snapshot_taken` row are the whole record of it.

The two `snapshot.schedule.*` actions come from S8's background thread instead.
They are in `ACTIONS` and deliberately not in `ROUTE_ACTIONS`, because there is
no request to declare them on: a tick is not a route. They are deduplicated by
cause, so a volume that cannot snapshot writes one row rather than one row per
tick. A *successful* tick needs no action of its own at all, because the
provider's `snapshot.create` and `snapshot.prune` rows already record it. Their
actor is the fixed `system` principal and their request id is empty.

Those two rows are the one exception to fail-loud, and only in the writing of
their own row: `audit.record` raises for a request caller who can act on it, but
a background thread has no caller to fail, and re-raising would kill the thread
that is supposed to keep ticking. A failed write is logged, the dedupe key stays
unset so the next identical tick retries it, and the tick's outcome is reported
through the status surface either way.

Several routes can emit more than one row per request, because a request can
change more than one fact or act on more than one target:

* `POST /snapshots` - one `snapshot.create`, plus one `snapshot.prune` row per
  snapshot that retention removed in the same call.
* `DELETE /folder/{folder_id}` - one `destructive.snapshot_taken` (or
  `destructive.snapshot_missed`) row before the delete, then `folder.delete`.
  A folder delete that starts inside the coalescing window reuses the previous
  predelete snapshot instead of cutting another: its row names that snapshot
  with `"reused": true`, so the burst still owns one row per request and one
  snapshot per gesture. A request with nothing to act on (an empty directory, a
  path-less folder) writes no `destructive.*` row at all: its own
  `folder.delete`/`trash.purge` row with zero counts is the record.
* `POST /trash/purge` - one `destructive.snapshot_*` row before the purge, then
  `trash.purge`. An empty selection takes no snapshot, so that request writes
  `trash.purge` alone.
* `POST /assets/batch/delete` - one `destructive.snapshot_*` row, then one
  `asset.delete` per asset, plus one `folder.delete` per emptied folder row it
  retires (see the next bullet).
* `DELETE /asset/{asset_id}` - one `asset.delete`, plus one `folder.delete` row
  with detail `{"name", "folders": 1, "assets": 0, "bytes": 0}` when the
  delete empties the folder's directory and so retires that folder's row.
* `POST /assets/batch/folder` - one `asset.move` per moved asset.
* the `import-zip` operation - one `asset.create` per extracted entry. An entry that
  never becomes an asset writes nothing at all: OS metadata (`__MACOSX/`,
  `.DS_Store`, `Thumbs.db`, `desktop.ini`, an AppleDouble `._*`,
  `.Spotlight-*`, `$RECYCLE.BIN/`) is refused before the insert, and an entry
  whose filename has no extension fails the same way (Mf-ls9v). Both come back
  in the response's `failed` list on a 200, not as an error, so there is no row
  and no `folder.*` row for a directory that only junk would have created. The
  in-library `extract` operation applies the same OS-metadata predicate through
  `entry_policy`: a selected member it refuses is never written, and a selection
  that is entirely OS metadata is a PLAN refusal now (`nothing to extract`),
  so it records no `archive.extract` row - the same rule as a run whose every
  destination already existed: a step that changes nothing writes nothing. Its
  extract step returns no `failed` list: it skips a member by classification and
  aborts the whole step (400/409/413) on everything else, so it never partially
  fails an entry.
  The predicate governs extracted archive members only: an ordinary file upload
  and a file already on disk (registered by the storage scan) are outside it.
* `PATCH /users/{user_id}` - one row per changed field. Changing role and
  disabling in the same request writes `user.role_change` and `user.disable`.
* `PATCH /folder/{folder_id}` - renaming and reparenting in the same request
  writes `folder.rename` and `folder.move`. Tags are not audited (see below), so
  a tags-only PATCH writes nothing.

Not the other way round: a password reset (`POST /users/{user_id}/password`)
revokes every session of the target except the caller's own, and still writes
exactly one row - the revocations are a count in its `detail`, not one row each.

`detail` is small JSON written with sorted keys and rendered as an object by
`GET /audit`. It never holds a secret.

The three destructive operations - deleting a folder, purging the trash and
deleting a selection of assets in one request - share one seam,
`curiarium/api/snapshot_guard.py`. It asks `storage_capabilities.detect()`
whether the library volume can snapshot, takes one through S2's provider layer
when it can, and writes exactly one `destructive.snapshot_taken` or
`destructive.snapshot_missed` row either way. A single-asset delete takes no
snapshot: the trash keeps it restorable, so it stays `asset.delete` alone,
except that it may additionally write one `folder.delete` row when it retires the
row of a folder whose directory it has just emptied.

Two qualifications, both about what one request owes the log. A folder delete
inside `SNAPSHOT_COALESCE_SECONDS` of the previous predelete snapshot reuses it,
and its row says so with `"reused": true` and `"pruned": 0`: a burst of folder
deletes is one gesture but N requests, so it earns one snapshot and still one
row per request. And a request with nothing to act on - an empty trash, an empty
purge selection, a folder delete that displaces no byte - writes no
`destructive.*` row at all, because there is no destruction to record; its own
`folder.delete`/`trash.purge` row with zero counts is the honest record. Neither
qualification ever skips a real byte-removing operation: a delete that would
move or unlink a byte always guards, and a refusal still comes before any
mutation.

## Audited vs exempt routes

The rule `assert_audit_coverage()` enforces: **every route in
`permissions.ROUTE_PERMISSIONS` whose method is not `GET` must be in
`ROUTE_ACTIONS` or in `EXEMPT_ROUTES` with a non-empty reason.** `GET` routes are
out of scope by construction: they change nothing. The matrix has 114 routes, 48
of them `GET`; the remaining 66 split into 50 audited keys and 16 exempt keys.

The guard also refuses stale keys (an entry for a route that no longer exists), a
key in both tables, an action that is not in `ACTIONS`, and an exemption without
a reason. It collects every problem and raises one `RuntimeError`, so a single
startup line shows the whole drift.

Exempt routes and why:

| Route | Reason |
|---|---|
| `POST /import/inspect` | outbound fetch, no mutation |
| `POST /import/zip/entries` | outbound fetch, no mutation |
| `POST /asset/{asset_id}/files` | uploads a supporting file |
| `POST /asset/{asset_id}/thumbnail-generated` | derived cache artifact |
| `POST /asset/{asset_id}/tags` | metadata edit; rename and move are the audited edits |
| `POST /assets/batch/tags` | metadata edit; rename and move are the audited edits |
| `POST /assets/batch/meta` | creator/notes metadata edit; rename and move are the audited edits |
| `POST /folders` | creates a folder |
| `POST /projects` | creates a project |
| `POST /project/{project_id}/assets` | membership edit; deletes no files or asset rows |
| `DELETE /project/{project_id}/assets` | membership edit; deletes no files or asset rows |
| `POST /logout` | session-token bookkeeping |
| `POST /download/zip` | streams a temp zip; stores nothing |
| `POST /file-grants` | mints a short-lived read-only file grant; mutates nothing |
| `POST /operations/plan` | computes and returns a plan; writes nothing |

The classes behind those rows: **derived artifacts** (a thumbnail is a cache;
losing it costs a regeneration), **outbound fetch** (the two `/import` inspectors
read a remote URL and write nothing), **metadata that is not rename or move** (tags
are a label list, not identity or location), **session-token bookkeeping**
(`/logout` revokes a token; the surface worth watching is the credential check on
`POST /login`), **credential minting** (`/file-grants` signs a 60-second
read-only URL for one existing file; it writes no row, changes no row and grants
nothing a viewer could not already read) and **a dry run** (`POST
/operations/plan` computes a plan and returns it; the submit that writes the
operation row is `operation.submit`). Creating a folder or a project stays
exempt for the original reason: the object that gets created can be destroyed
later, and `folder.delete` or `project.delete` is what is recorded. **Creating an
asset is not exempt any more (Mf-0u1y): it is its own audited class**, so the
`asset.create` row is what says a file arrived, when, and through which door. Three
decisions about that class are the ones a reviewer has to sign off on.

**A create has no audit action of its own any more (ADR 0015).**
`POST /bundles/create` and its `bundle.create` action are deleted with the door:
a confirmation is the `create-project` operation now, so **`operation.submit` is
the audit record for a create** - one row per click, naming the workflow, the
target and the submitter - and the run's own `operation.done`/`operation.failed`
rows say how it ended. That is the same record every other create door keeps:
`POST /projects` is exempt for the original reason (the object it creates can be
destroyed later, and `project.delete` is what is recorded), while the thing worth
reading back about a confirmation - which directory became which project, by whom,
when - is the operation row plus the `_bundle` marker the project carries. The
per-item detail the deleted action used to carry (the shape, the auto band, the
cover decision, the accepted fields, the excluded groups) is on that marker, which
is also where a reader looks to tell what created a project rather than who asked.
What survives on `audit.record` (rather than `audit.stage`) is `bundle.dismiss`:
its map lives in the appconfig store, which commits in its own session, so there
is no request transaction to join and the row is fail-loud.

**A bundle enrich is audited even though it mutates only a cache key (Mf-nivh).**
The emitting surface is the `enrich` operations workflow now: `POST /bundles/enrich`
is deleted, and the workflow's one step calls the same primitive under the
runner's context, so the action keeps its name and its row while the route key
leaves `ROUTE_ACTIONS` (`bundle.enrich` stays in `ACTIONS` with no route, as
`operation.done` does).
The map it writes (`bundle.enrichments`) is a working set, and losing an entry
costs one extra fetch; on that reading it would be exempt like a thumbnail. It is
audited for two other reasons. First, the act is an outbound fetch plus a stored
claim about a model's licence: the row is the only record of "we asked the vendor
and it said this", which is what makes a filled creator or licence reviewable
rather than a value that merely appeared. Second, the row names the URL and the
fields the page supplied, so the provenance placed on the project is traceable
back to the request that fetched it. A refusal changes nothing and is reported
per item in the response, so it writes no row. Like `bundle.dismiss`, the event
is written with `audit.record` because the cache lives in the appconfig store,
which commits in its own session.

**Scan and mount import write no per-asset rows.** A scan is now an operation, so
its own record is the operation row plus the `operation.submit`/`operation.done`
rows the ledger writes for any workflow; a mounted import is a `mount-import`
operation the server submits at boot (`submitted_by: "system"`, `submitted_by_id`
NULL) and the operations runner executes, so it writes the same ledger rows -
`operation.submit` under the boot's `system` principal, then `operation.done` or
`operation.failed` under `operations-runner` - with no request behind them, the
same way the scheduler's `snapshot.schedule.skipped` and
`snapshot.schedule.failed` are actions with no request to declare them on - and
its operation row's step result records the batch: status, mode, root, counters,
bounded per-file errors and the skip reason.
Neither writes a row per registered file: a 100k-file scan inside one batch
would flood an append-only log. What records the individual file is the
`created_via` column: it reads `scan` or `mount-import` on every row those paths
write, so the asset itself still says which door it came through.

**A create row records that the insert committed, not that the bytes landed.**
Creation commits before the bytes are streamed, so a mid-stream 413, or a 409 for a
foreign file whose partial copy is cleaned up afterwards, leaves a create row whose
`target` no longer resolves. `asset.delete` rows already reference gone assets by
design, and deferring the write until the bytes land would be strictly worse: it
would leave an asset with no creation row at all, the one shape this log cannot
explain.

**Anonymous is `(NULL, via)`, not a sentinel string.** With app authentication
disabled the request has no principal, so the row reads `created_by IS NULL` with a
real `created_via`, and the audit actor is the documented disabled actor `local`
(see "Who is recorded"). Rows written before migration 014 read `(NULL, NULL)`,
which is deliberately distinguishable from an anonymous creation. `added_by` can
never match an anonymous row, because NULL never equals a string. A literal
`"anonymous"` sentinel was rejected: it would collide with a real username.

`POST /refresh` is no longer exempt, but it is audited only on the two paths
that decide something: `session.refresh_graced` when a superseded token is
presented inside the 60-second grace window, and `session.refresh_replayed`
when a previous-generation token is presented after it. A normal rotation
changes nothing worth a row - the same session, a fresh token - so it writes
nothing. The replay row and the revoke it describes are committed before the
handler raises its 401, so the failure is a fact in the log rather than a
rolled-back exception. Neither row ever carries a token or a hash.

`POST /mfa/verify` is the other public route with a decision to record, and it
also commits an outcome before it rejects. A completed second factor writes
`mfa.verify.succeeded` (or `mfa.recovery_code.used`) in the new session's own
transaction, so the login and its record are one fact; a failed one stages
`mfa.verify.failed`, **commits**, and only then raises its 401. That order is
load-bearing and deliberate, not an accident: an `HTTPException` unwinds the
request's session, so raising first would roll the failure row back with the
attempt and leave a rejected login invisible. The row carries the method, a
frozen reason and the client IP - never the code, the seed or a digest of
either. `POST /mfa/step-up` writes on success only (`mfa.step_up`, target the
session id): `mfa.verify.failed` belongs to `/mfa/verify`, and a failed step-up
has no decision to record because the session already exists.

## A request that changes nothing writes nothing

The log records what happened, not what was asked. These requests return success
and write no row:

| Request | Why no row |
|---|---|
| rename to the name the asset already has | nothing changed |
| move an asset to the folder it is already in | nothing changed |
| `PATCH /users/{user_id}` re-sending the current role | nothing changed |
| `PATCH /users/{user_id}` re-sending the current `disabled` value | nothing changed |
| `PATCH /folder/{folder_id}` that changes only tags | tags are an exempt metadata class |
| `PATCH /project/{project_id}` that changes only the description, the cover, or the provenance fields (`creator`, `source_url`, `licence`, `licence_url`) | none of them is a rename |

The services compare against the pre-change values they already hold
(`asset_service.move_asset_to_folder_by_id` compares `folder_id`,
`folder_service._stage_folder_changes` compares name and parent, the
`PATCH /users/{user_id}` handler snapshots the row before `accounts.update_user`)
and stage zero events when nothing differs.
`tests/test_audit_log.py::test_no_op_requests_write_nothing` pins the rename,
move, same-role and tags-only cases.

**The vocabulary batch is the undo journal.** `vocabulary.decision` carries the
`before` and `after` state of every row it touched, which is what lets
`POST /curator/vocabulary/undo` replay a record instead of guessing what the
operator meant. The audit log is append-only and never pruned (the database
triggers refuse UPDATE and DELETE on `audit_events`), so a batch stays replayable
for the life of the install; an undo that cannot restore a row reports it rather
than dropping it silently. A vocabulary decision moves no file, so its failure
mode is a wrong suggestion, never a lost asset.

**`POST /settings/mfa` is the one deliberate exception.** It stages
`settings.mfa_require_admin.update` unconditionally, even when `from` and `to`
are the same, because that row is an explicit policy assertion - an admin saying
"this deployment requires two-factor" - rather than a record of a changed
column. `POST /login` has the same precedent: an explicit decision is recorded
even though the request changed no state. The audit sweep depends on it: every
non-`GET` route must be able to produce its row, and a policy route that silently
wrote nothing on a re-send would be indistinguishable from one that failed.

## Failure semantics

An audit write must never be silently swallowed. The mechanism differs by whether
there is a row to roll back.

**Fail-closed: every row-mutating action.** The audit row is inserted into the
same session as the mutation and committed with it, so the row set and its audit
row are one atomic fact. If the insert or the commit fails, the whole transaction
rolls back: the mutation did not happen and the caller gets an error. This is not
a new rollback path - the existing undo logic already fires on any commit
failure:

| Site | Undo that runs on a failed commit |
|---|---|
| `main.py` rename / `POST /asset/{asset_id}/meta` | `asset_service.restore_moved_file` puts the renamed bytes back |
| `asset_service.move_asset_to_folder_by_id` | `restore_moved_file` undoes the cross-folder move |
| `folder_service.move_folder` | `os.rename(target, source)` undoes the directory move |
| `trash_service.trash_folder` | `_undo_moves` reverses every move into `.trash`, then the error status (500, or 503 when the write lock stayed busy) |
| `trash_service.trash_asset` | `_undo_moves` reverses the primary-file and sidecar moves, `_prune_empty_entry` removes the emptied entry, then the error status (500, or 503 when the write lock stayed busy) |

Batch delete is fail-closed per asset: the failed item lands in the response's
`failed` list, its row and its bytes survive, so one broken item does not
silently vanish and its neighbours are not rolled back.

**Busy is not broken: a 503, not a 500.** A commit that fails because SQLite
could not grant the write lock is retried first, and the thing retried is the
whole unit of work rather than the bare `commit()` - a failed commit has already
discarded its pending rows, so retrying only the commit would persist nothing
(`curiarium/api/db_retry.py`). When the budget is spent the transaction has still
rolled back, so the fail-closed guarantee above is unchanged: the mutation did not
happen. What changes is the answer - a `503` with `Retry-After: 2` and a sentence
saying the database is busy, never a 500 with a traceback. "Please retry" and
"this request is broken" are different instructions and the operator must not be
given the wrong one. The retry filter is deliberately narrow: an
`OperationalError` carrying a locked marker is retried, a `RuntimeError` or a
non-lock `OperationalError` is not, so a genuine failure still answers 500.

**Fail-loud: `POST /trash/purge`.** It destroys something that carries no
database row, so there is nothing to roll back. `audit.record` writes immediately
after the action and raises on failure, after `log.exception`; the caller gets a
500 (a 503 with `Retry-After` when the failure was an exhausted write-lock retry)
and the log line names the action that could not be recorded. The bytes are
already gone at that point - see the residual window below.

`tests/test_audit_log.py` injects a failure at the single insert seam
(`audit._add`) and asserts each of these: the asset row still exists after a
failed delete, the batch response reports the failure per asset, purge returns
500 and logs, and a failed login leaves no session row behind.
`tests/test_operations.py` injects a *locked* `OperationalError` at the same seam
and asserts the other half of the contract: a lock that survives the retry budget
is a 503 with a sentence and `Retry-After`, a lock that clears is a 202, and the
operation row is absent either way.

### Residual windows

The database is the authority; the filesystem is best-effort with existing undo.
These windows existed before the audit log and are neither widened nor fixed by
it. They are listed so nobody assumes more atomicity than there is.

* **`AssetFile` rows deleted before the asset row (`cleanup_asset` only).**
  `asset_service.cleanup_asset`, the failed-upload path, calls
  `delete_all_asset_files` in its own session first, then deletes the asset row
  in a second transaction. The user-facing delete no longer has this window:
  `trash_service.trash_asset` deletes the `AssetFile` rows, the asset row and
  the audit row in one transaction.
* **A filesystem rename or move precedes the commit.** The bytes move before
  `session.commit()` on every rename/move route. A commit failure (audit
  included) is undone by `restore_moved_file`, `os.rename` or `_undo_moves`, and
  those undos are themselves best-effort and logged rather than raised: a crash
  in that window leaves disk and rows out of sync. The asset-move undo is itself
  no-clobber (it uses the same link-first primitive as the move). If the vacated
  old path has been claimed in that window, the undo leaves the bytes at the new
  path and logs rather than overwriting, so the row may point at the old name
  while the bytes sit at the new one. The folder-move forward rename maps a
  destination that appears after its pre-check to the standard 409 (POSIX
  `ENOTEMPTY`/`ENOTDIR`, Windows `EEXIST`); POSIX may still replace an existing
  *empty* destination directory without an error, which cannot lose bytes and is
  caught at the record level by the unique `storage_path` index.
  `folder_service.move_folder`'s commit-failure undo `os.rename(target, source)`
  has the same theoretical clobber window and is deliberately not changed here.
* **Post-commit cleanup is best-effort.** In `trash_service.trash_asset` and
  `trash_service.trash_folder` the thumbnail unlink and the emptied-directory
  `rmdir` run after the commit, each `except OSError: pass`. Bytes and
  thumbnails can therefore outlive their rows, and an emptied directory can be
  left behind. The audit row records the authoritative row deletion, which did
  happen.
* **The purge window.** For `POST /trash/purge` the bytes are removed before the
  audit row is written. If the audit write then fails, the action happened and is
  not in the log. The response is a 500 (a 503 when the write lock stayed busy)
  and the failure is logged, so the gap is visible rather than silent.

## The `IntegrityError` -> 409 caveat

The rename and move paths translate a commit-time `IntegrityError` into a 409
"storage path already exists" (`main.py` rename and `POST /asset/{asset_id}/meta`,
`asset_service.move_asset_to_folder_by_id`, `folder_service.move_folder`). An
`IntegrityError` raised by the *audit* insert would be caught by the same handler
and reported as a misleading 409.

It is near-impossible: the audit primary key is a server-generated `uuid4` and
the table has no other unique constraint, so the insert cannot collide. It is
documented rather than hidden, and it has one consequence for tests: failure
injection raises a generic `Exception` (`tests/test_audit_log.py::explode`),
never an `IntegrityError`, so the test exercises the rollback path and not the
conflict classifier.

## Append-only enforcement

Two SQLite triggers, created by migration 006, are the guarantee:

```sql
CREATE TRIGGER IF NOT EXISTS audit_events_no_update
BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;

CREATE TRIGGER IF NOT EXISTS audit_events_no_delete
BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
```

This is enforced by the database, not by the convention that no helper updates or
deletes a row: `audit.py` exposes no update or delete function, and a
`tests/test_audit_log.py` assertion pins that public surface, but the triggers are
what hold when someone writes SQL by hand.
`tests/test_migration_006.py::test_audit_events_are_append_only` asserts that both
`UPDATE` and `DELETE` raise `IntegrityError` and that the row is unchanged
afterwards.

What that means for the tests: rows cannot be truncated between tests. Audit
assertions are therefore scoped by request id - the client sends
`X-Request-ID` and the test looks up the rows carrying that value - so a shared,
growing table does not make them order-dependent. `tests/test_audit_log.py` says
so in its module docstring and never cleans up.

Surviving gap, stated plainly: a DBA with raw file access can open the SQLite
file, drop the triggers and edit history. Append-only here means "no code path
and no SQL statement issued through this application can rewrite the log".

## Who is recorded

`audit.context_for(request, context)` derives the actor from the request and
never raises. Five modes:

| Mode | `actor` | `actor_user_id` | `actor_role` | `actor_kind` |
|---|---|---|---|---|
| password login | the real `User.username` from the live session row (`auth.AuthContext`) | the user id | the role in force for this request (`sessions.role_for`) | `password` |
| break-glass env admin | the `AUTH_USERNAME` value | `NULL` | `admin` | `break-glass` |
| first-run setup | `first-run-setup` (`audit.ACTOR_FIRST_RUN`) | `NULL` | `unauthenticated` | `first-run` |
| authentication disabled | `local` (`audit.ACTOR_DISABLED_USERNAME`) | `NULL` | `auth-disabled` | `auth-disabled` |
| the operations runner | `operations-runner` (`audit.ACTOR_RUNNER_USERNAME`) | `NULL` | `system` | `system` |

The first-run row is the one that must not claim a user: nobody authenticated to
create that account, so the actor is a sentinel and the chosen username is the
`target` instead, which makes `GET /audit?target=<username>` find the row that
created the account.

The operations runner's `operation.done` and `operation.failed` rows carry the
fixed `operations-runner` actor with kind and role `system`, because a background
thread has no request and no principal: the row says plainly that the runner,
not a person, wrote it.

`actor` and `actor_role` are denormalised copies taken at write time, for the
same reason `sessions.username` is: the row is a historical record and must still
read correctly after the account is renamed, re-roled or deleted. `actor_role` is
what the actor was allowed to do when they did it, not what they are now - a join
to `users` would silently rewrite history. `actor_user_id` is a plain nullable
column with no foreign key, so retiring an account (`user.delete`) leaves every
row it wrote intact and attributed.

Authentication disabled is a deliberate deployment mode, not a bypass: it must
keep working, so `context_for` returns the fixed `local` principal instead of
failing, and `GET /audit` answers 200 in that mode like every other route
(`tests/test_audit_log.py::test_auth_disabled_records_local_and_never_500s`).

**No secret is ever written.** No password, access token, refresh token, cookie
or hash reaches `actor`, `target` or `detail`: `login.succeeded` records the
username, the login kind and the client IP, and nothing from the request body.
The do-not-log list is
`curiarium/docs/Curiarium_v5.1_Security_Analysis.md` section 9 ("Audit
Logging"): passwords, JWTs, session cookies, MakerWorld cookies, Thingiverse
cookies, MFA secrets, recovery codes.

## Request ids

`curiarium/api/request_id.py` assigns one id per request, before any route
dependency runs, and echoes it back.

| Property | Behaviour |
|---|---|
| header | `X-Request-ID` |
| accepted value | `^[A-Za-z0-9._:-]{1,64}$` |
| absent | `uuid.uuid4().hex` (32 lowercase hex characters) is generated |
| hostile | a value that does not match - junk, spaces, 500 characters, a control byte, non-ASCII - is replaced by a generated id |
| echo | always set on the response, including 4xx and 5xx |
| browser access | `X-Request-ID` is in the CORS `expose_headers` list, so client JavaScript can read it |
| storage | `scope["state"]["request_id"]`, read back by `request_id.get(request)` (`"-"` only if the middleware never ran) |

It is a pure ASGI middleware (`RequestIDMiddleware`, added in `main.py` next to
the CORS middleware) rather than a per-route dependency, because it has to cover
every route including the public ones - `POST /login` has no permission
dependency and is one of the actions being audited. The header is untrusted
input: a client cannot choose what lands in the table or the logs.

Every row carries `request_id` plus `method` and `path` (`request.url.path`, the
resolved path with real ids, not the route template), so a row ties back to one
HTTP request. To investigate, take the `X-Request-ID` from the browser's network
panel or from a user's bug report and search the table for it - `GET /audit` has
no request-id parameter, so narrow with `actor`, `target` or a `since`/`until`
window and read the `request_id` column, or query `audit_events` directly with
SQLite. One request that changes two facts writes two rows sharing one request
id - that is how a role change plus a disable in one PATCH is read back as one
request.

## Reading the log

`GET /audit`, admin only (`permissions.ADMIN`; reading the audit trail is
administration).

| Parameter | Type | Semantics |
|---|---|---|
| `actor` | string | exact match, case-insensitive (both sides lowered, value stripped) |
| `action` | string | exact match, case-sensitive - one of the 62 names above |
| `target` | string | case-sensitive substring match; `%`, `_` and `\` are escaped, so it is a literal substring. An asset id also returns that asset's `asset.create` row, because creation's target is the new id |
| `since` | string | `created_at >= value` |
| `until` | string | `created_at <= value` |
| `limit` | int, 1..200, default 50 | page size |
| `offset` | int, >= 0, default 0 | page start |

`created_at` is ISO-8601 UTC written by Python with microsecond precision
(`2026-01-31T12:00:00.123456+00:00`), and the date bounds are compared
lexicographically against that string - which is why the format is fixed. A bare
`YYYY-MM-DD` is widened to the whole UTC day (`since` -> `T00:00:00`, `until` ->
`T23:59:59.999999+00:00`), which is what the web filter's `<input type="date">`
sends. Any other value is compared as given, so pass UTC: a `Z` suffix or a
non-UTC offset is not converted and does not order the same way as the stored
`+00:00` strings.

Results are newest first (`created_at DESC, id DESC` - the id breaks ties between
rows written in the same microsecond). The response is
`{"events": [...], "total": N, "limit": L, "offset": O}`; `total` is the count of
all rows matching the filters, ignoring paging, so a client can paginate from it.
Each event carries every column except `detail_json`, plus `detail` parsed from
that JSON (`null` when the action recorded none).

`tests/test_audit_log.py::test_admin_view_filters_page_and_sorts_newest_first`
covers the filters, paging and ordering;
`::test_the_view_rejects_editor_viewer_and_anonymous` covers 403 for editor and
viewer and 401 for anonymous.

**The web client is not the security boundary.** As of Mf-5tyz the client holds
the role `/me` last reported (`curiarium/web/src/lib/auth.ts`,
`ui/useSessionRole.ts`), so the sidebar "Audit log" entry and the admin-only
settings entries are hidden below `admin` and a direct visit to the audit view
renders a not-permitted state (`ui/NotPermitted.tsx`) instead of the raw 403.
That is honesty, not enforcement: the API answers 403 "Administrator access
required" and remains the control, `AuditLog.tsx` keeps its inline 403 handling
as the race handler, and the role cache is only a cache - a stale or tampered
value can hide or reveal a button but cannot change what the API allows. Write
surfaces are gated the same way and since Mf-01f0 as *two* capabilities: the
thresholds stay in `roleAtLeast(role, ...)`, `ui/App.tsx` derives both once from
the same `/me` role cache and threads them down as required props -
`canContribute` from `contributor` (upload, import, tag and metadata edits,
folder and project create/edit, membership, supporting-file add and display
reorder) and `canDelete` from `editor` (rename, move, delete, library scan) -
and `role === null` fails closed until `/me` answers. The upload-queue panel is
gated on `canContribute`, not on the delete capability, because its only action
is a retry of an upload; that still closes the demotion-race path where a queued
upload running when the role drops leaves a visible control answering with a raw
403. The split is a client capability split only - the audited surface is
unchanged - but it does change what `actor_role` can say: it is whatever
`sessions.role_for` reports at write time, so it can now read `contributor`, and
a contribute action that *is* audited records it. A supporting-file rename
(`asset.file.rename`, `PATCH /asset/{asset_id}/files/{file_id}`) by a
contributor writes `actor_role = "contributor"`, not `"editor"`. `POST /upload`
emits `asset.create`, so the same holds for an upload: the creation row's actor names
the role in force when the request came in.

## Scope and follow-ups

* **`login.succeeded` is the local password action.** Failed password logins are
  not audited in this ticket. The failure path is already throttled
  (`login_throttle`) and logs loudly with the username and client IP, and writing
  a row before a 401 would make an audit failure a 500 on the *rejection* path.
* **OIDC failures ARE audited (`login.oidc.failed`), and the difference is
  deliberate.** A rejected SSO response arrives at `GET /auth/oidc/callback`
  with no session to attribute, no local username to throttle on, and a
  rejection reason (a bad signature, a wrong issuer, a replayed state, a domain
  outside the allow-list, `no_admin_bootstrap`) that is itself the security
  signal: it is the only evidence that somebody tried to get in with an identity
  this deployment refuses. The row is written through `audit.record`, which
  opens and commits its own transaction, so the callback still mutates no user,
  session or identity row; a failed audit write there is fail-loud and returns
  an error rather than a silently successful redirect. Its `detail` carries the
  frozen `sso_error` code and never IdP free text: the provider's `error`
  parameter, its error body and the exception strings are attacker-influenced,
  so they are neither rendered into a URL nor recorded.
* **No per-record ownership.** Every actor can act on every asset until Mf-arm6
  lands; the audit row records who did it, not who was allowed to.
* **No export, no retention policy.** Nothing rotates, archives or prunes audit
  rows in this ticket; the append-only triggers refuse deletion by design.
* **No log for reads.** Only mutations and identity events are recorded; who
  looked at what is not part of this ticket.
* **`GET /audit` is the only new route**, and the only place the log is read.
