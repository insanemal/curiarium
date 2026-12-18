"""Split from main.py in Mf-x9dx; behaviour-preserving move."""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlmodel import Session

import audit
import storage_capabilities
from asset_service import (
    DEPRECATED_STORAGE_TEMPLATE_TOKENS,
    STORAGE_TEMPLATE_TOKENS,
    sample_storage_path,
    validate_storage_template,
)
from auth import AuthContext
from config import MOUNT_IMPORT_COPY, MOUNT_IMPORT_ENABLED, MOUNT_IMPORT_PATH
from db import engine
from permissions import require_admin, require_read
from schemas import (
    CuratorTunablesIn,
    CuratorTunablesOut,
    MountImportSettings,
    MountImportSettingsOut,
    StorageCapabilitiesOut,
    StorageSettings,
    StorageSettingsOut,
    StorageVolumeCapability,
)
from settings_service import (
    DEFAULT_STORAGE_TEMPLATE,
    STORAGE_TEMPLATE_KEY,
    curator_tunables_out,
    get_mount_import_copy,
    get_mount_import_enabled,
    get_storage_template,
    set_curator_tunables,
    set_mount_import_copy,
    set_mount_import_enabled,
    set_storage_template,
)

router = APIRouter()


@router.get("/settings/mount-import", response_model=MountImportSettingsOut)
def get_mount_import_settings(_: Optional[AuthContext] = Depends(require_admin)):
    return MountImportSettingsOut(
        enabled=get_mount_import_enabled(MOUNT_IMPORT_ENABLED),
        copy_files=get_mount_import_copy(MOUNT_IMPORT_COPY),
        path=MOUNT_IMPORT_PATH or None,
    )


@router.post("/settings/mount-import", response_model=MountImportSettingsOut)
def update_mount_import_settings(
    body: MountImportSettings,
    request: Request,
    context: Optional[AuthContext] = Depends(require_admin),
):
    # One session, one transaction: the two settings and the audit row commit or
    # roll back together.
    with Session(engine) as s:
        set_mount_import_enabled(body.enabled, session=s)
        set_mount_import_copy(body.copy_files, session=s)
        audit.stage(
            s,
            audit.context_for(request, context),
            audit.Event(
                audit.SETTINGS_MOUNT_IMPORT_UPDATE,
                "mount_import",
                {"enabled": body.enabled, "copy_files": body.copy_files},
            ),
        )
        s.commit()
    return MountImportSettingsOut(
        enabled=get_mount_import_enabled(MOUNT_IMPORT_ENABLED),
        copy_files=get_mount_import_copy(MOUNT_IMPORT_COPY),
        path=MOUNT_IMPORT_PATH or None,
    )


def storage_settings_out(template: str, moved: int = 0, skipped: int = 0) -> StorageSettingsOut:
    return StorageSettingsOut(
        template=template,
        default_template=DEFAULT_STORAGE_TEMPLATE,
        # The valid-token set is deliberately wider than the advertised set:
        # a saved {collection} template keeps rendering (ADR 0003).
        allowed_tokens=[t for t in STORAGE_TEMPLATE_TOKENS if t not in DEPRECATED_STORAGE_TEMPLATE_TOKENS],
        sample_path=sample_storage_path(template),
        moved=moved,
        skipped=skipped,
    )


@router.get("/settings/storage", response_model=StorageSettingsOut)
def get_storage_settings(_: Optional[AuthContext] = Depends(require_admin)):
    template = validate_storage_template(get_storage_template())
    return storage_settings_out(template)


@router.post("/settings/storage", response_model=StorageSettingsOut)
def update_storage_settings(
    body: StorageSettings,
    request: Request,
    context: Optional[AuthContext] = Depends(require_admin),
):
    template = validate_storage_template(body.template)
    previous = validate_storage_template(get_storage_template())
    # The template governs new uploads and imports only; existing files never move.
    with Session(engine) as s:
        set_storage_template(template, session=s)
        audit.stage(
            s,
            audit.context_for(request, context),
            audit.Event(audit.SETTINGS_STORAGE_UPDATE, STORAGE_TEMPLATE_KEY, {"from": previous, "to": template}),
        )
        s.commit()
    return storage_settings_out(template)


def storage_capabilities_out() -> StorageCapabilitiesOut:
    return StorageCapabilitiesOut(
        volumes=[
            StorageVolumeCapability(
                roles=list(volume.roles),
                path=volume.path,
                fstype=volume.fstype,
                mount_point=volume.mount_point,
                snapshot_method=volume.snapshot_method,
                usable=volume.usable,
                reason=volume.reason,
            )
            for volume in storage_capabilities.detect()
        ]
    )


@router.get("/storage/capabilities", response_model=StorageCapabilitiesOut)
def get_storage_capabilities(_: Optional[AuthContext] = Depends(require_read)):
    return storage_capabilities_out()


@router.get("/settings/curator", response_model=CuratorTunablesOut)
def get_curator_settings(_: Optional[AuthContext] = Depends(require_admin)):
    """The placement tunables and the import area, each with its DEFAULT and evidence.

    Defaults, not laws: the sibling floor, the creator floor, the dominance ratio, the
    maker page cap and the container drops floor (each drop is an immediate child
    folder holding a registered model or a registered managed archive sitting directly
    in the folder) were measured on real mounts, so
    every library may move them. The evidence sentence is served rather than written in
    the component so a change to what the number DOES changes the sentence in the same
    place. The per-library import area folder name (`import_area`) rides beside them
    with the same evidence sentence; an empty string turns the concept off.

    The body also carries the operator's two signpost word lists under `signposts`, and
    the built-ins this build ships under `signpost_defaults`, so the screen can show
    which words are this library's additions and which came with the build.
    """
    return curator_tunables_out()


@router.post("/settings/curator", response_model=CuratorTunablesOut)
def update_curator_settings(
    body: CuratorTunablesIn,
    request: Request,
    context: Optional[AuthContext] = Depends(require_admin),
):
    """Store the five tunables, optional signposts and import area, then invalidate.

    The three decide-time numbers ride `vocab_revision`, so saving one re-decides
    every cached row and opens no archive. The page cap is evidence-time: raising it
    re-PEEKS (budgeted, resumable), because a reading cap that only re-decided would
    silently do nothing. `placement_container_min_children` (`Mf-y6hs`) is a third
    kind: it shapes the NEXT suggest or rebuild queue and no placement decision, so it
    is not a `vocab_revision` reason either - saving it leaves every cached decision
    where it is. It counts DROPS (`Mf-o55s`): an immediate child folder holding a
    registered model somewhere in its subtree, or a registered managed archive sitting
    directly in the folder, so a folder of direct archive downloads can be proposed
    like a folder of drop folders.

    `import_area` (`Mf-10ov`) is a per-library folder setting that changes both the
    bundle walk and placement's evidence/pile treatment, so it rides `vocab_revision`
    too: a change re-decides every cached row. It is optional like `signposts`, so a
    five-field save leaves the stored area alone; `""` turns the concept off.

    A signpost save re-ranks and re-annotates the queue, but it re-decides NOTHING: it
    is deliberately not a `vocab_revision` reason, moves no row and opens no archive.
    `signposts` is optional, so a save that omits it leaves the stored lists alone.
    """
    import curator_cache
    import vocabulary_service

    # Explicit values, never `body.model_dump()`: the audit row records exactly the
    # keys this request supplied (the five numbers always, signposts and import_area
    # only when present) and the same key set on both sides of the change.
    values: dict = {
        "placement_min_siblings": body.placement_min_siblings,
        "placement_creator_corroboration": body.placement_creator_corroboration,
        "proposal_dominance_threshold": body.proposal_dominance_threshold,
        "placement_maker_pdf_pages": body.placement_maker_pdf_pages,
        "placement_container_min_children": body.placement_container_min_children,
    }
    if body.signposts is not None:
        values["signposts"] = body.signposts.model_dump()
    if body.import_area is not None:
        values["import_area"] = body.import_area
    with Session(engine) as s:
        previous = curator_tunables_out()
        try:
            set_curator_tunables(values, session=s)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        audit.stage(
            s,
            audit.context_for(request, context),
            audit.Event(
                audit.SETTINGS_CURATOR_UPDATE,
                "curator",
                {"from": {key: previous[key] for key in values}, "to": values},
            ),
        )
        s.commit()
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()
    return curator_tunables_out()
