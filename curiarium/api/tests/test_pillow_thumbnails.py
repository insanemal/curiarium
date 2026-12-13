"""Pillow thumbnail contract, pinned across the 10.4 -> 12.3 -> 13.0 bumps (Mf-xzei, Mf-w0q3, Mf-97xo).

``asset_service`` is the only runtime PIL importer, and its three thumbnail
entry points (``save_thumb_image``, ``save_thumb_bytes``, ``extract_3mf_thumbnail``
via ``ensure_model_thumbnail``) were previously exercised only indirectly. This
module pins their *contract*: the URL string they return, the PNG/mode/size of
the file they write, that ALPHA SURVIVES the encode (Mf-97xo: a transparent
canvas render is never flattened onto a colour), the "never upscale" bound, the
error path that must not leave debris, and the 3MF-embedded-thumbnail success
path.

It deliberately asserts invariants only - no image hashes, no byte lengths, no
exact encoded bytes. Byte-identity between Pillow releases is an artefact of the
wheel that shipped libjpeg/zlib, not of this code, so an identical-bytes
assertion would fail on the very bump this file is meant to gate.

``THUMBS`` is bound into ``asset_service`` by ``from db import ... THUMBS`` at
import time, so every test rebinds it on the module and creates the directory:
``save_thumb_image`` never mkdirs it, and the resulting ``FileNotFoundError``
would be swallowed by its blanket ``except`` and show up as a silent ``None``.

The stored ceiling and the PNG compression level are NAMED constants
(``asset_service.THUMB_MAX_EDGE`` / ``THUMB_PNG_COMPRESS_LEVEL``) rather than
literals inside the encoder: ``thumb_regenerate`` decides staleness by comparing
a thumb's header geometry against the ceiling, and the browser pins its own
device ceiling (``SNAPSHOT_MAX_DEVICE_EDGE`` in
``curiarium/web/src/lib/snapshotRenderer.ts``) to the same number, so the two
halves cannot drift about how big a preview may be.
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

# A strongly recognisable red: PNG is lossless, so a pixel that kept its colour
# must decode to EXACTLY this, and a corner flattened onto a canvas colour (or
# dropped to black by a naive RGB conversion) is then unmistakable.
SOURCE_RED = (200, 30, 30)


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


def assert_corner_keeps_alpha(path: Path) -> None:
    """The encoded file is a PNG whose corner is still fully TRANSPARENT.

    The source is a uniformly transparent red, so an alpha-preserving encode
    answers `(200, 30, 30, 0)`: the colour survives AND so does the zero alpha.
    A flatten-onto-canvas encode answers an opaque canvas colour instead, and a
    naive `convert("RGB")` answers an opaque black - both caught here.
    """
    with Image.open(path) as written:
        written.load()
        assert written.format == "PNG"
        assert written.mode == "RGBA"
        corner = written.getpixel((0, 0))
    assert corner[3] == 0, f"corner {corner} is not transparent: alpha was flattened away"
    assert corner[:3] == SOURCE_RED, f"corner {corner} lost the source colour {SOURCE_RED}"


def test_save_thumb_image_downscales_to_the_ceiling(thumbs: Path) -> None:
    asset_id = "asset-downscale"
    source = Image.new("RGB", (1600, 1200), (60, 120, 180))

    url = asset_service.save_thumb_image(asset_id, source)

    assert url == f"/thumb/{asset_id}.png"
    written = thumbs / f"{asset_id}.png"
    assert written.is_file()
    assert not (thumbs / f"{asset_id}.jpg").exists(), "a new write must leave one artifact, and it is the PNG"
    with Image.open(written) as thumb:
        assert thumb.format == "PNG"
        assert thumb.mode == "RGB"
        # Aspect preserved: 1200 * 1024 / 1600 == 768 exactly.
        assert thumb.size == (1024, 768)


def test_save_thumb_image_never_upscales(thumbs: Path) -> None:
    asset_id = "asset-tiny"
    url = asset_service.save_thumb_image(asset_id, Image.new("RGB", (2, 2), (10, 200, 30)))

    assert url == f"/thumb/{asset_id}.png"
    with Image.open(thumbs / f"{asset_id}.png") as thumb:
        assert thumb.size == (2, 2)


def test_save_thumb_image_preserves_rgba_alpha(thumbs: Path) -> None:
    """Mf-97xo: a transparent render stays transparent, in PNG, all the way down.

    The archive's dark cards wore a white square because the encoder composited
    this very fixture onto a canvas colour and then stored it as JPEG, which has
    no alpha channel at all. False states caught: a composite (opaque canvas
    pixel), a JPEG encode (cannot carry alpha), and a `convert("RGB")` (opaque
    black).
    """
    asset_id = "asset-rgba"
    source = Image.new("RGBA", (600, 400), (*SOURCE_RED, 0))

    url = asset_service.save_thumb_image(asset_id, source)

    assert url == f"/thumb/{asset_id}.png"
    assert_corner_keeps_alpha(thumbs / f"{asset_id}.png")


def test_save_thumb_image_preserves_la_alpha(thumbs: Path) -> None:
    """A greyscale+alpha source is `LA`, not `RGBA`, and PNG carries that too."""
    asset_id = "asset-la"
    source = Image.new("LA", (600, 400), (128, 0))

    url = asset_service.save_thumb_image(asset_id, source)

    assert url == f"/thumb/{asset_id}.png"
    with Image.open(thumbs / f"{asset_id}.png") as written:
        written.load()
        assert written.format == "PNG"
        assert written.mode == "RGBA", "an alpha mode must be stored as RGBA, not flattened"
        assert written.getpixel((0, 0))[3] == 0, "the LA source's zero alpha was flattened away"


def test_save_thumb_image_preserves_palette_transparency(thumbs: Path) -> None:
    asset_id = "asset-palette"
    source = Image.new("P", (600, 400), 0)
    palette = list(SOURCE_RED) + [0, 0, 0] * 255
    source.putpalette(palette)
    source.info["transparency"] = 0
    data = png_bytes(source)

    # The transparency must survive the PNG round trip, otherwise the alpha
    # branch would never be reached and the assertion would be vacuous.
    with Image.open(io.BytesIO(data)) as reopened:
        assert reopened.mode == "P"
        assert "transparency" in reopened.info
        url = asset_service.save_thumb_image(asset_id, reopened)

    assert url == f"/thumb/{asset_id}.png"
    assert_corner_keeps_alpha(thumbs / f"{asset_id}.png")


def test_save_thumb_image_converts_a_mode_png_cannot_store(thumbs: Path) -> None:
    """CMYK is not storable in PNG, so it becomes RGB - and nothing else does."""
    asset_id = "asset-cmyk"

    url = asset_service.save_thumb_image(asset_id, Image.new("CMYK", (60, 40)))

    assert url == f"/thumb/{asset_id}.png"
    with Image.open(thumbs / f"{asset_id}.png") as written:
        assert written.mode == "RGB"


def test_save_thumb_bytes_rejects_garbage_without_leaving_files(thumbs: Path) -> None:
    asset_id = "asset-garbage"

    assert asset_service.save_thumb_bytes(asset_id, b"not an image") is None
    assert not (thumbs / f"{asset_id}.png").exists()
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

    assert url == f"/thumb/{asset_id}.png"
    written = thumbs / f"{asset_id}.png"
    assert written.is_file()
    with Image.open(written) as thumb:
        assert thumb.format == "PNG"
        assert thumb.mode == "RGBA"
        assert max(thumb.size) == asset_service.THUMB_MAX_EDGE


def test_ensure_model_thumbnail_prefers_existing_file_over_source(thumbs: Path, tmp_path: Path) -> None:
    asset_id = "asset-existing"
    existing = thumbs / f"{asset_id}.png"
    Image.new("RGB", (8, 8), (12, 34, 56)).save(existing, format="PNG")
    before = existing.read_bytes()

    url = asset_service.ensure_model_thumbnail(asset_id, tmp_path / "does-not-exist.3mf")

    assert url == f"/thumb/{asset_id}.png"
    assert existing.read_bytes() == before


def test_ensure_model_thumbnail_keeps_serving_a_legacy_jpeg(thumbs: Path, tmp_path: Path) -> None:
    """A restored library's JPEG is "already have it" too - and its URL names it.

    Re-extracting over a legacy thumb would be a silent whole-library rewrite on
    the first scan after an upgrade, so the existence probe covers both
    suffixes and the answer names the file that is actually there.
    """
    asset_id = "asset-legacy"
    legacy = thumbs / f"{asset_id}.jpg"
    Image.new("RGB", (8, 8), (12, 34, 56)).save(legacy, format="JPEG")
    before = legacy.read_bytes()

    url = asset_service.ensure_model_thumbnail(asset_id, tmp_path / "does-not-exist.3mf")

    assert url == f"/thumb/{asset_id}.jpg"
    assert legacy.read_bytes() == before
    assert not (thumbs / f"{asset_id}.png").exists()


def test_the_encoder_contract_is_named_constants_and_png_only() -> None:
    """The encoder's decisions are NAMED, and PNG is the only encode path (Mf-97xo).

    ``thumb_regenerate`` reads ``THUMB_MAX_EDGE`` to answer "is this thumb old?",
    so the number the encoder writes at and the number the staleness test compares
    against must be the same symbol. The format is not a tunable at all: JPEG
    cannot carry the alpha a canvas render needs, and the source is read for the
    pin so an inlined literal - or a reintroduced flatten/composite/JPEG path -
    fails here rather than on a dark-theme screenshot.

    False states caught: a re-inlined ``512`` or compression literal, a
    ``quality=`` back door, an alpha composite, ``optimize=True``, and a second
    encode branch that is not PNG.
    """
    assert asset_service.THUMB_MAX_EDGE == 1024
    assert asset_service.THUMB_PNG_COMPRESS_LEVEL == 6
    assert asset_service.THUMB_SUFFIXES == (".png", ".jpg"), "PNG is probed first, the legacy JPEG second"

    source = inspect.getsource(asset_service.save_thumb_image)
    assert "512" not in source, "save_thumb_image hard-codes the old ceiling"
    assert "quality=" not in source, "save_thumb_image regained a lossy quality knob"
    assert "optimize=False" in source, "save_thumb_image regained the second compression pass"
    assert '"JPEG"' not in source, "save_thumb_image regained a JPEG encode path"
    assert "alpha_composite" not in source, "save_thumb_image composites alpha again"
    assert 'format="PNG"' in source, "save_thumb_image stopped encoding PNG"
    assert "compress_level=THUMB_PNG_COMPRESS_LEVEL" in source, "the compression level is inlined again"
    # The one alpha decision: an alpha-capable source is converted to RGBA, never
    # flattened, and the legacy JPEG cleanup cannot suppress the successful return.
    assert 'image.convert("RGBA")' in source
    assert asset_service._discard_legacy_jpeg.__name__ in source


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
    assert asset_service.image_header_size(thumbs / f"{asset_id}.png") == (1024, 768)

    garbage = tmp_path / "garbage.jpg"
    garbage.write_bytes(b"not an image at all")
    assert asset_service.image_header_size(garbage) is None

    assert asset_service.image_header_size(tmp_path / "missing.jpg") is None
