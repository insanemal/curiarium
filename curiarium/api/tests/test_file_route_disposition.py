"""`/file/{asset_id}/{name}`: the disposition a browser frame actually receives.

The asset route used to answer every request with the same header:
`attachment; filename="<the URL path segment>"`, even when the client asked for
`?inline=1`. That made the flag a lie (a frame got a download) and let the URL
choose the saved name. This module pins the fixed route: the download is always
named from the ROW, `inline=1` is opt-in and only renders a browser-frame-safe
allow-list, and the allow-list lives in one table with the shipped
supporting-file preview policy.

Every test seeds its `Asset` row directly and writes the bytes under a temp
storage root, because `/upload` will not accept a PDF and the route under test
reads whatever the row points at.
"""

import re
from pathlib import Path
from urllib.parse import quote, unquote
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

import asset_file_service
import asset_service
import db
import library_scan
import main
from db import engine
from migrations import run_migrations
from models import Asset

BREAK_GLASS = {"username": "admin", "password": "super-secret"}
PDF_BYTES = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n"
PNG_BYTES = b"\x89PNG\r\n\x1a\n not really a png, the route never decodes it"


# --- infrastructure ---------------------------------------------------------


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point every storage binding at a temp root and undo every row made here."""
    storage = tmp_path / "storage"
    (storage / "thumbs").mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(db, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(main, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(asset_service, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(asset_file_service, "STORAGE", storage)
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    run_migrations(engine)

    with Session(engine) as session:
        assets_before = {asset.id for asset in session.exec(select(Asset))}

    yield storage

    with Session(engine) as session:
        for asset in list(session.exec(select(Asset))):
            if asset.id not in assets_before:
                session.delete(asset)
        session.commit()


@pytest.fixture()
def client():
    with TestClient(main.app) as test_client:
        yield test_client


@pytest.fixture()
def headers(client: TestClient) -> dict[str, str]:
    """A bearer token for the published sample credential (break-glass admin)."""
    health = client.get("/health").json()
    if not health.get("auth_required"):
        return {}
    token = client.post("/login", json=BREAK_GLASS).json()["token"]
    return {"Authorization": f"Bearer {token}"}


# --- helpers ----------------------------------------------------------------


def seed_asset(storage: Path, filename: str, mime: str, payload: bytes = PDF_BYTES) -> Asset:
    """One asset row plus its bytes under the temp storage root.

    `name` is scoped-unique per folder (`idx_asset_folder_name_unique`), so a
    random one keeps two seeded rows with the same display filename apart.
    """
    with Session(engine) as session:
        asset = Asset(
            name=uuid4().hex,
            filename=filename,
            mime=mime,
            size=len(payload),
            storage_path=f"assets/{uuid4().hex}",
        )
        session.add(asset)
        session.commit()
        session.refresh(asset)
        session.expunge(asset)
    destination = storage / (asset.storage_path or "")
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(payload)
    return asset


def file_url(asset: Asset, name: str, inline: bool = False) -> str:
    url = f"/file/{asset.id}/{quote(name, safe='')}"
    return f"{url}?inline=1" if inline else url


def content_disposition(response) -> str:
    return response.headers["content-disposition"]


def disposition_filename(response) -> str:
    """The name a browser would save, decoded from the RFC 5987 form when used."""
    header = content_disposition(response)
    extended = re.search(r"filename\*=utf-8''([^;]+)", header)
    if extended:
        return unquote(extended.group(1))
    quoted = re.search(r'filename="([^"]*)"', header)
    assert quoted, header
    return quoted.group(1)


# --- the disposition contract -----------------------------------------------


def test_a_pdf_renders_inline_under_the_rows_own_name(client: TestClient, headers: dict, isolated_storage: Path) -> None:
    asset = seed_asset(isolated_storage, "brief.pdf", "application/pdf")

    response = client.get(file_url(asset, "a-completely-wrong-name.pdf", inline=True), headers=headers)

    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/pdf"
    disposition = content_disposition(response)
    assert disposition.startswith("inline"), disposition
    assert disposition_filename(response) == "brief.pdf", "the ROW names the file, never the URL segment"
    assert response.headers["x-content-type-options"] == "nosniff"
    # Chrome's built-in PDF viewer refuses to render a sandboxed frame.
    assert "content-security-policy" not in response.headers


def test_images_render_and_text_is_downgraded_with_a_sandbox(
    client: TestClient, headers: dict, isolated_storage: Path
) -> None:
    png = seed_asset(isolated_storage, "render.png", "image/png", PNG_BYTES)
    csv = seed_asset(isolated_storage, "parts.csv", "text/csv", b"name,qty\ncube,1\n")

    image = client.get(file_url(png, "render.png", inline=True), headers=headers)
    text = client.get(file_url(csv, "parts.csv", inline=True), headers=headers)

    assert image.status_code == 200, image.text
    assert image.headers["content-type"] == "image/png"
    assert content_disposition(image).startswith("inline")
    assert image.headers["x-content-type-options"] == "nosniff"
    assert "content-security-policy" not in image.headers

    assert text.status_code == 200, text.text
    assert text.headers["content-type"] == "text/plain; charset=utf-8"
    assert content_disposition(text).startswith("inline")
    assert text.headers["x-content-type-options"] == "nosniff"
    assert text.headers["content-security-policy"] == "sandbox"


@pytest.mark.parametrize(
    ("filename", "mime"),
    [
        ("page.html", "text/html"),
        ("page.xhtml", "application/xhtml+xml"),
        ("logo.svg", "image/svg+xml"),
    ],
)
def test_markup_is_never_rendered_inline(
    client: TestClient, headers: dict, isolated_storage: Path, filename: str, mime: str
) -> None:
    asset = seed_asset(isolated_storage, filename, mime, b"<script>alert(document.domain)</script>")

    response = client.get(file_url(asset, filename, inline=True), headers=headers)

    assert response.status_code == 200, response.text
    disposition = content_disposition(response)
    assert disposition.startswith("attachment"), (
        f"{mime} served inline is same-origin stored XSS in the frame loading /file/: {disposition}"
    )
    assert disposition_filename(response) == filename
    # Starlette appends `; charset=utf-8` to a `text/*` type; the TYPE is what
    # must equal the row's declared one.
    assert response.headers["content-type"].startswith(mime)
    assert response.headers["x-content-type-options"] == "nosniff"


def test_without_the_flag_the_route_is_todays_download(
    client: TestClient, headers: dict, isolated_storage: Path
) -> None:
    asset = seed_asset(isolated_storage, "brief.pdf", "application/pdf")

    response = client.get(file_url(asset, "some-other-segment"), headers=headers)

    assert response.status_code == 200, response.text
    assert content_disposition(response).startswith("attachment")
    assert disposition_filename(response) == "brief.pdf"
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["cache-control"] == "private, max-age=86400"


def test_a_non_ascii_row_name_uses_the_rfc_5987_form(
    client: TestClient, headers: dict, isolated_storage: Path
) -> None:
    asset = seed_asset(isolated_storage, "Bedienungsanleitung \u2013 Gr\u00f6\u00dfe 3.pdf", "application/pdf")

    response = client.get(file_url(asset, "manual.pdf"), headers=headers)

    assert response.status_code == 200, response.text
    header = content_disposition(response)
    assert "filename*=utf-8''" in header, header
    assert disposition_filename(response) == "Bedienungsanleitung \u2013 Gr\u00f6\u00dfe 3.pdf"


def test_an_unknown_asset_is_a_404_in_both_modes(client: TestClient, headers: dict) -> None:
    unknown = uuid4().hex

    plain = client.get(f"/file/{unknown}/brief.pdf", headers=headers)
    inline = client.get(f"/file/{unknown}/brief.pdf?inline=1", headers=headers)

    assert plain.status_code == 404, plain.text
    assert inline.status_code == 404, inline.text


def test_an_unlisted_type_is_a_download_not_an_error(
    client: TestClient, headers: dict, isolated_storage: Path
) -> None:
    asset = seed_asset(isolated_storage, "part.stl", "model/stl", b"solid cube\nendsolid cube\n")

    response = client.get(file_url(asset, "part.stl", inline=True), headers=headers)

    # A frame that has already asked for the URL cannot recover from an error
    # document, so the route degrades to an attachment instead of a 415.
    assert response.status_code == 200, response.text
    assert content_disposition(response).startswith("attachment")
    assert disposition_filename(response) == "part.stl"
    assert response.headers["content-type"] == "model/stl"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "content-security-policy" not in response.headers


def test_an_empty_row_name_falls_back_to_the_url_segment(
    client: TestClient, headers: dict, isolated_storage: Path
) -> None:
    asset = seed_asset(isolated_storage, "", "application/pdf")

    response = client.get(file_url(asset, "fallback.pdf", inline=True), headers=headers)

    assert response.status_code == 200, response.text
    header = content_disposition(response)
    assert disposition_filename(response) == "fallback.pdf", header
    assert 'filename=""' not in header


def test_an_anonymous_inline_request_is_401_not_400_or_404(
    client: TestClient, isolated_storage: Path
) -> None:
    asset = seed_asset(isolated_storage, "brief.pdf", "application/pdf")

    response = client.get(file_url(asset, "brief.pdf", inline=True))

    assert response.status_code == 401, response.text
    assert response.json()["detail"] == "Unauthorized"


def test_the_api_table_matches_the_client_predicate() -> None:
    """Pin one classification table against the cases the client renders.

    The client mirror is `curiarium/web/src/lib/documentPreview.ts::
    documentServesInline` - the predicate that decides whether the UI frames a
    `/file/` URL at all. The two must agree: the API refusing a type the client
    frames is a download in an iframe, and the API rendering a type the client
    refuses wastes the request. This test is the API half of that contract.
    """
    # (mime, filename, declared type, /file/ policy, supporting-file policy)
    table = [
        ("application/pdf", "brief.pdf", "application/pdf", "application/pdf", "application/pdf"),
        ("image/png", "render.png", "image/png", "image/png", "image/png"),
        ("image/jpeg", "photo.jpg", "image/jpeg", "image/jpeg", "image/jpeg"),
        ("image/gif", "anim.gif", "image/gif", "image/gif", "image/gif"),
        ("image/webp", "photo.webp", "image/webp", "image/webp", "image/webp"),
        ("image/bmp", "bitmap.bmp", "image/bmp", "image/bmp", "image/bmp"),
        ("text/plain", "notes.txt", "text/plain", "text/plain; charset=utf-8", "text/plain; charset=utf-8"),
        ("text/csv", "parts.csv", "text/csv", "text/plain; charset=utf-8", "text/plain; charset=utf-8"),
        ("text/markdown", "readme.md", "text/markdown", "text/plain; charset=utf-8", "text/plain; charset=utf-8"),
        ("application/json", "data.json", "application/json", "text/plain; charset=utf-8", "text/plain; charset=utf-8"),
        ("application/xml", "data.xml", "application/xml", "text/plain; charset=utf-8", "text/plain; charset=utf-8"),
        ("text/xml", "data.xml", "text/xml", "text/plain; charset=utf-8", "text/plain; charset=utf-8"),
        ("application/x-yaml", "config.yaml", "application/x-yaml", "text/plain; charset=utf-8", "text/plain; charset=utf-8"),
        # Markup: the supporting-file reader downgrades it to text, the browser
        # reader refuses it entirely. Two policies over one table.
        ("text/html", "page.html", "text/html", None, "text/plain; charset=utf-8"),
        # A `.html` the row DECLARES as plain text is not markup on either side:
        # both predicates read the mime first and only fall back to the name.
        ("text/plain", "page.html", "text/plain", "text/plain; charset=utf-8", "text/plain; charset=utf-8"),
        ("application/xhtml+xml", "page.xhtml", "application/xhtml+xml", None, None),
        ("image/svg+xml", "logo.svg", "image/svg+xml", None, None),
        # Not renderable anywhere.
        ("model/stl", "part.stl", "model/stl", None, None),
        ("application/zip", "bundle.zip", "application/zip", None, None),
        # The octet-stream fallback reads the extension instead.
        ("application/octet-stream", "brief.pdf", "application/pdf", "application/pdf", "application/pdf"),
        ("application/octet-stream", "render.png", "image/png", "image/png", "image/png"),
        ("application/octet-stream", "page.html", "text/html", None, "text/plain; charset=utf-8"),
        ("application/octet-stream", "page.svg", "image/svg+xml", None, None),
    ]

    for mime, filename, declared, browser, supporting in table:
        assert asset_file_service.declared_media_type(mime, filename) == declared, (mime, filename)
        assert asset_file_service.browser_media_type(mime, filename) == browser, (mime, filename)
        assert asset_file_service.preview_media_type(mime, filename) == supporting, (mime, filename)

    # A model file is never previewable on either route, whatever the guess comes
    # out as. The DECLARED type is deliberately not pinned here: with an
    # `application/octet-stream` row it comes from `mimetypes`, which reads
    # `/etc/mime.types` when the host has one. This dev host maps .stl to
    # model/stl; the gate runs in python:3.12-slim, which ships no such file and
    # answers None. The policy is the same either way, so the policy is what is
    # pinned.
    for mime in ("application/octet-stream", "model/stl"):
        assert asset_file_service.browser_media_type(mime, "part.stl") is None
        assert asset_file_service.preview_media_type(mime, "part.stl") is None

    # The markup refusal is the whole point of the second policy, and the set it
    # keys off is exactly the three types a browser executes as a document.
    assert asset_file_service.MARKUP_MEDIA_TYPES == {"text/html", "application/xhtml+xml", "image/svg+xml"}
    # NOT pinned here: the documented pre-existing divergence over
    # `application/yaml`, which the client renders as text and the API does not.
    # Both sides say so in so many words; neither is silently "fixed" here.
