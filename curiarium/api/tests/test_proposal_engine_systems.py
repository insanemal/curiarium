"""The SYSTEM evidence a library's vocabulary lets the engine mine (`Mf-e2ro`).

The engine proposes a system only when the evidence it ALREADY walked STATES one
of THIS library's names or aliases: whole-token, in a document's text, in a
document's own filename, or in the candidate's directory name. Nothing new is
opened - every fixture here is a plain folder the existing walk measures - so
`DOC_READER_VERSION` does not move and these tests could not have needed a
re-peek.

The cases are the honest ones, in the order they matter:

* **a citation** - the PDF's page text names `Kestrel Grid`, and the fact carries
  WHERE (`manual.pdf p1`) and the band (`high`);
* **the alias fold** - `kestrelgrid` in a PDF is the same `Kestrel Grid` claim,
  because the operator's alias table folds it through `fold_name`;
* **SILENCE**, twice - a folder that mentions nothing, and a folder naming an
  UNDECLARED system (`Wayfarer`), both propose nothing. An invented system is
  worse than an absent one, because the operator would have to notice it;
* **a whole-token near-miss** - `Kestrel Gridded` and `Gloam Spanner` name nothing: the
  match is on word boundaries by construction, never a substring;
* **a conflict** - two documents at the same band naming two different systems is
  not a majority, so nothing is proposed and the disagreement is reported;
* **the confidence ladder** - a maker folder called `Kestrel Grid` (medium) never
  overrules a document that says `Gloam Span` (high);
* **the document NAME tier** - a file called `Gloam Span Terrain.txt` states the
  system as plainly as page text does, so it is `high` with the document as its
  `where`;
* **the entry-name tier** - a file or subdirectory name the walk already listed
  (`Kestrel Grid Col_01_B1.stl`) is `low`, and an archive's own filename
  (`Rookspire/Gloam Span - …zip`) is `low` too, so both populations propose at all;
* **`read_documents=False`** - still mines the folder name and opens nothing.

Then the versions: the two engine versions, the five curator pins and two reader
pins, and the three stamps that deliberately do NOT move. The vocabulary itself is
an ARGUMENT now (`Mf-im8f`): the engine ships no names, so the same bytes name a
system only when the caller hands its library in.

Fixtures are the ones `test_proposal_engine.py` and
`test_proposal_engine_matrix.py` establish: a temp folder, `write_models` for the
payload, and a hand-written uncompressed single-page PDF whose text `pypdf`
extracts. Plain `.txt` documents are used wherever the page extraction is not the
point, so a reader test does not become a PDF test.
"""

import zipfile
from pathlib import Path

import pytest

import bundle_service
import proposal_engine
import systems

# The pin of the DELIBERATELY unmoved reader surface, written out rather than
# imported so a silent edit reds this file too.
DOC_READER_STAMP = "7d34e9d5baaac1aba70e3a91dc8ebade7d95db7fa1c331dbf6a44829621df09d"

# The invented library these fixtures belong to. The engine ships NO systems
# (`Mf-im8f`), so every fixture here hands its vocabulary in explicitly; the two
# spellings of one system prove the operator's alias table is what folds them.
SYSTEM_LIBRARY = proposal_engine.LibraryVocabulary(
    systems={
        proposal_engine.fold_name("Kestrel Grid"): "Kestrel Grid",
        proposal_engine.fold_name("Gloam Span"): "Gloam Span",
        proposal_engine.fold_name("Mireglass Run"): "Mireglass Run",
    },
    aliases={
        proposal_engine.fold_name("Kestrelgrid"): proposal_engine.fold_name("Kestrel Grid"),
    },
)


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
    return proposal_engine.measure(str(folder), folder.name, library=SYSTEM_LIBRARY)


def claim(value: str, where: str, confidence: str = "high") -> dict:
    return {"value": value, "where": where, "confidence": confidence}


# --- the evidence, and where it came from ----------------------------------


def test_a_pdf_that_names_a_declared_system_proposes_it_with_its_citation(
    tmp_path: Path,
) -> None:
    """The page text names `Kestrel Grid`, so the fact carries the value, WHERE and band.

    The `where` is the reader's own `f"{rel} p{number}"` string - the same one every
    metadata suggestion uses - so the operator can open the page the claim came from.

    Mutation: drop the `_note_systems` call from `_pdf_suggestions`' page loop and
    this is the only test that reds, which is exactly the point of mining in the
    loop that was already running.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_pdf(folder / "manual.pdf", "Kestrel Grid compatible tiles\n")

    facts = facts_for(folder)

    assert facts.systems == [claim("Kestrel Grid", "manual.pdf p1")]
    assert facts.systems_unresolved == []


def test_an_alias_spelling_in_the_text_folds_to_the_canonical_name(tmp_path: Path) -> None:
    """`kestrelgrid` in a PDF is `Kestrel Grid`, because the alias table folds it.

    Mutation: match the raw text case-sensitively, or look up only the canonical
    keys without `library.aliases`, and the compact spelling proposes nothing while
    the write path would have folded it to `Kestrel Grid` - the engine and the writer
    would then disagree about one system, which is why both use `fold_name`.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_pdf(folder / "manual.pdf", "Works with kestrelgrid terrain\n")

    assert facts_for(folder).systems == [claim("Kestrel Grid", "manual.pdf p1")]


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
    """`Wayfarer` is a system in the world and not in THIS library, so nothing lands.

    The engine looks a term up in the operator's vocabulary and never guesses at a
    capitalised word, because a WRONG system claim is invisible to the operator - it
    looks like a fact - while a missing one is visible as a blank.

    Mutation: accept any capitalised word as a system and the guided panel offers a
    name `systems.canonicalise_systems` would store verbatim while this library never
    confirmed it.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_text(folder / "manual.txt", "Wayfarer compatible\n")

    assert facts_for(folder).systems == []


def test_a_whole_token_near_miss_names_nothing(tmp_path: Path) -> None:
    """`Kestrel Gridded` and `Gloam Spanner` are different words, so they are not terms.

    Mutation: replace the token match with a substring test (`term in text`) and both
    of these propose a system the text does not name - the classic invented fact, made
    by a one-line "simplification". The conflict assertion is load-bearing: a substring
    matcher claims two DIFFERENT systems at the same band, `_resolve_systems` calls
    that a conflict and proposes `[]`, so `facts.systems == []` alone stays green
    through the mutation and only an empty `systems_unresolved` proves the text named
    nothing.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_text(folder / "manual.txt", "Kestrel Gridded and Gloam Spanner are not systems\n")

    facts = facts_for(folder)

    assert facts.systems == []
    assert facts.systems_unresolved == []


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
    write_text(folder / "a.txt", "Kestrel Grid\n")
    write_text(folder / "b.txt", "Gloam Span\n")

    facts = facts_for(folder)

    assert facts.systems == []
    assert {entry["value"] for entry in facts.systems_unresolved} == {"Kestrel Grid", "Gloam Span"}


def test_a_document_outranks_the_folder_name_on_the_confidence_ladder(tmp_path: Path) -> None:
    """A maker folder called `Kestrel Grid` does not overrule a PDF that says `Gloam Span`.

    The candidate's own directory name is MEDIUM: a maker folder can carry the word
    without its contents being that system. A document's text is HIGH. Only the top
    band counts, so the document wins and the folder's word never reaches the fact.

    Mutation: ignore the band in `_resolve_systems` (take every distinct value, or
    prefer the folder because it is recorded last) and the review proposes the
    folder's word over the document's.
    """
    folder = tmp_path / "Kestrel Grid"
    write_models(folder, 2)
    write_text(folder / "manual.txt", "Gloam Span terrain\n")

    facts = facts_for(folder)

    assert facts.systems == [claim("Gloam Span", "manual.txt")]
    assert facts.systems_unresolved == []


def test_a_document_filename_naming_a_system_is_high_evidence(tmp_path: Path) -> None:
    """A file called `Gloam Span Terrain.txt` states the system as plainly as page text.

    The stem is mined as `high` with the document's rel path as its `where`, because
    the operator named the file - nothing on its page has to corroborate it.

    Mutation: mine only page text and every pack whose documents are named for their
    system (`Gloam Span Terrain.txt`, `Kestrel Grid Crag.pdf`) proposes nothing.
    """
    folder = tmp_path / "Kit"
    write_models(folder, 2)
    write_text(folder / "Gloam Span Terrain.txt", "unrelated text, no system on the page\n")

    assert facts_for(folder).systems == [claim("Gloam Span", "Gloam Span Terrain.txt")]


def test_an_entry_name_that_names_a_system_is_low_evidence(tmp_path: Path) -> None:
    """A pack's filenames can name the system even when no document does.

    `Rookspine 8/Modular Building Columns` is 32 files called `Kestrel Grid Col_*.stl`
    and no document at all, so before this tier it proposed nothing. The walk had
    already listed those names, so mining them opens nothing and costs one whole-token
    match; the band is `low` because most files merely live inside a system's folder.
    The resolver keeps the first by `where`, which is the alphabetically first name.

    Mutation: drop `_note_systems(entry.name, rel_file, ...)` from `measure()` and
    this folder proposes nothing again.
    """
    folder = tmp_path / "Modular Building Columns"
    write_bytes(folder / "Kestrel Grid Col_01_B1.stl", b"solid\n")
    write_bytes(folder / "Kestrel Grid Col_02a_A1.stl", b"solid\n")

    facts = facts_for(folder)

    assert facts.systems == [claim("Kestrel Grid", "Kestrel Grid Col_01_B1.stl", "low")]
    assert facts.systems_unresolved == []


def test_the_band_ladder_is_document_over_folder_over_entry_name(tmp_path: Path) -> None:
    """`high` > `medium` > `low`: folder beats entry name, and document beats folder.

    Both cases live in one test because the ladder only means something as an ORDER.
    First a folder called `Kestrel Grid` (medium) holding an `Gloam Span tile.stl` entry
    (low) - the folder outranks the file. Then the same folder name with a document
    that says `Mireglass Run` (high) - the document outranks the folder.

    Mutation: read the bands out of order in `_resolve_systems` (or ignore them) and
    the entry name or the folder name reaches the fact over the stronger band.
    """
    folder_wins = tmp_path / "Folder Wins" / "Kestrel Grid"
    write_bytes(folder_wins / "Gloam Span tile.stl", b"solid\n")
    document_wins = tmp_path / "Document Wins" / "Kestrel Grid"
    write_bytes(document_wins / "Gloam Span tile.stl", b"solid\n")
    write_text(document_wins / "manual.txt", "Mireglass Run terrain\n")

    medium = facts_for(folder_wins)
    high = facts_for(document_wins)

    assert medium.systems == [claim("Kestrel Grid", "Kestrel Grid", "medium")]
    assert medium.systems[0]["confidence"] == "medium"
    assert high.systems == [claim("Mireglass Run", "manual.txt")]
    assert high.systems[0]["confidence"] == "high"


def test_a_whole_token_near_miss_in_an_entry_name_names_nothing(tmp_path: Path) -> None:
    """`Kestrel Gridded_Part.stl` and `Gloam Spanner.zip` are not terms, at any tier.

    The entry-name tier uses the same whole-token matcher as every other band, so it
    cannot widen the vocabulary: a file whose name merely CONTAINS a system's letters
    still names nothing.

    Mutation: match entry names as substrings and every `Kestrel Gridded_*` file in the
    library acquires a catalogue claim nobody stated. The `systems_unresolved`
    assertion is load-bearing rather than decoration: a substring matcher claims TWO
    different systems at `low`, which `_resolve_systems` reports as a CONFLICT and
    resolves to `[]` - so `facts.systems == []` alone would stay green through that
    mutation, and only the empty conflict proves nothing was claimed at all.
    """
    folder = tmp_path / "Kit"
    write_bytes(folder / "Kestrel Gridded_Part.stl", b"solid\n")
    archive = folder / "Gloam Spanner.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("part.stl", b"solid\n")

    facts = facts_for(folder)

    assert facts.systems == []
    assert facts.systems_unresolved == []


def test_an_archive_filename_that_names_a_system_publishes_it_at_low(tmp_path: Path) -> None:
    """An `ArchiveFacts` row has no folder and no document, so its NAME is the evidence.

    `Rookspire/Gloam Span - Dwarven Watchtower.zip` is the archive population the library is
    dominated by: the name states the system, and the row proposes it at `low` - the
    same band an entry name gets, because a download is named for its product.

    Mutation: drop `_note_systems(facts.stem, ...)` from `measure_archive()` and every
    archive row in the library proposes nothing again.
    """
    path = tmp_path / "Gloam Span - Dwarven Watchtower.zip"
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("part.stl", b"solid\n")
    rel = "Rookspire/Gloam Span - Dwarven Watchtower.zip"

    facts = proposal_engine.measure_archive(str(path), rel, library=SYSTEM_LIBRARY)

    assert facts.systems == [claim("Gloam Span", rel, "low")]
    assert bundle_service._systems_suggestions(facts) == [
        {"field": "systems", "value": "Gloam Span", "where": rel, "confidence": "low"}
    ]


def test_an_archive_filename_with_no_system_publishes_nothing(tmp_path: Path) -> None:
    """Silence and the whole-token near-miss both stay silent at the archive tier.

    `Dwarven Watchtower.zip` names no system at all, and `Gloam Spanner.zip` only
    contains one - both propose nothing and the row's suggestion list is empty.

    Mutation: accept a substring as a term and `Gloam Spanner.zip` becomes `Gloam Span`.
    """
    silent = tmp_path / "Dwarven Watchtower.zip"
    with zipfile.ZipFile(silent, "w") as zf:
        zf.writestr("part.stl", b"solid\n")
    near_miss = tmp_path / "Gloam Spanner.zip"
    with zipfile.ZipFile(near_miss, "w") as zf:
        zf.writestr("part.stl", b"solid\n")

    for path, rel in ((silent, "Rookspire/Dwarven Watchtower.zip"),
                      (near_miss, "Rookspire/Gloam Spanner.zip")):
        facts = proposal_engine.measure_archive(str(path), rel, library=SYSTEM_LIBRARY)
        assert facts.systems == []
        assert bundle_service._systems_suggestions(facts) == []


def test_read_documents_false_still_mines_the_folder_name_and_opens_nothing(
    tmp_path: Path,
) -> None:
    """The groups-only door still answers the folder's own word, and reads no file.

    `read_documents=False` opens no document content, so `facts.documents` is empty and
    the only evidence left is the candidate's directory name - which is exactly what
    the fact reports, at `medium`. A document on disk naming `Gloam Span` is not read,
    so it cannot compete.

    Mutation: mine the document names from a fresh directory listing (or read the
    document to look for a system) and this door silently starts opening files the
    caller explicitly said not to open.
    """
    folder = tmp_path / "Kestrel Grid"
    write_models(folder, 2)
    write_text(folder / "manual.txt", "Gloam Span terrain\n")

    facts = proposal_engine.measure(
        str(folder), folder.name, read_documents=False, library=SYSTEM_LIBRARY
    )

    assert facts.documents == [], "the groups-only door opens no document content"
    assert facts.systems == [claim("Kestrel Grid", "Kestrel Grid", "medium")]


# --- the versions -----------------------------------------------------------


def test_the_versions_are_the_two_this_ticket_declares() -> None:
    """`Mf-10ov` moves `CURATOR_VERSION` to 7; the reader stays at 2.

    `DOC_READER_VERSION` stays 2 because NO document kind, page cap, extractor or
    size cap moved. `CURATOR_VERSION` goes to 7 because the hardcoded split-container
    folder name left the shipped placement tables (`PLACEMENT_SPLIT_CONTAINERS` is
    gone; the configured import area is a per-library value) and placement's split
    precedence/pile treatment changed with it, so every cached decision and every
    stored impact number is re-decided. The earlier published pins stay; this ticket
    adds a new key rather than rewriting them.
    """
    assert proposal_engine._versions_block() == {"curator": 7, "doc_reader": 2}


def test_the_curator_surface_is_pinned_under_version_seven() -> None:
    """A changed curator surface is only green under a NEW key, which IS the bump.

    The literal pins for 1-6 are written out so the history is a test, not a claim:
    a published surface is never rewritten, and the only green fix for a changed
    surface is a new key under a new version. `Mf-10ov`'s v7 pin moves because
    `PLACEMENT_SPLIT_CONTAINERS` left `placement_tables()` and `PLACEMENT_VERSION` -
    a key of this surface - went 4 -> 5; the only green fix for that is the new pin
    below while the v6 pin stays the published literal.
    """
    assert set(proposal_engine.CURATOR_SURFACE_PINS) == {1, 2, 3, 4, 5, 6, 7}
    assert proposal_engine.CURATOR_SURFACE_PINS[1] == (
        "a26d55dd1da9bdefadd8e2bbd2fb709d93f42273fe8a53ced0a66c49ee0370b7"
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[2] == (
        "946825d0cb17301c0e6dcaadba59cec4088de42a3649359caadc75f4d948036c"
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[3] == (
        "d189c169ac80a672306516ce14aac1a24245aa09afc865f340add42775b2203a"
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[4] == (
        "d189c169ac80a672306516ce14aac1a24245aa09afc865f340add42775b2203a"
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[5] == (
        "a6b1f1c62bc3c2ab899e43fdde58bfe67bbfbda988f0b3744aad73e74ab93d22"
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[6] == (
        "880130ce2c0c408f24d5f4dd3605107af9709381224aaabc59b91807cfac479d"
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[7] == (
        "b749b21ae21da6cb0665f51b2275d60e384f7b74cc4d94c6af45e47f3b6e4939"
    )
    assert proposal_engine.CURATOR_SURFACE_PINS[7] == proposal_engine.curator_surface_digest()


def test_the_band_ladder_is_the_ladder_and_is_digest_visible(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`SYSTEM_BANDS` IS the evidence ladder, and reordering it moves the digest.

    The ladder is the decision - a document never loses to a folder name - so a
    reordered ladder is a different proposal surface and must need a version, exactly
    like a re-spelled catalogue entry.

    Mutation: drop `surface["SYSTEM_BANDS"] = list(SYSTEM_BANDS)` from
    `curator_surface()` and a reordered ladder changes what the review proposes with no
    version and no red test.
    """
    assert proposal_engine.SYSTEM_BANDS == ("high", "medium", "low")
    before = proposal_engine.curator_surface_digest()

    monkeypatch.setattr(proposal_engine, "SYSTEM_BANDS", ("medium", "high", "low"))

    assert proposal_engine.curator_surface_digest() != before


def test_the_doc_reader_surface_is_pinned_under_version_two() -> None:
    """`Mf-s1e4` adds pin 2 beside the published pin 1.

    The literals are written out so the history is a test: pin 1 is the Mf-e2ro
    reader surface and is never rewritten, and pin 2 is the reader that learned the
    archive formats and their two new caps.
    """
    assert set(proposal_engine.DOC_READER_SURFACE_PINS) == {1, 2}
    assert proposal_engine.DOC_READER_SURFACE_PINS[1] == DOC_READER_STAMP
    assert proposal_engine.DOC_READER_SURFACE_PINS[2] == (
        "b834ba875baad843ad4315a287d2070584c41cedb239ccee29cf1cb9e6a4e478"
    )
    assert proposal_engine.doc_reader_surface_digest() == (
        proposal_engine.DOC_READER_SURFACE_PINS[2]
    )


def test_the_placement_stamp_moved_and_the_detect_stamp_did_not() -> None:
    """`Mf-10ov` removed the hardcoded split-container key from the PLACEMENT tables.

    `PLACEMENT_SPLIT_CONTAINERS` left `placement_tables()` (the configured import area
    is a per-library value now), so the placement stamp moves on purpose while the
    served detect rule set is untouched and its pin stays the published one.

    Mutation: fold a library name into `rule_set_tables()` "for discoverability" and
    every detect artefact in flight becomes incomparable to the ones before it.
    """
    assert proposal_engine.PLACEMENT_RULE_SET_STAMP == (
        "66516da19dab675bf81d4fe7e1deeefac07ba4ece1b437e4e59eb091ef45b915"
    )
    assert proposal_engine.RULE_SET_STAMP == (
        "426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b"
    )
    assert proposal_engine.PLACEMENT_VERSION == "5"


def test_the_library_vocabulary_is_a_live_decision_input() -> None:
    """A library's vocabulary decides; the ENGINE ships none (`Mf-im8f`).

    The old catalogue was a table in the wheel, so editing `systems.py` changed what
    every install proposed. Now the vocabulary is an ARGUMENT: `EMPTY_VOCABULARY`
    names nothing, and the same text names a system only when the caller hands its
    library in. That is the ticket's point, and the mutation is the old design -
    reintroduce a source-level table and the `EMPTY_VOCABULARY` assertion reds.

    Mutation: give the engine a default catalogue again and `_systems_in_text` names
    `Kestrel Grid` with no library, which is the one-library-in-the-wheel bug.
    """
    text = "Kestrel Grid compatible"

    assert proposal_engine._systems_in_text(text) == [], "a fresh install names nothing"
    assert proposal_engine.EMPTY_VOCABULARY.systems == {}
    assert proposal_engine.EMPTY_VOCABULARY.makers == {}
    assert proposal_engine._systems_in_text(text, SYSTEM_LIBRARY) == ["Kestrel Grid"]
    for deleted in ("MAKER_CANONICAL", "SYSTEM_NAMES", "SYSTEM_MAKER", "SYSTEM_TERMS"):
        assert not hasattr(proposal_engine, deleted), deleted
    assert systems.canonicalise_systems(["Kestrelgrid"]) == ["Kestrelgrid"], (
        "with no alias map the write path folds nothing"
    )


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
    write_text(naming / "manual.txt", "Kestrel Grid compatible\n")
    silent = tmp_path / "Plain Rocks"
    write_models(silent, 2)

    assert bundle_service._systems_suggestions(facts_for(naming)) == [
        {"field": "systems", "value": "Kestrel Grid", "where": "manual.txt", "confidence": "high"}
    ]
    assert bundle_service._systems_suggestions(facts_for(silent)) == []
