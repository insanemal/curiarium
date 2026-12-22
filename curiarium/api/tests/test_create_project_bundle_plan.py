"""The `create-project` plan over a confirmed detection row (ADR 0015).

`POST /bundles/create` is deleted. A row the operator confirms travels to
`POST /operations/plan` as `{"workflow": "create-project", "target": <key>,
"params": {"name": ..., "bundle": {...}}}`, the planner runs that row's own READ
half (`bundle_service.bundle_lookup` + `bundle_service.resolve_create`) and the run
executes the member list the review named.

What these tests pin is the part that changed shape rather than moved:

* **the refusals are PLAN-TIME 409s carrying the create's own sentences** - an
  archive row, an unmet auto gate, an unoffered shape, a shape that needs
  arranging, a cover request that names nothing - instead of a per-item `failed`
  in a batch response nobody reads before submitting;
* **the review is the door's own evidence**: the members, their roles, the group
  census, the exclusions with reasons, the cover and the dedupe identity, all in
  the shape the directory mode already spoke;
* **the param surface is exactly `name` and `bundle`**, and `bundle` itself takes
  only the row's fields, because a parameter the planner never reads must not join
  the reviewed digest;
* **the run attaches exactly the reviewed set** - the plan's members equal
  `resolve_create`'s members for the same key, and an excluded group's files are
  in the review with a reason and in the project never.

Harness: the idioms `tests/test_operations.py` and `tests/test_bundle_service.py`
established - one migrated database, a temp storage root the bundle detector and
the scanner share, auth off, and one clean truncation per test because there is no
shared conftest in this suite.
"""

import json
from pathlib import Path
from uuid import uuid4
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, delete, select

import asset_file_service
import asset_service
import audit
import auth
import bundle_service
import curator_pass
import db
import library_scan
import main
import operations_runner
import operations_service
import permissions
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
)

# One product that is NOT one clean folder: two of its own models, and a group
# whose name carries another vendor's id and whose own root carries that vendor's
# README. MEASURED: `split-top-folders` medium/`creatable: false` recommended,
# `one-project` low/`creatable: true` as the enactable alternative, and one group
# - `grip-5461913` - that is BOTH `foreign` and `separable`, which is what makes it
# a legal exclusion.
KEY = "import/Kit"
GROUP = "grip-5461913"
OWN_MODELS = (f"{KEY}/body.stl", f"{KEY}/lid.stl")
GROUP_MODELS = (f"{KEY}/{GROUP}/grip.stl",)
GROUP_DOCS = (f"{KEY}/{GROUP}/README.txt",)
TREE = {
    OWN_MODELS[0]: b"solid body\nendsolid body\n",
    OWN_MODELS[1]: b"solid lid\nendsolid lid\n",
    GROUP_DOCS[0]: (
        b"Grip\nCreated by Thingiverse user somebody\nLicensed under CC BY-NC\n"
    ),
    GROUP_MODELS[0]: b"solid grip\nendsolid grip\n",
}
# The whole member set of the row, exclusions aside: models and the group's own
# README alike (membership is every registered file under the key).
ALL_MEMBERS = set(OWN_MODELS) | set(GROUP_MODELS) | set(GROUP_DOCS)


# --- harness -----------------------------------------------------------------


def truncate() -> None:
    """An empty ledger and an empty library: the test that reads a row made it."""
    with Session(engine) as session:
        session.exec(delete(OperationStep))
        session.exec(delete(OperationLock))
        session.exec(delete(Operation))
        session.exec(delete(ProjectAsset))
        session.exec(delete(Project))
        session.exec(delete(AssetFile))
        session.exec(delete(Asset))
        session.exec(delete(Folder))
        session.commit()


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


@pytest.fixture()
def kit(isolated_storage: Path) -> Path:
    """The compound product on disk, registered exactly as a scan registers it."""
    for relative, body in TREE.items():
        path = isolated_storage / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors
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


def create_step(operation: dict) -> dict:
    return next(step for step in operation["steps"] if step["op"] == "create-project")


def project_paths(project_id: str) -> set:
    with Session(engine) as session:
        rows = session.exec(
            select(Asset.storage_path)
            .join(ProjectAsset, ProjectAsset.asset_id == Asset.id)
            .where(ProjectAsset.project_id == project_id)
        )
        return set(rows)


def projects() -> list:
    with Session(engine) as session:
        return list(session.exec(select(Project)))


# --- (a) the review carries the row's own facts ------------------------------


def test_the_bundle_review_carries_the_rows_shape_groups_marker_cover_and_metadata(
    client: TestClient, kit: Path
) -> None:
    """The plan hands the row's facts to the create step, not a folder to re-read.

    `shape`/`groups`/`marker`/`model_ids` are what the row measured, `cover_asset_id`
    is the face the create will set and `metadata` is what the operator accepted -
    and the review speaks them in the shape the directory mode already speaks, so a
    client reads one review model whatever brought it here.

    Mutation: drop `marker`/`groups` from the step and the run's project loses the
    rule it was created from and its group block; drop `metadata` and the accepted
    licence is never written.
    """
    plan = reviewed(client, {"name": "My Kit", "bundle": {"shape": "one-project"}}, )

    review = plan["review"]
    assert review["workflow"] == "create-project"
    assert review["target"] == KEY
    assert review["members"] == len(ALL_MEMBERS)
    assert review["adopts"] == len(ALL_MEMBERS)
    assert review["creates"] == 1, "nothing names this key yet"
    assert review["moves"] == 0 and review["deletes"] == 0
    assert review["move_list"] == []
    # The plan names the one project it would make, from the operator's `name` and
    # the key, with the member count it would attach.
    assert review["projects"] == [
        {"name": "My Kit", "root": KEY, "members": len(ALL_MEMBERS)}
    ]
    # The census is the same shape the directory mode answers in.
    assert review["groups"] == [{"name": "", "members": 2, "models": 2}, {"name": GROUP, "members": 2, "models": 1}]
    assert sum(count for count in review["by_role"].values()) == review["members"]
    assert review["by_role"]["model"] == 3, "two own models and the group's one"
    assert review["cover"] is not None and review["cover"]["rel_path"].startswith(f"{KEY}/")

    # `args` never leave the server: the review is what the operator approves.
    assert [(step["index"], step["op"]) for step in plan["steps"]] == [
        (0, "create-project"),
        (1, "verify-members"),
        (2, "verify-cover"),
    ]
    assert all("args" not in step for step in plan["steps"])

    # And the run writes exactly the reviewed set, with the row's own marker.
    operation = run_plan(client, plan)
    result = create_step(operation)["result"]
    assert result["created"] is True
    project = projects()[0]
    assert project.name == "My Kit"
    assert project_paths(project.id) == ALL_MEMBERS
    marker = json.loads(project.metadata_json)["_bundle"]
    assert marker["shape"] == "one-project", "the chosen shape, not the recommendation"
    assert marker["rule"] == "engine:one-project"
    assert marker["detector"] == "engine:split-top-folders"
    assert [group["name"] for group in marker["groups"]] == [GROUP]
    assert marker["cover"]["asset_id"] == project.cover_asset_id


def test_an_accepted_metadata_map_is_written_and_a_dismissed_field_is_not(
    client: TestClient, kit: Path
) -> None:
    """GUIDED writes only what the map accepts; a field absent from it is never written.

    Mutation: fall back to the row's own enrichment for the absent fields and the
    creator and licence_url the row mined arrive uninvited.
    """
    plan = reviewed(
        client,
        {
            "name": "My Kit",
            "bundle": {"shape": "one-project", "metadata": {"licence": "CC BY-NC", "creator": None}},
        },
    )
    operation = run_plan(client, plan)

    assert create_step(operation)["result"]["created"] is True
    project = projects()[0]
    assert project.licence == "CC BY-NC"
    assert project.creator is None, "a dismissed creator is never written"
    assert project.licence_url is None, "a field absent from the map is never written"
    marker = json.loads(project.metadata_json)["_bundle"]
    assert marker["operator"]["accepted"] == ["licence"]


# --- (b) a needs-arrange shape is refused at PLAN time -----------------------


def test_a_needs_arrange_shape_is_refused_by_the_plan_naming_the_reason(
    client: TestClient, kit: Path
) -> None:
    """The row's recommended split cannot be enacted, and the plan says so before a write.

    The engine's recommendation for this product is `split-top-folders`, whose
    `creatable` is false because applying the split is a move list this workflow
    does not own. That was a per-item `failed` at the deleted door; it is a 409 here,
    carrying the same sentence and writing nothing.

    Mutation: drop the `creatable is False` guard from `resolve_create` and the plan
    answers 200 for a shape whose enacting steps do not exist.
    """
    response = plan_of(client, {"name": "My Kit", "bundle": {}})

    assert response.status_code == 409, response.text
    assert response.json()["detail"] == "needs-arrange"
    assert projects() == [], "a refused plan writes no project"
    with Session(engine) as session:
        assert session.exec(select(Operation)).all() == [], "and queues no operation"


def test_an_unoffered_shape_is_refused_by_the_plan_is_a_409(client: TestClient, kit: Path) -> None:
    """A shape the row never offered names the refusal, and writes nothing."""
    response = plan_of(client, {"bundle": {"shape": "bogus"}})

    assert response.status_code == 409, response.text
    assert response.json()["detail"] == "unknown shape"
    assert projects() == []


def test_an_auto_create_on_a_row_the_engine_would_move_is_refused_at_plan_time(
    client: TestClient, kit: Path
) -> None:
    """AUTO is server-gated, and its refusal is a review the operator reads first.

    This row is medium, so the band alone refuses it. Mutation: gate auto on the
    client and the plan offers a create the create itself would refuse.
    """
    response = plan_of(client, {"bundle": {"auto": True, "shape": "one-project"}})

    assert response.status_code == 409, response.text
    assert response.json()["detail"] == "auto requires high confidence"
    assert projects() == []


# --- (c) an excluded group comes back as a row of its own ---------------------------


def test_an_excluded_group_is_named_with_a_reason_and_never_attached(
    client: TestClient, kit: Path
) -> None:
    """The operator's exclusion crosses the plan, the review and the run as ONE answer.

    `resolution.excluded_names` is what the review's `excluded` describes and what
    the create step's member list already leaves out, so the file set the project
    receives is the reviewed one - and the plan's members are byte-identical to
    `resolve_create`'s for the same key and item.

    Mutation: attach `resolution.members` without the prefix filter and the group's
    two files land in the project; re-derive the member set in the planner and the
    equality below reds.
    """
    params = {"name": "My Kit", "bundle": {"shape": "one-project", "exclude_groups": [GROUP]}}
    plan = reviewed(client, params)

    review = plan["review"]
    assert [entry["path"] for entry in review["excluded"]] == [f"{KEY}/{GROUP}"]
    assert review["excluded"][0]["reason"], "an exclusion is named with a reason, never a bare path"
    assert review["members"] == len(OWN_MODELS)

    item = bundle_service.BundleCreateItem(
        key=KEY, name="My Kit", shape="one-project", exclude_groups=(GROUP,)
    )
    with Session(engine) as session:
        resolution = bundle_service.resolve_create(session, item, bundle_service.bundle_lookup(KEY))
    assert {member.path for member in resolution.members} == set(OWN_MODELS), (
        "the reviewed member set is the create's own, not a second derivation"
    )

    operation = run_plan(client, plan)
    result = create_step(operation)["result"]
    assert result["created"] is True
    project = projects()[0]
    assert project_paths(project.id) == set(OWN_MODELS)
    assert result["members"] == len(OWN_MODELS)
    marker = json.loads(project.metadata_json)["_bundle"]
    assert {group["name"]: group["included"] for group in marker["groups"]}[GROUP] is False


def test_the_plan_members_equal_the_creates_own_members_for_the_same_key(
    client: TestClient, kit: Path
) -> None:
    """The review names the attach set `resolve_create` decides, member for member.

    Mutation: have the planner build its own member list and the two sets diverge
    the first time an exclusion, an ownership claim or a role changes - which is
    exactly the drift the read half was moved rather than rewritten to prevent.
    """
    plan = reviewed(client, {"bundle": {"shape": "one-project"}})
    assert plan["review"]["members"] == len(ALL_MEMBERS)

    item = bundle_service.BundleCreateItem(key=KEY, shape="one-project")
    with Session(engine) as session:
        resolution = bundle_service.resolve_create(session, item, bundle_service.bundle_lookup(KEY))

    operation = run_plan(client, plan)
    assert create_step(operation)["result"]["members"] == len(resolution.members)
    assert project_paths(projects()[0].id) == {member.path for member in resolution.members}


# --- (d) the row is looked up, never trusted -------------------------------


def test_an_unknown_key_is_a_409_and_writes_nothing(client: TestClient, kit: Path) -> None:
    """The client's key is looked up in a fresh walk, exactly as the split planner does."""
    response = plan_of(client, {"bundle": {}}, target="does/not/exist")

    assert response.status_code == 409, response.text
    assert response.json()["detail"] == "unknown bundle: does/not/exist"
    assert projects() == []


def test_an_archive_row_is_refused_at_plan_time_with_its_extract_sentence(
    client: TestClient, isolated_storage: Path
) -> None:
    """A `.zip` row's only door is Extract, so a create of it is a plan-time refusal.

    Mutation: drop the archive guard and the plan offers a create of a row that has
    no registered assets to attach.
    """
    path = isolated_storage / "import" / "Archived.zip"
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w") as archive:
        archive.writestr("part-a.stl", "solid part\nendsolid part\n")
        archive.writestr("part-b.stl", "solid other\nendsolid other\n")
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors

    response = plan_of(client, {"bundle": {}}, target="import/Archived.zip")

    assert response.status_code == 409, response.text
    assert response.json()["detail"] == bundle_service.ARCHIVE_ONLY
    assert projects() == []


# --- (e) the param surface is exactly what the planner reads ---------------


@pytest.mark.parametrize("params", [{"bogus": 1}, {"name": "x", "greedy": True}])
def test_create_project_refuses_a_param_it_never_reads(
    client: TestClient, kit: Path, params: dict
) -> None:
    """An unknown param is a 400, because it must not join the reviewed digest.

    Mutation: accept and drop it and two different requests digest alike while one
    of them describes something the server never read.
    """
    response = plan_of(client, params)

    detail = response.json()["detail"]
    assert response.status_code == 400, response.text
    assert "are not part of this workflow" in detail
    for name in params:
        if name != "name":
            assert name in detail, detail


def test_the_bundle_object_refuses_a_field_the_create_never_reads(
    client: TestClient, kit: Path
) -> None:
    """`bundle` takes the row's own fields and nothing else."""
    response = plan_of(client, {"bundle": {"shape": "one-project", "colour": "red"}})

    assert response.status_code == 400, response.text
    assert "colour" in response.json()["detail"]


def test_the_directory_mode_is_unchanged(client: TestClient, kit: Path) -> None:
    """No `bundle` param means today's body: every registered file, the folder's name.

    Mutation: route every create through the bundle mode and the folder's own
    READMEs and images stop being members of a plain directory create.
    """
    plan = reviewed(client, {})

    assert plan["review"]["members"] == len(ALL_MEMBERS)
    assert plan["review"]["groups"], "the directory mode's own census"
    assert "by_role" not in plan["review"] or plan["review"]["by_role"] == {}, (
        "the directory mode answers no role census"
    )
    operation = run_plan(client, plan)
    assert create_step(operation)["result"]["created"] is True
    assert project_paths(projects()[0].id) == ALL_MEMBERS
    assert projects()[0].name == "Kit", "the folder's own name when none was given"


def test_a_confirmed_row_owns_no_route_and_no_audit_action_of_its_own(
    client: TestClient, kit: Path
) -> None:
    """The door is gone from the matrix, the audit table and the workflow's levels.

    Mutation: leave a shim route, a permission row or a `bundle.create` action
    behind and the strip is visible here; leave the level out of
    `WORKFLOW_LEVELS` and a viewer could plan a create. And a PLAN is still a dry
    run: it queues no operation.
    """
    reviewed(client, {"bundle": {"shape": "one-project"}})

    assert ("POST", "/bundles/create") not in permissions.ROUTE_PERMISSIONS
    assert "bundle.create" not in audit.ACTIONS
    assert operations_service.WORKFLOW_LEVELS["create-project"] == permissions.CONTRIBUTE
    assert "create-project" in operations_service.WORKFLOWS
    with Session(engine) as session:
        assert session.exec(select(Operation)).all() == [], "a plan queues nothing"


def test_a_left_out_group_returns_after_the_next_pass_and_becomes_a_project(
    client: TestClient, kit: Path
) -> None:
    """Pass, create without the group, pass again, create the group (Mf-cmff).

    The first pass caches the group as part of the bundle, so the second must measure
    it afresh. Both projects can suggest one name; the review says so before any write.
    """
    curator_pass.run_scope()
    assert bundle_service.bundle_lookup(f"{KEY}/{GROUP}") is None

    bundle = {"shape": "one-project", "exclude_groups": [GROUP]}
    first = run_plan(client, reviewed(client, {"bundle": bundle, "name": "grip"}))
    assert create_step(first)["result"]["created"] is True
    # The create files the folder too, and the group travels with it.
    root = json.loads(projects()[0].metadata_json)["_bundle"]["key"]
    group_key = f"{root}/{GROUP}"
    curator_pass.run_scope()

    rows = {row["key"]: row for row in bundle_service.build_report(limit=100)["bundles"]}
    assert rows[root]["existing_project_match"] == "marker"
    assert rows[group_key]["existing_project_id"] is None

    group = {"bundle": {"shape": "one-project"}}
    clash = plan_of(client, group, target=group_key)
    assert clash.status_code == 409, clash.text
    assert clash.json()["detail"] == "a project named 'grip' already exists; choose another name"

    second = run_plan(client, reviewed(client, {**group, "name": "Spare grip"}, target=group_key))
    assert create_step(second)["result"]["created"] is True
    assert {project.name for project in projects()} == {"grip", "Spare grip"}
