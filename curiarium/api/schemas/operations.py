"""Operations: plans, submissions, the queue and undo (Mf-5t30).

The server computes every plan. A client sends a `workflow` and a `target` and
gets back a `plan_id`; `POST /operations` accepts that `plan_id` and an
`idempotency_key` and nothing else, so a client cannot invent a step list. Every
class is prefixed `Operation` because the OpenAPI fixtures pin bare component
refs and a generic `GroupOut` or `StepOut` would collide with a future domain.
"""

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .vocabulary import VocabularyUndoSkipOut

__all__ = [
  "OperationAcknowledgeOut",
  "OperationAcknowledgeRequest",
  "OperationCoverOut",
  "OperationEntryOut",
  "OperationExcludedOut",
  "OperationGroupOut",
  "OperationMoveOut",
  "OperationOut",
  "OperationPlacementArchiveReadsOut",
  "OperationPlacementOut",
  "OperationPlacementStayOut",
  "OperationPlacementUnconfirmedOut",
  "OperationPlanOut",
  "OperationPlanRequest",
  "OperationPlanStepOut",
  "OperationProjectOut",
  "OperationRebuildOut",
  "OperationReviewOut",
  "OperationStepOut",
  "OperationSubmitRequest",
  "OperationUndoOut",
]


class OperationGroupOut(BaseModel):
  """One first-level directory under the target, and what it holds."""

  name: str
  members: int
  models: int


class OperationCoverOut(BaseModel):
  """The cover a create would pick, and why; `asset_id` is None for no cover."""

  asset_id: Optional[str] = None
  rel_path: Optional[str] = None
  reason: str


class OperationExcludedOut(BaseModel):
  """One reason a plan leaves rows out, grouped by that reason.

  `count`/`paths` are the grouping keys: identical reasons are collapsed into one
  line, `paths` lists every row in the group and `count == len(paths)` always.
  `path` is the group's first path, so a group of one keeps `path`/`reason`
  reading exactly as before. Both keys are filled in below, so every excluded row
  on the wire carries them - including the workflows that never group.
  """

  path: str
  reason: str
  count: int = 1
  paths: List[str] = []

  @model_validator(mode="after")
  def _one_group(self) -> "OperationExcludedOut":
    if not self.paths:
      self.paths = [self.path]
    self.count = len(self.paths)
    return self


class OperationEntryOut(BaseModel):
  """One member of an archive the plan read: its path, its bytes, its verdict.

  The rows are the ones the deleted `GET /import/archive/entries` served, in the
  same order and with the same `junk` verdict (`entry_policy.is_junk_entry`), so
  the entry picker a client restores can tick members by size and can disable the
  ones the extractor will not register.
  """

  path: str
  size: int
  junk: bool


class OperationMoveOut(BaseModel):
  """One move a plan would make, both ends storage-root-relative.

  ``source``/``target`` rather than ``from``/``to`` because ``from`` is a Python
  keyword; unlike the deleted arrange model this does not alias, because the
  operations review is the only place the pair is served and the wire reads
  better naming both ends symmetrically.

  ``kind`` is what the path IS (``file``/``dir``); ``action`` is why the move
  exists (``hoist`` for a split). The client renders the line from these records
  and never from prose.
  """

  source: str
  target: str
  kind: str
  action: str


class OperationProjectOut(BaseModel):
  """One project a plan would create: its name, the path it lives at, its size.

  ``members`` is the count of files the plan would attach, after every exclusion,
  so it is the number the create step will actually write - not a folder's file
  count.
  """

  name: str
  root: str
  members: int


class OperationPlacementStayOut(BaseModel):
  """One row that stays where it is, in the Curator's own words."""

  path: str
  reason: str


class OperationPlacementUnconfirmedOut(BaseModel):
  """One row whose maker is only a suggestion, or lifted out of the import area for it.

  `unconfirmed` are the rows BEHIND the unconfirmed maker, sorted by path: rows
  REFUSED for it (disposition "refused", note "") and rows LIFTED TO THE TOP LEVEL
  with the confirm-maker note (disposition "top-level", note `confirm '<maker>' and
  re-run to file it under the maker`). It is not every refused row: collisions,
  unreadables and archives carry no maker. `href` is the server's own door to the
  queue that can confirm it, so a client renders the link the plan named instead
  of inventing one.
  """

  path: str
  name: str
  href: str
  disposition: str = "refused"
  note: str = ""


class OperationPlacementArchiveReadsOut(BaseModel):
  """What the plan READ to answer: always zero bytes, and the rows it read from cache.

  A placement plan acts on what a Curator pass already measured. The two counters
  are served so "this plan opened nothing" is a fact on the wire rather than a
  promise in a comment.
  """

  read: int = 0
  cached: int = 0


class OperationPlacementOut(BaseModel):
  """The placement half of a review: what moving these rows would do, and why.

  `moves`/`stays`/`refused` are COUNTS and `stay`/`unconfirmed` are the rows
  behind two of them; `unconfirmed` are the unconfirmed-maker rows behind `refused`
  and the top-level lifts, sorted by path; `sentence` is the server's summary,
  rendered verbatim, and `nothing_reason` is non-null exactly when there is no work
  to approve - a plan that cannot say why it moves nothing must not be served as an
  empty one.
  `folders` is the set of destination folders the moves would create.
  `not_candidates` counts the rows that are deliberately not placement candidates
  (inside their own bundle's tree), which is a different fact from `refused` and
  from `stays`.
  """

  moves: int
  stays: int
  refused: int
  folders: List[str] = []
  sentence: str
  nothing_reason: Optional[str] = None
  stay: List[OperationPlacementStayOut] = []
  unconfirmed: List[OperationPlacementUnconfirmedOut] = []
  archive_reads: OperationPlacementArchiveReadsOut = OperationPlacementArchiveReadsOut()
  not_candidates: int = 0


class OperationRebuildOut(BaseModel):
  """The rebuild half of a review: what a whole-library re-derivation would do.

  `sentence` is the server's own summary, rendered verbatim above the one confirm
  button; `nothing_reason` is non-null exactly when there is no work to approve.
  The counts are `_plan_rebuild`'s decisions, the same decisions the operation
  executes, so the sentence cannot promise a different run than the one it queues.
  """

  clear: int
  merge: int
  create: int
  updated: int
  keep: int
  keep_makers: int
  keep_systems: int
  by_tier: Dict[str, int] = {}
  skipped_pointed_at: int
  skipped_uncovered: int
  sentence: str
  nothing_reason: Optional[str] = None


class OperationReviewOut(BaseModel):
  """The human-readable summary of what a plan would do, before it runs."""

  workflow: str
  target: str
  moves: int
  creates: int
  adopts: int
  deletes: int
  members: int
  groups: List[OperationGroupOut] = []
  cover: Optional[OperationCoverOut] = None
  excluded: List[OperationExcludedOut] = []
  existing_project_id: Optional[str] = None
  existing_project_name: Optional[str] = None
  # The other half of a plan that moves bytes: the moves themselves and the
  # projects they feed. `move_list` is empty for a workflow that relocates
  # nothing, and `projects` names the one project a create would make; both keys
  # are always present rather than omitted, because a client may read them
  # unconditionally. A create that dedupes against an existing project answers
  # `projects: []` there instead, and the project it would answer is named in
  # `existing_project_name` - each terminal state has exactly one field behind
  # it.
  move_list: List[OperationMoveOut] = []
  projects: List[OperationProjectOut] = []
  # The archive's own listing, for the two extract workflows only; defaulted so
  # every other workflow's review stays byte-identical. `excluded` still means
  # what it always did (the members the extractor will not register, with the
  # server's reason), so a picker ticks these and disables the ones `excluded`
  # names - the review and the picker cannot disagree about selectability.
  entries: List[OperationEntryOut] = []
  # The census of the members the plan would add, one key per role the scan can
  # assign (model/image/text/archive/other, zeros included), so
  # `sum(by_role.values()) == members` and the client can render the mix without
  # counting rows.
  by_role: Dict[str, int] = {}
  # The placement block, for the two workflows that act on the Curator's cached
  # answer (`relocate`, and a bundle create that will be moved). Optional so
  # every other workflow's review stays byte-identical and its plan digest does
  # not move.
  placement: Optional[OperationPlacementOut] = None
  # The rebuild half, for the one whole-library re-derivation workflow. Optional for
  # the same reason as `by_role`/`placement`: every other workflow's review stays
  # byte-identical and its plan digest does not move.
  rebuild: Optional[OperationRebuildOut] = None


class OperationPlanStepOut(BaseModel):
  """One step of a plan; `args` stay server-side, so only the shape is shown."""

  index: int
  op: str
  summary: str


class OperationPlanRequest(BaseModel):
  """What to do and where.

  `extra="forbid"` is the proof a client cannot smuggle a step list in alongside
  `workflow` and `target`.
  """

  model_config = ConfigDict(extra="forbid")
  workflow: str
  target: str
  params: Dict[str, Any] = {}


class OperationPlanOut(BaseModel):
  """A computed plan: the opaque id to submit, plus the steps and review."""

  plan_id: str
  workflow: str
  target: str
  steps: List[OperationPlanStepOut]
  review: OperationReviewOut


class OperationSubmitRequest(BaseModel):
  """A submit names a plan this server issued and an idempotency key; no steps."""

  model_config = ConfigDict(extra="forbid")
  plan_id: str
  idempotency_key: str


class OperationAcknowledgeRequest(BaseModel):
  """A bulk acknowledgement names the rows to acknowledge, or the failed ones.

  Exactly one of ``ids`` (an explicit list) or ``all_failed: true`` (every
  unacknowledged failed row the chip could have counted, bounded by
  ``operations_service.ACKNOWLEDGE_LIMIT``) must be given: an empty body would be
  a silent library-wide sweep, so it is refused with a 422 instead. ``ids: []`` is
  a legal no-op that answers three empty lists - the shape is valid, nothing was
  named. `extra="forbid"` is the proof a client cannot smuggle a filter in.
  """

  model_config = ConfigDict(extra="forbid")
  ids: Optional[List[str]] = Field(default=None, max_length=200)
  all_failed: Optional[bool] = None

  @model_validator(mode="after")
  def _one_selection(self) -> "OperationAcknowledgeRequest":
    if (self.ids is not None) == (self.all_failed is True):
      raise ValueError("name either ids or all_failed: true, not both and not neither")
    return self


class OperationAcknowledgeOut(BaseModel):
  """What a bulk acknowledgement did, split three ways.

  ``acknowledged`` is the ids this call stamped, ``already_acknowledged`` the ones
  that already carried a stamp (one fact, no second audit row) and ``skipped``
  everything else - an id with no row, or an operation that has not finished yet.
  All three are always present, so a client may read them unconditionally.
  """

  acknowledged: List[str] = []
  already_acknowledged: List[str] = []
  skipped: List[str] = []


class OperationStepOut(BaseModel):
  """One step as read back; `args_json` is never exposed."""

  index: int
  op: str
  status: str
  result: Optional[Dict[str, Any]] = None
  error: Optional[str] = None
  started_at: Optional[str] = None
  finished_at: Optional[str] = None


class OperationOut(BaseModel):
  """One operation and its steps, newest state as stored."""

  id: str
  workflow: str
  target: str
  status: str
  submitted_by: str
  created_at: str
  started_at: Optional[str] = None
  finished_at: Optional[str] = None
  error: Optional[str] = None
  undo_state: str
  superseded_by: Optional[str] = None
  # Migration 024: an acknowledgement is a fact, not a deletion. Both stay null on
  # an unacknowledged row, and the failure it describes is never rewritten.
  acknowledged_at: Optional[str] = None
  acknowledged_by: Optional[str] = None
  steps: List[OperationStepOut] = []


class OperationUndoOut(BaseModel):
  """The result of undoing a finished operation, shaped by its workflow.

  A `create-project` undo answers the project it deleted and leaves every
  workflow-specific key null; a `split-and-create` undo answers ``moves`` (how
  many landed moves were folded back) and ``projects_removed`` (the projects it
  created and then deleted), and leaves the project pair null. An `adopt` undo
  answers the project it RESTORED plus how many memberships it took back
  (``members_removed``); `create-project` and `split-and-create` leave it null.
  An `import-link` undo answers the asset it retired (``asset_id`` and
  ``filename``) and how many asset rows it removed (``assets_removed``); an
  `import-zip` undo answers how many assets and mirrored folder rows it removed
  (``assets_removed``/``folders_removed``) and echoes the entries the run itself
  could not write (``entries_failed``), so the operator's retry list survives.
  An `extract` undo answers the folder rows it pruned and ``payload_residue``,
  the sentence that says the extracted files stay; an `attach-project` undo
  answers the project it left or removed (``project_removed``) and how many
  memberships it took back. An `enrich` undo answers the enrichment-cache
  records it dropped and the ones it kept because a later enrich had replaced
  them (``records_dropped``/``records_kept``); it edits no row, because that
  step wrote none.
  Optional on both sides so neither body gains a fabricated zero: a leg says only
  what its own run wrote, and everything it has nothing to say about stays null.
  """

  operation_id: str
  undone: bool
  project_id: Optional[str] = None
  project_name: Optional[str] = None
  moves: Optional[int] = None
  projects_removed: Optional[List[str]] = None
  members_removed: Optional[int] = None
  asset_id: Optional[str] = None
  filename: Optional[str] = None
  assets_removed: Optional[int] = None
  folders_removed: Optional[int] = None
  entries_failed: Optional[List[str]] = None
  project_removed: Optional[bool] = None
  payload_residue: Optional[str] = None
  records_dropped: Optional[int] = None
  records_kept: Optional[int] = None
  # The `vocabulary-rebuild` undo answers how many vocabulary rows it restored and
  # the ones it could not, in the same two fields the vocabulary undo route serves;
  # every other leg leaves them null.
  restored: Optional[int] = None
  skipped: Optional[List[VocabularyUndoSkipOut]] = None
