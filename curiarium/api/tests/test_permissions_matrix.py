"""Per-route permission sweeps driven by `permissions.ROUTE_PERMISSIONS`.

Why this file exists: Mf-2nbc enforces a level with a *per-route dependency*, and
the only thing that keeps 102 hand-written declarations honest is a test that
visits every route at every role. The sweeps below are parametrised from
`permissions.ROUTE_PERMISSIONS`, so that table is both the documentation and the
test plan: add a route without classifying it and
`test_every_api_route_has_a_level` fails; add a mutating route to the matrix
without a call spec and `test_every_guarded_route_has_a_call_spec` fails. No
route list is hand-written here.

The sweep enumerates from `main.API_ROUTERS`, and a second test cross-checks that
enumeration against fastapi's own walk of `main.app.routes`: a partial
enumeration would shrink the sweep without any route losing its level, so
served and enumerated routes must be equal.

`CALLS` is the one place a request body is spelled out: one callable per matrix
key, each building exactly one request. Nothing leaves the process - the import
routes have their outbound fetch stubbed - and every row a request needs comes
from `ids`, which is seeded per test and deleted at teardown, so no sweep depends
on test ordering or on leftovers from another file.

Three routes are pinned at "not 403" instead of a concrete 2xx: the three
surviving `/import*` routes. `authorize()` runs before their handlers, so 403 is
the only permission outcome they can have; what happens after the guard depends
on an outbound HTTP fetch, which these tests refuse to perform. Their stubs
answer 400, and their declared level is pinned by
`test_every_api_route_has_a_level` and by the editor sweep below (which asserts
400-with-stub rather than 403 for an editor, i.e. the guard let an editor
through).
"""

from dataclasses import dataclass, replace
from functools import lru_cache
from io import BytesIO
from typing import Callable
from uuid import uuid4

import pytest
import snapshot_fakes
from argon2 import PasswordHasher
from fastapi import FastAPI, HTTPException
from fastapi.routing import APIRoute, iter_route_contexts
from fastapi.testclient import TestClient
from httpx import Response
from jwt import PyJWTError
from PIL import Image
from sqlmodel import Session, delete, select

import accounts
import asset_file_service
import asset_service
import auth
import bundle_service
import db
import library_scan
import login_throttle as login_throttle_module
import main
import mfa
import operations_service
import permissions
import settings_service
import snapshots
import storage_capabilities
from config import MOUNT_IMPORT_COPY, MOUNT_IMPORT_ENABLED
from db import engine
from migrations import run_migrations
from models import (
    AppConfig,
    Asset,
    AssetFile,
    Folder,
    MfaRecoveryCode,
    Operation,
    OperationLock,
    OperationStep,
    Project,
    ProjectAsset,
    User,
    UserSession,
)

ADMIN_USERNAME = "root"
ADMIN_PASSWORD = "kiln-lantern-42"
EDITOR_USERNAME = "editor"
EDITOR_PASSWORD = "editor-password-1"
CONTRIBUTOR_USERNAME = "contributor"
CONTRIBUTOR_PASSWORD = "contributor-password-1"
VIEWER_USERNAME = "viewer"
VIEWER_PASSWORD = "viewer-password-1"
BREAK_GLASS = {"username": "admin", "password": "super-secret"}

# Well-formed snapshot names for the routes that take one. Nothing has to exist:
# the sweeps only care about the permission gate, and a name this module would
# write is the one that reaches the provider and answers 409 rather than 400.
SNAPSHOT_NAME = "20250101T000000Z-manual-000000"

RETENTION_KEYS = (
    snapshots.RETENTION_KEEP_LAST_N_KEY,
    snapshots.RETENTION_KEEP_DAILY_KEY,
    snapshots.RETENTION_MAX_AGE_DAYS_KEY,
    snapshots.RETENTION_HARD_CAP_KEY,
)

# Smallest valid STL body: the upload route only stores bytes, it never parses them.
STL_BYTES = b"solid cube\nendsolid cube\n"
# Never fetched: every import route has its outbound layer stubbed below.
IMPORT_URL = "https://example.invalid/cube.stl"

AUTH_NOT_CONFIGURED = "Authentication is not configured on the server"

# The seeds without accounts have no user to name; the sweeps that use them are
# refused (401) or answer 503 before the id is looked up, so a placeholder keeps
# the path well-formed without pretending a row exists.
PLACEHOLDER_USER_ID = "00000000-0000-0000-0000-000000000000"

# The routes that answer 503 while auth is off: the token endpoints plus the two
# endpoints that would otherwise have to invent a principal (`/me`, `/users`).
DISABLED_503_KEYS = {
    ("POST", "/login"),
    ("POST", "/refresh"),
    ("POST", "/logout"),
    ("GET", "/me"),
    ("GET", "/users"),
    ("POST", "/users"),
    ("PATCH", "/users/{user_id}"),
    # Retiring an account refuses while authentication is off too: it needs a real
    # caller to name in the audit row and to protect from the last-admin guard.
    ("DELETE", "/users/{user_id}"),
    # The password reset refuses while authentication is off, like the rest of
    # the /users block: it needs a real caller to spare their own session.
    ("POST", "/users/{user_id}/password"),
    # OIDC / SSO (Mf-4c24): an SSO endpoint that kept answering on an
    # auth-disabled deployment would be a second, unaudited door.
    ("GET", "/auth/oidc/status"),
    ("GET", "/auth/oidc/start"),
    ("GET", "/auth/oidc/callback"),
    ("POST", "/auth/oidc/exchange"),
    # Session management (Mf-7op4): every session route has to say so rather
    # than guess a principal when auth is off.
    ("GET", "/me/sessions"),
    ("DELETE", "/me/sessions/{session_id}"),
    ("GET", "/users/{user_id}/sessions"),
    ("DELETE", "/sessions/{session_id}"),
    # MFA (Mf-lg02): every one of the eight 503s when auth is off, for the same
    # reason - an MFA endpoint that kept answering would be a second door.
    ("GET", "/mfa"),
    ("POST", "/mfa/enrol"),
    ("POST", "/mfa/confirm"),
    ("POST", "/mfa/verify"),
    ("POST", "/mfa/step-up"),
    ("DELETE", "/mfa"),
    ("POST", "/mfa/recovery-codes"),
    ("POST", "/settings/mfa"),
}


@dataclass(frozen=True)
class Ids:
    """Everything a call spec may need to name a real row, seeded per test.

    Optional fields default to empty so a seed can fill only what it has: the
    disabled-auth and no-token sweeps never create accounts, and the routes that
    would use a token are the ones answering 401/503 before touching it.
    """

    admin_token: str = ""
    editor_token: str = ""
    contributor_token: str = ""
    viewer_token: str = ""
    admin_refresh_token: str = ""
    viewer_refresh_token: str = ""
    admin_id: str = ""
    editor_id: str = ""
    contributor_id: str = ""
    viewer_id: str = ""
    folder_id: str = ""
    trash_folder_id: str = ""
    project_id: str = ""
    asset_id: str = ""
    asset_filename: str = ""
    file_id: str = ""
    spare_asset_id: str = ""
    spare_asset_filename: str = ""
    batch_asset_id: str = ""
    batch_asset_filename: str = ""
    storage_template: str = ""
    mount_enabled: bool = False
    mount_copy: bool = False


# --- harness ----------------------------------------------------------------


def truncate_accounts() -> None:
    with Session(engine) as db:
        # Children first: the foreign keys are enforced, and a recovery-code row
        # would otherwise keep its account alive.
        db.execute(delete(MfaRecoveryCode))
        db.execute(delete(UserSession))
        db.execute(delete(User))
        db.commit()


@pytest.fixture(autouse=True)
def clean_accounts():
    """Migrate once, then start and finish every test without accounts."""
    run_migrations(engine)
    truncate_accounts()
    login_throttle_module.limiter.reset()
    yield
    truncate_accounts()
    login_throttle_module.limiter.reset()


@pytest.fixture(autouse=True)
def cheap_password_hashing(monkeypatch: pytest.MonkeyPatch) -> None:
    """Use argon2's floor parameters, in this file only.

    Every sweep seeds three accounts; at the library defaults each hash or verify
    costs ~50 ms, which would make these tests slower than the code they guard.
    Nothing here asserts anything about hashing - strength and rehash-on-login
    are covered by test_auth_users.py - so a cheap hasher only makes the matrix
    sweeps affordable.
    """
    monkeypatch.setattr(accounts, "hasher", PasswordHasher(time_cost=1, memory_cost=8, parallelism=1))


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch: pytest.MonkeyPatch):
    """Point every storage binding at a temp root and undo the rows a test made.

    `db`, `library_scan`, `asset_service`, `asset_file_service`, `bundle_service`
    and `main` all bind their paths at import time, so each module global is patched. Rows are
    deleted afterwards because the database is shared for the whole session and
    later files assume an empty library.
    """
    storage = tmp_path / "storage"
    (storage / "thumbs").mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(db, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(main, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(asset_service, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "STORAGE", storage)
    monkeypatch.setattr(asset_file_service, "STORAGE", storage)
    # Detection walks the same root through its own module global.
    monkeypatch.setattr(bundle_service, "STORAGE", storage)
    run_migrations(engine)

    template_before = settings_service.get_storage_template()
    enabled_before = settings_service.get_mount_import_enabled(MOUNT_IMPORT_ENABLED)
    copy_before = settings_service.get_mount_import_copy(MOUNT_IMPORT_COPY)
    # `POST /snapshots/retention` is in the sweep, so its four settings are saved
    # and restored raw like the storage and mount-import ones above: a
    # configuration with no rows keeps none, which `test_snapshots.py` asserts.
    with Session(engine) as session:
        retention_before = {
            key: (row.value if (row := session.get(AppConfig, key)) is not None else None)
            for key in RETENTION_KEYS
        }
    with Session(engine) as session:
        folders_before = {folder.id for folder in session.exec(select(Folder))}
        assets_before = {asset.id for asset in session.exec(select(Asset))}
        projects_before = {project.id for project in session.exec(select(Project))}

    yield storage

    settings_service.set_storage_template(template_before)
    settings_service.set_mount_import_enabled(enabled_before)
    settings_service.set_mount_import_copy(copy_before)
    with Session(engine) as session:
        for key, value in retention_before.items():
            row = session.get(AppConfig, key)
            if value is None:
                if row is not None:
                    session.delete(row)
            elif row is None:
                session.add(AppConfig(key=key, value=value))
            else:
                row.value = value
        session.commit()
    with Session(engine) as session:
        # Projects first: the tables are new and the name index is case-
        # insensitive, so a leaked row would 409 the next test's seed.
        for membership in list(session.exec(select(ProjectAsset))):
            if membership.project_id not in projects_before:
                session.delete(membership)
        for project in list(session.exec(select(Project))):
            if project.id not in projects_before:
                session.delete(project)
        for asset_file in list(session.exec(select(AssetFile))):
            if asset_file.asset_id not in assets_before:
                session.delete(asset_file)
        for asset in list(session.exec(select(Asset))):
            if asset.id not in assets_before:
                session.delete(asset)
        for folder in list(session.exec(select(Folder))):
            if folder.id not in folders_before:
                session.delete(folder)
        session.commit()


@pytest.fixture()
def client():
    with TestClient(main.app) as test_client:
        yield test_client


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def login(client: TestClient, username: str, password: str) -> dict:
    response = client.post("/login", json={"username": username, "password": password})
    assert response.status_code == 200, response.text
    return response.json()


def create_user(client: TestClient, token: str, username: str, password: str, role: str) -> dict:
    response = client.post(
        "/users",
        json={"username": username, "password": password, "role": role},
        headers=bearer(token),
    )
    assert response.status_code == 201, response.text
    return response.json()


def ok(response: Response) -> Response:
    """Seed requests are infrastructure: anything but 200 means the harness broke."""
    assert response.status_code == 200, response.text
    return response


def seed_library(client: TestClient, headers: dict[str, str]) -> Ids:
    """A folder with an asset, supporting and prepared files, plus throwaways."""
    shelf = ok(client.post("/folders", json={"name": "Shelf"}, headers=headers)).json()
    doomed = ok(client.post("/folders", json={"name": "Doomed"}, headers=headers)).json()
    cube = ok(
        client.post(
            "/upload",
            files={"file": ("cube.stl", STL_BYTES, "model/stl")},
            data={"folder_id": shelf["id"]},
            headers=headers,
        )
    ).json()
    spare = ok(client.post("/upload", files={"file": ("spare.stl", STL_BYTES, "model/stl")}, headers=headers)).json()
    batch = ok(client.post("/upload", files={"file": ("batch.stl", STL_BYTES, "model/stl")}, headers=headers)).json()
    ok(
        client.post(
            f"/asset/{cube['id']}/files",
            files={"file": ("notes.txt", b"layer notes\n", "text/plain")},
            headers=headers,
        )
    )
    # A `.gcode` name makes the record the asset's prepared print, so the
    # prepared-print download and delete routes have something real to act on.
    ok(
        client.post(
            f"/asset/{cube['id']}/files",
            files={"file": ("cube.gcode", b"; cube\nG28\n", "text/plain")},
            headers=headers,
        )
    )
    supporting = ok(client.get(f"/asset/{cube['id']}/files", headers=headers)).json()
    ok(
        client.post(
            f"/asset/{cube['id']}/thumbnail-generated",
            files={"file": ("thumb.png", png_bytes(), "image/png")},
            headers=headers,
        )
    )
    project = client.post("/projects", json={"name": "Seed Project"}, headers=headers)
    assert project.status_code == 201, project.text
    ok(
        client.post(
            f"/project/{project.json()['id']}/assets",
            json={"asset_ids": [cube["id"]]},
            headers=headers,
        )
    )
    storage = ok(client.get("/settings/storage", headers=headers)).json()
    mount = ok(client.get("/settings/mount-import", headers=headers)).json()
    return Ids(
        folder_id=shelf["id"],
        trash_folder_id=doomed["id"],
        project_id=project.json()["id"],
        asset_id=cube["id"],
        asset_filename=cube["filename"],
        file_id=supporting[0]["id"],
        spare_asset_id=spare["id"],
        spare_asset_filename=spare["filename"],
        batch_asset_id=batch["id"],
        batch_asset_filename=batch["filename"],
        storage_template=storage["template"],
        mount_enabled=mount["enabled"],
        mount_copy=mount["copy_files"],
    )


@pytest.fixture()
def ids(client: TestClient) -> Ids:
    """An admin, an editor, a contributor, a viewer and a seeded library, all per test.

    Break-glass creates the first admin; that insert revokes the break-glass
    session in the same transaction, so everything after it signs in as the real
    admin account.
    """
    glass = login(client, **BREAK_GLASS)
    admin = create_user(client, glass["token"], ADMIN_USERNAME, ADMIN_PASSWORD, "admin")
    admin_session = login(client, ADMIN_USERNAME, ADMIN_PASSWORD)
    editor = create_user(client, admin_session["token"], EDITOR_USERNAME, EDITOR_PASSWORD, "editor")
    viewer = create_user(client, admin_session["token"], VIEWER_USERNAME, VIEWER_PASSWORD, "viewer")
    contributor = create_user(client, admin_session["token"], CONTRIBUTOR_USERNAME, CONTRIBUTOR_PASSWORD, "contributor")
    editor_session = login(client, EDITOR_USERNAME, EDITOR_PASSWORD)
    viewer_session = login(client, VIEWER_USERNAME, VIEWER_PASSWORD)
    contributor_session = login(client, CONTRIBUTOR_USERNAME, CONTRIBUTOR_PASSWORD)
    return replace(
        seed_library(client, bearer(admin_session["token"])),
        admin_token=admin_session["token"],
        editor_token=editor_session["token"],
        contributor_token=contributor_session["token"],
        viewer_token=viewer_session["token"],
        admin_refresh_token=admin_session["refresh_token"],
        viewer_refresh_token=viewer_session["refresh_token"],
        admin_id=admin["id"],
        editor_id=editor["id"],
        contributor_id=contributor["id"],
        viewer_id=viewer["id"],
    )


@pytest.fixture()
def guest_ids(client: TestClient) -> Ids:
    """A seeded library and no accounts: for the anonymous sweep.

    Break-glass is enough to seed (it needs no user row) and its refresh token
    doubles as the throwaway the `/logout` and `/refresh` specs rotate.
    """
    glass = login(client, **BREAK_GLASS)
    return replace(
        seed_library(client, bearer(glass["token"])),
        admin_refresh_token=glass["refresh_token"],
        viewer_refresh_token=glass["refresh_token"],
    )


@pytest.fixture()
def disabled_ids(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> Ids:
    """A seeded library while auth is off: every request is anonymous anyway."""
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    return seed_library(client, {})


@pytest.fixture()
def admin_headers(ids: Ids) -> dict[str, str]:
    return bearer(ids.admin_token)


@pytest.fixture()
def editor_headers(ids: Ids) -> dict[str, str]:
    return bearer(ids.editor_token)


@pytest.fixture()
def contributor_headers(ids: Ids) -> dict[str, str]:
    return bearer(ids.contributor_token)


@pytest.fixture()
def viewer_headers(ids: Ids) -> dict[str, str]:
    return bearer(ids.viewer_token)


# --- call table -------------------------------------------------------------
# One callable per matrix key. The signature is fixed so a sweep can call any of
# them the same way: (client, headers, ids, monkeypatch) -> Response, and the
# sweep only checks the status. Unused parameters are part of that contract.


CallSpec = Callable[..., Response]


@lru_cache(maxsize=1)
def png_bytes() -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (2, 2), (200, 30, 30)).save(buffer, "PNG")
    return buffer.getvalue()


def stub_normalize(raw: str) -> str:
    """Skip URL validation, which resolves DNS - a network call."""
    return raw


def stub_outbound(url: str, *_args, **_kwargs):
    """Stand in for the outbound fetch so an import sweep never opens a socket."""
    raise HTTPException(status_code=400, detail=f"outbound fetch is stubbed in tests ({url})")


def call_health(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/health", headers=headers)


def call_login(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The real admin account, not break-glass: after the first user exists the env
    # credentials are refused, which is a 401 rather than a permission decision.
    return client.post("/login", json={"username": ADMIN_USERNAME, "password": ADMIN_PASSWORD}, headers=headers)


def call_refresh(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/refresh", json={"refresh_token": ids.admin_refresh_token}, headers=headers)


def call_logout(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/logout", json={"refresh_token": ids.viewer_refresh_token}, headers=headers)


def call_me(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/me", headers=headers)


def call_first_run_status(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The window is opt-in and conftest pins the flag off, so the sweeps see the
    # same 404 a deployment that never set it would get - including the admin
    # sweep, which is seeded with an administrator anyway.
    return client.get("/auth/first-run/setup", headers=headers)


def call_first_run_setup(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # A schema-valid body is mandatory: FastAPI validates before the handler, so a
    # bodyless spec would answer 422 and fail the pin without ever reaching the
    # window check. The values satisfy the first-run policy so the only thing that
    # can refuse them is the closed window.
    return client.post(
        "/auth/first-run/setup",
        json={"username": "first-admin", "password": "correct horse battery staple", "confirm_password": "correct horse battery staple"},
        headers=headers,
    )


def call_file(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/file/{ids.asset_id}/{ids.asset_filename}", headers=headers)


def call_supporting_files(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/asset/{ids.asset_id}/files", headers=headers)


def call_supporting_file(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/asset/{ids.asset_id}/files/{ids.file_id}", headers=headers)


def call_prepared_print(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/asset/{ids.asset_id}/prepared-print", headers=headers)


def call_thumb(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The PNG spelling: the suffix is a route parameter and the store writes PNG.
    return client.get(f"/thumb/{ids.asset_id}.png", headers=headers)


def call_file_grants(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The grant itself is used by test_file_grants.py; these sweeps only check
    # who may mint one and that a disabled deployment still answers 200.
    return client.post("/file-grants", json={"paths": [f"/thumb/{ids.asset_id}.png"]}, headers=headers)


def call_assets(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/assets", headers=headers)


def call_asset_detail(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/asset/{ids.asset_id}", headers=headers)


def call_get_assets_delete_preview(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    # The dialog's counts come from one SELECT; the notice needs detect(), which
    # must answer without probing the host.
    monkeypatch.setattr(storage_capabilities, "detect", lambda: [])
    return client.get("/assets/delete-preview", params={"asset_ids": ids.asset_id}, headers=headers)


def call_get_asset_counts(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Two unfiltered SELECT counts; no request argument and nothing to stub.
    return client.get("/assets/counts", headers=headers)


def call_tags(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/tags", headers=headers)


def call_creators(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/creators", headers=headers)


def call_systems(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The library's CONFIRMED systems: rows read, nothing written, nothing to seed
    # (a fresh install answers an empty vocabulary, which is the truth).
    return client.get("/systems", headers=headers)


def call_vocabulary(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/curator/vocabulary", headers=headers)


def call_vocabulary_proposals(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Pairs of suggested names that look like one name: rows read and one settings list
    # read, nothing written and nothing walked (a fresh install has no rows, so the
    # sweep answers an empty pair list, which is the truth).
    return client.get("/curator/vocabulary/proposals", headers=headers)


def call_vocabulary_impact(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/curator/vocabulary/impact?kind=maker&name=Kestrel+Works", headers=headers)


def call_vocabulary_suggest(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # An empty body scopes the run to the whole library; it writes no file and opens
    # no archive, so it is safe to call once per role per sweep.
    return client.post("/curator/vocabulary/suggest", json={}, headers=headers)


def call_vocabulary_decision(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # An ID that cannot exist: the route is reached and the level enforced, and the
    # sweep never leaves a confirmed row behind for the next test in the run.
    return client.post(
        "/curator/vocabulary/decision",
        json={"action": "confirm", "kind": "maker", "ids": [987654321]},
        headers=headers,
    )


def call_vocabulary_undo(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/curator/vocabulary/undo", json={"batch": "no-such-batch"}, headers=headers)


def call_curator_tunables(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/settings/curator", headers=headers)


def call_curator_tunables_write(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # An out-of-range floor: the route is reached, the level is enforced, and no
    # settings row is written for a sweep that is only asking "may this role call it".
    return client.post(
        "/settings/curator",
        json={
            "placement_min_siblings": 0,
            "placement_creator_corroboration": 3,
            "proposal_dominance_threshold": 0.75,
            "placement_maker_pdf_pages": 48,
            "placement_container_min_children": 5,
        },
        headers=headers,
    )


def call_download_zip(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/download/zip", json={"asset_ids": [ids.asset_id]}, headers=headers)


def call_folders(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/folders", headers=headers)


def call_folder_delete_preview(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/folder/{ids.folder_id}/delete-preview", headers=headers)


def call_folder_download(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/folder/{ids.folder_id}/download", headers=headers)


def call_trash(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/trash", headers=headers)


def call_upload(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/upload", files={"file": ("probe.stl", STL_BYTES, "model/stl")}, headers=headers)


def call_import_inspect(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    monkeypatch.setattr(main, "normalize_import_url", stub_normalize)
    monkeypatch.setattr(main, "open_import_response", stub_outbound)
    return client.post("/import/inspect", json={"url": IMPORT_URL}, headers=headers)


def call_import_zip_entries(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    monkeypatch.setattr(main, "normalize_import_url", stub_normalize)
    monkeypatch.setattr(main, "download_import_to_temp", stub_outbound)
    return client.post("/import/zip/entries", json={"url": IMPORT_URL}, headers=headers)


def call_upload_supporting_file(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post(
        f"/asset/{ids.asset_id}/files",
        files={"file": ("probe.txt", b"probe\n", "text/plain")},
        headers=headers,
    )


def call_delete_supporting_file(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.delete(f"/asset/{ids.asset_id}/files/{ids.file_id}", headers=headers)


def call_supporting_file_limits(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/asset/{ids.asset_id}/files/limits", headers=headers)


def call_rename_supporting_file(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # A real rename, never a no-op: the audit sweep for this route is in
    # test_audit_log.py, and a no-op writes no row.
    return client.patch(
        f"/asset/{ids.asset_id}/files/{ids.file_id}",
        json={"filename": f"renamed-{uuid4().hex}.txt"},
        headers=headers,
    )


def call_reorder_supporting_files(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The seed has one supporting file, so the current order is a valid request
    # that changes nothing; this sweep only checks the permission outcome.
    return client.put(f"/asset/{ids.asset_id}/files/order", json={"file_ids": [ids.file_id]}, headers=headers)


def call_delete_prepared_print(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.delete(f"/asset/{ids.asset_id}/prepared-print", headers=headers)


def call_thumbnail_generated(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post(
        f"/asset/{ids.asset_id}/thumbnail-generated",
        files={"file": ("thumb.png", png_bytes(), "image/png")},
        headers=headers,
    )


def call_batch_tags(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/assets/batch/tags", json={"asset_ids": [ids.asset_id], "add_tags": ["probe"]}, headers=headers)


def call_batch_folder(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post(
        "/assets/batch/folder",
        json={"asset_ids": [ids.asset_id], "folder_id": ids.folder_id},
        headers=headers,
    )


def call_batch_meta(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post(
        "/assets/batch/meta",
        json={"asset_ids": [ids.batch_asset_id], "creator": "Probe"},
        headers=headers,
    )


def call_batch_delete(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Same reason as the folder delete: the guard must not probe the host.
    snapshot_fakes.use_unavailable(monkeypatch)
    return client.post(
        "/assets/batch/delete",
        json={"asset_ids": [ids.batch_asset_id], "confirm_count": 1},
        headers=headers,
    )


def call_set_tags(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post(f"/asset/{ids.asset_id}/tags", json={"tags": ["probe"]}, headers=headers)


def call_update_meta(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post(f"/asset/{ids.asset_id}/meta", json={"notes": "probe notes"}, headers=headers)


def call_rename_asset(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post(f"/asset/{ids.asset_id}/rename", json={"filename": "renamed.stl"}, headers=headers)


def call_delete_asset(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.delete(
        f"/asset/{ids.spare_asset_id}", params={"confirm_name": ids.spare_asset_filename}, headers=headers
    )


def call_create_folder(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/folders", json={"name": "Probe"}, headers=headers)


def call_update_folder(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.patch(f"/folder/{ids.folder_id}", json={"name": "Renamed Shelf"}, headers=headers)


def call_delete_folder(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The guard decides whether to snapshot, and on a CephFS host a real detection
    # would make it build a provider and could answer 409. Pin the answer so this
    # sweep depends on the permission gate, never on the host it runs on.
    snapshot_fakes.use_unavailable(monkeypatch)
    return client.delete("/folder/" + ids.trash_folder_id, params={"confirm_name": "Doomed"}, headers=headers)


def call_move_asset_to_folder(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post(f"/asset/{ids.asset_id}/folder", json={"folder_id": ids.folder_id}, headers=headers)


def call_get_mount_import(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/settings/mount-import", headers=headers)


def call_update_mount_import(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    body = {"enabled": ids.mount_enabled, "copy_files": ids.mount_copy}
    return client.post("/settings/mount-import", json=body, headers=headers)


def call_get_storage_settings(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/settings/storage", headers=headers)


def call_get_storage_capabilities(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Detection probes the real filesystem and, on a zfs/btrfs host, a real binary;
    # this sweep only cares about the permission gate.
    monkeypatch.setattr(storage_capabilities, "detect", lambda: [])
    return client.get("/storage/capabilities", headers=headers)


def call_update_storage_settings(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Post back the template the deployment already has: a 200 with nothing moved.
    return client.post("/settings/storage", json={"template": ids.storage_template}, headers=headers)


def call_create_user(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/users", json={"username": "probe", "password": VIEWER_PASSWORD}, headers=headers)


def call_list_users(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/users", headers=headers)


def call_list_audit(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/audit", headers=headers)


def call_update_user(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Disabling a viewer is always allowed: it is not the last enabled admin.
    return client.patch(f"/users/{ids.viewer_id or PLACEHOLDER_USER_ID}", json={"disabled": True}, headers=headers)


def call_delete_user(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # A viewer is never the last enabled admin, so this is the permitted path.
    # Every spec runs on its own function-scoped fixture (accounts are truncated
    # per test), so retiring the viewer cannot strand a later call.
    return client.delete(f"/users/{ids.viewer_id or PLACEHOLDER_USER_ID}", headers=headers)


def call_reset_password(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The same password the fixture signed the viewer in with: a new one would
    # stale the shared seed and revoke the sessions later sweeps rely on (A5).
    return client.post(
        f"/users/{ids.viewer_id or PLACEHOLDER_USER_ID}/password",
        json={"password": VIEWER_PASSWORD},
        headers=headers,
    )


def call_purge_trash(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Same reason as the folder delete: the guard must not probe the host.
    snapshot_fakes.use_unavailable(monkeypatch)
    return client.post("/trash/purge", headers=headers)


def call_list_snapshots(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Detection probes the host; pin the answer so the sweep is host-independent.
    snapshot_fakes.use_unavailable(monkeypatch)
    return client.get("/snapshots", headers=headers)


def call_create_snapshot(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # No snapshot method: the write is refused with 409, which is what the gate
    # is being asked about here (the permit itself is proved by the 201 test
    # elsewhere, not by a permission sweep that must not write snapshots).
    snapshot_fakes.use_unavailable(monkeypatch)
    return client.post("/snapshots", headers=headers)


def call_get_snapshot_retention(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    snapshot_fakes.use_unavailable(monkeypatch)
    return client.get("/snapshots/retention", headers=headers)


def call_get_snapshot_schedule(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    # The status surface reports rather than operates: this fake is what proves
    # it answers 200 on a volume with no snapshot method instead of 409ing.
    snapshot_fakes.use_unavailable(monkeypatch)
    return client.get("/snapshots/schedule", headers=headers)


def call_update_snapshot_retention(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    # Post back the defaults the deployment already has, so the sweep is
    # idempotent and the autouse fixture's save/restore is a no-op change.
    snapshot_fakes.use_unavailable(monkeypatch)
    body = {
        "keep_last_n": snapshots.DEFAULT_KEEP_LAST_N,
        "keep_daily": snapshots.DEFAULT_KEEP_DAILY,
        "max_age_days": snapshots.DEFAULT_MAX_AGE_DAYS,
        "hard_cap": snapshots.DEFAULT_HARD_CAP,
    }
    return client.post("/snapshots/retention", json=body, headers=headers)


def call_browse_snapshot(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # A well-formed name so the null provider's 409 is the answer, not a 400.
    snapshot_fakes.use_unavailable(monkeypatch)
    return client.get(f"/snapshots/{SNAPSHOT_NAME}/browse", headers=headers)


def call_restore_snapshot(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The restore ends by asking for a scan; no thread during a permission sweep.
    snapshot_fakes.use_unavailable(monkeypatch)
    monkeypatch.setattr(main, "start_scan", lambda: True)
    return client.post(f"/snapshots/{SNAPSHOT_NAME}/restore", json={"path": ""}, headers=headers)


def call_delete_snapshot(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    snapshot_fakes.use_unavailable(monkeypatch)
    return client.delete(f"/snapshots/{SNAPSHOT_NAME}", headers=headers)


def call_list_projects(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/projects", headers=headers)


def call_create_project(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # A unique name per call: the name index is case-insensitive and these sweeps
    # run the same spec under several roles.
    return client.post("/projects", json={"name": f"Probe {uuid4().hex}"}, headers=headers)


def call_update_project(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # A real rename every call, never a 409 and never a no-op.
    return client.patch(f"/project/{ids.project_id}", json={"name": f"Renamed {uuid4().hex}"}, headers=headers)


def call_delete_project(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Its own throwaway project: a shared victim would be a 404 on the next pass.
    # A denied create means the delete is denied too, and the seeded project is
    # then refused by the same guard without being touched.
    created = client.post("/projects", json={"name": f"Doomed {uuid4().hex}"}, headers=headers)
    if created.status_code != 201:
        return client.delete(f"/project/{ids.project_id}", headers=headers)
    return client.delete(f"/project/{created.json()['id']}", headers=headers)


def call_project_assets(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/project/{ids.project_id}/assets", headers=headers)


def call_project_bundle_drift(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # The seeded project carries no `_bundle` marker, so this is the
    # `not_applicable` read: no question, and no prefix query at all (pinned as a
    # statement count in `test_a_hand_made_project_reports_no_drift_question`).
    return client.get(f"/project/{ids.project_id}/bundle-drift", headers=headers)


def call_projects_placement(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Mf-jj3f: the whole-library placement queue. A read of cached answers, and
    # an empty cache still answers a full body with zero counts.
    return client.get("/projects/placement", headers=headers)


def call_projects_adoptions(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Mf-jj3f: the whole-library adopt census. No project is adoptable in the
    # sweeps' seed, so the route answers an empty row list.
    return client.get("/projects/adoptions", headers=headers)


def call_add_project_assets(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Idempotent either way: the first pass adds, a repeat skips, both are a 200.
    return client.post(
        f"/project/{ids.project_id}/assets",
        json={"asset_ids": [ids.asset_id, ids.spare_asset_id]},
        headers=headers,
    )


def call_remove_project_assets(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # A DELETE with a JSON body: send it through request() explicitly.
    return client.request(
        "DELETE",
        f"/project/{ids.project_id}/assets",
        json={"asset_ids": [ids.asset_id, ids.spare_asset_id]},
        headers=headers,
    )


# The bundle routes (Mf-vwqf). Detection is a read of the temp storage root, so
# the report is empty and the same under every role. Dismissal names a key that
# is not a live bundle and the toggle is idempotent, so repeated role sweeps
# cannot change what a later sweep sees. There is no create route here any more
# (ADR 0015): a confirmed row is the `create-project` operation, whose two routes
# this matrix already measures.
def call_bundle_report(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/bundles/detect", headers=headers)


def call_dismiss_bundles(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/bundles/dismiss", json={"keys": ["no/such/bundle"], "dismissed": True}, headers=headers)


def call_curator_status(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/curator/status", headers=headers)


def call_curator_measure(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/curator/measure", json={"path": ""}, headers=headers)




# SSO is off in this module (the matrix tests never configure a provider), so
# these three answer 503 rather than redirecting. What is under test here is the
# permission level, and a public route is public either way.
def call_oidc_status(client, headers, ids, monkeypatch) -> Response:
    return client.get("/auth/oidc/status", headers=headers)


def call_oidc_start(client, headers, ids, monkeypatch) -> Response:
    return client.get("/auth/oidc/start", headers=headers, follow_redirects=False)


def call_oidc_callback(client, headers, ids, monkeypatch) -> Response:
    return client.get("/auth/oidc/callback", headers=headers, follow_redirects=False)


def call_oidc_exchange(client, headers, ids, monkeypatch) -> Response:
    return client.post("/auth/oidc/exchange", json={"code": "not-a-real-code"}, headers=headers)


# The session routes use a nonexistent id for the two DELETEs, so no sweep can
# mutate a real session and the expected answer is a stable 404. The admin list
# names the seeded admin when it has one and a placeholder otherwise; a
# placeholder keeps the path well-formed so the anonymous/disabled sweeps reach
# the guard instead of a router-level 404.
def call_list_own_sessions(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/me/sessions", headers=headers)


def call_delete_own_session(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.delete(f"/me/sessions/{PLACEHOLDER_USER_ID}", headers=headers)


def call_list_user_sessions(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get(f"/users/{ids.admin_id or PLACEHOLDER_USER_ID}/sessions", headers=headers)


def call_delete_session(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.delete(f"/sessions/{PLACEHOLDER_USER_ID}", headers=headers)


# The eight MFA routes (Mf-lg02). These sweeps ask one question - may this role
# reach the route - so no spec here enrols anybody: an enrolled admin would turn
# `/login` into a challenge and every later spec under this fixture would be a
# different test. That is also why `/mfa/confirm` sends a *correct* password and a
# code that cannot match: the handler answers 400 (a bad enrolment request), never
# the 401/403 the admin sweep forbids, and nothing is stored.
CALLER_PASSWORDS = {
    ADMIN_USERNAME: ADMIN_PASSWORD,
    EDITOR_USERNAME: EDITOR_PASSWORD,
    CONTRIBUTOR_USERNAME: CONTRIBUTOR_PASSWORD,
    VIEWER_USERNAME: VIEWER_PASSWORD,
}
PROBE_SEED = bytes(mfa.SECRET_BYTES)


def caller_password(headers: dict[str, str]) -> str:
    """The calling account's password, because the sudo gate re-checks it.

    One call spec runs under three roles and the token is what names the caller,
    so this reads the account off the token instead of assuming the admin.
    """
    token = headers.get("Authorization", "").partition("Bearer ")[2]
    if not token:
        return ""
    try:
        username = str(auth.decode_access_token(token).get("username") or "")
    except PyJWTError:
        return ""
    return CALLER_PASSWORDS.get(username, "")


def never_valid_code(secret: bytes = PROBE_SEED) -> str:
    """Six digits that cannot match `secret` anywhere in the skew window."""
    step = mfa.current_step()
    accepted = {
        mfa.totp_at(secret, step + offset)
        for offset in range(-mfa.TOTP_SKEW_STEPS, mfa.TOTP_SKEW_STEPS + 1)
    }
    candidate = 0
    while f"{candidate:06d}" in accepted:
        candidate += 1
    return f"{candidate:06d}"


def call_mfa_status(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.get("/mfa", headers=headers)


def call_mfa_enrol(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/mfa/enrol", json={"password": caller_password(headers)}, headers=headers)


def call_mfa_confirm(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    body = {
        "password": caller_password(headers),
        "secret": mfa.base32_secret(PROBE_SEED),
        "code": never_valid_code(),
    }
    return client.post("/mfa/confirm", json=body, headers=headers)


def call_mfa_verify(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Not a signed challenge: 400, the "unparseable token" answer. A *valid*
    # challenge with a *wrong* code is a 401, which this sweep must never see.
    return client.post("/mfa/verify", json={"mfa_token": "not-a-challenge", "code": "123456"}, headers=headers)


def call_mfa_step_up(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.post("/mfa/step-up", json={"code": "123456"}, headers=headers)


def call_mfa_disable(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    return client.request("DELETE", "/mfa", json={"password": caller_password(headers)}, headers=headers)


def call_mfa_recovery_codes(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    return client.post("/mfa/recovery-codes", json={"password": caller_password(headers)}, headers=headers)


def call_mfa_policy(client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch) -> Response:
    # Pin the shipped value rather than flipping it: turning the policy on would
    # 403 every later admin route in this sweep.
    return client.post("/settings/mfa", json={"require_admin": False}, headers=headers)


# The operations core (Mf-5t30). The sweeps ask one question - may this role reach
# the route - so the specs below compute a plan against the SEEDED library (a real
# directory key, derived from an asset the seed uploaded) instead of hand-writing
# one, and the submit spec removes the row it queued afterwards: the database is
# one file for the whole run, and a queued operation left behind would be executed
# by the next lifespan that starts.
OPERATION_UNKNOWN_ID = "00000000-0000-0000-0000-0000000000ff"


def plan_target(client: TestClient, headers: dict[str, str]) -> str:
    """A library-relative directory key the seeded library really holds."""
    landing = client.get("/assets", headers=headers)
    rows = landing.json() if landing.status_code == 200 else []
    for asset in rows if isinstance(rows, list) else []:
        path = asset.get("storage_path") or ""
        if "/" in path:
            return path.rpartition("/")[0]
    # Empty on purpose for an anonymous or denied caller: the operations route
    # then answers the 401/403 this sweep is asking about, and no plan is built.
    return ""


def operation_plan(client: TestClient, headers: dict[str, str]) -> Response:
    return client.post(
        "/operations/plan",
        json={"workflow": "create-project", "target": plan_target(client, headers)},
        headers=headers,
    )


def discard_operation(operation_id: str) -> None:
    """Remove a swept operation and its steps, so no later lifespan can run it."""
    with Session(engine) as session:
        session.exec(delete(OperationStep).where(OperationStep.operation_id == operation_id))
        session.exec(delete(OperationLock).where(OperationLock.operation_id == operation_id))
        session.exec(delete(Operation).where(Operation.id == operation_id))
        session.commit()


def call_plan_operation(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    return operation_plan(client, headers)


def call_submit_operation(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    plan = operation_plan(client, headers)
    if plan.status_code != 200:
        # Submit sits a level above plan, so a caller denied the plan is not
        # thereby denied the submit: ask the submit route itself, with an id no
        # operation has. The guard runs before the handler looks the plan up, so
        # this returns the submit route's own answer (401/403) rather than
        # reporting the plan route's denial under the submit route's name.
        return client.post(
            "/operations",
            json={"plan_id": str(uuid4()), "idempotency_key": uuid4().hex},
            headers=headers,
        )
    response = client.post(
        "/operations",
        json={"plan_id": plan.json()["plan_id"], "idempotency_key": uuid4().hex},
        headers=headers,
    )
    if response.status_code == 202:
        discard_operation(response.json()["id"])
    return response


def call_get_operation(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    return client.get(f"/operations/{OPERATION_UNKNOWN_ID}", headers=headers)


def call_list_operations(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    return client.get("/operations", headers=headers)


def call_cancel_operation(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    return client.post(f"/operations/{OPERATION_UNKNOWN_ID}/cancel", headers=headers)


def call_undo_operation(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    return client.post(f"/operations/{OPERATION_UNKNOWN_ID}/undo", headers=headers)


def call_acknowledge_operation(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    # Same shape as cancel/undo above: the guard runs before the lookup, so a
    # permitted caller gets the honest 404 for an id no operation has.
    return client.post(f"/operations/{OPERATION_UNKNOWN_ID}/acknowledge", headers=headers)


def call_unacknowledge_operation(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    return client.post(f"/operations/{OPERATION_UNKNOWN_ID}/unacknowledge", headers=headers)


def call_bulk_acknowledge_operations(
    client: TestClient, headers: dict[str, str], ids: Ids, monkeypatch: pytest.MonkeyPatch
) -> Response:
    # An empty id list is the legal no-op shape: a permitted caller gets 200 with
    # three empty lists, a denied one its 401/403, and the sweep creates and stamps
    # no operation row either way. The route does not take an operation id, which
    # is why it is the one of the three that answers 200 rather than 404.
    return client.post("/operations/acknowledge", json={"ids": []}, headers=headers)


CALLS: dict[tuple[str, str], CallSpec] = {
    ("GET", "/health"): call_health,
    ("POST", "/login"): call_login,
    ("GET", "/auth/first-run/setup"): call_first_run_status,
    ("POST", "/auth/first-run/setup"): call_first_run_setup,
    ("POST", "/refresh"): call_refresh,
    ("POST", "/logout"): call_logout,
    ("GET", "/auth/oidc/status"): call_oidc_status,
    ("GET", "/auth/oidc/start"): call_oidc_start,
    ("GET", "/auth/oidc/callback"): call_oidc_callback,
    ("POST", "/auth/oidc/exchange"): call_oidc_exchange,
    ("GET", "/me"): call_me,
    ("GET", "/me/sessions"): call_list_own_sessions,
    ("DELETE", "/me/sessions/{session_id}"): call_delete_own_session,
    ("GET", "/mfa"): call_mfa_status,
    ("POST", "/mfa/enrol"): call_mfa_enrol,
    ("POST", "/mfa/confirm"): call_mfa_confirm,
    ("POST", "/mfa/verify"): call_mfa_verify,
    ("POST", "/mfa/step-up"): call_mfa_step_up,
    ("DELETE", "/mfa"): call_mfa_disable,
    ("POST", "/mfa/recovery-codes"): call_mfa_recovery_codes,
    ("POST", "/settings/mfa"): call_mfa_policy,
    ("GET", "/file/{asset_id}/{name}"): call_file,
    ("GET", "/asset/{asset_id}/files"): call_supporting_files,
    ("GET", "/asset/{asset_id}/files/{file_id}"): call_supporting_file,
    ("GET", "/asset/{asset_id}/files/limits"): call_supporting_file_limits,
    ("GET", "/asset/{asset_id}/prepared-print"): call_prepared_print,
    ("GET", "/thumb/{asset_id}.{ext}"): call_thumb,
    ("POST", "/file-grants"): call_file_grants,
    ("GET", "/assets"): call_assets,
    ("GET", "/asset/{asset_id}"): call_asset_detail,
    ("GET", "/assets/delete-preview"): call_get_assets_delete_preview,
    ("GET", "/assets/counts"): call_get_asset_counts,
    ("GET", "/tags"): call_tags,
    ("GET", "/creators"): call_creators,
    ("GET", "/systems"): call_systems,
    ("GET", "/curator/vocabulary"): call_vocabulary,
    ("GET", "/curator/vocabulary/proposals"): call_vocabulary_proposals,
    ("GET", "/curator/vocabulary/impact"): call_vocabulary_impact,
    ("POST", "/curator/vocabulary/suggest"): call_vocabulary_suggest,
    ("POST", "/curator/vocabulary/decision"): call_vocabulary_decision,
    ("POST", "/curator/vocabulary/undo"): call_vocabulary_undo,
    ("GET", "/settings/curator"): call_curator_tunables,
    ("POST", "/settings/curator"): call_curator_tunables_write,
    ("POST", "/download/zip"): call_download_zip,
    ("GET", "/folders"): call_folders,
    ("GET", "/folder/{folder_id}/delete-preview"): call_folder_delete_preview,
    ("GET", "/folder/{folder_id}/download"): call_folder_download,
    ("GET", "/trash"): call_trash,
    ("POST", "/upload"): call_upload,
    ("POST", "/import/inspect"): call_import_inspect,
    ("POST", "/import/zip/entries"): call_import_zip_entries,
    ("POST", "/asset/{asset_id}/files"): call_upload_supporting_file,
    ("DELETE", "/asset/{asset_id}/files/{file_id}"): call_delete_supporting_file,
    ("PATCH", "/asset/{asset_id}/files/{file_id}"): call_rename_supporting_file,
    ("PUT", "/asset/{asset_id}/files/order"): call_reorder_supporting_files,
    ("DELETE", "/asset/{asset_id}/prepared-print"): call_delete_prepared_print,
    ("POST", "/asset/{asset_id}/thumbnail-generated"): call_thumbnail_generated,
    ("POST", "/assets/batch/tags"): call_batch_tags,
    ("POST", "/assets/batch/folder"): call_batch_folder,
    ("POST", "/assets/batch/delete"): call_batch_delete,
    ("POST", "/assets/batch/meta"): call_batch_meta,
    ("POST", "/asset/{asset_id}/tags"): call_set_tags,
    ("POST", "/asset/{asset_id}/meta"): call_update_meta,
    ("POST", "/asset/{asset_id}/rename"): call_rename_asset,
    ("DELETE", "/asset/{asset_id}"): call_delete_asset,
    ("POST", "/folders"): call_create_folder,
    ("PATCH", "/folder/{folder_id}"): call_update_folder,
    ("DELETE", "/folder/{folder_id}"): call_delete_folder,
    ("POST", "/asset/{asset_id}/folder"): call_move_asset_to_folder,
    ("GET", "/settings/mount-import"): call_get_mount_import,
    ("POST", "/settings/mount-import"): call_update_mount_import,
    ("GET", "/settings/storage"): call_get_storage_settings,
    ("POST", "/settings/storage"): call_update_storage_settings,
    ("GET", "/storage/capabilities"): call_get_storage_capabilities,
    ("POST", "/users"): call_create_user,
    ("GET", "/users"): call_list_users,
    ("PATCH", "/users/{user_id}"): call_update_user,
    ("DELETE", "/users/{user_id}"): call_delete_user,
    ("POST", "/users/{user_id}/password"): call_reset_password,
    ("GET", "/users/{user_id}/sessions"): call_list_user_sessions,
    ("DELETE", "/sessions/{session_id}"): call_delete_session,
    ("GET", "/audit"): call_list_audit,
    ("POST", "/trash/purge"): call_purge_trash,
    ("GET", "/snapshots"): call_list_snapshots,
    ("POST", "/snapshots"): call_create_snapshot,
    ("GET", "/snapshots/retention"): call_get_snapshot_retention,
    ("POST", "/snapshots/retention"): call_update_snapshot_retention,
    ("GET", "/snapshots/schedule"): call_get_snapshot_schedule,
    ("GET", "/snapshots/{name}/browse"): call_browse_snapshot,
    ("POST", "/snapshots/{name}/restore"): call_restore_snapshot,
    ("DELETE", "/snapshots/{name}"): call_delete_snapshot,
    ("GET", "/projects"): call_list_projects,
    ("POST", "/projects"): call_create_project,
    ("PATCH", "/project/{project_id}"): call_update_project,
    ("DELETE", "/project/{project_id}"): call_delete_project,
    ("GET", "/project/{project_id}/assets"): call_project_assets,
    ("GET", "/project/{project_id}/bundle-drift"): call_project_bundle_drift,
    ("GET", "/projects/placement"): call_projects_placement,
    ("GET", "/projects/adoptions"): call_projects_adoptions,
    ("POST", "/project/{project_id}/assets"): call_add_project_assets,
    ("DELETE", "/project/{project_id}/assets"): call_remove_project_assets,
    ("GET", "/bundles/detect"): call_bundle_report,
    ("POST", "/bundles/dismiss"): call_dismiss_bundles,
    ("GET", "/curator/status"): call_curator_status,
    ("POST", "/curator/measure"): call_curator_measure,
    ("POST", "/operations/plan"): call_plan_operation,
    ("POST", "/operations"): call_submit_operation,
    ("GET", "/operations"): call_list_operations,
    ("GET", "/operations/{operation_id}"): call_get_operation,
    ("POST", "/operations/{operation_id}/cancel"): call_cancel_operation,
    ("POST", "/operations/{operation_id}/undo"): call_undo_operation,
    ("POST", "/operations/acknowledge"): call_bulk_acknowledge_operations,
    ("POST", "/operations/{operation_id}/acknowledge"): call_acknowledge_operation,
    ("POST", "/operations/{operation_id}/unacknowledge"): call_unacknowledge_operation,
}

# What a permitted caller must get back. The two surviving `/import*` routes are
# absent on purpose: their handlers reach the network, which the stubs above
# refuse, so they are pinned at "not 403" instead (see the module docstring).
EXPECTED_STATUS: dict[tuple[str, str], int] = {
    ("GET", "/health"): 200,
    # SSO is not configured in these tests, so everything but `status` is a 503.
    # The route is still PUBLIC, which is what the sweeps assert.
    ("GET", "/auth/oidc/status"): 200,
    ("GET", "/auth/oidc/start"): 503,
    ("GET", "/auth/oidc/callback"): 503,
    ("POST", "/auth/oidc/exchange"): 503,
    ("POST", "/login"): 200,
    # First-run setup (Mf-lyj2): 404 on both routes, because the flag is off in the
    # suite (conftest) and the sweeps seed an administrator anyway. A deployment
    # that never opted in must not advertise the surface, which is what this pins.
    ("GET", "/auth/first-run/setup"): 404,
    ("POST", "/auth/first-run/setup"): 404,
    ("POST", "/refresh"): 200,
    ("POST", "/logout"): 204,
    ("GET", "/me"): 200,
    # A nonexistent session id is a 404 on the owner's DELETE; the admin list
    # names a real user, and the admin DELETE is never issued by a permitted
    # caller in the sweeps because no spec targets a live session.
    ("GET", "/me/sessions"): 200,
    ("DELETE", "/me/sessions/{session_id}"): 404,
    # Mf-1zmd: the archive is not in the library, so both doors answer the honest
    # 404 without reading or writing anything.
    ("GET", "/file/{asset_id}/{name}"): 200,
    ("GET", "/asset/{asset_id}/files"): 200,
    ("GET", "/asset/{asset_id}/files/{file_id}"): 200,
    ("GET", "/asset/{asset_id}/files/limits"): 200,
    ("GET", "/asset/{asset_id}/prepared-print"): 200,
    ("GET", "/thumb/{asset_id}.{ext}"): 200,
    ("POST", "/file-grants"): 200,
    ("GET", "/assets"): 200,
    ("GET", "/asset/{asset_id}"): 200,
    ("GET", "/assets/delete-preview"): 200,
    ("GET", "/assets/counts"): 200,
    ("GET", "/tags"): 200,
    ("GET", "/creators"): 200,
    ("GET", "/systems"): 200,
    # The vocabulary queue: three reads, three CONTRIBUTE decisions and the ADMIN
    # tunables. The decision and the undo answer 422/404 for a permitted caller and
    # a row that does not exist, which is the point: the sweep asks "may this role
    # reach it", and the answer is a permission fact, not a data fact.
    ("GET", "/curator/vocabulary"): 200,
    ("GET", "/curator/vocabulary/proposals"): 200,
    ("GET", "/curator/vocabulary/impact"): 200,
    ("POST", "/curator/vocabulary/suggest"): 200,
    ("POST", "/curator/vocabulary/decision"): 422,
    ("POST", "/curator/vocabulary/undo"): 404,
    ("GET", "/settings/curator"): 200,
    ("POST", "/settings/curator"): 422,
    ("POST", "/download/zip"): 200,
    ("GET", "/folders"): 200,
    ("GET", "/folder/{folder_id}/delete-preview"): 200,
    ("GET", "/folder/{folder_id}/download"): 200,
    ("GET", "/trash"): 200,
    ("POST", "/upload"): 200,
    ("POST", "/asset/{asset_id}/files"): 200,
    ("DELETE", "/asset/{asset_id}/files/{file_id}"): 200,
    ("PATCH", "/asset/{asset_id}/files/{file_id}"): 200,
    ("PUT", "/asset/{asset_id}/files/order"): 200,
    ("DELETE", "/asset/{asset_id}/prepared-print"): 200,
    ("POST", "/asset/{asset_id}/thumbnail-generated"): 200,
    ("POST", "/assets/batch/tags"): 200,
    ("POST", "/assets/batch/folder"): 200,
    ("POST", "/assets/batch/delete"): 200,
    ("POST", "/assets/batch/meta"): 200,
    ("POST", "/asset/{asset_id}/tags"): 200,
    ("POST", "/asset/{asset_id}/meta"): 200,
    ("POST", "/asset/{asset_id}/rename"): 200,
    ("DELETE", "/asset/{asset_id}"): 200,
    ("POST", "/folders"): 200,
    ("PATCH", "/folder/{folder_id}"): 200,
    ("DELETE", "/folder/{folder_id}"): 200,
    ("POST", "/asset/{asset_id}/folder"): 200,
    ("GET", "/settings/mount-import"): 200,
    ("POST", "/settings/mount-import"): 200,
    ("GET", "/settings/storage"): 200,
    ("POST", "/settings/storage"): 200,
    ("GET", "/storage/capabilities"): 200,
    ("POST", "/users"): 201,
    ("GET", "/users"): 200,
    ("PATCH", "/users/{user_id}"): 200,
    # 204: the account is gone, so there is nothing left to describe.
    ("DELETE", "/users/{user_id}"): 204,
    # 204: the reset never echoes anything, so there is no body a password
    # could leak through.
    ("POST", "/users/{user_id}/password"): 204,
    ("GET", "/users/{user_id}/sessions"): 200,
    ("DELETE", "/sessions/{session_id}"): 404,
    # MFA (Mf-lg02): none of these enrols the caller, so none can flip `/login`
    # into a challenge mid-sweep. 400 for a bad enrolment request or an
    # unparseable challenge, 409 while the account has no factor, 200 for the
    # status read and for writing the policy back to its shipped value.
    ("GET", "/mfa"): 200,
    ("POST", "/mfa/enrol"): 200,
    ("POST", "/mfa/confirm"): 400,
    ("POST", "/mfa/verify"): 400,
    ("POST", "/mfa/step-up"): 409,
    ("DELETE", "/mfa"): 409,
    ("POST", "/mfa/recovery-codes"): 409,
    ("POST", "/settings/mfa"): 200,
    ("GET", "/audit"): 200,
    ("POST", "/trash/purge"): 200,
    ("GET", "/snapshots"): 200,
    ("POST", "/snapshots"): 409,
    ("GET", "/snapshots/retention"): 200,
    ("POST", "/snapshots/retention"): 200,
    ("GET", "/snapshots/schedule"): 200,
    ("GET", "/snapshots/{name}/browse"): 409,
    ("POST", "/snapshots/{name}/restore"): 409,
    ("DELETE", "/snapshots/{name}"): 409,
    ("GET", "/projects"): 200,
    ("POST", "/projects"): 201,
    ("PATCH", "/project/{project_id}"): 200,
    ("DELETE", "/project/{project_id}"): 200,
    ("GET", "/project/{project_id}/assets"): 200,
    ("GET", "/project/{project_id}/bundle-drift"): 200,
    ("GET", "/projects/placement"): 200,
    ("GET", "/projects/adoptions"): 200,
    ("POST", "/project/{project_id}/assets"): 200,
    ("DELETE", "/project/{project_id}/assets"): 200,
    ("GET", "/bundles/detect"): 200,
    ("POST", "/bundles/dismiss"): 200,
    ("GET", "/curator/status"): 200,
    ("POST", "/curator/measure"): 202,
    # Mf-5t30: the plan is computed for the seeded library's own directory key and
    # writes nothing; the submit queues it (202) and the three id-routes answer the
    # honest 404 for an id no operation has.
    ("POST", "/operations/plan"): 200,
    ("POST", "/operations"): 202,
    ("GET", "/operations"): 200,
    ("GET", "/operations/{operation_id}"): 404,
    ("POST", "/operations/{operation_id}/cancel"): 404,
    ("POST", "/operations/{operation_id}/undo"): 404,
    # Mf-769p: the acknowledgement trio. The two id-routes answer the honest 404 for
    # an id no operation has; the bulk route takes no id, so an empty id list is a
    # 200 with three empty lists.
    ("POST", "/operations/acknowledge"): 200,
    ("POST", "/operations/{operation_id}/acknowledge"): 404,
    ("POST", "/operations/{operation_id}/unacknowledge"): 404,
}


def keys_at(*levels: str) -> list[tuple[str, str]]:
    """The matrix keys for these levels, sorted so the parametrised ids are stable."""
    return sorted(key for key, level in permissions.ROUTE_PERMISSIONS.items() if level in levels)


def route_id(key: tuple[str, str]) -> str:
    return f"{key[0]} {key[1]}"


NON_PUBLIC_KEYS = keys_at(permissions.READ, permissions.CONTRIBUTE, permissions.WRITE, permissions.ADMIN)


def call(key: tuple[str, str], client, headers, ids, monkeypatch) -> Response:
    return CALLS[key](client=client, headers=headers, ids=ids, monkeypatch=monkeypatch)


# --- the matrix matches the routes -----------------------------------------


def test_every_api_route_has_a_level() -> None:
    """The three-way rule, asserted twice: through the checker and independently.

    `assert_routes_classified` is the production guard (it also runs at startup),
    so a test that only called it would be testing itself. The walk below states
    the same facts directly off `declared_levels()`, which is what a reviewer
    needs to see. Both the walk and the cardinality assertion are mandatory: an
    empty or partial enumeration must fail here, not pass vacuously.
    """
    api_routes = permissions.router_routes(*main.API_ROUTERS)
    assert len(api_routes) == len(permissions.ROUTE_PERMISSIONS), (
        f"{len(api_routes)} routes enumerated from main.API_ROUTERS but "
        f"{len(permissions.ROUTE_PERMISSIONS)} keys in ROUTE_PERMISSIONS"
    )
    matrix = permissions.assert_routes_classified(api_routes)
    assert matrix == permissions.ROUTE_PERMISSIONS, "the checker must return the audited matrix"

    seen: set[tuple[str, str]] = set()
    for route in api_routes:
        levels = permissions.declared_levels(route)
        assert len(levels) <= 1, f"{route.path} declares {len(levels)} permission levels ({levels}); declare exactly one"
        for method in route.methods:
            key = (method, route.path)
            if method in {"HEAD", "OPTIONS"} and key not in permissions.ROUTE_PERMISSIONS:
                continue
            seen.add(key)
            assert key in matrix, f"{method} {route.path} is not classified in ROUTE_PERMISSIONS"
            if levels:
                assert levels[0] == matrix[key], f"{method} {route.path} declares {levels[0]!r} but the matrix says {matrix[key]!r}"
            else:
                assert matrix[key] == permissions.PUBLIC, (
                    f"{method} {route.path} declares no level but the matrix says {matrix[key]!r}"
                )

    assert set(matrix) == seen, "every matrix key must be a real route, and every route a matrix key"


def served_route_keys(routes) -> set[tuple[str, str]]:
    """Every (method, path) the app actually serves, from fastapi's public walk.

    `iter_route_contexts` expands the lazy route tree (fastapi 0.137+), so this
    is the one view that does not come from `main.API_ROUTERS`: it is what the
    guard would miss if the router list were incomplete.
    """
    keys: set[tuple[str, str]] = set()
    for context in iter_route_contexts(list(routes)):
        if not isinstance(context.route, APIRoute):
            # Starlette's docs/openapi routes are not part of the API contract.
            continue
        for method in context.methods or ():
            keys.add((method, context.path))
    return keys


def enumerated_route_keys(routes: list[APIRoute]) -> set[tuple[str, str]]:
    """The (method, path) keys the routers declare."""
    return {(method, route.path) for route in routes for method in route.methods}


def assert_app_serves_exactly(enumerated: set[tuple[str, str]], app_routes) -> None:
    """What the app serves must be exactly what the guard enumerated.

    Mandatory cross-check: a subset enumeration would shrink the sweep without
    any route losing its level, so the equality is asserted against fastapi's
    own walk of `app.routes`, not against the matrix the enumeration also feeds.
    """
    served = served_route_keys(app_routes)
    assert served == enumerated, (
        "the app does not serve exactly the enumerated routes: "
        f"served but not enumerated {sorted(served - enumerated)}, "
        f"enumerated but not served {sorted(enumerated - served)}; "
        "declare every route on a router listed in main.API_ROUTERS"
    )


def test_the_app_serves_exactly_the_enumerated_routes() -> None:
    """The router enumeration is complete, checked against the app itself."""
    enumerated = enumerated_route_keys(permissions.router_routes(*main.API_ROUTERS))
    assert_app_serves_exactly(enumerated, main.app.routes)


def test_a_route_declared_on_the_app_instead_of_a_router_is_caught() -> None:
    """A stray app route is the failure the cross-check exists for.

    A route declared straight on the app is invisible to the router
    enumeration, so without this check it would be served with no level at all.
    """
    stray = FastAPI()

    def handler():
        return {"ok": True}

    stray.get("/stray")(handler)

    with pytest.raises(AssertionError) as excinfo:
        assert_app_serves_exactly(set(), stray.routes)

    message = str(excinfo.value)
    assert "('GET', '/stray')" in message
    assert "declare every route on a router listed in main.API_ROUTERS" in message


def test_the_matrix_is_the_documented_size() -> None:
    """The matrix is pinned at 114 routes - 11 public / 43 read / 28 contribute / 12 write / 20 admin.

    A new route means updating this pin and docs/PERMISSIONS.md together. The
    per-level counts are pinned as well as the total on purpose: a route that
    only moves between levels would otherwise keep the total and slip past.
    Mf-5t30 moved it 106 -> 112: two reads (the queue and one operation), and
    four guarded routes (plan contribute; submit, cancel, undo write). The
    follow-up then moved submit and cancel from contribute to write (25/18), and
    Mf-215n moved submit, cancel and undo back to contribute by the owner's
    rubric - an operation is contribute unless its workflow can REMOVE data - so
    the split became 28/15. Mf-g759 deleted the three arrange routes - one read
    (the preview) and two writes (apply and undo) - so the total fell 112 -> 109,
    read 40 -> 39 and write 15 -> 13. Mf-hebx deleted the archive-project door
    (the extract-and-create workflow replaced it), so the total fell 109 -> 108
    and contribute 28 -> 27. Part 1/4 of Mf-y2u3 deleted GET and POST
    /library/scan, so the total fell 108 -> 106, read 39 -> 38 and write 13 -> 12.
    Part 2/4 deleted POST /import and POST /import/zip (both contribute), so the
    total fell 106 -> 104 and contribute 27 -> 25. Part 3/4 deleted
    POST /import/project and POST /import/archive (both contribute) and
    GET /import/archive/entries (read), so the total fell 104 -> 101, read
    38 -> 37 and contribute 25 -> 23. Part 4/4 deleted POST /bundles/enrich
    (contribute), so the total fell 101 -> 100 and contribute 23 -> 22. Mf-i9ko
    deleted the two `import_run` reads (GET /imports/runs and
    GET /imports/runs/{run_id}): the mount import is a `mount-import` operation
    row now, read through GET /operations. So the total fell 100 -> 98 and read
    37 -> 35. Mf-yj5s adds the one asset-detail read, GET /asset/{asset_id}: the
    total rose 98 -> 99 and read 35 -> 36, because the client's /asset/<id> page
    needs one row by id and GET /assets' q filter never matches Asset.id. This
    ticket deletes POST /bundles/create (contribute) with its door, so the total
    fell 99 -> 98 and contribute 22 -> 21: a confirmed detection row is the
    `create-project` operation now, whose plan and submit are already counted.
    Mf-e2ro adds GET /systems (read): the declared system vocabulary the edit
    dialog suggests from, a static table with no rows read and nothing written,
    so the total rose 98 -> 99 and read 36 -> 37. Mf-nogz adds the Curator's two
    controls - GET /curator/status (read) and POST /curator/measure (contribute) -
    so the total rose 99 -> 101, read 37 -> 38 and contribute 21 -> 22.
    Mf-im8f adds the vocabulary queue: two reads (the queue and an impact preview),
    three CONTRIBUTE decisions (suggest, decision, undo - a decision moves no file,
    so it sits below WRITE) and two ADMIN tunables routes (GET and POST
    /settings/curator, because an operator's thresholds are settings like every
    other). So the total rose 101 -> 108, read 38 -> 40, contribute 22 -> 25 and
    admin 18 -> 20. Mf-qkkg adds one read, GET /curator/vocabulary/proposals, so
    108 -> 109 and read 40 -> 41: the panel asks what the two names are and what a
    merge would move, and it writes nothing. Mf-769p adds the acknowledgement
    trio - the bulk route plus the single-row acknowledge and unacknowledge - all
    three CONTRIBUTE with no workflow escalation, because acknowledging removes
    nothing and touches only the ledger row's two stamps. So the total rose
    109 -> 112 and contribute 25 -> 28. Mf-jj3f adds the two Review queues - GET
    /projects/placement and GET /projects/adoptions, both reads - so the total rose
    112 -> 114 and read 41 -> 43: neither queue writes anything, and a GET is never
    audited.
    """
    counts = {
        level: len(keys_at(level))
        for level in (permissions.PUBLIC, permissions.READ, permissions.CONTRIBUTE, permissions.WRITE, permissions.ADMIN)
    }
    # Mf-im8f adds the vocabulary queue and the tunables, Mf-qkkg its proposals
    # read and Mf-769p the acknowledgement trio: the split is spelled out below
    # rather than guessed at.
    assert len(permissions.ROUTE_PERMISSIONS) == 114, counts
    assert counts == {
        permissions.PUBLIC: 11,
        permissions.READ: 43,
        permissions.CONTRIBUTE: 28,
        permissions.WRITE: 12,
        permissions.ADMIN: 20,
    }, counts


def test_every_guarded_route_has_a_call_spec() -> None:
    """A new mutating route cannot escape the sweeps.

    The equality is over the CONTRIBUTE/WRITE/ADMIN half of the matrix, so
    adding a guarded route without a call spec fails here rather than silently
    skipping the viewer/contributor/editor sweeps for it.
    """
    matrix = permissions.ROUTE_PERMISSIONS

    unknown = set(CALLS) - set(matrix)
    assert unknown == set(), f"call specs for routes that are not in the matrix: {sorted(unknown)}"

    guarded = (permissions.CONTRIBUTE, permissions.WRITE, permissions.ADMIN)
    guarded_in_matrix = {key for key, level in matrix.items() if level in guarded}
    guarded_in_table = {key for key in CALLS if matrix[key] in guarded}
    assert guarded_in_table == guarded_in_matrix, (
        "the call table must cover exactly the guarded routes; "
        f"missing {sorted(guarded_in_matrix - guarded_in_table)}, "
        f"extra {sorted(guarded_in_table - guarded_in_matrix)}"
    )
    # Every route (public and read included) has a spec, which is what lets the
    # admin sweep assert "never 403" over the whole matrix.
    assert set(CALLS) == set(matrix)


def test_the_level_dependencies_and_deny_details_agree() -> None:
    """The four factories, the rank ladder and the one-detail-per-level table."""
    for level, dependency in (
        (permissions.READ, permissions.require_read),
        (permissions.CONTRIBUTE, permissions.require_contribute),
        (permissions.WRITE, permissions.require_write),
        (permissions.ADMIN, permissions.require_admin),
    ):
        assert dependency.permission_level == level
        assert level in permissions.DENY_DETAIL

    assert permissions.LEVEL_RANK[permissions.PUBLIC] < permissions.LEVEL_RANK[permissions.READ]
    assert permissions.LEVEL_RANK[permissions.READ] < permissions.LEVEL_RANK[permissions.CONTRIBUTE]
    assert permissions.LEVEL_RANK[permissions.CONTRIBUTE] < permissions.LEVEL_RANK[permissions.WRITE]
    assert permissions.LEVEL_RANK[permissions.WRITE] < permissions.LEVEL_RANK[permissions.ADMIN]
    assert permissions.level_for_role("admin") == permissions.ADMIN
    assert permissions.level_for_role("editor") == permissions.WRITE
    assert permissions.level_for_role("contributor") == permissions.CONTRIBUTE
    assert permissions.level_for_role("viewer") == permissions.READ
    assert permissions.level_for_role("owner") == permissions.PUBLIC
    assert permissions.level_for_role(None) == permissions.PUBLIC


# --- denials ----------------------------------------------------------------


@pytest.mark.parametrize("key", keys_at(permissions.CONTRIBUTE), ids=route_id)
def test_viewer_is_denied_every_contribute_route(client, ids, viewer_headers, key, monkeypatch) -> None:
    """A viewer stays read-only, over exactly the route set that used to be write.

    AC-3: introducing the contribute level moved nineteen routes down a rank so
    a contributor could use them; this is the proof that none of them opened to
    a viewer in the process. Parametrised from the matrix, so a route that lands
    on the wrong level is caught here rather than hand-checked.
    """
    response = call(key, client, viewer_headers, ids, monkeypatch)

    assert response.status_code == 403, f"{route_id(key)} let a viewer through: {response.status_code} {response.text}"
    assert response.json()["detail"] == permissions.DENY_DETAIL[permissions.CONTRIBUTE]


@pytest.mark.parametrize("key", keys_at(permissions.WRITE), ids=route_id)
def test_viewer_is_denied_every_write_route(client, ids, viewer_headers, key, monkeypatch) -> None:
    response = call(key, client, viewer_headers, ids, monkeypatch)

    assert response.status_code == 403, f"{route_id(key)} let a viewer through: {response.status_code} {response.text}"
    assert response.json()["detail"] == permissions.DENY_DETAIL[permissions.WRITE]


@pytest.mark.parametrize("key", keys_at(permissions.WRITE), ids=route_id)
def test_contributor_is_denied_every_write_route(client, ids, contributor_headers, key, monkeypatch) -> None:
    """AC-2: a contributor is denied every WRITE route, by sweep.

    The point of the level is that contributing creates and organises while
    destroying stays an editor's move, so this asserts the whole WRITE half of
    the matrix rather than a hand-picked spot check. Submitting, cancelling and
    undoing an operation are NOT here since Mf-215n: those routes declare
    contribute and the handler refuses a data-removing workflow (see
    `test_a_contributor_is_refused_a_data_removing_action` below).
    """
    response = call(key, client, contributor_headers, ids, monkeypatch)

    assert response.status_code == 403, f"{route_id(key)} let a contributor through: {response.status_code} {response.text}"
    assert response.json()["detail"] == permissions.DENY_DETAIL[permissions.WRITE]


@pytest.mark.parametrize("key", keys_at(permissions.ADMIN), ids=route_id)
def test_contributor_is_denied_every_admin_route(client, ids, contributor_headers, key, monkeypatch) -> None:
    """Contributing is not administering: every admin route is still a 403."""
    response = call(key, client, contributor_headers, ids, monkeypatch)

    assert response.status_code == 403, f"{route_id(key)} let a contributor through: {response.status_code} {response.text}"
    assert response.json()["detail"] == permissions.DENY_DETAIL[permissions.ADMIN]


@pytest.mark.parametrize("key", keys_at(permissions.ADMIN), ids=route_id)
def test_viewer_is_denied_every_admin_route(client, ids, viewer_headers, key, monkeypatch) -> None:
    response = call(key, client, viewer_headers, ids, monkeypatch)

    assert response.status_code == 403, f"{route_id(key)} let a viewer through: {response.status_code} {response.text}"
    assert response.json()["detail"] == permissions.DENY_DETAIL[permissions.ADMIN]


@pytest.mark.parametrize("key", keys_at(permissions.ADMIN), ids=route_id)
def test_editor_is_denied_every_admin_route(client, ids, editor_headers, key, monkeypatch) -> None:
    response = call(key, client, editor_headers, ids, monkeypatch)

    assert response.status_code == 403, f"{route_id(key)} let an editor through: {response.status_code} {response.text}"
    assert response.json()["detail"] == permissions.DENY_DETAIL[permissions.ADMIN]


@pytest.mark.parametrize("key", NON_PUBLIC_KEYS, ids=route_id)
def test_anonymous_caller_is_refused_every_non_public_route(client, guest_ids, key, monkeypatch) -> None:
    response = call(key, client, {}, guest_ids, monkeypatch)

    assert response.status_code == 401, f"{route_id(key)} answered an anonymous caller with {response.status_code}"


# --- permits ----------------------------------------------------------------


@pytest.mark.parametrize("key", keys_at(permissions.READ), ids=route_id)
def test_viewer_is_allowed_every_read_route(client, ids, viewer_headers, key, monkeypatch) -> None:
    response = call(key, client, viewer_headers, ids, monkeypatch)

    assert response.status_code != 403, f"{route_id(key)} refused a viewer: {response.text}"
    assert response.status_code == EXPECTED_STATUS[key], f"{route_id(key)} answered {response.status_code}: {response.text}"


@pytest.mark.parametrize("key", keys_at(permissions.CONTRIBUTE), ids=route_id)
def test_contributor_is_allowed_every_contribute_route(client, ids, contributor_headers, key, monkeypatch) -> None:
    """A contributor holds every contribute power, not just the routes a test names.

    The three surviving `/import*` keys have no pinned status on purpose (their
    handlers reach the network, which the stubs refuse), so the shape is "never
    403, and the pinned status when there is one" - the same tolerant shape as the
    editor sweep. `test_every_route_has_an_expectation_or_a_documented_reason`
    still pins that those three are the only keys allowed to be absent.
    """
    response = call(key, client, contributor_headers, ids, monkeypatch)

    assert response.status_code != 403, f"{route_id(key)} refused a contributor: {response.text}"
    expected = EXPECTED_STATUS.get(key)
    if expected is not None:
        assert response.status_code == expected, f"{route_id(key)} answered {response.status_code}: {response.text}"


@pytest.mark.parametrize("key", keys_at(permissions.CONTRIBUTE, permissions.WRITE), ids=route_id)
def test_editor_is_allowed_every_contribute_and_write_route(client, ids, editor_headers, key, monkeypatch) -> None:
    """An editor holds every contribute and write power: the ranks are nested."""
    response = call(key, client, editor_headers, ids, monkeypatch)

    assert response.status_code != 403, f"{route_id(key)} refused an editor: {response.text}"
    expected = EXPECTED_STATUS.get(key)
    if expected is not None:
        assert response.status_code == expected, f"{route_id(key)} answered {response.status_code}: {response.text}"


@pytest.mark.parametrize("key", list(permissions.ROUTE_PERMISSIONS), ids=route_id)
def test_admin_is_never_denied(client, ids, admin_headers, key, monkeypatch) -> None:
    response = call(key, client, admin_headers, ids, monkeypatch)

    assert response.status_code not in (401, 403), f"{route_id(key)} refused an admin: {response.status_code} {response.text}"
    expected = EXPECTED_STATUS.get(key)
    if expected is not None:
        assert response.status_code == expected, f"{route_id(key)} answered {response.status_code}: {response.text}"


def test_the_scan_level_lives_on_the_workflow_now(
    client, ids, contributor_headers, viewer_headers
) -> None:
    """The scan routes are gone; the level is the workflow's, and it widened.

    `POST /library/scan` was an editor affordance and `GET /library/scan` a read,
    but part 1/4 of Mf-y2u3 deleted both and made the scan one `library-scan`
    operation. Mf-gciy moved the level to CONTRIBUTE: a scan removes nothing, and
    the unbounded whole-root walk is paid for with the planner's cooldown instead
    of a higher rank. Every leg below uses a real folder scope, so the 202 and
    the 403 measure the role decision and never the whole-root cooldown.
    """
    assert ("GET", "/library/scan") not in permissions.ROUTE_PERMISSIONS
    assert ("POST", "/library/scan") not in permissions.ROUTE_PERMISSIONS
    assert operations_service.WORKFLOW_LEVELS["library-scan"] == permissions.CONTRIBUTE

    scope = plan_target(client, contributor_headers)
    assert scope, "the seeded library must hold a real folder for a scoped scan"

    planned = client.post(
        "/operations/plan",
        json={"workflow": "library-scan", "target": scope, "params": {}},
        headers=contributor_headers,
    )
    assert planned.status_code == 200, planned.text
    plan_id = planned.json()["plan_id"]

    # The plan route is CONTRIBUTE itself, so a viewer is refused there too; the
    # submit below measures the workflow's level, which is the decision that moved.
    viewer_planned = client.post(
        "/operations/plan",
        json={"workflow": "library-scan", "target": scope, "params": {}},
        headers=viewer_headers,
    )
    assert viewer_planned.status_code == 403, viewer_planned.text
    assert viewer_planned.json()["detail"] == permissions.DENY_DETAIL[permissions.CONTRIBUTE]

    refused = client.post(
        "/operations",
        json={"plan_id": plan_id, "idempotency_key": "permissions-scan-viewer"},
        headers=viewer_headers,
    )
    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == permissions.DENY_DETAIL[permissions.CONTRIBUTE]

    accepted = client.post(
        "/operations",
        json={"plan_id": plan_id, "idempotency_key": "permissions-scan-contributor"},
        headers=contributor_headers,
    )
    assert accepted.status_code == 202, accepted.text
    discard_operation(accepted.json()["id"])


def test_the_measured_levels_do_not_drift() -> None:
    """The levels measured at 2d089fa, pinned so a permission edit cannot move them silently.

    These are the catalogue's load-bearing classifications: the contributor's
    creation and membership doors, and the editor's rename/move line. The keys
    are named here and the levels are read off `ROUTE_PERMISSIONS` itself, so
    this fails only when the matrix really changes. The scan key is asserted
    ABSENT, because part 1/4 of Mf-y2u3 moved that decision onto the workflow.
    """
    matrix = permissions.ROUTE_PERMISSIONS

    for key in (
        ("POST", "/projects"),
        ("POST", "/project/{project_id}/assets"),
        # A confirmed detection row is the create-project operation now, and its
        # two routes are the contributor's own.
        ("POST", "/operations/plan"),
        ("POST", "/operations"),
    ):
        assert matrix[key] == permissions.CONTRIBUTE, key

    for key in (
        ("PATCH", "/folder/{folder_id}"),
        ("POST", "/asset/{asset_id}/folder"),
    ):
        assert matrix[key] == permissions.WRITE, key

    assert ("POST", "/library/scan") not in matrix
    assert ("GET", "/library/scan") not in matrix


def test_a_contributor_may_plan_and_submit_an_operation(
    client, ids, contributor_headers, monkeypatch
) -> None:
    """A contributor creates a project through the real submit route, end to end.

    Mf-215n's rubric is "can they REMOVE data with this action": `create-project`
    removes nothing, so a contributor may queue it. The plan writes nothing and
    the submit answers 202; the helper discards the queued row afterwards.
    """
    planned = call_plan_operation(client, contributor_headers, ids, monkeypatch)
    assert planned.status_code == 200, planned.text

    submitted = call_submit_operation(client, contributor_headers, ids, monkeypatch)
    assert submitted.status_code == 202, submitted.text
    assert submitted.json()["workflow"] == "create-project"
    assert operations_service.WORKFLOW_LEVELS["create-project"] == permissions.CONTRIBUTE


def test_a_viewer_cannot_plan_or_submit_an_operation(
    client, ids, viewer_headers, monkeypatch
) -> None:
    """A viewer stays read-only: the contribute dependency refuses before anything runs."""
    planned = call_plan_operation(client, viewer_headers, ids, monkeypatch)
    assert planned.status_code == 403, planned.text
    assert planned.json()["detail"] == permissions.DENY_DETAIL[permissions.CONTRIBUTE]

    submitted = call_submit_operation(client, viewer_headers, ids, monkeypatch)
    assert submitted.status_code == 403, submitted.text
    assert submitted.json()["detail"] == permissions.DENY_DETAIL[permissions.CONTRIBUTE]


def test_a_contributor_is_refused_a_data_removing_action(client, ids, contributor_headers) -> None:
    """The rubric's other half: a data-removing action is still an editor's.

    The guard is in the route dependency, so it answers before the lookup - the
    403 is a permission answer about a project that really exists, not a 404
    that would pass a looser assertion.
    """
    response = client.delete(f"/project/{ids.project_id}", headers=contributor_headers)

    assert response.status_code == 403, response.text
    assert response.json()["detail"] == permissions.DENY_DETAIL[permissions.WRITE]


def test_every_route_has_an_expectation_or_a_documented_reason() -> None:
    """Keeps `EXPECTED_STATUS` honest: only the two surviving import preflights may be absent."""
    unpinned = set(CALLS) - set(EXPECTED_STATUS)
    assert unpinned == {
        ("POST", "/import/inspect"),
        ("POST", "/import/zip/entries"),
    }, sorted(unpinned)


# --- auth disabled ----------------------------------------------------------


@pytest.mark.parametrize("key", list(permissions.ROUTE_PERMISSIONS), ids=route_id)
def test_disabled_auth_leaves_every_route_open(client, disabled_ids, key, monkeypatch) -> None:
    response = call(key, client, {}, disabled_ids, monkeypatch)

    assert response.status_code not in (401, 403), (
        f"{route_id(key)} demanded credentials while authentication is disabled: {response.status_code}"
    )


@pytest.mark.parametrize("key", list(permissions.ROUTE_PERMISSIONS), ids=route_id)
def test_disabled_auth_answers_503_only_on_the_auth_endpoints(client, disabled_ids, key, monkeypatch) -> None:
    response = call(key, client, {}, disabled_ids, monkeypatch)

    if key in DISABLED_503_KEYS:
        assert response.status_code == 503, f"{route_id(key)} answered {response.status_code} instead of 503"
        assert response.json()["detail"] == AUTH_NOT_CONFIGURED
    else:
        assert response.status_code != 503, f"{route_id(key)} is not an auth endpoint but answered 503"


def test_the_503_set_is_exactly_the_documented_endpoints() -> None:
    """Two-sided pin: the set above is what the sweeps assert per route."""
    assert DISABLED_503_KEYS == {
        ("POST", "/login"),
        ("POST", "/refresh"),
        ("POST", "/logout"),
        ("GET", "/me"),
        ("GET", "/users"),
        ("POST", "/users"),
        ("PATCH", "/users/{user_id}"),
        ("DELETE", "/users/{user_id}"),
        ("POST", "/users/{user_id}/password"),
        ("GET", "/auth/oidc/status"),
        ("GET", "/auth/oidc/start"),
        ("GET", "/auth/oidc/callback"),
        ("POST", "/auth/oidc/exchange"),
        ("GET", "/me/sessions"),
        ("DELETE", "/me/sessions/{session_id}"),
        ("GET", "/users/{user_id}/sessions"),
        ("DELETE", "/sessions/{session_id}"),
        ("GET", "/mfa"),
        ("POST", "/mfa/enrol"),
        ("POST", "/mfa/confirm"),
        ("POST", "/mfa/verify"),
        ("POST", "/mfa/step-up"),
        ("DELETE", "/mfa"),
        ("POST", "/mfa/recovery-codes"),
        ("POST", "/settings/mfa"),
    }
    assert DISABLED_503_KEYS <= set(permissions.ROUTE_PERMISSIONS)
