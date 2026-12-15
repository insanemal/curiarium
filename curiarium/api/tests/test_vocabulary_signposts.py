"""The signpost WIRE layer: a ranked, annotated queue that decides nothing.

The ranking is a HINT. `maker_vocabulary()`'s `candidates` is untouched - every
honest run is still reported there - and only `suggestions` is collapsed, ranked and
annotated, so the queue shows one row per NAME instead of one per overlapping token
run. Nothing here may move a file: `placement()` keeps reading `makers`/`candidates`
and never sees a score.

Every maker name below is INVENTED (`Grimhollow Forge`, `Grimhollow Terrain`,
`Kestrel Works`, `MOTH Studios`, `Studio Miniatures`, `Werkstatt`): a test that only
passed because of one operator's library would be teaching the engine that name.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import Session

import curator_cache
import db
import library_scan
import main
import models
import proposal_engine
import vocabulary_service
from db import engine
from migrations import run_migrations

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


@pytest.fixture()
def client(isolated):
    with TestClient(main.app) as test_client:
        yield test_client


def _headers(client: TestClient) -> dict:
    health = client.get("/health").json()
    if not health.get("auth_required"):
        return {}
    token = client.post(
        "/login", json={"username": "admin", "password": "super-secret"}
    ).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def _write_drops(root: Path, names: list[str]) -> None:
    """Seed drops on disk AND as the folder rows a scan leaves behind.

    `suggest()` reads CACHED FACTS since Mf-hjl5: the walk is rebuilt from the folder
    tree, the managed asset paths and the Curator's own measured rows, so a run lists
    no directory. These tests keep seeding the disk because the engine's own walk and
    the placement preview still read one; the rows make the same tree visible to the
    cached reader. No assertion here changes.
    """
    for name in names:
        folder = root / name
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")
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


def test_a_part_word_tail_never_becomes_the_suggested_name() -> None:
    """A mixed run is ranked down; the collapsed name is the maker, not the part.

    Honest about what is doing the work: `maker_tokens` never mined `supported rider`
    in the first place, because `MAKER_STOPWORDS` refuses the whole run - so the
    second tree below is a signpost-free assertion on purpose. What the signpost list
    really prevents here is the MIXED run: `Grimhollow Forge - Dragon Rider` mines
    `dragon rider` and `forge dragon rider` as well, and those must not become the
    proposed name. `candidates` still reports them; `suggestions` does not.

    Mutation: propose every candidate and the queue says `dragon rider`, a piece of a
    set, is a company.
    """
    root = Path(db.STORAGE)
    _write_drops(root, [f"Grimhollow Forge - Dragon Rider {index}" for index in (1, 2, 3)])
    levels = proposal_engine.scan_levels(str(root))
    walk = proposal_engine.maker_vocabulary(levels)
    assert "grimhollow forge" in walk["suggestions"]
    assert not [key for key in walk["suggestions"] if "rider" in key]

    second = root.parent / "second_storage"
    _write_drops(second, [f"Grimhollow - Supported Rider {index}" for index in (1, 2, 3)])
    second_walk = proposal_engine.maker_vocabulary(
        proposal_engine.scan_levels(str(second))
    )
    assert not [
        key for key in second_walk["suggestions"]
        if "rider" in key or "supported" in key
    ]


def test_a_documented_maker_is_decided_by_document_not_by_signpost() -> None:
    """A document decides; a signpost only ranks.

    With `documented=` naming the run, `grimhollow ruins` is a `mined` maker even
    though the tree only shows three drops. Without it the same call leaves the name
    in `suggestions` at `tier == "tree"`, which names nothing.

    Mutation: let the score promote a run to `makers` and a signposted guess names a
    folder.
    """
    root = Path(db.STORAGE)
    _write_drops(root, [f"Grimhollow - Ruins {index}" for index in (1, 2, 3)])
    levels = proposal_engine.scan_levels(str(root))

    documented = proposal_engine.maker_vocabulary(
        levels, documented=frozenset({"grimhollow ruins"})
    )
    assert documented["makers"]["grimhollow ruins"]["source"] == "mined"

    guessed = proposal_engine.maker_vocabulary(levels)
    assert "grimhollow ruins" not in guessed["makers"]
    assert guessed["suggestions"]["grimhollow ruins"]["tier"] == "tree"


def test_the_queue_sends_the_annotation_parts(client: TestClient) -> None:
    """A row carries PARTS, not a sentence, and never a `signpost` evidence kind.

    `points` is the ranking number; `ends_with` names the company suffix and
    `part_words` the words that say "this is a piece of a set". The hint is a row
    FIELD: the closed evidence enum describes where a name was SEEN, and a hint is not
    a sighting.

    Mutation: invent a sixth evidence kind and every reader of the enum learns a word
    that means nothing about provenance.
    """
    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name="Kestrel Works",
            canonical_name="Kestrel Works",
            status="suggested",
            evidence_json="[]",
            witness_rows=3,
            aliases_json="[]",
        ))
        session.add(models.VocabularyMaker(
            name="Grimhollow Terrain",
            canonical_name="Grimhollow Terrain",
            status="suggested",
            evidence_json="[]",
            witness_rows=3,
            aliases_json="[]",
        ))
        session.commit()

    response = client.get("/curator/vocabulary", headers=_headers(client))
    assert response.status_code == 200, response.text
    rows = {row["canonical_name"]: row for row in response.json()["makers"]}

    assert rows["Kestrel Works"]["signpost"]["ends_with"] == "works"
    assert rows["Kestrel Works"]["signpost"]["points"] == 2
    assert rows["Kestrel Works"]["signpost"]["part_words"] == []
    assert rows["Grimhollow Terrain"]["signpost"]["part_words"] == ["terrain"]
    assert rows["Grimhollow Terrain"]["signpost"]["points"] == -3

    for row in rows.values():
        assert all(entry["kind"] != "signpost" for entry in row["evidence"])


def test_the_synthetic_tree_collapses_eleven_runs_to_five_names(isolated: Path) -> None:
    """The measurement, as an executable gate rather than an anecdote.

    The tree: five drop families x three drops, under `Kestrel Vault/` -
    `Grimhollow Forge - Dragon Rider 1..3`, `Kestrel Works - Lantern 1..3`,
    `Grimhollow Terrain 1..3`, `MOTH Studios 1..3` and `Forge Dragon 1..3`.
    Eleven overlapping runs go in; five names come out, and the ORDER is the ranking:
    `Grimhollow Forge`/`Kestrel Works`/`MOTH Studios` at +2 on a suffix,
    `Forge Dragon` at +1 because its signpost only STARTS the run, and
    `Grimhollow Terrain` at -3 because it ends in a part word.

    The parent is an INVENTED name: the queue refuses a maker from inside an app-owned
    area (`MAKER_APP_OWNED`) or the legacy bucket (`MAKER_LEGACY_APP_BUCKETS`), and an
    invented folder keeps this ranking test independent of that refusal.

    Mutation: propose `candidates` and the queue shows eleven rows for five names,
    four of which are substrings of the others.
    """
    _write_drops(isolated / "Kestrel Vault", [
        f"Grimhollow Forge - Dragon Rider {index}" for index in (1, 2, 3)
    ] + [
        f"Kestrel Works - Lantern {index}" for index in (1, 2, 3)
    ] + [
        f"Grimhollow Terrain {index}" for index in (1, 2, 3)
    ] + [
        f"MOTH Studios {index}" for index in (1, 2, 3)
    ] + [
        f"Forge Dragon {index}" for index in (1, 2, 3)
    ])
    levels = proposal_engine.scan_levels(str(isolated))
    walk = proposal_engine.maker_vocabulary(levels)

    assert sorted(walk["candidates"]) == [
        "dragon rider", "forge dragon", "forge dragon rider", "grimhollow forge",
        "grimhollow forge dragon", "grimhollow forge dragon rider", "grimhollow terrain",
        "kestrel works", "kestrel works lantern", "moth studios", "works lantern",
    ]
    assert list(walk["suggestions"]) == [
        "grimhollow forge", "kestrel works", "moth studios", "forge dragon",
        "grimhollow terrain",
    ]


def test_a_category_run_is_still_a_candidate_and_a_container(isolated: Path) -> None:
    """`Studio Miniatures` is a category, never proposed, and still a container.

    The container half of the vocabulary (`_container_half`) reads `makers` and
    `candidates`; `suggestions` is not part of `placement()`, so adding or dropping
    it must not move a row. The real `placement()` comparison is used rather than a
    private helper because the invariant is "the ranking never moves a row".
    """
    _write_drops(isolated, [f"Studio Miniatures - Bust {index}" for index in (1, 2, 3)])
    levels = proposal_engine.scan_levels(str(isolated))
    walk = proposal_engine.maker_vocabulary(levels)

    assert "studio miniatures" in walk["candidates"]
    assert "studio miniatures" not in walk["suggestions"]

    folder = isolated / "Studio Miniatures - Bust 1"
    facts = proposal_engine.measure(
        str(folder), folder.name, library=proposal_engine.EMPTY_VOCABULARY
    )
    with_suggestions = proposal_engine.placement(facts, levels=levels, walk_vocabulary=walk)
    without = proposal_engine.placement(
        facts,
        levels=levels,
        walk_vocabulary={key: value for key, value in walk.items() if key != "suggestions"},
    )
    assert with_suggestions == without
    assert (with_suggestions["rule"], with_suggestions["parent"]) == (
        without["rule"], without["parent"],
    )


def test_the_hint_is_a_row_field_not_an_evidence_kind(client: TestClient) -> None:
    """Every served row carries `signpost`, and every evidence `kind` stays closed.

    Mutation: let the annotation leak into `evidence` and the provenance enum stops
    meaning "where a name was seen".
    """
    root = Path(db.STORAGE)
    _write_drops(root, [f"Grimhollow Forge - Dragon Rider {index}" for index in (1, 2, 3)])
    with Session(engine) as session:
        vocabulary_service.suggest(session, scope="")

    body = client.get("/curator/vocabulary", headers=_headers(client)).json()
    rows = [*body["makers"], *body["systems"]]
    assert rows, "the tree demonstrates a suggestion"
    for row in rows:
        assert "signpost" in row
        assert all(
            entry["kind"] in {"document", "folder", "handle", "name", "operator"}
            for entry in row["evidence"]
        )
