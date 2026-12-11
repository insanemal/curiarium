"""Migration 20 creates the Curator cache, history and pass checkpoint.

One append at the ledger tail, four tables and their indexes. The test applies the
whole ledger, checks each surface by PRAGMA (not by importing the DDL), and proves
re-applying 020 is a no-op: `run_migrations` skips an applied version and every
statement is `IF NOT EXISTS`.
"""

from pathlib import Path

import pytest
from sqlalchemy import create_engine

from migrations import MIGRATIONS, Migration, applied_migrations, run_migrations

# Migration 21 is a later append (`Mf-s1e4`); this module still tests ONLY the
# ledger through 20, so the version it asserts is the tail AS OF 020.
THROUGH_020: list[Migration] = [m for m in MIGRATIONS if m.version <= 20]

EXPECTED_TABLES = {
    "curator_measure",
    "curator_archive",
    "curator_assessment",
    "curator_pass_state",
}

EXPECTED_COLUMNS = {
    "curator_measure": {
        "path", "facts_json", "options_json", "curator_version", "doc_reader_version",
        "rule_set_stamp", "vocab_revision", "fingerprint", "mtime_ns", "entries",
        "measured_at", "seconds", "source", "decision_json", "decision_digest",
        "decided_at", "changed_from_json", "changed_since_last_pass",
    },
    "curator_archive": {
        "path", "row_path", "ext", "size", "mtime_ns", "central_directory_digest",
        "docs_json", "skipped_json", "read_at", "seconds", "peekable",
    },
    "curator_assessment": {
        "id", "path", "curator_version", "doc_reader_version", "rule_set_stamp",
        "vocab_revision", "fingerprint", "decision_json", "decision_digest",
        "decided_at", "run_id",
    },
    "curator_pass_state": {"scope", "resume_token", "backlog_json", "coverage_json", "updated_at"},
}


@pytest.fixture()
def database(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'migration-020.db'}")
    yield engine
    engine.dispose()


def _tables(engine) -> set[str]:
    with engine.connect() as conn:
        return {
            str(row[0])
            for row in conn.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }


def test_migration_020_appends_four_tables_with_the_columns_the_cache_reads(database) -> None:
    assert THROUGH_020[-1].version == 20
    assert THROUGH_020[-1].name == "curator_cache"

    assert run_migrations(database, migrations=THROUGH_020) == 20
    with database.connect() as conn:
        for table, columns in EXPECTED_COLUMNS.items():
            actual = {str(row[1]) for row in conn.exec_driver_sql(f"PRAGMA table_info({table})")}
            assert actual == columns, (table, actual ^ columns)


def test_migration_020_creates_the_indexes_the_pass_queries(database) -> None:
    run_migrations(database)
    with database.connect() as conn:
        indexes = {
            str(row[0])
            for row in conn.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_curator%'"
            )
        }
    assert {
        "idx_curator_measure_stamps",
        "idx_curator_measure_fingerprint",
        "idx_curator_archive_row_path",
        "idx_curator_assessment_path",
        "idx_curator_pass_state_updated",
    } <= indexes


def test_migration_020_is_idempotent_and_returns_twenty_again(database) -> None:
    assert run_migrations(database, migrations=THROUGH_020) == 20
    before = applied_migrations(database)
    assert run_migrations(database, migrations=THROUGH_020) == 20
    assert applied_migrations(database) == before
    assert _tables(database) >= EXPECTED_TABLES


def test_a_newer_unknown_schema_version_is_refused(database) -> None:
    run_migrations(database)
    with database.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO schema_migration(version, name) VALUES (999, 'from-the-future')"
        )
    with pytest.raises(RuntimeError, match="999"):
        run_migrations(database)
