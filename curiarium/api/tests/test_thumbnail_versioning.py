"""Thumbnail cache-busting versions (Mf-qjxa): AC-1 and AC-2 proofs.

`asset.thumb_version` (migration 013) is a monotonic counter bumped on every
thumbnail write, so the serializer can build `?v=` from the row alone. The
first half proves the listing therefore performs no filesystem work at all on
`THUMBS`; the second half proves a regeneration visibly changes the URL and
that each URL serves its own bytes.
"""

import os
import re
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session, select
from test_projects_api import auth_header, png_bytes, upload

import asset_service
import db
import library_scan
import main
from db import engine
from migrations import run_migrations
from models import Asset

# --- infrastructure ---------------------------------------------------------


@pytest.fixture(autouse=True)
def versioned_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point every storage binding at a temp root and delete the rows we made."""
    storage = tmp_path / "storage"
    thumbs = storage / "thumbs"
    thumbs.mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(db, "THUMBS", thumbs)
    # main, asset_service and library_scan bind THUMBS at import time.
    monkeypatch.setattr(main, "THUMBS", thumbs)
    monkeypatch.setattr(asset_service, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "THUMBS", thumbs)
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    run_migrations(engine)
    with Session(engine) as session:
        assets_before = {asset.id for asset in session.exec(select(Asset))}
    yield thumbs
    with Session(engine) as session:
        for asset in list(session.exec(select(Asset))):
            if asset.id not in assets_before:
                session.delete(asset)
        session.commit()


def seed_assets(count: int, prefix: str) -> list[str]:
    """Insert `count` thumbnail-less rows; the caller writes the thumbnail files."""
    with Session(engine) as session:
        ids = []
        for index in range(count):
            asset = Asset(
                name=f"{prefix}-{index}",
                filename=f"{prefix}-{index}.stl",
                mime="model/stl",
                size=1,
            )
            session.add(asset)
            ids.append(asset.id)
        session.commit()
    return ids


# --- AC-1 -------------------------------------------------------------------


def test_listing_1000_assets_never_stats_the_thumbnail_directory(versioned_storage: Path) -> None:
    """The listing reads `thumb_version`; it must not stat the CephFS thumbs tree.

    Before migration 013 `thumb_url_for` did `exists()` plus `st_mtime_ns` per
    asset, so this page cost 2000 network-filesystem stats.
    """
    prefix = f"mvqjxa-{uuid4().hex}"
    ids = seed_assets(1000, prefix)
    for asset_id in ids:
        (versioned_storage / f"{asset_id}.png").write_bytes(b"png")

    recorded: list[str] = []
    real_stat = os.stat

    def recording_stat(path, *args, **kwargs):
        recorded.append(os.fspath(path))
        return real_stat(path, *args, **kwargs)

    with TestClient(main.app) as client:
        headers = auth_header(client)
        with pytest.MonkeyPatch.context() as mp:
            mp.setattr(os, "stat", recording_stat)
            response = client.get("/assets", params={"q": prefix, "limit": 1000}, headers=headers)
            assert response.status_code == 200, response.text

    body = response.json()
    assert len(body) == 1000, len(body)
    thumbs_stats = [path for path in recorded if Path(path).parent == versioned_storage]
    assert not thumbs_stats, f"the listing stat()ed {len(thumbs_stats)} THUMBS paths: {thumbs_stats[:5]}"


# --- AC-2 -------------------------------------------------------------------


def thumbnail_version(thumb_url: str) -> int:
    return int(thumb_url.rsplit("?v=", 1)[1])


def upload_thumbnail(client: TestClient, headers: dict, asset_id: str, payload: bytes | None = None) -> dict:
    response = client.post(
        f"/asset/{asset_id}/thumbnail-generated",
        files={"file": ("thumb.png", payload or png_bytes(), "image/png")},
        headers=headers,
    )
    assert response.status_code == 200, response.text
    return response.json()


def solid_png(colour: tuple[int, int, int], size: tuple[int, int]) -> bytes:
    """A PNG whose pixels differ from `png_bytes()`, so the JPEG bytes must too."""
    buffer = BytesIO()
    Image.new("RGB", size, colour).save(buffer, "PNG")
    return buffer.getvalue()


def test_second_regeneration_returns_a_new_version_without_an_intermediate_get() -> None:
    """AC-2: two regenerations hand back distinct `?v=` with no GET in between.

    The `?v=` token is the client's only cache-busting mechanism, so a second
    regeneration that repeated the first version would leave the new image
    behind a URL the browser already holds (see the year-immutable
    Cache-Control on `/thumb/`).

    This is a contract proof, not a pin on `s.rollback()`: on the current
    engine a SELECT runs in autocommit, so the rollback is inert here and this
    test stays green without it. It becomes a genuine pin under exactly the
    configurations where the rollback matters - a read snapshot spanning the
    bump (sqlite with begin-on-read, or a non-sqlite `DB_URL` at REPEATABLE
    READ or stricter) - so it self-heals under the change that would otherwise
    break it.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "regenerated.stl")
        calls: list[str] = []
        real_request = client.request

        def recording_request(method: str, url, *args, **kwargs):
            calls.append(method.upper())
            return real_request(method, url, *args, **kwargs)

        client.request = recording_request
        try:
            first = upload_thumbnail(client, headers, asset["id"])
            second = upload_thumbnail(client, headers, asset["id"])
        finally:
            client.request = real_request

    assert thumbnail_version(second["thumb_url"]) != thumbnail_version(first["thumb_url"]), (first, second)
    assert "GET" not in calls, f"the second version needed a refresh GET: {calls}"


def test_each_regenerated_thumbnail_url_serves_distinct_bytes() -> None:
    """The URL handed to the client addresses the image written in that request.

    Each fetch happens before the next write, because the route serves the one
    `THUMBS/<id>.png` - the version token is what makes a browser ask again,
    not what makes the server keep old bytes.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "bytes.stl")

        first = upload_thumbnail(client, headers, asset["id"], solid_png((200, 30, 30), (4, 4)))
        first_bytes = client.get(first["thumb_url"], headers=headers).content
        second = upload_thumbnail(client, headers, asset["id"], solid_png((30, 30, 200), (32, 32)))
        second_bytes = client.get(second["thumb_url"], headers=headers).content

    assert first["thumb_url"] != second["thumb_url"]
    assert first_bytes != second_bytes, "the new URL served the old bytes"


# --- Mf-97xo: PNG previews, and the JPEG a pre-PNG library still holds ---------


def transparent_png(size: tuple[int, int] = (32, 32)) -> bytes:
    """A canvas render: red everywhere, fully TRANSPARENT at its corner."""
    image = Image.new("RGBA", size, (200, 30, 30, 255))
    image.putpixel((0, 0), (0, 0, 0, 0))
    buffer = BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


def legacy_jpeg() -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (8, 8), (10, 20, 30)).save(buffer, "JPEG")
    return buffer.getvalue()


def test_a_generated_transparent_preview_is_png_on_disk_and_on_the_wire(versioned_storage: Path) -> None:
    """AC-1 (Mf-97xo): alpha survives the write AND the read.

    The route the client is handed must name the PNG this build writes, the
    stored bytes must still be a PNG with a transparent corner (JPEG cannot
    carry alpha at all, and a composite would make it opaque), and the response
    must say `image/png` - a browser decodes by the header, so a wrong type is a
    blank card even with perfect bytes.
    False states caught: a flattened/composited encode, a JPEG encode, and a
    route that serves the PNG as `image/jpeg`.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "transparent.stl")
        body = upload_thumbnail(client, headers, asset["id"], transparent_png())

        assert re.fullmatch(rf"/thumb/{asset['id']}\.png\?v=\d+", body["thumb_url"] or ""), body

        on_disk = versioned_storage / f"{asset['id']}.png"
        assert on_disk.is_file(), f"no PNG was written: {sorted(p.name for p in versioned_storage.iterdir())}"
        with Image.open(on_disk) as stored:
            stored.load()
            assert stored.format == "PNG"
            assert stored.getpixel((0, 0))[3] == 0, "the transparent corner was flattened on write"

        served = client.get(body["thumb_url"], headers=headers)

    assert served.status_code == 200, served.text
    assert served.headers["content-type"] == "image/png"
    assert served.content == on_disk.read_bytes()
    assert served.headers.get("cache-control") == "private, max-age=31536000, immutable"


def test_a_legacy_jpeg_is_served_through_both_extensions_and_never_rewritten(versioned_storage: Path) -> None:
    """AC-2 (Mf-97xo): PNG-first resolution, but a restored library stays visible.

    A library restored before this build holds only `<id>.jpg`. Both spellings of
    the URL - the one an old page cached and the one a new page builds - must
    serve those bytes as `image/jpeg`, with no rename and no re-encode: a GET
    that writes is the failure this pins (the read path must never mutate the
    archive).
    False states caught: a route that only opens `.png` (every legacy preview
    404s) and one that "helpfully" converts on read.
    """
    payload = legacy_jpeg()
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "legacy.stl")
        legacy = versioned_storage / f"{asset['id']}.jpg"
        legacy.write_bytes(payload)

        for url in (f"/thumb/{asset['id']}.jpg", f"/thumb/{asset['id']}.png?v=1"):
            served = client.get(url, headers=headers)
            assert served.status_code == 200, (url, served.text)
            assert served.headers["content-type"] == "image/jpeg", url
            assert served.content == payload, url

    assert legacy.exists() and legacy.read_bytes() == payload, "the legacy JPEG was renamed or rewritten"
    assert not (versioned_storage / f"{asset['id']}.png").exists(), "a GET must not create a PNG"


def test_a_conditional_request_holding_the_old_jpeg_etag_gets_the_new_png(
    versioned_storage: Path,
) -> None:
    """Mf-97xo: a cached validator must never revalidate the NEW image.

    The legacy JPEG is fetched once and its `ETag` kept by the browser. After a
    regeneration the URL's `?v=` moves, but a client can still replay the old
    validator (a proxy, a back/forward cache). The answer must be 200 with PNG
    bytes and a PNG-derived validator - a 304 here would pin the white-square
    JPEG for a year, which is the whole bug.
    False states caught: an `ETag` derived from the requested extension or from
    a byte sniff instead of the file that was opened.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "conditional.stl")
        (versioned_storage / f"{asset['id']}.jpg").write_bytes(legacy_jpeg())
        cached = client.get(f"/thumb/{asset['id']}.jpg", headers=headers)
        assert cached.status_code == 200, cached.text
        old_etag = cached.headers["etag"]

        body = upload_thumbnail(client, headers, asset["id"], transparent_png())
        served = client.get(body["thumb_url"], headers={**headers, "If-None-Match": old_etag})

    assert served.status_code == 200, "a stale JPEG validator revalidated the new PNG"
    assert served.headers["content-type"] == "image/png"
    assert served.headers["etag"] != old_etag
    assert not (versioned_storage / f"{asset['id']}.jpg").exists(), "the writer left the legacy JPEG behind"


def test_both_extensions_route_while_the_rest_are_a_404(versioned_storage: Path) -> None:
    """AC-3 (Mf-97xo): `ext` is a plain string, and the handler decides.

    Exactly `png` and `jpg` (lowercase) are accepted; anything else is a 404
    FIRST, before any file probe - so `.webp`, an uppercase `.PNG` and the bare
    `/thumb/<id>` all answer 404 rather than a 422 about a request shape, or a
    500 on a suffix the media-type map does not know.
    False states caught: an enum parameter (422 instead of 404), a case-folding
    compare (`.PNG` served), and a bare-id route that shadows the suffix.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "shapes.stl")
        (versioned_storage / f"{asset['id']}.png").write_bytes(transparent_png())

        for suffix in ("png", "jpg"):
            assert client.get(f"/thumb/{asset['id']}.{suffix}", headers=headers).status_code == 200, suffix
        for url in (
            f"/thumb/{asset['id']}.webp",
            f"/thumb/{asset['id']}.PNG",
            f"/thumb/{asset['id']}",
        ):
            assert client.get(url, headers=headers).status_code == 404, url


def test_a_dotted_asset_id_routes(versioned_storage: Path) -> None:
    """An id containing a dot is still ONE id, not an id plus an extension.

    Asset ids are UUIDs today, but the grant allow-list and this route both use a
    greedy `[^/]+` for the id, and a dotted id must not be truncated to `a.b`
    with ext `png` on one side and kept whole on the other - the grant's `p`
    claim would then never match the request path.
    """
    asset_id = f"a.b-{uuid4().hex}"
    with Session(engine) as session:
        session.add(Asset(id=asset_id, name="dotted", filename="dotted.stl", mime="model/stl", size=1))
        session.commit()
    (versioned_storage / f"{asset_id}.png").write_bytes(transparent_png())

    with TestClient(main.app) as client:
        served = client.get(f"/thumb/{asset_id}.png", headers=auth_header(client))

    assert served.status_code == 200, served.text
    assert served.headers["content-type"] == "image/png"
