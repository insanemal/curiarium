"""The one-row read behind the client's `/asset/<id>` page (Mf-yj5s).

Why the route exists is the whole test: the deep link needs ONE row, and the
listing cannot answer it. `GET /assets`' `q` filter is matched against
name/filename/title/notes/creator/collection and never against `Asset.id`
(`asset_helpers.apply_asset_filters`), and `GET /assets/delete-preview` is
aggregate-only, so a client holding only an id would have to paginate the
listing (limit <= 1000) until the row appeared. The first test measures that
claim instead of restating it in prose: the same id passed to `q` returns
nothing.

The rest is the contract around it. An unknown id is a 404 with one sentence,
never a 403 - the route is open to every authenticated role, so a 403 would say
the caller lacked a level rather than that the row is gone. A viewer reads it,
because a pure SELECT on one primary key writes nothing and is not a mutation.
And the suite runs with auth enabled, so no credential is a 401.

The harness is self-contained on purpose (no import from the matrix suite): a
shared fixture would let one file's harness change redefine the other's.
"""

import json
from pathlib import Path
from typing import Optional
from uuid import uuid4

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from sqlmodel import Session, delete, select

import accounts
import asset_file_service
import asset_service
import asset_urls
import db
import library_scan
import login_throttle as login_throttle_module
import permissions
import settings_service
from db import engine
from main import app
from migrations import run_migrations
from models import Asset, Folder, MfaRecoveryCode, User, UserSession
from schemas import AssetOut

VIEWER_USERNAME = "detail-viewer"
VIEWER_PASSWORD = "detail-viewer-password-1"

# The identity fields a deep link has to render and act on: the row itself, the
# file it points at, and the served URL the page downloads from.
IDENTITY_FIELDS = ("id", "name", "filename", "mime", "size", "url", "tags", "folder_id", "storage_path")


def auth_header(client: TestClient) -> dict:
    """Bearer token, or empty when the app is running with auth disabled."""
    health = client.get("/health").json()
    if not health.get("auth_required"):
        return {}
    token = client.post("/login", json={"username": "admin", "password": "super-secret"}).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def insert_asset(name: str, folder_id: Optional[str] = None, *, tags: Optional[list[str]] = None) -> str:
    """One asset row, named with a uuid so a shared database cannot collide."""
    unique = uuid4().hex
    filename = f"{name}.stl"
    asset = Asset(
        filename=filename,
        mime="model/stl",
        size=4242,
        name=name,
        tags_json=json.dumps(tags or []),
        folder_id=folder_id,
        storage_path=f"Detail/{unique}/{filename}",
    )
    with Session(engine) as session:
        session.add(asset)
        session.commit()
        session.refresh(asset)
        return asset.id


def truncate_accounts() -> None:
    with Session(engine) as session:
        session.execute(delete(MfaRecoveryCode))
        session.execute(delete(UserSession))
        session.execute(delete(User))
        session.commit()


@pytest.fixture(autouse=True)
def clean_accounts() -> None:
    """Migrate once, then start and finish every test without accounts."""
    run_migrations(engine)
    truncate_accounts()
    login_throttle_module.limiter.reset()
    yield
    truncate_accounts()
    login_throttle_module.limiter.reset()


@pytest.fixture(autouse=True)
def cheap_password_hashing(monkeypatch: pytest.MonkeyPatch) -> None:
    """Argon2's floor parameters: nothing here asserts anything about hashing."""
    monkeypatch.setattr(accounts, "hasher", PasswordHasher(time_cost=1, memory_cost=8, parallelism=1))


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point storage at a temp root, restore settings and undo every row made."""
    storage = tmp_path / "storage"
    (storage / "thumbs").mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(db, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "STORAGE", storage)
    monkeypatch.setattr(asset_file_service, "STORAGE", storage)
    run_migrations(engine)
    template_before = settings_service.get_storage_template()
    with Session(engine) as session:
        folders_before = {folder.id for folder in session.exec(select(Folder))}
        assets_before = {asset.id for asset in session.exec(select(Asset))}
    yield storage
    settings_service.set_storage_template(template_before)
    with Session(engine) as session:
        for asset in list(session.exec(select(Asset))):
            if asset.id not in assets_before:
                session.delete(asset)
        for folder in list(session.exec(select(Folder))):
            if folder.id not in folders_before:
                session.delete(folder)
        session.commit()


def sign_in_viewer(client: TestClient) -> str:
    """Insert a viewer account directly and sign it in through the real route."""
    with Session(engine) as session:
        accounts.create_user(session, VIEWER_USERNAME, VIEWER_PASSWORD, role=accounts.DEFAULT_ROLE)
        session.commit()
    response = client.post("/login", json={"username": VIEWER_USERNAME, "password": VIEWER_PASSWORD})
    assert response.status_code == 200, response.text
    return response.json()["token"]


# --- one row by id ----------------------------------------------------------


def test_get_asset_returns_the_row_a_deep_link_needs(isolated_storage: Path) -> None:
    """The deep link gets the row, and the listing is measured to be unable to.

    The body is compared against the database row's own serialisation-critical
    columns, so "the route returns a row" cannot pass while the route returns a
    trimmed or stale shape; the field set is compared to `AssetOut` so a field
    dropped from this route alone would fail here rather than at a client.
    """
    with TestClient(app) as client:
        headers = auth_header(client)
        probe = f"detailprobe{uuid4().hex[:12]}"
        asset_id = insert_asset(f"{probe} row", tags=[f"{probe}-tag"])

        response = client.get(f"/asset/{asset_id}", headers=headers)
        assert response.status_code == 200, response.text
        body = response.json()

        with Session(engine) as session:
            row = session.get(Asset, asset_id)
        assert row is not None
        expected = {
            "id": row.id,
            "name": row.name,
            "filename": row.filename,
            "mime": row.mime,
            "size": row.size,
            "url": asset_urls.primary_url(row.id, row.filename),
            "tags": json.loads(row.tags_json or "[]"),
            "folder_id": row.folder_id,
            "storage_path": row.storage_path,
        }
        assert {field: body[field] for field in IDENTITY_FIELDS} == expected

        # A whole row, not a subset: the response shape is this route's claim.
        assert set(body) == set(AssetOut.model_fields), "the detail read must serve the whole AssetOut shape"

        # The reason the route exists: an id is not a listing filter. `q` is
        # matched against name/filename/title/notes/creator/collection, so the
        # uuid the client holds matches nothing and the listing cannot find it.
        by_id_as_query = client.get("/assets", params={"q": asset_id}, headers=headers)
        assert by_id_as_query.status_code == 200, by_id_as_query.text
        assert by_id_as_query.json() == [], "GET /assets?q=<id> matched a row; the deep link would not need a route"

        # ...while the same row is reachable by the fields `q` does match.
        listed = client.get("/assets", params={"q": row.filename}, headers=headers)
        assert listed.status_code == 200, listed.text
        assert [asset["id"] for asset in listed.json()] == [asset_id]


def test_get_asset_404s_for_an_unknown_id(isolated_storage: Path) -> None:
    """A missing row is a 404, not a 403 and not a 500.

    The route is open to every authenticated role, so a 403 would say the caller
    lacked a level instead of that the id the client deep-linked to is gone; the
    client needs that difference to decide between "ask an admin" and "this
    asset was deleted".
    """
    with TestClient(app) as client:
        headers = auth_header(client)
        response = client.get(f"/asset/{uuid4().hex}", headers=headers)

        assert response.status_code == 404, response.text
        assert response.json() == {"detail": "Asset not found"}


def test_a_viewer_may_read_one_asset(isolated_storage: Path) -> None:
    """READ is every authenticated role, and the level is what lets a viewer in.

    A viewer holding a bookmark has to open the page: the read is a pure SELECT
    on one primary key, so it writes nothing. The same session is refused a
    WRITE route, which is what makes the 200 a level decision rather than an
    open door.
    """
    assert permissions.ROUTE_PERMISSIONS[("GET", "/asset/{asset_id}")] == permissions.READ

    with TestClient(app) as client:
        probe = f"detailviewer{uuid4().hex[:12]}"
        asset_id = insert_asset(f"{probe} row")
        headers = {"Authorization": f"Bearer {sign_in_viewer(client)}"}

        read = client.get(f"/asset/{asset_id}", headers=headers)
        assert read.status_code == 200, read.text
        assert read.json()["id"] == asset_id

        refused = client.delete(f"/asset/{asset_id}", headers=headers)
        assert refused.status_code == 403, refused.text
        assert refused.json()["detail"] == permissions.DENY_DETAIL[permissions.WRITE]

        # The row is still there: the refusal happened before anything ran.
        with Session(engine) as session:
            assert session.get(Asset, asset_id) is not None


def test_an_anonymous_request_is_401(isolated_storage: Path) -> None:
    """No credential is a 401 on the detail read, exactly like the listing.

    The suite runs with auth enabled (`AUTH_MODE=auto` in conftest), so the only
    reason this could pass while auth is off is a deployment with auth disabled
    - which keeps every route open by design, and is not what is asserted here.
    """
    with TestClient(app) as client:
        assert client.get("/health").json().get("auth_required"), "this suite must run with auth enabled"

        asset_id = insert_asset(f"detailanonymous{uuid4().hex[:12]} row")
        response = client.get(f"/asset/{asset_id}")

        assert response.status_code == 401, response.text
