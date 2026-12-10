"""The catalogue SYSTEM evidence the engine mines (`Mf-e2ro`, layer 2 of 4).

The engine proposes a catalogue system only when the evidence it ALREADY walked
STATES one: a declared name or alias, whole-token, in a document's text, in a
document's own filename, or in the candidate's directory name. Nothing new is
opened - every fixture here is a plain folder the existing walk measures - so
`DOC_READER_VERSION` does not move and these tests could not have needed a
re-peek.

The cases are the honest ones, in the order they matter:

* **a citation** - the PDF's page text names `DragonLock`, and the fact carries
  WHERE (`manual.pdf p1`) and the band (`high`);
* **the alias fold** - `dragon lock` in a PDF is the same `DragonLock` claim,
  because the fold is the section's own `_vendor_key`;
* **SILENCE**, twice - a folder that mentions nothing, and a folder naming an
  UNDECLARED system (`Pathfinder`), both propose nothing. An invented system is
  worse than an absent one, because the operator would have to notice it;
* **a whole-token near-miss** - `DragonLocked` and `OpenForgery` name nothing: the
  match is on word boundaries by construction, never a substring;
* **a conflict** - two documents at the same band naming two different systems is
  not a majority, so nothing is proposed and the disagreement is reported;
* **the confidence ladder** - a maker folder called `DragonLock` (medium) never
  overrules a document that says `OpenForge` (high);
* **the document NAME tier** - a file called `OpenForge Terrain.txt` states the
  system as plainly as page text does, so it is `high` with the document as its
  `where`;
* **`read_documents=False`** - still mines the folder name and opens nothing.

Then the versions: the two engine versions, the four pins, the three stamps that
deliberately do NOT move, and the catalogue's admission to the curator surface -
which is what makes a re-spelled system REQUIRE a version rather than quietly
changing what the review proposes.

Fixtures are the ones `test_proposal_engine.py` and
`test_proposal_engine_matrix.py` establish: a temp folder, `write_models` for the
payload, and a hand-written uncompressed single-page PDF whose text `pypdf`
extracts. Plain `.txt` documents are used wherever the page extraction is not the
point, so a reader test does not become a PDF test.
"""

from pathlib import Path

import pytest

import bundle_service
import proposal_engine
import systems

# The pin of the DELIBERATELY unmoved reader surface, written out rather than
# imported so a silent edit reds this file too.
DOC_READER_STAMP = "7d34e9d5baaac1aba70e3a91dc8ebade7d95db7fa1c331dbf6a44829621df09d"


# --- fixtures ---------------------------------------------------------------


def write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def write_models(folder: Path, count: int, suffix: str = ".stl") -> None:
    for index in range(count):
        write_bytes(folder / f"model{index}{suffix}", b"solid\n")


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def write_pdf(path: Path, text: str) -> None:
    """A minimal but valid single-page PDF whose page text is `text`.

    Hand-written and uncompressed, so `pypdf` opens and extracts it and no checked-in
    fixture file is needed. The point is the PAGE-TEXT leg: a `b"%PDF-1.4\\n"` stub
    satisfies the suffix check but has nothing to read, so it would exercise the path
    without exercising the parse.
    """
    lines = text.splitlines() or [""]
    escaped = [line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") for line in lines]
    ops = "BT /F1 12 Tf 72 720 Td " + " ".join(f"({line}) Tj 0 -16 Td" for line in escaped) + " ET"
    stream = ops.encode("latin-1")
    objects = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        2: b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        3: (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"),
        4: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        5: b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
    }
    out = bytearray(b"%PDF-1.4\n")
    offsets = {}
    for number in sorted(objects):
        offsets[number] = len(out)
        out += f"{number} 0 obj\n".encode() + objects[number] + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n"
    for number in range(1, 6):
        out += f"{offsets[number]:010d} 00000 n \n".encode()
    out += (b"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"
            + str(xref).encode() + b"\n%%EOF\n")
    write_bytes(path, bytes(out))


def facts_for(folder: Path) -> proposal_engine.Facts:
    return proposal_engine.measure(str(folder), folder.name)


def claim(value: str, where: str, confidence: str = "high") -> dict:
    return {"value": value, "where": where, "confidence": confidence}


# --- the evidence, and where it came from ----------------------------------


def test_a_pdf_that_names_a_declared_system_proposes_it_with_its_citation(
    tmp_path: Path,
) -> None:
    """The page text names `DragonLock`, so the fact carries the value, WHERE and band.

    The `where` is the reader's own `f"{rel} p{number}"` string - the same one every
    metadata suggestion uses - so the operator can open the page the claim came from.

    Mutation: drop the `_note_systems` call from `_pdf_suggestions`' page loop and
    this is the only test that reds, which is exactly the point of mining in the
    loop that was already running.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_pdf(folder / "manual.pdf", "DragonLock compatible tiles\n")

    facts = facts_for(folder)

    assert facts.systems == [claim("DragonLock", "manual.pdf p1")]
    assert facts.systems_unresolved == []


def test_an_alias_spelling_in_the_text_folds_to_the_canonical_name(tmp_path: Path) -> None:
    """`dragon lock` in a PDF is `DragonLock`, because the fold is `_vendor_key`.

    Mutation: match the raw text case-sensitively, or match `systems.SYSTEMS` alone
    without `SYSTEM_ALIASES`, and the spaced spelling proposes nothing while a
    writer would have folded it to `DragonLock` - the engine and the writer would
    then disagree about one system, which is the whole reason both import `systems`.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_pdf(folder / "manual.pdf", "Works with dragon lock terrain\n")

    assert facts_for(folder).systems == [claim("DragonLock", "manual.pdf p1")]


def test_a_folder_that_mentions_nothing_proposes_nothing(tmp_path: Path) -> None:
    """Silence is the normal answer, and it is not a failure.

    Mutation: emit a best guess when no term matches and every folder in the library
    acquires a catalogue claim nobody stated.
    """
    folder = tmp_path / "Plain Rocks"
    write_models(folder, 2)
    write_text(folder / "notes.txt", "unrelated prose about a rock\n")

    facts = facts_for(folder)

    assert facts.systems == []
    assert facts.systems_unresolved == []


def test_an_undeclared_system_is_never_invented(tmp_path: Path) -> None:
    """`Pathfinder` is a system in the world and not in the catalogue, so nothing lands.

    The engine looks a term up in a declared table and never guesses at a capitalised
    word, because a WRONG catalogue claim is invisible to the operator - it looks like
    a fact - while a missing one is visible as a blank.

    Mutation: accept any capitalised word as a system and the guided panel offers a
    name `systems.canonicalise_systems` would store verbatim while `SYSTEMS` never
    heard of it.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_text(folder / "manual.txt", "Pathfinder compatible\n")

    assert facts_for(folder).systems == []


def test_a_whole_token_near_miss_names_nothing(tmp_path: Path) -> None:
    """`DragonLocked` and `OpenForgery` are different words, so they are not terms.

    Mutation: replace the token match with a substring test (`term in text`) and both
    of these propose a system the text does not name - the classic invented fact, made
    by a one-line "simplification".
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_text(folder / "manual.txt", "DragonLocked and OpenForgery are not systems\n")

    assert facts_for(folder).systems == []


def test_two_documents_naming_two_systems_propose_nothing_and_report_the_conflict(
    tmp_path: Path,
) -> None:
    """A tie at the top band is a conflict, not a majority.

    Two documents at the same confidence disagreeing is the one case where proposing
    either would be a coin flip dressed as evidence, so the fact stays empty and the
    disagreement is reported for the artefact/CLI - deliberately NOT on the wire,
    because a reviewer cannot act on "the documents disagree" better than on silence.

    Mutation: take `claims[0]` and the engine proposes whichever document the walk
    happened to read first, a decision made by `sorted((depth, path))`.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_text(folder / "a.txt", "DragonLock\n")
    write_text(folder / "b.txt", "OpenForge\n")

    facts = facts_for(folder)

    assert facts.systems == []
    assert {entry["value"] for entry in facts.systems_unresolved} == {"DragonLock", "OpenForge"}


def test_a_document_outranks_the_folder_name_on_the_confidence_ladder(tmp_path: Path) -> None:
    """A maker folder called `DragonLock` does not overrule a PDF that says `OpenForge`.

    The candidate's own directory name is MEDIUM: a maker folder can carry the word
    without its contents being that system. A document's text is HIGH. Only the top
    band counts, so the document wins and the folder's word never reaches the fact.

    Mutation: ignore the band in `_resolve_systems` (take every distinct value, or
    prefer the folder because it is recorded last) and the review proposes the
    folder's word over the document's.
    """
    folder = tmp_path / "DragonLock"
    write_models(folder, 2)
    write_text(folder / "manual.txt", "OpenForge terrain\n")

    facts = facts_for(folder)

    assert facts.systems == [claim("OpenForge", "manual.txt")]
    assert facts.systems_unresolved == []


def test_a_document_filename_naming_a_system_is_high_evidence(tmp_path: Path) -> None:
    """A file called `OpenForge Terrain.txt` states the system as plainly as page text.

    The stem is mined as `high` with the document's rel path as its `where`, because
    the operator named the file - nothing on its page has to corroborate it.

    Mutation: mine only page text and every pack whose documents are named for their
    system (`OpenForge Terrain.txt`, `DragonLock Crag.pdf`) proposes nothing.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_text(folder / "OpenForge Terrain.txt", "unrelated text, no system on the page\n")

    assert facts_for(folder).systems == [claim("OpenForge", "OpenForge Terrain.txt")]


def test_read_documents_false_still_mines_the_folder_name_and_opens_nothing(
    tmp_path: Path,
) -> None:
    """The groups-only door still answers the folder's own word, and reads no file.

    `read_documents=False` opens no document content, so `facts.documents` is empty and
    the only evidence left is the candidate's directory name - which is exactly what
    the fact reports, at `medium`. A document on disk naming `OpenForge` is not read,
    so it cannot compete.

    Mutation: mine the document names from a fresh directory listing (or read the
    document to look for a system) and this door silently starts opening files the
    caller explicitly said not to open.
    """
    folder = tmp_path / "DragonLock"
    write_models(folder, 2)
    write_text(folder / "manual.txt", "OpenForge terrain\n")

    facts = proposal_engine.measure(str(folder), folder.name, read_documents=False)

    assert facts.documents == [], "the groups-only door opens no document content"
    assert facts.systems == [claim("DragonLock", "DragonLock", "medium")]


# --- the versions -----------------------------------------------------------


def test_the_versions_are_the_two_this_ticket_declares() -> None:
    """`Mf-e2ro` is bump-policy column 3: a NEW FACT FIELD, so the curator moves only.

    `DOC_READER_VERSION` deliberately does NOT move: no document kind, page cap,
    extractor, size cap or character cap changed - the systems evidence is mined from
    text the reader was already extracting, so what is read is unchanged and nothing
    has to be re-peeked.
    """
    assert proposal_engine._versions_block() == {"curator": 2, "doc_reader": 1}


def test_the_curator_surface_is_pinned_under_version_two() -> None:
    """A changed curator surface is only green under a NEW key, which IS the bump."""
    assert set(proposal_engine.CURATOR_SURFACE_PINS) == {1, 2}
    assert proposal_engine.CURATOR_SURFACE_PINS[2] == proposal_engine.curator_surface_digest()


def test_the_doc_reader_surface_and_pin_did_not_move() -> None:
    """The reader half is byte-identical, so its single pin still matches."""
    assert proposal_engine.DOC_READER_SURFACE_PINS == {1: DOC_READER_STAMP}
    assert proposal_engine.doc_reader_surface_digest() == DOC_READER_STAMP


def test_the_three_other_stamps_did_not_move() -> None:
    """The placement and detect stamps record DECISIONS this ticket does not touch.

    The numbers were taken at 6.14.0 / schema 18, before this ticket. A system fact
    does not move `PLACEMENT_VERSION`, the placement rule set or the served detect
    rule set, so all three are pinned here as the honest record that only the curator
    version moved.

    Mutation: fold the systems evidence into `rule_set_tables()` or
    `placement_tables()` "for discoverability" and every detect and placement artefact
    in flight becomes incomparable to the ones taken before it.
    """
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
        "16eba09c0f5ffebc59a3eb8261ffe59b66ff6f49e07d3938527c2dfa544e91f7"
    )
    assert proposal_engine.RULE_SET_STAMP == (
        "426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b"
    )
    assert proposal_engine.PLACEMENT_VERSION == "2"


def test_the_catalogue_is_a_live_decision_input(monkeypatch: pytest.MonkeyPatch) -> None:
    """Editing `systems.py` moves the CURATOR digest and leaves the reader's alone.

    The catalogue is read from `systems.py` at call time, so a re-spelled, added or
    removed system changes what the review PROPOSES and therefore needs a version -
    while the served detect stamp keeps its meaning. One direction only, which is the
    safe one: a moved curator digest forces a version, a moved detect stamp would
    force a re-peek nobody needs.

    Mutation: snapshot the catalogue into `curator_surface()` at import (or read it
    from a local copy) and a system added to `systems.py` changes what the engine
    proposes with no version and no red test.
    """
    before_curator = proposal_engine.curator_surface_digest()
    before_reader = proposal_engine.doc_reader_surface_digest()

    monkeypatch.setattr(systems, "SYSTEMS", ("DragonLock",))

    assert proposal_engine.curator_surface_digest() != before_curator
    assert proposal_engine.doc_reader_surface_digest() == before_reader


# --- the row payload --------------------------------------------------------


def test_the_row_carries_one_suggestion_per_system_and_an_empty_list_when_silent(
    tmp_path: Path,
) -> None:
    """`systems_suggestions` is what the guided panel shows, and `[]` is normal.

    Produced by the SERVICE rather than bolted on at the router: the row's key set is
    pinned against `BundleDetectItemOut.model_fields` in `tests/test_bundles_api.py`,
    so a key added anywhere else is red.

    Mutation: write the suggestion with `field: "metadata"` (or fold it into
    `metadata_suggestions`) and the guided accept would post
    `metadata: {"systems": ...}` - which the create deliberately refuses.
    """
    naming = tmp_path / "Kit"
    write_models(naming, 2)
    write_text(naming / "manual.txt", "DragonLock compatible\n")
    silent = tmp_path / "Plain Rocks"
    write_models(silent, 2)

    assert bundle_service._systems_suggestions(facts_for(naming)) == [
        {"field": "systems", "value": "DragonLock", "where": "manual.txt", "confidence": "high"}
    ]
    assert bundle_service._systems_suggestions(facts_for(silent)) == []
