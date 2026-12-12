"""Project endpoints (Mf-bl86): rows, memberships and the cover reference.

A project is a database row plus a join table (`project`, `project_asset`,
migration 007). It owns no storage path and no bytes, so the contract these
tests pin is "rows only": deleting a project deletes its memberships and nothing
else, and no route on this surface creates, moves or removes a file.

The other half is the listing contract. `GET /project/{project_id}/assets` must
behave exactly like `GET /assets` - same `AssetOut` shape, same
`name, filename, id` ordering, same `X-Has-More`/`X-Next-Offset` headers only
when `limit` is given - because two listings that disagree are two bugs.

`cover_asset_id` is a free reference: it needs no membership, removing the
membership leaves it alone, and deleting the asset NULLs it through the schema's
`ON DELETE SET NULL` (pinned here at the API level).

Every test works in a temporary storage root (`db`, `main`, `library_scan`,
`asset_service` and `asset_file_service` all bind paths at import time). The
database is shared for the whole session, so the project, asset and folder rows a
test created are deleted again at teardown.
"""

import json
import re
from io import BytesIO
from pathlib import Path
from typing import Callable
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import event
from sqlmodel import Session, select

import asset_file_service
import asset_service
import audit
import bundle_service
import db
import library_scan
import main
import project_service
import settings_service
from db import engine
from migrations import run_migrations
from models import Asset, AssetFile, AuditEvent, Folder, Project, ProjectAsset

REQUEST_ID_HEADER = "X-Request-ID"
STL_BYTES = b"solid cube\nendsolid cube\n"
# ISO-8601 UTC at microsecond precision, the format migration 007 stores.
ISO_MICROSECONDS = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}\+00:00$")

# --- infrastructure ---------------------------------------------------------


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point storage at a temp root, restore the template and undo every row made."""
    storage = tmp_path / "storage"
    (storage / "thumbs").mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(db, "THUMBS", storage / "thumbs")
    # main binds THUMBS at import time and its serializer builds the thumb URL.
    monkeypatch.setattr(main, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(asset_file_service, "STORAGE", storage)
    # The drift route measures the project's group tree from `bundle_service.STORAGE`
    # on every read (Mf-9ooc), so the temp root has to be the one it walks.
    monkeypatch.setattr(bundle_service, "STORAGE", storage)
    # The schema is created by the app lifespan; a single-file run needs it first.
    run_migrations(engine)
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


def auth_header(client: TestClient) -> dict:
    """Bearer token, or empty when the app is running with auth disabled."""
    health = client.get("/health").json()
    if not health.get("auth_required"):
        return {}
    token = client.post("/login", json={"username": "admin", "password": "super-secret"}).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def unique(prefix: str) -> str:
    """A name no other test row can collide with (the project index is NOCASE)."""
    return f"{prefix}-{uuid4().hex}"


def create_project(client: TestClient, headers: dict, name: str | None = None, **fields) -> dict:
    response = client.post("/projects", json={"name": name or unique("project"), **fields}, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def upload(client: TestClient, headers: dict, name: str, folder_id: str | None = None) -> dict:
    """Upload one model and return its AssetOut body."""
    data = {"folder_id": folder_id} if folder_id else {}
    response = client.post("/upload", files={"file": (name, STL_BYTES, "model/stl")}, data=data, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def create_folder(client: TestClient, headers: dict, name: str) -> dict:
    response = client.post("/folders", json={"name": name, "tags": [], "parent_id": None}, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def add_members(client: TestClient, headers: dict, project_id: str, asset_ids: list[str]) -> dict:
    response = client.post(f"/project/{project_id}/assets", json={"asset_ids": asset_ids}, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def remove_members(client: TestClient, headers: dict, project_id: str, asset_ids: list[str]) -> dict:
    # The only DELETE route with a JSON body: send it explicitly.
    response = client.request("DELETE", f"/project/{project_id}/assets", json={"asset_ids": asset_ids}, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def project_listing(client: TestClient, headers: dict) -> dict[str, dict]:
    response = client.get("/projects", headers=headers)
    assert response.status_code == 200, response.text
    return {project["id"]: project for project in response.json()}


def project_asset_ids(client: TestClient, headers: dict, project_id: str, **params) -> list[str]:
    response = client.get(f"/project/{project_id}/assets", params=params, headers=headers)
    assert response.status_code == 200, response.text
    return [asset["id"] for asset in response.json()]


def library_asset_ids(client: TestClient, headers: dict, **params) -> list[str]:
    response = client.get("/assets", params=params, headers=headers)
    assert response.status_code == 200, response.text
    return [asset["id"] for asset in response.json()]


def library_tags(client: TestClient, headers: dict, **params) -> list[str]:
    response = client.get("/tags", params=params, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def events_for(request_id: str) -> list[AuditEvent]:
    with Session(engine) as session:
        return list(session.exec(select(AuditEvent).where(AuditEvent.request_id == request_id)))


def project_asset_rows(project_id: str) -> list[ProjectAsset]:
    with Session(engine) as session:
        return list(session.exec(select(ProjectAsset).where(ProjectAsset.project_id == project_id)))


def png_bytes() -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (2, 2), (30, 120, 200)).save(buffer, "PNG")
    return buffer.getvalue()


def write_file(path: Path, payload: bytes = STL_BYTES) -> None:
    """One file on disk under the temp storage root, as a rescan would find it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)


def scan() -> None:
    """Register every file on disk, exactly as the live box does."""
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors


def registered_asset_id(storage_path: str) -> str:
    """The id of the registered row for one storage path, read from the DB, never guessed."""
    with Session(engine) as session:
        return session.exec(select(Asset).where(Asset.storage_path == storage_path)).one().id


def registered_rows_under(prefix: str) -> list[tuple[str, str]]:
    """``(asset id, storage path)`` for every registered asset under ``prefix``."""
    with Session(engine) as session:
        rows = session.exec(
            select(Asset.id, Asset.storage_path)
            .where(Asset.storage_path.startswith(prefix))
            .order_by(Asset.storage_path, Asset.id)
        )
        return [(row[0], row[1]) for row in rows]


def set_bundle_marker(project_id: str, marker: dict) -> None:
    """Write the reserved ``_bundle`` object the create door would have written."""
    project_service.set_project_metadata_marker(project_id, {"_bundle": marker})


def bundle_drift(client: TestClient, headers: dict, project_id: str) -> dict:
    """Read the drift route and return its body."""
    response = client.get(f"/project/{project_id}/bundle-drift", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def statements_for(call: Callable[[], None]) -> int:
    """Every SQL statement one call runs, counted on ``before_cursor_execute``."""
    statements: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany) -> None:
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        call()
    finally:
        event.remove(engine, "before_cursor_execute", record)
    return len(statements)


# --- POST /projects ---------------------------------------------------------


def test_create_project_returns_the_row_without_the_internal_columns() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.post("/projects", json={"name": "  Chess Set  ", "description": "a set"}, headers=headers)

        assert response.status_code == 201, response.text
        body = response.json()
        assert body["name"] == "Chess Set", "the name is trimmed"
        assert body["description"] == "a set"
        assert body["origin"] == "own"
        assert body["asset_count"] == 0
        assert body["cover_asset_id"] is None
        assert body["cover_thumb_url"] is None
        assert body["creator"] is None
        assert body["source_url"] is None
        assert body["licence"] is None
        assert body["licence_url"] is None
        assert "owner_id" not in body, "owner_id is not exposed"
        assert body["metadata_json"] == {}, "the parsed print settings default to an empty object"
        assert body["total_size"] == 0
        assert ISO_MICROSECONDS.match(body["created_at"]), body["created_at"]
        assert body["created_at"] == body["updated_at"], "a fresh project has one timestamp"


def test_create_project_rejects_a_name_that_differs_only_by_case() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        create_project(client, headers, name="PLA Parts")

        response = client.post("/projects", json={"name": "pla parts"}, headers=headers)

        assert response.status_code == 409, response.text
        assert response.json()["detail"] == "Project name already exists"


@pytest.mark.parametrize("name", ["", "   ", "\t\n"])
def test_create_project_rejects_a_blank_name(name: str) -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.post("/projects", json={"name": name}, headers=headers)

        assert response.status_code == 400, response.text
        assert response.json()["detail"] == "name is required"


def test_create_project_rejects_an_unknown_cover_asset() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.post("/projects", json={"name": unique("cover"), "cover_asset_id": uuid4().hex}, headers=headers)

        assert response.status_code == 404, response.text
        assert response.json()["detail"] == "Asset not found"
        assert project_listing(client, headers) == {}, "the failed create must not leave a row"


def test_create_project_rejects_an_unknown_field() -> None:
    """`extra="forbid"` on ProjectIn: a misspelled field is a 422, not a no-op."""
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.post("/projects", json={"name": unique("typo"), "licence_type": "CC-BY"}, headers=headers)

        assert response.status_code == 422, response.text
        assert project_listing(client, headers) == {}, "the rejected create must not leave a row"


def test_create_project_persists_the_provenance_fields() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        fields = {
            "creator": "someone",
            "source_url": "https://www.printables.com/model/1-thing",
            "licence": "CC-BY-4.0",
            "licence_url": "https://creativecommons.org/licenses/by/4.0/",
            "origin": "imported",
        }

        response = client.post("/projects", json={"name": unique("imported"), **fields}, headers=headers)

        assert response.status_code == 201, response.text
        body = response.json()
        for field, value in fields.items():
            assert body[field] == value, field
        listed = project_listing(client, headers)[body["id"]]
        for field, value in fields.items():
            assert listed[field] == value, f"{field} survives a fresh read"


@pytest.mark.parametrize("origin", ["own", "imported"])
def test_create_project_accepts_each_origin(origin: str) -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.post("/projects", json={"name": unique(f"origin-{origin}"), "origin": origin}, headers=headers)

        assert response.status_code == 201, response.text
        assert response.json()["origin"] == origin


@pytest.mark.parametrize("origin", ["borrowed", "", "OWN"])
def test_create_project_rejects_an_unknown_origin(origin: str) -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.post("/projects", json={"name": unique("origin-bad"), "origin": origin}, headers=headers)

        assert response.status_code == 422, response.text
        assert project_listing(client, headers) == {}, "the rejected create must not leave a row"


# --- GET /projects ---------------------------------------------------------


def test_list_projects_reports_the_member_count() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        empty = create_project(client, headers)
        one = create_project(client, headers)
        many = create_project(client, headers)
        first = upload(client, headers, "alpha.stl")
        second = upload(client, headers, "beta.stl")
        third = upload(client, headers, "gamma.stl")
        add_members(client, headers, one["id"], [first["id"]])
        add_members(client, headers, many["id"], [first["id"], second["id"], third["id"]])

        listing = project_listing(client, headers)

        assert listing[empty["id"]]["asset_count"] == 0
        assert listing[one["id"]]["asset_count"] == 1
        assert listing[many["id"]]["asset_count"] == 3


def test_project_total_size_sums_the_member_sizes() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        empty = create_project(client, headers)
        project = create_project(client, headers)
        members = [upload(client, headers, f"sized-{name}.stl") for name in ("alpha", "beta")]
        outsider = upload(client, headers, "outsider.stl")
        add_members(client, headers, project["id"], [asset["id"] for asset in members])

        listing = project_listing(client, headers)

        expected = sum(asset["size"] for asset in members)
        assert expected > 0
        assert listing[project["id"]]["total_size"] == expected
        assert listing[empty["id"]]["total_size"] == 0, "an empty project sums to zero, not NULL"
        assert listing[project["id"]]["total_size"] != outsider["size"], "non-members do not count"


def test_project_metadata_json_is_parsed_from_the_row() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        settings = {"filament": "PLA", "layer_height": 0.2, "infill": 15}
        # The import marker (`{"_files": "user-supplied"}`) is the only writer of
        # metadata_json so far; the column is written directly here to pin the
        # parser on a populated row that did not come from an import.
        with Session(engine) as session:
            row = session.get(Project, project["id"])
            assert row is not None
            row.metadata_json = json.dumps(settings)
            session.add(row)
            session.commit()

        listed = project_listing(client, headers)[project["id"]]

        assert listed["metadata_json"] == settings


def test_import_metadata_marker_survives_the_project_listing() -> None:
    """The gate marker is how a gated import says "attach the files yourself"."""
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        with Session(engine) as session:
            row = session.get(Project, project["id"])
            assert row is not None
            row.metadata_json = json.dumps({"filament": "PLA"})
            session.add(row)
            session.commit()

        project_service.set_project_metadata_marker(project["id"], {"_files": "user-supplied"})

        listed = project_listing(client, headers)[project["id"]]
        assert listed["metadata_json"] == {"filament": "PLA", "_files": "user-supplied"}


@pytest.mark.parametrize("raw", ["", "not-json", "[1, 2]", "null"])
def test_malformed_project_metadata_json_reads_as_an_empty_object(raw: str) -> None:
    """Anything that is not a JSON object is `{}`: the panel must never see a list."""
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        with Session(engine) as session:
            row = session.get(Project, project["id"])
            assert row is not None
            row.metadata_json = raw
            session.add(row)
            session.commit()

        listed = project_listing(client, headers)[project["id"]]

        assert listed["metadata_json"] == {}, raw


def test_list_projects_orders_names_case_insensitively() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        later = create_project(client, headers, name=f"banana-{uuid4().hex}")
        earlier = create_project(client, headers, name=f"Apple-{uuid4().hex}")

        response = client.get("/projects", headers=headers)

        assert response.status_code == 200, response.text
        ids = [project["id"] for project in response.json()]
        assert ids.index(earlier["id"]) < ids.index(later["id"]), ids


def test_list_projects_is_one_statement_for_many_projects() -> None:
    """The N+1 requirement: both aggregates and the cover version are one query.

    The member count, the summed size and the cover thumbnail version all come
    out of the same statement, so listing N projects costs one round trip and
    the cover costs no second one either.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "member.stl")
        for name in ("alpha", "beta", "gamma", "delta"):
            project = create_project(client, headers, name=f"{name}-{uuid4().hex}")
            add_members(client, headers, project["id"], [asset["id"]])

        statements: list[str] = []

        def record(_conn, _cursor, statement, _parameters, _context, _executemany) -> None:
            statements.append(statement)

        event.listen(engine, "before_cursor_execute", record)
        try:
            response = client.get("/projects", headers=headers)
        finally:
            event.remove(engine, "before_cursor_execute", record)

        assert response.status_code == 200, response.text
        assert len(response.json()) >= 4
        project_statements = [statement for statement in statements if "FROM project" in statement]
        assert len(project_statements) == 1, statements
        # A bare `FROM asset` would be a second round trip for the cover; both
        # `JOIN asset` and `JOIN asset AS cover` live in the one statement.
        assert not [statement for statement in statements if re.search(r"\bFROM\s+asset\b", statement)], statements
        # Both aggregates live in that one statement, not behind a second query
        # per project (which would be an N+1 for the size as well as the count).
        assert "count(project_asset.asset_id)" in project_statements[0].lower(), project_statements[0]
        assert "sum(asset.size)" in project_statements[0].lower(), project_statements[0]


def test_list_projects_starts_empty() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.get("/projects", headers=headers)

        assert response.status_code == 200
        assert response.json() == [], "a leaked project from another test would mean teardown broke"


def test_cover_thumb_url_is_versioned_only_once_the_thumbnail_exists() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "covered.stl")
        project = create_project(client, headers, cover_asset_id=asset["id"])

        assert project["cover_thumb_url"] is None, "no generated thumbnail yet"

        generated = client.post(
            f"/asset/{asset['id']}/thumbnail-generated",
            files={"file": ("thumb.png", png_bytes(), "image/png")},
            headers=headers,
        )
        assert generated.status_code == 200, generated.text

        listed = project_listing(client, headers)[project["id"]]
        assert re.fullmatch(rf"/thumb/{asset['id']}\.jpg\?v=\d+", listed["cover_thumb_url"] or ""), listed


def test_patch_response_carries_the_cover_thumb_version() -> None:
    """A PATCH serializes inside the session, so it must read the same version.

    Nothing regenerates the thumbnail between the two PATCHes, so the token has
    to be stable - not freshly invented by a stat() of the file.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "patched-cover.stl")
        project = create_project(client, headers, cover_asset_id=asset["id"])
        generated = client.post(
            f"/asset/{asset['id']}/thumbnail-generated",
            files={"file": ("thumb.png", png_bytes(), "image/png")},
            headers=headers,
        )
        assert generated.status_code == 200, generated.text

        first = client.patch(f"/project/{project['id']}", json={"description": "one"}, headers=headers)
        second = client.patch(f"/project/{project['id']}", json={"description": "two"}, headers=headers)

        assert first.status_code == 200, first.text
        assert second.status_code == 200, second.text
        pattern = rf"/thumb/{asset['id']}\.jpg\?v=\d+"
        assert re.fullmatch(pattern, first.json()["cover_thumb_url"] or ""), first.json()
        assert second.json()["cover_thumb_url"] == first.json()["cover_thumb_url"], (first.json(), second.json())


# --- GET /project/{project_id}/assets ---------------------------------------


def test_project_assets_have_the_same_shape_as_get_assets() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        asset = upload(client, headers, "shaped.stl")
        add_members(client, headers, project["id"], [asset["id"]])

        response = client.get(f"/project/{project['id']}/assets", headers=headers)
        listed = {row["id"]: row for row in client.get("/assets", headers=headers).json()}

        assert response.status_code == 200, response.text
        assert response.json() == [listed[asset["id"]]], "one AssetOut, byte for byte identical to /assets"


def test_project_assets_page_like_get_assets() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        members = [upload(client, headers, f"{name}.stl") for name in ("alpha", "beta", "gamma")]
        add_members(client, headers, project["id"], [asset["id"] for asset in members])

        first = client.get(f"/project/{project['id']}/assets", params={"limit": 2}, headers=headers)
        assets_page = client.get("/assets", params={"limit": 2}, headers=headers)
        second = client.get(f"/project/{project['id']}/assets", params={"limit": 2, "offset": 2}, headers=headers)

        assert first.status_code == 200, first.text
        assert [row["id"] for row in first.json()] == [row["id"] for row in assets_page.json()]
        assert first.headers["X-Has-More"] == "true"
        assert first.headers["X-Next-Offset"] == "2"
        assert len(second.json()) == 1
        assert second.headers["X-Has-More"] == "false"
        assert second.headers["X-Next-Offset"] == "3"


def test_project_assets_send_no_pagination_header_without_a_limit() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        asset = upload(client, headers, "unlimited.stl")
        add_members(client, headers, project["id"], [asset["id"]])

        response = client.get(f"/project/{project['id']}/assets", headers=headers)

        assert response.status_code == 200, response.text
        assert "X-Has-More" not in response.headers
        assert "X-Next-Offset" not in response.headers


def test_project_assets_filter_by_q_and_tags() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        tagged = upload(client, headers, "tagged.stl")
        other = upload(client, headers, "other.stl")
        add_members(client, headers, project["id"], [tagged["id"], other["id"]])
        response = client.post(f"/asset/{tagged['id']}/tags", json={"tags": ["metal"]}, headers=headers)
        assert response.status_code == 200, response.text

        by_q = project_asset_ids(client, headers, project["id"], q="tagged")
        by_tags = project_asset_ids(client, headers, project["id"], tags="metal")
        miss = project_asset_ids(client, headers, project["id"], tags="nope")

        assert by_q == [tagged["id"]]
        assert by_tags == [tagged["id"]]
        assert miss == []


def test_not_in_project_filter_returns_only_assets_in_no_project() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        prefix = unique("pile")
        first = create_project(client, headers)
        second = create_project(client, headers)
        # Membership counts 0, 1 and 2: only the count matters, not which projects.
        in_no_project = upload(client, headers, f"{prefix}-zero.stl")
        in_one_project = upload(client, headers, f"{prefix}-one.stl")
        in_two_projects = upload(client, headers, f"{prefix}-two.stl")
        add_members(client, headers, first["id"], [in_one_project["id"], in_two_projects["id"]])
        add_members(client, headers, second["id"], [in_two_projects["id"]])

        plain = library_asset_ids(client, headers, q=prefix)
        unassigned_only = library_asset_ids(client, headers, q=prefix, not_in_project="true")

        assert set(plain) == {
            in_no_project["id"],
            in_one_project["id"],
            in_two_projects["id"],
        }, "the default listing is unchanged"
        assert unassigned_only == [in_no_project["id"]], "exactly the complement of membership"


def test_not_in_project_filter_excludes_an_asset_in_two_projects() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        prefix = unique("shared")
        first = create_project(client, headers)
        second = create_project(client, headers)
        unassigned = upload(client, headers, f"{prefix}-zero.stl")
        shared = upload(client, headers, f"{prefix}-two.stl")
        add_members(client, headers, first["id"], [shared["id"]])
        add_members(client, headers, second["id"], [shared["id"]])

        plain = library_asset_ids(client, headers, q=prefix)
        unassigned_only = library_asset_ids(client, headers, q=prefix, not_in_project="true")

        assert set(plain) == {unassigned["id"], shared["id"]}
        assert shared["id"] not in unassigned_only, "membership in any project is enough to be excluded"
        assert unassigned_only == [unassigned["id"]]


def test_not_in_project_filter_pages_like_get_assets() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        prefix = unique("paged")
        for name in ("alpha", "beta", "gamma"):
            upload(client, headers, f"{prefix}-{name}.stl")

        first = client.get("/assets", params={"q": prefix, "not_in_project": "true", "limit": 2}, headers=headers)

        assert first.status_code == 200, first.text
        assert len(first.json()) == 2
        assert first.headers["X-Has-More"] == "true"
        assert first.headers["X-Next-Offset"] == "2"


def test_deleting_a_project_member_moves_it_back_into_the_unassigned_pile() -> None:
    # The seam between Mf-cea1's trash-backed single delete and Mf-o4vi's filter.
    with TestClient(main.app) as client:
        headers = auth_header(client)
        prefix = unique("seam")
        project = create_project(client, headers)
        member = upload(client, headers, f"{prefix}-member.stl")
        survivor = upload(client, headers, f"{prefix}-survivor.stl")
        add_members(client, headers, project["id"], [member["id"]])

        response = client.delete(f"/asset/{member['id']}?confirm_name={member['filename']}", headers=headers)

        assert response.status_code == 200, response.text
        assert project_listing(client, headers)[project["id"]]["asset_count"] == 0
        assert project_asset_ids(client, headers, project["id"]) == []
        assert project_asset_rows(project["id"]) == [], "the membership row went with the asset"
        unassigned_only = library_asset_ids(client, headers, q=prefix, not_in_project="true")
        assert unassigned_only == [survivor["id"]], "only the surviving asset is left unassigned"


def test_tags_scope_to_the_open_project() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        prefix = unique("colour")
        project_a = create_project(client, headers)
        project_b = create_project(client, headers)
        red = unique("red")
        blue = unique("blue")
        green = unique("green")
        in_a = upload(client, headers, f"{prefix}-a.stl")
        in_b = upload(client, headers, f"{prefix}-b.stl")
        unassigned = upload(client, headers, f"{prefix}-c.stl")
        for asset, tag in ((in_a, red), (in_b, blue), (unassigned, green)):
            response = client.post(f"/asset/{asset['id']}/tags", json={"tags": [tag]}, headers=headers)
            assert response.status_code == 200, response.text
        add_members(client, headers, project_a["id"], [in_a["id"]])
        add_members(client, headers, project_b["id"], [in_b["id"]])

        scoped = library_tags(client, headers, project_id=project_a["id"])
        unscoped = library_tags(client, headers, q=prefix)

        assert scoped == [red]
        assert set(unscoped) == {red, blue, green}, "without the scope all three tags are visible"


def test_tags_not_in_project_filter_matches_the_unassigned_pile() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        prefix = unique("loose")
        project = create_project(client, headers)
        member_tag = unique("joined")
        unassigned_tag = unique("alone")
        member = upload(client, headers, f"{prefix}-member.stl")
        unassigned = upload(client, headers, f"{prefix}-loose.stl")
        for asset, tag in ((member, member_tag), (unassigned, unassigned_tag)):
            response = client.post(f"/asset/{asset['id']}/tags", json={"tags": [tag]}, headers=headers)
            assert response.status_code == 200, response.text
        add_members(client, headers, project["id"], [member["id"]])

        found = library_tags(client, headers, q=prefix, not_in_project="true")

        assert unassigned_tag in found
        assert member_tag not in found


def test_tags_404_for_an_unknown_project() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.get("/tags", params={"project_id": uuid4().hex}, headers=headers)

        assert response.status_code == 404, response.text
        assert response.json()["detail"] == "Project not found"


def test_tags_project_scope_composes_with_the_folder_scope() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        prefix = unique("bench")
        project = create_project(client, headers)
        shelf = create_folder(client, headers, unique("Shelf"))
        member_tag = unique("member")
        stranger_tag = unique("stranger")
        member = upload(client, headers, f"{prefix}-member.stl", shelf["id"])
        stranger = upload(client, headers, f"{prefix}-stranger.stl", shelf["id"])
        for asset, tag in ((member, member_tag), (stranger, stranger_tag)):
            response = client.post(f"/asset/{asset['id']}/tags", json={"tags": [tag]}, headers=headers)
            assert response.status_code == 200, response.text
        add_members(client, headers, project["id"], [member["id"]])

        found = library_tags(client, headers, project_id=project["id"], folder_id=shelf["id"])

        assert found == [member_tag], "the project and folder scopes are ANDed"


def test_project_assets_span_folders() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        shelf = create_folder(client, headers, unique("Shelf"))
        bench = create_folder(client, headers, unique("Bench"))
        in_shelf = upload(client, headers, "shelf.stl", shelf["id"])
        in_bench = upload(client, headers, "bench.stl", bench["id"])
        add_members(client, headers, project["id"], [in_shelf["id"], in_bench["id"]])

        ids = project_asset_ids(client, headers, project["id"])

        assert set(ids) == {in_shelf["id"], in_bench["id"]}, "membership, not folder, decides the listing"


def test_project_assets_404_for_an_unknown_project() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.get(f"/project/{uuid4().hex}/assets", headers=headers)

        assert response.status_code == 404, response.text
        assert response.json()["detail"] == "Project not found"


# --- PATCH /project/{project_id} --------------------------------------------


def test_patch_renames_a_project() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers, name="Before")

        response = client.patch(f"/project/{project['id']}", json={"name": "  After  "}, headers=headers)

        assert response.status_code == 200, response.text
        assert response.json()["name"] == "After"
        assert project_listing(client, headers)[project["id"]]["name"] == "After"


def test_patch_sets_and_clears_description_and_cover() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "coverable.stl")
        project = create_project(client, headers)

        described = client.patch(
            f"/project/{project['id']}",
            json={"description": "notes", "cover_asset_id": asset["id"]},
            headers=headers,
        )
        assert described.status_code == 200, described.text
        assert described.json()["description"] == "notes"
        assert described.json()["cover_asset_id"] == asset["id"]

        cleared = client.patch(
            f"/project/{project['id']}",
            json={"description": None, "cover_asset_id": None},
            headers=headers,
        )

        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["description"] is None, "an explicit null clears the column"
        assert cleared.json()["cover_asset_id"] is None, "an explicit null clears the column"


def test_patch_rejects_an_empty_body() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)

        response = client.patch(f"/project/{project['id']}", json={}, headers=headers)

        assert response.status_code == 422, response.text


def test_patch_rejects_an_unknown_key() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)

        response = client.patch(f"/project/{project['id']}", json={"owner_id": "someone"}, headers=headers)

        assert response.status_code == 422, response.text


@pytest.mark.parametrize("field", ["creator", "source_url", "licence", "licence_url"])
def test_patch_sets_and_explicitly_clears_a_provenance_field(field: str) -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)

        set_response = client.patch(f"/project/{project['id']}", json={field: "value"}, headers=headers)
        assert set_response.status_code == 200, set_response.text
        assert set_response.json()[field] == "value"

        # An explicit null clears it: the field is present in the body, so an
        # absent field and a cleared field cannot be confused.
        clear_response = client.patch(f"/project/{project['id']}", json={field: None}, headers=headers)

        assert clear_response.status_code == 200, clear_response.text
        assert clear_response.json()[field] is None


def test_patch_404_for_an_unknown_project() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.patch(f"/project/{uuid4().hex}", json={"name": unique("nothing")}, headers=headers)

        assert response.status_code == 404, response.text
        assert response.json()["detail"] == "Project not found"


def test_patch_409_for_a_duplicate_name() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        taken = create_project(client, headers, name="Taken")
        project = create_project(client, headers)

        response = client.patch(f"/project/{project['id']}", json={"name": taken["name"].lower()}, headers=headers)

        assert response.status_code == 409, response.text
        assert response.json()["detail"] == "Project name already exists"


def test_patch_404_for_an_unknown_cover() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)

        response = client.patch(f"/project/{project['id']}", json={"cover_asset_id": uuid4().hex}, headers=headers)

        assert response.status_code == 404, response.text
        assert response.json()["detail"] == "Asset not found"
        assert project_listing(client, headers)[project["id"]]["cover_asset_id"] is None


def test_patch_bumps_updated_at_and_keeps_created_at() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)

        response = client.patch(f"/project/{project['id']}", json={"description": "later"}, headers=headers)

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["created_at"] == project["created_at"]
        assert body["updated_at"] != project["updated_at"]
        assert body["updated_at"] > project["updated_at"], "ISO-8601 UTC sorts lexicographically"


def test_a_description_only_patch_writes_no_audit_row() -> None:
    """Rename-only emission, pinned by counting the rows for one request id."""
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        request_id = f"project-describe-{uuid4().hex}"

        response = client.patch(
            f"/project/{project['id']}",
            json={"description": "only metadata"},
            headers={**headers, REQUEST_ID_HEADER: request_id},
        )

        assert response.status_code == 200, response.text
        assert response.headers[REQUEST_ID_HEADER] == request_id
        assert events_for(request_id) == [], "a metadata-only PATCH is not a rename"


# --- DELETE /project/{project_id} -------------------------------------------


def test_delete_project_removes_its_rows_and_leaves_every_byte_alone() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        keep = upload(client, headers, "keep.stl")
        supporting = client.post(
            f"/asset/{keep['id']}/files",
            files={"file": ("notes.txt", b"notes\n", "text/plain")},
            headers=headers,
        )
        assert supporting.status_code == 200, supporting.text
        add_members(client, headers, project["id"], [keep["id"]])
        with Session(engine) as session:
            asset = session.get(Asset, keep["id"])
            path = asset_service.managed_asset_path(asset)
            file_rows_before = {row.id for row in session.exec(select(AssetFile).where(AssetFile.asset_id == keep["id"]))}
        bytes_before = path.read_bytes()
        assert bytes_before and path.exists()

        response = client.delete(f"/project/{project['id']}", headers=headers)

        assert response.status_code == 200, response.text
        assert response.json() == {"ok": True}
        with Session(engine) as session:
            assert session.get(Project, project["id"]) is None
            assert list(session.exec(select(ProjectAsset).where(ProjectAsset.project_id == project["id"]))) == []
            assert session.get(Asset, keep["id"]) is not None, "the asset row survives its project"
            file_rows_after = {row.id for row in session.exec(select(AssetFile).where(AssetFile.asset_id == keep["id"]))}
        assert file_rows_after == file_rows_before
        assert path.exists(), "no byte on disk may be deleted with a project"
        assert path.read_bytes() == bytes_before


def test_delete_project_404_for_an_unknown_project() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)

        response = client.delete(f"/project/{uuid4().hex}", headers=headers)

        assert response.status_code == 404, response.text
        assert response.json()["detail"] == "Project not found"


# --- POST /project/{project_id}/assets --------------------------------------


def test_add_project_assets_is_idempotent() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        asset = upload(client, headers, "twice.stl")

        first = add_members(client, headers, project["id"], [asset["id"]])
        second = add_members(client, headers, project["id"], [asset["id"]])

        assert first == {"added": [asset["id"]], "skipped": [], "failed": []}
        assert second == {"added": [], "skipped": [asset["id"]], "failed": []}
        assert len(project_asset_rows(project["id"])) == 1, "no duplicate join row"


def test_add_project_assets_reports_unknown_ids_per_id() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        first = upload(client, headers, "one.stl")
        second = upload(client, headers, "two.stl")
        missing = uuid4().hex

        response = client.post(
            f"/project/{project['id']}/assets",
            json={"asset_ids": [first["id"], missing, second["id"]]},
            headers=headers,
        )

        assert response.status_code == 200, "a partial success is a 200"
        assert response.json() == {
            "added": [first["id"], second["id"]],
            "skipped": [],
            "failed": [{"id": missing, "code": "not_found", "status": 404, "error": "Asset not found"}],
        }
        assert set(project_asset_ids(client, headers, project["id"])) == {first["id"], second["id"]}


def test_add_project_assets_requires_asset_ids() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)

        response = client.post(f"/project/{project['id']}/assets", json={"asset_ids": []}, headers=headers)

        assert response.status_code == 400, response.text
        assert response.json()["detail"] == "asset_ids is required"


def test_add_project_assets_404_for_an_unknown_project() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "orphan.stl")

        response = client.post(f"/project/{uuid4().hex}/assets", json={"asset_ids": [asset["id"]]}, headers=headers)

        assert response.status_code == 404, response.text
        assert response.json()["detail"] == "Project not found"


def test_one_asset_can_belong_to_two_projects() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        first = create_project(client, headers)
        second = create_project(client, headers)
        shared = upload(client, headers, "shared.stl")

        add_members(client, headers, first["id"], [shared["id"]])
        add_members(client, headers, second["id"], [shared["id"]])

        listing = project_listing(client, headers)
        assert listing[first["id"]]["asset_count"] == 1
        assert listing[second["id"]]["asset_count"] == 1
        assert project_asset_ids(client, headers, first["id"]) == [shared["id"]]
        assert project_asset_ids(client, headers, second["id"]) == [shared["id"]]


# --- DELETE /project/{project_id}/assets ------------------------------------


def test_remove_project_assets_removes_the_memberships_only() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        kept = upload(client, headers, "kept.stl")
        removed = upload(client, headers, "removed.stl")
        add_members(client, headers, project["id"], [kept["id"], removed["id"]])
        with Session(engine) as session:
            asset = session.get(Asset, removed["id"])
            path = asset_service.managed_asset_path(asset)
        assert path.exists()

        response = client.request(
            "DELETE",
            f"/project/{project['id']}/assets",
            json={"asset_ids": [removed["id"]]},
            headers=headers,
        )

        assert response.status_code == 200, response.text
        assert response.json() == {"removed": [removed["id"]], "skipped": [], "failed": []}
        assert project_asset_ids(client, headers, project["id"]) == [kept["id"]]
        with Session(engine) as session:
            assert session.get(Asset, removed["id"]) is not None, "membership is not deletion"
        assert path.exists() and path.read_bytes() == STL_BYTES


def test_remove_project_assets_skips_non_members() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        stranger = upload(client, headers, "stranger.stl")

        response = client.request(
            "DELETE",
            f"/project/{project['id']}/assets",
            json={"asset_ids": [stranger["id"]]},
            headers=headers,
        )

        assert response.status_code == 200, response.text
        assert response.json() == {"removed": [], "skipped": [stranger["id"]], "failed": []}


def test_remove_project_assets_reports_unknown_ids_per_id() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        member = upload(client, headers, "member.stl")
        add_members(client, headers, project["id"], [member["id"]])
        missing = uuid4().hex

        response = client.request(
            "DELETE",
            f"/project/{project['id']}/assets",
            json={"asset_ids": [member["id"], missing]},
            headers=headers,
        )

        assert response.status_code == 200, "the valid removal still applies"
        assert response.json() == {
            "removed": [member["id"]],
            "skipped": [],
            "failed": [{"id": missing, "code": "not_found", "status": 404, "error": "Asset not found"}],
        }
        assert project_asset_rows(project["id"]) == []


def test_remove_project_assets_requires_asset_ids() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)

        response = client.request("DELETE", f"/project/{project['id']}/assets", json={"asset_ids": []}, headers=headers)

        assert response.status_code == 400, response.text
        assert response.json()["detail"] == "asset_ids is required"


def test_remove_project_assets_404_for_an_unknown_project() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        asset = upload(client, headers, "lonely.stl")

        response = client.request(
            "DELETE",
            f"/project/{uuid4().hex}/assets",
            json={"asset_ids": [asset["id"]]},
            headers=headers,
        )

        assert response.status_code == 404, response.text
        assert response.json()["detail"] == "Project not found"


def test_remove_project_assets_is_idempotent() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        asset = upload(client, headers, "once.stl")
        add_members(client, headers, project["id"], [asset["id"]])

        first = remove_members(client, headers, project["id"], [asset["id"]])
        second = remove_members(client, headers, project["id"], [asset["id"]])

        assert first == {"removed": [asset["id"]], "skipped": [], "failed": []}
        assert second == {"removed": [], "skipped": [asset["id"]], "failed": []}


# --- batched membership edits -----------------------------------------------


def test_a_membership_edit_larger_than_one_query_batch_loses_no_member(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Both membership doors read their known ids in batches; no chunk may be lost.

    `add_assets` and `remove_assets` resolve every id through `_known_asset_ids`,
    which reads `project_service.MEMBER_QUERY_BATCH` ids per statement because
    SQLite caps how many host variables one may bind. The constant is pinned to 4
    on the module - not on a local import - so eleven real ids in one request span
    three chunks however the constant is later tuned.

    Mutations this catches: the original inline unbounded `Asset.id.in_(ids)` in
    either door, and a helper that returned only the first chunk's rows - that one
    would drop the last chunk's members, the three beside the bogus id, into
    `failed` instead of adding them. Only the bogus id may fail, and it must fail
    per id without aborting the members beside it.
    """
    monkeypatch.setattr(project_service, "MEMBER_QUERY_BATCH", 4)
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers)
        ids = [upload(client, headers, f"batched-{uuid4().hex}.stl")["id"] for _ in range(11)]
        bogus = uuid4().hex

        # The bogus id rides in the last chunk (members 9-11 plus it), so a chunk
        # that went missing shows up as those members failing too.
        addition = add_members(client, headers, project["id"], [*ids, bogus])

        assert addition["added"] == ids, "every member past the first chunk was added, in request order"
        assert addition["skipped"] == []
        assert addition["failed"] == [{"id": bogus, "code": "not_found", "status": 404, "error": "Asset not found"}]
        assert len(project_asset_rows(project["id"])) == 11, "eleven join rows across three chunks"

        removal = remove_members(client, headers, project["id"], ids)

        assert removal == {"removed": ids, "skipped": [], "failed": []}
        assert project_asset_rows(project["id"]) == [], "the removal chunks took every membership"
        with Session(engine) as session:
            assert all(session.get(Asset, asset_id) is not None for asset_id in ids), (
                "a membership edit never deletes an asset row"
            )
        assert set(ids) <= set(library_asset_ids(client, headers)), "the assets are still in the library"


# --- the cover reference ----------------------------------------------------


def test_a_cover_needs_no_membership_and_survives_membership_removal() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        cover = upload(client, headers, "cover.stl")
        project = create_project(client, headers, cover_asset_id=cover["id"])

        assert project["asset_count"] == 0, "a cover is not a membership"

        add_members(client, headers, project["id"], [cover["id"]])
        remove_members(client, headers, project["id"], [cover["id"]])

        listed = project_listing(client, headers)[project["id"]]
        assert listed["cover_asset_id"] == cover["id"], "removing the membership leaves the cover alone"
        assert listed["asset_count"] == 0


def test_deleting_the_cover_asset_clears_the_cover_and_the_membership() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        cover = upload(client, headers, "doomed-cover.stl")
        project = create_project(client, headers, cover_asset_id=cover["id"])
        add_members(client, headers, project["id"], [cover["id"]])

        response = client.delete(
            f"/asset/{cover['id']}", params={"confirm_name": cover["filename"]}, headers=headers
        )

        assert response.status_code == 200, response.text
        with Session(engine) as session:
            row = session.get(Project, project["id"])
            assert row is not None
            assert row.cover_asset_id is None, "ON DELETE SET NULL reaches the cover"
            assert list(session.exec(select(ProjectAsset).where(ProjectAsset.project_id == project["id"]))) == []
        assert project_listing(client, headers)[project["id"]]["cover_asset_id"] is None


# --- audit rows -------------------------------------------------------------


def test_a_rename_writes_project_rename_with_from_and_to() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers, name="Old Name")
        request_id = f"project-rename-{uuid4().hex}"

        response = client.patch(
            f"/project/{project['id']}",
            json={"name": "New Name"},
            headers={**headers, REQUEST_ID_HEADER: request_id},
        )

        assert response.status_code == 200, response.text
        rows = events_for(request_id)
        assert [row.action for row in rows] == [audit.PROJECT_RENAME]
        assert rows[0].target == project["id"]
        assert json.loads(rows[0].detail_json) == {"from": "Old Name", "to": "New Name"}


def test_a_delete_writes_project_delete_with_the_name() -> None:
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers, name=unique("Doomed"))
        request_id = f"project-delete-{uuid4().hex}"

        response = client.delete(f"/project/{project['id']}", headers={**headers, REQUEST_ID_HEADER: request_id})

        assert response.status_code == 200, response.text
        rows = events_for(request_id)
        assert [row.action for row in rows] == [audit.PROJECT_DELETE]
        assert rows[0].target == project["id"]
        assert json.loads(rows[0].detail_json) == {"name": project["name"]}


# --- bundle drift (Mf-8i04) ------------------------------------------------


def test_a_grown_bundle_folder_reports_the_parts_that_are_not_in_the_project(isolated_storage: Path) -> None:
    """AC-1: a folder that grew after its project existed names exactly the new parts.

    Two models are scanned, the project holds both, and its ``_bundle`` marker
    names ``import/Alpha``; then a third model is written by hand and rescanned,
    and it is a registered, unattached row. The route answers ``known`` with that
    one id - and ``count`` IS the id list's length, so the number and the
    ``POST /project/{id}/assets`` action cannot disagree. Adding exactly those ids
    clears both.

    Mutation: return the registered set without subtracting membership and the
    grown read answers 3 while the clearing assertion reds.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        folder = isolated_storage / "import" / "Alpha"
        write_file(folder / "part-a.stl")
        write_file(folder / "part-b.stl")
        scan()
        project = create_project(client, headers, unique("Grown bundle"))
        members = [registered_asset_id("import/Alpha/part-a.stl"), registered_asset_id("import/Alpha/part-b.stl")]
        add_members(client, headers, project["id"], members)
        set_bundle_marker(project["id"], {"key": "import/Alpha", "rel_dir": "import/Alpha"})

        assert bundle_drift(client, headers, project["id"]) == {
            "state": "known",
            "count": 0,
            "asset_ids": [],
            # Both parts sit directly in the walk root, so the engine declares no
            # group and the project's two held models are the root's own.
            "root": "import/Alpha",
            "groups": [],
            "root_members": 2,
            "truncated": False,
        }

        write_file(folder / "part-c.stl")
        scan()
        new_id = registered_asset_id("import/Alpha/part-c.stl")

        grown = bundle_drift(client, headers, project["id"])

        assert grown == {
            "state": "known",
            "count": 1,
            "asset_ids": [new_id],
            "root": "import/Alpha",
            "groups": [],
            "root_members": 2,
            "truncated": False,
        }
        assert grown["count"] == len(grown["asset_ids"]), "the count and the action are one set"

        added = add_members(client, headers, project["id"], grown["asset_ids"])

        assert added == {"added": [new_id], "skipped": [], "failed": []}
        assert bundle_drift(client, headers, project["id"]) == {
            "state": "known",
            "count": 0,
            "asset_ids": [],
            "root": "import/Alpha",
            "groups": [],
            "root_members": 3,
            "truncated": False,
        }
        # The plan's cost, measured: the caller's auth lookup, the project
        # row and one prefix read - nothing per part, nothing per project
        # beyond the two the route needs.
        assert statements_for(lambda: bundle_drift(client, headers, project["id"])) == 3


def test_a_fresh_bundle_project_has_nothing_to_report(isolated_storage: Path) -> None:
    """AC-4: creation is the honest zero, so nothing prompts on a fresh project.

    The measured compound shape at a smaller size: two editions, each with two
    part folders, and every part folder holds two models PLUS the ``cover.jpg``
    and ``notes.txt`` a create never attaches. Every model is a member and every
    support file is registered and unattached, so the naive all-asset difference
    reads 8 while the route answers ``known``/0 - the honest zero that renders no
    notice at all.

    Mutation: count every registered asset and the route answers 8, prompting on
    support files the create door never attaches.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        root = isolated_storage / "import" / "Compound"
        for edition in ("Edition One", "Edition Two"):
            for part in ("Part 0", "Part 1"):
                part_dir = root / edition / part
                write_file(part_dir / "model-a.stl")
                write_file(part_dir / "model-b.stl")
                write_file(part_dir / "cover.jpg", b"j" * 40)
                write_file(part_dir / "notes.txt", b"n" * 40)
        scan()
        registered = registered_rows_under("import/Compound/")
        model_ids = [
            asset_id
            for asset_id, path in registered
            if path.lower().endswith(".stl")
        ]
        assert len(registered) == 16, "eight models and eight support files are registered"
        assert len(model_ids) == 8

        project = create_project(client, headers, unique("Fresh compound"))
        add_members(client, headers, project["id"], model_ids)
        set_bundle_marker(
            project["id"],
            {
                "key": "import/Compound",
                "rel_dir": "import/Compound",
                "detector": "compound-bundle",
                "shape": "compound",
                "groups": [
                    {"name": "Edition One", "model_count": 4, "included": True, "attached": 4},
                    {"name": "Edition Two", "model_count": 4, "included": True, "attached": 4},
                ],
            },
        )

        members = set(project_asset_ids(client, headers, project["id"]))
        naive = [path for asset_id, path in registered if asset_id not in members]

        # The over-count the ticket measured: every support file the create door
        # never attaches reads as drift under the naive difference (26 against 0
        # on the owner's tree; 8 == the model count here).
        assert len(naive) == 8 == len(model_ids)
        assert not any(path.endswith(".stl") for path in naive)

        assert bundle_drift(client, headers, project["id"]) == {
            "state": "known",
            "count": 0,
            "asset_ids": [],
            "root": "import/Compound",
            # The nested tree the marker's flat six-key list never carried, from
            # disk: two editions, each holding two parts, `models` the engine's
            # subtree count and `members` this project's subtree count (each
            # edition reports the two parts it contains; it holds none of its own).
            "groups": [
                {
                    "name": "Edition One",
                    "path": "Edition One",
                    "models": 4,
                    "members": 4,
                    "foreign": False,
                    "separable": False,
                    "truncated": False,
                    "children": [
                        {
                            "name": "Part 0",
                            "path": "Edition One/Part 0",
                            "models": 2,
                            "members": 2,
                            "foreign": False,
                            "separable": False,
                            "truncated": False,
                            "children": [],
                        },
                        {
                            "name": "Part 1",
                            "path": "Edition One/Part 1",
                            "models": 2,
                            "members": 2,
                            "foreign": False,
                            "separable": False,
                            "truncated": False,
                            "children": [],
                        },
                    ],
                },
                {
                    "name": "Edition Two",
                    "path": "Edition Two",
                    "models": 4,
                    "members": 4,
                    "foreign": False,
                    "separable": False,
                    "truncated": False,
                    "children": [
                        {
                            "name": "Part 0",
                            "path": "Edition Two/Part 0",
                            "models": 2,
                            "members": 2,
                            "foreign": False,
                            "separable": False,
                            "truncated": False,
                            "children": [],
                        },
                        {
                            "name": "Part 1",
                            "path": "Edition Two/Part 1",
                            "models": 2,
                            "members": 2,
                            "foreign": False,
                            "separable": False,
                            "truncated": False,
                            "children": [],
                        },
                    ],
                },
            ],
            "root_members": 0,
            "truncated": False,
        }


def test_a_hand_made_project_reports_no_drift_question() -> None:
    """AC-6: no marker means no question - and no question is not the answer zero.

    A project a human typed in carries ``metadata_json {}``; the route answers
    ``not_applicable`` with a null count, so the client renders nothing and never
    asks a bundle it has no record of.

    Mutation: map the no-marker case to ``known``/0 and the not_applicable
    assertion reds.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers, unique("Hand made"))

        assert project["metadata_json"] == {}

        assert bundle_drift(client, headers, project["id"]) == {
            "state": "not_applicable",
            "count": None,
            "asset_ids": [],
            # No marker means no layout either: `root` is null and nothing is
            # fabricated to fill the shape.
            "root": None,
            "groups": [],
            "root_members": 0,
            "truncated": False,
        }
        # The honest-zero-of-another-kind: no marker means the route never builds
        # a prefix, so it runs the caller's auth lookup and the project row and
        # nothing else. Mutation: fall through to the prefix read and this is 3.
        assert statements_for(lambda: bundle_drift(client, headers, project["id"])) == 2


def test_a_zip_identity_marker_reports_unknown_rather_than_zero() -> None:
    """AC-2: a ``zip-project:`` identity with no ``rel_dir`` is unknown, never a false zero.

    The zip-project door writes ``key = "zip-project:<canonical url>"`` and may
    legitimately record no ``rel_dir`` (a mixed-root, flat or one-part
    selection). There is no path to prefix-query, so a zero would be a claim the
    server cannot support.

    Mutation: prefix-query the identity key and the route answers ``known``/0 -
    silently reporting "nothing new" for a folder it never looked at.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers, unique("Zip identity"))
        set_bundle_marker(
            project["id"],
            {
                "key": "zip-project:https://example.invalid/thing",
                "source": "zip-project-import",
                "rel_dir": None,
            },
        )

        assert bundle_drift(client, headers, project["id"]) == {
            "state": "unknown",
            "count": None,
            "asset_ids": [],
            "root": None,
            "groups": [],
            "root_members": 0,
            "truncated": False,
        }
        # `unknown` must cost the same as `not_applicable`: the identity key is
        # never prefix-queried, so there is no third statement to run.
        assert statements_for(lambda: bundle_drift(client, headers, project["id"])) == 2


def test_a_renamed_bundle_folder_takes_the_markers_root_with_it(isolated_storage: Path) -> None:
    """A folder rename rewrites the marker's ``rel_dir``, so the read stays honest at the new root.

    End to end: two parts are registered under ``import/Alpha`` and held by a
    fresh project whose marker names that root, so the read is ``known``/0;
    ``PATCH /folder/{id}`` renames the folder to ``AlphaTwo`` (the folder door
    moves the bytes and rewrites the folder/asset rows) and a rescan finds the
    parts at the new path. The marker must have followed the move: the route
    answers ``known``/0 at ``import/AlphaTwo`` with both held models as root
    members, and the old prefix holds no row.

    This test used to pin the opposite (``unknown`` after a rename) because
    nothing rewrote ``rel_dir``; the never-a-false-zero half now lives in the
    hand-written stale-marker tests below, where a marker that genuinely names a
    directory nothing is registered under must still answer the en dash rather
    than a zero.

    Mutation: drop the marker rewrite from the folder door and this read answers
    ``unknown``/``null`` with no root.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        folder = isolated_storage / "import" / "Alpha"
        write_file(folder / "part-a.stl")
        write_file(folder / "part-b.stl")
        scan()
        project = create_project(client, headers, unique("Renamed bundle"))
        members = [registered_asset_id("import/Alpha/part-a.stl"), registered_asset_id("import/Alpha/part-b.stl")]
        add_members(client, headers, project["id"], members)
        set_bundle_marker(project["id"], {"key": "import/Alpha", "rel_dir": "import/Alpha"})

        assert bundle_drift(client, headers, project["id"]) == {
            "state": "known",
            "count": 0,
            "asset_ids": [],
            "root": "import/Alpha",
            "groups": [],
            "root_members": 2,
            "truncated": False,
        }

        with Session(engine) as session:
            folder_row = session.exec(select(Folder).where(Folder.storage_path == "import/Alpha")).one()
        # `FolderIn.parent_id` defaults to None and `move_folder` reparents on it,
        # so the rename sends the row's own parent (as the folder panel does) to
        # keep the folder under `import/`.
        renamed = client.patch(
            f"/folder/{folder_row.id}",
            json={"name": "AlphaTwo", "parent_id": folder_row.parent_id},
            headers=headers,
        )
        assert renamed.status_code == 200, renamed.text
        scan()

        carried = bundle_drift(client, headers, project["id"])

        assert carried == {
            "state": "known",
            "count": 0,
            "asset_ids": [],
            "root": "import/AlphaTwo",
            "groups": [],
            "root_members": 2,
            "truncated": False,
        }
        assert registered_rows_under("import/AlphaTwo/"), "the parts moved with the folder"
        assert registered_rows_under("import/Alpha/") == [], "nothing is registered under the old prefix"
        # A healthy read costs the caller's auth lookup, the project row and one
        # prefix SELECT - the rename carried the marker, so no heal query runs.
        assert statements_for(lambda: bundle_drift(client, headers, project["id"])) == 3


def test_a_hand_written_stale_root_heals_from_the_projects_own_members(isolated_storage: Path) -> None:
    """A marker naming a stale root heals ON READ from the project's own member directories.

    Two parts are registered under ``Thingiverse/Alpha`` and held by a project
    whose hand-written marker names ``import/Alpha`` (a path nothing is
    registered under). The parent moved and the folder's name did not, so the
    recorded root's leaf is the evidence: ``Thingiverse/Alpha`` is the one
    candidate that covers every member, and the read is ``known``/0 there with
    both held models as root members. The healing read costs exactly five
    statements: the caller's auth lookup, the project row, the prefix SELECT at
    the stale root, the membership SELECT the heal needs, and the prefix SELECT
    at the healed root.

    The server did NOT rewrite the marker: a GET writes nothing, so
    ``metadata_json`` and its ``_bundle`` are byte-identical after the read.

    Mutation: drop the reroot hook and this answers ``unknown``/``null``; rewrite
    the marker on GET and the byte-identical assertion reds.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        folder = isolated_storage / "Thingiverse" / "Alpha"
        write_file(folder / "part-a.stl")
        write_file(folder / "part-b.stl")
        scan()
        project = create_project(client, headers, unique("Hand written stale"))
        members = [registered_asset_id("Thingiverse/Alpha/part-a.stl"), registered_asset_id("Thingiverse/Alpha/part-b.stl")]
        add_members(client, headers, project["id"], members)
        set_bundle_marker(project["id"], {"key": "import/Alpha", "rel_dir": "import/Alpha"})
        with Session(engine) as session:
            metadata_before = session.get(Project, project["id"]).metadata_json

        healed = bundle_drift(client, headers, project["id"])

        assert healed == {
            "state": "known",
            "count": 0,
            "asset_ids": [],
            "root": "Thingiverse/Alpha",
            "groups": [],
            "root_members": 2,
            "truncated": False,
        }
        assert statements_for(lambda: bundle_drift(client, headers, project["id"])) == 5
        with Session(engine) as session:
            metadata_after = session.get(Project, project["id"]).metadata_json
        assert metadata_after == metadata_before, "a GET writes nothing"
        assert json.loads(metadata_after)["_bundle"]["rel_dir"] == "import/Alpha", (
            "the stale marker stays stale on the server; only the read heals"
        )


def test_a_stale_root_with_no_candidate_answers_unknown_rather_than_a_false_zero(isolated_storage: Path) -> None:
    """A stale root whose leaf matches no member directory stays ``unknown``, never ``0``.

    The same two held parts sit under ``import/AlphaTwo``, but the marker names
    ``import/Gone``. No candidate covers the members, so the route answers
    ``unknown`` with a null count and an empty tree. The cost is four statements
    - the caller's auth lookup, the project row, the prefix SELECT at the stale
    root, and the membership SELECT the heal paid before giving up - and there is
    no prefix SELECT at a root the heal never found.

    Mutation: fall back to the recorded root (or to any single member directory)
    and the route answers ``known``/0 for a folder it never measured.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        folder = isolated_storage / "import" / "AlphaTwo"
        write_file(folder / "part-a.stl")
        write_file(folder / "part-b.stl")
        scan()
        project = create_project(client, headers, unique("No candidate"))
        members = [registered_asset_id("import/AlphaTwo/part-a.stl"), registered_asset_id("import/AlphaTwo/part-b.stl")]
        add_members(client, headers, project["id"], members)
        set_bundle_marker(project["id"], {"key": "import/Gone", "rel_dir": "import/Gone"})

        assert bundle_drift(client, headers, project["id"]) == {
            "state": "unknown",
            "count": None,
            "asset_ids": [],
            "root": None,
            "groups": [],
            "root_members": 0,
            "truncated": False,
        }
        assert statements_for(lambda: bundle_drift(client, headers, project["id"])) == 4


def test_two_same_named_candidate_folders_keep_the_en_dash(isolated_storage: Path) -> None:
    """Two same-named candidate folders are ambiguous, so the accepted answer is the en dash.

    The project's members are split across ``Makers/One/Box`` and
    ``Makers/Two/Box`` while the marker names a third stale root with the leaf
    ``Box``. Two candidates match that leaf, and neither covers every member, so
    the route must NOT pick one: ``unknown``/``null`` is the accepted cost of the
    strict one-candidate rule.

    Mutation: accept the first same-named candidate and one folder's tree is
    served for a project that also holds files in the other.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        write_file(isolated_storage / "Makers" / "One" / "Box" / "part-a.stl")
        write_file(isolated_storage / "Makers" / "Two" / "Box" / "part-b.stl")
        scan()
        project = create_project(client, headers, unique("Two candidates"))
        members = [
            registered_asset_id("Makers/One/Box/part-a.stl"),
            registered_asset_id("Makers/Two/Box/part-b.stl"),
        ]
        add_members(client, headers, project["id"], members)
        set_bundle_marker(project["id"], {"key": "import/Box", "rel_dir": "import/Box"})

        assert bundle_drift(client, headers, project["id"]) == {
            "state": "unknown",
            "count": None,
            "asset_ids": [],
            "root": None,
            "groups": [],
            "root_members": 0,
            "truncated": False,
        }
        # Two candidates still pay the membership SELECT the heal needs before it
        # gives up: auth, project, the stale prefix, the membership read.
        assert statements_for(lambda: bundle_drift(client, headers, project["id"])) == 4


def test_a_member_held_from_outside_the_candidate_keeps_the_en_dash(isolated_storage: Path) -> None:
    """One member outside the only candidate disqualifies it, so the en dash is kept.

    Two parts sit under ``Thingiverse/Alpha`` (the one member directory whose
    segment equals the stale marker root ``import/Alpha``'s leaf), but a third
    held model lives under ``import/Elsewhere``. The candidate cannot cover
    EVERY member, so the route answers ``unknown``/``null`` rather than
    attributing the outsider to a folder it never lived in.

    Mutation: relax "covers every member" to "covers most" and the project's tree
    silently hides the member held elsewhere.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        write_file(isolated_storage / "Thingiverse" / "Alpha" / "part-a.stl")
        write_file(isolated_storage / "Thingiverse" / "Alpha" / "part-b.stl")
        write_file(isolated_storage / "import" / "Elsewhere" / "stray.stl")
        scan()
        project = create_project(client, headers, unique("Outside candidate"))
        members = [
            registered_asset_id("Thingiverse/Alpha/part-a.stl"),
            registered_asset_id("Thingiverse/Alpha/part-b.stl"),
            registered_asset_id("import/Elsewhere/stray.stl"),
        ]
        add_members(client, headers, project["id"], members)
        set_bundle_marker(project["id"], {"key": "import/Alpha", "rel_dir": "import/Alpha"})

        assert bundle_drift(client, headers, project["id"]) == {
            "state": "unknown",
            "count": None,
            "asset_ids": [],
            "root": None,
            "groups": [],
            "root_members": 0,
            "truncated": False,
        }
        # The membership SELECT is paid before the candidate is rejected: the heal
        # is asked and answers nothing, so the en dash costs four statements, not a
        # guessed root or a healthy three.
        assert statements_for(lambda: bundle_drift(client, headers, project["id"])) == 4
