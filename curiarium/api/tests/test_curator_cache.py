"""The cache's freshness keys, bottom-up fingerprints, and facts round-trip.

The invalidation matrix is the ticket's contract, so each row is asserted against
`curator_cache.freshness` directly, and the deep-file rule is a real tree: a change
inside `a/b` must move `a/b`, `a`, and the root, and NOT a sibling subtree.
"""

import json
from pathlib import Path

import pytest

import curator_cache
import proposal_engine

STL = b"solid part\nendsolid part\n"


def write(path: Path, payload: bytes = STL) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)


def tree(root: Path) -> None:
    write(root / "a" / "b" / "part.stl")
    write(root / "a" / "other.stl")
    write(root / "sibling" / "x" / "thing.stl")


def fingerprints(root: Path) -> dict:
    stat = curator_cache.TreeStat(root)
    return dict(stat.fingerprints)


def test_a_deep_file_change_moves_its_ancestors_and_only_its_ancestors(tmp_path: Path) -> None:
    root = tmp_path / "storage"
    tree(root)
    before = fingerprints(root)
    write(root / "a" / "b" / "new-part.stl")
    after = fingerprints(root)

    changed = {path for path in before if before[path] != after[path]}
    assert changed == {"", "a", "a/b"}, changed
    assert before["sibling/x"] == after["sibling/x"]
    assert before["sibling"] == after["sibling"]


def test_a_new_git_directory_moves_its_parent_but_is_not_descended(tmp_path: Path) -> None:
    root = tmp_path / "storage"
    tree(root)
    before = fingerprints(root)
    write(root / "a" / ".git" / "HEAD", b"ref: refs/heads/main\n")
    after = fingerprints(root)

    assert before["a"] != after["a"], "a new .git is a new entry in a's listing"
    assert before[""] != after[""], "and therefore moves the root too"
    assert before["sibling"] == after["sibling"]
    assert "a/.git" not in after, "the walk lists .git but never descends into it"


def test_a_symlink_retarget_is_caught(tmp_path: Path) -> None:
    root = tmp_path / "storage"
    tree(root)
    link = root / "a" / "current"
    link.symlink_to("part.stl")
    before = fingerprints(root)
    link.unlink()
    link.symlink_to("other.stl")
    after = fingerprints(root)

    assert before["a"] != after["a"], "readlink's target is folded into the digest"
    assert before["a/b"] == after["a/b"]


def cached_row(**overrides) -> dict:
    row = {
        "decision_json": "{}",
        "fingerprint": "fp",
        "curator_version": 3,
        "doc_reader_version": 1,
        "rule_set_stamp": "rules",
        "vocab_revision": 0,
        "system_vocab_revision": 0,
        "options_json": curator_cache.options_json(100),
    }
    row.update(overrides)
    return row


STAMPS = {
    "curator_version": 3,
    "doc_reader_version": 1,
    "rule_set_stamp": "rules",
    "vocab_revision": 0,
    "system_vocab_revision": 0,
}


def fresh(row, *, fp="fp", max_entries=100):
    return curator_cache.freshness(row, fingerprint_value=fp, max_entries=max_entries, stamps=STAMPS)


@pytest.mark.parametrize(
    ("row", "expected", "measure", "peek", "decide"),
    [
        (None, curator_cache.Freshness.NEVER_MEASURED, True, True, False),
        (cached_row(), curator_cache.Freshness.FRESH, False, False, False),
        (cached_row(), curator_cache.Freshness.STALE_FINGERPRINT, True, True, False),
        (cached_row(curator_version=2), curator_cache.Freshness.STALE_CURATOR, False, False, True),
        (cached_row(doc_reader_version=0), curator_cache.Freshness.STALE_READER, True, True, False),
        (cached_row(rule_set_stamp="old"), curator_cache.Freshness.STALE_RULES, False, False, True),
        (cached_row(vocab_revision=-1), curator_cache.Freshness.STALE_VOCAB, False, False, True),
        # A SYSTEM edit re-reads local documents but peeks NO archive: measure yes,
        # peek no, decide no (the measure re-decides on its way through).
        (cached_row(system_vocab_revision=-1), curator_cache.Freshness.STALE_SYSTEM_VOCAB, True, False, False),
        (cached_row(options_json=curator_cache.options_json(50)), curator_cache.Freshness.STALE_OPTIONS, True, False, False),
    ],
)
def test_the_invalidation_matrix_is_mechanical(row, expected, measure, peek, decide) -> None:
    fp = "different" if expected is curator_cache.Freshness.STALE_FINGERPRINT else "fp"
    status = fresh(row, fp=fp)
    assert status is expected
    assert status.needs_measure is measure
    assert status.needs_peek is peek
    assert status.needs_decide is decide


def test_vocab_revision_is_a_real_revision_now() -> None:
    """The seam is gone: a fresh database still hashes to a stable non-zero revision.

    Mutation: return 0 again and a vocabulary edit stops re-deciding anything; the
    value is a 60-bit slice of a sha256, so 0 is not a value it can accidentally take.
    """
    from migrations import run_migrations

    run_migrations()
    revision = curator_cache.vocab_revision()
    assert revision != 0
    assert revision == curator_cache.vocab_revision(), "the accessor is memoised"
    curator_cache.invalidate_vocab_revision()
    assert curator_cache.vocab_revision() == revision


def test_facts_round_trip_to_the_same_canonical_decision(tmp_path: Path) -> None:
    """Decision equality, not byte equality: JSON restores lists where tuples were."""
    root = tmp_path / "bundle"
    write(root / "part.stl")
    write(root / "preview.jpg", b"j" * 20)
    (root / "README.md").write_text("# Maker Thing\nby the workshop\n", encoding="utf-8")

    facts = proposal_engine.measure(str(root), "bundle")
    options, reasons, repo = proposal_engine.propose(facts, frozenset(), git_timeout=0.01)
    payload = json.loads(json.dumps(curator_cache.facts_to_json(facts)))
    restored = curator_cache.facts_from_json(payload)
    again, reasons2, repo2 = proposal_engine.propose(restored, frozenset(), git_timeout=0.01)

    first = {
        "options": [curator_cache.option_to_json(option) for option in options],
        "facts": curator_cache.facts_to_json(facts),
    }
    second = {
        "options": [curator_cache.option_to_json(option) for option in again],
        "facts": curator_cache.facts_to_json(restored),
    }
    assert curator_cache.decision_digest(first) == curator_cache.decision_digest(second)
    assert [option.shape for option in options] == [option.shape for option in again]
    assert reasons == reasons2


def test_a_decision_digest_is_order_independent() -> None:
    left = {"b": 2, "a": {"y": 1, "x": 2}}
    right = {"a": {"x": 2, "y": 1}, "b": 2}
    assert curator_cache.decision_digest(left) == curator_cache.decision_digest(right)
    assert curator_cache.decision_digest(left) != curator_cache.decision_digest({"a": 1})


# --- the facts fingerprint: the fourth impact stamp (Mf-hzk7) ----------------------
#
# A stored impact answer is only current while the FACTS it was measured from are the
# same facts. The fingerprint names that set, and it is memoised per process - so every
# writer of `curator_measure` must clear the memo. A writer that forgot would let the
# queue report "computed, current" for an answer measured from facts that no longer
# exist; this test is that guarantee, one writer per statement.


def test_every_curator_measure_writer_clears_the_facts_fingerprint(tmp_path: Path) -> None:
    from sqlalchemy import text
    from sqlmodel import Session

    from db import engine
    from migrations import run_migrations

    run_migrations()
    with Session(engine) as session:
        session.execute(text("DELETE FROM curator_measure"))
        session.execute(text("DELETE FROM curator_archive"))
        session.commit()

        first = curator_cache.facts_fingerprint(session)
        assert len(first) == 64
        assert curator_cache._FACTS_CACHE["fingerprint"] == first, "the accessor memoises"

        # 1. INSERT - a facts row that did not exist.
        curator_cache.upsert_measure(session, path="a", decision_json='{"kind": "facts"}')
        session.commit()
        assert curator_cache._FACTS_CACHE["fingerprint"] is None, "the INSERT branch clears"
        second = curator_cache.facts_fingerprint(session)
        assert second != first

        # 2. UPDATE - the same row, decided differently.
        curator_cache.upsert_measure(session, path="a", decision_digest="d" * 64)
        session.commit()
        assert curator_cache._FACTS_CACHE["fingerprint"] is None, "the UPDATE branch clears"
        third = curator_cache.facts_fingerprint(session)
        assert third != second

        # 3. The journal append that travels with a measure write in one transaction.
        curator_cache.append_assessment(
            session,
            path="a",
            stamps=STAMPS,
            fingerprint_value="fp",
            decision={"kind": "facts"},
            digest="e" * 64,
            decided_at="2026-01-01T00:00:00+00:00",
            run_id=None,
        )
        assert curator_cache._FACTS_CACHE["fingerprint"] is None, "the journal append clears"
        assert curator_cache.facts_fingerprint(session) == third, "and no fact actually moved"

        # 4. DELETE - a row whose path is gone.
        assert curator_cache.prune_vanished(session, tmp_path) == 1
        session.commit()
        assert curator_cache._FACTS_CACHE["fingerprint"] is None, "the DELETE clears"
        assert curator_cache.facts_fingerprint(session) != third


def test_the_facts_fingerprint_scope_is_the_decided_rows_and_falls_back_to_the_json() -> None:
    """Exactly the rows the impact pass reads: `decision_json NOT NULL`.

    A stat-walk stub carries no decision, so adding one changes nothing the engine
    would decide from. A row whose `decision_digest` was never stored still carries a
    decision, so its JSON text is what the fingerprint folds instead - mutation: skip a
    NULL digest and a re-decided row keeps a fingerprint that predates it.
    """
    from sqlalchemy import text
    from sqlmodel import Session

    from db import engine
    from migrations import run_migrations

    run_migrations()
    with Session(engine) as session:
        session.execute(text("DELETE FROM curator_measure"))
        session.commit()
        curator_cache.upsert_measure(
            session, path="a", decision_json='{"kind": "facts", "reading": "bundle"}'
        )
        session.commit()
        decided = curator_cache.facts_fingerprint(session)

        curator_cache.upsert_measure(session, path="stub", fingerprint="fp")
        session.commit()
        assert curator_cache.facts_fingerprint(session) == decided, "a stub decides nothing"

        curator_cache.upsert_measure(
            session, path="a", decision_json='{"kind": "facts", "reading": "archive"}'
        )
        session.commit()
        assert curator_cache.facts_fingerprint(session) != decided, "the JSON is the fallback digest"
