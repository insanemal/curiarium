"""The vocabulary routes: the queue, a suggestion run, the decisions, undo and impact.

The permission sweeps own "who may call these"; this module owns what they answer. The
two things worth stating up front, because they are the ticket's rules rather than its
plumbing:

* a decision moves NO file. It changes what the Curator may PROPOSE, and a proposal
  still needs a person to accept it in the bundle queue;
* an impact preview is computed from CACHED facts and an unconfirmed vocabulary, is
  marked `hypothetical` on the wire, is never persisted and is never handed to a pass.
"""

from __future__ import annotations

import json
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

GRIMHOLLOW = "Grimhollow Forge"
MOTH = "MOTH Studios"
KESTREL = "Kestrel Works"

# One company typed two ways: `moth studio` / `moth studios` is the pair the panel
# must SHOW (`Mf-qkkg`), and the two spellings are two drop families on disk, which is
# what makes a merge worth asking about.
STUDIO = "Moth Studio"
STUDIOS = "MOTH Studios"
STUDIO_DROPS = {
    STUDIO: ("Crypt", "Vault", "Shrine"),
    STUDIOS: ("Ruins", "Bridge", "Gate"),
}


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    storage = tmp_path / "storage"
    storage.mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    run_migrations(engine)
    _clean()
    with TestClient(main.app) as test_client:
        yield test_client
    _clean()


def _clean() -> None:
    with Session(engine) as session:
        # Children before parents. Every table `suggest()` reads is cleared, not just
        # the vocabulary rows: a cached `curator_measure` row is a fact the next test's
        # impact answer is computed against, and since Mf-hjl5 a `folder` row is a
        # WITNESS - `_cached_levels` rebuilds the walk from cached rows, so one left
        # behind is a drop the next test never seeded.
        for table in (
            "project_asset", "assetfile", "curator_measure", "project", "asset",
            "folder", "system", "maker",
        ):
            session.execute(text(f"DELETE FROM {table}"))
        # A refused PAIR is a settings fact rather than a row, so it is not covered by
        # the tables above: a refusal left behind by one test would silently filter the
        # next one's proposals.
        for key in (vocabulary_service.REJECTED_PAIRS_KEY, "curator.suggestion_run"):
            session.execute(
                text("DELETE FROM appconfig WHERE key = :key"),
                {"key": key},
            )
        session.commit()


def headers(client: TestClient) -> dict:
    health = client.get("/health").json()
    if not health.get("auth_required"):
        return {}
    token = client.post(
        "/login", json={"username": "admin", "password": "super-secret"}
    ).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def decide(client: TestClient, body: dict) -> dict:
    response = client.post("/curator/vocabulary/decision", json=body, headers=headers(client))
    assert response.status_code == 200, response.text
    return response.json()


def test_a_fresh_library_serves_an_empty_queue(client: TestClient) -> None:
    """No makers, no systems, all three counts zero, and a real revision string."""
    response = client.get("/curator/vocabulary", headers=headers(client))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["makers"] == []
    assert body["systems"] == []
    assert body["counts"] == {"suggested": 0, "confirmed": 0, "rejected": 0}
    assert len(body["revision"]) == 64, "the revision is a sha256, not the old 0 stub"


def test_confirming_is_an_audited_batch_and_the_queue_reflects_it(client: TestClient) -> None:
    created = decide(
        client, {"action": "add", "kind": "maker", "canonical_name": GRIMHOLLOW}
    )
    assert created["batch"]
    assert created["changed"][0]["status"] == "confirmed"

    body = client.get("/curator/vocabulary", headers=headers(client)).json()
    assert [row["canonical_name"] for row in body["makers"]] == [GRIMHOLLOW]
    assert body["counts"]["confirmed"] == 1
    assert body["makers"][0]["evidence"][0]["kind"] == "operator", (
        "a name the engine never proposed says so"
    )


def test_a_bulk_confirm_is_undone_by_its_batch(client: TestClient) -> None:
    """Bulk with undo: one batch id reverses every row the gesture touched.

    Mutation: return the rows instead of a batch id and the operator has no way back;
    the audit journal IS the undo record.
    """
    ids = []
    for name in (MOTH, KESTREL):
        ids.append(decide(
            client, {"action": "add", "kind": "maker", "canonical_name": name}
        )["changed"][0]["id"])

    batch = decide(client, {"action": "reject", "kind": "maker", "ids": ids})["batch"]
    rejected = client.get("/curator/vocabulary", headers=headers(client)).json()
    assert rejected["counts"]["rejected"] == 2

    undone = client.post(
        "/curator/vocabulary/undo", json={"batch": batch}, headers=headers(client)
    )
    assert undone.status_code == 200, undone.text
    assert undone.json()["restored"] == 2

    after = client.get("/curator/vocabulary", headers=headers(client)).json()
    assert after["counts"]["rejected"] == 0
    assert after["counts"]["confirmed"] == 2


def test_undoing_a_batch_that_created_a_pointed_at_maker_is_a_200_naming_the_system(
    client: TestClient,
) -> None:
    """The reported symptom is HTTP: 500 -> 200 with the reason intact on the wire.

    `system.maker_id` is a FOREIGN KEY with no `ON DELETE`, so the service's own guard
    is what turns "this maker cannot go" into a skip. The reason has to SURVIVE
    `VocabularyUndoSkipOut` too - that model carries exactly `id` and `reason`, so the
    system's name lives inside the reason text and nowhere else. A skip whose reason
    is dropped by the response model tells the operator nothing.

    Mutation: without the service guard this route answers 500
    (`IntegrityError: FOREIGN KEY constraint failed`), which is what it did before.
    """
    maker = decide(client, {"action": "add", "kind": "maker", "canonical_name": KESTREL})
    decide(client, {
        "action": "add", "kind": "system", "canonical_name": "Kestrel Grid",
        "maker": KESTREL,
    })

    undone = client.post(
        "/curator/vocabulary/undo", json={"batch": maker["batch"]}, headers=headers(client)
    )
    assert undone.status_code == 200, undone.text
    body = undone.json()
    assert body["restored"] == 0, "the maker was not removed, so nothing was restored"
    assert len(body["skipped"]) == 1
    assert "Kestrel Grid" in body["skipped"][0]["reason"], (
        "the reason names the system holding the maker, and it survived the response model"
    )

    after = client.get("/curator/vocabulary", headers=headers(client)).json()
    assert KESTREL in {row["canonical_name"] for row in after["makers"]}, (
        "the maker is still in the library"
    )


def test_a_system_records_and_reads_back_the_maker_that_publishes_it(
    client: TestClient,
) -> None:
    """The `maker_id` association is an operator decision, so it must read back.

    Mutation: accept the maker on the way in and drop it on the way out, and the
    operator records a fact they can never see again - a write-only field.
    """
    decide(client, {"action": "add", "kind": "maker", "canonical_name": MOTH})
    created = decide(client, {
        "action": "add", "kind": "system", "canonical_name": "Kestrel Grid",
        "maker": MOTH,
    })
    assert created["changed"][0]["maker"] == MOTH

    body = client.get("/curator/vocabulary", headers=headers(client)).json()
    system = body["systems"][0]
    assert system["canonical_name"] == "Kestrel Grid"
    assert system["maker"] == MOTH


def test_undoing_an_unknown_batch_is_a_404_naming_the_window(client: TestClient) -> None:
    response = client.post(
        "/curator/vocabulary/undo", json={"batch": "no-such-batch"}, headers=headers(client)
    )
    assert response.status_code == 404
    assert "retention" in response.json()["detail"]


def _cache_the_dirs(rel_dir: str) -> None:
    """Write the seeded folder down as the row a scan leaves, so it is CACHED fact.

    A suggestion run reads rows (Mf-hjl5), not the disk: `_cached_levels` rebuilds the
    walk from the folder tree, the managed asset paths and the Curator's own measured
    rows. The tests that seed a real tree do it because they also assert against
    features that DO look at it, so this helper is what makes one seeded tree visible
    to both readers. It adds no assertion and relaxes none.
    """
    with Session(engine) as session:
        known = {
            path for (path,) in session.execute(
                text("SELECT storage_path FROM folder WHERE storage_path IS NOT NULL")
            ).fetchall()
        }
        parts = [part for part in rel_dir.strip("/").split("/") if part]
        # Deepest first, so the folder the test seeded is written and its ancestors
        # follow it - a scan records the whole path, and `_cached_levels` reads the
        # tree from those rows rather than from the disk.
        for depth in range(len(parts), 0, -1):
            rel = "/".join(parts[:depth])
            if rel in known:
                continue
            known.add(rel)
            session.add(models.Folder(name=parts[depth - 1], storage_path=rel))
        session.commit()


def test_a_suggestion_run_reports_what_it_added(client: TestClient) -> None:
    storage = Path(db.STORAGE)
    for index in range(3):
        folder = storage / "import" / f"{KESTREL} - Drop {index}"
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")
        _cache_the_dirs(f"import/{KESTREL} - Drop {index}")
    # The helper writes the drop and its ancestors and NOTHING else: a malformed row
    # would be a fabricated witness for the rest of the process, and the run below
    # would then be answering a tree nobody seeded.
    with Session(engine) as session:
        seeded = {
            path for (path,) in session.execute(
                text("SELECT storage_path FROM folder")
            ).fetchall()
        }
    assert seeded == {
        "import",
        f"import/{KESTREL} - Drop 0",
        f"import/{KESTREL} - Drop 1",
        f"import/{KESTREL} - Drop 2",
    }

    response = client.post(
        "/curator/vocabulary/suggest", json={"path": ""}, headers=headers(client)
    )
    assert response.status_code == 200, response.text
    assert response.json()["suggested"] >= 1
    body = client.get("/curator/vocabulary?status=suggested", headers=headers(client)).json()
    assert KESTREL in {row["canonical_name"] for row in body["makers"]}


def test_an_impact_preview_is_hypothetical_and_stores_nothing(client: TestClient) -> None:
    """AC5: a preview vocabulary never reaches the pass and never becomes a row.

    Mutation: persist the preview (or hand it to the pass) and confirming stops being
    a decision - a suggestion would already be moving files.
    """
    # One cached directory row, as a pass would have left it.
    storage = Path(db.STORAGE)
    drop = storage / "import" / f"{GRIMHOLLOW} - Ruins"
    drop.mkdir(parents=True)
    (drop / "model.stl").write_text("solid\n", encoding="utf-8")
    import curator_cache
    import proposal_engine

    facts = proposal_engine.measure(str(drop), "import/Grimhollow Forge - Ruins")
    decision = {
        "kind": "facts",
        "reading": "bundle",
        "facts": curator_cache.facts_to_json(facts),
        "options": [],
    }
    with Session(engine) as session:
        curator_cache.upsert_measure(
            session,
            path="import/Grimhollow Forge - Ruins",
            decision_json=json.dumps(decision, sort_keys=True, separators=(",", ":")),
        )
        session.commit()

    response = client.get(
        "/curator/vocabulary/impact",
        params={"kind": "maker", "name": [GRIMHOLLOW], "with_suggestions": "true"},
        headers=headers(client),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["hypothetical"] is True
    assert body["impact"][0]["hypothetical"] is True
    assert body["impact"][0]["name"] == GRIMHOLLOW
    assert set(body["impact"][0]) >= {"rows", "moves", "bytes"}

    queue = client.get("/curator/vocabulary", headers=headers(client)).json()
    assert queue["makers"] == [], "a preview is never persisted"

    with Session(engine) as session:
        session.execute(text("DELETE FROM curator_measure"))
        session.commit()


def test_an_unknown_status_filter_is_refused(client: TestClient) -> None:
    response = client.get("/curator/vocabulary?status=maybe", headers=headers(client))
    assert response.status_code == 422


# --- the proposals panel -----------------------------------------------------


def _cached_drops() -> None:
    """Six drops on disk, each also cached as a measured row, as a pass would leave it.

    The impact seam reads `curator_measure` and nothing else, so a proposal can only
    say what a confirm would MOVE when the rows it would move are already cached. Each
    drop is its own folder under `import/`, three per spelling, so each spelling is a
    demonstrated run and each row is a one-level move.
    """
    storage = Path(db.STORAGE)
    with Session(engine) as session:
        for spelling, products in STUDIO_DROPS.items():
            for product in products:
                rel = f"import/{spelling} - {product}"
                folder = storage / rel
                folder.mkdir(parents=True)
                (folder / "model.stl").write_text("solid\n", encoding="utf-8")
                facts = proposal_engine.measure(str(folder), rel)
                decision = {
                    "kind": "facts",
                    "reading": "bundle",
                    "facts": curator_cache.facts_to_json(facts),
                    "options": [],
                }
                curator_cache.upsert_measure(
                    session,
                    path=rel,
                    decision_json=json.dumps(decision, sort_keys=True, separators=(",", ":")),
                )
        session.commit()


def _suggest(client: TestClient) -> None:
    """Let the queue propose the two spellings, the way a pass would."""
    response = client.post("/curator/vocabulary/suggest", json={}, headers=headers(client))
    assert response.status_code == 200, response.text


def _proposals(client: TestClient) -> list[dict]:
    response = client.get("/curator/vocabulary/proposals", headers=headers(client))
    assert response.status_code == 200, response.text
    return response.json()["pairs"]


def test_the_proposals_show_both_spellings_and_what_a_merge_would_move(client: TestClient) -> None:
    """AC-12: the panel shows BOTH spellings, both witness counts, and a real number.

    Six cached drops, three per spelling. `would_move` is the files a CONFIRM of each
    name would move, summed for the pair: three drops under `Moth Studio` and three
    under `MOTH Studios`, each one level, so 6 files and 6 rows - genuinely non-zero
    because the tree it is computed from is genuinely there. A zero here would mean
    the panel was asking the operator to accept a change it could not describe.

    Mutation: compute the answer from the walk instead of the cache and this test's
    monkeypatched-walk sibling fails; return only the surviving spelling and the
    operator is asked to merge two names they were never shown.
    """
    _cached_drops()
    _suggest(client)

    pairs = _proposals(client)
    assert len(pairs) == 1, "one pair, because the queue found one name typed two ways"
    pair = pairs[0]
    assert pair["kind"] == "maker"
    assert set(pair["names"]) == {STUDIO, STUDIOS}
    assert sorted(pair["witnesses"]) == [3, 3], "both witness counts, not just the winner's"
    assert pair["why"] and pair["why"].endswith("."), "the sentence is what a person reads first"
    assert pair["would_move"] == 6, "three cached drops per spelling, one level each"
    assert pair["would_move_rows"] == 6
    assert pair["both_witnessed_disjoint"] is False, (
        "both spellings were witnessed in the same folder, so each side is not its own"
    )


def test_a_rejected_pair_is_never_proposed_again(client: TestClient) -> None:
    """AC-13: refusing a pair is a SETTINGS fact, and its batch is the undo.

    The refusal is stored in `curator.rejected_name_pairs` rather than on a row,
    because nothing about the library's names changed - only what the queue may ask
    again. Undoing the batch puts the whole previous list back, and the question
    returns on the next read.

    Mutation: store the refusal on the two rows and the next `suggest()` pass either
    resurrects it (a refresh) or deletes a name the operator kept (a reject).
    """
    _cached_drops()
    _suggest(client)
    names = _proposals(client)[0]["names"]

    refused = decide(client, {
        "action": "reject_pair", "kind": "maker", "names": names,
    })
    assert refused["batch"]
    assert refused["changed"] == [], "a pair is not a row, so no row is answered"
    assert _proposals(client) == []

    with Session(engine) as session:
        stored = session.execute(
            text("SELECT value FROM appconfig WHERE key = :key"),
            {"key": vocabulary_service.REJECTED_PAIRS_KEY},
        ).fetchall()
    assert len(stored) == 1
    assert json.loads(stored[0][0]) == [
        vocabulary_service._pair_id("maker", names[0], names[1])
    ]

    undone = client.post(
        "/curator/vocabulary/undo", json={"batch": refused["batch"]}, headers=headers(client)
    )
    assert undone.status_code == 200, undone.text
    assert undone.json()["restored"] == 1
    assert [pair["names"] for pair in _proposals(client)] == [names]


def test_the_proposals_are_computed_without_walking_the_library(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-15: opening the panel reads ROWS, so it cannot walk - and here it cannot.

    Both walks are made to raise: the engine's bounded name walk (`scan_levels`, which
    a suggestion run uses) and the library scan's own directory iterator, which is how
    a route would reach the disk if someone ever "improved" this answer by re-deciding
    the tree. The panel still answers 200 with its pair, because every number on it was
    computed from rows that were already stored.

    Mutation: walk the library in this route and it 500s here - and on a real mount it
    costs a full scan to open a panel.
    """
    _cached_drops()
    _suggest(client)
    assert len(_proposals(client)) == 1

    def refuse(*_args, **_kwargs):
        raise AssertionError("the proposals panel walked the library")

    monkeypatch.setattr(proposal_engine, "scan_levels", refuse)
    monkeypatch.setattr(library_scan, "iter_directories", refuse)
    monkeypatch.setattr(library_scan, "scan_storage_root", refuse)

    pairs = _proposals(client)
    assert [pair["kind"] for pair in pairs] == ["maker"]
    assert pairs[0]["would_move"] == 6, "the impact seam reads cached facts only"


# --- durable suggestion-run state (Mf-hjl5) ----------------------------------


def _stored_suggestion_run() -> str | None:
    with Session(engine) as session:
        row = session.execute(
            text("SELECT value FROM appconfig WHERE key = 'curator.suggestion_run'")
        ).first()
    return None if row is None else row[0]


def test_a_whole_root_suggestion_run_is_durable_and_malformed_state_reads_as_unrun(
    client: TestClient,
) -> None:
    """Even an empty whole-root run happened; its one small AppConfig marker survives."""
    response = client.post(
        "/curator/vocabulary/suggest", json={"path": ""}, headers=headers(client)
    )
    assert response.status_code == 200, response.text

    stored = _stored_suggestion_run()
    assert stored is not None, "a whole-root run must persist curator.suggestion_run in AppConfig"
    marker = json.loads(stored)
    assert set(marker) == {"completed_at"}
    assert isinstance(marker["completed_at"], str) and marker["completed_at"]

    queue = client.get("/curator/vocabulary", headers=headers(client))
    assert queue.status_code == 200, queue.text
    assert queue.json()["suggestion_run"] == marker

    with Session(engine) as session:
        session.execute(
            text("UPDATE appconfig SET value = '{not json' WHERE key = 'curator.suggestion_run'")
        )
        session.commit()
    malformed = client.get("/curator/vocabulary", headers=headers(client))
    assert malformed.status_code == 200, malformed.text
    assert malformed.json()["suggestion_run"] is None


def test_scoped_and_failed_suggestion_runs_leave_no_completion_marker(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    Path(db.STORAGE, "import").mkdir()
    scoped = client.post(
        "/curator/vocabulary/suggest", json={"path": "import"}, headers=headers(client)
    )
    assert scoped.status_code == 200, scoped.text
    assert _stored_suggestion_run() is None
    queue = client.get("/curator/vocabulary", headers=headers(client))
    assert queue.status_code == 200, queue.text
    assert queue.json()["suggestion_run"] is None

    def explode(*_args, **_kwargs):
        raise RuntimeError("cached suggestion input failed")

    monkeypatch.setattr(proposal_engine, "maker_vocabulary", explode)
    with pytest.raises(RuntimeError, match="cached suggestion input failed"):
        client.post("/curator/vocabulary/suggest", json={}, headers=headers(client))

    assert _stored_suggestion_run() is None
    after_failure = client.get("/curator/vocabulary", headers=headers(client))
    assert after_failure.status_code == 200, after_failure.text
    assert after_failure.json()["suggestion_run"] is None
