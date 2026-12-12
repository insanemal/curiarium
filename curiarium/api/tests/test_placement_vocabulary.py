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

from pathlib import Path

import pytest
from sqlalchemy import text
from sqlmodel import Session

import db
import library_scan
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
