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
submit was never reached. As of that first pass both create-project planners
emitted `creates: 0 if existing else 1` beside an explicit `projects: []`, so the
check could only ever be true in the wrong direction - true of a create that will
create, and read as "nothing here". That reading of the payload belongs to that
pass, not to this one: the payload was amended on the second pass, below.

Two more silences came from the same shape: `regenerate-thumbs` with
`members: 0` had its zero sentence owned by the label builder, and the
`variant="one-click"` door had no branch at all for a plan with nothing to do,
so it rendered nothing rather than the reason the plan carried. In every case the
round trip was spent and its answer rendered by nobody.

A second plan gate, asked what the review would READ once the button rendered,
found that the payload itself was the deeper defect. `createActionLabel` reads
`review.projects[0]?.name`, which was empty in this payload, so even once the
button rendered it would read "Create a project from N files" where it could
have named the project the operator was about to make. The hole had two halves:
a plan that never named its project, and a label that filled the silence from the
door's submit param. Only the first is a server question, and only the first has
one answer.

The owner's ruling, condensed:

> `createActionLabel` reads `review.projects[0]?.name`, which is empty here, so
> even once the button renders it would read 'Create a project from N files'
> instead of naming the project. Make the API emit the one project it will
> create (`{name, root, members}`) for `create-project`, so the label, the review
> and the done-line all read the same name - one source, not a fallback chain.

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

### The create's name has one source

**A create-project plan names the one project it will make, in the plan itself.**
`projects` carries the single project a create will create, as
`{name, root, members}`; it is `[]` when the create dedupes against an existing
project, and in that case the name is `existing_project_name`. Each terminal
state therefore has exactly one field behind it, and the two are never both
read.

Both planners in `api/operations_service.py` - the directory mode
`_plan_create_project` and the bundle mode `_plan_create_project_from_bundle` -
emit the identical expression:

```ts
"projects": [] if existing else [{"name": name, "root": key, "members": count}],
```

The key is written explicitly in all four (mode x case) combinations, the
directory and the bundle planner each with and without an existing project, so
`plan_digest` moved exactly once - now - and never moves again when only one
branch would have started emitting it. A digest that moves twice costs the
operator two stale-plan refusals for one change; this one costs one.

**Readers take the name from the plan alone. A door's submit param is not a
source.** `createActionLabel(review)` lost its `params` argument and its
submitted-name branch: the name is `review.projects[0]?.name` and the count is
always `review.members`. `extractActionLabel`, `extractDoneLine` and
`doneLine`'s create-project arm dropped their now-unreachable
`existing_project_name` legs, with the result-name-first precedence unchanged;
`planOutcome` branches on `creates` before any name is read, which is why the
name a review prints and the name a done-line prints cannot diverge.

The retired fallback chain, quoted exactly as it stood in the first pass of this
ticket, in `operationView.ts`:

```ts
export function createActionLabel(
  review: OperationReview,
  params: Record<string, unknown> = {},
): string {
  // The plan's own name wins when a server ever sends one; the door's submit
  // param is the only name a create-project review carries today. The COUNT is
  // always the review's measurement, never a param's.
  const planned = (review.projects[0]?.name ?? "").trim();
  const submitted = typeof params.name === "string" ? params.name.trim() : "";
  const name = planned !== "" ? planned : submitted;
  const subject = name ? `'${name}'` : "a project";
  if (review.members > 0) return `Create ${subject} from ${fileCount(review.members)}`;
  return `Create ${subject}`;
}
```

That chain was tried in the first pass, and a plan gate recommended it before
withdrawing it as the very thing that let the hole survive. **A chain of two
sources is what did the damage**: the plan side was empty here, so the param
filled in, and the button looked right while the review and the done-line
disagreed about a name neither of them had been given. A reader returning to
this file should not reintroduce it. One source, or none.

## Consequences

* A new door must resolve its plan through `planOutcome`; a new workflow is an
  action by default, so it can never be silent.
* A fixture for a create-project plan that populates `projects` is the wire shape
  for a create that will create. The reverse is the fabrication: a fixture that
  claims `projects: []` beside `creates: 1` describes a plan whose button would
  have to name a project the payload never carried. The rule the guard states is
  unchanged - every workflow's wire-shape plan must render a button or a reason -
  but its create-project row now carries the payload, and every row pins the
  visible outcome to a HARDCODED literal - the button's `textContent`, the
  reason's `textContent`, the door's `href` - rather than to whatever
  `actionLabel` happens to return. An expectation computed from the source under
  test would agree with a broken source, which is the defect that let the
  original silence ship.
* The guard's third clause is the witness the rule needs, and it is a witness
  about WORDS, not about a missing button. `OperationPanel.test.tsx` renders a
  create-project plan in the PRE-amendment shape - `creates: 1`, `members: 3`,
  `projects: []` - with the door's real params (`{name: "Moai statue", bundle:
  {}}`) and requires the button to read `Create a project from 3 files`. That
  clause is red on `fe3532e7` by construction: the pre-amendment tree rendered
  the button, worded `Create 'Moai statue' from 3 files`, because its label read
  the param. A button that names a project the plan never carried is the failure
  this clause pins, and it is a quieter failure than an absent button.
* `operationView.test.ts` carries the matching type-side lock: a
  `@ts-expect-error` on a two-argument `createActionLabel` call, so a
  reintroduced second source fails `tsc` as well as the DOM.
* The label, the review and the done-line now read one name, and it is the name
  the plan will write, so a create can no longer be promised under one project's
  name and recorded under another.
* A create-project review now prints a `1 project` fact chip. That is the new
  payload arriving in the review, not a bug: `reviewFacts` and `factKinds` are
  index-matched - one owns which lines exist, the other what each one is called -
  and both already handled a `projects` fact, so neither was edited.
  **Never edit one without the other**, or every fact after it takes the wrong
  name.
* `plan_digest` changed, so an operation planned before this deploy and submitted
  after it answers `409 STALE_PLAN_...` once. Honest and once only: the plan the
  operator read named no project, and the run would have named one.
* The reason renderer is the only place a "nothing" sentence is written, so two
  doors cannot paraphrase the same zero differently.
* `actionLabel` now answers only for work that will happen. The zero sentences
  the thumbnail workflow used to own moved to `planOutcome`, which is where the
  mode-specific reason is chosen.
* A one-click door with nothing to do states its reason and its project door
  instead of rendering nothing at all.
