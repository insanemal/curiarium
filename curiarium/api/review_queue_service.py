"""The two Review queues: what placement would move, and what an adopt would add.

Both are READS of rows the library already holds, never a walk, a scan or a probe of
the directory tree: a queue an operator can open on a library of any size has to cost
the same statements however many projects and cached rows there are.

* `GET /projects/placement` - **Projects to move**. Each row is the answer
  `placement_service` would give for that cached folder: the destination it proposes
  (`proposed`), the maker it read, the rule that fired, and the unconfirmed-maker
  refusal when that refusal is the only thing standing in the way. Everything that is
  not a move - already in place, never measured, not a candidate, unreadable, an
  `undecided` decision, or blocked only by an unconfirmed maker - is a COUNT. The
  consent rule is `placement_service.unconfirmed_maker_blocker`, the very function the
  planners call, so the queue and the planner cannot disagree about the MAKER; the
  queue adds nothing to the planner (`RELOCATE_PARAMS` already carries `paths`).

  The queue reads the CACHED proposal, and the plan makes the final pair checks: a
  row this list offers can still be refused at plan time when its destination is
  already taken, when the folder sits inside another project, or when the pair
  refuses for any other reason `move_service.preflight_refusals` names. The queue is
  what the cached decision proposes, never a promise that the plan will accept it.
* `GET /projects/adoptions` - **Files not in their project**. One row per project
  whose adopt plan would add files, with the count
  `POST /operations/plan {"workflow": "adopt", "target": <id>}` answers as
  `review.members`. The census is the adopt planner's own: the registered index under
  the marker's walk root, minus the excluded groups, minus the three member rules
  (`operations_service.excluded_members`, asked once for the whole library instead of
  once per project), minus the files the project already holds.

Neither read writes a row, and neither opens a document or a folder: the placement
queue's only disk probe is the pre-existing engine one, which runs at most once per
DECIDED cached row, and the adopt census touches no file at all.
"""

from __future__ import annotations

import os
from typing import Dict, List, Optional, Sequence, Set, Tuple

from fastapi import HTTPException
from sqlmodel import Session, select

import bundle_drift
import bundle_service
import operations_service
import placement_service
import project_service
import settings_service
from models import Asset, Project, ProjectAsset


def _empty_placement_counts() -> dict:
    """Every placement count, zeroed - the shape an empty queue always answers."""
    return {
        "moves": 0,
        "blocked": 0,
        "decided": 0,
        "in_place": 0,
        "never_measured": 0,
        "not_candidate": 0,
        "unreadable": 0,
    }


def _project_rows(session: Session) -> List[Tuple[str, str, Optional[str]]]:
    """Every project's `(id, name, metadata_json)`, in id order: ONE statement.

    One read serves both queues' needs: the id order is what makes "the lowest
    project id wins a shared root" deterministic, and the metadata column is where
    the `_bundle` marker (its walk root, and its `key` for the "already its own
    project" rule) is read from.
    """
    statement = select(Project.id, Project.name, Project.metadata_json).order_by(Project.id)
    return [(project_id, name, metadata_json) for project_id, name, metadata_json in session.exec(statement)]


def _owners_from_rows(rows: Sequence[Tuple[str, str, Optional[str]]]) -> Dict[str, Tuple[str, str]]:
    """The walk root -> owning project map, from `_project_rows`'s own answer.

    A project owns exactly the root `bundle_drift.walk_root(marker)` names: a marker
    that names no walkable folder (an identity key, or no marker at all) owns
    nothing. Rows arrive in id order, so the first project to claim a root keeps it
    and a shared root answers the lowest project id.
    """
    owners: Dict[str, Tuple[str, str]] = {}
    for project_id, name, metadata_json in rows:
        marker = project_service.bundle_marker_of(metadata_json)
        if not marker:
            continue
        root = bundle_drift.walk_root(marker)
        if root is None or root in owners:
            continue
        owners[root] = (project_id, name)
    return owners


def _project_owners(session: Session) -> Dict[str, Tuple[str, str]]:
    """The walk root -> owning project map: ONE project SELECT."""
    return _owners_from_rows(_project_rows(session))


def _under_root(path: str, root: str) -> bool:
    """Whether `path` is `root` itself or anything inside it (boundary honest)."""
    return path == root or path.startswith(root + "/")


def _owner_of(path: str, owners: Dict[str, Tuple[str, str]]) -> Optional[str]:
    """The project that owns `path`, or None when no project's root covers it.

    The deepest covering root wins, and a shared root has already resolved to its
    lowest project id; two distinct roots covering one path therefore still answer
    one project deterministically.
    """
    best: Optional[str] = None
    owner: Optional[str] = None
    for root, (project_id, _name) in owners.items():
        if not _under_root(path, root):
            continue
        if best is None or len(root) > len(best):
            best = root
            owner = project_id
    return owner


def placement_queue(session: Session, project_id: Optional[str] = None) -> dict:
    """The Projects-to-move queue: what placement would move, plus what a maker blocks.

    Whole-library by default, read off `decisions_with_area`. `project_id` answers
    that project's OWN root alone: `decide_with_area` is asked for that one path,
    so the scoped read decides no other cached row and no descendant row can enter
    the queue - a project whose own root is in place answers no row even when a
    folder under it has a cached move. A marker that names no walkable root answers
    an empty queue with every count zero, with NO placement read at all: there is
    nothing to decide, so the whole cost of that answer is the one project SELECT.

    A row is offered when placement would MOVE it or when an unconfirmed maker is
    the only thing stopping the move; `blocked` carries `placement_service`'s own
    `{"maker", "href"}` refusal for the second case. Everything else - an in-place
    row, a never-measured row, a not-candidate row, an unreadable row, an `undecided`
    decision - is a count, which is what lets the client say "run a pass" instead of
    "nothing to move".

    The rows are the CACHED proposals: the plan re-checks every pair before it moves
    anything and can still refuse a row (a destination already taken, a folder inside
    another project), so a door here is an offer the plan may decline.
    """
    if project_id is None:
        owners = _project_owners(session)
        answers, area = placement_service.decisions_with_area(session)
    else:
        rows = _project_rows(session)
        matched = next((row for row in rows if row[0] == project_id), None)
        if matched is None:
            raise HTTPException(status_code=404, detail="Project not found")
        owners = _owners_from_rows(rows)
        marker = project_service.bundle_marker_of(matched[2])
        scope = bundle_drift.walk_root(marker) if marker else None
        if scope is None:
            # Nothing to decide: an empty queue, and no placement read at all. The
            # shipped area name is the only honest value that costs no statement,
            # and there are no rows for it to describe.
            return {
                "rows": [],
                "counts": _empty_placement_counts(),
                "import_area": settings_service.IMPORT_AREA_DEFAULT,
            }
        # ONE row's cached answer, never the library's: the scoped read decides
        # only the project's own root, so a descendant row cannot reach the project
        # page and the cost does not grow with the library's cached rows.
        answer, area = placement_service.decide_with_area(session, scope)
        answers = {} if answer is None else {scope: answer}

    counts = _empty_placement_counts()
    queue: List[dict] = []
    for path in sorted(answers):
        answer = answers[path]
        if answer.state == placement_service.STATE_NEVER_MEASURED:
            counts["never_measured"] += 1
            continue
        if answer.state == placement_service.STATE_NOT_CANDIDATE:
            counts["not_candidate"] += 1
            continue
        if answer.state == placement_service.STATE_UNREADABLE:
            counts["unreadable"] += 1
            continue
        counts["decided"] += 1
        decision = answer.decision or {}
        # `_plan_relocate` refuses an `undecided` row FIRST - before it asks whether
        # the row is already in place or whether an unconfirmed maker blocks it - so
        # this branch mirrors that order: the row is a `decided` count and nothing
        # else. Showing a move door here would offer a move the plan refuses.
        if decision.get("kind") == "undecided":
            continue
        if answer.in_place:
            counts["in_place"] += 1
            continue
        blocker = placement_service.unconfirmed_maker_blocker(answer)
        if blocker is None:
            counts["moves"] += 1
        else:
            # A blocked row is never counted as a move: the plan would refuse it.
            counts["blocked"] += 1
        queue.append(
            {
                "path": path,
                "name": os.path.basename(path),
                "project_id": _owner_of(path, owners),
                "proposed": decision.get("proposed"),
                "maker": answer.maker,
                "rule": decision.get("rule"),
                "import_area": bool(placement_service.inside_import_area(path, area)),
                "blocked": blocker,
            }
        )
    return {"rows": queue, "counts": counts, "import_area": area}


def adoption_queue(session: Session) -> dict:
    """The Files-not-in-their-project queue: each project's adopt census, in four reads.

    Four reads (five statements with the session read) however many projects the
    library holds:

    1. `bundle_service.registered_index` - every registered asset bucketed by every
       directory it sits under;
    2. `select(Project).order_by(Project.id)` - each project's marker, both its walk
       root and the `key` set the "already its own project" rule reads;
    3. `select(Asset.id).where(Asset.missing_since.is_not(None))` - the files the last
       scan flagged missing;
    4. `select(ProjectAsset.asset_id, Project.id, Project.name).join(Project)` - the
       membership map the "already a member of another project" rule reads, and the
       per-project held set the plan subtracts.

    Everything after that is pure: `bundle_service.members_of` over the root's own
    bucket, `bundle_drift.excluded_prefixes` for the groups the operator left out,
    and `operations_service.excluded_members` - the adopt planner's own member rule -
    for the three exclusions. The count is then exactly what
    `POST /operations/plan {"workflow": "adopt", "target": <id>}` answers as
    `review.members`, and `sample` is the first three of those files.

    A project whose census would add nothing is not a row; a marker naming no
    walkable folder is counted in `unreadable`, and a project with no marker at all
    is not a census question. No file is opened, probed or stat'ed.
    """
    registered = bundle_service.registered_index(session)
    projects = list(session.exec(select(Project).order_by(Project.id)))
    missing_ids: Set[str] = set(session.exec(select(Asset.id).where(Asset.missing_since.is_not(None))))

    owners: Dict[str, Tuple[str, str]] = {}
    held: Dict[str, Set[str]] = {}
    membership = (
        select(ProjectAsset.asset_id, Project.id, Project.name)
        .join(Project, Project.id == ProjectAsset.project_id)
        .order_by(ProjectAsset.asset_id, Project.id)
    )
    for asset_id, project_id, project_name in session.exec(membership):
        owners[asset_id] = (project_id, project_name)
        held.setdefault(project_id, set()).add(asset_id)

    known_keys = set()
    for project in projects:
        key = project_service.bundle_marker_of(project.metadata_json).get("key")
        if isinstance(key, str) and key:
            known_keys.add(key)

    rows: List[dict] = []
    counts = {"projects": 0, "files": 0, "unreadable": 0}
    for project in projects:
        marker = project_service.bundle_marker_of(project.metadata_json)
        if not marker:
            continue
        root = bundle_drift.walk_root(marker)
        if root is None:
            counts["unreadable"] += 1
            continue
        entries = list(bundle_service.members_of(root, registered.get(root, ())).entries)
        prefixes = bundle_drift.excluded_prefixes(root, marker)
        candidates = [entry for entry in entries if not entry.asset.path.startswith(prefixes)]
        members, _excluded = operations_service.excluded_members(
            root,
            candidates,
            known_keys=known_keys,
            missing_ids=missing_ids,
            owners=owners,
            project_id=project.id,
        )
        held_ids = held.get(project.id or "", frozenset())
        adoptable = [entry.asset.path for entry in members if entry.asset.id not in held_ids]
        if not adoptable:
            continue
        counts["projects"] += 1
        counts["files"] += len(adoptable)
        rows.append(
            {
                "project_id": project.id,
                "name": project.name,
                "root": root,
                "count": len(adoptable),
                "sample": adoptable[:3],
            }
        )
    return {"rows": rows, "counts": counts}
