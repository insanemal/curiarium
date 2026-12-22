# Inside operations and imports

Reference notes for changing how work is planned, run and undone
(`operations_service.py`, `operations_runner.py`). The short version is in
[ARCHITECTURE.md](ARCHITECTURE.md#operations); who may run what is in
[PERMISSIONS.md](PERMISSIONS.md).

## The primitives (move, adopt, create-project)

Three coarse owners sit under the doors, and each is defined as much by what it
refuses as by what it does.

**`move_service`** owns relocation: the bytes, the rows that describe them, and the
`move_ledger` row undo replays. It never copies (there is no copy path, which is
why `EXDEV` is a refusal rather than a slow fallback that silently doubles a
library), it does not decide WHETHER a move should happen - intent, key and audit
event are the caller's - it owns no project membership, and it writes no audit row
of its own: the door stages its event through `events=` into the same transaction
as the ledger row and the row rewrite.

**The recorded folder travels with the move.** The primitive now also carries a
project's recorded folder: `marker_paths` owns WHICH `_bundle` fields are
storage-relative paths, and `move_service.apply_rows` is its one caller, so every
door that moves a folder gets the behaviour at once - a rename, a filing, a split
hoist, an archive extract, and `undo_ledger`'s fold-back included. It projects
`key` (only when it is a path, never a `zip-project:`/`archive:` identity),
`rel_dir`, `cover.rel_path`, `archive_extract.twin`, `archive_extract.archive`
and the top-level `archive`, and deliberately leaves the identity keys, the
group-relative group names, the archive-relative evidence, every id, the legacy
`_archive_project` block and the print settings byte-identical. The drift read
follows a recorded root that is stale anyway ONCE, from the project's own member
directories, and writes nothing: a GET still writes nothing, and nothing is
migrated.

**`adopt_service`** owns the membership delta: the missing-only rule, so a second
adopt over the same set is a no-op that says `added=()`, and the group refresh as
a MEASUREMENT returned to the caller rather than a second write to the marker. It
never moves bytes and never touches the filesystem, it never creates or deletes a
`Project` row (a split's undo deletes the projects it created through the
operation's own body, and the `undo_state` guard is what makes a second undo a
409), and it does not decide which files are members - the ids are written
verbatim, in the caller's order.

**`bundle_service.create_project`** owns the create a library path describes. It
resolves the path's members through `bundle_service.members_of`, drops the members
an excluded group owns, merges the groups into the marker through
`bundle_service.marker_groups` with the `bundle_service.attached_by_group` counts,
asks the ONE dedupe (`project_create_service.find_existing_project`, four
identities strongest first) and writes through
`project_create_service.create_project_from_members`, so the project row and its
memberships land in one transaction. It writes no audit row and cannot:
`audit.ACTIONS` has no `project.create`. The operation audits - `operation.submit`
plus the run's own lifecycle rows - which is the only door a create has now: the
detection queue confirms a row by planning `create-project` with the row in
`params.bundle`, and its `bundle.create` action died with its route (ADR 0015).

The verb lives beside the member rule rather than in `project_create_service`, and
that is a firewall, not taste: the archive-extract door imports
`project_create_service`, and `tests/test_archive_project.py` refuses to let ANY
bundle module appear in that door's static import closure - the walker sees a
function-local `import bundle_service` as an edge like any other. The split is
therefore `bundle_service` for the path-keyed verb and `project_create_service` for
the dedupe and the one write both doors share.

All three hold the same four properties, and each is a mechanism rather than a
promise. **Idempotent**: one intent is one `move_ledger` row, so a re-run over the
same pairs reports what the first run found (`already_applied`, with the recorded
`landed`) instead of moving anything twice, and an adopt adds only what the
project is missing. **Undoable**: `undo_ledger` replays a row backwards - bytes,
then rows, then `undone = 1` - and `adopt_service.undo_entry` removes exactly the
memberships the entry recorded as added and puts the group snapshot back, leaving
a membership an operator added afterwards alone; a create's undo is the
operation's own. **Refusing rather than guessing**: `Clobbered`, `CrossDevice`,
`UnknownSource`, `IntentMismatch`, `AlreadyUndone` and `Superseded` are the
vocabulary, and every door maps a refusal back to the exact status and message it
answered before, which is why `MoveRefused` subclasses `HTTPException` carrying
today's status and detail. **Audited at the door**: the primitive writes no audit
row and stages the caller's, in the caller's transaction, before the bytes move.

**The ledger** is `move_ledger`, schema 16: `id`, `intent` (UNIQUE), `key`,
`pairs_json`, `landed`, `applied`, `undone`, `superseded_by`, `created_at`. The
pairs are storage-relative, so an undo still names the right file after the
storage root was configured differently in between. `applied` means "this intent
is complete"; for the `apply_rows=False` shape the `split-and-create` move step
asks for, it says the byte half is done and the row half is that step's own
second commit. A row that is NOT complete is a stopped run, and it RESUMES from
`landed` rather than being treated as done: the pairs before `landed` are skipped
instead of re-clobbered, so a refusal that stopped a move (a target that
appeared, a cross-device mount) can be retried under the intent already recorded.
`prune()` keeps the newest 200 rows and everything younger than 30 days - a
union, not an intersection, so a quiet install never
loses a row it could still undo - and `supersede(prefix, by=...)` marks every live
row under an intent prefix as superseded, which is how a caller that has already
folded those moves back by its own reckoning stops a later `undo_ledger`
relocating those bytes a second, blind time. No door calls it today: the
`split-and-create` undo folds through the very ledger whose intent it names.
`audit_events` stays the permanent record of what moved; the ledger is a bounded
tail.

**The honest boundary.** The bundle door (`bundle_service._create_one`) and the
`split-and-create` planner still hand their OWN member sets to
`create_project_from_members` rather than composing through `create_project`. The
bundle door's set is the CLAIMED set - `_own_assets` narrowed by the report-wide
`_claim_owners` map, a fact about the scan - and its cover comes from the
artifact's evidence; the split's set is the POST-MOVE projected paths, which
registering by key would get wrong for the very plan that is moving them.
Converging them is a later slice, so nothing here should be read as saying the
three compose today.

**The asymmetry, resolved.** A contributor may create a project through
`POST /projects` (CONTRIBUTE) AND queue one through `POST /operations`, because
Mf-215n's amendment set the rubric the owner uses: an operation is contribute
unless the action can REMOVE data. The per-workflow level lives in one table,
`operations_service.WORKFLOW_LEVELS`, and the handler enforces it (a route may
declare only one level). A row for a workflow that does not exist yet is a
declaration for the record, not a claim that it runs - `WORKFLOWS`
lists the ones that run.

## The import flow (auto for high confidence, guided for the rest)

Detection says what a row is and the `split-and-create` plan says what a shape
costs. This is the door that writes: one project per row, with the cover and the
metadata the operator accepted and nothing else. `Mf-yz9e` built it without a new
route.

**The band is the engine's.** `proposal_engine._assign_confidence` sets each
`Option.confidence`: `high` when documentary evidence sits at the candidate's OWN
root (a document in a child documents the child) or when the reading is `git-project`
/ `add-to-project`; `medium` for structural evidence with a >=15-point margin over
the runner-up; `low` for a contested or guessed reading. `matches[0].confidence` is
served as the row's `confidence` and that is the only band the client ever sees -
it never derives one. The engine also holds the invariant that an alternative never
outranks the recommendation, so a HIGH row's recommendation is always a
one-project reading rather than a hopeful alternative.

**One predicate on the client.** `bundleRows.actableMode(row)` returns
`"auto" | "guided" | null`, and the same function feeds the row's confidence-cell
title (`actableReason`), the detail pane's buttons and the panel, so a badge and a
button cannot disagree. A settled row (`existing_project_id`) and an archive-only
row are `null`; `isCreatable` is the server's own gate, asked rather than
re-implemented; `"auto"` needs a HIGH row that is `ready` with a shape in
`AUTO_SHAPES`; anything else is `"guided"`.

**AUTO is a field on the confirmed row**, not a workflow of its own: the
`create-project` plan with `params: {"name": ..., "bundle": {"auto": true}}`.
`POST /bundles/create` is deleted (ADR 0015), so the row's whole confirmation -
the shape, the cover, the accepted metadata and the auto flag - travels as the
plan's `bundle` object, and every refusal below is now a plan-time 409 the
operator reads BEFORE submitting rather than a `failed` item in a batch response
nobody reads first. `bundle_service.AUTO_SHAPES` is
`{"one-project", "git-project"}` - small and explicit, the two shapes the create
door can enact in place. `add-to-project` is deliberately excluded: it is not in
`creatable_shapes`, its whole operation is an `adopt` workflow - declared in
`WORKFLOW_LEVELS`, not yet in `WORKFLOWS` - and auto must never half-do one.
`_auto_refusal` runs BEFORE any write and refuses, in this order: a
non-HIGH band (`auto requires high confidence`), a shape outside `AUTO_SHAPES`, an
operator-supplied shape that differs from the recommendation, a row that is not
`ready`, and a recommended shape whose `proposal_engine.arrange_moves(facts, shape)`
is non-empty (`auto needs arranging first: N move(s)`). Every refusal is a refusal,
never a half-auto: the fallback is the guided panel. AUTO writes only the metadata
facts the engine itself calls `high` (a parsed `medium`/`low` field stays a
suggestion), takes the engine's cover, and reuses create's `already_created` for
idempotency. There is no new route and no new `permissions.ROUTE_PERMISSIONS` row:
a create is `POST /operations/plan` plus `POST /operations`, at the delete
route's own CONTRIBUTE level, and its record is `operation.submit` plus the run's
lifecycle rows - the marker's `operator` block carries `auto`, `cover` and the
accepted fields, which is where a reader now finds the band the deleted
`bundle.create` event used to carry.

**GUIDED is the same plan with a map**: `params.bundle` with
`cover: {"mode": "asset", "asset_id": ...}` or `{"mode": "none"}` and
`metadata: {field: value | null}`. `bundle_service._metadata_write` reads that map
BEFORE it would fall back to `_enrichment`: a field absent from the map, or mapped
to `null`, is never written. That is what makes "a licence the operator did not
accept is never written" a server rule rather than a client courtesy. `metadata`
accepts only `creator`/`licence`/`licence_url`/`source_url`/`description`; a
project's title is its `name` field, so a `title` key is refused as an unknown
metadata field instead of being silently dropped. Omitting both `cover` and
`metadata` is the legacy create, byte-identical to before this ticket.

**The panel** is `curiarium/web/src/ui/review/GuidedImportPanel.tsx`, self-contained
like `SplitAndCreatePanel`: it imports the domain modules `lib/api/bundles` and
`lib/api/operations` and never the barrel, owns its own write, and renders nothing
for a viewer. It shows the cover chooser (the engine's choice, no cover, or the row's
registered images - an engine candidate with no registered asset is shown inert as
"not registered - cannot be chosen"), the metadata source field with "Use this
source" and on-demand enrichment, the parsed suggestions each accepted, edited or
dismissed with the `where` that produced them and nothing pre-accepted, the shape
chooser over `matches` (a `creatable: false` shape says "Needs arranging", shuts
the Create button, and mounts `SplitAndCreatePanel` - which plans and shows the
moves from `POST /operations/plan` itself - instead of writing).

**Four additive row fields** carry that panel: `metadata_suggestions`, `provenance`,
`cover_candidates` and `images`. All are defaulted, and all are declared on
`BundleDetectItemOut` - a field the response model does not declare is dropped on
the way out, which is the `rule_set`/`refused` trap this repo has already fallen
into once. They are pinned by the set-equality test in
`curiarium/api/tests/test_bundles_api.py` and by the regenerated OpenAPI component
fixture.

**Archive rows are not a special case, they are a consequence.** `propose_archive`
never assigns a band, so every archive option keeps the `Option` default `low`.
AUTO therefore never runs on an archive; its door stays the `extract` operation,
and the `create-project` plan refuses an archive row with `archive_only` - the
honest reading of that, and nobody should "fix" it by inventing a band in the
client.

The proofs live in `curiarium/api/tests/test_bundles_api.py` (auto success, refusal
and idempotency; guided accepted-only metadata; a dismissed licence; an operator
cover - all of them through the plan and the queue), in
`curiarium/api/tests/test_create_project_bundle_plan.py` for the bundle mode
itself (the review's members, roles and exclusions, a plan-time needs-arrange
refusal, an unknown key, and the param allowlist), in
`curiarium/api/tests/test_split_and_create.py` for the split itself,
and in `curiarium/web/src/ui/review/GuidedImportPanel.test.tsx` plus
`bundleRows.test.ts` for the predicate.

