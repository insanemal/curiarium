"""Fill in the thumbnails a restored library is missing (Mf-ywky).

A thumbnail is written once, when the file is registered, so a library restored
from a backup - or rsync'd with an incomplete ``thumbs/`` - keeps whatever thumbs
it brought and can never gain the rest: ``library-scan`` skips an
already-registered file by contract, and the client-generated upload door covers
model snapshots only. This module is the operation that fills the gaps.

The decision surface lives here and nowhere else, so the dry run and the run
cannot disagree about what would be written:

* **The kind comes from the SUFFIX and nothing else.** ``asset.mime`` is never
  read - `tests/test_thumb_regeneration.py` proves it from this module's AST. The
  image set is ``library_scan.IMAGE_SUFFIXES`` and the model set is
  ``file_utils``'s, so this module adds no fifth mime table and
  ``scripts/check_model_table.py`` has nothing new to police. Mf-r9fe/Mf-0ck5
  measured a slim image that ships no ``/etc/mime.types``, so a ``.webp``
  registers as ``application/octet-stream`` and is still an image; a rule that
  read the column would make this operation's answer depend on which host
  registered the row, which is the bug class it exists to route around.
* **One predicate** (``wants_thumb``) and **one list of modes** (``MODES``).
  ``fill-gaps`` is the only mode today; Mf-kynz appends ``regenerate-stale``
  there plus one arm in ``wants_thumb``, and a request for a mode this build does
  not implement is refused BY NAME at plan time instead of quietly meaning
  ``fill-gaps``.
* **One byte resolver** - ``asset_service.asset_bytes_path`` - so this module and
  the two older call sites cannot disagree about where a row's bytes are.
* **The dry run decodes nothing**: one ``os.scandir`` of ``thumbs/``, one query
  per page and one ``stat`` per candidate. That is what makes a whole-library
  plan cost milliseconds.
* **One image in memory at a time.** A measured 8596x8596 PNG decodes to ~295 MB
  RGBA plus a transient RGB copy, so batching images would be a memory bug
  dressed as a speed-up: ``save_thumb`` is called per row.

Staleness - the geometry a thumb was rendered at, which Mf-kynz needs - is
readable from the JPEG's own header (``Image.open(...).size``: no decode, 0.73 ms
measured), so neither this ticket nor that one needs a stored column or a
migration to answer "is this thumb old?".

The limits, stated rather than papered over: the runner cannot resume a step in
the middle (it fails a step a crash left ``running``); what makes a re-run cheap
instead is that every write publishes as it goes - ``save_thumb_image`` bumps
``thumb_version`` in its own session - so a fresh plan counts only the remainder.
Cancel is honoured between steps only, so a whole-library fill of a 4014-row
all-image library (~24 min at the measured 358.9 ms/thumb) runs to the end unless
it is scoped to a folder; the mitigation is that scope, not a cap that would
silently leave part of the library blank.
"""

import logging
import os
import time
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Dict, Iterator, Optional, Set

from sqlmodel import Session, select

import asset_service
import db
import library_scan
from db import engine
from file_utils import is_model_path
from models import Asset

log = logging.getLogger(__name__)

FILL_GAPS = "fill-gaps"
# The mode axis, in ONE place: `wants_thumb` refuses anything outside this tuple
# and the planner turns that refusal into a 400 that names the mode. Mf-kynz adds
# `regenerate-stale` here and one arm to `wants_thumb`; nothing else moves.
MODES = (FILL_GAPS,)
DEFAULT_MODE = FILL_GAPS

# What a row needs, decided by its suffix alone.
KIND_IMAGE = "image"
KIND_MODEL_3MF = "model_3mf"
# A model whose preview the BROWSER renders: reported as deferred, never encoded.
KIND_MODEL = "model"
KIND_UNSUPPORTED = "unsupported"
# The two kinds this operation writes itself.
SERVER_KINDS = (KIND_IMAGE, KIND_MODEL_3MF)
MODEL_3MF_SUFFIX = ".3mf"

# How many suffixes the DRY-RUN SENTENCE names. The full per-suffix census is the
# step result's `unsupported` map; the sentence is a line a human reads in the
# review dialog, so it names the largest counts and says how many it left out
# (measured: the 4014-row test library has 69 unsupported suffixes, ~900 chars).
SUMMARY_SUFFIX_LIMIT = 6

# The five role keys `OperationReviewOut.by_role` carries, zeros included, so
# `sum(by_role.values()) == members` holds here as it does for `adopt`.
ROLE_KEYS = (
    library_scan.MODEL,
    library_scan.IMAGE,
    library_scan.TEXT,
    library_scan.ARCHIVE,
    library_scan.OTHER,
)


class UnsupportedMode(ValueError):
    """A thumbnail-fill mode this build does not implement."""


def mode_from(params: dict) -> str:
    """The requested mode, defaulting to `fill-gaps`; anything else is refused by name.

    The refusal is the seam Mf-kynz inherits: a mode is a decision this build must
    make explicitly, so a caller asking for `regenerate-stale` today is told that
    this build fills gaps (rather than silently receiving a fill-gaps run it did
    not ask for and reporting a stale library as regenerated).
    """
    mode = params.get("mode", DEFAULT_MODE)
    if not isinstance(mode, str) or mode not in MODES:
        raise UnsupportedMode(
            f"mode {mode!r} is not a thumbnail-fill mode this build implements: "
            f"MODES is {MODES}. Re-encoding a thumbnail whose stored geometry is "
            "old is `regenerate-stale`, which Mf-kynz adds to MODES and to "
            "wants_thumb; this build fills gaps only."
        )
    return mode


def thumb_path(asset_id: str) -> Path:
    """The one file a thumbnail for `asset_id` lives in."""
    return db.THUMBS / f"{asset_id}.jpg"


def existing_thumbs() -> Set[str]:
    """The asset ids that already have a thumbnail, by NAME only - no `stat`.

    The same `os.scandir` idiom `reconcile_thumb_versions` uses, and the reason a
    whole-library dry run is free. An unreadable `thumbs/` answers "nothing
    exists" rather than raising: a library whose thumb directory is missing is
    exactly the case this operation exists for.
    """
    try:
        with os.scandir(db.THUMBS) as entries:
            return {entry.name[: -len(".jpg")] for entry in entries if entry.name.endswith(".jpg")}
    except OSError:
        return set()


def suffix_of(asset: Asset) -> str:
    """A row's suffix, lowercased; `""` when its name carries none."""
    return PurePosixPath(asset.filename or "").suffix.lower()


def classify(asset: Asset) -> str:
    """What a row needs, from its SUFFIX alone - `asset.mime` is never read.

    Images are `library_scan.IMAGE_SUFFIXES`, `.3mf` is split out because its
    preview is embedded in the file and extracted server-side, any other model is
    a preview the browser renders, and everything else is unsupported and
    reported by suffix so an operator can see WHY a library still has blanks.
    """
    suffix = suffix_of(asset)
    if suffix in library_scan.IMAGE_SUFFIXES:
        return KIND_IMAGE
    if suffix == MODEL_3MF_SUFFIX:
        return KIND_MODEL_3MF
    if is_model_path(asset.filename or ""):
        return KIND_MODEL
    return KIND_UNSUPPORTED


def wants_thumb(asset: Asset, mode: str, existing: Set[str]) -> bool:
    """Whether `mode` writes a thumbnail for this row. THE one predicate.

    `fill-gaps` writes only a row with no thumbnail file at all: a thumb that
    exists is never re-encoded, so a re-run is a no-op and a library restored with
    SOME thumbs keeps them byte for byte.
    """
    if mode not in MODES:
        raise UnsupportedMode(f"mode {mode!r} is not in MODES {MODES}")
    if asset.id in existing:
        return False
    return classify(asset) in SERVER_KINDS


def _counted(count: int, one: str, many: str) -> str:
    return f"{count} {one if count == 1 else many}"


@dataclass
class Tally:
    """What a dry run or a run saw, and why each row was or was not written."""

    scanned: int = 0
    written: int = 0
    by_kind: Dict[str, int] = field(default_factory=lambda: {kind: 0 for kind in SERVER_KINDS})
    by_role: Dict[str, int] = field(default_factory=lambda: {role: 0 for role in ROLE_KEYS})
    deferred: int = 0
    unsupported: Dict[str, int] = field(default_factory=dict)
    no_bytes: int = 0
    failed: int = 0

    @property
    def members(self) -> int:
        """The rows a run would write NOW - what `review.members` means here.

        A semantic borrow, stated because `OperationReviewOut` is shared: for a
        plan of this workflow `members` is not "files to adopt" but "thumbnails
        this run would write", so a review of 0 honestly means nothing to do.
        """
        return sum(self.by_kind.values())

    def count_unsupported(self, suffix: str) -> None:
        self.unsupported[suffix] = self.unsupported.get(suffix, 0) + 1

    def as_result(self, mode: str, scope: str, elapsed_ms: int) -> Dict[str, object]:
        """The step result: `OperationStepOut.result` is free-form, so this dict IS
        the per-kind progress, and a reload renders it from the stored row."""
        return {
            "mode": mode,
            "scope": scope,
            "scanned": self.scanned,
            "regenerated": self.written,
            "by_kind": dict(self.by_kind),
            "deferred": self.deferred,
            "unsupported": dict(self.unsupported),
            "no_bytes": self.no_bytes,
            "failed": self.failed,
            "elapsed_ms": elapsed_ms,
        }


def dry_run_summary(scope: str, tally: Tally) -> str:
    """The plan's one per-kind sentence, written by the server.

    The client renders it verbatim rather than re-deriving a count: the numbers
    are this census, and a library that still has blanks is told WHY (previews the
    browser renders, suffixes nothing can decode, rows whose bytes are gone).
    """
    where = f"in {scope!r}" if scope else "in the whole library"
    sentence = (
        f"fill {_counted(tally.members, 'missing thumbnail', 'missing thumbnails')} {where}: "
        f"{tally.by_kind[KIND_IMAGE]} image + {tally.by_kind[KIND_MODEL_3MF]} embedded 3MF "
        f"previews now, {_counted(tally.deferred, 'model preview', 'model previews')} "
        f"{'is' if tally.deferred == 1 else 'are'} rendered by the browser"
    )
    if tally.unsupported:
        ranked = sorted(tally.unsupported.items(), key=lambda item: (-item[1], item[0]))
        shown = ranked[:SUMMARY_SUFFIX_LIMIT]
        detail = ", ".join(f"{suffix or 'no extension'} {count}" for suffix, count in shown)
        if len(ranked) > len(shown):
            detail += f", and {len(ranked) - len(shown)} more suffixes"
        sentence += f", {_counted(sum(tally.unsupported.values()), 'unsupported file', 'unsupported files')} ({detail})"
    if tally.no_bytes:
        sentence += f", {_counted(tally.no_bytes, 'file whose bytes are gone', 'files whose bytes are gone')}"
    return sentence


def _assets(scope: str) -> Iterator[Asset]:
    """The rows in scope, one `library_scan.BATCH_SIZE` page at a time.

    Keyset by id, and a FRESH session per page: a read session held open across the
    whole run would keep a snapshot while `save_thumb_image` commits
    `thumb_version` in its own session, and this operation must never be a second
    walker - a folder scope is the same filter `library_scan` uses, and `""` is
    the whole library.
    """
    last_id = ""
    while True:
        with Session(engine) as session:
            filters = [Asset.id > last_id]
            if scope:
                filters.append(Asset.storage_path.like(f"{scope}/%"))
            page = list(
                session.exec(
                    select(Asset).where(*filters).order_by(Asset.id).limit(library_scan.BATCH_SIZE)
                )
            )
        if not page:
            return
        yield from page
        last_id = page[-1].id


def _resolve_bytes(asset: Asset) -> Optional[Path]:
    """The row's bytes, or None when there are none to read.

    A row the scan already flagged `missing_since` is not re-checked on disk: the
    scan owns that fact and this operation is not a second scan.
    """
    if asset.missing_since is not None:
        return None
    return asset_service.asset_bytes_path(asset)


def plan(scope: str = "", mode: str = DEFAULT_MODE) -> Tally:
    """The dry run: what `run` would write, counted without decoding one image.

    One `os.scandir` of `thumbs/`, one query per page and one `stat` per
    candidate that survived the listing - no PIL, no per-row decode, so a plan is
    free next to the run it previews.
    """
    if mode not in MODES:
        raise UnsupportedMode(f"mode {mode!r} is not in MODES {MODES}")
    existing = existing_thumbs()
    tally = Tally()
    for asset in _assets(scope):
        tally.scanned += 1
        kind = classify(asset)
        if kind == KIND_MODEL:
            tally.deferred += 1
            continue
        if kind == KIND_UNSUPPORTED:
            tally.count_unsupported(suffix_of(asset))
            continue
        if not wants_thumb(asset, mode, existing):
            continue
        if _resolve_bytes(asset) is None:
            tally.no_bytes += 1
            continue
        tally.written += 1
        tally.by_kind[kind] += 1
        # The same census in the role vocabulary `OperationReviewOut.by_role`
        # speaks, from the same suffix rule the scan uses - one row is one role.
        tally.by_role[library_scan.classify_entry(asset.filename or "", 0)] += 1
    if sum(tally.by_role.values()) != tally.members:  # pragma: no cover - structural
        raise RuntimeError(
            f"thumbnail-fill review census diverged: {sum(tally.by_role.values())} by role, "
            f"against {tally.members} members"
        )
    return tally


def run(scope: str = "", mode: str = DEFAULT_MODE) -> Dict[str, object]:
    """Fill the missing thumbnails, one row at a time, and report per kind.

    Every write publishes as it goes (`save_thumb_image` bumps `thumb_version` in
    its own session), so a crash or a cancel between steps leaves a library that
    is further along and a fresh plan counts only the remainder. A row whose bytes
    are gone is `no_bytes`, not a failure; a `None` from the encoder is FAILED,
    because `save_thumb_image` swallows every exception into `None` - a
    `DecompressionBombError` above 178 Mpx included - so its return value is the
    only evidence a thumb was written. A file that exists is not evidence.
    """
    if mode not in MODES:
        raise UnsupportedMode(f"mode {mode!r} is not in MODES {MODES}")
    started = time.monotonic()
    # `db.py` creates `thumbs/` at import; a restore can delete it, and a fill
    # that reported every row failed for a missing app-owned directory would be a
    # useless report, so the run re-asserts it once.
    db.THUMBS.mkdir(parents=True, exist_ok=True)
    existing = existing_thumbs()
    tally = Tally()
    for asset in _assets(scope):
        tally.scanned += 1
        kind = classify(asset)
        if kind == KIND_MODEL:
            tally.deferred += 1
            continue
        if kind == KIND_UNSUPPORTED:
            tally.count_unsupported(suffix_of(asset))
            continue
        if not wants_thumb(asset, mode, existing):
            continue
        source = _resolve_bytes(asset)
        if source is None:
            tally.no_bytes += 1
            continue
        # Repeated here, immediately before the encode: the listing above is a
        # snapshot. The guarantee is "fill-gaps does not re-encode a thumb it
        # saw", not "no write can ever race" - that one belongs to the lock.
        if thumb_path(asset.id).exists():
            continue
        try:
            if kind == KIND_IMAGE:
                saved: Optional[str] = asset_service.save_thumb(asset.id, source)
            else:
                # The existing extractor, unchanged: it returns early when the
                # thumb exists, so the 3MF leg stays idempotent across runs.
                saved = asset_service.ensure_model_thumbnail(asset.id, source)
        except Exception:  # pragma: no cover - the encoders swallow their own
            log.exception("thumbnail regeneration failed for asset %s", asset.id)
            saved = None
        if saved is None:
            tally.failed += 1
            continue
        tally.written += 1
        tally.by_kind[kind] += 1
        existing.add(asset.id)
    elapsed_ms = int(round((time.monotonic() - started) * 1000))
    log.info(
        "thumbnail fill (%s) over %r: %s regenerated, %s deferred, %s failed",
        mode,
        scope,
        tally.written,
        tally.deferred,
        tally.failed,
    )
    return tally.as_result(mode, scope, elapsed_ms)
