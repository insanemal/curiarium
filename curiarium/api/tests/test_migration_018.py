"""Migration 018 repairs the `.3dm` mime lie already written into the ledger.

018 is DB-only, append-only and a DATA repair: it adds no table and changes no
column, it rewrites `asset.mime` and `assetfile.mime` from the exact stdlib lie
(`text/vnd.in3d.3dml`) to `application/octet-stream` on rows whose filename is a
`.3dm`. `file_utils.MIMETYPE_OVERRIDES` corrected how the value is COMPUTED from
6.11.0 onward; a column already stored is not recomputed by any scan, because
`library_scan` writes `mime` once and a re-scan never rewrites it.

The tests pin the ledger (version AND name, which `run_migrations` refuses to
mismatch) and the four properties a later change could quietly break:

* a v17 database with the five-row matrix repairs exactly the two rows that
  carry the lie, per table, and leaves the other three alone;
* re-applying 018 is a no-op at BOTH layers - `run_migrations` skips an applied
  version, and the guarded `UPDATE` matches nothing - and it reports 0/0;
* the repaired row serves `application/octet-stream` on the real `/file/` route,
  so the user-visible bug (a Rhino binary framed as text/plain in this origin)
  is actually gone;
* a v16 database reaches the end of the ledger in one boot (018 runs after
  017, and 019 after it).

Later migrations may be appended, so the version assertions scope themselves the
way `test_migration_017.py` does - there is deliberately no
`MIGRATIONS[-1].version == 18` pin.
"""

from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlmodel import Session, select

import asset_file_service
import asset_service
import db
import library_scan
import main
from db import engine
from migrations import (
    MIGRATIONS,
    Migration,
    _migration_018_repair_3dm_mime,
    applied_migrations,
    run_migrations,
)
from models import Asset

SHIPPED_LEDGER = {
    1: "initial_schema",
    2: "nested_folders_and_mount_sources",
    3: "asset_metadata_and_bundles",
    4: "folder_identity_and_reference_flags",
    5: "users_and_sessions",
    6: "audit_log",
    7: "projects",
    8: "import_run_history",
    9: "asset_file_order",
    10: "oidc_identities",
    11: "session_rotation_history",
    12: "mfa_totp",
    13: "asset_thumb_version",
    14: "asset_attribution",
    15: "operations_core",
    16: "move_ledger",
    17: "drop_import_run_history",
}

WRONG_MIME = "text/vnd.in3d.3dml"
HONEST_MIME = "application/octet-stream"

# Realistic Rhino bytes: a binary header plus every byte value, so no reader can
# mistake it for text.
RHINO_BYTES = b"3D Geometry File Format 8\0" + bytes(range(64))

# The 5-row matrix, as the after-row-sets each table must hold. Row 2 proves
# `lower()` on BOTH sides; row 3 is the honest value (`untouched`); row 4 proves
# the filename guard; row 5 proves a better answer is not clobbered.
EXPECTED_ASSET_ROWS = {
    ("asset-1", "part.3dm", HONEST_MIME),
    ("asset-2", "SCENE.3DM", HONEST_MIME),
    ("asset-3", "part.3dm", HONEST_MIME),
    ("asset-4", "part.stl", WRONG_MIME),
    ("asset-5", "part.3dm", "model/vnd.rhino"),
}

EXPECTED_ASSETFILE_ROWS = {
    ("file-1", "part.3dm", HONEST_MIME),
    ("file-2", "SCENE.3DM", HONEST_MIME),
    ("file-3", "part.3dm", HONEST_MIME),
    ("file-4", "part.stl", WRONG_MIME),
    ("file-5", "part.3dm", "model/vnd.rhino"),
}


# --- infrastructure ---------------------------------------------------------


def sqlite_engine(path: Path) -> Engine:
    database_engine = create_engine(f"sqlite:///{path}", connect_args={"check_same_thread": False})

    @event.listens_for(database_engine, "connect")
    def _enable_foreign_keys(dbapi_connection, _connection_record):
        # Same per-connection pragma the API engine installs in `db.py`.
        dbapi_connection.execute("PRAGMA foreign_keys=ON")

    return database_engine


def make_v17_engine(path: Path) -> Engine:
    database_engine = sqlite_engine(path)
    assert run_migrations(database_engine, MIGRATIONS[:17]) == 17
    return database_engine


def migration_018() -> Migration:
    return next(migration for migration in MIGRATIONS if migration.version == 18)


# --- fixtures and helpers for the route test --------------------------------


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
    token = client.post("/login", json={"username": "admin", "password": "super-secret"}).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def seed_asset(storage: Path, filename: str, mime: str, payload: bytes) -> Asset:
    """One asset row plus its bytes under the temp storage root."""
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


# --- row helpers ------------------------------------------------------------


def insert_asset(conn, asset_id: str, filename: str, mime: str) -> None:
    """One `asset` row with every NOT NULL column 001/003 created."""
    conn.exec_driver_sql(
        "INSERT INTO asset(id, filename, mime, size, storage_path) VALUES (?, ?, ?, ?, ?)",
        (asset_id, filename, mime, 1, f"assets/{asset_id}"),
    )


def insert_assetfile(conn, file_id: str, asset_id: str, filename: str, mime: str) -> None:
    """One `assetfile` row; `asset_id` references the asset with the same index."""
    conn.exec_driver_sql(
        "INSERT INTO assetfile(id, asset_id, filename, mime, size, role, storage_path) "
        "VALUES (?, ?, ?, ?, 1, 'supporting', ?)",
        (file_id, asset_id, filename, mime, f"bundles/{asset_id}/{file_id}"),
    )


def seed_mime_matrix(database_engine: Engine) -> None:
    """The 5-row matrix, identical in `asset` and `assetfile`."""
    with database_engine.begin() as conn:
        insert_asset(conn, "asset-1", "part.3dm", WRONG_MIME)
        insert_asset(conn, "asset-2", "SCENE.3DM", "TEXT/VND.IN3D.3DML")
        insert_asset(conn, "asset-3", "part.3dm", HONEST_MIME)
        insert_asset(conn, "asset-4", "part.stl", WRONG_MIME)
        insert_asset(conn, "asset-5", "part.3dm", "model/vnd.rhino")
        insert_assetfile(conn, "file-1", "asset-1", "part.3dm", WRONG_MIME)
        insert_assetfile(conn, "file-2", "asset-2", "SCENE.3DM", "TEXT/VND.IN3D.3DML")
        insert_assetfile(conn, "file-3", "asset-3", "part.3dm", HONEST_MIME)
        insert_assetfile(conn, "file-4", "asset-4", "part.stl", WRONG_MIME)
        insert_assetfile(conn, "file-5", "asset-5", "part.3dm", "model/vnd.rhino")


def mime_rows(database_engine: Engine, table: str) -> list[tuple[str, str, str]]:
    """Every `(id, filename, mime)` the table holds, in id order."""
    with database_engine.connect() as conn:
        rows = conn.exec_driver_sql(f"SELECT id, filename, mime FROM {table} ORDER BY id").fetchall()
    return [(str(row[0]), str(row[1]), str(row[2])) for row in rows]


# --- the migration -----------------------------------------------------------


def test_a_v17_database_repairs_the_wrong_3dm_mime(tmp_path: Path) -> None:
    database_engine = make_v17_engine(tmp_path / "upgrade.db")
    seed_mime_matrix(database_engine)

    # The lie is what the v17 rows actually hold before the repair.
    assert ("asset-1", "part.3dm", WRONG_MIME) in mime_rows(database_engine, "asset")
    assert ("file-1", "part.3dm", WRONG_MIME) in mime_rows(database_engine, "assetfile")

    assert run_migrations(database_engine) == MIGRATIONS[-1].version
    assert migration_018().name == "repair_3dm_mime"
    # Version AND name: `(18, "repair_3dm_mime")` is the pair `run_migrations`
    # compares on a re-run.
    expected_ledger = {**SHIPPED_LEDGER, 18: "repair_3dm_mime"}
    ledger = applied_migrations(database_engine)
    assert {version: ledger[version] for version in expected_ledger} == expected_ledger

    # Exact after-row-sets, never a count: the untouched rows are as important
    # as the repaired ones.
    assert set(mime_rows(database_engine, "asset")) == EXPECTED_ASSET_ROWS
    assert set(mime_rows(database_engine, "assetfile")) == EXPECTED_ASSETFILE_ROWS


def test_re_applying_018_is_a_no_op_at_both_layers(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    database_engine = make_v17_engine(tmp_path / "reapply.db")
    seed_mime_matrix(database_engine)
    capsys.readouterr()  # drop the output of building the v17 database

    assert run_migrations(database_engine) == MIGRATIONS[-1].version
    first_asset_rows = mime_rows(database_engine, "asset")
    first_assetfile_rows = mime_rows(database_engine, "assetfile")
    assert set(first_asset_rows) == EXPECTED_ASSET_ROWS
    assert set(first_assetfile_rows) == EXPECTED_ASSETFILE_ROWS

    # Layer one: `run_migrations` sees 18 (and 19) recorded and applies nothing.
    applied_before = applied_migrations(database_engine)
    capsys.readouterr()  # drop the output of the run that applied 18 and 19
    assert run_migrations(database_engine) == MIGRATIONS[-1].version
    assert applied_migrations(database_engine) == applied_before
    assert "[migration-" not in capsys.readouterr().out

    # Layer two: the guarded set-to-constant UPDATE matches no row on a second
    # pass, and says so.
    with database_engine.begin() as conn:
        _migration_018_repair_3dm_mime(conn)
    assert (
        "[migration-018] repaired 0 asset and 0 assetfile .3dm mime value(s)"
        in capsys.readouterr().out
    )

    assert mime_rows(database_engine, "asset") == first_asset_rows
    assert mime_rows(database_engine, "assetfile") == first_assetfile_rows


def test_the_repaired_row_serves_octet_stream(
    client: TestClient, headers: dict[str, str], isolated_storage: Path
) -> None:
    """The user-visible bug, on the real route: a Rhino binary framed as text."""
    asset = seed_asset(isolated_storage, "part.3dm", WRONG_MIME, RHINO_BYTES)

    before_download = client.get(file_url(asset, "part.3dm"), headers=headers)
    before_inline = client.get(file_url(asset, "part.3dm", inline=True), headers=headers)

    assert before_download.status_code == 200, before_download.text
    # Starlette appends `; charset=utf-8` to a `text/*` type; the TYPE is what
    # must equal the row's declared lie.
    assert before_download.headers["content-type"].startswith(WRONG_MIME)
    assert content_disposition(before_download).startswith("attachment")

    assert before_inline.status_code == 200, before_inline.text
    assert before_inline.headers["content-type"] == "text/plain; charset=utf-8"
    assert content_disposition(before_inline).startswith("inline")
    assert before_inline.headers["content-security-policy"] == "sandbox"

    # The fixture's `run_migrations` already applied 18, so this call simulates
    # the row-level effect of the migration on a row seeded after it ran - the
    # same bounded, guarded UPDATE, on this one row.
    with engine.begin() as conn:
        _migration_018_repair_3dm_mime(conn)

    after_download = client.get(file_url(asset, "part.3dm"), headers=headers)
    after_inline = client.get(file_url(asset, "part.3dm", inline=True), headers=headers)

    assert after_download.status_code == 200, after_download.text
    assert after_download.headers["content-type"] == HONEST_MIME
    assert content_disposition(after_download).startswith("attachment")

    assert after_inline.status_code == 200, after_inline.text
    assert after_inline.headers["content-type"] == HONEST_MIME
    # octet-stream is not in the browser allow-list, so the inline REQUEST is
    # answered with an attachment - and the frame never sees a text rendering.
    assert content_disposition(after_inline).startswith("attachment")
    assert "content-security-policy" not in after_inline.headers
    assert after_inline.headers["x-content-type-options"] == "nosniff"


def test_a_v16_database_reaches_the_ledger_end_in_one_boot(tmp_path: Path) -> None:
    database_engine = sqlite_engine(tmp_path / "boot.db")
    assert run_migrations(database_engine, MIGRATIONS[:16]) == 16

    with database_engine.begin() as conn:
        insert_asset(conn, "asset-1", "part.3dm", WRONG_MIME)
        insert_assetfile(conn, "file-1", "asset-1", "part.3dm", WRONG_MIME)

    # 18 runs after 17 in the same boot, and repairs what 17 left in place; 19
    # then appends the project systems column after it.
    assert run_migrations(database_engine) == MIGRATIONS[-1].version
    assert mime_rows(database_engine, "asset") == [("asset-1", "part.3dm", HONEST_MIME)]
    assert mime_rows(database_engine, "assetfile") == [("file-1", "part.3dm", HONEST_MIME)]
