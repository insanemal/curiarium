"""The vocabulary service: load, revision, suggest, the eight decisions, and undo.

The engine knows how to LOOK; this module is where "what THIS library has" lives. The
tests below pin the four invariants the design rests on:

* a fresh database has NO vocabulary, so nothing is proposed from it;
* a SUGGESTED name is never in `load().makers`, so nothing unconfirmed can move a file;
* a REJECTED name is filtered at the SOURCE, so it cannot reappear in a suggestion;
* a decision is one audited batch whose `before` state `undo` can replay - and the
  eighth decision, `reject_pair`, is the one that is NOT a batch of rows: it moves
  nothing and its "before" is a settings list, which `undo` puts back whole. The
  bulk door, `add_list`, types many rows under one batch and one undo.

Every fixture name is INVENTED (`Grimhollow Forge`, `MOTH Studios`, `Kestrel Works`,
`Kestrel Grid`): a test that only passes because of one operator's library is a bug in
this ticket, and the acceptance fixture for those names lives in
`test_placement_vocabulary.py` as DATA. The one exception is the merge pair reported
from the owner's database (`Mf-aq7q`): those two spellings are the reported CASE, and
they are seeded here rather than read from a library, so every assertion about them is
about the merge's arithmetic and not about anyone's rows.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Callable

import pytest
from sqlalchemy import event, text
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
# One company typed three ways, the same table `test_vocabulary_folding.py` measures:
# two spellings that differ only by case/whitespace already fold together, and the
# leet one is the spelling only the SUGGESTION key collapses. The row identity here
# is `vocab_key`, so all three are one `suggested` row and the other two ride it as
# aliases - the queue asks the operator once.
LEET = "V3LLM00R Forge"
PLAIN = "Vellmoor Forge"
LOWERED = "vellmoor  forge"
# The pair REPORTED from the owner's database (`Mf-aq7q`), not a library fixture: a
# SUGGESTED spelling the walk witnessed fifty times beside a CONFIRMED one the operator
# had already answered, spelled without the space. Every assertion about it is about the
# ARITHMETIC (which row survives, and what `witness_rows` becomes), which is the same
# for any two names.
CA3D_SUGGESTED = "CA 3D Studios"
CA3D_CONFIRMED = "CA3d Studios"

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
    # The facts fingerprint is memoised per process, and a test that writes rows straight
    # down (or a previous test's rows) must not be read through a stale memo.
    curator_cache.invalidate_facts_fingerprint()
    vocabulary_service.invalidate_current()
    yield storage
    _truncate()
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()
    vocabulary_service.invalidate_current()


def _truncate() -> None:
    with Session(engine) as session:
        for table in _TABLES:
            session.execute(text(f"DELETE FROM {table}"))
        # A refused PAIR is a settings fact, not a row, so it outlives the vocabulary
        # tables it was decided against and has to be cleared beside them: a refusal
        # left behind by one test would silently filter the next one's proposals.
        for key in (
            vocabulary_service.REJECTED_PAIRS_KEY,
            "curator.suggestion_run",
            settings_service.CURATOR_IMPORT_AREA_KEY,
        ):
            session.execute(
                text("DELETE FROM appconfig WHERE key = :key"),
                {"key": key},
            )
        session.commit()


def _cache_the_tree(root: Path) -> None:
    """Write the seeded directories down as the rows a scan leaves behind.

    `suggest()` reads CACHED FACTS (Mf-hjl5): `vocabulary_service._cached_levels`
    rebuilds the walk from the folder tree, the managed asset paths and the Curator's
    own measured rows, so a suggestion never lists a directory and cannot re-peek an
    archive. These tests still seed a REAL tree because they compare the engine's own
    walk (`proposal_engine.scan_levels`, which is unchanged) against the run, and one
    tree is the only way to compare one input twice - so the rows make the same tree
    visible to the cached reader. Nothing here changes what a test asserts.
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
            folder = storage / "Kestrel Vault" / f"{maker} - Drop {index}"
            folder.mkdir(parents=True)
            (folder / "model.stl").write_text("solid\n", encoding="utf-8")

    _cache_the_tree(storage)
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
    _cache_the_tree(storage)

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")

    places = _evidence_places(MOTH)
    assert places
    assert all(place and place == place.strip() for place in places)
    assert places[0] == "the library root"


def test_a_name_witnessed_in_two_places_says_both() -> None:
    """The evidence answers "where did this come from", so a second place is not noise.

    Mutation: report only the first level path and the operator cannot tell a name
    they see in `Kestrel Vault` from one they see at the root.
    """
    storage = Path(db.STORAGE)
    for index in range(3):
        root_drop = storage / f"{KESTREL} - Root Drop {index}"
        root_drop.mkdir(parents=True)
        (root_drop / "model.stl").write_text("solid\n", encoding="utf-8")
        vault_drop = storage / "Kestrel Vault" / f"{KESTREL} - Vault Drop {index}"
        vault_drop.mkdir(parents=True)
        (vault_drop / "model.stl").write_text("solid\n", encoding="utf-8")
    _cache_the_tree(storage)

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")

    places = _evidence_places(KESTREL)
    assert len(places) > 1
    assert places == ["the library root", "Kestrel Vault"]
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
    _cache_the_tree(storage)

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
        folder = storage / "Kestrel Vault" / f"{KESTREL} - Drop {index}"
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")
    _cache_the_tree(storage)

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
    # cannot be restored onto row 1 without colliding. That collision is built with
    # `split`, not `add`: `add` refuses a canonical that shares a vocab key with ANY
    # existing row's canonical OR alias, and the rename left `MOTH Studios` in row 1's
    # aliases. The rule is right - an alias already means "this spelling resolves to
    # that row", so adding it as a second row is exactly the ambiguity the check exists
    # to prevent - and `split` legitimately reuses a spelling without consulting it.
    _decide({"action": "add", "kind": "maker", "canonical_name": KESTREL})
    _decide({
        "action": "split", "kind": "maker", "id": _row_id("maker", KESTREL),
        "names": [KESTREL, MOTH],
    })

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
    The contrast is a DECIDE-time number, which must move it, and `Mf-y6hs`'s queue-only
    container floor still does not move it either (`Mf-10ov` leaves that rule intact;
    the per-library import area is a decision input and moves it - see the test below).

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

        # `Mf-y6hs`: the fifth tunable is a QUEUE-only number - it decides which
        # folders the next suggest/rebuild may propose as a container and no placement
        # decision at all - so it is deliberately absent from `_revision_payload()`.
        settings_service.set_curator_tunables(
            {**settings_service.get_curator_tunables(),
             "placement_container_min_children": 9}
        )
        with Session(engine) as session:
            assert vocabulary_service.revision(session) == before
            assert vocabulary_service.maker_revision_number(session) == maker_before

        settings_service.set_curator_tunables(
            {**settings_service.get_curator_tunables(), "placement_min_siblings": 4}
        )
        with Session(engine) as session:
            assert vocabulary_service.revision(session) != before
        assert settings_service.get_curator_tunables()["placement_container_min_children"] == 9, (
            "Mf-10ov keeps the container floor queue-only: it still does not move the revision"
        )
    finally:
        with Session(engine) as session:
            session.execute(text("DELETE FROM appconfig WHERE key LIKE 'curator.%'"))
            session.commit()


# --- the suggestion key, the rejected pairs and the merge journal -------------


def _drop(root: Path, maker: str, product: str) -> None:
    """One drop on disk, plus the folder row a scan would have written for it."""
    folder = root / f"{maker} - {product}"
    folder.mkdir(parents=True)
    (folder / "model.stl").write_text("solid\n", encoding="utf-8")
    _cache_the_tree(root)


def _suggest() -> dict:
    with Session(engine) as session:
        return vocabulary_service.suggest(session, _ctx(), scope="", actor="operator")


def _maker_names() -> list[str]:
    with Session(engine) as session:
        return [row["canonical_name"] for row in vocabulary_service.list_rows(session)["makers"]]


def _placement_makers(root: Path) -> dict:
    """`placement_rows` reduced to what a row says about its MAKER, per physical path.

    One key per row, `(maker, proposed, moves)`: the maker display a row reports (or
    None), where the row is proposed to live, and whether that is a move. The walk is
    handed the CONFIRMED vocabulary, because a suggestion that reached `placement()`
    would be the one thing the whole design forbids.
    """
    with Session(engine) as session:
        library = vocabulary_service.load(session)
    report = proposal_engine.placement_rows(str(root), library=library)
    return {
        row["current"]: (row["maker"], row["proposed"], row["moves"])
        for row in report["rows"]
    }


def test_two_spellings_of_one_folded_name_become_one_row_with_the_other_as_an_alias() -> None:
    """AZ-6: the ROW identity is `vocab_key`, so a leet twin refreshes one row, never two.

    Nine drops, three spellings, one company: six typed `V3LLM00R Forge`, two typed
    `Vellmoor Forge` and one typed `vellmoor  forge`. The engine's collapse already
    returns ONE suggestion key (`vellmoor forge`) with nine witnesses; this pins what
    `suggest()` writes from it - one `suggested` row, the most-witnessed spelling as
    the name, and the other two in `aliases_json` so the queue can say "3 spellings".

    Mutation: key the rows on `fold()` instead of `vocab_key()` and the leet twin opens
    a second row for a company the queue has already asked about.
    """
    root = Path(db.STORAGE)
    for spelling, products in (
        (LEET, ("Ruins", "Bridge", "Tower", "Gate", "Well", "Keep")),
        (PLAIN, ("Shrine", "Altar")),
        (LOWERED, ("Crypt",)),
    ):
        for product in products:
            _drop(root, spelling, product)

    _suggest()

    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    assert len(rows) == 1, "one name is one row, however many ways it was typed"
    assert rows[0]["canonical_name"] == LEET, "the most-witnessed spelling is the name"
    assert rows[0]["aliases"] == [PLAIN, PLAIN.casefold()], (
        "the other spellings ride the row they belong to"
    )
    assert rows[0]["witness_rows"] == 9, "6 + 2 + 1 drops, summed by the engine"
    assert rows[0]["status"] == "suggested"


def test_a_row_is_annotated_under_the_same_key_that_ranked_it() -> None:
    """ONE name carries ONE signpost score, whichever surface asks.

    The batch's two halves meet on the row this file writes. `Mf-1j77` computes the
    annotation on READ; `Mf-qkkg` made the row's identity `vocab_key`, so the row's
    NAME is its suggestion key and its rank must be a function of that name - not of
    the spelling that won the witness count. Annotating the row in fold space instead
    gave one name two scores: the engine ranked `W0RKS Lantern` as `starts_with:
    works` and the queue told the operator "No signpost either way (0)", because
    `w0rks` is not a lexicon word. The queue's default `Rank` order sorts on the
    SERVED number, so the two disagreeing orders were the operator's first sight of it.

    Pinned as an EQUALITY between the two surfaces, never as a literal score, so an
    edit to the lexicon cannot break this test - and `starts_with` is asserted to be
    present, so a tree whose leet spelling did not reach a signpost word would fail
    here rather than pass by accident.

    Mutation: annotate the row with `fold()` and one name carries two scores.
    """
    root = Path(db.STORAGE)
    for index in (1, 2, 3):
        _drop(root, "W0RKS", f"Lantern {index}")

    walk = proposal_engine.maker_vocabulary(proposal_engine.scan_levels(str(root)))
    assert len(walk["suggestions"]) == 1, "one drop family is one suggestion"
    key, record = next(iter(walk["suggestions"].items()))
    assert record["signpost"]["starts_with"] is not None, "the leet word is a signpost"

    _suggest()
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    assert len(rows) == 1
    row = rows[0]
    assert vocabulary_service.vocab_key(row["canonical_name"]) == key
    assert row["signpost"] == record["signpost"], (
        "the rank the queue shows is the rank the queue sorted by"
    )


def test_a_confirmed_row_is_never_absorbed_by_its_folded_twin() -> None:
    """AC-7: a DECIDED row is not a suggestion's to rewrite - the upsert declines whole.

    `Vellmoor Forge` is confirmed, and the tree spells the same company with digits.
    The two keys are one `vocab_key`, so the scan finds the confirmed row; because it
    is not `suggested`, nothing happens: no second row, no rename, no alias, no
    evidence refresh. That is what stops a nightly `suggest()` from flipping an
    operator's decision back to "unreviewed".

    Mutation: absorb (or merely refresh) a match whose status is not `suggested` and
    every pass silently re-opens a name the operator already answered.
    """
    _decide({"action": "add", "kind": "maker", "canonical_name": PLAIN})
    root = Path(db.STORAGE)
    for product in ("Ruins", "Bridge", "Tower"):
        _drop(root, LEET, product)

    # The engine still demonstrates the leet spelling - the walk has no idea it is the
    # same company - so `suggest()` reaches `_upsert_suggestion` and is refused THERE.
    with Session(engine) as session:
        assert vocabulary_service._upsert_suggestion(
            session, "maker", LEET, evidence=[], witness_rows=3,
        ) is False
        session.rollback()

    _suggest()
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    assert len(rows) == 1, "the confirmed row is the only row; no twin was created"
    assert rows[0]["canonical_name"] == PLAIN
    assert rows[0]["status"] == "confirmed"
    assert rows[0]["aliases"] == [], "a decision is never annotated by a later pass"


def test_a_rejected_spelling_suppresses_its_folded_twin() -> None:
    """AC-8: a rejection is recorded in VOCAB space, so it covers every spelling.

    Rejecting `V3LLM00R Forge` answers the question "is this company in my library".
    The next run spells it both ways and the fold-space filter removes only the digit
    spelling, exactly as it should - the placement key must not learn the leet fold -
    so the SECOND filter (the rejected ROWS, folded through `vocab_key`) is what stops
    `Vellmoor Forge` from being asked about again.

    Mutation: drop the row-based set from `suggest()` and the twin comes back one
    spelling later, which is the behaviour the rejection list exists to prevent.
    """
    root = Path(db.STORAGE)
    for product in ("Ruins", "Bridge", "Tower"):
        _drop(root, LEET, product)
    _suggest()

    _decide({"action": "reject", "kind": "maker", "ids": [_row_id("maker", LEET)]})
    assert _maker_names() == [LEET]

    both = Path(db.STORAGE) / "both"
    for spelling in (LEET, PLAIN):
        for product in ("Crypt", "Vault", "Shrine"):
            _drop(both, spelling, product)

    _suggest()
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    assert [row["status"] for row in rows] == ["rejected"], (
        "the twin is not a new question, so no suggested MAKER row is written for it"
    )


def test_the_rejected_pair_list_is_capped_and_prunes_the_oldest() -> None:
    """AC-14: a settings blob is BOUNDED, and the oldest refusal is what FIFO spends.

    One call with one id past the cap stores exactly `REJECTED_PAIRS_MAX` entries: the
    oldest is gone, the newest is present, and the whole thing is ONE `AppConfig` row
    whose value parses as a list. That last part is why the cap exists at all - a
    settings value is read whole on every proposal read, so it is capped where it is
    written rather than growing for the life of the install.

    Mutation: keep the list unbounded and "never proposed again" becomes a promise
    whose cost grows with the library; append without pruning the front and the cap
    silently stores the NEWEST thousand and forgets the rest one write at a time.
    """
    pairs = [
        vocabulary_service._pair_id("maker", f"Vellmoor Studio {index}", f"Vellmoor Studios {index}")
        for index in range(vocabulary_service.REJECTED_PAIRS_MAX + 1)
    ]
    with Session(engine) as session:
        kept = vocabulary_service._write_rejected_pairs(session, pairs)
        session.commit()

    assert len(kept) == vocabulary_service.REJECTED_PAIRS_MAX == 1000
    assert pairs[0] not in kept, "the oldest refusal is the one the cap prunes"
    assert kept[-1] == pairs[-1], "the newest refusal is kept"

    stored = vocabulary_service.rejected_pairs()
    assert len(stored) == 1000
    assert stored[0] == pairs[1], "oldest FIRST: the list is a FIFO, not a set"
    assert pairs[0] not in stored
    assert pairs[-1] in stored

    with Session(engine) as session:
        rows = session.exec(
            select(models.AppConfig).where(
                models.AppConfig.key == vocabulary_service.REJECTED_PAIRS_KEY
            )
        ).all()
    assert len(rows) == 1, "one settings row, never one row per refusal"
    assert isinstance(json.loads(rows[0].value), list)


def test_accepting_a_proposal_merges_and_undo_restores_the_prior_vocabulary_and_placement() -> None:
    """AC-16: Accept is a MERGE, and the batch puts back the vocabulary AND the placement.

    The panel names the pair, the operator accepts it, and what that posts is a
    `merge` of two ROWS: nothing here moves a file. "One folder family" is measured as
    the MAKER each placement row reports: with both names confirmed the six drops name
    two makers - `Grimhollow` and `Grim Hollow Forge` - and after the merge every row
    that names a maker at all names `Grimhollow`, while `load()` resolves BOTH
    spellings to it (the loser is an alias). Measured, and worth stating because it
    surprises on first read: the merged-away spelling stops being a maker for
    placement's NAME RUNS, so its own three drops are claimed by nobody afterwards and
    stay exactly where they are (0 moves). A merge changes no file and re-decides the
    library; undo then restores the rows, the aliases and the report byte for byte.

    Mutation: `undo` a merge by deleting the winner instead of replaying its `before`
    state and the operator loses the spelling they chose to keep.
    """
    root = Path(db.STORAGE)
    drops = {"Grimhollow": ("Ruins", "Bridge", "Gate"),
             "Grim Hollow Forge": ("Crypt", "Vault", "Shrine")}
    for maker, products in drops.items():
        for product in products:
            _drop(root, maker, product)

    with Session(engine) as session:
        for maker in drops:
            session.add(models.VocabularyMaker(
                name=maker, canonical_name=maker, status="suggested",
                evidence_json="[]", witness_rows=len(drops[maker]),
            ))
        session.commit()

    with Session(engine) as session:
        pairs = vocabulary_service.proposals(session)["pairs"]
    assert len(pairs) == 1
    assert pairs[0]["names"] == ["Grim Hollow Forge", "Grimhollow"]
    assert pairs[0]["would_move"] == 0, (
        "no impact has been stored for these rows, so the pair answers zero - "
        "the service never computes one"
    )
    assert pairs[0]["would_move_as_of"] is None, "an unmeasured pair cannot be dated"
    assert pairs[0]["would_move_stale"] is True, "unmeasured is stale by definition"

    _decide({"action": "confirm", "kind": "maker", "ids": list(pairs[0]["ids"])})
    before = _placement_makers(root)
    assert {maker for maker, _proposed, _moves in before.values() if maker} == {
        "Grimhollow", "Grim Hollow Forge",
    }, "two names, two folder families, before anyone says they are one"

    # Accepting posts a merge, and the merge's TARGET is the first confirmed row in
    # `ids`: the spelling with the most witnesses is the one passed first, so the
    # winning name is the one the tree used most often.
    merged = _decide({"action": "merge", "kind": "maker", "ids": [
        _row_id("maker", "Grimhollow"), _row_id("maker", "Grim Hollow Forge"),
    ]})
    assert merged["batch"]

    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
        library = vocabulary_service.load(session)
    assert len(rows) == 1, "one row survived: the merge answers with one maker"
    assert rows[0]["canonical_name"] == "Grimhollow"
    assert rows[0]["aliases"] == ["Grim Hollow Forge"]
    assert library.maker_display("grim hollow forge") == "Grimhollow", "both spellings name it"

    after = _placement_makers(root)
    assert {maker for maker, _proposed, _moves in after.values() if maker} == {"Grimhollow"}
    for maker, products in drops.items():
        for product in products:
            if maker == "Grimhollow":
                assert after[f"Grimhollow - {product}"] == before[f"Grimhollow - {product}"]
            else:
                _maker, proposed, moves = after[f"{maker} - {product}"]
                assert proposed == f"{maker} - {product}" and moves == 0, (
                    "the merged-away spelling claims no folder any more, so its drops stay put"
                )

    with Session(engine) as session:
        restored = vocabulary_service.undo(session, _ctx(), merged["batch"], actor="operator")
    assert restored["skipped"] == []
    assert restored["restored"] == 3, "the loser re-created, and both rows' before-states replayed"
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    assert sorted(row["canonical_name"] for row in rows) == ["Grim Hollow Forge", "Grimhollow"]
    assert [row["status"] for row in rows] == ["confirmed", "confirmed"]
    assert [row["aliases"] for row in rows] == [[], []]
    assert _placement_makers(root) == before, "the placement came back with the vocabulary"


def test_a_maker_merge_re_points_the_systems_that_pointed_at_the_loser() -> None:
    """AC-17: the merge re-points the systems FIRST, or Accept 500s on the delete.

    `system.maker_id REFERENCES maker(id)` carries no `ON DELETE` and the connection
    runs `PRAGMA foreign_keys=ON`, so deleting a maker a confirmed system points at
    fails the whole batch. That was MEASURED on this tree, not theorised:
    `sqlite3.IntegrityError: FOREIGN KEY constraint failed` on `DELETE FROM maker`.
    Accept therefore re-points every such system at the winner, one journal entry
    each INSIDE the same batch, so `undo` puts the association back exactly where it
    was - and the re-point is journalled rather than ANSWERED, because the decision's
    own kind is `maker` and a system rendered as a maker row would be a lie on the
    wire.

    Mutation: delete the maker without re-pointing and every library that associates a
    system with a publisher cannot merge that publisher away at all.
    """
    _decide({"action": "add", "kind": "maker", "canonical_name": "Vellmoor Forge"})
    _decide({"action": "add", "kind": "maker", "canonical_name": "Vellmoor Studio"})
    _decide({
        "action": "add", "kind": "system", "canonical_name": GRID, "maker": "Vellmoor Studio",
    })
    winner_id = _row_id("maker", "Vellmoor Forge")
    loser_id = _row_id("maker", "Vellmoor Studio")
    with Session(engine) as session:
        system = session.exec(select(models.VocabularySystem)).one()
        assert system.maker_id == loser_id, "the system is aimed at the row about to go"
        system_id = int(system.id or 0)

    merged = _decide({"action": "merge", "kind": "maker", "ids": [winner_id, loser_id]})
    assert merged["batch"]

    with Session(engine) as session:
        events = session.execute(
            text(
                "SELECT detail_json FROM audit_events WHERE action = :action "
                "AND json_extract(detail_json, '$.batch') = :batch"
            ),
            {"action": audit.VOCABULARY_DECISION, "batch": merged["batch"]},
        ).fetchall()
        library = vocabulary_service.load(session)
        system = session.get(models.VocabularySystem, system_id)
    journalled = json.loads(events[0][0])["rows"]
    repointed = [
        entry for entry in journalled
        if entry["action"] == "update" and (entry.get("before") or {}).get("kind") == "system"
    ]
    assert repointed, "the system it moved is in the batch, or undo cannot put it back"
    assert repointed[0]["before"]["maker_id"] == loser_id
    assert system.maker_id == winner_id, "the system now belongs to the maker that survived"
    assert library.system_makers[GRID.casefold()] == "vellmoor forge"

    with Session(engine) as session:
        restored = vocabulary_service.undo(session, _ctx(), merged["batch"], actor="operator")
    assert restored["skipped"] == []
    with Session(engine) as session:
        assert session.get(models.VocabularySystem, system_id).maker_id == loser_id
        assert session.get(models.VocabularyMaker, loser_id).canonical_name == "Vellmoor Studio"
        library = vocabulary_service.load(session)
    assert library.system_makers[GRID.casefold()] == "vellmoor studio"


def test_an_undo_that_cannot_restore_the_loser_leaves_the_system_where_the_merge_put_it() -> None:
    """A re-pointed system may only name a maker the same undo actually put back.

    The two halves of this batch meet here: the merge re-points `system.maker_id` and
    journals it, and the same batch lets the operator choose the LOSER's spelling as
    the surviving name. Undoing that merge cannot re-create the loser - its spelling is
    now the winner's - so `undo` reports it and moves on. It must ALSO decline to aim
    the system back at a maker that no longer exists: `system.maker_id` is a FOREIGN
    KEY with `PRAGMA foreign_keys=ON`, so the restore used to reach the commit and die
    with `IntegrityError: FOREIGN KEY constraint failed`, answering the operator's undo
    with a 500 and leaving the batch half-answered.

    Mutation: restore the association unconditionally and this test raises instead of
    reporting, which is exactly the 500 the journal's own promise ("a row is skipped,
    never guessed at") forbids.
    """
    _decide({"action": "add", "kind": "maker", "canonical_name": "Vellmoor Forge"})
    _decide({"action": "add", "kind": "maker", "canonical_name": "Vellmoor Studio"})
    _decide({
        "action": "add", "kind": "system", "canonical_name": GRID, "maker": "Vellmoor Studio",
    })
    winner_id = _row_id("maker", "Vellmoor Forge")
    loser_id = _row_id("maker", "Vellmoor Studio")
    with Session(engine) as session:
        system_id = int(session.exec(select(models.VocabularySystem)).one().id or 0)

    # The operator keeps the LOSER's spelling, so the winner takes the name the loser
    # still holds and an undo can no longer re-create it.
    merged = _decide({
        "action": "merge", "kind": "maker", "ids": [winner_id, loser_id],
        "canonical_name": "Vellmoor Studio",
    })

    with Session(engine) as session:
        restored = vocabulary_service.undo(session, _ctx(), merged["batch"], actor="operator")
    assert restored["restored"] == 1, "only the winner's before-state was replayed"
    assert {entry["id"] for entry in restored["skipped"]} == {loser_id, system_id}, (
        "the loser (reported twice: the batch journals its update AND its delete) and the "
        "association that depended on it"
    )
    assert sum(1 for entry in restored["skipped"] if entry["id"] == loser_id) == 2, (
        "the batch journals the loser TWICE - its update and its delete - and neither "
        "can be replayed"
    )
    association = [
        entry for entry in restored["skipped"] if entry["id"] == system_id
    ]
    assert len(association) == 1
    assert "association is left where the batch put it" in association[0]["reason"]
    assert all(entry["reason"] for entry in restored["skipped"]), "every skip says why"
    with Session(engine) as session:
        assert session.get(models.VocabularyMaker, loser_id) is None
        still_there = session.get(models.VocabularySystem, system_id)
        assert still_there is not None
        assert still_there.maker_id == winner_id, (
            "the system keeps pointing at the maker that exists, not at a dangling id"
        )


def test_an_undo_that_cannot_remove_a_created_maker_names_the_system_holding_it() -> None:
    """A created maker is not removed while a system outside the batch names it.

    The MIRROR of the re-point case above. `system.maker_id` is a FOREIGN KEY with no
    `ON DELETE` and this connection runs with `PRAGMA foreign_keys=ON`, so a maker a
    later batch's system points at blows up at the undo's OWN `session.commit()`,
    outside every per-entry guard - and the operator's undo is a 500 instead of a skip
    that says which row holds the maker.

    Mutation: delete the created maker without asking who points at it and this test
    raises `IntegrityError: FOREIGN KEY constraint failed`, which is the 500 the skip
    report exists to replace.
    """
    maker = _decide({"action": "add", "kind": "maker", "canonical_name": KESTREL})
    maker_id = maker["changed"][0]["id"]
    system_batch = _decide({
        "action": "add", "kind": "system", "canonical_name": GRID, "maker": KESTREL,
    })["batch"]
    system_id = _row_id("system", GRID)

    with Session(engine) as session:
        blocked = vocabulary_service.undo(session, _ctx(), maker["batch"], actor="operator")
    assert blocked["restored"] == 0, "nothing was removed, so nothing counts as restored"
    assert len(blocked["skipped"]) == 1, "one entry was skipped: the maker this batch created"
    skip = blocked["skipped"][0]
    assert skip["id"] == maker_id
    assert GRID in skip["reason"], (
        "the skip reason names the system holding the maker, because `VocabularyUndoSkipOut` "
        "carries only `id` and `reason`"
    )
    assert "still points at it" in skip["reason"], "every skip says why"

    with Session(engine) as session:
        assert session.get(models.VocabularyMaker, maker_id) is not None, (
            "the maker stays: a skip is a report, never a half-delete"
        )
        assert session.get(models.VocabularySystem, system_id).maker_id == maker_id, (
            "the association was never touched"
        )

    with Session(engine) as session:
        assert vocabulary_service.undo(
            session, _ctx(), system_batch, actor="operator"
        )["restored"] == 1, "undoing the system's batch first releases the maker"
    with Session(engine) as session:
        assert vocabulary_service.undo(
            session, _ctx(), maker["batch"], actor="operator"
        )["restored"] == 1
    with Session(engine) as session:
        assert session.get(models.VocabularyMaker, maker_id) is None, (
            "the block is a fact about the library at that moment, not a permanent one"
        )


def test_an_undo_that_cannot_remove_a_created_maker_names_every_system_holding_it() -> None:
    """Several dependents are ONE skip whose reason lists them in id order.

    The operator is removing a row, not three of them, so the report stays one entry -
    and it has to name every system holding it, or the operator fixes one and walks
    into the same refusal again. Id order is what makes that list stable between two
    reads of the same library.

    Mutation: write the reason with an unordered set (or only the first dependent) and
    the operator cannot tell from the answer what has to move first.
    """
    maker = _decide({"action": "add", "kind": "maker", "canonical_name": KESTREL})
    maker_id = maker["changed"][0]["id"]
    for name in (GRID, "Kestrel Vault"):
        _decide({
            "action": "add", "kind": "system", "canonical_name": name, "maker": KESTREL,
        })
    first_id = _row_id("system", GRID)
    second_id = _row_id("system", "Kestrel Vault")
    assert first_id < second_id, "the systems were created in id order"

    with Session(engine) as session:
        blocked = vocabulary_service.undo(session, _ctx(), maker["batch"], actor="operator")
    assert blocked["restored"] == 0
    assert len(blocked["skipped"]) == 1, (
        "the operator removes one row, so the answer reports one skip"
    )
    skip = blocked["skipped"][0]
    assert skip["id"] == maker_id
    assert skip["reason"] == (
        f"the systems '{GRID}', 'Kestrel Vault' still point at it, so the maker cannot be removed"
    ), "both dependents named, in creation order, with the plural wording"
    with Session(engine) as session:
        assert session.get(models.VocabularyMaker, maker_id) is not None, (
            "the maker stays while any system points at it"
        )


def test_merging_onto_a_spelling_the_loser_holds_does_not_collide() -> None:
    """The surviving row takes its new spelling only AFTER the loser is deleted.

    `canonical_name` carries a UNIQUE (NOCASE) index, and the loser still owns the
    spelling the operator chose as the surviving name - the merge dialog offers the
    other row's spelling as a perfectly ordinary choice. Both statements used to land
    in ONE flush, and SQLAlchemy emits every UPDATE before every DELETE, so the batch
    died with `UNIQUE constraint failed: maker.canonical_name` and Accept answered 500.
    Deleting first and assigning second costs nothing and makes the order explicit.

    Mutation: assign the winner's canonical name before the delete loop and this test
    raises `IntegrityError` again - measured on this tree, not theorised.
    """
    _decide({"action": "add", "kind": "maker", "canonical_name": "Moth Studio"})
    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    target_id = _row_id("maker", "Moth Studio")
    loser_id = _row_id("maker", MOTH)

    merged = _decide({
        "action": "merge", "kind": "maker", "ids": [target_id, loser_id],
        "canonical_name": MOTH,
    })
    assert merged["batch"]
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    assert len(rows) == 1
    assert rows[0]["canonical_name"] == MOTH, "the operator's chosen spelling survived"
    assert rows[0]["aliases"] == ["Moth Studio"], "and the old spelling still names it"


def _seed_reported_twin() -> tuple[int, int]:
    """The reported pair, seeded directly: 50 witnesses SUGGESTED, 1 CONFIRMED.

    Written straight down rather than through `suggest()` because the case is about a
    ROW's witness count meeting another row's decision, and the walk is not what is on
    trial. Returns `(suggested_id, confirmed_id)`.
    """
    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name=CA3D_SUGGESTED, canonical_name=CA3D_SUGGESTED, status="suggested",
            evidence_json="[]", witness_rows=50,
        ))
        session.add(models.VocabularyMaker(
            name=CA3D_CONFIRMED, canonical_name=CA3D_CONFIRMED, status="confirmed",
            evidence_json="[]", witness_rows=1,
        ))
        session.commit()
    return _row_id("maker", CA3D_SUGGESTED), _row_id("maker", CA3D_CONFIRMED)


def test_merging_a_fifty_witness_suggestion_into_a_confirmed_row_keeps_the_decision() -> None:
    """The reported case: 50 witnesses do NOT outvote the row the operator confirmed.

    `CA 3D Studios` (`suggested`, `witness_rows == 50`) meets the already-decided
    `CA3d Studios` (`confirmed`, `witness_rows == 1`). The survivor is the first
    CONFIRMED row in `ids` - never the bigger count - and its `witness_rows` stays 1:
    the merge SUMS nothing, so the row keeps reporting the evidence it always had. 50 or
    51 would both claim a body of evidence that is no longer this row's, and the
    surviving row's stored `name` is not rewritten either (`canonical_name` is what the
    operator chose; `name` is the name the row was written with).

    Mutation: pick the survivor by witness count, or add the two rows' `witness_rows`
    together, and a guess deletes the operator's confirmed spelling and the survivor
    claims 51 witnesses.
    """
    suggested_id, confirmed_id = _seed_reported_twin()
    merged = _decide({
        "action": "merge", "kind": "maker", "ids": [suggested_id, confirmed_id],
        "canonical_name": CA3D_SUGGESTED,
    })
    assert merged["batch"]

    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
        assert session.get(models.VocabularyMaker, suggested_id) is None, "the loser is gone"
    assert len(rows) == 1, "the merge answers with one maker"
    row = rows[0]
    assert row["id"] == confirmed_id, "the CONFIRMED row survived, not the 50-witness one"
    assert row["status"] == "confirmed"
    assert row["canonical_name"] == CA3D_SUGGESTED, "the operator's chosen spelling"
    assert row["aliases"] == [CA3D_CONFIRMED], "the confirmed spelling still names it"
    assert row["witness_rows"] == 1, (
        "the counts are NOT summed: neither the loser's 50 nor their 51"
    )
    assert row["name"] == CA3D_CONFIRMED, "the stored name is left as the row was written"


def test_the_client_order_of_the_reported_pair_keeps_the_confirmed_rows_spelling() -> None:
    """The kebab merge posts the TARGET's own spelling, and the survivor does not move.

    The operator opens the Merge door on the `suggested` row and picks the `confirmed`
    one as the target, so the client posts `ids=[suggested, confirmed]` with
    `canonical_name` set to the target's spelling - the very same `ids` order as the
    panel posts, and the other row's name. The survivor is still the first CONFIRMED
    row in `ids` (that is the whole rule), so the result is the confirmed row carrying
    its own spelling, the suggestion's spelling as its alias, and its own one witness.

    Mutation: let a supplied `canonical_name` re-aim the survivor (or take `ids[0]`) and
    the row the operator picked as the target is the one that gets deleted.
    """
    suggested_id, confirmed_id = _seed_reported_twin()
    _decide({
        "action": "merge", "kind": "maker", "ids": [suggested_id, confirmed_id],
        "canonical_name": CA3D_CONFIRMED,
    })

    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    assert len(rows) == 1
    row = rows[0]
    assert row["id"] == confirmed_id, "the target the operator picked is the survivor"
    assert row["status"] == "confirmed"
    assert row["canonical_name"] == CA3D_CONFIRMED
    assert row["aliases"] == [CA3D_SUGGESTED]
    assert row["witness_rows"] == 1


@pytest.mark.parametrize(
    ("first_status", "second_status", "survivor_index"),
    [
        ("suggested", "suggested", 0),
        ("suggested", "confirmed", 1),
        ("confirmed", "suggested", 0),
        ("confirmed", "confirmed", 0),
    ],
)
def test_the_merge_survivor_is_the_first_confirmed_row_in_ids(
    first_status: str, second_status: str, survivor_index: int
) -> None:
    """The ONE survivor rule, over all four status pairings: the client's source of truth.

    `target = next((row for row in rows if row.status == "confirmed"), rows[0])`: scan
    `ids` in the order they were POSTED and take the first row that is already confirmed,
    else the first row. The web helper (`mergeSurvivor`) mirrors exactly this so the
    dialog can name the row that will go before anything is posted - and this table is
    what keeps the two from drifting: with `canonical_name` left blank the surviving
    spelling IS the target's, so both "which row survived" and "which name won" are
    readable off one answer.

    Mutation: prefer the last confirmed row, or the first row regardless of status, and
    two of these four cases flip.
    """
    spellings = (KESTREL, "Kestrel Workshop")
    with Session(engine) as session:
        for index, status in enumerate((first_status, second_status)):
            session.add(models.VocabularyMaker(
                name=spellings[index], canonical_name=spellings[index], status=status,
                evidence_json="[]", witness_rows=1,
            ))
        session.commit()
    ids = [_row_id("maker", spelling) for spelling in spellings]

    _decide({"action": "merge", "kind": "maker", "ids": ids})

    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    assert len(rows) == 1
    row = rows[0]
    survivor, loser = spellings[survivor_index], spellings[1 - survivor_index]
    assert row["id"] == ids[survivor_index], f"{survivor} is the survivor"
    assert row["canonical_name"] == survivor, "a blank canonical defaults to the target's"
    assert row["aliases"] == [loser], "and the loser's spelling still names it"
    assert row["status"] == "confirmed"


def test_the_pairs_panel_never_offers_a_suggested_vs_confirmed_twin() -> None:
    """AC-9: only `suggested` rows take part, so the per-row Merge door is the only way.

    Two spellings the pair engine WOULD ask about - `Moth Studio` and `MOTH Studios` -
    and the same two rows once one of them is confirmed: `proposals()` drops every row
    whose status is not `suggested`, so the pair panel can never offer a
    suggested-vs-confirmed twin, which is why the per-row Merge door is the only route
    for it. The first half of the test is the control that proves the seed is live: with
    both rows still suggested the pair IS proposed.

    Mutation: let a confirmed row into the pair walk and the queue asks the operator a
    question they already answered - and the row they answered it on is one Accept could
    then merge away.
    """
    with Session(engine) as session:
        for spelling in ("Moth Studio", MOTH):
            session.add(models.VocabularyMaker(
                name=spelling, canonical_name=spelling, status="suggested",
                evidence_json="[]", witness_rows=3,
            ))
        session.commit()

    with Session(engine) as session:
        pairs = vocabulary_service.proposals(session)["pairs"]
    assert len(pairs) == 1, "the seed is live: two suggested spellings are proposed"
    assert set(pairs[0]["names"]) == {"Moth Studio", MOTH}

    _decide({"action": "confirm", "kind": "maker", "ids": [_row_id("maker", MOTH)]})

    with Session(engine) as session:
        assert vocabulary_service.proposals(session)["pairs"] == []


# --- cached-only suggestion input (Mf-hjl5) ----------------------------------


def _managed_asset(session: Session, storage_path: str, *, reference: bool = False) -> models.Asset:
    path = Path(storage_path)
    asset = models.Asset(
        name=path.stem,
        filename=path.name,
        mime="application/octet-stream",
        size=1,
        storage_path=storage_path,
        source_path=str(path) if reference else None,
    )
    session.add(asset)
    session.flush()
    return asset


def _cached_archive(session: Session, storage_path: str) -> None:
    """One archive-name fact in the same two JSON columns a Curator pass writes."""
    facts = proposal_engine.ArchiveFacts(
        Path(storage_path).name,
        str(Path(db.STORAGE) / storage_path),
        storage_path,
    )
    payload = curator_cache.facts_to_json(facts)
    decision = {"kind": "facts", "reading": "archive", "facts": payload, "options": []}
    curator_cache.upsert_measure(
        session,
        path=storage_path,
        facts_json=json.dumps(payload, sort_keys=True),
        decision_json=json.dumps(decision, sort_keys=True),
    )


def _seed_cached_suggestion_levels(session: Session) -> None:
    """Cached rows only: the one real directory below is deliberately NOT registered."""
    folders = (
        "outside/Grimhollow Forge - Outside",
        "library/Grimhollow Forge - A Drop/second/third/fourth",
        "library/thumbs",
        "library/Grimhollow Forge - Twin",
        "library/.hidden",
        "library",
        "library/Grimhollow Forge - A Drop",
        "library/Grimhollow Forge - A Drop/second",
        "library/Grimhollow Forge - A Drop/second/third",
    )
    for storage_path in folders:
        session.add(models.Folder(name=storage_path.rsplit("/", 1)[-1], storage_path=storage_path))

    # The Asset parent has no Folder row: managed file paths must reconstruct it. The
    # Cached archive is in BOTH Asset and Curator; it must still be one level entry.
    asset = _managed_asset(session, "library/Grimhollow Forge - Asset/model.stl")
    session.add(models.AssetFile(
        asset_id=asset.id,
        filename="notes.txt",
        mime="text/plain",
        size=1,
        storage_path="library/Grimhollow Forge - Asset/notes.txt",
    ))
    _managed_asset(session, "library/Grimhollow Forge - Cached.zip")
    _managed_asset(session, "library/Grimhollow Forge - Reference/reference.stl", reference=True)
    _managed_asset(session, "library/.secret.stl")
    _managed_asset(session, "library/thumbs/generated.stl")
    _cached_archive(session, "library/Grimhollow Forge - Cached.zip")
    _cached_archive(session, "library/Grimhollow Forge - Archive.zip")
    _cached_archive(session, "library/Grimhollow Forge - Twin.zip")
    session.add(models.Project(
        id="cached-vocabulary-project",
        name="Cached vocabulary project",
        systems_json=json.dumps([GRID]),
        origin="own",
        metadata_json="{}",
        created_at="2026-01-01",
        updated_at="2026-01-01",
    ))
    session.commit()

    uncached = Path(db.STORAGE) / "library/Grimhollow Forge - Uncached/model.stl"
    uncached.parent.mkdir(parents=True)
    uncached.write_text("solid\n", encoding="utf-8")


def test_suggest_rebuilds_bounded_ordered_levels_from_cached_rows_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The input is a cache union, byte-for-byte the old walk's shape and bounds.

    This one golden input pins scope, depth 3, hidden/app-owned filtering, archive
    twins, cross-table dedupe and ordering. The reference Asset and the physical but
    uncached file are non-witnesses. Live directory, document and archive readers all
    fail the test rather than making an uncached tree look sufficient again.
    """
    with Session(engine) as session:
        _seed_cached_suggestion_levels(session)

    captured = {}
    real_maker_vocabulary = proposal_engine.maker_vocabulary

    def capture(levels, **kwargs):
        captured["levels"] = levels
        captured["containers"] = kwargs.get("containers")
        captured["scope"] = kwargs.get("scope")
        return real_maker_vocabulary(levels, **kwargs)

    def refuse_live_read(reader: str):
        def refuse(*_args, **_kwargs):
            raise AssertionError(f"suggestion run touched live reader {reader}")
        return refuse

    monkeypatch.setattr(proposal_engine, "maker_vocabulary", capture)
    # `Mf-994l` extends the bomb over the two doors the DOCUMENT evidence could
    # otherwise arrive through: `measure()` walks and reads, and `harvest_documents()`
    # opens archives. Neither may run inside a suggestion pass - the evidence is the
    # CACHED fact bags and nothing else - so both are poisoned beside the walkers.
    for reader in (
        "scan_levels", "read_dir", "_read_text_suggestions", "_pdf_suggestions",
        "open_archive", "measure", "harvest_documents",
    ):
        monkeypatch.setattr(proposal_engine, reader, refuse_live_read(reader))
    # ... and the new call is CAPTURED so this test proves it was exercised rather
    # than skipped: a reader list that forbids a function nothing calls proves nothing.
    real_statements = vocabulary_service._cached_maker_statements

    def capture_statements(session, scope="", places=None):
        captured["statements"] = real_statements(session, scope, places=places)
        return captured["statements"]

    monkeypatch.setattr(vocabulary_service, "_cached_maker_statements", capture_statements)

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="library")

    assert captured["levels"] == [
        {
            "path": ".",
            "entries": [
                {"name": "Grimhollow Forge - A Drop", "kind": "dir", "ext": ""},
                {"name": "Grimhollow Forge - Archive.zip", "kind": "file", "ext": ".zip"},
                {"name": "Grimhollow Forge - Asset", "kind": "dir", "ext": ""},
                {"name": "Grimhollow Forge - Cached.zip", "kind": "file", "ext": ".zip"},
                {"name": "Grimhollow Forge - Twin", "kind": "dir", "ext": ""},
                {"name": "Grimhollow Forge - Twin.zip", "kind": "file", "ext": ".zip"},
            ],
        },
        {
            "path": "Grimhollow Forge - A Drop",
            "entries": [{"name": "second", "kind": "dir", "ext": ""}],
        },
        {
            "path": "Grimhollow Forge - A Drop/second",
            "entries": [{"name": "third", "kind": "dir", "ext": ""}],
        },
        {
            "path": "Grimhollow Forge - A Drop/second/third",
            "entries": [{"name": "fourth", "kind": "dir", "ext": ""}],
        },
        {
            "path": "Grimhollow Forge - Asset",
            "entries": [
                {"name": "model.stl", "kind": "file", "ext": ".stl"},
                {"name": "notes.txt", "kind": "file", "ext": ".txt"},
            ],
        },
        {"path": "Grimhollow Forge - Twin", "entries": []},
    ]

    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)
    maker = next(row for row in rows["makers"] if row["canonical_name"] == GRIMHOLLOW)
    # A Drop + Archive + Asset + Cached + Twin = 5. Twin.zip is the directory's
    # archive twin, not a sixth drop; the duplicated Cached row is not two entries.
    assert maker["witness_rows"] == 5
    assert [entry["where"] for entry in maker["evidence"]] == ["the library root"]
    assert [row["canonical_name"] for row in rows["systems"]] == [GRID]
    # The evidence path RAN, and it ran over the cached bags: an empty list here would
    # mean this fixture seeds no document at all, which is the honest answer for it -
    # the point is that the call happened with every live reader poisoned.
    assert captured["statements"] == [], (
        "no cached fact bag in this fixture states a maker, so no statement may appear"
    )
    # `Mf-y6hs`: the CONTAINER map and the scope prefix reached the engine from ONE
    # tree read (`_cached_tree`) - an empty map here is the honest answer, because no
    # registered model in this fixture sits inside a child folder of a candidate.
    assert captured["containers"] == {}, captured["containers"]
    assert captured["scope"] == "library"


#: `Grimhollow Atelier`'s five child folders, each holding its model at depth five.
_DEEP_CHILDREN = ("Vault", "Loom", "Fen", "Kiln", "Mill")


def _seed_deep_container(storage: Path, *, register: bool) -> None:
    """Five child folders of `Grimhollow Atelier`, models at depth 5, optionally registered.

    Depth five is deliberately below `PLACEMENT_SCAN_DEPTH`: the walk's bound bounds the
    CANDIDATES, never the evidence a container is scored on.
    """
    for child in _DEEP_CHILDREN:
        folder = storage / "Grimhollow Atelier" / child / "one" / "two"
        folder.mkdir(parents=True)
        (folder / f"{child.lower()}.stl").write_text("solid\n", encoding="utf-8")
    _cache_the_tree(storage)
    if not register:
        return
    with Session(engine) as session:
        for child in _DEEP_CHILDREN:
            _managed_asset(
                session, f"Grimhollow Atelier/{child}/one/two/{child.lower()}.stl"
            )
        session.commit()


def test_a_container_counts_a_model_below_the_walk_depth() -> None:
    """AC-3: the container score reads the WHOLE cached tree, not the bounded walk.

    `Grimhollow Atelier` holds five child folders whose registered models sit at depth
    five, below the walk's `PLACEMENT_SCAN_DEPTH` bound. The bound bounds the
    CANDIDATES, never the evidence: `_cached_tree()` hands `container_counts()` every
    managed model path, the folder scores five, and the queue proposes it.

    Mutation: count containers over the depth-bounded LEVELS instead of the tree and
    the five children read as empty, so the name never reaches the operator.
    """
    _seed_deep_container(Path(db.STORAGE), register=True)

    with Session(engine) as session:
        tree = vocabulary_service._cached_tree(session, "")
    containers = proposal_engine.container_counts(tree["models"])
    assert containers["Grimhollow Atelier"] == 5, containers

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)
    grimhollow = next(
        row for row in rows["makers"] if row["canonical_name"] == "Grimhollow Atelier"
    )
    assert grimhollow["status"] == "suggested"
    evidence = grimhollow["evidence"][0]
    assert evidence["source"] == "container", evidence
    assert evidence["projects"] == 5, "the score is the child-folder count, not a model count"


def test_a_container_needs_registered_assets_not_empty_folders() -> None:
    """AC-3: five EMPTY child folders are not a catalogue.

    The same tree as the depth test with the `asset` rows removed: the folders exist
    and are cached, but nothing is REGISTERED in them, so `container_counts()` scores
    nothing and the queue declines to propose a parent that holds no drops.

    Mutation: count child DIRECTORIES instead of child folders holding a registered
    model and every empty folder tree becomes a maker.
    """
    _seed_deep_container(Path(db.STORAGE), register=False)

    with Session(engine) as session:
        tree = vocabulary_service._cached_tree(session, "")
    assert tree["models"] == [], "no registered asset means no model path"
    assert proposal_engine.container_counts(tree["models"]) == {}

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    assert "Grimhollow Atelier" not in _maker_names()


# --- Mf-o55s: a direct managed archive is a container DROP ------------------


#: Five direct archive drops whose tokens are distinct, so no sibling run is mined
#: and the only name the tree demonstrates is the container folder above them.
_ARCHIVE_DROPS = ("Atlas", "Beacon", "Cinder", "Dusk", "Ember")


def _seed_managed_drops(storage: Path, paths: list[str]) -> None:
    """Write `paths` under `storage` and register each as a MANAGED asset row.

    The folder tree is cached through `_cache_the_tree()` and every file is registered
    with `_managed_asset()` (`storage_path` set, `source_path` NULL) - the predicate
    `_cached_tree()` reads for `container_counts()`.
    """
    for relative in paths:
        target = storage / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if Path(relative).suffix.lower() in proposal_engine.ARCHIVE_EXTS:
            target.write_bytes(b"PK\x05\x06" + b"\x00" * 18)
        else:
            target.write_text("solid\n", encoding="utf-8")
    _cache_the_tree(storage)
    with Session(engine) as session:
        for relative in paths:
            _managed_asset(session, relative)
        session.commit()


def test_direct_managed_archives_score_as_container_drops() -> None:
    """AC-1: five direct managed archives ARE five drops, so the folder is a container.

    `Grimhollow Forge` is not a project, states no PDF and has no stored scope: the
    only rule that can admit it is `container_counts()`, and the only things directly
    inside it are five registered archive assets (`storage_path` set, `source_path`
    NULL). Its signpost score is 2 (the suffix `forge`), so the row's reason is the
    container sentence with the DROP COUNT behind it - never the single folder entry.

    Mutation: count child folders only and the five archives read as nothing, so the
    folder never reaches the operator.
    """
    storage = Path(db.STORAGE)
    _seed_managed_drops(
        storage, [f"{GRIMHOLLOW}/{name}.zip" for name in _ARCHIVE_DROPS],
    )

    with Session(engine) as session:
        tree = vocabulary_service._cached_tree(session, "")
    containers = proposal_engine.container_counts(tree["models"])
    assert containers.get(GRIMHOLLOW, 0) == 5, containers

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)
    row = next(row for row in rows["makers"] if row["canonical_name"] == GRIMHOLLOW)
    assert row["status"] == "suggested"
    evidence = row["evidence"][0]
    assert evidence["source"] == "container", evidence
    assert evidence["projects"] == 5, "the five direct archives are five drops"
    assert evidence["detail"] == (
        "5 drops - folders or archives - share this run; the signpost score is 2"
    )


def test_a_stopword_container_stores_its_whole_name_and_survives_the_next_suggest() -> None:
    """A container whose full name carries stopwords is stored whole and survives.

    Five direct managed archives make `Vexmoor of the Print` a container. The first
    `suggest()` stores the whole folder name with `witness_rows` 1, `container`
    evidence, and `projects` 5; the name-shape verdict is `packaging-word`. The second
    `suggest()` must not withdraw it because its stored evidence carries a container
    source.

    Mutation: drop the withdrawal guard and the second suggest deletes the row; drop
    the whole-name rule and the first stores `Vexmoor of`.
    """
    storage = Path(db.STORAGE)
    folder = "Vexmoor of the Print"
    _seed_managed_drops(storage, [f"{folder}/{name}.zip" for name in _ARCHIVE_DROPS])

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)
    makers = rows["makers"]
    row = next(row for row in makers if row["canonical_name"] == folder)
    assert row["status"] == "suggested"
    assert row["witness_rows"] == 1
    evidence = row["evidence"][0]
    assert evidence["source"] == "container"
    assert evidence["projects"] == 5
    assert evidence["detail"] == (
        "5 drops - folders or archives - share this run; the signpost score is 0"
    )
    assert proposal_engine.suggestion_refusal(folder) == "packaging-word"

    with Session(engine) as session:
        second = vocabulary_service.suggest(session, scope="")
    assert second["withdrawn"] == 0, "a container-source row is exempt from the withdrawal"
    with Session(engine) as session:
        names = [
            row["canonical_name"]
            for row in vocabulary_service.list_rows(session)["makers"]
        ]
    assert folder in names, "the whole-named row is still in the queue"


# --- Mf-qvn9: a drop-shaped container of a maker the vocabulary knows --------

#: The drop-shaped container every DB-door test below uses: a `container` whose
#: whole folder name starts with the maker `Grimhollow Forge` and then carries a
#: year and a qualifier (`- 2026 - Extra`), and which holds five direct archives of
#: its own so it is admitted at the container tier on HEAD.
_DROP_CONTAINER = f"{GRIMHOLLOW} - 2026 - Extra"
#: Distinct from `_ARCHIVE_DROPS` because `asset.name` is unique per folder at the
#: root (`idx_asset_folder_name_unique`): two root containers cannot share a filename.
_DROP_ARCHIVE_DROPS = ("Falcon", "Glacier", "Harbor", "Ivory", "Jasper")


def test_a_confirmed_row_suppresses_the_drop_shaped_container() -> None:
    """AC-4 (`Mf-qvn9`): a CONFIRMED maker row is prefix authority for its drops.

    `Grimhollow Forge` holds five direct managed archives and the operator confirmed
    it; the sibling folder `Grimhollow Forge - 2026 - Extra` holds five of its own.
    Both are containers by drop count, and under Oracle Option B the confirmed row IS
    the known authority that removes the second from the queue: the queue-only
    post-pass reads the candidate's `canonical`, folds with `_vendor_key` (plus
    `_compact`) and matches only at the candidate's whole-token boundary
    (`Grimhollow Forge` -> `grimhollowforge`), so only the parent is proposed.

    Mutation: drop the post-pass from `maker_vocabulary_resolve` and both containers
    are proposed; compare with `vocab_key` and the drop's own numeric tokens fold
    differently while a leet maker name stops matching at all.
    """
    storage = Path(db.STORAGE)
    _seed_managed_drops(storage, [
        *(f"{GRIMHOLLOW}/{name}.zip" for name in _ARCHIVE_DROPS),
        *(f"{_DROP_CONTAINER}/{name}.zip" for name in _DROP_ARCHIVE_DROPS),
    ])
    _decide({"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW})

    _suggest()

    names = _maker_names()
    assert GRIMHOLLOW in names, names
    assert _DROP_CONTAINER not in names, (
        "a container that is a drop of a maker the vocabulary already knows is not proposed"
    )


def test_a_rejected_row_suppresses_the_drop_shaped_container() -> None:
    """AC-4 (`Mf-qvn9`): a REJECTED maker name is prefix authority too.

    `Grimhollow Forge` is rejected and is NOT a folder in this tree: the only cached
    folder is `Grimhollow Forge - 2026 - Extra` (five direct managed archives). HEAD's
    rejected filter compares vocab keys for EQUALITY, so a container that only STARTS
    WITH the rejected name survives it; the drop-prefix post-pass reads
    `library.rejected` (folded) as known authority and refuses to propose the drop.

    Mutation: leave `library.rejected` out of the known prefix set and the rejected
    maker's drop-shaped container is proposed again.
    """
    storage = Path(db.STORAGE)
    _seed_managed_drops(
        storage, [f"{_DROP_CONTAINER}/{name}.zip" for name in _ARCHIVE_DROPS],
    )
    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name=GRIMHOLLOW, canonical_name=GRIMHOLLOW, status="rejected",
            evidence_json="[]", witness_rows=1,
        ))
        session.commit()

    _suggest()

    assert _DROP_CONTAINER not in _maker_names()


def test_a_stored_suggested_row_confers_no_prefix_authority() -> None:
    """GREEN-BEFORE guard: Option B - a stored `suggested` row is not a known maker.

    `Grimhollow Forge` exists only as a stored `suggested` row whose folder is absent
    from the cached tree, and the only folder in the tree is its drop-shaped container
    `Grimhollow Forge - 2026 - Extra` (five direct managed archives). A stored
    `suggested` row confers NO prefix authority, so there is no same-run parent and no
    confirmed/rejected row to match, and the drop is still proposed.

    This already passes on HEAD because HEAD has no drop rule at all; it pins the
    Option B boundary a future change must keep: giving stored suggested rows
    authority would silently drop a container whose maker the operator never
    confirmed.

    Mutation: seed the known-authority set from every row in the maker table
    regardless of status and the drop stops being proposed.
    """
    storage = Path(db.STORAGE)
    _seed_managed_drops(
        storage, [f"{_DROP_CONTAINER}/{name}.zip" for name in _ARCHIVE_DROPS],
    )
    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name=GRIMHOLLOW, canonical_name=GRIMHOLLOW, status="suggested",
            evidence_json="[]", witness_rows=4,
        ))
        session.commit()

    _suggest()

    assert _DROP_CONTAINER in _maker_names()


def test_a_suggested_rows_alias_confers_no_prefix_authority() -> None:
    """GREEN-BEFORE guard: the alias leak `load()` leaves must be filtered out.

    `vocabulary_service.load()` stores the aliases of `suggested` rows into
    `library.aliases` (`vocabulary_service.py:225-233`), so a `suggested` row
    `Grimhollow Forge` carrying the alias `Grimhollow Works` puts `grimhollow works`
    in that map even though its owner `grimhollow forge` is NOT in `library.makers`.
    The known-authority set may accept an alias key only when its OWNER value is a
    key in `library.makers`, so the only folder here - `Grimhollow Works - 2026 -
    Extra` (five managed archives) - is still proposed.

    This passes on HEAD because HEAD has no drop rule; it pins the predicate's alias
    filter against the leak `load()` leaves behind.

    Mutation: read every key of `library.aliases` as authority regardless of its
    owner and the suggested row's alias silently drops the container.
    """
    storage = Path(db.STORAGE)
    drop = "Grimhollow Works - 2026 - Extra"
    _seed_managed_drops(storage, [f"{drop}/{name}.zip" for name in _ARCHIVE_DROPS])
    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name=GRIMHOLLOW, canonical_name=GRIMHOLLOW, status="suggested",
            evidence_json="[]", witness_rows=4,
            aliases_json=json.dumps(["Grimhollow Works"], sort_keys=True),
        ))
        session.commit()

    _suggest()

    assert drop in _maker_names()


def test_a_confirmed_rows_alias_suppresses_the_drop_shaped_container() -> None:
    """AC-4 (`Mf-qvn9`): a CONFIRMED row's alias IS prefix authority, unlike suggested.

    The operator confirmed `Vexmoor Guild` and recorded the alias `Vexmoor Works`
    (`_decide add`). The only folder in the tree is `Vexmoor Works - 2026 - Extra`
    (five direct managed archives): a drop of the confirmed alias. The alias's OWNER
    value is a key in `library.makers`, so the post-pass reads `vexmoor works`
    (`vexmoorworks`) as known authority and does not propose the drop.

    Mutation: drop the alias arm of the known-authority set and the container comes
    back; accept an alias without checking its owner and the suggested-row alias test
    above reds instead.
    """
    storage = Path(db.STORAGE)
    drop = "Vexmoor Works - 2026 - Extra"
    _seed_managed_drops(storage, [f"{drop}/{name}.zip" for name in _ARCHIVE_DROPS])
    _decide({
        "action": "add", "kind": "maker", "canonical_name": "Vexmoor Guild",
        "aliases": ["Vexmoor Works"],
    })

    _suggest()

    assert drop not in _maker_names()


def test_a_stored_suggested_drop_row_survives_a_second_suggest() -> None:
    """GREEN-BEFORE guard: the drop rule stops PROPOSING; it adds no delete path.

    A live queue may already hold a `suggested` row for the drop-shaped container
    `Grimhollow Forge - 2026 - Extra` (seeded with evidence `source: "container"`, the
    Mf-994l exemption against the withdrawal pass for a whole-name row whose token
    shape is refused as `numeric-token`). The parent `Grimhollow Forge` is confirmed
    and its folder is cached with five direct managed archives. `suggest()` is
    upsert-only: the rule stops proposing the drop, the stored row is NOT withdrawn on
    either pass (`withdrawn == 0`), and it is not duplicated.

    This passes on HEAD because HEAD proposes the drop, which refreshes that same row
    through the same `vocab_key` match; it pins that the rule did not smuggle in a
    deletion path for an already-stored drop row. Clearing such a row is the
    whole-library rebuild's job.

    Mutation: make the drop rule delete matching stored rows during `suggest()` and
    the second pass reports a withdrawal; seed the row without the container evidence
    source and the Mf-994l withdrawal pass takes it for its numeric token.
    """
    storage = Path(db.STORAGE)
    _seed_managed_drops(storage, [
        *(f"{GRIMHOLLOW}/{name}.zip" for name in _ARCHIVE_DROPS),
        *(f"{_DROP_CONTAINER}/{name}.zip" for name in _DROP_ARCHIVE_DROPS),
    ])
    _decide({"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW})
    evidence = [{
        "kind": "folder",
        "where": _DROP_CONTAINER,
        "detail": (
            "5 drops - folders or archives - share this run; the signpost score is 0"
        ),
        "source": "container",
        "projects": 5,
    }]
    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name=_DROP_CONTAINER, canonical_name=_DROP_CONTAINER,
            status="suggested",
            evidence_json=json.dumps(evidence, sort_keys=True), witness_rows=1,
        ))
        session.commit()

    _suggest()
    with Session(engine) as session:
        second = vocabulary_service.suggest(session, _ctx(), scope="", actor="operator")

    assert second["withdrawn"] == 0, "a container-source stored row is not withdrawn"
    assert _DROP_CONTAINER in _maker_names(), "the stored drop row is still in the queue"
    with Session(engine) as session:
        stored = [
            row.canonical_name for row in session.exec(select(models.VocabularyMaker)).all()
            if row.canonical_name == _DROP_CONTAINER
        ]
    assert len(stored) == 1, "the stored drop row is left alone, never duplicated"


def test_four_direct_archives_are_below_the_container_floor() -> None:
    """AC-1: four archive drops are one short of the measured floor of five.

    `Bramblehollow Works` holds four direct managed archives. The map scores the
    folder at 4 - the count is read, not rounded - and the queue does not propose it.

    Mutation: score any folder holding an archive, or admit on the wrong side of the
    floor, and the four-drop folder becomes a maker.
    """
    storage = Path(db.STORAGE)
    folder = "Bramblehollow Works"
    _seed_managed_drops(
        storage, [f"{folder}/{name}.zip" for name in _ARCHIVE_DROPS[:4]],
    )

    with Session(engine) as session:
        tree = vocabulary_service._cached_tree(session, "")
    containers = proposal_engine.container_counts(tree["models"])
    assert containers.get(folder, 0) == 4, containers

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    assert folder not in _maker_names()


def test_loose_model_files_directly_in_a_folder_score_nothing() -> None:
    """AC-1: a loose `.stl` sitting DIRECTLY in a folder is not a drop.

    Five registered `.stl` files directly inside `Quiet Fen Atelier` add nothing to
    `container_counts()`: the rule is about drop folders and direct archives, never
    about loose files, so the folder scores nothing and is not proposed.

    Mutation: stretch the archive branch to any suffix and five loose models make
    their parent a maker.
    """
    storage = Path(db.STORAGE)
    folder = "Quiet Fen Atelier"
    _seed_managed_drops(
        storage, [f"{folder}/{name}.stl" for name in _ARCHIVE_DROPS],
    )

    with Session(engine) as session:
        tree = vocabulary_service._cached_tree(session, "")
    containers = proposal_engine.container_counts(tree["models"])
    assert containers.get(folder, 0) == 0, containers

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    assert folder not in _maker_names()


def test_archives_in_app_owned_or_reference_are_not_container_drops() -> None:
    """AC-1: an archive under `thumbs`/`.trash`, or a mount REFERENCE, is not a drop.

    `container_counts()` inherits both exclusions from the walk it mirrors: a hidden or
    `APP_OWNED` segment is skipped exactly as `read_dir` skips it, and a reference asset
    (`source_path` set) points at a tree this library does not manage, so
    `_cached_tree()` never hands its path over as a model.

    Mutation: drop the hidden/app-owned guard and a `thumbs` archive scores; drop the
    `source_path IS NULL` predicate and a reference archive becomes a fifth drop.
    """
    assert proposal_engine.container_counts([
        "Grimhollow Keep/thumbs/Atlas.zip",
        "Grimhollow Keep/.trash/Beacon.zip",
        "Grimhollow Keep/.incoming/Cinder.zip",
        "Grimhollow Keep/recovered/Dusk.zip",
        "Grimhollow Keep/.snapshots/Ember.zip",
    ]) == {}, "hidden and APP_OWNED segments are skipped, never counted"

    storage = Path(db.STORAGE)
    folder = "Grimhollow Keep"
    _seed_managed_drops(
        storage, [f"{folder}/{name}.zip" for name in _ARCHIVE_DROPS[:4]],
    )
    with Session(engine) as session:
        _managed_asset(session, f"{folder}/Reference.zip", reference=True)
        session.commit()

    with Session(engine) as session:
        tree = vocabulary_service._cached_tree(session, "")
    assert f"{folder}/Reference.zip" not in tree["models"], (
        "a reference asset (source_path set) is not a managed model path"
    )
    containers = proposal_engine.container_counts(tree["models"])
    assert containers.get(folder, 0) == 4, containers

    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")
    assert folder not in _maker_names(), (
        "four managed archives plus a reference are one short of the floor of five"
    )


def test_four_child_folders_plus_one_archive_reach_the_floor_and_floor_six_refuses_five_archives() -> None:
    """AC-1: the floor counts BOTH kinds of drop, and it is the tunable's number.

    `Emberfall Works` holds four child folders (each holding a registered model) AND one
    direct managed archive - five drops, so the default floor of 5 admits it at the
    `container` tier with `projects` 5. `Sablebridge Works` holds five direct managed
    archives: admitted at the default and refused when `container_min_children` is 6,
    which is what proves the floor is READ rather than assumed.

    Mutation: count child folders only and `Emberfall Works` scores 4 while
    `Sablebridge Works` scores 0; hardcode 5 and the floor-of-6 run still admits it.
    """
    storage = Path(db.STORAGE)
    children = ("Vault", "Loom", "Fen", "Kiln")
    mixed = "Emberfall Works"
    _seed_managed_drops(
        storage,
        [f"{mixed}/{child}/{child.lower()}.stl" for child in children]
        + [f"{mixed}/Cairn.zip"],
    )
    archive_only = "Sablebridge Works"
    _seed_managed_drops(
        storage, [f"{archive_only}/{name}.zip" for name in _ARCHIVE_DROPS],
    )

    with Session(engine) as session:
        tree = vocabulary_service._cached_tree(session, "")
    walk = vocabulary_service._levels_from_tree(tree)
    containers = proposal_engine.container_counts(tree["models"])
    assert containers.get(mixed, 0) == 5, containers
    assert containers.get(archive_only, 0) == 5, containers

    at_five = proposal_engine.maker_vocabulary(
        walk,
        containers=containers,
        tunables=proposal_engine.PlacementTunables(),
    )
    mixed_record = at_five["suggestions"].get("emberfall works")
    assert mixed_record is not None, sorted(at_five["suggestions"])
    assert mixed_record["tier"] == "container"
    assert mixed_record["source"] == "container"
    assert mixed_record["projects"] == 5, (
        "four child folders plus one direct archive are five drops"
    )
    assert "sablebridge works" in at_five["suggestions"], sorted(at_five["suggestions"])

    at_six = proposal_engine.maker_vocabulary(
        walk,
        containers=containers,
        tunables=proposal_engine.PlacementTunables(container_min_children=6),
    )
    assert "sablebridge works" not in at_six["suggestions"], (
        "five archive drops are below a floor of six"
    )


def test_app_owned_areas_are_not_maker_candidates() -> None:
    """AC-1/AC-4: the queue declines the app's own areas AND the one legacy bucket.

    `MAKER_APP_OWNED` is the SEVEN app areas the owner ruled app-owned and
    `MAKER_LEGACY_APP_BUCKETS` is the ONE historic pre-fork MakersVault bucket
    (`unsorted`, whose contents are not library evidence). Both are read only by
    suggestion admission: a drop family inside ANY of the eight places proposes
    nothing, while the same tree under an invented folder proposes it. `import` and
    `unsorted` are ABSENT from `MAKER_APP_OWNED` - neither was ever app-owned -
    and `import` is refused only as a queue WORD, so a run SCOPED to `import` is an
    ORDINARY scope and the tree under it IS proposed.

    The scoped half matters as much as the whole-library one: a run scoped to a
    refused place strips the scope prefix off every level path, so the refusal has to
    be asked of the FULL library-relative path or the app's own area becomes minable
    the moment someone scopes a run to it.

    `APP_OWNED` itself is UNTOUCHED, which is why `import` is still visible to the
    walk and still coverable for the rebuild's delete pass. Mutation: add `import` to
    `APP_OWNED` and `_place_visible`/`_place_coverable` start refusing it (reds here
    and on the pinned stamps in `test_placement_policy.py`).
    """
    assert proposal_engine.MAKER_APP_OWNED == frozenset({
        "thumbs", ".incoming", ".trash", "recovered", ".snapshots",
        "bundles", "_source",
    })
    assert "import" not in proposal_engine.MAKER_APP_OWNED
    assert "unsorted" not in proposal_engine.MAKER_APP_OWNED
    assert proposal_engine.MAKER_LEGACY_APP_BUCKETS == frozenset({"unsorted"})
    assert "import" not in proposal_engine.MAKER_LEGACY_APP_BUCKETS
    assert "import" not in proposal_engine.APP_OWNED
    assert vocabulary_service._place_visible("import") is True
    assert vocabulary_service._place_coverable("import") is True
    assert vocabulary_service._place_coverable("import/OutOfMarbles") is True

    places = proposal_engine.MAKER_APP_OWNED | proposal_engine.MAKER_LEGACY_APP_BUCKETS
    assert len(places) == 8
    drops = [f"Kestrel Works - Drop {index}" for index in range(3)]
    for place in sorted(places):
        bare = [
            {"path": ".", "entries": [{"name": place, "kind": "dir", "ext": ""}]},
            {"path": place, "entries": [
                {"name": drop, "kind": "dir", "ext": ""} for drop in drops
            ]},
        ]
        assert "kestrel works" not in proposal_engine.maker_vocabulary(
            bare
        )["suggestions"], place
        scoped = [
            {"path": ".", "entries": [
                {"name": drop, "kind": "dir", "ext": ""} for drop in drops
            ]},
        ]
        assert "kestrel works" not in proposal_engine.maker_vocabulary(
            scoped, scope=place
        )["suggestions"], place

    # `Unsorted/` alone refuses the family, and so does a nested `Unsorted/Sub/`: the
    # legacy bucket refuses its whole SUBTREE, which the word gate never did.
    bare_unsorted = [
        {"path": ".", "entries": [{"name": "Unsorted", "kind": "dir", "ext": ""}]},
        {"path": "Unsorted", "entries": [
            {"name": drop, "kind": "dir", "ext": ""} for drop in drops
        ]},
    ]
    assert "kestrel works" not in proposal_engine.maker_vocabulary(
        bare_unsorted
    )["suggestions"]
    nested_unsorted = [
        {"path": ".", "entries": [{"name": "Unsorted", "kind": "dir", "ext": ""}]},
        {"path": "Unsorted", "entries": [
            {"name": "Sub", "kind": "dir", "ext": ""}
        ]},
        {"path": "Unsorted/Sub", "entries": [
            {"name": drop, "kind": "dir", "ext": ""} for drop in drops
        ]},
    ]
    assert "kestrel works" not in proposal_engine.maker_vocabulary(
        nested_unsorted
    )["suggestions"]

    # The control: the SAME three drops under an invented folder ARE proposed.
    invented = [
        {"path": ".", "entries": [
            {"name": "Kestrel Vault", "kind": "dir", "ext": ""}
        ]},
        {"path": "Kestrel Vault", "entries": [
            {"name": drop, "kind": "dir", "ext": ""} for drop in drops
        ]},
    ]
    assert "kestrel works" in proposal_engine.maker_vocabulary(invented)["suggestions"]

    # `import` is NOT a place refusal: the same tree, SCOPED to `import` or to an
    # invented folder, IS proposed - its contents are the owner's own library.
    scoped = [
        {"path": ".", "entries": [
            {"name": drop, "kind": "dir", "ext": ""} for drop in drops
        ]},
    ]
    assert "kestrel works" in proposal_engine.maker_vocabulary(
        scoped, scope="import"
    )["suggestions"]
    assert "kestrel works" in proposal_engine.maker_vocabulary(
        scoped, scope="Kestrel Vault"
    )["suggestions"]


@pytest.mark.parametrize("place", sorted(
    proposal_engine.MAKER_APP_OWNED | proposal_engine.MAKER_LEGACY_APP_BUCKETS
))
def test_a_scope_naming_a_refused_place_mines_nothing(place: str) -> None:
    """AC-4: scoped to any of the eight places, the family under it is refused.

    A scoped run strips the scope prefix off every level path, so the refusal has to
    read the FULL path (`scope` + entry) - otherwise `scope=thumbs` would read
    `thumbs/Kestrel Works - Drop 1` as `Kestrel Works - Drop 1` and mine it.
    """
    levels = [
        {"path": ".", "entries": [
            {"name": f"Kestrel Works - Drop {index}", "kind": "dir", "ext": ""}
            for index in range(3)
        ]},
    ]
    assert "kestrel works" not in proposal_engine.maker_vocabulary(
        levels, scope=place
    )["suggestions"]


def _pre_ticket_row(name: str, where: str) -> int:
    """A `suggested` maker as the PRE-ticket build stored it: three keys, no `source`.

    `Mf-994l`'s two keys are ADDITIVE, so an upgrade run meets the same PLACE spelled
    two ways. Returns the row id.
    """
    with Session(engine) as session:
        row = models.VocabularyMaker(
            name=name, canonical_name=name, status="suggested", witness_rows=1,
            evidence_json=json.dumps(
                [{"kind": "folder", "where": where, "detail": "1 drop in the old build"}]
            ),
        )
        session.add(row)
        session.commit()
        row_id = int(row.id or 0)
    curator_cache.invalidate_vocab_revision()
    return row_id


def test_an_upgraded_queue_gains_the_reason_and_never_a_second_place() -> None:
    """AC-10: the first run of this build refreshes an old row's WHY, adds no WHERE.

    The stored entry and the incoming one are two different dicts about ONE place, so
    whole-dict comparison sees a new place where there is only a new reason.

    Mutation: compare whole dicts in `_merge_evidence` (`if entry not in merged`) and
    this row ends the run with two entries for `library`, because the stored dict has
    no `source` and the incoming one does.
    """
    with Session(engine) as session:
        _seed_cached_suggestion_levels(session)
    _pre_ticket_row(GRIMHOLLOW, "library")
    _suggest()

    with Session(engine) as session:
        stored = session.exec(select(models.VocabularyMaker).where(
            models.VocabularyMaker.canonical_name == GRIMHOLLOW)).all()
    assert len(stored) == 1, "the run refreshed the stored row, it did not add one"
    evidence = json.loads(stored[0].evidence_json)
    assert len(evidence) == 1, "one place, however the two builds spell the reason"
    entry = evidence[0]
    assert (entry["kind"], entry["where"]) == ("folder", "library")
    assert entry["source"] == "tree"
    assert entry["projects"] == 0
    # The RUN's sentence, not the pre-ticket row's: the reason is what an upgrade adds.
    assert entry["detail"] == "5 distinct drop(s) share this run; the signpost score is 2"


def test_watermarked_noise_is_withdrawn_from_the_queue_and_the_undo_puts_it_back() -> None:
    """AC-2: a refused name leaves the queue - reversibly, and only where the walk saw it.

    Each row answers for itself: `Hand L` is refused (`single-letter`) and goes; the
    admitted `Grimhollow Forge` stays, because withdrawal is not a re-rank; and
    `Mountain B` is SKIPPED, because a `system` row points at it. Three guards are
    asserted rather than described, and the first is the one that keeps this honest:

    * a refused row whose stored evidence names a place the walk did NOT cover is left
      alone - `PLACEMENT_SCAN_DEPTH` is a documented bound rather than a truncated run,
      so a deep library still loses its noise, but a run may only refuse a row it can
      speak for;
    * the scoped run at the end withdraws nothing, because "no token window survives"
      is a claim about every level;
    * the FK guard turns a refused deletion into a skip instead of an
      `IntegrityError` inside `suggest()`'s own commit.

    Mutation: withdraw a row whose evidence is outside the walk and one unscanned
    folder's silence deletes a name the operator can still see elsewhere; drop the
    `_systems_pointing_at` guard and `suggest()` dies inside its own commit with
    `FOREIGN KEY constraint failed`, outside any per-row guard; journal anything but a
    plain `before` snapshot and `undo()` has nothing to replay.
    """
    with Session(engine) as session:
        _seed_cached_suggestion_levels(session)
    _seed_rows([("maker", GRIMHOLLOW, "suggested", 3), ("maker", "Mountain B", "suggested", 1)])
    _pre_ticket_row("Hand L", "library")
    guarded = _row_id("maker", "Mountain B")
    with Session(engine) as session:
        session.add(models.VocabularySystem(
            name="Mountain B Rig", canonical_name="Mountain B Rig",
            status="suggested", maker_id=guarded))
        session.commit()

    # A place the walk never visited: the row is refused by the gates and still stays,
    # because this run cannot speak for where it was seen.
    with Session(engine) as session:
        row = session.exec(
            select(models.VocabularyMaker).where(
                models.VocabularyMaker.canonical_name == "Hand L"
            )
        ).first()
        row.evidence_json = json.dumps([
            {"kind": "folder", "where": "a/folder/this/walk/never/saw",
             "detail": "stored by an older run"},
        ], sort_keys=True)
        session.add(row)
        session.commit()
        curator_cache.invalidate_vocab_revision()
    assert _suggest()["withdrawn"] == 0, "a run may only refuse a row it can speak for"
    assert "Hand L" in _maker_names()

    # Put it back inside the walk and the same library answers "yes".
    with Session(engine) as session:
        row = session.exec(
            select(models.VocabularyMaker).where(
                models.VocabularyMaker.canonical_name == "Hand L"
            )
        ).first()
        row.evidence_json = json.dumps([
            {"kind": "folder", "where": "library", "detail": "stored by an older run"},
        ], sort_keys=True)
        session.add(row)
        session.commit()
        curator_cache.invalidate_vocab_revision()

    run = _suggest()
    batch = run["withdrawn_batch"]
    assert run["withdrawn"] == 1
    assert len(batch) == 32 and set(batch) <= set("0123456789abcdef")
    assert sorted(_maker_names()) == [GRIMHOLLOW, "Mountain B"]

    # The journal is read the way `undo()` reads it, so this is the undo's own key.
    with Session(engine) as session:
        events = [json.loads(row[0]) for row in session.execute(
            text("SELECT detail_json FROM audit_events WHERE action = :action "
                 "AND json_extract(detail_json, '$.batch') = :batch"),
            {"action": audit.VOCABULARY_DECISION, "batch": batch}).fetchall()]
    assert len(events) == 1, "one batch, one event, however many rows it moved"
    assert events[0]["action"] == "withdraw"
    assert [row["before"]["canonical_name"] for row in events[0]["rows"]] == ["Hand L"]

    with Session(engine) as session:
        undone = vocabulary_service.undo(session, _ctx(), batch, actor="operator")
        back = [row for row in vocabulary_service.list_rows(session)["makers"]
                if row["canonical_name"] == "Hand L"]
    assert undone == {"restored": 1, "skipped": []}
    assert [(row["status"], row["evidence"][0]["where"]) for row in back] == [
        ("suggested", "library")
    ], "the row comes back as it went out, evidence and all"

    # A reprieve, not a pardon: the gates still refuse the name, so the very next
    # whole-library run withdraws it again. That is the documented behaviour - this
    # line is not the undo failing.
    assert _suggest()["withdrawn"] == 1
    assert "Hand L" not in _maker_names()

    # A row witnessed at the LIBRARY ROOT is the most ordinary row there is, and its
    # stored evidence says "the library root" while a walk level says "." - two
    # spellings of one place. A guard that compared them literally would exempt every
    # root-witnessed row from withdrawal forever, silently, so this asserts the
    # normalisation rather than describing it.
    _pre_ticket_row("Hand L", "the library root")
    assert _suggest()["withdrawn"] == 1, "the root's two spellings are one place"
    assert "Hand L" not in _maker_names()

    # A row whose evidence names NO FOLDER - a document witness, a handle witness, or
    # no evidence at all - is still withdrawn. "Every folder it names was covered" is
    # vacuously true there, and the refusal is a claim about the NAME: if the guard
    # skipped these, every document-witnessed row would be exempt for ever, which is
    # exactly the rows this ticket values most. One table, so a later filter that reads
    # `kind` again has to keep saying what it does about the empty case.
    for label, evidence in (
        ("a document witness", [{"kind": "document", "where": "flyer.pdf p2", "detail": ""}]),
        ("a handle witness", [{"kind": "handle", "where": "@aHandle", "detail": ""}]),
        ("a folder and a document",
         [{"kind": "folder", "where": "library", "detail": ""},
          {"kind": "document", "where": "flyer.pdf p2", "detail": ""}]),
        ("no evidence at all", []),
    ):
        _pre_ticket_row("Hand L", "library")
        with Session(engine) as session:
            row = session.exec(
                select(models.VocabularyMaker).where(
                    models.VocabularyMaker.canonical_name == "Hand L"
                )
            ).first()
            row.evidence_json = json.dumps(evidence, sort_keys=True)
            session.add(row)
            session.commit()
            curator_cache.invalidate_vocab_revision()
        assert _suggest()["withdrawn"] == 1, label
        assert "Hand L" not in _maker_names(), label

    # And the SCOPE guard: the same refused row survives a run that only saw `library`.
    _pre_ticket_row("Hand L", "library")
    with Session(engine) as session:
        scoped = vocabulary_service.suggest(
            session, _ctx(), scope="library", actor="operator"
        )
    assert (scoped["withdrawn"], scoped["withdrawn_batch"]) == (0, "")
    assert "Hand L" in _maker_names()


# --- the stored queue: SQL window, SQL order, and the two envelopes (Mf-hzk7) -----
#
# The queue used to compute a placement preview for every row on every open (~297 s at
# 1,283 rows). These tests pin the replacement: the page is a SQL read, the impact is
# the STORED number with its `as_of` and `stale` flag, and the read path never calls
# `placement_service` - conditional Oracle condition 6, made executable below.


def _seed_rows(entries) -> None:
    """Write vocabulary rows straight down, as migration 23 leaves an existing install.

    No `suggest()` and no decision: what is under test is what the READ makes of the
    stored columns, so the rows carry migration 23's defaults (never computed, never
    ranked, zero impact) unless a helper stamps them.
    """
    with Session(engine) as session:
        for kind, name, status, witnesses in entries:
            model = models.VocabularyMaker if kind == "maker" else models.VocabularySystem
            session.add(model(name=name, canonical_name=name, status=status,
                              witness_rows=witnesses))
        session.commit()
    curator_cache.invalidate_vocab_revision()


def _queue(**query) -> dict:
    with Session(engine) as session:
        return vocabulary_service.list_rows(session, **query)


def _stamp(session: Session, name: str, **overrides) -> None:
    """Give one row the CURRENT four stamps and a measured date, then break ONE of them."""
    stamps = vocabulary_service.current_stamps(session)
    row = next(
        row for row in session.exec(select(models.VocabularyMaker)).all()
        if row.canonical_name == name
    )
    row.impact_as_of = "2026-02-01T00:00:00+00:00"
    row.impact_rows = 7
    row.impact_moves = 4
    row.impact_bytes = 512
    for key, value in stamps.items():
        setattr(row, key, value)
    for key, value in overrides.items():
        setattr(row, key, value)
    session.add(row)


def test_a_page_is_a_sql_window_and_totals_is_the_unpaged_count() -> None:
    """`limit`/`offset` slice the SAME ordered list, and `totals` counts every row.

    Mutation: filter and page the rows in Python and the read is O(library) again,
    which is the whole defect; a pager fed by `counts` would offer pages through rows
    the filter excluded.
    """
    _seed_rows([("maker", f"Kestrel Drop {index} Works", "suggested", index)
                for index in range(5)])
    whole = _queue()
    ordered = [row["canonical_name"] for row in whole["makers"]]
    assert ordered == [f"Kestrel Drop {index} Works" for index in (4, 3, 2, 1, 0)]

    page = _queue(limit=2, offset=1)
    assert [row["canonical_name"] for row in page["makers"]] == ordered[1:3]
    assert page["limit"] == 2 and page["offset"] == 1
    assert page["totals"] == {"makers": 5, "systems": 0}
    assert whole["limit"] == 0 and whole["offset"] == 0, "no window is echoed as 0"


def test_the_rank_order_falls_back_to_the_022_suggestion_sort_until_a_run_stamps_it() -> None:
    """A migrated install's default page is bit-identical to today's before any run.

    That is Oracle condition 6's second half: until `suggest()` writes a rank stamp,
    every row's stored `rank_points` is 0, so a naive `rank_points DESC` would sort a
    whole queue alphabetically and claim it was ranked. The fallback is 022's
    documented suggestion sort, `(status, witness_rows DESC, name)`.
    """
    _seed_rows([
        ("maker", "Kestrel Grid", "suggested", 3),
        ("maker", "Kestrel Terrain", "suggested", 9),
        ("maker", "Kestrel Works", "suggested", 1),
    ])
    assert [row["canonical_name"] for row in _queue(order="rank")["makers"]] == [
        "Kestrel Terrain", "Kestrel Grid", "Kestrel Works",
    ]
    assert _queue()["rank"]["computed"] == 0
    assert _queue()["rank"]["stamp"] == vocabulary_service.signpost_stamp(
        vocabulary_service.effective_signposts()
    )


def test_a_suggestion_run_stamps_rank_for_every_row_of_both_kinds() -> None:
    """The stored rank IS the `order=rank` order, so a run ranks DECIDED rows too.

    Mutation: rank only the rows this run upserted and a confirmed or rejected row sits
    at the bottom of a queue it belongs in the middle of - and, because one row carries
    a stamp, the whole table stops using the witness fallback.
    """
    _seed_rows([
        ("maker", "Kestrel Grid", "suggested", 3),
        ("maker", "Kestrel Terrain", "confirmed", 9),
        ("maker", "Kestrel Works", "rejected", 1),
        ("system", "Kestrel Works", "confirmed", 0),
    ])
    with Session(engine) as session:
        vocabulary_service.suggest(session, _ctx())

    hints = vocabulary_service.effective_signposts()
    expected_stamp = vocabulary_service.signpost_stamp(hints)
    with Session(engine) as session:
        stamped = [
            (row.canonical_name, int(row.rank_points), row.rank_stamp)
            for model in (models.VocabularyMaker, models.VocabularySystem)
            for row in session.exec(select(model)).all()
        ]
    assert len(stamped) == 4
    for name, points, stamp in stamped:
        assert stamp == expected_stamp, f"{name} was not ranked by the run"
        assert points == vocabulary_service.rank_points_for(name, hints)

    # Points now outrank witnesses and the alphabet: Works (+2) first in its status.
    assert [row["canonical_name"] for row in _queue(order="rank")["makers"]] == [
        "Kestrel Terrain", "Kestrel Works", "Kestrel Grid",
    ]
    assert _queue()["rank"]["computed"] == 4, "every row of both kinds is current"


def test_the_impact_and_name_orders_are_the_documented_sql_order_bys() -> None:
    """Two more orders, each a plain ORDER BY over stored columns (no Python sort)."""
    _seed_rows([
        ("maker", "Beta Works", "suggested", 1),
        ("maker", "Alpha Works", "suggested", 1),
        ("maker", "Gamma Works", "suggested", 1),
    ])
    with Session(engine) as session:
        by_name = {
            row.canonical_name: row
            for row in session.exec(select(models.VocabularyMaker)).all()
        }
        by_name["Beta Works"].impact_moves = 5
        by_name["Beta Works"].impact_rows = 1
        by_name["Alpha Works"].impact_moves = 5
        by_name["Alpha Works"].impact_rows = 9
        by_name["Gamma Works"].impact_moves = 7
        by_name["Gamma Works"].impact_rows = 0
        session.commit()

    assert [row["canonical_name"] for row in _queue(order="impact")["makers"]] == [
        "Gamma Works", "Alpha Works", "Beta Works",
    ]
    assert [row["canonical_name"] for row in _queue(order="name")["makers"]] == [
        "Alpha Works", "Beta Works", "Gamma Works",
    ]


def test_kind_restricts_one_array_and_zeroes_the_other_total() -> None:
    """`kind` is what `PlaceDialog`'s "is there a confirmed maker" becomes: one array."""
    _seed_rows([
        ("maker", "Kestrel Works", "confirmed", 1),
        ("maker", "Kestrel Grid", "suggested", 1),
        ("system", "Kestrel Works", "suggested", 1),
    ])
    page = _queue(kind="maker", status="confirmed")
    assert [row["canonical_name"] for row in page["makers"]] == ["Kestrel Works"]
    assert page["systems"] == []
    assert page["totals"] == {"makers": 1, "systems": 0}
    assert page["kind_counts"]["system"]["suggested"] == 1, "the other tab still has a count"
    assert page["impact"]["total"] == 2, "the envelope is about the served kind only"

    systems = _queue(kind="system")
    assert systems["makers"] == []
    assert systems["totals"] == {"makers": 0, "systems": 1}


def test_a_rows_impact_is_served_from_the_stored_scalars_with_its_as_of_and_staleness() -> None:
    """The wire number is the LAST MEASUREMENT, and the stamps say whether it holds."""
    _seed_rows([("maker", "Kestrel Works", "suggested", 3)])
    with Session(engine) as session:
        _stamp(session, "Kestrel Works")
        session.commit()

    page = _queue()
    assert page["makers"][0]["impact"] == {
        "kind": "maker",
        "name": "Kestrel Works",
        "rows": 7,
        "moves": 4,
        "bytes": 512,
        "computed_at": "2026-02-01T00:00:00+00:00",
        "stale": False,
        "hypothetical": False,
    }
    assert page["impact"] == {
        "as_of": "2026-02-01T00:00:00+00:00",
        "stale": False,
        "stale_reasons": [],
        "computed": 1,
        "total": 1,
        "pending": 0,
    }


def test_as_of_is_null_until_every_served_row_is_current() -> None:
    """A minimum over a mix of measurements describes none of them (the plan's rule).

    Mutation: quote the newest `impact_as_of` while rows are pending and the banner
    dates an answer the operator has not been given.
    """
    _seed_rows([
        ("maker", "Kestrel Works", "suggested", 3),
        ("maker", "Kestrel Grid", "suggested", 1),
    ])
    with Session(engine) as session:
        _stamp(session, "Kestrel Works")
        session.commit()

    partial = _queue()["impact"]
    assert (partial["computed"], partial["total"], partial["pending"]) == (1, 2, 1)
    assert partial["stale"] is True
    assert partial["as_of"] is None
    assert partial["stale_reasons"] == ["never-computed"]

    with Session(engine) as session:
        _stamp(session, "Kestrel Grid")
        session.commit()
    complete = _queue()["impact"]
    assert complete["stale"] is False
    assert complete["as_of"] == "2026-02-01T00:00:00+00:00"
    assert complete["stale_reasons"] == []


@pytest.mark.parametrize(
    ("reason", "overrides"),
    [
        # A row that was NEVER measured carries no comparison at all, so it names one
        # reason and not five.
        ("never-computed", {}),
        ("vocabulary-changed", {"impact_vocab_revision": 1}),
        ("system-vocabulary-changed", {"impact_system_vocab_revision": 1}),
        ("rules-changed", {"impact_rule_stamp": "0:old-rules"}),
        ("facts-changed", {"impact_facts_fingerprint": "0" * 64}),
    ],
)
def test_each_broken_stamp_names_its_own_stale_reason(reason: str, overrides: dict) -> None:
    """Five closed codes, one per stamp that can move - and the row agrees with the envelope.

    The envelope and the row are computed from the SAME rule, so a banner and the row
    under it cannot say different things.
    """
    _seed_rows([("maker", "Kestrel Works", "suggested", 1)])
    if overrides:
        with Session(engine) as session:
            _stamp(session, "Kestrel Works", **overrides)
            session.commit()
    envelope = _queue()["impact"]
    assert envelope["stale_reasons"] == [reason]
    assert envelope["stale"] is True
    assert _queue()["makers"][0]["impact"]["stale"] is True


def test_a_stamp_move_flips_stale_without_computing_anything(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Oracle condition 6, executable: the stored read NEVER enters `placement_service`.

    Every entry point that could compute a preview is replaced with a raiser, so a read
    that called one would fail here rather than cost 297 s in production. The numbers
    served afterwards are the last stored ones, with `computed_at` and `stale`.
    """
    import placement_service

    _seed_rows([("maker", "Kestrel Works", "suggested", 3)])
    with Session(engine) as session:
        _stamp(session, "Kestrel Works")
        session.commit()
    assert _queue()["impact"]["stale"] is False

    def refuse(*_args, **_kwargs):
        raise AssertionError("the stored-impact read called placement_service")

    for entry in ("impact", "impact_map", "prepare_impact", "_impact_reference"):
        monkeypatch.setattr(placement_service, entry, refuse)

    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name="Newly Added", canonical_name="Newly Added", status="confirmed",
            witness_rows=0,
        ))
        session.commit()
    curator_cache.invalidate_vocab_revision()

    page = _queue()
    assert page["impact"]["stale"] is True
    assert "vocabulary-changed" in page["impact"]["stale_reasons"]
    served = next(row for row in page["makers"] if row["canonical_name"] == "Kestrel Works")
    assert served["impact"]["stale"] is True
    assert served["impact"]["rows"] == 7, "the last measurement is still served"
    assert served["impact"]["computed_at"] == "2026-02-01T00:00:00+00:00"




# --- Mf-10ov: the per-library import area moves the decision revisions ------


def test_an_import_area_edit_moves_the_revisions_tunables_and_stamps() -> None:
    """`curator.import_area` is a DECISION input, so every revision axis moves.

    The walk rows (which folder is transparent) and placement's evidence/pile
    treatment both read the setting, so `revision()`, BOTH maker and system revision
    numbers, `tunables().import_area` and `current_stamps()` must move; the impact
    rule stamp stays the current era `CURATOR_VERSION:PLACEMENT_RULE_SET_STAMP`
    (`Mf-snso`: curator 8 and the new placement stamp) and the detect rule stamp is
    unchanged.

    Mutation: leave `import_area` out of `_revision_payload()` (or out of
    `tunables()`) and a setting change re-decides nothing while the next walk already
    serves a different row set.
    """
    try:
        assert vocabulary_service.tunables().import_area == "import"
        with Session(engine) as session:
            before_revision = vocabulary_service.revision(session)
            before_maker = vocabulary_service.maker_revision_number(session)
            before_system = vocabulary_service.system_revision_number(session)
            before_stamps = vocabulary_service.current_stamps(session)

        settings_service.set_import_area("inbox")
        curator_cache.invalidate_vocab_revision()
        vocabulary_service.invalidate_current()

        assert vocabulary_service.tunables().import_area == "inbox"
        with Session(engine) as session:
            after_revision = vocabulary_service.revision(session)
            after_maker = vocabulary_service.maker_revision_number(session)
            after_system = vocabulary_service.system_revision_number(session)
            after_stamps = vocabulary_service.current_stamps(session)

        assert after_revision != before_revision
        assert after_maker != before_maker
        assert after_system != before_system
        assert after_stamps["impact_vocab_revision"] == after_maker
        assert after_stamps["impact_system_vocab_revision"] == after_system
        assert after_stamps["impact_vocab_revision"] != before_stamps["impact_vocab_revision"]
        assert (
            after_stamps["impact_system_vocab_revision"]
            != before_stamps["impact_system_vocab_revision"]
        )
        assert after_stamps["impact_rule_stamp"] == (
            f"{proposal_engine.CURATOR_VERSION}:{proposal_engine.PLACEMENT_RULE_SET_STAMP}"
        )
        assert proposal_engine.CURATOR_VERSION == 8
        assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
            "bec11a3f8a3c7b990b70214b604f6204e0479be5cc6579caf17971e8ee6b5f58"
        )
        assert proposal_engine.RULE_SET_STAMP == (
            "426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b"
        )
        assert before_stamps["impact_rule_stamp"] == after_stamps["impact_rule_stamp"]
        assert after_stamps["impact_rule_stamp"] == (
            "8:bec11a3f8a3c7b990b70214b604f6204e0479be5cc6579caf17971e8ee6b5f58"
        )

        # Clearing to "" is a change too (off), not a return to the default sentinel in
        # the payload: the revision moves again and tunables reports the empty value.
        settings_service.set_import_area("")
        curator_cache.invalidate_vocab_revision()
        vocabulary_service.invalidate_current()
        assert vocabulary_service.tunables().import_area == ""
        with Session(engine) as session:
            assert vocabulary_service.revision(session) != after_revision
    finally:
        with Session(engine) as session:
            session.execute(
                text("DELETE FROM appconfig WHERE key = :key"),
                {"key": settings_service.CURATOR_IMPORT_AREA_KEY},
            )
            session.commit()
        curator_cache.invalidate_vocab_revision()
        vocabulary_service.invalidate_current()


# --- Mf-qi0u: the bulk add_list door ----------------------------------------------
#
# `add_list` is one paste of typed names under ONE batch id, ONE audit event and ONE
# undo. The per-line report answers "what did the server do with each line I pasted",
# and its counts plus `invalid` have to partition `lines` exactly.


def _add_list_report(result: dict) -> dict:
    report = result["add_list"]
    assert report["added"] + report["already_exist"] + report["duplicates_in_paste"] \
        + len(report["invalid"]) + report["blanks"] == report["lines"], (
            "every pasted line is accounted for exactly once"
        )
    return report


def _statement_shape_for(call: Callable[[], None]) -> tuple[list[str], int]:
    """The SQL one call ran and how many session FLUSHES it took.

    One `session.flush()` of N objects may reach SQLite as N INSERT ... RETURNING
    statements (SQLAlchemy fetches every primary key), so the statement count is not
    the boundedness claim; the FLUSH count is - one flush for the whole paste, not
    one per line. The statements are kept so a test can count maker-table reads by
    name.
    """
    statements: list[str] = []
    flushes = 0

    def record(conn, cursor, statement, parameters, context, executemany) -> None:
        statements.append(statement)

    def count_flush(session, flush_context) -> None:
        nonlocal flushes
        flushes += 1

    event.listen(engine, "before_cursor_execute", record)
    event.listen(Session, "after_flush", count_flush)
    try:
        call()
    finally:
        event.remove(engine, "before_cursor_execute", record)
        event.remove(Session, "after_flush", count_flush)
    return statements, flushes


def _decision_events(batch: str) -> list[dict]:
    with Session(engine) as session:
        rows = session.execute(
            text(
                "SELECT detail_json FROM audit_events WHERE action = :action "
                "AND json_extract(detail_json, '$.batch') = :batch"
            ),
            {"action": audit.VOCABULARY_DECISION, "batch": batch},
        ).fetchall()
    return [json.loads(row[0]) for row in rows]


def test_add_list_creates_only_the_new_names_and_reports_every_line() -> None:
    """AC-1: one paste, two new rows; existing, repeated and blank lines are counted.

    Mutation: let the folded duplicate create a second row (or count a blank as added)
    and the invariant breaks while the answer promises rows that are not there.
    """
    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})

    result = _decide({
        "action": "add_list", "kind": "maker",
        "names": [MOTH, "Kestrel Works", "Grimhollow Forge", "kestrel  works", ""],
    })

    assert result["batch"]
    assert len(result["changed"]) == 2
    report = _add_list_report(result)
    assert report == {
        "lines": 5,
        "added": 2,
        "already_exist": 1,
        "duplicates_in_paste": 1,
        "blanks": 1,
        "invalid": [],
    }
    assert {row["canonical_name"] for row in result["changed"]} == {
        "Kestrel Works", "Grimhollow Forge",
    }
    for row in result["changed"]:
        assert row["status"] == "confirmed"
        assert row["decided_by"] == "operator"
        assert row["evidence"] == [{
            "kind": "operator",
            "where": "operator",
            "detail": "you typed this name; the engine never proposed it",
        }]
    assert sorted(_maker_names()) == sorted([MOTH, "Kestrel Works", "Grimhollow Forge"])


def test_add_list_counts_a_repeated_existing_name_as_one_already_exist_and_one_duplicate() -> None:
    """The pinned repeat case: an existing row's name pasted twice is 1 + 1, not 2.

    Mutation: check "already exists" before "seen in this paste" and the second line
    is counted twice, breaking the partition the operator reads off the report.
    """
    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    result = _decide({"action": "add_list", "kind": "maker", "names": [MOTH, MOTH]})
    report = _add_list_report(result)
    assert report == {
        "lines": 2,
        "added": 0,
        "already_exist": 1,
        "duplicates_in_paste": 1,
        "blanks": 0,
        "invalid": [],
    }
    assert result["changed"] == []


def test_add_list_treats_suggested_rejected_and_alias_rows_as_already_existing() -> None:
    """AC-2: any status and any recorded alias is taken, in VOCAB key space.

    Mutation: check only confirmed rows, or only canonical names, and the paste mints
    a second row for a name already asked about or already recorded as an alias of a
    row in this library.
    """
    _seed_rows([
        ("maker", "Kestrel Suggested", "suggested", 2),
        ("maker", "Kestrel Rejected", "rejected", 1),
        ("maker", "Kestrel Alias Holder", "confirmed", 1),
    ])
    with Session(engine) as session:
        holder = session.exec(
            select(models.VocabularyMaker).where(
                models.VocabularyMaker.canonical_name == "Kestrel Alias Holder"
            )
        ).one()
        holder.aliases_json = json.dumps(["Kestrel Known Alias"])
        session.add(holder)
        session.commit()

    result = _decide({
        "action": "add_list", "kind": "maker",
        "names": [
            "Kestrel Suggested", "Kestrel Rejected", "Kestrel Known Alias",
            "Kestrel Fresh",
        ],
    })

    report = _add_list_report(result)
    assert report == {
        "lines": 4,
        "added": 1,
        "already_exist": 3,
        "duplicates_in_paste": 0,
        "blanks": 0,
        "invalid": [],
    }
    assert [row["canonical_name"] for row in result["changed"]] == ["Kestrel Fresh"]
    assert len(_maker_names()) == 4


def test_canonical_keys_answers_every_spelling_the_per_name_check_answers() -> None:
    """One scan of the kind's rows says exactly what `_canonical_taken` says per name.

    It keeps the inherited rule too: `row.name` is NOT a taken spelling, only
    `canonical_name` and the aliases are, because the per-name check compares those
    two columns and a scan that widened the question would refuse names `add` accepts.
    """
    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name="Display Only Name", canonical_name="Kestrel Works",
            aliases_json=json.dumps(["Kestrel Workshop", "K3STR3L Grid"]),
            status="confirmed", evidence_json="[]", witness_rows=1,
        ))
        session.add(models.VocabularyMaker(
            name="Grimhollow Forge", canonical_name="Grimhollow Forge",
            aliases_json=json.dumps(["Grim Hollow  Forge"]),
            status="suggested", evidence_json="[]", witness_rows=2,
        ))
        session.commit()

    candidates = [
        "kestrel works", "KESTREL   WORKS", "kestrel workshop", "K3STR3L Grid",
        "k3str3l grid", "Grim Hollow Forge", "Grimhollow Forge", "Display Only Name",
        "Kestrel Unknown", "K3STR3L Unknown", "New Name",
    ]
    with Session(engine) as session:
        keys = vocabulary_service._canonical_keys(session, "maker")
        for name in candidates:
            assert (vocabulary_service.vocab_key(name) in keys) == (
                vocabulary_service._canonical_taken(
                    session, "maker", name, ignore=[], with_aliases=True
                )
            ), name
        assert vocabulary_service.vocab_key("Display Only Name") not in keys, (
            "the stored `name` column is not a spelling the check compares"
        )
        assert vocabulary_service._canonical_keys(session, "system") == set()


def test_add_list_journals_one_event_and_one_undo_removes_every_added_row() -> None:
    """AC-3: one batch id, one audit event, and undo removes exactly what it added."""
    _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    result = _decide({
        "action": "add_list", "kind": "maker",
        "names": ["Kestrel Works", "Grimhollow Forge", MOTH],
    })
    assert _add_list_report(result)["added"] == 2

    events = _decision_events(result["batch"])
    assert len(events) == 1, "one paste, one audited batch"
    assert events[0]["action"] == "add_list"
    assert len(events[0]["rows"]) == 2
    assert [row["after"]["canonical_name"] for row in events[0]["rows"]] == [
        "Kestrel Works", "Grimhollow Forge",
    ]
    assert all(row["before"] is None for row in events[0]["rows"])

    with Session(engine) as session:
        restored = vocabulary_service.undo(
            session, _ctx(), result["batch"], actor="operator"
        )
    assert restored == {"restored": 2, "skipped": []}
    assert _maker_names() == [MOTH], "the pre-existing row is untouched"


def test_add_list_at_the_cap_adds_500_lines_in_one_batch_and_one_undo() -> None:
    """The cap is a REFUSAL, not a chunk: 500 is added whole under one batch and one undo."""
    names = [f"Kestrel Paste {index:03d}" for index in range(500)]
    result = _decide({"action": "add_list", "kind": "maker", "names": names})
    report = _add_list_report(result)
    assert report["lines"] == 500 and report["added"] == 500
    assert len(result["changed"]) == 500
    assert len({row["id"] for row in result["changed"]}) == 500
    assert len(_decision_events(result["batch"])) == 1
    assert len(_maker_names()) == 500

    with Session(engine) as session:
        restored = vocabulary_service.undo(
            session, _ctx(), result["batch"], actor="operator"
        )
    assert restored == {"restored": 500, "skipped": []}
    assert _maker_names() == []


def test_a_500_line_system_paste_reads_the_maker_table_once_and_flushes_once() -> None:
    """A 500-line paste is bounded work: one maker read and one paste flush, not 500.

    Mutation: resolve the maker per line (500 SELECTs) or call `session.flush()` per
    line (500 flushes) and the paste is not the one bounded batch it claims to be.
    """
    maker = _decide({"action": "add", "kind": "maker", "canonical_name": KESTREL})
    maker_id = maker["changed"][0]["id"]
    names = [f"Kestrel Bulk {index:03d}" for index in range(500)]
    statements, flushes = _statement_shape_for(lambda: _decide({
        "action": "add_list", "kind": "system", "names": names, "maker": KESTREL,
    }))
    # The revision digest `current_stamps` reads the maker table in id order; the
    # link read is the unordered one, and it must happen once, not once per line.
    maker_reads = [
        statement for statement in statements
        if "FROM maker" in statement
        and not statement.rstrip().endswith("ORDER BY maker.id")
    ]
    assert len(maker_reads) == 1, (
        f"the maker table is read once for the whole paste: {maker_reads}"
    )
    assert flushes <= 2, (
        f"500 lines took {flushes} flushes: one for the paste and at most one for the "
        "audit event, never one per line"
    )
    with Session(engine) as session:
        rows = session.exec(select(models.VocabularySystem)).all()
    assert len(rows) == 500
    assert all(row.maker_id == maker_id for row in rows)


def test_name_problem_length_comes_first_and_control_characters_second() -> None:
    """The two wire reason tokens, in a fixed order, and `None` for an ordinary name."""
    assert vocabulary_service.name_problem("Grimhollow Forge") is None
    assert vocabulary_service.name_problem("a" * 200) is None
    assert vocabulary_service.name_problem("a" * 201) == "too_long"
    assert vocabulary_service.name_problem("a" * 200 + "\x07") == "too_long", (
        "length is checked before control characters, so the line is reported once"
    )
    assert vocabulary_service.name_problem("Bad\x07Name") == "control_character"
    assert vocabulary_service.name_problem("Bad\x7fName") == "control_character"


def test_add_list_and_add_refuse_long_and_control_names_without_echoing_them() -> None:
    """AC-4: invalid lines are reported by line number and token, never by name.

    Mutation: echo the refused name in `invalid`, or let `add_list` create one of
    these rows, and the report either reflects a 201-character/control string back
    onto the screen or stores a name the single `add` door refuses.
    """
    too_long = "Kestrel " + "x" * 193
    assert len(too_long) == 201
    control = "Bad\x07Name"
    names = [
        "Kestrel One", "Kestrel Two", "Kestrel Three", "Kestrel Four",
        "Kestrel Five", "Kestrel Six", too_long, "Kestrel Eight", control,
        "Kestrel Ten",
    ]
    result = _decide({"action": "add_list", "kind": "maker", "names": names})
    report = _add_list_report(result)
    assert report["invalid"] == [
        {"line": 7, "reason": "too_long"},
        {"line": 9, "reason": "control_character"},
    ]
    assert report["added"] == 8
    assert report["lines"] == 10
    created = {row["canonical_name"] for row in result["changed"]}
    assert "Kestrel One" in created and "Kestrel Ten" in created
    dumped = json.dumps(report)
    assert too_long not in dumped and "Bad" not in dumped and "\x07" not in dumped, (
        "the report carries line numbers and reason tokens only, never the refused name"
    )
    assert len(_maker_names()) == 8

    for name, message in (
        (too_long, "a name can be at most 200 characters"),
        (control, "a name cannot contain control characters"),
    ):
        with pytest.raises(vocabulary_service.VocabularyError) as error:
            _decide({"action": "add", "kind": "maker", "canonical_name": name})
        assert str(error.value) == message
        assert error.value.field == "canonical_name"
        assert name not in message


def test_add_list_refuses_an_empty_paste_and_more_than_500_lines() -> None:
    with pytest.raises(vocabulary_service.VocabularyError) as error:
        _decide({"action": "add_list", "kind": "maker", "names": []})
    assert str(error.value) == "names must name at least one line"
    assert error.value.field == "names"

    with pytest.raises(vocabulary_service.VocabularyError) as over:
        _decide({
            "action": "add_list", "kind": "maker",
            "names": [f"Name {index}" for index in range(501)],
        })
    assert str(over.value) == "one paste can name at most 500 lines; this one named 501"
    assert over.value.field == "names"
    assert _maker_names() == [], "a refused paste writes nothing"


def test_add_list_links_every_created_system_to_the_named_maker() -> None:
    """`maker` links every row the paste creates; a maker-kind paste ignores it."""
    maker = _decide({"action": "add", "kind": "maker", "canonical_name": KESTREL})
    maker_id = maker["changed"][0]["id"]
    result = _decide({
        "action": "add_list", "kind": "system",
        "names": ["Kestrel Grid", "Kestrel Vault"], "maker": KESTREL,
    })
    assert _add_list_report(result)["added"] == 2
    for row in result["changed"]:
        assert row["maker"] == KESTREL
        assert row["maker_id"] == maker_id

    ignored = _decide({
        "action": "add_list", "kind": "maker",
        "names": ["Grimhollow Forge", "MOTH Studios"], "maker": KESTREL,
    })
    assert _add_list_report(ignored)["added"] == 2
    assert sorted(_maker_names()) == sorted([KESTREL, "Grimhollow Forge", "MOTH Studios"])


def test_add_list_ignores_aliases_on_the_request_and_never_marks_them_taken() -> None:
    """CONTRACT: `add_list` takes `names` and optional `maker` only.

    The field is unused for this action, so a stray `aliases` list must neither be
    stamped onto every created row nor enter the taken set mid-paste - otherwise a
    later pasted line that spells one of those supplied aliases is counted
    `already_exist` instead of being added.
    """
    result = _decide({
        "action": "add_list", "kind": "maker",
        "names": ["Kestrel One", "Some Alias", "Kestrel Two"],
        "aliases": ["Some Alias"],
    })
    report = _add_list_report(result)
    assert report == {
        "lines": 3,
        "added": 3,
        "already_exist": 0,
        "duplicates_in_paste": 0,
        "blanks": 0,
        "invalid": [],
    }
    assert [row["canonical_name"] for row in result["changed"]] == [
        "Kestrel One", "Some Alias", "Kestrel Two",
    ]
    assert all(row["aliases"] == [] for row in result["changed"]), (
        "the unused `aliases` field is not attached to the rows a paste creates"
    )
    events = _decision_events(result["batch"])
    assert all(row["after"]["aliases"] == [] for row in events[0]["rows"])


def test_a_single_add_still_returns_one_batch_and_reports_no_add_list() -> None:
    """WIRE PIN: an ordinary decision's service dict carries `add_list` as None."""
    result = _decide({"action": "add", "kind": "maker", "canonical_name": MOTH})
    assert result["batch"]
    assert len(result["changed"]) == 1
    assert result["changed"][0]["canonical_name"] == MOTH
    assert result["changed"][0]["status"] == "confirmed"
    assert "add_list" in result and result["add_list"] is None


def test_a_run_mined_single_token_stored_row_is_still_withdrawn() -> None:
    """A legacy single-token row is still withdrawn; the container tier exists beside it.

    A stored `suggested` maker row for the single token `Kestrel`, with folder evidence
    at `library` and NO `source` field (the pre-ticket/run-mined shape), is withdrawn by
    a whole-library `suggest()`: `suggest()` keeps the STRICT `suggestion_refusal()`
    default for the withdrawal pass, where `Kestrel` is `no-token-window`. The
    container-tier relaxation is a separate question (`tier="container"` answers
    `None`), so the existence of the relaxation must not rescue stored noise.

    Mutation: pass `tier="container"` to the withdrawal call and this legacy row is
    kept forever; drop the withdrawal pass and it stays in the queue.
    """
    with Session(engine) as session:
        _seed_cached_suggestion_levels(session)
    _pre_ticket_row("Kestrel", "library")

    run = _suggest()

    assert run["withdrawn"] == 1, "a legacy single-token row is still noise"
    assert "Kestrel" not in _maker_names()
    assert proposal_engine.suggestion_refusal("Kestrel") == "no-token-window"
    assert proposal_engine.suggestion_refusal("Kestrel", tier="container") is None, (
        "the withdrawal kept the strict default while the container tier exists"
    )



# --- nothing inside a confirmed maker's folder is a new maker ----------------


def test_a_folder_inside_a_confirmed_maker_is_not_proposed() -> None:
    """A release that holds enough drops to look like a maker is still a release.

    Mutation: drop step (f) of `_suggested_entry()` and `Vexmoor Guild` is proposed.
    """
    storage = Path(db.STORAGE)
    _seed_managed_drops(
        storage, [f"{GRIMHOLLOW}/Vexmoor Guild/{name}.zip" for name in _ARCHIVE_DROPS],
    )
    _suggest()
    assert "Vexmoor Guild" in _maker_names(), "with nothing confirmed it is a container"

    with Session(engine) as session:
        for row in session.exec(select(models.VocabularyMaker)).all():
            session.delete(row)
        session.commit()
    _decide({"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW})
    _suggest()
    assert "Vexmoor Guild" not in _maker_names()


def test_the_inside_rule_reads_the_full_path_in_a_scoped_run() -> None:
    """A run scoped to the maker's own folder still knows whose folder it is.

    Mutation: test the walk-relative path instead and the scope hides the maker.
    """
    storage = Path(db.STORAGE)
    _seed_managed_drops(
        storage, [f"{GRIMHOLLOW}/Vexmoor Guild/{name}.zip" for name in _ARCHIVE_DROPS],
    )
    _decide({"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW})
    with Session(engine) as session:
        vocabulary_service.suggest(session, scope=GRIMHOLLOW)
    assert "Vexmoor Guild" not in _maker_names()


def test_only_the_whole_folder_name_of_a_confirmed_maker_counts() -> None:
    """A folder that merely starts with a maker's name, or is only suggested, is not one.

    Mutation: match a prefix and the name inside `Grimhollow Forge Fans` is lost.
    """
    storage = Path(db.STORAGE)
    _seed_managed_drops(storage, [
        f"{GRIMHOLLOW} Fans/Vexmoor Guild/{name}.zip" for name in _ARCHIVE_DROPS
    ])
    _decide({"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW})
    _suggest()
    assert "Vexmoor Guild" in _maker_names()


def test_a_name_seen_outside_the_maker_too_is_still_proposed() -> None:
    """The rule refuses a PLACE, not a name: evidence elsewhere still counts."""
    storage = Path(db.STORAGE)
    _seed_managed_drops(storage, [
        *(f"{GRIMHOLLOW}/Vexmoor Guild/{name}.zip" for name in _ARCHIVE_DROPS),
        *(f"import/Vexmoor Guild/{name}.zip" for name in _DROP_ARCHIVE_DROPS),
    ])
    _decide({"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW})
    _suggest()
    with Session(engine) as session:
        rows = vocabulary_service.list_rows(session)["makers"]
    row = next(row for row in rows if row["canonical_name"] == "Vexmoor Guild")
    assert all(GRIMHOLLOW not in item["where"] for item in row["evidence"]), row["evidence"]


def test_a_document_does_not_make_a_new_maker_inside_a_confirmed_one() -> None:
    """Pinned choice: position outranks a document here; a nested maker is added by hand."""
    levels = [{"path": GRIMHOLLOW, "entries": [{"name": "Vexmoor Guild", "kind": "dir"}]}]
    statements = [
        {"name": "Vexmoor Guild", "where": f"{GRIMHOLLOW}/readme.txt", "kind": "handle", "admits": True},
    ]
    confirmed = proposal_engine.LibraryVocabulary(makers={"grimhollow forge": GRIMHOLLOW})
    documented = frozenset({"vexmoor guild"})

    def names(library: proposal_engine.LibraryVocabulary) -> set:
        found = proposal_engine.maker_vocabulary(
            levels, documented=documented, statements=statements, library=library,
        )
        return {record["canonical"] for record in found["suggestions"].values()}

    assert "Vexmoor Guild" in names(proposal_engine.EMPTY_VOCABULARY)
    assert "Vexmoor Guild" not in names(confirmed)
    explained = proposal_engine.explain_suggestion(
        "Vexmoor Guild", levels, documented=documented, statements=statements, library=confirmed,
    )
    assert explained["entries"][0]["inside_maker"] == GRIMHOLLOW


def test_the_rebuild_clears_a_stored_row_from_inside_a_confirmed_maker() -> None:
    """`suggest()` never withdraws such a row, so the rebuild is what shrinks the queue."""
    storage = Path(db.STORAGE)
    _seed_managed_drops(
        storage, [f"{GRIMHOLLOW}/Vexmoor Guild/{name}.zip" for name in _ARCHIVE_DROPS],
    )
    _suggest()
    _decide({"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW})
    _suggest()
    assert "Vexmoor Guild" in _maker_names()
    with Session(engine) as session:
        vocabulary_service.rebuild(session, _ctx(), actor="operator")
    assert "Vexmoor Guild" not in _maker_names()
