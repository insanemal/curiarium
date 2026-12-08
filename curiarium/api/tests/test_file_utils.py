"""Tests for `file_utils`: the bundle-member path helpers (Mf-1agz).

`is_bundle_member` and `is_generic_container_root` decide what a detected bundle
owns and which archive entry roots are meaningless, so they are pinned beside
the module that owns them. They moved here from the bundle detector's tests with
the helpers themselves.
"""

import mimetypes

import pytest
from fastapi import HTTPException

import asset_file_service
import file_utils

CLOCKWORK_ROOT = "17_ClockworkMonster"


def test_is_bundle_member_is_strictly_below_and_raw() -> None:
    assert file_utils.is_bundle_member("A/B/c.zip", {"A"}) is True
    assert file_utils.is_bundle_member("A/B/c.zip", {"A/B"}) is True
    assert file_utils.is_bundle_member("A/c.zip", {"A"}) is True
    assert file_utils.is_bundle_member("A.zip", {"A"}) is False, "a twin beside the directory is not a member"
    assert file_utils.is_bundle_member("AB/c.zip", {"A"}) is False, "a segment boundary, not a string prefix"
    assert file_utils.is_bundle_member("A/B/c.zip", {"a"}) is False, "raw and case-sensitive, like the strip"
    assert file_utils.is_bundle_member("A/B/c.zip", set()) is False
    assert file_utils.is_bundle_member("c.zip", {"A"}) is False


@pytest.mark.parametrize("name", ["files", "Files", "images", "models", "stl", "STL"])
def test_generic_container_roots_are_the_four_names_casefolded(name: str) -> None:
    assert file_utils.is_generic_container_root(name) is True


@pytest.mark.parametrize("name", ["files_and_docs", "my files", "FileShare", CLOCKWORK_ROOT])
def test_a_genuine_root_is_not_a_generic_container(name: str) -> None:
    """An exact set, not a prefix test: these are real bundle roots in the library."""
    assert file_utils.is_generic_container_root(name) is False


# --- the import door and the honest mime (Mf-56hi) --------------------------


def test_build_import_filename_accepts_a_rhino_document() -> None:
    """Mf-56hi: the door takes `.3dm` from the URL and from a caller's override."""
    assert (
        file_utils.build_import_filename("https://example.test/files/body.3dm", {}, None)
        == "body.3dm"
    )
    assert (
        file_utils.build_import_filename("https://example.test/download", {}, "lid.3dm")
        == "lid.3dm"
    )


def test_build_import_filename_still_refuses_a_blend_file() -> None:
    """The mutation witness: acceptance is the allow-list, not a loosened door."""
    with pytest.raises(HTTPException) as excinfo:
        file_utils.build_import_filename("https://example.test/files/scene.blend", {}, None)
    assert excinfo.value.status_code == 415


def test_guess_mime_from_path_corrects_the_stdlib_3dm_lie() -> None:
    """`mimetypes` answers `text/vnd.in3d.3dml` for `x.3dm`; the library does not.

    That stdlib value comes from a host's /etc/mime.types (3DML markup merely
    shares the suffix); a slim image with no /etc/mime.types has no `.3dm` mapping
    at all and would fall through to the `application/octet-stream` default. So
    `MIMETYPE_OVERRIDES` exists to make the answer host-independent - a stronger
    reason than "correct the built-in table" - and is applied once, not per caller.
    """
    assert file_utils.guess_mime_from_path("x.3dm") == "application/octet-stream"
    assert file_utils.mime_from_content_type("", "x.3dm") == "application/octet-stream"


@pytest.mark.parametrize(
    ("suffix", "mime"),
    [
        (".stl", "model/stl"),
        (".3mf", "model/3mf"),
        (".step", "model/step"),
        (".stp", "model/step"),
        (".obj", "model/obj"),
    ],
)
def test_the_model_mime_table_is_unchanged(suffix: str, mime: str) -> None:
    assert file_utils.MODEL_MIME_BY_SUFFIX[suffix] == mime


def test_a_rhino_document_is_a_model_for_the_door_but_not_for_is_model_path() -> None:
    """The ticket's choice (B), pinned: `.3dm` is never a `MODEL_MIME_BY_SUFFIX` row.

    That table is `model/*`-only by contract and is mirrored into the web's slicer
    affordance sets, so a row here would claim a loader no slicer in this tree has.
    """
    assert file_utils.MODEL_SUFFIXES == frozenset({".stl", ".3mf", ".step", ".stp", ".obj"})
    assert ".3dm" not in file_utils.MODEL_MIME_BY_SUFFIX
    assert file_utils.is_model_path("x.3dm") is False


def test_declared_media_type_refuses_to_preview_a_rhino_document() -> None:
    """The frame is refused, not served as the stdlib's `text/plain` downgrade."""
    assert (
        asset_file_service.declared_media_type("application/octet-stream", "x.3dm")
        == "application/octet-stream"
    )
    assert asset_file_service.preview_media_type("application/octet-stream", "x.3dm") is None


# --- the import door and the honest mime (Mf-m378) --------------------------


def test_build_import_filename_accepts_an_obj_model() -> None:
    """Mf-m378: the door takes `.obj` from the URL and from a caller's override."""
    assert (
        file_utils.build_import_filename("https://example.test/files/part.obj", {}, None)
        == "part.obj"
    )
    assert (
        file_utils.build_import_filename("https://example.test/download", {}, "plate.obj")
        == "plate.obj"
    )


def test_the_stdlib_is_honest_about_obj_and_wrong_about_3dm() -> None:
    """Two suffixes, two mime stories, and only one of them needs correcting.

    ``mimetypes.init(files=[])`` is not an isolation idiom: it prepends the built-in
    ``knownfiles``, so it still reads /etc/mime.types and measures the host, not the
    built-in table. The isolation idiom is ``mimetypes.MimeTypes()``, which calls
    ``read(())`` and therefore reads no files at all - so it answers identically in
    the published image and on this host, and needs no prior ``init()``.

    That built-in table answers ``application/octet-stream`` for ``.obj`` and nothing
    at all for ``.3dm``/``.3mf``, which is why ``MODEL_MIME_BY_SUFFIX`` must answer
    first: a ``.obj`` stores, downloads and serves as ``model/obj`` whatever the
    host's mime table says. ``.3dm`` is the contrast - nothing built in names it, so
    it needs an ``MIMETYPE_OVERRIDES`` row. The library's answer is host-independent;
    only the raw stdlib's is not, and that is the point the old version of this
    docstring got backwards.

    ``.stl`` is the one case that differs by CPython VERSION rather than by
    environment: 3.14 added ``'.stl': 'model/stl'`` to its built-in table, 3.12 and
    3.13 have no ``.stl`` row at all. That one is pinned as an envelope for exactly
    that reason.
    """
    # Block 1 - the contract: host-independent, and the part with teeth. Each line
    # is the mutation witness for one break, named above it.
    # Witness for `.obj` leaving the model table, or the table not answering before
    # the stdlib: `guess_mime_from_path` would fall to the built-in table's
    # `application/octet-stream` in the image and this line would red.
    assert file_utils.guess_mime_from_path("x.obj") == "model/obj"
    # Witness for the override being read at all.
    assert file_utils.guess_mime_from_path("x.3dm") == "application/octet-stream"
    # Witness for the `.obj` row itself, independent of the reader.
    assert file_utils.MODEL_MIME_BY_SUFFIX[".obj"] == "model/obj"
    # Witness for `.3dm` being pulled into the `model/*` table.
    assert ".3dm" not in file_utils.MODEL_MIME_BY_SUFFIX
    # Witness for a row gained or lost: exactly one, and it is `.3dm`.
    assert file_utils.MIMETYPE_OVERRIDES == {".3dm": "application/octet-stream"}, (
        "exactly one row: `.obj` is honest, so it must never be listed here"
    )

    # Block 2 - CPython's built-in literal table, via the isolation idiom: `read(())`
    # reads no files, so these answers are identical in the image and on this host.
    builtin = mimetypes.MimeTypes()
    assert builtin.guess_type("x.obj") == ("application/octet-stream", None)
    assert builtin.guess_type("x.3dm") == (None, None)
    assert builtin.guess_type("x.3mf") == (None, None)
    # `.stl` is the ONLY row that differs by CPython VERSION: 3.14 added
    # `'.stl': 'model/stl'` to its built-in table (mimetypes.py line 642); 3.12 and
    # 3.13 have no `.stl` row. So this is an envelope keyed on version, not on
    # environment - and it stays narrow: `application/octet-stream` and every
    # `text/*` answer fail it, so a wrong new answer still reds.
    assert builtin.guess_type("x.stl") in {(None, None), ("model/stl", None)}, (
        "CPython 3.14 added `.stl` to its built-in table, 3.12/3.13 have none: a "
        "VERSION difference, not an environment one, so both answers are correct"
    )

    # Block 3 - the ambient table (the lazily-inited global), which DOES read
    # /etc/mime.types and is therefore environment-DEPENDENT. This is exactly why
    # the pin cannot be an equality on one environment's answer. Each envelope names
    # the two measured environments, and neither accepts a genuinely wrong answer:
    # `text/plain` for `.obj` and `application/octet-stream` for `.3dm` are outside.
    assert mimetypes.guess_type("x.obj") in {("model/obj", None), ("application/octet-stream", None)}, (
        "host with /etc/mime.types (`model/obj obj`) vs python:3.12-slim, which has none"
    )
    assert mimetypes.guess_type("x.3dm") in {("text/vnd.in3d.3dml", None), (None, None)}, (
        "host with /etc/mime.types (`text/vnd.in3d.3dml ... 3dm`) vs python:3.12-slim, which has no `.3dm` row at all"
    )
