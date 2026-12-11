"""Migration 22 makes a library's makers and systems ITS ROWS (Mf-im8f).

The point of the append is that it seeds NOTHING. A fresh database has zero makers
and zero systems: which names a library holds is its operator's data, and the twelve
names one operator confirmed are ordinary rows in HIS database, never constants in
the wheel. The test applies the ledger, checks each surface by PRAGMA (not by
importing the DDL), proves the body contains no ``INSERT INTO maker``/``system``,
proves a hand-inserted row survives a re-apply, and pins the tail.
"""

import inspect
import json
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError

import migrations
from migrations import MIGRATIONS, Migration, run_migrations

# This module tests ONLY the ledger through 22. A later append must not red it, which
# is why the list is built from versions rather than sliced off the tail.
THROUGH_022: list[Migration] = [m for m in MIGRATIONS if m.version <= 22]

EXPECTED_COLUMNS = {
    "maker": {
        "id", "name", "canonical_name", "aliases_json", "status", "evidence_json",
        "witness_rows", "decided_by", "decided_at",
    },
    "system": {
        "id", "name", "canonical_name", "aliases_json", "status", "evidence_json",
        "witness_rows", "decided_by", "decided_at", "maker_id",
    },
}

# The three words `status` may hold, and the only ones. They are a CHECK in the DDL
# because "suggested|confirmed|rejected" is the whole decision vocabulary, and a typo
# in a route must fail at the database rather than silently create a fourth state
# nothing reads.
STATUS_WORDS = {"suggested", "confirmed", "rejected"}


@pytest.fixture()
def database(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'migration-022.db'}")
    yield engine
    engine.dispose()


def _columns(conn, table: str) -> set[str]:
    return {str(row[1]) for row in conn.exec_driver_sql(f"PRAGMA table_info({table})")}


def _count(conn, table: str) -> int:
    return int(conn.exec_driver_sql(f"SELECT count(*) FROM {table}").fetchone()[0])


def test_migration_022_is_the_ledger_tail_and_names_the_append() -> None:
    """The tail is 22/library_vocabulary, and the ledger refuses a duplicate version.

    Mutation: number this migration 21 again and the ledger raises on boot, which is
    the collision the ticket warned about with the cache ticket's append.
    """
    assert MIGRATIONS[-1].version == 22
    assert MIGRATIONS[-1].name == "library_vocabulary"
    assert [migration.version for migration in MIGRATIONS] == list(
        range(1, 23)
    ), "the ledger is contiguous: a gap is a version nobody can apply"


def test_a_fresh_database_has_no_makers_and_no_systems(database) -> None:
    """ACCEPTANCE: zero rows, and the migration body inserts none.

    This is the ticket's first acceptance criterion. Mutation: seed the owner's twelve
    here (or in any later door) and every other install inherits a vocabulary that is
    not its own - a maker it does not have would be offered, and a maker it does have
    could not be confirmed.
    """
    assert run_migrations(database, migrations=THROUGH_022) == 22
    with database.connect() as conn:
        assert _count(conn, "maker") == 0
        assert _count(conn, "system") == 0
        for table, expected in EXPECTED_COLUMNS.items():
            assert _columns(conn, table) == expected, table
        # The cache's fifth key, made real. A NOT NULL column with DEFAULT 0 means an
        # existing row is stale under the real revision exactly once.
        assert "system_vocab_revision" in _columns(conn, "curator_measure")

    source = inspect.getsource(migrations._migration_022_library_vocabulary)
    lowered = source.lower()
    assert "insert into maker" not in lowered
    assert "insert into system" not in lowered
    assert "insert into" not in lowered.replace("insert into schema_migration", ""), (
        "migration 022 seeds nothing: a library's vocabulary is its operator's"
    )


def test_the_status_column_is_closed_by_a_check(database) -> None:
    """A fourth status is refused by the database, not by hope."""
    assert run_migrations(database, migrations=THROUGH_022) == 22
    with database.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO maker (name, canonical_name, status) VALUES ('X', 'X', 'confirmed')"
        )
        with pytest.raises(IntegrityError):
            conn.exec_driver_sql(
                "INSERT INTO maker (name, canonical_name, status) VALUES ('Y', 'Y', 'maybe')"
            )


def test_canonical_name_is_unique_without_regard_to_case(database) -> None:
    """Two casings of one name cannot both exist, because they are one maker.

    Mutation: a plain UNIQUE index lets `MOTH Studios` and `moth studios` coexist,
    and the engine would then hold two keys for one name.
    """
    assert run_migrations(database, migrations=THROUGH_022) == 22
    with database.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO maker (name, canonical_name) VALUES ('MOTH Studios', 'MOTH Studios')"
        )
        with pytest.raises(IntegrityError):
            conn.exec_driver_sql(
                "INSERT INTO maker (name, canonical_name) VALUES ('moth studios', 'moth studios')"
            )


def test_reapplying_022_is_a_no_op_and_keeps_the_operator_rows(database) -> None:
    """The append is idempotent and never rewrites a decision an operator made."""
    assert run_migrations(database, migrations=THROUGH_022) == 22
    with database.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO maker (name, canonical_name, aliases_json, status, evidence_json, "
            "witness_rows, decided_by, decided_at) VALUES "
            "('Kestrel Works', 'Kestrel Works', '[\"Kestrel Work\"]', 'confirmed', '[]', 3, "
            "'operator', '2026-12-11T00:00:00+00:00')"
        )
    before = run_migrations(database, migrations=THROUGH_022)
    assert before == 22
    with database.connect() as conn:
        row = conn.exec_driver_sql(
            "SELECT canonical_name, aliases_json, status, witness_rows FROM maker"
        ).fetchone()
    assert row[0] == "Kestrel Works"
    assert json.loads(row[1]) == ["Kestrel Work"]
    assert row[2] == "confirmed"
    assert row[3] == 3


def test_the_suggestion_sort_index_exists(database) -> None:
    """`(status, witness_rows DESC, canonical_name)` is the queue's default order.

    Mutation: ship no index and the review queue sorts a table scan on every open,
    which is the one screen the whole feature is judged by.
    """
    assert run_migrations(database, migrations=THROUGH_022) == 22
    with database.connect() as conn:
        # `PRAGMA index_list` columns are (seq, name, unique, origin, partial), so the
        # NAME is row[1]; row[0] is the sequence number and reading it is how this test
        # first "passed" against {'0', '1'}.
        indexes = {
            str(row[1]) for row in conn.exec_driver_sql("PRAGMA index_list(maker)").fetchall()
        }
    assert "idx_maker_suggestion_sort" in indexes
    assert "idx_maker_canonical_name" in indexes
