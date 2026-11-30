"""The thumbnail fill as one `regenerate-thumbs` operation (Mf-ywky).

`library-scan` skips an already-registered file BY CONTRACT, so a library restored
from a backup - or rsync'd with an incomplete `thumbs/` - keeps whatever thumbs it
brought and can never gain the rest: the row exists, so the scan passes it by. This
suite is the operation's contract, and every test names the false state it catches:

* **the dry run counts per kind and writes nothing** - a plan is a census of the
  ROWS, decided by the suffix alone; it decodes no image, touches no file and
  moves no column.
* **a run fills the gap** - the `thumbs/*.jpg` a copy left out is written and
  `thumb_version` moves, which is exactly the input to the client's
  "render a thumbnail" predicate (`PreviewThumb`'s `thumb_url !== null`).
* **a thumb that exists is never re-encoded** - the fill's whole promise: a
  library restored with SOME thumbs keeps them byte for byte, so a second plan is
  a zero-step answer.
* **the kind comes from the SUFFIX, never `asset.mime`** - a `.webp` that a slim
  image registered as `application/octet-stream` is still an image, and the
  module's AST is pinned so the column cannot quietly come back.
* **the report is per kind** - one step result carrying the ten keys a re-read
  renders, so an operator learns WHY a library still has blanks instead of a bare
  count.
* **`no_bytes` is not a failure, a corrupt image is** - a row whose bytes are gone
  is counted, a row the encoder refuses is counted, and neither discards its
  neighbours nor fails the operation.
* **who may run it** - CONTRIBUTE: a contributor plans and submits, a viewer is
  refused on both requests, and auth-disabled is the default that just works.
* **the scope is a library folder** - `''` declares `['']`, a folder declares
  itself, a scope outside the library is a 409 that names it, and there is no
  cooldown because a fill is idempotent.
* **a run writes only `thumbs/`** - no library file, no row but `thumb_version`.
* **the `Mf-kynz` seam** - ONE `MODES` tuple, an unimplemented mode refused BY
  NAME, and staleness readable from the JPEG's own header, so neither ticket needs
  a stored geometry column.

Harness: the idioms `tests/test_scan_workflow.py` and
`tests/test_enrich_workflow.py` established - one migrated database, a temp
storage root every path-bound module reads at call time, the in-process runner
driven explicitly (`BACKGROUND_ENABLED` is already False in conftest), auth off
unless a test is about *who* may run it.
"""

import ast
import hashlib
import json
import mimetypes
import zipfile
from io import BytesIO
from pathlib import Path
from typing import Optional
from uuid import uuid4

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session, delete, select

import accounts
import asset_file_service
import asset_service
import auth
import bundle_service
import db
import file_utils
import library_scan
import login_throttle as login_throttle_module
import main
import operations_runner
import operations_service
import permissions
import thumb_regenerate
from db import engine
from migrations import run_migrations
from models import (
    Asset,
    AssetFile,
    Folder,
    MfaRecoveryCode,
    Operation,
    OperationLock,
    OperationStep,
    Project,
    ProjectAsset,
    User,
    UserSession,
)

BREAK_GLASS = {"username": "admin", "password": "super-secret"}
ADMIN_USERNAME = "root"
ADMIN_PASSWORD = "root-password-1"
CONTRIBUTOR_USERNAME = "contributor"
CONTRIBUTOR_PASSWORD = "contributor-password-1"
VIEWER_USERNAME = "viewer"
VIEWER_PASSWORD = "viewer-password-1"

# The library every row of these fixtures lives under, so a row's storage path has
# a place on disk and a scoped plan has a folder to name.
LIBRARY = "library"
FILL_WAIT_SECONDS = 20.0
# AC-1's four sources, snapshotted before and after the dry run.
SOURCE_FILES = ("pikachu.png", "photo.webp", "mesh.stl", "part.stlbak")

# The step result's ten keys, pinned by equality: a re-read renders the stored row,
# so an added or renamed key is a client break, not a detail.
STEP_RESULT_KEYS = {
    "mode",
    "scope",
    "scanned",
    "regenerated",
    "by_kind",
    "deferred",
    "unsupported",
    "no_bytes",
    "failed",
    "elapsed_ms",
}


# --- harness -----------------------------------------------------------------


def truncate_everything() -> None:
    """An empty ledger, an empty library and no accounts: the test that reads made it."""
    with Session(engine) as session:
        for model in (
            OperationStep,
            OperationLock,
            Operation,
            ProjectAsset,
            Project,
            AssetFile,
            Asset,
            Folder,
        ):
            session.exec(delete(model))
        session.execute(delete(MfaRecoveryCode))
        session.execute(delete(UserSession))
        session.execute(delete(User))
        session.commit()


@pytest.fixture(autouse=True)
def clean(monkeypatch: pytest.MonkeyPatch):
    """Migrations, an empty world, auth off and no step guard, per test."""
    run_migrations(engine)
    truncate_everything()
    login_throttle_module.limiter.reset()
    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    operations_runner.set_step_guard(None)
    yield
    operations_runner.set_step_guard(None)
    operations_runner.wait_idle(timeout=20)
    truncate_everything()
    login_throttle_module.limiter.reset()


@pytest.fixture(autouse=True)
def cheap_password_hashing(monkeypatch: pytest.MonkeyPatch) -> None:
    """Argon2's floor parameters: only the roles test signs accounts in."""
    monkeypatch.setattr(accounts, "hasher", PasswordHasher(time_cost=1, memory_cost=8, parallelism=1))


@pytest.fixture()
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A temp storage root, with `thumbs/` inside it, that every module reads at call time."""
    root = tmp_path / "storage"
    thumbs = root / "thumbs"
    thumbs.mkdir(parents=True)
    monkeypatch.setattr(db, "STORAGE", root)
    monkeypatch.setattr(db, "THUMBS", thumbs)
    monkeypatch.setattr(main, "THUMBS", thumbs)
    monkeypatch.setattr(library_scan, "STORAGE", root)
    monkeypatch.setattr(bundle_service, "STORAGE", root)
    monkeypatch.setattr(asset_service, "STORAGE", root)
    monkeypatch.setattr(asset_service, "THUMBS", thumbs)
    monkeypatch.setattr(asset_file_service, "STORAGE", root)
    return root


@pytest.fixture()
def client() -> TestClient:
    with TestClient(main.app) as test_client:
        yield test_client


def write_image(
    path: Path, size: tuple[int, int] = (40, 30), fmt: str = "PNG", mode: str = "RGB", colour: str = "red"
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new(mode, size, colour).save(path, format=fmt)


def write_webp(path: Path, size: tuple[int, int] = (40, 30)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, "blue").save(path, format="WEBP")


def write_bytes(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)


def png_bytes(size: tuple[int, int] = (40, 30)) -> bytes:
    """A small PNG in memory, for the `.3mf` preview a bundle would embed."""
    buffer = BytesIO()
    Image.new("RGB", size, "green").save(buffer, format="PNG")
    return buffer.getvalue()


def write_3mf(path: Path, preview: Optional[bytes] = None) -> None:
    """A real `.3mf`: a zip whose `metadata/thumbnail.png` IS the preview."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("[Content_Types].xml", b"<Types/>")
        archive.writestr("3D/3dmodel.model", b"<model/>")
        archive.writestr("metadata/thumbnail.png", preview if preview is not None else png_bytes())


def register(
    *,
    filename: str,
    storage_path: Optional[str] = None,
    mime: str = "application/octet-stream",
    missing_since: Optional[str] = None,
    thumb_version: int = 0,
) -> Asset:
    """One Asset row, committed before the operation that would write its thumb.

    The row is what a scan would leave behind; the file at
    `<storage>/<storage_path>` is the caller's, because "the bytes are gone" and
    "the bytes are still there" are two different fixtures. `thumb_version` is
    written directly so a test can seed a library that already brought some.
    """
    asset = Asset(
        id=str(uuid4()),
        name=Path(filename).stem,
        filename=filename,
        mime=mime,
        size=0,
        storage_path=storage_path if storage_path is not None else f"{LIBRARY}/{filename}",
        missing_since=missing_since,
        thumb_version=thumb_version,
    )
    with Session(engine) as session:
        session.add(asset)
        session.commit()
        session.refresh(asset)
    return asset


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def sign_in(client: TestClient, token: str, username: str, password: str, role: str) -> str:
    created = client.post(
        "/users", json={"username": username, "password": password, "role": role}, headers=bearer(token)
    )
    assert created.status_code == 201, created.text
    logged_in = client.post("/login", json={"username": username, "password": password})
    assert logged_in.status_code == 200, logged_in.text
    return logged_in.json()["token"]


def plan_thumbs(
    client: TestClient,
    target: str = "",
    expect: int = 200,
    headers: Optional[dict] = None,
    **params,
) -> dict:
    response = client.post(
        "/operations/plan",
        json={"workflow": "regenerate-thumbs", "target": target, "params": params},
        headers=headers or {},
    )
    assert response.status_code == expect, response.text
    return response.json()


def submit(client: TestClient, plan: dict, headers: Optional[dict] = None) -> dict:
    response = client.post(
        "/operations",
        json={"plan_id": plan["plan_id"], "idempotency_key": uuid4().hex},
        headers=headers or {},
    )
    assert response.status_code == 202, response.text
    return response.json()


def run_to_completion() -> None:
    """Dispatch one pass and join the pool; the suite's background runner is off."""
    operations_runner.dispatch_once()
    operations_runner.wait_idle(timeout=FILL_WAIT_SECONDS)


def op_of(client: TestClient, operation_id: str) -> dict:
    response = client.get(f"/operations/{operation_id}")
    assert response.status_code == 200, response.text
    return response.json()


def run_fill(client: TestClient, target: str = "") -> dict:
    """Plan, submit and run one fill; the finished operation row is the caller's."""
    submitted = submit(client, plan_thumbs(client, target))
    run_to_completion()
    return op_of(client, submitted["id"])


def thumb_files(storage: Path) -> set[str]:
    """The names in `thumbs/` - the only directory this operation may write."""
    return {entry.name for entry in (storage / "thumbs").iterdir() if entry.is_file()}


def thumb_snapshot(storage: Path) -> dict[str, tuple[int, int]]:
    """`{name: (size, mtime_ns)}` for every file inside `thumbs/`."""
    snapshot: dict[str, tuple[int, int]] = {}
    for entry in (storage / "thumbs").iterdir():
        if not entry.is_file():
            continue
        stat = entry.stat()
        snapshot[entry.name] = (stat.st_size, stat.st_mtime_ns)
    return snapshot


def sha_and_mtime(path: Path) -> tuple[str, int]:
    return hashlib.sha256(path.read_bytes()).hexdigest(), path.stat().st_mtime_ns


def library_snapshot(storage: Path, names: tuple[str, ...]) -> dict[str, tuple[str, int]]:
    """`{name: (sha256, mtime_ns)}` for the named files under the library folder."""
    return {name: sha_and_mtime(storage / LIBRARY / name) for name in names}


def thumb_version_of(asset_id: str) -> int:
    """The stored column, re-read from the DB rather than trusted from the row."""
    with Session(engine) as session:
        asset = session.get(Asset, asset_id)
        assert asset is not None, asset_id
        return int(asset.thumb_version or 0)


def thumb_versions() -> dict[str, int]:
    with Session(engine) as session:
        return {asset.id: int(asset.thumb_version or 0) for asset in session.exec(select(Asset)).all()}


def stored_paths(operation_id: str) -> list[str]:
    """The `paths` a submitted row declares, read from its stored plan."""
    with Session(engine) as session:
        operation = session.get(Operation, operation_id)
        assert operation is not None, operation_id
        return json.loads(operation.plan_json)["paths"]


# --- AC-1: the dry run counts per kind and writes nothing ---------------------


def test_a_dry_run_counts_the_rows_per_kind_and_writes_nothing(
    client: TestClient, storage: Path
) -> None:
    """AC-1. Mutation: a plan that decodes images, stats every row, or writes a thumb.

    The library is the shape a restore leaves: an image with no thumb, a `.webp`
    the registering host called `application/octet-stream`, a model whose preview
    the BROWSER renders, and a suffix nothing can decode. Two of the four are
    members, `by_role` is the same two in the scan's five-key vocabulary (zeros
    included, so `sum(by_role) == members` holds as it does for `adopt`), and the
    one step's summary names all three non-member fates so a blank page can be
    explained. False states caught: a plan that counts by `asset.mime` (the webp
    would become `unsupported`), a plan whose `by_role` omits the zeroed keys, and
    a plan that writes a thumb or bumps `thumb_version` before the operator
    confirms.
    """
    write_image(storage / LIBRARY / "pikachu.png")
    write_webp(storage / LIBRARY / "photo.webp")
    write_bytes(storage / LIBRARY / "mesh.stl", b"solid mesh\nendsolid mesh\n")
    write_bytes(storage / LIBRARY / "part.stlbak", b"solid part\nendsolid part\n")

    png = register(filename="pikachu.png", mime="image/png")
    webp = register(filename="photo.webp", mime="application/octet-stream")
    model = register(filename="mesh.stl", mime="model/stl")
    other = register(filename="part.stlbak")

    before = library_snapshot(storage, SOURCE_FILES)

    plan = plan_thumbs(client)
    review = plan["review"]

    assert review["members"] == 2
    assert review["workflow"] == "regenerate-thumbs"
    assert set(review["by_role"]) == {"model", "image", "text", "archive", "other"}
    assert sum(review["by_role"].values()) == 2
    assert review["by_role"]["image"] == 2
    assert review["by_role"]["model"] == 0

    assert len(plan["steps"]) == 1, plan["steps"]
    step = plan["steps"][0]
    assert step["op"] == "regenerate-thumbs"
    assert "rendered by the browser" in step["summary"]
    assert "1 model preview is rendered by the browser" in step["summary"]
    assert "1 unsupported file (.stlbak 1)" in step["summary"]
    assert ".stlbak" in step["summary"]
    assert "2" in step["summary"]

    assert thumb_files(storage) == set()
    for asset in (png, webp, model, other):
        assert thumb_version_of(asset.id) == 0, asset.filename
    assert library_snapshot(storage, SOURCE_FILES) == before


# --- AC-2: a run fills the gap ------------------------------------------------


def test_a_run_fills_the_missing_thumb_and_the_client_predicate_stops_firing(
    client: TestClient, storage: Path
) -> None:
    """AC-2. Mutation: a fill that reports the thumb without writing it, or one that
    writes the file without bumping `thumb_version`.

    `PreviewThumb` renders an image exactly when `thumb_url !== null`, and that URL
    is a pure format over the row's `thumb_version` (`asset_urls.thumb_url`): no
    file is stat'd, so the FILE and the COLUMN must move together. This test is
    server-only on purpose - the client's predicate is not involved, its INPUT is.
    False states caught: a thumb written with the column left at 0 (the client
    keeps rendering the placeholder), and a column bumped with no file (a broken
    `<img>`).
    """
    write_image(storage / LIBRARY / "pikachu.png")
    asset = register(filename="pikachu.png", mime="image/png")

    # The predicate's input before the run: an absence, from the column alone.
    assert client.get(f"/asset/{asset.id}").json()["thumb_url"] is None

    row = run_fill(client)

    assert row["status"] == "done", row
    thumb = storage / "thumbs" / f"{asset.id}.jpg"
    assert thumb.exists(), thumb_files(storage)
    assert thumb_version_of(asset.id) == 1

    thumb_url = client.get(f"/asset/{asset.id}").json()["thumb_url"]
    assert thumb_url is not None
    assert f"/thumb/{asset.id}.jpg" in thumb_url


# --- AC-3: a thumb that exists is never re-encoded ----------------------------


def test_a_run_never_overwrites_an_existing_thumb_and_the_next_plan_is_empty(
    client: TestClient, storage: Path
) -> None:
    """AC-3. Mutation: a "fill" that re-encodes a thumb it found, or repairs bytes.

    A library restored with SOME thumbs is the common case, and the promise is that
    those bytes are untouched: same sha256, same mtime, so not even a rewrite with
    identical pixels. The row was never a CANDIDATE - the run's own report says
    `regenerated == 0` for the row it scanned - and the next plan is a zero-step
    answer, because a fill that found nothing to do has no work to submit.
    False states caught: a fill that re-renders every candidate (a silent 24-minute
    re-encode of a whole library), and a plan that stays non-empty after a run
    (an operator clicking Run twice for nothing).

    A zero-member plan has NO steps, so the run's report is read from the same
    function the runner's step body calls - the API path above it (`plan`/`submit`/
    `run`) is asserted by the row reaching `done` and by the file being untouched.
    """
    write_image(storage / LIBRARY / "existing.png")
    asset = register(filename="existing.png", mime="image/png", thumb_version=1)
    thumb = storage / "thumbs" / f"{asset.id}.jpg"
    thumb.write_bytes(b"\xff\xd8already-here\xff\xd9")
    before = sha_and_mtime(thumb)

    plan = plan_thumbs(client)
    assert plan["review"]["members"] == 0
    assert plan["steps"] == []

    submitted = submit(client, plan)
    run_to_completion()
    assert op_of(client, submitted["id"])["status"] == "done"

    assert sha_and_mtime(thumb) == before

    report = thumb_regenerate.run("")
    assert report["scanned"] == 1
    assert report["regenerated"] == 0
    assert thumb_version_of(asset.id) == 1

    again = plan_thumbs(client)
    assert again["review"]["members"] == 0
    assert again["steps"] == []


# --- AC-4: the kind comes from the suffix -------------------------------------


def test_a_webp_stored_as_octet_stream_still_gets_its_thumb(
    client: TestClient, storage: Path
) -> None:
    """AC-4a. Mutation: classifying by `asset.mime`, which a slim image mangles.

    `.webp` is in `library_scan.IMAGE_SUFFIXES`, and the PILLOW decoder is what
    decides whether a thumb can be written - not the string the registering host
    happened to store. False state caught: a fill that skips the webp because the
    row says `application/octet-stream`, leaving a whole restored image library
    blank on the host that registered it.
    """
    write_webp(storage / LIBRARY / "photo.webp")
    asset = register(filename="photo.webp", mime="application/octet-stream")

    row = run_fill(client)
    result = row["steps"][0]["result"]

    assert row["status"] == "done", row
    assert result["regenerated"] == 1
    assert result["failed"] == 0
    assert result["by_kind"] == {"image": 1, "model_3mf": 0}
    assert (storage / "thumbs" / f"{asset.id}.jpg").exists()
    assert thumb_version_of(asset.id) == 1


def test_the_fill_still_sees_a_webp_on_a_host_that_knows_no_mime_types(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-4b. Mutation: any decision that reads `mimetypes` for its answer.

    A slim image ships no `/etc/mime.types` (Mf-r9fe/Mf-0ck5 measured it), so every
    suffix that is not in a table of our own registers as
    `application/octet-stream` - which is exactly how a `.webp` row would look
    after a scan on that host. The blindness is simulated instead of asserted: the
    two functions AND the loader are patched, so nothing here depends on what this
    host's `mimetypes` happens to say about `.webp` (the host-dependent test
    Mf-adh1 warns about). False states caught: a fill whose answer changes with
    the host that registered the row, and one that needs a mime table to find the
    image set at all.
    """
    monkeypatch.setattr(mimetypes, "guess_type", lambda *a, **k: (None, None))
    monkeypatch.setattr(mimetypes, "guess_extension", lambda *a, **k: None)
    monkeypatch.setattr(mimetypes, "init", lambda *a, **k: None)

    write_webp(storage / LIBRARY / "slim.webp")
    # The row the blind host would have written: its mime comes from the patched
    # guesser, never from a literal, so this fixture is the slim image's own.
    stored_mime = file_utils.guess_mime_from_path("slim.webp")
    assert stored_mime == "application/octet-stream"
    asset = register(filename="slim.webp", mime=stored_mime)

    row = run_fill(client)
    result = row["steps"][0]["result"]

    assert row["status"] == "done", row
    assert (storage / "thumbs" / f"{asset.id}.jpg").exists()
    assert result["failed"] == 0
    assert result["regenerated"] == 1


def test_the_module_never_reads_the_mime_column() -> None:
    """AC-4c. Mutation: one `asset.mime` read sneaking into the decision surface.

    The prose above `classify` promises the kind comes from the suffix and nothing
    else, and prose is not a proof: this walks the module's own AST and refuses ANY
    attribute access named `mime`. False states caught: a "fallback" that reads the
    column when the suffix is unknown - the exact host-dependence this workflow
    exists to route around - reintroduced in a later ticket without a test moving.
    """
    tree = ast.parse(Path(thumb_regenerate.__file__).read_text(encoding="utf-8"))
    offenders = [
        node.attr
        for node in ast.walk(tree)
        if isinstance(node, ast.Attribute) and node.attr == "mime"
    ]
    assert offenders == [], f"{thumb_regenerate.__name__} reads a `.mime` attribute"


# --- AC-5: the per-kind report ------------------------------------------------


def test_the_step_result_is_the_per_kind_report(client: TestClient, storage: Path) -> None:
    """AC-5. Mutation: a report without `by_kind`, or one that counts a model as written.

    The step result IS the per-kind progress - `OperationStepOut.result` is
    free-form, and a reload renders it from the stored row - so its keys are pinned
    by equality against the ten a client may read. One `.png` (encoded), one real
    `.3mf` whose `metadata/thumbnail.png` is extracted server-side, one `.stl`
    (deferred: the browser renders it): three scanned, two written, one deferred,
    nothing unsupported and nothing failed. False states caught: a report that
    counts a deferred model as `unsupported`, one that omits `by_kind` for the
    kinds it did not write, and a `model_3mf` leg that is not extracted at all.
    """
    write_image(storage / LIBRARY / "pikachu.png")
    write_3mf(storage / LIBRARY / "bracket.3mf")
    write_bytes(storage / LIBRARY / "mesh.stl", b"solid mesh\nendsolid mesh\n")

    png = register(filename="pikachu.png", mime="image/png")
    model_3mf = register(filename="bracket.3mf", mime="model/3mf")
    stl = register(filename="mesh.stl", mime="model/stl")

    row = run_fill(client)
    result = row["steps"][0]["result"]

    assert set(result) == STEP_RESULT_KEYS
    assert result["mode"] == "fill-gaps"
    assert result["scope"] == ""
    assert result["scanned"] == 3
    assert result["regenerated"] == 2
    assert result["by_kind"] == {"image": 1, "model_3mf": 1}
    assert result["deferred"] == 1
    assert result["unsupported"] == {}
    assert result["no_bytes"] == 0
    assert result["failed"] == 0
    assert isinstance(result["elapsed_ms"], int)

    assert (storage / "thumbs" / f"{png.id}.jpg").exists()
    assert (storage / "thumbs" / f"{model_3mf.id}.jpg").exists()
    assert not (storage / "thumbs" / f"{stl.id}.jpg").exists()


def test_the_dry_run_sentence_names_the_largest_suffixes_and_counts_the_rest(
    client: TestClient, storage: Path
) -> None:
    """AC-5, second half. Mutation: a summary that pastes the whole census into one line.

    The sentence is rendered verbatim in the review dialog, so its length is a
    product decision: the 4014-row test library has 69 unsupported suffixes and a
    full list is ~900 characters of `.zip 236, .txt 209, ...` in one list item. The
    step RESULT still carries every suffix with its count - that is the operator's
    full report - and the sentence names the largest few and says how many it left
    out. False states caught: a sentence that grows with the library's suffix
    variety, and a cap that silently drops suffixes without saying how many.
    """
    # Nine unsupported suffixes: one of each, so the ranking is by suffix alone.
    for index in range(9):
        name = f"notes-{index}.odd{index}"
        write_bytes(storage / LIBRARY / name, b"notes\n")
        register(filename=name)
    # One image that would be written, because a plan with nothing to write has no
    # steps at all (the review is the whole answer) and the sentence lives on one.
    write_image(storage / LIBRARY / "pikachu.png")
    register(filename="pikachu.png", mime="image/png")

    plan = plan_thumbs(client)
    summary = plan["steps"][0]["summary"]

    assert "9 unsupported files (" in summary
    assert summary.count(".odd") == thumb_regenerate.SUMMARY_SUFFIX_LIMIT
    assert "and 3 more suffixes" in summary


# --- AC-6: `no_bytes` is not a failure ----------------------------------------


def test_a_row_whose_bytes_are_gone_is_counted_and_not_failed(
    client: TestClient, storage: Path
) -> None:
    """AC-6. Mutation: a fill that fails the operation for a row it cannot read.

    Two rows with no thumbnail and no bytes: one the last scan already flagged
    `missing_since` (this operation is not a second scan, so it does not re-check
    the disk), one whose `storage_path` names a file that was never written. Neither
    is a member - a dry run that counted them would promise thumbnails it cannot
    render - so the plan is a zero-step answer; the run still reports them, and the
    good image beside them is filled. False states caught: a plan that counts
    unreadable rows as work, an operation that ends `failed` because a source file
    is gone, and a run that stops at the first unreadable row.
    """
    gone = register(filename="gone.png", missing_since="2026-01-01T00:00:00+00:00")
    ghost = register(filename="ghost.png")

    empty_plan = plan_thumbs(client)
    assert empty_plan["review"]["members"] == 0
    assert empty_plan["steps"] == []

    write_image(storage / LIBRARY / "good.png")
    good = register(filename="good.png", mime="image/png")

    row = run_fill(client)
    result = row["steps"][0]["result"]

    assert row["status"] == "done", row
    assert result["no_bytes"] == 2
    assert result["failed"] == 0
    assert result["regenerated"] == 1
    assert result["by_kind"] == {"image": 1, "model_3mf": 0}
    assert (storage / "thumbs" / f"{good.id}.jpg").exists()
    assert thumb_version_of(gone.id) == 0
    assert thumb_version_of(ghost.id) == 0


# --- AC-7: a corrupt image is a failure, its neighbours still fill ------------


def test_one_corrupt_image_fails_and_its_neighbours_still_fill(
    client: TestClient, storage: Path
) -> None:
    """AC-7. Mutation: a run that aborts on the first undecodable file, or one that
    reports a thumb because a file exists.

    `save_thumb` swallows every exception into `None`, so its RETURN VALUE is the
    only evidence a thumb was written - a file that exists is not. One good, one
    corrupt, one good: two thumbs, one failure, and the operation is `done` (NOT
    failed), because a partial fill is the honest answer for a library with one bad
    file. False states caught: an operation rolled back to `failed` by one corrupt
    row, a step marked failed while its result says otherwise, and a corrupt row
    that silently reports itself as filled.
    """
    write_image(storage / LIBRARY / "first.png")
    write_bytes(storage / LIBRARY / "broken.png", b"not a png at all")
    write_image(storage / LIBRARY / "last.png")

    first = register(filename="first.png", mime="image/png")
    broken = register(filename="broken.png", mime="image/png")
    last = register(filename="last.png", mime="image/png")

    row = run_fill(client)
    result = row["steps"][0]["result"]

    assert row["status"] == "done", row
    assert row["steps"][0]["status"] == "done"
    assert result["failed"] == 1
    assert result["regenerated"] == 2
    assert (storage / "thumbs" / f"{first.id}.jpg").exists()
    assert (storage / "thumbs" / f"{last.id}.jpg").exists()
    assert not (storage / "thumbs" / f"{broken.id}.jpg").exists()
    assert thumb_version_of(broken.id) == 0


# --- AC-8: who may run it -----------------------------------------------------


def test_a_contributor_may_fill_thumbnails_and_a_viewer_is_refused_on_both_requests(
    client: TestClient, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-8. Mutation: classifying the fill at WRITE, or trusting the route's level.

    The owner's rubric: contribute unless the action can REMOVE data. A fill writes
    only a `thumbs/*.jpg` it found missing and re-encodes nothing that exists, so it
    removes nothing; the table says CONTRIBUTE and both routes honour it. The viewer
    is refused at the plan AND at the submit - the submit carries a plan_id the
    CONTRIBUTOR was issued, so the refusal is the level and not a bad plan.
    False states caught: a fill at WRITE that only contributors could start, and a
    submit route that accepts any valid plan_id and defers the decision to the
    runner.
    """
    monkeypatch.setattr(auth, "AUTH_ENABLED", True)
    admin = client.post("/login", json=BREAK_GLASS)
    assert admin.status_code == 200, admin.text
    admin_token = sign_in(client, admin.json()["token"], ADMIN_USERNAME, ADMIN_PASSWORD, "admin")
    contributor = sign_in(
        client, admin_token, CONTRIBUTOR_USERNAME, CONTRIBUTOR_PASSWORD, "contributor"
    )
    viewer = sign_in(client, admin_token, VIEWER_USERNAME, VIEWER_PASSWORD, "viewer")

    assert operations_service.WORKFLOW_LEVELS["regenerate-thumbs"] == permissions.CONTRIBUTE

    write_image(storage / LIBRARY / "pikachu.png")
    register(filename="pikachu.png", mime="image/png")

    planned = client.post(
        "/operations/plan",
        json={"workflow": "regenerate-thumbs", "target": "", "params": {}},
        headers=bearer(contributor),
    )
    assert planned.status_code == 200, planned.text

    denied = permissions.DENY_DETAIL[permissions.CONTRIBUTE]
    for refused in (
        client.post(
            "/operations/plan",
            json={"workflow": "regenerate-thumbs", "target": "", "params": {}},
            headers=bearer(viewer),
        ),
        client.post(
            "/operations",
            json={"plan_id": planned.json()["plan_id"], "idempotency_key": "viewer"},
            headers=bearer(viewer),
        ),
    ):
        assert refused.status_code == 403, refused.text
        assert refused.json()["detail"] == denied

    submitted = client.post(
        "/operations",
        json={"plan_id": planned.json()["plan_id"], "idempotency_key": "contributor"},
        headers=bearer(contributor),
    )
    assert submitted.status_code == 202, submitted.text


def test_auth_disabled_is_first_class_for_a_fill(client: TestClient, storage: Path) -> None:
    """AC-8, second half. Mutation: a workflow only reachable once auth is on.

    The default fixture has no auth at all, and every other test in this suite
    leans on it - this one says so out loud for the whole path: plan, submit and run
    with NO headers at all. False states caught: a route that hard-requires a token
    and a workflow whose level check only passes for a named user.
    """
    write_image(storage / LIBRARY / "pikachu.png")
    asset = register(filename="pikachu.png", mime="image/png")

    row = run_fill(client)

    assert row["status"] == "done", row
    assert (storage / "thumbs" / f"{asset.id}.jpg").exists()


def test_a_finished_fill_offers_no_undo(client: TestClient, storage: Path) -> None:
    """AC-8, third half. Mutation: a fill that advertises an Undo it cannot honour.

    A fill writes derived data - `thumbs/*.jpg` the library was missing - and
    deleting it again is a delete nobody wants an undo button for, so the workflow
    is in `NO_UNDO_WORKFLOWS`: a finished row's `undo_state` stays `none` and the
    undo route answers the ledger's shared 409 rather than half-undoing a library.
    False states caught: a thumbnail fill advertising "Undo this operation" (a
    button whose body would have to invent a delete), and an undo route that
    removes thumbs an operator still wants.
    """
    write_image(storage / LIBRARY / "pikachu.png")
    register(filename="pikachu.png", mime="image/png")

    row = run_fill(client)

    assert row["status"] == "done", row
    assert row["undo_state"] == "none"
    refused = client.post(f"/operations/{row['id']}/undo")
    assert refused.status_code == 409, refused.text


# --- AC-9: the scope is a library folder, and there is no cooldown ------------


def test_the_scope_is_declared_and_a_scope_outside_the_library_is_refused(
    client: TestClient, storage: Path
) -> None:
    """AC-9. Mutation: a planner that declares a second path, or one that walks a
    scope it never checked.

    The declared path is what the lock and the supersede rule read, so `''` must
    declare `['']` (which `paths_overlap` treats as overlapping everything) and a
    folder must declare exactly itself. A scope that is not a folder inside the
    library is the SAME 409 a scan answers, raised before a step is planned, and its
    sentence names the folder so an operator can see the typo. `../etc` is refused
    by the scan's own `normalise_scope`, so a fill can never walk outside the root.
    False states caught: a review target that disagrees with the declared path, a
    plan that silently treats an unknown folder as the whole library, and a scope
    that escapes the library root.
    """
    write_image(storage / LIBRARY / "one.png")
    register(filename="one.png", mime="image/png")

    whole = submit(client, plan_thumbs(client))
    assert stored_paths(whole["id"]) == [""]

    (storage / "Props").mkdir(parents=True)
    write_image(storage / "Props" / "two.png")
    register(filename="two.png", storage_path="Props/two.png", mime="image/png")

    scoped_plan = plan_thumbs(client, target="Props")
    assert scoped_plan["review"]["target"] == "Props"
    scoped = submit(client, scoped_plan)
    assert stored_paths(scoped["id"]) == ["Props"]

    missing = plan_thumbs(client, target="nope", expect=409)
    assert "nope" in missing["detail"]

    escaped = plan_thumbs(client, target="../etc", expect=409)
    assert "folder inside the library" in escaped["detail"]


def test_a_fill_has_no_cooldown_even_behind_a_whole_root_scan(
    client: TestClient, storage: Path
) -> None:
    """AC-9, second half. Mutation: a `library-scan`-shaped cooldown on the fill.

    A fill is IDEMPOTENT - a second run is a zero-step plan - so the frequency
    argument that bounds a whole-root scan does not apply to it: there is no rate
    limit, and nothing a scan spends is charged here. Two whole-root plans in a row
    are both 200, and a whole-root `library-scan` submitted immediately before does
    not make the fill's plan a 429. False states caught: a cooldown copied from the
    scan because both walk the library, and a shared budget that lets a scan block
    the cheap, idempotent repair.
    """
    write_image(storage / LIBRARY / "one.png")
    register(filename="one.png", mime="image/png")

    first = client.post(
        "/operations/plan", json={"workflow": "regenerate-thumbs", "target": "", "params": {}}
    )
    assert first.status_code == 200, first.text
    second = client.post(
        "/operations/plan", json={"workflow": "regenerate-thumbs", "target": "", "params": {}}
    )
    assert second.status_code == 200, second.text

    scan_plan = client.post(
        "/operations/plan", json={"workflow": "library-scan", "target": "", "params": {}}
    )
    assert scan_plan.status_code == 200, scan_plan.text
    submitted_scan = client.post(
        "/operations",
        json={"plan_id": scan_plan.json()["plan_id"], "idempotency_key": "scan-once"},
    )
    assert submitted_scan.status_code == 202, submitted_scan.text

    after_scan = client.post(
        "/operations/plan", json={"workflow": "regenerate-thumbs", "target": "", "params": {}}
    )
    assert after_scan.status_code == 200, after_scan.text
    assert "Retry-After" not in after_scan.headers
    assert after_scan.json()["review"]["members"] == 1


# --- AC-10: a run writes only `thumbs/` ---------------------------------------


def tree_snapshot(root: Path) -> dict[str, tuple[int, int]]:
    """`{relative_path: (size, mtime_ns)}` for every file under `root`, `thumbs/` aside."""
    snapshot: dict[str, tuple[int, int]] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        relative = path.relative_to(root).as_posix()
        if relative.startswith("thumbs/"):
            continue
        stat = path.stat()
        snapshot[relative] = (stat.st_size, stat.st_mtime_ns)
    return snapshot


def test_a_run_writes_only_inside_the_thumbs_directory(
    client: TestClient, storage: Path
) -> None:
    """AC-10. Mutation: a fill that copies, moves, rewrites or re-stamps a library file.

    The operation's contract is that a library file is never touched: it is a
    READ-ONLY pass over the rows plus a write into the app's own `thumbs/`. A
    folder, an image, a model and a nested text file are the whole library here, and
    every byte OUTSIDE `thumbs/` is identical afterwards - same size, same mtime,
    so not even a rewrite with the same content. Inside `thumbs/` exactly one file
    appeared, and exactly one row's `thumb_version` moved. False states caught: a
    fill that "helpfully" re-encodes originals in place, and one that stamps
    `thumb_version` on rows it did not write (the deferred model, the text row).
    """
    write_image(storage / LIBRARY / "build" / "cover.png")
    write_bytes(storage / LIBRARY / "build" / "part.stl", b"solid part\nendsolid part\n")
    write_bytes(storage / LIBRARY / "build" / "notes" / "readme.txt", b"notes\n")
    with Session(engine) as session:
        session.add(Folder(name="build", storage_path=f"{LIBRARY}/build"))
        session.commit()

    image = register(filename="cover.png", storage_path=f"{LIBRARY}/build/cover.png", mime="image/png")
    register(filename="part.stl", storage_path=f"{LIBRARY}/build/part.stl", mime="model/stl")
    register(
        filename="readme.txt", storage_path=f"{LIBRARY}/build/notes/readme.txt", mime="text/plain"
    )

    files_before = tree_snapshot(storage)
    thumbs_before = thumb_snapshot(storage)
    versions_before = thumb_versions()

    row = run_fill(client)

    assert row["status"] == "done", row
    assert tree_snapshot(storage) == files_before

    assert thumb_files(storage) == {f"{image.id}.jpg"}
    thumbs_after = thumb_snapshot(storage)
    assert {name: stat for name, stat in thumbs_after.items() if name in thumbs_before} == thumbs_before

    versions_after = thumb_versions()
    moved = {asset_id for asset_id in versions_before if versions_before[asset_id] != versions_after[asset_id]}
    assert moved == {image.id}


# --- AC-11: the Mf-kynz seam --------------------------------------------------


def test_the_mode_axis_is_one_tuple_and_an_unknown_mode_is_refused_by_name(
    client: TestClient, storage: Path
) -> None:
    """AC-11a-c. Mutation: a second list of modes, or a request that quietly means
    `fill-gaps`.

    `MODES` is the SINGLE list a mode must be added to (Mf-kynz appends
    `regenerate-stale` there plus one arm in `wants_thumb`, and nothing else moves),
    so a caller asking for a mode this build does not implement is told so BY NAME
    at plan time - a 400 whose detail contains the requested mode. Silently running
    a gap fill for a caller who asked for staleness would report a stale library as
    regenerated. False state caught: `mode_from` defaulting an unknown string to
    `fill-gaps`, which is the failure the whole seam exists to prevent.
    """
    assert thumb_regenerate.MODES == ("fill-gaps",)
    assert thumb_regenerate.mode_from({"mode": "fill-gaps"}) == "fill-gaps"
    assert thumb_regenerate.mode_from({}) == "fill-gaps"

    write_image(storage / LIBRARY / "one.png")
    register(filename="one.png", mime="image/png")

    refused = plan_thumbs(client, mode="regenerate-stale", expect=400)
    assert "regenerate-stale" in refused["detail"]

    accepted = plan_thumbs(client, mode="fill-gaps")
    assert accepted["review"]["members"] == 1


def test_staleness_needs_no_stored_geometry_column(client: TestClient, storage: Path) -> None:
    """AC-11d. Mutation: a `thumb_width`/`thumb_geometry` column, or a decode to read it.

    Mf-kynz's question is "was this thumb rendered at the geometry the ticket wants?",
    and the answer is in the JPEG's own header: `Image.open(...).size` parses the
    SOF segment without decoding a pixel (0.73 ms measured for the kynz
    comparison), which is why neither ticket needs a stored geometry column or a
    migration. A 900x600 original is thumbnailed into 512x341, and that geometry is
    read back from the HEADER ONLY. False states caught: a schema that grows a
    denormalised geometry column it must then keep true, and a staleness check that
    has to decode every thumb in a library to answer.
    """
    write_image(storage / LIBRARY / "wide.png", size=(900, 600))
    asset = register(filename="wide.png", mime="image/png")

    row = run_fill(client)
    assert row["status"] == "done", row

    thumb = storage / "thumbs" / f"{asset.id}.jpg"
    # `Image.open` parses the header without decoding the image (0.73 ms measured
    # for the Mf-kynz comparison), which is why the geometry needs no column.
    with Image.open(thumb) as stored:
        assert stored.size == (512, 341)

    assert not any("geometry" in column.name for column in Asset.__table__.columns)
