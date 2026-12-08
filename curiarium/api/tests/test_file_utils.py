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

    That stdlib value comes from the built-in `types_map` (3DML markup merely
    shares the suffix) and a slim image with no /etc/mime.types answers the same,
    so it is corrected once in `file_utils.MIMETYPE_OVERRIDES`, not per caller.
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

    Measured on Python 3.14.10 with ``mimetypes.init(files=[])``: the built-in table
    answers ``('model/obj', None)`` for ``.obj`` and ``('text/vnd.in3d.3dml', None)``
    for ``.3dm``. The published ``python:3.12-slim`` image answers
    ``application/octet-stream`` for ``.obj`` (an older built-in table, no
    /etc/mime.types), which is exactly why ``MODEL_MIME_BY_SUFFIX`` answers first: a
    ``.obj`` stores, downloads and serves as ``model/obj`` whatever the host's mime
    table says, and no ``MIMETYPE_OVERRIDES`` row is needed for it. ``.3dm`` is the
    contrast - the stdlib is confidently wrong about it, so ``MIMETYPE_OVERRIDES``
    corrects it to ``application/octet-stream``.

    ``mimetypes.init`` mutates process-global state, so the measured answers are read
    inside a ``try`` and the host default is restored in the ``finally``; otherwise
    every later test in this process would see a table without /etc/mime.types.
    """
    assert file_utils.guess_mime_from_path("x.obj") == "model/obj"
    assert file_utils.MIMETYPE_OVERRIDES == {".3dm": "application/octet-stream"}, (
        "exactly one row: `.obj` is honest, so it must never be listed here"
    )
    try:
        mimetypes.init(files=[])
        assert mimetypes.guess_type("x.obj") == ("model/obj", None), (
            "the stdlib is honest about `.obj` on the measured interpreter"
        )
        assert mimetypes.guess_type("x.3dm") == ("text/vnd.in3d.3dml", None), (
            "and confidently wrong about `.3dm` - that is what the override corrects"
        )
    finally:
        mimetypes.init()
