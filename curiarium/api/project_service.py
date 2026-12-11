"""Projects and their asset memberships: rows only, never storage paths.

A project is a row plus a join table (`project`, `project_asset`, migration 007).
It owns no directory, no filename and no bytes, so nothing in this module touches
the filesystem - deleting a project cannot delete an asset or a file.

`cover_asset_id` is a free reference to any existing asset: it needs no
membership, removing the membership leaves it alone, and the asset's own
`DELETE /asset/{id}` sets it to NULL through the schema's `ON DELETE SET NULL`.

Membership edits are one transaction per request: an unknown asset id becomes a
per-id `BatchFailure` while the valid ids still apply (partial success is the
contract, see `bulk_service`), and an unknown project is a whole-request 404.

Imported projects are de-duplicated on `url_utils.source_key` with no stored
canonical column and no migration: the comparison runs over the `project` table
in Python, which `list_projects` already reads in full, so a scan is sound at
household scale and migration 007 stays untouched.
"""

import json
from datetime import datetime, timezone
from typing import Iterator, List, Mapping, Optional, Sequence, Tuple
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import aliased
from sqlmodel import Session, delete, select

import audit
import bulk_service
import url_utils
import vocabulary_service
from db import engine
from models import Asset, Project, ProjectAsset
from systems import systems_to_json


def _system_aliases(session: Session) -> dict:
    """The folded alias map this library's CONFIRMED systems fold through.

    The write path is the only place a system is canonicalised, and it used to
    canonicalise through a three-name table in the wheel (`Mf-im8f`). It now folds
    through the operator's own vocabulary, so `grim grid` lands as the spelling THEY
    chose and an install that confirmed nothing folds nothing.
    """
    return vocabulary_service.load(session).system_terms()


def _now() -> str:
    """ISO-8601 UTC with a fixed precision, matching migration 007's columns."""
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def _clean_name(name: Optional[str]) -> str:
    """A project's name is trimmed; whitespace alone is not a name."""
    cleaned = (name or "").strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="name is required")
    return cleaned


def get_project(session: Session, project_id: str) -> Project:
    project = session.get(Project, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


def get_asset(session: Session, asset_id: str) -> Asset:
    asset = session.get(Asset, asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    return asset


def require_project(project_id: str) -> str:
    """Prove an explicit project id exists, before anything else writes.

    An import downloads and creates its asset BEFORE it touches the project, so
    an id validated only afterwards would leave that asset orphaned in the
    library behind a 404. This reads the row up front and returns the id.
    """
    with Session(engine) as session:
        return get_project(session, project_id).id


def member_stats(session: Session, project_id: str) -> Tuple[int, int, int]:
    """(member count, summed member size, cover version) of one project, one statement.

    All three numbers are needed by every response that serializes a project,
    so they are fetched together: extra queries for one row is an N+1 with N=1.
    The cover version commutes in the same statement, so a cover thumbnail never
    costs a second round trip.

    The aggregate keeps `select_from(ProjectAsset)` with no group by: it must
    return exactly one row even for a project with no members, which
    `project_with_stats` relies on. The cover version is a scalar subquery, and
    its `Asset` is aliased because the outer query joins `Asset` unaliased - an
    unaliased inner reference would be auto-correlated away and read the wrong
    row.
    """
    cover = aliased(Asset)
    cover_version = (
        select(func.coalesce(cover.thumb_version, 0))
        .select_from(Project)
        .outerjoin(cover, cover.id == Project.cover_asset_id)
        .where(Project.id == project_id)
        .scalar_subquery()
    )
    statement = (
        select(
            func.count(ProjectAsset.asset_id),
            func.coalesce(func.sum(Asset.size), 0),
            cover_version,
        )
        .select_from(ProjectAsset)
        .outerjoin(Asset, Asset.id == ProjectAsset.asset_id)
        .where(ProjectAsset.project_id == project_id)
    )
    count, total_size, cover_thumb_version = session.exec(statement).one()
    return int(count), int(total_size), int(cover_thumb_version)


def create_project(
    session: Session,
    name: str,
    description: Optional[str],
    cover_asset_id: Optional[str],
    creator: Optional[str] = None,
    source_url: Optional[str] = None,
    licence: Optional[str] = None,
    licence_url: Optional[str] = None,
    origin: str = "own",
    *,
    metadata: Optional[dict] = None,
    systems: Optional[List[str]] = None,
) -> Project:
    """Insert one project; the caller's session commits.

    Creation is an exempt audit class (like an upload or a new folder), so this
    stages no event: `project.delete` and `project.rename` are the audited edits.

    `metadata` is the reserved `_`-prefixed marker a caller owns (bundle
    detection writes `_bundle`). It is merged into the new row before the insert,
    so the row and its marker commit together and a crash can never leave a
    project that no caller can map back to what made it. `None` keeps the old
    behaviour, a fresh empty object.
    """
    project = _new_project(
        session,
        name,
        description,
        cover_asset_id,
        creator,
        source_url,
        licence,
        licence_url,
        origin,
        metadata=metadata,
        systems=systems,
    )
    return _insert(session, project, [])


def create_project_with_members(
    session: Session,
    name: str,
    description: Optional[str],
    cover_asset_id: Optional[str],
    member_asset_ids: List[str],
    creator: Optional[str] = None,
    source_url: Optional[str] = None,
    licence: Optional[str] = None,
    licence_url: Optional[str] = None,
    origin: str = "own",
    *,
    metadata: Optional[dict] = None,
    systems: Optional[List[str]] = None,
) -> Project:
    """Insert one project **and every member in a single commit**.

    This exists because `create_project` and `add_assets` each commit, in two
    sessions: the pair can strand a project that holds nothing, which is the
    state a door that promises "the project and its files, or neither" must never
    leave behind. The membership edit doors can afford per-id failure because the
    project they act on already exists and the operator can retry it; a creating
    door cannot, so an unknown asset id refuses here — before the insert — as a
    whole-request 404 naming every id it could not find.

    Members join in the order given, with `role="member"` and a `position` that
    preserves it, because the order is the listing's and the listing is the
    evidence a door like `archive_project_service` is built on.
    """
    ids = bulk_service.unique_asset_ids(member_asset_ids)
    _require_assets(session, ids)
    project = _new_project(
        session,
        name,
        description,
        cover_asset_id,
        creator,
        source_url,
        licence,
        licence_url,
        origin,
        metadata=metadata,
        systems=systems,
    )
    return _insert(session, project, ids)


def _new_project(
    session: Session,
    name: str,
    description: Optional[str],
    cover_asset_id: Optional[str],
    creator: Optional[str] = None,
    source_url: Optional[str] = None,
    licence: Optional[str] = None,
    licence_url: Optional[str] = None,
    origin: str = "own",
    *,
    metadata: Optional[dict] = None,
    systems: Optional[List[str]] = None,
) -> Project:
    """Build one uncommitted project row: the column list both inserts share."""
    name = _clean_name(name)
    if cover_asset_id:
        get_asset(session, cover_asset_id)
    stamp = _now()
    return Project(
        name=name,
        description=description,
        cover_asset_id=cover_asset_id or None,
        creator=creator,
        source_url=source_url,
        licence=licence,
        licence_url=licence_url,
        systems_json=systems_to_json(systems or (), aliases=_system_aliases(session)),
        origin=origin,
        metadata_json="{}" if metadata is None else merge_project_marker(None, metadata),
        created_at=stamp,
        updated_at=stamp,
    )


def _insert(session: Session, project: Project, member_asset_ids: List[str]) -> Project:
    """Commit one project with its members: one commit, whatever the member count.

    Every `session.add` here is an insert that can only be seen after the single
    `commit`, so a name collision rolls the project *and* its members back
    together and the caller is left exactly where it started.
    """
    try:
        session.add(project)
        for position, asset_id in enumerate(member_asset_ids):
            session.add(
                ProjectAsset(
                    project_id=project.id,
                    asset_id=asset_id,
                    role="member",
                    position=position,
                    added_at=project.created_at,
                )
            )
        session.commit()
        session.refresh(project)
    except IntegrityError:
        # `idx_project_name_unique` is the only unique key on the table, and it
        # is NOCASE: the name collides with a project differing only by case.
        session.rollback()
        raise HTTPException(status_code=409, detail="Project name already exists") from None
    return project


# How many member ids go into one ``IN`` clause. The size is the one
# `archive_project_service.RESOLVE_QUERY_BATCH` uses - the door that feeds this
# function its member list, whose comment names the cap both of them guard: SQLite
# limits how many host variables a statement may bind
# (``SQLITE_MAX_VARIABLE_NUMBER``: 999 on older builds, 32766 since 3.32), and an
# ``IN`` list binds one per element - so a single query over the whole member list
# would raise, and 500 the create, for an archive with tens of thousands of
# members. The number is repeated here rather than imported because
# `archive_project_service` imports this module; sharing it would be an import
# cycle. Batched, fixed size, and a batch is comfortably under the smallest limit
# any build can carry; the per-batch rows are merged into one set, so the caller
# cannot tell chunking happened at all. The membership-edit doors (`add_assets`
# and `remove_assets`) read their membership sets through the same helper, so this
# one batch size guards every ``IN`` list this module builds.
MEMBER_QUERY_BATCH = 500


def _id_batches(asset_ids: Sequence[str]) -> Iterator[List[str]]:
    """Split an id list into the contiguous batches one ``IN`` clause may bind.

    The batch size is read from the module global on every call (a plain name
    lookup, never captured at import) so a test can pin the boundary by
    monkeypatching `MEMBER_QUERY_BATCH`, exactly as `tests/test_archive_project.py`
    pins `RESOLVE_QUERY_BATCH`. A batch is comfortably under SQLite's smallest
    `SQLITE_MAX_VARIABLE_NUMBER`, which is what makes chunking a caller cannot
    observe safe. `max(1, ...)` keeps a test that pins 0 from looping forever. An
    empty sequence yields nothing, so it costs no statement at all.
    """
    batch_size = max(1, int(MEMBER_QUERY_BATCH))
    for offset in range(0, len(asset_ids), batch_size):
        yield list(asset_ids[offset : offset + batch_size])


def _known_asset_ids(session: Session, asset_ids: Sequence[str]) -> set[str]:
    """The ids that name a real asset, read in batches of `MEMBER_QUERY_BATCH`.

    The batch size is read from the module global on every call (not captured at
    import) so a test can pin the boundary by monkeypatching it, exactly as
    `tests/test_archive_project.py` pins `RESOLVE_QUERY_BATCH`. The per-batch rows
    are merged into one set, so chunking is invisible to the caller. An empty list
    issues no query at all.
    """
    if not asset_ids:
        return set()
    known: set[str] = set()
    for batch in _id_batches(asset_ids):
        known.update(session.exec(select(Asset.id).where(Asset.id.in_(batch))).all())
    return known


def assets_by_ids(session: Session, asset_ids: Sequence[str]) -> List[Asset]:
    """The asset rows those ids name, read in batches of `MEMBER_QUERY_BATCH`.

    The delete preview needs the rows themselves rather than their ids, because it
    sums `size`, `is_reference` and `supporting_file_count` over them. The read is
    chunked for the same reason `_known_asset_ids` is: SQLite caps the host
    variables a statement may bind, so one ``IN`` list over a caller-supplied id
    set raises `too many SQL variables` and turns a pure SELECT into a 500. The
    chunks are contiguous slices concatenated in slice order and the caller only
    aggregates, so chunking is invisible to it. An empty list issues no query.
    """
    rows: List[Asset] = []
    for batch in _id_batches(asset_ids):
        rows.extend(session.exec(select(Asset).where(Asset.id.in_(batch))).all())
    return rows


def _require_assets(session: Session, asset_ids: List[str]) -> None:
    """Refuse a member that is not an asset, before a single row is inserted.

    The known ids come from `_known_asset_ids`, so the read is batched, while the
    difference is still taken over the whole list at the end: the 404 names every
    id it could not find in the order the caller gave them - one missing in the
    first batch or in the last. The check still runs before anything is added to
    the session, so a refusal cannot strand an empty project.
    """
    if not asset_ids:
        return
    known = _known_asset_ids(session, asset_ids)
    missing = [asset_id for asset_id in asset_ids if asset_id not in known]
    if missing:
        raise HTTPException(status_code=404, detail=f"Asset not found: {', '.join(missing)}")


def update_project(
    session: Session,
    project: Project,
    fields: set[str],
    name: Optional[str],
    description: Optional[str],
    cover_asset_id: Optional[str],
    creator: Optional[str] = None,
    source_url: Optional[str] = None,
    licence: Optional[str] = None,
    licence_url: Optional[str] = None,
    systems: Optional[List[str]] = None,
    *,
    audit_ctx: Optional[audit.AuditContext],
) -> Project:
    """Apply the fields the patch actually carried, then commit.

    `fields` is the request body's `model_fields_set`: a field that is present and
    None clears its column, a field that is absent is left alone. Only a real
    rename is audited, so a description or provenance PATCH stages no event; the
    provenance columns are an exempt metadata class, like tags.
    """
    previous_name = project.name
    next_name = _clean_name(name) if "name" in fields else previous_name
    # Validate the reference before mutating the row, so a 404 leaves it untouched.
    if "cover_asset_id" in fields and cover_asset_id:
        get_asset(session, cover_asset_id)

    if "name" in fields:
        project.name = next_name
    if "description" in fields:
        project.description = description
    if "cover_asset_id" in fields:
        project.cover_asset_id = cover_asset_id
    if "creator" in fields:
        project.creator = creator
    if "source_url" in fields:
        project.source_url = source_url
    if "licence" in fields:
        project.licence = licence
    if "licence_url" in fields:
        project.licence_url = licence_url
    # A systems write rides the route's existing PROJECT_RENAME classification
    # exactly as licence/creator do: the action is rename-shaped and a systems-only
    # edit stages no event (only a real rename does, further down). `None` leaves
    # the column alone (an absent or null field), `[]` is the clear.
    if "systems" in fields and systems is not None:
        project.systems_json = systems_to_json(systems, aliases=_system_aliases(session))
    project.updated_at = _now()
    session.add(project)
    if next_name != previous_name:
        audit.stage(
            session,
            audit_ctx,
            audit.Event(audit.PROJECT_RENAME, project.id, {"from": previous_name, "to": next_name}),
        )
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(status_code=409, detail="Project name already exists") from None
    session.refresh(project)
    return project


def delete_project(session: Session, project: Project, *, audit_ctx: Optional[audit.AuditContext]) -> None:
    """Delete one project and its memberships in a single transaction.

    The memberships are deleted explicitly before the row even though
    `project_asset` declares `ON DELETE CASCADE`: it keeps the delete correct on a
    connection without `PRAGMA foreign_keys`. Assets, their files and the bytes on
    disk are never touched.
    """
    name = project.name
    session.execute(delete(ProjectAsset).where(ProjectAsset.project_id == project.id))
    session.delete(project)
    audit.stage(session, audit_ctx, audit.Event(audit.PROJECT_DELETE, project.id, {"name": name}))
    session.commit()


def list_projects(session: Session) -> List[Tuple[Project, int, int, int]]:
    """Every project with its member count, summed size and cover version, one statement.

    All aggregates come from the same query, so listing N projects costs one
    statement instead of 1 + 3N; the ordering is case-insensitive by name, then
    by id so two projects that differ only in case still page deterministically.
    The cover version is folded in through an aliased outer join - `max` over the
    group is right because it is constant per project, and `coalesce` makes "no
    cover" and "cover with no thumbnail" both 0.
    """
    cover = aliased(Asset)
    statement = (
        select(
            Project,
            func.count(ProjectAsset.asset_id),
            func.coalesce(func.sum(Asset.size), 0),
            func.coalesce(func.max(cover.thumb_version), 0),
        )
        .outerjoin(ProjectAsset, ProjectAsset.project_id == Project.id)
        .outerjoin(Asset, Asset.id == ProjectAsset.asset_id)
        .outerjoin(cover, cover.id == Project.cover_asset_id)
        .group_by(Project.id)
        .order_by(func.lower(Project.name), Project.id)
    )
    return [
        (project, int(count), int(total_size), int(cover_version))
        for project, count, total_size, cover_version in session.exec(statement)
    ]


def find_project_by_source(session: Session, source_url: Optional[str]) -> Optional[Project]:
    """The project whose stored source is the same page, or None.

    De-duplication compares `url_utils.source_key`, not the raw URL, so a renamed
    slug or a tracking parameter still finds the project. `source_key` is total:
    one garbage `source_url` row cannot 500 an unrelated import.
    """
    key = url_utils.source_key(source_url or "")
    if not key:
        return None
    statement = select(Project).order_by(func.lower(Project.name), Project.id)
    for project in session.exec(statement):
        if not (project.source_url or "").strip():
            continue
        if url_utils.source_key(project.source_url) == key:
            return project
    return None


def _fill_empty_provenance(
    project: Project,
    *,
    creator: Optional[str] = None,
    licence: Optional[str] = None,
    licence_url: Optional[str] = None,
    source_url: Optional[str] = None,
) -> bool:
    """Fill only the provenance fields the project left empty; report a change.

    A value the user already put on the project is never overwritten - an import
    adds what the page knows and leaves every existing answer alone.
    """
    changed = False
    values = {
        "creator": creator,
        "licence": licence,
        "licence_url": licence_url,
        "source_url": source_url,
    }
    for field, value in values.items():
        if value and not (getattr(project, field) or "").strip():
            setattr(project, field, value)
            changed = True
    return changed


def _create_import_project(
    session: Session,
    name: str,
    source_url: Optional[str],
    creator: Optional[str],
    licence: Optional[str],
    licence_url: Optional[str],
    *,
    cover_asset_id: Optional[str] = None,
    bundle_marker: Optional[dict] = None,
) -> Project:
    """Create an imported project, suffixing the name past a NOCASE collision.

    `create_project` raises 409 on `idx_project_name_unique`, and by then the
    import has already written its files: a propagated 409 would leave orphaned
    assets behind a failed response. A suffixed name is the honest answer.
    """
    base = _clean_name(name)
    for attempt in range(1, 6):
        candidate = base if attempt == 1 else f"{base} ({attempt})"
        try:
            return create_project(
                session,
                candidate,
                None,
                cover_asset_id,
                creator=creator,
                source_url=source_url,
                licence=licence,
                licence_url=licence_url,
                origin="imported",
                metadata=bundle_marker,
            )
        except HTTPException as err:
            if err.status_code != 409:
                raise
    # Five suffixed names collided; a random one cannot, and a 409 here would
    # still orphan the files the import just wrote.
    return create_project(
        session,
        f"{base} ({uuid4().hex[:8]})",
        None,
        cover_asset_id,
        creator=creator,
        source_url=source_url,
        licence=licence,
        licence_url=licence_url,
        origin="imported",
        metadata=bundle_marker,
    )


def _absorb_import_facts(
    project: Project,
    *,
    cover_asset_id: Optional[str],
    bundle_marker: Optional[dict],
    creator: Optional[str],
    licence: Optional[str],
    licence_url: Optional[str],
    source_url: Optional[str],
) -> bool:
    """Fill what an import knows into a project that already exists; report a change.

    Three rules, because they protect three different things. Provenance and the
    cover fill only what is EMPTY, so a value the user or a vendor supplied is
    never overwritten; the `_bundle` marker is written only into a free slot or
    over this door's own marker, and only when that merge changes the stored
    bytes. Nothing here commits: the caller's session does, so the row and its
    marker land together and a re-import that records nothing new costs no extra
    statement.
    """
    changed = _fill_empty_provenance(
        project, creator=creator, licence=licence, licence_url=licence_url, source_url=source_url
    )
    if cover_asset_id and not project.cover_asset_id:
        project.cover_asset_id = cover_asset_id
        changed = True
    if bundle_marker and _may_write_bundle_marker(project.metadata_json, bundle_marker):
        merged = merge_project_marker(project.metadata_json, bundle_marker)
        # Only a merge that changes the stored bytes counts as a change: a repeat
        # import of the same selection re-writes the same object, and a no-op
        # UPDATE is exactly the `updated_at` churn this path refuses to add (the
        # reason `set_project_metadata_marker` is not used here).
        if merged != project.metadata_json:
            project.metadata_json = merged
            changed = True
    return changed


def find_or_create_import_project(
    *,
    project_id: Optional[str],
    suggested_name: str,
    source_url: Optional[str],
    creator: Optional[str] = None,
    licence: Optional[str] = None,
    licence_url: Optional[str] = None,
    cover_asset_id: Optional[str] = None,
    bundle_marker: Optional[dict] = None,
) -> Tuple[str, bool]:
    """The project an import belongs to: (id, created).

    An explicit `project_id` always wins over a canonical match - the user chose
    the target - and only its empty provenance fields are filled. Otherwise a
    project with the same `source_key` is reused, and the last resort creates an
    `origin="imported"` row. A created row carries the cover and the `_bundle`
    marker when the caller supplies them; an existing project only receives what
    it is missing.
    """
    with Session(engine) as session:
        if project_id:
            project = get_project(session, project_id)
            if _absorb_import_facts(
                project,
                cover_asset_id=cover_asset_id,
                bundle_marker=bundle_marker,
                creator=creator,
                licence=licence,
                licence_url=licence_url,
                source_url=source_url,
            ):
                session.add(project)
                session.commit()
            return project.id, False
        existing = find_project_by_source(session, source_url)
        if existing is not None:
            if _absorb_import_facts(
                existing,
                cover_asset_id=cover_asset_id,
                bundle_marker=bundle_marker,
                creator=creator,
                licence=licence,
                licence_url=licence_url,
                source_url=source_url,
            ):
                session.add(existing)
                session.commit()
            return existing.id, False
        project = _create_import_project(
            session,
            suggested_name,
            source_url,
            creator,
            licence,
            licence_url,
            cover_asset_id=cover_asset_id,
            bundle_marker=bundle_marker,
        )
        return project.id, True


def merge_project_marker(metadata_json: Optional[str], marker: dict) -> str:
    """Merge `_`-prefixed keys into a metadata object; anything but an object reads {}.

    The column is parsed here rather than through `routers.presenters`, because a
    service importing a router's presenter would invert the layering - so it goes
    through `metadata_of`, which is that same rule and lives on this side of the line.
    A non-underscore key (real print settings) is never clobbered.
    """
    metadata = metadata_of(metadata_json)
    for key, value in marker.items():
        if key.startswith("_"):
            metadata[key] = value
    return json.dumps(metadata)


def metadata_of(metadata_json: Optional[str]) -> dict:
    """A project's whole metadata object, or ``{}``.

    The one implementation of the rule every reader of that column obeys: anything that
    is not a JSON object - malformed JSON, ``None``, a list, a bare string - reads as
    ``{}`` rather than raising, because a reader of a project must not be taken down by
    a row something else wrote. It is the same rule `merge_project_marker` applies on
    the write side. `bundle_marker_of` is this rule one level down, and a reader that
    needs more than the ``_bundle`` block (``project_create_service`` also reads the
    legacy ``_archive_project`` one) starts here so the column is parsed once.
    """
    try:
        parsed = json.loads(metadata_json or "{}")
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def bundle_marker_of(metadata_json: Optional[str]) -> dict:
    """The reserved `_bundle` object of one metadata column, or `{}`.

    This is the one implementation of the `_bundle` read - `metadata_of` one level down,
    so a bad column means the same thing to both. Every reader of that block reaches it
    through one of the two: the report and the compound belt call this, and the
    door-aware reader in `project_create_service` calls `metadata_of` because it reads a
    second block (`_archive_project`) out of the same column. `merge_project_marker`
    writes through `metadata_of` too, so the bad-column rule is one function on this
    side of the line; the one reader left parsing the column itself is
    `routers.presenters.project_metadata`, which hands the WHOLE object to the API and
    sits on the far side of the service/router boundary - a service importing a router
    presenter to save three lines would invert the layering it exists to keep.
    """
    marker = metadata_of(metadata_json).get("_bundle")
    return marker if isinstance(marker, dict) else {}


def _may_write_bundle_marker(metadata_json: Optional[str], marker: dict) -> bool:
    """Whether an import may write its `_bundle` over whatever is already there.

    Only a free slot or this door's OWN previous marker is writable. A `_bundle`
    naming a different key is someone else's record - detection wrote it, and its
    detector, groups and cover describe the disk - so a re-import must not replace
    it with an identity key. Pinned by
    `test_a_re_import_never_clobbers_a_human_cover_or_a_detection_marker`.
    """
    existing = bundle_marker_of(metadata_json)
    if not existing:
        return True
    incoming = (marker or {}).get("_bundle") or {}
    return bool(incoming.get("key")) and existing.get("key") == incoming.get("key")


def set_project_metadata_marker(project_id: str, marker: dict) -> None:
    """Merge a reserved `_`-prefixed marker into the project's metadata object."""
    with Session(engine) as session:
        project = get_project(session, project_id)
        project.metadata_json = merge_project_marker(project.metadata_json, marker)
        project.updated_at = _now()
        session.add(project)
        session.commit()


def set_bundle_groups(session: Session, project_id: str, groups: Sequence[Mapping]) -> dict:
    """Replace ONLY the marker's `groups`, keeping every sibling key verbatim.

    The adopt workflow's refresh half. `marker_groups` already decided the list;
    this writes it where the marker lives and touches nothing else - `key`,
    `detector`, `confidence`, `shape`, `rule`, `rel_dir`, `source`, `archive` and
    `twin_verified` are the folder's identity and provenance, and an adopt changes
    neither. The caller owns the commit (the operations runner commits its step
    together with nothing else), so this flushes and returns the bundle it wrote.
    """
    project = get_project(session, project_id)
    bundle = dict(bundle_marker_of(project.metadata_json))
    bundle["groups"] = [dict(group) for group in groups]
    project.metadata_json = merge_project_marker(project.metadata_json, {"_bundle": bundle})
    project.updated_at = _now()
    session.add(project)
    session.flush()
    return bundle


def project_with_stats(project_id: str) -> Tuple[Project, int, int, int]:
    """One project plus its member count, size and cover version, safe after close.

    This exists so a handler can serialize a project from a session that has
    already been closed: nothing here commits, so no attribute is expired and
    the detached row still has every column it was loaded with. The cover
    version commutes in the same statement as the two aggregates.
    """
    with Session(engine) as session:
        project = get_project(session, project_id)
        asset_count, total_size, cover_thumb_version = member_stats(session, project.id)
    return project, asset_count, total_size, cover_thumb_version


def _failure(asset_id: str) -> dict:
    """The per-id failure shape, reused from `bulk_service` so it cannot drift."""
    return bulk_service._failure(asset_id, HTTPException(status_code=404, detail="Asset not found"))


def _membership_ids(session: Session, project_id: str) -> set[str]:
    statement = select(ProjectAsset.asset_id).where(ProjectAsset.project_id == project_id)
    return set(session.exec(statement).all())


def add_assets(project_id: str, asset_ids: List[str]) -> Tuple[List[str], List[str], List[dict]]:
    """Add existing assets to a project; returns (added, skipped, failed).

    Unknown asset ids are reported per id and never abort the rest, so the request
    is one transaction over the ids that can succeed. Adding a current member is a
    skip, which makes a repeated request idempotent instead of a duplicate row.
    """
    ids = bulk_service.unique_asset_ids(asset_ids)
    added: List[str] = []
    skipped: List[str] = []
    failed: List[dict] = []
    with Session(engine) as session:
        project = get_project(session, project_id)
        known = _known_asset_ids(session, ids)
        members = _membership_ids(session, project.id)
        stamp = _now()
        for asset_id in ids:
            if asset_id not in known:
                failed.append(_failure(asset_id))
            elif asset_id in members:
                skipped.append(asset_id)
            else:
                session.add(
                    ProjectAsset(project_id=project.id, asset_id=asset_id, role="member", position=0, added_at=stamp)
                )
                members.add(asset_id)
                added.append(asset_id)
        session.commit()
    return added, skipped, failed


def remove_assets(project_id: str, asset_ids: List[str]) -> Tuple[List[str], List[str], List[dict]]:
    """Remove project memberships; returns (removed, skipped, failed).

    Removing an asset that is not a member is a skip, not an error, and the asset
    row and its bytes are untouched - only the join row goes.
    """
    ids = bulk_service.unique_asset_ids(asset_ids)
    removed: List[str] = []
    skipped: List[str] = []
    failed: List[dict] = []
    with Session(engine) as session:
        project = get_project(session, project_id)
        known = _known_asset_ids(session, ids)
        members = _membership_ids(session, project.id)
        for asset_id in ids:
            if asset_id not in known:
                failed.append(_failure(asset_id))
            elif asset_id not in members:
                skipped.append(asset_id)
            else:
                session.execute(
                    delete(ProjectAsset).where(
                        ProjectAsset.project_id == project.id,
                        ProjectAsset.asset_id == asset_id,
                    )
                )
                members.discard(asset_id)
                removed.append(asset_id)
        session.commit()
    return removed, skipped, failed
