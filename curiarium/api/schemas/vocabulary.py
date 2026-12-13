"""The vocabulary review queue's schemas (Mf-im8f).

One row is a DECISION about this library's makers and systems, so these models
carry the three things a person needs to make it cheaply: the name and how many
rows witness it, WHERE the evidence came from, and what confirming it would change
(`rows`, `moves`, `bytes`). An impact marked `hypothetical` came from a PREVIEW
vocabulary that is never persisted and never handed to the pass.
"""

from typing import Dict, List, Optional

from pydantic import BaseModel, Field

__all__ = [
  "CuratorSignpostsIn",
  "CuratorSignpostsOut",
  "CuratorTunablesIn",
  "CuratorTunablesOut",
  "VocabularyCountsOut",
  "VocabularyDecisionIn",
  "VocabularyDecisionOut",
  "VocabularyEvidenceOut",
  "VocabularyImpactEntryOut",
  "VocabularyImpactOut",
  "VocabularyListOut",
  "VocabularyProposalOut",
  "VocabularyProposalsOut",
  "VocabularyRowOut",
  "VocabularySignpostOut",
  "VocabularySuggestIn",
  "VocabularySuggestOut",
  "VocabularySuggestionRunOut",
  "VocabularyUndoIn",
  "VocabularyUndoOut",
  "VocabularyUndoSkipOut",
]


class VocabularyEvidenceOut(BaseModel):
  """One witness: a document inside an archive, a folder name, a provider handle."""

  kind: str
  where: str
  detail: str


class VocabularyImpactEntryOut(BaseModel):
  """What confirming one name would change, computed from cached facts only."""

  kind: str
  name: str
  rows: int = 0
  moves: int = 0
  bytes: int = 0
  # True when the number came from a vocabulary including UNCONFIRMED suggestions.
  # Nothing was stored and the pass never sees it; the wire says so instead of
  # leaving a reader to guess whether the preview was real.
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


class VocabularyListOut(BaseModel):
  revision: str
  counts: VocabularyCountsOut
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
  why: str = ""


class VocabularyProposalsOut(BaseModel):
  revision: str
  pairs: List[VocabularyProposalOut] = []


class VocabularySuggestIn(BaseModel):
  """A suggestion run may be scoped to a subtree; empty means the whole library."""

  path: str = ""


class VocabularySuggestOut(BaseModel):
  suggested: int = 0
  revision: str


class VocabularyDecisionIn(BaseModel):
  """One of the seven decisions. The unused fields are ignored per action.

  `confirm`/`reject` take `ids`; `rename` takes `id` + `canonical_name`; `merge`
  takes `ids` + `canonical_name`; `split` takes `id` + `names`; `add` takes
  `canonical_name` (+ `aliases`, and `maker` for a system); `reject_pair` takes the
  two SPELLINGS in `names` and nothing else.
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
  """The four placement tunables, all required: a save replaces the whole set."""

  placement_min_siblings: int = Field(ge=1)
  placement_creator_corroboration: int = Field(ge=1)
  proposal_dominance_threshold: float = Field(gt=0, lt=1)
  placement_maker_pdf_pages: int = Field(ge=1)
  signposts: Optional[CuratorSignpostsIn] = None


class CuratorTunablesOut(CuratorTunablesIn):
  """Each value, the default this build ships, and the evidence beside it."""

  defaults: Dict[str, float] = {}
  evidence: Dict[str, str] = {}
  signposts: CuratorSignpostsOut
  signpost_defaults: CuratorSignpostsOut
