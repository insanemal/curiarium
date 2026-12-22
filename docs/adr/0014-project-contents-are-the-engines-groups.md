# 0014. The project contents are the engine's groups, measured on read

**Status:** Accepted

**Accepted:** 2026-12-01

**Implementation:** ticket `Mf-9ooc` (the project page's contents view: the
detection engine's nested group tree, per-group held counts, and the members held
outside the walk root). Amended by ticket `Mf-g0ut`: the recorded walk root is a
property of the marker, the move primitive carries it, and a root that is stale
anyway heals once on the read.

**Amends:** nothing. This record widens one existing route's answer; every
decision in [ADR 0010](0010-vendor-bundle-detection.md) about what a group IS
stands, and the route matrix does not move (99 routes stand).

## Context

The project page shows a project's models as five flat file-kind sections. For a
bundle project that is the wrong shape: the detection engine already measured
the folder as a tree (`proposal_engine._build_groups`, which the review queue and
the create door render flat), and the page an operator opens to work on the
project is the one place the tree is not visible. Two facts sat behind that:

* **The marker carries a FLAT list.** `bundle_service.marker_groups` writes
  `_bundle.groups` as `{name, model_count, foreign, separable, included,
  attached}` - the six-key shape `bundle_drift.excluded_prefixes` and the create
  validation read. It cannot express `Core/Accessories`; it never could, and it
  is not the marker's job.
* **Every project in the owner's library already HAS such a marker.** Vault and
  Stagetop were created before this ticket. Whatever shape a project's contents
  take, a project created yesterday must render today, with no re-adopt, no
  migration and no operator action.

The tree also has to say whose models are where, which is a second count beside
the engine's: the folder holds `models` in a subtree, the project holds `members`
for that same subtree. The two are genuinely different numbers (an excluded
group's models sit on disk and are not held), so serving only one of them would
be a lie about the other.

## Decision

1. **The tree is MEASURED FROM DISK ON EVERY READ, from the ONE existing route.**
   `GET /project/{project_id}/bundle-drift` is widened - it gains `root`,
   `groups`, `root_members` and `truncated` - rather than a second route being
   added, and it keeps its name and its docstring's honesty by saying so. A
   bundle project's page always asks both questions ("has this folder grown" and
   "what is in it") and the two are measured in the same folder, so a second
   route would be a second request, a second statement and a second answer that
   could disagree. No route was added, no permission row moved, no audit rule
   changed, and the 99-route count stands: this is a READ and writes nothing.

   The walk is bounded by `bundle_service.MAX_SCAN_ENTRIES` and
   `read_documents=False`, so the page pays ONE directory walk and **opens no
   document**, and `Facts.truncated` is surfaced as `truncated` so a partial tree
   says it is partial instead of reading as the whole layout. The route's
   statement cost is unchanged (3 for `known`, 2 for every other state): the
   `members` counts come from the prefix SELECT the drift set already runs, so
   the tree adds no SQL at all.

2. **Persisting the tree in `_bundle.groups` was rejected, with its cost named.**
   Backfilling the marker was the obvious alternative and it fails on three
   measured facts:

   * Vault and Stagetop markers already exist and are flat. A GET must not write
     (an unaudited write on a read route) and must not backfill, so persisting
     would leave exactly the projects it was meant to fix flat until something
     else rewrote them.
   * The only write that re-measures a marker today is the ADOPT operation, and
     it needs drift (or an operator re-asking the question) to run. A complete,
     unchanged project would render flat forever - the failure mode
     `test_a_marker_with_the_flat_six_key_groups_still_serves_the_full_tree`
     exists to prevent.
   * The marker's six keys are pinned key-for-key by
     `test_bundle_service.py` and read by `bundle_drift.excluded_prefixes`, so
     widening it would be a marker migration wearing a read ticket's clothes.

   The cost of the decision is named and accepted: **one bounded walk per page
   open for a marker-bearing project** (never for a project without a marker,
   which answers `not_applicable` with an empty tree and no walk), with
   `truncated` surfaced when the budget bites. That is the same walk the review
   queue already pays per row.

3. **`members` is this project's count and `models` the engine's, in ONE
   vocabulary.** `bundle_service.group_tree` maps the engine's node
   field-for-field (`name`, `path`, `models`, `foreign`, `separable`,
   `children`, plus the node's own `truncated` when the child or depth cap bit),
   so the group vocabulary still has one author. It deliberately omits `members`:
   that count needs the membership rows, so it is added by
   `bundle_drift.attribute_tree`, which is pure, takes the rows `project_drift`
   already read, and uses `library_scan.is_counted_model` - the same predicate
   the drift set uses - so the tree and the drift notice cannot disagree about
   what a model is. The served schema makes `members` REQUIRED, so an
   unattributed tree fails loudly at the boundary instead of serving a false `0`.

4. **Attribution is the deepest declared ancestor, one bucket per member.** A
   member is attributed to the deepest declared node that is an ancestor of its
   walk-root-relative directory - itself when its own directory declares one - so
   a member inside `Core/Accessories` is in `Accessories`'s own bucket and NOT in
   `Core`'s own bucket, although the served `Core.members` rolls it up as a
   subtree count. A member whose directory declares no node climbs to its nearest
   declared ancestor, and the walk root is the last ancestor standing, which is
   `root_members`. Every node carries `members`, `0` included, so the page can
   tell "no members" from "no node".

5. **A member held from OUTSIDE the walk root is named by the client only.**
   Membership is independent of location: a project may hold a part from another
   folder (or a row with no bytes yet), and that row is a real member. It is in
   no node and in no root count, because the tree describes the walk root; the
   page names it in its own "held elsewhere" bucket. Server-side it is nothing,
   which is the smallest honest answer - inventing a node for it would claim the
   folder holds something it does not.

6. **The recorded root is a property of the marker, and the move primitive
   carries it (Mf-g0ut).** `marker_paths` is the ONE owner of which `_bundle`
   fields are storage-relative paths, and `move_service.apply_rows` is its one
   caller, so every door that moves a folder - a rename, a filing, a split
   hoist, an archive extract, and an undo's fold-back - rewrites the marker in
   the same commit as the folder/asset rows. A root that is stale anyway
   (hand-written, or written before the primitive carried it) heals ONCE on the
   READ from the project's own members: the recorded root's leaf is matched
   against the member directories, exactly one candidate must cover every
   member, and otherwise the answer stays the en dash. There is no migration, no
   stored `Project.root` column, no background repair and no GET write.

## Consequences

* **A marker written before this change renders a nested tree immediately.** No
  re-adopt, no migration, no write, and the marker stays byte-identical across
  the GET - which also means the tree can never go stale in a way a rescan does
  not fix.
* **One bounded walk per project-page open.** `MAX_SCAN_ENTRIES` bounds it and
  `truncated` reports a partial answer; a pathological folder costs a bounded
  page open, not an unbounded one. The walk is the same one the review queue pays
  per row, so the app's worst case per page open is a value it already accepts.
* **A node's `members` is a SUBTREE count, so a collapsed header is honest.**
  Own bucket plus every descendant's - the same shape as the engine's `models` -
  so a header that is collapsed still states everything held inside the node.
  The roll-up is safe and `sum(top-level members) + root_members` is the held
  model assets under the root because `attribute_tree` puts each member in
  exactly ONE bucket, its deepest declared ancestor; summing every depth would
  count a member once more per ancestor above it, which is why nothing does.
  The buckets are attributed by one pure function rather than derived on each of
  the two surfaces.
* **The route's answer is wider, so its body is wider.** Five assertions that
  compared the whole body to the three drift keys were re-pointed, and the
  statement pins (3 / 2 / 2 / 3) did not move - the tree is built from rows the
  route already read.
* **The statement pins move with the heal (Mf-g0ut).** A healthy `known` read is
  still 3 (the auth lookup, the project row, one prefix SELECT) and
  `not_applicable` / identity-key `unknown` is still 2; a HEALED root is 5 (the
  stale-root prefix SELECT, the membership SELECT the heal needs, then the prefix
  SELECT at the healed root) and a stale root the heal cannot name is 4 - the two
  SELECTs and no third. The members read is lazy, so a healthy read never pays
  for it.
* **Two same-named candidates and one outside member keep the en dash** - the
  accepted cost of the strict one-candidate rule, and the conservative direction:
  the page names no tree rather than serving one folder's tree for a project that
  also holds files elsewhere. There is never a false zero.
* **Two surfaces share one fixture.** `tests/fixtures/project_groups/tree.json`
  is generated by the API suite from its own `members` list and read raw by the
  web suite (`curiarium/web/src/lib/projectGroups.test.ts`), so the server's
  per-node counts and the page's buckets cannot drift apart.

## Alternatives considered

* **Persist the tree into `_bundle.groups` on create/adopt.** Rejected in
  decision 2: it leaves every existing marker flat forever, needs a write on a
  read path or a re-adopt per project, and widens a six-key marker the drift
  subtraction reads.
* **A second route, `GET /project/{id}/contents`.** Rejected: a second answer to
  the same question about the same folder, a second request for a page that
  always asks both, a second statement pin, and a route-matrix move for no new
  capability.
* **A count derived ON EACH SURFACE, instead of one pure function.** Rejected,
  and the alternative this slot used to hold is what actually SHIPPED: `members`
  IS a served subtree count beside the engine's `models`. A second derivation is
  a second rule that can disagree with the first, so `attribute_tree` is the
  only one. The old worry - a subtree count showing a member twice - is
  answered twice over: each member is attributed to exactly ONE node, and
  consumers sum only the TOP level. The page does not sum the roll-up at all -
  its per-group counts come from one bucket per member - while a collapsed
  header states the served roll-up.
* **Attribute by suffix/prefix alone, ignoring declared nodes.** Rejected: a
  member's home is a node of the measured tree, and the deepest declared ancestor
  is the only rule that makes `Core` and `Core/Accessories` sum correctly.
* **A stored `Project.root` column, a background heal, or a migration.** Rejected
  for the same reason: the root is already a property of the marker the doors
  write, the move primitive can carry it in the same commit as every other row,
  and the read can heal one stale marker from the project's own members. A
  column would be a second record to keep in step, a background job would be a
  write nobody reviewed, and a migration would rewrite rows to say what the
  mover can say going forward.

## Rollback

Revert the commit. There is no migration, no stored state and no new dependency:
the four response fields disappear from `ProjectDriftOut`, the marker is
untouched (the move primitive simply stops rewriting it, and a stale marker
stops healing), and the project page falls back to the flat file-kind sections.
The one fixture and the two regenerated OpenAPI files revert with it.
