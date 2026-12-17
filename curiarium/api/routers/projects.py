"""Split from main.py in Mf-x9dx; behaviour-preserving move."""

from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlmodel import Session, select

import audit
import bundle_drift
import bundle_service
import project_create_service
import project_service
import review_queue_service
import vocabulary_service
from auth import AuthContext
from db import engine
from models import Asset, ProjectAsset
from permissions import require_contribute, require_read, require_write
from routers.asset_helpers import apply_asset_filters, apply_asset_order, asset_page, require_asset_ids
from routers.presenters import project_to_out, to_out
from schemas import (
    AdoptionQueueOut,
    AssetOut,
    PlacementQueueOut,
    ProjectAssetsRequest,
    ProjectDriftOut,
    ProjectIn,
    ProjectMembersOut,
    ProjectOut,
    ProjectRemovalOut,
    ProjectUpdate,
    SystemsOut,
)

router = APIRouter()


# Project endpoints ---------------------------------------------
# A project is a row and a join table: it owns no storage path and no bytes, so
# no route here creates, moves or deletes a file. The templates are deliberately
# asymmetric (`/projects` for the collection, `/project/{project_id}` for one),
# matching `/folders` vs `/folder/{folder_id}`.


@router.get("/projects", response_model=List[ProjectOut])
def list_projects(_: Optional[AuthContext] = Depends(require_read)):
    with Session(engine) as s:
        rows = project_service.list_projects(s)
    projects = []
    for project, count, total_size, cover_thumb_version in rows:
        projects.append(project_to_out(project, count, total_size, cover_thumb_version))
    return projects


@router.get("/systems", response_model=SystemsOut)
def list_systems(_: Optional[AuthContext] = Depends(require_read)):
    """The systems THIS LIBRARY confirmed: the edit dialog's suggestion source.

    No "systems in this library" endpoint is added, because `GET /projects`
    already carries every project's `systems`: the set in use is a read of the
    projects, not a second query. This route answers the different question -
    "what vocabulary may I suggest?" - from the operator's own rows, so the
    client's suggestions come from the same vocabulary the write path folds over.

    It used to read a static table in `systems.py`; that table was one library's
    contents and is gone (`Mf-im8f`). A fresh install therefore serves an EMPTY
    vocabulary, which is the truth: nobody has told this library what it holds.
    """
    with Session(engine) as session:
        library = vocabulary_service.load(session)
    return SystemsOut(
        canonical=sorted(library.systems.values(), key=str.casefold),
        aliases={alias: display for alias, display in sorted(library.system_terms().items())},
    )


@router.post("/projects", response_model=ProjectOut, status_code=201)
def create_project(body: ProjectIn, _: Optional[AuthContext] = Depends(require_contribute)):
    with Session(engine) as s:
        # The same create half every creating door uses, asked with NOTHING to
        # dedupe on. This is a form: `ProjectIn` carries no member list, so the
        # member set comes from nowhere and `dedupe=None` says so — a door that
        # holds no identity must not match on one, and an empty key, an empty name
        # or an empty file set are each a way of matching everything.
        #
        # `marker=None` is load-bearing. A `_bundle` marker is the proof that makes
        # `GET /project/{id}/bundle-drift` answer `known` rather than `not_applicable`,
        # and a hand-typed project has no detection to have drifted from; writing
        # `origin: "manual"` here would hand every form-made project a drift state
        # it cannot support. `require_members=False` for the same reason in
        # reverse: a project made from a form legitimately starts empty and gets
        # its files through the membership doors, so the empty member set this
        # door hands down is its own answer and not the refusal the primitive
        # exists to make for the doors that promise files.
        outcome = project_create_service.create_project_from_members(
            s,
            name=body.name,
            origin=project_create_service.ORIGIN_MANUAL,
            members=(),
            marker=None,
            dedupe=None,
            cover_asset_id=body.cover_asset_id,
            require_members=False,
            description=body.description,
            creator=body.creator,
            source_url=body.source_url,
            project_origin=body.origin,
            licence=body.licence,
            licence_url=body.licence_url,
            systems=body.systems,
        )
        # A refusal is unreachable from this door (no `refuse`, and members are not
        # required of it), but a route must not read a `None` id as a project.
        if outcome.status != project_create_service.STATUS_CREATED:
            raise HTTPException(status_code=409, detail=outcome.reason or "project already exists")
        # Re-read rather than carry the row out of the primitive: `CreateOutcome`
        # is deliberately a pair of scalars, so no caller can reach for a column
        # the session has expired.
        project = project_service.get_project(s, outcome.project_id or "")
        asset_count, total_size, cover_thumb_version = project_service.member_stats(s, project.id)
    return project_to_out(project, asset_count, total_size, cover_thumb_version)


@router.patch("/project/{project_id}", response_model=ProjectOut)
def update_project(
    project_id: str,
    body: ProjectUpdate,
    request: Request,
    context: Optional[AuthContext] = Depends(require_contribute),
):
    with Session(engine) as s:
        project = project_service.update_project(
            s,
            project_service.get_project(s, project_id),
            body.model_fields_set,
            body.name,
            body.description,
            body.cover_asset_id,
            body.creator,
            body.source_url,
            body.licence,
            body.licence_url,
            body.systems,
            audit_ctx=audit.context_for(request, context),
        )
        asset_count, total_size, cover_thumb_version = project_service.member_stats(s, project.id)
        result = project_to_out(project, asset_count, total_size, cover_thumb_version)
    return result


@router.delete("/project/{project_id}")
def delete_project(project_id: str, request: Request, context: Optional[AuthContext] = Depends(require_write)):
    with Session(engine) as s:
        project_service.delete_project(
            s,
            project_service.get_project(s, project_id),
            audit_ctx=audit.context_for(request, context),
        )
    return {"ok": True}


@router.get("/project/{project_id}/assets", response_model=List[AssetOut])
def list_project_assets(
    project_id: str,
    response: Response,
    q: Optional[str] = None,
    tags: Optional[str] = Query(default=None, description="Comma-separated tags"),
    creator: Optional[str] = Query(default=None, description="Exact creator, case-insensitive"),
    sort: Optional[Literal["name", "size", "creator"]] = Query(default=None, description="Optional sort key; omitted keeps the default order"),
    order: Literal["asc", "desc"] = Query(default="asc", description="Sort direction"),
    limit: Optional[int] = Query(default=None, ge=1, le=1000),
    offset: Optional[int] = Query(default=None, ge=0),
    _: Optional[AuthContext] = Depends(require_read),
):
    """The project's members, filtered, ordered and paged like `GET /assets`.

    `folder_id` is not a parameter here on purpose: membership, not location,
    decides what is listed.
    """
    with Session(engine) as s:
        project_service.get_project(s, project_id)
        stmt = select(Asset).join(ProjectAsset, ProjectAsset.asset_id == Asset.id).where(ProjectAsset.project_id == project_id)
        stmt = apply_asset_filters(stmt, q, tags, None, creator=creator)
        stmt = apply_asset_order(stmt, sort, order)
        assets = asset_page(s, stmt, response, limit, offset)
    return [to_out(a) for a in assets]


@router.get("/project/{project_id}/bundle-drift", response_model=ProjectDriftOut)
def project_bundle_drift(project_id: str, _: Optional[AuthContext] = Depends(require_read)):
    """Whether this bundle project's folder has grown, and the parts it would add.

    Deliberately NOT a field on `GET /projects`: that list is one statement for
    many projects with its own statement pin, and App refetches it on every
    `assetsVersion` bump - far more often than anyone opens one project. The
    client asks this route only when the project carries a `_bundle` marker, so a
    hand-made project costs no request at all.

    A read, and only a read: it never attaches the parts it names. The one action
    is the existing `POST /project/{id}/assets` with exactly `asset_ids`, which is
    why `count` is that list's length whenever the state is `known`.

    This route also serves the project page's CONTENTS layout - `root`, `groups`,
    `root_members`, `truncated` - and the name stays `bundle-drift` on purpose. A
    second route would be a second answer to "what is this bundle folder", on the
    same project, costing a second request and a second statement for a page that
    always opens both; and the tree is measured from the same folder the drift
    set is measured in. So the one route widens rather than multiplying: every
    route count, permission and audit rule is unchanged, because nothing here
    writes.
    """
    with Session(engine) as s:
        project = project_service.get_project(s, project_id)
        state, count, asset_ids, tree = bundle_drift.project_drift(
            s, project, groups_of=bundle_service.project_groups
        )
    tree = tree or {}
    return ProjectDriftOut(
        state=state,
        count=count,
        asset_ids=asset_ids,
        root=tree.get("root"),
        groups=tree.get("groups") or [],
        root_members=tree.get("root_members") or 0,
        truncated=bool(tree.get("truncated")),
    )


@router.get("/projects/placement", response_model=PlacementQueueOut)
def projects_placement(
    project: Optional[str] = Query(
        default=None, description="one project id: that root's queue instead of the whole library"
    ),
    _: Optional[AuthContext] = Depends(require_read),
):
    """REVIEW → Projects to move: what placement would move, from cached answers only.

    A READ of the rows the Curator already holds, never a pass and never a walk: the
    rows, the counts beside them and the blocked-by-an-unconfirmed-maker flag are
    `placement_service`'s own answers, and the consent rule is the very function the
    planner calls, so the queue and the `relocate` plan cannot disagree about whether
    a maker still has to be confirmed. The plan makes the last checks itself (a
    destination already taken, a folder inside another project, the move preflight),
    so a row is a proposal the plan confirms, never a promise. The action a row opens
    is the existing
    `POST /operations/plan {"workflow":"relocate","params":{"paths":[...]}}`; this
    route adds no workflow and nothing to the planner.

    `?project=<id>` answers that project's root alone, and a marker naming no
    walkable folder answers an empty queue with no placement read at all.
    """
    with Session(engine) as s:
        return review_queue_service.placement_queue(s, project)


@router.get("/projects/adoptions", response_model=AdoptionQueueOut)
def projects_adoptions(_: Optional[AuthContext] = Depends(require_read)):
    """REVIEW → Files not in their project: each project's adopt census.

    One row per project whose adopt plan would add files, with the count that plan's
    own `review.members` answers: the registered index under the marker's root, minus
    the excluded groups, minus the member rules, minus the files the project already
    holds. Four reads (five statements with the session read) for the whole library,
    and no file opened, probed or stat'ed. The plan makes the last checks itself (a
    scan in flight, a file on disk this library has not registered), so a row is the
    plan's own count, not a promise that the adopt will run.
    """
    with Session(engine) as s:
        return review_queue_service.adoption_queue(s)


@router.post("/project/{project_id}/assets", response_model=ProjectMembersOut)
def add_project_assets(
    project_id: str,
    body: ProjectAssetsRequest,
    _: Optional[AuthContext] = Depends(require_contribute),
):
    """Add memberships; unknown asset ids are reported per id (200 partial)."""
    asset_ids = require_asset_ids(body.asset_ids)
    added, skipped, failed = project_service.add_assets(project_id, asset_ids)
    return ProjectMembersOut(added=added, skipped=skipped, failed=failed)


@router.delete("/project/{project_id}/assets", response_model=ProjectRemovalOut)
def remove_project_assets(
    project_id: str,
    body: ProjectAssetsRequest,
    _: Optional[AuthContext] = Depends(require_contribute),
):
    """Remove memberships; assets and files are never touched.

    This is the one DELETE route in the API that carries a JSON body, so a client
    must send it explicitly - `client.request("DELETE", path, json=...)` - because
    some convenience helpers drop a body on DELETE.
    """
    asset_ids = require_asset_ids(body.asset_ids)
    removed, skipped, failed = project_service.remove_assets(project_id, asset_ids)
    return ProjectRemovalOut(removed=removed, skipped=skipped, failed=failed)
