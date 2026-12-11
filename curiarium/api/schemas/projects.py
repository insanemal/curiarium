"""Projects, their membership changes and removal results (Mf-avo9 split)."""

from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, model_validator

from .batch import BatchFailure

__all__ = [
  "ProjectAssetsRequest",
  "ProjectDriftOut",
  "ProjectGroupNodeOut",
  "ProjectIn",
  "ProjectMembersOut",
  "ProjectOut",
  "ProjectRemovalOut",
  "ProjectUpdate",
  "SystemsOut",
]


class ProjectIn(BaseModel):
  """Every field a project can be created with; the rest stays read-only.

  An unknown field is a 422, matching `ProjectUpdate`: a silently ignored
  spelling mistake is a client bug the API should not hide.
  """

  model_config = ConfigDict(extra="forbid")
  name: str
  description: Optional[str] = None
  cover_asset_id: Optional[str] = None
  creator: Optional[str] = None
  source_url: Optional[str] = None
  licence: Optional[str] = None
  licence_url: Optional[str] = None
  # Catalogue compatibility, never the maker and never a tag: a multi-valued
  # vocabulary about what the contents plug into, drawn from THIS library's
  # confirmed `system` rows (`GET /systems`). A fresh install has none, so the
  # field starts empty and the operator's own names are the only vocabulary there
  # is - there is no table in the wheel to fall back on (`Mf-im8f`).
  systems: Optional[List[str]] = None
  # The DB CHECK in migration 007 already refuses any other value; this keeps the
  # 422 at the edge instead of letting an invalid insert reach the constraint.
  origin: Literal["own", "imported"] = "own"


class ProjectUpdate(BaseModel):
  """A partial project patch (Mf-bl86).

  Membership of `model_fields_set` decides what changed, not the values: an
  explicit `null` clears `description`, `cover_asset_id` or any provenance field,
  so `{"creator": null}` is a real edit while `{}` is rejected instead of
  silently doing nothing.

  `systems` is the exception, because a list has no scalar null: an absent field
  OR an explicit `null` leaves the column ALONE (there is no "clear it with
  null" here without also making "leave it alone" inexpressible), and `[]` is
  the way to clear it.
  """

  model_config = ConfigDict(extra="forbid")
  name: Optional[str] = None
  description: Optional[str] = None
  cover_asset_id: Optional[str] = None
  creator: Optional[str] = None
  source_url: Optional[str] = None
  licence: Optional[str] = None
  licence_url: Optional[str] = None
  systems: Optional[List[str]] = None

  @model_validator(mode="after")
  def require_a_change(self) -> "ProjectUpdate":
    if not self.model_fields_set:
      raise ValueError("provide at least one project field")
    return self


class ProjectOut(BaseModel):
  """One project as read back; `owner_id` and the raw `metadata_json` TEXT stay out.

  `metadata_json` is the parsed print-settings object (`{}` when the column is
  empty or malformed), and `total_size` is the summed size of the members, so a
  landing page renders both without a second request.
  """

  id: str
  name: str
  description: Optional[str]
  creator: Optional[str]
  source_url: Optional[str]
  licence: Optional[str]
  licence_url: Optional[str]
  # Catalogue compatibility, never the maker and never a tag: a project written
  # before migration 019 reads as an empty list, so this stays defaulted and
  # additive.
  systems: List[str] = []
  origin: str
  cover_asset_id: Optional[str] = None
  cover_thumb_url: Optional[str] = None
  asset_count: int = 0
  total_size: int = 0
  metadata_json: dict = {}
  created_at: str
  updated_at: str


class ProjectAssetsRequest(BaseModel):
  asset_ids: List[str] = []


class ProjectMembersOut(BaseModel):
  added: List[str] = []
  skipped: List[str] = []
  failed: List[BatchFailure] = []


class ProjectRemovalOut(BaseModel):
  removed: List[str] = []
  skipped: List[str] = []
  failed: List[BatchFailure] = []


class SystemsOut(BaseModel):
  """The served system vocabulary: the edit dialog's suggestion source.

  Since `Mf-im8f` this is THIS LIBRARY's confirmed vocabulary - the rows in its
  `system` table - not a table in the wheel. `canonical` is the operator's display
  spelling of each confirmed system, in casefold order, and `aliases` maps every
  folded spelling the write path folds (the canonical keys AND the operator's own
  aliases) to that display spelling, which is what the client needs to suggest
  from. A fresh install serves `{"canonical": [], "aliases": {}}`, because nobody
  has told that library what it holds.
  """

  canonical: List[str] = []
  aliases: Dict[str, str] = {}


class ProjectGroupNodeOut(BaseModel):
  """One node of the engine's group tree, with this project's held count.

  `path` is the engine's walk-root-relative path and `models` is the engine's
  on-disk subtree count, so a node says what the folder holds. `members` is THIS
  project's held model count for the node - attributed by
  `bundle_drift.attribute_tree`, never invented here - and it is deliberately
  REQUIRED: an unattributed tree must fail loudly at the boundary rather than
  serve a false `0`. `truncated` says an engine cap (children or depth) hid part
  of this node's subtree.
  """

  name: str
  path: str
  models: int
  members: int
  foreign: bool
  separable: bool
  truncated: bool = False
  children: List["ProjectGroupNodeOut"] = []


class ProjectDriftOut(BaseModel):
  """Whether a bundle project's folder has grown, and the parts it would add.

  `state` is one of three exhaustive cases, never a number by itself:

  * `not_applicable` - the project carries no `_bundle` marker (a hand-made
    project, or malformed metadata): no question, so `count` is `null`;
  * `known` - the marker names a folder this server may walk, so `count` is the
    honest number and `asset_ids` is exactly the set it counts. A `0` here means
    the folder has nothing new and the client shows no notice at all - it never
    renders a zero;
  * `unknown` - the marker's key is an identity (`zip-project:<url>`) with no
    path to walk: `count` is `null` and the client renders an en dash.

  `count` is `len(asset_ids)` whenever the state is `known`, so the number and
  the `POST /project/{id}/assets` action cannot disagree about what is new.

  The same route carries the project's CONTENTS layout. `root` is the
  storage-relative folder the marker names, and `groups` is the detection
  engine's own nested group tree for that folder, with `members` on every node
  being this project's held model count for it. The tree is MEASURED FROM DISK
  ON EVERY READ - never read out of the marker - so a `_bundle` marker written
  before this change (Vault and Stagetop carry the flat six-key group list)
  still answers a nested tree, and a GET writes nothing back to it. `groups` is
  empty unless `state` is `known`, because a project with no marker, or with a
  root this server cannot walk, has no layout to show. A node's `members` is a
  SUBTREE count - its own bucket plus every descendant's, the same shape as the
  engine's `models` - and each member is attributed to exactly ONE node, its
  deepest declared ancestor, so the TOP-level counts summed plus `root_members`
  are the held model assets under `root`; a member held from outside the root is
  in neither, and `truncated` says the walk or an engine cap stopped short of the
  whole tree.
  """

  state: str
  count: Optional[int] = None
  asset_ids: List[str] = []
  root: Optional[str] = None
  groups: List[ProjectGroupNodeOut] = []
  root_members: int = 0
  truncated: bool = False
