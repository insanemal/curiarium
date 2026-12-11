"""Migration 21 gives each archive row its own reader identity and member counts.

The point of the append is that existing rows are NOT backfilled: `doc_reader_version`
starts at 0, `backend` stays NULL and `counts_json` is `'{}'`, so every archive read
before this build is stale-under-v2 exactly once and is re-peeked by the first pass.
The test applies the ledger to 20, inserts a pre-021 row, then applies 21 and checks
the row kept its old fields with the new columns at their defaults.
"""

from pathlib import Path

import pytest
from sqlalchemy import create_engine

from migrations import MIGRATIONS, applied_migrations, run_migrations

NEW_COLUMNS = {"doc_reader_version", "backend", "counts_json"}


@pytest.fixture()
def database(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'migration-021.db'}")
    yield engine
    engine.dispose()


def _before_021():
    return [migration for migration in MIGRATIONS if migration.version <= 20]


def _columns(conn) -> set[str]:
    return {str(row[1]) for row in conn.exec_driver_sql("PRAGMA table_info(curator_archive)")}


def _insert_pre_021_row(conn) -> None:
    conn.exec_driver_sql(
        "INSERT INTO curator_archive "
        "(path, row_path, ext, size, mtime_ns, central_directory_digest, "
        " docs_json, skipped_json, read_at, seconds, peekable) "
        "VALUES ('Drop/one.zip', 'Drop', '.zip', 123, 456, 'digest', "
        " '[]', '{}', '2026-01-01T00:00:00+00:00', 0.5, 1)"
    )


def test_migration_021_adds_the_three_columns_to_curator_archive(database) -> None:
    """The schema version moves to 21 and the column set gains the three names.

    Mutation: create the columns on a fresh table only and an upgraded database keeps
    writing a mixed row's `.7z` evidence into its `.zip`'s single docs blob.
    """
    # 21 is no longer the tail (Mf-im8f appended 22), so the ledger is asked for the
    # migration BY VERSION rather than by position - which is what "apply up to 21"
    # always meant.
    migration = next(item for item in MIGRATIONS if item.version == 21)
    assert migration.name == "archive_reader"

    assert run_migrations(database, migrations=_before_021()) == 20
    with database.begin() as conn:
        assert not _columns(conn) & NEW_COLUMNS
        _insert_pre_021_row(conn)

    assert run_migrations(database, migrations=[item for item in MIGRATIONS if item.version <= 21]) == 21
    with database.connect() as conn:
        assert NEW_COLUMNS <= _columns(conn)


def test_migration_021_does_not_backfill_an_existing_row(database) -> None:
    """The pre-existing row keeps its old fields and takes the new columns' defaults.

    Mutation: backfill `doc_reader_version = 2` and every archive claims a reader it
    never met, so the upgrade's re-peek set is empty and `.7z`/`.rar` evidence stays
    forever missing.
    """
    run_migrations(database, migrations=_before_021())
    with database.begin() as conn:
        _insert_pre_021_row(conn)

    run_migrations(database)

    with database.connect() as conn:
        row = conn.exec_driver_sql(
            "SELECT path, row_path, ext, docs_json, read_at, doc_reader_version, backend, "
            "counts_json FROM curator_archive WHERE path = 'Drop/one.zip'"
        ).one()
    assert row[0] == "Drop/one.zip"
    assert row[1] == "Drop"
    assert row[2] == ".zip"
    assert row[3] == "[]"
    assert row[4] == "2026-01-01T00:00:00+00:00"
    assert row[5] == 0, "an existing row is stale-under-v2, not stamped by the migration"
    assert row[6] is None, "a backend nobody probed is NULL, never guessed"
    assert row[7] == "{}", "no member counts were carried by the pre-021 table"


def test_migration_021_is_idempotent(database) -> None:
    """Re-applying 21 is a no-op, like 004-020: the ledger skips it and PRAGMA does too."""
    up_to_21 = [item for item in MIGRATIONS if item.version <= 21]
    assert run_migrations(database, migrations=up_to_21) == 21
    before = applied_migrations(database)
    assert run_migrations(database, migrations=up_to_21) == 21
    assert applied_migrations(database) == before
    with database.connect() as conn:
        assert NEW_COLUMNS <= _columns(conn)
