"""Fill the thumbnails a restored library is missing, and re-encode the small ones (Mf-ywky, Mf-kynz).

A thumbnail is written once, when the file is registered, so a library restored
from a backup - or rsync'd with an incomplete ``thumbs/`` - keeps whatever thumbs
it brought and can never gain the rest: ``library-scan`` skips an
already-registered file by contract, and the client-generated upload door covers
model snapshots only. This module is the operation that fills those gaps
(``fill-gaps``) and the one that rewrites a thumb rendered below the current
ceiling (``regenerate-stale``).

The decision surface lives here and nowhere else, so the dry run and the run
cannot disagree about what would be written:

* **The kind comes from the SUFFIX and nothing else.** ``asset.mime`` is never
  read - `tests/test_thumb_regeneration.py` proves it from this module's AST. The
  image set is ``library_scan.THUMBNAIL_IMAGE_SUFFIXES`` - the images THIS SERVER
  can rasterise, so ``.svg`` (PIL cannot draw it) is a reported unsupported
  suffix instead of an image row that fails at encode time - and the model set is
  ``file_utils``'s, so this module adds no fifth mime table and
  ``scripts/check_model_table.py`` has nothing new to police. Mf-r9fe/Mf-0ck5
  measured a slim image that ships no ``/etc/mime.types``, so a ``.webp``
  registers as ``application/octet-stream`` and is still an image; a rule that
  read the column would make this operation's answer depend on which host
  registered the row, which is the bug class it exists to route around.
* **One predicate** (``wants_thumb``) and **one list of modes** (``MODES``).
  Both modes - ``fill-gaps`` and ``regenerate-stale`` - answer through the SAME
  predicate and the SAME stored map, and a request for a mode this build does not
  implement is refused BY NAME at plan time instead of quietly meaning
  ``fill-gaps``.
* **One byte resolver** - ``asset_service.asset_bytes_path`` - so this module and
  the three older call sites cannot disagree about where a row's bytes are.
* **No PIL import here**: the header reader (``asset_service.image_header_size``)
  lives in ``asset_service``, the repo's only runtime PIL importer. The plan
  decodes nothing, but it DOES open one header per stored thumb (``stored_thumbs``)
  and one per stale candidate that still has a source, because "is this thumb
  old?" is a comparison of two geometries. That is what keeps a whole-library
  plan in the milliseconds instead of the minutes a decode would cost.
* **One image in memory at a time.** A measured 8596x8596 PNG decodes to ~295 MB
  RGBA plus a transient RGB copy, so batching images would be a memory bug
  dressed as a speed-up: ``save_thumb`` is called per row.

Staleness - the geometry a thumb was rendered at, which Mf-kynz needs - is
readable from the JPEG's own header (``Image.open(...).size``: no decode, 0.73 ms
measured), so neither this ticket nor that one needs a stored column or a
migration to answer "is this thumb old?".

The corner this operation deliberately does NOT report: in ``regenerate-stale``,
a source whose header cannot be read is not a candidate - nothing was attempted,
so there is nothing to count. ``fill-gaps`` is the mode that reports such a row
as ``failed`` when its thumb is missing, because there the encode is attempted.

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
from typing import Dict, Iterator, Optional, Tuple

from sqlmodel import Session, select

import asset_service
import db
import library_scan
from db import engine
from file_utils import is_model_path
from models import Asset

log = logging.getLogger(__name__)

FILL_GAPS = "fill-gaps"
# Re-encode only the thumbs whose stored geometry is below what the current
# ceiling would produce from their source - `fill-gaps` never touches one.
STALE = "regenerate-stale"
# The mode axis, in ONE place: `wants_thumb` refuses anything outside this tuple
# and the planner turns that refusal into a 400 that names the mode. Both entries
# are implemented here (`fill-gaps` and `regenerate-stale`), and nothing else may
# spell the mode strings.
MODES = (FILL_GAPS, STALE)
DEFAULT_MODE = FILL_GAPS
# The words each mode is announced with. The web door uses the SAME two strings
# (the review dialog prints the step summary verbatim), so the spelling lives here
# once and the sentence builder is the only reader.
MODE_LABELS: Dict[str, str] = {
    FILL_GAPS: "Fill missing thumbnails",
    STALE: "Re-encode small thumbnails",
}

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

    A mode is a decision this build must make explicitly, so a caller asking for
    something outside `MODES` is told which modes exist rather than silently
    receiving a `fill-gaps` run it did not ask for (which would report a stale
    library as regenerated, or the reverse).
    """
    mode = params.get("mode", DEFAULT_MODE)
    if not isinstance(mode, str) or mode not in MODES:
        raise UnsupportedMode(
            f"mode {mode!r} is not a thumbnail-fill mode this build implements: "
            f"MODES is {MODES} - `fill-gaps` writes the thumbnails a library is "
            "missing, and `regenerate-stale` re-encodes the ones rendered below "
            f"the current {asset_service.THUMB_MAX_EDGE}px ceiling."
        )
    return mode


def thumb_path(asset_id: str) -> Path:
    """The file a thumbnail for `asset_id` actually lives in.

    PNG first: that is what `save_thumb_image` publishes. A legacy `.jpg` that
    still exists (a restored library, or a thumb this build has not re-encoded
    yet) is returned instead of a `.png` that is not there - a path that does not
    exist would make the header read answer "geometry unknown" for a thumb that
    is right in front of it. When neither exists the `.png` default is returned,
    because that is where the next write will put one.
    """
    stored = asset_service.stored_thumb_path(asset_id)
    if stored is not None:
        return stored
    return db.THUMBS / f"{asset_id}{asset_service.THUMB_SUFFIXES[0]}"


def thumb_exists(asset_id: str) -> bool:
    """Whether this asset has a thumb on disk, in EITHER extension.

    `thumb_path().exists()` would answer the same question by accident today and
    the wrong one the moment the default moves ahead of the files: this probes
    PNG then JPEG explicitly, so `fill-gaps`' never-overwrite promise covers a
    restored library of legacy JPEGs.
    """
    return asset_service.stored_thumb_path(asset_id) is not None


def stored_thumbs() -> Dict[str, Tuple[int, int]]:
    """The thumbs that already exist, by asset id, with their stored geometry.

    The same `os.scandir` idiom `reconcile_thumb_versions` uses, then one
    `asset_service.image_header_size` per entry: a header open, never a decode.
    Measured on the reference library (4014 rows, 772 stored thumbs) that is 27-29
    ms, the whole cost of a plan's listing, which is why ONE map
    serves both modes instead of a name set beside a geometry map: `fill-gaps`
    only asks whether an id is present, `regenerate-stale` also asks how big the
    thumb is, and building both would double the header reads for an answer this
    one dict already carries.

    An unreadable `thumbs/` answers "nothing exists" rather than raising: a
    library whose thumb directory is missing is exactly the case this operation
    exists for. A thumb whose HEADER cannot be read is still PRESENT, mapped to
    ``(0, 0)`` - "exists, geometry unknown" - so `fill-gaps`' never-overwrite
    promise can never be broken by an unreadable file.
    """
    try:
        with os.scandir(db.THUMBS) as entries:
            names = [entry.name for entry in entries if entry.name.endswith(asset_service.THUMB_SUFFIXES)]
    except OSError:
        return {}
    stored: Dict[str, Tuple[int, int]] = {}
    # Suffix-major on purpose: the scan order is the filesystem's, so a dict
    # filled in one pass would let an id's `.jpg` shadow its `.png`. PNG wins
    # because it is the artifact this build writes; a legacy JPEG is only the
    # answer when it is the only one there.
    for suffix in asset_service.THUMB_SUFFIXES:
        for name in names:
            if not name.endswith(suffix):
                continue
            stored.setdefault(name[: -len(suffix)], asset_service.image_header_size(db.THUMBS / name) or (0, 0))
    return stored


def suffix_of(asset: Asset) -> str:
    """A row's suffix, lowercased; `""` when its name carries none."""
    return PurePosixPath(asset.filename or "").suffix.lower()


def classify(asset: Asset) -> str:
    """What a row needs, from its SUFFIX alone - `asset.mime` is never read.

    Images are ``library_scan.THUMBNAIL_IMAGE_SUFFIXES`` - the ones this server can
    rasterise itself, ``.gif``/``.tif``/``.tiff`` included and ``.svg`` excluded
    because PIL cannot draw it. So an ``.svg`` is a reported unsupported suffix
    (an operator can see WHY a library still has a blank), never an ``image`` row
    whose encode is guaranteed to fail. ``.3mf`` is split out because its preview
    is embedded in the file and extracted server-side, any other model is a
    preview the browser renders, and everything else is unsupported and reported
    by suffix.
    """
    suffix = suffix_of(asset)
    if suffix in library_scan.THUMBNAIL_IMAGE_SUFFIXES:
        return KIND_IMAGE
    if suffix == MODEL_3MF_SUFFIX:
        return KIND_MODEL_3MF
    if is_model_path(asset.filename or ""):
        return KIND_MODEL
    return KIND_UNSUPPORTED


def wants_thumb(
    asset: Asset, mode: str, stored: Dict[str, Tuple[int, int]], source: Optional[Path]
) -> bool:
    """Whether `mode` writes a thumbnail for this row. THE one predicate.

    * `fill-gaps` writes only a row with no thumbnail file at all: a thumb that
      exists is never re-encoded, so a re-run is a no-op and a library restored
      with SOME thumbs keeps them byte for byte.
    * `regenerate-stale` writes only a thumb that is SMALLER than what the current
      ceiling would produce from that row's source. A missing thumb is
      `fill-gaps`' job and is never this mode's (False): the two modes partition
      the work, so neither silently does the other's.
    * With no source (`source is None`) the geometry cannot be measured against
      anything, so a thumb below the ceiling is reported as a candidate and the
      CALLER counts it as `no_bytes` - an honest "we could not re-encode this" -
      while a thumb already at the ceiling is silently fine.
    * A source whose header cannot be read is not a candidate: nothing can be
      measured, so nothing is attempted (see the module docstring's stated
      corner).
    * The source geometry of a `.3mf` is the geometry of the preview it EMBEDS,
      read from that member's header - the same member the extractor would use.
      A `.3mf` is a zip, so treating it as an undecodable image would make every
      3MF thumb either permanently stale or permanently skipped; that is the one
      arm `asset_service.model_preview_header_size` exists for.

    The staleness test is `max(stored) < min(max(source), THUMB_MAX_EDGE)`, and
    it is the ONLY one. `Image.thumbnail` always lands the constraining edge on
    the ceiling exactly, so the LONG edge is the stable comparison - comparing
    the two edges separately would ask a question Pillow's aspect-preserving
    shrink never answers. It is idempotent: a 1600x1200 source re-encodes to
    1024x768, and `1024 < min(1600, 1024)` is False, so the next plan is empty.
    The `min(...)` term is why a source smaller than the ceiling (700x500 ->
    700x500) is never stale - without it such a row would be re-encoded forever.
    `asset_service.THUMB_MAX_EDGE` is read at CALL time, not captured at import,
    so one constant drives the predicate and the sentence.
    """
    if mode not in MODES:
        raise UnsupportedMode(f"mode {mode!r} is not in MODES {MODES}")
    kind = classify(asset)
    if kind not in SERVER_KINDS:
        return False
    if mode == FILL_GAPS:
        return asset.id not in stored
    stored_geometry = stored.get(asset.id)
    if stored_geometry is None:
        return False
    ceiling = asset_service.THUMB_MAX_EDGE
    if source is None:
        return max(stored_geometry) < ceiling
    if kind == KIND_MODEL_3MF:
        source_geometry = asset_service.model_preview_header_size(source)
    else:
        source_geometry = asset_service.image_header_size(source)
    if source_geometry is None:
        return False
    return max(stored_geometry) < min(max(source_geometry), ceiling)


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


def dry_run_summary(scope: str, tally: Tally, mode: str = DEFAULT_MODE) -> str:
    """The plan's one per-kind sentence, written by the server.

    The client renders it verbatim rather than re-deriving a count: the numbers
    are this census, and a library that still has blanks is told WHY (previews the
    browser renders, suffixes nothing can decode, rows whose bytes are gone). The
    sentence opens with the MODE's own label (``MODE_LABELS``, the same two words
    the web door uses), so an operator reading a review knows which of the two
    questions was asked. `regenerate-stale` only ever writes thumbs that already
    exist, so its deferred clause gains the honest half - the browser-rendered
    models' previews stay as they are, this mode does not touch them.
    """
    where = f"in {scope!r}" if scope else "in the whole library"
    if mode == STALE:
        wanted = f"{_counted(tally.members, 'thumbnail', 'thumbnails')} below the {asset_service.THUMB_MAX_EDGE}px ceiling"
    else:
        wanted = _counted(tally.members, "missing thumbnail", "missing thumbnails")
    sentence = (
        f"{MODE_LABELS[mode]}: {wanted} {where}: "
        f"{tally.by_kind[KIND_IMAGE]} image + {tally.by_kind[KIND_MODEL_3MF]} embedded 3MF "
        f"previews now, {_counted(tally.deferred, 'model preview', 'model previews')} "
        f"{'is' if tally.deferred == 1 else 'are'} rendered by the browser"
    )
    if mode == STALE:
        sentence += ", so their previews stay as they are"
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

    One `os.scandir` of `thumbs/` plus one header open per stored thumb, one
    query per page and one `stat` per candidate - no decode, so a plan is free
    next to the run it previews. A `regenerate-stale` plan also opens the header
    of each candidate's SOURCE, because that is the geometry the thumb is
    measured against; still no decode.
    """
    if mode not in MODES:
        raise UnsupportedMode(f"mode {mode!r} is not in MODES {MODES}")
    stored = stored_thumbs()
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
        # Resolved before the predicate: `regenerate-stale` measures the thumb
        # against the source, and a resolved path is a `stat`, not a read.
        source = _resolve_bytes(asset)
        if not wants_thumb(asset, mode, stored, source):
            continue
        # `no_bytes` keeps its old meaning in BOTH modes: a row the mode wanted
        # whose bytes are gone.
        if source is None:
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

    `mode` decides both what is a candidate and how it is encoded; see
    `wants_thumb` and the encoder choice below.
    """
    if mode not in MODES:
        raise UnsupportedMode(f"mode {mode!r} is not in MODES {MODES}")
    started = time.monotonic()
    # `db.py` creates `thumbs/` at import; a restore can delete it, and a fill
    # that reported every row failed for a missing app-owned directory would be a
    # useless report, so the run re-asserts it once.
    db.THUMBS.mkdir(parents=True, exist_ok=True)
    stored = stored_thumbs()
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
        # Resolved before the predicate: `regenerate-stale` measures the thumb
        # against the source, and a resolved path is a `stat`, not a read.
        source = _resolve_bytes(asset)
        if not wants_thumb(asset, mode, stored, source):
            continue
        # `no_bytes` keeps its old meaning in BOTH modes: a row the mode wanted
        # whose bytes are gone.
        if source is None:
            tally.no_bytes += 1
            continue
        # Repeated here, immediately before the encode: the listing above is a
        # snapshot. `fill-gaps` never re-encodes a thumb it saw;
        # `regenerate-stale` re-encodes EXACTLY the ones it decided are old, so
        # for that mode the guard is the predicate, not the file's existence.
        if mode == FILL_GAPS and thumb_exists(asset.id):
            continue
        try:
            if kind == KIND_IMAGE:
                saved: Optional[str] = asset_service.save_thumb(asset.id, source)
            elif mode == STALE:
                # `ensure_model_thumbnail` answers "already have it" for an
                # existing thumb, so a re-encode must call the extractor it
                # wraps: same encode (save_thumb_bytes -> save_thumb_image,
                # atomic tmp+replace, bumps `thumb_version`), no early return.
                saved = asset_service.extract_3mf_thumbnail(asset.id, source)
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
        # Ids are keyset-unique, so a row appears once per run and this is
        # defensive - but it is what keeps a later re-check inside this same run
        # honest, and it costs one header read of a file the encode just wrote.
        stored[asset.id] = asset_service.image_header_size(thumb_path(asset.id)) or (0, 0)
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
