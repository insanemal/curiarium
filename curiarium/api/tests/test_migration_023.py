"""Migration 23 stores each vocabulary row's impact and rank, and seeds NOTHING (Mf-hzk7).

The point of the append is that it COMPUTES nothing and BACKFILLS nothing: every
existing maker and system reads "never computed" (``impact_as_of`` NULL, stamps at
their empty value), which is the honest stale-exactly-once answer 022 gave
``system_vocab_revision``. The test applies the ledger, checks each surface by PRAGMA
(not by importing the DDL), pins the types and defaults the route reads back, proves
the body contains no ``INSERT`` and no ``UPDATE``, proves a hand-inserted measured row
survives a re-apply, and pins the tail.
"""

import ast
import inspect
from pathlib import Path

import pytest
from sqlalchemy import create_engine

import migrations
from migrations import MIGRATIONS, Migration, run_migrations

# This module tests ONLY the ledger through 23. A later append must not red it, which
# is why the list is built from versions rather than sliced off the tail.
THROUGH_022: list[Migration] = [m for m in MIGRATIONS if m.version <= 22]
THROUGH_023: list[Migration] = [m for m in MIGRATIONS if m.version <= 23]

TABLES = ("maker", "system")

# column -> (declared type, notnull, default as PRAGMA reports it). The default is
# what a row that has never been measured reads, so it is part of the contract, not
# decoration: `impact_as_of` is the ONLY nullable one and NULL is "never computed".
IMPACT_COLUMNS: dict[str, tuple[str, int, str | None]] = {
    "impact_rows": ("INTEGER", 1, "0"),
    "impact_moves": ("INTEGER", 1, "0"),
    "impact_bytes": ("INTEGER", 1, "0"),
    "impact_as_of": ("TEXT", 0, None),
    "impact_vocab_revision": ("INTEGER", 1, "0"),
    "impact_system_vocab_revision": ("INTEGER", 1, "0"),
    "impact_rule_stamp": ("TEXT", 1, "''"),
    "impact_facts_fingerprint": ("TEXT", 1, "''"),
    "rank_points": ("INTEGER", 1, "0"),
    "rank_stamp": ("TEXT", 1, "''"),
}

# index suffix -> the ordered (column, descending, collation) keys it must hold. The
# page is SQL because of these, so the SHAPE (direction and NOCASE) is what the route
# depends on and a plain "the name exists" check would not catch a lost DESC.
ORDER_INDEXES: dict[str, tuple[tuple[str, int, str], ...]] = {
    "order_rank": (
        ("status", 0, "BINARY"),
        ("rank_points", 1, "BINARY"),
        ("witness_rows", 1, "BINARY"),
        ("canonical_name", 0, "NOCASE"),
    ),
    "order_impact": (
        ("status", 0, "BINARY"),
        ("impact_moves", 1, "BINARY"),
        ("impact_rows", 1, "BINARY"),
        ("witness_rows", 1, "BINARY"),
        ("canonical_name", 0, "NOCASE"),
    ),
    "order_name": (
        ("status", 0, "BINARY"),
        ("canonical_name", 0, "NOCASE"),
    ),
}


@pytest.fixture()
def database(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'migration-023.db'}")
    yield engine
    engine.dispose()


def _table_info(conn, table: str) -> dict[str, tuple[str, int, str | None]]:
    return {
        str(row[1]): (str(row[2]).upper(), int(row[3]), row[4])
        for row in conn.exec_driver_sql(f"PRAGMA table_info({table})").fetchall()
    }


def _index_names(conn, table: str) -> set[str]:
    # `PRAGMA index_list` columns are (seq, name, unique, origin, partial), so the NAME
    # is row[1]; row[0] is the sequence number.
    return {
        str(row[1]) for row in conn.exec_driver_sql(f"PRAGMA index_list({table})").fetchall()
    }


def _index_keys(conn, index: str) -> tuple[tuple[str, int, str], ...]:
    # `PRAGMA index_xinfo` rows are (seqno, cid, name, desc, coll, key); key == 0 is the
    # trailing rowid column, which is not part of the index the route sorts on.
    return tuple(
        (str(row[2]), int(row[3]), str(row[4]))
        for row in conn.exec_driver_sql(f"PRAGMA index_xinfo({index})").fetchall()
        if int(row[5]) == 1
    )


def _sql_literals() -> list[str]:
    """Every string the migration body hands to the driver, docstring excluded."""
    node = ast.parse(inspect.getsource(migrations._migration_023_impact_cache)).body[0]
    assert isinstance(node, ast.FunctionDef)
    first = node.body[0]
    docstring = first.value if isinstance(first, ast.Expr) else None
    return [
        child.value
        for child in ast.walk(node)
        if isinstance(child, ast.Constant)
        and isinstance(child.value, str)
        and child is not docstring
    ]


def test_migration_023_is_the_ledger_tail_through_23_and_names_the_append() -> None:
    """Through 23 the tail is 23/impact_cache, and the ledger is contiguous.

    Mutation: number this migration 22 again and the ledger raises on boot; skip a
    version and no install can ever apply the gap. The pin is scoped through 23 the
    way `test_migration_022.py` scopes through 22: a later append (024) must not red
    this module for no reason of its own.
    """
    assert THROUGH_023[-1].version == 23
    assert THROUGH_023[-1].name == "impact_cache"
    assert [migration.version for migration in THROUGH_023] == list(
        range(1, 24)
    ), "the ledger is contiguous: a gap is a version nobody can apply"


def test_both_tables_gain_the_ten_columns_with_the_stored_shape(database) -> None:
    """Both kinds carry the same ten columns, so one route reads one shape.

    Mutation: a JSON blob instead of the three scalars and the page cannot be ordered
    or windowed in SQL; a nullable stamp and "never computed" becomes indistinguishable
    from "computed against nothing".
    """
    assert run_migrations(database, migrations=THROUGH_023) == 23
    assert len(IMPACT_COLUMNS) == 10
    with database.connect() as conn:
        for table in TABLES:
            actual = _table_info(conn, table)
            for column, expected in IMPACT_COLUMNS.items():
                assert actual[column] == expected, (table, column, actual[column])


def test_the_nine_ordering_indexes_exist_with_the_directions_the_route_sorts(database) -> None:
    """Three indexes per table, and the page is SQL rather than a load.

    Mutation: ship the columns without these and every open of the review queue sorts
    a table scan - the screen the whole feature is judged by. A lost ``DESC`` still
    "has an index" and still cannot serve the ORDER BY.
    """
    assert run_migrations(database, migrations=THROUGH_023) == 23
    with database.connect() as conn:
        seen: set[str] = set()
        for table in TABLES:
            indexes = _index_names(conn, table)
            for suffix, expected_keys in ORDER_INDEXES.items():
                name = f"idx_{table}_{suffix}"
                assert name in indexes, (table, name, indexes)
                assert _index_keys(conn, name) == expected_keys, (table, name)
                seen.add(name)
        # Three per table over the two tables: the six indexes this append creates.
        assert len(seen) == 6
        # 022's index is kept, deliberately: 023's rank index now serves the same
        # fallback order, and dropping another version's index buys nothing.
        for table in TABLES:
            assert f"idx_{table}_suggestion_sort" in _index_names(conn, table)


def test_the_body_stores_nothing_and_rewrites_nothing() -> None:
    """NO BACKFILL: the body issues no INSERT and no UPDATE.

    This is the ticket's honesty requirement. Mutation: backfill the stamps with the
    current revisions and every row claims to have been measured against a vocabulary
    it never met - and the migration would have to compute the very numbers it exists
    to stop computing on the request path.
    """
    literals = [literal.lower() for literal in _sql_literals()]
    assert not [literal for literal in literals if "insert" in literal], literals
    assert not [literal for literal in literals if "update" in literal], literals


def test_a_fresh_row_reads_as_never_computed(database) -> None:
    """The defaults ARE the answer: NULL as_of, zero counts, empty stamps.

    Mutation: default the stamps to a real revision and a brand-new row claims a
    measurement nobody made.
    """
    assert run_migrations(database, migrations=THROUGH_023) == 23
    with database.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO maker (name, canonical_name) VALUES ('Voron', 'Voron')"
        )
        row = conn.exec_driver_sql(
            "SELECT impact_as_of, impact_vocab_revision, impact_system_vocab_revision, "
            "impact_rule_stamp, impact_facts_fingerprint, rank_points, rank_stamp, "
            "impact_rows, impact_moves, impact_bytes FROM maker"
        ).fetchone()
    assert tuple(row) == (None, 0, 0, "", "", 0, "", 0, 0, 0)


def test_a_pre_023_row_is_never_computed_after_migrating(database) -> None:
    """An existing row keeps its decision and gains no fabricated measurement."""
    assert run_migrations(database, migrations=THROUGH_022) == 22
    with database.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO system (name, canonical_name, status, witness_rows) "
            "VALUES ('Bambu Lab X1', 'Bambu Lab X1', 'confirmed', 7)"
        )
    assert run_migrations(database, migrations=THROUGH_023) == 23
    with database.connect() as conn:
        row = conn.exec_driver_sql(
            "SELECT canonical_name, status, witness_rows, impact_as_of, rank_points, "
            "rank_stamp, impact_rule_stamp, impact_facts_fingerprint, "
            "impact_vocab_revision, impact_system_vocab_revision, impact_rows, "
            "impact_moves, impact_bytes FROM system"
        ).fetchone()
    assert tuple(row) == ("Bambu Lab X1", "confirmed", 7, None, 0, "", "", "", 0, 0, 0, 0, 0)


def test_reapplying_023_keeps_a_measured_row_exactly(database) -> None:
    """The append is idempotent, and a computed row is never rewritten by a re-apply."""
    assert run_migrations(database, migrations=THROUGH_023) == 23
    with database.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO maker (name, canonical_name, status, impact_rows, impact_moves, "
            "impact_bytes, impact_as_of, impact_vocab_revision, "
            "impact_system_vocab_revision, impact_rule_stamp, impact_facts_fingerprint, "
            "rank_points, rank_stamp) VALUES "
            "('Kestrel Works', 'Kestrel Works', 'confirmed', 41, 12, 987654, "
            "'2026-12-11T00:00:00+00:00', 118, 9, '6.31.0:rules-7', 'abc123', 88, "
            "'2026-12-11T00:00:00+00:00')"
        )
    columns = (
        "impact_rows, impact_moves, impact_bytes, impact_as_of, impact_vocab_revision, "
        "impact_system_vocab_revision, impact_rule_stamp, impact_facts_fingerprint, "
        "rank_points, rank_stamp"
    )
    with database.connect() as conn:
        before = tuple(conn.exec_driver_sql(f"SELECT {columns} FROM maker").fetchone())
    assert run_migrations(database, migrations=THROUGH_023) == 23
    # And execute the body itself once more: `run_migrations` skips an applied version,
    # so only a direct call proves the PRAGMA guard and `IF NOT EXISTS` keep the row.
    with database.begin() as conn:
        migrations._migration_023_impact_cache(conn)
    with database.connect() as conn:
        after = tuple(conn.exec_driver_sql(f"SELECT {columns} FROM maker").fetchone())
        count = int(conn.exec_driver_sql("SELECT count(*) FROM maker").fetchone()[0])
    assert after == before
    assert count == 1
    assert after == (41, 12, 987654, "2026-12-11T00:00:00+00:00", 118, 9, "6.31.0:rules-7", "abc123", 88, "2026-12-11T00:00:00+00:00")
