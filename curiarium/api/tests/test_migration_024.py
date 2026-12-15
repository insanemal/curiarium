"""Migration 24 records an acknowledgement on the operation row, and rewrites NOTHING (Mf-769p).

The point of the append is that an acknowledgement is a FACT, not a deletion: the two
nullable TEXT columns say WHEN and BY WHOM a finished operation's failure was
acknowledged, and the row keeps its ``error``, its ``finished_at`` and every
``operation_step.result_json``. The test applies the ledger through 23, proves a
recorded failure survives the in-place upgrade with both stamps NULL, checks the two
columns by PRAGMA (not by importing the DDL), pins the types and defaults the route
reads back, proves the body contains no ``INSERT`` and no ``UPDATE``, proves a
re-apply is a no-op, and pins the tail through 24.
"""

import ast
import inspect
from pathlib import Path

import pytest
from sqlalchemy import create_engine

import migrations
from migrations import MIGRATIONS, Migration, run_migrations

# This module tests ONLY the ledger through 24. A later append must not red it, which
# is why the list is built from versions rather than sliced off the tail.
THROUGH_023: list[Migration] = [m for m in MIGRATIONS if m.version <= 23]
THROUGH_024: list[Migration] = [m for m in MIGRATIONS if m.version <= 24]

# column -> (declared type, notnull, default as PRAGMA reports it). Both are NULL by
# default: a row nobody has acknowledged reads "never acknowledged", and NULL is the
# one value the `acknowledged=false` filter selects.
ACKNOWLEDGEMENT_COLUMNS: dict[str, tuple[str, int, str | None]] = {
    "acknowledged_at": ("TEXT", 0, None),
    "acknowledged_by": ("TEXT", 0, None),
}

FAILURE_COLUMNS = (
    "status",
    "error",
    "finished_at",
    "acknowledged_at",
    "acknowledged_by",
)


@pytest.fixture()
def database(tmp_path: Path):
    engine = create_engine(f"sqlite:///{tmp_path / 'migration-024.db'}")
    yield engine
    engine.dispose()


def _table_info(conn, table: str) -> dict[str, tuple[str, int, str | None]]:
    return {
        str(row[1]): (str(row[2]).upper(), int(row[3]), row[4])
        for row in conn.exec_driver_sql(f"PRAGMA table_info({table})").fetchall()
    }


def _sql_literals() -> list[str]:
    """Every string the migration body hands to the driver, docstring excluded."""
    node = ast.parse(inspect.getsource(migrations._migration_024_operation_acknowledged)).body[0]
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


def insert_failed_operation(conn, operation_id: str = "op-failed") -> None:
    """One finished FAILED row, the shape the acknowledgement exists to describe."""
    conn.exec_driver_sql(
        "INSERT INTO operation(id, workflow, target, plan_json, plan_digest, "
        "idempotency_key, status, submitted_by, request_id, created_at, finished_at, "
        "error) VALUES (?, 'create-project', 'Row', '{}', 'digest', ?, 'failed', "
        "'tester', '-', '2026-01-01T00:00:00.000000+00:00', "
        "'2026-01-01T00:05:00.000000+00:00', 'the member set was not what the plan promised')",
        (operation_id, f"key-{operation_id}"),
    )


def test_migration_024_is_the_ledger_tail_through_24_and_names_the_append() -> None:
    """Through 24 the tail is 24/operation_acknowledged, and the ledger is contiguous.

    Mutation: number this migration 23 again and the ledger raises on boot; skip a
    version and no install can ever apply the gap.
    """
    assert THROUGH_024[-1].version == 24
    assert THROUGH_024[-1].name == "operation_acknowledged"
    assert [migration.version for migration in THROUGH_024] == list(
        range(1, 25)
    ), "the ledger is contiguous: a gap is a version nobody can apply"


def test_both_columns_gain_the_stored_shape_on_a_fresh_database(database) -> None:
    """The operation table gains two nullable TEXT stamps, NULL by default.

    Mutation: make either column NOT NULL with an empty-string default and "never
    acknowledged" becomes indistinguishable from "acknowledged by nobody at a blank
    time"; store a timestamp in INTEGER and the ISO strings every other stamp carries
    stop being comparable.
    """
    assert run_migrations(database, migrations=THROUGH_024) == 24
    with database.connect() as conn:
        actual = _table_info(conn, "operation")
        for column, expected in ACKNOWLEDGEMENT_COLUMNS.items():
            assert actual[column] == expected, (column, actual[column])
        # The pre-existing columns are untouched: this append adds and rewrites nothing.
        assert actual["error"] == ("TEXT", 0, None)
        assert actual["finished_at"] == ("VARCHAR", 0, None)


def test_the_body_stores_nothing_and_rewrites_nothing() -> None:
    """The body is two guarded ALTER TABLE calls and nothing else.

    Mutation: backfill the stamps (or delete the recorded failure) and every existing
    row's history changes underneath it - an acknowledgement is a FACT about the row,
    never a rewrite of it.
    """
    literals = _sql_literals()
    lowered = [literal.lower() for literal in literals]
    assert not [literal for literal in lowered if "insert" in literal], literals
    assert not [literal for literal in lowered if "update" in literal], literals
    assert not [literal for literal in lowered if "delete" in literal], literals
    # The two PRAGMA-guarded `_add_column` calls and nothing else: each hands the
    # helper the table, the column and the shared `TEXT NULL` type.
    assert literals == [
        "operation",
        "acknowledged_at",
        "TEXT NULL",
        "operation",
        "acknowledged_by",
        "TEXT NULL",
    ], literals


def test_a_v23_database_upgrades_in_place_and_keeps_the_failure_it_recorded(database) -> None:
    """A 6.34.0/v23 database gains both columns with its failure row intact.

    Mutation: a migration that dropped or rewrote the row would lose the error and
    the finish time the operator is being asked to acknowledge; one that raised on a
    non-empty table would strand every install that ever ran an operation.
    """
    assert run_migrations(database, migrations=THROUGH_023) == 23
    with database.begin() as conn:
        insert_failed_operation(conn)

    assert run_migrations(database, migrations=THROUGH_024) == 24
    with database.connect() as conn:
        row = conn.exec_driver_sql(
            f"SELECT {', '.join(FAILURE_COLUMNS)} FROM operation WHERE id = 'op-failed'"
        ).fetchone()
    assert tuple(row) == (
        "failed",
        "the member set was not what the plan promised",
        "2026-01-01T00:05:00.000000+00:00",
        None,
        None,
    ), "the failure this migration exists to describe was rewritten by it"


def test_reapplying_024_is_a_no_op_and_keeps_the_row(database) -> None:
    """The append is idempotent, and a re-apply rewrites no row it finds.

    `run_migrations` skips an applied version, so the body is also executed directly
    once more: only that proves the PRAGMA-guarded `_add_column` keeps the row.
    """
    assert run_migrations(database, migrations=THROUGH_024) == 24
    with database.begin() as conn:
        insert_failed_operation(conn)
    with database.connect() as conn:
        before = tuple(
            conn.exec_driver_sql(
                f"SELECT {', '.join(FAILURE_COLUMNS)} FROM operation WHERE id = 'op-failed'"
            ).fetchone()
        )

    assert run_migrations(database, migrations=THROUGH_024) == 24
    with database.begin() as conn:
        migrations._migration_024_operation_acknowledged(conn)
    with database.connect() as conn:
        after = tuple(
            conn.exec_driver_sql(
                f"SELECT {', '.join(FAILURE_COLUMNS)} FROM operation WHERE id = 'op-failed'"
            ).fetchone()
        )
        count = int(conn.exec_driver_sql("SELECT count(*) FROM operation").fetchone()[0])
    assert after == before
    assert count == 1


def test_an_acknowledged_row_round_trips(database) -> None:
    """Both stamps are stored and read back verbatim, and the failure is still there.

    Mutation: a stamp written into the detail JSON instead of the columns would make
    the `acknowledged=true|false` filter a client-side scan; a stamp that overwrote
    `error` or `finished_at` would erase the very fact being acknowledged.
    """
    assert run_migrations(database, migrations=THROUGH_024) == 24
    with database.begin() as conn:
        insert_failed_operation(conn)
        conn.exec_driver_sql(
            "UPDATE operation SET acknowledged_at = '2026-01-02T09:30:00.000000+00:00', "
            "acknowledged_by = 'alice' WHERE id = 'op-failed'"
        )

    with database.connect() as conn:
        row = conn.exec_driver_sql(
            f"SELECT {', '.join(FAILURE_COLUMNS)} FROM operation WHERE id = 'op-failed'"
        ).fetchone()
    assert tuple(row) == (
        "failed",
        "the member set was not what the plan promised",
        "2026-01-01T00:05:00.000000+00:00",
        "2026-01-02T09:30:00.000000+00:00",
        "alice",
    )
    # A re-apply of the body leaves both stamps exactly where the acknowledgement put
    # them: the migration reads no column and writes none.
    with database.begin() as conn:
        migrations._migration_024_operation_acknowledged(conn)
    with database.connect() as conn:
        again = conn.exec_driver_sql(
            f"SELECT {', '.join(FAILURE_COLUMNS)} FROM operation WHERE id = 'op-failed'"
        ).fetchone()
    assert tuple(again) == tuple(row)
