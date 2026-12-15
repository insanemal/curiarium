"""The Curator's five placement tunables: defaults, evidence, round trip, effect.

Thresholds tuned on one mount are DEFAULTS, not laws. Each is a settings row with the
shipped default and an evidence sentence printed beside it, and the engine reads
neither - the caller builds a `PlacementTunables`. These tests pin all three halves:
the defaults and the sentence, the ADMIN round trip, and the ones that prove a setting
actually changes a suggestion (a two-drop witness is promoted at a floor of 2; a
container of five child folders is admitted at a container floor of 5).
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlmodel import Session

import db
import library_scan
import main
import proposal_engine
import settings_service
from db import engine
from migrations import run_migrations

DEFAULTS = {
    "placement_min_siblings": 3,
    "placement_creator_corroboration": 3,
    "proposal_dominance_threshold": 0.75,
    "placement_maker_pdf_pages": 48,
    "placement_container_min_children": 5,
}


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    storage = tmp_path / "storage"
    storage.mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", storage)
    monkeypatch.setattr(library_scan, "STORAGE", storage)
    run_migrations(engine)
    with Session(engine) as session:
        session.execute(
            text("DELETE FROM appconfig WHERE key LIKE 'curator.%'")
        )
        session.commit()
    with TestClient(main.app) as test_client:
        yield test_client
    with Session(engine) as session:
        session.execute(
            text("DELETE FROM appconfig WHERE key LIKE 'curator.%'")
        )
        session.commit()


def admin_headers(client: TestClient) -> dict:
    health = client.get("/health").json()
    if not health.get("auth_required"):
        return {}
    token = client.post(
        "/login", json={"username": "admin", "password": "super-secret"}
    ).json()["token"]
    return {"Authorization": f"Bearer {token}"}


def test_the_defaults_are_the_defaults_and_each_carries_its_evidence(
    client: TestClient,
) -> None:
    """GET echoes the five values, the five defaults and a sentence for each.

    Mutation: ship a bare number with no sentence and the operator is looking at a law
    they have to guess at, which is what this ticket exists to undo.
    """
    response = client.get("/settings/curator", headers=admin_headers(client))
    assert response.status_code == 200, response.text
    body = response.json()
    for key, value in DEFAULTS.items():
        assert body[key] == value, key
        assert body["defaults"][key] == value, key
        assert body["evidence"][key].strip(), key
    assert "measured" in body["evidence"]["placement_min_siblings"]
    assert "re-read" in body["evidence"]["placement_maker_pdf_pages"].lower() or (
        "peek" in body["evidence"]["placement_maker_pdf_pages"].lower()
    ), "the page cap says it re-reads archives, because it does"
    assert "5" in body["evidence"]["placement_container_min_children"], (
        "the container floor states the measured 5, which is why the default is 5"
    )


def test_a_save_round_trips_and_is_audited(client: TestClient) -> None:
    headers = admin_headers(client)
    changed = {
        "placement_min_siblings": 4,
        "placement_creator_corroboration": 5,
        "proposal_dominance_threshold": 0.6,
        "placement_maker_pdf_pages": 12,
        "placement_container_min_children": 7,
    }
    response = client.post("/settings/curator", json=changed, headers=headers)
    assert response.status_code == 200, response.text
    body = response.json()
    for key, value in changed.items():
        assert body[key] == value
        assert body["defaults"][key] == DEFAULTS[key], "the default is still reported"

    with Session(engine) as session:
        rows = session.execute(
            text(
                "SELECT detail_json FROM audit_events WHERE action = :action "
                "ORDER BY created_at DESC"
            ),
            {"action": "settings.curator.update"},
        ).fetchall()
    assert rows, "a tunables save is an audited settings write"


@pytest.mark.parametrize(
    ("payload", "field"),
    [
        ({"placement_min_siblings": 0}, "placement_min_siblings"),
        ({"placement_min_siblings": 2.5}, "placement_min_siblings"),
        ({"proposal_dominance_threshold": 1.0}, "proposal_dominance_threshold"),
        ({"proposal_dominance_threshold": 0}, "proposal_dominance_threshold"),
        ({"placement_maker_pdf_pages": -1}, "placement_maker_pdf_pages"),
        ({"placement_container_min_children": 1}, "placement_container_min_children"),
        ({"placement_container_min_children": 0}, "placement_container_min_children"),
        ({"placement_container_min_children": 101}, "placement_container_min_children"),
        ({"placement_container_min_children": 2.5}, "placement_container_min_children"),
    ],
)
def test_a_bad_number_is_refused(client: TestClient, payload: dict, field: str) -> None:
    """A floor of zero would promote every name; a ratio of 1 would never be met.

    The container floor refuses a value below 2 (one child folder is one drop, so a
    floor of 1 would make every folder in the library a container), above 100, and a
    fraction: it counts folders.
    """
    headers = admin_headers(client)
    response = client.post("/settings/curator", json={**DEFAULTS, **payload}, headers=headers)
    assert response.status_code == 422, response.text
    assert field in response.text


def test_signpost_words_round_trip_and_a_contradiction_is_refused(
    client: TestClient,
) -> None:
    """The vocabulary is one setting per list, folded on write and never cleared by omission.

    A word list is JSON-encoded because a comma string cannot survive a word with a
    comma and cannot tell an empty list from one blank; it is folded and deduped once
    by the service, so `Werkstatt`, `werkstatt` and ` Werkstatt ` are one word. A word
    in BOTH lists is refused: a token scored both ways is a coin toss, not a ranking.
    Omitting `signposts` from a later save must LEAVE the stored list alone, not clear
    it - the five numbers are a required set, the vocabulary is an optional half.
    """
    headers = admin_headers(client)

    fresh = client.get("/settings/curator", headers=headers)
    assert fresh.status_code == 200, fresh.text
    body = fresh.json()
    assert body["signposts"] == {"words": [], "anti_words": []}
    assert "studio" in body["signpost_defaults"]["words"]
    assert "terrain" in body["signpost_defaults"]["anti_words"]

    saved = client.post(
        "/settings/curator",
        json={
            **DEFAULTS,
            "signposts": {
                "words": ["Werkstatt", "werkstatt", " Werkstatt "],
                "anti_words": [],
            },
        },
        headers=headers,
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["signposts"]["words"] == ["werkstatt"]

    contradiction = client.post(
        "/settings/curator",
        json={
            **DEFAULTS,
            "signposts": {"words": ["werkstatt"], "anti_words": ["Werkstatt"]},
        },
        headers=headers,
    )
    assert contradiction.status_code == 422, contradiction.text
    assert "werkstatt" in contradiction.text

    comma_string = client.post(
        "/settings/curator",
        json={
            **DEFAULTS,
            "signposts": {"words": "werkstatt,studio", "anti_words": []},
        },
        headers=headers,
    )
    assert comma_string.status_code == 422, comma_string.text

    omitted = client.post("/settings/curator", json=DEFAULTS, headers=headers)
    assert omitted.status_code == 200, omitted.text
    stored = client.get("/settings/curator", headers=headers).json()
    assert stored["signposts"]["words"] == ["werkstatt"], "omission does not clear"

    with pytest.raises(ValueError):
        settings_service.set_curator_signposts(
            {"words": ["werkstatt"], "anti_words": ["Werkstatt"]}
        )


def test_the_service_also_refuses_a_bad_number() -> None:
    """Validation lives in the service as well as the door: the last guard."""
    run_migrations(engine)
    with pytest.raises(ValueError):
        settings_service.set_curator_tunables({**DEFAULTS, "placement_min_siblings": 0})


def test_the_floor_is_a_setting_and_two_drops_are_promoted_at_two(
    client: TestClient, tmp_path: Path
) -> None:
    """The evidence for "defaults, not laws": the SAME tree, two floors, two answers.

    Mutation: hardcode 3 and a library of forty files can never be given a floor that
    suits it - which is exactly the over-fitting the owner objected to.
    """
    storage = Path(db.STORAGE)
    for index in range(2):
        folder = storage / "Kestrel Vault" / f"Kestrel Works - Drop {index}"
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")
    levels = proposal_engine.scan_levels(str(storage))

    at_three = proposal_engine.maker_vocabulary(levels)
    assert "kestrel works" not in at_three["candidates"], "two drops are a coincidence"

    response = client.post(
        "/settings/curator",
        json={**DEFAULTS, "placement_min_siblings": 2},
        headers=admin_headers(client),
    )
    assert response.status_code == 200, response.text

    with Session(engine) as session:
        import vocabulary_service

        tunables = vocabulary_service.tunables(session)
    at_two = proposal_engine.maker_vocabulary(levels, tunables=tunables)
    assert at_two["candidates"]["kestrel works"]["count"] == 2


def test_the_container_floor_is_a_setting_and_five_children_are_admitted_at_five(
    client: TestClient,
) -> None:
    """AC-1: the fifth tunable is a setting, and moving it moves the queue.

    The measured default is 5, not 8: the owner's own library holds a folder with
    EXACTLY five model-bearing child folders, so the admit test is INCLUSIVE and five
    children admit at five. Raising the floor to 6 refuses the same folder, which is
    what proves the number is READ rather than hardcoded.

    Mutation: hardcode `count > 5` (strict) and `Sablebridge Works` disappears from
    the queue at the default; hardcode 5 and the save below changes nothing.
    """
    storage = Path(db.STORAGE)
    container = storage / "Sablebridge Works"
    for child in ("Vault", "Loom", "Fen", "Kiln", "Mill"):
        folder = container / child
        folder.mkdir(parents=True)
        (folder / "model.stl").write_text("solid\n", encoding="utf-8")
    levels = proposal_engine.scan_levels(str(storage))
    containers = proposal_engine.container_counts(
        proposal_engine.scan_model_paths(str(storage))
    )
    assert containers["Sablebridge Works"] == 5

    at_five = proposal_engine.maker_vocabulary(
        levels,
        containers=containers,
        tunables=proposal_engine.PlacementTunables(),
    )
    assert "sablebridge works" in at_five["suggestions"], sorted(at_five["suggestions"])
    assert at_five["suggestions"]["sablebridge works"]["tier"] == "container"
    assert at_five["suggestions"]["sablebridge works"]["projects"] == 5, (
        "the score is the number of model-bearing child folders"
    )

    response = client.post(
        "/settings/curator",
        json={**DEFAULTS, "placement_container_min_children": 6},
        headers=admin_headers(client),
    )
    assert response.status_code == 200, response.text
    assert response.json()["placement_container_min_children"] == 6

    with Session(engine) as session:
        import vocabulary_service

        tunables = vocabulary_service.tunables(session)
    assert tunables.container_min_children == 6
    at_six = proposal_engine.maker_vocabulary(
        levels, containers=containers, tunables=tunables,
    )
    assert "sablebridge works" not in at_six["suggestions"], (
        "five children are below a floor of six"
    )
