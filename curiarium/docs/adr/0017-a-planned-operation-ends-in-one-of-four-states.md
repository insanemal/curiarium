# 0017. A planned operation ends in one of four states

**Status:** Accepted

**Accepted:** 2026-12-07

**Implementation:** ticket `Mf-jgza`

**Completes:** [ADR 0015](0015-review-is-one-queue-with-no-direct-write-path.md), the
one queue every create goes through, on the surface from
[ADR 0011](0011-review-is-a-destination-for-work-queues.md).

## Context

The owner reported that both create-project doors - `/review/bundles` -> Vault ->
"Create project", and the guided "Import project" flow - rendered a plan's
narration with no action button and no reason. Reproduction showed nothing had
failed: `POST /api/operations/plan` answered 200 with `creates: 1, projects: []`,
no 4xx, no submit-failure. The client read `review.projects.length === 0` for
create-project and suppressed the action for every create-project plan, so the
submit was never reached. The create-project planners never populate `projects`
(they send `creates: 0 if existing else 1` and an explicit `projects: []`), so
the check could only ever be true in the wrong direction.

Two more silences came from the same shape: `regenerate-thumbs` with
`members: 0` had its zero sentence owned by the label builder, and the
`variant="one-click"` door had no branch at all for a plan with nothing to do,
so it rendered nothing rather than the reason the plan carried. In every case the
round trip was spent and its answer rendered by nobody.

## Decision

**A door that has spent a round trip computing a plan ends in exactly one of four
states:**

1. **Queued** - the action was pressed and a row exists.
2. **Refused with the server's sentence** - the plan or the submit failed, and
   the server's words are shown verbatim.
3. **Nothing to do, with a reason AND a door to what can act** - the existing
   project's own page, never the create action, because `project_create_service`
   answers `already_created` on a dedupe hit and writes nothing. "Nothing to do"
   is not a dead end.
4. **Error** - the client's own failure, carried by the same alert path as (2).

Silence is made unrepresentable rather than merely repaired in the two places it
was observed:

* `planOutcome()` in `ui/operations/operationView.ts` returns the discriminated
  union `PlanOutcome` (`action` with a label, or `nothing` with a reason and an
  optional project id). It is the one entry point every door resolves its plan
  through.
* `OperationReview` takes `ReviewAction` - that union plus `{ kind: "host" }`
  for the read-only "What will happen" dialog whose banner owns the action - so
  a review with neither a button nor a reason no longer compiles.
* ONE renderer, `ui/operations/NoActionReason.tsx`, writes
  `data-<prefix>-no-action-reason` and `data-<prefix>-no-action-door`. Both the
  shared review and the one-click door render it, so the server's sentence is
  written once.

`creates === 0` is deliberately **not** a nothing signal. Adopt, extract,
library-scan, enrich and the thumbnail fill all carry it while having real work
to do, so only the two workflows whose create IS the work read it that way. The
default arm of `planOutcome` is an action, so a workflow this client has never
heard of can be badly worded but never silent.

The freestanding `data-<prefix>-existing` span is retired. It printed
"the project already exists, so there is nothing to create" above an adopt door's
own real action (adopt always has an existing project) - a create-specific
sentence that was wrong for the one workflow that always carried it. The truthful
place for that sentence is the `nothing` outcome, which only the workflows with
nothing to do reach.

## Consequences

* A new door must resolve its plan through `planOutcome`; a new workflow is an
  action by default, so it can never be silent.
* A test fixture for a create-project plan that populates `projects` is a
  fabrication, and the structural guard test in `OperationPanel.test.tsx` catches
  it: every workflow's wire-shape plan must render a button or a reason.
* The reason renderer is the only place a "nothing" sentence is written, so two
  doors cannot paraphrase the same zero differently.
* `actionLabel` now answers only for work that will happen. The zero sentences
  the thumbnail workflow used to own moved to `planOutcome`, which is where the
  mode-specific reason is chosen.
* A one-click door with nothing to do states its reason and its project door
  instead of rendering nothing at all.
