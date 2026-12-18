"""The vocabulary review queue's schemas (Mf-im8f).

One row is a DECISION about this library's makers and systems, so these models
carry the three things a person needs to make it cheaply: the name and how many
rows witness it, WHERE the evidence came from, and what confirming it would change
(`rows`, `moves`, `bytes`). An impact marked `hypothetical` came from a PREVIEW
vocabulary that is never persisted and never handed to the pass.
"""

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field

__all__ = [
  "CuratorSignpostsIn",
  "CuratorSignpostsOut",
  "CuratorTunablesIn",
  "CuratorTunablesOut",
  "VocabularyAddListInvalidOut",
  "VocabularyAddListReportOut",
  "VocabularyCountsOut",
  "VocabularyDecisionIn",
  "VocabularyDecisionOut",
  "VocabularyEvidenceOut",
  "VocabularyImpactEntryOut",
  "VocabularyImpactOut",
  "VocabularyImpactStatusOut",
  "VocabularyKindCountsOut",
  "VocabularyListOut",
  "VocabularyProposalOut",
  "VocabularyProposalsOut",
  "VocabularyRankStatusOut",
  "VocabularyRowOut",
  "VocabularySignpostOut",
  "VocabularySuggestIn",
  "VocabularySuggestOut",
  "VocabularySuggestionRunOut",
  "VocabularyTotalsOut",
  "VocabularyUndoIn",
  "VocabularyUndoOut",
  "VocabularyUndoSkipOut",
]


class VocabularyEvidenceOut(BaseModel):
  """One witness: a document inside an archive, a folder name, a provider handle.

  `source` and `projects` were added by `Mf-994l` as ADDITIVE keys and answer the
  question the operator can act on and the place cannot: WHICH rule admitted the name
  - `documented`, `container` (a folder whose immediate child folders each hold a
    registered model OR that holds registered managed archive drops directly - the
    tier `Mf-y6hs` puts in place of the retired `ancestor` one), `sibling` (project
    names sharing the run) or `tree` (the entry IS one project) - and how many counts
    standing behind it: project roots for `tree`/`sibling`, drops behind it (child
    folders holding registered models, or direct registered managed archives) for
    `container`. A row queued before this build carries neither and the client reads
    the blank as "older row", never as `tree`. A row stored by an older
  build can still say `ancestor`, which the client reads as the historical fact it is.
  Because the place is still `(kind, where)`, an `evidence_json` upgrade MERGES on that
  pair and does not duplicate a place: only the reason is refreshed.
  """

  kind: str
  where: str
  detail: str
  source: str = ""
  projects: int = 0


class VocabularyImpactEntryOut(BaseModel):
  """What confirming one name would change, and when that number was last measured.

  The number is the LAST MEASUREMENT, never a fresh one: `computed_at` is the moment
  the `vocabulary-impact` run wrote it and `stale` says whether its four stamps still
  match this library. The route never computes while the operator waits, so a cold or
  stale queue serves the previous number with its age rather than blocking.
  """

  kind: str
  name: str
  rows: int = 0
  moves: int = 0
  bytes: int = 0
  computed_at: Optional[str] = None
  stale: bool = False
  # True when the number came from a vocabulary including UNCONFIRMED suggestions.
  # Nothing was stored and the pass never sees it; the wire says so instead of
  # leaving a reader to guess whether the preview was real. A stored answer is never
  # hypothetical - only `GET /curator/vocabulary/impact` sets this.
  hypothetical: bool = False


class VocabularySignpostOut(BaseModel):
  """The signpost annotation a review row carries: PARTS, never a sentence.

  `points` is the server's ranking number and the only field a client may sort on;
  `ends_with`/`starts_with` name the positive word that makes a name look like a
  company, `part_words` the negative ones that make it look like a piece of a set, and
  `operator_words` the ones THIS library's operator added - so the screen can say
  whose word it is. It is a row FIELD and not a sixth evidence `kind`: the closed
  evidence enum describes where a name was SEEN, and a hint is not a sighting.
  """

  points: int = 0
  ends_with: Optional[str] = None
  starts_with: Optional[str] = None
  part_words: List[str] = []
  operator_words: List[str] = []
  category: bool = False


class VocabularyRowOut(BaseModel):
  id: int
  kind: str
  name: str
  canonical_name: str
  aliases: List[str] = []
  status: str
  evidence: List[VocabularyEvidenceOut] = []
  witness_rows: int = 0
  # The STORED signpost score, which is the value `order=rank` was sorted by. The live
  # annotation below is a different number on purpose: a lexicon edit re-ranks at the
  # next run, so the screen shows the rank the page is actually in beside the words
  # this build would score it with.
  rank_points: int = 0
  maker: Optional[str] = None
  decided_by: Optional[str] = None
  decided_at: Optional[str] = None
  impact: VocabularyImpactEntryOut
  # Required: every row carries one. The hint is computed on read from the row's
  # SUGGESTION key (`vocab_key` of the canonical name) and the EFFECTIVE lexicon, so
  # one name has one score whichever of its spellings won the witness count.
  signpost: VocabularySignpostOut


class VocabularyCountsOut(BaseModel):
  suggested: int = 0
  confirmed: int = 0
  rejected: int = 0


class VocabularySuggestionRunOut(BaseModel):
  """The last completed WHOLE-LIBRARY suggestion run.

  One field, because it answers one question: has the operator asked the Curator
  about this library yet? An empty queue before a run and an empty queue after one
  are different facts, and the queue can only say which one it is showing if the
  server tells it. `null` means "never run", never "run and found nothing".
  """

  completed_at: str


class VocabularyTotalsOut(BaseModel):
  """How many rows the current filter pages through, per kind.

  The pager's denominator, and NOT `counts`: `counts` is kind-blind and by status, and
  a pager built on it would offer pages the filter had emptied. When the request
  restricts `kind`, the other total is 0 - that array is not being served.
  """

  makers: int = 0
  systems: int = 0


class VocabularyKindCountsOut(BaseModel):
  """The status counts of EACH kind, so a tab badge and a dialog share one read."""

  maker: VocabularyCountsOut
  system: VocabularyCountsOut


class VocabularyImpactStatusOut(BaseModel):
  """The queue's stored-impact sentence: how current the numbers are, and as of when.

  `total` is every row of the served kind(s) whatever its status (the refresh computes
  a rejected row like any other), `computed` is how many of those carry all four
  current stamps, and `pending = total - computed` is what the next run has left to do.
  `as_of` is the MINIMUM measurement time across that scope and is `null` while
  `computed < total` - a minimum over a mix of measurements describes none of them, so
  the sentence says "not current" instead of quoting a date nobody measured.
  `stale_reasons` names why, in the closed codes `never-computed`,
  `vocabulary-changed`, `system-vocabulary-changed`, `rules-changed`, `facts-changed`.
  """

  as_of: Optional[str] = None
  stale: bool = False
  stale_reasons: List[str] = []
  computed: int = 0
  total: int = 0
  pending: int = 0


class VocabularyRankStatusOut(BaseModel):
  """Which lexicon the stored ranks belong to, and how many rows carry it.

  `stamp` is a digest of the EFFECTIVE word list (`positive` + `negative`, sorted).
  `computed` counts rows whose stored `rank_stamp` is that digest; below the whole
  served scope, `order=rank` serves the documented witness fallback and the screen can
  say the next suggestion run will re-rank the queue.
  """

  stamp: str
  computed: int = 0


class VocabularyListOut(BaseModel):
  """One PAGE of the review queue, with the counts and stamps that frame it.

  Every field is REQUIRED, deliberately: a fixture (or a client) that forgets one
  should fail loudly rather than render an empty pager or a silent "current".

  `counts` is kind-blind and by status (what the tabs have always read); `kind_counts`
  splits it per kind (what one tab's badge and `PlaceDialog`'s "is there a confirmed
  maker" ask); `totals` is the pager's denominator - the rows the CURRENT status and
  kind filter pages through. `impact`/`rank` are the two one-line sentences about the
  stored numbers: how many rows are current, as of when, and which lexicon the ranks
  belong to. `limit`/`offset` echo the window the answer was cut with.

  There is no `impact` computation behind this model: `makers`/`systems` carry the last
  stored numbers with `computed_at` and `stale`, so the queue opens in the time a page
  of SQL takes.
  """

  revision: str
  counts: VocabularyCountsOut
  limit: int
  offset: int
  totals: VocabularyTotalsOut
  kind_counts: VocabularyKindCountsOut
  impact: VocabularyImpactStatusOut
  rank: VocabularyRankStatusOut
  makers: List[VocabularyRowOut] = []
  systems: List[VocabularyRowOut] = []
  suggestion_run: Optional[VocabularySuggestionRunOut] = None


class VocabularyImpactOut(BaseModel):
  hypothetical: bool = False
  impact: List[VocabularyImpactEntryOut] = []


class VocabularyProposalOut(BaseModel):
  """One pair of suggested names that look like the same name, and what it would move.

  Nothing here is applied. It is the question the panel asks a person, and every
  number on it was computed from rows already stored. `ids` are the ROWS behind the
  two names, so accepting the pair can name them without a second read; `names` are
  the spellings a person is deciding about, and `why` is the sentence that says what
  the two have in common.

  `would_move`/`would_move_rows` are the two rows' STORED impact numbers summed, never
  a fresh measurement. `would_move_as_of` is the EARLIER of the two moments the rows
  were measured, and null means the pair is NOT measured: at least one row has never
  had an impact stored, so the sum is a placeholder rather than a claim.
  `would_move_stale` says the pair no longer describes today's library, either because
  one of the two rows' four stamps moved or because it was never measured at all.
  """

  kind: str
  ids: List[int] = []
  names: List[str] = []
  keys: List[str] = []
  witnesses: List[int] = []
  score: float = 0.0
  prefix: bool = False
  extra_tokens: List[str] = []
  both_witnessed_disjoint: bool = False
  would_move: int = 0
  would_move_rows: int = 0
  would_move_as_of: Optional[str] = None
  would_move_stale: bool = False
  why: str = ""


class VocabularyProposalsOut(BaseModel):
  revision: str
  pairs: List[VocabularyProposalOut] = []


class VocabularySuggestIn(BaseModel):
  """A suggestion run may be scoped to a subtree; empty means the whole library."""

  path: str = ""


class VocabularySuggestOut(BaseModel):
  """What one suggestion run changed: rows added, rows WITHDRAWN, and the revision.

  `withdrawn`/`withdrawn_batch` are `Mf-994l`'s, and they are on the wire rather than
  in a log because an upgrade that shrinks the queue must say so in the answer the
  screen already reads. `withdrawn_batch` is the id `POST /curator/vocabulary/undo`
  takes to put those rows back, and the empty string means nothing was withdrawn.
  """

  suggested: int = 0
  revision: str
  withdrawn: int = 0
  withdrawn_batch: str = ""


class VocabularyAddListInvalidOut(BaseModel):
  """One line the bulk paste refused, by its 1-based line number and reason token.

  `reason` is one of `too_long` or `control_character`; the name itself is never
  echoed back, so a refused paste cannot reflect a long or control-laden line onto
  the screen.
  """

  line: int
  reason: str


class VocabularyAddListReportOut(BaseModel):
  """What one `add_list` paste did with every line it was given.

  `lines` is the number of elements posted, and `added`, `already_exist`,
  `duplicates_in_paste`, `blanks` and `len(invalid)` partition it, so the operator
  can read that every line was accounted for exactly once. `invalid` names refused
  line numbers and reason tokens only, never the text.
  """

  lines: int = 0
  added: int = 0
  already_exist: int = 0
  duplicates_in_paste: int = 0
  blanks: int = 0
  invalid: List[VocabularyAddListInvalidOut] = []


class VocabularyDecisionIn(BaseModel):
  """One of the eight decisions. The unused fields are ignored per action.

  `confirm`/`reject` take `ids`; `rename` takes `id` + `canonical_name`; `merge`
  takes `ids` + `canonical_name`; `split` takes `id` + `names`; `add` takes
  `canonical_name` (+ `aliases`, and `maker` for a system); `add_list` takes `names`
  (one element is one line, up to 500; `maker` links a system's rows); `reject_pair`
  takes the two SPELLINGS in `names` and nothing else.
  """

  action: str
  kind: str = "maker"
  ids: List[int] = []
  id: Optional[int] = None
  canonical_name: Optional[str] = None
  names: List[str] = []
  aliases: List[str] = []
  maker: Optional[str] = None


class VocabularyDecisionOut(BaseModel):
  batch: str
  changed: List[VocabularyRowOut] = []
  # The bulk door's per-line report, and null for every other action: the field is
  # always on the wire so the client reads one response shape.
  add_list: Optional[VocabularyAddListReportOut] = None


class VocabularyUndoIn(BaseModel):
  batch: str


class VocabularyUndoSkipOut(BaseModel):
  """One row the undo could not restore, and the reason - never a silent drop."""

  id: int
  reason: str


class VocabularyUndoOut(BaseModel):
  restored: int = 0
  skipped: List[VocabularyUndoSkipOut] = []


class CuratorSignpostsIn(BaseModel):
  """The operator's own signpost vocabulary. Folded and deduped by the service."""

  words: List[str] = []
  anti_words: List[str] = []


class CuratorSignpostsOut(CuratorSignpostsIn):
  """The same two lists as stored: both already folded."""


class CuratorTunablesIn(BaseModel):
  """The five required placement numbers plus the optional settings beside them.

  A save replaces the whole numeric set: `placement_container_min_children`
  (`Mf-y6hs`) is the fifth and a required field like the other four, because a
  four-field payload from an older client is refused rather than silently leaving the
  container floor at its stored value while the operator thinks they saved it.

  `signposts` and `import_area` are OPTIONAL: omitted leaves the stored value alone;
  `import_area: ""` disables the concept, and a non-empty value is validated in
  `settings_service` (a bad folder name becomes a 422).
  """

  placement_min_siblings: int = Field(ge=1)
  placement_creator_corroboration: int = Field(ge=1)
  proposal_dominance_threshold: float = Field(gt=0, lt=1)
  placement_maker_pdf_pages: int = Field(ge=1)
  placement_container_min_children: int = Field(ge=2, le=100)
  signposts: Optional[CuratorSignpostsIn] = None
  import_area: Optional[str] = None


class CuratorTunablesOut(CuratorTunablesIn):
  """Each value, the default this build ships, and the evidence beside it.

  `import_area` is overridden as a required string: GET always reports the EFFECTIVE
  folder name (`""` when the concept is off), never null. `defaults` is widened to
  `Any` because it carries the folder-name default beside the numeric ones.
  """

  import_area: str
  defaults: Dict[str, Any] = {}
  evidence: Dict[str, str] = {}
  signposts: CuratorSignpostsOut
  signpost_defaults: CuratorSignpostsOut
