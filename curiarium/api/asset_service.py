import io
import json
import logging
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple
from uuid import uuid4
from zipfile import BadZipFile, ZipFile

from fastapi import HTTPException, Request
from PIL import Image
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

import audit
import folder_paths
import move_service
from asset_file_service import delete_all_asset_files
from auth import AuthContext
from config import IMPORT_MAX_BYTES, MOUNT_IMPORT_PATH
from db import STORAGE, THUMBS, engine
from file_utils import FilenameHasPath, build_import_filename, mime_from_content_type, sanitize_filename
from models import Asset, Folder
from prepared_print import inspect_prepared_print
from schemas import ImportRequest
from settings_service import get_storage_template

log = logging.getLogger(__name__)

STORAGE_TEMPLATE_TOKENS = ("folder", "collection", "tags", "creator", "model", "name", "filename", "id")
# Retired from the settings token picker (ADR 0003) but still validated and
# rendered: an install whose saved template already contains {collection} must
# keep working, and old clients must keep getting a usable path. Only the
# advertised list shrinks - never the valid-token set.
DEPRECATED_STORAGE_TEMPLATE_TOKENS = ("collection",)
# How many ids one `reconcile_thumb_versions` UPDATE touches. SQLite caps bound
# parameters, and one `IN (...)` over a large library would hold a single write
# transaction long enough to starve uploads.
THUMB_VERSION_RECONCILE_CHUNK = 500
# The stored-thumbnail ceiling, in DEVICE pixels, and the PNG encoder's deflate
# level. The ceiling is ONE decision: `thumb_regenerate.py` reads THUMB_MAX_EDGE
# to answer "is this thumb old?", and the browser's `SNAPSHOT_MAX_DEVICE_EDGE`
# (`curiarium/web/src/lib/snapshotRenderer.ts`) is pinned equal to it by
# `tests/test_pillow_thumbnails.py`, so the client and the server cannot drift
# about how big a preview may be. Never upscaling is Pillow's own behaviour
# (`Image.thumbnail` only shrinks) and stays pinned by a test.
#
# PNG, ALWAYS (Mf-97xo). A generated preview is a transparent canvas around the
# model, and JPEG cannot carry alpha, so flattening it onto a canvas colour baked
# a white square into every card in a dark theme. The alpha is preserved instead
# and the card's own surface shows through in all five palettes. `optimize=False`
# on purpose: the second pass buys a few percent on a file written once and read
# many times, at the cost of a slower writer.
THUMB_MAX_EDGE = 1024
THUMB_PNG_COMPRESS_LEVEL = 6
# The thumbnail artifact suffixes, PNG first. PNG is what this build publishes; a
# JPEG is what a pre-PNG build left behind, so every read, sweep and cleanup
# probes in THIS order and no module writes its own literal list.
THUMB_PNG_SUFFIX = ".png"
THUMB_LEGACY_JPEG_SUFFIX = ".jpg"
THUMB_SUFFIXES = (THUMB_PNG_SUFFIX, THUMB_LEGACY_JPEG_SUFFIX)
_TOKEN_RE = re.compile(r"\{([a-z_]+)\}")
_INVALID_SEGMENT_RE = re.compile(r'[<>:"|?*\x00-\x1f]')


def sanitize_path_segment(value: str, fallback: str) -> str:
    cleaned = _INVALID_SEGMENT_RE.sub("_", (value or "").strip())
    cleaned = cleaned.replace("/", "_").replace("\\", "_").strip(" .")
    if cleaned in {"", ".", ".."}:
        cleaned = fallback
    return cleaned[:120]


def validate_storage_template(template: str) -> str:
    normalized = (template or "").strip().replace("\\", "/").strip("/")
    if not normalized:
        raise HTTPException(status_code=400, detail="Storage template cannot be empty")
    tokens = _TOKEN_RE.findall(normalized)
    unknown = sorted(set(tokens) - set(STORAGE_TEMPLATE_TOKENS))
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown storage token: {{{unknown[0]}}}")
    if normalized.count("{filename}") != 1:
        raise HTTPException(status_code=400, detail="Storage template must contain {filename} exactly once")
    if "{filename}" not in normalized.split("/")[-1]:
        raise HTTPException(status_code=400, detail="{filename} must be in the final path segment")
    if "{" in _TOKEN_RE.sub("", normalized) or "}" in _TOKEN_RE.sub("", normalized):
        raise HTTPException(status_code=400, detail="Storage template contains an invalid token")
    if any(part in {"", ".", ".."} for part in normalized.split("/")):
        raise HTTPException(status_code=400, detail="Storage template contains an unsafe path segment")
    return normalized


def sample_storage_path(template: str) -> str:
    safe_template = validate_storage_template(template)
    return safe_template.format(
        folder="Props/Workshop",
        collection="Tabletop",
        tags="Print in place + Useful",
        creator="Example creator",
        model="Cable clip",
        name="Cable clip",
        filename="Cable clip.3mf",
        id="a1b2c3d4",
    )


def folder_relative_path(session: Session, folder_id: Optional[str]) -> str:
    """The directory a folder's own row names, converged; `Unassigned` at root.

    Read from the row, not re-derived from names: a deduped `Foo (2)` must render
    the directory its row points at, or a new file is written somewhere no row
    describes - a directory the tree can show but nothing owns.
    """
    if not folder_id:
        return "Unassigned"
    return folder_paths.converge_ancestor_paths(session, folder_id) or "Unassigned"


def render_storage_path(asset: Asset, session: Session, template: Optional[str] = None) -> str:
    safe_template = validate_storage_template(template or get_storage_template())
    try:
        tags = json.loads(asset.tags_json or "[]")
    except Exception:
        tags = []
    tag_label = " + ".join(str(tag).strip() for tag in tags if str(tag).strip()) or "Untagged"
    values = {
        "folder": folder_relative_path(session, asset.folder_id),
        "collection": sanitize_path_segment(asset.collection or "Uncollected", "Uncollected"),
        "tags": sanitize_path_segment(tag_label, "Untagged"),
        "creator": sanitize_path_segment(asset.creator or "Unknown creator", "Unknown creator"),
        "model": sanitize_path_segment(asset.name or Path(asset.filename).stem, "Model"),
        "name": sanitize_path_segment(asset.name or Path(asset.filename).stem, "Model"),
        "filename": sanitize_filename(asset.filename),
        "id": asset.id,
    }
    rendered = safe_template.format(**values).replace("\\", "/")
    parts = [sanitize_path_segment(part, "item") for part in rendered.split("/") if part]
    if not parts:
        raise HTTPException(status_code=400, detail="Storage template produced an empty path")
    relative = Path(*parts)
    candidate = (STORAGE / relative).resolve()
    storage_root = STORAGE.resolve()
    if candidate == storage_root or storage_root not in candidate.parents:
        raise HTTPException(status_code=400, detail="Storage template resolved outside the storage directory")
    return relative.as_posix()


def model_name_from_filename(filename: str) -> str:
    return sanitize_path_segment(Path(filename or "model").stem, "Model")


class AssetFilenameError(HTTPException):
    """A name with no extension: a defect of one entry, not of the whole request.

    The status and the detail are exactly what this path has always answered
    (``400`` / ``"Asset filename must include an extension"``), because clients
    depend on the string; only the class is new, so a caller can tell this
    per-entry defect from every other 400.

    The per-entry classifier in ``zip_service`` matches this class by identity
    (``isinstance``), and the status code alone is not enough: a storage-template
    failure is also a 400, and the 413 overspend raise lives inside the same
    ``try``, so a blanket ``status_code in (400, 409)`` would swallow either one
    into ``failed``.
    """

    def __init__(self) -> None:
        super().__init__(status_code=400, detail="Asset filename must include an extension")


def filename_for_model_name(name: str, current_filename: str) -> str:
    """The filename `name` takes, keeping the stored file's own extension.

    The extension comes from `current_filename`, the row's own value, and the
    two doors that reach here (`POST /asset/{id}/rename` and the metadata
    editor) answer 400 rather than the 500 a bare `ValueError` becomes: a
    backslash is a legal POSIX filename character, so `Path("thing.stl\\v2")`
    has the suffix `.stl\\v2` and the renderer refuses it. The row's filename is
    what is wrong, so the 400 names it rather than the new name being applied.
    """
    extension = Path(current_filename or "").suffix
    if not extension:
        raise AssetFilenameError()
    try:
        return sanitize_filename(f"{sanitize_path_segment(name, 'Model')}{extension}")
    except FilenameHasPath:
        raise HTTPException(
            status_code=400,
            detail=f"Asset filename must not contain a path: {current_filename!r}",
        ) from None


def model_name_for_rename(name: str, current_filename: str) -> str:
    """Base model name for a metadata edit, stripping one matching extension.

    The metadata editor is the UI's rename path and users type the file name
    they see ("widget.stl"). When that typed suffix matches the asset's own
    extension it is stripped, so the rename yields "widget.stl" instead of
    doubling it; a mismatched suffix ("widget.gcode" on an .stl file) is kept as
    typed. A name that is only the extension collapses to empty and is a 400.

    ``POST /asset/{asset_id}/rename`` keeps its own filename semantics (it
    splits an extension off the typed filename); only this path is extension-
    safe, so ``filename_for_model_name`` stays unchanged for creation paths.
    """
    candidate = name.strip()
    extension = Path(current_filename or "").suffix
    if extension and candidate.lower().endswith(extension.lower()):
        candidate = candidate[: -len(extension)].strip()
    if not candidate:
        raise HTTPException(status_code=400, detail="Name cannot be empty")
    return candidate


def folder_name_index(session: Session, folder_id: Optional[str]) -> set[str]:
    """Case-folded names taken in one folder, read as columns only.

    The one definition of "a name in this folder": ``model_names_in_folder``
    delegates here when it has nothing to exclude, and the library scan pre-checks
    a derived name against it, so the scan and the 409 classifier can never
    disagree. ``folder_id=None`` stays an ``IS NULL`` comparison because the index
    buckets unfiled rows under ``COALESCE(folder_id, '')``.

    Columns only on purpose: the scan calls this once per directory with new
    files and must not materialise a whole folder's rows to do it.
    """
    statement = select(Asset.name, Asset.filename).where(Asset.folder_id == folder_id)
    return {
        (name or model_name_from_filename(filename)).casefold()
        for name, filename in session.exec(statement).all()
    }


def model_names_in_folder(session: Session, folder_id: Optional[str], exclude_id: Optional[str] = None) -> set[str]:
    """Case-folded model names in one folder, matching the unique index's scope.

    Delegates to ``folder_name_index`` whenever there is nothing to exclude, so
    there is exactly one definition of what a taken name is.

    ``folder_id=None`` stays an ``IS NULL`` comparison because the index buckets
    unfiled rows under COALESCE(folder_id, '') and the comparison happens in
    Python so SQLite never has to agree about case folding.
    """
    if exclude_id is None:
        return folder_name_index(session, folder_id)
    statement = select(Asset).where(Asset.folder_id == folder_id)
    return {
        (row.name or model_name_from_filename(row.filename)).casefold()
        for row in session.exec(statement)
        if row.id != exclude_id
    }


def raise_asset_conflict(
    requested_name: str,
    folder_id: Optional[str],
    storage_path: Optional[str],
    exclude_id: Optional[str] = None,
    error: Optional[BaseException] = None,
) -> None:
    """Map a unique-index collision to 409 using a fresh session.

    The failed insert is rolled back and gone, so the collision is re-identified
    from the database instead of parsed out of the IntegrityError text (SQLite
    words the expression index and the partial index differently and has changed
    that wording across versions).
    """
    with Session(engine) as session:
        name_taken = requested_name.casefold() in model_names_in_folder(session, folder_id, exclude_id)
    if name_taken:
        raise HTTPException(status_code=409, detail=f'A model named "{requested_name}" already exists in this folder') from None
    if storage_path:
        raise HTTPException(status_code=409, detail=f"Storage path already exists: {storage_path}") from None
    log.error(
        "Unclassified asset uniqueness conflict: name=%r folder_id=%r storage_path=%r",
        requested_name, folder_id, storage_path, exc_info=error,
    )
    raise HTTPException(status_code=409, detail="Asset conflicts with an existing record") from None


def unique_model_name(session: Session, requested: str, folder_id: Optional[str], exclude_id: Optional[str] = None) -> str:
    base = sanitize_path_segment(requested, "Model")
    existing = model_names_in_folder(session, folder_id, exclude_id)
    if base.casefold() in existing:
        raise HTTPException(status_code=409, detail=f'A model named "{base}" already exists in this folder')
    return base


def available_model_name(session: Session, requested: str, folder_id: Optional[str], exclude_id: Optional[str] = None) -> str:
    base = sanitize_path_segment(requested, "Model")
    existing = model_names_in_folder(session, folder_id, exclude_id)
    candidate = base
    suffix = 2
    while candidate.casefold() in existing:
        candidate = f"{base} ({suffix})"
        suffix += 1
    return candidate


def managed_asset_path(asset: Asset) -> Path:
    relative = asset.storage_path or f"{asset.id}/{asset.filename}"
    return STORAGE / relative


def is_mount_source_allowed(path: Path) -> bool:
    if not MOUNT_IMPORT_PATH:
        return False
    try:
        root = Path(MOUNT_IMPORT_PATH).resolve()
        candidate = path.resolve()
    except Exception:
        return False
    return candidate == root or root in candidate.parents


def asset_bytes_path(asset: Asset) -> Optional[Path]:
    """Where a registered row's bytes are, or None when they are not there.

    The managed copy first, then the mount source - the idiom three call sites
    each carried before this helper existed (`backfill_embedded_thumbnails`,
    `inspect_asset_prepared_print` and the prepared-print backfill in
    `asset_file_service`). Deliberately NOT `resolve_asset_file`, which also
    refuses a source path outside the configured mount: a READ-ONLY pass over an
    already-registered row (extracting its preview, reading its prepared metadata)
    has no reason to re-decide that, and the backfill it replaces never did.
    """
    managed = managed_asset_path(asset)
    if managed.exists():
        return managed
    if asset.source_path:
        source = Path(asset.source_path)
        if source.exists():
            return source
    return None


def resolve_asset_file(asset: Asset) -> Optional[Path]:
    p = managed_asset_path(asset)
    if p.exists():
        return p
    if asset.source_path:
        source = Path(asset.source_path)
        if source.exists() and is_mount_source_allowed(source):
            return source
    return None


# Uploads stream into this app-owned directory before their rendered destination
# exists, because that path depends on form fields that may arrive after the file
# part. A move prunes the directory, so ``new_staging_path`` recreates it.
STAGING_DIRNAME = ".incoming"


def staging_dir() -> Path:
    return STORAGE / STAGING_DIRNAME


def new_staging_path() -> Path:
    directory = staging_dir()
    directory.mkdir(parents=True, exist_ok=True)
    return directory / uuid4().hex


def sweep_staging_dir() -> int:
    """Remove files a crashed or disconnected upload left behind."""
    directory = staging_dir()
    if not directory.is_dir():
        return 0
    removed = 0
    try:
        entries = list(directory.iterdir())
    except OSError:
        log.warning("Could not list staging directory %s", directory, exc_info=True)
        return 0
    for entry in entries:
        try:
            if entry.is_file() or entry.is_symlink():
                entry.unlink()
                removed += 1
        except OSError:
            log.warning("Could not remove stale staging entry %s", entry, exc_info=True)
    return removed


def prune_empty_storage_dirs(start: Path) -> None:
    storage_root = STORAGE.resolve()
    current = start
    while current.exists() and current.resolve() != storage_root and storage_root in current.resolve().parents:
        try:
            current.rmdir()
        except OSError:
            break
        current = current.parent


def _relative_storage_path(path: Path) -> str:
    """Express an absolute storage path relative to the library root."""
    try:
        return path.resolve().relative_to(STORAGE.resolve()).as_posix()
    except ValueError:
        raise HTTPException(status_code=400, detail="Asset path resolved outside the storage directory") from None


def _hardlink_move(old_path: Path, new_path: Path) -> None:
    """Move bytes by linking then unlinking. Owned by `move_service`; kept here as the name this module's callers use.

    A one-line delegation and not a second implementation: `move_service` is the
    one arbiter of the bytes (`archive_service` and `snapshot_service` import
    `_move_without_clobber` from HERE, so the names stay where they are found).
    """
    move_service._hardlink_move(old_path, new_path)


def _move_without_clobber(old_path: Path, new_path: Path) -> bool:
    """Move bytes so new_path is either created by us or left untouched.

    A one-line delegation to `move_service.move_bytes`, which is the one
    arbiter: `os.link` primary because it is atomic and refuses an existing
    destination, the locked `os.rename` fallback for a filesystem that cannot
    hardlink (and for a directory, which `os.link` refuses with `EPERM`). False
    means the destination was occupied; `EXDEV` surfaces as a bare `OSError`
    carrying that errno, exactly as the rename always did.

    The two cross-boundary importers are deliberate and stay: `archive_service`
    publishes a staged extraction and `snapshot_service` publishes a downloaded
    file, and both need the no-clobber publish without a ledger entry.
    """
    return move_service.move_bytes(old_path, new_path)


def move_managed_file(old_path: Path, new_path: Path) -> bool:
    """Publish one managed file or directory into its path and prune the directory it vacated.

    The absolute-path edge of the move primitive: `routers/uploads` and
    `asset_file_service` publish streamed bytes through it. It writes NO ledger
    entry - publishing an upload is not a product move, and a row per upload would
    bury the moves an operator made. Everything that relocates an operator's file
    (a rename, a folder change, an arrange, a folder rename) goes through
    `move_service.move`, which records the ledger entry and the rows in the
    caller's transaction.
    """
    return move_service.move_managed_file(old_path, new_path)


def restore_moved_file(moved: bool, old_path: Path, new_path: Path) -> None:
    """Best-effort undo of a file move whose row update did not commit.

    The undo is no-clobber for the same reason the forward move is: the move
    only proves new_path was free at that moment, not that old_path stays free
    afterwards - another request can claim the vacated name in the rollback
    window. A plain rename back would then destroy that file's bytes, so an
    occupied old_path makes the undo give up and log instead; the moved bytes
    remain at new_path for an operator to reconcile.
    """
    if not moved:
        return
    try:
        old_path.parent.mkdir(parents=True, exist_ok=True)
        if not _move_without_clobber(new_path, old_path):
            log.warning(
                "Could not undo asset move %s -> %s: destination occupied; bytes remain at %s",
                old_path,
                new_path,
                new_path,
            )
            return
        prune_empty_storage_dirs(new_path.parent)
    except OSError:
        log.exception("Failed to undo asset move %s -> %s", old_path, new_path)


def rename_asset_in_place(asset: Asset, old_path: Path, filename: str) -> bool:
    """Rename an asset's managed file inside its current directory.

    The storage template is never rendered here: only the basename changes, so a
    template containing {tags} or {creator} cannot move a file during a rename.

    The move is `move_service.move`, inside the session the row already lives in
    (the caller commits; a rollback takes the ledger row with the storage_path it
    described), under an intent that names both ends so renaming back later is a
    new intent rather than a refusal. A row with no bytes on disk - a mounted
    no-copy asset, which the routes refuse to rename anyway - has nothing to
    relocate and nothing to record, so it keeps `move_managed_file`'s exact
    answer including its 409 precedence.
    """
    new_path = old_path.parent / filename
    target = _relative_storage_path(new_path)
    if not old_path.exists():
        move_managed_file(old_path, new_path)
        asset.storage_path = target
        return False
    session = Session.object_session(asset)
    if session is None:
        moved = move_managed_file(old_path, new_path)
    else:
        source = _relative_storage_path(old_path)
        moved = move_service.move(
            [move_service.Pair(source, target, move_service.KIND_FILE)],
            intent=f"asset.rename:{asset.id}:{source}->{target}",
            key=asset.id,
            session=session,
        ).moved
    asset.storage_path = target
    return moved


def _folder_member_directory(session: Session, folder_id: str, exclude_asset_id: Optional[str]) -> Optional[str]:
    """Directory of the first stored asset in the folder, "." for the root, None if none."""
    statement = (
        select(Asset)
        .where(Asset.folder_id == folder_id, Asset.storage_path.is_not(None))
        .order_by(Asset.id)
    )
    for row in session.exec(statement):
        if row.id == exclude_asset_id:
            continue
        return Path(row.storage_path).parent.as_posix()
    return None


def folder_storage_directory(session: Session, folder_id: Optional[str], exclude_asset_id: Optional[str] = None) -> Path:
    """Return the directory a folder owns, taking the disk as the source of truth.

    Order: the folder's own storage_path; else the directory of one of its
    already-stored assets (library-scan folders have storage_path NULL but their
    files live somewhere real); else a newly converged path derived from the
    folder names. Unfiled assets (folder_id None) belong at the storage root.
    """
    if not folder_id:
        return STORAGE
    folder = session.get(Folder, folder_id)
    if not folder:
        raise HTTPException(status_code=400, detail="Folder not found")
    relative = folder.storage_path
    if relative is None:
        relative = _folder_member_directory(session, folder_id, exclude_asset_id)
    if relative is None:
        relative = folder_paths.converge_ancestor_paths(session, folder_id)
    return (STORAGE / relative) if relative else STORAGE


def move_asset_to_folder(
    asset: Asset,
    session: Session,
    old_path: Path,
    folder_id: Optional[str],
    *,
    audit_ctx: Optional[audit.AuditContext] = None,
    events: tuple = (),
) -> bool:
    """Move an asset's managed file into the directory its new folder owns.

    Through `move_service.move`, in the CALLER's session: the audit row, the
    ledger row, the asset's `storage_path` and the move's own bytes are one
    transaction, so a rollback cannot leave the ledger describing a relocation
    the database never agreed to. When the target is where the file already is
    the pair would say nothing, so no ledger row is written and only the row is
    (re)assigned, which is what this function always did.
    """
    new_path = folder_storage_directory(session, folder_id, exclude_asset_id=asset.id) / asset.filename
    target = _relative_storage_path(new_path)
    source = _relative_storage_path(old_path)
    if target == source:
        asset.storage_path = target
        return False
    moved = move_service.move(
        [move_service.Pair(source, target, move_service.KIND_FILE)],
        intent=f"asset.folder:{asset.id}:{source}->{target}",
        key=asset.id,
        ctx=audit_ctx,
        events=events,
        session=session,
    ).moved
    asset.storage_path = target
    return moved


def move_asset_to_folder_by_id(asset_id: str, folder_id: Optional[str], *, audit_ctx: Optional[audit.AuditContext]) -> Asset:
    """Move one asset into a folder: the single-item and batch routes share this.

    Order matters and is why this is not inlined in the routes. The audit row is
    staged before the bytes move - `move_service.move` stages it after the ledger
    row and before the first relocation - so a failed audit insert can never leave the
    file relocated while the row still describes the old location. The no-clobber
    move must happen before ``folder_id`` is assigned, otherwise an autoflush
    exposes the moving asset as a witness for its own target directory, and a
    row update that loses a uniqueness race must put the moved bytes back.

    Staging only adds the row to this session, which the move's own queries then
    autoflush inside the same transaction: harmless, because a failure rolls the
    insert and the row update back together.

    A move to the folder the asset is already in changes nothing, so it writes
    no audit row: the log records what happened, not what was asked.
    """
    with Session(engine) as s:
        asset = s.get(Asset, asset_id)
        if not asset:
            raise HTTPException(404)
        previous_folder_id = asset.folder_id
        old_path = managed_asset_path(asset)
        folder_id = folder_id or None
        if folder_id:
            folder = s.get(Folder, folder_id)
            if not folder:
                raise HTTPException(status_code=400, detail="Folder not found")
            unique_model_name(s, asset.name, folder.id, exclude_id=asset.id)
        else:
            unique_model_name(s, asset.name, None, exclude_id=asset.id)
        if folder_id != previous_folder_id:
            events = (audit.Event(audit.ASSET_MOVE, asset_id, {"folder_id": folder_id}),)
        else:
            events = ()
        # Move before assigning folder_id: an autoflush must not expose the moving
        # asset as a witness for its own target directory.
        moved = move_asset_to_folder(asset, s, old_path, folder_id, audit_ctx=audit_ctx, events=events)
        asset.folder_id = folder_id
        new_path = managed_asset_path(asset)
        # Rollback expires the row, so the conflict classifier gets locals.
        conflict_name = asset.name
        new_relative = asset.storage_path if moved else None
        s.add(asset)
        try:
            s.commit()
        except IntegrityError:
            s.rollback()
            restore_moved_file(moved, old_path, new_path)
            raise_asset_conflict(conflict_name, folder_id, new_relative, exclude_id=asset_id)
        s.refresh(asset)
        return asset


def image_header_size(path: Path) -> Optional[Tuple[int, int]]:
    """A stored image's pixel size, read from its HEADER - no pixel decode.

    ``Image.open`` parses the format header lazily; ``.size`` is the dimension
    from the SOF/metadata block, so answering "how big is this thumbnail, and how
    big is the file it came from?" costs one open and no decode work. That is what
    lets ``thumb_regenerate`` decide staleness without a stored geometry column
    and without a migration. ``None`` for anything Pillow cannot identify - a
    corrupt thumbnail is then simply not "old", and a corrupt source cannot be
    measured against the ceiling.
    """
    try:
        with Image.open(path) as image:
            return image.size
    except Exception:
        return None


def stored_thumb_path(asset_id: str) -> Optional[Path]:
    """The thumbnail file this library holds for `asset_id`, if any.

    One probe order for every sweep, so "is there a thumb?" cannot be answered
    two ways: PNG first, because that is what the writer publishes now, then the
    JPEG a pre-PNG build left behind. `None` when neither exists.
    """
    for suffix in THUMB_SUFFIXES:
        candidate = THUMBS / f"{asset_id}{suffix}"
        if candidate.exists():
            return candidate
    return None


def save_thumb_image(asset_id: str, image: Image.Image) -> Optional[str]:
    """Encode one generated preview and publish it as `THUMBS/<id>.png`.

    PNG, ALWAYS. A canvas render is transparent around the model and JPEG has no
    alpha channel, so the only way to store one as JPEG is to composite it onto
    a canvas colour - which is a baked-in white square on a dark card. Here the
    alpha survives: `RGBA` and `LA` (and a palette mode that declares
    `transparency`) stay `RGBA`, `RGB`/`L` are already storable, and a mode PNG
    cannot carry (CMYK and friends) becomes `RGB`.
    """
    tmp_path: Optional[Path] = None
    try:
        thumb = THUMBS / f"{asset_id}{THUMB_PNG_SUFFIX}"
        image.load()
        if image.mode in {"RGBA", "LA"} or "transparency" in image.info:
            image = image.convert("RGBA")
        elif image.mode not in {"RGB", "L"}:
            image = image.convert("RGB")
        image.thumbnail((THUMB_MAX_EDGE, THUMB_MAX_EDGE))
        with tempfile.NamedTemporaryFile(delete=False, dir=THUMBS, suffix=THUMB_PNG_SUFFIX) as tmp:
            tmp_path = Path(tmp.name)
        image.save(tmp_path, format="PNG", compress_level=THUMB_PNG_COMPRESS_LEVEL, optimize=False)
        tmp_path.replace(thumb)
        _discard_legacy_jpeg(asset_id)
        # Bump after the publish, in its own session and its own catch: a DB
        # fault here must not turn a healthy PNG upload into a 500 (the
        # blanket catch below returns None), and a fixture without a database
        # is not a reason to lose the file. Invariant: every ingress (upload,
        # zip import, library scan, the 3MF extractor and the
        # thumbnail-generated route) has committed its Asset row before this
        # runs, so the UPDATE always finds a row.
        try:
            with Session(engine) as session:
                session.execute(
                    update(Asset)
                    .where(Asset.id == asset_id)
                    .values(thumb_version=Asset.thumb_version + 1)
                )
                session.commit()
        except Exception:
            log.exception("thumb_version bump failed for asset %s", asset_id)
        return f"/thumb/{asset_id}{THUMB_PNG_SUFFIX}"
    except Exception:
        return None
    finally:
        if tmp_path:
            tmp_path.unlink(missing_ok=True)


def _discard_legacy_jpeg(asset_id: str) -> None:
    """Remove the JPEG a pre-PNG build wrote for this asset, best effort.

    This runs AFTER the PNG is published, so the read path (PNG-first) always
    finds the fresh file first: an unlink that fails leaves two artifacts, never
    zero. Its own blanket catch is deliberate - a cleanup fault must not turn a
    successful encode into `None`, which would lose the `thumb_version` bump and
    the returned URL with it. A successful cleanup normally leaves exactly one
    artifact.
    """
    try:
        (THUMBS / f"{asset_id}{THUMB_LEGACY_JPEG_SUFFIX}").unlink(missing_ok=True)
    except Exception:
        log.exception("legacy JPEG thumbnail could not be removed for asset %s", asset_id)


def save_thumb(asset_id: str, src: Path) -> Optional[str]:
    try:
        with Image.open(src) as image:
            return save_thumb_image(asset_id, image)
    except Exception:
        return None


def save_thumb_bytes(asset_id: str, data: bytes) -> Optional[str]:
    try:
        with Image.open(io.BytesIO(data)) as image:
            return save_thumb_image(asset_id, image)
    except Exception:
        return None


# The largest embedded preview this side will parse: a `.3mf` is a zip, and a
# hostile one can declare a member far larger than any real render. Shared by the
# extractor and by `model_preview_header_size`, so "which image is the preview"
# and "how big is it" cannot disagree about which member they are looking at.
EMBEDDED_THUMB_MAX_BYTES = 16 * 1024 * 1024


def _embedded_preview_names(archive: ZipFile) -> List[str]:
    """The preview images a `.3mf` embeds, best candidate first.

    A `.3mf` names its render `metadata/thumbnail.png` by convention; the other
    spellings are accepted so an exporter that writes a differently-cased or
    nested preview still gets a thumbnail. Ordering is fixed so the extractor and
    the geometry reader always pick the same member.
    """
    image_names = [
        name for name in archive.namelist()
        if Path(name).suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}
        and "thumbnail" in Path(name).name.lower()
    ]
    priorities = {
        "metadata/thumbnail.png": 0,
        "3d/thumbnail.png": 1,
        "thumbnail.png": 2,
    }
    image_names.sort(key=lambda name: (priorities.get(name.lower().lstrip("/"), 10), len(name)))
    return image_names


def extract_3mf_thumbnail(asset_id: str, src: Path) -> Optional[str]:
    if src.suffix.lower() != ".3mf" or not src.exists():
        return None
    try:
        with ZipFile(src) as archive:
            for name in _embedded_preview_names(archive):
                info = archive.getinfo(name)
                if info.file_size > EMBEDDED_THUMB_MAX_BYTES:
                    continue
                saved = save_thumb_bytes(asset_id, archive.read(info))
                if saved:
                    return saved
    except (BadZipFile, KeyError, OSError):
        return None
    return None


def model_preview_header_size(src: Path) -> Optional[Tuple[int, int]]:
    """The pixel size of the preview a `.3mf` embeds, from its HEADER - no decode.

    A `.3mf` is a zip, so `image_header_size` cannot open it: `regenerate-stale`
    needs the geometry the extractor would PRODUCE from the archive, which is the
    geometry of the same member `extract_3mf_thumbnail` picks (one ordering, one
    candidate, so the "is it old?" answer and a re-encode cannot disagree). Only
    the header of that member is parsed, never its pixels. `None` when the
    archive, the member or its header cannot be read - the same "cannot be
    measured" answer `image_header_size` gives for an undecodable file.
    """
    if src.suffix.lower() != ".3mf" or not src.exists():
        return None
    try:
        with ZipFile(src) as archive:
            for name in _embedded_preview_names(archive):
                info = archive.getinfo(name)
                if info.file_size > EMBEDDED_THUMB_MAX_BYTES:
                    continue
                with Image.open(io.BytesIO(archive.read(info))) as image:
                    return image.size
    except Exception:
        return None
    return None


def ensure_model_thumbnail(asset_id: str, src: Path) -> Optional[str]:
    existing = stored_thumb_path(asset_id)
    if existing is not None:
        return f"/thumb/{existing.name}"
    return extract_3mf_thumbnail(asset_id, src)


def inspect_asset_prepared_print(asset: Asset, src: Optional[Path] = None) -> Optional[dict]:
    # `inspect_prepared_print` self-gates on the filename suffix, so a primary
    # `.gcode`/`.gco`/`.bgcode` asset keeps its own prepared metadata too.
    candidate = src or asset_bytes_path(asset)
    return inspect_prepared_print(candidate, asset.filename) if candidate is not None else None


def reconcile_thumb_versions() -> int:
    """Repair `asset.thumb_version` for rows written before migration 013.

    Migration 013 gives every existing row 0, which means "no thumbnail" -
    correct for a row that never had one, wrong for the rows whose
    `THUMBS/<id>.png` (or a pre-PNG build's `<id>.jpg`) already exists. This
    walks the directory once by name (one names-only `scandir`, no stat per
    entry), strips either suffix and dedupes by asset id, then bumps exactly the
    rows still at 0, so the listing stops statting as soon as boot finishes.

    It runs in its own daemon thread rather than inside
    `backfill_embedded_thumbnails`: that one only inspects `.3mf` assets and
    may be a no-op for an install without any, while this repair applies to
    every thumbnail on disk. Coupling them would make one silently dependent
    on the other.

    The updates are chunked because a single `IN (...)` over a 100k-entry
    library would hold one long SQLite write transaction and starve uploads,
    and SQLite caps bound parameters anyway. The `thumb_version = 0` guard is
    load-bearing: it makes this commute with a concurrent 3MF backfill, whose
    fresh bumps must never be reset or double-counted.

    A missing or unreadable `THUMBS` is logged and returns 0, never raised -
    this runs in a daemon thread. The repair is one-time; if it cannot finish,
    the only symptom is a cosmetic `thumb_url: null` until the next boot. A
    failing chunk stops the sweep the same way, because a lock timeout repeats
    for every later chunk and the sweep is idempotent, so the next boot retries.
    """
    try:
        with os.scandir(THUMBS) as entries:
            names = [entry.name for entry in entries]
    except OSError:
        log.exception("thumb_version reconcile could not read %s", THUMBS)
        return 0
    asset_ids: List[str] = []
    seen: set[str] = set()
    for name in names:
        for suffix in THUMB_SUFFIXES:
            if not name.endswith(suffix):
                continue
            asset_id = name[: -len(suffix)]
            # A library mid-migration can hold both suffixes for one asset; the
            # UPDATE must see the id once, not once per artifact.
            if asset_id not in seen:
                seen.add(asset_id)
                asset_ids.append(asset_id)
            break
    repaired = 0
    for start in range(0, len(asset_ids), THUMB_VERSION_RECONCILE_CHUNK):
        chunk = asset_ids[start : start + THUMB_VERSION_RECONCILE_CHUNK]
        try:
            with Session(engine) as session:
                result = session.execute(
                    update(Asset)
                    .where(Asset.id.in_(chunk), Asset.thumb_version == 0)
                    .values(thumb_version=Asset.thumb_version + 1)
                )
                session.commit()
            repaired += result.rowcount
        except Exception:
            log.exception("thumb_version reconcile could not update a chunk of %s row(s)", len(chunk))
            break
    log.info("thumb_version reconcile repaired %s asset row(s)", repaired)
    return repaired


def backfill_embedded_thumbnails() -> None:
    with Session(engine) as session:
        assets = list(session.exec(select(Asset).where(Asset.filename.like("%.3mf"))))
    for asset in assets:
        if stored_thumb_path(asset.id) is not None:
            continue
        src = asset_bytes_path(asset)
        if src is None:
            continue
        ensure_model_thumbnail(asset.id, src)


@dataclass(frozen=True)
class AssetOrigin:
    """Where one asset row came from: the username snapshot, the path that made it,
    and the audit context that row records under.

    `for_principal` is the ONE place that answers "is there a principal on this
    request?" for asset attribution, so a future auth-mode change edits this seam
    instead of every creation route. It is an explicit value, not a contextvar:
    the scan (a raw threading.Thread), the import paths (anyio.to_thread and its
    task groups) and the request handlers do not share contextvar semantics.
    """

    created_by: Optional[str] = None
    created_via: str = "system"
    audit_ctx: Optional[audit.AuditContext] = None

    @classmethod
    def for_principal(cls, request: Request, context: Optional[AuthContext], created_via: str) -> "AssetOrigin":
        return cls(
            created_by=None if context is None else context.username,
            created_via=created_via,
            audit_ctx=audit.context_for(request, context),
        )


def create_asset_record(
    filename: str,
    mime: str,
    title: Optional[str],
    notes: Optional[str],
    tags: List[str],
    folder_id: Optional[str],
    source_path: Optional[str] = None,
    *,
    origin: Optional[AssetOrigin] = None,
) -> Asset:
    """Insert one asset row and stamp who added it and through which door.

    `origin=None` means nobody on a request path made this row: it honestly
    records (NULL, 'system') and writes no audit row (`audit.stage` no-ops on a
    None context).
    """
    origin = origin or AssetOrigin()
    with Session(engine) as s:
        name = unique_model_name(s, title or model_name_from_filename(filename), folder_id)
        asset = Asset(
            name=name,
            filename=filename_for_model_name(name, filename),
            mime=mime,
            size=0,
            title=name,
            notes=notes,
            tags_json=json.dumps([t.strip() for t in tags if t.strip()]),
            folder_id=folder_id,
            source_path=source_path,
            created_by=origin.created_by,
            created_via=origin.created_via,
        )
        asset.storage_path = render_storage_path(asset, s)
        # Rollback expires the instance, so every value the conflict classifier
        # needs is captured here.
        storage_path = asset.storage_path
        s.add(asset)
        # Same session, same transaction, before the commit: fail-closed, and the
        # audit row's target IS the asset id, so GET /audit?target=<id> finds it.
        audit.stage(s, origin.audit_ctx, audit.asset_create_event(asset.id, origin.created_via, name))
        try:
            s.commit()
        except IntegrityError:
            # two uploads can pass the pre-check together; the unique indexes are
            # the real arbiter, so the loser is a 409 and never a 500
            s.rollback()
            raise_asset_conflict(name, folder_id, storage_path)
        s.refresh(asset)
    return asset


def finalize_asset_record(asset_id: str, size: int, mime: Optional[str] = None) -> Optional[Asset]:
    with Session(engine) as s:
        db_a = s.get(Asset, asset_id)
        if not db_a:
            return None
        db_a.size = size
        if mime:
            db_a.mime = mime
        prepared = inspect_asset_prepared_print(db_a)
        if prepared:
            db_a.prepared_metadata_json = json.dumps(prepared)
        s.add(db_a)
        s.commit()
        s.refresh(db_a)
        return db_a


def cleanup_asset(asset_id: str) -> None:
    """Remove a row created by a failed upload and best-effort its bytes.

    The dependent ``AssetFile`` rows go first: migration 007 turns on
    ``PRAGMA foreign_keys``, so an asset row with remaining children would now
    fail the delete instead of orphaning them. The unlink/prune afterwards stays
    best-effort for the same reason as ``trash_service.trash_asset`` - bytes
    that cannot be removed must not keep the row alive.
    """
    managed_path: Optional[Path] = None
    with Session(engine) as s:
        a = s.get(Asset, asset_id)
        if a:
            managed_path = managed_asset_path(a)
    delete_all_asset_files(asset_id)
    with Session(engine) as s:
        a = s.get(Asset, asset_id)
        if a:
            s.delete(a)
            s.commit()
    try:
        if managed_path and managed_path.exists():
            parent = managed_path.parent
            managed_path.unlink(missing_ok=True)
            prune_empty_storage_dirs(parent)
        for suffix in THUMB_SUFFIXES:
            (THUMBS / f"{asset_id}{suffix}").unlink(missing_ok=True)
    except Exception:
        pass


def stream_response_to_file(resp, dest: Path) -> int:
    size = 0
    with open(dest, "wb") as f:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            if size > IMPORT_MAX_BYTES:
                raise HTTPException(status_code=413, detail="Imported file exceeds size limit")
            f.write(chunk)
    return size


def persist_asset_from_response(resp, final_url: str, body: ImportRequest, *, origin: Optional[AssetOrigin] = None) -> Asset:
    content_length = resp.headers.get("Content-Length")
    if content_length:
        try:
            if int(content_length) > IMPORT_MAX_BYTES:
                raise HTTPException(status_code=413, detail="Imported file exceeds size limit")
        except ValueError:
            pass

    filename = build_import_filename(final_url, resp.headers, body.filename)
    mime = mime_from_content_type(resp.headers.get("Content-Type", ""), filename)
    asset = create_asset_record(filename, mime, body.title, body.notes, body.tags, body.folder_id, origin=origin)
    dest = managed_asset_path(asset)
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        size = stream_response_to_file(resp, dest)
        if (mime or "").startswith("image/") and dest.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".bmp"}:
            save_thumb(asset.id, dest)
        elif dest.suffix.lower() == ".3mf":
            ensure_model_thumbnail(asset.id, dest)
        refreshed = finalize_asset_record(asset.id, size, mime)
        return refreshed or asset
    except HTTPException:
        cleanup_asset(asset.id)
        raise
    except Exception as exc:
        cleanup_asset(asset.id)
        raise HTTPException(status_code=500, detail=f"Import failed: {exc}") from exc
