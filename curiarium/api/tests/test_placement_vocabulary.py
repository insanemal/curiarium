"""Confirmation -> placement, end to end, and the owner's twelve as DATA.

The engine knows how to look; the library knows what is there. This module is the
acceptance fixture for that sentence, and it is the ONE place in `.py` where a real
library's maker names appear - because a real library is what proves the mechanism
works through rows rather than through source:

* an EMPTY vocabulary places a maker drop at the top level;
* a SUGGESTED maker changes nothing;
* a CONFIRMED maker makes the row propose `<maker>/<drop>` and moves it;
* a REJECTED maker never names a folder;
* the twelve names one operator confirmed reproduce today's answers ONLY because they
  are rows in HIS database (inserted here by fixture SQL), never because a wheel
  shipped them.

Every other fixture in this file is invented (`Grimhollow Forge`, `MOTH Studios`,
`Kestrel Works`), and `test_proposal_engine_matrix.py` greps the engine and the
catalogue module for all of them.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List, Sequence

import pytest
from sqlalchemy import text
from sqlmodel import Session

import curator_cache
import db
import library_scan
import models
import placement_service
import proposal_engine
import vocabulary_service
from db import engine
from migrations import run_migrations

GRIMHOLLOW = "Grimhollow Forge"
MOTH = "MOTH Studios"
KESTREL = "Kestrel Works"
GRID = "Kestrel Grid"

# The twelve an operator declared for HIS library (Mf-o1by), exactly as his folders are
# spelled. This list is FIXTURE DATA, not a table the engine may carry: it is inserted
# as rows below and nothing in the wheel knows it exists.
THE_OWNERS_TWELVE = (
    "CA3d Studios", "Epic Miniatures", "Loot Studios", "Titan Forge",
    "Lord of the Print", "Crippled God Foundry", "Lost Hobbyist", "Dave Graffam",
    "Highlands Miniatures", "DM Stash", "Station Forge", "H3LL Creator",
)

_TABLES = ("system", "maker")


@pytest.fixture(autouse=True)
def isolated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    storage = tmp_path / "storage"
    storage.mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    run_migrations(engine)
    with Session(engine) as session:
        for table in _TABLES:
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()
    yield storage


def _drop(root: Path, maker: str, product: str) -> None:
    folder = root / "import" / f"{maker} - {product}"
    folder.mkdir(parents=True)
    (folder / "model.stl").write_text("solid\n", encoding="utf-8")


def _library() -> proposal_engine.LibraryVocabulary:
    with Session(engine) as session:
        return vocabulary_service.load(session)


def _row_report(root: Path, library: proposal_engine.LibraryVocabulary) -> dict:
    report = proposal_engine.placement_rows(str(root), library=library)
    return {row["current"]: row for row in report["rows"]}


def _confirm_maker(name: str) -> None:
    with Session(engine) as session:
        session.add(
            # importing the model class would need the app's SQLModel table metadata;
            # fixture SQL is what the ticket asks for, and it keeps this test honest
            # about there being no engine-side name at all.
            __import__("models").VocabularyMaker(
                name=name, canonical_name=name, status="confirmed",
                aliases_json="[]", evidence_json="[]", witness_rows=3,
                decided_by="operator", decided_at="2026-12-11T00:00:00+00:00",
            )
        )
        session.commit()


def _insert_twelve(session: Session) -> None:
    """Insert the operator's twelve by FIXTURE SQL, the way his own decisions would."""
    for name in THE_OWNERS_TWELVE:
        session.exec(  # type: ignore[call-arg]
            text(
                "INSERT INTO maker (name, canonical_name, aliases_json, status, "
                "evidence_json, witness_rows, decided_by, decided_at) VALUES "
                "(:name, :name, '[]', 'confirmed', '[]', 3, 'operator', "
                "'2026-12-11T00:00:00+00:00')"
            ),
            params={"name": name},
        )
    session.commit()


def test_an_empty_vocabulary_places_a_maker_drop_at_the_top_level(tmp_path: Path) -> None:
    """ACCEPTANCE 1/4: nothing confirmed means nothing is invented.

    Mutation: default a vocabulary into the engine and this row files itself under a
    folder the operator never agreed to.
    """
    _drop(tmp_path, GRIMHOLLOW, "Ruins")
    _drop(tmp_path, GRIMHOLLOW, "Bridge")
    _drop(tmp_path, GRIMHOLLOW, "Tower")
    rows = _row_report(tmp_path, proposal_engine.EMPTY_VOCABULARY)

    row = rows["import/Grimhollow Forge - Ruins"]
    assert row["parent"] == ""
    assert row["proposed"] == "Grimhollow Forge - Ruins"
    assert row["moves"] == 1
    assert row["maker"] is None


def test_a_suggested_maker_changes_nothing(tmp_path: Path) -> None:
    """ACCEPTANCE 2/4: a suggestion is not a decision.

    Mutation: let `load()` include suggested rows and a nightly suggestion run starts
    moving files nobody agreed to.
    """
    _drop(tmp_path, GRIMHOLLOW, "Ruins")
    _drop(tmp_path, GRIMHOLLOW, "Bridge")
    _drop(tmp_path, GRIMHOLLOW, "Tower")
    with Session(engine) as session:
        session.execute(
            text(
                "INSERT INTO maker (name, canonical_name, status, aliases_json, "
                "evidence_json, witness_rows) VALUES (:name, :name, 'suggested', '[]', '[]', 3)"
            ),
            {"name": GRIMHOLLOW},
        )
        session.commit()

    rows = _row_report(tmp_path, _library())
    row = rows["import/Grimhollow Forge - Ruins"]
    assert row["parent"] == "", "a suggestion may not name a folder"
    assert row["moves"] == 1
    assert row["maker"] is None


def test_a_confirmed_maker_moves_the_row_into_its_folder(tmp_path: Path) -> None:
    """ACCEPTANCE 3/4: confirm the maker and the row proposes `<maker>/<drop>`.

    Mutation: confirm a maker and place nothing and the whole queue is decorative.
    """
    _drop(tmp_path, GRIMHOLLOW, "Ruins")
    _drop(tmp_path, GRIMHOLLOW, "Bridge")
    _drop(tmp_path, GRIMHOLLOW, "Tower")
    _confirm_maker(GRIMHOLLOW)

    rows = _row_report(tmp_path, _library())
    row = rows["import/Grimhollow Forge - Ruins"]
    assert row["parent"] == GRIMHOLLOW
    assert row["proposed"] == f"{GRIMHOLLOW}/Grimhollow Forge - Ruins"
    assert row["moves"] == 1
    assert row["maker"] == GRIMHOLLOW
    assert row["rule"] == "name-evidence"
    assert "3 entries beside this row" in row["evidence"]


def test_a_rejected_maker_never_names_a_folder(tmp_path: Path) -> None:
    """ACCEPTANCE 4/4: a rejected name cannot come back through a candidate either."""
    _drop(tmp_path, MOTH, "Ruins")
    _drop(tmp_path, MOTH, "Bridge")
    _drop(tmp_path, MOTH, "Tower")
    with Session(engine) as session:
        session.execute(
            text(
                "INSERT INTO maker (name, canonical_name, status, aliases_json, "
                "evidence_json, witness_rows) VALUES (:name, :name, 'rejected', '[]', '[]', 3)"
            ),
            {"name": MOTH},
        )
        session.commit()

    library = _library()
    levels = proposal_engine.scan_levels(str(tmp_path))
    walk = proposal_engine.maker_vocabulary(levels, library=library)
    assert MOTH.casefold() not in walk["candidates"]
    assert MOTH.casefold() not in walk["makers"]

    rows = _row_report(tmp_path, library)
    assert rows["import/MOTH Studios - Ruins"]["parent"] == ""


def test_nothing_is_applied_without_confirmation_even_when_a_document_names_it(
    tmp_path: Path,
) -> None:
    """A document that names an UNCONFIRMED maker is `unlisted` evidence, not a folder.

    Mutation: let an unlisted mention place a row and a PDF can invent a maker. The
    same sentence, with the maker CONFIRMED, IS a maker claim - which is the whole
    difference between evidence and a decision.
    """
    sentence = "This model was created by Kestrel Works."
    unconfirmed = proposal_engine._maker_mentions(sentence, "README.txt")
    assert unconfirmed["declared"] == []
    assert [item["name"] for item in unconfirmed["unlisted"]] == [KESTREL]

    _confirm_maker(KESTREL)
    confirmed = proposal_engine._maker_mentions(sentence, "README.txt", _library())
    assert [item["maker"] for item in confirmed["declared"]] == [KESTREL]
    assert confirmed["unlisted"] == []

    # And an unlisted mention never becomes a claim a rule can read.
    who = proposal_engine.row_maker(
        _facts_for(tmp_path, KESTREL),
        levels=[{"path": ".", "entries": []}],
        makers={},
        archive_evidence={"makers": unconfirmed},
    )
    assert who["maker"] is None
    assert who["unlisted"], "the evidence is still reported to the operator"


def _facts_for(root: Path, name: str) -> proposal_engine.Facts:
    folder = root / "import" / f"{name} - Ruins"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "model.stl").write_text("solid\n", encoding="utf-8")
    return proposal_engine.measure(str(folder), f"import/{name} - Ruins")


def test_the_owners_twelve_reproduce_todays_answers_only_as_data(tmp_path: Path) -> None:
    """The library's twelve names are ROWS, and the data is what reproduces the answer.

    Each of the twelve arrives as drops the way the operator drops them (three inside a
    folder of his spelling) AND one more drop of that maker arrives in `import/`, the
    landing zone. With an EMPTY vocabulary every one of those folders is just a folder:
    the imports are lifted to the top level and nothing is named a maker. With the
    twelve inserted by fixture SQL - no code change, no constant - the report names all
    twelve as `declared`, and each import is placed INTO its maker's folder.

    This is the whole ticket in one assertion: the SAME wheel, the same tree, two
    answers, and the only difference is data the operator owns.
    """
    root = tmp_path / "storage"
    for maker in THE_OWNERS_TWELVE:
        for product in ("Alpha", "Beta", "Gamma"):
            folder = root / maker / f"{maker} - {product}"
            folder.mkdir(parents=True)
            (folder / "model.stl").write_text("solid\n", encoding="utf-8")
        # A maker's drop arrives in a BATCH (this engine corroborates a name run by
        # three entries in one listing, and rightly so: one file named after a maker
        # is a name, three are a delivery).
        for product in ("Delta", "Epsilon", "Zeta"):
            arriving = root / "import" / f"{maker} - {product}"
            arriving.mkdir(parents=True)
            (arriving / "model.stl").write_text("solid\n", encoding="utf-8")

    empty = proposal_engine.placement_rows(str(root))
    assert empty["makers"] == {}, "an empty vocabulary declares nothing"
    empty_rows = {row["current"]: row for row in empty["rows"]}
    for maker in THE_OWNERS_TWELVE:
        for product in ("Delta", "Epsilon", "Zeta"):
            arriving = empty_rows[f"import/{maker} - {product}"]
            assert arriving["parent"] == "", "nothing confirmed, so nothing is placed"
            assert arriving["maker"] is None

    with Session(engine) as session:
        _insert_twelve(session)
    library = _library()
    report = proposal_engine.placement_rows(str(root), library=library)

    assert sorted(report["makers"]) == sorted(
        proposal_engine.fold_name(name) for name in THE_OWNERS_TWELVE
    )
    assert {record["source"] for record in report["makers"].values()} == {"declared"}
    assert {record["canonical"] for record in report["makers"].values()} == set(
        THE_OWNERS_TWELVE
    )
    rows = {row["current"]: row for row in report["rows"]}
    for maker in THE_OWNERS_TWELVE:
        # What is already in place stays put, at 0 moves: today's answer.
        for product in ("Alpha", "Beta", "Gamma"):
            in_place = rows[f"{maker}/{maker} - {product}"]
            assert in_place["parent"] == maker, in_place["current"]
            assert in_place["moves"] == 0, in_place["current"]
        # What ARRIVED is placed into the maker's folder, which is the claim the
        # confirmed name buys.
        for product in ("Delta", "Epsilon", "Zeta"):
            arriving = rows[f"import/{maker} - {product}"]
            assert arriving["parent"] == maker, arriving["current"]
            assert arriving["maker"] == maker
            assert arriving["moves"] == 1


def test_a_system_is_a_line_not_a_maker_and_its_folder_holds_rows(tmp_path: Path) -> None:
    """A confirmed SYSTEM never becomes a maker folder; its rows stay put and say so."""
    root = tmp_path / "storage"
    third_party = root / GRID / "Third Party Kit"
    third_party.mkdir(parents=True)
    (third_party / "model.stl").write_text("solid\n", encoding="utf-8")
    with Session(engine) as session:
        session.execute(
            text(
                "INSERT INTO system (name, canonical_name, status, aliases_json, "
                "evidence_json, witness_rows) VALUES (:name, :name, 'confirmed', '[]', '[]', 1)"
            ),
            {"name": GRID},
        )
        session.commit()

    report = proposal_engine.placement_rows(str(root), library=_library())
    row = {item["current"]: item for item in report["rows"]}[f"{GRID}/Third Party Kit"]
    assert row["parent"] == GRID
    assert row["moves"] == 0
    assert row["undecided"] == "system-unresolved"
    assert report["systems"][GRID.casefold()]["name"] == GRID
    assert GRID.casefold() not in report["makers"]


# --- the impact batch and the per-name reference (Mf-hzk7, phase B) ----------
#
# `impact()` used to walk the whole cache once per name: `_decide_all` rebuilt the
# vocabulary AND the casing-variant pairs AND re-decided every cached row, so the
# marginal cost of one name was ~0.23 s on the live box and the queue needed ~297 s
# to open. The batch builds the per-BATCH facts once (rows, listing, vocabulary, the
# `maker_vocabulary_groups` accumulator, the baseline decisions, the pair index and a
# per-row affected-row KEY SET) and re-decides only the rows a name can reach.
#
# The claim that a non-affected row cannot change is PROVED here, not argued:
# `_impact_reference()` is today's implementation retained verbatim, and every fixture
# name below is compared against it ITEM FOR ITEM - full dicts, same list order - for
# BOTH kinds. Each name exists because it exercises ONE channel:
#
#   * `MOTH Studios`   - a top-level casing pair whose partner owns a subtree;
#   * `Mothlabs`       - a canonical flip where the added key shares NO token run with
#                        the member whose rows change: only the pair channel reaches it
#                        (condition 1, pinned by its own test);
#   * `Voron Prime`    - a name spelled as the ALIAS of a suggested one, so the key it
#                        resolves to is what gains a walk record (the forward hop);
#   * `Grim Labs`      - a suggested row carrying an alias that is itself a top-level
#                        folder, paired with a confirmed-maker folder of unequal size
#                        (Oracle F4(a)); as a SYSTEM it suppresses that pair through the
#                        alias-resolved key (the member's raw fold is not `grim labs`);
#   * `Print City`     - a name that is NOT a top-level folder (a run inside `import/`),
#                        carrying a stopword (`print`), Oracle F4(b);
#   * `Voron`          - a one-token maker: `maker_tokens` yields no 2-token run at all;
#   * `Fates End`      - a handle-only row (`provenance["unresolved"]`), reached by the
#                        COMPACT fold of the provider handle;
#   * `Grimhollow`     - an alias of an already-confirmed key, so `_with_name`'s entry
#                        is shadowed by the alias map and nothing may move;
#   * `Loot Lagoon`    - a rejected maker;
#   * `Titan Grid`     - a rejected system (the preview dict still reaches `systems`);
#   * `Vellmoor Forge` - the leet twin (`V3llm00r Forge`) as plain and as leet spelling;
#   * `Kestrel Grid`   - a system with `maker_id`, and its default maker;
#   * `Big Maker Set`  - a three-level subtree (`Big Maker Set/Deluxe/Model A`).
#
# Both `placement_variants_with()` and `placement_variants()` are asserted equal per
# fixture name and kind, so the preview list is a copy of the full scan rather than a
# subset that happens to have the same totals.

STUDIO = "Moth Studio"
STUDIOS = "MOTH Studios"
LABS = "Moth Labs"
LABS_TWIN = "Mothlabs"
GRIM_LAB = "Grim Lab"
GRIMS_LAB = "Grims Lab"
GRIM_LABS = "Grim Labs"
TITAN_HALL = "Titan Hall"
TITAN_HALLS = "Titan Halls"
PRINT_CITY = "Print City"
VORON = "Voron"
FATES = "Fates End"
LOOT = "Loot Lagoon"
TITAN_GRID = "Titan Grid"
FORWARD = "Wave 6"
FORWARD_ALIAS = "Voron Prime"
LEET = "V3llm00r Forge"
LEET_PLAIN = "Vellmoor Forge"
BIG = "Big Maker Set"

# The specs in `evidence_json` are opaque to everything here; only the handle text is
# read, and it is what `_handle_key` folds to `fatesend`.
HANDLE_README = "https://www.myminifactory.com/users/FatesEnd/collection/keepers\n"


def _wipe_cache() -> None:
    with Session(engine) as session:
        session.execute(text("DELETE FROM curator_measure"))
        session.commit()


def _dir_with_model(root: Path, rel: str, readme: str = "") -> None:
    folder = root / rel
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "model.stl").write_text("solid\n", encoding="utf-8")
    if readme:
        (folder / "README.txt").write_text(readme, encoding="utf-8")


def _cache_row(root: Path, rel: str) -> None:
    """One measured directory written down as the row a pass leaves behind.

    The same seam `test_vocabulary_routes._cached_drops` uses - `measure()` then
    `curator_cache.upsert_measure()` - because the impact path is only allowed to read
    rows the pass actually wrote. Building a parallel shape here would test a cache the
    app never produces.
    """
    facts = proposal_engine.measure(str(root / rel), rel)
    decision = {
        "kind": "facts",
        "reading": "bundle",
        "facts": curator_cache.facts_to_json(facts),
        "options": [],
    }
    with Session(engine) as session:
        curator_cache.upsert_measure(
            session,
            path=rel,
            decision_json=json.dumps(decision, sort_keys=True, separators=(",", ":")),
        )
        session.commit()


def _insert_impact_vocabulary() -> None:
    with Session(engine) as session:
        for name, status, aliases in (
            ("Grimhollow Forge", "confirmed", ("Grimhollow",)),
            (GRIMS_LAB, "confirmed", ()),
            (GRIM_LABS, "suggested", (GRIM_LAB,)),
            (FORWARD, "suggested", (FORWARD_ALIAS,)),
            ("Station Forge", "confirmed", ()),
            (LOOT, "rejected", ()),
        ):
            session.add(models.VocabularyMaker(
                name=name,
                canonical_name=name,
                status=status,
                aliases_json=json.dumps(sorted(aliases)),
                evidence_json="[]",
                witness_rows=3,
                decided_by="operator",
                decided_at="2026-12-11T00:00:00+00:00",
            ))
        session.commit()
        station = session.execute(
            text("SELECT id FROM maker WHERE name = 'Station Forge'")
        ).scalar_one()
        session.add(models.VocabularySystem(
            name="Kestrel Grid",
            canonical_name="Kestrel Grid",
            status="confirmed",
            aliases_json="[]",
            evidence_json="[]",
            witness_rows=1,
            maker_id=int(station),
        ))
        session.add(models.VocabularySystem(
            name=TITAN_GRID,
            canonical_name=TITAN_GRID,
            status="rejected",
            aliases_json="[]",
            evidence_json="[]",
            witness_rows=1,
        ))
        session.commit()


def _impact_world(root: Path) -> List[str]:
    """A small cached library with one row per channel, and the names to preview."""
    _wipe_cache()
    containers: Dict[str, Sequence[str]] = {
        STUDIO: ("Drop A", "Drop B", "Drop C"),
        STUDIOS: ("Drop D",),
        LABS: ("Drop E", "Drop F", "Drop G"),
        LABS_TWIN: ("Drop H",),
        GRIM_LAB: ("Drop I", "Drop J", "Drop K"),
        GRIMS_LAB: ("Drop L",),
        TITAN_HALL: ("Drop M", "Drop N", "Drop O"),
        TITAN_HALLS: ("Drop P",),
        "Grimhollow Forge": ("Drop Q", "Drop R", "Drop S"),
        LOOT: ("Drop T", "Drop U"),
        TITAN_GRID: ("Kit",),
        LEET: ("Drop V",),
        LEET_PLAIN: ("Drop W",),
        FORWARD: ("Drop X", "Drop Y"),
        "Kestrel Grid": ("Third Party Kit",),
    }
    cached: List[str] = []
    for container, drops in containers.items():
        _dir_with_model(root, container)
        cached.append(container)
        for drop in drops:
            _dir_with_model(root, f"{container}/{drop}")
            cached.append(f"{container}/{drop}")
    # A three-level subtree, cached at every level so the ancestor channel has a
    # component two above the row.
    for rel in (BIG, f"{BIG}/Deluxe", f"{BIG}/Deluxe/Model A", f"{BIG}/Deluxe/Model B"):
        _dir_with_model(root, rel)
        cached.append(rel)
    # The landing zone is NOT a cached row, so `import` is a level but never a
    # top-level pair member - which is what makes `Print City` and `Voron` names that
    # are not top-level folders.
    for product in ("Ruins", "Bridge", "Tower"):
        _dir_with_model(root, f"import/{PRINT_CITY} - {product}")
        cached.append(f"import/{PRINT_CITY} - {product}")
        _dir_with_model(root, f"import/{VORON} - {product}")
        cached.append(f"import/{VORON} - {product}")
    _dir_with_model(root, "import/Lantern Keep", readme=HANDLE_README)
    cached.append("import/Lantern Keep")
    for rel in cached:
        _cache_row(root, rel)
    _insert_impact_vocabulary()
    return [
        STUDIOS,
        STUDIO,
        LABS_TWIN,
        LABS,
        GRIM_LABS,
        GRIM_LAB,
        GRIMS_LAB,
        TITAN_HALL,
        TITAN_HALLS,
        PRINT_CITY,
        VORON,
        FATES,
        "Grimhollow",
        "Grimhollow Forge",
        LOOT,
        TITAN_GRID,
        "Kestrel Grid",
        "Station Forge",
        LEET,
        LEET_PLAIN,
        BIG,
        FORWARD_ALIAS,
    ]


def _prepared_seams() -> tuple:
    with Session(engine) as session:
        return placement_service._prepared(session, "", False)


# --- the shared-house-word world (Mf-hzk7 precision) ---------------------------
#
# Every fixture above was built from UNIQUE spellings, so the affected-row set of
# one name could not grow with the number of names. A real library does not look
# like that: `Studios`, `Forge` and `Works` are carried by hundreds of makers, and
# the live box's 1,283-name refresh measured 887 s across 11 chained operations
# because of it. This world reproduces that shape and pins the two things that
# matter: the batch still EQUALS the per-name reference, and a shared word does not
# drag in a row that merely shares it (`test_a_shared_house_word_does_not_drag_in_...`).

SHARED_STUDIOS = "Aura Studios"
SHARED_BRAMBLE = "Bramble Studios"
SHARED_BRAMBLE_ALIAS = "Bramble"
SHARED_CINDER = "Cinder Studios"
SHARED_WORKS = "Vale Works"
SHARED_DORN = "Dorn Forge"
SHARED_UNLISTED = "Grimhold Forge"
SHARED_ALONE = "Studios"


def _shared_word_world(root: Path) -> List[str]:
    """A cached library whose names SHARE house words, plus the names to preview.

    The rows exist to cover each shape a shared word can take:

    * `Studios` - a row whose BASENAME is the house word alone;
    * `Aura Studios/Drop A/Detail` - the shared word sits only in an ANCESTOR two
      components above the row;
    * `Grimhold Forge` - a name carrying a house word that is NOT previewed, so a
      preview must leave its rows alone;
    * `Bramble`, `Cinder Studios`, `Vale Works`, `Dorn Forge` - more names carrying
      the same words, and one alias spelling (`Bramble`) whose forward hop lands on
      `Bramble Studios`.

    Built through the same `measure()`/`upsert_measure()` seam as `_impact_world`, so
    the batch reads a cache the pass could really have written.
    """
    _wipe_cache()
    containers: Dict[str, Sequence[str]] = {
        SHARED_STUDIOS: ("Drop A", "Drop B", "Drop C"),
        SHARED_BRAMBLE: ("Drop D", "Drop E"),
        SHARED_CINDER: ("Drop F",),
        SHARED_WORKS: ("Drop G", "Drop H"),
        SHARED_UNLISTED: ("Drop I",),
        SHARED_ALONE: ("Drop J", "Drop K"),
    }
    cached: List[str] = []
    for container, drops in containers.items():
        _dir_with_model(root, container)
        cached.append(container)
        for drop in drops:
            _dir_with_model(root, f"{container}/{drop}")
            cached.append(f"{container}/{drop}")
    # The shared word as an ancestor ONLY: the row's own basename is `Detail`.
    for rel in (f"{SHARED_STUDIOS}/Drop A/Detail", f"{SHARED_UNLISTED}/Drop I/Inner"):
        _dir_with_model(root, rel)
        cached.append(rel)
    for rel in cached:
        _cache_row(root, rel)
    with Session(engine) as session:
        for name, status, aliases in (
            (SHARED_CINDER, "confirmed", ()),
            (SHARED_BRAMBLE, "suggested", (SHARED_BRAMBLE_ALIAS,)),
            (SHARED_WORKS, "suggested", ()),
        ):
            session.add(models.VocabularyMaker(
                name=name,
                canonical_name=name,
                status=status,
                aliases_json=json.dumps(sorted(aliases)),
                evidence_json="[]",
                witness_rows=3,
                decided_by="operator" if status == "confirmed" else None,
                decided_at="2026-12-11T00:00:00+00:00" if status == "confirmed" else None,
            ))
        session.commit()
    return [
        SHARED_STUDIOS,
        SHARED_ALONE,
        SHARED_ALONE.upper(),
        SHARED_BRAMBLE,
        SHARED_BRAMBLE_ALIAS,
        SHARED_CINDER,
        SHARED_WORKS,
        SHARED_DORN,
    ]


def test_the_impact_batch_equals_the_reference_on_a_shared_house_word_world(tmp_path: Path) -> None:
    """ACCEPTANCE on the live box's shape: names that SHARE house words, both kinds.

    The unique-spelling world above cannot see an affected-set that grows with the
    number of names, so it is flattering on its own. Here `Studios`, `Forge` and
    `Works` are carried by several names and by a house word ALONE, and the batch must
    still answer ITEM FOR ITEM what the per-name rebuild answers - both vocabularies,
    both kinds. Mutation: filter the rows down to the exact name's own rows "for
    speed" and a sub-run ancestor match silently stops being re-decided.
    """
    names = _shared_word_world(tmp_path / "storage")
    for with_suggestions in (False, True):
        with Session(engine) as session:
            batch = placement_service.prepare_impact(
                session, with_suggestions=with_suggestions
            )
            for kind in ("maker", "system"):
                reference = placement_service._impact_reference(
                    session, kind=kind, names=names, with_suggestions=with_suggestions
                )
                assert batch.impact(kind, names) == reference, (with_suggestions, kind)


def test_a_shared_house_word_does_not_drag_in_a_row_that_merely_shares_it(tmp_path: Path) -> None:
    """The regression guard for the 887 s: a house word is NOT a name-channel key.

    Adding `Aura Studios` can only change a row whose own basename, ancestor or
    handle CONTAINS `aura studios` as a run - the maker key is the run, the row's text
    is the container - so `Bramble Studios/Drop D`, which merely shares `Studios`, is
    not re-decided. On the live box the name side used to expand to every sub-run,
    which made one name re-decide ~1,000 rows and turned the 1,283-name refresh into
    an 11-operation crawl. Mutation: put `_token_runs()` back on the name side and
    this test fails while the EQUALITY test above still passes.
    """
    _shared_word_world(tmp_path / "storage")
    with Session(engine) as session:
        batch = placement_service.prepare_impact(session)
    own_key = proposal_engine.fold_name(SHARED_STUDIOS)
    # The fixture really does share the word: the other row's ancestor channel carries
    # it, and the NAME channel must not.
    other = f"{SHARED_BRAMBLE}/Drop D"
    assert "studios" in batch.keys[other], "the fixture no longer shares the house word"
    name_keys = placement_service._name_channel_keys(batch.library, own_key)
    assert "studios" not in name_keys
    preview = placement_service.placement_variants_with(
        batch.variants, batch.sizes, batch.by_raw, batch.by_resolved,
        batch.library, "maker", SHARED_STUDIOS,
    )
    rows = batch.affected("maker", SHARED_STUDIOS, preview)
    assert other not in rows
    assert f"{SHARED_ALONE}/Drop J" not in rows
    assert f"{SHARED_WORKS}/Drop G" not in rows
    assert f"{SHARED_UNLISTED}/Drop I" not in rows
    # ...while every row that really does carry the name is still re-decided: the
    # container, its drops, and the row whose ANCESTOR carries it two levels up.
    assert {SHARED_STUDIOS, f"{SHARED_STUDIOS}/Drop A", f"{SHARED_STUDIOS}/Drop A/Detail"} <= rows
    assert batch.impact("maker", [SHARED_STUDIOS])[0] == placement_service._impact_reference(
        session, kind="maker", names=[SHARED_STUDIOS]
    )[0]


def test_the_impact_batch_equals_the_per_name_reference_item_for_item(tmp_path: Path) -> None:
    """ACCEPTANCE: full dicts and list order, for every fixture name and BOTH kinds.

    Mutation: drop one channel from the affected-row key set and a row that really
    moves stops being re-decided - the totals stay plausible and the queue shows a
    number the pass would not produce.
    """
    names = _impact_world(tmp_path / "storage")
    # BOTH vocabularies: the queue's "would change the most" sort decides the preview
    # with the SUGGESTED rows included, and a batch that only agrees under one of them
    # would be wrong exactly where the panel reads it.
    for with_suggestions in (False, True):
        with Session(engine) as session:
            batch = placement_service.prepare_impact(
                session, with_suggestions=with_suggestions
            )
            for kind in ("maker", "system"):
                reference = placement_service._impact_reference(
                    session, kind=kind, names=names, with_suggestions=with_suggestions
                )
                assert batch.impact(kind, names) == reference, (with_suggestions, kind)


def test_placement_variants_with_matches_the_full_scan_for_every_fixture_name(tmp_path: Path) -> None:
    """The per-name preview is the FULL `placement_variants()` list, pair for pair.

    Mutation: return only the pairs that changed and the queue's `casing-variant`
    rows lose the pairs that did not - a preview that quietly does less than the pass.
    """
    names = _impact_world(tmp_path / "storage")
    _rows, levels, library, _tunables = _prepared_seams()
    pairs, sizes, by_raw, by_resolved = proposal_engine.placement_variants_index(
        levels, library=library
    )
    for kind in ("maker", "system"):
        for name in names:
            preview = placement_service._with_name(library, kind, name)
            expected = proposal_engine.placement_variants(levels, library=preview)
            got = placement_service.placement_variants_with(
                pairs, sizes, by_raw, by_resolved, library, kind, name
            )
            assert got == expected, (kind, name)


def test_a_name_spelled_as_an_alias_reaches_the_key_it_resolves_to(tmp_path: Path) -> None:
    """The FORWARD alias hop: `maker_key(K)` is what the walk's `declared_keys` records.

    `Voron Prime` is spelled as the alias of the suggested `Wave 6`, so confirming it
    adds the key `wave 6` to the walk - and `Wave 6`'s rows get an ancestor claim while
    nothing was added under `voron prime`'s own spelling. The two strings share no
    token run, so only the forward hop reaches them. Mutation: key the name channel on
    `own_key` alone and this preview answers a silent zero.
    """
    _impact_world(tmp_path / "storage")
    with Session(engine) as session:
        batch = placement_service.prepare_impact(session)
    rel = f"{FORWARD}/Drop X"
    keys = placement_service._row_channel_keys(rel, batch.facts[rel], batch.library)
    name_keys = placement_service._name_channel_keys(batch.library, proposal_engine.fold_name(FORWARD_ALIAS))
    assert not keys & placement_service._token_runs(proposal_engine.fold_name(FORWARD_ALIAS))
    assert keys & name_keys, "the forward key is what reaches these rows"
    assert rel in batch.affected(
        "maker", FORWARD_ALIAS,
        placement_service.placement_variants_with(
            batch.variants, batch.sizes, batch.by_raw, batch.by_resolved,
            batch.library, "maker", FORWARD_ALIAS,
        ),
    )
    answer = batch.impact("maker", [FORWARD_ALIAS])[0]
    assert answer["rows"] > 0
    assert answer == placement_service._impact_reference(
        session, kind="maker", names=[FORWARD_ALIAS]
    )[0]


def test_a_non_member_name_never_mints_a_pair(tmp_path: Path) -> None:
    """Confirming a name does not ADD a folder, so it cannot gain a pair.

    `Moth Studios` is a variant of the existing `Moth Studio` folder and is NOT in the
    listing (`MOTH Studios` is, with different casing), so a "neighbour scan" that
    compared the added name against every top-level name would invent a pair the pass
    never produces. `placement_variants()` pairs MEMBERS of the listing; the preview
    must be the same list, which is why `sizes.names` is carried and not used to
    fabricate.
    """
    names = _impact_world(tmp_path / "storage")
    assert "Moth Studios" not in names
    _rows, levels, library, _tunables = _prepared_seams()
    pairs, sizes, by_raw, by_resolved = proposal_engine.placement_variants_index(
        levels, library=library
    )
    assert "Moth Studio" in sizes.names
    assert "Moth Studios" not in sizes.names
    got = placement_service.placement_variants_with(
        pairs, sizes, by_raw, by_resolved, library, "maker", "Moth Studios"
    )
    expected = proposal_engine.placement_variants(
        levels, library=placement_service._with_name(library, "maker", "Moth Studios")
    )
    assert got == expected
    assert all("Moth Studios" not in pair["members"] for pair in got)


def test_a_canonical_flip_re_decides_the_rows_of_the_member_it_did_not_name(tmp_path: Path) -> None:
    """Oracle condition 1, pinned by a fixture rather than by argument.

    Confirming `Mothlabs` flips the pair's canonical from `Moth Labs` to `Mothlabs`.
    The key channel CANNOT reach `Moth Labs/Drop E` - `mothlabs` is one token and shares
    no run with `moth labs` - so only the pair channel can re-decide it. The assertion
    that the row changes is the second half: a channel that selected nothing would make
    the first half true and the preview wrong.
    """
    names = _impact_world(tmp_path / "storage")
    assert LABS_TWIN in names
    with Session(engine) as session:
        batch = placement_service.prepare_impact(session)
    keys = placement_service._row_channel_keys(f"{LABS}/Drop E", batch.facts[f"{LABS}/Drop E"], batch.library)
    name_keys = placement_service._name_channel_keys(batch.library, proposal_engine.fold_name(LABS_TWIN))
    assert not keys & name_keys, "this fixture only proves the pair channel if the key channel misses it"
    preview = placement_service.placement_variants_with(
        batch.variants, batch.sizes, batch.by_raw, batch.by_resolved,
        batch.library, "maker", LABS_TWIN,
    )
    changed = {
        tuple(pair["members"]): pair["canonical"]
        for pair in preview if pair["members"] == [LABS, LABS_TWIN]
    }
    assert changed[(LABS, LABS_TWIN)] == LABS_TWIN
    assert f"{LABS}/Drop E" in batch.affected("maker", LABS_TWIN, preview)
    answer = batch.impact("maker", [LABS_TWIN])[0]
    # The rows do not MOVE here - a flip makes the loser's rows `casing-variant` and
    # leaves the winner's where they are - but they are re-decided, which is the count
    # that proves the pair channel selected them rather than skipped them.
    assert answer["rows"] > 0


def test_a_handle_only_row_is_reached_by_its_provider_handle(tmp_path: Path) -> None:
    """Oracle condition 3: the COMPACT fold of the handle, not the URL and not a guess.

    `import/Lantern Keep` shares no token run with `Fates End`, so no basename or
    ancestor channel can reach it; the only witness is the provider profile link in
    `provenance["unresolved"]`, whose HANDLE folds to `fatesend` - the compact fold of
    the added key. The row must re-decide, and the reference must agree.
    """
    _impact_world(tmp_path / "storage")
    with Session(engine) as session:
        batch = placement_service.prepare_impact(session)
    rel = "import/Lantern Keep"
    keys = placement_service._row_channel_keys(rel, batch.facts[rel], batch.library)
    name_keys = placement_service._name_channel_keys(batch.library, proposal_engine.fold_name(FATES))
    assert keys & name_keys == {"fatesend"}, keys
    answer = batch.impact("maker", [FATES])[0]
    assert answer["rows"] == 1 and answer["moves"] == 1
    assert answer == placement_service._impact_reference(session, kind="maker", names=[FATES])[0]


def test_the_impact_path_never_passes_archive_evidence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """An impact preview is a pure read of cached facts - no document, no archive.

    Mutation: pass `archive_evidence` on this path and a queue open starts opening
    archives; the number also becomes un-stampable, because the stamps describe facts
    and this would make the answer depend on bytes.
    """
    _impact_world(tmp_path / "storage")
    real = proposal_engine.placement
    seen: List[object] = []

    def spy(*args, **kwargs):
        seen.append(kwargs.get("archive_evidence"))
        return real(*args, **kwargs)

    monkeypatch.setattr(proposal_engine, "placement", spy)
    with Session(engine) as session:
        placement_service.impact(session, kind="maker", names=[LABS_TWIN, FATES])
        # The reference path goes through `_decide_all`, which is the caller the
        # invariant is really about; both paths must keep it None.
        placement_service._impact_reference(session, kind="maker", names=[LABS_TWIN, FATES])
    assert seen, "the preview decided no rows, so the spy proves nothing"
    assert all(item is None for item in seen)


def test_the_batch_only_ever_adds_so_the_alias_map_is_identical(tmp_path: Path) -> None:
    """Both kinds preview through `_with_name`, which copies the alias map BY REFERENCE.

    Mutation: let a preview write an alias and the batch's alias-resolved pair index
    (and `display_keys`) would describe a different library than the pass, which is the
    one thing a preview must never do.
    """
    names = _impact_world(tmp_path / "storage")
    _rows, _levels, library, _tunables = _prepared_seams()
    for kind in ("maker", "system"):
        for name in names:
            preview = placement_service._with_name(library, kind, name)
            assert preview.aliases is library.aliases
            assert preview.aliases == library.aliases
            assert preview.rejected == library.rejected


def test_one_prepared_batch_answers_both_kinds_and_many_calls(tmp_path: Path) -> None:
    """One build, many cursors, both kinds - what the `vocabulary-impact` workflow needs.

    Mutation: make `impact()` consume the batch and a cursor run answers zeros after
    its first chunk while the stamps still record a computed number.
    """
    names = _impact_world(tmp_path / "storage")
    with Session(engine) as session:
        batch = placement_service.prepare_impact(session)
        first = batch.impact("maker", names)
        systems = batch.impact("system", names)
        second = batch.impact("maker", names[:3])
        assert first == placement_service._impact_reference(session, kind="maker", names=names)
        assert systems == placement_service._impact_reference(session, kind="system", names=names)
        assert second == placement_service._impact_reference(session, kind="maker", names=names[:3])
        assert batch.impact("maker", names) == first, "a reused batch must answer the same"


def test_an_empty_cache_keeps_the_zeroed_shape_and_the_hypothetical_flag() -> None:
    """No rows is zeros, not an error - and `hypothetical` survives the early return.

    Mutation: drop the flag on the empty path and the wire says a preview is a decision
    exactly when there is nothing to preview.
    """
    _wipe_cache()
    with Session(engine) as session:
        for kind in ("maker", "system"):
            got = placement_service.impact(
                session, kind=kind, names=[LABS_TWIN], with_suggestions=True
            )
            reference = placement_service._impact_reference(
                session, kind=kind, names=[LABS_TWIN], with_suggestions=True
            )
            assert got == reference
            assert got == [{
                "kind": kind, "name": LABS_TWIN, "rows": 0, "moves": 0, "bytes": 0,
                "hypothetical": True,
            }]


def test_impact_and_impact_map_agree_with_the_reference(tmp_path: Path) -> None:
    """`impact()` is the batch plus one call, and `impact_map()` keys it by fold."""
    names = _impact_world(tmp_path / "storage")
    with Session(engine) as session:
        got = placement_service.impact(session, kind="maker", names=names)
        assert got == placement_service._impact_reference(session, kind="maker", names=names)
        mapped = placement_service.impact_map(session, kind="maker", names=names)
        assert mapped == {proposal_engine.fold_name(item["name"]): item for item in got}


# --- Mf-snso: the creator channel and the suggestion preview -------------


def test_confirming_a_creator_re_decides_import_area_rows_the_key_channel_reaches(
    tmp_path: Path,
) -> None:
    """AC-2: a creator confirmation changes an import-area row's destination.

    Three creator-corroborated rows live strictly inside `import/`; the creator
    name appears NOWHERE in their basename, ancestors or handle. Before confirming
    it `import/<name>` lifts to the top level (`import-area` + confirm note);
    confirming `Quillwright` files each under `Quillwright/<name>`. So the
    creator metadata must be a row channel key (`Mf-snso`) or `ImpactBatch`
    under-reports the confirmation.

    Mutation: drop the creator channel from `_row_channel_keys` and
    `batch.affected` misses the rows while `_impact_reference` answers 3 rows /
    3 moves.
    """
    root = tmp_path / "storage"
    _wipe_cache()
    creator = "Quillwright"
    rels = [f"import/{name}" for name in ("Alpha", "Beta", "Gamma")]
    for rel in rels:
        _dir_with_model(
            root, rel, readme=f"Created by Thingiverse user {creator}\n"
        )
        _cache_row(root, rel)

    with Session(engine) as session:
        batch = placement_service.prepare_impact(session)
    for rel in rels:
        assert creator.casefold() not in rel.casefold(), "the path names no creator"
        facts = batch.facts[rel]
        assert facts.metadata["creator"]["value"] == creator
        assert creator.casefold() not in facts.name.casefold()
        assert not facts.provenance.get("unresolved"), "no handle names the creator"

    preview_variants = placement_service.placement_variants_with(
        batch.variants, batch.sizes, batch.by_raw, batch.by_resolved,
        batch.library, "maker", creator,
    )
    affected = batch.affected("maker", creator, preview_variants)
    assert set(rels) <= affected, sorted(affected)

    answer = batch.impact("maker", [creator])[0]
    assert answer["rows"] == 3
    assert answer["moves"] == 3
    with Session(engine) as session:
        reference = placement_service._impact_reference(
            session, kind="maker", names=[creator]
        )[0]
    assert answer == reference


def test_with_suggestions_preview_files_import_rows_under_suggested_names(
    tmp_path: Path,
) -> None:
    """AC-2: `with_suggestions=True` is a HYPOTHETICAL 'if confirmed' vocabulary.

    The real `load()` excludes suggested rows, so the three import drops fall to
    the top level (`import-area` with maker None); the preview library includes
    the suggestion, so the same rows are decided as if confirmed and file under
    `Grimhollow Forge/`. Pin the preview's deliberate difference.

    Mutation: include suggested rows in `load()` and the real pass starts filing
    work under names nobody confirmed; drop them from `with_suggestions` and the
    preview tells the operator a suggestion changes nothing.
    """
    for product in ("Ruins", "Bridge", "Tower"):
        _drop(tmp_path, GRIMHOLLOW, product)
    with Session(engine) as session:
        session.execute(
            text(
                "INSERT INTO maker (name, canonical_name, status, aliases_json, "
                "evidence_json, witness_rows) VALUES (:name, :name, 'suggested', '[]', '[]', 3)"
            ),
            {"name": GRIMHOLLOW},
        )
        session.commit()

    real_library = _library()
    with Session(engine) as session:
        preview_library = vocabulary_service.load(session, with_suggestions=True)
    assert proposal_engine.fold_name(GRIMHOLLOW) not in real_library.makers
    assert proposal_engine.fold_name(GRIMHOLLOW) in preview_library.makers

    real_row = _row_report(tmp_path, real_library)["import/Grimhollow Forge - Ruins"]
    preview_row = _row_report(tmp_path, preview_library)["import/Grimhollow Forge - Ruins"]

    assert real_row["parent"] == ""
    assert real_row["proposed"] == "Grimhollow Forge - Ruins"
    assert real_row["rule"] == "top-level"
    assert real_row["maker"] is None
    assert "inside the import area" not in real_row["evidence"]

    assert preview_row["parent"] == GRIMHOLLOW
    assert preview_row["proposed"] == f"{GRIMHOLLOW}/Grimhollow Forge - Ruins"
    assert preview_row["rule"] == "name-evidence"
    assert preview_row["maker"] == GRIMHOLLOW


def test_a_container_takes_the_whole_folder_name_not_a_token_window(
    tmp_path: Path,
) -> None:
    """A container folder holds 42 direct archives, and its whole name is the suggestion.

    `Lord of the Print` holds 42 direct archive files, so `container_counts()` scores
    it as a container and admits it. Its only surviving token run is `Lord of`, because
    `the` and `print` are `MAKER_STOPWORDS`; the whole-name rule for a container keeps
    the folder's own name instead of that window, while the archive stems (`Drop 000`
    and so on) mine no run at all.

    Mutation: keep the run canonical for a container and this row reads `Lord of`.
    """
    root = tmp_path / "library"
    folder = root / "Lord of the Print"
    folder.mkdir(parents=True)
    suffixes = sorted(proposal_engine.ARCHIVE_EXTS)
    for index in range(42):
        name = f"Drop {index:03d}{suffixes[index % len(suffixes)]}"
        (folder / name).write_bytes(b"PK\x05\x06" + b"\x00" * 18)

    levels = proposal_engine.scan_levels(str(root))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(root))
    )
    assert containers == {"Lord of the Print": 42}, containers
    vocabulary = proposal_engine.maker_vocabulary(levels, containers=containers)
    suggestions = vocabulary["suggestions"]
    assert "lord of the print" in suggestions, sorted(suggestions)
    assert len(suggestions) == 1, sorted(suggestions)
    record = suggestions["lord of the print"]
    assert record["canonical"] == "Lord of the Print"
    assert record["tier"] == "container"
    assert record["source"] == "container"
    assert record["projects"] == 42, "the 42 direct archives are 42 drops"
    assert record["count"] == 1, "one folder entry witnesses the name"


def _archive_container(root: Path, name: str, count: int = 5) -> None:
    """`count` direct archive files in one folder: the container shape, no model below."""
    folder = root / name
    folder.mkdir(parents=True, exist_ok=True)
    suffixes = sorted(proposal_engine.ARCHIVE_EXTS)
    for index in range(count):
        (folder / f"Drop {index:03d}{suffixes[index % len(suffixes)]}").write_bytes(
            b"PK\x05\x06" + b"\x00" * 18
        )


def test_a_drop_shaped_container_is_not_proposed_while_the_makers_it_names_stay_whole(
    tmp_path: Path,
) -> None:
    """Mf-qvn9 (AC-3): the owner's CA family, and the keeps that must NOT fold with it.

    `CA3d Studios` is a container of five child FOLDERS (`Wave 01`..`Wave 05`, each
    holding five direct archives), so it scores five drops and each child is a
    container too - the children are never proposed because `Wave 01` carries a numeric
    token and no window of it survives the token gates. `CA 3D Studios - 2023-12 - Beast
    Samurai` is the DROP-shaped container: a folder holding five direct archives whose
    name starts with a maker this run already proposes, spelled with SPACES the maker
    itself does not use.

    The fold is `_vendor_key` + `_compact` compared at the candidate's whole-TOKEN
    boundaries, and NOT `vocab_key`: `_compact("CA 3D Studios") ==
    _compact("CA3d Studios") == "ca3dstudios"` at the k=3 token boundary, so the drop is
    removed and the ledger says which maker it is a drop of - while `vocab_key` would
    read `ca ed studios` against `caed studios` and never equate them.

    `Lord of the Print - Wave 2` is a drop for the same reason (k=4, the whole confirmed
    name), and `Loot Studio Stuff` is the boundary GUARD: its k=2 compact prefix is
    `lootstudio`, which is not `lootstudios`, so `Loot Studios` does not suppress it.
    `Lord of the Print`, `Loot Studios`, `Titan Forge`, `Cyber Forge` and `Arid Hills
    Gaming` all stay whole: no proper prefix of their names is a name the vocabulary
    knows.

    Mutation: fold with `vocab_key` and the CA drop (and every leet-spelled maker) is
    proposed again; compare without the whole-token boundary and `Loot Studio Stuff`
    disappears from the queue; pick the shortest prefix or a set-order display and the
    ledger names the wrong maker.
    """
    root = tmp_path / "library"
    for index in range(1, 6):
        _archive_container(root, f"CA3d Studios/Wave 0{index}")
    _archive_container(root, "CA 3D Studios - 2023-12 - Beast Samurai")
    for name in ("Lord of the Print", "Loot Studios", "Titan Forge", "Cyber Forge",
                 "Arid Hills Gaming"):
        _archive_container(root, name)
    _archive_container(root, "Lord of the Print - Wave 2")
    _archive_container(root, "Loot Studio Stuff")

    levels = proposal_engine.scan_levels(str(root))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(root))
    )
    assert containers == {
        "Arid Hills Gaming": 5,
        "CA 3D Studios - 2023-12 - Beast Samurai": 5,
        "CA3d Studios": 5,
        "CA3d Studios/Wave 01": 5,
        "CA3d Studios/Wave 02": 5,
        "CA3d Studios/Wave 03": 5,
        "CA3d Studios/Wave 04": 5,
        "CA3d Studios/Wave 05": 5,
        "Cyber Forge": 5,
        "Loot Studio Stuff": 5,
        "Loot Studios": 5,
        "Lord of the Print": 5,
        "Lord of the Print - Wave 2": 5,
        "Titan Forge": 5,
    }, containers
    vocabulary = proposal_engine.maker_vocabulary(levels, containers=containers)
    proposed = {record["canonical"]: record for record in vocabulary["suggestions"].values()}

    # The parent is proposed WHOLE and at the container tier, reached by its five drops.
    assert proposed["CA3d Studios"]["tier"] == "container"
    assert proposed["CA3d Studios"]["source"] == "container"
    assert proposed["CA3d Studios"]["projects"] == 5
    # The drop is ABSENT from the queue and PRESENT in the ledger, named by the maker it
    # is a drop of - the same-run parent, since this test confirms no maker in the library.
    assert "CA 3D Studios - 2023-12 - Beast Samurai" not in proposed, sorted(proposed)
    assert "Lord of the Print - Wave 2" not in proposed, sorted(proposed)
    assert vocabulary["drops"] == {
        "CA 3D Studios - 2023-12 - Beast Samurai": "CA3d Studios",
        "Lord of the Print - Wave 2": "Lord of the Print",
    }, "only the two drop-shaped containers are removed, and each names its maker"
    # The `Wave 0N` children are containers too, and NOT ONE of them is proposed: a
    # numeric token refuses every window, so the fixture cannot propose them by accident.
    assert not [name for name in proposed if name.startswith("CA3d Studios/")], sorted(
        proposed
    )
    # The boundary GUARD: `lootstudio` is not `lootstudios`, so the whole-TOKEN compact
    # comparison leaves `Loot Studio Stuff` in the queue though `Loot Studios` is there.
    assert "Loot Studio Stuff" in proposed, (
        "lootstudio != lootstudios: `Loot Studios` is not a whole-token prefix of it"
    )
    # The genuine containers stay whole, at the container tier, five drops behind each.
    for name in ("Lord of the Print", "Loot Studios", "Titan Forge", "Cyber Forge",
                 "Arid Hills Gaming", "Loot Studio Stuff"):
        record = proposed[name]
        assert record["canonical"] == name, f"{name} must keep its whole folder name"
        assert record["tier"] == "container", name
        assert record["projects"] == 5, name

    # The other door: the operator's own CONFIRMED row for the maker, folded with
    # `fold_name`. The drop is still dropped, and the ledger still resolves to a
    # CA3d-spelling display.
    confirmed = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        library=proposal_engine.LibraryVocabulary(
            makers={proposal_engine.fold_name("CA3d Studios"): "CA3d Studios"}
        ),
    )
    confirmed_names = {record["canonical"] for record in confirmed["suggestions"].values()}
    assert "CA3d Studios" in confirmed_names
    assert "CA 3D Studios - 2023-12 - Beast Samurai" not in confirmed_names
    assert "CA3d" in confirmed["drops"]["CA 3D Studios - 2023-12 - Beast Samurai"], (
        "the ledger's display is the operator's spelling of the maker, not the folder's"
    )


# --- Mf-qfok: container-tier name relaxations, against the owner's folder shapes --
#
# The owner's own folder names live here as DATA, per the module's rule; every other
# test file uses invented names only.


def test_a_single_token_and_a_trailing_number_container_are_admitted_by_their_evidence(
    tmp_path: Path,
) -> None:
    """The owner's real container shapes: three added, three still refused, floor kept.

    `EmanG` and `BigMrTong` are single tokens (`no-token-window`) and `Arvalon 8` ends
    in a one-digit tail (`numeric-token`); at `tier="container"` all three pass and in
    a tree of five-drop containers each is proposed under its WHOLE folder name at the
    `container` tier. `GameScape3d_STOB_2.0` is refused `numeric-token` at BOTH tiers
    (its shape is `None` because `2` and `0` are two numeric tokens), yet it still has
    a surviving token run (`GameScape3d STOB`), so the pre-existing container whole-name
    rule proposes it. `Celius0-0 (4)` and `Dragon (1) (1)` have shape `None` and no
    surviving run, so they stay absent; `BigMrTong` with one drop is below the floor
    of five and is absent, while a five-drop `BigMrTong` in a second tree IS admitted.

    Mutation: skip `numeric-token` for every container and Celius0-0/Dragon are
    proposed; require a surviving run and EmanG/Arvalon 8 never appear; ignore the
    floor and the one-drop BigMrTong is proposed.
    """
    assert proposal_engine.suggestion_refusal("EmanG") == "no-token-window"
    assert proposal_engine.suggestion_refusal("EmanG", tier="container") is None
    assert proposal_engine.suggestion_refusal("BigMrTong") == "no-token-window"
    assert proposal_engine.suggestion_refusal("BigMrTong", tier="container") is None
    assert proposal_engine.suggestion_refusal("Arvalon 8") == "numeric-token"
    assert proposal_engine.suggestion_refusal("Arvalon 8", tier="container") is None
    assert proposal_engine.suggestion_refusal("GameScape3d_STOB_2.0") == "numeric-token"
    assert proposal_engine.suggestion_refusal(
        "GameScape3d_STOB_2.0", tier="container"
    ) == "numeric-token"
    assert proposal_engine.suggestion_refusal("Celius0-0 (4)") == "numeric-token"
    assert proposal_engine.suggestion_refusal(
        "Celius0-0 (4)", tier="container"
    ) == "numeric-token"
    assert proposal_engine.suggestion_refusal("Dragon (1) (1)") == "numeric-token"
    assert proposal_engine.suggestion_refusal(
        "Dragon (1) (1)", tier="container"
    ) == "numeric-token"

    assert proposal_engine.maker_tokens("Arvalon 8") == []
    assert proposal_engine.maker_tokens("Celius0-0 (4)") == []
    assert proposal_engine.maker_tokens("Dragon (1) (1)") == []
    assert [
        run["display"] for run in proposal_engine.maker_tokens("GameScape3d_STOB_2.0")
    ] == ["GameScape3d STOB"]

    root = tmp_path / "library"
    for name, count in (
        ("EmanG", 5), ("Arvalon 8", 5), ("GameScape3d_STOB_2.0", 5),
        ("Celius0-0 (4)", 5), ("Dragon (1) (1)", 5), ("BigMrTong", 1),
    ):
        _archive_container(root, name, count)
    levels = proposal_engine.scan_levels(str(root))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(root))
    )
    assert containers["EmanG"] == 5, containers
    assert containers["Arvalon 8"] == 5, containers
    assert containers["GameScape3d_STOB_2.0"] == 5, containers
    assert containers["Celius0-0 (4)"] == 5, containers
    assert containers["Dragon (1) (1)"] == 5, containers
    assert containers["BigMrTong"] == 1, containers

    vocabulary = proposal_engine.maker_vocabulary(levels, containers=containers)
    proposed = {record["canonical"]: record for record in vocabulary["suggestions"].values()}
    for name in ("EmanG", "Arvalon 8", "GameScape3d_STOB_2.0"):
        assert name in proposed, sorted(proposed)
        record = proposed[name]
        assert record["canonical"] == name, name
        assert record["tier"] == "container", name
        assert record["projects"] == 5, name
    for absent in ("Celius0-0 (4)", "Dragon (1) (1)", "BigMrTong"):
        assert absent not in proposed, sorted(proposed)

    second = tmp_path / "second"
    _archive_container(second, "BigMrTong", 5)
    second_levels = proposal_engine.scan_levels(str(second))
    second_containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(second))
    )
    assert second_containers["BigMrTong"] == 5, second_containers
    second_proposed = {
        record["canonical"]: record
        for record in proposal_engine.maker_vocabulary(
            second_levels, containers=second_containers
        )["suggestions"].values()
    }
    assert "BigMrTong" in second_proposed, sorted(second_proposed)
    assert second_proposed["BigMrTong"]["canonical"] == "BigMrTong"
    assert second_proposed["BigMrTong"]["tier"] == "container"


def test_the_seven_digit_tail_is_still_refused_and_is_a_project_root_under_scope(
    tmp_path: Path,
) -> None:
    """A seven-digit tail is not a `trailing` shape, and a project root is `tree`.

    `40MM_Grenade_Bookends_w__Secret_Stash_4159958` has surviving token runs, so it is
    proposed, but its final token is a seven-digit number, not a short trailing one:
    `suggestion_refusal()` says `numeric-token` both strictly and at `tier="container"`.
    When it IS a project root (`projects=frozenset({name})`) the entry is admitted at
    the `tree` tier - never `container` - and `maker_vocabulary()` still lists it at
    `tree` (pinning the admission rather than asserting absence).

    Mutation: read any digit tail as `trailing` and the refusal turns `None` at the
    container tier; admit a project root as container evidence and the explanation
    claims `admission container`.
    """
    name = "40MM_Grenade_Bookends_w__Secret_Stash_4159958"
    assert proposal_engine.suggestion_refusal(name) == "numeric-token"
    assert proposal_engine.suggestion_refusal(name, tier="container") == "numeric-token"

    root = tmp_path / "library"
    _archive_container(root, name, 5)
    levels = proposal_engine.scan_levels(str(root))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(root))
    )
    assert containers[name] == 5, containers
    projects = frozenset({name})

    explained = proposal_engine.explain_suggestion(
        name, levels, projects=projects, containers=containers
    )
    assert explained["refusal"] == "numeric-token"
    assert [entry["admission"] for entry in explained["entries"]] == ["tree"], (
        "a project root is tree tier, never container evidence"
    )

    vocabulary = proposal_engine.maker_vocabulary(
        levels, projects=projects, containers=containers
    )
    suggestions = vocabulary["suggestions"]
    assert suggestions, "the run survives at the tree tier; do not assert absence"
    assert all(record["tier"] == "tree" for record in suggestions.values())
    assert all(record["source"] == "tree" for record in suggestions.values())
    assert all(record["canonical"] != name for record in suggestions.values()), (
        "a tree-tier project keeps its run canonical, not the whole folder name"
    )

