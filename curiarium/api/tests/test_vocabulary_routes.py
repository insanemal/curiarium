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
from sqlmodel import Session, select

import curator_cache
import db
import library_scan
import main
import models
import operations_runner
import operations_service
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
    # A raw DELETE bypasses the writers that clear the process memos, so the fixture
    # clears them itself: otherwise the next test's first `vocab_revision()`/`row_out`
    # would answer from a revision computed while these rows still existed.
    curator_cache.invalidate_vocab_revision()
    curator_cache.invalidate_facts_fingerprint()
    vocabulary_service.invalidate_current()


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
        folder = storage / "Kestrel Vault" / f"{KESTREL} - Drop {index}"
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")
        _cache_the_dirs(f"Kestrel Vault/{KESTREL} - Drop {index}")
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
        "Kestrel Vault",
        f"Kestrel Vault/{KESTREL} - Drop 0",
        f"Kestrel Vault/{KESTREL} - Drop 1",
        f"Kestrel Vault/{KESTREL} - Drop 2",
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
    drop is its own folder under `Kestrel Vault/`, three per spelling, so each spelling
    is a demonstrated run and each row is a one-level move.

    The parent is an INVENTED name: `import/` is ordinary library content again
    (`Mf-csfr`), and an invented folder keeps this test independent of the places the
    queue DOES refuse (`MAKER_APP_OWNED`, `MAKER_LEGACY_APP_BUCKETS`), so every
    assertion below is about the proposals panel and nothing else.
    """
    storage = Path(db.STORAGE)
    with Session(engine) as session:
        for spelling, products in STUDIO_DROPS.items():
            for product in products:
                rel = f"Kestrel Vault/{spelling} - {product}"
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


def _drain_impact() -> None:
    """Make the rows' impact a FACT: submit the refresh the route would, then run it.

    `_refresh_impact` is best-effort and `operations_runner.should_run()` is False in
    the suite, so the `POST /curator/vocabulary/suggest` above queues nothing by
    itself. This submits the SAME whole-library refresh the route asks for on a real
    box and drives every queued invocation, chain included, through `run_operation` -
    so the panel's numbers are the ones the real writer stored. A panel read before
    this drain answers `0/0` with `would_move_as_of` null, which is the honest "not
    measured", not a measurement.
    """
    operations_service.submit_vocabulary_impact("")
    for _ in range(10):
        with Session(engine) as session:
            operation = session.exec(
                select(models.Operation)
                .where(
                    models.Operation.workflow == "vocabulary-impact",
                    models.Operation.status == operations_service.STATUS_QUEUED,
                )
                .order_by(models.Operation.created_at, models.Operation.id)
            ).first()
        if operation is None:
            return
        operations_runner.run_operation(operation.id)
    raise AssertionError("the impact chain did not settle in 10 invocations")


def _proposals(client: TestClient) -> list[dict]:
    response = client.get("/curator/vocabulary/proposals", headers=headers(client))
    assert response.status_code == 200, response.text
    return response.json()["pairs"]


def test_the_proposals_show_both_spellings_and_what_a_merge_would_move(client: TestClient) -> None:
    """AC-12: the panel shows BOTH spellings, both witness counts, and a real number.

    Six cached drops, three per spelling. `would_move` is the STORED number the
    `vocabulary-impact` operation wrote for each row, summed for the pair: three drops
    under `Moth Studio` and three under `MOTH Studios`, each one level, so 6 files and
    6 rows - genuinely non-zero because the tree it was measured against is genuinely
    there. A panel opened BEFORE that operation ran answers `0/0` with
    `would_move_as_of` null, which is the honest "not measured" rather than a claim
    that a merge moves nothing.

    Mutation: compute the answer from the walk instead of the cache and this test's
    monkeypatched-walk sibling fails; return only the surviving spelling and the
    operator is asked to merge two names they were never shown.
    """
    _cached_drops()
    _suggest(client)
    _drain_impact()

    pairs = _proposals(client)
    assert len(pairs) == 1, "one pair, because the queue found one name typed two ways"
    pair = pairs[0]
    assert pair["kind"] == "maker"
    assert set(pair["names"]) == {STUDIO, STUDIOS}
    assert sorted(pair["witnesses"]) == [3, 3], "both witness counts, not just the winner's"
    assert pair["why"] and pair["why"].endswith("."), "the sentence is what a person reads first"
    assert pair["would_move"] == 6, "the STORED number: three cached drops per spelling"
    assert pair["would_move_rows"] == 6
    assert pair["would_move_as_of"] is not None, "the impact operation measured both rows"
    assert pair["would_move_stale"] is False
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

    The impact chain is drained FIRST: the `vocabulary-impact` operation reads cached
    rows and never walks, so the numbers exist before the walks are made to raise.
    Then both walks are armed - the engine's bounded name walk (`scan_levels`, which a
    suggestion run uses) and the library scan's own directory iterator, which is how a
    route would reach the disk if someone ever "improved" this answer by re-deciding
    the tree. The panel still answers 200 with its pair, because every number on it is
    READ from rows that were already stored, never measured here.

    Mutation: walk the library in this route and it 500s here - and on a real mount it
    costs a full scan to open a panel.
    """
    _cached_drops()
    _suggest(client)
    _drain_impact()
    assert len(_proposals(client)) == 1

    def refuse(*_args, **_kwargs):
        raise AssertionError("the proposals panel walked the library")

    monkeypatch.setattr(proposal_engine, "scan_levels", refuse)
    monkeypatch.setattr(library_scan, "iter_directories", refuse)
    monkeypatch.setattr(library_scan, "scan_storage_root", refuse)

    pairs = _proposals(client)
    assert [pair["kind"] for pair in pairs] == ["maker"]
    assert pairs[0]["would_move"] == 6, "READ, never measured here: the row's stored number"
    assert pairs[0]["would_move_as_of"] is not None
    assert pairs[0]["would_move_stale"] is False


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


# --- the paged queue and its two envelopes (Mf-hzk7) ------------------------------
#
# Opening the queue used to compute a placement preview per name on the request
# thread. The route now reads a PAGE of stored rows, and these tests pin the wire
# shape that replacement promises - including, executably, that it computes nothing.


def _add(client: TestClient, kind: str, name: str) -> None:
    decide(client, {"action": "add", "kind": kind, "canonical_name": name})


def test_the_queue_serves_a_page_totals_and_both_envelopes(client: TestClient) -> None:
    """The paged response shape, end to end: window, totals, impact, rank."""
    for index in range(3):
        _add(client, "maker", f"Kestrel Drop {index}")
    _add(client, "system", "Kestrel Grid")

    body = client.get(
        "/curator/vocabulary", params={"limit": 2, "offset": 1}, headers=headers(client)
    ).json()
    assert body["limit"] == 2 and body["offset"] == 1
    assert [row["canonical_name"] for row in body["makers"]] == [
        "Kestrel Drop 1", "Kestrel Drop 2",
    ]
    assert body["totals"] == {"makers": 3, "systems": 1}
    assert body["kind_counts"]["maker"] == {"suggested": 0, "confirmed": 3, "rejected": 0}
    assert body["kind_counts"]["system"] == {"suggested": 0, "confirmed": 1, "rejected": 0}
    # Nothing has been measured or ranked yet: the honest answer is "never computed",
    # NOT a number and NOT a date. A row still carries the last stored numbers.
    assert body["impact"] == {
        "as_of": None,
        "stale": True,
        "stale_reasons": ["never-computed"],
        "computed": 0,
        "total": 4,
        "pending": 4,
    }
    assert body["rank"]["computed"] == 0
    assert len(body["rank"]["stamp"]) == 16, "a short digest of the lexicon"
    row = body["makers"][0]
    assert row["impact"]["stale"] is True
    assert row["impact"]["computed_at"] is None
    assert row["impact"]["hypothetical"] is False
    assert "rank_points" in row, "the value `order=rank` sorted by is on the row"


@pytest.mark.parametrize(
    "params",
    [
        {"kind": "kit"},
        {"order": "witness"},
        {"limit": 0},
        {"limit": 501},
        {"offset": -1},
    ],
)
def test_the_queue_refuses_a_bad_kind_order_or_window(
    client: TestClient, params: dict
) -> None:
    response = client.get("/curator/vocabulary", params=params, headers=headers(client))
    assert response.status_code == 422


def test_place_dialog_asks_for_one_confirmed_maker(client: TestClient) -> None:
    """`PlaceDialog` asks exactly this: is there a confirmed MAKER, and its count.

    The dialog has one question, so it must not page a library to answer it: `kind`
    fills one array, `limit=1` bounds the page, and `kind_counts.maker.confirmed` is
    the number the same request already carries.
    """
    _add(client, "maker", GRIMHOLLOW)
    _add(client, "maker", MOTH)
    # An undecided row and a system the same request must not page: `status=confirmed`
    # bounds `totals`, while the impact envelope is about the WORK (every maker).
    with Session(engine) as session:
        session.add(models.VocabularyMaker(
            name="Kestrel Models", canonical_name="Kestrel Models",
            status="suggested", witness_rows=2,
        ))
        session.add(models.VocabularySystem(
            name="Kestrel Grid", canonical_name="Kestrel Grid",
            status="confirmed", witness_rows=1,
        ))
        session.commit()

    body = client.get(
        "/curator/vocabulary",
        params={"kind": "maker", "status": "confirmed", "limit": 1},
        headers=headers(client),
    ).json()
    assert len(body["makers"]) == 1
    assert body["systems"] == []
    assert body["totals"] == {"makers": 2, "systems": 0}
    assert body["kind_counts"]["maker"] == {"suggested": 1, "confirmed": 2, "rejected": 0}
    assert body["kind_counts"]["system"]["confirmed"] == 1
    assert body["impact"]["total"] == 3, "every MAKER is the run's scope, whatever the filter"
    assert body["impact"]["pending"] == 3


def test_the_queue_route_never_calls_placement_service(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Oracle condition 6 at the door: a queue open computes NO preview, ever.

    Every `placement_service` entry point that could compute one raises, so a route
    that reached for an impact would fail here instead of costing the operator minutes
    in production. The response is still a full page: the numbers are stored.
    """
    import placement_service

    _add(client, "maker", GRIMHOLLOW)

    def refuse(*_args, **_kwargs):
        raise AssertionError("GET /curator/vocabulary called placement_service")

    for entry in ("impact", "impact_map", "prepare_impact", "_impact_reference"):
        monkeypatch.setattr(placement_service, entry, refuse)

    response = client.get(
        "/curator/vocabulary", params={"limit": 1}, headers=headers(client)
    )
    assert response.status_code == 200, response.text
    assert [row["canonical_name"] for row in response.json()["makers"]] == [GRIMHOLLOW]


def test_a_stored_impact_is_served_with_its_as_of_and_stale_flag(client: TestClient) -> None:
    """The read path serves the STORED number; a stamp move only changes the flag."""
    _add(client, "maker", GRIMHOLLOW)
    with Session(engine) as session:
        stamps = vocabulary_service.current_stamps(session)
        row = session.execute(
            text("SELECT id FROM maker WHERE canonical_name = :name"),
            {"name": GRIMHOLLOW},
        ).one()
        session.execute(
            text(
                "UPDATE maker SET impact_rows = 12, impact_moves = 3, impact_bytes = 99, "
                "impact_as_of = :as_of, impact_vocab_revision = :vocab, "
                "impact_system_vocab_revision = :system, impact_rule_stamp = :rules, "
                "impact_facts_fingerprint = :facts WHERE id = :id"
            ),
            {
                "as_of": "2026-02-01T00:00:00+00:00",
                "vocab": stamps["impact_vocab_revision"],
                "system": stamps["impact_system_vocab_revision"],
                "rules": stamps["impact_rule_stamp"],
                "facts": stamps["impact_facts_fingerprint"],
                "id": row[0],
            },
        )
        session.commit()

    body = client.get("/curator/vocabulary", headers=headers(client)).json()
    served = body["makers"][0]["impact"]
    assert (served["rows"], served["moves"], served["bytes"]) == (12, 3, 99)
    assert served["computed_at"] == "2026-02-01T00:00:00+00:00"
    assert served["stale"] is False
    assert body["impact"]["as_of"] == "2026-02-01T00:00:00+00:00"
    assert body["impact"]["stale"] is False
    assert body["impact"]["pending"] == 0

    # A vocabulary edit moves the stamp. The GET still answers, still serves the last
    # number, and only the flag/date change: the route never recomputes.
    _add(client, "maker", MOTH)
    after = client.get("/curator/vocabulary", headers=headers(client)).json()
    stale_row = next(row for row in after["makers"] if row["canonical_name"] == GRIMHOLLOW)
    assert stale_row["impact"]["stale"] is True
    assert stale_row["impact"]["rows"] == 12
    assert after["impact"]["stale"] is True
    assert after["impact"]["as_of"] is None
    assert "vocabulary-changed" in after["impact"]["stale_reasons"]


# --- the merge over HTTP (Mf-aq7q) -------------------------------------------------
#
# The service owns the merge's arithmetic; these pin what the ROUTE promises about it:
# one audited batch with an undo that puts both rows back, a 200 where the UNIQUE index
# could have made a 500, and a 422 whose `detail` is the sentence the web notice shows.


def _maker_id(client: TestClient, name: str) -> int:
    """The id of the confirmed maker just added - `add` answers with the row it wrote."""
    created = decide(client, {"action": "add", "kind": "maker", "canonical_name": name})
    return int(created["changed"][0]["id"])


def test_a_merge_over_http_leaves_one_row_and_its_batch_undoes_it(client: TestClient) -> None:
    """The whole merge, end to end over HTTP: one row survives and the journal puts both back.

    Two spellings the queue knows as two makers, merged into one. The answer names the
    row that survived (`changed` has exactly one entry, because a merge is one maker
    answering), the queue then serves ONE confirmed maker carrying the loser's spelling
    as its alias, and the batch id the answer carries is the undo handle that replays
    both rows' `before` states - original spellings, empty aliases, both confirmed.

    Mutation: answer `changed` with both rows, or drop the loser from the journal, and
    the operator is told two makers survived a merge, or loses the spelling they merged
    away.
    """
    ids = [_maker_id(client, name) for name in (STUDIO, STUDIOS)]

    merged = decide(client, {
        "action": "merge", "kind": "maker", "ids": ids, "canonical_name": STUDIO,
    })
    assert merged["batch"], "the batch id is the undo handle"
    assert len(merged["changed"]) == 1, "a merge answers with the ONE maker that survived"
    row = merged["changed"][0]
    assert row["canonical_name"] == STUDIO
    assert row["aliases"] == [STUDIOS]
    assert row["status"] == "confirmed"

    body = client.get(
        "/curator/vocabulary",
        params={"kind": "maker", "status": "confirmed"},
        headers=headers(client),
    ).json()
    assert [each["canonical_name"] for each in body["makers"]] == [STUDIO]
    assert body["makers"][0]["aliases"] == [STUDIOS]
    assert [each["id"] for each in body["makers"]] == [ids[0]], "the other row is gone"

    undone = client.post(
        "/curator/vocabulary/undo",
        json={"batch": merged["batch"]},
        headers=headers(client),
    )
    assert undone.status_code == 200, undone.text
    after = client.get(
        "/curator/vocabulary", params={"kind": "maker"}, headers=headers(client)
    ).json()
    assert sorted(each["canonical_name"] for each in after["makers"]) == sorted(
        [STUDIO, STUDIOS]
    )
    assert sorted(each["id"] for each in after["makers"]) == sorted(ids)
    assert [each["aliases"] for each in after["makers"]] == [[], []], (
        "the undo replays both rows' before states, not just the names"
    )


def test_a_merge_onto_the_losers_spelling_is_a_200_over_http(client: TestClient) -> None:
    """The UNIQUE-ordering path is a 200 on the wire, never a 500.

    `canonical_name` carries a UNIQUE (NOCASE) index and the loser still holds the
    spelling the operator chose to keep, so the service deletes before it assigns. The
    service test pins that ordering; this one pins what the ROUTE promises about it: no
    `IntegrityError` escapes as a 500, the answer names the surviving spelling, and the
    queue serves exactly one row wearing it.

    Mutation: assign the new name before deleting the loser and this test answers 500
    instead of 200.
    """
    ids = [_maker_id(client, name) for name in (STUDIO, STUDIOS)]

    merged = decide(client, {
        "action": "merge", "kind": "maker", "ids": ids, "canonical_name": STUDIOS,
    })
    assert merged["changed"][0]["canonical_name"] == STUDIOS
    assert merged["changed"][0]["aliases"] == [STUDIO]

    body = client.get(
        "/curator/vocabulary", params={"kind": "maker"}, headers=headers(client)
    ).json()
    assert [each["canonical_name"] for each in body["makers"]] == [STUDIOS]


def test_a_merge_of_fewer_than_two_ids_is_a_422_with_the_sentence_the_web_shows(
    client: TestClient,
) -> None:
    """The refusal is one id short of a merge, and the wire carries the web's own words.

    A merge of one row (or none) is not a merge: the service raises `VocabularyError`,
    the route turns it into a 422, and `detail` is the exact sentence the web notice
    puts in front of the operator - so the notice reads the server's reason rather than
    inventing one. The row is untouched either way.

    Mutation: answer 200 with a renamed/no-op row, or replace `detail` with the
    exception class, and the notice says something the operator cannot act on.
    """
    maker_id = _maker_id(client, STUDIO)
    for ids in ([maker_id], []):
        response = client.post(
            "/curator/vocabulary/decision",
            json={"action": "merge", "kind": "maker", "ids": ids, "canonical_name": "X"},
            headers=headers(client),
        )
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == "merge needs at least two rows"

    body = client.get(
        "/curator/vocabulary", params={"kind": "maker"}, headers=headers(client)
    ).json()
    assert [each["canonical_name"] for each in body["makers"]] == [STUDIO], (
        "a refused merge moves nothing"
    )


# --- the bulk add_list door (Mf-qi0u) ---------------------------------------------
#
# One paste posts many names to the EXISTING decision route. The wire pins what the
# operator reads back: the cap refusal, the per-line report, and the same
# `"add_list": null` shape on ordinary decisions.


def test_an_add_list_paste_is_capped_at_500_lines_and_an_empty_paste_is_refused(
    client: TestClient,
) -> None:
    """AC-5: 501 lines is refused whole (not chunked), 500 lands, 0 is refused."""
    over = client.post(
        "/curator/vocabulary/decision",
        json={
            "action": "add_list", "kind": "maker",
            "names": [f"Kestrel Paste {index:03d}" for index in range(501)],
        },
        headers=headers(client),
    )
    assert over.status_code == 422, over.text
    assert over.json()["detail"] == (
        "one paste can name at most 500 lines; this one named 501"
    )
    empty_queue = client.get("/curator/vocabulary", headers=headers(client)).json()
    assert empty_queue["makers"] == [], "a refused paste writes nothing"

    empty = client.post(
        "/curator/vocabulary/decision",
        json={"action": "add_list", "kind": "maker", "names": []},
        headers=headers(client),
    )
    assert empty.status_code == 422, empty.text
    assert empty.json()["detail"] == "names must name at least one line"

    at_cap = decide(client, {
        "action": "add_list", "kind": "maker",
        "names": [f"Kestrel Paste {index:03d}" for index in range(500)],
    })
    assert at_cap["batch"]
    assert at_cap["add_list"]["lines"] == 500
    assert at_cap["add_list"]["added"] == 500
    assert len(at_cap["changed"]) == 500
    counts = client.get("/curator/vocabulary", headers=headers(client)).json()["counts"]
    assert counts["confirmed"] == 500


def test_an_add_list_paste_lands_confirmed_and_moves_the_queue_counts(
    client: TestClient,
) -> None:
    """AC-7: the queue serves the new rows confirmed and `counts.confirmed` moved."""
    decide(client, {"action": "add", "kind": "maker", "canonical_name": MOTH})
    added = decide(client, {
        "action": "add_list", "kind": "maker",
        "names": [MOTH, GRIMHOLLOW, KESTREL],
    })
    assert added["add_list"] == {
        "lines": 3,
        "added": 2,
        "already_exist": 1,
        "duplicates_in_paste": 0,
        "blanks": 0,
        "invalid": [],
    }

    body = client.get("/curator/vocabulary", headers=headers(client)).json()
    assert sorted(row["canonical_name"] for row in body["makers"]) == sorted(
        [MOTH, GRIMHOLLOW, KESTREL]
    )
    assert all(row["status"] == "confirmed" for row in body["makers"])
    assert body["counts"] == {"suggested": 0, "confirmed": 3, "rejected": 0}
    assert body["totals"] == {"makers": 3, "systems": 0}


def test_an_add_list_paste_undoes_through_the_undo_route_as_one_batch(
    client: TestClient,
) -> None:
    """AC-3 on the wire: one batch id restores both rows and leaves the old one alone."""
    decide(client, {"action": "add", "kind": "maker", "canonical_name": MOTH})
    added = decide(client, {
        "action": "add_list", "kind": "maker", "names": [GRIMHOLLOW, KESTREL],
    })
    undone = client.post(
        "/curator/vocabulary/undo",
        json={"batch": added["batch"]},
        headers=headers(client),
    )
    assert undone.status_code == 200, undone.text
    assert undone.json() == {"restored": 2, "skipped": []}

    after = client.get("/curator/vocabulary", headers=headers(client)).json()
    assert [row["canonical_name"] for row in after["makers"]] == [MOTH]
    assert after["counts"]["confirmed"] == 1


def test_an_ordinary_decision_serialises_add_list_null_on_the_wire(
    client: TestClient,
) -> None:
    """WIRE PIN: every non-bulk decision body still carries `add_list` as null.

    The schema default keeps one response shape; `response_model_exclude_none` would
    silently drop the key from ordinary decisions and the client would have to guess
    whether the field was absent or null.
    """
    response = client.post(
        "/curator/vocabulary/decision",
        json={"action": "add", "kind": "maker", "canonical_name": MOTH},
        headers=headers(client),
    )
    assert response.status_code == 200, response.text
    assert '"add_list":null' in response.text
    created = response.json()
    assert "add_list" in created and created["add_list"] is None
    confirmed = decide(client, {
        "action": "confirm", "kind": "maker", "ids": [created["changed"][0]["id"]],
    })
    assert "add_list" in confirmed and confirmed["add_list"] is None


def test_add_list_trims_each_element_and_never_splits_one_into_two(
    client: TestClient,
) -> None:
    """One element is one line: a per-element trailing `\r` is trimmed, not split."""
    created = decide(client, {
        "action": "add_list", "kind": "maker",
        "names": [f"{GRIMHOLLOW}\r", f"{KESTREL}\n{MOTH}"],
    })
    assert created["add_list"]["added"] == 1
    assert created["add_list"]["invalid"] == [
        {"line": 2, "reason": "control_character"},
    ]
    body = client.get("/curator/vocabulary", headers=headers(client)).json()
    assert [row["canonical_name"] for row in body["makers"]] == [GRIMHOLLOW]


def test_add_list_reports_invalid_lines_by_number_and_reason_and_add_refuses_them(
    client: TestClient,
) -> None:
    """AC-4 on the wire: the report never echoes a refused name; single `add` 422s too."""
    too_long = "Kestrel " + "x" * 193
    control = "Bad\x07Name"
    created = decide(client, {
        "action": "add_list", "kind": "maker",
        "names": ["Kestrel One", too_long, control],
    })
    assert created["add_list"]["invalid"] == [
        {"line": 2, "reason": "too_long"},
        {"line": 3, "reason": "control_character"},
    ]
    dumped = json.dumps(created["add_list"])
    assert too_long not in dumped and "Bad" not in dumped

    for name, message in (
        (too_long, "a name can be at most 200 characters"),
        (control, "a name cannot contain control characters"),
    ):
        response = client.post(
            "/curator/vocabulary/decision",
            json={"action": "add", "kind": "maker", "canonical_name": name},
            headers=headers(client),
        )
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == message
