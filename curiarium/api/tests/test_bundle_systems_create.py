"""The catalogue SYSTEM write a confirmed bundle creates (`Mf-e2ro`, layer 2 of 4).

Layer 1 shipped the storage/API half: `curiarium/api/systems.py` owns the
canonicaliser, `Project.systems_json` holds the multi-valued fact, and
`GET /systems` serves the vocabulary. This file pins the APPROVAL write - the
moment the Curator's proposal becomes a column - at both ends of the workflow the
review actually uses:

* **the plan** (`POST /operations/plan`, workflow `create-project`) validates
  `bundle.systems` as a request, and `metadata: {"systems": ...}` stays a
  REFUSAL: `METADATA_FIELDS` is the five scalar provenance strings, and a system
  is multi-valued, so it can never be a metadata key;
* **the write** stores exactly what was accepted - canonicalised ONCE through
  `systems.canonicalise_systems` - on the project row, in the SAME commit as the
  project, which is what makes the existing undo remove both.

The three answers the door can give are all here:

* GUIDED, systems present - exactly what was accepted (`Kestrelgrid` -> the
  vocabulary's `Kestrel Grid`);
* GUIDED, systems absent - nothing at all (`[]`), even when the detection row DID
  suggest one, because a suggestion is not an accept;
* AUTO - only the claims the ENGINE calls `high`; a medium folder-name claim is
  the guided panel's job, so an auto create writes nothing on medium evidence.

Harness: the idioms `tests/test_create_project_bundle_plan.py` and
`tests/test_extract_workflow.py` establish - one migrated database, a temp storage
root the bundle detector and the scanner share, auth off, and one clean truncation
per test because there is no shared conftest in this suite.
"""

import json
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, delete, select

import asset_file_service
import asset_service
import auth
import bundle_service
import db
import library_scan
import main
import operations_runner
import proposal_engine
import systems
import vocabulary_service
from db import engine
from migrations import run_migrations
from models import (
    Asset,
    AssetFile,
    Folder,
    Operation,
    OperationLock,
    OperationStep,
    Project,
    ProjectAsset,
    VocabularyMaker,
    VocabularySystem,
)

# One clean product: three models at its own root and ONE document there carrying a
# high-confidence creator, so the row is a documented `one-project` at HIGH and AUTO
# is allowed. The folder NAME names `Kestrel Grid` (a medium claim) while the document
# names `Gloam Span` (a high one) - which is exactly the ladder the auto write must
# honour, and the pack below asserts it does.
KEY = "import/Kestrel Grid Widget"
DOCUMENT = f"{KEY}/manual.txt"
MODELS = tuple(f"{KEY}/model{index}.stl" for index in range(3))
MANUAL = (
    "Widget\n"
    "Created by Thingiverse user somebody\n"
    "Licensed under CC BY-NC\n"
    "Works with Gloam Span terrain\n"
)
# The folder's own word, which the evidence records at `medium` and the auto write
# must therefore refuse.
FOLDER_SYSTEM = "Kestrel Grid"
# The document's word, which outranks it at `high`.
DOCUMENT_SYSTEM = "Gloam Span"

# A second product with NO system evidence at all: the auto create with nothing to
# say writes `[]` rather than a guess.
SILENT_KEY = "import/Plain Widget"
SILENT_MODELS = tuple(f"{SILENT_KEY}/part{index}.stl" for index in range(3))
SILENT_MANUAL = "Plain part\nCreated by Thingiverse user somebody2\nLicensed under CC BY-NC\n"

# A third product whose ONLY system evidence is its own folder name, which the walk
# records at `medium`. The row is still a documented `one-project` at HIGH (the manual
# carries the creator), so AUTO is allowed - and it must still write nothing, because
# the band that named the system is not the band AUTO is allowed to act on. Without
# this fixture the `confidence == "high"` filter in `_systems_write` is unreachable:
# a resolved fact already holds only the winning band, so the filter's real job is
# refusing a MEDIUM-ONLY folder name.
MEDIUM_KEY = "import/Gloam Span Widget"
MEDIUM_MODELS = tuple(f"{MEDIUM_KEY}/part{index}.stl" for index in range(3))
MEDIUM_SYSTEM = "Gloam Span"

# A fourth product whose ONLY system evidence is a FILE NAME (`Mf-e2ro` fix-forward:
# entry names are the LOW band). The folder is called nothing in particular and the
# manual names no system, so the low band is the only claim - and AUTO, which writes
# only `high`, must therefore write nothing while the row still SUGGESTS it.
ENTRY_KEY = "import/Colonnade Widget"
ENTRY_MODELS = tuple(f"{ENTRY_KEY}/Kestrel Grid tile{index}.stl" for index in range(3))
ENTRY_SYSTEM = "Kestrel Grid"
ENTRY_WHERE = ENTRY_MODELS[0].rsplit("/", 1)[-1]

# The two catalogue systems THIS library confirms. The engine ships none (`Mf-im8f`),
# so the create path folds through the operator's rows only after the operator has
# added them - and the alias spelling is what proves the fold runs at all.
CONFIRMED_SYSTEMS = (
    ("Kestrel Grid", ["Kestrelgrid"]),
    ("Gloam Span", []),
)


# --- harness -----------------------------------------------------------------


def truncate() -> None:
    """An empty ledger and an empty library: the test that reads a row made it."""
    with Session(engine) as session:
        session.exec(delete(OperationStep))
        session.exec(delete(OperationLock))
        session.exec(delete(Operation))
        session.exec(delete(ProjectAsset))
        session.exec(delete(Project))
        session.exec(delete(VocabularySystem))
        session.exec(delete(VocabularyMaker))
        session.exec(delete(AssetFile))
        session.exec(delete(Asset))
        session.exec(delete(Folder))
        session.commit()
    vocabulary_service.invalidate_current()


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """A temp storage root every path-bound module agrees on, and a clean ledger."""
    storage = tmp_path / "storage"
    (storage / "thumbs").mkdir(parents=True)
    for module, attribute, value in (
        (db, "STORAGE", storage),
        (db, "THUMBS", storage / "thumbs"),
        (main, "THUMBS", storage / "thumbs"),
        (library_scan, "STORAGE", storage),
        (asset_service, "STORAGE", storage),
        (asset_service, "THUMBS", storage / "thumbs"),
        (asset_file_service, "STORAGE", storage),
        (bundle_service, "STORAGE", storage),
    ):
        monkeypatch.setattr(module, attribute, value)
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    run_migrations(engine)
    truncate()
    yield storage
    operations_runner.wait_idle(timeout=15)
    truncate()


@pytest.fixture()
def client() -> TestClient:
    with TestClient(main.app) as test_client:
        yield test_client


def confirm_systems(client: TestClient) -> None:
    """Add this library's two systems, as the operator does.

    `POST /curator/vocabulary/decision` with `action=add` is the create path's own
    input: a confirmed row is what `vocabulary_service.load()` folds through, so a
    fresh install (no rows) folds nothing and this test would not describe the app.
    """
    for canonical_name, aliases in CONFIRMED_SYSTEMS:
        response = client.post("/curator/vocabulary/decision", json={
            "action": "add", "kind": "system",
            "canonical_name": canonical_name, "aliases": aliases,
        })
        assert response.status_code == 200, response.text


@pytest.fixture()
def pack(isolated_storage: Path, client: TestClient) -> Path:
    """Both products on disk, registered exactly as a scan registers them."""
    tree = {path: b"solid\n" for path in MODELS}
    tree.update({path: b"solid\n" for path in SILENT_MODELS})
    tree.update({path: b"solid\n" for path in MEDIUM_MODELS})
    tree.update({path: b"solid\n" for path in ENTRY_MODELS})
    tree[DOCUMENT] = MANUAL.encode("utf-8")
    tree[f"{SILENT_KEY}/manual.txt"] = SILENT_MANUAL.encode("utf-8")
    tree[f"{MEDIUM_KEY}/manual.txt"] = SILENT_MANUAL.encode("utf-8")
    tree[f"{ENTRY_KEY}/manual.txt"] = SILENT_MANUAL.encode("utf-8")
    for relative, body in tree.items():
        path = isolated_storage / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors
    confirm_systems(client)
    return isolated_storage


def plan_of(client: TestClient, params: dict, target: str = KEY):
    return client.post(
        "/operations/plan",
        json={"workflow": "create-project", "target": target, "params": params},
    )


def reviewed(client: TestClient, params: dict, target: str = KEY) -> dict:
    response = plan_of(client, params, target)
    assert response.status_code == 200, response.text
    return response.json()


def run_to_completion() -> None:
    operations_runner.dispatch_once()
    operations_runner.wait_idle(timeout=30)


def run_plan(client: TestClient, plan: dict) -> dict:
    """Submit the plan the server issued, run it, and hand back the finished operation."""
    response = client.post(
        "/operations", json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex}
    )
    assert response.status_code == 202, response.text
    run_to_completion()
    read = client.get(f"/operations/{response.json()['id']}")
    assert read.status_code == 200, read.text
    body = read.json()
    assert body["status"] == "done", body
    return body


def projects() -> list:
    with Session(engine) as session:
        return list(session.exec(select(Project)))


def only_project() -> Project:
    rows = projects()
    assert len(rows) == 1, f"exactly one project must exist, found {[row.name for row in rows]}"
    return rows[0]


def stored_systems() -> list:
    """The project's systems, read through the READ path the API serves them with."""
    return systems.systems_from_json(only_project().systems_json)


def detect_row(key: str = KEY) -> dict:
    """The detection row the report would serve for `key`, from the same walk."""
    row = bundle_service.row_for_key(key)
    assert row is not None, f"no detection row for {key!r}"
    return row


# --- (a) `systems` is not a metadata key ------------------------------------


def test_systems_sent_as_a_metadata_key_is_refused_naming_the_unknown_field(
    client: TestClient, pack: Path
) -> None:
    """`metadata: {"systems": [...]}` is a 409 that NAMES the field it cannot take.

    `METADATA_FIELDS` is the five scalar provenance strings, and a system is
    multi-valued with its own column, so accepting it here would be a second,
    differently-canonicalised write path - and `metadata` is a map of `str -> str`,
    which a list cannot even be.

    Mutation: add `"systems"` to `METADATA_FIELDS` and this refusal becomes a write
    that stores a PYTHON LIST's repr where a system name belongs.
    """
    response = plan_of(
        client,
        {"name": "Widget", "bundle": {"shape": "one-project", "metadata": {"systems": ["Kestrel Grid"]}}},
    )

    assert response.status_code == 409, response.text
    assert "unknown metadata field" in response.json()["detail"]
    assert "systems" in response.json()["detail"]
    assert projects() == [], "a refused plan writes no project"


# --- (b) the param surface type-checks the list ----------------------------


def test_a_bare_string_systems_value_is_a_400(client: TestClient, pack: Path) -> None:
    """A string is iterable, so writing it through would store one system per CHARACTER.

    `_bundle_item_params` is where `params` stops being opaque JSON, and this is the
    same guard `exclude_groups` has for the same reason.

    Mutation: drop the isinstance check and `"Kestrel Grid"` becomes
    `("K", "e", "s", "t", "r", "e", "l", " ", "G", "r", "i", "d")` on the project
    row - twelve systems, none of them a system.
    """
    response = plan_of(client, {"bundle": {"shape": "one-project", "systems": "Kestrel Grid"}})

    assert response.status_code == 400, response.text
    assert "systems" in response.json()["detail"]
    assert projects() == []


def test_a_non_string_element_in_the_systems_list_is_a_400(
    client: TestClient, pack: Path
) -> None:
    """Every element must be a name, so a number is a malformed request, not a 500."""
    response = plan_of(
        client, {"bundle": {"shape": "one-project", "systems": ["Kestrel Grid", 7]}}
    )

    assert response.status_code == 400, response.text
    assert "systems" in response.json()["detail"]
    assert projects() == []


# --- (c) the three write answers -------------------------------------------


def test_a_guided_accept_writes_exactly_what_was_accepted_canonicalised_once(
    client: TestClient, pack: Path
) -> None:
    """`Kestrelgrid`/`gloam span` land as `Kestrel Grid`/`Gloam Span`, in the create's commit.

    The canonicalisation happens ONCE, in `systems.canonicalise_systems`, and the
    stored value IS the vocabulary's spelling - so two spellings of one system can
    never accumulate as two entries. Nothing else in the library carries the value:
    the systems are the project COLUMN, not a second row nobody would undo.

    Mutation: store the accepted strings verbatim and `Kestrelgrid` becomes a second
    system the catalogue has never heard of, which `GET /systems` cannot explain.
    """
    plan = reviewed(
        client,
        {"name": "Widget", "bundle": {"shape": "one-project", "systems": ["Kestrelgrid", "gloam span"]}},
    )
    run_plan(client, plan)

    project = only_project()
    assert systems.systems_from_json(project.systems_json) == ["Kestrel Grid", "Gloam Span"]
    # ... and there is no other row carrying it: exactly one Project exists, and its
    # column is the only place a created systems value can live.
    assert project.systems_json == json.dumps(["Kestrel Grid", "Gloam Span"])


def test_a_guided_create_that_accepted_no_systems_writes_none_even_when_one_was_suggested(
    client: TestClient, pack: Path
) -> None:
    """A suggestion is not an accept: `auto=False` with no `systems` writes `[]`.

    The detection row DID propose `Gloam Span` here, and that is the whole point - the
    proposal is the guided panel's input, and only the operator's answer is a write.

    Mutation: fall back to `facts.systems` when `item.systems` is absent and every
    guided create silently stores whatever the engine guessed.
    """
    assert [entry["value"] for entry in detect_row()["systems_suggestions"]] == [DOCUMENT_SYSTEM]

    plan = reviewed(client, {"name": "Widget", "bundle": {"shape": "one-project"}})
    run_plan(client, plan)

    assert only_project().systems_json == "[]"


def test_an_auto_create_writes_only_the_high_confidence_system(
    client: TestClient, pack: Path
) -> None:
    """AUTO writes the document's `high` claim and refuses the folder's `medium` one.

    The pack is built so both exist for the SAME candidate: the folder is named
    `Kestrel Grid Widget` (a `medium` claim - a maker folder can carry the word without
    its contents being that system) and its manual says `Gloam Span` (a `high` claim).
    `_resolve_systems` already drops the lower band, and `_systems_write`'s auto branch
    filters on `high` a second time, so the folder's word cannot arrive by accident.

    Mutation: drop the `confidence == "high"` filter from `_systems_write` and an auto
    create stores a system the documents never named, unattended.
    """
    # The medium claim is real evidence, recorded from the folder's own name; the
    # resolved fact keeps only the winning band, which is why it is asserted through
    # the term matcher rather than through `facts.systems`.
    library, _tunables = vocabulary_service.current()
    assert proposal_engine._systems_in_text(
        KEY.rsplit("/", 1)[-1], library=library
    ) == [FOLDER_SYSTEM]
    assert [entry["value"] for entry in detect_row()["systems_suggestions"]] == [DOCUMENT_SYSTEM]

    plan = reviewed(client, {"name": "Widget", "bundle": {"auto": True}})
    run_plan(client, plan)

    assert systems.systems_from_json(only_project().systems_json) == [DOCUMENT_SYSTEM]


def test_an_auto_create_with_no_system_evidence_writes_none(
    client: TestClient, pack: Path
) -> None:
    """No evidence is `[]`, not a guess: silence is the honest answer, auto or not."""
    plan = reviewed(client, {"bundle": {"auto": True}}, target=SILENT_KEY)
    run_plan(client, plan)

    assert only_project().systems_json == "[]"


def test_an_auto_create_writes_nothing_when_only_the_folder_name_names_a_system(
    client: TestClient, pack: Path
) -> None:
    """A `medium` folder-name claim alone never reaches the column through AUTO.

    The folder is called `Gloam Span Widget`, and that is the ONLY place the system is
    named - the manual says nothing about one. The row is still HIGH (the manual
    documents the product), so AUTO is allowed to run; what it may not do is write a
    system the evidence only states at `medium`.

    This is the case the `confidence == "high"` filter in `_systems_write` exists for:
    a resolved `facts.systems` already holds only the winning band, so the filter is
    the ONLY thing standing between a maker folder's word and an unattended write.

    Mutation: drop the `confidence == "high"` filter from `_systems_write` and this
    test reds with `['Gloam Span']` where it demands `[]`.
    """
    row = detect_row(MEDIUM_KEY)
    assert row["confidence"] == "high", "the auto gate must actually be open here"
    assert row["systems_suggestions"] == [
        {"field": "systems", "value": MEDIUM_SYSTEM, "where": MEDIUM_KEY.rsplit("/", 1)[-1],
         "confidence": "medium"}
    ], "the only evidence is the folder's word, at medium"

    plan = reviewed(client, {"bundle": {"auto": True}}, target=MEDIUM_KEY)
    run_plan(client, plan)

    assert only_project().systems_json == "[]"


def test_an_auto_create_writes_nothing_when_only_an_entry_name_names_a_system(
    client: TestClient, pack: Path
) -> None:
    """A `low` entry-name claim alone never reaches the column through AUTO.

    The folder is called `Colonnade Widget` and its manual names no system; the ONLY
    place the system is named is the model filenames (`Kestrel Grid tile*.stl`), which
    the walk mines at `low` (a pack's filenames can name the system, but plenty of
    files merely live inside one). The row is still HIGH (the manual documents the
    product), so AUTO is allowed to run - and it must not write a claim the evidence
    only states at `low`.

    Mutation: drop `entry.get("confidence") == "high"` from `bundle_service._systems_write`
    and this test reds with `['Kestrel Grid']` where it demands `[]`.
    """
    row = detect_row(ENTRY_KEY)
    assert row["confidence"] == "high", "the auto gate must actually be open here"
    assert row["systems_suggestions"] == [
        {"field": "systems", "value": ENTRY_SYSTEM, "where": ENTRY_WHERE,
         "confidence": "low"}
    ], "the only evidence is a file name, at low"

    plan = reviewed(client, {"bundle": {"auto": True}}, target=ENTRY_KEY)
    run_plan(client, plan)

    assert only_project().systems_json == "[]"


# --- (d) undo takes the project and its systems together -------------------


def test_undo_removes_the_project_and_therefore_its_systems(
    client: TestClient, pack: Path
) -> None:
    """A systems write is a CREATE field, so there is no second write to undo.

    The project row and its `systems_json` land in ONE commit inside
    `project_create_service._insert`, so the operation's existing undo - which deletes
    the project - is the whole undo. Nothing is left holding the systems, and nothing
    has to be deleted twice.

    Mutation: write the systems in a second transaction (or a second table) and this
    undo leaves the catalogue claim behind on a project that no longer exists.
    """
    plan = reviewed(
        client,
        {"name": "Widget", "bundle": {"shape": "one-project", "systems": ["Kestrel Grid"]}},
    )
    operation = run_plan(client, plan)
    assert only_project().systems_json == json.dumps(["Kestrel Grid"])

    undone = client.post(f"/operations/{operation['id']}/undo")
    assert undone.status_code == 200, undone.text
    assert undone.json()["undone"] is True

    assert projects() == [], "the undo removed the project, and its systems went with it"


# --- (e) the suggestion and the write speak one vocabulary ------------------


def test_the_suggestion_that_was_accepted_is_the_value_that_was_stored(
    client: TestClient, pack: Path
) -> None:
    """The row's `systems_suggestions` value round-trips through the write unchanged.

    The guided panel sends the suggestion it showed, and the stored value has to be
    that same canonical spelling - otherwise "I accepted what the review proposed"
    would be false for the one field the review is most careful about.

    Mutation: canonicalise the suggestion on the way OUT (or the accepted value on the
    way IN) with a different table and the row and the project disagree about one
    system's spelling, which is the bug `systems.py` exists to make impossible.
    """
    suggestion = detect_row()["systems_suggestions"][0]
    assert suggestion["field"] == "systems"
    assert suggestion["confidence"] == "high"

    plan = reviewed(
        client,
        {"name": "Widget", "bundle": {"shape": "one-project", "systems": [suggestion["value"]]}},
    )
    operation = run_plan(client, plan)

    assert systems.systems_from_json(only_project().systems_json) == [suggestion["value"]]
    create_step = next(step for step in operation["steps"] if step["op"] == "create-project")
    assert create_step["result"]["created"] is True
