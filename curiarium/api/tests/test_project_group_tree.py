"""The project page's contents tree, served by the widened bundle-drift route (Mf-9ooc).

The route `GET /project/{id}/bundle-drift` carries `root`, `groups`, `root_members`
and `truncated` beside the drift trio. The tree is the DETECTION ENGINE's own
nested group tree for the marker's walk root, MEASURED FROM DISK ON EVERY READ -
never read out of the marker - so a Vault or Stagetop marker that carries only the
flat six-key group list still answers a nested tree, and a GET writes nothing.

Two counts sit on every node and they are deliberately different numbers:
`models` is the engine's on-disk subtree count and `members` is THIS project's held
model count for that node's subtree (attributed by `bundle_drift.attribute_tree`).
A member is attributed to the deepest declared ancestor of its walk-root-relative
directory, so every held model lands in exactly ONE bucket; `members` then reports
that own bucket PLUS every descendant's. Summing only the TOP level is what makes
`sum(top-level node.members) + root_members` the held model assets under the root
(AC-2), and no member is counted twice because one bucket per member is what the
roll-up adds up.

`tests/fixtures/project_groups/tree.json` is the shared fixture the web suite also
reads (`curiarium/web/src/lib/projectGroups.test.ts`). It is GENERATED, never
hand-authored, from a temp tree built out of its own `members` list:

    CURIARIUM_WRITE_GROUP_FIXTURE=1 python -m pytest tests/test_project_group_tree.py

That run rewrites the fixture and then SKIPS, so a rewrite can never report green.
Every test works in a temporary storage root: `db`, `main`, `library_scan`,
`asset_service`, `asset_file_service` and `bundle_service` all bind paths at
import time, so each one is pointed at the temp root and the rows a test made are
deleted again at teardown.
"""

import json
import os
import uuid
from pathlib import Path
from typing import Callable
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlmodel import Session, select

import asset_file_service
import asset_service
import bundle_service
import db
import library_scan
import main
import project_service
import proposal_engine
import settings_service
from db import engine
from migrations import run_migrations
from models import Asset, AssetFile, Folder, Project, ProjectAsset

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "project_groups" / "tree.json"
REWRITE_ENV_VAR = "CURIARIUM_WRITE_GROUP_FIXTURE"
SEED_ROOT = "import/Wave One"
STL_BYTES = b"solid cube\nendsolid cube\n"

# The fixture's own seed, used ONLY to create the file the first time (or to
# rebuild it after a deliberate shape change). Once the fixture exists, every
# rewrite reads the committed `members` list, so the file is reproducible from
# its own contents. The asset id of a member is derived from its storage path
# (`_member_id`), so regenerating never churns the fixture with fresh ids.
SEED_MEMBERS = (
    {"storage_path": "import/Wave One/Core/part-a.stl", "size": 12, "is_model": True},
    {"storage_path": "import/Wave One/Core/Accessories/part-b.stl", "size": 12, "is_model": True},
    {"storage_path": "import/Wave One/Legs/part-c.stl", "size": 12, "is_model": True},
    {"storage_path": "import/Wave One/loose.stl", "size": 12, "is_model": True},
    {"storage_path": "import/Wave One/Core/cover.jpg", "size": 12, "is_model": False},
    {"storage_path": "import/Elsewhere/stray.stl", "size": 12, "is_model": True},
)

# The flat six-key group list a Vault/Stagetop marker already carries (the shapes
# `bundle_service.marker_groups` writes). The route must answer a NESTED tree from
# this, because it measures the disk and never reads the marker's groups.
FLAT_GROUPS = [
    {"name": "Core", "model_count": 2, "foreign": False, "separable": False, "included": True, "attached": 2},
    {"name": "Legs", "model_count": 1, "foreign": False, "separable": False, "included": True, "attached": 1},
]


# --- infrastructure ---------------------------------------------------------


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point storage at a temp root, restore the template and undo every row made."""
    storage = tmp_path / "storage"
    (storage / "thumbs").mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(db, "THUMBS", storage / "thumbs")
    # main binds THUMBS at import time and its serializer builds the thumb URL.
    monkeypatch.setattr(main, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "STORAGE", storage)
    monkeypatch.setattr(asset_service, "THUMBS", storage / "thumbs")
    monkeypatch.setattr(asset_file_service, "STORAGE", storage)
    # The route measures the group tree from `bundle_service.STORAGE` on read.
    monkeypatch.setattr(bundle_service, "STORAGE", storage)
    # The schema is created by the app lifespan; a single-file run needs it first.
    run_migrations(engine)
    template_before = settings_service.get_storage_template()
    with Session(engine) as session:
        projects_before = {project.id for project in session.exec(select(Project))}
        folders_before = {folder.id for folder in session.exec(select(Folder))}
        assets_before = {asset.id for asset in session.exec(select(Asset))}
    yield storage
    settings_service.set_storage_template(template_before)
    with Session(engine) as session:
        # Projects first: `idx_project_name_unique` is case-insensitive, so a
        # leaked row would 409 the next test's project.
        for membership in list(session.exec(select(ProjectAsset))):
            if membership.project_id not in projects_before:
                session.delete(membership)
        for project in list(session.exec(select(Project))):
            if project.id not in projects_before:
                session.delete(project)
        for asset_file in list(session.exec(select(AssetFile))):
            if asset_file.asset_id not in assets_before:
                session.delete(asset_file)
        for asset in list(session.exec(select(Asset))):
            if asset.id not in assets_before:
                session.delete(asset)
        for folder in list(session.exec(select(Folder))):
            if folder.id not in folders_before:
                session.delete(folder)
        session.commit()


def auth_header(client: TestClient) -> dict:
    """Bearer token, or empty when the app is running with auth disabled."""
    health = client.get("/health").json()
    if not health.get("auth_required"):
        return {}
    token = client.post("/login", json={"username": "admin", "password": "super-secret"}).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def unique(prefix: str) -> str:
    """A name no other test row can collide with (the project index is NOCASE)."""
    return f"{prefix}-{uuid4().hex}"


def create_project(client: TestClient, headers: dict, name: str | None = None) -> dict:
    response = client.post("/projects", json={"name": name or unique("project")}, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def add_members(client: TestClient, headers: dict, project_id: str, asset_ids: list[str]) -> dict:
    response = client.post(f"/project/{project_id}/assets", json={"asset_ids": asset_ids}, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def set_bundle_marker(project_id: str, marker: dict) -> None:
    """Write the reserved ``_bundle`` object the create door would have written."""
    project_service.set_project_metadata_marker(project_id, {"_bundle": marker})


def raw_metadata(project_id: str) -> str:
    """One project's raw ``metadata_json`` column, exactly as the database holds it."""
    with Session(engine) as session:
        project = session.get(Project, project_id)
    assert project is not None, f"no project row for {project_id}"
    return project.metadata_json or "{}"


def write_file(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)


def scan() -> None:
    """Register every file on disk, exactly as the live box does."""
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors


def statements_for(call: Callable[[], None]) -> int:
    """Every SQL statement one call runs, counted on ``before_cursor_execute``."""
    statements: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany) -> None:
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        call()
    finally:
        event.remove(engine, "before_cursor_execute", record)
    return len(statements)


def drift(client: TestClient, headers: dict, project_id: str) -> dict:
    """Read the widened bundle-drift route and return its body."""
    response = client.get(f"/project/{project_id}/bundle-drift", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


# --- the fixture's own vocabulary -------------------------------------------


def _member_id(storage_path: str) -> str:
    """The stable, real asset id one fixture member path gets.

    Derived from the path so a regeneration writes the same ids as the committed
    file, and so the fixture is a pure function of its own `members` list. The
    test renames the scanned rows to these ids, which is what makes the fixture's
    ids genuinely the ones the route serves.
    """
    return uuid.uuid5(uuid.NAMESPACE_URL, storage_path).hex


def committed_fixture() -> dict:
    """The fixture as committed, or the seed shape when the file does not exist yet."""
    if FIXTURE.is_file():
        return json.loads(FIXTURE.read_text(encoding="utf-8"))
    return {
        "root": SEED_ROOT,
        "members": [
            {"id": _member_id(member["storage_path"]), **member} for member in SEED_MEMBERS
        ],
    }


def fixture_members() -> list[dict]:
    """The fixture's own `members` list, or the seed when the file does not exist yet."""
    return committed_fixture()["members"]


def plant_members(storage: Path, members: list[dict]) -> None:
    """Build the temp tree out of a `members` list - the fixture builds itself.

    The asset row of every member is then re-keyed to the fixture's own id, so the
    ids the fixture names are the ids the project really holds (the scan's ids are
    opaque uuids, and the fixture may not depend on them).
    """
    for member in members:
        write_file(storage / member["storage_path"], b"x" * int(member["size"]))
    scan()
    with Session(engine) as session:
        for member in members:
            asset = session.exec(select(Asset).where(Asset.storage_path == member["storage_path"])).one()
            asset.id = member["id"]
            session.add(asset)
        session.commit()


def held_member_paths(project_id: str) -> list[str]:
    """The ``storage_path`` of every membership row that is a counted MODEL."""
    with Session(engine) as session:
        rows = session.exec(
            select(Asset.storage_path, Asset.size)
            .join(ProjectAsset, ProjectAsset.asset_id == Asset.id)
            .where(ProjectAsset.project_id == project_id)
        )
        return [
            path
            for path, size in rows
            if isinstance(path, str) and library_scan.is_counted_model(path, int(size or 0))
        ]


def nodes_by_path(nodes: list[dict]) -> dict[str, dict]:
    """Every served node in one tree, keyed by its walk-root-relative path."""
    found: dict[str, dict] = {}
    for node in nodes:
        found[node["path"]] = node
        found.update(nodes_by_path(node["children"]))
    return found


def build_fixture_project(client: TestClient, headers: dict, storage: Path) -> dict:
    """Plant the fixture tree, hold every member, and mark the project with its root."""
    fixture = committed_fixture()
    members = fixture["members"]
    root = fixture["root"]
    plant_members(storage, members)
    project = create_project(client, headers, unique("Wave One"))
    add_members(client, headers, project["id"], [member["id"] for member in members])
    set_bundle_marker(
        project["id"],
        {
            "key": root,
            "rel_dir": root,
            "detector": "compound-bundle",
            "shape": "compound",
            "groups": FLAT_GROUPS,
        },
    )
    return project


# --- the served tree --------------------------------------------------------


def test_the_served_tree_carries_the_engines_four_key_triple_and_nesting(
    isolated_storage: Path,
) -> None:
    """Every served node is the ENGINE's node: name, subtree models, foreign, separable.

    Mutation: re-derive a flag or a count on the wire (`bundle_service` deciding what
    is separable, or counting members as models) and one of these triples diverges
    from `proposal_engine._build_groups` - or the nesting flattens, which the child
    assertion catches.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = build_fixture_project(client, headers, isolated_storage)

        tree = drift(client, headers, project["id"])

        facts = proposal_engine.measure(str(isolated_storage / tree["root"]), tree["root"])
        engine = nodes_by_path(facts.groups)
        served = nodes_by_path(tree["groups"])

        assert set(served) == set(engine), "the served tree must be the engine's nodes, one for one"
        assert len(served) == 3, "Core, Core/Accessories and Legs"
        for path, node in served.items():
            assert (node["name"], node["models"], node["foreign"], node["separable"]) == (
                engine[path]["name"],
                engine[path]["models"],
                engine[path]["foreign"],
                engine[path]["separable"],
            ), path
        assert served["Core/Accessories"]["models"] == 1
        assert [child["path"] for child in served["Core"]["children"]] == ["Core/Accessories"]

        # The top level is the report's own `wire_groups` projection, so the
        # project page and the create queue cannot disagree about one group.
        wire = bundle_service.wire_groups(facts.groups)
        assert [
            (node["name"], node["models"], node["foreign"], node["separable"])
            for node in tree["groups"]
        ] == [
            (group["name"], group["model_count"], group["foreign"], group["separable"])
            for group in wire
        ]


def test_a_project_with_no_marker_serves_no_tree() -> None:
    """No `_bundle` marker means no layout, and never a fabricated one.

    Mutation: serve an empty-but-shaped tree for `not_applicable` (or a root from
    nothing) and a hand-made project starts claiming a folder it has no record of.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = create_project(client, headers, unique("Hand made"))

        body = drift(client, headers, project["id"])

        assert body["state"] == "not_applicable"
        assert body["groups"] == []
        assert body["root"] is None
        assert body["root_members"] == 0
        assert body["truncated"] is False


def test_every_held_model_lands_in_exactly_one_node(isolated_storage: Path) -> None:
    """From the committed fixture: one bucket per member, and a node's count is its subtree.

    Four held models reach the tree - `Core/part-a`, `Core/Accessories/part-b`,
    `Legs/part-c` and the root's own `loose` - while the held `cover.jpg` is not a
    model and the held `import/Elsewhere/stray.stl` is outside the walk root, so
    neither is counted anywhere. The buckets are reconstructed here from the held
    rows and the declared paths, so a member counted twice (or a node's count
    invented) reds: each held model under the root is placed in exactly one
    bucket, and each node reports its own bucket plus its descendants'.

    AC-2's identity is asserted literally over the TOP level -
    `sum(top-level members) + root_members == held MODEL assets under the root` -
    which only holds while `members` is a subtree count: with own-directory
    counts, `Core` would read 1 and the top-level sum would under-report the
    `Core/Accessories` member.

    Mutation: report only the own bucket on each node and the top-level sum reads
    3 for 4 held models; attribute a member to its top-level group and the
    identity breaks the other way; count every held member and the cover and the
    stray both appear.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = build_fixture_project(client, headers, isolated_storage)

        tree = drift(client, headers, project["id"])

        root = tree["root"]
        held = held_member_paths(project["id"])
        assert len(held) == 5, "four models under the root, plus the stray held from outside it"
        assert "import/Elsewhere/stray.stl" in held, "the stray is genuinely held"
        under_root = [path for path in held if path.startswith(root + "/")]
        assert len(under_root) == 4

        # Per-member reconstruction: the deepest declared ancestor of each held
        # model's directory owns it, and each member lands in exactly one bucket.
        declared = set(nodes_by_path(tree["groups"]))
        own_buckets: dict[str, list[str]] = {path: [] for path in declared}
        root_bucket: list[str] = []
        for path in under_root:
            relative = path[len(root) + 1:]
            if "/" not in relative:
                root_bucket.append(path)
                continue
            directory = relative.rsplit("/", 1)[0]
            while directory and directory not in declared:
                directory = directory.rsplit("/", 1)[0] if "/" in directory else ""
            (own_buckets[directory] if directory else root_bucket).append(path)

        placed = [path for bucket in own_buckets.values() for path in bucket] + root_bucket
        assert sorted(placed) == sorted(under_root), "every held model, in exactly one bucket"
        assert len(placed) == len(set(placed)), "no member is attributed twice"
        assert {path: len(bucket) for path, bucket in own_buckets.items()} == {
            "Core": 1,
            "Core/Accessories": 1,
            "Legs": 1,
        }, "the attribution is own-directory: the deeper node keeps its member"
        assert root_bucket == [f"{root}/loose.stl"]

        # `members` is the SUBTREE count: the own bucket plus every descendant's.
        served = nodes_by_path(tree["groups"])
        assert {path: node["members"] for path, node in served.items()} == {
            "Core": 2,
            "Core/Accessories": 1,
            "Legs": 1,
        }
        assert served["Core"]["members"] == 1 + served["Core/Accessories"]["members"]
        assert tree["root_members"] == len(root_bucket) == 1

        # AC-2, literally: summing ONLY the top level plus the root accounts for
        # every held MODEL under the walk root.
        top_level = sum(node["members"] for node in tree["groups"])
        assert top_level + tree["root_members"] == len(under_root) == 4

        assert "import/Elsewhere/stray.stl" not in json.dumps(tree["groups"]), (
            "a member held from outside the walk root is named by the client, never by the tree"
        )


def test_a_marker_with_the_flat_six_key_groups_still_serves_the_full_tree(
    isolated_storage: Path,
) -> None:
    """A Vault/Stagetop marker keeps its flat list and still answers a nested tree.

    The marker's `groups` is the flat six-key shape (`name`, `model_count`,
    `foreign`, `separable`, `included`, `attached`), which cannot express
    `Core/Accessories`. The tree is measured from disk, so the answer is nested
    anyway - and the marker is byte-identical afterwards, because a GET that
    backfilled it would be a write (and an un-audited one). `Core` reports its
    subtree count (its own part plus the Accessories part).

    Mutation: read the tree out of `_bundle.groups` and this answer is flat; write
    the measured tree back into the marker and the byte comparison reds.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = build_fixture_project(client, headers, isolated_storage)
        before = raw_metadata(project["id"])
        assert json.loads(before)["_bundle"]["groups"] == FLAT_GROUPS

        tree = drift(client, headers, project["id"])
        after = raw_metadata(project["id"])

        served = nodes_by_path(tree["groups"])
        assert served["Core/Accessories"]["name"] == "Accessories", "the nested node is served"
        assert served["Core"]["members"] == 2, "Core's own part plus its child's"
        assert served["Core/Accessories"]["members"] == 1
        assert before == after, "a GET wrote nothing to the marker"


def test_the_call_runs_the_same_three_statements_as_before(
    isolated_storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The tree adds no statement: `known` stays 3 and every other state stays 2.

    The tree is built from the rows the ONE prefix SELECT already read, and the
    disk measurement is not SQL. A tree that queried membership again (or counted
    held models with its own SELECT) would make this 4.

    Mutation: one extra SELECT anywhere on the tree path and this reds; the stubbed
    comparison names the cause, because it measures the same route with the disk
    measurement replaced by a constant.
    """
    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = build_fixture_project(client, headers, isolated_storage)
        hand_made = create_project(client, headers, unique("Hand made"))

        with_tree = statements_for(lambda: drift(client, headers, project["id"]))
        monkeypatch.setattr(
            bundle_service, "project_groups", lambda root: {"groups": [], "truncated": False}
        )
        without_tree = statements_for(lambda: drift(client, headers, project["id"]))
        monkeypatch.undo()
        no_marker = statements_for(lambda: drift(client, headers, hand_made["id"]))

        assert with_tree == 3, "the caller's auth lookup, the project row, one prefix SELECT"
        assert without_tree == 3, "the tree is built from rows already read"
        assert no_marker == 2, "no marker means no prefix SELECT"


# --- the shared fixture -----------------------------------------------------


def test_the_committed_fixture_is_the_one_a_temp_tree_produces(
    isolated_storage: Path,
) -> None:
    """The fixture is generated, never hand-authored: this run rebuilds its tree.

    The temp tree is built FROM the fixture's own `members` list, scanned, held by
    a fresh project whose marker names the fixture's root, and the route's
    `root`/`groups`/`root_members`/`truncated` are compared to the file. With
    `CURIARIUM_WRITE_GROUP_FIXTURE=1` the same run rewrites the file and then
    SKIPS, exactly like `test_openapi_contract.py`, so a rewrite can never be
    mistaken for a verification.

    Mutation: hand-edit the fixture, or change the attribution/engine rule without
    regenerating, and the comparison reds.
    """
    rewriting = bool(os.environ.get(REWRITE_ENV_VAR))
    members = fixture_members()
    for member in members:
        assert member["id"] == _member_id(member["storage_path"]), (
            "the fixture's ids are derived from its paths, so a regeneration cannot churn them"
        )
        assert member["is_model"] == library_scan.is_counted_model(
            member["storage_path"], int(member["size"])
        ), "the fixture's own flag is the scan's rule, so a reader can filter by it"

    with TestClient(main.app) as client:
        headers = auth_header(client)
        project = build_fixture_project(client, headers, isolated_storage)

        tree = drift(client, headers, project["id"])

    produced = {
        "root": tree["root"],
        "members": members,
        "groups": tree["groups"],
        "root_members": tree["root_members"],
        "truncated": tree["truncated"],
    }

    if rewriting:
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(json.dumps(produced, indent=2) + "\n", encoding="utf-8")
        pytest.skip(f"rewrote {FIXTURE.name}; re-run without {REWRITE_ENV_VAR} to verify")

    assert produced == committed_fixture()
