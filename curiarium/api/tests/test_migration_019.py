"""Migration 019 adds the project's SYSTEM list: a JSON array TEXT column.

019 is DB-only, append-only and additive: it adds `project.systems_json` with a
`NOT NULL DEFAULT '[]'` and touches no other column. A project's systems
(DragonLock, OpenForge, ...) are catalogue compatibility metadata, multi-valued
and separate from `metadata_json`, which documents itself as the print-settings
object and carries the `_bundle` marker.

The tests pin the properties a later edit could quietly break:

* a v18 database gains the column and a pre-019 project row reads `[]`, the
  honest "no system claimed";
* re-applying 019 is a no-op at BOTH layers - `run_migrations` skips the applied
  version, and `_add_column` is `PRAGMA`-guarded - so the column shape cannot
  drift on a boot that sees the ledger already recorded;
* the ledger pair is `(19, "project_systems")` and the versions are contiguous
  1..19, the append-only rule of ADR 0002.

Later migrations may be appended, so the version assertions read the ledger
rather than pinning 19 as a constant where they can.
"""

from pathlib import Path

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine

from migrations import (
    MIGRATIONS,
    _migration_019_project_systems,
    applied_migrations,
    run_migrations,
)

# --- infrastructure ---------------------------------------------------------


def sqlite_engine(path: Path) -> Engine:
    database_engine = create_engine(f"sqlite:///{path}", connect_args={"check_same_thread": False})

    @event.listens_for(database_engine, "connect")
    def _enable_foreign_keys(dbapi_connection, _connection_record):
        # Same per-connection pragma the API engine installs in `db.py`.
        dbapi_connection.execute("PRAGMA foreign_keys=ON")

    return database_engine


def make_v18_engine(path: Path) -> Engine:
    """The plan's schema-18 fixture: every migration before 019, no 019."""
    database_engine = sqlite_engine(path)
    assert run_migrations(database_engine, MIGRATIONS[:18]) == 18
    return database_engine


def table_columns(database_engine: Engine, table: str) -> set[str]:
    with database_engine.connect() as conn:
        rows = conn.exec_driver_sql(f"PRAGMA table_info({table})").fetchall()
    return {str(row[1]) for row in rows}


def table_info(database_engine: Engine, table: str) -> tuple[tuple, ...]:
    """The full `PRAGMA table_info` shape, so a re-apply must match every field."""
    with database_engine.connect() as conn:
        rows = conn.exec_driver_sql(f"PRAGMA table_info({table})").fetchall()
    return tuple(tuple(row) for row in rows)


def column_shape(database_engine: Engine, table: str, column: str) -> tuple:
    for row in table_info(database_engine, table):
        if row[1] == column:
            return row
    raise AssertionError(f"{table}.{column} is missing")


def insert_project(conn, project_id: str, name: str) -> None:
    """One `project` row with every NOT NULL column migration 007 created."""
    conn.exec_driver_sql(
        "INSERT INTO project(id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        (project_id, name, "2026-01-01T00:00:00.000000+00:00", "2026-01-01T00:00:00.000000+00:00"),
    )


# --- the migration -----------------------------------------------------------


def test_a_v18_database_gains_the_systems_column(tmp_path: Path) -> None:
    database_engine = make_v18_engine(tmp_path / "upgrade.db")
    assert "systems_json" not in table_columns(database_engine, "project")

    assert run_migrations(database_engine) == MIGRATIONS[-1].version
    assert applied_migrations(database_engine)[19] == "project_systems"
    assert "systems_json" in table_columns(database_engine, "project")

    shape = column_shape(database_engine, "project", "systems_json")
    assert shape[3] == 1, shape  # notnull
    assert shape[4] == "'[]'", shape  # dflt_value


def test_a_pre_019_project_row_survives_with_an_empty_system_list(tmp_path: Path) -> None:
    database_engine = make_v18_engine(tmp_path / "existing-row.db")
    with database_engine.begin() as conn:
        insert_project(conn, "project-1", "Hand-made project")

    assert run_migrations(database_engine) == MIGRATIONS[-1].version

    with database_engine.connect() as conn:
        row = conn.exec_driver_sql("SELECT systems_json FROM project WHERE id = 'project-1'").fetchone()
    assert row is not None
    assert row[0] == "[]"


def test_re_applying_019_is_a_no_op_at_both_layers(tmp_path: Path) -> None:
    database_engine = make_v18_engine(tmp_path / "reapply.db")
    assert run_migrations(database_engine) == MIGRATIONS[-1].version
    first = table_info(database_engine, "project")

    # Layer one: the ledger sees 19 recorded and applies nothing.
    ledger_before = applied_migrations(database_engine)
    assert run_migrations(database_engine) == MIGRATIONS[-1].version
    assert table_info(database_engine, "project") == first
    assert applied_migrations(database_engine) == ledger_before

    # Layer two: `_add_column` is PRAGMA-guarded, so the helper itself is a no-op
    # over the column it already added and the shape cannot drift.
    with database_engine.begin() as conn:
        _migration_019_project_systems(conn)
    assert table_info(database_engine, "project") == first


def test_the_ledger_carries_019_exactly_once(tmp_path: Path) -> None:
    database_engine = make_v18_engine(tmp_path / "ledger.db")
    assert run_migrations(database_engine) == MIGRATIONS[-1].version
    assert run_migrations(database_engine) == MIGRATIONS[-1].version

    ledger = applied_migrations(database_engine)
    matches = [version for version, name in ledger.items() if name == "project_systems"]
    assert matches == [19]
    assert ledger[19] == "project_systems"


def test_the_ledger_is_contiguous_and_019_is_in_it() -> None:
    versions = [migration.version for migration in MIGRATIONS]
    assert max(versions) == MIGRATIONS[-1].version
    assert versions == list(range(1, MIGRATIONS[-1].version + 1))
    assert next(migration for migration in MIGRATIONS if migration.version == 19).name == "project_systems"
