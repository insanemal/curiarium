"""What a cached row with no usable facts IS, and what the review says about it (Mf-5u29).

`placement_service.decisions()` answers every cached row, and most rows carry no
facts at all: a group subfolder of a bundle, a container rule row, a `_source/`
folder, an archive, a stub a pass cut off at its budget. Calling all of them
"facts this row cannot be decided from" was untrue and alarming - the review said
so once per member row of every bundle.

So the discriminator has four states and only the last is a fault:

* `decided` - the engine decided the row from stored facts;
* `not-candidate` - inside its own bundle's tree, a container rule row, the import
  area, an archive: deliberately not a placement candidate;
* `never-measured` - the pass stored nothing for the row, or stopped at a budget
  before measuring it;
* `unreadable` - a payload this module cannot read.

`operations_service` owns every word and this module owns the state, so these
tests assert the WIRE: the review's grouped `excluded[]` lines and the
`placement` block's counts and sentence. The three sentences are spelled out
here rather than imported, so a drift in either direction is a red.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import Session, delete

import auth
import bundle_service
import curator_cache
import db
import library_scan
import main
import operations_runner
import placement_service
import proposal_engine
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
)

# The ticket's own case: one project folder and the seven rows inside it that a
# pass stores as facts-less stubs.
PROJECT = "import/Grimhollow Forge - The Sunken Abbey"
MEMBER_ROWS = (
    f"{PROJECT}/Abbey Tower",
    f"{PROJECT}/Ruined Arch",
    f"{PROJECT}/The Drowned Choir",
    f"{PROJECT}/Nave",
    f"{PROJECT}/Crypt",
    f"{PROJECT}/Reliquary",
)
SOURCE_ROW = f"{PROJECT}/_source"
ALL_ROWS = sorted(MEMBER_ROWS + (SOURCE_ROW,))

# `operations_service`'s sentences, spelled here so a drift is a red in both
# directions. All three are PATH-FREE: identical reasons group into one line.
NOT_A_CANDIDATE = "inside the project's own tree, so it is not moved separately"
NOT_MEASURED = "the Curator has not measured this yet - run a pass"
UNREADABLE = (
    "the Curator stored facts this row cannot be decided from ({error}); "
    "the plan does not guess"
)
NOTHING_CAN_BE_MOVED = (
    "nothing can be moved: 1 row(s) are refused, each with its reason below"
)


# --- harness -----------------------------------------------------------------


def truncate_everything() -> None:
    """An empty ledger, library and vocabulary, so one test's rows answer no other."""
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
        for table in ("system", "maker", "curator_measure"):
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()


@pytest.fixture()
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A temp storage root in place of the real library."""
    root = tmp_path / "storage"
    root.mkdir(parents=True, exist_ok=True)
    for module in (db, library_scan, bundle_service):
        monkeypatch.setattr(module, "STORAGE", root)
    return root


@pytest.fixture(autouse=True)
def clean(storage: Path, monkeypatch: pytest.MonkeyPatch):
    """Migrations, an empty world and auth off, per test."""
    run_migrations(engine)
    truncate_everything()
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    operations_runner.set_step_guard(None)
    yield
    operations_runner.set_step_guard(None)
    operations_runner.wait_idle(timeout=15)
    truncate_everything()


@pytest.fixture()
def client() -> TestClient:
    with TestClient(main.app) as test_client:
        yield test_client


def plan_of(client: TestClient) -> dict:
    response = client.post(
        "/operations/plan",
        json={"workflow": "relocate", "target": "", "params": {}},
    )
    assert response.status_code == 200, response.text
    return response.json()


def plant(
    path: str,
    *,
    reading: Optional[str] = None,
    facts: object = None,
    kind: str = "directory",
) -> None:
    """One cached decision exactly as a pass writes a stub: no facts, one reading."""
    decision = {"kind": kind, "facts": facts, "options": []}
    if reading is not None:
        decision["reading"] = reading
    plant_raw(path, json.dumps(decision))


def plant_raw(path: str, body: str) -> None:
    """A cached decision with whatever payload the fault case needs."""
    with Session(engine) as session:
        curator_cache.upsert_measure(session, path=path, decision_json=body)
        session.commit()


def cache_folder(root: Path, relative: str) -> None:
    """Measure one real folder and store the decision a pass would have stored."""
    facts = proposal_engine.measure(str(root / relative), relative)
    plant(relative, reading="bundle", facts=curator_cache.facts_to_json(facts))


def write_bundle(root: Path, relative: str) -> Path:
    folder = root / relative
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "model.stl").write_bytes(b"solid cube\nendsolid cube\n")
    return folder


# --- AC-1: the ticket's own case ---------------------------------------------


def test_a_bundle_member_row_is_not_a_candidate_and_is_never_called_unreadable(
    client: TestClient,
) -> None:
    """AC-1. Mutation: every facts-less row called a broken payload, once per row.

    Seven ordinary rows - six members of one project folder and its `_source/`
    folder - are stubs with `facts: null`, which is what a pass stores for them.
    The review must group them into ONE line with the not-a-candidate sentence,
    count them in `placement.not_candidates`, and say the fourth sentence; the
    word "unreadable" must not appear at all.
    """
    for path in MEMBER_ROWS:
        plant(path, reading="member-of-bundle")
    plant(SOURCE_ROW, reading="import-area")

    plan = plan_of(client)
    review = plan["review"]
    placement = review["placement"]

    assert [entry for entry in review["excluded"] if "unreadable" in entry["reason"]] == [], (
        "an ordinary facts-less row is not an unreadable payload"
    )
    assert len(review["excluded"]) == 1, "one reason groups into one line"
    group = review["excluded"][0]
    assert group["reason"] == NOT_A_CANDIDATE
    assert group["count"] == len(ALL_ROWS) == 7
    assert group["paths"] == ALL_ROWS
    assert group["path"] == ALL_ROWS[0]

    assert placement["not_candidates"] == 7
    assert placement["moves"] == 0
    assert placement["refused"] == 0
    assert placement["sentence"] == (
        "nothing to move: 0 row(s) are already where placement wants them; "
        "7 row(s) are inside the project's own tree and are not moved separately"
    )
    assert placement["nothing_reason"] == placement["sentence"]
    assert plan["steps"] == []


# --- the other two facts-less states ----------------------------------------


def test_a_truncated_stub_is_waiting_for_a_pass_and_counted_as_refused(
    client: TestClient,
) -> None:
    """Mutation: a pass that stopped at its budget reported as a broken payload.

    `truncated` is a row the pass never measured, so the honest sentence is "run a
    pass" - and it is a REFUSAL, not a non-candidate: the row could still be filed
    once something measures it.
    """
    plant("import/Half Census", reading="truncated")

    plan = plan_of(client)
    placement = plan["review"]["placement"]

    assert placement["refused"] == 1
    assert placement["not_candidates"] == 0
    assert plan["review"]["excluded"] == [
        {
            "path": "import/Half Census",
            "reason": NOT_MEASURED,
            "count": 1,
            "paths": ["import/Half Census"],
        }
    ]
    assert placement["sentence"] == NOTHING_CAN_BE_MOVED


def test_only_a_payload_this_module_cannot_read_is_called_unreadable(
    client: TestClient,
) -> None:
    """Mutation: the old blanket sentence, which could not name the actual fault.

    Two genuine faults, each named with its own error: a decision that is not a
    JSON object and a facts payload that is not a dict. The ordinary member row
    beside them keeps its own sentence.
    """
    broken = "import/Broken Decision"
    member = "import/Kit/grip-5461913"
    plant_raw(broken, json.dumps(["not", "an", "object"]))
    plant(member, reading="member-of-bundle")

    plan = plan_of(client)
    reasons = {entry["path"]: entry["reason"] for entry in plan["review"]["excluded"]}

    assert reasons[broken] == UNREADABLE.format(error="the cached decision is not a JSON object")
    assert reasons[member] == NOT_A_CANDIDATE
    assert plan["review"]["placement"]["refused"] == 1
    assert plan["review"]["placement"]["not_candidates"] == 1

    corrupt = "import/Corrupt Facts"
    plant(corrupt, reading="bundle", facts=["not", "a", "payload"])

    corrupt_reasons = {
        entry["path"]: entry["reason"] for entry in plan_of(client)["review"]["excluded"]
    }

    assert corrupt_reasons[corrupt] == UNREADABLE.format(error="the cached facts are unreadable")
    assert corrupt_reasons[broken] == UNREADABLE.format(
        error="the cached decision is not a JSON object"
    )
    assert corrupt_reasons[member] == NOT_A_CANDIDATE


def test_an_archive_row_is_not_a_candidate_and_never_plans_an_empty_move(
    client: TestClient,
) -> None:
    """Mutation: the old `archive_only` branch planning `Pair(path, "")`.

    An archive answer carries no `archive_only` key, so branching on the error
    first was the only thing between the review and an empty move target.
    """
    plant("import/Vault.zip", reading="archive-leave", kind="archive")

    plan = plan_of(client)
    review = plan["review"]
    placement = review["placement"]

    assert plan["steps"] == []
    assert review["move_list"] == []
    assert placement["moves"] == 0
    assert placement["not_candidates"] == 1
    assert review["excluded"] == [
        {
            "path": "import/Vault.zip",
            "reason": NOT_A_CANDIDATE,
            "count": 1,
            "paths": ["import/Vault.zip"],
        }
    ]


def test_an_unreadable_archive_stub_is_the_one_genuine_unreadable(
    client: TestClient,
) -> None:
    """Mutation: an archive kind swallowing the one reading that is a real fault.

    `curator_pass` stores a `.zip` no reader could open as an archive row with the
    `unreadable-archive` reading and no facts, so the reading has to be honoured
    before the archive kind - otherwise the fault the state exists to surface is
    reported as an ordinary archive and `unreadable` is unreachable for archives.
    """
    sealed = "import/Sealed.zip"
    plant(sealed, reading=bundle_service.REFUSAL_UNREADABLE_ARCHIVE, kind="archive")

    plan = plan_of(client)
    placement = plan["review"]["placement"]

    assert placement["refused"] == 1
    assert placement["not_candidates"] == 0
    assert plan["review"]["excluded"] == [
        {
            "path": sealed,
            "reason": UNREADABLE.format(error="the archive could not be read"),
            "count": 1,
            "paths": [sealed],
        }
    ]


# --- the classifier is total and complete -----------------------------------


def test_every_refusal_rule_is_classified_deliberately() -> None:
    """Mutation: a new refusal rule silently defaulting to "never measured".

    The set is deliberately exhaustive against `bundle_service.REFUSAL_RULES`, so
    a rule added there without a decision here is a red rather than a row that
    lands in the wrong state. The three exclusions are the readings the states
    name: `truncated` is not a state of its own, and the TWO readings that are
    real faults - `unreadable-archive` and `no-backend` - are answered by
    `STATE_UNREADABLE`, so neither may be listed as a non-candidate.
    """
    deliberately_excluded = {
        bundle_service.REFUSAL_TRUNCATED,
        bundle_service.REFUSAL_UNREADABLE_ARCHIVE,
        bundle_service.REFUSAL_NO_BACKEND,
    }

    assert deliberately_excluded - placement_service.NOT_CANDIDATE_READINGS == deliberately_excluded
    assert (
        placement_service.NOT_CANDIDATE_READINGS | deliberately_excluded
        == bundle_service.REFUSAL_RULES
    ), "a refusal rule this module has not classified"


def test_a_no_backend_archive_row_is_a_fault_with_its_own_sentence(storage: Path) -> None:
    """A `.7z` this host cannot extract is UNREADABLE, not a non-candidate.

    The pass records `no-backend` on a row the library really holds; the host is
    what is missing the tool. Mutation: drop the `no-backend` arm (or put the
    reading in `NOT_CANDIDATE_READINGS`) and the row is served as
    `not-candidate` - the review then claims the library never meant to read an
    archive it is holding, and the operator is never told to install a backend.
    The two faults must also stay distinguishable: their sentences differ.
    """
    plant("import/Vault.7z", reading=bundle_service.REFUSAL_NO_BACKEND, kind="archive")
    plant("import/Broken.zip", reading=bundle_service.REFUSAL_UNREADABLE_ARCHIVE, kind="archive")

    with Session(engine) as session:
        answers = placement_service.decisions(session)

    missing_tool = answers["import/Vault.7z"]
    broken_bytes = answers["import/Broken.zip"]

    for answer in (missing_tool, broken_bytes):
        assert answer.state == placement_service.STATE_UNREADABLE, answer
        assert answer.error, f"{answer.path} is a fault and must say why"
    assert missing_tool.state != placement_service.STATE_NOT_CANDIDATE
    assert missing_tool.error != broken_bytes.error, (
        "a fact about the host and a fact about the archive must not share a sentence"
    )
    assert "backend" in missing_tool.error.lower(), missing_tool.error


def test_the_four_states_partition_the_cache(storage: Path) -> None:
    """Mutation: a row dropped from the answer, or an error on a non-fault.

    Every cached row is answered exactly once, every state is one of the four, and
    only `unreadable` carries an `error` - anything else would put the old blanket
    sentence back on the wire.
    """
    write_bundle(storage, "import/Decided Drop")
    cache_folder(storage, "import/Decided Drop")
    plant("import/Kit/grip-5461913", reading="member-of-bundle")
    plant("import/Half Census", reading="truncated")
    plant("import/Vault.zip", reading="archive-leave", kind="archive")
    plant_raw("import/Broken Decision", json.dumps(["not", "an", "object"]))

    with Session(engine) as session:
        cached = placement_service.cached_rows(session, "")
        answers = placement_service.decisions(session)

    assert len(answers) == len(cached) == 5
    assert {answer.path for answer in answers.values()} == {row["path"] for row in cached}
    assert {answer.state for answer in answers.values()} == {
        placement_service.STATE_DECIDED,
        placement_service.STATE_NOT_CANDIDATE,
        placement_service.STATE_NEVER_MEASURED,
        placement_service.STATE_UNREADABLE,
    }
    for answer in answers.values():
        if answer.state == placement_service.STATE_UNREADABLE:
            assert answer.error, f"{answer.path} is unreadable and must say why"
        else:
            assert answer.error is None, f"{answer.path} is not a fault"
