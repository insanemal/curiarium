"""The Curator pass: cache reuse, invalidation, budget and the honest coverage.

The expensive reads are counted, not assumed: the re-decide-only rows monkeypatch
`proposal_engine.measure`, `measure_archive` and `harvest_documents` to raise, so a
single accidental open fails the test. A budgeted run stops at a row boundary and
the next run continues without re-measuring what the first one committed.
"""

import json
import shutil
import sqlite3
import zipfile
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlmodel import Session

import bundle_service
import config
import curator_cache
import curator_pass
import db
import main
import proposal_engine
import settings_service
import vocabulary_service
from db import engine
from migrations import run_migrations

STL = b"solid part\nendsolid part\n"


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    storage = tmp_path / "storage"
    (storage / "thumbs").mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(db, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(main, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(bundle_service, "STORAGE", storage)
    # The pass sweeps and spills through `curator_scratch`; point it at this test's
    # tmp tree so a run here can never touch a host `/tmp/curiarium-curator`.
    monkeypatch.setattr(config, "CURATOR_SCRATCH_DIR", str(tmp_path / "scratch"))
    run_migrations(engine)
    with Session(engine) as session:
        # The vocabulary is this library's data (`Mf-im8f`): a row another test left
        # behind would be this test's confirmed maker, so clear it both ways.
        for table in ("curator_measure", "curator_archive", "curator_assessment",
                      "curator_pass_state", "system", "maker"):
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()
    yield storage
    with Session(engine) as session:
        for table in ("curator_measure", "curator_archive", "curator_assessment",
                      "curator_pass_state", "system", "maker"):
            session.execute(text(f"DELETE FROM {table}"))
        # The write-lock probe's own table is scratch: drop it so the run's shared
        # database is left exactly as the pass found it.
        session.execute(text("DROP TABLE IF EXISTS probe_writer"))
        session.commit()
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()


@pytest.fixture(autouse=True)
def clear_import_area(isolated_storage: Path):
    """Restore `curator.import_area` after every pass test that changes it."""
    def _delete() -> None:
        with Session(engine) as session:
            session.execute(
                text("DELETE FROM appconfig WHERE key = :key"),
                {"key": settings_service.CURATOR_IMPORT_AREA_KEY},
            )
            session.commit()
        curator_cache.invalidate_vocab_revision()
        vocabulary_service.invalidate_current()

    _delete()
    yield
    _delete()


def write(path: Path, payload: bytes = STL) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)


def bundle(root: Path, name: str = "Maker Bundle", models: int = 3) -> Path:
    folder = root / name
    for index in range(models):
        write(folder / f"part-{index}.stl")
    write(folder / "preview.jpg", b"j" * 20)
    return folder


def zip_with_doc(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("Instructions.txt", "Created by Grimhollow Forge.\n")


def count(table: str) -> int:
    with Session(engine) as session:
        return int(session.execute(text(f"SELECT count(*) FROM {table}")).one()[0])


def test_a_second_pass_reuses_every_fresh_row(isolated_storage: Path) -> None:
    bundle(isolated_storage, "Maker Bundle")
    first = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert first["measured"] >= 1

    second = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert second["measured"] == 0
    assert second["cache_hits"] == first["measured"]
    assert second["archives_opened"] == 0


def test_a_curator_version_bump_redecides_with_zero_file_or_archive_reads(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = bundle(isolated_storage, "Maker Bundle")
    zip_with_doc(root / "instructions.zip")
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    measured_before = count("curator_measure")

    def refuse(*_args, **_kwargs):
        raise AssertionError("a re-decide-only pass opened the engine or an archive")

    monkeypatch.setattr(proposal_engine, "measure", refuse)
    monkeypatch.setattr(proposal_engine, "measure_archive", refuse)
    monkeypatch.setattr(proposal_engine, "harvest_documents", refuse)
    monkeypatch.setattr(proposal_engine, "CURATOR_VERSION", int(proposal_engine.CURATOR_VERSION) + 1)

    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert result["redecided"] >= 1
    assert result["measured"] == 0
    assert result["archives_opened"] == 0
    assert result["bytes_read"] == 0
    assert count("curator_measure") == measured_before, "no new rows, only re-decided ones"


def test_a_vocabulary_bump_redecides_every_row_with_no_archive_peek(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A maker-vocabulary edit is a re-DECIDE of the cached facts and nothing more.

    Mutation: let a vocabulary change reach the measure/peek gates, and an operator
    confirming one name would re-read every archive in the library. The write below
    is the real one (`vocabulary_service.apply_decision`), so the revision moves
    exactly as it does from the UI; `_VOCAB_CACHE` is the revision memo, never a
    test global.
    """
    root = bundle(isolated_storage, "Maker Bundle")
    zip_with_doc(root / "instructions.zip")
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    history_before = count("curator_assessment")
    rows_before = count("curator_measure")
    curator_cache.invalidate_vocab_revision()
    revision_before = curator_cache.vocab_revision()

    def refuse(*_args, **_kwargs):
        raise AssertionError("a vocabulary bump is a pure re-decide; it read something")

    monkeypatch.setattr(proposal_engine, "measure", refuse)
    monkeypatch.setattr(proposal_engine, "measure_archive", refuse)
    monkeypatch.setattr(proposal_engine, "harvest_documents", refuse)

    # A CONFIRMED maker this tree does not contain: the revision moves, no cached
    # decision can change, so the pass must re-decide without opening anything. The
    # write goes through the real service (`apply_decision`), which is what clears
    # the memoised revision - `_VOCAB_CACHE` is a cache, never a test global.
    with Session(engine) as session:
        vocabulary_service.apply_decision(
            session,
            None,
            {"action": "add", "kind": "maker", "canonical_name": "MOTH Studios"},
            actor="test",
        )
    assert curator_cache.vocab_revision() != revision_before, (
        "the write must move the revision the cache keys freshness on"
    )

    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert result["redecided"] >= 1
    assert result["measured"] == 0
    assert result["archives_opened"] == 0
    assert result["bytes_read"] == 0
    assert count("curator_measure") == rows_before, "no new rows, only re-decided ones"
    assert count("curator_assessment") == history_before, (
        "a vocab bump appends history only for decisions that actually changed"
    )


def test_raising_the_maker_page_cap_repeeks_and_a_maker_edit_does_not(
    isolated_storage: Path,
) -> None:
    """ACCEPTANCE: the page cap rides the PEEK axis, so raising it cannot be inert.

    `PLACEMENT_MAKER_PDF_PAGES` is a SETTING now, and it decides WHAT A PEEK CAN FIND
    without moving any version number. If it re-decided only, raising it would change
    nothing at all - silently - which is the failure mode the plan gate called out.
    So the archive row records the reader surface it was read under, and a mismatch
    re-peeks.

    Mutation: key the peek gate on `doc_reader_version` alone and this pass opens
    zero archives while claiming it applied the new cap.
    """
    with zipfile.ZipFile(isolated_storage / "models-only.zip", "w") as archive:
        archive.writestr("Instructions.txt", "Designed by Kestrel Works.\n")
        archive.writestr("a.stl", "solid a\n")
    first = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert first["archives_opened"] == 1, first

    with Session(engine) as session:
        settings_service.set_curator_tunables(
            {
                "placement_min_siblings": 3,
                "placement_creator_corroboration": 3,
                "proposal_dominance_threshold": 0.75,
                "placement_maker_pdf_pages": 64,
                "placement_container_min_children": 5,
            },
            session=session,
        )
        session.commit()
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()

    second = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert second["archives_opened"] == 1, second
    assert second["bytes_read"] > 0, second

    # And the maker edit that follows is still decide-only: the settings write moved
    # the reader surface, the vocabulary write did not.
    third_before = count("curator_assessment")
    with Session(engine) as session:
        vocabulary_service.apply_decision(
            session, None,
            {"action": "add", "kind": "maker", "canonical_name": "MOTH Studios"},
            actor="test",
        )
    third = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert third["archives_opened"] == 0, third
    assert third["bytes_read"] == 0, third
    assert third["redecided"] >= 1, third
    assert count("curator_assessment") >= third_before


def test_a_deep_file_change_re_measures_only_the_affected_row(isolated_storage: Path) -> None:
    """The fingerprint proof lives in test_curator_cache; this is the pass's cost.

    The engine reads a folder holding models as ONE row, so a deep change inside it
    re-measures that row and nothing else. The sibling bundle is a cache hit.
    """
    write(isolated_storage / "row" / "deep" / "nested" / "part.stl")
    bundle(isolated_storage, "Sibling")
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    write(isolated_storage / "row" / "deep" / "nested" / "new.stl")
    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert result["measured"] == 1, result
    assert result["cache_hits"] == 1, result


def test_a_warm_pass_does_not_clobber_a_leave_directory(isolated_storage: Path) -> None:
    """A fresh "leave" dir keeps its facts; it is not rewritten as `truncated`.

    Mutation: forget to carry the cached reading into `_reconcile` and every warm
    pass rewrites the row as a fake truncated refusal, loses its facts, and appends
    a history row that never happened.
    """
    write(isolated_storage / "photos" / "one.jpg", b"j" * 20)
    write(isolated_storage / "photos" / "two.jpg", b"j" * 20)
    bundle(isolated_storage, "Maker Bundle")
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    with Session(engine) as session:
        row = curator_cache.get_measure(session, "photos")
        decision = json.loads(row["decision_json"])
    assert decision["reading"] == "leave", decision
    assert decision["facts"] is not None, "a warm pass must not destroy the measured facts"
    assert row["changed_since_last_pass"] == 0
    assert count("curator_assessment") == 0


def test_a_deleted_duplicate_head_promotes_its_twin(isolated_storage: Path) -> None:
    """Suppression is recomputed from the fresh tree, not replayed from the cache."""
    with zipfile.ZipFile(isolated_storage / "a.zip", "w") as archive:
        archive.writestr("part.stl", "solid a\n")
    (isolated_storage / "bbbb.zip").write_bytes((isolated_storage / "a.zip").read_bytes())
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    (isolated_storage / "a.zip").unlink()
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    report = bundle_service.build_report(limit=100)
    keys = {row["key"] for row in report["bundles"]}
    assert "bbbb.zip" in keys, keys
    assert report["duplicates"] == [], report["duplicates"]


def test_the_byte_budget_stops_peeking(isolated_storage: Path) -> None:
    root = bundle(isolated_storage, "Maker Bundle")
    zip_with_doc(root / "instructions.zip")
    curator_pass.run_scope(
        "", budget=curator_pass.Budget(seconds=None, archives=None, peek_bytes=0)
    )
    with Session(engine) as session:
        coverage = json.loads(curator_cache.get_pass_state(session, "")["coverage_json"])
    assert coverage["opened"] == 0
    assert coverage["skipped_budget"] == 1


def test_a_budget_stop_leaves_never_measured_stubs(isolated_storage: Path) -> None:
    """Amendment 7: the stat walk writes stubs before it measures anything."""
    bundle(isolated_storage, "One")
    bundle(isolated_storage, "Two")
    curator_pass.run_scope(
        "", budget=curator_pass.Budget(seconds=None, archives=None, peek_bytes=None, max_rows=0)
    )
    with Session(engine) as session:
        rows = list(curator_cache.iter_measures(session, ""))
    stubs = [row for row in rows if not row.get("decision_json")]
    assert stubs, "a stopped pass must leave the unvisited paths as stubs"
    assert all(row["fingerprint"] for row in stubs)


def test_a_budgeted_run_resumes_without_duplicated_measurement(isolated_storage: Path) -> None:
    for index in range(4):
        bundle(isolated_storage, f"Bundle {index}")

    first = curator_pass.run_scope("", budget=curator_pass.Budget(seconds=None, archives=None, peek_bytes=None, max_rows=1))
    assert first["exhausted"] is True
    assert first["measured"] == 1
    with Session(engine) as session:
        state = curator_cache.get_pass_state(session, "")
    assert state is not None
    assert json.loads(state["backlog_json"])

    second = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert second["exhausted"] is False
    assert second["measured"] == 3, "the first run's row is fresh, so it is not measured again"
    assert first["measured"] + second["measured"] == 4


def test_an_archive_row_is_peeked_for_its_own_evidence(isolated_storage: Path) -> None:
    """The dominant row type in the real library is a `.zip`; it must be peeked.

    Mutation: make `_row_archive_files` treat an archive row like a directory and
    the harvest reads nothing, so 60 EC3D archive rows opened 0 archives.
    """
    with zipfile.ZipFile(isolated_storage / "models-only.zip", "w") as archive:
        archive.writestr("README.txt", "Created by Grimhollow Forge.\n")
        archive.writestr("a.stl", "solid a\n")
    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert result["archives_opened"] == 1, result
    assert result["bytes_read"] > 0, result
    with Session(engine) as session:
        state = curator_cache.get_pass_state(session, "")
    assert json.loads(state["coverage_json"])["opened"] == 1


def test_coverage_has_four_honest_buckets(isolated_storage: Path) -> None:
    """The four buckets are disjoint and the message states all of them.

    `payload.7z` is corrupt, so which bucket it lands in is a fact about THIS HOST
    and not about the archive: with a reader installed (`Mf-s1e4` opened the format)
    it is a normal archive the zero budget held back, and with no reader at all it is
    `unpeekable`. The two counts below are therefore read off the probe rather than
    pinned, because pinning them pins the developer's machine - the bucket itself is
    what this test is for, and `test_coverage_counts_a_format_with_no_backend_as_
    unpeekable` is the sibling that pins the no-reader case deliberately.
    """
    root = bundle(isolated_storage, "Maker Bundle")
    zip_with_doc(root / "instructions.zip")
    write(root / "payload.7z", b"7z")
    curator_pass.run_scope(
        "", budget=curator_pass.Budget(seconds=None, archives=0, peek_bytes=None)
    )

    with Session(engine) as session:
        state = curator_cache.get_pass_state(session, "")
    coverage = json.loads(state["coverage_json"])

    assert set(coverage) >= {
        "opened", "skipped_budget", "not_yet_visited", "unpeekable",
        "archives_total", "in_flight", "message",
    }
    peekable = proposal_engine.archive_peekable(".7z")
    assert coverage["unpeekable"] == (0 if peekable else 1), (
        "the bucket states whether THIS host has a reader: Mf-s1e4 opened the format "
        f"and the probe answers {peekable!r}"
    )
    assert coverage["opened"] == 0
    assert coverage["skipped_budget"] == 2, (
        "both archives were held back by the zero budget, whatever this host can "
        "read: the budget is counted before any peek is attempted"
    )
    assert coverage["in_flight"] is True
    assert "of" in coverage["message"]


def test_coverage_counts_a_format_with_no_backend_as_unpeekable(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A format this host cannot open is `unpeekable`, not a stale archive to retry.

    Mutation: count it as `not_yet_visited` and the coverage sentence promises a
    peek that can never happen; count it as `opened` and the pass lies about cost.
    """
    real_backend = proposal_engine.archive_backend_for
    monkeypatch.setattr(
        proposal_engine,
        "archive_backend_for",
        lambda ext: None if ext == ".7z" else real_backend(ext),
    )
    root = bundle(isolated_storage, "Maker Bundle")
    zip_with_doc(root / "instructions.zip")
    write(root / "payload.7z", b"7z")
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    with Session(engine) as session:
        state = curator_cache.get_pass_state(session, "")
    coverage = json.loads(state["coverage_json"])

    assert coverage["unpeekable"] == 1
    assert "no reader available" in coverage["message"]


def test_a_reader_bump_repeeks_only_the_newly_readable_archives(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A DOC_READER bump re-peeks what became readable, and not one `.zip` more.

    The pass runs once cleanly, then every archive row is rewound to reader 1 (the
    state migration 21 deliberately leaves pre-existing rows in) and the pass runs
    again. The `.7z` and `.rar` are re-read; the unchanged `.zip` only has its stamp
    moved, so its `read_at` is untouched and zero zip rows are re-peeked.

    Mutation: judge staleness row-wide and every `.zip` in a 41-archive row is read
    again because one `.7z` became readable.
    """
    if proposal_engine._bsdtar_binary() is None:
        pytest.skip("the reader bump is only observable on a host with bsdtar (Mf-s1e4)")
    from test_archive_readers import rar4_bytes

    root = bundle(isolated_storage, "Maker Bundle")
    zip_with_doc(root / "instructions.zip")
    write_7z(root / "payload.7z")
    (root / "payload.rar").write_bytes(
        rar4_bytes([("README.txt", b"Created by Grimhollow Forge.\n")])
    )

    first = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert first["archives_opened"] >= 2
    with Session(engine) as session:
        zip_before = curator_cache.get_archive(session, "Maker Bundle/instructions.zip")
        assert zip_before["read_at"]
        session.execute(text("UPDATE curator_archive SET doc_reader_version = 1"))
        session.execute(text("UPDATE curator_measure SET doc_reader_version = 1"))
        session.commit()

    second = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert second["archives_opened"] >= 2, "the .7z and .rar were re-read"

    with Session(engine) as session:
        zip_after = curator_cache.get_archive(session, "Maker Bundle/instructions.zip")
        zips = [row for row in curator_cache.iter_archives(session, "") if row["ext"] == ".zip"]
        upgraded = [
            curator_cache.get_archive(session, f"Maker Bundle/{name}")
            for name in ("payload.7z", "payload.rar")
        ]

    assert zip_after["read_at"] == zip_before["read_at"], "the .zip must not be re-peeked"
    assert zip_after["doc_reader_version"] == 2, "only its reader stamp moves"
    for row in upgraded:
        assert row["read_at"], row
        assert row["doc_reader_version"] == 2, row
    assert not [row for row in zips if row["read_at"] != zip_before["read_at"]], (
        "zero zip rows were re-peeked"
    )


def test_a_curator_only_bump_opens_nothing_and_redecides(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A decision bump re-decides from the cache and opens no archive at all.

    Mutation: let the peek gate read `CURATOR_VERSION` and a pure re-decide re-reads
    every container in the library.
    """
    root = bundle(isolated_storage, "Maker Bundle")
    zip_with_doc(root / "instructions.zip")
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    def refuse(*_args, **_kwargs):
        raise AssertionError("a curator-only bump opened an archive")

    monkeypatch.setattr(proposal_engine, "harvest_documents", refuse)
    monkeypatch.setattr(
        proposal_engine, "CURATOR_VERSION", int(proposal_engine.CURATOR_VERSION) + 1
    )

    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert result["redecided"] >= 1
    assert result["archives_opened"] == 0
    assert result["bytes_read"] == 0
    assert result["repeeked"] == 0


def test_a_no_backend_archive_is_retried_next_pass(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An archive with no reader is never stamped, so the next pass retries it.

    Mutation: stamp `read_at` for a `no-backend` archive and a host that installs a
    reader between passes never re-reads the container it was installed for.
    """
    from test_archive_readers import rar4_bytes

    real_backend = proposal_engine.archive_backend_for
    monkeypatch.setattr(
        proposal_engine,
        "archive_backend_for",
        lambda ext: None if ext == ".rar" else real_backend(ext),
    )
    root = bundle(isolated_storage, "Maker Bundle")
    (root / "payload.rar").write_bytes(
        rar4_bytes([("README.txt", b"Created by Grimhollow Forge.\n")])
    )

    first = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    second = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert first["backend_missing"] >= 1
    assert second["backend_missing"] >= 1, "the retry is a retry, not a remembered success"
    with Session(engine) as session:
        row = curator_cache.get_archive(session, "Maker Bundle/payload.rar")
    assert row["read_at"] is None
    assert row["doc_reader_version"] == 0
    assert row["backend"] is None


def test_history_appends_only_when_the_decision_changes(isolated_storage: Path) -> None:
    bundle(isolated_storage, "Maker Bundle")
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert count("curator_assessment") == 0, "the first decision has no predecessor to differ from"

    # A version-only pass re-decides to the same decision; no history noise.
    import operations_service

    curator_pass.run_scope(
        "", budget=curator_pass.Budget.unbounded(), now=operations_service.now()
    )
    assert count("curator_assessment") == 0


def test_a_scoped_redecide_of_an_unchanged_archive_writes_a_byte_identical_decision(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Mf-53i2: a version bump at a SCOPE rewrites no archive's decision bytes.

    The measure path stores an archive's candidate `rel` walk-relative; the reuse
    path is the one that sees the pass's scope. Qualifying it there wrote the same
    archive under two shapes depending on which path reached it, so a scoped
    curator-only bump changed `/candidate/rel` - and only that - in every archive's
    decision JSON, churning every `decision_digest` and appending a spurious
    assessment row per archive. An unscoped pass never showed it.

    Mutation: `replace(candidate, key=rel, rel=_qualify(self.scope, rel))` in
    `_reuse_archives` and both assertions fail for every scoped pass.
    """
    scoped = isolated_storage / "Scope"
    scoped.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(scoped / "tower.zip", "w") as archive:
        archive.writestr("README.txt", "Created by Grimhollow Forge.\n")
        archive.writestr("a.stl", "solid a\n")

    first = curator_pass.run_scope("Scope", budget=curator_pass.Budget.unbounded())
    assert first["archives_opened"] >= 1, first

    stored_path = "Scope/tower.zip"
    with Session(engine) as session:
        before = curator_cache.get_measure(session, stored_path)
    assert before is not None, "the scoped pass must write the archive's row"
    assert before["decision_json"], before
    assert before["decision_digest"], before
    assessments_before = count("curator_assessment")

    monkeypatch.setattr(
        proposal_engine, "CURATOR_VERSION", int(proposal_engine.CURATOR_VERSION) + 1
    )
    second = curator_pass.run_scope("Scope", budget=curator_pass.Budget.unbounded())
    assert second["redecided"] >= 1, second
    assert second["archives_opened"] == 0, second
    assert second["bytes_read"] == 0, second

    with Session(engine) as session:
        after = curator_cache.get_measure(session, stored_path)

    assert after["decision_json"] == before["decision_json"], (
        "a scoped re-decide of an unchanged archive must not move a single byte"
    )
    assert after["decision_digest"] == before["decision_digest"], (
        "a churned digest is an assessment row that never happened"
    )
    assert count("curator_assessment") == assessments_before, (
        "an unchanged decision appends no history"
    )


# --- the write-lock proof (Mf-znzp) ----------------------------------------
#
# The P0: the pass opened a write transaction with its first cache write and held
# it across the archive reads, so every other writer in the process sat out its
# `busy_timeout=10000` and failed with `database is locked`. The signal below is
# binary, not timing: a second connection that writes with `busy_timeout=0`
# succeeds instantly when no write transaction is open and fails instantly when
# one is.


def _create_probe_table() -> None:
    """One table the probe can INSERT into, on its own connection, before the pass."""
    conn = sqlite3.connect(db.engine.url.database, isolation_level=None, timeout=0)
    try:
        conn.execute("CREATE TABLE IF NOT EXISTS probe_writer (note TEXT)")
    finally:
        conn.close()


def _probe() -> None:
    """Try to WRITE from a second connection with busy_timeout=0.

    This is the binary signal: ~0.02 ms when no write transaction is open,
    `database is locked` in ~0.01 ms when one is. Not a timing assertion.
    """
    path = db.engine.url.database
    conn = sqlite3.connect(path, isolation_level=None, timeout=0)
    try:
        conn.execute("PRAGMA busy_timeout=0")
        conn.execute("INSERT INTO probe_writer (note) VALUES ('probe')")
    finally:
        conn.close()


def test_no_write_transaction_is_open_while_the_pass_harvests(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-1: a second writer may write at the exact moment the pass harvests.

    Two directory rows, each with an archive, so the harvest is called per row.
    The probe runs BEFORE the real harvest: the pass must have committed its cache
    writes before it reads a single archive member.
    """
    for name in ("Maker One", "Maker Two"):
        root = bundle(isolated_storage, name)
        zip_with_doc(root / "instructions.zip")
    _create_probe_table()
    real_harvest = proposal_engine.harvest_documents
    harvests = 0

    def probe_then_harvest(*args, **kwargs):
        nonlocal harvests
        _probe()
        harvests += 1
        return real_harvest(*args, **kwargs)

    monkeypatch.setattr(proposal_engine, "harvest_documents", probe_then_harvest)

    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert result["archives_opened"] >= 2, result
    assert harvests >= 2, harvests
    assert result["repeeked"] >= 2, result


def test_the_same_probe_fails_when_a_write_is_left_open(isolated_storage: Path) -> None:
    """AC-2: the AC-1 probe is not vacuous - an open writer makes it fail.

    Without this, a probe that always succeeded would pin nothing. This is what a
    write transaction left open across the survey looks like from the outside.
    """
    _create_probe_table()
    with Session(engine) as session:
        curator_cache.upsert_measure(session, path="locked", fingerprint="f")
        with pytest.raises(sqlite3.OperationalError, match="database is locked"):
            _probe()
        session.rollback()


def _wrap_probing(monkeypatch: pytest.MonkeyPatch, module, name: str, calls: dict, probes: dict) -> None:
    real = getattr(module, name)

    def probing(*args, **kwargs):
        calls[name] = calls.get(name, 0) + 1
        _probe()
        probes[name] = probes.get(name, 0) + 1
        return real(*args, **kwargs)

    monkeypatch.setattr(module, name, probing)


def test_a_second_connection_can_write_at_every_io_boundary_of_a_pass(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-9: each of the eight blocking engine/service reads is preceded by a commit.

    The tree reaches all eight: two directory rows with an archive each
    (`measure`/`harvest_documents`/`read_dir`), an archive row of its own
    (`open_archive`/`measure_archive`), a same-stem sibling zip whose entry names
    match (`twin_verified`) and one whose payload does not (`_stem_pair_verified`),
    and a renamed zip whose single common entry root is a sibling row's name
    (`entry_root_verified`).
    """
    for name in ("Maker One", "Maker Two"):
        root = bundle(isolated_storage, name)
        zip_with_doc(root / "instructions.zip")

    with zipfile.ZipFile(isolated_storage / "models-only.zip", "w") as archive:
        archive.writestr("README.txt", "Created by Grimhollow Forge.\n")
        archive.writestr("a.stl", "solid a\n")

    twin = bundle(isolated_storage, "Twin Bundle")
    with zipfile.ZipFile(isolated_storage / "Twin Bundle.zip", "w") as archive:
        for entry in sorted(twin.iterdir()):
            archive.writestr(entry.name, entry.read_bytes())

    write(isolated_storage / "Stem Only" / "notes.txt", b"print at 0.2mm")
    with zipfile.ZipFile(isolated_storage / "Stem Only.zip", "w") as archive:
        archive.writestr("something-else.stl", STL)

    clockwork_dir = isolated_storage / "import" / "17_ClockworkMonster"
    entries = {f"17_ClockworkMonster/part{index:02d}.stl": STL for index in range(12)}
    entries["17_ClockworkMonster/render0.png"] = b"p" * 60
    entries["17_ClockworkMonster/render1.png"] = b"p" * 80
    for rel, payload in entries.items():
        write(clockwork_dir.parent / rel, payload)
    with zipfile.ZipFile(isolated_storage / "import" / "17_Hollow Reach - ClockworkMonster Tower.zip", "w") as archive:
        for rel, payload in entries.items():
            archive.writestr(rel, payload)

    _create_probe_table()
    calls: dict = {}
    probes: dict = {}
    for name in (
        "measure",
        "measure_archive",
        "open_archive",
        "harvest_documents",
        "read_dir",
    ):
        _wrap_probing(monkeypatch, proposal_engine, name, calls, probes)
    for name in ("twin_verified", "_stem_pair_verified", "entry_root_verified"):
        _wrap_probing(monkeypatch, bundle_service, name, calls, probes)

    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert probes == calls, f"every probe succeeded: {probes!r} vs {calls!r}"
    assert set(calls) == {
        "measure", "measure_archive", "open_archive", "harvest_documents", "read_dir",
        "twin_verified", "_stem_pair_verified", "entry_root_verified",
    }, calls
    assert all(count >= 1 for count in calls.values()), calls


def test_prune_vanished_stats_every_path_before_it_deletes_any(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-10: the prune's survey does the filesystem I/O before the first DELETE.

    A vanished archive owns a row in BOTH tables (its decision and its evidence), so
    the survey stats `gone.zip` once per table - and the observer row below pins the
    order: at every stat, nothing had been deleted yet.
    """
    with zipfile.ZipFile(isolated_storage / "gone.zip", "w") as archive:
        archive.writestr("README.txt", "Created by Grimhollow Forge.\n")
        archive.writestr("a.stl", "solid a\n")
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    with Session(engine) as session:
        assert curator_cache.get_archive(session, "gone.zip") is not None
    (isolated_storage / "gone.zip").unlink()

    _create_probe_table()
    gone = isolated_storage / "gone.zip"
    real_exists = Path.exists
    surveyed: list[tuple[bool, bool]] = []

    def probing_exists(self):
        if self == gone:
            _probe()
            with Session(engine) as observer:
                surveyed.append((
                    curator_cache.get_measure(observer, "gone.zip") is not None,
                    curator_cache.get_archive(observer, "gone.zip") is not None,
                ))
        return real_exists(self)

    monkeypatch.setattr(Path, "exists", probing_exists)

    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert surveyed == [(True, True), (True, True)], (
        "both tables were surveyed while both rows were still there - no probe ran "
        "after the first DELETE"
    )
    assert result["exhausted"] is False, result
    with Session(engine) as session:
        assert curator_cache.get_archive(session, "gone.zip") is None, "the row was pruned"
        assert curator_cache.get_measure(session, "gone.zip") is None, "and its decision row"


def test_a_checkpoint_between_two_upserts_leaves_one_row(isolated_storage: Path) -> None:
    """AC-11: the stamp lands as an UPDATE on the row the previous batch INSERTed.

    Driven through the real methods. Removing the checkpoint between the two
    halves leaves one batch, so `stats.batches` pins the commit; making the second
    upsert INSERT again hits the `path` PRIMARY KEY instead of updating.
    """
    zip_with_doc(isolated_storage / "tree.zip")
    stat = curator_cache.TreeStat(isolated_storage)
    current = int(proposal_engine.DOC_READER_VERSION)
    passed = curator_pass._Pass(
        "",
        budget=curator_pass.Budget.unbounded(),
        run_id="checkpoint",
        max_entries=None,
        now="2026-01-01T00:00:00",
    )
    with Session(engine) as session:
        passed._pass_session = session
        passed._load_cache(session)
        passed._prepare_archives(session, stat)
        passed._checkpoint(session)
        assert passed.stats.batches == 1
        # As if a previous pass peeked it under an older reader: only the two
        # archive halves, which is exactly what `_stamp_archive_versions` writes.
        passed._archives["tree.zip"] = {
            **passed._archive_rows["tree.zip"],
            "path": "tree.zip",
            "read_at": "2025-01-01T00:00:00",
            "doc_reader_version": current - 1,
            "reader_stamp": passed.reader_stamp,
        }
        passed._stamp_archive_versions(session)
        passed._checkpoint(session)
        assert passed.stats.batches == 2, "the stamp was committed as its own batch"
        row = session.execute(
            text("SELECT COUNT(*) AS total, MAX(doc_reader_version) AS version "
                 "FROM curator_archive WHERE path = 'tree.zip'")
        ).one()
    assert row[0] == 1, "one row, updated - not a second INSERT"
    assert row[1] == current, "and it carries the new doc_reader_version"


# --- the archive class and the DOOR, not just `.zip` (Mf-cme8 chunk 4b) -------
#
# An archive row's only doors are extract-based, so a row is offered only when THIS
# HOST has a streaming backend for its format. Two facts that used to collapse into
# `unreadable-archive` are named apart - `no-backend` is about the host, and the
# operator fixes it by installing `libarchive-tools`/`bsdtar` - and the streaming
# backend is part of the archive's identity, so installing or removing it re-decides
# the row even when the LISTING probe cannot see the change (a listing reader and
# `bsdtar` both LIST a `.7z`; only a streaming backend can hand out one member).

ARCHIVE_FIXTURES = Path(__file__).parent / "fixtures" / "archives"
SEVEN_ZIP_FIXTURE = ARCHIVE_FIXTURES / "sample-7z.7z"


def write_7z(path: Path) -> None:
    """A real `.7z` at ``path``: the committed fixture, copied.

    `fixtures/archives/sample-7z.7z` is checked in (see that directory's README)
    and read only through `proposal_engine`, so this pass is testable on a host
    with no optional reader. Its own members are `README.txt`, `models/part.stl`
    and `__MACOSX/._part.stl` - asserted from the archive itself, never from a
    shape this helper invented.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    if not SEVEN_ZIP_FIXTURE.exists():
        pytest.skip("missing curiarium/api/tests/fixtures/archives/sample-7z.7z (Mf-cme8 chunk 6)")
    shutil.copyfile(SEVEN_ZIP_FIXTURE, path)


def archive_door_required(*suffixes: str):
    """Skip a test when this host cannot EXTRACT any of these formats."""
    missing = [suffix for suffix in suffixes if not proposal_engine.archive_extractable(suffix)]
    return pytest.mark.skipif(
        bool(missing),
        reason=f"this host has no streaming backend for {missing} (Mf-cme8)",
    )


seven_zip_door_required = archive_door_required(".7z")


@pytest.fixture(autouse=True)
def _fresh_backend_probe():
    """Never inherit a probed backend answer, before or after a test."""
    proposal_engine.reset_backend_probe()
    yield
    proposal_engine.reset_backend_probe()


def archive_decision(path: str) -> dict:
    """The cached decision for one archive row, parsed."""
    with Session(engine) as session:
        row = curator_cache.get_measure(session, path)
    assert row is not None and row["decision_json"], f"{path} has no cached decision"
    return json.loads(row["decision_json"])


def archive_row(path: str) -> dict:
    with Session(engine) as session:
        row = curator_cache.get_archive(session, path)
    assert row is not None, f"{path} has no archive identity row"
    return row


@seven_zip_door_required
def test_a_seven_zip_in_the_storage_is_a_cached_archive_candidate(
    isolated_storage: Path,
) -> None:
    """A `.7z` at the top level is a ROW of its own with a door this host can run.

    Mutation: gate the row on `ext == ".zip"` (the old census) and this archive is
    never measured, never cached, and never offered - an archive the library holds
    with no row to act on. `is_archive` is what routes it to the create's archive
    shapes instead of the folder door.
    """
    write_7z(isolated_storage / "Vase.7z")

    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    assert result["archives_total"] >= 1, result
    decision = archive_decision("Vase.7z")
    assert decision["kind"] == "archive"
    assert decision["reading"] != bundle_service.REFUSAL_NO_BACKEND, decision["reading"]
    candidate = curator_pass.candidate_from_decision(decision)
    assert candidate is not None, decision
    assert candidate.is_archive is True
    assert candidate.key == "Vase.7z", "an archive's key IS its path"
    assert archive_row("Vase.7z")["ext"] == ".7z"


def test_a_seven_zip_with_no_streaming_backend_is_no_backend_not_unreadable(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A host with no streaming backend states a HOST fact, and offers no row.

    Mutation: record `unreadable-archive` here and the operator is told their
    archive is broken when the tool is what is missing; offer the row and they get
    an Extract that cannot run.
    """
    write_7z(isolated_storage / "Vase.7z")
    monkeypatch.setattr(proposal_engine, "_bsdtar_binary", lambda: None)

    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    decision = archive_decision("Vase.7z")
    assert decision["reading"] == bundle_service.REFUSAL_NO_BACKEND, decision
    assert decision["reading"] != bundle_service.REFUSAL_UNREADABLE_ARCHIVE
    assert curator_pass.candidate_from_decision(decision) is None
    assert result["archives_total"] >= 1, result


def test_a_seven_zip_that_reads_but_cannot_extract_is_still_no_backend(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The listing-without-a-door host: `peekable` is True all along, and no door.

    A reader that LISTS a `.7z` but cannot stream one member's bytes leaves
    `archive_peekable` True and `archive_extractable` False. The row is refused
    `no-backend` - not a candidate with a frozen door, and not `unreadable`.
    Mutation: derive the door from the listing probe and this row is offered an
    Extract whose every member is one whole-member allocation.
    """
    write_7z(isolated_storage / "Vase.7z")
    monkeypatch.setattr(proposal_engine, "_bsdtar_binary", lambda: None)
    monkeypatch.setattr(proposal_engine, "archive_peekable", lambda ext: True)

    assert proposal_engine.archive_peekable(".7z") is True, "the listing is readable"
    assert proposal_engine.archive_extractable(".7z") is False, "there is no extract door"

    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    decision = archive_decision("Vase.7z")
    assert decision["reading"] == bundle_service.REFUSAL_NO_BACKEND, decision
    assert curator_pass.candidate_from_decision(decision) is None
    assert archive_row("Vase.7z")["read_at"] is None, "a row with no door is never peeked"
    assert result["archives_total"] >= 1, result


@seven_zip_door_required
def test_installing_a_streaming_backend_promotes_a_refused_archive(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A listing-only host -> a streaming backend installed: the `.7z` becomes a row.

    `peekable` stays 1 across both passes - both hosts can LIST a `.7z` - so the
    only thing that moves is the streaming backend, and it MUST move the identity:
    mutation: fingerprint on the listing probe alone and the second pass replays the
    cached `no-backend` refusal forever, on a host that can now extract the archive.
    """
    write_7z(isolated_storage / "Vase.7z")
    real_bsdtar = proposal_engine._bsdtar_binary
    monkeypatch.setattr(proposal_engine, "archive_peekable", lambda ext: True)
    monkeypatch.setattr(proposal_engine, "_bsdtar_binary", lambda: None)

    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    first = archive_decision("Vase.7z")
    first_identity = archive_row("Vase.7z")
    with Session(engine) as session:
        first_fingerprint = curator_cache.get_measure(session, "Vase.7z")["fingerprint"]
    assert first["reading"] == bundle_service.REFUSAL_NO_BACKEND, first
    assert first_identity["peekable"] == 1, "the listing reader can open it"

    monkeypatch.setattr(proposal_engine, "_bsdtar_binary", real_bsdtar)
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    second = archive_decision("Vase.7z")
    second_identity = archive_row("Vase.7z")
    with Session(engine) as session:
        second_fingerprint = curator_cache.get_measure(session, "Vase.7z")["fingerprint"]
    candidate = curator_pass.candidate_from_decision(second)
    assert candidate is not None, second
    assert candidate.is_archive is True
    assert second_identity["peekable"] == 1, "and bsdtar can list it too - unchanged"

    # The fingerprint moved, and it moved on `stream_backend` alone: both are
    # computed from the SAME size/mtime/central directory of an untouched file.
    stable = {
        "size": second_identity["size"],
        "mtime_ns": second_identity["mtime_ns"],
        "central_directory_digest": second_identity["central_directory_digest"],
    }
    assert first_fingerprint != second_fingerprint, "the identity moved between the passes"
    assert first_fingerprint == curator_pass._archive_fingerprint(
        {**stable, "stream_backend": ""}
    ), "the first pass ran with no streaming backend"
    assert second_fingerprint == curator_pass._archive_fingerprint(
        {**stable, "stream_backend": "bsdtar"}
    ), "and the second with bsdtar - the only key that differs"


@seven_zip_door_required
def test_the_cached_duplicate_exemption_is_zip_only_in_the_curator_pass(
    isolated_storage: Path,
) -> None:
    """The CACHED half of the deliberate paired exemption (the Oracle's #3).

    `curator_pass._duplicate_groups` groups by `central_directory_digest`, a zip-only
    concept, so two byte-identical `.7z` files are BOTH rows and no group names
    either, while two byte-identical `.zip` files are one row plus exactly one group
    naming both paths. The pass exposes neither its group list nor its suppressed set
    directly, so the surface read here is `bundle_service.build_report`'s cached door:
    `bundles` is the pass's own row set, `duplicates` its `_duplicate_groups`
    projection, and `refused` the ledger it wrote.

    Mutation: bucket the cache by size alone (or share one digest rule across
    suffixes) and the two `.7z` copies collapse into a single row with a reclaimable
    group no door can honour.
    """
    write_7z(isolated_storage / "Widget.7z")
    shutil.copyfile(isolated_storage / "Widget.7z", isolated_storage / "Widget copy.7z")
    with zipfile.ZipFile(isolated_storage / "Gadget.zip", "w") as archive:
        archive.writestr("models/part.stl", STL)
        archive.writestr("README.txt", "print at 0.2mm\n")
    shutil.copyfile(isolated_storage / "Gadget.zip", isolated_storage / "Gadget copy.zip")

    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    report = bundle_service.build_report(limit=100)
    keys = {row["key"] for row in report["bundles"]}
    assert {"Widget.7z", "Widget copy.7z"} <= keys, (
        "a non-zip duplicate is offered twice: the cached grouping is zip-only on purpose"
    )
    assert not any(
        {"Widget.7z", "Widget copy.7z"} & set(group["paths"]) for group in report["duplicates"]
    ), f"a non-zip pair must never form a group: {report['duplicates']}"

    assert "Gadget.zip" in keys, "the authoritative zip copy stays a row"
    assert "Gadget copy.zip" not in keys, "the zip duplicate is suppressed, as today"
    assert [tuple(group["paths"]) for group in report["duplicates"]] == [
        ("Gadget.zip", "Gadget copy.zip")
    ], report["duplicates"]
    refused = {item["rel_path"]: item["rule"] for item in report["refused"]}
    assert refused["Gadget copy.zip"] == bundle_service.REFUSAL_DUPLICATE, refused


@seven_zip_door_required
def test_removing_the_streaming_backend_unseats_a_cached_candidate(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A candidate must not be replayed once its door is gone.

    The first pass makes the `.7z` a candidate. The streaming backend then
    disappears, leaving a listing reader (so `peekable` never moves and the cached
    decision would look reusable). Mutation: let `_reuse_archives` replay the
    candidate and the report offers an Extract this host can no longer run, forever.
    """
    write_7z(isolated_storage / "Vase.7z")

    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    first = archive_decision("Vase.7z")
    assert curator_pass.candidate_from_decision(first) is not None, first

    monkeypatch.setattr(proposal_engine, "_bsdtar_binary", lambda: None)
    # A listing reader outlives the stream: `peekable` never moves.
    monkeypatch.setattr(proposal_engine, "archive_peekable", lambda ext: True)
    assert archive_row("Vase.7z")["peekable"] == 1, "the peekable bit does not move"

    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())

    second = archive_decision("Vase.7z")
    assert second["reading"] == bundle_service.REFUSAL_NO_BACKEND, second
    assert curator_pass.candidate_from_decision(second) is None, (
        "a cached candidate whose door is gone must not be served"
    )


def test_a_cached_archive_row_without_is_archive_is_still_an_archive(
    isolated_storage: Path,
) -> None:
    """A payload written before `is_archive` existed is not an unresolved directory.

    Mutation: default `is_archive` to False and a legacy cache row sends an archive
    through the folder door - the create then offers "scan this folder" for a file.
    """
    root = bundle(isolated_storage, "Maker Bundle")
    facts = proposal_engine.measure(str(root), "Maker Bundle")
    legacy = {
        "kind": "archive",
        "facts": curator_cache.facts_to_json(facts),
        "options": [],
        "candidate": {
            "key": "Vase.7z",
            "rel": "Vase.7z",
            "files": [],
            "archive_path": None,
            "entry_root": None,
            "twin_verified": None,
        },
    }

    candidate = curator_pass.candidate_from_decision(legacy)
    assert candidate is not None
    assert candidate.is_archive is True

    legacy["kind"] = "directory"
    folder = curator_pass.candidate_from_decision(legacy)
    assert folder is not None
    assert folder.is_archive is False, "a directory row stays a directory row"


# --- Mf-10ov: the per-library import area through a real pass ----------------

def test_a_pass_walks_through_the_configured_import_area(
    isolated_storage: Path,
) -> None:
    """Area `inbox`: the pass makes no row for it, rows for its children, cached.

    Mutation: leave the transparent test on the deleted constant and the configured
    folder becomes one row (its children never appear in the queue).
    """
    root = isolated_storage
    for name in ("Drop One", "Drop Two"):
        bundle(root / "inbox", name)
    settings_service.set_import_area("inbox")
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()

    result = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert result["measured"] >= 1, result
    report = bundle_service.build_report(limit=1000)
    keys = {row["key"] for row in report["bundles"]}
    assert "inbox" not in keys
    assert {"inbox/Drop One", "inbox/Drop Two"} <= keys, sorted(keys)
    refused = {item["rel_path"]: item["rule"] for item in report["refused"]}
    assert refused["inbox"] == bundle_service.REFUSAL_CONTAINER


def test_a_facts_none_stub_is_re_measured_when_the_setting_changes(
    isolated_storage: Path,
) -> None:
    """A cached facts-None `import-area` stub is re-measured, not re-decided forever.

    `_decide_directory` takes the re-decide branch ONLY when `facts is not None`;
    a facts-None stub falls through to the measure branch and is counted as
    `measured`, never `redecided`. Mutation: re-decide a facts-None row (keeping the
    reading it had) or guard the measure branch on facts and the transparent folder
    keeps its stale refusal forever.

    Mutation: restore the `if status.needs_decide` unconditional return and the
    second pass reports `redecided` while the reading stays `import-area`.
    """
    root = isolated_storage
    bundle(root, "import")
    first = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert first["measured"] == 0, first

    with Session(engine) as session:
        row = curator_cache.get_measure(session, "import")
    assert row is not None and row["decision_json"], row
    decision = json.loads(row["decision_json"])
    assert decision["reading"] == bundle_service.REFUSAL_IMPORT_AREA
    assert decision["facts"] is None, "the transparent folder stored a facts-None stub"

    settings_service.set_import_area("inbox")
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()

    second = curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    assert second["measured"] == 1, second
    assert second["redecided"] == 0, (
        "a facts-None line is measured, not counted in the facts-present re-decide branch"
    )
    with Session(engine) as session:
        row = curator_cache.get_measure(session, "import")
    decision = json.loads(row["decision_json"])
    assert decision["reading"] != bundle_service.REFUSAL_IMPORT_AREA, decision
    assert decision.get("facts") is not None, "the row was re-measured from disk"


def test_a_cached_row_reports_stale_curator_on_a_bump_and_stale_vocab_on_an_area_edit(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Freshness order: curator_version -> rule stamp -> vocab -> system vocab.

    After the `Mf-10ov` version bump (`CURATOR_VERSION` 7) a row reports
    `STALE_CURATOR`; after a plain `curator.import_area` change (no bump) both
    vocabulary revisions move and the FIRST reason is `STALE_VOCAB`, never
    `STALE_RULES`/`STALE_SYSTEM_VOCAB`. Mutation: reorder `freshness()` and one of
    the four fabricated rows below names the wrong freshness.
    """
    root = isolated_storage
    bundle(root, "Maker Bundle")
    curator_pass.run_scope("", budget=curator_pass.Budget.unbounded())
    with Session(engine) as session:
        row = curator_cache.get_measure(session, "Maker Bundle")
    assert row is not None and row["decision_json"]

    def fresh(fields: dict, *, fingerprint_value: str | None = None, stamps: dict | None = None):
        return curator_cache.freshness(
            fields,
            fingerprint_value=fingerprint_value,
            max_entries=bundle_service.MAX_SCAN_ENTRIES,
            stamps=stamps,
        )

    assert fresh(
        row, fingerprint_value=row["fingerprint"]
    ) is curator_cache.Freshness.FRESH

    with monkeypatch.context() as patched:
        patched.setattr(
            proposal_engine, "CURATOR_VERSION", int(proposal_engine.CURATOR_VERSION) + 1
        )
        assert fresh(
            row, fingerprint_value=row["fingerprint"]
        ) is curator_cache.Freshness.STALE_CURATOR

    settings_service.set_import_area("inbox")
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()
    assert fresh(
        row, fingerprint_value=row["fingerprint"]
    ) is curator_cache.Freshness.STALE_VOCAB
    assert row["system_vocab_revision"] != curator_cache.system_vocab_revision(), (
        "both vocabulary axes move on an import-area edit; STALE_VOCAB still wins"
    )

    stamps = {
        "curator_version": int(proposal_engine.CURATOR_VERSION),
        "doc_reader_version": int(proposal_engine.DOC_READER_VERSION),
        "rule_set_stamp": str(proposal_engine.RULE_SET_STAMP),
        "vocab_revision": 10,
        "system_vocab_revision": 20,
    }
    base = {
        **row,
        "doc_reader_version": stamps["doc_reader_version"],
        "options_json": curator_cache.options_json(bundle_service.MAX_SCAN_ENTRIES),
    }
    all_old = {
        **base,
        "curator_version": stamps["curator_version"] - 1,
        "rule_set_stamp": "old-rule-stamp",
        "vocab_revision": 1,
        "system_vocab_revision": 1,
    }
    assert fresh(all_old, stamps=stamps) is curator_cache.Freshness.STALE_CURATOR
    old_rules = {
        **base,
        "curator_version": stamps["curator_version"],
        "rule_set_stamp": "old-rule-stamp",
        "vocab_revision": 1,
        "system_vocab_revision": 1,
    }
    assert fresh(old_rules, stamps=stamps) is curator_cache.Freshness.STALE_RULES
    old_vocab = {
        **base,
        "curator_version": stamps["curator_version"],
        "rule_set_stamp": stamps["rule_set_stamp"],
        "vocab_revision": 1,
        "system_vocab_revision": 1,
    }
    assert fresh(old_vocab, stamps=stamps) is curator_cache.Freshness.STALE_VOCAB
    old_system = {
        **base,
        "curator_version": stamps["curator_version"],
        "rule_set_stamp": stamps["rule_set_stamp"],
        "vocab_revision": stamps["vocab_revision"],
        "system_vocab_revision": 1,
    }
    assert fresh(old_system, stamps=stamps) is curator_cache.Freshness.STALE_SYSTEM_VOCAB
