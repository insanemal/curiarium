"""`relocate`: move project folders under the Curator's own cached answer (Mf-94h6).

A relocate is the one workflow that acts on `placement_service.decisions()`: the
destination is the engine's `proposed`, whether a row moves is the engine's own
`moves`/`in_place`, and every question about a PAIR is `move_service`'s. This
module owns what the PLANNER does with those answers, and it says which boundary
each demonstration sits on:

* **the real engine** (test 1) - real directories, real `proposal_engine.measure`
  rows planted through `curator_cache.upsert_measure`, and the real
  `placement_service.decisions()` reading them back. This is the integration
  proof, and it ends with a submit, a run and an undo whose restoration is
  compared byte for byte.
* **the planner contract** (tests 2-6) - `placement_service.decisions` is
  monkeypatched with real `CachedDecision` values. These tests are about what the
  planner does with an answer (a taken destination, a case-only collision, the
  declared cap, an unconfirmed maker, a row already in place); the engine's own
  answers are measured elsewhere (`test_placement_policy.py`,
  `test_proposal_engine_*`).
* **Scope B's seam** (test 7) - a bundle create asks `placement_service.decide`
  for its one row, so that is the patched seam here.
* **the cache proof** (test 8) - the plan answers from the cache and reaches no
  reader: every seam that could open an archive or read a byte is armed to
  increment a `PassStats` counter and raise, so a plan that touched one would
  both fail and be counted.

Every test below is written so that it also fails if the feature is absent: a
review that dropped a count, an `excluded[]` reason, an `unconfirmed[]` link, a
`nothing_reason` or the `archive_reads` block reds, and so does an undo that
leaves one folder row or one byte away from where the plan found it.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import List, Optional, Tuple
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import Session, delete, select

import auth
import bundle_service
import curator_cache
import curator_pass
import db
import library_scan
import main
import move_service
import operations_runner
import operations_service
import placement_service
import project_service
import proposal_engine
import vocabulary_service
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
    VocabularyMaker,
)

GRIMHOLLOW = "Grimhollow Forge"
MIREGLASS = "Mireglass Works"
THINGIVERSE = "Thingiverse"
STL_BYTES = b"solid cube\nendsolid cube\n"
# The README line `proposal_engine`'s `site` rule reads: one provider, so one folder.
THINGIVERSE_README = "see https://www.thingiverse.com/thing:12345\n"

# `_relocate_sentence`'s own three sentences, spelled here so a drift in either
# direction is a red rather than a test that follows the implementation.
MOVE_SENTENCE = (
    "3 projects move, 0 stay, 0 refused - each refusal names the path and the reason "
    "it cannot move"
)
NOTHING_TO_MOVE = "nothing to move: 1 row(s) are already where placement wants them"
NOTHING_CAN_BE_MOVED = (
    "nothing can be moved: 1 row(s) are refused, each with its reason below"
)
# A row inside its own bundle's tree is not a placement candidate at all, so the
# fourth sentence counts it apart from the rows that were refused.
NOTHING_TO_MOVE_INSIDE = (
    "nothing to move: 0 row(s) are already where placement wants them; "
    "1 row(s) are inside the project's own tree and are not moved separately"
)
NOT_A_CANDIDATE = "inside the project's own tree, so it is not moved separately"


# --- harness -----------------------------------------------------------------


def truncate_everything() -> None:
    """An empty ledger, library and vocabulary: the test that reads a row made it.

    The database is one file for the whole run, so a leftover operation would 409
    (the idempotency key is unique), a leftover cached row would answer the next
    plan about a folder this test never planted, and a leftover confirmed maker
    would silently promote a name another test meant to be a suggestion.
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
        for table in ("system", "maker", "curator_measure"):
            session.execute(text(f"DELETE FROM {table}"))
        session.commit()


@pytest.fixture()
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A temp storage root the plan's rows name, in place of the real library."""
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


def write(root: Path, relative: str, body: bytes = STL_BYTES) -> Path:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)
    return path


def write_bundle(root: Path, relative: str, *, readme: Optional[str] = None) -> Path:
    """One product folder: a model and, when asked for, the README a rule reads."""
    folder = root / relative
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "model.stl").write_bytes(STL_BYTES)
    if readme is not None:
        (folder / "README.txt").write_text(readme, encoding="utf-8")
    return folder


def scan_and_seed(root: Path) -> None:
    """Register the tree as the live box does, then fill any folder row the walk skipped.

    Copied from `tests/test_split_and_create.py`: a directory the scan's backfill
    cannot reach still needs a row, because the plan snapshots the rows its moves
    may retire and the undo has to restore EXACTLY that set.
    """
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors
    with Session(engine) as session:
        existing = {folder.storage_path or "" for folder in session.exec(select(Folder))}
        directories = sorted(
            (
                path.relative_to(root).as_posix()
                for path in root.rglob("*")
                if path.is_dir() and path.relative_to(root).as_posix().split("/", 1)[0] != "thumbs"
            ),
            key=lambda relative: (relative.count("/"), relative),
        )
        for relative in directories:
            if relative in existing:
                continue
            parent_id = None
            if "/" in relative:
                parent = session.exec(
                    select(Folder).where(Folder.storage_path == relative.rsplit("/", 1)[0])
                ).first()
                parent_id = parent.id if parent is not None else None
            session.add(
                Folder(
                    id=str(uuid4()),
                    name=relative.rsplit("/", 1)[-1],
                    tags_json="[]",
                    parent_id=parent_id,
                    storage_path=relative,
                )
            )
            session.flush()
            existing.add(relative)
        session.commit()


def confirm_maker(name: str) -> None:
    """One CONFIRMED vocabulary row, which is what lets a name claim a folder."""
    with Session(engine) as session:
        session.add(
            VocabularyMaker(
                name=name,
                canonical_name=name,
                status="confirmed",
                evidence_json="[]",
            )
        )
        session.commit()


def cache_folder(root: Path, relative: str) -> None:
    """Measure one real folder and store the decision a pass would have stored."""
    facts = proposal_engine.measure(str(root / relative), relative)
    decision = {
        "kind": "facts",
        "reading": "bundle",
        "facts": curator_cache.facts_to_json(facts),
        "options": [],
    }
    with Session(engine) as session:
        curator_cache.upsert_measure(
            session,
            path=relative,
            decision_json=json.dumps(decision, sort_keys=True, separators=(",", ":")),
        )
        session.commit()


def answer(
    path: str,
    *,
    proposed: str = "",
    maker: Optional[str] = None,
    promoted: bool = False,
    confirmed: bool = False,
    in_place: bool = False,
    evidence: str = "",
    rule: str = "ancestor-maker",
) -> placement_service.CachedDecision:
    """A planner-contract answer: a real `CachedDecision` with a chosen decision."""
    return placement_service.CachedDecision(
        path=path,
        decision={
            "proposed": proposed or path,
            "moves": 0 if in_place else 1,
            "maker": maker,
            "rule": rule,
            "evidence": evidence,
        },
        maker=maker,
        promoted=promoted,
        confirmed=confirmed,
        in_place=in_place,
    )


def planted(*answers: placement_service.CachedDecision) -> dict:
    """The `decisions()` mapping the planner consumes, from chosen answers."""
    return {entry.path: entry for entry in answers}


def plan_of(
    client: TestClient,
    workflow: str = "relocate",
    target: str = "",
    params: Optional[dict] = None,
) -> dict:
    response = client.post(
        "/operations/plan",
        json={"workflow": workflow, "target": target, "params": params or {}},
    )
    assert response.status_code == 200, response.text
    return response.json()


def build_relocate(params: Optional[dict] = None):
    with Session(engine) as session:
        return operations_service.build_plan(session, "relocate", "", params or {})


def submit_and_run(client: TestClient, plan: dict) -> dict:
    response = client.post(
        "/operations", json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex}
    )
    assert response.status_code == 202, response.text
    operations_runner.dispatch_once()
    operations_runner.wait_idle(timeout=15)
    body = client.get(f"/operations/{response.json()['id']}")
    assert body.status_code == 200, body.text
    return body.json()


def file_digest(root: Path) -> List[Tuple[str, str]]:
    """Every file under the root with its sha256, sorted: "nothing changed" in one line."""
    return [
        (path.relative_to(root).as_posix(), hashlib.sha256(path.read_bytes()).hexdigest())
        for path in sorted(root.rglob("*"))
        if path.is_file()
    ]


def folder_rows() -> List[Tuple]:
    """Every folder row as the whole row an undo owes back, ids included."""
    with Session(engine) as session:
        return sorted(
            (folder.id, folder.name, folder.parent_id, folder.storage_path, folder.tags_json)
            for folder in session.exec(select(Folder))
        )


def is_plan_id_usable(plan_id: str) -> bool:
    """A plan id the submit door can decode, with no submission made."""
    intent, digest = operations_service.decode_plan_id(plan_id)
    return intent["workflow"] == "relocate" and len(digest) == 64


# --- 1: the real engine, end to end, then the undo ---------------------------


def test_three_projects_move_into_two_maker_folders_and_one_site_folder_and_undo_restores_byte_identical_state(
    client: TestClient, storage: Path
) -> None:
    """REAL ENGINE. Mutation: a planner that invents a destination or an undo that half-restores.

    Nothing here is faked: two CONFIRMED maker vocabulary rows are the only
    vocabulary, the three project folders are real directories measured by the real
    `proposal_engine.measure`, and `placement_service.decisions()` decides them from
    the real `curator_measure` rows. So the plan's `proposed` values are the
    engine's own: the `ancestor-maker` branch files the two drops under
    `<Maker>/<name>` and the `site` branch files the Thingiverse download under
    `Thingiverse/`.

    The second half is the undo. A pre-plan snapshot of every file's bytes and
    every folder row (ids and parent lines included) is compared after the undo,
    so a fold that leaves one folder row or one file away from where the plan
    found it fails - the operation's own `moves: 3` counter is not accepted as
    evidence that the library came back.
    """
    write_bundle(storage, f"import/{GRIMHOLLOW}/Sunken Kingdom")
    write_bundle(storage, f"import/{MIREGLASS}/Tide of Ash")
    write_bundle(storage, "import/Dragon", readme=THINGIVERSE_README)
    scan_and_seed(storage)
    confirm_maker(GRIMHOLLOW)
    confirm_maker(MIREGLASS)
    for relative in (
        f"import/{GRIMHOLLOW}/Sunken Kingdom",
        f"import/{MIREGLASS}/Tide of Ash",
        "import/Dragon",
    ):
        cache_folder(storage, relative)

    before_files = file_digest(storage)
    before_folders = folder_rows()
    assert before_files, "the fixture planted real bytes to restore"
    assert {row[3] for row in before_folders} >= {
        "import",
        f"import/{GRIMHOLLOW}",
        f"import/{GRIMHOLLOW}/Sunken Kingdom",
    }, "the fixture registered the folder rows the undo has to bring back"

    plan = plan_of(client)
    placement = plan["review"]["placement"]

    assert placement["moves"] == 3
    assert placement["stays"] == 0
    assert placement["refused"] == 0
    assert placement["sentence"] == (
        "3 projects move out of the import area, 0 stay, 0 refused - each refusal "
        "names the path and the reason it cannot move"
    )
    assert placement["nothing_reason"] is None
    assert placement["folders"] == sorted([GRIMHOLLOW, MIREGLASS, THINGIVERSE]), (
        "the folder list is the destination folders, one per confirmed maker and one per site"
    )
    assert plan["steps"] == [
        {
            "index": 0,
            "op": "move",
            "summary": "move 3 project folder(s) out of the import area",
        }
    ]
    # The engine's own destinations, read off the review: a planner that invented
    # a folder (or read the display name from the spelling on disk) reds here.
    assert plan["review"]["move_list"] == [
        {
            "source": "import/Dragon",
            "target": f"{THINGIVERSE}/Dragon",
            "kind": "dir",
            "action": "move",
        },
        {
            "source": f"import/{GRIMHOLLOW}/Sunken Kingdom",
            "target": f"{GRIMHOLLOW}/Sunken Kingdom",
            "kind": "dir",
            "action": "move",
        },
        {
            "source": f"import/{MIREGLASS}/Tide of Ash",
            "target": f"{MIREGLASS}/Tide of Ash",
            "kind": "dir",
            "action": "move",
        },
    ]
    # `declared_paths` is not on the wire, so it is read off the plan object: the
    # sorted sources, destinations and creates, and NEVER the "" scope, which
    # `paths_overlap` would treat as superseding every undoable operation.
    declared = build_relocate().declared_paths
    assert declared == sorted(
        {
            "import/Dragon",
            f"import/{GRIMHOLLOW}/Sunken Kingdom",
            f"import/{MIREGLASS}/Tide of Ash",
            f"{THINGIVERSE}/Dragon",
            f"{GRIMHOLLOW}/Sunken Kingdom",
            f"{MIREGLASS}/Tide of Ash",
            THINGIVERSE,
            GRIMHOLLOW,
            MIREGLASS,
        }
    )
    assert "" not in declared

    body = submit_and_run(client, plan)

    assert body["status"] == "done", body
    for relative in (
        f"{GRIMHOLLOW}/Sunken Kingdom/model.stl",
        f"{MIREGLASS}/Tide of Ash/model.stl",
        f"{THINGIVERSE}/Dragon/model.stl",
    ):
        assert (storage / relative).is_file(), f"{relative} never landed"
    for relative in (
        f"import/{GRIMHOLLOW}/Sunken Kingdom",
        f"import/{MIREGLASS}/Tide of Ash",
        "import/Dragon",
    ):
        assert not (storage / relative).exists(), f"{relative} was never emptied"

    undone = client.post(f"/operations/{body['id']}/undo")

    assert undone.status_code == 200, undone.text
    assert undone.json()["undone"] is True
    assert undone.json()["moves"] == 3

    assert file_digest(storage) == before_files, "the undo restored every byte to its old path"
    assert folder_rows() == before_folders, "the row set, ids and parent lines included"


# --- 2: a taken destination is refused at plan time --------------------------


def test_a_colliding_destination_is_refused_at_plan_time_with_the_path_named(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PLANNER CONTRACT. Mutation: a plan that half-runs a batch or refuses without a path.

    The destination directory already exists, and the sentence asserted is
    `move_service.preflight_refusals`' OWN `destination_exists` detail - imported
    from the primitive at run time, so the planner and the primitive cannot drift
    apart without this test redding. A planner that dropped the refused pair from
    `excluded[]` (or ran the rest) fails.
    """
    source = "import/Sunken Kingdom"
    target = f"{GRIMHOLLOW}/Sunken Kingdom"
    write_bundle(storage, source)
    write_bundle(storage, target)
    monkeypatch.setattr(
        placement_service,
        "decisions",
        lambda session: planted(answer(source, proposed=target, maker=GRIMHOLLOW, promoted=True)),
    )
    before = file_digest(storage)

    plan = plan_of(client)
    placement = plan["review"]["placement"]

    with Session(engine) as session:
        findings = move_service.preflight_refusals(
            [move_service.Pair(source, target, "dir")], session, move_service.storage_root()
        )
    assert [finding["reason"] for finding in findings] == ["destination_exists"]
    expected_reason = findings[0]["detail"]
    assert "already exists; refusing to move" in expected_reason, (
        "the expectation has to be the primitive's own sentence, not a paraphrase"
    )

    assert placement["moves"] == 0
    assert placement["refused"] == 1
    assert placement["nothing_reason"] == (
        "nothing can be moved: 1 row(s) are refused, each with its reason below"
    )
    assert plan["review"]["excluded"] == [
        {"path": source, "reason": expected_reason, "count": 1, "paths": [source]}
    ]
    assert plan["steps"] == [], "a refused pair is not a step"
    assert file_digest(storage) == before, "planning wrote nothing, and nothing moved"


# --- 3: a case-only collision is refused at plan time ------------------------


def test_a_case_only_collision_is_refused_at_plan_time(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PLANNER CONTRACT. Mutation: a move that mkdirs `Artisan Guild` beside `artisan guild`.

    The folder row spells the destination's parent differently, and `mkdir` would
    make a SECOND folder beside the real one. The refusal has to name BOTH
    spellings and say why, so the operator can see the two rows that disagree.
    """
    source = "import/Dragon"
    target = "Artisan Guild/Dragon"
    write_bundle(storage, source)
    with Session(engine) as session:
        session.add(Folder(id=str(uuid4()), name="artisan guild", storage_path="artisan guild"))
        session.commit()
    monkeypatch.setattr(
        placement_service,
        "decisions",
        lambda session: planted(answer(source, proposed=target, maker="Artisan Guild", promoted=True)),
    )
    before = file_digest(storage)

    plan = plan_of(client)
    placement = plan["review"]["placement"]

    assert placement["moves"] == 0
    assert placement["refused"] == 1
    reason = plan["review"]["excluded"][0]["reason"]
    assert plan["review"]["excluded"][0]["path"] == source
    assert target in reason, "the refusal names the destination it would have made"
    assert "artisan guild" in reason, "the refusal names the row it would have shadowed"
    assert "differ only in case" in reason
    assert file_digest(storage) == before


# --- 4: the declared cap refuses, it never half-runs -------------------------


def test_the_declared_cap_refuses_rather_than_half_running(
    storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PLANNER CONTRACT. Mutation: a cap enforced per-step, so 400 folders move anyway.

    One answer over the cap is refused BEFORE any pair question is asked, and the
    sentence names both numbers. The counts are computed from
    `operations_service.MAX_RELOCATE_MOVES`, so raising the constant moves the
    expectation with it and cannot leave this test asserting yesterday's number.
    """
    cap = operations_service.MAX_RELOCATE_MOVES
    answers = [
        answer(f"import/drop-{index:03d}", proposed=f"{GRIMHOLLOW}/drop-{index:03d}")
        for index in range(cap + 1)
    ]
    monkeypatch.setattr(placement_service, "decisions", lambda session: planted(*answers))
    write_bundle(storage, "import/bystander")
    before = file_digest(storage)

    with pytest.raises(HTTPException) as raised:
        build_relocate()

    assert raised.value.status_code == 409
    assert raised.value.detail == (
        f"this plan needs {cap + 1} moves, above the declared cap of {cap}; "
        "nothing moved - narrow the scope or name fewer paths"
    )
    assert file_digest(storage) == before, "the refusal is total: nothing moved"


# --- 5: an unconfirmed maker names no folder ---------------------------------


def test_an_unconfirmed_maker_is_refused_with_the_vocabulary_link_and_does_not_move(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PLANNER CONTRACT. Mutation: gating the engine but leaving the guard first.

    Two rows, and they now sit on OPPOSITE sides of the consent boundary inside the
    import area, which is why one test holds both:

    (a) a plain row whose maker is only a suggestion, answered by the patch: the
        engine wants a real move under a name nobody confirmed, so the planner
        REFUSES it with the link to /review/vocabulary (`disposition: refused`);
    (b) the case the REAL engine answers for an unpromoted container strictly inside
        the area: `Mf-snso` files it out to the TOP LEVEL with the confirm-maker note
        (a real move, not a move under the maker), so the consent guard does not
        refuse it - it appears in `move_list` and `placement.unconfirmed` carries
        `disposition: top-level` with `note`.

    Mutation: use the old bare `not promoted` guard for every unconfirmed maker and
    (b) is refused with a falsehood ("would be moved under Artisan Guild") instead
    of moving out to the top level with its note.

    The refusal names the path, carries `{"path", "name", "href", "disposition",
    "note"}` for the queue that can confirm the name, and the refused row moves no
    byte while the lifted row moves out to the top level only on submit.
    """
    nested = "import/Artisan Guild/Sunken Kingdom"
    plain = "import/Plain Drop"
    write_bundle(storage, "import/Artisan Guild")
    write_bundle(storage, nested)
    cache_folder(storage, "import/Artisan Guild")
    cache_folder(storage, nested)
    # A small library: one drop is enough to demonstrate the container's name, and
    # the floor is the operator's own setting (`PlacementTunables.min_siblings`).
    monkeypatch.setattr(
        vocabulary_service,
        "tunables",
        lambda session=None: proposal_engine.PlacementTunables(min_siblings=1),
    )

    with Session(engine) as session:
        real = placement_service.decisions(session)
    decided = real[nested]
    assert decided.decision["rule"] == "import-area"
    assert decided.decision["proposed"] == "Sunken Kingdom", (
        "the import-area filing lifts an unpromoted container child to the top level"
    )
    assert decided.decision["parent"] == ""
    assert decided.decision["moves"] == 1
    assert decided.in_place is False
    assert decided.maker == "Artisan Guild"
    assert decided.promoted is False, "an unconfirmed name is never a declared maker"
    assert "inside the import area 'import'" in decided.decision["evidence"]
    assert (
        "confirm 'Artisan Guild' and re-run to file it under the maker"
        in decided.decision["evidence"]
    )

    monkeypatch.setattr(
        placement_service,
        "decisions",
        lambda session: {
            **real,
            plain: answer(
                plain,
                proposed="Artisan Guild/Kit",
                maker="Artisan Guild",
            ),
        },
    )
    before = file_digest(storage)

    plan = plan_of(client, params={"paths": [nested, plain]})
    placement = plan["review"]["placement"]

    assert placement["moves"] == 1
    assert placement["stays"] == 0
    assert placement["refused"] == 1
    assert placement["sentence"] == (
        "1 project move out of the import area, 0 stay, 1 refused - each refusal names "
        "the path and the reason it cannot move"
    )
    assert plan["steps"] == [
        {
            "index": 0,
            "op": "move",
            "summary": "move 1 project folder(s) out of the import area",
        }
    ]
    assert plan["review"]["move_list"] == [
        {"source": nested, "target": "Sunken Kingdom", "kind": "dir", "action": "move"}
    ]
    assert placement["unconfirmed"] == [
        {
            "path": nested,
            "name": "Artisan Guild",
            "href": "/review/vocabulary",
            "disposition": "top-level",
            "note": "confirm 'Artisan Guild' and re-run to file it under the maker",
        },
        {
            "path": plain,
            "name": "Artisan Guild",
            "href": "/review/vocabulary",
            "disposition": "refused",
            "note": "",
        },
    ]
    assert [entry["path"] for entry in plan["review"]["excluded"]] == [plain]
    assert file_digest(storage) == before, "a suggestion never moves a file"


def test_the_consent_guard_still_refuses_a_real_move_under_an_unconfirmed_creator(
    client: TestClient, storage: Path
) -> None:
    """The guard is ALIVE, and this is the leg that needs it: `creator` OUTSIDE import.

    `Mf-1ifv` moved the guard behind the in-place branch, so a test that only ever
    looked at an unpromoted ANCESTOR row would still pass with the guard deleted. The
    `creator` rule is the real engine answer that still crosses the boundary OUTSIDE
    the import area: it proposes `parent=creator.strip()` for a metadata creator,
    which need not be a vocabulary member at all, with a real move - so the row
    would be filed under a top-level folder named after an attribution line nobody
    confirmed.

    Inside `import/`, `Mf-snso` lifts the same row to the top level with the
    confirm-maker note instead (asserted here too, so the two destinations cannot be
    confused).

    Mutation: delete the guard (or gate it on nothing) and the outside-import plan
    grows a move step under `Quillwright Atelier`, creating a folder for a suggestion;
    confuse the lift in the import area with a move under the maker and the inside
    plan is refused instead of lifting to `Sunken Kingdom`.
    """
    creator = "Quillwright Atelier"
    row = f"import/{creator} - Sunken Kingdom"
    outside = f"{creator} - Moonlit Keep"
    write_bundle(storage, row, readme=f"Created by Thingiverse user {creator}\n")
    write_bundle(storage, outside, readme=f"Created by Thingiverse user {creator}\n")
    cache_folder(storage, row)
    cache_folder(storage, outside)

    with Session(engine) as session:
        real = placement_service.decisions(session)
    decided = real[row]
    assert decided.decision["rule"] == "import-area"
    assert decided.decision["maker"] == creator
    assert decided.decision["proposed"] == f"{creator} - Sunken Kingdom"
    assert decided.decision["moves"] == 1
    assert decided.in_place is False
    assert decided.promoted is False, (
        "a creator need not be a vocabulary member, which is why the guard is not dead"
    )
    assert (
        f"confirm '{creator}' and re-run to file it under the maker"
        in decided.decision["evidence"]
    )

    lifted = plan_of(client, params={"paths": [row]})
    lift_placement = lifted["review"]["placement"]
    assert lift_placement["moves"] == 1
    assert lift_placement["refused"] == 0
    assert lifted["review"]["move_list"] == [
        {
            "source": row,
            "target": f"{creator} - Sunken Kingdom",
            "kind": "dir",
            "action": "move",
        }
    ]
    assert lift_placement["unconfirmed"] == [
        {
            "path": row,
            "name": creator,
            "href": "/review/vocabulary",
            "disposition": "top-level",
            "note": f"confirm '{creator}' and re-run to file it under the maker",
        }
    ]

    outside_decided = real[outside]
    assert outside_decided.decision["rule"] == "creator"
    assert outside_decided.decision["maker"] == creator
    assert outside_decided.decision["proposed"] == f"{creator}/{outside}"
    assert outside_decided.decision["moves"] == 1, (
        "a real move, under a name nobody confirmed"
    )
    assert outside_decided.promoted is False

    planned = plan_of(client, params={"paths": [outside]})
    placement = planned["review"]["placement"]
    assert placement["moves"] == 0
    assert placement["stays"] == 0
    assert placement["refused"] == 1
    assert planned["steps"] == []
    assert placement["unconfirmed"] == [
        {
            "path": outside,
            "name": creator,
            "href": "/review/vocabulary",
            "disposition": "refused",
            "note": "",
        }
    ]
    assert planned["review"]["excluded"][0]["reason"] == (
        f'"{outside}" would be moved under "{creator}" if "{creator}" were confirmed, '
        "but it is only a suggestion, so nothing moves - confirm the maker first at "
        "/review/vocabulary"
    )


# --- 6: a zero-move plan is served WITH its reason ---------------------------


def test_a_row_already_where_placement_wants_it_plans_zero_moves_and_says_why(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PLANNER CONTRACT. Mutation: a 409 (or an empty review) for a plan with no work.

    Two zero-move plans, and the two reasons are two DIFFERENT facts: nothing to do
    (`stays`) is not nothing permitted (`refused`). The stay's reason is the
    engine's evidence VERBATIM, so a review that paraphrased the engine (or served
    a stay with no evidence) fails. The plan still answers with a `plan_id`,
    because the operator may submit a plan whose remaining steps exist even when
    this one has none - and a review the operator cannot read is not a plan.
    """
    evidence = (
        "the nearest folder above the row, 'Grimhollow Forge', names the maker "
        "'Grimhollow Forge'"
    )
    stay = answer("Grimhollow Forge/Sunken Kingdom", in_place=True, evidence=evidence)
    monkeypatch.setattr(placement_service, "decisions", lambda session: planted(stay))

    plan = plan_of(client)
    placement = plan["review"]["placement"]

    assert plan["steps"] == []
    assert isinstance(plan["plan_id"], str) and plan["plan_id"]
    assert is_plan_id_usable(plan["plan_id"])
    assert placement["moves"] == 0
    assert placement["stays"] == 1
    assert placement["nothing_reason"] == NOTHING_TO_MOVE
    assert placement["sentence"] == NOTHING_TO_MOVE
    assert placement["stay"] == [{"path": stay.path, "reason": evidence}]

    # The second leg: zero moves WITH a refusal is the other sentence.
    refused_row = answer("import/Plain Drop", proposed="Suggest Maker/Plain Drop", maker="Suggest Maker")
    monkeypatch.setattr(placement_service, "decisions", lambda session: planted(refused_row))

    refused_plan = plan_of(client)
    refused_placement = refused_plan["review"]["placement"]

    assert refused_plan["steps"] == []
    assert refused_placement["moves"] == 0
    assert refused_placement["stays"] == 0
    assert refused_placement["refused"] == 1
    assert refused_placement["nothing_reason"] == NOTHING_CAN_BE_MOVED
    assert refused_placement["sentence"] == NOTHING_CAN_BE_MOVED


# --- 6b: a row inside its own bundle's tree is not a candidate ---------------


def test_a_member_row_inside_its_own_bundle_is_not_moved_and_not_called_unreadable(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PLANNER CONTRACT. Mutation: every facts-less row reported as a broken payload.

    `placement_service` answers `STATE_NOT_CANDIDATE` for a row inside its own
    bundle's tree: it is not a placement candidate at all, so the review says so
    in its own words rather than claiming the Curator stored something unreadable.
    Zero steps, ONE grouped line and the fourth sentence - a member row is the
    case the old blanket sentence turned into an alarm on every bundle.
    """
    member = "import/Kit/grip-5461913"
    monkeypatch.setattr(
        placement_service,
        "decisions",
        lambda session: planted(
            placement_service.CachedDecision(
                path=member,
                state=placement_service.STATE_NOT_CANDIDATE,
                reading="member-of-bundle",
            )
        ),
    )

    plan = plan_of(client)
    placement = plan["review"]["placement"]

    assert plan["steps"] == []
    assert placement["moves"] == 0
    assert placement["refused"] == 0
    assert placement["not_candidates"] == 1
    assert placement["sentence"] == NOTHING_TO_MOVE_INSIDE
    assert plan["review"]["excluded"] == [
        {"path": member, "reason": NOT_A_CANDIDATE, "count": 1, "paths": [member]}
    ]
    assert all("unreadable" not in entry["reason"] for entry in plan["review"]["excluded"])


# --- 7: a bundle create says where it will be moved, BEFORE approval --------


KIT = "import/Kit"
KIT_GROUP = "grip-5461913"
# The same tree `tests/test_operations.py` uses for a confirmed detection row: one
# group that is both `foreign` and `separable`, so excluding it is legal.
KIT_TREE = {
    f"{KIT}/body.stl": b"solid body\nendsolid body\n",
    f"{KIT}/lid.stl": b"solid lid\nendsolid lid\n",
    f"{KIT}/{KIT_GROUP}/README.txt": (
        b"Grip\nCreated by Thingiverse user somebody\nLicensed under CC BY-NC\n"
    ),
    f"{KIT}/{KIT_GROUP}/grip.stl": b"solid grip\nendsolid grip\n",
}
KIT_OWN = {f"{KIT}/body.stl", f"{KIT}/lid.stl"}
KIT_BUNDLE = {"shape": "one-project", "exclude_groups": [KIT_GROUP]}


def kit_tree(storage: Path) -> None:
    for relative, body in KIT_TREE.items():
        write(storage, relative, body)
    state = library_scan.scan_storage_root()
    assert state.failed == 0, state.errors


def plan_bundle(name: str = "Kit project"):
    """The Scope B planner, read with its server-side args so member paths are visible."""
    with Session(engine) as session:
        return operations_service.build_plan(
            session, "create-project", KIT, {"name": name, "bundle": KIT_BUNDLE}
        )


def test_a_bundle_create_says_it_will_be_moved_before_the_operator_approves(
    storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """SCOPE B SEAM. Mutation: a create that reports paths it will not actually use.

    `_plan_create_project_from_bundle` asks `placement_service.decide` for its ONE
    row, so that is the patched seam. Three legs, because a review that is silent
    in either zero-move case is the false state the placement block exists to
    prevent:

    1. a confirmed maker answer PREPENDS a `move` step, and every index and every
       path after it is the PROJECTED destination - `project_step` must point at
       the shifted create step, and `args["key"]`/`members[].path`/`projects[].root`
       must all name where the files will LAND, never where they sit now;
    2. an already-in-place answer plans NO move and says `already in place:` - and
       `Mf-1ifv` made this the SECOND leg that matters: an in-place row under an
       UNPROMOTED container's name reaches this branch too, because the consent
       guard is asked of a move (`not answer.in_place`). Before that, the guard ran
       first and described a stay as "would be moved under X", a move the engine no
       longer proposes. Mutation: drop the `not answer.in_place` term and leg 2b's
       `nothing_reason` becomes that refusal;
    2b. the guard is still asked when the move is REAL: an unpromoted maker whose
       destination differs refuses, so "gated behind in_place" never means "dead";
    3. an unmeasured bundle plans NO move and names the missing measurement.
    """
    kit_tree(storage)
    destination = f"{GRIMHOLLOW}/Kit"
    monkeypatch.setattr(
        placement_service,
        "decide",
        lambda session, path: answer(path, proposed=destination, maker=GRIMHOLLOW, promoted=True),
    )

    plan = plan_bundle()

    assert [step["op"] for step in plan.steps] == [
        "move",
        "create-project",
        "verify-members",
        "verify-cover",
    ]
    assert [step["index"] for step in plan.steps] == [0, 1, 2, 3]
    create = plan.steps[1]
    assert plan.steps[2]["args"]["project_step"] == create["index"] == 1
    assert plan.steps[3]["args"]["project_step"] == create["index"] == 1
    assert plan.review["placement"]["sentence"] == f"will be moved under {GRIMHOLLOW}/"
    assert plan.review["moves"] == 1
    assert plan.review["projects"][0]["root"] == destination
    assert create["args"]["key"] == destination
    member_paths = sorted(member["path"] for member in create["args"]["members"])
    assert member_paths == sorted(
        f"{destination}/{Path(path).name}" for path in KIT_OWN
    ), "every member is named at the path the move will leave it at"

    # Leg 2: already in place. NO move step, and the block says why in words.
    monkeypatch.setattr(
        placement_service,
        "decide",
        lambda session, path: answer(
            path, proposed=path, maker=GRIMHOLLOW, promoted=True, in_place=True
        ),
    )

    in_place = plan_bundle()

    assert [step["op"] for step in in_place.steps] == [
        "create-project",
        "verify-members",
        "verify-cover",
    ]
    assert [step["index"] for step in in_place.steps] == [0, 1, 2]
    assert in_place.review["moves"] == 0
    assert in_place.review["move_list"] == []
    assert in_place.review["projects"][0]["root"] == KIT
    assert in_place.review["placement"]["nothing_reason"].startswith("already in place:")

    # Leg 2b: the same in-place answer, but the maker is NOT confirmed - the shape
    # every unpromoted `ancestor-maker` row now has. It is still in place, so it is
    # still created where it is with the engine's reason, never as a move waiting
    # for consent.
    monkeypatch.setattr(
        placement_service,
        "decide",
        lambda session, path: answer(
            path, proposed=path, maker="Artisan Guild", promoted=False, in_place=True
        ),
    )

    unconfirmed_in_place = plan_bundle()

    assert [step["op"] for step in unconfirmed_in_place.steps] == [
        "create-project",
        "verify-members",
        "verify-cover",
    ]
    assert unconfirmed_in_place.review["moves"] == 0
    assert unconfirmed_in_place.review["placement"]["nothing_reason"].startswith(
        "already in place:"
    ), "an in-place row is never described as a move waiting for consent"

    # Leg 2c: an unpromoted maker with a destination that is NOT where the bundle
    # sits is the case the guard exists for, and it still refuses.
    monkeypatch.setattr(
        placement_service,
        "decide",
        lambda session, path: answer(
            path, proposed="Artisan Guild/Kit", maker="Artisan Guild", promoted=False
        ),
    )

    unconfirmed_move = plan_bundle()

    assert unconfirmed_move.review["moves"] == 0
    assert unconfirmed_move.review["placement"]["nothing_reason"] == (
        '"import/Kit" would be moved under "Artisan Guild" if "Artisan Guild" were '
        "confirmed, but it is only a suggestion, so nothing moves - confirm the "
        "maker first at /review/vocabulary"
    )
    assert unconfirmed_move.review["placement"]["unconfirmed"] == [
        {
            "path": KIT,
            "name": "Artisan Guild",
            "href": "/review/vocabulary",
            "disposition": "refused",
            "note": "",
        }
    ]

    # Leg 3: no cached answer at all. The bundle is created where it is, and the
    # review says the Curator has not measured it rather than inventing a folder.
    monkeypatch.setattr(placement_service, "decide", lambda session, path: None)

    unmeasured = plan_bundle()

    assert [step["op"] for step in unmeasured.steps] == [
        "create-project",
        "verify-members",
        "verify-cover",
    ]
    assert unmeasured.review["moves"] == 0
    assert unmeasured.review["placement"]["nothing_reason"] == (
        "the Curator has not measured this bundle, so it is created where it is "
        "and nothing is moved"
    )


# --- 8: the cache proof ------------------------------------------------------


def test_the_plan_opens_no_archive_and_reads_no_bytes(
    storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """THE CACHE PROOF. Mutation: a planner that re-walks or re-measures to decide.

    Real cached rows are planted FIRST (real directories, real
    `proposal_engine.measure`, `curator_cache.upsert_measure`), and only then is
    every seam that could open an archive, read a document or walk a directory
    replaced by a trap that increments a `curator_pass.PassStats` counter AND
    raises. So "the plan read nothing" is measured, not claimed: a plan that
    touched one seam fails outright, and the counter it incremented is asserted
    zero as well, which is what makes this stronger than a test for an absent
    field.

    `archive_reads` is on the wire for the same reason: `read` is zero and `cached`
    is the exact number of rows the plan answered FROM, so a plan that answered
    from nothing (or claimed more than it planted) fails here.
    """
    planted_rows = (
        f"import/{GRIMHOLLOW}/Sunken Kingdom",
        f"import/{MIREGLASS}/Tide of Ash",
        "import/Dragon",
    )
    for relative in planted_rows:
        write_bundle(
            storage,
            relative,
            readme=THINGIVERSE_README if relative == "import/Dragon" else None,
        )
    confirm_maker(GRIMHOLLOW)
    confirm_maker(MIREGLASS)
    for relative in planted_rows:
        cache_folder(storage, relative)

    stats = curator_pass.PassStats()

    def trap(name: str, *, archive: bool = False):
        def reached(*_args: object, **_kwargs: object) -> None:
            stats.bytes_read += 1
            if archive:
                stats.archives_opened += 1
            raise AssertionError(f"the plan reached {name}")

        return reached

    # Every name below exists in this build; `hasattr` is asserted so a rename is
    # a red here rather than a seam that is silently not trapped.
    seams = (
        (proposal_engine, "measure", False),
        (proposal_engine, "measure_archive", True),
        (proposal_engine, "harvest_documents", True),
        (proposal_engine, "open_archive", True),
        (proposal_engine, "archive_census", True),
        (proposal_engine, "scan_levels", False),
        (library_scan, "iter_directories", False),
    )
    for module, name, archive in seams:
        assert hasattr(module, name), f"{module.__name__}.{name} is not a seam this build owns"
        monkeypatch.setattr(module, name, trap(f"{module.__name__}.{name}", archive=archive))

    # The traps are live, not decorative: one direct call proves the wiring and
    # increments the counter, which is then reset so the assertion below is about
    # the PLAN alone.
    with pytest.raises(AssertionError, match="the plan reached proposal_engine.scan_levels"):
        proposal_engine.scan_levels(str(storage))
    assert stats.bytes_read == 1
    stats.bytes_read = 0
    stats.archives_opened = 0

    plan = build_relocate()

    assert stats.archives_opened == 0, "the plan opened no archive"
    assert stats.bytes_read == 0, "the plan read no bytes"
    assert plan.review["placement"]["archive_reads"] == {"read": 0, "cached": 3}
    assert plan.review["placement"]["moves"] == 3
    assert plan.review["move_list"] == [
        {
            "source": "import/Dragon",
            "target": f"{THINGIVERSE}/Dragon",
            "kind": "dir",
            "action": "move",
        },
        {
            "source": f"import/{GRIMHOLLOW}/Sunken Kingdom",
            "target": f"{GRIMHOLLOW}/Sunken Kingdom",
            "kind": "dir",
            "action": "move",
        },
        {
            "source": f"import/{MIREGLASS}/Tide of Ash",
            "target": f"{MIREGLASS}/Tide of Ash",
            "kind": "dir",
            "action": "move",
        },
    ]


# --- 9: moving a project keeps its group tree (Mf-g0ut) ---------------------


SUNKEN_ABBEY = "Grimhollow Forge - The Sunken Abbey"
ABBEY_SOURCE = f"import/{SUNKEN_ABBEY}"
ABBEY_MOVED = f"{THINGIVERSE}/{SUNKEN_ABBEY}"


def test_moving_a_project_keeps_its_group_tree_and_its_drift_answer_to_the_letter(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Mf-g0ut: the README shoot's reproduction - move a project, and the page must not change.

    Reproduced in a browser on a throwaway instance: the fixture library
    ``import/Grimhollow Forge - The Sunken Abbey`` holds three group folders and
    a ``_source`` archive folder; before the move ``GET /project/{id}/bundle-drift``
    answers ``known``/0 at the import path WITH its group tree, and after the move
    it answered ``unknown``/null with no tree because the marker still named the
    pre-move folder.

    The root also holds one ``.stl`` of its own so ``root_members`` is honestly
    non-zero: the root's own count and each group's count then both prove the
    tree survived, not merely that it is non-empty. The project is created
    through the real API over every model, the folder is cached and the placement
    decision moves it under ``Thingiverse/``, and the run is the real relocate
    operation. The AFTER body is an explicit, full expected dict - the BEFORE
    body with only ``root`` changed - so an assertion failure names exactly what
    the page would show instead.

    Mutation: drop the marker rewrite (today's tree) and the AFTER read answers
    ``unknown``/``null`` with no groups; drop the reroot fallback and a stale
    hand-written marker cannot heal either.
    """
    write(storage, f"{ABBEY_SOURCE}/root-part.stl")
    write(storage, f"{ABBEY_SOURCE}/Abbey Tower/abbey-tower.stl")
    write(storage, f"{ABBEY_SOURCE}/Ruined Arch/ruined-arch.stl")
    write(storage, f"{ABBEY_SOURCE}/The Drowned Choir/drowned-choir.stl")
    write(storage, f"{ABBEY_SOURCE}/_source/abbey.zip", b"PK\x05\x06" + b"\x00" * 18)
    write(storage, f"{ABBEY_SOURCE}/README.txt", THINGIVERSE_README.encode())
    scan_and_seed(storage)
    confirm_maker(GRIMHOLLOW)
    cache_folder(storage, ABBEY_SOURCE)
    monkeypatch.setattr(
        placement_service,
        "decisions",
        lambda session: planted(answer(ABBEY_SOURCE, proposed=ABBEY_MOVED)),
    )

    project = client.post("/projects", json={"name": SUNKEN_ABBEY})
    assert project.status_code == 201, project.text
    project_id = project.json()["id"]
    member_paths = [
        f"{ABBEY_SOURCE}/root-part.stl",
        f"{ABBEY_SOURCE}/Abbey Tower/abbey-tower.stl",
        f"{ABBEY_SOURCE}/Ruined Arch/ruined-arch.stl",
        f"{ABBEY_SOURCE}/The Drowned Choir/drowned-choir.stl",
    ]
    with Session(engine) as session:
        member_ids = [session.exec(select(Asset).where(Asset.storage_path == path)).one().id for path in member_paths]
    added = client.post(f"/project/{project_id}/assets", json={"asset_ids": member_ids})
    assert added.status_code == 200, added.text
    project_service.set_project_metadata_marker(
        project_id,
        {
            "_bundle": {
                "key": ABBEY_SOURCE,
                "rel_dir": ABBEY_SOURCE,
                "detector": "compound-bundle",
                "shape": "compound",
                "cover": {
                    "asset_id": member_ids[1],
                    "rel_path": member_paths[1],
                    "reason": "the largest image",
                },
            }
        },
    )

    expected_before = {
        "state": "known",
        "count": 0,
        "asset_ids": [],
        "root": ABBEY_SOURCE,
        "groups": [
            {
                "name": "Abbey Tower",
                "path": "Abbey Tower",
                "models": 1,
                "members": 1,
                "foreign": False,
                "separable": False,
                "truncated": False,
                "children": [],
            },
            {
                "name": "Ruined Arch",
                "path": "Ruined Arch",
                "models": 1,
                "members": 1,
                "foreign": False,
                "separable": False,
                "truncated": False,
                "children": [],
            },
            {
                "name": "The Drowned Choir",
                "path": "The Drowned Choir",
                "models": 1,
                "members": 1,
                "foreign": False,
                "separable": False,
                "truncated": False,
                "children": [],
            },
        ],
        "root_members": 1,
        "truncated": False,
    }
    before = client.get(f"/project/{project_id}/bundle-drift")
    assert before.status_code == 200, before.text
    assert before.json() == expected_before

    plan = plan_of(client)
    assert plan["review"]["move_list"] == [
        {"source": ABBEY_SOURCE, "target": ABBEY_MOVED, "kind": "dir", "action": "move"}
    ]
    body = submit_and_run(client, plan)
    assert body["status"] == "done", body
    assert (storage / ABBEY_MOVED / "Abbey Tower" / "abbey-tower.stl").is_file()
    assert not (storage / ABBEY_SOURCE).exists()

    expected_after = {
        "state": "known",
        "count": 0,
        "asset_ids": [],
        "root": ABBEY_MOVED,
        "groups": [
            {
                "name": "Abbey Tower",
                "path": "Abbey Tower",
                "models": 1,
                "members": 1,
                "foreign": False,
                "separable": False,
                "truncated": False,
                "children": [],
            },
            {
                "name": "Ruined Arch",
                "path": "Ruined Arch",
                "models": 1,
                "members": 1,
                "foreign": False,
                "separable": False,
                "truncated": False,
                "children": [],
            },
            {
                "name": "The Drowned Choir",
                "path": "The Drowned Choir",
                "models": 1,
                "members": 1,
                "foreign": False,
                "separable": False,
                "truncated": False,
                "children": [],
            },
        ],
        "root_members": 1,
        "truncated": False,
    }
    after = client.get(f"/project/{project_id}/bundle-drift")
    assert after.status_code == 200, after.text
    assert after.json() == expected_after

    # The ticket says the bug SURVIVES a rescan, so the fix must survive it too:
    # a scan registers the new paths and must not make the healed answer flip back.
    rescanned = library_scan.scan_storage_root()
    assert rescanned.failed == 0, rescanned.errors
    assert client.get(f"/project/{project_id}/bundle-drift").json() == expected_after


# --- Mf-snso: filing existing projects out of the import area -------------


def asset_rows() -> List[Tuple]:
    """Every asset row as the identity/location pair an undo owes back."""
    with Session(engine) as session:
        return sorted((asset.id, asset.storage_path) for asset in session.exec(select(Asset)))


def assetfile_rows() -> List[Tuple]:
    """Every assetfile row as the identity/location triple an undo owes back."""
    with Session(engine) as session:
        return sorted(
            (row.id, row.asset_id, row.storage_path)
            for row in session.exec(select(AssetFile))
        )


def project_markers() -> dict:
    """Every project's parsed `_bundle` marker (never the raw metadata string)."""
    with Session(engine) as session:
        return {
            project.id: project_service.bundle_marker_of(project.metadata_json)
            for project in session.exec(select(Project))
        }


def test_an_unconfirmed_maker_inside_import_moves_to_top_level_with_note_and_undo_restores(
    client: TestClient, storage: Path
) -> None:
    """AC-3/AC-6: unconfirmed creator rows in `import/` file at the top, not under the maker.

    REAL ENGINE. Three rows naming a creator as their name prefix strictly inside
    the import area; the creator is NOT a confirmed vocabulary row, so `Mf-snso`
    lifts each to the top level with the exact confirm-maker note and disposition
    `top-level`.
    The move empties the placeholder `import/` folder row and directory, and the
    undo restores bytes, folder rows and asset rows byte-for-byte.

    Mutation: file an unconfirmed maker under `Quillwright/` and the destinations
    and note red; drop the entry and `placement.unconfirmed` is empty; fail to
    retire the emptied `import` row and the placeholder assertion reds.
    """
    creator = "Quillwright Atelier"
    names = (
        f"{creator} - Alpha",
        f"{creator} - Beta",
        f"{creator} - Gamma",
    )
    for name in names:
        write_bundle(
            storage,
            f"import/{name}",
            readme=f"Created by Thingiverse user {creator}\n",
        )
    scan_and_seed(storage)
    for name in names:
        cache_folder(storage, f"import/{name}")

    before_files = file_digest(storage)
    before_folders = folder_rows()
    before_assets = asset_rows()
    before_assetfiles = assetfile_rows()
    before_markers = project_markers()
    assert any(row[3] == "import" for row in before_folders)

    plan = plan_of(client)
    placement = plan["review"]["placement"]
    note = f"confirm '{creator}' and re-run to file it under the maker"

    assert placement["moves"] == 3
    assert placement["stays"] == 0
    assert placement["refused"] == 0
    assert placement["sentence"] == (
        "3 projects move out of the import area, 0 stay, 0 refused - each refusal "
        "names the path and the reason it cannot move"
    )
    assert placement["nothing_reason"] is None
    assert plan["steps"] == [
        {
            "index": 0,
            "op": "move",
            "summary": "move 3 project folder(s) out of the import area",
        }
    ]
    assert plan["review"]["move_list"] == [
        {"source": f"import/{name}", "target": name, "kind": "dir", "action": "move"}
        for name in names
    ]
    assert placement["unconfirmed"] == [
        {
            "path": f"import/{name}",
            "name": creator,
            "href": "/review/vocabulary",
            "disposition": "top-level",
            "note": note,
        }
        for name in names
    ]
    assert placement["folders"] == []

    body = submit_and_run(client, plan)
    assert body["status"] == "done", body
    for name in names:
        assert (storage / name / "model.stl").is_file()
        assert not (storage / "import" / name).exists()
    assert not (storage / "import").exists(), "the placeholder import folder is emptied"
    paths = {row[3] for row in folder_rows()}
    assert not any(path.startswith("import/") for path in paths), (
        "no folder row remains under the import area"
    )
    for name in names:
        assert name in paths, "the moved project folder row exists at its destination"
        assert any(path == f"{name}/model.stl" for _id, path in asset_rows())

    undone = client.post(f"/operations/{body['id']}/undo")
    assert undone.status_code == 200, undone.text
    assert undone.json()["undone"] is True
    assert undone.json()["moves"] == 3
    assert file_digest(storage) == before_files
    assert folder_rows() == before_folders
    assert asset_rows() == before_assets
    assert assetfile_rows() == before_assetfiles
    assert project_markers() == before_markers


def test_confirmed_maker_no_evidence_and_site_rows_inside_import_move_as_cascade_decides(
    client: TestClient, storage: Path
) -> None:
    """AC-6: confirmed maker -> maker folder; no evidence -> top level; site -> site folder.

    REAL ENGINE inside the configured area. The new rule only files OUT of the
    area, keeping the cascade's own destination for a confirmed maker and a site
    download; a no-evidence row lands at the top level.

    Mutation: flatten a confirmed maker or a site download to the top level inside
    the area and the two destinations red; leave the no-evidence row in place and
    the move count reds.
    """
    confirm_maker(GRIMHOLLOW)
    write_bundle(storage, f"import/{GRIMHOLLOW}/Sunken Kingdom")
    write_bundle(storage, "import/Plain Drop")
    write_bundle(storage, "import/Thingiverse Drop", readme=THINGIVERSE_README)
    scan_and_seed(storage)
    for relative in (
        f"import/{GRIMHOLLOW}/Sunken Kingdom",
        "import/Plain Drop",
        "import/Thingiverse Drop",
    ):
        cache_folder(storage, relative)

    plan = plan_of(client, target="import")
    placement = plan["review"]["placement"]
    expected = [
        {
            "source": f"import/{GRIMHOLLOW}/Sunken Kingdom",
            "target": f"{GRIMHOLLOW}/Sunken Kingdom",
            "kind": "dir",
            "action": "move",
        },
        {
            "source": "import/Plain Drop",
            "target": "Plain Drop",
            "kind": "dir",
            "action": "move",
        },
        {
            "source": "import/Thingiverse Drop",
            "target": f"{THINGIVERSE}/Thingiverse Drop",
            "kind": "dir",
            "action": "move",
        },
    ]
    assert placement["moves"] == 3
    assert placement["refused"] == 0
    assert placement["unconfirmed"] == []
    assert plan["review"]["move_list"] == expected
    assert placement["sentence"] == (
        "3 projects move out of the import area, 0 stay, 0 refused - each refusal "
        "names the path and the reason it cannot move"
    )
    assert plan["steps"][0]["summary"] == "move 3 project folder(s) out of the import area"

    body = submit_and_run(client, plan)
    assert body["status"] == "done", body
    assert (storage / GRIMHOLLOW / "Sunken Kingdom" / "model.stl").is_file()
    assert (storage / "Plain Drop" / "model.stl").is_file()
    assert (storage / THINGIVERSE / "Thingiverse Drop" / "model.stl").is_file()
    assert not (storage / "import").exists()


def test_outside_project_is_unaffected_and_a_mixed_plan_names_both(
    client: TestClient, storage: Path
) -> None:
    """A project outside the area is untouched by `target=\"import\"`; a mixed plan says so.

    Mutation: count every move as out-of-import and the mixed sentence loses
    `(1 out of the import area)`; include an outside row in a target=`import`
    plan and the move list grows.
    """
    write_bundle(storage, "import/Alpha")
    write_bundle(storage, "Outside Drop", readme=THINGIVERSE_README)
    scan_and_seed(storage)
    cache_folder(storage, "import/Alpha")
    cache_folder(storage, "Outside Drop")

    scoped = plan_of(client, target="import")
    scoped_placement = scoped["review"]["placement"]
    assert scoped["review"]["move_list"] == [
        {"source": "import/Alpha", "target": "Alpha", "kind": "dir", "action": "move"}
    ]
    assert scoped_placement["refused"] == 0
    assert scoped_placement["stays"] == 0
    assert "Outside Drop" not in {
        entry["path"] for entry in scoped["review"]["excluded"]
    }
    assert scoped_placement["sentence"] == (
        "1 project move out of the import area, 0 stay, 0 refused - each refusal names "
        "the path and the reason it cannot move"
    )
    assert scoped["steps"][0]["summary"] == (
        "move 1 project folder(s) out of the import area"
    )

    outside_only = plan_of(client, target="", params={"paths": ["Outside Drop"]})
    assert outside_only["review"]["move_list"] == [
        {
            "source": "Outside Drop",
            "target": f"{THINGIVERSE}/Outside Drop",
            "kind": "dir",
            "action": "move",
        }
    ]
    assert outside_only["review"]["placement"]["sentence"] == (
        "1 project move, 0 stay, 0 refused - each refusal names the path and the reason "
        "it cannot move"
    )
    assert outside_only["steps"][0]["summary"] == (
        "move 1 project folder(s) under their maker and site folders"
    )

    mixed = plan_of(
        client,
        target="",
        params={"paths": ["import/Alpha", "Outside Drop"]},
    )
    assert mixed["review"]["placement"]["moves"] == 2
    assert mixed["review"]["placement"]["sentence"] == (
        "2 projects move (1 out of the import area), 0 stay, 0 refused - each refusal "
        "names the path and the reason it cannot move"
    )
    assert mixed["steps"][0]["summary"] == (
        "move 2 project folder(s) under their maker and site folders and out of the "
        "import area"
    )
    assert {(entry["source"], entry["target"]) for entry in mixed["review"]["move_list"]} == {
        ("import/Alpha", "Alpha"),
        ("Outside Drop", f"{THINGIVERSE}/Outside Drop"),
    }


def test_disjoint_scope_parts_run_and_undo_independently(
    client: TestClient, storage: Path
) -> None:
    """Two disjoint declared path sets are independent operations, each undoable.

    Mutation: let one undo fold every move in the library (or refuse the second
    plan as overlapping) and the first part's move is reverted or blocked.
    """
    write_bundle(storage, "import/Part One")
    write_bundle(storage, "import/Part Two")
    scan_and_seed(storage)
    cache_folder(storage, "import/Part One")
    cache_folder(storage, "import/Part Two")
    before_files = file_digest(storage)
    before_folders = folder_rows()
    before_assets = asset_rows()

    first_plan = plan_of(
        client, target="import", params={"paths": ["import/Part One"]}
    )
    assert first_plan["review"]["move_list"] == [
        {
            "source": "import/Part One",
            "target": "Part One",
            "kind": "dir",
            "action": "move",
        }
    ]
    first = submit_and_run(client, first_plan)
    assert first["status"] == "done", first
    after_first_files = file_digest(storage)
    after_first_folders = folder_rows()
    after_first_assets = asset_rows()
    assert (storage / "Part One" / "model.stl").is_file()
    assert (storage / "import" / "Part Two" / "model.stl").is_file()

    second_plan = plan_of(
        client, target="import", params={"paths": ["import/Part Two"]}
    )
    assert second_plan["review"]["move_list"] == [
        {
            "source": "import/Part Two",
            "target": "Part Two",
            "kind": "dir",
            "action": "move",
        }
    ]
    second = submit_and_run(client, second_plan)
    assert second["status"] == "done", second
    assert (storage / "Part Two" / "model.stl").is_file()
    assert not (storage / "import").exists()

    undo_second = client.post(f"/operations/{second['id']}/undo")
    assert undo_second.status_code == 200, undo_second.text
    assert undo_second.json()["undone"] is True
    assert file_digest(storage) == after_first_files, "undoing part 2 leaves part 1 moved"
    assert folder_rows() == after_first_folders
    assert asset_rows() == after_first_assets

    undo_first = client.post(f"/operations/{first['id']}/undo")
    assert undo_first.status_code == 200, undo_first.text
    assert undo_first.json()["undone"] is True
    assert file_digest(storage) == before_files
    assert folder_rows() == before_folders
    assert asset_rows() == before_assets


def test_destination_collisions_inside_import_are_refused_at_plan_time_naming_both_paths(
    client: TestClient, storage: Path
) -> None:
    """A top-level or maker-folder destination that already exists is refused naming both.

    REAL ENGINE. The refusal is `move_service.preflight_refusals`' own
    `destination_exists` sentence, so the planner and the primitive cannot drift.

    Mutation: drop the preflight question and the run clobbers an existing project
    folder; paraphrase the sentence and the expected detail reds.
    """
    # (a) top-level `<name>` already exists.
    write_bundle(storage, "import/Plain Drop")
    write_bundle(storage, "Plain Drop")
    scan_and_seed(storage)
    cache_folder(storage, "import/Plain Drop")
    with Session(engine) as session:
        findings = move_service.preflight_refusals(
            [move_service.Pair("import/Plain Drop", "Plain Drop", "dir")],
            session,
            move_service.storage_root(),
        )
    assert [finding["reason"] for finding in findings] == ["destination_exists"]
    expected_top = findings[0]["detail"]

    top_plan = plan_of(client, params={"paths": ["import/Plain Drop"]})
    top_placement = top_plan["review"]["placement"]
    assert top_placement["moves"] == 0
    assert top_placement["refused"] == 1
    assert top_plan["steps"] == []
    assert top_plan["review"]["excluded"] == [
        {
            "path": "import/Plain Drop",
            "reason": expected_top,
            "count": 1,
            "paths": ["import/Plain Drop"],
        }
    ]
    assert '"import/Plain Drop"' in expected_top
    assert '"Plain Drop"' in expected_top

    # (b) a confirmed maker's folder target already exists.
    truncate_everything()
    confirm_maker(GRIMHOLLOW)
    source = f"import/{GRIMHOLLOW}/Sunken Kingdom"
    target = f"{GRIMHOLLOW}/Sunken Kingdom"
    write_bundle(storage, source)
    write_bundle(storage, target)
    scan_and_seed(storage)
    cache_folder(storage, source)
    with Session(engine) as session:
        findings = move_service.preflight_refusals(
            [move_service.Pair(source, target, "dir")],
            session,
            move_service.storage_root(),
        )
    assert [finding["reason"] for finding in findings] == ["destination_exists"]
    expected_maker = findings[0]["detail"]

    maker_plan = plan_of(client, params={"paths": [source]})
    maker_placement = maker_plan["review"]["placement"]
    assert maker_placement["moves"] == 0
    assert maker_placement["refused"] == 1
    assert maker_plan["review"]["excluded"] == [
        {"path": source, "reason": expected_maker, "count": 1, "paths": [source]}
    ]
    assert f'"{source}"' in expected_maker
    assert f'"{target}"' in expected_maker


def test_nested_sources_and_duplicate_destinations_are_refused_intra_plan(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Plan-internal pair questions name both paths before anything moves.

    (a) a source strictly inside another pair's source is refused naming both and
        the holding-project sentence;
    (b) two pairs aimed at the same (or casefold-equal) destination refuse the
        later pair naming both sources and the target.

    Mutation: drop either check and the run moves a directory out from under
    another move; name only one path and the operator cannot see the conflict.
    """
    outer = "import/Outer"
    inner = "import/Outer/Inner"
    write_bundle(storage, outer)
    write_bundle(storage, inner)
    monkeypatch.setattr(
        placement_service,
        "decisions",
        lambda session: planted(
            answer(outer, proposed="Outer"),
            answer(inner, proposed="Inner"),
        ),
    )
    nested = plan_of(client, params={"paths": [outer, inner]})
    nested_placement = nested["review"]["placement"]
    assert nested_placement["moves"] == 1
    assert nested_placement["refused"] == 1
    assert nested["review"]["move_list"] == [
        {"source": outer, "target": "Outer", "kind": "dir", "action": "move"}
    ]
    assert nested["review"]["excluded"] == [
        {
            "path": inner,
            "reason": (
                f'"{inner}" is inside the project folder "{outer}", and a project '
                "whose folder holds another project is never moved separately"
            ),
            "count": 1,
            "paths": [inner],
        }
    ]

    first = "import/Drop One"
    second = "import/Drop Two"
    write_bundle(storage, first)
    write_bundle(storage, second)
    monkeypatch.setattr(
        placement_service,
        "decisions",
        lambda session: planted(
            answer(first, proposed="Thingiverse/Dup"),
            answer(second, proposed="thingiverse/dup"),
        ),
    )
    duplicate = plan_of(client, params={"paths": [first, second]})
    duplicate_placement = duplicate["review"]["placement"]
    assert duplicate_placement["moves"] == 1
    assert duplicate_placement["refused"] == 1
    assert duplicate["review"]["move_list"] == [
        {
            "source": first,
            "target": "Thingiverse/Dup",
            "kind": "dir",
            "action": "move",
        }
    ]
    assert duplicate["review"]["excluded"] == [
        {
            "path": second,
            "reason": (
                f'"{second}" and "{first}" would both move to "thingiverse/dup"; '
                "two projects cannot share one destination folder"
            ),
            "count": 1,
            "paths": [second],
        }
    ]


def test_an_archive_row_inside_import_is_refused_as_an_archive_not_a_directory_move(
    client: TestClient, storage: Path
) -> None:
    """An archive inside the import area is refused with the archive sentence, not moved.

    Mutation: treat the archive row as a folder move and the message loses
    "archive, not a folder" / the planner plans a directory move of a file.
    """
    source = "import/Thing.zip"
    write(storage, source, b"PK\x05\x06" + b"\x00" * 18)
    scan_and_seed(storage)
    cache_folder(storage, source)

    plan = plan_of(client, params={"paths": [source]})
    placement = plan["review"]["placement"]
    assert placement["moves"] == 0
    assert placement["refused"] == 1
    assert placement["sentence"] == (
        "nothing can be moved: 1 row(s) are refused, each with its reason below"
    )
    assert plan["steps"] == []
    assert plan["review"]["excluded"] == [
        {
            "path": source,
            "reason": (
                f'"{source}" is an archive, not a folder; extract it first and the '
                "folder it makes can be placed"
            ),
            "count": 1,
            "paths": [source],
        }
    ]


def test_the_move_cap_permits_151_import_rows_and_a_smaller_cap_refuses_with_the_message(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-3: the existing 400 cap permits 151 moves; a smaller cap is a total 409.

    Mutation: enforce the cap per step and the 151-row plan half-runs; drop the
    count/cap/message from the 409 and the operator cannot see what to narrow.
    """
    assert operations_service.MAX_RELOCATE_MOVES == 400
    answers = []
    for index in range(151):
        source = f"import/drop-{index:03d}"
        write_bundle(storage, source)
        answers.append(answer(source, proposed=f"Thingiverse/drop-{index:03d}"))
    monkeypatch.setattr(placement_service, "decisions", lambda session: planted(*answers))

    permitted = plan_of(client, target="import")
    assert permitted["review"]["placement"]["moves"] == 151
    assert permitted["review"]["placement"]["refused"] == 0
    assert permitted["review"]["placement"]["sentence"] == (
        "151 projects move out of the import area, 0 stay, 0 refused - each refusal "
        "names the path and the reason it cannot move"
    )
    assert permitted["steps"][0]["summary"] == (
        "move 151 project folder(s) out of the import area"
    )

    small = [
        answer(f"import/small-{index}", proposed=f"Thingiverse/small-{index}")
        for index in range(3)
    ]
    monkeypatch.setattr(placement_service, "decisions", lambda session: planted(*small))
    monkeypatch.setattr(operations_service, "MAX_RELOCATE_MOVES", 2)
    response = client.post(
        "/operations/plan",
        json={"workflow": "relocate", "target": "import", "params": {}},
    )
    assert response.status_code == 409, response.text
    assert response.json()["detail"] == (
        "this plan needs 3 moves, above the declared cap of 2; nothing moved - "
        "narrow the scope or name fewer paths"
    )


def test_project_pages_follow_the_import_area_move_and_undo_restores_byte_identical_state(
    client: TestClient, storage: Path
) -> None:
    """AC-6: marker and markerless projects keep reading across move + undo.

    A marked project (`_bundle` follows the move via the marker rewrite) and a
    markerless asset-only project (whose assets follow by folder prefix rewrite)
    both sit inside `import/`. After the move: GET bundle-drift and GET assets
    read the new paths; undo restores bytes, folder/asset rows, parsed markers
    and the GET answers exactly.

    Mutation: drop the marker rewrite and the marked project's page drifts to
    `unknown`; drop the folder-prefix asset rewrite and the markerless project's
    asset still names `import/`; compare raw `metadata_json` strings and the
    re-serialised marker whitespace falsely reds (so parsed JSON is compared).
    """
    marker_source = "import/Marker Project"
    asset_source = "import/Asset Only"
    write_bundle(storage, marker_source)
    write(storage, f"{marker_source}/Group A/a.stl")
    write_bundle(storage, asset_source)
    scan_and_seed(storage)

    marker_assets = [
        asset_id
        for asset_id, path in asset_rows()
        if path and path.startswith(marker_source + "/")
    ]
    asset_only_assets = [
        asset_id
        for asset_id, path in asset_rows()
        if path and path.startswith(asset_source + "/")
    ]
    assert len(marker_assets) == 2 and len(asset_only_assets) == 1

    marker_project = client.post("/projects", json={"name": "Marker Project"})
    assert marker_project.status_code == 201, marker_project.text
    marker_id = marker_project.json()["id"]
    added = client.post(
        f"/project/{marker_id}/assets", json={"asset_ids": marker_assets}
    )
    assert added.status_code == 200, added.text
    project_service.set_project_metadata_marker(
        marker_id,
        {
            "_bundle": {
                "key": marker_source,
                "rel_dir": marker_source,
                "detector": "compound-bundle",
                "shape": "compound",
                "cover": {
                    "asset_id": marker_assets[1],
                    "rel_path": f"{marker_source}/Group A/a.stl",
                    "reason": "the largest image",
                },
            }
        },
    )

    asset_project = client.post("/projects", json={"name": "Asset Only"})
    assert asset_project.status_code == 201, asset_project.text
    asset_id = asset_project.json()["id"]
    added = client.post(
        f"/project/{asset_id}/assets", json={"asset_ids": asset_only_assets}
    )
    assert added.status_code == 200, added.text
    with Session(engine) as session:
        asset_only_project = project_service.get_project(session, asset_id)
        assert not project_service.bundle_marker_of(asset_only_project.metadata_json)

    for relative in (marker_source, asset_source):
        cache_folder(storage, relative)

    before_files = file_digest(storage)
    before_folders = folder_rows()
    before_assets = asset_rows()
    before_assetfiles = assetfile_rows()
    before_markers = project_markers()
    before_marker_drift = client.get(f"/project/{marker_id}/bundle-drift")
    before_asset_drift = client.get(f"/project/{asset_id}/bundle-drift")
    before_marker_assets = client.get(f"/project/{marker_id}/assets")
    before_asset_assets = client.get(f"/project/{asset_id}/assets")
    assert before_marker_drift.status_code == 200
    assert before_asset_drift.status_code == 200
    assert before_marker_drift.json()["state"] == "known"
    assert before_marker_drift.json()["root"] == marker_source
    assert before_marker_assets.status_code == 200
    assert before_asset_assets.status_code == 200

    plan = plan_of(client, target="import")
    assert plan["review"]["move_list"] == [
        {"source": asset_source, "target": "Asset Only", "kind": "dir", "action": "move"},
        {
            "source": marker_source,
            "target": "Marker Project",
            "kind": "dir",
            "action": "move",
        },
    ]
    body = submit_and_run(client, plan)
    assert body["status"] == "done", body
    assert not (storage / "import").exists()

    after_markers = project_markers()
    assert after_markers[marker_id]["key"] == "Marker Project"
    assert after_markers[marker_id]["rel_dir"] == "Marker Project"
    assert after_markers[marker_id]["cover"]["rel_path"] == "Marker Project/Group A/a.stl"
    assert after_markers[asset_id] == {}
    assert any(path == "Asset Only/model.stl" for _id, path in asset_rows())
    assert any(path == "Marker Project/Group A/a.stl" for _id, path in asset_rows())

    marker_drift = client.get(f"/project/{marker_id}/bundle-drift")
    assert marker_drift.status_code == 200, marker_drift.text
    assert marker_drift.json()["state"] == "known"
    assert marker_drift.json()["root"] == "Marker Project"
    assert [group["path"] for group in marker_drift.json()["groups"]] == ["Group A"]
    marker_assets_after = client.get(f"/project/{marker_id}/assets")
    assert marker_assets_after.status_code == 200, marker_assets_after.text
    assert sorted(asset["id"] for asset in marker_assets_after.json()) == sorted(marker_assets)
    assert sorted(asset["storage_path"] for asset in marker_assets_after.json()) == [
        "Marker Project/Group A/a.stl",
        "Marker Project/model.stl",
    ]
    asset_assets_after = client.get(f"/project/{asset_id}/assets")
    assert asset_assets_after.status_code == 200, asset_assets_after.text
    assert [(asset["id"], asset["storage_path"]) for asset in asset_assets_after.json()] == [
        (asset_only_assets[0], "Asset Only/model.stl")
    ]
    assert client.get(f"/project/{asset_id}/bundle-drift").status_code == 200

    undone = client.post(f"/operations/{body['id']}/undo")
    assert undone.status_code == 200, undone.text
    assert undone.json()["undone"] is True
    assert file_digest(storage) == before_files
    assert folder_rows() == before_folders
    assert asset_rows() == before_assets
    assert assetfile_rows() == before_assetfiles
    assert project_markers() == before_markers, "compare parsed markers, not raw strings"
    assert client.get(f"/project/{marker_id}/bundle-drift").json() == before_marker_drift.json()
    assert client.get(f"/project/{asset_id}/bundle-drift").json() == before_asset_drift.json()
    assert client.get(f"/project/{marker_id}/assets").json() == before_marker_assets.json()
    assert client.get(f"/project/{asset_id}/assets").json() == before_asset_assets.json()


def test_bundle_create_real_import_area_top_level_lift_carries_the_note_and_refusal_stays(
    storage: Path,
) -> None:
    """AC-3: `_bundle_filing` returns the top-level lift with its note; refused stays refused.

    REAL ENGINE: the bundle's folder sits inside `import/` and its creator is only
    a suggestion, so `Mf-snso` lifts it to the top level (`rule == "import-area"`).
    `_bundle_filing` must return the pair, disposition `top-level` and the exact
    confirm-maker note, and the create-project review's `placement.unconfirmed`
    must carry all of it.

    Mutation: return `{pair, reason}` without the disposition/note and the review
    loses why the folder is leaving the area; treat the lift as the old refusal
    branch and the folder never moves.
    """
    creator = "Quillwright Atelier"
    key = f"import/{creator} - Kit"
    target = f"{creator} - Kit"
    write_bundle(storage, key, readme=f"Created by Thingiverse user {creator}\n")
    scan_and_seed(storage)
    cache_folder(storage, key)

    with Session(engine) as session:
        answer = placement_service.decide(session, key)
        assert answer is not None
        assert answer.decision["rule"] == "import-area"
        assert answer.decision["proposed"] == target
        assert answer.maker == creator
        assert answer.promoted is False
        assert answer.confirmed is False
        filing = operations_service._bundle_filing(session, key, None, answer)
        assert filing == {
            "pair": move_service.Pair(key, target, "dir"),
            "reason": None,
            "name": creator,
            "href": "/review/vocabulary",
            "disposition": "top-level",
            "note": f"confirm '{creator}' and re-run to file it under the maker",
        }
        steps, review, declared = operations_service._plan_create_project_from_bundle(
            session,
            key,
            {"name": "Kit project", "bundle": {"shape": "one-project"}},
        )

    assert [step["op"] for step in steps] == [
        "move",
        "create-project",
        "verify-members",
        "verify-cover",
    ]
    assert declared == [key]
    assert review["move_list"] == [
        {"source": key, "target": target, "kind": "dir", "action": "move"}
    ]
    assert review["projects"][0]["root"] == target
    placement = review["placement"]
    assert placement["moves"] == 1
    assert placement["sentence"] == "will be moved to the top level of the library"
    assert placement["unconfirmed"] == [
        {
            "path": key,
            "name": creator,
            "href": "/review/vocabulary",
            "disposition": "top-level",
            "note": f"confirm '{creator}' and re-run to file it under the maker",
        }
    ]
