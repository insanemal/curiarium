"""Pillow thumbnail contract, pinned across the 10.4 -> 12.3 -> 13.0 bumps (Mf-xzei, Mf-w0q3).

``asset_service`` is the only runtime PIL importer, and its three thumbnail
entry points (``save_thumb_image``, ``save_thumb_bytes``, ``extract_3mf_thumbnail``
via ``ensure_model_thumbnail``) were previously exercised only indirectly. This
module pins their *contract*: the URL string they return, the JPEG/mode/size of
the file they write, the flatten-onto-canvas behaviour for alpha input, the
"never upscale" bound, the error path that must not leave debris, and the
3MF-embedded-thumbnail success path.

It deliberately asserts invariants only - no image hashes, no byte lengths, no
exact JPEG bytes. Byte-identity between Pillow releases is an artefact of the
wheel that shipped libjpeg/zlib, not of this code, so an identical-bytes
assertion would fail on the very bump this file is meant to gate.

``THUMBS`` is bound into ``asset_service`` by ``from db import ... THUMBS`` at
import time, so every test rebinds it on the module and creates the directory:
``save_thumb_image`` never mkdirs it, and the resulting ``FileNotFoundError``
would be swallowed by its blanket ``except`` and show up as a silent ``None``.

The stored ceiling and JPEG quality are NAMED constants
(``asset_service.THUMB_MAX_EDGE`` / ``THUMB_JPEG_QUALITY``) rather than literals
inside the encoder: ``thumb_regenerate`` decides staleness by comparing a thumb's
header geometry against the ceiling, and the browser pins its own device ceiling
(``SNAPSHOT_MAX_DEVICE_EDGE`` in ``curiarium/web/src/lib/snapshotRenderer.ts``) to
the same number, so the two halves cannot drift about how big a preview may be.
"""

from __future__ import annotations

import inspect
import io
import re
import zipfile
from pathlib import Path

import pytest
from PIL import Image

import asset_service

HERE = Path(__file__).resolve()
REPO_ROOT = HERE.parents[3] if len(HERE.parents) > 3 else None
SNAPSHOT_RENDERER = (
    REPO_ROOT / "curiarium" / "web" / "src" / "lib" / "snapshotRenderer.ts"
    if REPO_ROOT is not None
    else None
)

# The canvas colour ``save_thumb_image`` composites alpha onto.
CANVAS = (248, 250, 252)
# A strongly non-canvas red, so a corner that kept its source colour is obvious.
SOURCE_RED = (200, 30, 30)
# The stored JPEG quality (``asset_service.THUMB_JPEG_QUALITY``) is lossy. Measured
# on Pillow 10.4.0 the flat canvas decodes as (249, 250, 252) - one LSB off in the
# red channel - so +/-4 per channel is the tightest tolerance that reliably passes
# without being kernel-version specific.
CHANNEL_TOLERANCE = 4


@pytest.fixture()
def thumbs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Rebind ``asset_service.THUMBS`` to a real, existing directory."""
    directory = tmp_path / "thumbs"
    directory.mkdir(parents=True)
    monkeypatch.setattr(asset_service, "THUMBS", directory)
    return directory


def png_bytes(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def assert_corner_is_canvas(path: Path) -> None:
    with Image.open(path) as written:
        written.load()
        assert written.format == "JPEG"
        assert written.mode == "RGB"
        corner = written.getpixel((0, 0))
    for actual, expected in zip(corner, CANVAS, strict=True):
        assert abs(actual - expected) <= CHANNEL_TOLERANCE, f"corner {corner} is not the {CANVAS} canvas"
    # Decisively not the source colour: at least one channel is far from it.
    assert max(abs(actual - source) for actual, source in zip(corner, SOURCE_RED, strict=True)) > 40, (
        f"corner {corner} still looks like the un-flattened source {SOURCE_RED}"
    )


def test_save_thumb_image_downscales_to_the_ceiling(thumbs: Path) -> None:
    asset_id = "asset-downscale"
    source = Image.new("RGB", (1600, 1200), (60, 120, 180))

    url = asset_service.save_thumb_image(asset_id, source)

    assert url == f"/thumb/{asset_id}.jpg"
    written = thumbs / f"{asset_id}.jpg"
    assert written.is_file()
    with Image.open(written) as thumb:
        assert thumb.format == "JPEG"
        assert thumb.mode == "RGB"
        # Aspect preserved: 1200 * 1024 / 1600 == 768 exactly.
        assert thumb.size == (1024, 768)


def test_save_thumb_image_never_upscales(thumbs: Path) -> None:
    asset_id = "asset-tiny"
    url = asset_service.save_thumb_image(asset_id, Image.new("RGB", (2, 2), (10, 200, 30)))

    assert url == f"/thumb/{asset_id}.jpg"
    with Image.open(thumbs / f"{asset_id}.jpg") as thumb:
        assert thumb.size == (2, 2)


def test_save_thumb_image_flattens_rgba_onto_canvas(thumbs: Path) -> None:
    asset_id = "asset-rgba"
    source = Image.new("RGBA", (600, 400), (*SOURCE_RED, 0))

    url = asset_service.save_thumb_image(asset_id, source)

    assert url == f"/thumb/{asset_id}.jpg"
    assert_corner_is_canvas(thumbs / f"{asset_id}.jpg")


def test_save_thumb_image_flattens_palette_transparency_onto_canvas(thumbs: Path) -> None:
    asset_id = "asset-palette"
    source = Image.new("P", (600, 400), 0)
    palette = list(SOURCE_RED) + [0, 0, 0] * 255
    source.putpalette(palette)
    source.info["transparency"] = 0
    data = png_bytes(source)

    # The transparency must survive the PNG round trip, otherwise the flatten
    # branch would never be reached and the assertion would be vacuous.
    with Image.open(io.BytesIO(data)) as reopened:
        assert reopened.mode == "P"
        assert "transparency" in reopened.info
        url = asset_service.save_thumb_image(asset_id, reopened)

    assert url == f"/thumb/{asset_id}.jpg"
    assert_corner_is_canvas(thumbs / f"{asset_id}.jpg")


def test_save_thumb_bytes_rejects_garbage_without_leaving_files(thumbs: Path) -> None:
    asset_id = "asset-garbage"

    assert asset_service.save_thumb_bytes(asset_id, b"not an image") is None
    assert not (thumbs / f"{asset_id}.jpg").exists()
    assert list(thumbs.iterdir()) == []


def test_ensure_model_thumbnail_extracts_embedded_3mf_thumbnail(thumbs: Path, tmp_path: Path) -> None:
    asset_id = "asset-3mf"
    model = tmp_path / "model.3mf"
    # Above the ceiling on purpose: the reference library's real 3MF previews are
    # all <= 512, so only a synthetic one exercises the cap on this leg.
    embedded = png_bytes(Image.new("RGBA", (1600, 1600), (*SOURCE_RED, 0)))
    with zipfile.ZipFile(model, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("metadata/thumbnail.png", embedded)

    url = asset_service.ensure_model_thumbnail(asset_id, model)

    assert url == f"/thumb/{asset_id}.jpg"
    written = thumbs / f"{asset_id}.jpg"
    assert written.is_file()
    with Image.open(written) as thumb:
        assert thumb.format == "JPEG"
        assert max(thumb.size) == asset_service.THUMB_MAX_EDGE


def test_ensure_model_thumbnail_prefers_existing_file_over_source(thumbs: Path, tmp_path: Path) -> None:
    asset_id = "asset-existing"
    existing = thumbs / f"{asset_id}.jpg"
    Image.new("RGB", (8, 8), (12, 34, 56)).save(existing, format="JPEG")
    before = existing.read_bytes()

    url = asset_service.ensure_model_thumbnail(asset_id, tmp_path / "does-not-exist.3mf")

    assert url == f"/thumb/{asset_id}.jpg"
    assert existing.read_bytes() == before


def test_the_ceiling_and_the_quality_are_named_constants() -> None:
    """The two encoder decisions are NAMED, not inlined magic numbers (Mf-kynz).

    ``thumb_regenerate`` reads ``THUMB_MAX_EDGE`` to answer "is this thumb old?",
    so the number the encoder writes at and the number the staleness test compares
    against must be the same symbol. False states caught: a re-inlined ``512`` or
    ``quality=88`` inside ``save_thumb_image`` that silently re-opens the drift
    between what the server writes and what it calls current.
    """
    assert asset_service.THUMB_MAX_EDGE == 1024
    assert asset_service.THUMB_JPEG_QUALITY == 90

    source = inspect.getsource(asset_service.save_thumb_image)
    assert "512" not in source, "save_thumb_image hard-codes the old ceiling"
    assert "quality=88" not in source, "save_thumb_image hard-codes the old quality"


def test_the_ceiling_matches_the_browser_snapshot_edge() -> None:
    """The preview ceiling is ONE decision, pinned across the two halves (Mf-kynz).

    The server writes a stored thumb at ``THUMB_MAX_EDGE`` device pixels and the
    browser renders model snapshots at ``SNAPSHOT_MAX_DEVICE_EDGE``; if either
    moved alone, a model preview and an image preview would be rendered at
    different resolutions on the same page - or a stored thumb would be re-encoded
    to a geometry the client never asked for. False state caught: a ceiling bumped
    on one side only.

    Host-only, like ``test_junk_vocabulary_mirror.py``: the API image builds from
    ``curiarium/api``, so ``curiarium/web/`` is absent in-container and this test
    skips rather than failing on a file the build never ships. The module's other
    tests still run - the skip is inside the test, not at module level.
    """
    if SNAPSHOT_RENDERER is None or not SNAPSHOT_RENDERER.is_file():
        pytest.skip("host-only: curiarium/web/ is not part of the API build context")
    found = re.search(r"SNAPSHOT_MAX_DEVICE_EDGE\s*=\s*(\d+)", SNAPSHOT_RENDERER.read_text(encoding="utf-8"))
    assert found is not None, f"SNAPSHOT_MAX_DEVICE_EDGE is not a numeric literal in {SNAPSHOT_RENDERER}"
    assert int(found.group(1)) == asset_service.THUMB_MAX_EDGE


def test_image_header_size_reads_geometry_without_a_decode(thumbs: Path, tmp_path: Path) -> None:
    """A stored image's size comes from its HEADER, not a pixel decode (Mf-kynz).

    The dimension lives in the SOF/metadata block, which ``Image.open`` parses
    lazily, so ``image_header_size`` answers "how big is this thumb, and how big is
    the file it came from?" for one open and no decode work. That is why staleness
    needs no stored geometry column and no migration (Mf-kynz/Mf-ywky). False
    states caught: a geometry reader that decodes every thumb, and one that raises
    on a corrupt or missing file instead of answering ``None`` - which is what
    lets the predicate treat an unreadable file as "not old".
    """
    wide = tmp_path / "wide.png"
    Image.new("RGB", (900, 600), (30, 90, 30)).save(wide, format="PNG")
    assert asset_service.image_header_size(wide) == (900, 600)

    asset_id = "asset-header"
    assert asset_service.save_thumb_image(asset_id, Image.new("RGB", (1600, 1200))) is not None
    assert asset_service.image_header_size(thumbs / f"{asset_id}.jpg") == (1024, 768)

    garbage = tmp_path / "garbage.jpg"
    garbage.write_bytes(b"not an image at all")
    assert asset_service.image_header_size(garbage) is None

    assert asset_service.image_header_size(tmp_path / "missing.jpg") is None
