"""The project SYSTEM list over HTTP: create, patch, listing, vocabulary and refusals.

A project's `systems` is catalogue compatibility metadata (Kestrel Grid, Ember
Tiles, ...), multi-valued and separate from the maker and the tag. These tests
prove the write path canonicalises once (the operator's aliases fold, unknowns
survive, blanks vanish), the read path carries what is stored, and a systems edit
is the same non-destructive class as a rename.

Which systems a library HAS is that library's data (`Mf-im8f`): a fresh install
knows none, and `GET /systems` serves the rows the operator confirmed rather than
a static table in `systems.py`. Every folding test therefore CONFIRMS a system
first, through `POST /curator/vocabulary/decision`, exactly as the UI does - the
write path folds over the confirmed vocabulary and nothing else.

They also pin the pydantic contract at the edge: an unknown key is a 422, not a
silently ignored typo, and `systems: null` leaves the column alone while `[]`
is the clear - a list has no scalar null, so "leave alone" still needs a
spelling. The audit half pins that a systems-only PATCH stages no event, exactly
as `licence`/`creator` edits do not.

The harness is a copy of `tests/test_projects_api.py`'s (there is no shared
conftest): `isolated_storage` points every path-bound module at a temp root and
deletes the rows a test created; the account fixtures are the minimal set from
`tests/test_bundles_api.py`.
"""

import json
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import text
from sqlmodel import Session, delete, select

import accounts
import asset_file_service
import asset_service
import audit
import bundle_service
import curator_cache
import db
import library_scan
import login_throttle as login_throttle_module
import main
import settings_service
import vocabulary_service
from db import engine
from migrations import run_migrations
from models import Asset, AssetFile, AuditEvent, Folder, MfaRecoveryCode, Project, ProjectAsset, User, UserSession

ADMIN_USERNAME = "root"
ADMIN_PASSWORD = "root-password-1"
VIEWER_USERNAME = "viewer"
VIEWER_PASSWORD = "viewer-password-1"
BREAK_GLASS = {"username": "admin", "password": "super-secret"}


# --- harness ----------------------------------------------------------------


def clear_vocabulary() -> None:
    """A FRESH install's vocabulary: no confirmed maker, no confirmed system.

    The rows are this library's data (`Mf-im8f`) and the database is shared by the
    whole run, so a row another test confirmed would be this test's vocabulary.
    Both memoised views of it are dropped beside the rows for the same reason.
    """
    with Session(engine) as session:
        session.execute(text("DELETE FROM system"))
        session.execute(text("DELETE FROM maker"))
        session.commit()
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()


def truncate_accounts() -> None:
    with Session(engine) as session:
        session.execute(delete(MfaRecoveryCode))
        session.execute(delete(UserSession))
        session.execute(delete(User))
        session.commit()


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
    """Argon2's floor parameters, in this file only: every test signs accounts in."""
    monkeypatch.setattr(accounts, "hasher", PasswordHasher(time_cost=1, memory_cost=8, parallelism=1))


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point every path-bound module at a temp root and undo the rows a test made."""
    storage = tmp_path / "storage"
    (storage / "thumbs").mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(db, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(main, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(asset_file_service, "STORAGE", storage)
    monkeypatch.setattr(bundle_service, "STORAGE", storage)
    run_migrations(engine)
    clear_vocabulary()
    template_before = settings_service.get_storage_template()
    with Session(engine) as session:
        projects_before = {project.id for project in session.exec(select(Project))}
        folders_before = {folder.id for folder in session.exec(select(Folder))}
        assets_before = {asset.id for asset in session.exec(select(Asset))}
    yield storage
    settings_service.set_storage_template(template_before)
    with Session(engine) as session:
        # Projects first: `idx_project_name_unique` is case-insensitive, so a
        # leaked row would 409 the next test's project.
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
    clear_vocabulary()


@pytest.fixture()
def client() -> TestClient:
    with TestClient(main.app) as test_client:
        yield test_client


@dataclass(frozen=True)
class Actor:
    """One signed-in account: its token, its id and its role."""

    token: str
    id: str
    role: str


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


def sign_in(client: TestClient, token: str, username: str, password: str, role: str) -> Actor:
    """Create `username` with `role` and sign it in, through the real routes."""
    user = create_user(client, token, username, password, role)
    session = login(client, username, password)
    return Actor(token=session["token"], id=user["id"], role=role)


@pytest.fixture()
def admin(client: TestClient) -> Actor:
    """The break-glass admin promoted to a real account, because the API needs one."""
    glass = login(client, **BREAK_GLASS)
    user = create_user(client, glass["token"], ADMIN_USERNAME, ADMIN_PASSWORD, "admin")
    return Actor(token=login(client, ADMIN_USERNAME, ADMIN_PASSWORD)["token"], id=user["id"], role="admin")


@pytest.fixture()
def viewer(client: TestClient, admin: Actor) -> Actor:
    return sign_in(client, admin.token, VIEWER_USERNAME, VIEWER_PASSWORD, "viewer")


# --- helpers ----------------------------------------------------------------


def unique(prefix: str) -> str:
    """A name no other test row can collide with (the project index is NOCASE)."""
    return f"{prefix}-{uuid4().hex}"


def create_project(client: TestClient, headers: dict, **fields) -> dict:
    response = client.post("/projects", json={"name": unique("project"), **fields}, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def stored_systems(project_id: str) -> str:
    """The raw `systems_json` column, so a test can prove what was actually written."""
    with Session(engine) as session:
        project = session.get(Project, project_id)
    assert project is not None
    return project.systems_json


def audit_events_for(project_id: str) -> list[AuditEvent]:
    with Session(engine) as session:
        return list(session.exec(select(AuditEvent).where(AuditEvent.target == project_id)))


def ok(response: Response) -> Response:
    assert response.status_code == 200, response.text
    return response


def confirm_system(
    client: TestClient, admin: Actor, canonical: str, aliases: tuple[str, ...] = ()
) -> dict:
    """Confirm one system, the way the UI does: one `add` decision, one row.

    `aliases` is what makes a second spelling fold: the write path folds over the
    operator's confirmed vocabulary, so a spelling the operator did not confirm is
    an unknown and survives as typed.
    """
    response = client.post(
        "/curator/vocabulary/decision",
        json={
            "action": "add",
            "kind": "system",
            "canonical_name": canonical,
            "aliases": list(aliases),
        },
        headers=bearer(admin.token),
    )
    assert response.status_code == 200, response.text
    return response.json()


# --- AC-2: the round trip -----------------------------------------------------


def test_a_systems_round_trip_replaces_and_clears(client: TestClient, admin: Actor) -> None:
    headers = bearer(admin.token)
    project = create_project(client, headers, systems=["Kestrel Grid", "Ember Tiles"])
    assert project["systems"] == ["Kestrel Grid", "Ember Tiles"]
    project_id = project["id"]

    replaced = ok(client.patch(f"/project/{project_id}", json={"systems": ["Hollow Floor", "Kestrel Grid"]}, headers=headers))
    assert replaced.json()["systems"] == ["Hollow Floor", "Kestrel Grid"]

    listing = ok(client.get("/projects", headers=headers)).json()
    row = next(entry for entry in listing if entry["id"] == project_id)
    assert row["systems"] == ["Hollow Floor", "Kestrel Grid"]

    cleared = ok(client.patch(f"/project/{project_id}", json={"systems": []}, headers=headers))
    assert cleared.json()["systems"] == []
    assert json.loads(stored_systems(project_id)) == []


# --- AC-3: alias folding end to end ------------------------------------------


def test_three_spellings_of_one_system_store_exactly_one_canonical_name(client: TestClient, admin: Actor) -> None:
    headers = bearer(admin.token)
    # The operator's own alias: without it the write path folds nothing, because a
    # fresh install has no vocabulary (`Mf-im8f`).
    confirm_system(client, admin, "Kestrel Grid", aliases=("KestrelGrid",))

    project = create_project(client, headers, systems=["KestrelGrid", "kestrel grid", "Kestrel Grid"])

    assert project["systems"] == ["Kestrel Grid"]
    # The RAW column, not just the served body: exactly one entry, already folded.
    assert json.loads(stored_systems(project["id"])) == ["Kestrel Grid"]


# --- AC-4: an unknown survives -----------------------------------------------


def test_an_unknown_system_survives_tidied_and_is_not_folded_into_a_known_one(client: TestClient, admin: Actor) -> None:
    headers = bearer(admin.token)
    confirm_system(client, admin, "Ember Tiles")

    project = create_project(
        client,
        headers,
        systems=["  My   Homebrew  Set ", "ember tiles", "Ember Tiles Custom"],
    )

    # The confirmed spelling folds; the two ghosts do not, and neither is mangled
    # towards a neighbour the operator did name.
    assert project["systems"] == ["My Homebrew Set", "Ember Tiles", "Ember Tiles Custom"]


# --- AC-7: a viewer cannot write -------------------------------------------------


def test_a_viewer_may_not_patch_systems_and_the_column_is_unchanged(
    client: TestClient, admin: Actor, viewer: Actor
) -> None:
    project = create_project(client, bearer(admin.token), systems=["Kestrel Grid"])
    before = stored_systems(project["id"])

    refused = client.patch(
        f"/project/{project['id']}",
        json={"systems": ["Ember Tiles"]},
        headers=bearer(viewer.token),
    )

    assert refused.status_code == 403, refused.text
    assert stored_systems(project["id"]) == before


# --- the pydantic contract ----------------------------------------------------


def test_an_empty_patch_is_still_422(client: TestClient, admin: Actor) -> None:
    headers = bearer(admin.token)
    project = create_project(client, headers)
    response = client.patch(f"/project/{project['id']}", json={}, headers=headers)
    assert response.status_code == 422, response.text


@pytest.mark.parametrize("typo", [{"systemz": ["x"]}, {"system": ["x"]}])
def test_a_misspelt_systems_key_is_422_on_patch_and_post(client: TestClient, admin: Actor, typo: dict) -> None:
    headers = bearer(admin.token)
    project = create_project(client, headers)

    patched = client.patch(f"/project/{project['id']}", json=typo, headers=headers)
    assert patched.status_code == 422, patched.text

    posted = client.post("/projects", json={"name": unique("typo"), **typo}, headers=headers)
    assert posted.status_code == 422, posted.text


def test_an_explicit_null_leaves_the_column_alone(client: TestClient, admin: Actor) -> None:
    headers = bearer(admin.token)
    project = create_project(client, headers, systems=["Kestrel Grid"])
    assert stored_systems(project["id"]) == '["Kestrel Grid"]'

    response = ok(client.patch(f"/project/{project['id']}", json={"systems": None}, headers=headers))

    assert response.json()["systems"] == ["Kestrel Grid"]
    assert stored_systems(project["id"]) == '["Kestrel Grid"]'


# --- AC-10: audit coverage ----------------------------------------------------


def test_a_systems_only_patch_stages_no_audit_event(client: TestClient, admin: Actor) -> None:
    headers = bearer(admin.token)
    project = create_project(client, headers, systems=["Kestrel Grid"])
    before = audit_events_for(project["id"])

    ok(client.patch(f"/project/{project['id']}", json={"systems": ["Ember Tiles"]}, headers=headers))

    assert audit_events_for(project["id"]) == before
    assert before == []


def test_the_patch_route_is_audit_covered_as_a_rename() -> None:
    assert audit.assert_audit_coverage() == audit.ROUTE_ACTIONS
    assert audit.ROUTE_ACTIONS[("PATCH", "/project/{project_id}")] == (audit.PROJECT_RENAME,)


# --- GET /systems: the served vocabulary --------------------------------------


def test_a_fresh_install_serves_an_empty_vocabulary(client: TestClient, admin: Actor) -> None:
    """Nobody has told this library what it holds, so it suggests nothing.

    Mutation: seed a static table in `systems.py` and every install inherits one
    operator's library as its own vocabulary (`Mf-im8f`).
    """
    body = ok(client.get("/systems", headers=bearer(admin.token))).json()

    assert body == {"canonical": [], "aliases": {}}


def test_a_confirmed_system_is_what_the_vocabulary_serves(client: TestClient, admin: Actor) -> None:
    """The served vocabulary is this library's CONFIRMED rows, aliases included."""
    confirm_system(client, admin, "Kestrel Grid", aliases=("KestrelGrid",))

    body = ok(client.get("/systems", headers=bearer(admin.token))).json()

    assert body["canonical"] == ["Kestrel Grid"], body
    # The alias map is folded spelling -> display spelling: what the write path
    # folds a second spelling with.
    assert body["aliases"] == {"kestrel grid": "Kestrel Grid", "kestrelgrid": "Kestrel Grid"}, body


def test_a_viewer_may_read_the_vocabulary(client: TestClient, viewer: Actor) -> None:
    body = ok(client.get("/systems", headers=bearer(viewer.token))).json()
    assert body == {"canonical": [], "aliases": {}}


def test_an_unauthenticated_vocabulary_read_is_401(client: TestClient) -> None:
    """The suite runs with auth enabled, so no credential is a 401, like every read."""
    assert client.get("/health").json().get("auth_required"), "this suite must run with auth enabled"

    response = client.get("/systems")

    assert response.status_code == 401, response.text
