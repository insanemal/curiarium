# 0015. A create is one queue with no direct write path

**Status:** Accepted

**Accepted:** 2026-12-02

**Implementation:** ticket `Mf-a7q2` (the detection create door deleted; the
confirmed row becomes a `create-project` plan). The web half of the same ticket
sends the confirmation it used to POST and renders the review it gets back.

**Amends:** [ADR 0010](0010-vendor-bundle-detection.md) Decision 20 (a confirmed
row is created by `POST /bundles/create`) and its audit decision: the door and
its `bundle.create` action are deleted. Every decision about what a row IS, what
a shape MEANS and who a member of a bundle is stands unchanged - the read half
that decides them moved, verbatim, into `bundle_service.resolve_create`.

**Implements:** [ADR 0011](0011-review-is-a-destination-for-work-queues.md)'s
"every write is a reviewed operation" for the last door that was not one. After
this record there is exactly one write path for a create: a plan the operator
reads, a submit, and a run.

## Context

The detection queue's confirm button was the only create in the app that did not
go through the operations ledger. It POSTed a batch of confirmed rows to
`POST /bundles/create`, which recomputed the report, resolved each row and wrote
one project per item in a loop, answering a per-item `created`/`skipped`/
`blocked`/`failed` dictionary nobody could see before it ran.

Every other write had already become an operation: the two ingest doors
(`import-link`, `import-zip`), the archive doors (`extract`, `extract-and-create`),
the scan, the split, the adopt and the enrich. Each of them deleted its route
rather than keeping a shim, for the reason this record had to answer for the last
one:

* **A review is only a review if it is the same code the run executes.** A door
  that resolves its own member set can disagree with the plan panel about who is
  in the product, because the two are two implementations of one question. The
  ledger already has the mechanism that makes them one: the plan's steps are the
  run's steps, and `submit` recomputes the plan and refuses a digest that moved.
* **A refusal discovered mid-batch is not a refusal, it is a partial success.**
  The door answered `failed` per item *after* running the items before it, so the
  reason arrived attached to a batch that had already written projects. A DB
  readiness block, an unmet auto gate, an unoffered shape and a shape that needs
  arranging are all facts about the row and the disk: they are knowable at review
  time, and the operator is entitled to read them before anything is written.
* **A direct door has no record.** `bundle.create` was invented to give the door
  one, which is the shape of a compensating control: the ledger's own
  `operation.submit`/`operation.done` pair, attributed to the submitting user,
  with the steps and their results, is the record every other write already has.

## Decision

`POST /bundles/create` is deleted, with `bundle_service.create_bundles` /
`_create_one` / `_result`, the five wire models (`BundleCreateItemIn`,
`BundleCreateRequest`, `BundleCreateItemOut`, `BundleCreateResponse`,
`BundleCoverChoiceIn`), the `permissions.ROUTE_PERMISSIONS` row and the
`bundle.create` audit action. The route matrix reads 98 routes and `audit.ACTIONS`
holds 57 strings, both asserted.

A confirmed row is `create-project`'s `bundle` param:

```
POST /operations/plan
{"workflow": "create-project", "target": "<key>",
 "params": {"name": "...", "bundle": {"shape": ..., "exclude_groups": [...],
            "auto": false, "cover": {...}, "metadata": {...}}}}
```

The planner's param surface is exactly `{name, bundle}` and `bundle`'s is exactly
the row's own fields (`shape`, `name_only`, `exclude_groups`, `auto`, `cover`,
`metadata`); an unknown key on either is a 400, because a parameter the planner
never reads must not join the reviewed digest. No `bundle` means the DIRECTORY
mode, which is the original `create-project` body unchanged.

The three consequences this record exists to state:

**1. A create costs two walks, and that is the price of a review.** The plan
walks storage once (`bundle_service.bundle_lookup`: the row, the engine's
candidate and the report-wide one-owner map, from ONE scan) and resolves the
members. `submit` then RECOMPUTES the plan - the ledger's whole safety property,
since a plan whose steps no longer match the library must not run - which walks a
second time. The old door walked once per request. The second walk is not waste
that could be cached away: a cache keyed on anything but the disk is exactly the
stale-plan failure the recompute exists to catch, and a bundle walk is bounded by
`MAX_SCAN_ENTRIES` and reads at most three small documents per candidate. The
cost is paid per CLICK, not per row: one confirmation is one plan and one run,
whether the row is four files or four hundred.

**2. The name-collision answer moved from `skipped` to a failed step, with the
plan answering up front.** The door answered `skipped`/`project name already
exists` when the primitive's insert raised a 409 (and `already_created` when the
dedupe answered). A run now executes the plan's own dedupe identity, so:
`resolve_create` carries the `Dedupe` the door held, the create step passes it to
the one write, and a re-click is still `already_created` - but the PLAN already
asked `project_create_service.find_existing_project(session, key=key,
name=resolution.name)`, so the review says `creates: 0` with the existing
project's id and name BEFORE the operator submits. What is left is the genuine
race: `_clean_name` runs before the NOCASE name index, so a typed name that
cleans to an existing one can still reach the insert. That is now a FAILED STEP
with the primitive's own 409 sentence, not a `skipped` item among successes - the
operation did not do what it was approved to do, and the ledger says so instead of
reporting a tidy skip. The web half reads the failure from the step it already
renders; nothing about the outcome is hidden, and no silence was traded for it.

**3. The door was deleted rather than shimmed, on purpose.** A shim - a thin
route translating the old body into a plan and submitting it - would have kept
three things alive that this ticket exists to kill: two spellings of the level
(a route row and the workflow's), two audit stories (the shim's `submit` plus a
route action), and a second place for a client to believe a create lives. It
would also have made the plan review OPTIONAL: a caller posting the old body
skipped the review entirely, which is the property ADR 0011 bought and this
record spends. The rule the fork has now applied seven times is the same: **a
deleted door is deleted, and its capability moves to the workflow that reviews
it.**

The read half is MOVED, not rewritten. `bundle_service.resolve_create(session,
item, lookup, *, asset_index=None) -> CreateResolution` performs the same reads in
the same order - the unknown-bundle guard, the auto gate, the metadata map, the
cover request, the archive guard, the offered-shape check, the needs-arrange
guard, the exclusion validation, the name default, the marker (operator block
included), the registered set, the ownership expression, the prefix filter, the
one-owner map, the member rule, the three cover branches, the belt and the group
marker - and returns each final value as a field, with every old `_result(...,
reason=X)` becoming `CreateResolution(refusal=X)`. The member set a click attaches
is therefore byte-identical to the door's, which is pinned by
`tests/test_bundle_service.py`'s re-pointed cases and by
`tests/test_create_project_bundle_plan.py`'s plan-versus-resolution equality.

`row_for_key` was lifted into `bundle_service.bundle_lookup(key)` (row, candidate
and claims from ONE walk) with `row_for_key` left a thin wrapper, so the split
planner and its witness are untouched.

## Consequences

* One `bundle.create` audit action and one route permission row disappear; a
  create's record is `operation.submit` (and the run's `operation.done` /
  `operation.failed`), and the per-item detail the old event carried - the shape,
  the auto band, the cover decision, the accepted fields, the excluded groups -
  lives on the project's `_bundle` marker, which is where a reader looks to tell
  what created a project rather than who asked.
* A create can be queued, cancelled, resumed and undone like any other
  operation, and it serialises against overlapping paths through the ledger's own
  locks instead of by convention.
* The plan is a dry run, so a row that cannot be created answers 409 with the
  create's own sentence at review time - and a client that only wants to know
  whether a row is creatable asks the report, which was always the cheaper read.
* `create_project`'s exclusion prefix now carries the trailing slash
  `_exclusion_prefixes` already stated, so a FILE named like an excluded group
  (`Inbox/foreign.stl` beside `Inbox/foreign/`) is not swallowed by the group's
  prefix. The two exclusions now agree, which is what let the plan hand
  `groups`/`excluded_groups` to the verb and still write the byte-identical
  marker block the resolution decided.
* The two machine scans left (the post-extract re-kick in `lib/scanSettle.ts` and
  the per-card Re-scan in `useAssetActions.ts`) owe no review UI: each is a
  follow-up to an operation the operator already confirmed.
