"""The SUGGESTION key: `vocab_key` folds leet digits, and PLACEMENT never sees it.

Two key spaces live in the engine and this file is the boundary between them:

* `vocab_key(name)` is the SUGGESTION key - `fold_name` plus the leet fold, and nothing
  else. It is used by four things: the `maker_vocabulary` suggestions collapse, the
  suggestion-row identity in `vocabulary_service`, the similarity keys, and the
  `signpost` annotation a review row is read with;
* `fold_name(name)` is the PLACEMENT key - `LibraryVocabulary`, `placement()` and every
  rule that decides where a row goes - and it is UNCHANGED, byte for byte.

The four invariants pinned here:

* a digit is a typo for a letter only inside a token that also carries a letter, so
  `V3LLM00R Forge` folds onto `Vellmoor Forge` while `Bot 1` stays `bot 1`;
* a PURE NUMERIC token is never folded, so `Bot 1` can never collide with `Bot L`;
* folding is idempotent and LOSSLESS: every spelling the tree used survives on the one
  collapsed record, and the witness counts of the collapsed spellings ADD;
* folding changes no placement decision, and the canonical spelling is the
  most-witnessed one, never all caps by preference.

Every fixture name is INVENTED (`V3LLM00R Forge`, `Vellmoor Forge`, `MOTH Studios`,
`Bot 1`, `Wave 5`, `Set 0`, `Grimhollow Forge`). A test that only passes because of one
operator's library would be teaching the engine that name, and
`tests/fixtures/no_library_vocabulary.json` is the audit that refuses it.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from sqlalchemy import text
from sqlmodel import Session

import audit
import curator_cache
import db
import library_scan
import models
import proposal_engine
import vocabulary_service
from db import engine
from migrations import run_migrations

LEET = "V3LLM00R Forge"
PLAIN = "Vellmoor Forge"
LOWERED = "vellmoor  forge"
MOTH = "MOTH Studios"

# One tree, three spellings of ONE name, spread over nine drops: six typed with the
# digits, two in sentence case, one typed with a double space. Six drops cannot share a
# single directory name on one filesystem, so each is its own drop - which is how a
# maker's six deliveries actually arrive (`<maker> - <product>`).
FOLDING_DROPS = {
    LEET: ("Ruins", "Bridge", "Tower", "Gate", "Well", "Keep"),
    PLAIN: ("Shrine", "Altar"),
    LOWERED: ("Crypt",),
}

# Children before parents, and EVERY table `suggest()` reads: a folder row is a
# WITNESS now (Mf-hjl5 rebuilds the walk from cached rows), so one left behind by a
# test would be a drop the next test never seeded. The order is the truncation order.
_TABLES = (
    "project_asset", "assetfile", "curator_measure", "project", "asset", "folder",
    "system", "maker",
)


@pytest.fixture(autouse=True)
def isolated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    storage = tmp_path / "storage"
    storage.mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    run_migrations(engine)
    _truncate()
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()
    yield storage
    _truncate()
    curator_cache.invalidate_vocab_revision()
    vocabulary_service.invalidate_current()


def _truncate() -> None:
    with Session(engine) as session:
        for table in _TABLES:
            session.execute(text(f"DELETE FROM {table}"))
        # The whole-library suggestion marker is a settings fact, not a row: a run
        # left marked by one test would tell the next one's empty queue that the
        # Curator had already looked.
        session.execute(
            text("DELETE FROM appconfig WHERE key = :key"),
            {"key": vocabulary_service.SUGGESTION_RUN_KEY},
        )
        session.commit()


def _ctx() -> audit.AuditContext:
    return audit.AuditContext(
        actor=audit.Actor("operator", "admin", "user", None),
        request_id="test",
        method="POST",
        path="/curator/vocabulary/decision",
    )


def _drop(root: Path, maker: str, product: str) -> None:
    folder = root / f"{maker} - {product}"
    folder.mkdir(parents=True)
    (folder / "model.stl").write_text("solid\n", encoding="utf-8")


def _cache_the_tree(root: Path) -> None:
    """Write the seeded directories down as the rows a scan leaves behind.

    `suggest()` reads CACHED FACTS (Mf-hjl5): the walk is rebuilt from the folder
    tree, the managed asset paths and the Curator's own measured rows, so a run lists
    no directory and cannot re-peek an archive. This module seeds a real tree for the
    readers that still walk one; the rows make the same tree visible to the cached
    reader. No assertion here changes.
    """
    with Session(engine) as session:
        known = {
            path for (path,) in session.execute(
                text("SELECT storage_path FROM folder WHERE storage_path IS NOT NULL")
            ).fetchall()
        }
        for path in sorted(root.rglob("*")):
            if not path.is_dir():
                continue
            rel = path.relative_to(root).as_posix()
            if rel in known:
                continue
            known.add(rel)
            session.add(models.Folder(name=path.name, storage_path=rel))
        session.commit()


def _folding_tree(root: Path) -> Path:
    for maker, products in FOLDING_DROPS.items():
        for product in products:
            _drop(root, maker, product)
    _cache_the_tree(root)
    return root


def _suggest() -> dict:
    with Session(engine) as session:
        return vocabulary_service.suggest(session, _ctx(), scope="", actor="operator")


def test_vocab_key_folds_leet_and_the_placement_key_does_not() -> None:
    """ACCEPTANCE: three spellings, ONE suggestion key, and `fold_name` unmoved.

    `vocab_key` is `_vendor_key` plus the leet fold: the case and whitespace collapse
    was already there, and the ONLY thing this ticket adds to the suggestion key is the
    digit substitution. `fold_name` keeps its old answers on the same table, and
    `v3llm00r forge` / `vellmoor forge` stay two keys in that space.

    Mutation: fold a digit in `fold_name` and every placement rule starts reading a key
    the folder tree does not have; skip the fold in `vocab_key` and the operator is
    asked about one company twice.
    """
    assert proposal_engine.vocab_key(LEET) == "vellmoor forge"
    assert proposal_engine.vocab_key(PLAIN) == "vellmoor forge"
    assert proposal_engine.vocab_key(LOWERED) == "vellmoor forge"
    assert proposal_engine.vocab_key(MOTH) == "moth studios"

    assert proposal_engine.fold_name(LEET) == "v3llm00r forge"
    assert proposal_engine.fold_name(PLAIN) == "vellmoor forge"
    assert proposal_engine.fold_name(LOWERED) == "vellmoor forge"
    assert proposal_engine.fold_name(LEET) != proposal_engine.fold_name(PLAIN)
    assert proposal_engine.vocab_key(LEET) != proposal_engine.fold_name(LEET)


def test_a_pure_numeric_token_is_never_leet_folded() -> None:
    """ACCEPTANCE: a digit with no letter beside it is a NUMBER, not a typo.

    `1 -> l`, `5 -> s` and `0 -> o` fire only inside a token that also contains a
    letter, so `Bot 1` stays `bot 1`, `Wave 5` stays `wave 5` and `Set 0` stays `set 0`.
    In a maker's name a digit is a typo for a letter; in a product's name it is a
    release code, and `Bot 1` / `Bot L` are two different makers.

    Mutation: translate every digit and `Set 0` folds onto `Set O`, so confirming one
    part number silently claims the next.
    """
    assert proposal_engine.vocab_key("Bot 1") == "bot 1"
    assert proposal_engine.vocab_key("Bot L") == "bot l"
    assert proposal_engine.vocab_key("Wave 5") == "wave 5"
    assert proposal_engine.vocab_key("Wave S") == "wave s"
    assert proposal_engine.vocab_key("Set 0") == "set 0"
    assert proposal_engine.vocab_key("Set O") == "set o"

    assert proposal_engine.vocab_key("Bot 1") != proposal_engine.vocab_key("Bot L")
    assert proposal_engine.vocab_key("Wave 5") != proposal_engine.vocab_key("Wave S")
    assert proposal_engine.vocab_key("Set 0") != proposal_engine.vocab_key("Set O")


def test_folding_is_idempotent_and_keeps_every_spelling(isolated: Path) -> None:
    """ACCEPTANCE: one row, nine witnesses, three spellings - and folding twice is folding once.

    The measured premise, stated rather than implied: two of the three spellings differ
    only by CASE and WHITESPACE and already collapse into ONE vendor key today
    (`vellmoor forge`); the third differs by the digit substitution as well, which is
    the only thing this ticket adds to the key. So the before/after is 2 suggestion
    keys -> 1, and the witness counts are SUMMED across those two keys (6 + 3 -> 9),
    not 3 -> 1. The spellings are ride-alongs on the record, not additional rows:
    `witness_rows` is 9 and the row carries the other two in `aliases_json`.

    Mutation: keep the collapse in fold space and `suggest()` writes two rows for one
    company; keep only the canonical spelling and the queue cannot show the operator
    which spellings it decided about.
    """
    for name in (LEET, PLAIN, LOWERED, MOTH, "Bot 1", "Wave 5", "Set 0"):
        folded = proposal_engine.vocab_key(name)
        assert proposal_engine.vocab_key(folded) == folded, name

    _folding_tree(isolated)
    assert _suggest()["suggested"] == 1

    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    assert len(rows) == 1, "one name is one row, however many ways it was typed"
    row = rows[0]
    assert row["canonical_name"] == LEET, "the most-witnessed spelling is the name"
    assert row["witness_rows"] == 9, "6 + 3 witnesses, summed across the two vendor keys"
    assert row["aliases"] == [PLAIN, PLAIN.casefold()]

    walk = proposal_engine.maker_vocabulary(proposal_engine.scan_levels(str(isolated)))
    assert list(walk["suggestions"]) == ["vellmoor forge"], "2 suggestion keys -> 1"
    assert len(walk["suggestions"]["vellmoor forge"]["spellings"]) == 3
    assert walk["suggestions"]["vellmoor forge"]["count"] == 9


def test_the_canonical_spelling_is_the_most_witnessed_and_never_all_caps() -> None:
    """ACCEPTANCE: witnesses first, then a shouty spelling loses a tie, then first seen.

    The operator's ranking, not a machine's: the spelling the tree used most often is
    the name; when two spellings were used equally the all-caps one is a formatting
    accident rather than evidence, and the lowercase one is what a person wrote
    deliberately; a remaining tie goes to the FIRST SEEN, because only a strict
    improvement replaces the current best.

    Mutation: prefer all caps and every collapsed name is shouted; sort by casefold and
    the first-seen tie-break disappears into alphabetical order.
    """
    assert proposal_engine._suggested_canonical({"MOTH STUDIOS": 6, "moth studios": 3}) == "MOTH STUDIOS"
    assert proposal_engine._suggested_canonical({"MOTH STUDIOS": 3, "moth studios": 3}) == "moth studios"
    assert proposal_engine._suggested_canonical({"moth studios": 3, "MOTH STUDIOS": 3}) == "moth studios"
    # A full tie with no caps in play at all: insertion order IS first seen, and only a
    # strict improvement may replace the current best. Two different spellings, so
    # casefold order and insertion order disagree - which is what makes this pin the
    # tie-break rather than the alphabet.
    assert proposal_engine._suggested_canonical(
        {"Vellmoor Forge": 3, "Moth Studio": 3}
    ) == "Vellmoor Forge"
    assert proposal_engine._is_all_caps("MOTH STUDIOS") is True
    assert proposal_engine._is_all_caps("moth studios") is False
    assert proposal_engine._is_all_caps("Bot 1") is False, "a spelling with no letter is not all caps"


def test_folding_never_changes_a_placement_decision(isolated: Path) -> None:
    """ACCEPTANCE: the third accumulator moves; the first two do not.

    Two halves, both measured on real tmp trees. The first is the placement QUESTION:
    `V3LLM00R Forge` and `Vellmoor Forge` are one suggestion key and two PLACEMENT keys,
    so a confirmed `Vellmoor Forge` places its own drops (the control, at 1 move each)
    and does NOT claim the leet twin (0 moves, no maker, top level). A placement rule
    reading `vocab_key` would file a typo under the wrong company - the exact file move
    this two-key design exists to prevent.

    The second half is the one the collapse is allowed to change: on the nine-drop
    folding tree `makers` and `candidates` are the FOLD-space answer, byte for byte what
    the walk produced before the collapse existed, while `suggestions` holds ONE record
    for the same drops. Mutation: build the collapse in fold space and `candidates`
    gains a `1 -> l` key the folder tree does not have.
    """
    library = proposal_engine.LibraryVocabulary(
        makers={"bot l": "Bot L", "vellmoor forge": "Vellmoor Forge"},
    )

    leet_root = isolated / "leet"
    for name in ("Bot 1", "Bot L", "V3LLM00R Forge"):
        folder = leet_root / name
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")
    leet_rows = {
        row["current"]: row
        for row in proposal_engine.placement_rows(str(leet_root), library=library)["rows"]
    }
    assert leet_rows["Bot 1"]["maker"] is None, "`Bot 1` is not `Bot L`, however one edit apart"
    assert leet_rows["Bot 1"]["moves"] == 0
    assert leet_rows["Bot 1"]["undecided"] == "casing-variant", "flagged for a person, never merged"
    assert leet_rows["V3LLM00R Forge"]["maker"] is None, "the confirmed `Vellmoor Forge` must not claim it"
    assert leet_rows["V3LLM00R Forge"]["parent"] == ""
    assert leet_rows["V3LLM00R Forge"]["moves"] == 0

    plain_root = isolated / "plain"
    for product in ("Ruins", "Bridge", "Tower"):
        _drop(plain_root, PLAIN, product)
    _drop(plain_root, LEET, "Gate")
    plain_rows = {
        row["current"]: row
        for row in proposal_engine.placement_rows(str(plain_root), library=library)["rows"]
    }
    for product in ("Ruins", "Bridge", "Tower"):
        placed = plain_rows[f"{PLAIN} - {product}"]
        assert placed["maker"] == PLAIN, "the control: this library member DOES place its own drops"
        assert placed["moves"] == 1
    assert plain_rows[f"{LEET} - Gate"]["maker"] is None
    assert plain_rows[f"{LEET} - Gate"]["moves"] == 0

    folding_root = _folding_tree(isolated / "folding")
    walk = proposal_engine.maker_vocabulary(proposal_engine.scan_levels(str(folding_root)))
    assert walk["makers"] == {}, "not one spelling reached the floor with a document behind it"
    assert walk["candidates"] == {
        "v3llm00r forge": {
            "canonical": LEET,
            "count": 6,
            "twins_ignored": 0,
            "where": ["."],
            "source": "candidate",
            "positions": {"prefix": 6},
            "evidence": (
                "6 distinct drop(s) at prefix 6; a run names a folder only when it is "
                "confirmed or reaches 3 drops at one position AND a document states it, "
                "so this one names nothing"
            ),
        },
        "vellmoor forge": {
            "canonical": PLAIN,
            "count": 3,
            "twins_ignored": 0,
            "where": ["."],
            "source": "candidate",
            "positions": {"prefix": 3},
            "evidence": (
                "3 distinct drop(s) at prefix 3; a run names a folder only when it is "
                "confirmed or reaches 3 drops at one position AND a document states it, "
                "so this one names nothing"
            ),
        },
    }
    assert list(walk["suggestions"]) == ["vellmoor forge"], "the third accumulator is the one that moves"
