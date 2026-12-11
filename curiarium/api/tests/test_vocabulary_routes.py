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

import db
import library_scan
import main
from db import engine
from migrations import run_migrations

GRIMHOLLOW = "Grimhollow Forge"
MOTH = "MOTH Studios"
KESTREL = "Kestrel Works"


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
        # `system` BEFORE `maker`: `system.maker_id` references it, so the child
        # rows have to go first and a fixture that forgets breaks the teardown.
        for table in ("system", "maker"):
            session.execute(text(f"DELETE FROM {table}"))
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


def test_a_suggestion_run_reports_what_it_added(client: TestClient) -> None:
    storage = Path(db.STORAGE)
    for index in range(3):
        folder = storage / "import" / f"{KESTREL} - Drop {index}"
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")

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
