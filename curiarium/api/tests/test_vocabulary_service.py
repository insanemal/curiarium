"""The vocabulary service: load, revision, suggest, the six decisions, and undo.

The engine knows how to LOOK; this module is where "what THIS library has" lives. The
tests below pin the four invariants the design rests on:

* a fresh database has NO vocabulary, so nothing is proposed from it;
* a SUGGESTED name is never in `load().makers`, so nothing unconfirmed can move a file;
* a REJECTED name is filtered at the SOURCE, so it cannot reappear in a suggestion;
* a decision is one audited batch whose `before` state `undo` can replay.

Every fixture name is INVENTED (`Grimhollow Forge`, `MOTH Studios`, `Kestrel Works`,
`Kestrel Grid`): a test that only passes because of one operator's library is a bug in
this ticket, and the acceptance fixture for those names lives in
`test_placement_vocabulary.py` as DATA.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlmodel import Session, select

import audit
import curator_cache
import db
import library_scan
import models
import proposal_engine
import settings_service
import vocabulary_service
from db import engine
from migrations import run_migrations

GRIMHOLLOW = "Grimhollow Forge"
MOTH = "MOTH Studios"
KESTREL = "Kestrel Works"
GRID = "Kestrel Grid"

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


def _ctx(username: str = "operator") -> audit.AuditContext:
    return audit.AuditContext(
        actor=audit.Actor(username, "admin", "user", None),
        request_id="test",
        method="POST",
        path="/curator/vocabulary/decision",
    )


def _decide(decision: dict) -> dict:
    with Session(engine) as session:
        return vocabulary_service.apply_decision(session, _ctx(), decision, actor="operator")


def _load() -> proposal_engine.LibraryVocabulary:
    with Session(engine) as session:
        return vocabulary_service.load(session)


def _evidence_places(name: str) -> list[str]:
    """The places a suggested maker row's evidence names, in order."""
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)
    row = next(row for row in rows["makers"] if row["canonical_name"] == name)
    return [entry["where"] for entry in row["evidence"]]


def test_a_fresh_library_has_no_vocabulary_at_all() -> None:
    """No makers, no systems, no aliases: the engine is told nothing.

    Mutation: seed a name here (or anywhere in the migration) and every install
    inherits a vocabulary that is not its own.
    """
    library = _load()
    assert dict(library.makers) == {}
    assert dict(library.systems) == {}
    assert dict(library.aliases) == {}
    assert dict(library.system_makers) == {}
    assert library.rejected == frozenset()

    with Session(engine) as session:
        assert vocabulary_service.list_rows(session)["counts"] == {
            "suggested": 0, "confirmed": 0, "rejected": 0,
        }


def test_a_confirmed_maker_reaches_the_engine_and_a_suggested_one_does_not() -> None:
    """`load()` is the boundary between "the operator agreed" and "the engine guessed".

    Mutation: include suggested rows in `load()` and confirming a name stops meaning
    anything - the first suggestion would already move files.
    """
    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    assert _load().maker_display(MOTH.casefold()) == MOTH

    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name=GRIMHOLLOW, canonical_name=GRIMHOLLOW, status="suggested",
            evidence_json="[]", witness_rows=3,
        ))
        session.commit()

    library = _load()
    assert library.maker_display(MOTH.casefold()) == MOTH
    assert library.maker_display(GRIMHOLLOW.casefold()) is None
    preview = vocabulary_service.load(_session(), with_suggestions=True)
    assert preview.maker_display(GRIMHOLLOW.casefold()) == GRIMHOLLOW


def _session() -> Session:
    return Session(engine)


def test_a_rejected_name_is_never_proposed_again() -> None:
    """ACCEPTANCE: rejection is a filter at the SOURCE, not a report-time skip.

    Mutation: filter rejected names in the report instead of in
    `maker_vocabulary()` and they come back through `suggest()`, which is the one
    surface the operator would have to re-read every pass.
    """
    levels = [
        {"path": ".", "entries": [
            {"name": f"{GRIMHOLLOW} - Ruins {index}", "kind": "dir", "ext": ""}
            for index in range(3)
        ]},
    ]
    before = proposal_engine.maker_vocabulary(levels)
    assert GRIMHOLLOW.casefold() in before["candidates"], "the tree demonstrates it"

    _decide({"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW})
    _decide({"action": "reject", "kind": "maker", "ids": [
        _row_id("maker", GRIMHOLLOW)
    ]})
    library = _load()
    assert GRIMHOLLOW.casefold() in library.rejected

    after = proposal_engine.maker_vocabulary(levels, library=library)
    assert GRIMHOLLOW.casefold() not in after["candidates"]
    assert GRIMHOLLOW.casefold() not in after["makers"]


def _row_id(kind: str, canonical: str) -> int:
    model = models.VocabularyMaker if kind == "maker" else models.VocabularySystem
    with Session(engine) as session:
        for row in session.exec(select(model)).all():
            if row.canonical_name.casefold() == canonical.casefold():
                return int(row.id or 0)
    raise AssertionError(f"no {kind} row named {canonical}")


def test_suggest_proposes_only_what_the_tree_demonstrates() -> None:
    """A run shared by `min_siblings` drops is a suggestion; two drops are not.

    A three-drop name yields several token RUNS ("grimhollow forge", "grimhollow forge
    drop", "forge drop") and every one of them is honestly reported - ranking them and
    collapsing the overlapping ones is `Mf-1j77`'s signpost work, not this ticket's.
    What this pins is that the DEMONSTRATED name is suggested, that the two-drop name
    is not, and that a suggestion is `suggested`, never `confirmed`.
    """
    storage = Path(db.STORAGE)
    for maker, count in ((GRIMHOLLOW, 3), (MOTH, 2)):
        for index in range(count):
            folder = storage / "import" / f"{maker} - Drop {index}"
            folder.mkdir(parents=True)
            (folder / "model.stl").write_text("solid\n", encoding="utf-8")

    levels = proposal_engine.scan_levels(str(storage))
    walk = proposal_engine.maker_vocabulary(levels)
    assert walk["candidates"][GRIMHOLLOW.casefold()]["count"] == 3
    assert MOTH.casefold() not in walk["candidates"]

    with Session(engine) as session:
        result = vocabulary_service.suggest(session, scope="")
    assert result["suggested"] >= 1
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)
    names = {row["canonical_name"] for row in rows["makers"]}
    assert GRIMHOLLOW in names
    assert MOTH not in names
    grimhollow = next(row for row in rows["makers"] if row["canonical_name"] == GRIMHOLLOW)
    assert grimhollow["status"] == "suggested"
    assert grimhollow["witness_rows"] == 3
    assert grimhollow["evidence"][0]["kind"] == "folder"


def test_a_root_witnessed_suggestion_says_the_library_root() -> None:
    """A run witnessed at the walk root must not reach the screen as an empty place.

    The walk calls the library root `"."`, and a row written before that was true
    carries `""`; either printed beside "a folder name" tells the operator nothing.
    Mutation: keep `where[0]` and the flagship screen renders "a folder name: " with
    nothing after the colon.
    """
    storage = Path(db.STORAGE)
    for index in range(3):
        folder = storage / f"{MOTH} - Drop {index}"
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")

    places = _evidence_places(MOTH)
    assert places
    assert all(place and place == place.strip() for place in places)
    assert places[0] == "the library root"


def test_a_name_witnessed_in_two_places_says_both() -> None:
    """The evidence answers "where did this come from", so a second place is not noise.

    Mutation: report only the first level path and the operator cannot tell a name
    they see in `import` from one they see at the root.
    """
    storage = Path(db.STORAGE)
    for index in range(3):
        root_drop = storage / f"{KESTREL} - Root Drop {index}"
        root_drop.mkdir(parents=True)
        (root_drop / "model.stl").write_text("solid\n", encoding="utf-8")
        import_drop = storage / "import" / f"{KESTREL} - Import Drop {index}"
        import_drop.mkdir(parents=True)
        (import_drop / "model.stl").write_text("solid\n", encoding="utf-8")

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")

    places = _evidence_places(KESTREL)
    assert len(places) > 1
    assert places == ["the library root", "import"]
    assert all(place and place == place.strip() for place in places)


def test_the_evidence_caps_the_folder_names_it_lists() -> None:
    """One name in a dozen folders is one row, not a wall of paths.

    The name ends in a signpost (`Kestrel Works`) so the collapsing ranking keeps it
    as the suggested name; a name with no signpost at all is a different test.

    Mutation: append every level path and a name seen across a wide library turns its
    own review row into a directory listing.
    """
    storage = Path(db.STORAGE)
    for index in range(3):
        root_drop = storage / f"{KESTREL} - Root Drop {index}"
        root_drop.mkdir(parents=True)
        (root_drop / "model.stl").write_text("solid\n", encoding="utf-8")
    for place in range(5):
        for index in range(3):
            drop = storage / f"loc{place}" / f"{KESTREL} - Drop {index}"
            drop.mkdir(parents=True)
            (drop / "model.stl").write_text("solid\n", encoding="utf-8")

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")

    assert _evidence_places(KESTREL) == [
        "the library root", "loc0", "loc1", "loc2",
    ]


def test_suggest_never_revives_a_decided_row() -> None:
    """A confirmed or rejected name keeps its decision across every later run.

    Mutation: refresh a decided row's evidence without checking its status and a
    nightly pass silently un-rejects everything the operator said no to.
    """
    storage = Path(db.STORAGE)
    for index in range(3):
        folder = storage / "import" / f"{KESTREL} - Drop {index}"
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    row_id = _row_id("maker", KESTREL)
    _decide({"action": "reject", "kind": "maker", "ids": [row_id]})

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)
    kestrel = [row for row in rows["makers"] if row["canonical_name"] == KESTREL]
    assert [row["status"] for row in kestrel] == ["rejected"]
    assert KESTREL.casefold() not in _load().makers


def test_suggest_proposes_a_system_a_project_already_records() -> None:
    """A project row that already names a system IS evidence for it.

    Mutation: guess at capitalised words instead and every heading becomes a system.
    """
    with Session(engine) as session:
        session.execute(
            text(
                "INSERT INTO project (id, name, systems_json, origin, metadata_json, "
                "created_at, updated_at) VALUES "
                "('p1', 'Mireglass Gate', :systems, 'own', '{}', '2026-01-01', '2026-01-01')"
            ),
            {"systems": json.dumps([GRID])},
        )
        session.commit()

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)
    assert [row["canonical_name"] for row in rows["systems"]] == [GRID]
    assert rows["systems"][0]["evidence"][0]["kind"] == "name"


def test_an_alias_folds_a_second_spelling_onto_the_operators_choice() -> None:
    """`rename` keeps the old spelling as an alias, so both fold to one key."""
    _decide({"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW})
    _decide({
        "action": "rename", "kind": "maker",
        "id": _row_id("maker", GRIMHOLLOW), "canonical_name": "Grim Hollow Forge",
    })
    library = _load()
    assert library.maker_display("grim hollow forge") == "Grim Hollow Forge"
    assert library.maker_display("grimhollow forge") == "Grim Hollow Forge"


def test_merge_keeps_one_row_and_folds_every_other_spelling_into_it() -> None:
    """Merging is the operator saying "these are one maker", and undo puts them back."""
    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    _decide({"action": "add", "kind": "maker", "canonical_name": "Moth Studio"})
    merged = _decide({
        "action": "merge", "kind": "maker",
        "ids": [_row_id("maker", MOTH), _row_id("maker", "Moth Studio")],
        "canonical_name": MOTH,
    })
    library = _load()
    assert library.maker_display("moth studio") == MOTH
    with Session(engine) as session:
        assert vocabulary_service.list_rows(session)["counts"]["confirmed"] == 1

    with Session(engine) as session:
        restored = vocabulary_service.undo(session, _ctx(), merged["batch"], actor="operator")
    assert restored["restored"] >= 1
    with Session(engine) as session:
        assert vocabulary_service.list_rows(session)["counts"]["confirmed"] == 2


def test_split_builds_one_row_per_name_and_undo_collapses_them() -> None:
    _decide({"action": "add", "kind": "maker", "canonical_name": KESTREL})
    split = _decide({
        "action": "split", "kind": "maker", "id": _row_id("maker", KESTREL),
        "names": [KESTREL, "Kestrel Workshop"],
    })
    library = _load()
    assert library.maker_display(KESTREL.casefold()) == KESTREL
    assert library.maker_display("kestrel workshop") == "Kestrel Workshop"

    with Session(engine) as session:
        vocabulary_service.undo(session, _ctx(), split["batch"], actor="operator")
    after = _load()
    assert after.maker_display(KESTREL.casefold()) == KESTREL
    assert after.maker_display("kestrel workshop") is None


def test_undo_reports_a_row_it_could_not_restore() -> None:
    """A name another decision has taken is REPORTED, never silently dropped."""
    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    renamed = _decide({
        "action": "rename", "kind": "maker",
        "id": _row_id("maker", MOTH), "canonical_name": GRIMHOLLOW,
    })
    # A second row now owns the name the rename moved off, so the old spelling
    # cannot be restored onto row 1 without colliding.
    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})

    with Session(engine) as session:
        result = vocabulary_service.undo(session, _ctx(), renamed["batch"], actor="operator")
    assert result["restored"] == 0
    assert result["skipped"] and result["skipped"][0]["reason"]


def test_every_decision_writes_one_audited_batch_with_before_and_after() -> None:
    """The audit row IS the undo journal, so it must carry both states."""
    result = _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    assert result["batch"]
    with Session(engine) as session:
        rows = session.execute(
            text("SELECT detail_json FROM audit_events WHERE action = :action"),
            {"action": audit.VOCABULARY_DECISION},
        ).fetchall()
    detail = json.loads(rows[-1][0])
    assert detail["batch"] == result["batch"]
    assert detail["rows"][0]["before"] is None, "a created row has no before state"
    assert detail["after"][0]["canonical_name"] == MOTH


def test_the_revision_moves_when_a_decision_moves_and_not_otherwise() -> None:
    """The cache's fifth key: a decision changes it, reading it does not.

    Mutation: hash `decided_at`/`decided_by` as well and every restart re-decides the
    whole library for a timestamp nobody's decision depends on.
    """
    with Session(engine) as session:
        before = vocabulary_service.revision(session)
    assert before == _revision()

    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    assert _revision() != before

    # Re-writing the same decision (a confirm of the same row) moves `decided_at`
    # but not the verdict, so the decision-affecting digest must NOT move.
    stable = _revision()
    _decide({"action": "confirm", "kind": "maker", "ids": [_row_id("maker", MOTH)]})
    assert _revision() == stable


def _revision() -> str:
    with Session(engine) as session:
        return vocabulary_service.revision(session)


def test_the_two_revisions_are_independent_axes() -> None:
    """A system edit moves the system axis only; a maker edit the maker axis only.

    This is what lets a system change re-read documents while a maker change is a
    pure re-decide, and it is why the cache stores two revisions rather than one.
    """
    with Session(engine) as session:
        makers_before = vocabulary_service.maker_revision_number(session)
        systems_before = vocabulary_service.system_revision_number(session)

    _decide({"action": "add", "kind": "system", "canonical_name": GRID})
    with Session(engine) as session:
        assert vocabulary_service.system_revision_number(session) != systems_before
        assert vocabulary_service.maker_revision_number(session) == makers_before

    systems_now = _system_number()
    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    with Session(engine) as session:
        assert vocabulary_service.maker_revision_number(session) != makers_before
        assert vocabulary_service.system_revision_number(session) == systems_now


def _system_number() -> int:
    with Session(engine) as session:
        return vocabulary_service.system_revision_number(session)


def test_a_signpost_edit_does_not_move_the_vocab_revision() -> None:
    """A signpost edit re-ranks and re-annotates; it decides nothing.

    Throwing away every cached decision for it would be a re-read of every archive for
    a cosmetic change, so the word lists are deliberately not in `_revision_payload`.
    The contrast is a DECIDE-time number, which must move it.

    Mutation: add the word lists to `_revision_payload` and this reds.
    """
    try:
        with Session(engine) as session:
            before = vocabulary_service.revision(session)
            maker_before = vocabulary_service.maker_revision_number(session)

        with Session(engine) as session:
            settings_service.set_curator_signposts(
                {"words": ["werkstatt"], "anti_words": []}, session=session
            )
            session.commit()

        with Session(engine) as session:
            assert vocabulary_service.revision(session) == before
            assert vocabulary_service.maker_revision_number(session) == maker_before

        settings_service.set_curator_tunables(
            {**settings_service.get_curator_tunables(), "placement_min_siblings": 4}
        )
        with Session(engine) as session:
            assert vocabulary_service.revision(session) != before
    finally:
        with Session(engine) as session:
            session.execute(text("DELETE FROM appconfig WHERE key LIKE 'curator.%'"))
            session.commit()
