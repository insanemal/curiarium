"""The similarity sibling: Jaro-Winkler, the max-form overlap, and the blocked walk.

`curiarium/api/name_similarity.py` holds the ARITHMETIC; `proposal_engine` holds every
RULE that reads it. This file pins the arithmetic, and the four invariants the whole
suggestion surface rests on:

* the token overlap is `|A n B| / max(|A|, |B|)`, DELIBERATELY not Jaccard: the pair a
  person must be shown (`moth studios` / `moth studio`) scores 0.5 here and 1/3 under
  Jaccard, which is below any sane floor, so the Jaccard form would hide the pair the
  ticket says must be visible;
* no single Jaro-Winkler number is the rule. `grimhollow` / `grim hollow forge` scores
  0.9176 and must be proposed (structurally), `kestrel works` / `kestrel forge` scores
  0.9077 and must not, so the prefix branch is load-bearing and `THRESHOLD` (0.93) sits
  between the nearest must-not and the nearest must-here (0.9833);
* two names are only ever asked about INSIDE one kind: what a name IS comes before
  whether two names are one, so `vocabulary_service.proposals()` never pairs a maker
  with a system;
* blocking is a stated BLIND SPOT plus a hard cap, not a claim of exhaustiveness.

Every fixture name is INVENTED (`Grimhollow`, `Grim Hollow Forge`, `Grimhollow Terrain`,
`MOTH Studios`, `Moth Studio`, `Kestrel Works`, `Kestrel Miniatures`, `Kestrel Forge`,
`Vellmoor Studio`, `Vellmoor Studios`). A test that only passes because of one
operator's library would be teaching the engine that name, and
`tests/fixtures/no_library_vocabulary.json` is the audit that refuses it.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlmodel import Session, select

import curator_cache
import db
import library_scan
import models
import name_similarity
import proposal_engine
import vocabulary_service
from db import engine
from migrations import run_migrations

MOTH = "MOTH Studios"
MOTH_SINGULAR = "Moth Studio"
KESTREL = "Kestrel Works"

_TABLES = ("system", "maker")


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
        session.commit()


def _suggested_row(kind: str, name: str, witnesses: int = 3) -> None:
    """One `suggested` row, inserted as ROWS the way an earlier suggestion pass would."""
    model = models.VocabularyMaker if kind == "maker" else models.VocabularySystem
    with Session(engine) as session:
        session.add(model(
            name=name, canonical_name=name, status="suggested",
            aliases_json="[]", evidence_json="[]", witness_rows=witnesses,
        ))
        session.commit()


def _proposals() -> list[dict]:
    with Session(engine) as session:
        return vocabulary_service.proposals(session)["pairs"]


def _rows(kind: str) -> dict[int, str]:
    """Every row of one kind as id -> canonical name, straight from the table."""
    model = models.VocabularyMaker if kind == "maker" else models.VocabularySystem
    with Session(engine) as session:
        return {int(row.id or 0): row.canonical_name for row in session.exec(select(model)).all()}


def test_the_overlap_is_max_not_jaccard() -> None:
    """`moth studios` / `moth studio` shares one token of two, which is the FLOOR.

    `|A n B| / max(|A|, |B|)` is 1/2 = 0.5, so the pair clears `OVERLAP_FLOOR` and
    reaches the person who can decide it. True Jaccard (`|A n B| / |A u B|`) scores the
    same pair 1/3, and a 0.5 floor over the Jaccard form would suppress exactly the
    pair the ticket says must be shown. Mutation: swap the divisor to the union and
    every singular/plural spelling pair disappears from the queue.
    """
    overlap = name_similarity.token_overlap("moth studios", "moth studio")
    assert overlap == pytest.approx(0.5, abs=1e-9)
    # The two forms, side by side: the union is 3 tokens, so Jaccard would be 1/3, and
    # the floor IS the max form's answer. The floor is scored, not rounded up to.
    assert name_similarity.OVERLAP_FLOOR == overlap
    assert 1 / 3 < name_similarity.OVERLAP_FLOOR
    assert name_similarity.token_overlap("moth studios", "kestrel works") == 0.0
    assert name_similarity.token_overlap("", "moth studios") == 0.0


def test_jaro_winkler_is_pinned_on_the_pairs_that_matter() -> None:
    """The three numbers the threshold sits between, measured, not guessed.

    No single Jaro-Winkler number separates `grimhollow` / `grim hollow forge` (0.9176,
    must propose) from `kestrel works` / `kestrel forge` (0.9077, must not), so the
    STRUCTURAL prefix branch is load-bearing rather than a shortcut - similarity alone
    would never propose the pair a person most obviously needs to see. `THRESHOLD`
    (0.93) therefore sits between the nearest must-not (0.9077) and the nearest
    must-here (0.9833). Mutation: lower the floor to 0.90 and every `<company> works` /
    `<company> forge` pair in a library becomes a duplicate-name question.
    """
    assert name_similarity.THRESHOLD == 0.93
    assert name_similarity.jaro_winkler("kestrel works", "kestrel forge") == pytest.approx(0.9077, abs=1e-4)
    assert name_similarity.jaro_winkler("grimhollow", "grim hollow forge") == pytest.approx(0.9176, abs=1e-4)
    assert name_similarity.jaro_winkler("moth studios", "moth studio") == pytest.approx(0.9833, abs=1e-4)

    assert name_similarity.jaro_winkler("kestrel works", "kestrel forge") < name_similarity.THRESHOLD
    assert name_similarity.jaro_winkler("grimhollow", "grim hollow forge") < name_similarity.THRESHOLD
    assert name_similarity.jaro_winkler("moth studios", "moth studio") > name_similarity.THRESHOLD
    # The one equal pair and the one empty pair, which are the two easy denominators.
    assert name_similarity.jaro("moth studios", "moth studios") == 1.0
    assert name_similarity.jaro("", "moth studios") == 0.0


def test_the_pairs_a_person_must_be_shown() -> None:
    """ACCEPTANCE: the engine proposes exactly these three pairs, and no others.

    `grimhollow` / `grim hollow forge` arrives through the PREFIX branch at 0.9176;
    the two singular/plural pairs arrive through the score at 0.9833 and 0.9875. A
    walk that answered either branch alone would miss half of them, which is why both
    exist. Mutation: return every blocked pair and the panel becomes a list of
    everything; return only the scored pairs and the glued-together company name is
    never offered.
    """
    keys = {
        "grimhollow", "grim hollow forge",
        "vellmoor studio", "vellmoor studios",
        "moth studios", "moth studio",
    }
    proposed = {
        (verdict["left"], verdict["right"])
        for verdict in proposal_engine.name_pair_proposals(keys)
    }
    assert proposed == {
        ("grim hollow forge", "grimhollow"),
        ("moth studio", "moth studios"),
        ("vellmoor studio", "vellmoor studios"),
    }
    by_pair = {
        (verdict["left"], verdict["right"]): verdict
        for verdict in proposal_engine.name_pair_proposals(keys)
    }
    structural = by_pair[("grim hollow forge", "grimhollow")]
    assert structural["prefix"] is True
    assert structural["score"] == pytest.approx(0.9176, abs=1e-4), "under the floor, shown structurally"
    scored = by_pair[("moth studio", "moth studios")]
    assert scored["score"] == pytest.approx(0.9833, abs=1e-4)
    assert scored["overlap"] == pytest.approx(0.5, abs=1e-9)


def test_the_pairs_that_must_not_be_proposed() -> None:
    """ACCEPTANCE: three pairs are COMPARED here and refused by rule, not by luck.

    `similar_name_pairs` really does hand all three of these to the rule - they share a
    bucket - so their absence is the rule doing its job:

    * `kestrel works` / `kestrel forge` scores 0.9077, under `THRESHOLD`, and is not a
      prefix pair: one shared company word over two different product words is two
      releases, not two spellings;
    * `kestrel works` / `kestrel miniatures` scores 0.8650 and shares nothing but the
      company word;
    * `grimhollow` / `grimhollow terrain` IS a prefix pair whose only extra token is a
      signpost part word, so it is one maker plus a piece of scenery.

    Mutation: drop the part-word veto and every maker's terrain folder becomes a
    duplicate-name question; drop the threshold and every `<company> works` / `<company>
    forge` pair does.
    """
    keys = {"kestrel works", "kestrel miniatures", "kestrel forge",
            "grimhollow", "grimhollow terrain"}
    compared = {tuple(pair) for pair in proposal_engine.similar_name_pairs(sorted(keys))}
    refused = {
        ("kestrel forge", "kestrel works"),
        ("kestrel miniatures", "kestrel works"),
        ("grimhollow", "grimhollow terrain"),
    }
    assert refused <= compared, "the rule must have seen them; otherwise this proves nothing"

    proposed = {
        (verdict["left"], verdict["right"])
        for verdict in proposal_engine.name_pair_proposals(keys)
    }
    assert not (refused & proposed)
    assert proposed == set(), "none of these five is a second spelling of another"


def test_a_maker_is_never_proposed_against_a_system() -> None:
    """ACCEPTANCE: two names are only ever asked about inside ONE kind.

    A maker and a system may legitimately carry the same words - one is a company, the
    other is a rule set - so a proposal that spanned the two would ask the operator to
    merge a company into a game. `proposals()` asks each kind separately and builds
    each pair from that kind's own rows, so with one name in each kind the answer is
    empty, and once BOTH kinds hold the same two spellings the panel shows two pairs:
    one maker pair and one system pair, each naming its own rows. The two tables number
    their ids independently, so the ids - not the names - are what prove the pairs never
    crossed.

    Mutation: build ONE `by_key` across both tables and the first pair the panel shows
    is a maker against a system, which no decision in this app can accept.
    """
    _suggested_row("maker", MOTH, witnesses=3)
    _suggested_row("system", MOTH_SINGULAR, witnesses=3)

    assert _proposals() == [], "one name per kind is not a pair, however identical"

    # A second spelling in EACH kind, so each kind holds a real pair and the other
    # kind's rows carry the very same names. The two tables number their ids
    # independently, so the ids - not the names - are what tells them apart.
    _suggested_row("maker", MOTH_SINGULAR, witnesses=3)
    _suggested_row("system", MOTH, witnesses=3)
    pairs = _proposals()
    assert [pair["kind"] for pair in pairs] == ["maker", "system"]
    assert pairs[0]["ids"] != pairs[1]["ids"], "the same two names, and rows of two tables"

    rows = {"maker": _rows("maker"), "system": _rows("system")}
    for pair in pairs:
        kind_rows = rows[pair["kind"]]
        assert pair["names"] == [MOTH_SINGULAR, MOTH]
        assert [kind_rows[row_id] for row_id in pair["ids"]] == pair["names"], (
            f"pair {pair['ids']} claims to be a {pair['kind']} pair, so every id must be a row of that kind"
        )
        assert set(pair["keys"]) <= {name.casefold() for name in kind_rows.values()}


def test_blocking_is_capped_and_says_so() -> None:
    """Blocking is a stated BLIND SPOT and two hard caps, not exhaustiveness.

    `vellmoor forge` / `wellmoor forge` scores 0.9524 and shares half its tokens, so the
    engine's own rule WOULD propose it - and `blocked_pairs` never hands it over,
    because the two keys differ inside the first four spaceless characters (`vell` /
    `well`). That is the ceiling the module docstring states rather than fixes.

    A bucket holding more than `bucket_cap` members is skipped whole: a shared four-
    character prefix over that many names is a naming habit, not a duplicate. And
    `pair_cap` stops the walk rather than truncating afterwards. Mutation: remove the
    bucket key and the walk becomes quadratic over the whole library; remove the caps
    and one library of part numbers blocks the panel.
    """
    assert name_similarity.jaro_winkler("vellmoor forge", "wellmoor forge") == pytest.approx(0.9524, abs=1e-4)
    assert name_similarity.token_overlap("vellmoor forge", "wellmoor forge") == pytest.approx(0.5, abs=1e-9)
    assert name_similarity.blocked_pairs(["vellmoor forge", "wellmoor forge"]) == []
    assert proposal_engine.name_pair_proposals(["vellmoor forge", "wellmoor forge"]) == []

    bucket = [f"kestrel {index:02d}" for index in range(10)]
    assert len(name_similarity.blocked_pairs(bucket, bucket_cap=9)) == 0
    assert len(name_similarity.blocked_pairs(bucket, bucket_cap=10)) == 45
    assert name_similarity.blocked_pairs(bucket, pair_cap=3) == [
        ("kestrel 00", "kestrel 01"),
        ("kestrel 00", "kestrel 02"),
        ("kestrel 00", "kestrel 03"),
    ]
    assert name_similarity.blocked_pairs(["moth studios"]) == [], "a key never pairs with itself"


def test_the_sibling_imports_nothing() -> None:
    """ACCEPTANCE: `name_similarity` imports NOTHING, proved on the whole AST.

    The engine is imported by the CLI and by tests with no application around them, and
    it is APP-FREE only while every module it imports is: a `re` or a `typing` here
    drags the stdlib into a module whose whole job is a handful of character loops,
    behind an engine that still passes its own import audit. Walked at every depth, not
    at the top level, because an import inside a function is still an import.
    Mutation: `import re` here to share the fold, or an `os.getenv` default, and the
    engine alone still passes while the sibling it imports reaches the environment.
    """
    module = Path(proposal_engine.__file__).resolve().parent / "name_similarity.py"
    assert module.is_file(), f"the sibling must live beside the engine, not at {module}"
    source = module.read_text(encoding="utf-8")

    collected: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            collected.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            collected.add((node.module or "").split(".")[0])
    assert collected == set(), (
        f"name_similarity imports {sorted(collected)}; it must import NOTHING at all - "
        f"not even `re` - so the engine's app-free claim stays true of the module it imports"
    )
    for fragment in ("getenv(", "os.environ"):
        assert fragment not in source, (
            f"the sibling's source contains {fragment!r}: a value read from the environment "
            f"makes a similarity depend on the host, not on the name"
        )
