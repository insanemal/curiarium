#!/usr/bin/env python3
"""One suffix vocabulary: every known file extension, declared ONCE (Mf-4yp4).

Four hand-written tables used to decide what a file type is, and they disagreed
three different ways. Measured on 6.12.0: the import door held 9 suffixes, the
mount door 15, the URL door's deny-list 20, the engine's model table 15 and the
scan's role table 8. So one `.png` was storable by three doors and refused by a
fourth, seven engine-only model suffixes (`.ctb .lys .pwma .pwmx .scad .sl1
.sl1s`) were models to a detection row that no door could hold, and `.3dm`,
`.lbrn` and `.lbrn2` were models the mime table that drives covers and previews
had never heard of.

This module is the single answer. One frozen row per known suffix, carrying:

* ``suffix`` - with the leading dot, lowercase, no path separator;
* ``role`` - what the census calls it: model / image / text / archive / other;
* ``media_type`` - the honest type when one is defensible, else None;
* ``viewer`` - the 3D model viewer in the web app can load it;
* ``cover_preview`` - a project's cover may be rendered from it client-side;
* ``thumb`` - this server can rasterise a thumbnail without a browser;
* ``inline`` - a browser may render it inline from the API's own origin;
* ``importable`` - a door accepts the suffix (URL, mount, folder picker, zip);
* ``mime_override`` - ``media_type`` corrects a stdlib row the library refuses;
* ``wire_rank`` - ``score_download_url``'s order, 0 highest, None when unranked;
* ``viewer_driver`` - the STABLE viewer driver ID, or None when no viewer opens it;
* ``up_axis`` - which way that driver's own coordinates point up: "y" or "z";
* ``archive_driver`` - the STABLE archive reader driver ID, or None when nothing reads it;
* ``archive_backends`` - the ordered BACKEND IDs that driver may run, highest
  priority first, empty when no reader exists.

A VIEWER FORMAT DECLARES ITS DRIVER, NOT ITS SUFFIX. `viewer_driver` is the stable
ID of the loader the web app implements, and `.step`/`.stp` share one driver
(`"step"`) for exactly that reason: the ID names the driver, not the extension.
`up_axis` is ORIENTATION, and orientation is a PROPERTY OF THE DRIVER - a loader
and the axis its own coordinates point up travel together, so the two cannot
disagree about which way is up. The web's composition root
`curiarium/web/src/lib/viewerDrivers.ts` is keyed by these IDs: one explicit map,
no second handwritten mirror, and `viewer_driver_errors` below refuses a row that
claims a capability the tree cannot honour.

AN ARCHIVE FORMAT DECLARES ITS DRIVER AND ITS ORDERED BACKENDS. `archive_driver`
is the stable ID of the reader that opens a container (`.tar`/`.tgz`/`.gz` share
`"tar"` for the same reason `.step`/`.stp` share `"step"`), and `archive_backends`
is the ordered list of backends that driver may run, highest priority first - an
order, because a fallback that ran second when the first was present would be a
different reader. Whether a backend is PRESENT is a runtime fact
(`proposal_engine.archive_backend_for` probes it: `bsdtar` is a system package,
`py7zr` an optional import), never a boot failure - so a host without one still
declares the format and records `no-backend` for it. `archive_driver_errors`
below refuses a declaration the tree cannot honour, which is a different question
from what this host happens to have installed.

Every table elsewhere is a PROJECTION of this one: ``config``'s allowed, blocked,
priority and mount-default sets, ``file_utils``'s mime table and overrides,
``library_scan``'s role tables and naming set, ``proposal_engine``'s three
tables, ``bundle_service``'s cover preview set, and the generated web mirror
``curiarium/web/src/generated/extensionTable.ts`` rendered by
``curiarium/scripts/gen_extension_table.py``. ``check_model_table.py`` refuses a
second hand-written copy anywhere, and ``tests/test_extension_vocabulary.py``
asserts every projection equals its derivation.

CAPABILITY IS NOT ACCEPTANCE. The owner's rule is that a format supported by one
door is supported by all of them - so the seven engine-only model suffixes and
the six mount-only image suffixes are importable now, 25 in all. The archives are
the one role that rule does not widen: `.zip` is a container the upload, mount and
URL doors unpack, and the five library archives are read by the extract door and
the detector without any door accepting them as a payload. The ONE axis that
deliberately stays separate is rendering: `.html`, `.htm` and `.svg` are
never served inline (same-origin stored XSS, `asset_file_service.
MARKUP_MEDIA_TYPES`), and `.obj` has a viewer loader but no cover renderer
because `OBJLoader` has no `MTLLoader` and `.mtl` is not mount-imported
(`Mf-c86d`). A suffix being importable therefore says nothing about whether the
browser can draw it, and the two questions are answered by ``importable`` and by
``viewer``/``cover_preview``/``thumb``/``inline``.

NOT A NAME TABLE. `proposal_engine.JUNK_NAMES`, `library_scan.
IGNORED_FILENAMES`, `entry_policy.JUNK_BASENAMES` and `proposal_engine.APP_OWNED`
answer "what is this NAME", which is a different question with a different owner.
A name is not a suffix and must not be smuggled in here: every key in this
vocabulary starts with `.` and carries no path separator, and a test says so.

ZERO IMPORTS, on purpose. `proposal_engine` is APP-FREE (its module docstring is
explicit and `tests/test_proposal_engine.py` enforces it), and it needs this
table for its own `MODEL_EXTS`/`IMAGE_EXTS`/`PREVIEW_EXTS`. A sibling of the
engine may only be imported by it when it is pure data with no app module and no
environment read of its own, so this module imports nothing at all - not `os` -
and cannot grow a `config`/`file_utils`/`library_scan` dependency or an
`os.getenv`. Both halves are asserted mechanically.
"""

# --- roles -----------------------------------------------------------------
MODEL = "model"
IMAGE = "image"
TEXT = "text"
ARCHIVE = "archive"
OTHER = "other"
ROLES = (MODEL, IMAGE, TEXT, ARCHIVE, OTHER)

# The row layout, named once. Rows are plain tuples because this module imports
# nothing - a tuple is frozen by construction - and every consumer reads them
# through the projections below rather than by position.
ROW_FIELDS = (
    "suffix",
    "role",
    "media_type",
    "viewer",
    "cover_preview",
    "thumb",
    "inline",
    "importable",
    "mime_override",
    "wire_rank",
    "viewer_driver",
    "up_axis",
    "archive_driver",
    "archive_backends",
)


def _row(
    suffix,
    role,
    *,
    media_type=None,
    viewer=False,
    cover_preview=False,
    thumb=False,
    inline=False,
    importable=False,
    mime_override=False,
    wire_rank=None,
    viewer_driver=None,
    up_axis=None,
    archive_driver=None,
    archive_backends=(),
):
    """One frozen row. Keyword-only beyond the suffix, so a column cannot drift."""
    return (
        suffix,
        role,
        media_type,
        viewer,
        cover_preview,
        thumb,
        inline,
        importable,
        mime_override,
        wire_rank,
        viewer_driver,
        up_axis,
        archive_driver,
        tuple(archive_backends),
    )


# --- the archive backends --------------------------------------------------
# A BACKEND is one reader this tree can run; a DRIVER is the stable ID of the
# reader a format declares, and the two are not the same word because `.7z` has
# two backends behind one driver. `list` means the backend can answer a member
# listing; `stream` means it can hand out a member's bytes through a chunked
# reader without materialising the whole member first. `py7zr` lists and decrypts
# one member into memory but cannot stream an extract, which is why `.7z`
# EXTRACTION depends on `bsdtar` being present at runtime while `.7z` READING
# does not: the listing and the bytes are two capabilities, not one.
#
# A table of STRINGS is deliberate. This module imports nothing, so a backend is
# a name here and an implementation in `proposal_engine`; the names are the
# contract between the two, and `archive_driver_errors` refuses a row that names
# one this table does not know.
ARCHIVE_BACKEND_CAPABILITIES = {
    "zipfile": ("list", "stream"),
    "tarfile": ("list", "stream"),
    "bsdtar": ("list", "stream"),
    "py7zr": ("list",),
}


# --- the vocabulary --------------------------------------------------------
# Order is documentary, not meaningful: `IMPORT_PRIORITY` sorts by `wire_rank` and
# every projection returns a frozenset or a rank-ordered tuple.
#
# The fifteen model suffixes, in the order the URL door prefers them. `.stl`,
# `.3mf`, `.step`, `.stp` and `.obj` are the five a slicer here opens AND the five
# the stdlib can be given an honest `model/*` value for, so they alone carry a
# `model/` media type and only four of them (`cover_preview`) may become a
# project's rendered face. `.3dm` keeps the `application/octet-stream` override
# migration 18 pinned, because `mimetypes` answers `text/vnd.in3d.3dml` for it.
# The other ten are real print payloads with no defensible media type and no
# loader in this tree.
SUFFIX_ROWS = (
    _row(
        ".3mf", MODEL,
        media_type="model/3mf", viewer=True, cover_preview=True, thumb=True,
        importable=True, wire_rank=0, viewer_driver="3mf", up_axis="z",
    ),
    _row(
        ".stl", MODEL,
        media_type="model/stl", viewer=True, cover_preview=True,
        importable=True, wire_rank=1, viewer_driver="stl", up_axis="z",
    ),
    _row(
        ".obj", MODEL,
        media_type="model/obj", viewer=True,
        importable=True, wire_rank=2, viewer_driver="obj", up_axis="y",
    ),
    _row(
        ".step", MODEL,
        media_type="model/step", viewer=True, cover_preview=True,
        importable=True, wire_rank=3, viewer_driver="step", up_axis="z",
    ),
    _row(
        ".stp", MODEL,
        media_type="model/step", viewer=True, cover_preview=True,
        importable=True, wire_rank=4, viewer_driver="step", up_axis="z",
    ),
    _row(
        ".3dm", MODEL,
        media_type="application/octet-stream", mime_override=True,
        importable=True, wire_rank=5,
    ),
    _row(".lbrn2", MODEL, importable=True, wire_rank=6),
    _row(".lbrn", MODEL, importable=True, wire_rank=7),
    _row(".ctb", MODEL, importable=True, wire_rank=8),
    _row(".pwmx", MODEL, importable=True, wire_rank=9),
    _row(".pwma", MODEL, importable=True, wire_rank=10),
    _row(".lys", MODEL, importable=True, wire_rank=11),
    _row(".sl1", MODEL, importable=True, wire_rank=12),
    _row(".sl1s", MODEL, importable=True, wire_rank=13),
    _row(".scad", MODEL, importable=True, wire_rank=14),
    # The archives. `.zip` is the ONE importable among them: the upload, mount and
    # URL doors unpack exactly a `.zip`, and the other five are library archives
    # the extract door and the detector handle. Capability is not acceptance, so
    # being readable by the engine's archive seam does not make a format a payload
    # a door accepts.
    #
    # Ranked below every model on purpose: a page offering both a model link and a
    # `.zip` that merely CONTAINS the model must pick the model. Ranked above every
    # image for the same reason in reverse - and `.zip` alone is ranked, because
    # `score_download_url` ranks what a page OFFERS and no page offers a `.7z` or
    # a `.tar` as this library's payload.
    _row(
        ".zip", ARCHIVE,
        media_type="application/zip", importable=True, wire_rank=15,
        archive_driver="zipfile", archive_backends=("zipfile",),
    ),
    # `.tar`/`.tgz`/`.gz` share ONE driver (`"tar"`) exactly as `.step`/`.stp`
    # share `"step"`: the ID names the driver, not the suffix. `.7z` has one driver
    # and two BACKENDS, in priority order - `bsdtar` first, `py7zr` only when it is
    # absent. `.gz` and `.tgz` are tar-compression aliases read through the same
    # `tarfile` driver; a plain single-file `.gz` is not a tar and is refused by
    # that reader rather than guessed at.
    #
    # No media type and no wire rank, deliberately: nothing in this tree consumes
    # an archive media type, so a value here would be a claim no projection reads
    # (`.zip`'s `application/zip` predates this and stays), and a rank would say a
    # page offers a format it never links.
    _row(".7z", ARCHIVE, archive_driver="sevenzip", archive_backends=("bsdtar", "py7zr")),
    _row(".rar", ARCHIVE, archive_driver="rar", archive_backends=("bsdtar",)),
    _row(".tar", ARCHIVE, archive_driver="tar", archive_backends=("tarfile",)),
    _row(".gz", ARCHIVE, archive_driver="tar", archive_backends=("tarfile",)),
    _row(".tgz", ARCHIVE, archive_driver="tar", archive_backends=("tarfile",)),
    # The nine image suffixes. All importable; eight are thumbnailable (PIL
    # cannot rasterise SVG) and six are inline-renderable (`image/tiff` is not a
    # type `asset_file_service.PREVIEW_IMAGE_TYPES` will serve as a frame).
    _row(
        ".png", IMAGE,
        media_type="image/png", thumb=True, inline=True,
        importable=True, wire_rank=16,
    ),
    _row(
        ".jpg", IMAGE,
        media_type="image/jpeg", thumb=True, inline=True,
        importable=True, wire_rank=17,
    ),
    _row(
        ".jpeg", IMAGE,
        media_type="image/jpeg", thumb=True, inline=True,
        importable=True, wire_rank=18,
    ),
    _row(
        ".webp", IMAGE,
        media_type="image/webp", thumb=True, inline=True,
        importable=True, wire_rank=19,
    ),
    _row(
        ".gif", IMAGE,
        media_type="image/gif", thumb=True, inline=True,
        importable=True, wire_rank=20,
    ),
    _row(
        ".bmp", IMAGE,
        media_type="image/bmp", thumb=True, inline=True,
        importable=True, wire_rank=21,
    ),
    _row(
        ".tif", IMAGE,
        media_type="image/tiff", thumb=True, importable=True, wire_rank=22,
    ),
    _row(
        ".tiff", IMAGE,
        media_type="image/tiff", thumb=True, importable=True, wire_rank=23,
    ),
    # Importable and NEVER inline: `image/svg+xml` is document markup, and a frame
    # loading it from the API's origin is stored XSS. Not thumbnailable either.
    _row(".svg", IMAGE, media_type="image/svg+xml", importable=True, wire_rank=24),
    # The prose a vendor ships beside a model. A supporting file, never a payload:
    # the role census calls it `text`, no import door takes it, and only the PDF is
    # served inline (the rest are downgraded to `text/plain`, which is not a render).
    _row(".pdf", TEXT, media_type="application/pdf", inline=True),
    _row(".txt", TEXT, media_type="text/plain"),
    _row(".md", TEXT, media_type="text/markdown"),
    _row(".html", TEXT, media_type="text/html"),
    _row(".htm", TEXT, media_type="text/html"),
    _row(".rtf", TEXT, media_type="application/rtf"),
    # Web clutter. `other` is the one role the URL door refuses BY NAME: these are
    # what a download page offers beside its payload, never the payload.
    _row(".jfif", OTHER, media_type="image/jpeg"),
    _row(".css", OTHER, media_type="text/css"),
    _row(".js", OTHER, media_type="text/javascript"),
    _row(".mjs", OTHER, media_type="text/javascript"),
    _row(".map", OTHER, media_type="application/json"),
    _row(".json", OTHER, media_type="application/json"),
    _row(".ico", OTHER, media_type="image/vnd.microsoft.icon"),
    _row(".woff", OTHER, media_type="font/woff"),
    _row(".woff2", OTHER, media_type="font/woff2"),
    _row(".ttf", OTHER, media_type="font/ttf"),
    _row(".eot", OTHER, media_type="application/vnd.ms-fontobject"),
)


# --- the projections every other table is built from -----------------------


def _select(**wanted):
    """The rows whose named fields equal every given value, in table order."""
    picked = []
    for row in SUFFIX_ROWS:
        if all(row[ROW_FIELDS.index(name)] == value for name, value in wanted.items()):
            picked.append(row)
    return tuple(picked)


def _suffixes(**wanted):
    """The suffix of every row matching every given field, as a frozenset."""
    return frozenset(row[0] for row in _select(**wanted))


def _mime_rows(**wanted):
    """``(suffix, media_type)`` pairs for the rows that match and name a type."""
    return tuple(
        (row[0], row[2]) for row in _select(**wanted) if row[2] is not None
    )


# Every suffix this library knows, importable or not.
ALL_SUFFIXES = _suffixes()

# The 25 a door accepts: 15 model + 9 image + 1 archive. `role=text` and
# `role=other` are never importable, which is why the scan's accept-set is 24 and
# not 25 - the `.zip` is a container the archive door owns.
IMPORTABLE_SUFFIXES = _suffixes(importable=True)

# The 11 the URL door refuses BY NAME, i.e. the `other` role.
BLOCKED_SUFFIXES = _suffixes(role=OTHER)

MODEL_SUFFIXES = _suffixes(role=MODEL)
IMAGE_SUFFIXES = _suffixes(role=IMAGE)
TEXT_SUFFIXES = _suffixes(role=TEXT)
ARCHIVE_SUFFIXES = _suffixes(role=ARCHIVE)
OTHER_SUFFIXES = _suffixes(role=OTHER)

# Images this server can rasterise itself: the nine minus `.svg`, which PIL
# cannot draw. Every cover/thumbnail leg reads THIS set, never `IMAGE_SUFFIXES`.
THUMBNAIL_IMAGE_SUFFIXES = _suffixes(role=IMAGE, thumb=True)

# The four capabilities, one flag each. `viewer` is five (the Loaders the app has);
# `cover_preview` is four because an `.obj` cover would render with a flat default
# material: `OBJLoader` has no `MTLLoader` and `.mtl` is not mount-imported
# (Mf-c86d), so there is no user fix for it.
VIEWER_SUFFIXES = _suffixes(viewer=True)
COVER_PREVIEW_SUFFIXES = _suffixes(cover_preview=True)
THUMBNAIL_SUFFIXES = _suffixes(thumb=True)
INLINE_SUFFIXES = _suffixes(inline=True)

# The `model/*`-only media table (`file_utils.MODEL_MIME_BY_SUFFIX`), its stdlib
# corrections (`MIMETYPE_OVERRIDES`), and the web's zip mime rows. Derived by the
# VALUE SPACE, not by role: the contract of that table is "every value is a
# `model/*` type", so a row that names one belongs in it.
MODEL_MIME_ROWS = tuple(
    (row[0], row[2]) for row in SUFFIX_ROWS
    if row[2] is not None and row[2].startswith("model/")
)
MIME_OVERRIDE_ROWS = tuple(
    (row[0], row[2]) for row in SUFFIX_ROWS if row[8] and row[2] is not None
)
IMAGE_MIME_ROWS = _mime_rows(role=IMAGE)

# `score_download_url`'s order: every ranked suffix, highest weight first.
IMPORT_PRIORITY = tuple(
    row[0]
    for row in sorted(
        (row for row in SUFFIX_ROWS if row[9] is not None),
        key=lambda row: row[9],
    )
)

# Which way a driver's own coordinates may point. Two values only: a viewer
# format is Y-up or Z-up, and an axis outside this pair is a lie no rotation
# can honour.
UP_AXES = ("y", "z")

# The driver IDs the vocabulary declares, in declaration order, deduplicated:
# `.step`/`.stp` appear once. This is the key set the web driver map must
# implement exactly.
VIEWER_DRIVER_IDS = tuple(
    dict.fromkeys(row[10] for row in SUFFIX_ROWS if row[10] is not None)
)

# The archive driver IDs, derived the same way: declaration order, deduplicated,
# so `.tar`/`.tgz`/`.gz` contribute one `"tar"`. `.zip` precedes `.7z` in the
# table, which is why `"zipfile"` leads.
ARCHIVE_DRIVER_IDS = tuple(
    dict.fromkeys(row[12] for row in SUFFIX_ROWS if row[12] is not None)
)

# The expected cardinalities, stated as literals rather than derived from the
# rows: a projection that silently shrinks is not an error to any consumer, so
# the guard has to be told what "all of them" means.
EXPECTED_VIEWER_SUFFIXES = 5
EXPECTED_VIEWER_DRIVERS = 4
EXPECTED_ARCHIVE_SUFFIXES = 6
EXPECTED_ARCHIVE_DRIVERS = 4


# --- the viewer driver guard -----------------------------------------------


def viewer_driver_errors(rows=SUFFIX_ROWS):
    """Every way a viewer declaration can lie about its capability, or () when none can.

    A suffix that says `viewer=True` promises a loader the web app can hand a file
    to, and that promise has two halves the table can get wrong on its own: the
    driver has to exist (an ID, not a suffix), and the driver's own coordinates
    have to point somewhere a rotation can reach (``UP_AXES``). Five clauses, one
    per way the table can claim a driver it cannot honour:

    (i) a viewer row with no driver, or with an ``up_axis`` outside ``UP_AXES`` -
        a viewer that names nothing to load, or names a direction no rotation can
        honour;
    (ii) an ORPHAN: a row that is not a viewer format yet carries a driver or an
        axis - a capability no door can reach, because nothing opens it;
    (iii) a viewer row whose role is not ``MODEL`` - only a model may be a viewer
        format, so a viewer image would claim a loader that does not exist;
    (iv) one driver declared with two DIFFERENT up-axes. ``.step``/``.stp`` both at
        ``"z"`` is legal and silent: the repeated declaration is the ID being a
        driver and not a suffix, and the conflict is what "duplicate" means;
    (v) a wrong cardinality - more or fewer viewer suffixes or driver IDs than the
        vocabulary is expected to declare. ``EXPECTED_*`` are literals on purpose:
        a projection that silently shrinks breaks no consumer, it just stops
        offering a format, so the guard must be told what "all of them" means.

    Returns every complaint as ``()`` or a tuple of human-readable sentences, in a
    deterministic order: row-order clauses first, then duplicate messages sorted by
    driver ID, then the cardinalities. Never raises on the first problem - a table
    with four lies should read as four lines, not one.
    """
    suffix_at = ROW_FIELDS.index("suffix")
    role_at = ROW_FIELDS.index("role")
    viewer_at = ROW_FIELDS.index("viewer")
    driver_at = ROW_FIELDS.index("viewer_driver")
    axis_at = ROW_FIELDS.index("up_axis")

    errors = []
    viewer_suffixes = 0
    declarations = {}

    for row in rows:
        suffix = row[suffix_at]
        driver = row[driver_at]
        axis = row[axis_at]
        if not row[viewer_at]:
            if driver is not None or axis is not None:
                errors.append(
                    f"{suffix!r} is not a viewer format but declares driver "
                    f"{driver!r} at up-axis {axis!r}: an orphan no capability can reach"
                )
            continue
        viewer_suffixes += 1
        if driver is None:
            errors.append(
                f"{suffix!r} is declared as a viewer format but declares no viewer driver"
            )
        else:
            declarations.setdefault(driver, []).append((suffix, axis))
            if axis not in UP_AXES:
                errors.append(
                    f"{suffix!r} declares viewer driver {driver!r} at up-axis {axis!r}, "
                    f"which is not in the allowed pair {UP_AXES!r}"
                )
        if row[role_at] != MODEL:
            errors.append(
                f"{suffix!r} is a viewer format but its role is {row[role_at]!r}: "
                "only a model may be a viewer format"
            )

    for driver in sorted(declarations):
        declared = declarations[driver]
        axes = {axis for _, axis in declared}
        if len(axes) > 1:
            spelled = "two" if len(axes) == 2 else str(len(axes))
            pairs = ", ".join(f"{suffix} at {axis!r}" for suffix, axis in declared)
            errors.append(
                f"driver {driver!r} is declared with {spelled} different "
                f"up-axes: {pairs}"
            )

    if viewer_suffixes != EXPECTED_VIEWER_SUFFIXES:
        errors.append(
            f"the vocabulary declares {viewer_suffixes} viewer suffixes, "
            f"expected {EXPECTED_VIEWER_SUFFIXES}"
        )
    if len(declarations) != EXPECTED_VIEWER_DRIVERS:
        errors.append(
            f"the vocabulary declares {len(declarations)} viewer driver IDs, "
            f"expected {EXPECTED_VIEWER_DRIVERS}"
        )

    return tuple(errors)


# --- the archive driver guard ----------------------------------------------


def archive_driver_errors(rows=SUFFIX_ROWS):
    """Every way an archive declaration can lie about its capability, or () when none can.

    An archive row promises that some reader in this tree can open the format, and
    that promise has two halves the table can get wrong on its own: the driver has
    to be named, and the backends behind it have to be REAL names in an order the
    caller can fall back through. Whether a backend is installed is a fact about
    the host and is never asked here - a host without `bsdtar` records
    `no-backend` and must still boot. Six clauses, one per way the table can claim
    a reader it cannot honour:

    (i) a `role=archive` row with no driver, or with no backend - a format that
        names nothing to run, or names a driver with nothing behind it;
    (ii) an ORPHAN: a row that is not an archive yet carries a driver or backends -
        a capability no door can reach, because nothing opens it;
    (iii) one driver declared with two DIFFERENT backend lists. `.tar`/`.tgz`/`.gz`
        all at `("tarfile",)` are legal and required: the repeated declaration is
        the ID being a driver and not a suffix. A REORDERED list is a conflict too,
        because the order is the priority a fallback runs in;
    (iv) a backend ID outside ``ARCHIVE_BACKEND_CAPABILITIES`` - a name the policy
        cannot promise an implementation for;
    (v) a backend repeated inside one row's ordered list - a fallback that cannot
        fall anywhere, and a listing capability counted twice;
    (vi) a wrong cardinality - more or fewer archive suffixes or driver IDs than the
        vocabulary is expected to declare. ``EXPECTED_*`` are literals on purpose:
        a projection that silently shrinks breaks no consumer, it just stops
        opening a format, so the guard must be told what "all of them" means.

    Returns every complaint as ``()`` or a tuple of human-readable sentences, in a
    deterministic order: row-order clauses first, then duplicate messages sorted by
    driver ID, then the cardinalities. Never raises on the first problem - a table
    with four lies should read as four lines, not one.
    """
    suffix_at = ROW_FIELDS.index("suffix")
    role_at = ROW_FIELDS.index("role")
    driver_at = ROW_FIELDS.index("archive_driver")
    backends_at = ROW_FIELDS.index("archive_backends")
    allowed = tuple(ARCHIVE_BACKEND_CAPABILITIES)

    errors = []
    archive_suffixes = 0
    declarations = {}

    for row in rows:
        suffix = row[suffix_at]
        driver = row[driver_at]
        backends = tuple(row[backends_at])
        if row[role_at] != ARCHIVE:
            if driver is not None:
                errors.append(
                    f"{suffix!r} is not an archive but declares driver {driver!r}: "
                    "an orphan no capability can reach"
                )
            if backends:
                errors.append(
                    f"{suffix!r} is not an archive but declares backends {backends!r}: "
                    "an orphan no capability can reach"
                )
            continue
        archive_suffixes += 1
        if driver is None:
            errors.append(
                f"{suffix!r} is declared as an archive but declares no archive driver"
            )
        else:
            declarations.setdefault(driver, []).append((suffix, backends))
        if not backends:
            errors.append(
                f"{suffix!r} is declared as an archive but declares no archive backends"
            )
        for backend in backends:
            if backend not in ARCHIVE_BACKEND_CAPABILITIES:
                errors.append(
                    f"{suffix!r} declares archive backend {backend!r}, "
                    f"which is not in the allowed set {allowed!r}"
                )
        seen = set()
        for backend in backends:
            if backend in seen:
                errors.append(
                    f"{suffix!r} lists archive backend {backend!r} twice in {backends!r}"
                )
            seen.add(backend)

    for driver in sorted(declarations):
        declared = declarations[driver]
        orders = {backends for _, backends in declared}
        if len(orders) > 1:
            spelled = "two" if len(orders) == 2 else str(len(orders))
            pairs = ", ".join(
                f"{suffix} as ({', '.join(backends)})" for suffix, backends in declared
            )
            errors.append(
                f"driver {driver!r} is declared with {spelled} different backend "
                f"lists: {pairs}"
            )

    if archive_suffixes != EXPECTED_ARCHIVE_SUFFIXES:
        errors.append(
            f"the vocabulary declares {archive_suffixes} archive suffixes, "
            f"expected {EXPECTED_ARCHIVE_SUFFIXES}"
        )
    if len(declarations) != EXPECTED_ARCHIVE_DRIVERS:
        errors.append(
            f"the vocabulary declares {len(declarations)} archive driver IDs, "
            f"expected {EXPECTED_ARCHIVE_DRIVERS}"
        )

    return tuple(errors)
