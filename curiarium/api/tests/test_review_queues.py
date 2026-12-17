"""The two Review queues: `GET /projects/placement` and `GET /projects/adoptions` (Mf-jj3f).

The Review destination gains two READ-ONLY lists, and each one is the SAME answer a
planner gives, read off the wire rather than re-derived by the browser:

* `GET /projects/placement` serves the rows placement would MOVE, plus the rows
  blocked only by an unconfirmed maker. An in-place row, a not-candidate row, a
  never-measured row, an unreadable row and an `undecided` decision are NOT rows;
  they are counts. `?project=<id>` answers that project's OWN root alone instead of the
  whole library - a subfolder with a cached move never appears there - and a marker
  that names no walkable root answers an empty queue with no
  placement read at all.
* `GET /projects/adoptions` serves the adopt census: one row per project whose
  adopt plan would add files, with the count `POST /operations/plan
  {"workflow":"adopt","target":<id>}` answers as `review.members`.

Both are reads an operator can open on a library of any size, so the statement and
disk budgets are pinned here as hard as the shapes: the statement count is
independent of how many projects and cached rows the library holds, neither route
walks or scans the directory tree, the adopt census touches no `os.stat`/
`os.path.isfile` at all, and placement's only stat is the pre-existing engine probe
that runs once per DECIDED cached row. Neither read writes a row.

Acceptance criteria mapped to tests:

* AC-1 - `test_a_movable_row_carries_its_proposal_and_an_in_place_row_is_not_a_queue_row`,
  `test_the_project_scoped_read_answers_only_that_root`,
  `test_the_scoped_read_does_not_offer_a_movable_subfolder_of_an_in_place_root`.
* AC-2 - `test_explicit_paths_drive_the_same_relocate_plan`.
* AC-3 - `test_an_unconfirmed_maker_blocks_the_row_and_the_plan_refuses_it`,
  `test_an_undecided_row_is_not_offered_and_the_plan_refuses_it`.
* AC-4 - `test_the_adoption_row_count_is_the_adopt_plan_members`.
* AC-5 - `test_the_two_reads_cost_the_pinned_statements_at_any_library_size`,
  `test_both_reads_answer_without_walking_the_library`,
  `test_adoptions_never_stats_a_file_and_placement_stats_once_per_decided_row`,
  `test_the_two_reads_write_no_row`.
* AC-8 (API half) - `test_the_empty_cache_and_the_never_measured_cache_are_different_answers`.
* the shared helpers - `test_the_placement_helpers_are_one_rule`.

Harness: the same idioms as `tests/test_placement_review_states.py` (cached
`curator_measure` rows planted exactly as a pass writes them) and
`tests/test_projects_api.py` (a temp storage root, projects, markers, assets, and
the `statements_for` recorder). Auth is ON for every test in this file: the
statement pins are break-glass-admin numbers (the published sample credentials cost
ONE auth statement because that session has no user row), which is also why the
fixture leaves the users table empty.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Callable, Optional
from uuid import uuid4

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from sqlalchemy import event, text
from sqlmodel import Session, delete, select

import accounts
import bundle_service
import curator_cache
import db
import library_scan
import login_throttle as login_throttle_module
import main
import operations_runner
import placement_service
import proposal_engine
import settings_service
from db import engine
from migrations import run_migrations
from models import (
    Asset,
    AssetFile,
    Folder,
    MoveLedger,
    Operation,
    OperationLock,
    OperationStep,
    Project,
    ProjectAsset,
    User,
    UserSession,
)

BREAK_GLASS = {"username": "admin", "password": "super-secret"}
VIEWER_USERNAME = "queue-viewer"
VIEWER_PASSWORD = "viewer-password-1"
STAMP = "2026-01-01T00:00:00+00:00"
STL_BYTES = b"solid cube\nendsolid cube\n"

# The default configured import area, which is what the response's `import_area`
# field names when no test has moved it.
IMPORT_AREA = "import"

# The cached placement world every queue test reads. Four DECIDED rows (two movable,
# one in place, one blocked by an unconfirmed maker) and three facts-less ones.
MOVABLE_IMPORT = "import/Alpha Thing"
MOVABLE_OUTSIDE = "Maker Folder/Beta Thing"
IN_PLACE = "Loose Top Level"
BLOCKED = "Archvillain Games - Fitting"
BLOCKED_MAKER = "Archvillain Games"
NEVER_MEASURED = "import/Half Census"
NOT_CANDIDATE = "import/Kit/grip-5461913"
ARCHIVE = "import/Vault.zip"

# A cached row the engine decides as `undecided` (its provenance names two
# providers, so the `site` rule refuses to pick a site folder): the plan refuses it
# before it looks at in-place or the unconfirmed-maker blocker, so the queue must
# never offer it a move door.
UNDECIDED = "Maker Folder/Undecided Site Thing"

# A folder INSIDE an in-place root that has a cached move of its own: the project
# page answers the root alone, so this subfolder is never offered there.
SUBFOLDER = f"{IN_PLACE}/Boxed Sub"

# `rows` is sorted by path ascending, so this is the order the whole-library read
# must answer. The archive row is a non-candidate; the in-place row is a count.
QUEUE_ROWS = (BLOCKED, MOVABLE_OUTSIDE, MOVABLE_IMPORT)

# The adopt census fixture: one project root exercising every member rule.
ADOPT_ROOT = "Maker Folder/Adopt Root"
ADOPT_SKIPPED_GROUP = "Skipped"
ADOPT_OWN_PROJECT_GROUP = "OwnGroup"
ADOPT_HELD = f"{ADOPT_ROOT}/Kept/held.stl"
ADOPT_OTHER = f"{ADOPT_ROOT}/Kept/other.stl"
ADOPT_GONE = f"{ADOPT_ROOT}/Kept/gone.stl"
ADOPT_SKIPPED = f"{ADOPT_ROOT}/{ADOPT_SKIPPED_GROUP}/four.stl"
ADOPT_OWN_GROUP = f"{ADOPT_ROOT}/{ADOPT_OWN_PROJECT_GROUP}/five.stl"
ADOPTABLE = (
    f"{ADOPT_ROOT}/Kept/one.stl",
    f"{ADOPT_ROOT}/Kept/three.stl",
    f"{ADOPT_ROOT}/Kept/two.stl",
)
ADOPT_FILES = ADOPTABLE + (ADOPT_HELD, ADOPT_OTHER, ADOPT_GONE, ADOPT_SKIPPED, ADOPT_OWN_GROUP)

# A zip-identity marker: an identity `key` with a `source` and no `rel_dir`, so
# `bundle_drift.walk_root` answers None and there is no folder to read at all.
IDENTITY_MARKER = {"key": "zip-identity-0001", "source": "printables"}


# --- harness -----------------------------------------------------------------


def truncate_everything() -> None:
    """An empty ledger, library, vocabulary and account table, so one test answers no other.

    The users table is emptied on purpose: the published break-glass credentials are
    only accepted while no real account exists, and they are what keeps the auth
    lookup at ONE statement.
    """
    with Session(engine) as session:
        for model in (
            OperationStep,
            OperationLock,
            Operation,
            MoveLedger,
            ProjectAsset,
            Project,
            AssetFile,
            Asset,
            Folder,
        ):
            session.exec(delete(model))
        session.execute(delete(UserSession))
        session.execute(delete(User))
        for table in ("system", "maker", "curator_measure"):
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()


@pytest.fixture()
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A temp storage root in place of the real library."""
    root = tmp_path / "storage"
    (root / "thumbs").mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(db, "STORAGE", root)
    monkeypatch.setattr(db, "THUMBS", root / "thumbs")
    monkeypatch.setattr(main, "THUMBS", root / "thumbs")
    for module in (library_scan, bundle_service):
        monkeypatch.setattr(module, "STORAGE", root)
    return root


@pytest.fixture(autouse=True)
def clean(storage: Path, monkeypatch: pytest.MonkeyPatch):
    """Migrations, an empty world, cheap password hashing and an unthrottled login."""
    run_migrations(engine)
    truncate_everything()
    monkeypatch.setattr(accounts, "hasher", PasswordHasher(time_cost=1, memory_cost=8, parallelism=1))
    login_throttle_module.limiter.reset()
    import_area_before = settings_service.get_import_area()
    operations_runner.set_step_guard(None)
    yield
    settings_service.set_import_area(import_area_before)
    operations_runner.set_step_guard(None)
    operations_runner.wait_idle(timeout=15)
    truncate_everything()
    login_throttle_module.limiter.reset()


@pytest.fixture()
def client() -> TestClient:
    with TestClient(main.app) as test_client:
        yield test_client


def login(client: TestClient, username: str = "admin", password: str = "super-secret") -> dict[str, str]:
    """A bearer header for one real login, break-glass admin by default."""
    response = client.post("/login", json={"username": username, "password": password})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['token']}"}


def statements_in(call: Callable[[], None]) -> list[str]:
    """Every SQL statement one call runs, in order, on ``before_cursor_execute``."""
    statements: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany) -> None:
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        call()
    finally:
        event.remove(engine, "before_cursor_execute", record)
    return statements


def statements_for(call: Callable[[], None]) -> int:
    """Every SQL statement one call runs, counted on ``before_cursor_execute``."""
    return len(statements_in(call))


def ok(response) -> dict:
    """A read this file pins at 200: anything else is the harness, not the assertion."""
    assert response.status_code == 200, response.text
    return response.json()


def write(root: Path, relative: str, body: bytes = STL_BYTES) -> Path:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)
    return path


def write_tree(root: Path, relative: str) -> None:
    """The on-disk folder a cached decision must have been measured from."""
    write(root, f"{relative}/model.stl")


def plant(path: str, *, reading: Optional[str] = None, facts: object = None, kind: str = "directory") -> None:
    """One cached decision exactly as a pass writes it, facts and all."""
    decision = {"kind": kind, "facts": facts, "options": []}
    if reading is not None:
        decision["reading"] = reading
    with Session(engine) as session:
        curator_cache.upsert_measure(session, path=path, decision_json=json.dumps(decision))
        session.commit()


def cache_folder(root: Path, relative: str, mutate: Optional[Callable[[object], None]] = None) -> None:
    """Measure one real folder and store the decision a pass would have stored."""
    facts = proposal_engine.measure(str(root / relative), relative)
    if mutate is not None:
        mutate(facts)
    plant(relative, reading="bundle", facts=curator_cache.facts_to_json(facts))


def with_disagreeing_providers() -> Callable[[object], None]:
    """Stamp the measured facts with provenance from two providers.

    The engine's `site` rule needs one provider to name a site folder; two disagree,
    so the row comes back `kind == "undecided"` (rule `site`, a non-empty `proposed`
    and `moves == 1` from outside the import area).
    """

    def mutate(facts: object) -> None:
        facts.provenance = {
            **(facts.provenance or {}),
            "candidates": [
                {
                    "url": "https://www.printables.com/model/1",
                    "provider": "printables",
                    "subject_id": "1",
                    "where": "model.stl",
                    "confidence": "high",
                },
                {
                    "url": "https://www.thingiverse.com/thing:2",
                    "provider": "thingiverse",
                    "subject_id": "2",
                    "where": "model.stl",
                    "confidence": "high",
                },
            ],
        }

    return mutate


def with_creator(maker: str) -> Callable[[object], None]:
    """Stamp the measured facts with a document creator - the unconfirmed-maker shape.

    The engine's `creator` rule names the maker from the row's own documents, which
    is a name nobody has confirmed in the library vocabulary: the decision proposes
    the row UNDER that name while the walk has not promoted it.
    """

    def mutate(facts: object) -> None:
        facts.metadata = {**(facts.metadata or {}), "creator": {"value": maker, "source": "document"}}

    return mutate


def marker_for(root: str, **extra: object) -> dict:
    """The marker `bundle_drift.walk_root` answers `root` for."""
    return {"key": root, "rel_dir": root, **extra}


def make_project(marker: Optional[dict], name: str) -> str:
    """One project row carrying `marker` (or no marker at all), and its id."""
    with Session(engine) as session:
        project = Project(
            name=name,
            metadata_json=json.dumps({"_bundle": marker}) if marker else "{}",
            created_at=STAMP,
            updated_at=STAMP,
        )
        session.add(project)
        session.commit()
        return project.id


def seed_placement_world(storage: Path) -> None:
    """The seven cached rows the queue tests read: two movable, in place, blocked, three facts-less."""
    for relative in (MOVABLE_IMPORT, MOVABLE_OUTSIDE, IN_PLACE, BLOCKED):
        write_tree(storage, relative)
    cache_folder(storage, MOVABLE_IMPORT)
    cache_folder(storage, MOVABLE_OUTSIDE)
    cache_folder(storage, IN_PLACE)
    cache_folder(storage, BLOCKED, mutate=with_creator(BLOCKED_MAKER))
    plant(NEVER_MEASURED, reading="truncated")
    plant(NOT_CANDIDATE, reading="member-of-bundle")
    plant(ARCHIVE, reading="archive-leave", kind="archive")


def seed_adopt_world(storage: Path) -> dict[str, str]:
    """One adoptable project root that exercises every rule the adopt census applies.

    (a) `ADOPT_SKIPPED` sits under a group the marker records as `included: false`;
    (b) `ADOPT_OWN_GROUP` is a first-level group that is already its own project;
    (c) the last scan flagged `ADOPT_GONE` missing;
    (d) `ADOPT_OTHER` is already a member of another project;
    (e) `ADOPT_HELD` is already a member of THIS project, so the plan subtracts it.
    What is left is the three files in `ADOPTABLE`.
    """
    for relative in ADOPT_FILES:
        write(storage, relative)
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors

    with Session(engine) as session:
        asset_ids = {
            asset.storage_path: asset.id
            for asset in session.exec(select(Asset))
            if asset.storage_path
        }
    assert set(ADOPT_FILES) <= set(asset_ids), "every seeded file must be a registered asset"

    with Session(engine) as session:
        missing = session.exec(select(Asset).where(Asset.storage_path == ADOPT_GONE)).one()
        missing.missing_since = STAMP
        session.add(missing)
        session.commit()

    project_id = make_project(
        marker_for(ADOPT_ROOT, groups=[{"name": ADOPT_SKIPPED_GROUP, "included": False}]),
        "Adopt Root Project",
    )
    own_group_id = make_project(
        marker_for(f"{ADOPT_ROOT}/{ADOPT_OWN_PROJECT_GROUP}"), "Own Group Project"
    )
    other_id = make_project(None, "Other Project")
    unreadable_id = make_project(IDENTITY_MARKER, "Zip Identity Project")

    with Session(engine) as session:
        session.add(ProjectAsset(project_id=project_id, asset_id=asset_ids[ADOPT_HELD], added_at=STAMP))
        session.add(ProjectAsset(project_id=other_id, asset_id=asset_ids[ADOPT_OTHER], added_at=STAMP))
        session.commit()

    return {
        "project_id": project_id,
        "own_group_id": own_group_id,
        "other_id": other_id,
        "unreadable_id": unreadable_id,
    }


# --- AC-1: what a queue row IS -----------------------------------------------


def test_a_movable_row_carries_its_proposal_and_an_in_place_row_is_not_a_queue_row(
    client: TestClient, storage: Path
) -> None:
    """AC-1. Mutation: listing every cached row, or an in-place row as a queue row.

    The rows are ONLY what placement would move plus what an unconfirmed maker
    blocks. `MOVABLE_IMPORT` moves out of the configured import area to the top
    level, `MOVABLE_OUTSIDE` moves to the top level from outside the area, and the
    in-place `IN_PLACE` row is absent from `rows` while still counted in
    `counts.in_place` and `counts.decided`. The three facts-less rows are counts
    only: never measured, and two not-candidates (a bundle member and an archive).
    """
    seed_placement_world(storage)
    headers = login(client)
    project_id = make_project(marker_for(MOVABLE_OUTSIDE), "Beta Thing")

    body = ok(client.get("/projects/placement", headers=headers))

    assert body["import_area"] == settings_service.get_import_area() == IMPORT_AREA
    assert [row["path"] for row in body["rows"]] == list(QUEUE_ROWS), "rows are sorted by path"
    assert IN_PLACE not in [row["path"] for row in body["rows"]]
    for absent in (NEVER_MEASURED, NOT_CANDIDATE, ARCHIVE):
        assert absent not in [row["path"] for row in body["rows"]]

    assert body["counts"] == {
        "moves": 2,
        "blocked": 1,
        "decided": 4,
        "in_place": 1,
        "never_measured": 1,
        "not_candidate": 2,
        "unreadable": 0,
    }

    movable = next(row for row in body["rows"] if row["path"] == MOVABLE_IMPORT)
    assert movable == {
        "path": MOVABLE_IMPORT,
        "name": "Alpha Thing",
        "project_id": None,
        "proposed": "Alpha Thing",
        "maker": None,
        "rule": "top-level",
        "import_area": True,
        "blocked": None,
    }

    outside = next(row for row in body["rows"] if row["path"] == MOVABLE_OUTSIDE)
    assert outside == {
        "path": MOVABLE_OUTSIDE,
        "name": "Beta Thing",
        "project_id": project_id,
        "proposed": "Beta Thing",
        "maker": None,
        "rule": "top-level",
        "import_area": False,
        "blocked": None,
    }


def test_the_project_scoped_read_answers_only_that_root(client: TestClient, storage: Path) -> None:
    """AC-1 (scoped). Mutation: answering the whole library for `?project=`.

    One project per shape: a movable root answers its one row, an in-place root
    answers NO row with `in_place` counted, a never-measured root answers no row
    with `never_measured` counted, and a root the cache has never heard of answers
    an empty queue. Two projects sharing one root name the lowest project id.
    """
    seed_placement_world(storage)
    headers = login(client)
    in_place_id = make_project(marker_for(IN_PLACE), "Loose Top Level Project")
    unmeasured_id = make_project(marker_for(NEVER_MEASURED), "Half Census Project")
    unknown_root_id = make_project(marker_for("Nowhere/Special"), "Nowhere Project")
    first_id = make_project(marker_for(MOVABLE_OUTSIDE), "Beta One")
    second_id = make_project(marker_for(MOVABLE_OUTSIDE), "Beta Two")

    whole = ok(client.get("/projects/placement", headers=headers))
    outside = next(row for row in whole["rows"] if row["path"] == MOVABLE_OUTSIDE)
    assert outside["project_id"] == min(first_id, second_id), "the lowest project id wins"

    scoped = ok(client.get(f"/projects/placement?project={first_id}", headers=headers))
    assert [row["path"] for row in scoped["rows"]] == [MOVABLE_OUTSIDE]
    assert scoped["rows"][0]["project_id"] == min(first_id, second_id)
    assert scoped["counts"] == {
        "moves": 1,
        "blocked": 0,
        "decided": 1,
        "in_place": 0,
        "never_measured": 0,
        "not_candidate": 0,
        "unreadable": 0,
    }

    in_place = ok(client.get(f"/projects/placement?project={in_place_id}", headers=headers))
    assert in_place["rows"] == [], "an in-place row is a count, never a queue row"
    assert in_place["counts"]["in_place"] == 1
    assert in_place["counts"]["decided"] == 1
    assert in_place["counts"]["moves"] == 0

    unmeasured = ok(client.get(f"/projects/placement?project={unmeasured_id}", headers=headers))
    assert unmeasured["rows"] == []
    assert unmeasured["counts"]["never_measured"] == 1
    assert unmeasured["counts"]["decided"] == 0

    unknown = ok(client.get(f"/projects/placement?project={unknown_root_id}", headers=headers))
    assert unknown["rows"] == []
    assert unknown["counts"]["moves"] == 0
    assert unknown["counts"]["decided"] == 0


def test_the_scoped_read_does_not_offer_a_movable_subfolder_of_an_in_place_root(
    client: TestClient, storage: Path
) -> None:
    """AC-1 (scoped). Mutation: deciding the whole library and filtering by root.

    `?project=<id>` answers THAT PROJECT'S OWN ROOT: a project whose root is already
    in place answers no row even though a folder under it has a cached move. The
    subfolder is still a whole-library queue row, because the relocate workflow can
    move it - it is the project page that must not offer it.
    """
    seed_placement_world(storage)
    write_tree(storage, SUBFOLDER)
    cache_folder(storage, SUBFOLDER)
    headers = login(client)
    project_id = make_project(marker_for(IN_PLACE), "Loose Top Level Project")

    whole = ok(client.get("/projects/placement", headers=headers))
    assert SUBFOLDER in [row["path"] for row in whole["rows"]]

    scoped = ok(client.get(f"/projects/placement?project={project_id}", headers=headers))
    assert scoped["rows"] == [], "the project page offers the root only, never a subfolder"
    assert scoped["counts"]["in_place"] == 1
    assert scoped["counts"]["decided"] == 1, "the subfolder is not decided for this read at all"
    assert scoped["counts"]["moves"] == 0


def test_the_import_area_field_is_the_configured_area(client: TestClient, storage: Path) -> None:
    """Mutation: spelling the field `"import"` instead of the effective library area.

    Mf-10ov made the import area a per-library setting, so the row's `import_area`
    flag and the response's own `import_area` name have to follow the configured
    value: the folder inside it is True and the one under the old default is not.
    """
    settings_service.set_import_area("Inbox")
    for relative in ("Inbox/Boxed Project", MOVABLE_IMPORT):
        write_tree(storage, relative)
        cache_folder(storage, relative)
    headers = login(client)

    body = ok(client.get("/projects/placement", headers=headers))

    assert body["import_area"] == "Inbox"
    rows = {row["path"]: row for row in body["rows"]}
    assert rows["Inbox/Boxed Project"]["import_area"] is True
    assert rows[MOVABLE_IMPORT]["import_area"] is False


# --- AC-2: the same workflow the queue's bulk action plans -------------------


def test_explicit_paths_drive_the_same_relocate_plan(client: TestClient, storage: Path) -> None:
    """AC-2. Mutation: a queue whose rows name moves the relocate plan cannot do.

    `params.paths` drives the existing relocate workflow: two named queue rows
    produce a two-move plan whose sources are exactly those paths, and each move's
    target is the `proposed` the queue served for that row.
    """
    seed_placement_world(storage)
    headers = login(client)
    first, second = MOVABLE_OUTSIDE, MOVABLE_IMPORT

    response = client.post(
        "/operations/plan",
        json={"workflow": "relocate", "target": "", "params": {"paths": [first, second]}},
        headers=headers,
    )
    assert response.status_code == 200, response.text
    review = response.json()["review"]

    assert [entry["source"] for entry in review["move_list"]] == [first, second]
    assert review["placement"]["moves"] == 2

    queue = ok(client.get("/projects/placement", headers=headers))
    proposed = {row["path"]: row["proposed"] for row in queue["rows"]}
    assert {entry["source"]: entry["target"] for entry in review["move_list"]} == {
        first: proposed[first],
        second: proposed[second],
    }


# --- AC-3: a row blocked only by an unconfirmed maker ------------------------


def test_an_unconfirmed_maker_blocks_the_row_and_the_plan_refuses_it(
    client: TestClient, storage: Path
) -> None:
    """AC-3. Mutation: calling a blocked row movable, or giving it a second sentence.

    `BLOCKED` proposes `Archvillain Games/Archvillain Games - Fitting` while the
    maker is only a suggestion, so it is a row with `blocked == {"maker", "href"}`
    and it is counted in `counts.blocked` and NOT in `counts.moves`. The shared
    helper the route reads (`placement_service.unconfirmed_maker_blocker`) answers
    the same dict, and the relocate plan refuses the same path with the same href -
    one rule, two readers.
    """
    seed_placement_world(storage)
    headers = login(client)

    body = ok(client.get("/projects/placement", headers=headers))
    blocked = next(row for row in body["rows"] if row["path"] == BLOCKED)
    assert blocked["blocked"] == {"maker": BLOCKED_MAKER, "href": "/review/vocabulary"}
    assert blocked["maker"] == BLOCKED_MAKER
    assert blocked["proposed"] == f"{BLOCKED_MAKER}/{BLOCKED}"
    assert blocked["import_area"] is False
    assert body["counts"]["blocked"] == 1
    assert body["counts"]["moves"] == 2, "a blocked row is never counted as a move"
    assert [row["path"] for row in body["rows"] if row["blocked"]] == [BLOCKED]

    with Session(engine) as session:
        answers = {
            path: placement_service.decide(session, path)
            for path in (BLOCKED, MOVABLE_IMPORT, MOVABLE_OUTSIDE, IN_PLACE)
        }
    assert placement_service.unconfirmed_maker_blocker(answers[BLOCKED]) == {
        "maker": BLOCKED_MAKER,
        "href": "/review/vocabulary",
    }
    for other in (MOVABLE_IMPORT, MOVABLE_OUTSIDE, IN_PLACE):
        assert placement_service.unconfirmed_maker_blocker(answers[other]) is None

    plan = client.post(
        "/operations/plan",
        json={"workflow": "relocate", "target": "", "params": {"paths": [BLOCKED]}},
        headers=headers,
    )
    assert plan.status_code == 200, plan.text
    review = plan.json()["review"]
    assert review["move_list"] == [], "the plan refuses a row blocked by an unconfirmed maker"
    assert review["placement"]["moves"] == 0
    assert review["placement"]["unconfirmed"][0]["href"] == "/review/vocabulary"
    assert review["placement"]["unconfirmed"][0]["name"] == BLOCKED_MAKER


def test_an_undecided_row_is_not_offered_and_the_plan_refuses_it(
    client: TestClient, storage: Path
) -> None:
    """AC-1/AC-3. Mutation: offering a move door for a row the plan refuses.

    `_plan_relocate` refuses a row whose cached decision is `undecided` BEFORE it
    looks at in-place or the unconfirmed-maker blocker, so the queue mirrors that
    order: the row is a `decided` count and nothing else - absent from `rows`, not in
    `counts.moves` and not in `counts.blocked` - and the plan over that path answers
    zero moves with the refusal in `review.excluded`.
    """
    seed_placement_world(storage)
    write_tree(storage, UNDECIDED)
    cache_folder(storage, UNDECIDED, mutate=with_disagreeing_providers())
    headers = login(client)

    with Session(engine) as session:
        answer = placement_service.decide(session, UNDECIDED)
    assert answer is not None
    assert (answer.decision or {}).get("kind") == "undecided"
    assert (answer.decision or {}).get("moves") == 1, "the row WOULD move but for the refusal"
    assert (answer.decision or {}).get("proposed")

    body = ok(client.get("/projects/placement", headers=headers))

    assert UNDECIDED not in [row["path"] for row in body["rows"]]
    assert body["counts"]["decided"] == 5, "an undecided row IS a decided count"
    assert body["counts"]["moves"] == 2, "an undecided row is never counted as a move"
    assert body["counts"]["blocked"] == 1, "nor as blocked"

    plan = client.post(
        "/operations/plan",
        json={"workflow": "relocate", "target": "", "params": {"paths": [UNDECIDED]}},
        headers=headers,
    )
    assert plan.status_code == 200, plan.text
    review = plan.json()["review"]
    assert review["moves"] == 0
    assert review["placement"]["moves"] == 0
    refusal = next(entry for entry in review["excluded"] if UNDECIDED in entry["paths"])
    assert "could not decide" in refusal["reason"]


# --- AC-4: the adopt census is the adopt plan's member count -----------------


def test_the_adoption_row_count_is_the_adopt_plan_members(client: TestClient, storage: Path) -> None:
    """AC-4. Mutation: counting the model-scoped drift instead of the adopt plan.

    The plan for `ADOPT_ROOT` adds three files out of eight under the root, and the
    queue's row count for that project is the same three. The other five are one
    excluded group prefix, one group that is its own project, one file the scan
    flagged missing, one file another project already holds, and one file the
    project itself holds (a membership, not a refusal, so it is neither a member nor
    an excluded line).
    """
    world = seed_adopt_world(storage)
    headers = login(client)
    project_id = world["project_id"]

    plan = client.post(
        "/operations/plan",
        json={"workflow": "adopt", "target": project_id, "params": {}},
        headers=headers,
    )
    assert plan.status_code == 200, plan.text
    review = plan.json()["review"]

    assert review["members"] == 3
    assert len(review["excluded"]) == 4, "the held file is a membership, not a refusal"
    assert {entry["path"] for entry in review["excluded"]} == {
        ADOPT_SKIPPED,
        f"{ADOPT_ROOT}/{ADOPT_OWN_PROJECT_GROUP}",
        ADOPT_GONE,
        ADOPT_OTHER,
    }

    body = ok(client.get("/projects/adoptions", headers=headers))
    ids = [row["project_id"] for row in body["rows"]]
    assert ids == sorted(ids), "rows are sorted by project id"
    rows = {row["project_id"]: row for row in body["rows"]}

    row = rows[project_id]
    assert row["name"] == "Adopt Root Project"
    assert row["root"] == ADOPT_ROOT
    assert row["count"] == review["members"] == 3
    assert len(row["sample"]) == 3
    assert all(entry.startswith(ADOPT_ROOT + "/") for entry in row["sample"])
    assert set(row["sample"]) <= set(ADOPTABLE), "no excluded or held file is offered"
    assert set(row["sample"]) == set(ADOPTABLE), "the three adoptable files are the sample"

    assert set(rows) == {project_id, world["own_group_id"]}, (
        "only projects with a non-zero census are rows: the other project holds its file, "
        "the identity-key project has no measurable root and the marker-less one no census"
    )
    assert rows[world["own_group_id"]]["count"] == 1
    assert body["counts"] == {"projects": 2, "files": 4, "unreadable": 1}
    assert body["counts"]["projects"] == len(body["rows"])
    assert body["counts"]["files"] == sum(entry["count"] for entry in body["rows"])


# --- AC-5: the budgets --------------------------------------------------------


def test_the_two_reads_cost_the_pinned_statements_at_any_library_size(
    client: TestClient, storage: Path
) -> None:
    """AC-5. Mutation: a per-project or per-row query, which makes the cost grow.

    The break-glass admin's auth lookup is ONE statement, so the numbers measured
    here are the handler's own: 11 for the whole-library placement queue (nine for
    `decisions_with_area` plus the one project SELECT), 11 for a scoped read (the
    same two halves), 2 for a project whose marker names no walkable root (the
    project row and nothing else - there is nothing to decide), and 5 for the adopt
    census. Every one of them is the same after the library grows.
    """
    seed_placement_world(storage)
    headers = login(client)
    project_id = make_project(marker_for(MOVABLE_OUTSIDE), "Beta Thing")
    identity_id = make_project(IDENTITY_MARKER, "Zip Identity Project Two")
    seed_adopt_world(storage)
    adopt_project = make_project(marker_for(ADOPT_ROOT), "Adopt Root Project Two")

    def measure() -> dict[str, int]:
        return {
            "placement": statements_for(lambda: ok(client.get("/projects/placement", headers=headers))),
            "scoped": statements_for(
                lambda: ok(client.get(f"/projects/placement?project={project_id}", headers=headers))
            ),
            "identity": statements_for(
                lambda: ok(client.get(f"/projects/placement?project={identity_id}", headers=headers))
            ),
            "adoptions": statements_for(lambda: ok(client.get("/projects/adoptions", headers=headers))),
        }

    assert measure() == {"placement": 11, "scoped": 11, "identity": 2, "adoptions": 5}

    # A bigger library: more projects carrying markers, more cached rows, more files.
    for index in range(24):
        relative = f"Bulk/Root {index:02d}"
        write_tree(storage, relative)
        cache_folder(storage, relative)
        make_project(marker_for(relative), f"Bulk Project {index:02d}")
    library_scan.scan_storage_root()

    assert measure() == {"placement": 11, "scoped": 11, "identity": 2, "adoptions": 5}, (
        "the statement count must not grow with the number of projects or cached rows"
    )
    still_ok = ok(client.get(f"/projects/adoptions?project={adopt_project}", headers=headers))
    assert "rows" in still_ok, "an unknown query parameter is ignored, not refused"


def test_both_reads_answer_without_walking_the_library(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-5 (disk). Mutation: any directory walk, scan or listing on either read.

    Both queues are answered from rows alone, so patching every directory listing
    to raise still serves them - and placement still serves its rows and adoptions
    its census, so a route that swallowed the failure would fail too.
    """
    seed_placement_world(storage)
    project_id = make_project(marker_for(MOVABLE_OUTSIDE), "Beta Thing")
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors
    headers = login(client)

    def refuse(*args: object, **kwargs: object) -> None:
        raise AssertionError("a Review queue read the directory tree")

    # `monkeypatch.context()` rather than the fixture: the patches must be gone
    # before pytest formats a failure, because its own reporter reads files.
    with monkeypatch.context() as patched:
        patched.setattr(os, "walk", refuse)
        patched.setattr(os, "scandir", refuse)
        patched.setattr(os, "listdir", refuse)
        patched.setattr(Path, "iterdir", refuse)

        placement = ok(client.get("/projects/placement", headers=headers))
        assert [row["path"] for row in placement["rows"]] == list(QUEUE_ROWS)

        adoptions = ok(client.get("/projects/adoptions", headers=headers))
        assert adoptions["counts"] == {"projects": 1, "files": 1, "unreadable": 0}
        assert [row["project_id"] for row in adoptions["rows"]] == [project_id]


def test_adoptions_never_stats_a_file_and_placement_stats_once_per_decided_row(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-5 (stats). Mutation: a census that probes every file, or a queue that re-walks.

    The adopt census is pure rows, so `os.stat` and `os.path.isfile` raise and the
    route still answers 200. Placement's ONLY probe is the pre-existing engine one,
    which runs at most once per DECIDED cached row - never per cached row, never per
    library file.
    """
    seed_placement_world(storage)
    make_project(marker_for(MOVABLE_OUTSIDE), "Beta Thing")
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors
    headers = login(client)

    calls = {"isfile": 0, "stat": 0}
    real_isfile, real_stat = os.path.isfile, os.stat

    def refuse(*args: object, **kwargs: object) -> None:
        raise AssertionError("the adopt census touched the disk")

    # Every patch lives in a `monkeypatch.context()` block: pytest's own failure
    # reporter stats files, so a patch still installed while a test fails turns one
    # red into a broken session.
    with monkeypatch.context() as patched:
        patched.setattr(os, "stat", refuse)
        patched.setattr(os.path, "isfile", refuse)
        assert ok(client.get("/projects/adoptions", headers=headers))["counts"]["files"] == 1

    def counted_isfile(path: object) -> bool:
        calls["isfile"] += 1
        return real_isfile(path)

    def counted_stat(path: object, *args: object, **kwargs: object):
        calls["stat"] += 1
        return real_stat(path, *args, **kwargs)

    with monkeypatch.context() as patched:
        patched.setattr(os.path, "isfile", counted_isfile)
        patched.setattr(os, "stat", counted_stat)
        body = ok(client.get("/projects/placement", headers=headers))

    assert body["counts"]["decided"] == 4
    assert 1 <= calls["stat"] <= body["counts"]["decided"], (
        "one probe per DECIDED cached row - never per cached row, never per library file"
    )
    assert calls["isfile"] <= calls["stat"], (
        "an `isfile` check IS the stat, so it is never a second probe"
    )


def test_the_two_reads_write_no_row(client: TestClient, storage: Path) -> None:
    """AC-5 (writes). Mutation: a queue that stamps, marks read or records a visit.

    Both routes are reads: nothing they run is an INSERT, an UPDATE or a DELETE, and
    the project and asset rows are byte-identical before and after.
    """
    seed_placement_world(storage)
    seed_adopt_world(storage)
    headers = login(client)

    def snapshot() -> tuple[int, int]:
        with Session(engine) as session:
            return (
                len(list(session.exec(select(Project)))),
                len(list(session.exec(select(Asset)))),
            )

    before = snapshot()
    writes: list[str] = []
    for path in ("/projects/placement", "/projects/adoptions"):
        statements = statements_in(lambda path=path: ok(client.get(path, headers=headers)))
        writes.extend(
            statement
            for statement in statements
            if statement.lstrip().split(" ", 1)[0].upper() in {"INSERT", "UPDATE", "DELETE"}
        )

    assert writes == [], "a Review queue read must write nothing"
    assert snapshot() == before


# --- AC-8 (API half): the empty states ---------------------------------------


def test_the_empty_cache_and_the_never_measured_cache_are_different_answers(
    client: TestClient, storage: Path
) -> None:
    """AC-8. Mutation: a never-measured cache answered as an empty one.

    An empty cache is an empty queue with every count zero. A cache that holds only
    never-measured rows is STILL an empty queue, but `never_measured` says why -
    which is what lets the client say "run a pass" instead of "nothing to move". A
    library whose projects hold every file under their roots has nothing adoptable.
    """
    headers = login(client)

    empty_placement = ok(client.get("/projects/placement", headers=headers))
    assert empty_placement["rows"] == []
    assert empty_placement["counts"] == {
        "moves": 0,
        "blocked": 0,
        "decided": 0,
        "in_place": 0,
        "never_measured": 0,
        "not_candidate": 0,
        "unreadable": 0,
    }
    assert ok(client.get("/projects/adoptions", headers=headers)) == {
        "rows": [],
        "counts": {"projects": 0, "files": 0, "unreadable": 0},
    }

    plant(NEVER_MEASURED, reading="truncated")
    unmeasured = ok(client.get("/projects/placement", headers=headers))
    assert unmeasured["rows"] == []
    assert unmeasured["counts"]["never_measured"] > 0
    assert unmeasured["counts"]["decided"] == 0
    assert unmeasured["counts"]["moves"] == 0

    # The adopt side's "nothing to add": a project that already holds every file.
    root = "Maker Folder/Complete Root"
    only = f"{root}/only.stl"
    write(storage, only)
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors
    project_id = make_project(marker_for(root), "Complete Project")
    with Session(engine) as session:
        asset_id = session.exec(select(Asset).where(Asset.storage_path == only)).one().id
    attached = client.post(
        f"/project/{project_id}/assets", json={"asset_ids": [asset_id]}, headers=headers
    )
    assert attached.status_code == 200, attached.text

    assert ok(client.get("/projects/adoptions", headers=headers)) == {
        "rows": [],
        "counts": {"projects": 0, "files": 0, "unreadable": 0},
    }


# --- who may read them --------------------------------------------------------


def test_a_viewer_reads_both_queues_and_an_unknown_project_is_404(
    client: TestClient, storage: Path
) -> None:
    """Mutation: a queue guarded above READ, or a scoped read that guesses an id.

    Both routes are READ: a viewer gets 200, an anonymous caller 401, an unknown
    project id 404, and an unknown query parameter is ignored.
    """
    seed_placement_world(storage)
    admin = login(client)
    created = client.post(
        "/users",
        json={"username": VIEWER_USERNAME, "password": VIEWER_PASSWORD, "role": "viewer"},
        headers=admin,
    )
    assert created.status_code == 201, created.text
    viewer = login(client, VIEWER_USERNAME, VIEWER_PASSWORD)

    for path in ("/projects/placement", "/projects/adoptions"):
        assert client.get(path, headers=viewer).status_code == 200, path
        assert client.get(path).status_code == 401, path

    assert client.get(f"/projects/placement?project={uuid4().hex}", headers=viewer).status_code == 404
    assert client.get("/projects/placement?ignored=1", headers=viewer).status_code == 200


# --- the helpers the routes and the planners share ---------------------------


def test_the_placement_helpers_are_one_rule(client: TestClient, storage: Path) -> None:
    """Mutation: a second copy of the consent rule, or an area read that costs a query.

    `proposed_under_maker` and `inside_import_area` are the planners' own predicates,
    moved here so the queue and the plan cannot disagree. `decisions_with_area` and
    `decide_with_area` answer exactly what `decisions`/`decide` answer, with the
    effective import area beside them - the area rides the ONE tunables call the
    answers already made, so it costs no statement.
    """
    seed_placement_world(storage)

    assert placement_service.proposed_under_maker(f"{BLOCKED_MAKER}/Anything", BLOCKED_MAKER) is True
    assert placement_service.proposed_under_maker(BLOCKED_MAKER, BLOCKED_MAKER) is False, "never the basename"
    assert placement_service.proposed_under_maker("", BLOCKED_MAKER) is False
    assert placement_service.proposed_under_maker(f"{BLOCKED_MAKER}/Anything", None) is False

    assert placement_service.inside_import_area("import/Thing", "import") is True
    assert placement_service.inside_import_area("import", "import") is False, "strictly inside"
    assert placement_service.inside_import_area("Thing", "import") is False
    assert placement_service.inside_import_area("import/Thing", "") is False

    with Session(engine) as session:
        answers, area = placement_service.decisions_with_area(session)
        assert answers == placement_service.decisions(session)
        assert area == settings_service.get_import_area() == IMPORT_AREA
        single, single_area = placement_service.decide_with_area(session, BLOCKED)
        assert single == placement_service.decide(session, BLOCKED)
        assert single_area == area
        missing, missing_area = placement_service.decide_with_area(session, "import/Not In The Cache")
        assert missing is None
        assert missing_area == area
