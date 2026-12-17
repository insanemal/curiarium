// The operations ledger: server-computed plans, one shared queue, a server-side
// runner. Field names are the server's snake_case verbatim - the payloads are
// served straight from the API.
//
// The server computes every plan. A client cannot invent a step list: planning
// answers a `plan_id` the server issued, and submitting sends that id back with
// an idempotency key and nothing else. The queue is ONE shared queue attributed
// to the submitting user, not a queue per user, so two operations over the same
// paths serialise instead of racing; the runner that drains it lives on the
// server. The client therefore polls `getOperation` for progress and never
// invents a step or a status of its own - the row is the record of the intent,
// and the steps on it are what the runner actually did.
//
// A `split-and-create` review carries both halves of its intent - `move_list`
// (the hoists) and `projects` (the creates) - because the operator approves both
// in one action: two payloads would let a click approve half a plan.

import { authHeaders } from "../auth";
import { apiBase } from "./baseUrl";
import { UnauthorizedError, assertOk, readErrorMessage } from "./http";

/** One file or directory the plan would move. Both paths are relative to the
 *  storage root, `kind` is what the path IS on disk (`file | dir`) and `action`
 *  is WHY the move exists (`hoist | move | file-archive | rename`). */
export type OperationMove = {
  source: string;
  target: string;
  kind: string;
  action: string;
};

/** One project the plan would create, with its name, the root it would be moved
 *  under, and the members it would hold. A create-project plan carries the one
 *  project it would make; a split-and-create plan carries one per subfolder. */
export type OperationProject = {
  name: string;
  root: string;
  members: number;
};

/** One group inside the target, and how many of its files are model-bearing. */
export type OperationGroup = {
  name: string;
  members: number;
  models: number;
};

/** The cover a created project would get, and why that one was chosen.
 *  `asset_id`/`rel_path` are set exactly when the server found a face to set. */
export type OperationCover = {
  asset_id: string | null;
  rel_path: string | null;
  reason: string;
};

/** One group of files the plan would leave out, and the server's own reason -
 *  rendered verbatim, because the client did not decide the exclusion. Identical
 *  reasons are ONE entry: `count` is how many rows the group holds and `paths`
 *  names every one of them, while `path` is the group's first path and `reason`
 *  is the path-free reason the whole group shares. The server guarantees
 *  `count === paths.length`, singletons included. Both keys are OPTIONAL because
 *  a client built against an older API receives neither, and a missing `count`
 *  reads as one row - never as zero. */
export type OperationExcluded = {
  path: string;
  reason: string;
  count?: number;
  paths?: string[];
};

/** One member of an archive the plan read: its path, its bytes, and the
 *  server's `junk` verdict. These are the rows the deleted
 *  `GET /import/archive/entries` listing served, in the same order, so an entry
 *  picker can tick members by size and disable the ones the extractor will not
 *  register. */
export type OperationEntry = {
  path: string;
  size: number;
  junk: boolean;
};

/** The placement half of a review: what the Curator's cached answer says about
 *  moving these rows under their maker and site folders.
 *
 *  OPTIONAL on the review, like `by_role`/`entries`, because a client built
 *  against an older API must still be able to read one. `sentence` is the
 *  server's own summary and is rendered verbatim - the client never assembles
 *  it; `nothing_reason` is the reason a plan that moves nothing has nothing to
 *  do, and is null whenever there is work to approve. */
export type OperationPlacement = {
  moves: number;
  stays: number;
  refused: number;
  /** How many cached rows are not placement candidates at all - a member of a
   *  bundle's own tree, the import area, a container rule row, an archive. That
   *  is a third fact beside `refused` and `stays`, not a synonym for either: the
   *  row was never a question. Optional for the same reason as `by_role`: a
   *  client built against an older API sends neither the key nor a placement,
   *  and a missing count reads as no not-candidate rows, never as a fabricated
   *  number. */
  not_candidates?: number;
  folders: string[];
  sentence: string;
  nothing_reason: string | null;
  stay: { path: string; reason: string }[];
  /** The rows behind an UNCONFIRMED maker, sorted by path: rows REFUSED for it
   *  (`disposition: "refused"`, `note: ""`) and rows LIFTED TO THE TOP LEVEL
   *  out of the import area (`disposition: "top-level"`, `note` = the server's
   *  sentence asking the operator to confirm the maker and run the move again so
   *  it lands under them). Not every refused row
   *  has a maker - collisions, unreadables and archives carry no entry here.
   *  `disposition` and `note` are OPTIONAL because a client built against an
   *  older API receives neither, and a missing disposition reads as `refused`. */
  unconfirmed: {
    path: string;
    name: string;
    href: string;
    disposition?: string;
    note?: string;
  }[];
  archive_reads: { read: number; cached: number };
};

/** The rebuild half of a review: what a whole-library re-derivation would do.
 *
 *  OPTIONAL on the review, like `placement`/`by_role`, because a client built
 *  against an older API must still be able to read one. `sentence` is the
 *  server's own summary and is rendered VERBATIM above the one confirm button -
 *  the client never assembles it, so the sentence cannot promise a different run
 *  than the one the operator queues; `nothing_reason` is non-null exactly when
 *  there is no work to approve. The counts are the same decisions the operation
 *  executes, so a preview and a run cannot disagree.
 *
 *  `sum(by_tier.values()) === keep_makers`, and `keep` is `keep_makers +
 *  keep_systems`: the tiers are the evidence that admitted each surviving maker.
 *  `skipped_pointed_at` counts rows aimed at a `system.maker_id` and
 *  `skipped_uncovered` the rows whose evidence no tier could cover - neither is a
 *  keep, and neither is touched. */
export type OperationRebuild = {
  clear: number;
  merge: number;
  create: number;
  updated: number;
  keep: number;
  keep_makers: number;
  keep_systems: number;
  by_tier: Record<string, number>;
  skipped_pointed_at: number;
  skipped_uncovered: number;
  sentence: string;
  nothing_reason: string | null;
};

/** Everything the operator approves in one action. The counts are the plan's;
 *  `move_list` is the moves half and `projects` the creates half, so a
 *  split-and-create review is one payload naming both. A create-project review
 *  names the one project it would make in `projects`, and `[]` when it dedupes. */
export type OperationReview = {
  workflow: string;
  target: string;
  moves: number;
  creates: number;
  adopts: number;
  deletes: number;
  members: number;
  groups: OperationGroup[];
  /** The census of the members a plan would add: one key per scan role
   *  (model/image/text/archive/other, zeros included), so
   *  `sum(by_role.values()) === members` and the mix reads without counting
   *  rows. Optional because the server sends it for every plan but a client
   *  built against an older API must still be able to read a review: a missing
   *  census reads as no census, never as five fabricated zeros. */
  by_role?: Record<string, number>;
  /** The archive's own listing, for the two extract workflows only. Optional
   *  for the same reason as `by_role`: a client built against an older API must
   *  still read a review, and a missing listing reads as no listing, never as
   *  an empty archive. */
  entries?: OperationEntry[];
  cover: OperationCover | null;
  excluded: OperationExcluded[];
  existing_project_id: string | null;
  existing_project_name: string | null;
  move_list: OperationMove[];
  /** The projects the plan would make. A create-project plan names the one
   *  project it would create (name, root and member count), so its action can
   *  read the plan alone; `[]` when the create dedupes onto an existing project.
   *  A split-and-create plan names one per subfolder. */
  projects: OperationProject[];
  /** The placement half, for the one workflow that moves rows under their
   *  makers. Optional for the same reason as `by_role`: an older API sends no
   *  placement, which reads as no placement, never as a plan that moves nothing. */
  placement?: OperationPlacement;
  /** The rebuild half, for the one whole-library re-derivation workflow. Optional
   *  for the same reason as `placement`: an older API sends no rebuild, which
   *  reads as no rebuild, never as a plan that would change nothing. */
  rebuild?: OperationRebuild;
};

/** One step of the plan as the server names it. `summary` is the server's own
 *  sentence: two renderings of one step would drift, so the client shows this. */
export type OperationPlanStep = {
  index: number;
  op: string;
  summary: string;
};

/** A plan the server computed and will recompute at submit. `plan_id` is the
 *  whole check: a library that moved since this was issued refuses the submit
 *  rather than running something nobody reviewed. */
export type OperationPlan = {
  plan_id: string;
  workflow: string;
  target: string;
  steps: OperationPlanStep[];
  review: OperationReview;
};

/** One step's outcome on the ledger. `result` is the step's own report as the
 *  server wrote it (untrusted, shape per `op`), and `error` is set exactly when
 *  the step failed - the pair is what says a step ran, not a status guess. */
export type OperationStep = {
  index: number;
  op: string;
  status: string;
  result: Record<string, unknown> | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
};

/** One operation row: the durable record of an intent, plus the steps the
 *  runner wrote against it. `undo_state` and `superseded_by` are the server's
 *  own answer about whether an undo is still meaningful - a superseded operation
 *  is one a later operation already changed the same paths after.
 *
 *  `acknowledged_at`/`acknowledged_by` are the server's record of an operator
 *  having SEEN a failure: the acknowledgement is a fact about the row, not a
 *  deletion, so `status`, `error` and the steps stay exactly as the runner wrote
 *  them. Both keys are OPTIONAL because a client built against an older API
 *  receives neither, and a missing acknowledgement reads as not acknowledged -
 *  never as one. `acknowledged_by` is null when the acknowledging session had no
 *  account to name (an auth-disabled instance), so a caller must tolerate it. */
export type Operation = {
  id: string;
  workflow: string;
  target: string;
  status: string;
  submitted_by: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  undo_state: string;
  superseded_by: string | null;
  acknowledged_at?: string | null;
  acknowledged_by?: string | null;
  steps: OperationStep[];
};

/** The verdict of an undo. `moves` counts the moves that were folded back (null
 *  when the workflow has no move ledger) and `projects_removed` names only the
 *  projects the undo itself deleted, so a caller never reads the response as
 *  "the whole thing was erased". */
export type OperationUndo = {
  operation_id: string;
  undone: boolean;
  project_id: string | null;
  project_name: string | null;
  moves: number | null;
  projects_removed: string[] | null;
  /** An `adopt` undo answers the project it restored and how many memberships
   *  it took back; the other workflows leave it null, and an older server omits
   *  the key entirely - both read as "not measured", never as zero. */
  members_removed?: number | null;
  /** The asset rows an `import-link` or `import-zip` undo removed. */
  assets_removed?: number | null;
  /** The mirrored folder rows an `import-zip` undo removed. */
  folders_removed?: number | null;
  /** The entries an `import-zip` run itself could not write, echoed back so the
   *  operator's retry list survives the undo. */
  entries_failed?: string[] | null;
  /** Whether an `attach-project` undo left or removed the project it targeted. */
  project_removed?: boolean | null;
  /** The `extract` undo's sentence saying the extracted files stay. */
  payload_residue?: string | null;
  /** The enrichment-cache records an `enrich` undo dropped. */
  records_dropped?: number | null;
  /** The enrichment-cache records an `enrich` undo kept because a later enrich
   *  had replaced them. */
  records_kept?: number | null;
  /** How many vocabulary rows a `vocabulary-rebuild` undo restored. Null for every
   *  other workflow's undo, and absent from an older server's answer - both read
   *  as "not measured", never as zero. */
  restored?: number | null;
  /** The vocabulary rows a `vocabulary-rebuild` undo could NOT restore, each with
   *  the server's own reason (a name another row has taken since the rebuild).
   *  Null or absent reads as no refusals, so the answer's own sentence stays the
   *  one line until the server names one. */
  skipped?: { id: number; reason: string }[] | null;
};

/** The verdict of a bulk acknowledge: the ids the server stamped, the ids that
 *  were already acknowledged (one fact, never a second audit row) and the ids it
 *  skipped (a row that is still running, or an id it holds no row for). All
 *  three are the server's own answer, so a caller reads which happened off the
 *  lists rather than inferring it from the request it sent. */
export type OperationAcknowledged = {
  acknowledged: string[];
  already_acknowledged: string[];
  skipped: string[];
};

/** What the workflow WOULD do: a dry run the server computes and writes nothing
 *  for. It answers the `plan_id` the submit needs, so the plan is fetched here
 *  and never assembled client-side. */
export async function planOperation(input: {
  workflow: string;
  target: string;
  params?: Record<string, unknown>;
}): Promise<OperationPlan> {
  const res = await fetch(`${apiBase()}/operations/plan`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      workflow: input.workflow,
      target: input.target,
      params: input.params ?? {},
    }),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to plan the operation"));
  }
  return res.json();
}

/** Queues the plan the operator reviewed. The client cannot invent a step list:
 *  the `plan_id` is server-issued, and one idempotency key belongs to one intent
 *  - a replay of the same key answers the same operation rather than queueing a
 *  second one. The server recomputes the plan at submit, so a stale `plan_id`
 *  is refused (409) instead of running something nobody read. */
export async function submitOperation(input: {
  planId: string;
  idempotencyKey: string;
}): Promise<Operation> {
  const res = await fetch(`${apiBase()}/operations`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ plan_id: input.planId, idempotency_key: input.idempotencyKey }),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to submit the operation"));
  }
  return res.json();
}

/** Reads one operation with its steps. A READ: the runner owns the row, and
 *  polling this is the only way the client learns progress - it never derives a
 *  status the server did not write. */
export async function getOperation(operationId: string): Promise<Operation> {
  const res = await fetch(`${apiBase()}/operations/${encodeURIComponent(operationId)}`, {
    headers: authHeaders(),
  });
  assertOk(res, "Failed to read the operation");
  return res.json();
}

/** Pages the ledger, newest first. Every filter is the server's own (`workflow`,
 *  `state`, `target`, `submitted_by`, `acknowledged`, and a `limit`/`offset`
 *  page), so "the latest scan operation" or "the operation for THIS target" is
 *  one query rather than a client scan of a truncated page. A READ like
 *  `getOperation`, and the same rule applies: the rows are what the runner
 *  wrote, so a caller reads a status off them rather than inventing one.
 *
 *  `acknowledged` is the server's `false | true | both`: the chip asks `false`
 *  because it counts work nobody has seen yet, and the queue asks `both` so an
 *  acknowledged failure stays on screen marked with when and by whom. ABSENT is
 *  `both` on the server, so a caller that names no filter never loses a row.
 *
 *  An empty filter is an ABSENT filter (see the two helpers below); `target` is
 *  the one field where `""` is a value. */
export async function listOperations(
  input: {
    workflow?: string;
    state?: string;
    target?: string;
    submitted_by?: string;
    acknowledged?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<Operation[]> {
  const qs = new URLSearchParams();
  setVocabularyFilter(qs, "workflow", input.workflow);
  setVocabularyFilter(qs, "state", input.state);
  setVocabularyFilter(qs, "submitted_by", input.submitted_by);
  setVocabularyFilter(qs, "acknowledged", input.acknowledged);
  setRootedFilter(qs, "target", input.target);
  if (input.limit != null) qs.set("limit", String(input.limit));
  if (input.offset != null) qs.set("offset", String(input.offset));
  const query = qs.toString();
  const res = await fetch(`${apiBase()}/operations${query ? `?${query}` : ""}`, {
    headers: authHeaders(),
  });
  assertOk(res, "Failed to load operations");
  return res.json();
}

/** One query field where `""` means "no filter". The queue's own default filters
 *  are `{state: "", workflow: "", submitted_by: "", acknowledged: "both"}`, so
 *  sending an empty value asks the server for a state, a workflow, a submitter
 *  or an acknowledgement the server does not know - an empty page over a
 *  healthy endpoint. `null`/`undefined` are the same absence. A new filter calls
 *  THIS one unless its `""` is a legal value. */
function setVocabularyFilter(qs: URLSearchParams, key: string, value?: string | null): void {
  if (value != null && value !== "") qs.set(key, value);
}

/** One query field where `""` is a VALUE: `target` is the library root, so
 *  dropping the empty string would widen the read to every target instead of
 *  narrowing it to one. `target` is the only such filter today, and a new one
 *  joins it only if its `""` names a real thing. */
function setRootedFilter(qs: URLSearchParams, key: string, value?: string | null): void {
  if (value != null) qs.set(key, value);
}

/** Folds one finished operation back. The request carries no body at all: the id
 *  in the path IS the argument, and the ledger the run wrote says what to undo.
 *  The server answers 409 with its own `detail` for every case it refuses - an
 *  already-undone or superseded operation, or one that changed nothing. */
export async function undoOperation(operationId: string): Promise<OperationUndo> {
  const res = await fetch(`${apiBase()}/operations/${encodeURIComponent(operationId)}/undo`, {
    method: "POST",
    headers: authHeaders(),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to undo the operation"));
  }
  return res.json();
}

/** Asks a queued operation to stop now and a running one to stop after the step
 *  it is in. The server's 409 sentence is shown verbatim: it refused for a reason
 *  the operator needs to read (an operation that already finished, or one that
 *  was never queued). */
export async function cancelOperation(operationId: string): Promise<Operation> {
  const res = await fetch(`${apiBase()}/operations/${encodeURIComponent(operationId)}/cancel`, {
    method: "POST",
    headers: authHeaders(),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to cancel the operation"));
  }
  return res.json();
}

/** Says an operator has seen this failure. The acknowledgement is a fact about
 *  the row, not a deletion: the row keeps its status, its error and its steps,
 *  and the server's answer is the row itself. A second acknowledgement is one
 *  fact, not two - the server answers the same row with the same stamps. The
 *  server's 409 sentence is shown verbatim: it refused because the operation is
 *  still moving, so there is nothing finished to acknowledge yet. */
export async function acknowledgeOperation(operationId: string): Promise<Operation> {
  const res = await fetch(
    `${apiBase()}/operations/${encodeURIComponent(operationId)}/acknowledge`,
    {
      method: "POST",
      headers: authHeaders(),
    },
  );
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to acknowledge the operation"));
  }
  return res.json();
}

/** Takes an acknowledgement back, so the failure counts again. The ack fact
 *  stays in the audit log either way: reversing a decision is recorded, not
 *  erased. The server's answer is the row, with both acknowledgement fields
 *  cleared. */
export async function unacknowledgeOperation(operationId: string): Promise<Operation> {
  const res = await fetch(
    `${apiBase()}/operations/${encodeURIComponent(operationId)}/unacknowledge`,
    {
      method: "POST",
      headers: authHeaders(),
    },
  );
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to unacknowledge the operation"));
  }
  return res.json();
}

/** Acknowledges several failures in one write: the ids the operator selected, or
 *  every unacknowledged failure the ledger holds (`all_failed`, capped by the
 *  same limit the chip reads). The body names exactly one of the two - the
 *  server refuses both and neither - and the answer says which ids it stamped,
 *  which were already acknowledged and which it skipped, so nothing is guessed
 *  from a 200. */
export async function acknowledgeOperations(input: {
  ids?: string[];
  all_failed?: boolean;
}): Promise<OperationAcknowledged> {
  const res = await fetch(`${apiBase()}/operations/acknowledge`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(input),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to acknowledge the operations"));
  }
  return res.json();
}
