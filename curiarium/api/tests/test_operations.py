"""The operations core (Mf-5t30): plan/review, queue, locks, resume, cancel, undo.

Why this file exists: the substrate below every future workflow is only worth
anything if its hard promises are measured, not asserted. So each demonstration
below is written so that a test which would ALSO pass with the feature absent is
not accepted:

* **plan/review** - the steps, the counts and every `excluded[]` reason are read
  off the wire for one real row; a response that dropped `excluded` fails.
* **idempotency, both ways** - the same key with the same plan answers the same
  operation id AND leaves exactly one row and one audit row (a fresh row per
  call would fail the row count); the same key with a different plan answers 409
  whose detail names both digests (a 202 would fail). A replay is answered from
  the key first, so it still answers the same operation after the operation
  itself moved the review the digest was taken over.
* **lock contention, both ways** - two operations declaring one path: one
  dispatch pass promotes exactly one (2 would fail) and the other holds NO lock
  row; two operations on disjoint paths both reach a `threading.Barrier(2)`
  inside their first step, which a serialised pair could never do (it would time
  out and fail both operations).
* **resume** - step 0's `result_json` is byte-identical across a fresh lifespan
  (a re-run rewrites it as `already_created`), and a step caught `running` is
  failed naming the step and its remaining count rather than re-run.
* **cancel between steps** - step 1 is blocked on an Event, so the cancel can
  only be honoured between steps: the running step completes, step 2 is
  `skipped`, the operation is `cancelled`.
* **undo then supersede** - the project row and its memberships go, the member
  files stay on disk, the asset rows are untouched, one `operation.undo` row is
  written; then a later operation over the same paths makes that undo a 409 that
  names the superseding id.
* **retention** - 205 old + 3 young terminal rows and 1 queued row: exactly 5 go,
  the queued row survives, and the pruned operation's audit row still answers
  `GET /audit?target=<id>`.
* **the boot's mount import** - the walk the server submits at boot is ONE
  operation row in the shared queue, submitted by `system`, offering no undo; its
  counters, mode, root, errors and skip reason are its step result (what the
  deleted `/imports/runs` surface used to answer); a client cannot plan it, and a
  row a crash left `running` is repaired by the ledger's own boot recovery and
  never re-walked.
* **acknowledgement (Mf-769p)** - a failure is acknowledged, never deleted: the
  row keeps its error, its finish time and its step's `result_json` byte-for-byte,
  a running or queued row is a 409 with a sentence, a second acknowledgement is ONE
  fact and ONE audit row, `unacknowledge` reverses it and carries the stamps it
  cleared into the audit log, the `acknowledged` filter answers
  false/true/both with absent meaning both, bulk `all_failed` is bounded by the
  limit the work chip reads, and reading the queue acknowledges nothing.

Auth is disabled in this file (monkeypatched, the same mode `test_permissions_matrix`
sweeps) because none of these demonstrations is about *who* may call the route -
the eleven role sweeps own that, parametrised from the matrix. What is proven
here about permissions is that the nine routes are classified and declared, that
the workflow->level table is the owner's rubric (Mf-215n: contribute unless the
action can REMOVE data), and that a caller cannot smuggle a step list in.

Oracle note (Mf-769p plan gate): the Oracle asked that the acknowledgement routes
join the ONE route-classification pin rather than getting a second one of their
own, so the number in that test's name moved 6 -> 9 with it and a tenth
/operations route cannot be born outside it.
"""

import json
import re
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError
from sqlmodel import Session, delete, select

import audit
import auth
import bundle_service
import db
import db_retry
import library_scan
import main
import mount_import
import operations_runner
import operations_service
import permissions
import vocabulary_service
from db import engine
from migrations import run_migrations
from models import (
    Asset,
    AssetFile,
    AuditEvent,
    Folder,
    Operation,
    OperationLock,
    OperationStep,
    Project,
    ProjectAsset,
)

WIDGET = "Widget"
GADGET = "Gadget"

# One tree with two groups (`""` for the row's own files and `docs/`), one image
# so the cover rule has a real face to pick, and one nested directory.
TREE = {
    f"{WIDGET}/part.stl": b"solid part\nendsolid part\n",
    f"{WIDGET}/other.stl": b"solid other\nendsolid other\n",
    f"{WIDGET}/render.png": b"\x89PNG\r\n\x1a\n" + bytes(96),
    f"{WIDGET}/docs/manual.pdf": b"%PDF-1.4\n% fake\n",
}
SECOND_TREE = {
    f"{GADGET}/frame.stl": b"solid frame\nendsolid frame\n",
}


def _iso(days_ago: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days_ago)).isoformat(timespec="microseconds")


def locked_error() -> OperationalError:
    """What SQLite hands SQLAlchemy when another connection holds the write lock."""
    return OperationalError("INSERT", {}, sqlite3.OperationalError("database is locked"))


# --- harness -----------------------------------------------------------------


def truncate_operations() -> None:
    """An empty ledger and an empty library: the test that reads a row made it.

    The database is one file for the whole run, so a leftover asset would collide
    on the unique `storage_path` index and a leftover project would 409 the next
    seed's name.
    """
    with Session(engine) as session:
        session.exec(delete(OperationStep))
        session.exec(delete(OperationLock))
        session.exec(delete(Operation))
        session.exec(delete(ProjectAsset))
        session.exec(delete(Project))
        session.exec(delete(AssetFile))
        session.exec(delete(Asset))
        session.commit()


@pytest.fixture(autouse=True)
def clean(monkeypatch: pytest.MonkeyPatch):
    """Migrations, an empty ledger, a temp storage root and auth off, per test.

    Every row is created by the test that reads it: the database is one file for
    the whole run, so a leftover operation would turn the next submit's 202 into
    a 409 (the idempotency key is unique) and a leftover project would 409 the
    next seed's name.
    """
    run_migrations(engine)
    truncate_operations()
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    operations_runner.set_step_guard(None)
    yield
    operations_runner.set_step_guard(None)
    operations_runner.wait_idle(timeout=15)
    truncate_operations()


@pytest.fixture()
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A temp storage root holding the real files the plan's rows name."""
    root = tmp_path / "storage"
    for relative, body in {**TREE, **SECOND_TREE}.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
    for module in (db,):
        monkeypatch.setattr(module, "STORAGE", root)
    return root


def seed_tree(root: Path, key: str = WIDGET) -> list[str]:
    """Register one directory tree's files as `asset` rows; returns the ids."""
    ids: list[str] = []
    with Session(engine) as session:
        for relative in sorted(TREE if key == WIDGET else SECOND_TREE):
            path = root / relative
            asset = Asset(
                id=str(uuid4()),
                name=path.stem,
                filename=path.name,
                mime="model/stl" if path.suffix == ".stl" else "application/octet-stream",
                size=len(path.read_bytes()),
                storage_path=relative,
            )
            session.add(asset)
            ids.append(asset.id)
        session.commit()
    return ids


@pytest.fixture()
def client() -> TestClient:
    with TestClient(main.app) as test_client:
        yield test_client


@pytest.fixture()
def seeded(storage: Path) -> list[str]:
    return seed_tree(storage, WIDGET)


def plan_of(client: TestClient, target: str = WIDGET, **extra) -> dict:
    body = {"workflow": "create-project", "target": target, **extra}
    response = client.post("/operations/plan", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def submit_of(client: TestClient, plan: dict, key: Optional[str] = None) -> dict:
    response = client.post(
        "/operations", json={"plan_id": plan["plan_id"], "idempotency_key": key or uuid4().hex}
    )
    assert response.status_code == 202, response.text
    return response.json()


def operation_of(client: TestClient, operation_id: str) -> dict:
    response = client.get(f"/operations/{operation_id}")
    assert response.status_code == 200, response.text
    return response.json()


def run_to_completion() -> None:
    """Dispatch and wait; the runner is a thread pool, so waiting is explicit."""
    operations_runner.dispatch_once()
    operations_runner.wait_idle(timeout=15)


def poll(client: TestClient, operation_id: str, wanted: str, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        body = operation_of(client, operation_id)
        if body["status"] == wanted:
            return body
        time.sleep(0.02)
    raise AssertionError(f"operation {operation_id} never reached {wanted}: {operation_of(client, operation_id)}")


def audit_rows(action: str, target: str = "") -> list[AuditEvent]:
    with Session(engine) as session:
        statement = select(AuditEvent).where(AuditEvent.action == action)
        if target:
            statement = statement.where(AuditEvent.target == target)
        return list(session.exec(statement.order_by(AuditEvent.created_at)))


def block_at(step_index: int, reached: threading.Event, release: threading.Event):
    """A step guard that reports it arrived and then blocks until released."""

    def guard(_operation, step) -> None:
        if step.step_index == step_index:
            reached.set()
            assert release.wait(timeout=10), "the test never released the blocked step"

    return guard


# --- plan and review ---------------------------------------------------------


def test_a_plan_names_its_steps_its_counts_and_its_exclusions(client: TestClient, seeded: list[str]) -> None:
    plan = plan_of(client)

    assert [step["op"] for step in plan["steps"]] == [
        "create-project",
        "verify-members",
        "verify-cover",
    ]
    assert [step["index"] for step in plan["steps"]] == [0, 1, 2]
    # `args` stay server-side: a plan that leaked them would let a client build
    # its own step list out of the review it was shown.
    assert all("args" not in step for step in plan["steps"])

    review = plan["review"]
    assert review["workflow"] == "create-project"
    assert review["target"] == WIDGET
    assert review["moves"] == 0
    assert review["deletes"] == 0
    assert review["creates"] == 1
    assert review["adopts"] == 4
    assert review["members"] == 4
    assert review["excluded"] == []
    assert review["existing_project_id"] is None
    # Two groups: the row's own files and the `docs/` directory.
    assert sorted(group["name"] for group in review["groups"]) == ["", "docs"]
    own = next(group for group in review["groups"] if group["name"] == "")
    assert own["members"] == 3
    assert own["models"] == 2
    # The image wins the cover over the models, and the reason says so.
    assert review["cover"]["reason"] == "largest-image"
    assert review["cover"]["rel_path"] == f"{WIDGET}/render.png"


def test_a_create_project_review_carries_an_empty_move_list_and_names_the_one_project(
    client: TestClient, seeded: list[str]
) -> None:
    """A create moves nothing, but it does name the one project it would make.

    A client may read `review.move_list` and `review.projects` unconditionally, so
    a create-project review answers both keys: `move_list` empty because nothing
    is relocated, and `projects` holding the single project the create would make,
    named from the plan's own name and rooted at the key. That single source is
    what the web's `createActionLabel` reads; the review is the only place the
    create's name is decided before the run.
    Mutation: drop `projects` from the planner and the review stops naming the
    project it will make.
    """
    review = plan_of(client)["review"]

    assert review["move_list"] == []
    # The request carries no `name`, so the project is named after the key's last
    # segment; `members` is the count the plan would attach, asserted against the
    # review's own count so the two can never disagree (and against the concrete
    # number, so a silently-zero census cannot pass).
    assert review["projects"] == [
        {"name": WIDGET, "root": WIDGET, "members": review["members"]}
    ]
    assert review["projects"][0]["members"] == 4
    # And the create's own two lists are still populated: the split's keys are
    # additive, not a replacement for `groups`/`cover`.
    assert review["groups"]
    assert review["cover"] is not None


# --- AC-9: a confirmed detection row is a create-project plan ----------------


KIT = "import/Kit"
KIT_GROUP = "grip-5461913"
KIT_TREE = {
    f"{KIT}/body.stl": b"solid body\nendsolid body\n",
    f"{KIT}/lid.stl": b"solid lid\nendsolid lid\n",
    f"{KIT}/{KIT_GROUP}/README.txt": (
        b"Grip\nCreated by Thingiverse user somebody\nLicensed under CC BY-NC\n"
    ),
    f"{KIT}/{KIT_GROUP}/grip.stl": b"solid grip\nendsolid grip\n",
}
KIT_OWN = {f"{KIT}/body.stl", f"{KIT}/lid.stl"}


def bundle_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A compound product on its own temp root: one row, one foreign weight group.

    MEASURED: `split-top-folders` recommended (not enactable) with `one-project` as
    the enactable alternative, and one group - `grip-5461913` - that carries another
    vendor's id and its own README, so it is BOTH `foreign` and `separable` and a
    legal exclusion.
    """
    root = tmp_path / "bundle-root"
    for relative, body in KIT_TREE.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
    for module, attribute, value in (
        (db, "STORAGE", root),
        (library_scan, "STORAGE", root),
        (bundle_service, "STORAGE", root),
    ):
        monkeypatch.setattr(module, attribute, value)
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors
    return root


def test_a_confirmed_rows_review_names_its_members_roles_and_exclusions(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-9. The review is the door's own evidence, and the run attaches exactly it.

    A confirmed detection row is the `create-project` operation now: the plan runs
    the create's READ half, so the review names the member count, the role census,
    the group breakdown and every exclusion WITH ITS REASON - and the run attaches
    the member set `resolve_create` decided, which is the set the operator approved.

    Mutation: build the review's member list from the folder instead of from the
    resolution and the excluded group's files land in the project; drop `by_role`
    and the operator cannot see the mix they are approving; attach the resolution's
    members WITHOUT the prefix filter and the exclusion becomes cosmetic.
    """
    bundle_root(tmp_path, monkeypatch)

    response = client.post(
        "/operations/plan",
        json={
            "workflow": "create-project",
            "target": KIT,
            "params": {
                "name": "Kit project",
                "bundle": {"shape": "one-project", "exclude_groups": [KIT_GROUP]},
            },
        },
    )
    assert response.status_code == 200, response.text
    plan = response.json()
    review = plan["review"]

    assert review["workflow"] == "create-project"
    assert review["target"] == KIT
    assert review["members"] == len(KIT_OWN)
    assert review["adopts"] == len(KIT_OWN)
    assert review["by_role"]["model"] == len(KIT_OWN)
    assert sum(review["by_role"].values()) == review["members"]
    assert {group["name"] for group in review["groups"]} == {""}
    assert [(entry["path"], bool(entry["reason"])) for entry in review["excluded"]] == [
        (f"{KIT}/{KIT_GROUP}", True)
    ], "an exclusion is named with its own path AND a reason, never a bare silences"

    operation = operation_of(client, submit_of(client, plan)["id"])
    while operation["status"] not in {"done", "failed"}:
        run_to_completion()
        operation = operation_of(client, operation["id"])
    assert operation["status"] == "done", operation

    with Session(engine) as session:
        project = session.exec(select(Project).where(Project.name == "Kit project")).one()
        attached = {
            asset.storage_path
            for asset in session.exec(
                select(Asset)
                .join(ProjectAsset, ProjectAsset.asset_id == Asset.id)
                .where(ProjectAsset.project_id == project.id)
            )
        }
    assert attached == KIT_OWN, "the run attached the reviewed set, exclusions and all"


def test_a_plan_excludes_a_child_directory_that_is_already_its_own_project(
    client: TestClient, seeded: list[str]
) -> None:
    with Session(engine) as session:
        session.add(
            Project(
                id=str(uuid4()),
                name="Widget Docs",
                metadata_json=json.dumps({"_bundle": {"key": f"{WIDGET}/docs", "origin": "detection"}}),
                created_at=_iso(0),
                updated_at=_iso(0),
            )
        )
        session.commit()

    review = plan_of(client)["review"]

    assert [entry["path"] for entry in review["excluded"]] == [f"{WIDGET}/docs"]
    assert review["excluded"][0]["reason"] == "this directory is already its own project"
    # The exclusion is not cosmetic: the child's file is no longer a member.
    assert review["members"] == 3
    assert review["adopts"] == 3


def test_a_plan_excludes_a_file_the_last_scan_flagged_missing(
    client: TestClient, seeded: list[str]
) -> None:
    with Session(engine) as session:
        asset = session.exec(select(Asset).where(Asset.storage_path == f"{WIDGET}/other.stl")).one()
        asset.missing_since = _iso(0)
        session.add(asset)
        session.commit()

    review = plan_of(client)["review"]

    excluded = {entry["path"]: entry["reason"] for entry in review["excluded"]}
    assert excluded == {
        f"{WIDGET}/other.stl": "the file is missing from disk (flagged by the last scan)"
    }
    assert review["members"] == 3


def test_a_plan_excludes_a_file_that_already_belongs_to_another_project(
    client: TestClient, seeded: list[str]
) -> None:
    other_asset = next(iter(seeded))
    with Session(engine) as session:
        project = Project(id=str(uuid4()), name="Elsewhere", created_at=_iso(0), updated_at=_iso(0))
        session.add(project)
        session.add(
            ProjectAsset(project_id=project.id, asset_id=other_asset, added_at=_iso(0))
        )
        session.commit()

    review = plan_of(client)["review"]

    excluded_path = sorted(asset.storage_path for asset in selected_assets())[0]
    assert review["excluded"] == [
        {
            "path": excluded_path,
            "reason": "already a member of project 'Elsewhere'",
            "count": 1,
            "paths": [excluded_path],
        }
    ]
    assert review["members"] == 3


def selected_assets() -> list[Asset]:
    with Session(engine) as session:
        return list(session.exec(select(Asset).order_by(Asset.storage_path)))


def test_a_plan_is_refused_for_an_unknown_workflow_and_an_unknown_row(client: TestClient, seeded: list[str]) -> None:
    unknown_workflow = client.post(
        "/operations/plan", json={"workflow": "reticulate-splines", "target": WIDGET}
    )
    assert unknown_workflow.status_code == 400
    assert "unknown workflow" in unknown_workflow.json()["detail"]

    no_such_row = client.post("/operations/plan", json={"workflow": "create-project", "target": "Nope"})
    assert no_such_row.status_code == 409
    assert no_such_row.json()["detail"] == "no registered files under 'Nope'"

    root = client.post("/operations/plan", json={"workflow": "create-project", "target": " / "})
    assert root.status_code == 409
    assert "library-relative directory key" in root.json()["detail"]


def test_a_plan_reports_an_existing_project_instead_of_offering_a_second_create(
    client: TestClient, seeded: list[str]
) -> None:
    with Session(engine) as session:
        session.add(
            Project(
                id=str(uuid4()),
                name=WIDGET,
                metadata_json=json.dumps({"_bundle": {"key": WIDGET, "origin": "detection"}}),
                created_at=_iso(0),
                updated_at=_iso(0),
            )
        )
        session.commit()

    review = plan_of(client)["review"]

    assert review["creates"] == 0
    assert review["existing_project_name"] == WIDGET
    assert review["existing_project_id"] is not None
    # A deduped create names its project in `existing_project_name`, never in
    # `projects`: each terminal state has exactly one field behind it and the two
    # are never both read.
    assert review["projects"] == []


def test_a_client_cannot_smuggle_a_step_list_in(client: TestClient, seeded: list[str]) -> None:
    plan = plan_of(client)

    smuggled_plan = client.post(
        "/operations/plan",
        json={"workflow": "create-project", "target": WIDGET, "steps": [{"op": "rm-rf"}]},
    )
    assert smuggled_plan.status_code == 422, smuggled_plan.text

    smuggled_submit = client.post(
        "/operations",
        json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex, "steps": [{"op": "rm-rf"}]},
    )
    assert smuggled_submit.status_code == 422, smuggled_submit.text


def test_a_stale_plan_is_refused_with_a_readable_reason(client: TestClient, seeded: list[str]) -> None:
    plan = plan_of(client)

    with Session(engine) as session:
        asset = session.exec(select(Asset).where(Asset.storage_path == f"{WIDGET}/part.stl")).one()
        asset.storage_path = f"{WIDGET}/parts/part.stl"
        session.add(asset)
        session.commit()

    stale = client.post("/operations", json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex})

    assert stale.status_code == 409
    assert stale.json()["detail"] == operations_service.STALE_PLAN_MESSAGE
    with Session(engine) as session:
        assert session.exec(select(Operation)).all() == [], "a stale plan must write nothing"


def test_a_plan_id_that_was_not_issued_by_this_server_is_a_400(client: TestClient, seeded: list[str]) -> None:
    for plan_id in ("not-a-plan", "", "eyJ2IjoxfQ.deadbeef"):
        response = client.post("/operations", json={"plan_id": plan_id, "idempotency_key": uuid4().hex})
        assert response.status_code == 400, (plan_id, response.text)
        assert response.json()["detail"] == operations_service.BAD_PLAN_MESSAGE


# --- idempotency -------------------------------------------------------------


def test_the_same_key_and_plan_answer_the_same_operation_once(client: TestClient, seeded: list[str]) -> None:
    plan = plan_of(client)
    key = uuid4().hex

    first = submit_of(client, plan, key)
    second = submit_of(client, plan, key)

    assert first["id"] == second["id"]
    assert first["status"] == "queued" == second["status"]
    with Session(engine) as session:
        assert len(session.exec(select(Operation)).all()) == 1
        assert len(session.exec(select(OperationStep)).all()) == 3
    assert len(audit_rows(audit.OPERATION_SUBMIT, first["id"])) == 1, "a replay must not write a second row"


def test_the_same_key_with_a_different_plan_is_a_409_naming_both_digests(
    client: TestClient, storage: Path, seeded: list[str]
) -> None:
    seed_tree(storage, GADGET)
    widget = plan_of(client, WIDGET)
    gadget = plan_of(client, GADGET)
    key = uuid4().hex
    submit_of(client, widget, key)

    conflict = client.post("/operations", json={"plan_id": gadget["plan_id"], "idempotency_key": key})

    assert conflict.status_code == 409
    detail = conflict.json()["detail"]
    with Session(engine) as session:
        stored = session.exec(select(Operation)).one()
    assert stored.plan_digest in detail
    assert "create-project" in detail
    assert f"'{WIDGET}'" in detail and f"'{GADGET}'" in detail


def test_the_key_is_asked_before_the_plan_is_recomputed(
    client: TestClient, storage: Path, seeded: list[str]
) -> None:
    plan = plan_of(client)
    key = uuid4().hex
    first = submit_of(client, plan, key)

    # One more registered file moves the digest the submitted plan id carries.
    body = b"solid extra\nendsolid extra\n"
    (storage / WIDGET / "extra.stl").write_bytes(body)
    with Session(engine) as session:
        session.add(
            Asset(
                id=str(uuid4()),
                name="extra",
                filename="extra.stl",
                mime="model/stl",
                size=len(body),
                storage_path=f"{WIDGET}/extra.stl",
            )
        )
        session.commit()

    with pytest.raises(HTTPException) as stale:
        operations_service.recompute_plan(plan["plan_id"])
    assert stale.value.status_code == 409
    assert stale.value.detail == operations_service.STALE_PLAN_MESSAGE

    replay = submit_of(client, plan, key)

    assert replay["id"] == first["id"]
    assert replay["status"] == first["status"]

    refused = client.post("/operations", json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex})

    assert refused.status_code == 409
    assert refused.json()["detail"] == operations_service.STALE_PLAN_MESSAGE
    with Session(engine) as session:
        assert len(session.exec(select(Operation)).all()) == 1
        assert len(session.exec(select(OperationStep)).all()) == 3
    assert len(audit_rows(audit.OPERATION_SUBMIT, first["id"])) == 1, "a replay must not write a second row"


def test_a_replay_of_a_finished_operation_answers_it_and_starts_no_second_one(
    client: TestClient, seeded: list[str]
) -> None:
    plan = plan_of(client)
    key = uuid4().hex
    first = submit_of(client, plan, key)
    run_to_completion()

    assert operation_of(client, first["id"])["status"] == "done"
    with Session(engine) as session:
        assert len(session.exec(select(Project)).all()) == 1
        project_id = session.exec(select(Project)).one().id
        members = {(row.project_id, row.asset_id) for row in session.exec(select(ProjectAsset))}
    assert {project for project, _ in members} == {project_id}, "the seeded members belong to that one project"

    replay = submit_of(client, plan, key)

    assert replay["id"] == first["id"]
    assert replay["status"] == "done"
    with Session(engine) as session:
        assert len(session.exec(select(Operation)).all()) == 1, "a replay must not queue a second operation"
        assert len(session.exec(select(OperationStep)).all()) == 3
        assert len(session.exec(select(Project)).all()) == 1, "a replay must not create a second project"
        replayed_members = {(row.project_id, row.asset_id) for row in session.exec(select(ProjectAsset))}
    assert replayed_members == members, "a replay must not add or drop a membership"
    assert len(audit_rows(audit.OPERATION_SUBMIT, first["id"])) == 1

    # The review now names the project this operation created, so the plan the
    # replay re-submitted would be refused as stale - which is why the key has
    # to be asked before the plan is recomputed.
    with pytest.raises(HTTPException) as stale:
        operations_service.recompute_plan(plan["plan_id"])
    assert stale.value.status_code == 409
    assert stale.value.detail == operations_service.STALE_PLAN_MESSAGE


def test_the_same_key_with_a_different_plan_is_a_409_after_the_first_one_finished(
    client: TestClient, storage: Path, seeded: list[str]
) -> None:
    seed_tree(storage, GADGET)
    key = uuid4().hex
    first = submit_of(client, plan_of(client, WIDGET), key)
    run_to_completion()
    gadget = plan_of(client, GADGET)

    conflict = client.post("/operations", json={"plan_id": gadget["plan_id"], "idempotency_key": key})

    assert conflict.status_code == 409
    detail = conflict.json()["detail"]
    with Session(engine) as session:
        stored = session.get(Operation, first["id"]).plan_digest
    assert stored in detail
    assert gadget["plan_id"].rsplit(".", 1)[1] in detail
    assert "create-project" in detail
    assert f"'{WIDGET}'" in detail and f"'{GADGET}'" in detail


def test_a_blank_idempotency_key_is_refused(client: TestClient, seeded: list[str]) -> None:
    plan = plan_of(client)
    response = client.post("/operations", json={"plan_id": plan["plan_id"], "idempotency_key": "  "})
    assert response.status_code == 400
    assert response.json()["detail"] == "idempotency_key is required"


# --- path locks --------------------------------------------------------------


def test_two_operations_over_one_path_queue_and_the_loser_holds_no_lock(
    client: TestClient, seeded: list[str]
) -> None:
    first = submit_of(client, plan_of(client))
    second = submit_of(client, plan_of(client))

    reached = threading.Event()
    release = threading.Event()
    operations_runner.set_step_guard(block_at(0, reached, release))
    try:
        assert operations_runner.dispatch_once() == 1, "both operations were dispatched over one path"
        assert reached.wait(timeout=10)
        assert operations_runner.dispatch_once() == 0, "a blocked operation was dispatched again"

        assert operation_of(client, first["id"])["status"] == "running"
        assert operation_of(client, second["id"])["status"] == "queued"
        with Session(engine) as session:
            held = session.exec(select(OperationLock)).all()
        assert [(row.path, row.operation_id) for row in held] == [(WIDGET, first["id"])], (
            "the queued operation must keep no lock rows of its own"
        )
    finally:
        release.set()
    operations_runner.wait_idle(timeout=15)

    assert operation_of(client, first["id"])["status"] == "done"
    assert operation_of(client, second["id"])["status"] == "queued"
    with Session(engine) as session:
        assert session.exec(select(OperationLock)).all() == [], "a finished operation must release its locks"

    run_to_completion()
    assert operation_of(client, second["id"])["status"] == "done"


def test_two_operations_over_disjoint_paths_run_at_the_same_time(
    client: TestClient, storage: Path, seeded: list[str]
) -> None:
    seed_tree(storage, GADGET)
    widget = submit_of(client, plan_of(client, WIDGET))
    gadget = submit_of(client, plan_of(client, GADGET))

    barrier = threading.Barrier(2, timeout=10)

    def guard(_operation, step) -> None:
        if step.step_index == 0:
            # Only two workers inside their first step at once can satisfy this;
            # a serialised pair raises BrokenBarrierError and both operations fail.
            barrier.wait()

    operations_runner.set_step_guard(guard)
    try:
        assert operations_runner.dispatch_once() == 2, "disjoint operations were serialised"
        operations_runner.wait_idle(timeout=15)
    finally:
        operations_runner.set_step_guard(None)

    for operation in (widget, gadget):
        body = operation_of(client, operation["id"])
        assert body["status"] == "done", body
        assert body["error"] is None


# --- cancel ------------------------------------------------------------------


def test_cancel_between_steps_finishes_the_step_and_skips_the_rest(client: TestClient, seeded: list[str]) -> None:
    operation = submit_of(client, plan_of(client))

    reached = threading.Event()
    release = threading.Event()
    operations_runner.set_step_guard(block_at(1, reached, release))
    try:
        assert operations_runner.dispatch_once() == 1
        assert reached.wait(timeout=10), "step 1 never started"

        cancelled = client.post(f"/operations/{operation['id']}/cancel")
        assert cancelled.status_code == 200, cancelled.text
        assert cancelled.json()["status"] == "cancelling"
    finally:
        release.set()
    operations_runner.wait_idle(timeout=15)

    body = poll(client, operation["id"], "cancelled")
    assert [step["status"] for step in body["steps"]] == ["done", "done", "skipped"]
    assert body["undo_state"] == "available", "a cancel must leave the steps that ran undoable"
    assert body["error"] is None
    rows = audit_rows(audit.OPERATION_CANCEL, operation["id"])
    assert len(rows) == 1
    assert rows[0].actor == audit.ACTOR_DISABLED_USERNAME
    assert json.loads(rows[0].detail_json) == {"previous": "running", "result": "cancelling"}

    again = client.post(f"/operations/{operation['id']}/cancel")
    assert again.status_code == 409
    assert "already" in again.json()["detail"]


def test_cancel_of_a_queued_operation_finishes_it_without_running_anything(
    client: TestClient, seeded: list[str]
) -> None:
    operation = submit_of(client, plan_of(client))

    response = client.post(f"/operations/{operation['id']}/cancel")

    assert response.status_code == 200
    assert response.json()["status"] == "cancelled"
    assert [step["status"] for step in response.json()["steps"]] == ["pending", "pending", "pending"]
    with Session(engine) as session:
        assert session.exec(select(Project)).all() == []
    rows = audit_rows(audit.OPERATION_CANCEL, operation["id"])
    assert len(rows) == 1
    # Both cancel branches write one shape: the state the caller found and the
    # state it is now, both plain strings.
    assert json.loads(rows[0].detail_json) == {"previous": "queued", "result": "cancelled"}


# --- resume ------------------------------------------------------------------


def test_resume_does_not_repeat_a_finished_step(client: TestClient, seeded: list[str]) -> None:
    operation = submit_of(client, plan_of(client))
    run_to_completion()
    done = operation_of(client, operation["id"])
    assert done["status"] == "done"
    assert json.loads(json.dumps(done["steps"][0]["result"])).get("created") is True
    first_result = done["steps"][0]["result"]
    project_id = first_result["project_id"]

    # Interrupted BETWEEN steps: step 0 finished, steps 1 and 2 never started.
    with Session(engine) as session:
        stored = session.get(Operation, operation["id"])
        stored.status = operations_service.STATUS_RUNNING
        stored.finished_at = None
        stored.undo_state = operations_service.UNDO_NONE
        stored.error = None
        session.add(stored)
        for index in (1, 2):
            step = session.exec(
                select(OperationStep).where(
                    OperationStep.operation_id == operation["id"],
                    OperationStep.step_index == index,
                )
            ).one()
            step.status = operations_service.STEP_PENDING
            step.result_json = None
            step.started_at = None
            step.finished_at = None
            session.add(step)
        session.commit()

    # A FRESH lifespan is the repair: `resume_on_startup` runs inside it.
    with TestClient(main.app):
        pass

    body = operation_of(client, operation["id"])
    assert body["status"] == "done", body
    assert body["steps"][0]["result"] == first_result, "the finished step was re-run"
    with Session(engine) as session:
        step_zero = session.exec(
            select(OperationStep).where(
                OperationStep.operation_id == operation["id"],
                OperationStep.step_index == 0,
            )
        ).one()
        assert json.loads(step_zero.result_json)["created"] is True
        projects = session.exec(select(Project)).all()
    assert [project.id for project in projects] == [project_id], "a re-run must not add a second project"


def test_resume_fails_a_step_that_was_caught_running_and_never_repeats_it(
    client: TestClient, seeded: list[str]
) -> None:
    operation = submit_of(client, plan_of(client))
    run_to_completion()
    body = operation_of(client, operation["id"])
    assert body["status"] == "done"

    # Interrupted INSIDE step 1: its outcome is unknown, so it must not be re-run.
    with Session(engine) as session:
        stored = session.get(Operation, operation["id"])
        stored.status = operations_service.STATUS_RUNNING
        stored.finished_at = None
        stored.undo_state = operations_service.UNDO_NONE
        session.add(stored)
        for index, status in ((1, operations_service.STEP_RUNNING), (2, operations_service.STEP_PENDING)):
            step = session.exec(
                select(OperationStep).where(
                    OperationStep.operation_id == operation["id"],
                    OperationStep.step_index == index,
                )
            ).one()
            step.status = status
            step.result_json = None
            step.started_at = _iso(0) if status == operations_service.STEP_RUNNING else None
            step.finished_at = None
            session.add(step)
        session.commit()

    with TestClient(main.app):
        pass

    repaired = operation_of(client, operation["id"])
    assert repaired["status"] == "failed"
    assert "verify-members" in repaired["error"]
    assert "1 step(s) not started" in repaired["error"]
    assert [step["status"] for step in repaired["steps"]] == ["done", "failed", "pending"]
    assert repaired["steps"][1]["error"] == "interrupted"
    assert repaired["undo_state"] == "available"
    assert len(audit_rows(audit.OPERATION_FAILED, operation["id"])) == 1


def test_resume_leaves_a_finished_operation_alone(client: TestClient, seeded: list[str]) -> None:
    operation = submit_of(client, plan_of(client))
    run_to_completion()
    before = operation_of(client, operation["id"])

    with TestClient(main.app):
        pass

    assert operation_of(client, operation["id"]) == before


# --- undo and supersede -------------------------------------------------------


def test_undo_deletes_the_project_and_never_the_files(
    client: TestClient, storage: Path, seeded: list[str]
) -> None:
    operation = submit_of(client, plan_of(client))
    run_to_completion()
    body = operation_of(client, operation["id"])
    assert body["status"] == "done"
    project_id = body["steps"][0]["result"]["project_id"]

    undone = client.post(f"/operations/{operation['id']}/undo")

    assert undone.status_code == 200, undone.text
    assert undone.json()["undone"] is True
    assert undone.json()["project_id"] == project_id
    assert operation_of(client, operation["id"])["undo_state"] == "undone"
    with Session(engine) as session:
        assert session.get(Project, project_id) is None
        assert session.exec(select(ProjectAsset).where(ProjectAsset.project_id == project_id)).all() == []
        assert len(session.exec(select(Asset)).all()) == len(seeded), "undo must not touch the asset rows"
    for relative in TREE:
        assert (storage / relative).exists(), f"undo deleted {relative} from disk"
    rows = audit_rows(audit.OPERATION_UNDO, operation["id"])
    assert len(rows) == 1
    assert json.loads(rows[0].detail_json)["project_id"] == project_id

    again = client.post(f"/operations/{operation['id']}/undo")
    assert again.status_code == 409
    assert again.json()["detail"] == "the operation has already been undone"


def test_the_create_project_undo_body_gains_only_the_two_additive_null_keys(
    client: TestClient, seeded: list[str]
) -> None:
    """The `OperationUndoOut` change is purely additive, and asserted rather than loosened.

    A create answers only the project it deleted, and leaves EVERY
    workflow-specific key null: `moves` and `projects_removed` (a split's),
    `members_removed` (an adopt's) and `asset_id`/`filename`/`assets_removed`/
    `folders_removed`/`entries_failed` (the two import legs') and
    `project_removed`/`payload_residue` (the attach-project and in-place extract
    legs') and `records_dropped`/`records_kept` (the enrich leg's). The key set
    below is
    EXACT, not a subset: a body that dropped `project_id`, or one that invented a
    zero for `moves`, `members_removed` or `assets_removed`, reds here with the
    whole shape in front of the reviewer.
    """
    operation = submit_of(client, plan_of(client))
    run_to_completion()

    undone = client.post(f"/operations/{operation['id']}/undo")

    assert undone.status_code == 200, undone.text
    body = undone.json()
    assert set(body) == {
        "operation_id",
        "undone",
        "project_id",
        "project_name",
        "moves",
        "projects_removed",
        "members_removed",
        "asset_id",
        "filename",
        "assets_removed",
        "folders_removed",
        "entries_failed",
        "project_removed",
        "payload_residue",
        "records_dropped",
        "records_kept",
        "restored",
        "skipped",
    }
    assert body["undone"] is True
    assert body["project_id"] is not None and body["project_name"] is not None
    assert body["moves"] is None
    assert body["projects_removed"] is None
    assert body["members_removed"] is None
    assert body["asset_id"] is None
    assert body["filename"] is None
    assert body["assets_removed"] is None
    assert body["folders_removed"] is None
    assert body["entries_failed"] is None
    assert body["project_removed"] is None
    assert body["payload_residue"] is None
    assert body["records_dropped"] is None
    assert body["records_kept"] is None
    assert body["restored"] is None
    assert body["skipped"] is None


def test_a_later_operation_over_the_same_paths_supersedes_the_earlier_undo(
    client: TestClient, seeded: list[str]
) -> None:
    first = submit_of(client, plan_of(client))
    run_to_completion()
    assert operation_of(client, first["id"])["undo_state"] == "available"

    second = submit_of(client, plan_of(client))
    run_to_completion()
    assert operation_of(client, second["id"])["status"] == "done"

    superseded = operation_of(client, first["id"])
    assert superseded["undo_state"] == "superseded"
    assert superseded["superseded_by"] == second["id"]

    refused = client.post(f"/operations/{first['id']}/undo")
    assert refused.status_code == 409
    detail = refused.json()["detail"]
    assert detail["superseded_by"] == second["id"]
    assert detail["undo_state"] == "superseded"
    assert second["id"] in detail["reason"]


def test_undo_of_a_failed_operation_covers_what_ran(client: TestClient, seeded: list[str]) -> None:
    operation = submit_of(client, plan_of(client))

    def guard(_operation, step) -> None:
        if step.step_index == 1:
            raise RuntimeError("the member set was not what the plan promised")

    operations_runner.set_step_guard(guard)
    run_to_completion()
    operations_runner.set_step_guard(None)

    failed = operation_of(client, operation["id"])
    assert failed["status"] == "failed"
    assert failed["error"] == "the member set was not what the plan promised"
    assert [step["status"] for step in failed["steps"]] == ["done", "failed", "pending"]
    assert failed["undo_state"] == "available"
    project_id = failed["steps"][0]["result"]["project_id"]

    undone = client.post(f"/operations/{operation['id']}/undo")

    assert undone.status_code == 200, undone.text
    with Session(engine) as session:
        assert session.get(Project, project_id) is None


def test_undo_is_refused_before_the_operation_finishes(client: TestClient, seeded: list[str]) -> None:
    operation = submit_of(client, plan_of(client))

    response = client.post(f"/operations/{operation['id']}/undo")

    assert response.status_code == 409
    assert response.json()["detail"] == "the operation has not finished"


# --- the queue's filters ------------------------------------------------------


def _queue_row(
    operation_id: str,
    *,
    workflow: str,
    target: str,
    submitted_by: str,
    status: str = "done",
    created: Optional[str] = None,
    error: Optional[str] = None,
    acknowledged_at: Optional[str] = None,
    acknowledged_by: Optional[str] = None,
) -> str:
    """Insert one queue row and return its id with the workflow, target and submitter named.

    `_operation_row` hardcodes all three, so a test about a filter OVER them cannot
    use it: every row it builds would answer the same question whatever the filter
    did. `error` and the two acknowledgement stamps are parameters for the same
    reason: the `acknowledged` filter is a question about them.
    """
    stamp = created or _iso(1)
    with Session(engine) as session:
        session.add(
            Operation(
                id=operation_id,
                workflow=workflow,
                target=target,
                plan_json=json.dumps({"paths": [], "steps": [], "review": {}}),
                plan_digest="d" * 64,
                idempotency_key=f"key-{operation_id}",
                status=status,
                submitted_by=submitted_by,
                request_id="-",
                created_at=stamp,
                finished_at=stamp if status in operations_service.TERMINAL_STATUSES else None,
                error=error,
                acknowledged_at=acknowledged_at,
                acknowledged_by=acknowledged_by,
            )
        )
        session.commit()
    return operation_id


def test_the_queue_filters_by_target(client: TestClient) -> None:
    """A same-workflow row on ANOTHER target must not answer a target filter.

    False state caught: a queue that ignored `target` and returned the whole page,
    so a client's "resume the operation for THIS target" would pick the Beta row
    for an Alpha question - the one answer that cannot be discovered to be wrong.
    """
    alpha_create = _queue_row(
        str(uuid4()), workflow="create-project", target="Alpha", submitted_by="alice"
    )
    beta_create = _queue_row(
        str(uuid4()), workflow="create-project", target="Beta", submitted_by="alice"
    )
    alpha_adopt = _queue_row(str(uuid4()), workflow="adopt", target="Alpha", submitted_by="bob")

    response = client.get("/operations", params={"target": "Alpha"})

    assert response.status_code == 200, response.text
    ids = {row["id"] for row in response.json()}
    assert ids == {alpha_create, alpha_adopt}
    assert beta_create not in ids, "a same-workflow row on another target answered the filter"

    narrowed = client.get("/operations", params={"target": "Alpha", "workflow": "adopt"})
    assert [row["id"] for row in narrowed.json()] == [alpha_adopt]


def test_the_queue_filters_by_submitter(client: TestClient) -> None:
    """Two users, one target: "only mine" must not be a claim about a page.

    False state caught: a submitter filter that is really a client-side scan of a
    truncated page, which would either miss the caller's own row or show another
    user's row for the same target.
    """
    alice_row = _queue_row(str(uuid4()), workflow="adopt", target="Alpha", submitted_by="alice")
    bob_row = _queue_row(str(uuid4()), workflow="adopt", target="Alpha", submitted_by="bob")

    mine = client.get("/operations", params={"submitted_by": "bob"})

    assert mine.status_code == 200, mine.text
    assert {row["id"] for row in mine.json()} == {bob_row}
    assert alice_row not in {row["id"] for row in mine.json()}, (
        "another user's row for the same target answered the submitter filter"
    )

    both = client.get("/operations", params={"submitted_by": "bob", "target": "Alpha"})
    assert [row["id"] for row in both.json()] == [bob_row]

    nobody = client.get("/operations", params={"submitted_by": "nobody"})
    assert nobody.status_code == 200 and nobody.json() == [], (
        "an unknown submitter must answer the empty page, not the whole one"
    )


def test_an_empty_filter_is_absent_not_a_value(client: TestClient) -> None:
    """`?submitted_by=`, `?state=` and `?workflow=` are ABSENT filters, and the
    emptiness is decided BEFORE the vocabulary check.

    False state caught: the queue's own default filters are `{state: "", workflow:
    "", submitted_by: ""}` (`EMPTY_FILTERS` in `useOperationsQueue.ts`), so every
    load sends all three. Read as VALUES they ask for a state, a workflow and a
    submitter that do not exist - a 200 with an empty page, which is the measured
    "No operations yet" panel. An empty string is not a vocabulary word and not a
    legal submitter, so it is dropped; it must not be refused with a 400 either,
    because that would turn the same default load red.
    """
    alice = _queue_row(
        str(uuid4()), workflow="adopt", target="Alpha", submitted_by="alice", created=_iso(1)
    )
    bob = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target="",
        submitted_by="bob",
        status="queued",
        created=_iso(2),
    )

    unfiltered = client.get("/operations")

    assert unfiltered.status_code == 200, unfiltered.text
    expected = [alice, bob]
    assert [row["id"] for row in unfiltered.json()] == expected

    for params in (
        {"submitted_by": ""},
        {"state": ""},
        {"workflow": ""},
        {"state": "", "workflow": "", "submitted_by": ""},
    ):
        response = client.get("/operations", params=params)
        assert response.status_code == 200, response.text
        assert [row["id"] for row in response.json()] == expected, (
            f"an empty filter ({params}) answered a different page than no filter"
        )

    # Emptiness is not a licence to accept the whole vocabulary: a non-empty
    # unknown value stays the client bug it always was.
    unknown_state = client.get("/operations", params={"state": "nope"})
    assert unknown_state.status_code == 400
    assert unknown_state.json()["detail"] == "unknown state"
    unknown_workflow = client.get("/operations", params={"workflow": "nope"})
    assert unknown_workflow.status_code == 400
    assert unknown_workflow.json()["detail"] == "unknown workflow"


def test_the_new_filters_compose_with_state_and_the_page(client: TestClient) -> None:
    """Filters narrow BEFORE the page, and the empty string is the library root.

    False state caught: a filter applied to the rows after `offset`/`limit` sliced
    the unfiltered table, which answers a shorter page (or another row entirely)
    while still looking filtered. The old guards are measured beside it because a
    new parameter must not weaken the validation the route already had.
    """
    newest = _queue_row(
        str(uuid4()), workflow="create-project", target="Alpha", submitted_by="a", created=_iso(5)
    )
    queued = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target="Alpha",
        submitted_by="a",
        status="queued",
        created=_iso(4),
    )
    second = _queue_row(
        str(uuid4()), workflow="adopt", target="Alpha", submitted_by="a", created=_iso(3)
    )
    failed = _queue_row(
        str(uuid4()),
        workflow="adopt",
        target="Alpha",
        submitted_by="a",
        status="failed",
        created=_iso(2),
    )
    third = _queue_row(
        str(uuid4()), workflow="adopt", target="Alpha", submitted_by="a", created=_iso(1)
    )

    page = client.get(
        "/operations", params={"target": "Alpha", "state": "done", "limit": 1, "offset": 1}
    )

    assert page.status_code == 200, page.text
    assert [row["id"] for row in page.json()] == [second], (
        "the second DONE row under this target is what page 2 of the filtered set holds"
    )
    assert {newest, queued, failed, third}.isdisjoint({row["id"] for row in page.json()})

    unknown_workflow = client.get("/operations", params={"workflow": "nope"})
    assert unknown_workflow.status_code == 400
    assert unknown_workflow.json()["detail"] == "unknown workflow"
    unknown_state = client.get("/operations", params={"state": "nope"})
    assert unknown_state.status_code == 400
    assert unknown_state.json()["detail"] == "unknown state"

    # `""` is a legal target - the library root - so it must be a filter, not an
    # absent one: a truthiness check here would answer BOTH rows below.
    root_row = _queue_row(str(uuid4()), workflow="library-scan", target="", submitted_by="a")
    _queue_row(str(uuid4()), workflow="library-scan", target="Alpha", submitted_by="a")

    root = client.get("/operations?target=")

    assert root.status_code == 200, root.text
    assert [row["id"] for row in root.json()] == [root_row]

    # The submitter twin, and the OTHER way round: `""` is not a legal submitter,
    # so `?submitted_by=` is the ABSENT filter - the same page as no filter. A
    # truthiness fix applied to `target` as well would answer the empty page here.
    assert [row["id"] for row in client.get("/operations?submitted_by=").json()] == [
        row["id"] for row in client.get("/operations").json()
    ], "an empty submitter filtered instead of being absent"


# --- acknowledgement (Mf-769p) ------------------------------------------------
#
# An acknowledgement is a FACT, not a deletion: the row keeps its error, its
# finish time and its steps, and only the two stamps move. Auth is off in this
# file, so the actor is `audit.ACTOR_DISABLED_USERNAME`; the real-account
# contributor/viewer assertions live in `test_contributor_role.py`.

FAILED_SENTENCE = "the member set was not what the plan promised"
STEP_RESULT_JSON = '{"project_id": "p1", "created": true}'


def _failed_operation() -> str:
    """One FAILED terminal row with a finished step, inserted into the ledger.

    The step's `result_json` is the point: an acknowledgement must leave it
    byte-identical. Building the row directly keeps the test about the
    acknowledgement rather than about the runner, and leaves no project row
    behind.
    """
    operation_id = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target=WIDGET,
        submitted_by="alice",
        status="failed",
        error=FAILED_SENTENCE,
    )
    with Session(engine) as session:
        session.add(
            OperationStep(
                operation_id=operation_id,
                step_index=0,
                op="create-project",
                status=operations_service.STEP_DONE,
                result_json=STEP_RESULT_JSON,
            )
        )
        session.commit()
    return operation_id


def _stored_row(operation_id: str) -> dict:
    """The raw operation row plus its first step's stored `result_json` text.

    The wire shape decodes `result_json` into a dict, so "byte-identical" can only
    be asserted on the stored text - which is also what the resume path reads.
    """
    with Session(engine) as session:
        operation = session.get(Operation, operation_id)
        assert operation is not None, operation_id
        step = session.exec(
            select(OperationStep).where(OperationStep.operation_id == operation_id)
        ).first()
        return {
            "status": operation.status,
            "error": operation.error,
            "finished_at": operation.finished_at,
            "acknowledged_at": operation.acknowledged_at,
            "acknowledged_by": operation.acknowledged_by,
            "result_json": step.result_json if step is not None else None,
        }


def test_a_failed_operation_can_be_acknowledged_and_the_row_is_not_rewritten(
    client: TestClient,
) -> None:
    """AC-1/AC-2: acknowledging names when and by whom, and rewrites nothing.

    False states caught: an acknowledgement that deletes the row or clears its
    error (the failure is the fact being acknowledged, not noise), one that
    re-serialises the step's `result_json` while "just touching" the row, and one
    that fails to name the actor or the operation in the audit log.
    """
    operation_id = _failed_operation()
    before = _stored_row(operation_id)
    assert before["result_json"] == STEP_RESULT_JSON

    response = client.post(f"/operations/{operation_id}/acknowledge")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["acknowledged_by"] == audit.ACTOR_DISABLED_USERNAME
    assert body["acknowledged_at"] is not None

    after = _stored_row(operation_id)
    assert after["status"] == before["status"] == "failed"
    assert after["error"] == before["error"] == FAILED_SENTENCE
    assert after["finished_at"] == before["finished_at"]
    assert after["result_json"] == before["result_json"] == STEP_RESULT_JSON, (
        "the acknowledgement rewrote the step result it was recording a fact about"
    )

    rows = audit_rows(audit.OPERATION_ACKNOWLEDGE, operation_id)
    assert len(rows) == 1
    assert rows[0].target == operation_id
    assert rows[0].actor == audit.ACTOR_DISABLED_USERNAME
    detail = json.loads(rows[0].detail_json)
    assert detail["workflow"] == "create-project"
    assert detail["status"] == "failed"
    assert detail["bulk"] is False


def test_acknowledging_a_running_operation_is_a_409_with_a_sentence(client: TestClient) -> None:
    """AC-3: a row that has not finished is refused, and the sentence names why.

    False states caught: a 200 that stamps a row still in flight (the chip would
    lose a failure that has not happened yet), and a bare 409 whose detail does
    not say which status the caller found.
    """
    running_id = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target=WIDGET,
        submitted_by="alice",
        status="running",
        created=_iso(2),
    )
    queued_id = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target=WIDGET,
        submitted_by="alice",
        status="queued",
        created=_iso(1),
    )

    running = client.post(f"/operations/{running_id}/acknowledge")
    assert running.status_code == 409, running.text
    assert running.json()["detail"] == (
        "the operation is still running; only a finished operation can be acknowledged"
    )
    queued = client.post(f"/operations/{queued_id}/acknowledge")
    assert queued.status_code == 409, queued.text
    assert queued.json()["detail"] == (
        "the operation is still queued; only a finished operation can be acknowledged"
    )

    assert _stored_row(running_id)["acknowledged_at"] is None
    assert _stored_row(queued_id)["acknowledged_at"] is None
    # Scoped by target: the audit table is never truncated (its triggers refuse
    # DELETE), so another test's acknowledgement rows are already in it.
    assert audit_rows(audit.OPERATION_ACKNOWLEDGE, running_id) == []
    assert audit_rows(audit.OPERATION_ACKNOWLEDGE, queued_id) == []


def test_acknowledging_twice_is_one_fact_and_one_audit_event(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-4: a second acknowledgement rewrites no stamp and writes no second row.

    False states caught: a second `now()` overwriting the first acknowledgement's
    time (the audit log would disagree with the row about when it happened), and a
    second audit row for one fact. The clock is moved between the calls so the
    "same acknowledged_at" assertion cannot pass by two reads landing in the same
    microsecond.
    """
    operation_id = _failed_operation()
    first = client.post(f"/operations/{operation_id}/acknowledge")
    assert first.status_code == 200, first.text

    monkeypatch.setattr(
        operations_service, "now", lambda: "2099-01-01T00:00:00.000000+00:00"
    )
    second = client.post(f"/operations/{operation_id}/acknowledge")

    assert second.status_code == 200, second.text
    assert second.json()["acknowledged_at"] == first.json()["acknowledged_at"]
    assert second.json()["acknowledged_by"] == audit.ACTOR_DISABLED_USERNAME
    assert len(audit_rows(audit.OPERATION_ACKNOWLEDGE, operation_id)) == 1


def test_unacknowledge_restores_the_failure_and_records_the_reversal(client: TestClient) -> None:
    """AC-5: reversing clears the stamps and leaves the ack AND its reversal in the log.

    False states caught: an unacknowledge that clears the error along with the
    stamps, one that writes no audit row (the acknowledgement would silently
    vanish from the record), and one whose second call writes a second row for a
    reversal that did not happen.
    """
    operation_id = _failed_operation()
    acked = client.post(f"/operations/{operation_id}/acknowledge")
    assert acked.status_code == 200, acked.text
    acknowledged_at = acked.json()["acknowledged_at"]
    acknowledged = _stored_row(operation_id)

    response = client.post(f"/operations/{operation_id}/unacknowledge")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["acknowledged_at"] is None
    assert body["acknowledged_by"] is None
    assert body["status"] == "failed"
    assert body["error"] == FAILED_SENTENCE
    assert body["finished_at"] == acknowledged["finished_at"]
    assert body["steps"][0]["result"] == json.loads(STEP_RESULT_JSON)

    rows = audit_rows(audit.OPERATION_UNACKNOWLEDGE, operation_id)
    assert len(rows) == 1
    detail = json.loads(rows[0].detail_json)
    assert detail["previous_acknowledged_at"] == acknowledged_at
    assert detail["previous_acknowledged_by"] == audit.ACTOR_DISABLED_USERNAME
    assert detail["workflow"] == "create-project"
    assert detail["status"] == "failed"

    again = client.post(f"/operations/{operation_id}/unacknowledge")
    assert again.status_code == 200, again.text
    assert again.json()["acknowledged_at"] is None
    assert len(audit_rows(audit.OPERATION_UNACKNOWLEDGE, operation_id)) == 1, (
        "reversing an acknowledgement twice wrote a second audit row"
    )
    assert len(audit_rows(audit.OPERATION_ACKNOWLEDGE, operation_id)) == 1, (
        "the acknowledgement is a fact and stays in the log after its reversal"
    )


def test_the_acknowledged_filter_answers_false_true_and_both(client: TestClient) -> None:
    """AC-7: false/true/both, absent means both, unknown is a 400, empty is absent.

    False states caught: an absent filter defaulting to false (the scan door and
    the imports queue would silently lose an acknowledged failure), an empty value
    read as a vocabulary word (the client's own default filters would 400), and a
    `both` that returns only one side.
    """
    unacked = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target=WIDGET,
        submitted_by="alice",
        status="failed",
        created=_iso(1),
        error=FAILED_SENTENCE,
    )
    acked = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target=WIDGET,
        submitted_by="alice",
        status="failed",
        created=_iso(2),
        error=FAILED_SENTENCE,
        acknowledged_at=_iso(2),
        acknowledged_by="bob",
    )

    unacknowledged = client.get("/operations", params={"state": "failed", "acknowledged": "false"})
    assert unacknowledged.status_code == 200, unacknowledged.text
    assert [row["id"] for row in unacknowledged.json()] == [unacked], (
        "acknowledged=false answered an acknowledged row or hid an unacknowledged one"
    )

    acknowledged = client.get("/operations", params={"state": "failed", "acknowledged": "true"})
    assert acknowledged.status_code == 200, acknowledged.text
    assert [row["id"] for row in acknowledged.json()] == [acked]
    assert acknowledged.json()[0]["acknowledged_by"] == "bob"
    assert acknowledged.json()[0]["acknowledged_at"] is not None

    both = client.get("/operations", params={"state": "failed", "acknowledged": "both"})
    assert both.status_code == 200, both.text
    assert [row["id"] for row in both.json()] == [unacked, acked]
    by_id = {row["id"]: row for row in both.json()}
    assert by_id[acked]["acknowledged_at"] is not None
    assert by_id[unacked]["acknowledged_at"] is None

    absent = client.get("/operations", params={"state": "failed"})
    assert absent.status_code == 200, absent.text
    assert [row["id"] for row in absent.json()] == [unacked, acked], (
        "an absent acknowledged filter must mean both, not false"
    )
    empty = client.get("/operations", params={"state": "failed", "acknowledged": ""})
    assert empty.status_code == 200, empty.text
    assert [row["id"] for row in empty.json()] == [unacked, acked], (
        "?acknowledged= is an absent filter, not a 400 and not a value"
    )

    unknown = client.get("/operations", params={"acknowledged": "nope"})
    assert unknown.status_code == 400, unknown.text
    assert unknown.json()["detail"] == "unknown acknowledged"


def test_bulk_acknowledge_by_ids_acknowledges_only_the_terminal_ones(client: TestClient) -> None:
    """AC-6: an explicit id list stamps the finished rows and skips the rest.

    False states caught: a bulk path that stamps a running row (the chip would
    lose a failure still in flight), one that answers the unknown id as if it had
    been acknowledged, a duplicate id stamped twice, and a repeated call writing a
    second audit row for the same fact.
    """
    failed_one = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target=WIDGET,
        submitted_by="alice",
        status="failed",
        created=_iso(3),
        error=FAILED_SENTENCE,
    )
    done_one = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target=WIDGET,
        submitted_by="alice",
        status="done",
        created=_iso(2),
    )
    running = _queue_row(
        str(uuid4()),
        workflow="create-project",
        target=WIDGET,
        submitted_by="alice",
        status="running",
        created=_iso(1),
    )
    unknown = str(uuid4())

    response = client.post(
        "/operations/acknowledge",
        json={"ids": [failed_one, done_one, running, unknown, failed_one]},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert sorted(body["acknowledged"]) == sorted([failed_one, done_one])
    assert body["acknowledged"].count(failed_one) == 1, "a duplicated id was stamped twice"
    assert body["already_acknowledged"] == []
    assert sorted(body["skipped"]) == sorted([running, unknown])

    assert _stored_row(running)["acknowledged_at"] is None
    assert _stored_row(failed_one)["acknowledged_by"] == audit.ACTOR_DISABLED_USERNAME
    assert _stored_row(done_one)["acknowledged_at"] is not None
    for stamped in (failed_one, done_one):
        rows = audit_rows(audit.OPERATION_ACKNOWLEDGE, stamped)
        assert len(rows) == 1, (stamped, [row.action for row in rows])
        assert json.loads(rows[0].detail_json)["bulk"] is True
    assert audit_rows(audit.OPERATION_ACKNOWLEDGE, running) == []

    repeat = client.post("/operations/acknowledge", json={"ids": [failed_one, running]})
    assert repeat.status_code == 200, repeat.text
    assert repeat.json()["acknowledged"] == []
    assert repeat.json()["already_acknowledged"] == [failed_one]
    assert repeat.json()["skipped"] == [running]
    assert len(audit_rows(audit.OPERATION_ACKNOWLEDGE, failed_one)) == 1, (
        "a repeated bulk acknowledgement wrote a second audit row"
    )


def test_bulk_acknowledge_all_failed_is_bounded_by_the_chips_limit(client: TestClient) -> None:
    """AC-6: all_failed stamps exactly the rows the chip counted, newest first.

    51 unacknowledged failures against a limit of 50: the newest 50 are stamped,
    the oldest is left for a second call. False states caught: an unbounded sweep
    (the request would take longer than the chip's own read and could not be
    answered in one page), and an oldest-first sweep, which would acknowledge a
    stale tail while the chip still counted the newest rows.
    """
    ids = [
        _queue_row(
            str(uuid4()),
            workflow="create-project",
            target=WIDGET,
            submitted_by="alice",
            status="failed",
            created=_iso(days + 1),
            error=FAILED_SENTENCE,
        )
        for days in range(51)
    ]
    # `_iso(1)` is yesterday and `_iso(51)` is 51 days ago, so `ids[0]` is the
    # newest row and `ids[-1]` the oldest.

    first = client.post("/operations/acknowledge", json={"all_failed": True})

    assert first.status_code == 200, first.text
    body = first.json()
    assert operations_service.ACKNOWLEDGE_LIMIT == 50
    assert body["acknowledged"] == ids[:50], (
        "all_failed must stamp the newest ACKNOWLEDGE_LIMIT rows, newest first"
    )
    assert body["already_acknowledged"] == []
    assert body["skipped"] == []
    assert _stored_row(ids[-1])["acknowledged_at"] is None
    # These 51 ids are this test's own: the audit table keeps every earlier test's
    # rows, so the count is taken over the targets this sweep could have stamped.
    swept = set(ids)
    stamped = [row for row in audit_rows(audit.OPERATION_ACKNOWLEDGE) if row.target in swept]
    assert len(stamped) == 50

    second = client.post("/operations/acknowledge", json={"all_failed": True})
    assert second.status_code == 200, second.text
    assert second.json()["acknowledged"] == [ids[-1]], (
        "the second call must take the one failure the first one left"
    )
    stamped = [row for row in audit_rows(audit.OPERATION_ACKNOWLEDGE) if row.target in swept]
    assert len(stamped) == 51


def _repo_path(*parts: str) -> Path:
    """Locate a repo-root file from either the host or the API image layout."""
    for parent in Path(__file__).resolve().parents:
        candidate = parent.joinpath(*parts)
        if candidate.exists():
            return candidate
    pytest.skip(f"{'/'.join(parts)} is outside the API image build context")


def test_the_bulk_limit_is_the_limit_the_chip_reads() -> None:
    """AC-6: the API's ACKNOWLEDGE_LIMIT is the chip's FAILED_WORK_LIMIT.

    Two constants in two languages decide one number: how many failed rows the
    work chip counted, and how many a bulk acknowledgement sweeps. If they drift
    the bulk request acknowledges rows the chip never counted, or leaves counted
    ones behind. This is a host-only guard: the API image build context is
    `curiarium/api`, so `_repo_path` skips there.
    """
    path = _repo_path("curiarium", "web", "src", "ui", "operations", "useActiveWork.ts")
    text = path.read_text(encoding="utf-8")

    match = re.search(r"FAILED_WORK_LIMIT\s*=\s*(\d+)", text)
    assert match is not None, "useActiveWork.ts no longer declares FAILED_WORK_LIMIT"
    assert int(match.group(1)) == operations_service.ACKNOWLEDGE_LIMIT, (
        f"the chip reads {match.group(1)} failed rows; the API acknowledges "
        f"{operations_service.ACKNOWLEDGE_LIMIT} per bulk request"
    )


def test_the_bulk_request_must_name_ids_or_all_failed(client: TestClient) -> None:
    """AC-6: an empty or contradictory bulk body is a 422; `ids: []` is a no-op.

    False states caught: an empty body read as "every failure" (a silent
    library-wide sweep), `all_failed: false` accepted as a selection, and an empty
    id list refused as malformed when it is a legal shape that names nothing.
    """
    before = len(audit_rows(audit.OPERATION_ACKNOWLEDGE))
    for body in (
        {},
        {"all_failed": False},
        {"ids": [str(uuid4())], "all_failed": True},
    ):
        response = client.post("/operations/acknowledge", json=body)
        assert response.status_code == 422, (body, response.status_code, response.text)

    empty = client.post("/operations/acknowledge", json={"ids": []})
    assert empty.status_code == 200, empty.text
    assert empty.json() == {"acknowledged": [], "already_acknowledged": [], "skipped": []}
    assert len(audit_rows(audit.OPERATION_ACKNOWLEDGE)) == before, (
        "a refused or empty bulk request wrote an acknowledgement row"
    )


def test_reading_the_queue_never_acknowledges_a_failure(client: TestClient) -> None:
    """AC-14: two reads of the failed queue leave the failure unacknowledged.

    False states caught: a route that acknowledges whatever it lists, or a
    filter that stamps rows as a side effect of answering - the chip and the
    queue must only ever READ.
    """
    operation_id = _failed_operation()

    for _attempt in range(2):
        response = client.get("/operations", params={"state": "failed"})
        assert response.status_code == 200, response.text
        assert [row["id"] for row in response.json()] == [operation_id]
        assert response.json()[0]["acknowledged_at"] is None

    stored = _stored_row(operation_id)
    assert stored["acknowledged_at"] is None
    assert stored["acknowledged_by"] is None
    assert audit_rows(audit.OPERATION_ACKNOWLEDGE, operation_id) == []


# --- retention ---------------------------------------------------------------


def test_prune_keeps_the_newest_200_old_rows_and_every_young_one(
    client: TestClient, seeded: list[str]
) -> None:
    old_ids = [str(uuid4()) for _ in range(205)]
    young_ids = [str(uuid4()) for _ in range(3)]
    queued_id = str(uuid4())
    with Session(engine) as session:
        for operation_id in old_ids:
            session.add(
                _operation_row(operation_id, "done", created=_iso(40), finished=_iso(40))
            )
        for operation_id in young_ids:
            session.add(_operation_row(operation_id, "done", created=_iso(1), finished=_iso(1)))
        session.add(_operation_row(queued_id, "queued", created=_iso(60), finished=None))
        for operation_id in old_ids + young_ids:
            session.add(
                OperationStep(
                    operation_id=operation_id,
                    step_index=0,
                    op="create-project",
                    status=operations_service.STEP_DONE,
                )
            )
            session.add(
                OperationLock(path=f"Row/{operation_id}", operation_id=operation_id, created_at=_iso(40))
            )
        session.commit()

    # The audit table is the permanent record: one row on an operation about to be pruned.
    audit.record(
        audit.Event(audit.OPERATION_SUBMIT, old_ids[0], {"workflow": "create-project"}),
        ctx=audit.runner_context(),
    )

    deleted = operations_service.prune()

    assert deleted == 5, "205 old terminal rows against a 200 row window is exactly 5"
    with Session(engine) as session:
        remaining = {row.id for row in session.exec(select(Operation))}
    assert queued_id in remaining, "a queued row must never be pruned"
    assert set(young_ids) <= remaining
    assert len(remaining) == 200 + 3 + 1
    # The oldest five of the old set are the ones that went.
    assert set(old_ids[:5]).isdisjoint(remaining)
    assert set(old_ids[5:]) <= remaining
    with Session(engine) as session:
        orphans = session.exec(
            select(OperationStep).where(OperationStep.operation_id.in_(old_ids[:5]))
        ).all()
        locks = session.exec(
            select(OperationLock).where(OperationLock.operation_id.in_(old_ids[:5]))
        ).all()
    assert orphans == [] and locks == [], "a pruned operation must take its steps and locks with it"

    kept = client.get("/audit", params={"target": old_ids[0]})
    assert kept.status_code == 200, kept.text
    assert kept.json()["total"] == 1, "the audit row is the permanent record of a pruned operation"


def _operation_row(operation_id: str, status: str, *, created: str, finished: Optional[str]) -> Operation:
    return Operation(
        id=operation_id,
        workflow="create-project",
        target="Row",
        plan_json=json.dumps({"paths": ["Row"], "steps": [], "review": {}}),
        plan_digest="d" * 64,
        idempotency_key=f"key-{operation_id}",
        status=status,
        submitted_by="tester",
        request_id="-",
        created_at=created,
        finished_at=finished,
    )


# --- the boot's mount import (Mf-i9ko) ---------------------------------------
#
# The startup walk is a `mount-import` OPERATION now, not an `import_run` row: the
# boot submits it (`submitted_by == "system"`, one row per boot) and the runner is
# the thread the walk used to be. These demonstrations stand where
# `tests/test_import_runs.py` stood. The fixture below is a COPY of
# `test_mount_import.py`'s rather than an import of it: the two modules clean up
# different rows, and a shared fixture would make one module's teardown
# responsible for the other's.


@pytest.fixture
def mount_and_storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """A temp mount and a temp storage root, with every row a walk creates removed.

    The walk writes asset AND folder rows into the shared session database, so
    both are snapshotted and deleted; `library_scan.STORAGE` is patched because
    copy mode mirrors the mount into the storage root and reads it back.
    """
    mount = tmp_path / "mount"
    storage = tmp_path / "storage"
    mount.mkdir()
    storage.mkdir()
    monkeypatch.setattr(mount_import, "MOUNT_IMPORT_PATH", str(mount))
    monkeypatch.setattr(mount_import, "MOUNT_IMPORT_EXTS_RAW", "")
    monkeypatch.setattr(mount_import, "MOUNT_IMPORT_INCLUDE_HIDDEN", False)
    monkeypatch.setattr(mount_import, "MOUNT_IMPORT_COPY", True)
    monkeypatch.setattr(mount_import, "MOUNT_IMPORT_ENABLED", True)
    # The module globals decide, never a leftover row in the shared settings
    # table: the suite shares one database, and a `mount_import_enabled` /
    # `mount_import_copy` row another module wrote would silently decide both
    # the mode and whether the boot submits at all (which is what
    # `mount_import_should_run()` asks, and it is consulted by a real lifespan).
    monkeypatch.setattr(mount_import, "get_mount_import_copy", lambda default: default)
    monkeypatch.setattr(mount_import, "get_mount_import_enabled", lambda default: default)
    monkeypatch.setattr(library_scan, "STORAGE", storage)

    with Session(engine) as session:
        asset_ids_before = {asset.id for asset in session.exec(select(Asset))}
        folder_ids_before = {folder.id for folder in session.exec(select(Folder))}
    yield mount, storage
    with Session(engine) as session:
        for asset in list(session.exec(select(Asset))):
            if asset.id not in asset_ids_before:
                session.delete(asset)
        for folder in list(session.exec(select(Folder))):
            if folder.id not in folder_ids_before:
                session.delete(folder)
        session.commit()


def _write_mount(mount: Path, relative: str, payload: bytes = b"solid part\nendsolid part\n") -> Path:
    """Put one file under the temp mount."""
    path = mount / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    return path


def _mount_import_rows() -> list[Operation]:
    """Every `mount-import` row in the ledger, oldest first."""
    with Session(engine) as session:
        statement = (
            select(Operation)
            .where(Operation.workflow == "mount-import")
            .order_by(Operation.created_at, Operation.id)
        )
        return list(session.exec(statement))


def _steps_of(operation_id: str) -> list[OperationStep]:
    """One operation's steps, in step order."""
    with Session(engine) as session:
        statement = (
            select(OperationStep)
            .where(OperationStep.operation_id == operation_id)
            .order_by(OperationStep.step_index)
        )
        return list(session.exec(statement))


def _library_rows() -> tuple[set, set]:
    """Every asset's (id, storage path) and every folder id: what a walk writes."""
    with Session(engine) as session:
        assets = {(asset.id, asset.storage_path) for asset in session.exec(select(Asset))}
        folders = {folder.id for folder in session.exec(select(Folder))}
    return assets, folders


def _run_mount_import() -> Operation:
    """Submit the boot's walk and run it inline, the way a boot without a pool does.

    `operations_runner.run_operation` and not `dispatch_once`: the pool is off in
    the suite, so this is the same inline fallback `start_mount_import` takes.
    """
    operation, created = operations_service.submit_mount_import()
    assert created is True, "the boot's submit answered an existing row instead of making one"
    operations_runner.run_operation(operation.id)
    return operation


def test_a_mount_import_leaves_one_operation_row_with_its_counters(
    client: TestClient, mount_and_storage
) -> None:
    """The walk's whole answer is ONE operation row, and the queue is where it is read.

    `test_import_runs.py::test_real_run_persists_counters_and_errors`, re-homed:
    the counters, the mode, the resolved root and the errors used to be an
    `import_run` row served by `GET /imports/runs`, and they are the
    `mount-import` operation's step result now. False states caught: a submit that
    leaves a second row (a boot that walked twice per boot), a row whose
    submitter reads blank (the walk would be attributable to nobody), a step
    result missing a counter or the mode (the browser's counts line would be
    blank), and a `?workflow=` filter that answered the whole page instead of the
    workflow's rows.
    """
    mount, _storage = mount_and_storage
    _write_mount(mount, "widget/part.stl")
    # A `.txt` is not in `DEFAULT_MOUNT_IMPORT_EXTS`, so the walk counts it
    # `ignored`: the numbers below are the walk's own, not a hand-typed guess.
    _write_mount(mount, "widget/notes.txt", b"prose\n")

    empty = client.get("/operations", params={"workflow": "mount-import"})
    assert empty.status_code == 200, empty.text
    assert empty.json() == [], "the queue listed a mount import before any walk submitted one"

    operation = _run_mount_import()

    rows = _mount_import_rows()
    assert [row.id for row in rows] == [operation.id], "one boot's walk left more than one row"
    row = rows[0]
    assert row.status == operations_service.STATUS_DONE
    assert row.submitted_by == "system"
    assert row.submitted_by_id is None
    assert row.undo_state == operations_service.UNDO_NONE
    assert row.target == str(mount)

    steps = _steps_of(operation.id)
    assert [(step.step_index, step.op, step.status) for step in steps] == [
        (0, "mount-import", operations_service.STEP_DONE)
    ]
    result = json.loads(steps[0].result_json)
    assert result["outcome"] == "registered"
    assert result["mode"] == "copy"
    assert result["root"] == str(mount.resolve())
    assert {key: result[key] for key in ("registered", "known", "ignored", "failed")} == {
        "registered": 1,
        "known": 0,
        "ignored": 1,
        "failed": 0,
    }
    assert result["rejected"] == 0
    assert result["errors"] == []
    assert result["discovered"] == 2

    # The browser reads the counters off the WIRE, so the row is not the contract
    # on its own: the list route has to serve the same numbers.
    listed = client.get("/operations", params={"workflow": "mount-import"})
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert [entry["id"] for entry in body] == [operation.id]
    wire = body[0]
    assert wire["workflow"] == "mount-import"
    assert wire["status"] == "done"
    assert wire["submitted_by"] == "system"
    assert wire["undo_state"] == "none"
    assert wire["steps"][0]["result"]["registered"] == 1
    assert wire["steps"][0]["result"]["known"] == 0
    assert wire["steps"][0]["result"]["ignored"] == 1
    assert wire["steps"][0]["result"]["failed"] == 0
    assert wire["steps"][0]["result"]["errors"] == []


def test_a_skipped_mount_import_is_one_done_row_whose_step_names_the_reason(
    mount_and_storage, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A mount the server refuses to walk is an ANSWER: done, with the reason on the step.

    `test_import_runs.py::test_skip_paths_are_recorded_with_reasons`, re-homed: the
    three pre-walk refusals - a mount path that does not exist, reference mode with
    the mount being the storage root, and a mount that is `inside` the storage root
    - were three `skipped` run rows with a mandatory reason. They are three `done`
    operations whose step result says `outcome: "skipped"` and carries the reason
    verbatim. False states caught: a refusal that FAILS the operation (a
    configured-but-unusable mount is not a runtime error for the operator to fix),
    a refusal that leaves the row `running` or `queued` (a queue entry nobody can
    clear), and a reason lost between the walk and the wire.
    """
    mount, storage = mount_and_storage
    cases = (
        (str(mount / "missing"), True, None, f"mount path not found: {mount / 'missing'}"),
        (
            str(storage),
            False,
            "reference",
            "reference mode needs a source outside the storage root",
        ),
        (
            str(storage.parent),
            False,
            "reference",
            f"the mount {storage.parent.resolve()} is inside the storage root {storage.resolve()}",
        ),
    )

    submitted: list[str] = []
    for path, copy_files, _mode, _reason in cases:
        monkeypatch.setattr(mount_import, "MOUNT_IMPORT_PATH", path)
        monkeypatch.setattr(mount_import, "MOUNT_IMPORT_COPY", copy_files)
        submitted.append(_run_mount_import().id)

    rows = _mount_import_rows()
    assert [row.id for row in rows] == submitted
    assert [row.status for row in rows] == [operations_service.STATUS_DONE] * 3, (
        "a refused walk must be a done operation, never a failed one and never a row left in flight"
    )
    assert [row.error for row in rows] == [None, None, None]

    for row, (_path, _copy_files, mode, reason) in zip(rows, cases, strict=True):
        result = json.loads(_steps_of(row.id)[0].result_json)
        assert result["outcome"] == "skipped"
        assert result["reason"] == reason
        assert result["mode"] == mode
        assert result["registered"] == 0


def test_no_configured_mount_submits_nothing(
    mount_and_storage, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Out of the box nothing configures a mount, and then a boot queues no work at all.

    `test_import_runs.py::test_no_mount_path_writes_nothing`, re-homed onto the
    queue. False state caught: a boot that submits a `mount-import` row whatever
    the configuration says - every deployment without a mount would grow one row
    per boot, all of them skips, and the queue would be where that noise lived.
    """
    monkeypatch.setattr(mount_import, "MOUNT_IMPORT_PATH", "")
    assert _mount_import_rows() == []

    assert operations_runner.start_mount_import() is None

    assert _mount_import_rows() == [], "a boot with no configured mount queued a walk"


def test_an_aborted_mount_import_fails_the_step_with_the_reason_and_its_counters(
    mount_and_storage, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An aborted walk keeps its answer, because a failed step has nowhere else to put it.

    `test_import_runs.py::test_aborted_run_is_failed_with_reason`, re-homed and
    strengthened: the reason alone is not the answer. A step result is written
    only on success, so the counters the walk reached before it threw travel in
    the message (`"<exc> (after N registered, M known, ...)"`) - without them the
    operator learns that a walk died and nothing about what it already wrote.
    False state caught: a runner that records `str(exc)` alone and loses every
    counter the aborted run had reached.
    """
    mount, _storage = mount_and_storage
    _write_mount(mount, "widget/part.stl")

    def explode(plan, state=None):
        state.registered = 5
        state.known = 2
        raise RuntimeError("walk exploded")

    monkeypatch.setattr(mount_import, "register_tree", explode)
    operation = _run_mount_import()

    row = _mount_import_rows()[0]
    assert row.status == operations_service.STATUS_FAILED
    step = _steps_of(operation.id)[0]
    assert step.status == operations_service.STEP_FAILED
    assert "walk exploded" in step.error
    assert "after 5 registered, 2 known" in step.error
    assert row.error == step.error


def test_a_client_cannot_plan_the_mount_import(client: TestClient) -> None:
    """The walk is the SERVER's, and its absence from `WORKFLOWS` is what makes that true.

    Why this matters: a mount import walks a path read from configuration and
    registers (and, in copy mode, copies) whatever it finds there. If a client
    could name the workflow, `POST /operations/plan` would let it choose the
    target - the one capability this workflow must never become - so `WORKFLOWS`
    is the gate and `build_plan`/`decode_plan_id` are its two readers. False
    states caught: the workflow added to `WORKFLOWS` "to make the row first class"
    (which would hand every contributor a whole-filesystem import), and a planner
    reachable through the plan route while `WORKFLOWS` still refused it.
    """
    refused = client.post("/operations/plan", json={"workflow": "mount-import", "target": "/tmp"})
    assert refused.status_code == 400, refused.text
    assert refused.json()["detail"] == "unknown workflow 'mount-import'"

    # The seam the route calls, so the refusal is pinned where it is decided rather
    # than only where it is published.
    with Session(engine) as session, pytest.raises(HTTPException) as excinfo:
        operations_service.build_plan(session, "mount-import", "/tmp")
    assert excinfo.value.status_code == 400
    assert excinfo.value.detail == "unknown workflow 'mount-import'"

    assert "mount-import" not in operations_service.WORKFLOWS
    # The plan-able workflows: the boot's walk is not one of them, and a suggestion
    # run (Mf-hjl5) is - it is asked for by a person or by a finished pass.
    assert set(operations_service.WORKFLOWS) == {
        "create-project",
        "split-and-create",
        "relocate",
        "adopt",
        "extract-and-create",
        "extract",
        "library-scan",
        "import-link",
        "import-zip",
        "enrich",
        "regenerate-thumbs",
        "curator-measure",
        "vocabulary-suggest",
        "vocabulary-impact",
        "vocabulary-rebuild",
    }


def test_a_service_submitted_operation_is_in_the_one_queue_and_offers_no_undo(
    client: TestClient, mount_and_storage
) -> None:
    """One ledger, one visibility rule, and an Undo the server can actually honour.

    The row is not hidden: `GET /operations` is read, so every role sees the boot's
    walk next to their own queued work, named by its workflow and its submitter.
    What is refused is the undo - a mount import's undo would delete the rows AND
    the copied bytes it wrote, a delete workflow at WRITE that no ticket owns - so
    `undo_state` stays `none` and the route answers 409. False states caught: a
    system row hidden behind a second visibility rule on a shared ledger, and a
    `done` mount import advertising an Undo whose body would have to be invented.
    """
    mount, _storage = mount_and_storage
    _write_mount(mount, "widget/part.stl")
    operation = _run_mount_import()

    listed = client.get("/operations")
    assert listed.status_code == 200, listed.text
    entry = next((row for row in listed.json() if row["id"] == operation.id), None)
    assert entry is not None, "the boot's walk was hidden from the one queue"
    assert entry["workflow"] == "mount-import"
    assert entry["submitted_by"] == "system"
    assert entry["undo_state"] == "none"

    undone = client.post(f"/operations/{operation.id}/undo")
    assert undone.status_code == 409, undone.text
    assert undone.json()["detail"] == "this operation changed nothing that can be undone"

    assert operation_of(client, operation.id)["undo_state"] == "none"


def _await_second_mount_import(
    old_id: str, timeout: float = 15.0
) -> tuple[Operation, Operation]:
    """Wait for the boot's own row to reach a terminal status; return (old, new).

    The boot submits on a daemon thread, so the second row arrives after the
    lifespan has already returned - polling up to `timeout` is what makes the
    assertion about a state the thread reached rather than about a race it won.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        rows = _mount_import_rows()
        old = next((row for row in rows if row.id == old_id), None)
        newer = [row for row in rows if row.id != old_id]
        if old is not None and len(newer) == 1 and newer[0].status in operations_service.TERMINAL_STATUSES:
            return old, newer[0]
        time.sleep(0.02)
    raise AssertionError(
        "the boot never submitted its own mount import: "
        f"{[(row.id, row.status) for row in _mount_import_rows()]}"
    )


def test_the_boot_repair_fails_a_mount_import_caught_running_and_never_repeats_it(
    client: TestClient, mount_and_storage
) -> None:
    """A walk a crash interrupted is REPAIRED, and the next boot's walk is a separate row.

    `test_import_runs.py::test_mark_interrupted_turns_stale_running_rows`, re-homed
    onto the ledger's own recovery: `main.py` no longer calls
    `import_runs.mark_interrupted()`, and `operations_runner.resume_on_startup()`
    runs in the lifespan after `run_migrations` and BEFORE the mount import is
    submitted, so it repairs the previous process's row and can never catch this
    boot's own row.

    Four false states caught: a stale `running` row left un-repaired (a queue entry
    stuck in flight forever), the repaired step RE-RUN (it may have half-written
    the library, so it is failed, never repeated), this boot's submit ANSWERING the
    repaired row instead of walking again (a startup import that stops importing),
    and a second walk that duplicated rows instead of recognising the files it
    already registered - `registered == 0, known == 2` is the idempotency proof.
    """
    mount, _storage = mount_and_storage
    _write_mount(mount, "widget/part.stl")
    _write_mount(mount, "widget/other.stl")
    first = _run_mount_import()
    assert operation_of(client, first.id)["status"] == "done"
    library_before = _library_rows()

    # The crash shape: the process died INSIDE the walk, so the step may have run.
    with Session(engine) as session:
        stored = session.get(Operation, first.id)
        stored.status = operations_service.STATUS_RUNNING
        stored.finished_at = None
        stored.undo_state = operations_service.UNDO_NONE
        stored.error = None
        session.add(stored)
        step = session.exec(
            select(OperationStep).where(OperationStep.operation_id == first.id)
        ).one()
        step.status = operations_service.STEP_RUNNING
        step.result_json = None
        step.started_at = _iso(0)
        step.finished_at = None
        session.add(step)
        session.commit()

    # A FRESH lifespan is the boot: the repair runs inside it, before the submit.
    with TestClient(main.app):
        pass

    old, new = _await_second_mount_import(first.id)

    assert old.status == operations_service.STATUS_FAILED
    assert "interrupted" in old.error
    repaired = _steps_of(old.id)[0]
    assert repaired.status == operations_service.STEP_FAILED
    assert repaired.error == "interrupted"
    assert repaired.result_json is None, "the repaired walk was re-run"
    assert _library_rows() == library_before, "the repair re-walked the mount"

    assert new.id != old.id
    assert new.submitted_by == "system"
    assert new.status == operations_service.STATUS_DONE
    walked = json.loads(_steps_of(new.id)[0].result_json)
    assert walked["registered"] == 0, "the second walk registered files the first one already had"
    assert walked["known"] == 2

    assert len(audit_rows(audit.OPERATION_FAILED, old.id)) == 1


# --- audit and permissions ---------------------------------------------------


def test_submit_records_the_caller_the_operation_and_the_request_id(
    client: TestClient, seeded: list[str]
) -> None:
    plan = plan_of(client)
    response = client.post(
        "/operations",
        json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex},
        headers={"X-Request-ID": "operations-submit-1"},
    )
    assert response.status_code == 202
    operation_id = response.json()["id"]

    rows = audit_rows(audit.OPERATION_SUBMIT, operation_id)
    assert len(rows) == 1
    row = rows[0]
    # Auth is off in this file, so the actor is the fixed `local` principal - the
    # same answer every other audited route gives in that deployment mode.
    assert row.actor == audit.ACTOR_DISABLED_USERNAME
    assert row.request_id == "operations-submit-1"
    assert row.method == "POST" and row.path == "/operations"
    assert json.loads(row.detail_json)["steps"] == 3


def test_a_failed_audit_write_on_submit_leaves_no_operation_row(
    client: TestClient, seeded: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    plan = plan_of(client)

    def explode(_session, _row) -> None:
        raise RuntimeError("audit insert failed")

    monkeypatch.setattr(audit, "_add", explode)

    with pytest.raises(RuntimeError, match="audit insert failed"):
        client.post("/operations", json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex})

    monkeypatch.undo()
    with Session(engine) as session:
        assert session.exec(select(Operation)).all() == [], "a failed audit write must roll the operation back"
        assert session.exec(select(OperationStep)).all() == []


def test_a_submit_whose_audit_insert_is_locked_is_a_503_with_a_sentence(
    client: TestClient, seeded: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-8: a lock that survives the retry is a 503, and leaves no row behind."""
    plan = plan_of(client)

    def always_locked(_session, _row) -> None:
        raise locked_error()

    sleeps: list[float] = []
    monkeypatch.setattr(db_retry, "sleep", sleeps.append)
    monkeypatch.setattr(audit, "_add", always_locked)

    response = client.post(
        "/operations", json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex}
    )

    assert response.status_code == 503, response.text
    body = response.json()
    assert "busy" in body["detail"].lower()
    assert response.headers["Retry-After"] == "2"
    assert sleeps == [0.25]

    monkeypatch.undo()
    with Session(engine) as session:
        assert session.exec(select(Operation)).all() == [], "a busy audit write must leave no operation row"
        assert session.exec(select(OperationStep)).all() == []


def test_a_submit_locked_once_on_its_audit_insert_is_retried_to_202(
    client: TestClient, seeded: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The companion: one lock is retried and lands exactly one operation."""
    plan = plan_of(client)
    original_add = audit._add
    calls = {"count": 0}

    def locked_once(session, row) -> None:
        calls["count"] += 1
        if calls["count"] == 1:
            raise locked_error()
        original_add(session, row)

    sleeps: list[float] = []
    monkeypatch.setattr(db_retry, "sleep", sleeps.append)
    monkeypatch.setattr(audit, "_add", locked_once)

    response = client.post(
        "/operations", json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex}
    )

    assert response.status_code == 202, response.text
    assert calls["count"] == 2, "the first attempt must really have hit the lock"
    assert sleeps == [0.25]
    with Session(engine) as session:
        assert len(session.exec(select(Operation)).all()) == 1
        assert len(session.exec(select(OperationStep)).all()) == len(plan["steps"])


def test_the_nine_routes_are_classified_and_declared_as_the_ticket_decided() -> None:
    """All nine /operations routes are in the matrix AND declared on a router.

    Oracle note (Mf-769p plan gate): the Oracle asked that the acknowledgement
    trio join this ONE classification pin instead of getting a second test, so
    `expected` below is the whole /operations surface - six routes from Mf-5t30
    plus the three Mf-769p acknowledgement routes - and a tenth route cannot be
    born outside it. Mutation: declare a route without a matrix row (or the other
    way round) and `declared` stops equalling `expected`.
    """
    expected = {
        ("POST", "/operations/plan"): permissions.CONTRIBUTE,
        ("POST", "/operations"): permissions.CONTRIBUTE,
        ("GET", "/operations/{operation_id}"): permissions.READ,
        ("GET", "/operations"): permissions.READ,
        ("POST", "/operations/{operation_id}/cancel"): permissions.CONTRIBUTE,
        ("POST", "/operations/{operation_id}/undo"): permissions.CONTRIBUTE,
        ("POST", "/operations/acknowledge"): permissions.CONTRIBUTE,
        ("POST", "/operations/{operation_id}/acknowledge"): permissions.CONTRIBUTE,
        ("POST", "/operations/{operation_id}/unacknowledge"): permissions.CONTRIBUTE,
    }
    for key, level in expected.items():
        assert permissions.ROUTE_PERMISSIONS[key] == level, key

    declared = {
        (method, route.path): permissions.declared_levels(route)
        for route in permissions.router_routes(*main.API_ROUTERS)
        for method in route.methods
        if route.path.startswith("/operations")
    }
    assert declared == {key: [level] for key, level in expected.items()}


def test_the_queue_is_readable_by_a_viewer_and_the_three_mutations_are_contribute() -> None:
    """The level split the owner decided, read off the matrix.

    Mf-215n's amendment replaced the earlier editor-only rule for submit, cancel
    and undo: an operation is contribute unless its workflow can REMOVE data, so
    the route declares the minimum and the handler enforces the workflow's own
    level. Mf-769p adds the three acknowledgement routes to the same contribute
    half for a shorter reason - they remove nothing and touch only the ledger
    row's two stamps, so the declared level is the whole gate. Viewers read the
    queue and may not mutate it. The eleven role sweeps in
    `test_permissions_matrix.py` are what actually call each route as each role,
    so no role test is hand-rolled here; this pins the decision the sweeps are
    driven by, so a future route that moves level fails with the intent in front
    of the reviewer.
    """
    read_keys = {key for key, level in permissions.ROUTE_PERMISSIONS.items() if level == permissions.READ}
    contribute_keys = {
        key for key, level in permissions.ROUTE_PERMISSIONS.items() if level == permissions.CONTRIBUTE
    }
    write_keys = {key for key, level in permissions.ROUTE_PERMISSIONS.items() if level == permissions.WRITE}

    read_operations = {("GET", "/operations"), ("GET", "/operations/{operation_id}")}
    contribute_operations = {
        ("POST", "/operations/plan"),
        ("POST", "/operations"),
        ("POST", "/operations/{operation_id}/cancel"),
        ("POST", "/operations/{operation_id}/undo"),
        # Mf-769p: the three acknowledgement routes are CONTRIBUTE and nothing
        # more - no authorize_workflow escalation, because they remove nothing.
        ("POST", "/operations/acknowledge"),
        ("POST", "/operations/{operation_id}/acknowledge"),
        ("POST", "/operations/{operation_id}/unacknowledge"),
    }
    assert read_operations <= read_keys
    assert contribute_operations <= contribute_keys
    assert (read_operations | contribute_operations).isdisjoint(write_keys)


def test_the_workflow_level_table_is_the_owner_rubric() -> None:
    """The whole table, pinned by equality so any change fails here with a reason.

    The owner's rubric (Mf-215n amendment, 2026-11-27) is "can they REMOVE data
    with this action": an operation is contribute unless it can REMOVE data, so
    only a data-removing workflow may be write. A row for a workflow that does
    not exist yet is a declaration for the record.
    """
    assert operations_service.WORKFLOW_LEVELS == {
        # Contribute: none of these removes data with this action.
        "create-project": permissions.CONTRIBUTE,
        "adopt": permissions.CONTRIBUTE,
        "extract-and-create": permissions.CONTRIBUTE,
        "import-folder": permissions.CONTRIBUTE,
        "import-zip": permissions.CONTRIBUTE,
        "import-link": permissions.CONTRIBUTE,
        "extract": permissions.CONTRIBUTE,
        "enrich": permissions.CONTRIBUTE,
        "split-and-create": permissions.CONTRIBUTE,
        "relocate": permissions.CONTRIBUTE,
        # The rubric's answer (Mf-gciy, 2026-11-27): a scan removes nothing. Its
        # capacity consequence - an unbounded whole-root walk - is paid for with
        # bounded work in the planner: `LIBRARY_SCAN_COOLDOWN_SECONDS` bounds the
        # whole-root case and a scoped target bounds the folder case.
        "library-scan": permissions.CONTRIBUTE,
        # The rubric's answer again (Mf-ywky): a thumbnail fill removes nothing: it
        # writes only a `thumbs/*.png` it found missing, and, in `regenerate-stale`,
        # only re-encodes a thumb stored below the current preview ceiling.
        "regenerate-thumbs": permissions.CONTRIBUTE,
        # The rubric's answer again (Mf-i9ko): the boot's mount import removes
        # nothing either. The row is not decoration even though the workflow is
        # deliberately absent from `WORKFLOWS` - it is what
        # `level_for_workflow`/`authorize_workflow` resolve for CANCEL and UNDO on
        # an existing row, so a contributor may stop a walk exactly as they may
        # stop a scan, and undo is `none` (`NO_UNDO_WORKFLOWS`).
        "mount-import": permissions.CONTRIBUTE,
        # Mf-nogz: the resident pass removes nothing; it writes only its own cache.
        "curator-measure": permissions.CONTRIBUTE,
        # A suggestion run reads cached rows and upserts `suggested` rows; since
        # Mf-994l it withdraws only a suggested row whose own NAME the gates refuse,
        # reversibly (Mf-hjl5).
        "vocabulary-suggest": permissions.CONTRIBUTE,
        # The impact refresh computes a preview and writes only its own derived
        # columns on this library's vocabulary rows: nothing is removed (Mf-hzk7).
        "vocabulary-impact": permissions.CONTRIBUTE,
        # A rebuild re-derives the whole suggestion queue and deletes suggested rows
        # the current rules no longer propose; a suggested row is an unconfirmed
        # proposal, and merges/withdrawals already delete suggested rows at contribute.
        "vocabulary-rebuild": permissions.CONTRIBUTE,
    }


def test_a_workflow_with_no_table_entry_is_refused_rather_than_defaulted_to_contribute() -> None:
    """Fail closed: an unclassified workflow is a bug, so it is refused outright.

    Defaulting to contribute would let an unknown workflow run at the loosest
    mutating level; the refusal names the WRITE requirement instead.
    """
    with pytest.raises(HTTPException) as excinfo:
        operations_service.level_for_workflow("no-such-workflow")

    assert excinfo.value.status_code == 403
    assert excinfo.value.detail == permissions.DENY_DETAIL[permissions.WRITE]


def test_a_declared_workflow_without_a_planner_yet_resolves_to_contribute() -> None:
    """The owner rubric, table-levelled: organising and relocating are contribute.

    Honest scope, in two halves. `import-folder` is still a DECLARATION FOR THE
    RECORD - it is not in `operations_service.WORKFLOWS`, so its level is a
    table-level assertion and nothing more. `adopt`, `split-and-create`,
    `relocate`, `extract-and-create`, `extract`, `library-scan`, `import-link`,
    `import-zip`, `enrich` and `regenerate-thumbs` left that set when their planners
    landed (`adopt` in Mf-ytig, `split-and-create` in Mf-g759, `relocate` in
    Mf-94h6, `extract-and-create` in Mf-hebx, `extract` in Mf-y2u3 3/4,
    `library-scan` and the two ingest doors in Mf-y2u3 otherwise, `enrich` in
    Mf-y2u3 4/4, `regenerate-thumbs` in Mf-ywky): they are real workflows now and
    are asserted end to end, roles included, in
    `tests/test_adopt_workflow.py`, `tests/test_split_and_create.py`,
    `tests/test_relocate.py`, `tests/test_extract_and_create.py`,
    `tests/test_extract_workflow.py`, `tests/test_scan_workflow.py`,
    `tests/test_import_workflows.py`, `tests/test_enrich_workflow.py` and
    `tests/test_thumb_regeneration.py`. Both halves fail the moment somebody changes
    a level, and the first fails the moment a declaration starts claiming to run.
    """
    assert set(operations_service.WORKFLOWS) == {
        "create-project",
        "split-and-create",
        "relocate",
        "adopt",
        "extract-and-create",
        "extract",
        "library-scan",
        "import-link",
        "import-zip",
        "enrich",
        "regenerate-thumbs",
        "curator-measure",
        "vocabulary-suggest",
        "vocabulary-impact",
        "vocabulary-rebuild",
    }
    for workflow in ("import-folder",):
        assert workflow not in operations_service.WORKFLOWS, (
            f"{workflow} has a planner now; move it out of the declaration-only list"
        )
    for workflow in ("adopt", "split-and-create", "extract-and-create", "extract", "relocate"):
        assert operations_service.level_for_workflow(workflow) == permissions.CONTRIBUTE, workflow


# --- vocabulary suggestions through the generic operation door (Mf-hjl5) -----


def test_vocabulary_suggest_is_one_contribute_no_undo_operation(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = []
    revision = "f" * 64

    def fake_suggest(session, ctx=None, *, scope="", actor="system"):
        calls.append(scope)
        return {"suggested": 7, "revision": revision}

    monkeypatch.setattr(vocabulary_service, "suggest", fake_suggest)

    assert operations_service.level_for_workflow("vocabulary-suggest") == permissions.CONTRIBUTE
    assert "vocabulary-suggest" in operations_service.NO_UNDO_WORKFLOWS
    planned = client.post(
        "/operations/plan", json={"workflow": "vocabulary-suggest", "target": ""}
    )
    assert planned.status_code == 200, planned.text
    plan = planned.json()
    assert [(step["index"], step["op"]) for step in plan["steps"]] == [
        (0, "vocabulary-suggest")
    ]

    submitted = submit_of(client, plan)
    with Session(engine) as session:
        stored = session.get(Operation, submitted["id"])
        assert operations_service.declared_paths(stored) == [""]
    operations_runner.run_operation(submitted["id"])

    body = operation_of(client, submitted["id"])
    assert body["status"] == "done", body
    assert body["undo_state"] == "none"
    assert calls == [""]
    assert [(step["index"], step["op"], step["status"]) for step in body["steps"]] == [
        (0, "vocabulary-suggest", "done")
    ]
    assert body["steps"][0]["result"] == {"suggested": 7, "revision": revision}


def test_a_whole_root_suggestion_run_through_the_door_marks_the_library_looked(
    client: TestClient,
) -> None:
    """The user-visible half, unpatched: a run from the door writes the marker.

    `test_vocabulary_suggest_is_one_contribute_no_undo_operation` monkeypatches
    `suggest`, so it proves the PLUMBING and cannot prove the EFFECT. This one runs
    the real step and then reads the queue the operator reads: before the run the
    whole-library marker is absent and the screen says "not looked yet"; after it,
    the marker is there and the same read says the Curator has looked. A scoped run
    is asserted NOT to touch it, because a folder-scoped answer must not silence the
    question everywhere else.

    Mutation: write the marker from any scope, or fail to write it at all, and the
    two empty states collapse back into one sentence.
    """
    empty = client.get("/curator/vocabulary")
    assert empty.status_code == 200, empty.text
    assert empty.json()["suggestion_run"] is None, "a fresh library has not been asked"

    plan = client.post(
        "/operations/plan", json={"workflow": "vocabulary-suggest", "target": ""}
    ).json()
    submitted = submit_of(client, plan)
    with Session(engine) as session:
        assert operations_service.declared_paths(session.get(Operation, submitted["id"])) == [""]
    operations_runner.run_operation(submitted["id"])

    body = operation_of(client, submitted["id"])
    assert body["status"] == "done", body
    looked = client.get("/curator/vocabulary").json()
    assert looked["suggestion_run"] is not None, "a whole-root run happened and must say so"
    assert looked["suggestion_run"]["completed_at"]

    # A SCOPED run declares its own scope and leaves the whole-library marker alone.
    (Path(db.STORAGE) / "import").mkdir(parents=True, exist_ok=True)
    scoped_plan = client.post(
        "/operations/plan", json={"workflow": "vocabulary-suggest", "target": "import"}
    ).json()
    scoped = submit_of(client, scoped_plan)
    with Session(engine) as session:
        assert operations_service.declared_paths(session.get(Operation, scoped["id"])) == ["import"]
    operations_runner.run_operation(scoped["id"])
    assert operation_of(client, scoped["id"])["status"] == "done"
    after = client.get("/curator/vocabulary").json()
    assert after["suggestion_run"] == looked["suggestion_run"], (
        "a scoped run answers about one folder and must not claim the whole library"
    )
