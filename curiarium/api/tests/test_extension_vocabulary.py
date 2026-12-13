"""One suffix vocabulary, four doors: every table is a projection (Mf-4yp4).

Four hand-written tables used to decide what a file type is and they disagreed
three ways: the import door held 9 suffixes, the mount door 15, the URL door's
deny-list 20, the engine's model table 15 and the scan's role table 8. So a `.png`
was storable by three doors and refused by a fourth, and seven model suffixes the
engine called payload were models to a detection row no door could hold.
`extension_policy.SUFFIX_ROWS` is now the only table and everything else reads
through it, so this module asserts the PROJECTIONS, not the vocabulary again:

* every projection equals its derivation AND states its count. A projection that
  silently shrinks is the failure mode - a smaller set is not an error to any
  consumer, it just refuses a format quietly - so `len(...) == N` is asserted
  beside every equality;
* the three disagreement sets are EMPTY. This is the acceptance witness for
  AC-1: re-pin any one table by hand and at least one of these differences goes
  non-empty, which is a red that names the drift instead of the symptom;
* importable arithmetic is stated, not tautological: 25 == 15 model + 9 image +
  1 `.zip`, while the scan's accept-set is 24 because a `.zip` is the archive
  door's container. The archive role is NOT a payload role: the five other
  archives are library archives the extract door and the detector read, and no
  import door accepts them - capability is not acceptance;
* CAPABILITY is not ACCEPTANCE. The `viewer`, `cover_preview` and `inline` axes
  are asserted as distinct on purpose: `.obj` is importable, viewable and never a
  cover (`OBJLoader` has no `MTLLoader`, `Mf-c86d`), and `.svg` is importable and
  never inline (same-origin stored XSS). A ticket that "unified the tables" by
  flattening those axes would pass every equality above and red here;
* the table is a SUFFIX table, not a NAME table. `JUNK_NAMES`,
  `IGNORED_FILENAMES`, `JUNK_BASENAMES` and `APP_OWNED` answer "what is this
  name", so no dotted lowercase suffix of this vocabulary may appear in them.

These are pure-table tests: no fixtures, no database, no app.
"""

import asset_file_service
import bundle_service
import config
import entry_policy
import extension_policy as policy
import file_utils
import library_scan
import proposal_engine

# --- AC-1: every projection equals its derivation, at the right size ---------


def test_config_projects_the_import_and_mount_doors() -> None:
    """Mutation: re-pin `IMPORT_ALLOWED_EXTS` by hand and the door silently re-narrows.

    The door set is the widest one in the tree (25), and every other door is
    compared against it, so a shrinkage here is what makes a format "supported by
    one door and refused by another" again.
    """
    assert config.IMPORT_ALLOWED_EXTS == set(policy.IMPORTABLE_SUFFIXES)
    assert len(config.IMPORT_ALLOWED_EXTS) == 25, (
        "the import door accepts 25 suffixes: 15 model + 9 image + 1 archive"
    )
    assert config.IMPORT_EXT_PRIORITY == list(policy.IMPORT_PRIORITY)
    assert len(config.IMPORT_EXT_PRIORITY) == 25
    # The deny-list is exactly `role=other` now: the images left it because they
    # are importable, not because they stopped being web clutter to a page.
    assert config.IMPORT_BLOCKED_EXTS == set(policy.BLOCKED_SUFFIXES)
    assert len(config.IMPORT_BLOCKED_EXTS) == 11
    assert config.DEFAULT_MOUNT_IMPORT_EXTS == set(policy.IMPORTABLE_SUFFIXES)
    assert len(config.DEFAULT_MOUNT_IMPORT_EXTS) == 25


def test_file_utils_projects_the_mime_tables() -> None:
    """Mutation: add `.3dm` to `MODEL_MIME_BY_SUFFIX` and `is_model_path` starts claiming a loader.

    The mime table is `model/*`-only by contract and it IS what `is_model_path`
    answers with, so its size is a capability statement (5), not a census one.
    """
    assert file_utils.MODEL_MIME_BY_SUFFIX == dict(policy.MODEL_MIME_ROWS)
    assert len(file_utils.MODEL_MIME_BY_SUFFIX) == 5
    assert file_utils.MIMETYPE_OVERRIDES == dict(policy.MIME_OVERRIDE_ROWS)
    assert len(file_utils.MIMETYPE_OVERRIDES) == 1
    # The two-lifetime derivation: a mutable dict for the scan, a frozen set for
    # the predicate. Collapsing them lets a test that empties the dict reach
    # `is_model_path`.
    assert file_utils.MODEL_SUFFIXES == frozenset(file_utils.MODEL_MIME_BY_SUFFIX)
    assert len(file_utils.MODEL_SUFFIXES) == 5


def test_library_scan_projects_the_role_tables() -> None:
    """Mutation: restore `IMAGE_SUFFIXES` as the five hand-written names.

    The scan's role census answers for every suffix the library knows, so `.gif`,
    `.tif`, `.tiff` and `.svg` are images here even though only some of them can be
    thumbnailed or served inline.
    """
    assert library_scan.MODEL_SUFFIXES == policy.MODEL_SUFFIXES
    assert len(library_scan.MODEL_SUFFIXES) == 15
    assert library_scan.IMAGE_SUFFIXES == set(policy.IMAGE_SUFFIXES)
    assert len(library_scan.IMAGE_SUFFIXES) == 9
    assert library_scan.THUMBNAIL_IMAGE_SUFFIXES == frozenset(policy.THUMBNAIL_IMAGE_SUFFIXES)
    assert len(library_scan.THUMBNAIL_IMAGE_SUFFIXES) == 8, (
        "the nine images minus `.svg`: PIL cannot rasterise SVG, so it is never a thumb"
    )
    assert library_scan.NAMING_EXTS == frozenset(config.DEFAULT_MOUNT_IMPORT_EXTS)
    assert len(library_scan.NAMING_EXTS) == 25
    assert library_scan.BUNDLE_TEXT_EXTS == policy.TEXT_SUFFIXES
    assert len(library_scan.BUNDLE_TEXT_EXTS) == 6
    assert library_scan.ARCHIVE_SUFFIXES == frozenset(policy.ARCHIVE_SUFFIXES)
    assert len(library_scan.ARCHIVE_SUFFIXES) == 6, (
        "the census counts every declared container, not only the `.zip` a reader once opened"
    )


def test_proposal_engine_projects_its_three_tables() -> None:
    """Mutation: give the engine its own `{.scad, .lys, ...}` literal again.

    The engine's set is no longer a superset of the app's: the door accepts every
    format this census calls a model, so the two are the same 15. What differs is
    CAPABILITY - the cover renderer knows 4 of them - and that is the next test.
    """
    assert proposal_engine.MODEL_EXTS == set(policy.MODEL_SUFFIXES)
    assert len(proposal_engine.MODEL_EXTS) == 15
    assert proposal_engine.IMAGE_EXTS == set(policy.IMAGE_SUFFIXES)
    assert len(proposal_engine.IMAGE_EXTS) == 9
    assert proposal_engine.PREVIEW_EXTS == set(policy.COVER_PREVIEW_SUFFIXES)
    assert len(proposal_engine.PREVIEW_EXTS) == 4
    assert bundle_service.PREVIEW_SUFFIXES == frozenset(policy.COVER_PREVIEW_SUFFIXES)
    assert len(bundle_service.PREVIEW_SUFFIXES) == 4


# --- AC-1: the three disagreement sets are empty ----------------------------


def test_the_doors_and_the_census_do_not_disagree() -> None:
    """The measured bug in one assertion: any non-empty difference here is a door
    that refuses a format another door stores, or a census that counts a payload
    no door can hold.
    """
    assert proposal_engine.MODEL_EXTS - config.IMPORT_ALLOWED_EXTS == set(), (
        "a model the engine counts and the import door refuses is a proposal it cannot enact"
    )
    assert library_scan.MODEL_SUFFIXES - config.IMPORT_ALLOWED_EXTS == set()
    assert config.DEFAULT_MOUNT_IMPORT_EXTS - config.IMPORT_ALLOWED_EXTS == set(), (
        "the mount walk must copy every suffix the URL door accepts, or one door is quietly narrower"
    )
    assert config.IMPORT_BLOCKED_EXTS & config.DEFAULT_MOUNT_IMPORT_EXTS == set(), (
        "a suffix a door refuses by name must never be a mount default"
    )
    assert config.IMPORT_BLOCKED_EXTS & config.IMPORT_ALLOWED_EXTS == set(), (
        "allowed and blocked are disjoint by construction; an overlap would make the answer order-dependent"
    )


# --- AC-2: the importable arithmetic, stated rather than assumed ------------


def test_importable_is_the_payload_roles_plus_one_archive() -> None:
    """25 = 15 model + 9 image + 1 `.zip`, and the scan's accept-set is 24.

    Mutation: mark a second archive importable, or make a text suffix importable,
    and one of these numbers moves. The archive role is NOT a payload role: only
    `.zip` is importable because the upload, mount and URL doors unpack exactly a
    `.zip`, and the five library archives are read by the extract door and the
    detector without any door accepting them as a payload. The scan's 24 is the
    same subtraction: a `.zip` is a container the archive door owns, so it is
    importable and never a scan-accepted member file - which is why the web's
    `SCAN_EXTS` is 24 while `UPLOAD_ACCEPT` is 25.
    """
    assert len(policy.IMPORTABLE_SUFFIXES) == 25 == 15 + 9 + 1, (
        "15 model suffixes + 9 image suffixes + 1 archive suffix, the `.zip` - the "
        "other five archives are library archives no door imports"
    )
    assert policy.IMPORTABLE_SUFFIXES == (
        policy.MODEL_SUFFIXES | policy.IMAGE_SUFFIXES | {".zip"}
    ), (
        "importable is exactly model OR image OR the one `.zip`; text and other are "
        "never a payload, and the five library archives are no door's format"
    )
    assert len(policy.MODEL_SUFFIXES) == 15
    assert len(policy.IMAGE_SUFFIXES) == 9
    assert len(policy.ARCHIVE_SUFFIXES) == 6, (
        "six archives are READ by this tree: `.zip` plus the five library archives"
    )

    scanned = library_scan.MODEL_SUFFIXES | library_scan.IMAGE_SUFFIXES
    assert len(scanned) == 24, "the scan's accept-set is 24: the images are members now too"
    assert ".zip" not in scanned, "a `.zip` is the archive door's container, never a member file"
    for suffix in (".7z", ".rar", ".tar", ".gz", ".tgz"):
        assert suffix not in scanned, (
            f"{suffix} is a library archive, never a scan-accepted member file"
        )
        assert suffix not in config.IMPORT_ALLOWED_EXTS, (
            f"{suffix} is read by the extract door and refused by every import door: "
            "capability is not acceptance"
        )
    assert scanned < config.IMPORT_ALLOWED_EXTS


# --- capability is not acceptance ------------------------------------------


def test_the_viewer_and_the_cover_renderer_are_two_axes() -> None:
    """Mutation: add `.obj` to `COVER_PREVIEW_SUFFIXES` and every cover renders flat.

    `.obj` stays a suffix a user can OPEN and never one a cover is rendered from:
    `OBJLoader` has no `MTLLoader` and `.mtl` is not mount-imported (`Mf-c86d`),
    so an `.obj` cover would render with a flat default material and there is no
    user fix for it. Importable, viewable, never a face.
    """
    assert len(policy.VIEWER_SUFFIXES) == 5
    assert len(policy.COVER_PREVIEW_SUFFIXES) == 4
    assert policy.COVER_PREVIEW_SUFFIXES < policy.VIEWER_SUFFIXES, (
        "every cover is renderable by the viewer, and the cover renderer knows strictly fewer"
    )
    assert ".obj" in policy.VIEWER_SUFFIXES
    assert ".obj" not in policy.COVER_PREVIEW_SUFFIXES, (
        "`.obj` would render with a flat default material: OBJLoader has no MTLLoader and "
        "`.mtl` is not mount-imported (Mf-c86d), so there is no user fix for it"
    )
    assert ".obj" in policy.IMPORTABLE_SUFFIXES


def test_the_inline_axis_is_the_markup_policy() -> None:
    """Mutation: add `.svg` to `INLINE_SUFFIXES` and the API serves stored XSS.

    The vocabulary does not restate the XSS policy, it PINS itself to it:
    `asset_file_service.MARKUP_MEDIA_TYPES` is the forbid-list, so a future suffix
    declared as markup is refused inline by that one table rather than by an edit
    here. `.svg`/`.html`/`.htm` are importable (a door may store them) and never
    inline (a browser frame may not execute them from this origin).
    """
    assert ".svg" not in policy.INLINE_SUFFIXES
    assert ".html" not in policy.INLINE_SUFFIXES
    assert ".htm" not in policy.INLINE_SUFFIXES
    assert ".svg" in policy.IMPORTABLE_SUFFIXES, (
        "storing an SVG is fine; serving it inline from the API's origin is not"
    )
    assert ".html" not in proposal_engine.PREVIEW_EXTS
    assert ".svg" not in proposal_engine.PREVIEW_EXTS

    for suffix in policy.ALL_SUFFIXES:
        declared = asset_file_service.declared_media_type("", f"file{suffix}")
        if declared in asset_file_service.MARKUP_MEDIA_TYPES:
            assert suffix not in policy.INLINE_SUFFIXES, (
                f"{suffix} resolves to markup ({declared}), so it must never be served inline"
            )
    assert asset_file_service.declared_media_type("", "file.svg") in (
        asset_file_service.MARKUP_MEDIA_TYPES
    ), "the SVG row must stay markup, or the check above stops covering it"


# --- a suffix table, not a name table --------------------------------------


def test_every_suffix_is_a_suffix() -> None:
    """Mutation: add `thumbs.db` or `readme` to the table and every consumer breaks
    on a value that is not a suffix at all.

    A suffix starts with `.`, is lowercase, carries no path separator and occurs
    once. This is also the boundary the module docstring draws to `JUNK_NAMES` and
    friends: those answer "what is this NAME", a different question with a
    different owner.
    """
    suffixes = [row[0] for row in policy.SUFFIX_ROWS]
    for suffix in suffixes:
        assert suffix.startswith("."), f"{suffix!r} is a name, not a suffix"
        assert "/" not in suffix and "\\" not in suffix, f"{suffix!r} carries a path separator"
        assert suffix == suffix.lower(), f"{suffix!r} must be lowercase"
    assert len(set(suffixes)) == len(suffixes), "one row per suffix, or the projections disagree"
    assert len(suffixes) == 47

    names = (
        set(proposal_engine.JUNK_NAMES)
        | set(library_scan.IGNORED_FILENAMES)
        | set(entry_policy.JUNK_BASENAMES)
        | set(proposal_engine.APP_OWNED)
    )
    dotted = {name.casefold() for name in names if name.casefold().startswith(".")}
    assert dotted & policy.ALL_SUFFIXES == set(), (
        f"{sorted(dotted & policy.ALL_SUFFIXES)} are NAMEs: they answer 'is this file junk', "
        f"not 'what type is this' - a name is not a suffix"
    )


# --- the facts that must survive the merge --------------------------------


def test_a_3dm_is_a_model_for_the_door_and_not_for_the_mime_predicate() -> None:
    """Mutation: fold `MIMETYPE_OVERRIDES` into `MODEL_MIME_BY_SUFFIX`.

    `.3dm` is a model for the import door and the role census, and NOT for
    `is_model_path`, which gates covers and `KIND_MODEL` - no slicer in this tree
    opens a Rhino document. The override exists because `mimetypes` answers
    `text/vnd.in3d.3dml` (markup) or nothing at all, host-dependent; migration 18
    pinned the honest `application/octet-stream` in storage.
    """
    assert file_utils.MIMETYPE_OVERRIDES == {".3dm": "application/octet-stream"}
    assert ".3dm" not in file_utils.MODEL_MIME_BY_SUFFIX
    assert file_utils.is_model_path("a.3dm") is False
    assert ".3dm" in library_scan.MODEL_SUFFIXES
    assert ".3dm" in config.IMPORT_ALLOWED_EXTS


def test_the_rule_set_stamp_did_not_move() -> None:
    """Mutation: any table edit moves the stamp, and every stored report row means
    something different without saying so.

    The projections changed where the tables are READ FROM, not what they contain,
    so the digest is unchanged by construction. If this reds, a value changed and
    the reports that recorded the old stamp are no longer comparable.
    """
    assert proposal_engine.RULE_SET_STAMP == (
        "426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b"
    )


# --- the viewer driver capability (Mf-akdr) --------------------------------


def _table_with_stp_at(axis: str) -> tuple:
    """The real table with `.stp` restated at `axis`, through the public row helper."""
    return tuple(
        policy._row(
            ".stp", policy.MODEL,
            media_type="model/step", viewer=True, cover_preview=True,
            importable=True, wire_rank=4, viewer_driver="step", up_axis=axis,
        )
        if row[0] == ".stp"
        else row
        for row in policy.SUFFIX_ROWS
    )


def test_the_viewer_driver_table_is_clean() -> None:
    """Mutation: drop a driver ID or move an axis and the boot guard reds.

    The five viewer suffixes promise a loader the web app implements, and that
    promise is a driver ID plus the direction the driver's own coordinates call
    up. The guard is the revert-proof: a row that loses its ID, gains an axis
    outside `UP_AXES` or is opened by a role that is not a model turns
    `make verify-version` red instead of silently disappearing from the viewer.
    """
    assert len(policy._row(".zzz", policy.MODEL)) == 14, (
        "a row carries fourteen fields: the ten the projections read plus the viewer "
        "driver and its axis plus the archive driver and its backends"
    )
    assert policy.viewer_driver_errors() == (), (
        "the committed table declares no capability it cannot honour"
    )
    assert len(policy.VIEWER_SUFFIXES) == 5
    assert len(policy.VIEWER_DRIVER_IDS) == 4
    assert policy.VIEWER_DRIVER_IDS == ("3mf", "stl", "obj", "step"), (
        "declaration order, deduplicated: the order the model block is written in"
    )

    field = policy.ROW_FIELDS.index
    declared = {
        row[field("suffix")]: row[field("viewer_driver")]
        for row in policy.SUFFIX_ROWS
        if row[field("viewer")]
    }
    assert declared == {
        ".3mf": "3mf",
        ".stl": "stl",
        ".obj": "obj",
        ".step": "step",
        ".stp": "step",
    }, "`step` names the driver, so two suffixes share one ID and not the other way round"
    for row in policy.SUFFIX_ROWS:
        if not row[field("viewer")]:
            continue
        assert row[field("up_axis")] in policy.UP_AXES, (
            f"{row[0]} declares an axis no rotation can honour"
        )
        assert row[field("role")] == policy.MODEL, (
            f"{row[0]} is a viewer format but not a model, so no loader can exist"
        )


def test_a_viewer_suffix_with_no_driver_reds() -> None:
    """Mutation: declare a viewer format and skip the driver.

    Today's table would pass every projection equality with such a row - it adds
    a suffix to `VIEWER_SUFFIXES` and no other set notices - so the loader the
    viewer promises would simply not exist and nothing would say so.
    """
    rows = policy.SUFFIX_ROWS + (
        policy._row(
            ".zzz", policy.MODEL,
            viewer=True, cover_preview=True, importable=True, wire_rank=99,
        ),
    )
    errors = policy.viewer_driver_errors(rows)
    assert any(
        ".zzz" in error and "declares no viewer driver" in error for error in errors
    ), f"a viewer format with no driver names nothing to load: {errors}"


def test_an_up_axis_outside_y_and_z_reds() -> None:
    """Mutation: give a driver an `"x"` up-axis and every loader renders on its side.

    A viewer format is Y-up or Z-up. An axis outside that pair is a lie no
    rotation can honour, and the guard names the pair so the fix is obvious.
    """
    rows = policy.SUFFIX_ROWS + (
        policy._row(
            ".zzz", policy.MODEL,
            viewer=True, viewer_driver="zzz", up_axis="x", wire_rank=99,
        ),
    )
    errors = policy.viewer_driver_errors(rows)
    assert any(
        ".zzz" in error
        and "zzz" in error
        and "'x'" in error
        and "('y', 'z')" in error
        for error in errors
    ), f"an up-axis outside {policy.UP_AXES} is not orientation: {errors}"


def test_a_non_viewer_row_carrying_a_driver_reds() -> None:
    """Mutation: leave a driver on a row the viewer never opens.

    Such a row is an orphan: it names a loader no door can reach, so a consumer
    that trusted `viewerDriver` alone would offer a viewer that does not exist.
    Delete the orphan clause and this row produces zero reds.
    """
    rows = policy.SUFFIX_ROWS + (
        policy._row(
            ".zzz", policy.MODEL,
            viewer=False, viewer_driver="stl", up_axis="z",
            importable=True, wire_rank=99,
        ),
    )
    errors = policy.viewer_driver_errors(rows)
    assert any(".zzz" in error and "orphan" in error for error in errors), (
        f"a driver on a non-viewer row is a capability nothing can reach: {errors}"
    )


def test_a_viewer_row_whose_role_is_not_model_reds() -> None:
    """Mutation: mark an image a viewer format and the viewer promises a loader for it.

    Only a model may be a viewer format: the loaders this tree implements parse
    model payloads, so a viewer image would claim a capability no code can honour
    even though every projection set would still agree.
    """
    rows = policy.SUFFIX_ROWS + (
        policy._row(
            ".zzz", policy.IMAGE,
            viewer=True, viewer_driver="zzz", up_axis="z",
            importable=True, wire_rank=99,
        ),
    )
    errors = policy.viewer_driver_errors(rows)
    assert any(
        ".zzz" in error
        and "image" in error
        and "only a model may be a viewer format" in error
        for error in errors
    ), f"a viewer format that is not a model names a loader that cannot exist: {errors}"


def test_step_and_stp_sharing_one_driver_is_legal() -> None:
    """The negative control: a repeated driver ID is not a duplicate.

    `.step` and `.stp` are the same format under two suffixes, so they share the
    `step` driver at the same axis. The repeated declaration is the ID being a
    driver and not a suffix; the conflict clause is about two AXES, and this pair
    must stay silent - if it ever reds, the guard has started reading the suffix
    again.
    """
    assert policy.viewer_driver_errors() == (), (
        "`.step`/`.stp` at one axis is the committed, legal case"
    )
    assert policy.viewer_driver_errors(_table_with_stp_at("z")) == (), (
        "restating the shared driver explicitly must not read as a duplicate"
    )


def test_one_driver_declared_with_two_different_axes_reds() -> None:
    """Mutation: give `.stp` an `"y"` up-axis while `.step` stays `"z"`.

    A loader and its up-axis travel together, so two axes for one driver is a
    contradiction no consumer can resolve. This is what "duplicate" means here:
    `.step`/`.stp` at one axis is legal, and two axes for that same driver red.
    """
    errors = policy.viewer_driver_errors(_table_with_stp_at("y"))
    conflicts = [error for error in errors if "different up-axes" in error]
    assert len(conflicts) == 1, f"one conflicting driver is one sentence: {errors}"
    conflict = conflicts[0]
    assert all(
        token in conflict
        for token in ("step", ".step", ".stp", "'z'", "'y'")
    ), f"the conflict must name its driver and both declarations: {conflict}"


def test_cardinality_reds_when_a_viewer_row_is_dropped() -> None:
    """Mutation: delete the `.stl` viewer row and the viewer quietly loses a format.

    A smaller set is not an error to any consumer - it just refuses a format
    quietly - so the guard states what "all of them" means and counts both the
    suffixes and the driver IDs from the rows it was handed.
    """
    rows = tuple(row for row in policy.SUFFIX_ROWS if row[0] != ".stl")
    errors = policy.viewer_driver_errors(rows)
    assert any(
        "4 viewer suffixes" in error and "expected 5" in error for error in errors
    ), f"a dropped viewer suffix is a capability the app lost silently: {errors}"
    assert any(
        "3 viewer driver IDs" in error and "expected 4" in error for error in errors
    ), f"dropping `.stl` also drops its driver, and the count says so: {errors}"


def test_cardinality_reds_on_an_extra_viewer_and_driver() -> None:
    """Mutation: grow the viewer without agreeing what "all of them" is.

    An extra viewer suffix with its own driver is a loader the web map does not
    implement, so both cardinalities move and the guard names the expected sizes
    rather than the literal 5 and 4.
    """
    rows = policy.SUFFIX_ROWS + (
        policy._row(
            ".zzz", policy.MODEL,
            viewer=True, viewer_driver="zzz", up_axis="z", wire_rank=99,
        ),
    )
    errors = policy.viewer_driver_errors(rows)
    assert any(
        "6 viewer suffixes" in error and "expected 5" in error for error in errors
    ), f"a new viewer suffix must be counted: {errors}"
    assert any(
        "5 viewer driver IDs" in error and "expected 4" in error for error in errors
    ), f"a new driver ID must be counted against the expectation: {errors}"


# --- the archive driver capability (Mf-cme8) -------------------------------


def _table_with(suffix: str, rows: tuple | None = None, **changes) -> tuple:
    """The real table with one row restated, through the public row helper.

    `changes` names only the fields the mutation touches; every other committed
    value is carried over, so a test cannot silently drop an unrelated column and
    pass because the row it meant to break became something else. `rows` restates
    one row of an already-mutated table, for a conflict that needs two rows.
    """
    source = policy.SUFFIX_ROWS if rows is None else rows
    for row in source:
        if row[0] != suffix:
            continue
        restated = dict(zip(policy.ROW_FIELDS, row, strict=True))
        restated.pop("suffix")
        role = restated.pop("role")
        restated.update(changes)
        replacement = policy._row(suffix, role, **restated)
        return tuple(replacement if entry[0] == suffix else entry for entry in source)
    raise AssertionError(f"{suffix} is not in the vocabulary")


def test_the_archive_driver_table_is_clean() -> None:
    """Mutation: drop a reader, reorder a fallback or invent a backend and the boot guard reds.

    The six archive rows promise a reader this tree can run, and that promise is a
    driver ID plus an ordered list of backends. The guard is the revert-proof: a
    container that loses its driver or its backends, a backend the policy cannot
    name, a driver whose two declarations disagree, or a wrong count turns
    `make verify-version` red instead of silently leaving a format unreadable.
    """
    assert policy.archive_driver_errors() == (), (
        "the committed table declares no archive capability it cannot honour"
    )
    assert policy.ARCHIVE_DRIVER_IDS == ("zipfile", "sevenzip", "rar", "tar"), (
        "declaration order, deduplicated: `.zip` leads, and `.tar`/`.tgz`/`.gz` are ONE `tar`"
    )
    assert len(policy.ARCHIVE_SUFFIXES) == 6
    assert len(policy.ARCHIVE_DRIVER_IDS) == 4


def test_an_archive_suffix_with_no_driver_reds() -> None:
    """Mutation: declare a container and skip the reader that opens it.

    Today's table would pass every projection equality with such a row - it adds a
    suffix to `ARCHIVE_SUFFIXES` and no other set notices - so the reader the row
    promises would simply not exist and nothing would say so.
    """
    errors = policy.archive_driver_errors(_table_with(".7z", archive_driver=None))
    assert any(
        ".7z" in error and "declares no archive driver" in error for error in errors
    ), f"an archive format with no driver names nothing to run: {errors}"


def test_an_archive_suffix_with_no_backend_reds() -> None:
    """Mutation: name a driver and leave the backend list empty.

    A driver with no backends is a reader that cannot be asked anything: the
    listing and the member read have no implementation behind them, so the row
    claims a capability with nothing to run.
    """
    errors = policy.archive_driver_errors(_table_with(".rar", archive_backends=()))
    assert any(
        ".rar" in error and "declares no archive backends" in error for error in errors
    ), f"an archive format with no backend names a driver with nothing behind it: {errors}"


def test_a_non_archive_row_carrying_a_driver_reds() -> None:
    """Mutation: leave an archive driver on a row that is not an archive.

    Such a row is an orphan: it names a reader no role can reach, so a consumer
    that trusted `archiveDriver` alone would offer to open a model as a container.
    Delete the orphan clause and this row produces zero reds.
    """
    errors = policy.archive_driver_errors(_table_with(".svg", archive_driver="zipfile"))
    assert any(
        ".svg" in error
        and "'zipfile'" in error
        and "not an archive" in error
        and "orphan" in error
        for error in errors
    ), f"a driver on a non-archive row is a capability nothing can reach: {errors}"


def test_a_non_archive_row_carrying_backends_reds() -> None:
    """Mutation: leave an archive backend list on a row that is not an archive.

    The backends are the second half of the same orphan: a row that opens nothing
    but names what would open it is a capability with no door, and the guard has
    to name the offending VALUE, not just the suffix.
    """
    errors = policy.archive_driver_errors(_table_with(".svg", archive_backends=("zipfile",)))
    assert any(
        ".svg" in error
        and "(" in error
        and "zipfile" in error
        and "not an archive" in error
        and "orphan" in error
        for error in errors
    ), f"backends on a non-archive row are a capability nothing can reach: {errors}"


def test_one_driver_declared_with_two_different_backend_lists_reds() -> None:
    """Mutation: give `.7z` and a second `sevenzip` row reordered fallbacks.

    A backend list is an ORDER: `bsdtar` first and `py7zr` as the fallback is a
    different reader from the reverse. Two declarations for one driver that
    disagree - including the reordered form, where the strings are the same and
    only the priority moved - is a contradiction no caller can resolve, and the
    message names every `suffix as (backend, ...)` declaration.
    """
    rows = _table_with(".7z", archive_backends=("py7zr", "bsdtar"))
    rows = _table_with(
        ".rar", rows=rows, archive_driver="sevenzip", archive_backends=("bsdtar", "py7zr")
    )
    errors = policy.archive_driver_errors(rows)
    conflicts = [error for error in errors if "different backend lists" in error]
    assert len(conflicts) == 1, f"one conflicting driver is one sentence: {errors}"
    conflict = conflicts[0]
    assert all(
        token in conflict
        for token in ("sevenzip", ".7z as (py7zr, bsdtar)", ".rar as (bsdtar, py7zr)")
    ), f"the conflict must name its driver and both declarations: {conflict}"


def test_rows_sharing_one_identical_backend_list_are_legal() -> None:
    """The negative control: a repeated driver with the SAME list is not a duplicate.

    `.tar`, `.tgz` and `.gz` are one format under three suffixes, so they share the
    `tar` driver with the identical tuple. The repeated declaration is the ID being
    a driver and not a suffix; the conflict clause is about two different lists,
    and restating one of them explicitly must stay silent - if it ever reds, the
    guard has started reading the suffix again.
    """
    assert policy.archive_driver_errors() == (), (
        "`.tar`/`.tgz`/`.gz` at one backend list is the committed, legal case"
    )
    assert policy.archive_driver_errors(_table_with(".tgz", archive_backends=("tarfile",))) == (), (
        "restating the shared driver explicitly must not read as a duplicate"
    )


def test_a_backend_outside_the_capability_table_reds() -> None:
    """Mutation: name a backend the policy has no capabilities for.

    `ARCHIVE_BACKEND_CAPABILITIES` is the only place a backend is declared, so a
    name outside it is a reader with no implementation and no capability row. The
    guard names the suffix, the offending backend and the allowed set, because the
    fix is a typo or a missing table row and the message has to say which.
    """
    errors = policy.archive_driver_errors(_table_with(".rar", archive_backends=("7z",)))
    assert any(
        ".rar" in error and "'7z'" in error and "allowed set" in error and "'bsdtar'" in error
        for error in errors
    ), f"a backend outside the capability table is a reader that cannot exist: {errors}"


def test_a_backend_repeated_inside_one_row_reds() -> None:
    """Mutation: list the same backend twice in one row's ordered fallbacks.

    A repeat is a fallback that can never be reached and a capability counted
    twice: the list says "try this, then this" about one implementation. The
    message names the suffix, the backend and the list it appears in.
    """
    errors = policy.archive_driver_errors(_table_with(".7z", archive_backends=("bsdtar", "bsdtar")))
    assert any(
        ".7z" in error and "'bsdtar'" in error and "twice" in error and "('bsdtar', 'bsdtar')" in error
        for error in errors
    ), f"a backend repeated in one row is a fallback that cannot fall: {errors}"


def test_cardinality_reds_when_an_archive_row_is_dropped() -> None:
    """Mutation: delete the `.rar` row and the library quietly loses a container.

    A smaller set is not an error to any consumer - it just refuses a format
    quietly - so the guard states what "all of them" means and counts both the
    archive suffixes and the distinct driver IDs from the rows it was handed.
    """
    rows = tuple(row for row in policy.SUFFIX_ROWS if row[0] != ".rar")
    errors = policy.archive_driver_errors(rows)
    assert any(
        "5 archive suffixes" in error and "expected 6" in error for error in errors
    ), f"a dropped archive suffix is a format the app lost silently: {errors}"
    assert any(
        "3 archive driver IDs" in error and "expected 4" in error for error in errors
    ), f"dropping `.rar` also drops its driver, and the count says so: {errors}"


def test_cardinality_reds_on_an_extra_archive_and_driver() -> None:
    """Mutation: grow the archive table without agreeing what "all of them" is.

    An extra archive suffix with its own driver is a container nothing else in the
    tree recognises, so both cardinalities move and the guard names the expected
    sizes rather than the literal 6 and 4.
    """
    rows = policy.SUFFIX_ROWS + (
        policy._row(
            ".zzz", policy.ARCHIVE,
            archive_driver="zzz", archive_backends=("zipfile",),
        ),
    )
    errors = policy.archive_driver_errors(rows)
    assert any(
        "7 archive suffixes" in error and "expected 6" in error for error in errors
    ), f"a new archive suffix must be counted: {errors}"
    assert any(
        "5 archive driver IDs" in error and "expected 4" in error for error in errors
    ), f"a new archive driver ID must be counted against the expectation: {errors}"


def test_the_archive_vocabulary_matches_the_engine() -> None:
    """Mutation: let `proposal_engine` keep its own archive list and the two drift.

    The engine's `ARCHIVE_EXTS` and its per-format `READER_CAPABILITY` are what the
    extract door and the detector actually ask, so the vocabulary has to be the
    same six suffixes and the same ordered backends. A suffix the engine opens and
    the table does not name is a format the web cannot describe; a backend order
    that differs is a different reader than the one the digest reports.
    """
    assert set(policy.ARCHIVE_SUFFIXES) == proposal_engine.ARCHIVE_EXTS, (
        "the engine reads exactly the six suffixes the vocabulary declares"
    )
    field = policy.ROW_FIELDS.index
    for row in policy.SUFFIX_ROWS:
        if row[field("role")] != policy.ARCHIVE:
            continue
        assert row[field("archive_backends")] == proposal_engine.READER_CAPABILITY[row[0]], (
            f"{row[0]} declares an ordered backend list the engine's reader does not have"
        )
    assert policy.ARCHIVE_DRIVER_IDS == ("zipfile", "sevenzip", "rar", "tar"), (
        "declaration order, deduplicated: the order the archive block is written in"
    )
