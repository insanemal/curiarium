#!/usr/bin/env python3
"""Measure a folder and propose what it should become. Writes nothing.

The engine behind `curiarium/scripts/propose_import.py`, and the half of that tool
the app is allowed to call. It walks a real storage tree and answers, per folder,
which interpretations the facts support ("one project", "one project per part
folder", "add these parts to an existing project"), each with the counts it would
produce, the reasons it is or is not recommended, and the arrangement it would
need. It also measures the FACTS a report renders: vendor metadata, provenance
candidates, hierarchical groups, archive twin verification and cover candidates.

APP-FREE, not stdlib-only. The engine uses `pypdf` (pure Python, no system
libraries) for PDF text and document info, so run it under the repo virtualenv
(`.venv/bin/python`, which installs `curiarium/api/requirements*.lock`). What it
must never do is import an app module - `fastapi`, `sqlalchemy`, a database or
settings/router module - because that is what lets the API process import it AND
a host run it in an offline tight loop against a live CephFS mount. The rule is
audited by `curiarium/api/tests/test_proposal_engine.py` rather than trusted.

Read-only in the strongest sense: no rename, no link, no unlink, no mkdir, no
write-file. It opens directories for reading, files to parse a README/vendor
document, and archives read-only to compare a payload. The one thing that can run
a subprocess is `propose()`, which asks git about a checkout via `git_state`. Since
Mf-1agz the report ENABLES that probe with a bounded `git_timeout` (5.0 s in the
report), which deliberately reverses Mf-yitm's `probe_git=False` default for a GET:
the owner-approved label corpus is 7/7 with probing and 6/7 without, and the
measured cost over the 175-row live population is +0.507 s. The bound is what keeps
one hung checkout from costing a request `GIT_TIMEOUT_SECONDS`. A proposal moves
nothing either way.

Nothing here prints. `validate()` returns plain data and the CLI shim renders it,
so the same scoring can be asserted in a test instead of scraped from stdout.

THE ENGINE VERSIONS ITSELF, independently of the application version (Mf-sfid).

`CURATOR_VERSION` is a small integer bumped whenever this engine's DECISIONS could
change: a rule, a threshold, a scoring weight, the option set, the ordering. An app
release that touches no rule bumps neither version.

`DOC_READER_VERSION` is a second, independent integer for the part that is expensive
to redo - WHAT IS READ: which document kinds are opened, PDF text extraction, the
`info.json`/HTML card keys, and any size cap that changes what is read. A placement
tweak does not move it.

A change to HOW A FACT IS DERIVED - `measure()`, twin verification, dominance,
provenance classification, a new fact field - is a `CURATOR_VERSION` bump, because
the decisions read that fact and therefore change; it is ALSO a `DOC_READER_VERSION`
bump when what is read changed with it. That is the third column of the bump policy
and the one people forget: the fact sheet is an input to a decision, not a cosmetic
layer. A reader bump re-peeks per ARCHIVE CAPABILITY rather than per row: a `.zip`
read by `zipfile` under version 1 is still read by `zipfile` under version 2, so only
the formats whose READING ABILITY changed (see `READER_UPGRADES`) are re-peeked, while
`freshness()`'s five keys stay intact so `STALE_READER` still fires row-wide for
re-DECISION.

THE FOUR CACHE TRIGGERS, with dominance made explicit. A cached result is valid
under `{path fingerprint, DOC_READER_VERSION, CURATOR_VERSION, RULE_SET_STAMP}`.
When more than one moves, the MOST SEVERE one decides what has to be redone: a path
fingerprint or a reader move means re-peek + re-decide (the bytes, or what we would
extract from them, changed); a curator or rule-set move means re-decide only (the
cached facts and the cached peeks are still true - the bytes did not change), so a
re-decision never re-reads a 160 GB `.7z`. A reader-cap edit moves
`PLACEMENT_RULE_SET_STAMP` AND `DOC_READER_VERSION` and does not move
`CURATOR_VERSION`; the coupling is in the safe direction, because a moved stamp can
only force MORE recomputation, never less.

`RULE_SET_STAMP` is, and remains, an INCOMPLETE digest of the detect decision
surface. It is NOT "the tables half of `CURATOR_VERSION`": `rule_set_tables()` also
holds the reader caps (`DOC_EXTS`, `PDF_MAX_PAGES`, `DOCS_MAX_PER_FOLDER`,
`TEXT_MAX_BYTES`...), so it straddles both halves - one table set, two questions.
That incompleteness is exactly why `CURATOR_VERSION` is not a re-spelling of it, and
why neither can be derived from the other.

The two versions appear in NO API-served payload: not in `rule_set()`, not in
`rule_set_tables()`, not in any `Bundle*Out`. They live in the placement artefact's
`versions` block and in the CLI header only, so a report can say "computed by
Curator N / reader M / rules <stamp>" and a cache row can carry all three.
`rule_set()` and `rule_set_tables()` are NOT mutated to carry them: five pinned
assertions and the OpenAPI fixture for `BundleRuleSetOut` name that payload's keys
exactly, and adding a version there is a served-contract change for a number no
client reads.

DELIBERATELY EXCLUDED from both digests, so a change to any of them needs no bump:
comments and formatting; dict insertion order and set iteration order (sorted at the
boundary, so the digest is a function of the tables and not of process memory); the
bounded-work constants (`TWIN_MAX_ENTRIES`, `PROVENANCE_MAX`, `GROUPS_MAX_DEPTH`,
`GROUPS_MAX_CHILDREN`, `GIT_MAX_TRACKED`, `GIT_MAX_UNTRACKED`,
`GIT_TIMEOUT_SECONDS`, `MAX_SCAN_ENTRIES` - the ones that appear in
`rule_set_tables()` are listed in `EXCLUDED_RULE_SET_KEYS`); `Bundle*Out` shapes and
rendering; `artifact_schema`; and THIRD-PARTY LIBRARY VERSIONS. A `pypdf` upgrade
that changes extraction is a HAND-BUMP of `DOC_READER_VERSION` recorded in
`requirements.lock`, never a hashed `pypdf.__version__`: hashing it would red on
every unrelated upgrade and teach people to bump blindly, which is the failure the
pin exists to prevent.
"""

import hashlib
import io
import json
import os
import re
import select
import shutil
import subprocess
import tarfile
import time
import zipfile
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import datetime, timezone
from functools import lru_cache
from typing import AbstractSet, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple
from urllib.parse import urlparse

import curator_areas
import extension_policy
import maker_signposts
import name_similarity

# --- library vocabulary and tunables: the engine's two ARGUMENTS -------------
#
# THE PRINCIPLE this module is built on, and the one rule a contributor must not
# break: GENERIC LANGUAGE KNOWLEDGE may live in code; LIBRARY-SPECIFIC FACTS never
# do. The engine knows how to LOOK - which token runs look like a company name,
# which suffixes are archives, which attribution phrases introduce a maker - and
# it does not know what THIS library holds. Which makers and which catalogue
# systems a library has is data its operator confirms, and that data arrives here
# as an ARGUMENT, exactly like `project_keys` always has.
#
# Two frozen value objects carry it, both app-free (stdlib only), so the API builds
# them from its own tables and the read-only CLI builds them from a `--vocabulary`
# file, and neither can teach the engine a name it was not told.
#
# What stays in CODE below, and why each is generic:
#
# * `MAKER_STOPWORDS` - English packaging words (`pack`, `supported`, `vol`), not a
#   claim about any library.
# * `SITE_FOLDERS` - the provider hostnames `_provider_for_host` already returns.
# * `SYSTEM_BANDS` - a three-step evidence ladder, not a system name.
# * `_MAKER_RANK` - the fixed strength order of the evidence kinds.
# * `PROVIDER_HOSTS` - the download sites themselves.
# * `_MENTION_ANCHOR` / `_MENTION_NOISE` / `_UNLISTED_GENERIC` - English attribution
#   phrasing and legal boilerplate (`made by`, `all rights reserved`).
# * `LICENCE_TABLE` - licence spellings, which are a fact about licences.
# * `maker_signposts` - the English SIGNPOST lexicon (`Mf-1j77`), a zero-import
#   sibling beside `extension_policy`: 'forge'/'studios'/'works' are English words
#   about what companies are called, not a claim about any library. The engine
#   imports it, and `maker_vocabulary()` takes it as a `signposts=` argument so a
#   library can add its own words (`Werkstatt`) without replacing the defaults. It
#   ranks and annotates only - never confirms, never invents a folder - and
#   `maker_vocabulary()` re-exports thin wrappers so the engine stays the one place
#   app code reads a maker rule from.
# * `name_similarity` - Jaro-Winkler, token overlap and the blocked pair walk, a
#   second zero-import sibling of `extension_policy`. It is ARITHMETIC over strings
#   `vocab_key` has already folded, so it carries no rule: the threshold test, the
#   prefix branch and the part-word veto stay here, beside the signpost lexicon that
#   supplies the veto's words. The engine re-exports thin wrappers for the same
#   reason it does for signposts - app code reads a rule from one module.


@dataclass(frozen=True)
class LibraryVocabulary:
    """What THIS library's operator has confirmed, as an argument to the engine.

    `makers` is folded key -> the operator's canonical display spelling, and it
    holds CONFIRMED makers only: a suggestion is not here, so it can never invent a
    folder. `aliases` is folded alias -> folded canonical key, so a second spelling
    the operator typed folds onto the same maker. `rejected` is folded keys the
    operator said no to - the engine filters them at the SOURCE, so a rejected name
    is not proposed again and does not even appear in `suggest()`.

    `systems` is folded key -> display spelling (a catalogue line this library
    recognises) and `system_makers` is folded system -> folded maker: the DEFAULT
    maker a system belongs to, always outranked by a document (see `row_maker`).

    The empty value is a FIRST INSTALL: no maker, no system, nothing from source.
    """

    makers: Mapping[str, str] = dataclass_field(default_factory=dict)
    aliases: Mapping[str, str] = dataclass_field(default_factory=dict)
    rejected: frozenset = frozenset()
    systems: Mapping[str, str] = dataclass_field(default_factory=dict)
    system_makers: Mapping[str, str] = dataclass_field(default_factory=dict)

    def maker_key(self, key: str) -> str:
        """The confirmed maker key a folded name resolves to, aliases included.

        An alias resolves to the key it points at, and a key that is already
        canonical resolves to itself. An unknown name resolves to itself and is
        then simply not in `makers`, which is what makes "not confirmed" a fact
        rather than an error.
        """
        return self.aliases.get(key, key) if key else key

    def maker_display(self, key: str) -> Optional[str]:
        """The operator's spelling for a confirmed maker key, or None."""
        resolved = self.maker_key(key)
        return self.makers.get(resolved) if resolved else None

    def system_key(self, key: str) -> Optional[str]:
        """The confirmed system key a folded name resolves to, or None."""
        resolved = self.aliases.get(key, key) if key else key
        return resolved if resolved in self.systems else None

    def system_terms(self) -> Dict[str, str]:
        """Every folded spelling that names a SYSTEM, mapped to the operator's spelling.

        The canonical keys and the aliases that point at one, in a single map: a
        document that says `Kestrel Grid` and a folder called `KestrelGrid` are the
        same system because the operator said so, and nothing else is a term.
        """
        terms: Dict[str, str] = {key: display for key, display in self.systems.items()}
        for alias, target in self.aliases.items():
            display = self.systems.get(target)
            if display is not None:
                terms[alias] = display
        return terms


# The first-install value: nothing confirmed, nothing rejected, no systems. Every
# keyword argument below defaults to it, so a caller that has not been taught a
# library's vocabulary gets the engine's generic behaviour and nothing else.
EMPTY_VOCABULARY = LibraryVocabulary()


@dataclass(frozen=True)
class PlacementTunables:
    """The five numbers and the import area the ONE library's operator may move.

    Thresholds tuned on one mount are DEFAULTS, not laws, so they are settings with
    evidence printed beside them and they reach the engine as arguments. `The
    engine never reads a settings row`: the caller builds this object.

    The first three decide WHERE a row goes, so a change to one is a re-DECIDE: no
    fact has to be re-derived and no archive re-peeked. `maker_pdf_pages` decides
    WHAT IS READ, so it rides the peek axis instead - raising it re-peeks (budgeted
    and resumable), which is the only way the number can ever have an effect.

    `container_min_children` is the fifth number and a THIRD kind of input
    (`Mf-y6hs`): it decides which folders the SUGGESTION QUEUE may propose as a
    container of drops - a drop being an immediate child folder holding a registered
    model somewhere in its subtree OR a registered managed archive sitting directly in
    the folder (`Mf-o55s`) - so it changes the next `suggest()`/rebuild and NOT a
    single placement decision. That is why it enters no stamp and no `revision()` -
    it is deliberately absent from `placement_tables()`, `rule_set_tables()`,
    `curator_surface()`, `doc_reader_surface()` and `_revision_payload()`, and the
    decide-time numbers stay at three.

    `import_area` is the SIXTH field and a per-library VALUE like the vocabulary,
    NOT a shipped rule or table: it names the folder the operator drops downloads in
    to triage later (`curator_areas.DEFAULT_IMPORT_AREA` when unset, `""` to disable
    the concept). It is carried in `vocabulary_service._revision_payload()` because
    a change to it re-decides cached rows, and it is deliberately absent from
    `placement_tables()`/`rule_set_tables()`.
    """

    min_siblings: int = 3
    creator_corroboration: int = 3
    dominance_threshold: float = 0.75
    maker_pdf_pages: int = 48
    # The measured default is 5, not the ticket's 8: the owner's own library holds a
    # folder with EXACTLY FIVE drops, so a floor of 8 cannot admit the case the rule
    # exists for. A drop is an immediate child folder holding a registered model
    # somewhere in its subtree, or a registered managed archive sitting directly in the
    # folder (`Mf-o55s`). The admit test is INCLUSIVE
    # (`child_count >= container_min_children`), so five drops admit at five.
    container_min_children: int = 5
    import_area: str = curator_areas.DEFAULT_IMPORT_AREA

    def effective(self) -> "PlacementTunables":
        """This object with every value forced into its legal range.

        A caller assembling the object from a settings row is one typo away from a
        zero floor, which would promote every name; clamping here means the engine
        cannot decide on an absurd number even if the door above it forgot to
        validate. The settings door validates as well, on write - this is the belt
        to that braces, not a replacement for it.

        `container_min_children` clamps at 2 rather than 1: one drop is one drop, and
        a floor of 1 would let every folder in the library be a container.
        """
        return PlacementTunables(
            min_siblings=max(1, int(self.min_siblings)),
            creator_corroboration=max(1, int(self.creator_corroboration)),
            dominance_threshold=min(0.99, max(0.01, float(self.dominance_threshold))),
            maker_pdf_pages=max(1, int(self.maker_pdf_pages)),
            container_min_children=max(2, int(self.container_min_children)),
            import_area=(self.import_area or "").strip(),
        )


# The defaults a fresh install decides with; the same numbers `config.py` ships.
DEFAULT_TUNABLES = PlacementTunables()

# --- the corpus vocabulary ------------------------------------------------
# Every suffix table below is a projection of `extension_policy`, which declares
# each known suffix ONCE (`Mf-4yp4`). The engine is no longer wider than the app:
# `MODEL_EXTS` is the same 15 suffixes `library_scan.MODEL_SUFFIXES` and the import
# door hold, because the door accepts every format this census calls a model now.
# What still differs is CAPABILITY, not membership: the app's viewer knows 5 of
# the 15 and its cover renderer 4. `extension_policy` imports nothing at all, so
# importing it here keeps this module APP-FREE (its docstring and
# `tests/test_proposal_engine.py` enforce that).
# OS metadata that ships inside downloaded archives. The import doors already
# refuse these (`zip_junk.py`); a proposal must not count them as content.
JUNK_NAMES = {"__macosx", ".ds_store", "thumbs.db", "desktop.ini", "$recycle.bin"}


def is_junk_path(name: str) -> bool:
    lowered = name.lower()
    if any(part in JUNK_NAMES or part.startswith("._") for part in lowered.split("/")):
        return True
    return os.path.basename(lowered) in JUNK_NAMES


MODEL_EXTS = set(extension_policy.MODEL_SUFFIXES)
IMAGE_EXTS = set(extension_policy.IMAGE_SUFFIXES)
# The model suffixes a browser can render as a preview when no image exists.
PREVIEW_EXTS = set(extension_policy.COVER_PREVIEW_SUFFIXES)
DOC_EXTS = {".pdf", ".txt", ".md", ".html", ".htm", ".rtf", ".doc", ".docx"}
# The archive suffixes are a PROJECTION of `extension_policy` now, like the three
# tables above: the vocabulary declares each archive once, with its driver and its
# ordered backends, and this is the membership half of that declaration. It must
# stay `['.7z', '.gz', '.rar', '.tar', '.tgz', '.zip']` because `sorted(ARCHIVE_EXTS)`
# is what enters `rule_set_tables()`, and that digest is pinned.
ARCHIVE_EXTS = set(extension_policy.ARCHIVE_SUFFIXES)

# App-owned directories are not content and are never proposed on.
APP_OWNED = {"thumbs", ".incoming", ".trash", "recovered", ".snapshots"}

# Names that read as a *part* of one product rather than a product of their own.
PART_NAME = re.compile(
    r"""^(?:
        \d+\s*[._)\-]            # 01. DRAWERS, 02_foo, 3) bar
      | wave\s*\d
      | \d+(?:st|nd|rd|th)\s+(?:wave|batch|pack|set)
      | (?:part|pt|set|edition|version|rev)\s*\d
      | (?:s|m|l|xl|xxl|2xl|3xl)(?:\u00b2)?\s*(?:famil|box|drawer|module|roof|base)
      | (?:core|legs?|rails?|accessor(?:y|ies)|fixes?|base|baseplate|module|roof|lid|box|drawer|bracket|cover|insert|tray|clip|mount|stand|plate)s?$
      | \d+
    )""",
    re.IGNORECASE | re.VERBOSE,
)

# A file that carries vendor/product metadata, and therefore a claim to be a
# product boundary of its own.
META_EXTS = {".json", ".txt", ".md", ".html", ".htm", ".pdf"}

# The subset of documents that claims a product. A vendor export keeps a README,
# a licence, print settings or an info.json beside its models; a part folder keeps
# at most a note ("Wizard_Dice_v5.4_fixes.txt"), which claims nothing.
# Deliberately NOT "instructions": a PDF manual lives INSIDE a product (Vault's
# `Vault Archive_…/Instructions Manual.pdf`), so counting it as a product claim would
# hide the wrapper and block the flattening proposal. A claim is a vendor export's
# README/LICENSE/info.json/print-settings, which ships beside models as its own unit.
PRODUCT_DOC = re.compile(
    r"(readme|licen[cs]e|print.?settings|manifest|metadata|info)", re.IGNORECASE
)


# A vendor product id inside a folder name: `... - 5414731`, `1234567_foo`. This is
# a claim that the folder names somebody's product, not a part of one.
VENDOR_ID = re.compile(r"(?:^|[\s_\-])(\d{5,})\b")

# A vendor product id of 6-8 digits in a FOLDER name: somebody ELSE's product.
# Precision, not recall: `VENDOR_ID` above matches 5+ digits because it asks the
# recall question ("is this a whole product"), while `foreign` asks only the
# precision question ("is this somebody else's thing"), so it keeps the 6-8 digit
# window the deleted detector's `COMPOUND_FOREIGN_ID` used. Ported by value.
COMPOUND_FOREIGN_ID = re.compile(r"(?:^|[-_ ])\d{6,8}(?:$|[-_ ])")


# A trailing download-site code: `Vault_USSA123123123`, `thing_ABC123456`. Only when
# the token is long and digit-heavy, so a real word ("_remix", "_v2") survives.
SITE_CODE = re.compile(r"[ _\-]([A-Za-z]{0,8}\s?\d{6,}|[A-Za-z0-9]{10,}\d)\s*$")


# Short all-caps tokens that are part of a product name, not a site/series code.
KEEP_TOKENS = {"LED", "USB", "PLA", "ABS", "PETG", "TPU", "ASA", "XL", "XXL", "XXXL",
               "LCD", "OLED", "CNC", "PWM", "RGB", "SLA", "FDM", "HDMI", "RJ45"}


# --- bounded reading ------------------------------------------------------
#
# Every fact below is read by a GET-shaped caller, so every read has a ceiling.
# The numbers are chosen from the live library, not from optimism:
#
# * `PDF_MAX_BYTES` is 64 MiB. The largest manual measured in `/path/to/library`
#   is `Vault/Vault Archive_18.11.2026/Instructions Manual_14.11.26.pdf` at
#   16.87 MB / 67 pages; a 64 MiB cap covers it with 3.8x headroom without letting
#   one hostile file pin a request.
# * `PDF_MAX_PAGES` is 4 because every attribution card puts its title, creator,
#   licence and links on page 1; stopping at 4 also bounds a 67-page manual.
# * `TEXT_MAX_BYTES` is 64 KiB - a vendor README is prose, not a payload.
# * `DOC_CHAR_CAP` bounds what one document contributes to a suggestion, so a
#   pathological line cannot grow the fact sheet without bound.
TEXT_MAX_BYTES = 64 * 1024
PDF_MAX_BYTES = 64 * 1024 * 1024
PDF_MAX_PAGES = 4
DOC_CHAR_CAP = 20_000
DOCS_MAX_PER_FOLDER = 32

# The one switch the before/after measurement flips. Read ONLY by `_collect_facts`
# (never by `_pdf_suggestions`), so both arms run the SAME code and the PDF gain is
# one flip rather than two codebases. A disabled PDF is recorded
# `skipped: "disabled"`, so the fact sheet never silently looks like it was absent.
PDF_DOCUMENTS_ENABLED = True

# Hierarchical groups are a report structure, not a full directory mirror. The
# depth and fan-out caps keep a genuinely enormous tree finite; a node that hits
# the child cap carries `truncated: True` so the report can say so rather than
# silently look complete.
GROUPS_MAX_DEPTH = 8
GROUPS_MAX_CHILDREN = 64

# Twin verification opens an archive read-only. A central directory is cheap,
# but a crafted archive could still be enormous, so both the archive size and
# the entry count are bounded and a bound that bites is reported, never ignored.
TWIN_MAX_BYTES = 16 * 1024 * 1024 * 1024
TWIN_MAX_ENTRIES = 50_000

# A cover is a pick plus a short ranked shortlist. The report never needs every
# image in a 794-model folder, only the best few and why they won.
COVER_MAX_CANDIDATES = 12

# Git output is bounded too: a checkout with a million tracked files must not
# turn a proposal into a memory test, and the four commands share one budget.
GIT_MAX_TRACKED = 5_000
GIT_MAX_UNTRACKED = 500
GIT_TIMEOUT_SECONDS = 120

# One archive cruft root, shared by the payload reader and the root finder, so
# the two can never disagree about what an archive's payload is.
MACOSX_ROOT = "__macosx"


# --- metadata vocabulary --------------------------------------------------
#
# The licence table is ported by VALUE from the detector this engine replaced. A
# known token maps to (display, URL); an unknown token keeps its own text and
# gets NO URL. A guessed licence link is a legal statement this engine is not
# entitled to make. That covers a token naming the licence FAMILY but no version;
# see the `cc` entry below.
_CREATIVE_COMMONS = "https://creativecommons.org/licenses/"
_CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/"
LICENCE_TABLE: Dict[str, Tuple[str, Optional[str]]] = {
    "cc_by": ("CC BY", f"{_CREATIVE_COMMONS}by/4.0/"),
    "cc_by_sa": ("CC BY-SA", f"{_CREATIVE_COMMONS}by-sa/4.0/"),
    "cc_by_nc": ("CC BY-NC", f"{_CREATIVE_COMMONS}by-nc/4.0/"),
    "cc_nc": ("CC BY-NC", f"{_CREATIVE_COMMONS}by-nc/4.0/"),
    "cc_by_nc_sa": ("CC BY-NC-SA", f"{_CREATIVE_COMMONS}by-nc-sa/4.0/"),
    "cc_nc_sa": ("CC BY-NC-SA", f"{_CREATIVE_COMMONS}by-nc-sa/4.0/"),
    "cc_by_nd": ("CC BY-ND", f"{_CREATIVE_COMMONS}by-nd/4.0/"),
    "cc_by_nc_nd": ("CC BY-NC-ND", f"{_CREATIVE_COMMONS}by-nc-nd/4.0/"),
    "cc_nc_nd": ("CC BY-NC-ND", f"{_CREATIVE_COMMONS}by-nc-nd/4.0/"),
    "cc0": ("CC0", _CC0_URL),
    "cc_zero": ("CC0", _CC0_URL),
    "public_domain": ("CC0", _CC0_URL),
    # A token that names the licence FAMILY but not a version gets a display and
    # deliberately NO url: `cc` is 41 rows of the reference library saying "some
    # Creative Commons licence", and linking .../by/4.0/ would assert a version
    # and a deed the uploader never stated.
    "cc": ("CC (version not given)", None),
    "cc_sa": ("CC BY-SA", f"{_CREATIVE_COMMONS}by-sa/4.0/"),
    "pd0": ("CC0", _CC0_URL),
    # Thingiverse's prose display names for the same deeds as the short tokens.
    "creative_commons_attribution": ("CC BY", f"{_CREATIVE_COMMONS}by/4.0/"),
    "creative_commons_attribution_share_alike": ("CC BY-SA", f"{_CREATIVE_COMMONS}by-sa/4.0/"),
    "creative_commons_attribution_non_commercial": ("CC BY-NC", f"{_CREATIVE_COMMONS}by-nc/4.0/"),
    "creative_commons_attribution_non_commercial_share_alike": ("CC BY-NC-SA", f"{_CREATIVE_COMMONS}by-nc-sa/4.0/"),
    "creative_commons_attribution_no_derivatives": ("CC BY-ND", f"{_CREATIVE_COMMONS}by-nd/4.0/"),
}
_TOKEN_SEPARATORS = re.compile(r"[\s\-]+")

# A CC licence URL the document itself states also names the licence; this map
# only translates a URL we already hold into the display the table would use.
_CC_URL_TOKENS = {
    "by": "cc_by", "by-sa": "cc_by_sa", "by-nc": "cc_by_nc",
    "by-nc-sa": "cc_by_nc_sa", "by-nd": "cc_by_nd",
    "by-nc-nd": "cc_by_nc_nd",
}

# Document-info values that are tool boilerplate, never a title. Refusing this
# short list is what keeps `Printables PDF` from being offered as a product name.
BOILERPLATE_TITLES = {
    "", "untitled", "printables pdf", "attribution_cards", "attribution cards",
    "attribution card", "microsoft word", "document1", "pdf",
}

# The Thingiverse marker grammar, ported from the detector this engine replaced: one scan for the
# creator and the licence token it writes. Each half is independent, so a README
# that mentions a licence but not the uploader must not invent an author.
README_MARKERS = re.compile(
    r"created\s+by\s+thingiverse\s+user\s+(?P<creator>[^,\n]+)"
    r"|licensed\s+under\s+(?P<licence>[^,\n;.]+)",
    re.IGNORECASE,
)
# `<title> by <creator> on Thingiverse: <url>` - greedy title so the LAST ` by `
# before the marker wins, and the url stops at whitespace.
LICENSE_LINE = re.compile(
    r"(?P<title>.+) by (?P<creator>.+?) on Thingiverse:\s*(?P<url>\S+)",
    re.IGNORECASE,
)
_TRAILING_JUNK = ",;."
_SENTENCE_BOUNDARY = re.compile(r"[.!?]\s+")
# The attribution-card shape the live library actually ships:
#   <title> by <creator>
#   ...
#   Licensed under:
#   <token>
_ATTRIBUTION_FIRST_LINE = re.compile(r"^(?P<title>.+?)\s+by\s+(?P<creator>.+)$")
_LICENSED_UNDER_LINE = re.compile(r"licensed\s+under\b", re.IGNORECASE)
_SUMMARY_LINE = re.compile(r"^summary\s*:?\s*$", re.IGNORECASE)

# Provider table. The engine owns its own copy because importing
# `import_resolvers`/`url_utils` would drag fastapi's world in; a test pins the
# two copies for the three providers `url_utils.source_key` understands.
PROVIDER_HOSTS = {
    "thingiverse": frozenset({"thingiverse.com", "www.thingiverse.com"}),
    "printables": frozenset({"printables.com", "www.printables.com"}),
    "myminifactory": frozenset({"myminifactory.com", "www.myminifactory.com"}),
}
PROVIDER_MODEL_ID = {
    "thingiverse": re.compile(r"thing:(\d+)|/things/(\d+)", re.IGNORECASE),
    "printables": re.compile(r"/model/(\d+)"),
    "myminifactory": re.compile(r"/object/(\d+)"),
    "makerworld": re.compile(r"/models/(\d+)"),
}
# A provider URL that is deliberately NOT a model: a creator profile, a social
# card, a collection. The live Printables cards carry `/social/<id>/about` beside
# the model link, and MyMiniFactory carries `/users/<name>`.
_NON_MODEL_PATH = re.compile(
    r"/(?:social|users?|collections?|about|search|tags?|gallery|profile|u)/"
    r"|/@[^/]+",
    re.IGNORECASE,
)
# A bare model path carrying only a query (`/model?categoryId=21`) is a listing,
# not a truncated model page: reject it rather than call it unresolved.
_BARE_MODEL_PATHS = frozenset({"/model", "/models", "/thing", "/things", "/object"})
PROVENANCE_MAX = 32
PROVENANCE_UNRESOLVED_MAX = 16
PROVENANCE_ALSO_IN_MAX = 8
# `https://…`, `www.…` and a bare provider host all occur in real cards; the
# scheme-less `www.thingiverse.com/thing:2738211` is a measured witness.
_URL_RE = re.compile(
    r"(?:https?://|www\.)[^\s<>\"'\]\)\[\}\,]+(?:\.[^\s<>\"'\]\)\[\}\,]+)*"
    r"|(?:thingiverse|printables|myminifactory|makerworld)\.com/[^\s<>\"'\]\)\[\}\,]+",
    re.IGNORECASE,
)


def product_title(name: str) -> str:
    """The product's name from a downloaded folder/archive name.

    The owner renamed `Vault_USSA l 20261123.zip` to `Vault` by hand. Downloads bolt
    a site/series code onto the real name, sometimes with a stray space - so strip
    date-like and code-like tails repeatedly, keeping short all-caps tokens that are
    part of product names (`LAMP_USB` stays).
    """
    stem = os.path.splitext(name)[0].strip()
    for _ in range(6):
        before = stem
        stem = SITE_CODE.sub("", stem).strip(" _-.")
        tail = re.search(r"[ _\-]([A-Z]{3,8})$", stem)
        if tail and tail.group(1) not in KEEP_TOKENS:
            stem = stem[: tail.start()].strip(" _-.")
        if stem == before:
            break
    return stem or os.path.splitext(name)[0]


def vendor_id(name: str) -> Optional[str]:
    match = VENDOR_ID.search(name)
    return match.group(1) if match else None


def _resolve_to_candidate(rel_path: str, candidate: str, toplevel: str) -> Optional[str]:
    """One repo-root-relative path, rebased onto the candidate folder.

    `ls-files` and `status` answer from the repository's top level, which is not
    the candidate when the operator pointed at a subdirectory of a checkout. A
    path that sits outside the candidate is not the candidate's content and is
    dropped; without this a nested row reads another folder's files.
    """
    path = (rel_path or "").replace(os.sep, "/").lstrip("/")
    if not path:
        return None
    if not toplevel:
        return path
    try:
        prefix = os.path.relpath(candidate, toplevel).replace(os.sep, "/")
    except (OSError, ValueError):
        return path
    if prefix in ("", "."):
        return path
    prefix = prefix.rstrip("/") + "/"
    if path == prefix.rstrip("/"):
        return None
    if not path.startswith(prefix):
        return None
    return path[len(prefix):]


def _porcelain_untracked(status: str) -> List[str]:
    """The untracked names in `git status --porcelain -z` output, NUL-delimited.

    `-z` is what makes a path with a space or a rename survive: the output is
    never quoted and a rename contributes both its old and new name as separate
    NUL records, so we can take the new one without a `->` parser.
    """
    out: List[str] = []
    tokens = status.split("\0")
    index = 0
    while index < len(tokens):
        token = tokens[index]
        index += 1
        if not token:
            continue
        status_code = token[:2]
        name = token[3:] if len(token) > 3 else ""
        if status_code[:1] in {"R", "C"}:
            # A rename/copy is two records: `XY <new>` then `<old>`. Drop the old.
            index += 1
        if status_code == "??" and name:
            out.append(name.rstrip("/"))
    return out


# A `git` that cannot run is an UNKNOWN boundary, never a licence to split. The
# cause is a phrase a note can quote verbatim, so the report and the tests agree.
GIT_NOT_AVAILABLE = "git is not available"
GIT_TIMED_OUT = "git timed out"
GIT_UNREADABLE = "unreadable"
UNKNOWN_BOUNDARY_NOTE = (
    "git checkout detected, but git could not read it ({cause}): "
    "its boundary is unknown, so this is offered as one project, never as a split"
)


def unknown_boundary_note(cause: str) -> str:
    """The sentence an operator reads when a checkout's boundary could not be read.

    A boundary that cannot be read is a fact about the OBSERVER, not about the
    folder: the only honest reading is "this is one project until someone can read
    the boundary". The sentence names the cause so a missing binary is visible in
    the row, not hidden behind a structural guess (Mf-ky16).
    """
    return UNKNOWN_BOUNDARY_NOTE.format(cause=cause)


def git_state(
    path: str, *, max_tracked: Optional[int] = None,
    max_untracked: Optional[int] = None,
    timeout: Optional[float] = None,
) -> Optional[dict]:
    """The repo's own declaration of what belongs to it, read without writing.

    `--no-optional-locks` + GIT_OPTIONAL_LOCKS=0 keep `status` from refreshing the
    index, so asking this question never writes to the working tree.

    `None` means EXACTLY "not a repo": either no `.git` at all, or git itself ran
    and refused with "not a git repository" (a fake or stale `.git` with nothing
    behind it). When `.git` is present but the probe cannot read the checkout -
    git is missing, cannot be executed, times out, or its output is unreadable -
    this returns the error shape with a non-empty `git_error`, never `None`. That
    distinction is the contract: an unreadable boundary is an UNKNOWN, and silence
    can never be mistaken for "nothing tracked here" and licence a structural
    split of a real checkout (Mf-ky16).

    `.git` may be a DIRECTORY (normal repo) or a FILE (linked worktree, submodule)
    - `os.path.exists` covers both deliberately. A detached HEAD is reported as
    `branch: None, detached: True` plus the short sha, never the literal string
    `HEAD` as a branch. The four commands share one wall-clock budget and every
    listing has a cap; a cap that bites sets `truncated: True`.
    """
    budget = GIT_TIMEOUT_SECONDS if timeout is None else timeout
    tracked_cap = GIT_MAX_TRACKED if max_tracked is None else max_tracked
    untracked_cap = GIT_MAX_UNTRACKED if max_untracked is None else max_untracked
    if not os.path.exists(os.path.join(path, ".git")):
        return None
    env = dict(os.environ, GIT_OPTIONAL_LOCKS="0")
    deadline = time.monotonic() + budget
    cause: Optional[str] = None
    refused = False

    def run(*args: str) -> Optional[str]:
        nonlocal cause, refused
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            # The shared budget is spent: the boundary is unknown, not empty.
            if cause is None:
                cause = GIT_TIMED_OUT
            return None
        try:
            import subprocess
            out = subprocess.run(
                ["git", "--no-optional-locks", "-C", path, *args],
                capture_output=True, text=True, timeout=remaining, env=env,
            )
        except subprocess.TimeoutExpired:
            # A subclass of SubprocessError, so it must be caught first.
            if cause is None:
                cause = GIT_TIMED_OUT
            return None
        except (OSError, subprocess.SubprocessError):
            # The binary is missing or cannot be executed; the checkout is real
            # but its boundary is unreadable from here.
            if cause is None:
                cause = GIT_NOT_AVAILABLE
            return None
        if out.returncode != 0:
            if "not a git repository" in (out.stderr or "").lower():
                refused = True
            elif cause is None:
                cause = GIT_UNREADABLE
            return None
        if out.stdout is None:
            if cause is None:
                cause = GIT_UNREADABLE
            return None
        return out.stdout

    def error_state() -> dict:
        return {
            "branch": None,
            "detached": False,
            "head": "",
            "sha": "",
            "toplevel": None,
            "truncated": False,
            "tracked": [],
            "untracked": [],
            "git_error": cause or GIT_UNREADABLE,
        }

    branch = (run("rev-parse", "--abbrev-ref", "HEAD") or "").strip()
    head = (run("log", "-1", "--format=%h %ci") or "").strip()
    toplevel = (run("rev-parse", "--show-toplevel") or "").strip()
    tracked_raw = run("ls-files")
    status = run("status", "--porcelain", "-z", "--untracked-files=normal")
    if tracked_raw is None or status is None:
        if refused and cause is None:
            return None
        return error_state()
    detached = branch in ("HEAD", "")
    sha = head.split()[0] if head else ""
    truncated = False
    tracked: List[str] = []
    for line in tracked_raw.splitlines():
        if not line:
            continue
        resolved = _resolve_to_candidate(line, path, toplevel)
        if resolved is None:
            continue
        if len(tracked) >= tracked_cap:
            truncated = True
            break
        tracked.append(resolved)
    untracked: List[str] = []
    for name in _porcelain_untracked(status):
        resolved = _resolve_to_candidate(name, path, toplevel)
        if resolved is None:
            continue
        if len(untracked) >= untracked_cap:
            truncated = True
            break
        untracked.append(resolved)
    return {
        "branch": None if detached else branch,
        "detached": detached,
        "head": head,
        "sha": sha,
        "toplevel": toplevel or None,
        "truncated": truncated,
        "tracked": tracked,
        "untracked": sorted(set(untracked), key=str.casefold),
        "git_error": None,
    }


class Entry:
    __slots__ = ("name", "ext", "size")

    def __init__(self, name: str, size: int):
        self.name = name
        self.ext = os.path.splitext(name)[1].lower()
        self.size = size


def read_dir(path: str) -> Tuple[List[Entry], List[str]]:
    """One directory's files and subdirectories. Read-only, skips hidden + app-owned."""
    files: List[Entry] = []
    dirs: List[str] = []
    try:
        with os.scandir(path) as it:
            for entry in it:
                try:
                    if entry.is_dir(follow_symlinks=False):
                        if entry.name.startswith(".") or entry.name in APP_OWNED:
                            continue
                        dirs.append(entry.name)
                    elif entry.is_file(follow_symlinks=False):
                        if entry.name.startswith("."):
                            continue
                        files.append(Entry(entry.name, entry.stat(follow_symlinks=False).st_size))
                except OSError:
                    continue
    except OSError:
        return [], []
    return files, sorted(dirs, key=str.casefold)


class Facts:
    """Everything measured about one candidate folder, in one walk."""

    def __init__(self, name: str, path: str, rel: str):
        self.name = name
        self.path = path
        self.rel = rel
        self.models = 0
        self.images = 0
        self.docs = 0
        self.others = 0
        self.archives = 0
        self.bytes = 0
        # Directory entries the walk actually visited: files plus subdirectories.
        self.entries = 0
        # True when the walk stopped at a caller's entry budget, so this census is
        # partial and must not be read as a total.
        self.truncated = False
        # relative dir -> model count, only for dirs that carry models
        self.model_dirs: Dict[str, int] = {}
        # relative dir -> metadata filenames found directly in it
        self.meta: Dict[str, List[str]] = {}
        # relative dir -> filenames whose STEM claims a product (README/LICENSE/
        # print-settings/info ...), including extension-less ones. Only the flag
        # predicates read it, so a full file listing is never retained.
        self.dir_product_docs: Dict[str, List[str]] = {}
        self.children: List[str] = []          # this folder's own subdirectory names
        self.child_models: Dict[str, int] = {}  # first path segment -> model count
        self.child_meta: Dict[str, List[str]] = {}  # first path segment -> meta files
        # --- the fact sheet the report renders (Mf-9h0v) ------------------
        # Every one of these is ADDITIVE: no fact below changes a score, a shape
        # or an `arrange` line. They describe the same walk the ranking already
        # measured, so a report can show provenance without a second walk.
        # field -> {"value", "where", "confidence"}; an absent field is ABSENT,
        # never a None-with-a-guess.
        self.metadata: Dict[str, dict] = {}
        self.provenance: dict = {
            "candidates": [], "unresolved": [], "confidence": "suggested",
        }
        # Hierarchical list of directory nodes that hold models somewhere below.
        self.groups: List[dict] = []
        self.twin: dict = {"verified": False, "pairs": [], "unverified": []}
        self.cover: dict = {"reason": "none", "chosen": None, "candidates": []}
        # What was read and what was skipped, so a cap hit is visible.
        self.documents: List[dict] = []
        # The catalogue systems the evidence STATES, one entry per resolved claim:
        # {"value", "where", "confidence"}. Empty is the normal answer, and the
        # only honest one when nothing named a declared system.
        self.systems: List[dict] = []
        # The conflict the evidence could not settle - two documents naming two
        # different systems at the same confidence. For the artefact/CLI only:
        # it is deliberately NOT on the wire, because a reviewer cannot act on
        # "the documents disagree" better than on silence.
        self.systems_unresolved: List[dict] = []
        # The PLACEMENT-ONLY archive harvest cache, or None. Never read by a
        # detect fact: `measure()` only stores the caller's own dict here so the
        # harvest reads the same seam the walk was measured through, which is what
        # makes "one cache per placement run" checkable instead of a global.
        self.archive_cache: Optional[dict] = None
        # Walk-local file records used to build `cover`; not part of the API.
        self._images: List[Tuple[str, int]] = []
        self._previews: List[Tuple[str, int]] = []
        # Declared-system claims mined from the ENTRIES the walk already listed - each
        # file name and each subdirectory name - at the LOW band (`Mf-e2ro`
        # fix-forward). Walk bookkeeping like `_images`/`_previews`, not a fact of its
        # own: `_collect_facts` folds these into the ONE `_resolve_systems` call.
        self._entry_system_claims: List[dict] = []

    # -- derived -----------------------------------------------------------
    @property
    def payload(self) -> int:
        return self.models + self.images + self.docs + self.archives

    @property
    def depth(self) -> int:
        if not self.model_dirs:
            return 0
        return max(0 if d == "." else d.count(os.sep) + 1 for d in self.model_dirs)

    @property
    def root_meta(self) -> List[str]:
        return self.meta.get(".", [])

    def meta_dirs(self) -> int:
        return sum(1 for files in self.meta.values() if files)

    def twin_archives(self) -> List[str]:
        """Archives whose stem matches a subdirectory: the extracted twin, not a product."""
        stems = {name.casefold() for name in self.children}
        out = []
        try:
            files, _ = read_dir(self.path)
        except OSError:
            return out
        for entry in files:
            if entry.ext in ARCHIVE_EXTS:
                stem = os.path.splitext(entry.name)[0].casefold()
                if stem in stems:
                    out.append(entry.name)
        return sorted(out)

    def top_children_with_models(self) -> List[Tuple[str, int]]:
        """Real sub-folders that carry models; `(root files)` stands in for depth 0."""
        return sorted(
            (((("(root files)" if k == "." else k)), v) for k, v in self.child_models.items() if v),
            key=lambda kv: (-kv[1], kv[0].casefold()),
        )

    def part_like_children(self) -> List[str]:
        return [name for name, _ in self.top_children_with_models() if PART_NAME.match(name)]

    def children_with_own_meta(self) -> List[str]:
        """Top folders carrying their own metadata: each claims to be a product.

        A vendor export keeps its README/LICENSE/JSON beside its models. A part
        folder of one product does not - Stagetop's nine parts carry no document
        at all, while endorphin's five ingredients each carry README + LICENSE.
        """
        return [
            name
            for name, _ in self.top_children_with_models()
            if any(
                os.path.splitext(f)[1].lower() in {".json", ".pdf", ".html", ".htm"}
                or PRODUCT_DOC.search(os.path.splitext(f)[0])
                for f in self.child_meta.get(name, [])
            )
        ]

    def children_with_vendor_id(self) -> List[str]:
        return [
            name
            for name, _ in self.top_children_with_models()
            if vendor_id(name)
        ]

    def dominance(self) -> float:
        tops = self.top_children_with_models()
        if not tops or not self.models:
            return 1.0
        return tops[0][1] / self.models


def measure(
    path: str,
    rel_prefix: str = "",
    *,
    max_entries: Optional[int] = None,
    read_documents: bool = True,
    archive_cache: Optional[dict] = None,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
) -> Facts:
    """Walk one candidate folder once and measure it.

    ``max_entries`` bounds the walk at the directory-entry level (files plus
    subdirectories): the app reads this walk inside a GET whose own walk is already
    bounded (``bundle_service.MAX_SCAN_ENTRIES``), so a second unbounded walk per row
    could cost far more than the report it feeds. A partial census must be
    detectable rather than silently reported as a total, so a walk that hits the
    budget sets ``Facts.truncated``. The check runs once per directory, so a walk
    may overshoot by one directory's listing - the bound is on how much of the tree
    gets classified, and a single listing is the smallest step there is. ``None`` -
    every CLI caller - leaves the walk unbounded, byte-identical to before the
    budget existed.

    ``read_documents`` is the groups-only door (Mf-9ooc). ``True`` - the default,
    and every caller before this flag existed - preserves today's behaviour byte
    for byte: ``_collect_facts`` opens each metadata document and reads its
    suggestions. ``False`` still runs the ONE bounded ``read_dir`` walk (which is
    what fills ``model_dirs``/``meta``/``dir_product_docs``) but opens no file
    content at all, so a reader that only needs the group tree - the project
    page's contents view - pays no document read. ``groups``, ``twin`` and ``cover``
    are built from the walk either way, so a groups-only walk answers the same
    groups and cannot change twin or cover.

    ``archive_cache`` is a PLACEMENT-ONLY seam (Mf-sfid): the caller's one cache dict
    is stored on ``facts.archive_cache`` so the archive document harvest and the walk
    share it. ``None`` - every caller outside ``placement_rows`` - stores nothing and
    measures byte-identically to before the argument existed. This function never
    reads an archive member: the harvest is a separate, lazy call, so a detect
    measurement cannot pay for placement's evidence.
    """
    facts = Facts(os.path.basename(path.rstrip(os.sep)) or path, path, rel_prefix)
    facts.archive_cache = archive_cache
    stack: List[Tuple[str, str]] = [(".", path)]
    while stack:
        rel_dir, absolute = stack.pop()
        files, dirs = read_dir(absolute)
        facts.entries += len(files) + len(dirs)
        if max_entries is not None and facts.entries > max_entries:
            facts.truncated = True
            break
        if rel_dir == ".":
            facts.children.extend(dirs)
        for entry in files:
            facts.bytes += entry.size
            ext = entry.ext
            rel_file = entry.name if rel_dir == "." else f"{rel_dir}/{entry.name}"
            if ext in ARCHIVE_EXTS:
                facts.archives += 1
            if ext in MODEL_EXTS:
                facts.models += 1
                facts.model_dirs[rel_dir] = facts.model_dirs.get(rel_dir, 0) + 1
                top = rel_dir.split(os.sep, 1)[0] if rel_dir != "." else "."
                facts.child_models[top] = facts.child_models.get(top, 0) + 1
                if ext in PREVIEW_EXTS:
                    facts._previews.append((rel_file, entry.size))
            elif ext in IMAGE_EXTS:
                facts.images += 1
                facts._images.append((rel_file, entry.size))
            elif ext in DOC_EXTS:
                facts.docs += 1
            else:
                facts.others += 1
            if ext in META_EXTS:
                facts.meta.setdefault(rel_dir, []).append(entry.name)
                top = rel_dir.split(os.sep, 1)[0] if rel_dir != "." else "."
                facts.child_meta.setdefault(top, []).append(entry.name)
            stem = os.path.splitext(entry.name)[0]
            if stem.casefold() in {"readme", "license", "licence"} or PRODUCT_DOC.search(stem):
                facts.dir_product_docs.setdefault(rel_dir, []).append(entry.name)
            # An entry NAME is a declared-system tier of its own: the walk has already
            # listed it, so this costs one whole-token match and opens nothing. LOW
            # band - a file called `System Name Col_01_B1.stl` states the system, but
            # most files merely live inside a system's folder, so an entry name never
            # outranks a document (high) or the candidate's own folder (medium).
            _note_systems(entry.name, rel_file, facts._entry_system_claims, library=library,
                          confidence="low")
        for name in dirs:
            rel_dir_name = name if rel_dir == "." else os.path.join(rel_dir, name)
            _note_systems(name, rel_dir_name, facts._entry_system_claims, confidence="low",
                          library=library)
            stack.append((rel_dir_name, os.path.join(absolute, name)))
    _collect_facts(facts, read_documents=read_documents, library=library)
    return facts


# --- the fact sheet: metadata, provenance, groups, twin, cover -------------
#
# Everything below is ADDITIVE evidence for a report. Nothing here feeds a score,
# a shape or a move: those are measured above and must stay byte-identical when a
# fact is added (the Mf-9h0v invariant).

_CONFIDENCE_RANK = {"high": 3, "medium": 2, "low": 1}


def _trim(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = value.strip().strip(_TRAILING_JUNK).strip()
    return cleaned or None


def _trim_to_last_sentence(value: Optional[str]) -> Optional[str]:
    """`value` from its last sentence boundary on; unchanged when there is none."""
    if not value:
        return value
    return _SENTENCE_BOUNDARY.split(value)[-1].strip() or None


def licence_from_token(token: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    """`(display, url)` for a known licence token; `(token, None)` otherwise.

    `token is None` stays `(None, None)`. An unknown token is echoed back
    unmodified and gets no URL: this function never invents a licence link.
    """
    if not token:
        return None, None
    normalised = _TOKEN_SEPARATORS.sub("_", token.strip().lower()).strip("_")
    known = LICENCE_TABLE.get(normalised)
    if known is not None:
        return known
    return token, None


def _licence_display_from_url(url: Optional[str]) -> Optional[str]:
    """The display a CC URL the document itself states implies, or None."""
    value = (url or "").strip()
    match = re.search(r"/licenses/([a-z\-]+)/([0-9.]+)", value, re.IGNORECASE)
    if match:
        token = _CC_URL_TOKENS.get(match.group(1).lower())
        if token:
            return f"{LICENCE_TABLE[token][0]} {match.group(2)}"
    if "publicdomain/zero" in value.lower():
        return "CC0"
    return None


def _set_licence(meta: dict, display: Optional[str], url: Optional[str],
                 where: str, confidence: str) -> None:
    """Record a licence the DOCUMENT states, with its URL only when the table knows
    one. A stronger suggestion replaces a weaker one; an equal one keeps the first."""
    if not display:
        return
    existing = meta.get("licence")
    if existing is not None and (
        _CONFIDENCE_RANK[existing["confidence"]] >= _CONFIDENCE_RANK[confidence]
    ):
        return
    meta["licence"] = {"value": display, "where": where, "confidence": confidence}
    if url:
        meta["licence_url"] = {"value": url, "where": where, "confidence": confidence}
    else:
        meta.pop("licence_url", None)


def _offer_licence(meta: dict, token: Optional[str], where: str, confidence: str) -> None:
    display, url = licence_from_token(token)
    _set_licence(meta, display, url, where, confidence)


def _offer(meta: dict, field: str, value: Optional[str], where: str,
           confidence: str) -> None:
    """One field suggestion. A stronger one wins; an equal one keeps the first."""
    if value is None:
        return
    text = " ".join(str(value).split()).strip()
    if not text:
        return
    if len(text) > DOC_CHAR_CAP:
        text = text[:DOC_CHAR_CAP]
    existing = meta.get(field)
    if existing is not None and (
        _CONFIDENCE_RANK[existing["confidence"]] >= _CONFIDENCE_RANK[confidence]
    ):
        return
    meta[field] = {"value": text, "where": where, "confidence": confidence}


def _provider_for_host(host: str) -> Optional[str]:
    host = (host or "").lower()
    for name, hosts in PROVIDER_HOSTS.items():
        if host in hosts:
            return name
    # Exact/subdomain only: `evil-makerworld.com` is not MakerWorld.
    if host == "makerworld.com" or host.endswith(".makerworld.com"):
        return "makerworld"
    return None


def _classify_url(raw: Optional[str]) -> Tuple[Optional[str], Optional[dict]]:
    """A provider URL as `("candidate", {...})`, `("unresolved", {...})` or None.

    A provider host with a model id is a candidate. A provider host with the model
    marker but no id is UNRESOLVED (a truncated extraction), never an invented id.
    A creator/social/collection page is not a model URL at all and is dropped.
    """
    text = (raw or "").strip().strip("<>\"'")
    text = text.rstrip(_TRAILING_JUNK).strip()
    if not text:
        return None, None
    normalised = text if "://" in text else f"https://{text}"
    try:
        parsed = urlparse(normalised)
    except ValueError:
        return None, None
    provider = _provider_for_host(parsed.hostname or "")
    if provider is None:
        return None, None
    path = parsed.path or ""
    if _NON_MODEL_PATH.search(path):
        return None, None
    if parsed.query and path.rstrip("/") in _BARE_MODEL_PATHS:
        return None, None
    match = PROVIDER_MODEL_ID[provider].search(path)
    subject_id = None
    if match:
        subject_id = next((group for group in match.groups() if group), None)
    if subject_id:
        return "candidate", {
            "url": normalised, "provider": provider, "subject_id": subject_id,
        }
    return "unresolved", {
        "text": text, "provider": provider,
        "reason": "provider URL without a model id (truncated?)",
    }


def _iter_urls(text: str) -> Iterable[str]:
    seen = set()
    for match in _URL_RE.finditer(text or ""):
        url = match.group(0).rstrip(".,;:!?'\")]}")
        if url and url not in seen:
            seen.add(url)
            yield url


# A provider PROFILE path: `myminifactory.com/users/<handle>/collection/...` or
# `printables.com/@<handle>`. `_NON_MODEL_PATH` refuses these as sites (correctly -
# a creator page is not a model), which is exactly why the handle they carry is
# recorded SEPARATELY: it is a maker witness, never a site.
_HANDLE_PATH = re.compile(r"/(?:users/|@)(?P<handle>[^/?#]+)", re.IGNORECASE)


def _handle_url(raw: Optional[str]) -> Optional[str]:
    """The normalised provider profile URL when `raw` is a maker handle page.

    Returns None for anything that is not a provider host with a `users/<handle>`
    or `/@<handle>` path, so a personal blog's `/users/` page never becomes a maker
    witness, and a provider's MODEL URL never reaches here at all (`_classify_url`
    already claimed it as a candidate).
    """
    text = (raw or "").strip().strip("<>\"'").rstrip(_TRAILING_JUNK).strip()
    if not text:
        return None
    normalised = text if "://" in text else f"https://{text}"
    try:
        parsed = urlparse(normalised)
    except ValueError:
        return None
    if _provider_for_host(parsed.hostname or "") is None:
        return None
    if not _HANDLE_PATH.search(parsed.path or ""):
        return None
    return normalised


def _note_alternative(existing: dict, where: str, confidence: str) -> None:
    """Record a second sighting of an already-known subject, bounded, without noise."""
    item = {"where": where, "confidence": confidence}
    if item == {"where": existing["where"], "confidence": existing["confidence"]}:
        return
    also = existing.setdefault("also_in", [])
    if item in also or len(also) >= PROVENANCE_ALSO_IN_MAX:
        return
    also.append(item)


def _offer_provenance(prov: dict, raw: Optional[str], where: str,
                      confidence: str) -> None:
    status, data = _classify_url(raw)
    if status == "candidate":
        for existing in prov["candidates"]:
            if (existing["provider"], existing["subject_id"]) == (
                data["provider"], data["subject_id"]
            ):
                # Keep the strongest sighting as the face of the candidate; ties
                # keep the first. A medium text link must never suppress the
                # model's own HIGH annotation from another document, so the
                # weaker location moves to `also_in` and stays visible.
                if _CONFIDENCE_RANK[confidence] > _CONFIDENCE_RANK[existing["confidence"]]:
                    previous_where = existing["where"]
                    previous_confidence = existing["confidence"]
                    existing["url"] = data["url"]
                    existing["where"] = where
                    existing["confidence"] = confidence
                    _note_alternative(existing, previous_where, previous_confidence)
                else:
                    _note_alternative(existing, where, confidence)
                return
        if len(prov["candidates"]) >= PROVENANCE_MAX:
            return
        prov["candidates"].append({
            "url": data["url"], "provider": data["provider"],
            "subject_id": data["subject_id"], "where": where,
            "confidence": confidence,
        })
    elif status == "unresolved":
        if any(item["text"] == data["text"] for item in prov["unresolved"]):
            return
        if len(prov["unresolved"]) >= PROVENANCE_UNRESOLVED_MAX:
            return
        prov["unresolved"].append({
            "text": data["text"], "where": where, "reason": data["reason"],
        })
    else:
        # `_classify_url` refuses a NON-MODEL provider path. One of those is worth
        # keeping: a creator/collection page names a MAKER HANDLE. Dropping it left
        # `FatesEnd` - stated nowhere but its MyMiniFactory profile URL - with no
        # evidence at all. Recorded under `unresolved` (not `candidates`), so no site
        # folder is ever proposed from it and the served provenance key-set is
        # unchanged; `maker_from_handle` is the only reader.
        handle_url = _handle_url(raw)
        if handle_url is None:
            return
        if any(item["text"] == handle_url for item in prov["unresolved"]):
            return
        if len(prov["unresolved"]) >= PROVENANCE_UNRESOLVED_MAX:
            return
        prov["unresolved"].append({
            "text": handle_url,
            "where": where,
            "reason": "provider profile/collection path (maker handle, not a site)",
        })


def _first_provider_url(text: str) -> Optional[str]:
    for url in _iter_urls(text):
        status, _data = _classify_url(url)
        if status == "candidate":
            return url
    return None


def _systems_in_text(text: str, library: LibraryVocabulary = EMPTY_VOCABULARY) -> List[str]:
    """Every system THIS LIBRARY declares, named WHOLE-TOKEN in `text`, sorted, unique.

    Token matching by construction, never a substring: the text is split into
    alphanumeric runs and a term must match a contiguous run of whole words, so a
    suffixed spelling names nothing. This is a lookup in the OPERATOR'S vocabulary,
    never a guess at a capitalised word and never a table in this module: an
    invented system is worse than no system, because the operator would have to
    notice it, and a system this library does not recognise is not this engine's to
    know. With `EMPTY_VOCABULARY` - a fresh install - nothing is a system.
    """
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    found = set()
    for term, canonical in library.system_terms().items():
        needle = term.split()
        if not needle or len(needle) > len(words):
            continue
        for start in range(len(words) - len(needle) + 1):
            if words[start:start + len(needle)] == needle:
                found.add(canonical)
                break
    return sorted(found)


def _note_systems(text: str, where: str, claims: Optional[List[dict]],
                  *, confidence: str,
                  library: LibraryVocabulary = EMPTY_VOCABULARY) -> None:
    """Record one claim per system this library declares that `text` names."""
    if claims is None:
        return
    for canonical in _systems_in_text(text, library):
        claims.append({"value": canonical, "where": where, "confidence": confidence})


# The evidence ladder for catalogue systems, highest first. The ORDER is the
# decision - a document never loses to a folder name, and a folder name never loses
# to an entry name - so it is part of `curator_surface()`: reordering it changes what
# the review PROPOSES and must move the digest.
SYSTEM_BANDS = ("high", "medium", "low")


def _resolve_systems(claims: List[dict]) -> Tuple[List[dict], List[dict]]:
    """The ONE system the evidence supports, or silence plus the conflict.

    Only the highest confidence band counts, and the ladder is `SYSTEM_BANDS`
    (three bands: document text/name `high`, folder name `medium`, entry name
    `low`). A document's text outranks the folder's name, so a maker folder called
    a system's folder name does not overrule a PDF that names a different one. Ties at the top
    band are a conflict - two documents naming two different systems is not a
    majority - and a conflict proposes NOTHING and is reported instead, because a
    wrong catalogue claim is invisible to the operator and an empty one is not.
    """
    if not claims:
        return [], []
    top: List[dict] = []
    for band in SYSTEM_BANDS:
        top = [claim for claim in claims if claim.get("confidence") == band]
        if top:
            break
    if not top:
        return [], []
    if len({claim.get("value") for claim in top}) > 1:
        return [], sorted(top, key=lambda claim: (claim.get("value") or "", claim.get("where") or ""))
    return [sorted(top, key=lambda claim: (claim.get("where") or "", claim.get("value") or ""))[0]], []


def _parse_vendor_text(text: str, where: str, meta: dict, prov: dict) -> None:
    """The vendor markers a text document or a PDF page can state.

    Strength is deliberate: the Thingiverse pair (`created by … user`, `licensed
    under …`) and the `<title> by <creator> on Thingiverse: <url>` line are explicit
    machine markers and HIGH; an attribution card's first line, a `Licensed under:`
    next line and a Summary block are heuristics and MEDIUM. A licence is only ever
    what the text says - never invented, and never given a URL the table cannot back.
    """
    body = (text or "")[:DOC_CHAR_CAP]
    if not body:
        return
    # A maker HANDLE beside the maker's name (`<maker> ... @aHandle`) is the
    # strongest ownership statement a document makes, and it is mined from the text
    # this function already holds - no second read, which is why the reader's own
    # version does not move for it (Mf-994l, the `_note_systems` precedent).
    _note_handle(body, where, meta)
    for match in README_MARKERS.finditer(body):
        if match.group("creator"):
            _offer(meta, "creator", _trim(match.group("creator")), where, "high")
        token = _trim(match.group("licence"))
        if token and token.casefold() not in {"a", "an", "the", ":", "-"}:
            _offer_licence(meta, token, where, "high")

    license_line = LICENSE_LINE.search(body)
    if license_line is not None:
        title = _trim_to_last_sentence(_trim(license_line.group("title")))
        creator = _trim(license_line.group("creator"))
        url = license_line.group("url").rstrip(").,")
        _offer(meta, "title", title, where, "high")
        _offer(meta, "creator", creator, where, "high")
        if url:
            _offer(meta, "source_url", url, where, "high")
            _offer_provenance(prov, url, where, "high")

    lines = [line.strip() for line in body.splitlines()]
    summary: List[str] = []
    for index, line in enumerate(lines):
        licensed = _LICENSED_UNDER_LINE.search(line)
        if licensed is not None:
            inline = line[licensed.end():].strip().lstrip(":").strip()
            if inline and inline.casefold() not in {"a", "an", "the"}:
                _offer_licence(meta, _trim(inline), where, "medium")
            else:
                for nxt in lines[index + 1:]:
                    if nxt:
                        _offer_licence(meta, _trim(nxt), where, "medium")
                        break
        if _SUMMARY_LINE.match(line) and not summary:
            for nxt in lines[index + 1:]:
                if not nxt:
                    break
                summary.append(nxt)

    first = next((line for line in lines if line), "")
    if license_line is None and first and " on Thingiverse:" not in first:
        attribution = _ATTRIBUTION_FIRST_LINE.match(first)
        if attribution:
            _offer(meta, "title", _trim(attribution.group("title")), where, "medium")
            _offer(meta, "creator", _trim(attribution.group("creator")), where, "medium")

    if summary:
        _offer(meta, "description", " ".join(summary), where, "medium")
    elif "description" not in meta and "readme" in os.path.basename(where).casefold():
        # Leading prose is a description only in a README. A `LICENSE.txt` whose
        # first line is "This thing was created by …" is not a summary, and a
        # licence token is not one either.
        marker_at = len(body)
        for marker in README_MARKERS.finditer(body):
            marker_at = min(marker_at, marker.start())
        leading = body[:marker_at].strip()
        # An attribution card's first line is `<title> by <creator>`, not prose;
        # treating it as a description would file the title as the summary.
        if 3 <= len(leading) <= 400 and not _ATTRIBUTION_FIRST_LINE.match(leading):
            _offer(meta, "description", leading, where, "medium")

    for url in _iter_urls(body):
        _offer_provenance(prov, url, where, "medium")
    if "source_url" not in meta:
        first_url = _first_provider_url(body)
        if first_url:
            _offer(meta, "source_url", first_url, where, "medium")


def _json_suggestions(text: str, where: str, meta: dict, prov: dict) -> int:
    """`info.json`: the one vendor document whose keys are machine markers (HIGH)."""
    try:
        data = json.loads(text)
    except (TypeError, ValueError) as error:
        raise ValueError("not JSON") from error
    if not isinstance(data, dict):
        raise ValueError("JSON is not an object")

    def pick(*keys: str) -> Optional[str]:
        for key in keys:
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                return value
        return None

    _offer(meta, "title", pick("title", "name"), where, "high")
    _offer(meta, "creator", pick("creator", "author", "designer"), where, "high")
    _offer_licence(meta, pick("license", "licence"), where, "high")
    url = pick("url", "source_url", "thingiverse_url")
    if url:
        _offer(meta, "source_url", url, where, "high")
        _offer_provenance(prov, url, where, "high")
    _offer(meta, "description", pick("description"), where, "high")
    return len(text)


def _html_suggestions(text: str, where: str, meta: dict, prov: dict) -> int:
    """A vendor `.html` card: og:title/author/licence-link are markers (HIGH)."""
    body = (text or "")[:DOC_CHAR_CAP]
    og_title = re.search(
        r"<meta[^>]+property=[\"']og:title[\"'][^>]*content=[\"']([^\"']*)",
        body, re.IGNORECASE,
    ) or re.search(
        r"<meta[^>]+content=[\"']([^\"']*)[\"'][^>]*property=[\"']og:title[\"']",
        body, re.IGNORECASE,
    )
    if og_title:
        _offer(meta, "title", og_title.group(1), where, "high")
    document_title = re.search(r"<title[^>]*>(.*?)</title>", body, re.IGNORECASE | re.DOTALL)
    if document_title:
        _offer(meta, "title", document_title.group(1), where, "medium")
    author = re.search(
        r"<meta[^>]+name=[\"']author[\"'][^>]*content=[\"']([^\"']*)",
        body, re.IGNORECASE,
    ) or re.search(
        r"<meta[^>]+content=[\"']([^\"']*)[\"'][^>]*name=[\"']author[\"']",
        body, re.IGNORECASE,
    )
    if author:
        _offer(meta, "creator", author.group(1), where, "high")
    licence_link = re.search(
        r"<link[^>]+rel=[\"']license[\"'][^>]*href=[\"']([^\"']+)",
        body, re.IGNORECASE,
    ) or re.search(
        r"<link[^>]+href=[\"']([^\"']+)[\"'][^>]*rel=[\"']license[\"']",
        body, re.IGNORECASE,
    )
    if licence_link:
        href = licence_link.group(1)
        _set_licence(meta, _licence_display_from_url(href), href, where, "high")
    # Markup is not prose: take the URLs, but never let a tag soup become a
    # description the way `_parse_vendor_text`'s leading-prose rule would.
    for url in _iter_urls(body):
        _offer_provenance(prov, url, where, "medium")
    if "source_url" not in meta:
        first_url = _first_provider_url(body)
        if first_url:
            _offer(meta, "source_url", first_url, where, "medium")
    return len(body)


def _pdf_suggestions(path: str, rel: str, meta: dict, prov: dict, *,
                     max_pages: Optional[int] = None,
                     stream: Optional[io.BytesIO] = None,
                     texts: Optional[List[str]] = None,
                     system_claims: Optional[List[dict]] = None,
                     library: LibraryVocabulary = EMPTY_VOCABULARY) -> int:
    """A PDF's document info, text and link annotations. Untrusted input, bounded.

    `PDF_MAX_PAGES` is 4 because every attribution card keeps its facts on page 1;
    a 67-page manual is still read only at its head. A parse failure is raised to
    the caller, which records the document as `unreadable` - never a crash.

    `max_pages` overrides that cap for ONE caller: the placement document harvest
    reads archive members with `PLACEMENT_MAKER_PDF_PAGES` (48), because a maker
    line sits on page 6 of a 6-page instruction sheet and a 4-page cap saw it in
    only 20 of 48 live cases. It defaults to None, which reads `PDF_MAX_PAGES` at
    call time exactly as before, so every existing call site is unchanged.

    `stream` replaces the file path with an in-memory bytes stream, because an
    archive member must be parsed WITHOUT being extracted to disk. `texts`, when
    given, collects each page's text so the caller can look for a maker mention in
    the same pass rather than re-parsing the document.

    `system_claims`, when given, collects one claim per declared catalogue system
    the page text names (`Mf-e2ro`). It is mined from the text this reader ALREADY
    extracts, inside the page loop that was already running (there is no second
    parse and no extra read), which is why `DOC_READER_VERSION` does not move for
    it: what is read is unchanged.

    Mutation: read `PLACEMENT_MAKER_PDF_PAGES` unconditionally and `measure()`'s
    document read widens for every row, moving the detect stamp.
    """
    from pypdf import PdfReader

    reader = PdfReader(stream if stream is not None else path)
    limit = PDF_MAX_PAGES if max_pages is None else max_pages
    chars = 0
    info = getattr(reader, "metadata", None)
    if info is not None:
        title = getattr(info, "title", None)
        author = getattr(info, "author", None)
        if title and str(title).strip().casefold() not in BOILERPLATE_TITLES:
            _offer(meta, "title", str(title), f"{rel} info", "low")
        if author and str(author).strip():
            _offer(meta, "creator", str(author), f"{rel} info", "high")
    pages = list(reader.pages)[:limit]
    for number, page in enumerate(pages, start=1):
        where = f"{rel} p{number}"
        try:
            text = page.extract_text() or ""
        except Exception:
            text = ""
        if text:
            chars += len(text)
            if texts is not None:
                texts.append(text)
            _parse_vendor_text(text, where, meta, prov)
            _note_systems(text, where, system_claims, confidence="high", library=library)
        try:
            annotations = page.get("/Annots")
        except Exception:
            annotations = None
        for reference in annotations or []:
            try:
                obj = reference.get_object()
                action = obj.get("/A")
                uri = action.get("/URI") if action is not None else None
            except Exception:
                continue
            if not uri:
                continue
            uri_text = str(uri)
            where_annot = f"{rel} annotations p{number}"
            _offer_provenance(prov, uri_text, where_annot, "high")
            status, data = _classify_url(uri_text)
            if status == "candidate":
                # HIGH, and it may replace a text-derived medium: the annotation
                # is the model's own link, the text is often a related-model link.
                _offer(meta, "source_url", data["url"], where_annot, "high")
    return chars


def _document_kind(ext: str) -> Optional[str]:
    if ext == ".pdf":
        return "pdf"
    if ext == ".json":
        return "json"
    if ext in {".html", ".htm"}:
        return "html"
    if ext in {".txt", ".md"}:
        return "text"
    return None


def _read_text_suggestions(abs_path: str, rel: str, kind: str,
                           meta: dict, prov: dict,
                           system_claims: Optional[List[dict]] = None,
                           library: LibraryVocabulary = EMPTY_VOCABULARY) -> int:
    """One text document's claims, mined from the buffer the reader already holds.

    `system_claims` collects the declared catalogue systems the SAME text buffer
    names, once, before the kind-specific parser runs (`Mf-e2ro`). It is mined here
    rather than inside `_json_suggestions`/`_html_suggestions`/`_parse_vendor_text`
    so all three document kinds share one sink and no reader grows a second
    purpose; nothing new is opened, so `DOC_READER_VERSION` does not move.
    """
    with open(abs_path, "r", encoding="utf-8", errors="replace") as handle:
        text = handle.read(TEXT_MAX_BYTES)
    text = text[:DOC_CHAR_CAP]
    _note_systems(text, rel, system_claims, confidence="high", library=library)
    if kind == "json":
        return _json_suggestions(text, rel, meta, prov)
    if kind == "html":
        return _html_suggestions(text, rel, meta, prov)
    _parse_vendor_text(text, rel, meta, prov)
    return len(text)


def _collect_facts(facts: Facts, *, read_documents: bool = True,
                   library: LibraryVocabulary = EMPTY_VOCABULARY) -> None:
    """Read the folder's documents in a deterministic order and build every fact.

    Reading order is `(depth, path casefolded)`: root documents first, then the
    shallowest, so two runs over the same tree give one answer. A document over its
    cap is recorded as skipped rather than dropped, and a parse failure is a
    DOCUMENT (`skipped: "unreadable"`), never an exception out of `measure`.

    ``read_documents=False`` skips the document loop entirely (Mf-9ooc): no file
    content is opened and ``facts.documents`` stays empty. The three builders below
    run either way, because they read the ``read_dir`` walk's own bookkeeping -
    ``model_dirs``, ``meta``, ``dir_product_docs`` - and never a document's bytes.

    The systems evidence (`Mf-e2ro`) is mined from text the walk ALREADY has - the
    page text `_pdf_suggestions` extracts, the buffer `_read_text_suggestions`
    holds, the document names in `facts.documents`, the candidate's own folder name,
    and the file and subdirectory names the walk already listed (at `low`, in the
    fix-forward) - so nothing new is opened and `DOC_READER_VERSION` does not move.
    """
    claims: List[dict] = []
    if read_documents:
        candidates: List[Tuple[int, str, str]] = []
        for rel_dir, names in facts.meta.items():
            for name in names:
                rel = name if rel_dir == "." else f"{rel_dir}/{name}"
                candidates.append((rel.count("/"), rel.casefold(), rel))
        candidates.sort()
        read_so_far = 0
        for _depth, _folded, rel in candidates:
            abs_path = os.path.join(facts.path, rel)
            kind = _document_kind(os.path.splitext(rel)[1].lower())
            if kind is None:
                continue
            try:
                size = os.path.getsize(abs_path)
            except OSError:
                size = 0
            record = {"path": rel, "kind": kind, "bytes": size,
                      "read": False, "skipped": None, "chars": 0}
            if kind == "pdf" and not PDF_DOCUMENTS_ENABLED:
                record["skipped"] = "disabled"
                facts.documents.append(record)
                continue
            limit = PDF_MAX_BYTES if kind == "pdf" else TEXT_MAX_BYTES
            if size > limit:
                record["skipped"] = "too-large"
                facts.documents.append(record)
                continue
            if read_so_far >= DOCS_MAX_PER_FOLDER:
                record["skipped"] = "cap"
                facts.documents.append(record)
                continue
            read_so_far += 1
            try:
                if kind == "pdf":
                    chars = _pdf_suggestions(
                        abs_path, rel, facts.metadata, facts.provenance,
                        system_claims=claims, library=library,
                    )
                else:
                    chars = _read_text_suggestions(
                        abs_path, rel, kind, facts.metadata, facts.provenance,
                        system_claims=claims, library=library,
                    )
            except Exception:
                record["skipped"] = "unreadable"
                facts.documents.append(record)
                continue
            record["read"] = True
            record["chars"] = chars
            facts.documents.append(record)

    # The evidence ladder is three tiers, and the band is what makes them
    # comparable: document text or a document's own name is HIGH (a file called
    # `System - Crag.pdf` states it as plainly as page text), the candidate's own
    # directory name is MEDIUM (a maker folder can carry the word without the
    # contents being that system), and an ENTRY name - a file or subdirectory the walk
    # listed, at `Mf-e2ro`'s fix-forward - is LOW (a pack's filenames can name the
    # system, but plenty of files merely live inside one). All of it runs AFTER the
    # document loop (so `read_documents=False` still mines the names it does have)
    # and BEFORE the builders, so `facts.systems` is settled once.
    for record in facts.documents:
        stem = os.path.splitext(os.path.basename(record["path"]))[0]
        _note_systems(stem, record["path"], claims, confidence="high", library=library)
    _note_systems(facts.name, facts.name, claims, confidence="medium", library=library)
    # The LOW tier is the walk's own listing; `_resolve_systems` picks the highest band
    # PRESENT, so these can never outrank the two above.
    claims.extend(facts._entry_system_claims)
    facts.systems, facts.systems_unresolved = _resolve_systems(claims)

    facts.groups = _build_groups(facts)
    facts.twin = _build_twin(facts)
    facts.cover = _build_cover(facts)


def _owns_product_doc(facts: Facts, rel_dir: str) -> bool:
    """Whether a directory's OWN root holds a product document.

    The same predicate `children_with_own_meta` uses, applied at any depth: a JSON/
    PDF/HTML document or a README/LICENCE/print-settings/info stem sitting DIRECTLY
    in the directory. A document one level deeper is payload, not a claim.
    """
    for name in facts.meta.get(rel_dir, []):
        stem, ext = os.path.splitext(name)
        if ext.lower() in {".json", ".pdf", ".html", ".htm"} or PRODUCT_DOC.search(stem):
            return True
    # Extension-less vendor documents (`README`, `LICENSE`) never reach `meta`.
    return bool(facts.dir_product_docs.get(rel_dir))


def _owns_readme_stem(facts: Facts, rel_dir: str) -> bool:
    for name in facts.dir_product_docs.get(rel_dir, []):
        if os.path.splitext(name)[0].casefold() in {"readme", "license", "licence"}:
            return True
    return False


def _build_groups(facts: Facts) -> List[dict]:
    """The hierarchical groups a report renders: directories that hold models below.

    `foreign` is the legacy R7 definition, preserved exactly: the name carries a
    compound vendor id of 6-8 digits (`COMPOUND_FOREIGN_ID`), or the group's OWN
    root (exactly one level down) holds a README/LICENSE/LICENCE stem.
    `separable` is not "is a product" but "could stand as its own project": its
    own root carries a product document (or its name carries a vendor id), and its
    name does not read as a part.

    The measured Vault tree (`/path/to/library/Vault/
    Vault Archive_18.11.2026/`) witnesses both flags:

      Instructions Manual_14.11.26.pdf      <- at the wrapper's own root
      01. DRAWERS/ -> 01. S Families/ -> {Facades, S3, S4, S5, S6, S7} -> parts
                   -> 02. M Families/ ... 07. Universal/
      02. SUSTAINERS/   03. MODIFICATIONS/

    `Vault Archive_18.11.2026` IS `separable: true` because the manual sits at its
    own root, so the wrapper could stand as its own project. `01. DRAWERS` and
    `01. S Families` are NOT separable: their names read as parts (the ordinal
    branch of `PART_NAME`) and neither owns a product document at its own root.
    A document in a child documents the child, not the parent.
    """
    direct: Dict[str, int] = {
        path: count for path, count in facts.model_dirs.items() if path != "."
    }
    if not direct:
        return []
    nodes = set()
    for path in direct:
        parts = path.split("/")
        for index in range(1, len(parts) + 1):
            nodes.add("/".join(parts[:index]))
    children_of: Dict[str, List[str]] = {}
    for path in nodes:
        parent = path.rsplit("/", 1)[0] if "/" in path else ""
        children_of.setdefault(parent, []).append(path)

    def subtree_models(path: str) -> int:
        return sum(
            count for key, count in direct.items()
            if key == path or key.startswith(path + "/")
        )

    def node(path: str, depth: int) -> dict:
        name = path.rsplit("/", 1)[-1]
        kids = sorted(
            children_of.get(path, []),
            key=lambda item: item.rsplit("/", 1)[-1].casefold(),
        )
        truncated = False
        if len(kids) > GROUPS_MAX_CHILDREN:
            kids = kids[:GROUPS_MAX_CHILDREN]
            truncated = True
        children: List[dict] = []
        if depth < GROUPS_MAX_DEPTH:
            children = [node(kid, depth + 1) for kid in kids]
        elif kids:
            # The depth cap bit: the node keeps its subtree count but not its
            # children, and says so.
            truncated = True
        record = {
            "name": name,
            "path": path,
            "models": subtree_models(path),
            "foreign": bool(
                COMPOUND_FOREIGN_ID.search(name)
                or _owns_readme_stem(facts, path)
            ),
            "separable": _group_separable(facts, path, name),
            "children": children,
        }
        if truncated:
            record["truncated"] = True
        return record

    roots = sorted(
        children_of.get("", []),
        key=lambda item: item.rsplit("/", 1)[-1].casefold(),
    )
    return [node(root, 1) for root in roots]


def _group_separable(facts: Facts, path: str, name: str) -> bool:
    # A part-shaped name is never a project boundary, whatever document it holds:
    # `01. DRAWERS` is a sub-assembly of the vault, not a product.
    if PART_NAME.match(name):
        return False
    return bool(vendor_id(name)) or _owns_product_doc(facts, path)


def _build_cover(facts: Facts) -> dict:
    """The report's cover preference, from disk: largest image, then model preview.

    Registered-ness is app state and stays out: this reports candidates and why,
    and the app decides what it can serve. Ties break by path so the pick is a
    function of the tree.
    """
    images = sorted(facts._images, key=lambda item: (-item[1], item[0].casefold()))
    previews = sorted(facts._previews, key=lambda item: (-item[1], item[0].casefold()))
    ranked = [
        {"path": path, "bytes": size, "reason": "largest-image"}
        for path, size in images
    ] + [
        {"path": path, "bytes": size, "reason": "model-preview"}
        for path, size in previews
    ]
    if images:
        reason = "largest-image"
    elif previews:
        reason = "model-preview"
    else:
        reason = "none"
    return {
        "reason": reason,
        "chosen": ranked[0] if ranked else None,
        "candidates": ranked[:COVER_MAX_CANDIDATES],
    }


def is_macosx_artifact(rel_path: str) -> bool:
    """Whether this entry is AppleDouble cruft rather than the archive's payload."""
    head = (rel_path or "").split("/", 1)[0]
    return head.casefold() == MACOSX_ROOT


def twin_key(name: str) -> str:
    """The identity a folder and its archive share: casefolded, one archive suffix off.

    THE one definition (Mf-1agz): the archive pairing in `bundle_service` and the
    twin verification below both read it, so a folder and its archive cannot be
    keyed two ways. Any declared archive suffix is stripped - longest first, so a
    `.tgz` is one suffix and not a `.gz` with a stray `t` - which is what makes a
    `.7z` twin pair with its folder exactly as a `.zip` does. A name that is not an
    archive keeps every character.
    """
    key = (name or "").strip().casefold()
    for suffix in sorted(ARCHIVE_EXTS, key=len, reverse=True):
        if key.endswith(suffix):
            return key[: -len(suffix)]
    return key


def common_entry_root(rel_paths: Iterable[str]) -> Optional[str]:
    """The one top-level directory every entry sits under, or None.

    AppleDouble cruft is ignored, entries are compared casefolded, and a loose entry
    at the top level (or two different first segments) means there is no single
    wrapper.

    THE one definition (Mf-1agz): the archive pairing in `bundle_service` reads it
    rather than keeping a second copy free to drift.
    """
    root: Optional[str] = None
    for rel_path in rel_paths:
        if is_macosx_artifact(rel_path):
            continue
        head, separator, _rest = (rel_path or "").partition("/")
        if not separator:
            return None
        if root is None:
            root = head
        elif head.casefold() != root.casefold():
            return None
    return root


def archive_payload_contained(archive_entries: Iterable[Tuple[str, int]],
                              folder_entries: Iterable[Tuple[str, int]],
                              entry_root: Optional[str] = None) -> bool:
    """Whether this archive's payload is contained in this directory's listing.

    THE one containment predicate, asked by both archive/directory pairing routes
    (the stem route and the named-entry-root route), so they cannot disagree about
    what an archive's payload is or about when it fits a folder. It judges two
    listings and a string; it never touches disk.

    Containment, not equality: a lived-in directory legitimately holds more than
    the archive that shipped it. Declared size is an archive HEADER field, so this
    decides pairing and is never an integrity claim. The skip is
    `is_macosx_artifact`, so an archive of cruft alone has verified nothing and is
    refused.

    ``entry_root`` given is the strict strip-and-compare: every payload entry's
    first segment must casefold-equal the root and the remainder plus its declared
    size must sit in the folder. An entry outside the root is ``False``, and there
    is deliberately no identity shortcut on this route - trying one would silently
    widen the rule that produced the root.

    ``entry_root is None`` is the stem route, where nobody named the wrapper: the
    wrapper decision is made ONCE for the whole archive, never per entry and never
    twice - identity first, else a single `common_entry_root` strip. Two strips are
    refused on purpose, because that would pair a wrapper's wrapper with anything
    nested one level deeper.
    """
    entries = [
        (str(path), int(size)) for path, size in archive_entries
        if not is_macosx_artifact(str(path))
    ]
    if not entries:
        return False
    folder = {(str(path).casefold(), int(size)) for path, size in folder_entries}
    if entry_root is not None:
        stripped = _payload_without_root(entries, entry_root)
        return stripped is not None and stripped <= folder
    if {(path.casefold(), size) for path, size in entries} <= folder:
        return True
    root = common_entry_root([path for path, _size in entries])
    if root is None:
        return False
    stripped = _payload_without_root(entries, root)
    return stripped is not None and stripped <= folder


def _payload_without_root(payload: Iterable[Tuple[str, int]],
                          entry_root: str) -> Optional[set]:
    """Every payload entry with ``entry_root``'s first segment split off, casefolded.

    ``None`` as soon as one entry sits outside the root. The first segment is split
    off rather than sliced by the length of a casefolded prefix: casefolding may
    change a string's length, and a slice would then cut the tail in the wrong place.
    """
    wanted = (entry_root or "").casefold()
    stripped = set()
    for path, size in payload:
        head, separator, rest = path.partition("/")
        if not separator or head.casefold() != wanted:
            return None
        stripped.add((rest.casefold(), size))
    return stripped


def _payload_contained(payload: Iterable[Tuple[str, int]],
                       folder: Iterable[Tuple[str, int]]) -> bool:
    """`archive_payload_contained` on the stem route: the twin's own call."""
    return archive_payload_contained(payload, folder)


def _folder_listing(directory: str, max_entries: int) -> Tuple[set, int, bool]:
    """A directory's files as `(casefolded rel, size)`, its model count, truncation."""
    listing: set = set()
    models = 0
    truncated = False
    stack: List[Tuple[str, str]] = [("", directory)]
    while stack:
        rel_dir, absolute = stack.pop()
        files, dirs = read_dir(absolute)
        for entry in files:
            if len(listing) >= max_entries:
                truncated = True
                continue
            rel = entry.name if not rel_dir else f"{rel_dir}/{entry.name}"
            listing.add((rel.casefold(), entry.size))
            if entry.ext in MODEL_EXTS:
                models += 1
        for name in dirs:
            stack.append((name if not rel_dir else f"{rel_dir}/{name}",
                          os.path.join(absolute, name)))
    return listing, models, truncated


def _zip_payload(path: str) -> Tuple[Optional[List[Tuple[str, int]]], Optional[str]]:
    """An archive's read-only payload, or `(None, reason)` when it cannot be read.

    One member list `(name, declared size)` through the extract seam
    (`open_archive_stream`), so the twin check reads a `.7z`, `.rar` or `.tar` twin
    exactly as it reads a `.zip` one. The suffix decides which backend, not whether
    there is a payload: a host with no reader for the format refuses it rather than
    pretending the archive is empty.
    """
    try:
        if os.path.getsize(path) > TWIN_MAX_BYTES:
            return None, f"archive larger than TWIN_MAX_BYTES ({TWIN_MAX_BYTES})"
        with open_archive_stream(path) as archive:
            infos = [info for info in archive.infolist() if not info.is_dir()]
            if len(infos) > TWIN_MAX_ENTRIES:
                return None, f"more than TWIN_MAX_ENTRIES ({TWIN_MAX_ENTRIES}) entries"
            payload = []
            for info in infos:
                name = info.filename.replace("\\", "/").lstrip("/")
                if not name or is_macosx_artifact(name):
                    continue
                payload.append((name, info.file_size))
        return payload, None
    except Exception:
        # `ArchiveReadError` from the seam, `BadZipFile` from the zip itself and
        # `OSError` from the filesystem all mean one thing to a twin check.
        return None, "archive could not be read"


def _verify_pair(archive_rel: str, folder_rel: str, archive_path: str,
                 folder_path: str) -> Tuple[dict, Optional[dict]]:
    """Compare one ARCHIVE against one folder; return (pair, unverified-or-None).

    Format-agnostic: the archive's payload comes from `_zip_payload`, which reads any
    declared archive suffix through the extract seam. The declared sizes are header
    fields, so this decides pairing and is never an integrity claim.
    """
    payload, problem = _zip_payload(archive_path)
    if payload is None:
        pair = {
            "archive": archive_rel, "folder": folder_rel,
            "models_in_archive": 0, "models_in_folder": 0,
            "confirmed": False, "reason": problem or "unreadable",
        }
        return pair, {"archive": archive_rel, "folder": folder_rel,
                      "reason": problem or "unreadable"}
    listing, folder_models, truncated = _folder_listing(folder_path, TWIN_MAX_ENTRIES)
    archive_models = sum(1 for name, _size in payload if os.path.splitext(name)[1].lower() in MODEL_EXTS)
    confirmed = _payload_contained(payload, listing)
    if truncated:
        return (
            {"archive": archive_rel, "folder": folder_rel,
             "models_in_archive": archive_models, "models_in_folder": folder_models,
             "confirmed": False, "reason": "folder listing hit TWIN_MAX_ENTRIES"},
            {"archive": archive_rel, "folder": folder_rel,
             "reason": "folder listing hit TWIN_MAX_ENTRIES"},
        )
    reason = (
        "payload is contained in the folder (casefolded path + declared size)"
        if confirmed else
        "payload differs from the folder listing"
    )
    pair = {
        "archive": archive_rel, "folder": folder_rel,
        "models_in_archive": archive_models, "models_in_folder": folder_models,
        "confirmed": confirmed, "reason": reason,
    }
    unverified = None if confirmed else {
        "archive": archive_rel, "folder": folder_rel, "reason": reason,
    }
    return pair, unverified


def _build_twin(facts: Facts) -> dict:
    """Archive/directory pairs the tree claims, verified by containment.

    Two candidate layouts, one predicate: a root archive whose stem matches a child
    directory (`Facts.twin_archives()`), and the case where the candidate IS the
    wrapper whose archive sits one level up (`_own_wrapper_archive`). Verified by
    opening the archive read-only and comparing its payload against the paired
    folder; the declared sizes are archive header fields, so this decides pairing and
    is never an integrity claim. The format is whatever the suffix declares, not
    `.zip` by assumption.
    """
    pairs: List[dict] = []
    unverified: List[dict] = []
    for archive in facts.twin_archives():
        stem = twin_key(archive)
        child = next(
            (name for name in facts.children if twin_key(name) == stem), None
        )
        if child is None:
            continue
        pair, failed = _verify_pair(
            archive, child,
            os.path.join(facts.path, archive),
            os.path.join(facts.path, child),
        )
        pairs.append(pair)
        if failed is not None:
            unverified.append(failed)
    own = _own_wrapper_archive(facts)
    if own is not None:
        pair, failed = _verify_pair(
            f"../{own}", ".",
            os.path.join(os.path.dirname(facts.path), own),
            facts.path,
        )
        pairs.append(pair)
        if failed is not None:
            unverified.append(failed)
    return {
        "verified": any(pair["confirmed"] for pair in pairs),
        "pairs": pairs,
        "unverified": unverified,
    }


# --- interpretations ------------------------------------------------------
#
# An interpretation is a NAMED outcome with a size and a consequence. The app
# should offer these as choices; this tool prints the ones the facts support,
# ranked, with the reason each is or is not recommended.

class Option:
    def __init__(self, shape: str, label: str, detail: str, consequence: str,
                 score: int, confidence: str = "low", note: Optional[str] = None):
        self.shape = shape
        self.label = label
        self.detail = detail
        self.consequence = consequence
        self.score = score
        # `high`/`medium`/`low` from the evidence that supports this reading. In
        # the guided flow medium and low only choose a DEFAULT; they never remove
        # an option.
        self.confidence = confidence
        # What the row must tell the operator when the option needs explaining.
        # Normally absent; today only the unreadable-boundary `one-project` carries
        # one, because its confidence is deliberately medium and the note is why
        # (Mf-ky16).
        self.note = note

    def as_dict(self) -> dict:
        return {
            "shape": self.shape,
            "label": self.label,
            "detail": self.detail,
            "consequence": self.consequence,
            "score": self.score,
            "confidence": self.confidence,
            "note": self.note,
        }


# --- the proposal weights --------------------------------------------------
#
# Every scoring literal `propose()` and `_assign_confidence()` read, captured BY
# VALUE so the engineering surface (and the `CURATOR_VERSION` digest) can see them.
# This is a PURE MOVE (Mf-sfid V-3a): no number changed, no branch changed, and
# `propose()` behaves byte for byte as it did when these were inline literals.
#
# Deliberately NOT an ordering surface: `options.sort(key=lambda o: (-o.score,
# o.shape))` is an EXPRESSION over two fields, not a table, so it stays inline. A
# declared surface that the code does not consult would be a lie a digest cannot
# catch.
#
# Mutation: add a scorer here and forget to read it - or read a literal beside it -
# and a scoring change becomes invisible in the curator digest, which is the whole
# point of the surface. The weights never enter `rule_set_tables()`: that would move
# the served detect stamp for a placement-era refactor.
PROPOSAL_WEIGHTS = {
    # The shapes a reader's own declaration outranks the score for.
    "git_project": 95,
    "add_to_project": 90,
    # `one-project`: the corpus says 153 of 158 measured folders are one product.
    "one_project_base": 40,
    "one_project_twin": 20,
    "one_project_part_like": 15,
    "one_project_depth": 10,
    "one_project_document": 10,
    "one_project_dominance": 5,
    "one_project_own_meta": -30,
    "one_project_own_meta_majority": -20,
    # A child that carries its own document contradicts "one product" only once
    # enough of them do: the majority arm needs this many, and the part arm's floor
    # is `max(part_floor, len(tops) // 2)`.
    "part_floor": 2,
    # The split arms.
    "split_base": 20,
    "split_own_meta": 30,
    "split_vendor_id": 15,
    "split_not_part_like": 10,
    "split_model_folders": 10,
    # Shapes for a folder with nothing in it.
    "archive_only": 60,
    "leave": 70,
    # The thresholds `_assign_confidence()` bands on.
    "dominant_twin_share": 0.9,
    "dominance_threshold": 0.75,
    "contested_margin": 15,
    # How far above every alternative the unreadable-boundary recommendation sits.
    "unknown_boundary_margin": 5,
}


def parse_document_kind(facts: Facts) -> Optional[str]:
    """What the folder's own metadata claims, if anything readable and small."""
    for name in facts.root_meta:
        ext = os.path.splitext(name)[1].lower()
        if ext not in {".json", ".txt", ".md"}:
            continue
        try:
            with open(os.path.join(facts.path, name), "r", encoding="utf-8", errors="replace") as fh:
                head = fh.read(4096)
        except OSError:
            continue
        lowered = head.lower()
        if "thingiverse" in lowered or "printables" in lowered or "myminifactory" in lowered:
            return f"vendor document ({name})"
        if "license" in lowered or "licence" in lowered:
            return f"licence document ({name})"
    return None


def propose(facts: Facts, project_keys: Sequence[str], *,
            probe_git: bool = True,
            git_timeout: Optional[float] = None,
            tunables: PlacementTunables = DEFAULT_TUNABLES) -> Tuple[List[Option], List[str], Optional[dict]]:
    """Every interpretation the facts support, ranked; plus the reasons.

    `probe_git=False` skips `git_state` entirely and reports no repo; the default is
    the CLI's own tight loop, where a checkout is worth asking about. `git_timeout`
    bounds that probe (Mf-1agz): `git_state` gives its whole four-command budget
    this many seconds, so the report - which reads inside a GET and probes git
    because the label corpus is 7/7 with probing and 6/7 without - pays at most
    that much for one hung checkout instead of `GIT_TIMEOUT_SECONDS`. `None` keeps
    `git_state`'s own default, so every CLI caller is unchanged.

    `tunables.dominance_threshold` replaces `PROPOSAL_WEIGHTS["dominance_threshold"]`
    for the two arms that band on it. It is the ONE threshold in this function a
    library may move: "one folder holds 75% of the models" is a default, and a library
    of forty files needs a different ratio. `PROPOSAL_WEIGHTS` keeps the shipped
    default so the surface digest still records what this build ships.
    """
    dominance_threshold = tunables.effective().dominance_threshold
    reasons: List[str] = []
    options: List[Option] = []
    tops = facts.top_children_with_models()
    twins = facts.twin_archives()
    part_like = facts.part_like_children()
    # A twin child is normally the parent's own payload (Vault: one extracted
    # archive holds 793 of 794 models). But a child that ships its OWN archive is a
    # product in its own right and keeps its metadata claim (endorphin: five
    # ingredients, each with README + LICENSE + a matching .zip). The share of the
    # parent's models is what tells them apart.
    twins_plain = {os.path.splitext(name)[0].casefold() for name in twins}
    # A child that IS the extracted twin of a sibling archive AND holds nearly all of
    # the parent's models is the parent's packaging, whatever documents sit inside it:
    # Vault's `Vault Archive_…/` keeps the manual, and the product is "Vault". Its own
    # documents say nothing about being a separate product.
    dominant_twins = {
        name for name, count in facts.top_children_with_models()
        if name.casefold() in twins_plain and facts.models
        and count / facts.models >= PROPOSAL_WEIGHTS["dominant_twin_share"]
    }
    own_meta = [
        name for name in facts.children_with_own_meta()
        if name not in dominant_twins
    ]
    doc = parse_document_kind(facts)

    repo = git_state(facts.path, timeout=git_timeout) if probe_git else None
    git_error = repo.get("git_error") if repo is not None else None
    if git_error:
        # Name the cause in the same sentence the row carries: the operator must see
        # that the boundary could not be read, not merely that something was skipped.
        reasons.append(unknown_boundary_note(git_error))
    if repo is not None and git_error is None:
        tracked_models = sum(
            1 for rel in repo["tracked"] if os.path.splitext(rel)[1].lower() in MODEL_EXTS
        )
        where = repo["branch"] or (f"detached at {repo.get('sha') or '?'}")
        if tracked_models:
            reasons.append(
                f"git checkout on {where} ({repo['head'].split()[0] if repo['head'] else '?'}): "
                f"{len(repo['tracked'])} tracked files ({tracked_models} models) belong to this project, "
                f"{len(repo['untracked'])} untracked entries are materials"
            )
            options.append(Option(
                "git-project",
                "one project (the repo's own content)",
                f"{len(repo['tracked'])} tracked files, {tracked_models} of them models; "
                f"{len(repo['untracked'])} untracked entries peel off",
                "the working tree declares the boundary: no guessing about what is a part",
                PROPOSAL_WEIGHTS["git_project"],
            ))
        else:
            # A checkout with no model in its tracked set would tell the operator to
            # import nothing. Record why it is not offered instead.
            reasons.append(
                f"git checkout on {where} tracked {len(repo['tracked'])} files but no model; "
                f"git-project is not offered because there is nothing to import"
            )

    inside = next((key for key in project_keys if facts.rel.startswith(key + "/")), None)
    if inside:
        reasons.append(f"sits inside the existing project key {inside!r}")
        options.append(Option(
            "add-to-project",
            f"add as parts to {inside!r}",
            f"{facts.models} models, {facts.docs} docs, {facts.archives} archives "
            f"under {len(tops)} folders",
            "extends the project the operator already owns; nothing is duplicated",
            PROPOSAL_WEIGHTS["add_to_project"],
        ))

    # One product. The corpus says this is the overwhelmingly common truth: 153 of
    # 158 folders measured are one product.
    one_score = PROPOSAL_WEIGHTS["one_project_base"]
    if twins:
        one_score += PROPOSAL_WEIGHTS["one_project_twin"]
        reasons.append(
            f"{len(twins)} archive(s) match an extracted folder by stem - provenance, not products"
        )
    if part_like and len(part_like) >= max(PROPOSAL_WEIGHTS["part_floor"], len(tops) // 2):
        one_score += PROPOSAL_WEIGHTS["one_project_part_like"]
        reasons.append(
            f"{len(part_like)} of {len(tops)} top folders read as parts ({', '.join(part_like[:4])})"
        )
    if facts.depth >= 2:
        one_score += PROPOSAL_WEIGHTS["one_project_depth"]
        reasons.append(f"models reach depth {facts.depth} - a hierarchy inside one product")
    if doc:
        one_score += PROPOSAL_WEIGHTS["one_project_document"]
        reasons.append(f"a {doc} at the root claims the folder as one product")
    if facts.dominance() >= dominance_threshold:
        one_score += PROPOSAL_WEIGHTS["one_project_dominance"]
        reasons.append(f"one folder holds {facts.dominance():.0%} of the models")
    # A child carrying its own product document CONTRADICTS "one product": the
    # folder is a collection. Endorphin proves it - five untracked ingredients,
    # each with README + LICENSE and two with a Thingiverse id in the name - against
    # Stagetop's nine parts, which carry no document anywhere.
    if own_meta:
        one_score += PROPOSAL_WEIGHTS["one_project_own_meta"]
    if len(own_meta) >= 2 and len(own_meta) * 2 >= len(tops):
        one_score += PROPOSAL_WEIGHTS["one_project_own_meta_majority"]
        reasons.append(
            f"{len(own_meta)} of {len(tops)} top folders carry their own document - a collection, not one product"
        )

    options.append(Option(
        "one-project",
        "one project",
        f"{facts.models} models, {facts.images} images, {facts.docs} docs, "
        f"{facts.archives} archives in {len(facts.model_dirs)} model-bearing folders",
        f"parts become groups inside one project ({len(tops)} top folders)",
        one_score,
    ))

    # Split. Only plausible when the children look like products, not parts. An
    # unreadable checkout is never evidence FOR a split: the split arms stay shut.
    if len(tops) >= 2 and git_error is None:
        ids = facts.children_with_vendor_id()
        split_score = (
            PROPOSAL_WEIGHTS["split_base"]
            + (PROPOSAL_WEIGHTS["split_own_meta"] if own_meta else 0)
            + (PROPOSAL_WEIGHTS["split_vendor_id"] if ids else 0)
            + (PROPOSAL_WEIGHTS["split_not_part_like"] if not part_like else 0)
        )
        if ids:
            reasons.append(
                f"{len(ids)} top folder(s) carry a vendor product id ({', '.join(ids[:3])})"
            )
        if own_meta:
            reasons.append(
                f"{len(own_meta)} top folders carry their own metadata "
                f"({', '.join(own_meta[:3])}) - each claims to be a product"
            )
        else:
            reasons.append("no top folder carries its own metadata")
        options.append(Option(
            SPLIT_SHAPES[0],
            f"split into {len(tops)} projects",
            ", ".join(f"{name} ({count})" for name, count in tops[:6])
            + (" ..." if len(tops) > 6 else ""),
            "one project per top folder; fragments a single product if it was one",
            split_score,
        ))

    # Split by the shallowest model-bearing folders (the fine-grained variant).
    shallow = [d for d in facts.model_dirs if d != "." and d.count(os.sep) + 1 == 1]
    if git_error is None and len(shallow) >= 3 and len(shallow) > len(tops):
        options.append(Option(
            SPLIT_SHAPES[1],
            f"split into {len(shallow)} projects",
            ", ".join(sorted(shallow, key=str.casefold)[:6]) + (" ..." if len(shallow) > 6 else ""),
            "a project per model-bearing folder at depth 1",
            PROPOSAL_WEIGHTS["split_model_folders"],
        ))

    if facts.models == 0 and facts.archives:
        options.append(Option(
            "archive-only", f"{facts.archives} archive(s) only", "no models on disk",
            "extract first; the shape is unknown until something is unpacked",
            PROPOSAL_WEIGHTS["archive_only"],
        ))
    if facts.models == 0 and not facts.archives:
        options.append(Option("leave", "leave alone", "no models, no archives",
                              "nothing to import", PROPOSAL_WEIGHTS["leave"]))

    options.sort(key=lambda o: (-o.score, o.shape))
    _assign_confidence(options, facts, dominance_threshold=dominance_threshold)
    if git_error:
        _force_unknown_boundary(options, git_error)
    return options, reasons, repo


def _documented_at_root(facts: Facts) -> bool:
    """Whether a HIGH-confidence field comes from a document at the candidate's OWN root.

    `where` is a rel path (plus an optional page suffix). A document one level down is
    a CHILD's document: `OutOfMarbles`' three PDFs sit in its children and its own
    root holds none, so they document the children, never the collection.
    """
    for field in ("title", "creator", "licence", "source_url"):
        entry = facts.metadata.get(field)
        if entry and entry.get("confidence") == "high":
            where = entry.get("where") or ""
            if "/" not in where:
                return True
    return False


def _assign_confidence(
    options: List[Option], facts: Facts,
    *, dominance_threshold: float = PROPOSAL_WEIGHTS["dominance_threshold"],
) -> None:
    """Set each option's confidence from the evidence that supports THAT reading.

    * `high` - documentary evidence backs it: a `high`-confidence title, creator,
      licence or source_url whose `where` is a document at the candidate's OWN
      root (no `/` in the path) - the folder itself is the documented product -
      or git's own declaration of the boundary (and its operator-declared cousin,
      an existing project key).
    * `medium` - structural evidence with a named discriminator (twin archives,
      dominance >= 0.75, depth >= 2, part-shaped names, a separable split) AND a
      clear score margin over the runner-up (>= 15 points).
    * `low` - the reading rests on score/name alone, or the top two options are
      within 15 points.

    A document in a CHILD documents the child, not the parent: `OutOfMarbles`'
    three PDFs sit in its children and its own root holds none, so they do not
    make `one-project` a documented reading of the collection.

    INVARIANT: an alternative never outranks the recommendation. If its own
    evidence would put it in a higher band, it is capped at the recommendation's
    band - a more-certain alternative would mean the SCORE is wrong - so the
    disagreement stays visible in the reasons rather than being dressed up as a
    more certain pick than the one actually recommended.

    Medium and low only guide a DEFAULT in the guided flow; they NEVER remove an
    option. Every option stays on the list whatever its confidence.
    """
    if not options:
        return
    top = options[0].score
    runner_up = options[1].score if len(options) > 1 else None
    contested = (
        runner_up is not None
        and (top - runner_up) < PROPOSAL_WEIGHTS["contested_margin"]
    )
    documentary = _documented_at_root(facts)
    structural = {
        "one-project": bool(facts.twin["verified"] or facts.twin_archives())
        or facts.depth >= 2
        or facts.dominance() >= dominance_threshold
        or len(facts.part_like_children()) >= PROPOSAL_WEIGHTS["part_floor"],
        "split-top-folders": bool(facts.children_with_own_meta())
        or bool(facts.children_with_vendor_id()),
        "add-to-project": True,
        "git-project": True,
    }
    for index, option in enumerate(options):
        if option.shape in {"git-project", "add-to-project"}:
            option.confidence = "high"
        elif documentary and option.shape in ONE_PROJECT_SHAPES:
            option.confidence = "high"
        elif contested:
            option.confidence = "low"
        elif index == 0 and structural.get(option.shape, False):
            option.confidence = "medium"
        else:
            option.confidence = "low"

    # INVARIANT: an alternative never outranks the recommendation. If its own
    # evidence would put it in a higher band, cap it at the recommendation's band:
    # a more certain alternative would mean the SCORE is wrong, and the
    # disagreement belongs in the reasons (where it is visible), not dressed up as
    # a more certain pick than the one actually recommended.
    top_band = _CONFIDENCE_RANK[options[0].confidence]
    for option in options[1:]:
        if _CONFIDENCE_RANK[option.confidence] > top_band:
            option.confidence = options[0].confidence


def _force_unknown_boundary(options: List[Option], git_error: str) -> None:
    """Make the unreadable-boundary `one-project` the recommendation, and say why.

    A boundary that cannot be read is a fact about the OBSERVER, not about the
    folder, so the only honest reading is "this is one project until someone can
    read the boundary". The recommendation is forced AFTER sorting and confidence
    assignment because the structural evidence may well argue otherwise - and that
    argument is exactly the one that must not win.

    Its band is `medium`, deliberately NOT `high`: `one-project` is in
    `AUTO_SHAPES` and AUTO requires HIGH, so a high band would auto-import a project
    whose boundary nobody read. Medium sends the row to GUIDED, where the operator
    reads the note. Every remaining option is capped at medium for the same reason
    `_assign_confidence` caps alternatives: an `add-to-project` at high beside a
    medium recommendation would break the documented INVARIANT that an alternative
    never outranks the recommendation.
    """
    if not options:
        return
    recommendation = next((option for option in options if option.shape == "one-project"), None)
    if recommendation is None:
        return
    others = [option.score for option in options if option is not recommendation]
    options.remove(recommendation)
    options.insert(0, recommendation)
    # Above EVERY alternative, whatever the structure says: the boundary is unknown
    # and the only defensible answer is "one project".
    if others:
        recommendation.score = max(others) + PROPOSAL_WEIGHTS["unknown_boundary_margin"]
    recommendation.confidence = "medium"
    recommendation.note = unknown_boundary_note(git_error)
    for option in options[1:]:
        if _CONFIDENCE_RANK[option.confidence] > _CONFIDENCE_RANK["medium"]:
            option.confidence = "medium"


def peel_proposals(facts: Facts, repo: dict) -> List[dict]:
    """Each untracked entry in a git checkout, judged on its own.

    The materials an operator drops into a repo are separate products; the checkout
    itself is one. Asking the filesystem about each entry keeps this honest: a
    `zip`+folder pair is a complete product with its extracted twin, a loose model
    is a part, and only the second kind is attributed to the repo's own project.
    """
    out: List[dict] = []
    names = set(os.listdir(facts.path))
    for name in repo["untracked"]:
        if name not in names:
            continue
        path = os.path.join(facts.path, name)
        if os.path.isdir(path):
            child = measure(path, f"{facts.rel}/{name}")
            options, _, _ = propose(child, project_keys=())
            out.append({
                "name": name,
                "kind": "folder",
                "twin": f"{name}.zip" in names,
                "vendor_id": vendor_id(name),
                "models": child.models,
                "docs": child.docs,
                "labels": [o.label for o in options[:2]],
                "recommended": options[0].shape if options else "leave",
            })
        elif os.path.splitext(name)[1].lower() in MODEL_EXTS:
            out.append({
                "name": name, "kind": "loose model", "twin": False,
                "vendor_id": vendor_id(name), "models": 1, "docs": 0,
                "labels": ["part of the repo's own project"],
                "recommended": "part-of-project",
            })
    return out



def _series_match(facts: Facts) -> Optional[Tuple[str, str, int]]:
    """The series title a numbered folder inherits, with its evidence.

    Returns `(the renamed folder, the series name, how many siblings share it)`, or
    None when the folder is not numbered or has no series beside it. One measurement,
    two renderings: `series_title` wants the name, `series_suggestion` the argument.
    """
    match = re.match(r"^(\d{2,})[_.\- ]+(.*)$", facts.name)
    if not match:
        return None
    number, rest = match.group(1), match.group(2)
    try:
        siblings = sorted(os.listdir(os.path.dirname(facts.path)))
    except OSError:
        return None
    titles: Dict[str, int] = {}
    for name in siblings:
        sib = re.match(r"^\d{2,}[_.\- ]+(.+)$", name)
        if not sib:
            continue
        head = sib.group(1).split(" - ", 1)
        if len(head) == 2:
            stripped = re.sub(r"^\d{2,}[_.\- ]+", "", head[0]).strip()
            titles[stripped] = titles.get(stripped, 0) + 1
    if not titles:
        return None
    series, count = max(titles.items(), key=lambda kv: kv[1])
    if count < 3 or rest.startswith(series):
        return None
    return f"{number}_{series} - {rest}", series, count


def series_title(facts: Facts) -> Optional[str]:
    """The renamed folder name, e.g. "17_Some Maker - ClockworkMonster", or None."""
    match = _series_match(facts)
    return match[0] if match is not None else None


def series_suggestion(facts: Facts) -> Optional[str]:
    """A numbered folder whose siblings share a title prefix inherits it.

    `17_ClockworkMonster` belongs to one maker's numbered series; its siblings are
    `01_Some Maker - Wizard Tower` ... `16_...`. The number is a series index, not
    clutter, so the proposal keeps it and supplies the missing series title. The name
    is rendered FROM `series_title`, so the rename the operator reads is the move the
    plan makes.
    """
    match = _series_match(facts)
    if match is None:
        return None
    title, series, count = match
    return f'rename to "{title}" (belongs to the {series} series: {count} siblings)'


def folder_title(name: str) -> str:
    """The product title of a folder name, keeping a numeric series prefix.

    A numbered folder's number is a series index, not clutter (`17_ClockworkMonster`
    is the 17th drop of that maker's series), so it survives: stripping it is
    the bug this function exists to not have. Only underscores and a `model files`
    tail are tidied away. A name left with no body falls back to itself - an unnamed
    product is worse than a badly named one.
    """
    prefix = re.match(r"^(\d{2,})[_.\- ]+", name)
    body = name[prefix.end():] if prefix else name
    body = re.sub(r"[-_ ]*model[_-]?files?$", "", body, flags=re.IGNORECASE)
    body = body.replace("_", " ").strip(" _-.")
    if not body:
        return name
    return f"{prefix.group(1)}_{body}" if prefix else body


# --- wrappers -------------------------------------------------------------
#
# A download lands as `<product> Archive_<date>.zip` plus the folder it extracted
# to, and that folder's name is the ARCHIVE's, not the product's. Three layouts are
# measured in the library and all three need the same answer - drop the wrapper,
# keep the product - but each hides the archive somewhere else, so each needs its
# own way of finding it: a zip beside the wrapper (Vault), a zip INSIDE the wrapper
# child (the same download unzipped one level down), and the candidate itself being
# the wrapper (the operator pointed the tool at the extracted folder).

# The shapes that already mean "one project". A wrapper is only proposed for
# dropping inside them: under a split it is one of the pieces being hoisted out.
ONE_PROJECT_SHAPES = ("one-project", "git-project")

# The two shapes that mean "this folder is SEVERAL projects". Named here because
# they are this module's own vocabulary: ``bundle_service`` reads them to offer the
# dissent and to refuse a create of that shape, and a literal restated there could
# drift from the table that produces it. Used at the two Option(...) sites in
# ``propose``.
SPLIT_SHAPES = ("split-top-folders", "split-model-folders")

# `Vault Archive_18.11.2026` -> `Vault`: the packaging tail a downloader bolts onto
# the product name. The tail must end the name or begin with a digit, so a product
# genuinely called `Archive Box` survives.
PACKAGING_TAIL = re.compile(r"[ _\-]+archives?(?:[ _\-.]+[0-9].*)?$", re.IGNORECASE)


def wrapper_title(name: str) -> str:
    """The product's name from a wrapper folder's name, never an empty one.

    A wrapper is named after its archive, so it carries the download's packaging
    tail: `Vault Archive_18.11.2026` is the product `Vault`, and the `_source/`
    directory below must be filed under the product, not under the packaging. A
    name that is nothing BUT packaging (`Archive.zip` extracted to `Archive`) falls
    back to itself: an unnamed project is worse than a badly named one.
    """
    title = PACKAGING_TAIL.sub("", name)
    title = re.sub(r"[ _\-]*model[ _\-]?files?[ _\-]*$", "", title, flags=re.IGNORECASE)
    title = re.sub(r"[ _\-]+", " ", title).strip(" _-.")
    return title or name


def _child_twin(facts: Facts, child: str) -> Optional[str]:
    """The archive a wrapper child was extracted from, found INSIDE that child.

    `Facts.twin_archives()` only scans the candidate's own root, so a download whose
    zip landed inside the extracted folder (`Vault/Vault Archive_18.11.2026/Vault
    Archive_18.11.2026.zip`) reads as a child with no provenance at all and the
    wrapper is never proposed for dropping. Returns the path relative to the
    candidate, or None.
    """
    files, _dirs = read_dir(os.path.join(facts.path, child))
    for entry in files:
        if entry.ext in ARCHIVE_EXTS and os.path.splitext(entry.name)[0].casefold() == child.casefold():
            return f"{child}/{entry.name}"
    return None


def _own_wrapper_archive(facts: Facts) -> Optional[str]:
    """The sibling archive this candidate was extracted from, if it IS a wrapper.

    The operator pointed the tool at `Vault Archive_18.11.2026/` while its zip sits
    one level up: the folder is packaging and its own name is the archive's, so the
    proposal must drop it rather than tidy its name.
    """
    try:
        names = os.listdir(os.path.dirname(facts.path))
    except OSError:
        return None
    for name in names:
        stem, ext = os.path.splitext(name)
        if ext.lower() in ARCHIVE_EXTS and stem.casefold() == facts.name.casefold():
            return name
    return None


def _wrapper_child(facts: Facts) -> Optional[Tuple[str, int, List[str]]]:
    """The child that is packaging: its name, its model count, its archive(s).

    Two layouts, one answer - a zip beside the child (matched by stem, and only when
    the child carries nearly the whole folder's payload) or a zip INSIDE it (the zip
    is the provenance itself, so no share test). Returns None when no child is a
    wrapper: `endorphin`'s five ingredients each keep their own archive and are five
    products.
    """
    if not facts.models:
        return None
    root_twins = {os.path.splitext(name)[0].casefold() for name in facts.twin_archives()}
    for child, count in facts.top_children_with_models():
        if child == "(root files)":
            continue
        if child.casefold() in root_twins:
            if count / facts.models < 0.9:
                continue
            archives = [
                twin for twin in facts.twin_archives()
                if os.path.splitext(twin)[0].casefold() == child.casefold()
            ]
        else:
            inner = _child_twin(facts, child)
            if not inner:
                continue
            archives = [os.path.basename(inner)]
        return child, count, archives
    return None


def _wrapper_lines(facts: Facts, own_archive: Optional[str]) -> List[str]:
    """Drop-the-wrapper proposal for whichever of the three layouts the facts fit.

    A wrapper is never a product: its name is the archive's, its content is a part
    of the product inside it, and the project folder belongs at the level the
    wrapper occupied. The zip is always filed under the PRODUCT's `_source/`, which
    is why the title comes from `wrapper_title` and not from the wrapper.
    """
    if not facts.models:
        return []
    tops = facts.top_children_with_models()
    lines: List[str] = []
    title = wrapper_title(facts.name)
    match = _wrapper_child(facts)
    if match is None:
        if own_archive is None:
            return []
        wrapper, wrapper_models, archives = facts.name, facts.models, [own_archive]
        # The candidate IS the wrapper, so there is no parent to take a share of.
        inside = f"{wrapper_models} models inside it"
    else:
        wrapper, wrapper_models, archives = match
        inside = f"{wrapper_models} of {facts.models} models inside it"
    lines.append(
        f'drop the wrapper "{wrapper}/" while arranging: its name is the archive\'s, '
        f'not the product\'s ({inside})'
    )
    for archive in archives:
        lines.append(f'file "{archive}" in "{title}/_source/{archive}"')
    # Whatever is left carrying models is a part of the one product: it stays where
    # it is and becomes a group, so the operator can see the wrapper was the only
    # thing in the way.
    parts = [child for child, _count in tops if child not in (wrapper, "(root files)")]
    for child in parts[:4]:
        lines.append(f'keep "{child}/" as a part')
    if len(parts) > 4:
        lines.append(f"and {len(parts) - 4} more part(s)")
    return lines


def _rel_join(*parts: str) -> str:
    """Join storage-relative path parts. Never absolute, never a leading slash."""
    return "/".join(part.strip("/") for part in parts if part and part != ".")


def _entry_names(path: str) -> List[str]:
    """One directory's files and subdirectories, sorted: a move list has one order."""
    files, dirs = read_dir(path)
    return sorted([entry.name for entry in files] + dirs, key=str.casefold)


def _move(facts: Facts, source: str, target: str, action: str) -> dict:
    """One move record: two fields, two questions.

    `kind` (`dir` | `file`) is what the path IS on disk and what the mover must do;
    it is read here, from the source. `action` says WHY the move exists and is
    supplied by the call site: `hoist` | `move` | `file-archive` | `rename`.
    `retire-container` is deliberately NOT a token: a retired container is a
    property of the emptied container, not of any move record.
    """
    local = os.path.join(facts.path, os.path.relpath(source or ".", facts.rel or "."))
    return {
        "from": source,
        "to": target,
        "kind": "dir" if os.path.isdir(local) else "file",
        "action": action,
    }


def _identity_free(moves: List[dict]) -> List[dict]:
    """Drop a move that would rename nothing: a plan holds only real effects."""
    return [move for move in moves if move["from"] != move["to"]]


def _own_wrapper_moves(facts: Facts, archive: str) -> List[dict]:
    """Case (b): the candidate IS the wrapper, so its content rises one level.

    The product folder takes the wrapper's place and the archive is filed under it.
    Moves that would not move anything are dropped: a candidate already named after
    its product needs the archive filed, not its children renamed in place.
    """
    base = facts.rel
    parent = os.path.dirname(base)
    product_base = _rel_join(parent, wrapper_title(facts.name))
    sources = [
        (_rel_join(base, name), _rel_join(product_base, name), "move")
        for name in _entry_names(facts.path) if name != archive
    ]
    # The children rise into a DIFFERENT, newly named product folder: a move, not a
    # hoist (the candidate's name does not survive). The zip is filed as provenance.
    sources.append(
        (_rel_join(parent, archive), _rel_join(product_base, "_source", archive), "file-archive")
    )
    return _identity_free([
        _move(facts, source, target, action) for source, target, action in sources
    ])


def _wrapper_child_moves(facts: Facts, wrapper: str, archives: List[str]) -> List[dict]:
    """Case (a)/(c): the candidate holds the wrapper, so its content rises into it.

    The candidate already IS the product folder (`Vault/`), so the wrapper's children
    move up one level and the archive is filed under `_source/` - whether that zip
    sat beside the wrapper or inside it.
    """
    base = facts.rel
    inner = _child_twin(facts, wrapper)
    inner_archive = os.path.basename(inner) if inner else None
    # The wrapper's children rise one level into the candidate, which keeps its name:
    # a hoist. Every archive filed under `_source/` is provenance being filed.
    sources = [
        (_rel_join(base, wrapper, name), _rel_join(base, name), "hoist")
        for name in _entry_names(os.path.join(facts.path, wrapper))
        if name != inner_archive
    ]
    for archive in archives:
        # The zip is the provenance wherever it sits: beside the wrapper (a sibling of
        # the child) or inside it (the extracted folder's own download).
        source = (
            _rel_join(base, wrapper, archive) if archive == inner_archive
            else _rel_join(base, archive)
        )
        sources.append((source, _rel_join(base, "_source", archive), "file-archive"))
    return [
        _move(facts, source, target, action) for source, target, action in sources
    ]


def arrange_moves(facts: Facts, chosen: str) -> List[dict]:
    """The moves the chosen shape implies, as storage-relative records.

    A move list is the plan: `arrange_proposal` prints one line per record and
    nothing else it cannot back, and `plan_digest` hashes exactly this list, so a
    shape's whole effect is one reviewable structure. Read-only: it measures what is
    a directory and returns records; it moves nothing.
    """
    base = facts.rel
    parent = os.path.dirname(base)
    name = facts.name

    if chosen == "split-top-folders":
        # The candidate is a container, not a product: every child that carries
        # models is hoisted out to sit beside it, where the corpus says products live
        # (`import/Stagetop`, `import/17_ClockworkMonster`, `import/endorphin`).
        children = [
            child for child, _count in facts.top_children_with_models()
            if child != "(root files)"
        ]
        return _identity_free([
            _move(facts, _rel_join(base, child), _rel_join(parent, child), "hoist")
            for child in children
        ])

    if chosen == "split-model-folders":
        shallow = [
            folder for folder in facts.model_dirs
            if folder != "." and folder.count(os.sep) + 1 == 1
        ]
        return _identity_free([
            _move(facts, _rel_join(base, folder), _rel_join(parent, folder), "hoist")
            for folder in sorted(shallow, key=str.casefold)
        ])

    if chosen not in ONE_PROJECT_SHAPES:
        # `add-to-project` / `git-project` keep the folder where it is, and every
        # other shape belongs to another door.
        return []

    own_archive = _own_wrapper_archive(facts)
    if own_archive is not None:
        return _own_wrapper_moves(facts, own_archive)

    match = _wrapper_child(facts)
    if match is not None:
        wrapper, _count, archives = match
        return _wrapper_child_moves(facts, wrapper, archives)

    # Only now, with no wrapper in the way, does the folder's own name get a say:
    # the series rename comes last because the moves above only touch `base`'s
    # children and `base` keeps its name until this move.
    title = series_title(facts)
    if title is not None and title != name:
        return [_move(facts, base, _rel_join(parent, title), "rename")]

    if folder_title(name) != name:
        return [_move(facts, base, _rel_join(parent, folder_title(name)), "rename")]

    return []


def _move_line(move: dict) -> str:
    return f'move "{move["from"]}" -> "{move["to"]}"'


def arrange_proposal(facts: Facts, chosen: str) -> List[str]:
    """What the disk would have to look like, rendered FROM the move list.

    The prose argues; the `move` lines are the plan. Nothing prints that a record
    does not back: the old `(no file moves)` and the prefix-stripping rename were the
    engine saying two things the disk would not do. Text only - this tool moves
    nothing.
    """
    lines: List[str] = []
    name = facts.name
    cleaned = re.sub(r"[-_ ]*model[_-]?files?$", "", name, flags=re.IGNORECASE)
    cleaned = re.sub(r"^(\d{2,})[_\-. ]+", "", cleaned)
    cleaned = re.sub(r"[_]+", " ", cleaned).strip()
    # The vendor id is a suggestion about a TITLE, never a move: nothing on disk is
    # keyed on it, so it stays prose.
    stripped_id = re.sub(r"[ _\-]+\d{5,}$", "", cleaned).strip()
    if stripped_id and stripped_id != cleaned:
        lines.append(f'(vendor id looks like "-{re.search(r"[ _\-]+(\d{5,})$", cleaned).group(1)}"; '
                     f'title could be "{stripped_id}")')
    if chosen == "split-top-folders":
        lines.append("hoist each top folder into its own project folder")
    if chosen == "add-to-project":
        lines.append("no move: the folder is already inside the project")
    if chosen == "git-project":
        lines.append("no move: the checkout stays put; each untracked pair becomes its own project in place")
    if chosen in ONE_PROJECT_SHAPES:
        hint = series_suggestion(facts)
        if hint:
            lines.append(hint)
        lines.extend(_wrapper_lines(facts, _own_wrapper_archive(facts)))
    moves = arrange_moves(facts, chosen)
    lines.extend(_move_line(move) for move in moves)
    if not lines:
        lines.append("none: this path is already a sane folder name")
    return lines


def plan_digest(key: str, shape: str, moves, creates, adopted) -> str:
    """A stable id for one plan: the same list twice, the same id twice.

    Canonical JSON (sorted keys, no whitespace) over the key, the shape, the moves as
    `[from, to, kind]` triples, the creates and the ADOPTED asset ids, so a stale plan
    is refused by identity rather than by re-reading the disk and hoping. The digest
    deliberately excludes `action`: it is a label for the move, not part of its effect.

    `adopted` is the membership delta, and it belongs in the hash because an adopt can
    add hundreds of files while leaving `moves` and `creates` empty: without the ids, a
    rescan between preview and apply would attach a larger set while the plan id still
    matched, which is exactly the stale-plan case the guard exists for on the one path
    this digest could otherwise not see. The ids are sorted, so the digest is a function
    of the SET a plan attaches and not of the order the rows came back in.

    Mutation: hash only key/shape/moves/creates and a rescan between preview and apply
    attaches every newly registered file under a matching plan id.
    """
    import hashlib
    import json
    canonical = json.dumps(
        {
            "key": key,
            "shape": shape,
            "moves": [[move["from"], move["to"], move["kind"]] for move in moves],
            "creates": list(creates),
            # Sorted by id alone: the digest is a function of the SET a plan
            # attaches, while the wire's samples are ordered path-then-id. The two
            # orderings differ on purpose - this one only has to be stable.
            "adopted": sorted(str(asset_id) for asset_id in adopted),
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


# --- the rule set a report is stamped against ------------------------------
#
# Mf-1agz: ONE engine ranks, and every report row carries the stamp of the tables
# that decided it, so two reports are comparable by construction or explicitly not.
# `rule_set_tables` captures every row-deciding constant BY VALUE - sets become
# sorted lists, a regex becomes `{pattern, flags}`, a mapping is sorted - so the
# digest is a function of the tables and not of process memory, dict insertion
# order or set iteration order. A table edit therefore moves the stamp, which
# `tests/test_proposal_engine.py` pins.

# The revision of this rule set. It moves when a rule CHANGES MEANING and the
# tables alone cannot say so; a table edit needs no bump because the stamp already
# moves.
RULE_SET_VERSION = "2"


def _regex_table(pattern) -> dict:
    """One compiled regex as the canonical ``{pattern, flags}`` table entry."""
    return {"pattern": pattern.pattern, "flags": pattern.flags}


def rule_set_tables() -> dict:
    """Every constant a row-deciding path consults, captured BY VALUE.

    Read from the module at call time, so editing a table changes the stamp that a
    test pins - a table edit cannot go unnoticed.

    Deliberately EXCLUDED, because they bound WORK rather than decide a row: the
    walk caps (``TWIN_MAX_ENTRIES``, ``PROVENANCE_MAX``) and the report's own entry
    budget in ``bundle_service``. Including them would make a cosmetic bound edit
    look like a classification change, which is the noise this stamp exists to
    remove. The document caps ARE included: a smaller ``DOCS_MAX_PER_FOLDER`` or
    ``PDF_MAX_BYTES`` changes which facts get read, and so the counts a row states.
    """
    return {
        # The shapes a row can be recommended as, and the two that are enactable.
        "ONE_PROJECT_SHAPES": list(ONE_PROJECT_SHAPES),
        "SPLIT_SHAPES": list(SPLIT_SHAPES),
        "PACKAGING_TAIL": _regex_table(PACKAGING_TAIL),
        # What counts as what.
        "MODEL_EXTS": sorted(MODEL_EXTS),
        "IMAGE_EXTS": sorted(IMAGE_EXTS),
        "PREVIEW_EXTS": sorted(PREVIEW_EXTS),
        "DOC_EXTS": sorted(DOC_EXTS),
        "ARCHIVE_EXTS": sorted(ARCHIVE_EXTS),
        "META_EXTS": sorted(META_EXTS),
        "JUNK_NAMES": sorted(JUNK_NAMES),
        "APP_OWNED": sorted(APP_OWNED),
        # The naming and grouping vocabulary the score and the groups read.
        "PART_NAME": _regex_table(PART_NAME),
        "PRODUCT_DOC": _regex_table(PRODUCT_DOC),
        "VENDOR_ID": _regex_table(VENDOR_ID),
        "COMPOUND_FOREIGN_ID": _regex_table(COMPOUND_FOREIGN_ID),
        "SITE_CODE": _regex_table(SITE_CODE),
        "KEEP_TOKENS": sorted(KEEP_TOKENS),
        "MACOSX_ROOT": MACOSX_ROOT,
        # The group/hierarchy bounds a rendered fact depends on.
        "GROUPS_MAX_DEPTH": GROUPS_MAX_DEPTH,
        "GROUPS_MAX_CHILDREN": GROUPS_MAX_CHILDREN,
        # The document reads a fact sheet depends on.
        "TEXT_MAX_BYTES": TEXT_MAX_BYTES,
        "PDF_MAX_BYTES": PDF_MAX_BYTES,
        "PDF_MAX_PAGES": PDF_MAX_PAGES,
        "DOC_CHAR_CAP": DOC_CHAR_CAP,
        "DOCS_MAX_PER_FOLDER": DOCS_MAX_PER_FOLDER,
        "PDF_DOCUMENTS_ENABLED": PDF_DOCUMENTS_ENABLED,
        # The git probe that adds the `git-project` reading.
        "GIT_MAX_TRACKED": GIT_MAX_TRACKED,
        "GIT_MAX_UNTRACKED": GIT_MAX_UNTRACKED,
        "GIT_TIMEOUT_SECONDS": GIT_TIMEOUT_SECONDS,
        # Provenance and licences.
        "LICENCE_TABLE": {key: list(value) for key, value in sorted(LICENCE_TABLE.items())},
        "_CC_URL_TOKENS": {key: value for key, value in sorted(_CC_URL_TOKENS.items())},
        "_CREATIVE_COMMONS": _CREATIVE_COMMONS,
        "BOILERPLATE_TITLES": sorted(BOILERPLATE_TITLES),
        "README_MARKERS": _regex_table(README_MARKERS),
        "LICENSE_LINE": _regex_table(LICENSE_LINE),
        "_ATTRIBUTION_FIRST_LINE": _regex_table(_ATTRIBUTION_FIRST_LINE),
        "_LICENSED_UNDER_LINE": _regex_table(_LICENSED_UNDER_LINE),
        "_SUMMARY_LINE": _regex_table(_SUMMARY_LINE),
        "_SENTENCE_BOUNDARY": _regex_table(_SENTENCE_BOUNDARY),
        "_TRAILING_JUNK": _TRAILING_JUNK,
        "_TOKEN_SEPARATORS": _regex_table(_TOKEN_SEPARATORS),
        "PROVIDER_HOSTS": {key: sorted(value) for key, value in sorted(PROVIDER_HOSTS.items())},
        "PROVIDER_MODEL_ID": {key: _regex_table(value) for key, value in sorted(PROVIDER_MODEL_ID.items())},
        "_NON_MODEL_PATH": _regex_table(_NON_MODEL_PATH),
        "_BARE_MODEL_PATHS": sorted(_BARE_MODEL_PATHS),
        "_URL_RE": _regex_table(_URL_RE),
    }


def rule_set_stamp() -> str:
    """The sha256 stamp of the rule tables as they are NOW, not as they were imported.

    Read at call time on purpose: a test can change one table and re-derive the
    stamp, which is how the pin below is proven to cover the tables it claims.
    """
    canonical = json.dumps(rule_set_tables(), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


# The stamp of the tables as this process imported them: what every report row
# records, so two reports are comparable by construction or explicitly not.
RULE_SET_STAMP = rule_set_stamp()


def rule_set() -> dict:
    """The rule set a report is taken against: its version and its stamp."""
    return {"version": RULE_SET_VERSION, "stamp": rule_set_stamp()}


# --- archives -------------------------------------------------------------
#
# A `.zip` is the door 25 of the owner's 151 confirmed projects came through, and
# it is the one the renamed-twin saga was entirely about. Read-only: the zip is
# opened for reading and nothing is extracted.
#
# Mf-s1e4: the container is no longer assumed to be a `.zip`. `measure_archive()` and
# `archive_census()` read through `open_archive()` (see the reader section below the
# harvest), so a `.7z`/`.rar`/`.tar` archive is counted from its MEMBER LISTING by a
# backend this host actually has, and `format-unread` now means "this build or host has
# no reader", not "not a zip". Nested inspection stays zip-only, and nothing about the
# read-only promise changed: a listing is read, a bounded member is parsed, nothing is
# renamed, linked, unlinked or written.

class ArchiveFacts:
    def __init__(self, name: str, path: str, rel: str):
        self.name = name
        self.path = path
        self.rel = rel
        self.entries: List[Tuple[str, int]] = []
        self.models = self.images = self.docs = self.others = 0
        self.top: Dict[str, int] = {}
        self.top_meta: Dict[str, List[str]] = {}
        # One level down: a zip of zips (Vault arrived as an outer zip holding two)
        # must not read as "no models inside".
        self.nested: List[dict] = []
        # The catalogue systems the archive's OWN NAME states, one entry per resolved
        # claim: {"value", "where", "confidence"} (`Mf-e2ro` fix-forward). An archive
        # row has no folder and no document the walk reads, so its filename is the
        # only evidence it can have - and it is mined at the LOW band, exactly like a
        # folder's entry name, because a download is named for its product. Nothing is
        # opened for it and no member is read: the zip is already opened for its
        # census, and the name comes from `os.path.basename`.
        self.systems: List[dict] = []
        # The conflict the evidence could not settle. Unreachable from a single name
        # today and kept so `ArchiveFacts` answers the same two attributes `Facts`
        # does; never on the wire.
        self.systems_unresolved: List[dict] = []

    @property
    def stem(self) -> str:
        return os.path.splitext(self.name)[0]

    def common_root(self) -> Optional[str]:
        """The one top-level folder every entry sits under, if there is exactly one."""
        tops = {rel.split("/", 1)[0] for rel, _ in self.entries}
        if len(tops) == 1:
            only = next(iter(tops))
            if all("/" in rel for rel, _ in self.entries):
                return only
        return None

    def top_with_models(self) -> List[Tuple[str, int]]:
        return sorted(((k, v) for k, v in self.top.items() if v),
                      key=lambda kv: (-kv[1], kv[0].casefold()))


NESTED_INSPECT_MAX = 64 * 1024 * 1024


def inspect_nested(zf, name: str, size: int) -> Optional[dict]:
    """Count what an inner archive holds, bounded. Read-only, never extracts to disk."""
    if size > NESTED_INSPECT_MAX:
        return {"name": name, "too_large": True, "models": 0, "images": 0, "docs": 0}
    try:
        import io
        import zipfile
        with zipfile.ZipFile(io.BytesIO(zf.read(name))) as inner:
            counts = {"models": 0, "images": 0, "docs": 0}
            for info in inner.infolist():
                if info.is_dir():
                    continue
                ext = os.path.splitext(info.filename)[1].lower()
                if ext in MODEL_EXTS:
                    counts["models"] += 1
                elif ext in IMAGE_EXTS:
                    counts["images"] += 1
                elif ext in DOC_EXTS:
                    counts["docs"] += 1
        return {"name": name, **counts}
    except Exception:
        return {"name": name, "unreadable": True, "models": 0, "images": 0, "docs": 0}


def measure_archive(path: str, rel: str, *,
                    library: LibraryVocabulary = EMPTY_VOCABULARY) -> ArchiveFacts:
    """One archive's facts, read through the same opener the census and harvest use.

    `Mf-s1e4` replaced this body's `zipfile.ZipFile` with `open_archive()`, so a `.7z`,
    `.rar` or `.tar` row is measured from its real member listing instead of reading as
    an empty archive. The COUNTING is unchanged: junk paths, dot files and directory
    entries are not content, a model member counts towards its top-level folder, and a
    member that is itself an archive counts as `others` plus - ZIP ONLY - one level of
    nested inspection. Nested stays zip-only because `inspect_nested` parses a member
    from a `BytesIO` copy, which is a read inside a read: a nested `.7z` would need a
    second budget, a second deadline and a second spill decision on top of the outer
    one, and the live library yields none.

    A container this host cannot open leaves the SAME facts an unreadable `.zip` did:
    the name-derived systems evidence, no entries, zero counts. Swallowing the failure
    is deliberate - `propose_archive()` then reads "no models inside", exactly what the
    report said for every non-zip format before this ticket - and `archive_census()` is
    where the reason is recorded per archive.

    Mutation: raise on a failed open and one corrupt download fails a whole report.
    """
    facts = ArchiveFacts(os.path.basename(path), path, rel)
    # The name is evidence whether or not the archive can be opened, so it is mined
    # before the census and never depends on it. LOW band, whole-token, declared
    # names only: `Some System - Door to Nowhere.zip` names that system, while a
    # suffixed spelling of it names nothing. No member is read and the placement harvest is untouched.
    entry_claims: List[dict] = []
    _note_systems(facts.stem, facts.rel or facts.name, entry_claims, confidence="low",
                  library=library)
    facts.systems, facts.systems_unresolved = _resolve_systems(entry_claims)
    handle: Optional[_ArchiveHandle] = None
    try:
        handle = open_archive(path)
        for info in handle.members():
            name = info.filename.replace("\\", "/").lstrip("/")
            if not name or name.endswith("/") or is_junk_path(name):
                continue
            base = name.rsplit("/", 1)[-1]
            if base.startswith("."):
                continue
            ext = os.path.splitext(base)[1].lower()
            size = int(info.size or 0)
            facts.entries.append((name, size))
            top = name.split("/", 1)[0] if "/" in name else "."
            if ext in ARCHIVE_EXTS:
                facts.others += 1
                zf = getattr(handle, "zf", None)
                if handle.backend == READER_ZIP and zf is not None:
                    nested = inspect_nested(zf, name, size)
                    if nested:
                        nested["bytes"] = size
                        facts.nested.append(nested)
                        facts.models += nested["models"]
                        facts.images += nested["images"]
                        facts.docs += nested["docs"]
                facts.top_meta.setdefault(top, [])
                continue
            if ext in MODEL_EXTS:
                facts.models += 1
                facts.top[top] = facts.top.get(top, 0) + 1
            elif ext in IMAGE_EXTS:
                facts.images += 1
            elif ext in DOC_EXTS:
                facts.docs += 1
            else:
                facts.others += 1
            if ext in META_EXTS or PRODUCT_DOC.search(os.path.splitext(base)[0]):
                facts.top_meta.setdefault(top, []).append(base)
    except (ArchiveReadError, OSError):
        pass
    finally:
        if handle is not None:
            handle.close()
    return facts


def propose_archive(facts: ArchiveFacts) -> Tuple[List[Option], List[str]]:
    reasons: List[str] = []
    options: List[Option] = []
    root = facts.common_root()
    if root:
        reasons.append(f"every entry sits under one folder ({root!r}) - the archive wraps one product")
    for inner in facts.nested:
        if inner.get("models"):
            reasons.append(
                f"inner archive {inner['name']!r} holds {inner['models']} models, "
                f"{inner['images']} images - a zip of zips is still one product"
            )
        elif inner.get("too_large"):
            reasons.append(f"inner archive {inner['name']!r} is too large to inspect; counted as opaque")
        elif inner.get("unreadable"):
            reasons.append(f"inner archive {inner['name']!r} could not be read; counted as opaque")
    tops = facts.top_with_models()
    opaque = [n for n in facts.nested if n.get("too_large") or n.get("unreadable")]
    if facts.models == 0 and not opaque:
        options.append(Option("archive-leave", "leave alone", "no models inside",
                              "nothing to make a project from", 60))
        return options, reasons
    if facts.models == 0 and opaque:
        # The archive holds archives we chose not to read (5.35 GB in Vault's case).
        # An unread payload is still payload: offering "leave alone" here would tell
        # the operator there is nothing to import in a 6.5 GB download.
        reasons.append(
            f"{len(opaque)} inner archive(s) hold {sum(n.get('bytes', 0) for n in opaque) / 1e9:.2f} GB "
            f"that this read-only tool does not open - counted as payload, counts unknown"
        )
        options.append(Option(
            "archive-project",
            "one project from this archive (contents not inspected)",
            f"{len(facts.entries)} entries, {len(opaque)} inner archive(s), "
            f"{sum(n.get('bytes', 0) for n in opaque) / 1e9:.2f} GB of unread payload",
            "unpack, then let the scan and the detector look at the files that appear",
            70,
        ))
        return options, reasons
    one = 45 + (15 if root else 0) + (10 if facts.docs else 0)
    options.append(Option(
        "archive-project",
        "one project from this archive",
        f"{facts.models} models, {facts.images} images, {facts.docs} docs"
        + (f", wrapped in {root!r}" if root else ""),
        "unpack into a folder named after the product, then move the zip inside it",
        one,
    ))
    if len(tops) >= 2:
        ids = [name for name, _ in tops if vendor_id(name)]
        split = 15 + (20 if ids else 0) + (15 if any(facts.top_meta.get(n) for n, _ in tops) else 0)
        if ids:
            reasons.append(f"{len(ids)} top-level folder(s) inside the zip carry a vendor id")
        options.append(Option(
            "archive-split",
            f"{len(tops)} projects from this archive",
            ", ".join(f"{name} ({count})" for name, count in tops[:6]),
            "one project per top-level folder inside the zip",
            split,
        ))
    options.sort(key=lambda o: (-o.score, o.shape))
    return options, reasons


def arrange_archive_moves(facts: "ArchiveFacts", chosen: str) -> List[dict]:
    """The one move an archive needs: unpack into the product folder, move the zip.

    The title runs BOTH strips: `product_title` removes a download site's code and
    `wrapper_title` the packaging tail, so `Vault Archive_18.11.2026.zip` and a
    `Vault Archive_18.11.2026/` extracted twin name ONE product folder - `Vault/` -
    and not two (correction 8).
    """
    if chosen != "archive-project":
        return []
    title = wrapper_title(product_title(facts.stem))
    return [{
        "from": facts.rel,
        "to": _rel_join(title, "_source", facts.name),
        "kind": "file",
    }]


def arrange_archive(facts: ArchiveFacts, chosen: str) -> List[str]:
    if chosen != "archive-project":
        return ["none: leave the archive where it is"]
    # The PRODUCT names the folder, never the archive's inner wrapper: `02_Fighter`
    # is a vendor's packaging, while "02_Some Maker - Fighter Tower" is the thing the
    # operator owns (owner ruling, Mf-0fd5: the archive title goes to the project).
    title = wrapper_title(product_title(facts.stem))
    root = facts.common_root()
    lines = [f'unpack into "{title}/" (one project)']
    if root:
        lines.append(f'drop the wrapper folder "{root}/" while unpacking')
    lines.append(f'then move the archive inside it: "{title}/_source/{facts.name}" (owner rule 2026-11-25)')
    lines.extend(_move_line(move) for move in arrange_archive_moves(facts, chosen))
    return lines




# --- scoring against the operator's own projects ---------------------------
#
# The rules above are heuristics argued from the corpus; this section is how they
# are held to it. Nothing here prints (Mf-yitm): the report is plain data so a test
# can assert the same scoring the CLI shows the operator.


def _label_row(root: str, label: dict, project_keys: Sequence[str]) -> dict:
    """One confirmed label scored against the rules, as plain data.

    `shape` is None for a key that is not on disk at all, so the renderer can keep
    printing a MISSING row without pretending a shape was measured.
    """
    key = label.get("key")
    expect = label.get("expect", "split")
    must = label.get("arrange_contains") or []
    path = os.path.join(root, key) if key else ""
    if not key or not os.path.isdir(path):
        return {
            "key": key, "expect": expect, "shape": None, "count": None,
            "arrange": [], "ok": False, "missing_arrange": list(must), "detail": "MISSING",
        }
    facts = measure(path, key)
    options, _reasons, _repo = propose(facts, project_keys=project_keys)
    chosen = options[0] if options else None
    shape = chosen.shape if chosen else "leave"
    count = len(facts.top_children_with_models())
    arrange = arrange_proposal(facts, shape)
    arrange_text = " | ".join(arrange)
    missing_arrange = [needle for needle in must if needle not in arrange_text]
    arrange_ok = not missing_arrange
    if expect == "arrange":
        # An arrange-only label asserts the arrangement and nothing about the shape:
        # the shape it rides on is still an open argument.
        ok = arrange_ok
        detail = f"arrange: {arrange_text[:90]}"
    elif expect == "split":
        ok = shape == "split-top-folders" and (
            not label.get("count") or count == label["count"]
        )
        detail = f"{shape} ({count} top folders, want {label.get('count', 'any')})"
    else:
        ok = shape in ONE_PROJECT_SHAPES
        detail = f"{shape}"
    if expect != "arrange":
        ok = ok and arrange_ok
        if not arrange_ok:
            detail += f"  [arrange missing {missing_arrange}]"
    return {
        "key": key, "expect": expect, "shape": shape, "count": count,
        "arrange": arrange, "ok": ok, "missing_arrange": missing_arrange, "detail": detail,
    }


def validate(root: str, labelled: Sequence[dict], project_keys: Sequence[str],
             labels: Sequence[dict] = ()) -> dict:
    """Score the rules against the operator's own projects. Returns plain data.

    151 labelled folders exist on the live library - each one a project the owner
    confirmed by creating it. That is the only ground truth available, and it is
    strong: if the rules would SPLIT one of them, the rules are wrong for the most
    common case in the house.

    Nothing here prints: the caller renders. `labels` is scored into one row per
    label, always (`shape` None when the folder is not on disk), so a label can
    never be silently skipped; `failures` counts the rows that are not ok.
    `labelled` is the input count, which the CLI header prints and which no other
    key can reproduce (an entry with no key is counted but produces no record).
    """
    agree: List[dict] = []
    disagree: List[dict] = []
    missing: List[dict] = []
    archive_scored: List[dict] = []
    archives: List[dict] = []
    for item in labelled:
        key = item.get("key")
        if not key:
            continue
        if key.startswith("archive:"):
            rel = key.split(":", 1)[1]
            path = os.path.join(root, rel)
            item = dict(item, archive=rel, exists=os.path.isfile(path))
            archives.append(item)
            if item["exists"]:
                afacts = measure_archive(path, rel)
                aopts, _ = propose_archive(afacts)
                archive_scored.append({
                    "key": key,
                    "chosen": aopts[0].shape if aopts else "leave",
                    "models": afacts.models,
                    "entries": len(afacts.entries),
                })
            continue
        path = os.path.join(root, key)
        if not os.path.isdir(path):
            missing.append(item)
            continue
        facts = measure(path, key)
        options, reasons, repo = propose(facts, project_keys=project_keys)
        chosen = options[0].shape if options else "leave"
        record = {
            "key": key,
            "project": item.get("project"),
            "chosen": chosen,
            "label": options[0].label if options else "nothing",
            "score": options[0].score if options else 0,
            "runner_up": (options[1].label, options[1].score) if len(options) > 1 else None,
            "reasons": reasons,
            "models": facts.models,
        }
        (agree if chosen in ONE_PROJECT_SHAPES else disagree).append(record)

    rows = [_label_row(root, label, project_keys) for label in labels]
    return {
        "labelled": len(labelled),
        "agree": agree,
        "disagree": disagree,
        "missing": missing,
        "archives": archives,
        "archive_scored": archive_scored,
        "labels": rows,
        "failures": sum(1 for row in rows if not row["ok"]),
    }


# --- placement ------------------------------------------------------------
#
# Mf-dkny: WHERE a project's folder should live, as one decision per row. The
# owner's rule is short - a maker's drop belongs under the maker, a download with no
# maker belongs under its site, and anything else belongs at the top level - and this
# section is that rule made reviewable: one read-only walk, one pure function, one
# row per proposed project, and a report the operator can argue with before anything
# moves.
#
# Read-only in the same sense as the rest of the engine: `scan_levels` walks
# directories, `measure` reads documents, `archive_census`/`harvest_documents` READ a
# `.zip` through `zipfile` and `io.BytesIO`, and NOTHING here renames, links, unlinks,
# mkdirs or writes a byte - no archive is ever extracted to disk, because the member
# is read into memory and handed to the existing readers. `placement()` never renames
# either: `proposed` is the parent folder joined with `facts.name` byte for byte, so a
# row that proposes no different parent reports `moves == 0` and a row that does
# reports `moves == 1`.
#
# Every decision carries its OWN rule set (`PLACEMENT_RULE_SET_STAMP`), never folded
# into `rule_set_tables()`: placement changes the tree's shape, not the detect
# ranking the API serves, so the served `/bundles/detect` stamp must not move when a
# placement rule changes. A test pins both stamps separately.
#
# Mf-sfid: a MAKER is not a VENDOR and a SYSTEM is not a MAKER. The live mount proves
# the difference: a SYSTEM is one publisher's product line - a line inside one
# maker's catalogue - so filing its children under a folder named after the line
# invents a maker that does not exist, and filing `System/Studio/` under
# `Studio/Studio` invents a folder for a folder. The separation is reviewable
# because makers and systems are two different ARGUMENTS (`LibraryVocabulary`), and
# the rule ids below are
# an ORDERED table (`PLACEMENT_RULES`) rather than a scatter of string literals,
# because a cascade whose ids collide cannot be diffed or versioned.

# The revision of the placement DECISION surface. It moves when a rule changes
# meaning in a way the tables cannot state - and it is what `CURATOR_VERSION`
# generalises for the whole engine.
#
# Version 3 is "vocabulary is data": the three name tables that used to live in this
# module are arguments now, so a row decided by `placement()` depends on what the
# caller passed, not on what this wheel shipped. That is a change in what a stamp
# can promise, which is exactly what this number records.
#
# Version 4 is `Mf-1ifv`: the `ancestor-maker` branch stopped proposing the folder's
# own spelling for an UNPROMOTED container and proposes the row's own parent instead.
# That is a CODE change and no table moved, which is why this number exists: the
# `placement_rule_set_stamp()` digest covers the constants only, so without a bump a
# fix like this one would recompute nothing - stored `impact_rows`/`impact_moves`
# measured under the old branch would keep serving pre-fix answers with `stale: false`.
# Version 5 is `Mf-10ov`: the hardcoded split-container folder name left the shipped
# tables and the configured import area is a per-library value; placement's split
# precedence and pile treatment changed code-only, which is why this moves.
# Version 6 is `Mf-snso`: the `import-area` rule appends to `PLACEMENT_RULES` and the
# filing override lifts projects strictly inside the configured import area out of
# it (under a confirmed maker, otherwise the top level with a confirm-maker note).
PLACEMENT_VERSION = "6"


def _vendor_key(name: str) -> str:
    """The folding every placement comparison uses: one space between words, no case.

    `_vendor_key("Some Maker") == _vendor_key("Some  Maker") == "some maker"`. This
    is the ONLY normaliser in the section - vocabulary keys, variant comparison and
    the maker mentions a document states all call it, so two spellings cannot
    disagree about what they are. It is defined this early because the declared
    tables below are built with it. The split-container/import-area match does NOT
    call it: a folder name compares by `curator_areas.area_key`.
    """
    return re.sub(r"[^a-z0-9]+", " ", (name or "").lower()).strip()


# Three entries sharing a name run in one folder is the smallest number that is
# evidence rather than a coincidence: a real library demonstrated one maker's drop
# prefix twelve times and another name three times, so 3 is the measured floor.
PLACEMENT_MIN_SIBLINGS = 3

# A creator is ATTRIBUTION, never a maker, unless the library corroborates it:
# three projects by the same creator in one folder is a body of work - a maker
# drop. One project by a creator is a credit line on THAT project, and filing it
# under the creator's name would invent a maker the library does not have.
PLACEMENT_CREATOR_CORROBORATION = 3

# Folders whose CHILDREN are the projects, not whose content is one project, are
# SPLIT CONTAINERS. The configured area is a per-library VALUE
# (`PlacementTunables.import_area`, shipped default `curator_areas.DEFAULT_IMPORT_AREA`),
# never a shipped rule table, so no folder name is hardcoded here.

def _split_name_match(path: str, names: Sequence[str]) -> bool:
    """True when `path` is ONE library-root folder NAME matching a split name.

    Single-component only: a path containing `/` or `\\` never matches, so a
    configured area `Inbox Pile` cannot match `Inbox/Pile` and a nested folder is
    never treated as the area. Comparison uses `curator_areas.area_key` (strip and
    casefold) and NEVER `_vendor_key`'s punctuation folding.
    """
    if not path or "/" in path or "\\" in path:
        return False
    keys = {
        curator_areas.area_key(name)
        for name in names
        if name and curator_areas.area_key(name)
    }
    return curator_areas.area_key(path) in keys


def is_import_area(path: str, import_area: str) -> bool:
    """True when `path` IS this library's configured import-area folder."""
    return bool(import_area) and _split_name_match(path, (import_area,))

# How deep the ONE vocabulary walk goes. The maker folders that matter are top
# level and one level inside them, so 3 covers '.' + maker + drop while keeping a
# 100k-entry mount finite. `row_source` records the depth and the counts the walk
# actually saw, so a shallow scan is auditable rather than invisible.
PLACEMENT_SCAN_DEPTH = 3

# The vocabulary this section used to carry as SOURCE is gone on purpose.
#
# Six maker names and one system name were declared here, measured on one operator's
# mount. For every other install they were meaningless and invisible: a maker the
# code did not know could never be confirmed, and a maker it did know was asserted
# without that operator's consent. Which makers and systems a library has is DATA,
# and it now arrives as `LibraryVocabulary` (see the top of this module). A fresh
# install therefore has NO makers and NO systems, and the twelve names one operator
# confirmed live in HIS database as ordinary rows - never in a wheel.
#
# What remains below is generic LANGUAGE knowledge only: packaging words, the
# provider site names, the attribution phrases. None of it claims any library's
# contents.

# Part/packaging vocabulary that can never be part of a mined maker run. A run is
# REJECTED when any of its tokens is here, because the live mount proves these are
# what a 3-sibling coincidence looks like: `Supported`, `Presupported`, `Bonus Set`,
# `Pack 1`, `Crew Base`, `Updated Files`. A token must also contain a letter
# (`01`, `2024`, `v2` are numbering, not names), which is checked separately.
#
# Mutation: drop this table and `X - Supported/A`, `X - Supported/B`,
# `X - Supported/C` promotes a maker called "X Supported".
MAKER_STOPWORDS = frozenset({
    "a", "all", "an", "and", "bonus", "box", "bundle", "bases", "base", "baseplate",
    "collection", "complete", "crew", "deluxe", "digital", "edition", "fdm", "file",
    "files", "for", "free", "from", "full", "kit", "model", "models", "new", "part",
    "parts", "pack", "packs", "pre", "print", "printed", "presupported", "resin",
    "rev", "series", "set", "sets", "stl", "support", "supported", "the", "unsupported",
    "update", "updated", "version", "vol", "volume", "wave", "with",
})

# Vendor beats site when a row has both: a maker drop IS the maker's product, and a
# site folder is for things whose only provenance is the download site. The keys are
# the provider names `_provider_for_host` returns; the values are what the report
# prints.
SITE_FOLDERS = {
    "thingiverse": "Thingiverse",
    "printables": "Printables",
    "myminifactory": "MyMiniFactory",
    "makerworld": "MakerWorld",
}

# The placement rules, IN ORDER, first match wins. Every `row(...)` call in
# `placement()` passes exactly one member, and the tuple itself enters
# `placement_tables()` as a LIST so the digest is order-sensitive: swapping two
# entries is a decision change and must move `CURATOR_VERSION`.
#
# The numeric labels the rules used to carry - 1, 2a, 2b, 2c, 2d, 2s, 3, 4 - survive
# only as rationale in the prose beside each branch: they COLLIDED (2a named both the
# ancestor rule and the ambiguous-vendor guard, 2b both the prefix rule and the
# two-makers guard) and a cascade whose ids collide cannot be diffed honestly.
PLACEMENT_RULES = (
    # 1. A top-level folder spelled two ways is one maker, not two folders.
    "casing-variant",
    # 2. An ancestor maker and the row's siblings disagreeing: decide nothing.
    "ambiguous-vendor",
    # 2a. The row already sits inside a maker folder - or IS one.
    "ancestor-maker",
    # 2b. The row's own name names two makers.
    "two-makers",
    # 2d. A document inside the row's archives (or a provider handle) names the maker.
    "document-maker",
    # 2b. The row's own name carries a maker run its siblings corroborate.
    "name-evidence",
    # 2c. A corroborated creator is a maker.
    "creator",
    # 3. A download whose only provenance is one site belongs under that site.
    "site",
    # 2s. Inside a declared SYSTEM folder with no maker evidence: stay put, say so.
    "system-hold",
    # 4. No evidence at all: the top level.
    "top-level",
    # 5. A row strictly inside the configured import area is filed out of it: under a
    #    CONFIRMED maker, otherwise lifted to the top level with a confirm-maker note.
    #    Applied AFTER the ten evidence rules by `_file_out_of_import()`.
    "import-area",
)

# The five classes of row the rules cannot decide, in report order. Always emitted,
# even when empty, so a report cannot make an undecided case look like no case.
# `system-unresolved` is the Mf-sfid addition: a row inside a declared SYSTEM folder
# that no document, name or provenance names a maker for.
UNDECIDED_CLASSES = ("casing-variant", "ambiguous-vendor", "two-vendors", "spans-folders",
                     "system-unresolved")
_UNDECIDED_WHY = {
    "casing-variant": "one maker appears under two spellings in one folder; the canonical "
                      "spelling is proposed and the other is listed, but nothing is merged",
    "ambiguous-vendor": "two rules name different makers, or the site candidates disagree; "
                        "the row is not moved until someone decides",
    "two-vendors": "the row's own name names two different makers, so it belongs under neither",
    "spans-folders": "an archive whose folder twin lives elsewhere: the project spans two "
                     "folders, so the row does not move",
    "system-unresolved": "the row sits inside a declared SYSTEM folder and nothing names its "
                         "maker: the system folder is not a maker, so the row stays put until "
                         "a document, a name or a handle names one",
}

# --- the bounded archive read (Mf-sfid) -----------------------------------
#
# The harvest is the main thing in the engine that opens an archive MEMBER, and it is
# bounded five ways so one 41-archive vendor folder cannot turn a dry run into a
# download. None of these caps touch `measure()` or the served detect path: they are
# reader caps for placement evidence, and they enter `placement_tables()` (the
# placement stamp) plus the DOC READER surface, never `rule_set_tables()`.
#
# Mf-s1e4 widened what these caps bound without changing any of them: the same budget
# now counts members read out of a `.7z`/`.rar`/`.tar` as out of a `.zip`, and two caps
# were added so the widening stays bounded - `PLACEMENT_ARCHIVE_TIME_SECONDS` because a
# subprocess or a pure-Python decoder can be slow where a central directory cannot, and
# `PLACEMENT_ARCHIVE_SPILL_MAX` because a member too big for memory is now parsed from
# a bounded scratch file rather than refused outright.
#
# Documents read per ROW, across every archive the row owns.
PLACEMENT_ARCHIVE_DOCS = 12
# Candidate members considered per ARCHIVE, before the row budget applies.
PLACEMENT_ARCHIVE_MEMBERS = 24
# Pages read from one PDF member. INDEPENDENT of `PDF_MAX_PAGES == 4`, which does NOT
# change: a maker line sits on page 6 of a 6-page instruction sheet and page 20 of a
# 51-document bundle, and widening the detect reader to see it would move
# `RULE_SET_STAMP` for a placement question.
PLACEMENT_MAKER_PDF_PAGES = 48
# Largest member read into memory. A single multi-gigabyte PDF inside an archive is
# recorded `skipped: "too-large"` rather than parsed, and a member between this and
# `PLACEMENT_ARCHIVE_SPILL_MAX` is spilled to scratch instead (`Mf-s1e4`). Before that
# ticket this comment also said a 160 GB `.7z` is never opened AT ALL: it is opened
# now, because the census reads its member listing - what stays bounded is the member
# read, never the container's size.
PLACEMENT_ARCHIVE_MEMBER_MAX = 16 * 1024 * 1024
# Wall clock for ONE archive handle (`Mf-s1e4`): its listing and every member read
# share one deadline, so a container cannot buy a fresh budget per member by listing
# quickly. `.7z`/`.rar` are read through a subprocess or a pure-Python decoder and
# neither can be trusted to be quick on a crafted container, so the read is bounded
# in TIME as well as bytes; a handle that spends the budget is recorded
# `skipped: "time-budget"` instead of pinning a pass.
PLACEMENT_ARCHIVE_TIME_SECONDS = 20
# Wall clock for ONE streamed member on the EXTRACT door. Ten minutes, not the
# twenty seconds above, because the two budgets answer different questions: the one
# above bounds a READ for evidence, while this one bounds writing a member a user
# asked for. One member may take ten minutes of wall clock on a slow container, and
# the extract door's own staging rollback is what makes an abandoned member free of
# consequence.
ARCHIVE_STREAM_TIME_SECONDS = 600
# Largest member SPILLED to the curator's scratch directory instead of being
# refused, for when the caller handed the harvest a scratch object. A member over
# `PLACEMENT_ARCHIVE_MEMBER_MAX` cannot be held in memory, so the choice is to
# parse it from a bounded spill file or to refuse it; 64 MiB is the point where a
# maker line in a scanned manual is still worth one file. Without a scratch object
# (the read-only CLI) the answer stays `too-large`.
PLACEMENT_ARCHIVE_SPILL_MAX = 64 * 1024 * 1024

# --- versions and the classified surfaces (Mf-sfid V-1..V-6) ---------------
#
# THE BUMP POLICY, three columns, and the module docstring carries the long form:
#   (a) a change to a DECISION - a rule, a threshold, a weight, the option set, the
#       ordering - bumps `CURATOR_VERSION`;
#   (b) a change to WHAT IS READ - which document kinds, PDF text extraction, the
#       `info.json`/HTML keys, any cap that changes what is read - bumps
#       `DOC_READER_VERSION`;
#   (c) a change to HOW A FACT IS DERIVED - `measure()`, twin verification,
#       dominance, provenance classification, a new fact field - bumps
#       `CURATOR_VERSION` because the decisions change, and ALSO `DOC_READER_VERSION`
#       when what is read moved with it.
# An app release that touches no rule bumps neither.
#
# Mf-e2ro bumps `CURATOR_VERSION` to 2 and moves `DOC_READER_VERSION` by NOTHING.
# That is bump-policy column 3: a NEW FACT FIELD (`Facts.systems`,
# `Facts.systems_unresolved`) is a decision-surface change - the review now
# proposes something it did not propose before - so the catalogue system the
# evidence names is a new input to what a create would write.
# `DOC_READER_VERSION` deliberately does NOT move because no document kind, page
# cap, extractor, size cap or character cap changed: the systems evidence is mined
# from text the reader was ALREADY extracting (the PDF page loop's text, the
# `_read_text_suggestions` buffer, the document names the walk already listed), so
# what is read is unchanged and nothing has to be re-peeked.
#
# The Mf-e2ro FIX-FORWARD bumps `CURATOR_VERSION` again, to 3, for the SAME column
# 3 reason and one more: a NEW TIER of evidence (`low` - the file and subdirectory
# names the walk already listed, and an archive's own filename) changes what the
# review PROPOSES, and `SYSTEM_BANDS` (the evidence ladder itself) enters
# `curator_surface()`. `DOC_READER_VERSION` stays 1 for exactly the same reason it
# did at 2: the entry names come from a directory listing the walk was ALREADY
# taking, and no document kind, page cap, extractor, size or character cap moved.
# The pins stay CONTIGUOUS - 1 and 2 keep their published digests (8c0e98d8 is a
# real commit with a real v2 surface, and rewriting pin 2 would erase the history
# contiguity depends on) and 3 is the new one.
#
# Mf-s1e4 is the FIRST ticket in this engine to move BOTH versions at once, and it is
# why they are two numbers rather than one. `DOC_READER_VERSION` goes to 2 because
# WHAT IS READ changed in three ways: new FORMATS (`.7z`/`.rar`/`.tar`, previously
# `format-unread` and never opened), new BACKENDS (`bsdtar` primary, `py7zr` fallback
# for `.7z`, so the same archive reads differently on two hosts), and the per-archive
# TIME BUDGET plus SPILL CAP, which decide that a member over the in-memory cap is
# parsed from a bounded file instead of refused. `CURATOR_VERSION` goes to 4 for
# column 3: `measure_archive()`/`archive_census()` now derive their facts through the
# opener, so an archive-only row's `models` comes from the member census instead of
# being 0 - a fact the decisions read, so a `.7z` row can change rule. Neither pin
# old value is rewritten: 4 and 2 are NEW KEYS, which IS the bump.
#
# The pins below are the guard. Each surface is digested with the module's own idiom
# (`json.dumps(sort_keys=True, separators)`, then sha256) and pinned PER VERSION, so
# the only green fix for a changed surface is a NEW KEY UNDER A NEW VERSION - which
# IS the bump - and deleting an old pin is red too. A lone unpinned literal could not
# tell "surface changed, version did not" from "both moved"; a checked-in JSON file
# would be a seventh artefact to keep in step.
#
# `Mf-im8f` is the version that makes the vocabulary an ARGUMENT. `CURATOR_VERSION`
# goes to 5 because a decision now reads the library's confirmed makers and systems
# (`LibraryVocabulary`) and its four thresholds (`PlacementTunables`) instead of three
# tables in this file - the same row, on the same bytes, can decide differently for
# two libraries, and an operator's confirmation must re-decide every cached row.
# `DOC_READER_VERSION` stays 2: no document kind, page cap, extractor or size cap
# moved. The page cap became a SETTING with the same default, which is why the reader
# surface digest did not move - and why raising it rides the peek axis instead.
#
# `Mf-1ifv` bumps `CURATOR_VERSION` to 6 for `Mf-im8f`'s reason and a sharper one:
# `PLACEMENT_VERSION` is IN this surface (it is a placement table), so the fix moves
# the digest, and an unpromoted container no longer naming a folder is a changed
# DECISION by any reading. It also has to move the STORED impact era, which is
# `f"{CURATOR_VERSION}:{PLACEMENT_RULE_SET_STAMP}"`: that stamp is a digest of the
# tables and this fix touches no table, so a code-only rule change is exactly the
# case the two numbers together have to catch.
#
# `Mf-y6hs` adds a FIFTH tunable (`container_min_children`) and moves NO pin: the
# number decides which folders the SUGGESTION QUEUE may propose as a container, so it
# changes the next `suggest()`/rebuild and no placement decision at all. It is
# therefore absent from `placement_tables()`, `rule_set_tables()`, this surface and
# `vocabulary_service._revision_payload()` - the decide-time numbers stay at three,
# and a new key here or there would make the pins below move for a queue setting.
#
# `Mf-10ov` bumps `CURATOR_VERSION` to 7 because the hardcoded split-container folder
# name left the shipped placement tables (`PLACEMENT_SPLIT_CONTAINERS` is gone; the
# configured import area is a per-library value) and placement's split precedence and
# pile treatment changed with it. `PLACEMENT_VERSION` moves with it, and the import
# area enters `vocabulary_service._revision_payload()` so a setting change re-decides.
#
# `Mf-snso` bumps `CURATOR_VERSION` to 8 because the `import-area` rule appends to
# `PLACEMENT_RULES`: a project or undecided directory strictly inside the configured
# import area is filed out of it (top level, or under a CONFIRMED maker), and an
# archive row whose destination would sit inside the area is proposed at the top
# level. `PLACEMENT_VERSION` moves to 6 with it.
#
# `Mf-o55s` moves NO pin and NO version, for `Mf-y6hs`'s reason: it makes a registered
# managed archive sitting directly in a folder count as a DROP in `container_counts()`,
# which is suggestion-only. `container_counts()` feeds only
# `vocabulary_service._derive()`/`suggest()` and the CLI's `run_root()`, and it is
# absent from `placement_tables()`, `rule_set_tables()`, this surface,
# `doc_reader_surface()` and `vocabulary_service._revision_payload()`. So
# `CURATOR_VERSION` stays 8, `PLACEMENT_VERSION` stays 6,
# `PLACEMENT_RULE_SET_STAMP`/`RULE_SET_*` stay put, `DOC_READER_VERSION` stays 2, the
# pins below are untouched (a new digest would repeat an old one, and bumping
# `CURATOR_VERSION` would wrongly mark every stored impact row rules-changed and
# re-decide caches though no placement decision moved) and the schema stays 24 because
# there is no migration.
CURATOR_VERSION = 8
DOC_READER_VERSION = 2
CURATOR_SURFACE_PINS = {
    1: "a26d55dd1da9bdefadd8e2bbd2fb709d93f42273fe8a53ced0a66c49ee0370b7",
    2: "946825d0cb17301c0e6dcaadba59cec4088de42a3649359caadc75f4d948036c",
    3: "d189c169ac80a672306516ce14aac1a24245aa09afc865f340add42775b2203a",
    # 4 repeats 3's digest, and that is the honest value: `Mf-s1e4` moved no decision
    # TABLE - the two new caps are reader keys, excluded from this surface - so the
    # v4 bump is column 3 in its purest form, a fact now DERIVED from a source it was
    # not derived from before. A digest that changed here would mean a rule moved,
    # which it did not; a test that expects a new number is asking the pin to lie.
    4: "d189c169ac80a672306516ce14aac1a24245aa09afc865f340add42775b2203a",
    # 5 DROPS three keys (`MAKER_CANONICAL`, `SYSTEM_NAMES`, `SYSTEM_MAKER`) and
    # `SYSTEMS`/`SYSTEM_ALIASES`: they were one library's contents. The digest moving
    # is the proof that a rule table left the engine, and the ONLY green fix for it is
    # this new key under this new version.
    5: "a6b1f1c62bc3c2ab899e43fdde58bfe67bbfbda988f0b3744aad73e74ab93d22",
    # 6 moves because `PLACEMENT_VERSION` - a key of this surface - went 3 -> 4 for
    # the `ancestor-maker` fix: an unpromoted container no longer proposes a folder.
    # No TABLE changed, so 5 and 6 differ only through that version string; the
    # placement stamp moved with it, and both had to, or stored impact rows measured
    # under the old branch would stay `stale: false`.
    6: "880130ce2c0c408f24d5f4dd3605107af9709381224aaabc59b91807cfac479d",
    # 7 moves because `PLACEMENT_SPLIT_CONTAINERS` left `placement_tables()` (the
    # configured import area is a per-library value now, never a shipped table) and
    # `PLACEMENT_VERSION` went 4 -> 5 with the split precedence/pile change.
    7: "b749b21ae21da6cb0665f51b2275d60e384f7b74cc4d94c6af45e47f3b6e4939",
    # 8 moves because `PLACEMENT_RULES` gained the `import-area` rule and
    # `PLACEMENT_VERSION` went 5 -> 6 for the import-area filing override (Mf-snso).
    8: "92ba1cdf1878682d472aa3a18931b01d589cc900d4641eb65b3de5dea69cb666",
}
DOC_READER_SURFACE_PINS = {
    1: "7d34e9d5baaac1aba70e3a91dc8ebade7d95db7fa1c331dbf6a44829621df09d",
    # 2 adds the six reader caps (`PLACEMENT_ARCHIVE_TIME_SECONDS`,
    # `PLACEMENT_ARCHIVE_SPILL_MAX`) beside the four that were already here.
    2: "b834ba875baad843ad4315a287d2070584c41cedb239ccee29cf1cb9e6a4e478",
}

# The six placement caps that decide WHAT IS READ. Everything else in
# `placement_tables()` decides WHERE A ROW GOES. The time budget and the spill cap
# joined at `Mf-s1e4`: `PLACEMENT_ARCHIVE_TIME_SECONDS` decides which archives are
# abandoned unread, and `PLACEMENT_ARCHIVE_SPILL_MAX` decides which members are
# parsed at all, so both change what a row's evidence IS.
READER_PLACEMENT_KEYS = frozenset({
    "PLACEMENT_ARCHIVE_DOCS",
    "PLACEMENT_ARCHIVE_MEMBERS",
    "PLACEMENT_MAKER_PDF_PAGES",
    "PLACEMENT_ARCHIVE_MEMBER_MAX",
    "PLACEMENT_ARCHIVE_TIME_SECONDS",
    "PLACEMENT_ARCHIVE_SPILL_MAX",
})

# The nine detect tables that decide WHAT IS READ. Everything else in
# `rule_set_tables()` decides a row.
READER_RULE_SET_KEYS = frozenset({
    "PDF_MAX_PAGES",
    "PDF_MAX_BYTES",
    "TEXT_MAX_BYTES",
    "DOC_CHAR_CAP",
    "DOCS_MAX_PER_FOLDER",
    "PDF_DOCUMENTS_ENABLED",
    "DOC_EXTS",
    "META_EXTS",
    "ARCHIVE_EXTS",
})

# Bounded-WORK constants that appear in `rule_set_tables()` and are deliberately in
# NEITHER surface: they cap how long a walk may run, not what it decides. Deciding
# they matter would red the digest on every performance tweak and teach blind bumps.
EXCLUDED_RULE_SET_KEYS = frozenset({
    "GROUPS_MAX_DEPTH",
    "GROUPS_MAX_CHILDREN",
    "GIT_MAX_TRACKED",
    "GIT_MAX_UNTRACKED",
    "GIT_TIMEOUT_SECONDS",
})


def _token_prefix(left: str, right: str) -> bool:
    """True when one folded name is a prefix of the other, on TOKEN boundaries.

    Token boundaries, not characters: `some maker` is a prefix of
    `some maker streets`, while `some` is not a prefix of `somebody`.
    """
    left_tokens, right_tokens = left.split(), right.split()
    if not left_tokens or not right_tokens:
        return False
    return left_tokens[: len(right_tokens)] == right_tokens or right_tokens[: len(left_tokens)] == left_tokens


def _key_in(folded: str, key: str) -> bool:
    """True when `key` appears as a whole-token RUN inside the folded text."""
    tokens = folded.split()
    key_tokens = key.split()
    if not key_tokens or len(key_tokens) > len(tokens):
        return False
    for start in range(len(tokens) - len(key_tokens) + 1):
        if tokens[start:start + len(key_tokens)] == key_tokens:
            return True
    return False


def _parent_of(rel: str) -> str:
    """The storage-relative parent of a row path; empty at the top level."""
    cleaned = (rel or "").strip("/")
    if "/" not in cleaned:
        return ""
    return cleaned.rsplit("/", 1)[0]


def fold_name(name: str) -> str:
    """The PUBLIC name of the ONE normaliser every vocabulary comparison uses.

    `_vendor_key` is the implementation and stays private to this module's internals;
    the app's vocabulary tables and the review queue fold through THIS, so a name the
    operator typed and a name the walk found cannot disagree about what they are.
    """
    return _vendor_key(name)


# The leet fold: a digit a person typed IN PLACE OF a letter. It only ever fires
# inside a token that also contains a letter, so `v3llm00r` becomes `vellmoor`
# while `bot 1`, `wave 5` and `set 0` stay exactly what they are. Mutation: fold
# digits unconditionally and a part number, a wave number and a set number all
# become words, which is the collision this table's letter test exists to prevent.
_LEET_FOLD = str.maketrans({
    "3": "e", "0": "o", "1": "l", "5": "s", "7": "t", "4": "a", "8": "b", "9": "g",
})


def vocab_key(name: str) -> str:
    """The SUGGESTION key: `_vendor_key` plus the leet fold, and nothing else.

    This is NOT `fold_name` and must never become it. `_vendor_key` keys PLACEMENT -
    `LibraryVocabulary.makers`/`systems`/`rejected`/`aliases`, `_key_in`,
    `_token_prefix`, `_variant_reason`, `placement_variants` and `placement()` - and a
    `1 -> l` in that fold would collide `Bot 1` with `Bot L`, and `Wave 5` with
    `Wave S`, inside product and part names, across every placement rule. A digit is a
    typo for a letter in the name of a COMPANY; it is a number in the name of a
    release.

    Four things use this key: the `maker_vocabulary` suggestions collapse, the
    suggestion-row identity in `vocabulary_service` (which is where the rename/add
    duplicate checks and a refused pair's key live, all of them suggestion facts), the
    similarity keys, and the `signpost` ANNOTATION a review row is read with - the last
    of them read-only, but the reason it belongs here is the reason the first three do:
    a row's identity IS its vocab key, so its rank has to be a fact about the NAME and
    not about which of its spellings won the witness count. Everything that decides
    WHERE a row goes keeps reading `fold_name`.

    Idempotent and lossless: `vocab_key(vocab_key(x)) == vocab_key(x)` because the
    fold only ever produces letters, and the original spelling is never discarded -
    the key is a comparison, and the spelling the tree used rides beside it.

    Mutation: apply the fold to placement and a `Wave 5` folder is filed as `wave s`
    one release after it worked; apply it to a pure numeric token and `Bot 1` becomes
    `bot l`, which is a different maker's name rather than a mistyping of this one.
    """
    key = _vendor_key(name)
    if not key:
        return key
    folded: List[str] = []
    for token in key.split():
        if any("a" <= char <= "z" for char in token):
            token = token.translate(_LEET_FOLD)
        folded.append(token)
    return " ".join(folded)


def vendor_prefix(name: str) -> Optional[str]:
    """The leading token run of an entry name, as display text, or None.

    A maker drop names itself `<maker> - <product>`: cut at the first separator
    (` - `, `_` or `-`, whichever comes first) and keep what is left in its original
    casing with whitespace collapsed. Fewer than two tokens surviving is not a maker
    - `01_Some Maker - Wizard Tower` cuts to `01` and `2493386_Moai_statue_...` to
    `2493386`, and neither names a maker - so both return None.
    """
    text = (name or "").strip()
    if not text:
        return None
    cut: Optional[int] = None
    for separator in (" - ", "_", "-"):
        index = text.find(separator)
        if index != -1 and (cut is None or index < cut):
            cut = index
    head = text if cut is None else text[:cut]
    head = re.sub(r"\s+", " ", head).strip(" ._-")
    # An apostrophe inside a word stays (`Val'dor`), a standalone one separates
    # (`Some 'n Maker` -> Some, n, Maker).
    tokens = [token.strip("'") for token in re.split(r"[^A-Za-z0-9']+", head)]
    if len([token for token in tokens if token]) < 2:
        return None
    return head or None


def _maker_token_ok(token: str) -> bool:
    """Whether one token may sit in a mined maker run.

    Two rejection rules, both measured: a token must contain a LETTER (`01`, `2024`,
    `v2` are numbering, not names) and must not be a packaging word
    (`MAKER_STOPWORDS`). Mutation: accept numeric tokens and `01_Some Maker - X` mines
    `01 Some`.
    """
    if not token or not any(char.isalpha() for char in token):
        return False
    return token.lower() not in MAKER_STOPWORDS


def maker_tokens(name: str) -> List[dict]:
    """The maker-shaped token runs in a name, at ANY offset: prefix, middle or suffix.

    A maker is not always first. `23_Some Maker - X Tower` keeps its maker in the
    MIDDLE, and `Collection - Some Maker` at the end, so a prefix-only reader misses
    both - which is why one real family was invisible. Each run is 2..4
    consecutive tokens, and a run is rejected outright when any of its tokens is
    numeric-only or a packaging word (`MAKER_STOPWORDS`), because `Supported Rider
    Pack` and `Crew Base 01` are what a run without that filter invents.

    Returns `[{"key", "display", "position"}]` with `key` folded by `_vendor_key`,
    `display` the run in its ORIGINAL casing (so the report proposes `Some Maker`, not
    `some maker`) and `position` one of `prefix`/`middle`/`suffix`. Duplicates by
    `(key, position)` are dropped, so one name cannot witness its own run twice.

    Mutation: read only the prefix and a maker that sits in the middle of a name
    collapses to no evidence at all.
    """
    raw = re.findall(r"[A-Za-z0-9']+", name or "")
    tokens = [token.replace("'", "") for token in raw]
    total = len(tokens)
    found: List[dict] = []
    seen = set()
    for size in range(2, 5):
        for start in range(total - size + 1):
            run = tokens[start:start + size]
            if any(not _maker_token_ok(token) for token in run):
                continue
            display = " ".join(part for part in raw[start:start + size])
            key = _vendor_key(display)
            if not key:
                continue
            if start == 0:
                position = "prefix"
            elif start + size == total:
                position = "suffix"
            else:
                position = "middle"
            if (key, position) in seen:
                continue
            seen.add((key, position))
            found.append({"key": key, "display": display, "position": position})
    return found


# --- the SUGGESTION surface's own gates (Mf-994l, queue only) ----------------
#
# Everything between here and `maker_vocabulary_groups()` sits on the SUGGESTED
# half of the vocabulary and nowhere else. `groups`/`makers`/`candidates` - the
# three maps `placement()` decides from - are still built from `MAKER_STOPWORDS`
# and `maker_tokens()` exactly as they were, so no rule below can move a file.
# That separation is the REASON the ticket's part words went into
# `maker_signposts.MAKER_NEGATIVE_SIGNPOSTS` and not into `MAKER_STOPWORDS`:
# the stopword table reaches placement through `_maker_token_ok` ->
# `maker_tokens` -> `_sibling_run`/`_ancestor_maker` and is captured in
# `placement_tables()`, so widening it would move `PLACEMENT_RULE_SET_STAMP`, the
# parent, the rule and the moves of every cached row - for a queue tidy-up.

#: Tokens that QUALIFY a name instead of naming anything: a roman numeral or a
#: side. `l`, `r` and the rest of the alphabet are caught by the single-letter
#: rule below, so this list holds only the multi-character ones. A run carrying
#: one of these is a variant of something else (`Crate Left`, `Watchtower v2`),
#: never a company, and it is refused rather than ranked low - the ticket's
#: complaint is that noise at the TOP of a list is worse than a shorter list.
MAKER_QUALIFIER_TOKENS = frozenset({"ii", "iii", "iv", "left", "right", "v1", "v2"})

#: Directory names that are the APP's OWN areas, for the SUGGESTION QUEUE only.
#:
#: A superset of `APP_OWNED` (which is a PLACEMENT table and is read by the walk
#: itself) plus `library_scan.RESERVED_DIRS` and the staging names the app manages:
#: `bundles`, `_source`. `.snapshots` is kept by the owner's ruling and has no
#: creator anywhere in this repo - the snapshot store's own constant is
#: `snapshots.SNAPSHOT_DIRNAME = ".snap"` - and it is dot-hidden by
#: `_place_visible` anyway.
#:
#: The TWO names that are NOT app-owned are deliberately absent, and their new homes
#: are named here so nobody re-adds either: `unsorted` is a legacy PLACE, refused
#: with its contents by `MAKER_LEGACY_APP_BUCKETS` beside this table; `import` is the
#: owner's own folder and is refused only as a generic queue WORD, in
#: `MAKER_CATEGORY_TOKENS` - it is NOT a place refusal, so everything under
#: `import/` is ordinary library content.
#:
#: This is NOT `APP_OWNED` and must never be merged into it: `APP_OWNED` is in
#: `rule_set_tables()` (so widening it moves `RULE_SET_STAMP`) and is read by
#: `vocabulary_service._place_visible`/`_place_coverable` (so a name added there
#: stops being a level the walk covers, and the rebuild would SKIP a stale row under
#: it instead of deleting it). `import` therefore stays visible and coverable - a
#: placement question.
#: Casefolded, because the check is made against a full library-relative path.
MAKER_APP_OWNED = frozenset({
    "thumbs", ".incoming", ".trash", "recovered", ".snapshots",
    "bundles", "_source",
})

#: Historic PRE-FORK MakersVault buckets: a PLACE refusal, and the bucket's CONTENTS
#: are refused with it.
#:
#: `unsorted` is a historic pre-fork MakersVault bucket (deleted folders used to move
#: files there); code gone; only libraries carried over from that era have one. The
#: tree under it is NOT library evidence - the old app moved files there, so it is not
#: the owner's own structure - and neither the bucket nor anything inside it may be
#: proposed. `import` is NOT in this set: it is the owner's own folder, ordinary
#: library content, refused only as a queue WORD (`MAKER_CATEGORY_TOKENS`).
#:
#: Witness lines for the shape the old app left behind are in ADR 0010. Kept OUT of
#: `MAKER_APP_OWNED` and out of every decide-time table: a legacy bucket is a question
#: about the QUEUE, so this set is in neither `rule_set_tables()` nor
#: `placement_tables()`. Casefolded, like `MAKER_APP_OWNED`.
MAKER_LEGACY_APP_BUCKETS = frozenset({"unsorted"})

#: The words that name a CATEGORY rather than a maker, and the one phrase that does
#: the same. A run CARRYING one is refused hard by the queue (dropped, not merely
#: ranked low) - the widened negative lexicon above only LOWERS the rank of a mixed
#: run, because `suggestion_gate`'s part-word rule fires only when EVERY token is a
#: negative one, which `Misc Creatures` and `Themed Latches` are not. `unknown
#: origin` is a phrase, so no single-token table can state it; a leading `themed <x>`
#: is already covered by the `themed` token.
#:
#: SEVEN words, and TWO different kinds. `themes`, `themed`, `modifications`,
#: `papercraft`, `appendix` and `misc` name a CATEGORY and are also in
#: `maker_signposts.MAKER_NEGATIVE_SIGNPOSTS`, so they steer a mixed run's RANK as
#: well as being hard-dropped. `import` is NOT a category and is NOT in the lexicon:
#: it is a generic English word - the owner's own folder of untriaged downloads - and
#: it is a queue-only hard-drop word that moves no rank and no stamp. Widening
#: `MAKER_NEGATIVE_SIGNPOSTS` with it would move `signpost_stamp` and every row's
#: `rank_stamp`.
#:
#: `unsorted` is deliberately NOT here: the owner ruled it a PLACE, refused together
#: with its contents by `MAKER_LEGACY_APP_BUCKETS`, which is the stricter exclusion.
#:
#: Queue-only, like `MAKER_APP_OWNED`: neither list is in `MAKER_STOPWORDS`, so
#: neither reaches `_maker_token_ok` -> `_sibling_run` -> placement, and neither is
#: in `placement_tables()` or `rule_set_tables()`.
MAKER_CATEGORY_TOKENS = frozenset({
    "themes", "themed", "modifications", "papercraft", "appendix", "misc", "import",
})
MAKER_CATEGORY_PHRASES: Tuple[Tuple[str, ...], ...] = (("unknown", "origin"),)

#: The reason codes `suggestion_refusal()` and `suggestion_gate()` return, in the
#: order they are asked, so two reports of the same name cannot disagree about
#: which gate killed it. `part-words` is the one SILENT drop (the ticket: "a
#: component and is dropped silently (not queued for rejection)") - it is
#: recorded in the ledger the CLI prints and added to no list anywhere.
#: `category-word`/`category-phrase` (`Mf-y6hs`; `import` joined the word table in
#: `Mf-csfr`, and `unsorted` is deliberately not in it - it is a place) are asked
#: after `part-words` and before `no-vendor-prefix`: a category word is a POSITIVE
#: reason the run is not a name, so it must not be reported as the weaker "the name
#: has no vendor prefix".
SUGGESTION_GATES = (
    "no-token-window",
    "numeric-token",
    "packaging-word",
    "single-letter",
    "bare-qualifier",
    "part-words",
    "category-word",
    "category-phrase",
    "no-vendor-prefix",
)


def _category_phrase(tokens: Sequence[str]) -> bool:
    """Whether a folded token list carries one of `MAKER_CATEGORY_PHRASES`."""
    for phrase in MAKER_CATEGORY_PHRASES:
        size = len(phrase)
        if not size:
            continue
        for index in range(len(tokens) - size + 1):
            if tuple(tokens[index:index + size]) == phrase:
                return True
    return False


#: One leading numeric-only token and its separator, stripped ONCE by
#: `_suggestion_prefix`:
#: `01_Kestrel Works - Wizard Tower` -> `Kestrel Works - Wizard Tower`.
_LEADING_NUMERIC_PREFIX = re.compile(r"^\s*\d+[\s_.\-]+")


def _suggestion_prefix(name: str) -> Optional[str]:
    """`vendor_prefix()` for the QUEUE only, with one leading numeric token stripped.

    A library numbers its drops (`01_Kestrel Works - Wizard Tower`), and
    `vendor_prefix()` cuts at the `_` to a single token `01` and answers None - so
    every numbered project root of one family spells its run once, each at one
    witness, and the whole family falls to the per-level floor. Retried ONCE with one
    leading numeric-only token and its separator removed.

    Queue-only, and deliberately NOT a change to `vendor_prefix()`: `vendor_prefix`
    also decides PLACEMENT, so its behaviour and every placement decision stay exactly
    as they are.
    """
    prefix = vendor_prefix(name)
    if prefix is not None:
        return prefix
    stripped = _LEADING_NUMERIC_PREFIX.sub("", name or "", count=1)
    if stripped == name:
        return None
    return vendor_prefix(stripped)


def _maker_path_refused(entry_path: str, scope: str = "") -> bool:
    """Whether a FULL library-relative path sits inside a refused PLACE.

    The places are `MAKER_APP_OWNED | MAKER_LEGACY_APP_BUCKETS`: the seven live app
    areas and the one legacy bucket, each refused with its CONTENTS.

    The FULL path, not the walk-relative one, and that is the whole point: a scoped
    run (`scope="thumbs"`, or `scope="unsorted"`) strips the scope prefix off every
    level path, so an entry inside the app's own area would read as `SomeDrop` and be
    proposed from a folder the queue must not mine. Asked of the scope prefix PLUS
    the entry. `scope="import"` is now an ORDINARY scope: `import` is the owner's own
    folder, refused only as a queue word, so its contents are library evidence.
    """
    full = "/".join(part for part in (scope.strip("/"), entry_path) if part)
    return any(
        part.casefold() in (MAKER_APP_OWNED | MAKER_LEGACY_APP_BUCKETS)
        for part in full.split("/") if part
    )


def _entry_run_name(entry: dict) -> str:
    """The name a suggestion run is mined from: a file's STEM, never its extension.

    `Chosen.zip` is not a maker called `Chosen Zip`, and mining the extension let
    it be one; a directory keeps its whole name because it has no extension to
    mine. This is a rule about the SUGGESTION half only - `groups` reads the walk
    record verbatim, and changing that would change placement.
    """
    name = entry.get("name") or ""
    if entry.get("kind") == "file":
        return os.path.splitext(name)[0]
    return name


def _container_name_shape(tokens: Sequence[str]) -> Optional[str]:
    """The two NAME SHAPES the container tier may admit with no surviving run (`Mf-qfok`).

    `tokens` is `suggestion_refusal()`'s own token list - `[A-Za-z0-9']+` runs with the
    apostrophes stripped - because a second extraction here would answer a different
    question from the gate it relaxes. `Mf-qfok` admits a container folder whose whole
    name has no 2-4 token window `maker_tokens()` can keep, and such a name has exactly
    two shapes:

    * `"single"` - ONE token carrying a letter (`Kestrel`): a folder holding the floor's
      drops is a maker whatever its token count;
    * `"trailing"` - two or more tokens whose LAST is a one- or two-digit number and
      whose earlier tokens all carry a letter (`Kestrel 8`, `Kestrel Works 12`): a short
      trailing number is a name, a release number is not.

    `None` for everything else, and the negatives are the point: a pure-numeric single
    token (`8`), a three-digit tail (`Kestrel 123`), two numeric tokens (`Kestrel 8 9`)
    and an ordinary multi-token name (`Kestrel Works`) are NOT shapes this rule relaxes.

    Pure, and queue-only: it is read by `suggestion_refusal()` at `tier="container"`
    and nowhere else.
    """
    if len(tokens) == 1:
        return "single" if any(char.isalpha() for char in tokens[0]) else None
    if len(tokens) >= 2:
        if not re.fullmatch(r"\d{1,2}", tokens[-1]):
            return None
        if all(any(char.isalpha() for char in token) for token in tokens[:-1]):
            return "trailing"
    return None


def suggestion_refusal(name: str, signposts=None, *, tier: Optional[str] = None) -> Optional[str]:
    """Why this NAME may not be proposed at all, or `None` when it may.

    A pure function of the name, and that is the point: it is the gate the scan
    applies, the answer `--explain` gives for a name that is ABSENT (a name that
    cannot be explained is the next invisible bug), and the predicate a stored
    queue row is withdrawn by. The name must be a RUN display - what the tree
    spells - never a whole drop name, because these gates are about the words a
    maker is called and a drop's name carries its product too.

    The order is `SUGGESTION_GATES`' order and is part of the answer, so a report
    counting "how many went by which gate" is reproducible. `numeric-token` and
    `packaging-word` are PRE-gates: `_maker_token_ok` already refuses those runs
    inside `maker_tokens()`, which is why they are asked first here - a bucket
    must not claim a name the older rule already removed.

    There is deliberately NO digit-LEADING gate. A studio can be called `3D ...` and a
    scale can be written `28mm ...`, and no rule on the shape of the FIRST TOKEN tells
    the two apart, so the digit-leading family is left in the queue and recorded as a
    refused-by-decision residual instead of being guessed at.

    `tier` (`Mf-qfok`) is the ONE relaxation: `tier="container"` is the answer for a
    name a CONTAINER folder's drop count admitted, and there it skips exactly three
    gates - `no-token-window` when `_container_name_shape()` reads `"single"`,
    `numeric-token` when it reads `"trailing"`, and `no-vendor-prefix` whenever a shape
    was recognised. Every other gate, and the ORDER of all of them, is unchanged, and
    the default (`tier=None`) is byte-identical to the answer before this ticket: the
    harness's `gate_verdict()`/`gate_tally()` and `suggest()`'s withdrawal pass keep
    that default on purpose. A container folder with no surviving token run is admitted
    under its whole name; a name with no container evidence behind it is refused
    exactly as before.
    """
    resolved = maker_signposts.DEFAULT_SIGNPOSTS if signposts is None else signposts
    tokens = [token.replace("'", "") for token in re.findall(r"[A-Za-z0-9']+", name or "")]
    shape = _container_name_shape(tokens) if tier == "container" else None
    if len(tokens) < 2 and shape != "single":
        return "no-token-window"
    if any(not any(char.isalpha() for char in token) for token in tokens) and shape != "trailing":
        return "numeric-token"
    if any(token.lower() in MAKER_STOPWORDS for token in tokens):
        return "packaging-word"
    folded = [token.lower() for token in tokens]
    for index, token in enumerate(folded):
        if len(token) == 1 and token.isalpha() and (len(folded) == 2 or index == len(folded) - 1):
            return "single-letter"
    if any(token in MAKER_QUALIFIER_TOKENS for token in folded):
        return "bare-qualifier"
    if all(token in resolved.negative for token in folded):
        return "part-words"
    if any(token in MAKER_CATEGORY_TOKENS for token in folded):
        return "category-word"
    if _category_phrase(folded):
        return "category-phrase"
    if vendor_prefix(name) is None and shape is None:
        return "no-vendor-prefix"
    return None


def suggestion_gate(runs: Sequence[dict], signposts=None) -> Tuple[List[dict], List[dict]]:
    """The runs that may be PROPOSED, and one ledger entry for each refused one.

    Applied to EVERY run of an entry BEFORE `best_run`, and that ordering is the
    whole repair: `best_run` picks the highest `points` and `points` rewards the
    SHORTER run, so gating AFTERWARDS would degrade a three-token company name to the
    two-token run inside it - and that shorter run ends in a single letter, which is
    exactly the shape this gate refuses. Gate first: the surviving set is ranked, and
    the longer run the tree actually spells then wins.

    Returns `(kept, refused)` where `refused` is `[{"display", "key",
    "reason"}]` - a DIAGNOSTIC ledger. Nothing is written from it and no name is
    queued for rejection from it; `part-words` in particular is the ticket's
    "dropped silently", and silence means the operator is not asked to refuse a
    component, not that the reason is unknowable.
    """
    resolved = maker_signposts.DEFAULT_SIGNPOSTS if signposts is None else signposts
    kept: List[dict] = []
    refused: List[dict] = []
    for run in runs:
        tokens = [token for token in run["key"].split() if token]
        reason: Optional[str] = None
        for index, token in enumerate(tokens):
            if len(token) == 1 and token.isalpha() and (
                len(tokens) == 2 or index == len(tokens) - 1
            ):
                reason = "single-letter"
                break
        if reason is None and any(token in MAKER_QUALIFIER_TOKENS for token in tokens):
            reason = "bare-qualifier"
        if reason is None and tokens and all(token in resolved.negative for token in tokens):
            reason = "part-words"
        if reason is None and any(token in MAKER_CATEGORY_TOKENS for token in tokens):
            reason = "category-word"
        if reason is None and _category_phrase(tokens):
            reason = "category-phrase"
        if reason is None:
            kept.append(run)
            continue
        refused.append({"display": run["display"], "key": run["key"], "reason": reason})
    return kept, refused


def suggestion_admission(entry_path: str, projects) -> Optional[str]:
    """Which project-scope tier admits one ENTRY, or `None` when none does.

    Admission is per ENTRY. `Mf-994l` answered three things here and `Mf-y6hs`
    retires one of them: the `ancestor` answer - "the entry is a STRICT ancestor of
    at least one project root" - is GONE, because a folder above the projects is a
    container at best and a coincidence at worst, and the rule that admitted it
    single-handedly proposed `marble machine` and `xbox360 shell` from a folder
    that merely held a project. What is left:

    * `"tree"` - the entry IS a project root;
    * `None` - anything else, including every entry strictly INSIDE a project root
      (`_inside_project()` is the predicate for that case, and `_suggested_entry()`
      is where it refuses). A name in a project's own subtree is a component of
      that project (`Hand L`, `Hand R`).

    A container of drop folders is now admitted by `container_counts()` instead, and
    a document that names a name is evaluated BEFORE any scope refusal, so retiring
    this answer loses no name it should have kept.

    `projects` is `None` when the caller knows no topology - a bare
    `maker_vocabulary()` call, a fresh install, the engine's own unit tests - and
    then admission is OFF and every entry may be proposed, exactly as before this
    ticket. That is a SEPARATE switch from the token gates above, which always run.
    """
    if projects is None:
        return "tree"
    roots = {root for root in projects if root}
    if entry_path in roots:
        return "tree"
    return None


def _inside_project(entry_path: str, projects) -> bool:
    """True when a walk-relative entry is STRICTLY INSIDE one project root.

    The other half of `suggestion_admission()`: that one answers whether an entry
    IS a project, this one whether it is a COMPONENT of one. A project's own subtree
    holds hands, lids and bases, so nothing inside it is proposed - unless a document
    that ADMITS a name says otherwise, which `_suggested_entry()` checks first.
    """
    if projects is None or not entry_path:
        return False
    return any(
        entry_path.startswith(root + "/") for root in projects if root
    )


def _compact(value: str) -> str:
    """A name with everything but letters and digits removed, lowercased.

    The comparison a DOCUMENT and a FOLDER are matched by: a PDF that writes a
    company's name with no spaces, and its `@handle`, documents a FOLDER that spells
    the same name with spaces, and nothing short of a separator-blind comparison says
    so. The same compaction `_handle_key` already uses, so the
    handle space and the document space agree about what one name is.
    """
    return re.sub(r"[^a-z0-9]+", "", (value or "").lower())


def document_statements(facts_list: Sequence[object]) -> List[dict]:
    """Every maker a CACHED fact bag states a document named, and where.

    Reads `metadata` and `provenance` only - the two fields the readers already
    fill - so it opens no document, parses nothing and cannot fail on a mount
    that went away. That is a hard contract, not an optimisation: `suggest()`
    runs on every pass and `test_vocabulary_service.py`'s monkeypatch bomb fails
    the run if any live reader is touched.

    Two kinds, and their STRENGTH differs on purpose:

    * `handle` - a provider profile URL (`provenance.unresolved`, which
      `_offer_provenance` already records) or an `@name` the text states
      (`metadata.handle`). A handle is a CLAIM ABOUT OWNERSHIP, so it may ADMIT
      a name;
    * `creator` - a document's Author or a `created by` line. A creator is
      ATTRIBUTION, and one PDF's Author must not become a maker the library does
      not have, so it may only CORROBORATE a name the tree already demonstrates.

    `where` is the reader's own location string, which already carries the page
    (`flyer.pdf p2`) because that is what `_parse_vendor_text` was handed.
    """
    statements: List[dict] = []
    seen = set()
    for facts in facts_list:
        if facts is None:
            continue
        metadata = getattr(facts, "metadata", None) or {}
        handle = metadata.get("handle") or {}
        if handle.get("value"):
            item = {"name": str(handle["value"]), "kind": "handle",
                    "where": str(handle.get("where") or ""), "admits": True}
            if _compact(item["name"]) and (_compact(item["name"]), item["where"]) not in seen:
                seen.add((_compact(item["name"]), item["where"]))
                statements.append(item)
        creator = metadata.get("creator") or {}
        if creator.get("value"):
            item = {"name": str(creator["value"]), "kind": "creator",
                    "where": str(creator.get("where") or ""), "admits": False}
            if _compact(item["name"]) and (_compact(item["name"]), item["where"]) not in seen:
                seen.add((_compact(item["name"]), item["where"]))
                statements.append(item)
        provenance = getattr(facts, "provenance", None) or {}
        for entry in provenance.get("unresolved") or []:
            if not isinstance(entry, dict):
                continue
            match = _HANDLE_PATH.search(str(entry.get("text") or ""))
            if match is None:
                continue
            item = {"name": match.group("handle"), "kind": "handle",
                    "where": str(entry.get("where") or ""), "admits": True}
            if not _compact(item["name"]) or (_compact(item["name"]), item["where"]) in seen:
                continue
            seen.add((_compact(item["name"]), item["where"]))
            statements.append(item)
    return statements


def _documented_for(key: str, statements: Sequence[dict]) -> List[dict]:
    """The statements that name this folded key, compact-matched on both sides."""
    compact = _compact(key)
    if not compact:
        return []
    return [item for item in statements if _compact(item.get("name")) == compact]


def _note_handle(text: str, where: str, meta: dict) -> None:
    """Record a maker HANDLE the document states, from text the reader already has.

    Mined inside the page/text loop that was already running, exactly as
    `_note_systems` is (`Mf-e2ro`'s precedent), so no new document is opened and
    `DOC_READER_VERSION` does not move: what is read is unchanged, only what is
    noted. Two shapes are taken - an `@name` mention and a provider profile URL -
    and an email address is refused by the lookbehind, because `author@example.com`
    names a mailbox and `@gmail` is not a maker.
    """
    body = text or ""
    for match in _HANDLE_MENTION.finditer(body):
        _offer(meta, "handle", match.group("handle"), where, "high")
    for url in _iter_urls(body):
        if _handle_url(url) is not None:
            handle = _HANDLE_PATH.search(urlparse(url if "://" in url else f"https://{url}").path
                                         or "")
            if handle is not None:
                _offer(meta, "handle", handle.group("handle"), where, "high")


#: An `@name` a document states. The lookbehind is what keeps an email address out:
#: in `author@example.com` the character before the `@` is a word character, and a
#: maker's handle is written after a space, a bracket or nothing at all.
_HANDLE_MENTION = re.compile(
    r"(?<![A-Za-z0-9_.])@(?P<handle>[A-Za-z0-9](?:[A-Za-z0-9_.-]{1,38}))"
)


def signpost_points(tokens, signposts=None) -> int:
    """The engine's ONE door onto the signpost lexicon; `tokens` are FOLDED already.

    These wrappers exist so app code reads every maker rule from THIS module and not
    from a sibling it has to know about, and `None` means the built-in English
    defaults. Mutation: let a router import `maker_signposts` directly and the engine
    stops being the one place a ranking rule can be changed or audited.
    """
    signposts = maker_signposts.DEFAULT_SIGNPOSTS if signposts is None else signposts
    return maker_signposts.points(tokens, signposts)


def signpost_category(tokens, signposts=None) -> bool:
    signposts = maker_signposts.DEFAULT_SIGNPOSTS if signposts is None else signposts
    return maker_signposts.category(tokens, signposts)


def signpost_annotation(tokens, signposts=None) -> dict:
    signposts = maker_signposts.DEFAULT_SIGNPOSTS if signposts is None else signposts
    return maker_signposts.annotation(tokens, signposts)


def signpost_best_run(runs, signposts=None) -> Optional[dict]:
    signposts = maker_signposts.DEFAULT_SIGNPOSTS if signposts is None else signposts
    return maker_signposts.best_run(runs, signposts)


def similarity_score(left: str, right: str) -> float:
    """Jaro-Winkler over two ALREADY-FOLDED keys; the engine's one door onto it.

    `name_similarity` holds the arithmetic and this holds the policy, so app code that
    wants a score asks the engine and cannot accidentally compare raw spellings: the
    keys are `vocab_key` output by contract.
    """
    return name_similarity.jaro_winkler(left, right)


def similar_name_pairs(keys: Sequence[str]) -> List[Tuple[str, str]]:
    """Every pair of folded keys the similarity walk compares, blocked and capped.

    Re-exported for the same reason the signpost wrappers are: a router must not have
    to know that a sibling module owns the blocking rule.
    """
    return name_similarity.blocked_pairs(list(keys))


def name_pair_proposals(keys, signposts=None) -> List[dict]:
    """The pairs worth showing a PERSON, with why. Never applied, only proposed.

    A pair survives when it is STRUCTURALLY one name grown by a word (`prefix`), or
    when it is spelled almost the same AND shares a token. The two branches exist
    because neither alone is enough: `grimhollow` / `grim hollow forge` scores 0.9176,
    under `THRESHOLD`, and `moth studios` / `moth studio` clears the score but is only
    a prefix pair by accident of the suffix - a person must be shown both.

    The veto is the part-word rule: when the pair is a prefix pair whose ONLY added
    tokens are signpost NEGATIVES, the longer name is one name plus a piece of scenery
    (`grimhollow` / `grimhollow terrain`), which is a product, not a second spelling.
    The lexicon lives here rather than in `name_similarity` because a part word is
    language knowledge, and the engine is the one place this module's rules are read.

    Ordered as `similar_name_pairs` produced it, so two runs over one key set give one
    list. Mutation: apply a proposal instead of returning it and a machine renames a
    library on a score; drop the veto and every maker's terrain folder becomes a
    duplicate-name question.
    """
    signposts = maker_signposts.DEFAULT_SIGNPOSTS if signposts is None else signposts
    proposals: List[dict] = []
    for left, right in similar_name_pairs(sorted(keys)):
        prefix = name_similarity.is_prefix_pair(left, right)
        score = name_similarity.jaro_winkler(left, right)
        overlap = name_similarity.token_overlap(left, right)
        if not prefix and not (score >= name_similarity.THRESHOLD and overlap >= name_similarity.OVERLAP_FLOOR):
            continue
        extras = name_similarity.extra_tokens(left, right)
        if extras and all(token in signposts.negative for token in extras):
            continue
        proposals.append({
            "left": left,
            "right": right,
            "score": round(score, 4),
            "overlap": round(overlap, 4),
            "prefix": prefix,
            "extra_tokens": extras,
        })
    return proposals


def scan_levels(root: str, *, max_depth: int = PLACEMENT_SCAN_DEPTH) -> List[dict]:
    """One bounded read-only walk, one record per visited directory.

    The vocabulary and the casing check must see the SAME listing - deriving one of
    them from a second walk is how the two drift apart - so there is exactly one
    walk here and every later decision reads its records. Records are sorted by
    path and each level's entries by `(name, name casefold)`, so two runs over one
    tree give one report. Nothing is opened, nothing is written.
    """
    levels: List[dict] = []
    stack: List[Tuple[str, str, int]] = [(".", root, 0)]
    while stack:
        rel, absolute, depth = stack.pop()
        files, dirs = read_dir(absolute)
        entries = [{"name": entry.name, "kind": "file", "ext": entry.ext} for entry in files]
        entries.extend({"name": name, "kind": "dir", "ext": ""} for name in dirs)
        entries.sort(key=lambda item: (item["name"].casefold(), item["name"], item["kind"]))
        levels.append({"path": rel, "entries": entries})
        if depth < max_depth:
            for name in dirs:
                stack.append((
                    name if rel == "." else f"{rel}/{name}",
                    os.path.join(absolute, name),
                    depth + 1,
                ))
    levels.sort(key=lambda level: level["path"])
    return levels


def _twin_archive(entry: dict, directory_names: AbstractSet[str]) -> bool:
    """True when this entry is a directory's own archive, not a second drop.

    The predicate `Facts.twin_archives()` already uses one folder down, applied to a
    `scan_levels()` record: an archive whose stem casefold-matches a directory BESIDE
    it is that drop in its other container form - `Some Maker - DiceJails.zip` beside
    `Some Maker - DiceJails/` is one drop seen twice, not two drops. `twin_key()` is
    NOT this predicate: it is `.zip`-only, while a real library's twin pairs are `.7z`,
    so a witness count leaning on it would still over-count a live container.

    `directory_names` is the level's ALREADY-CASEFOLDED set of directory names, passed
    in rather than rebuilt here: the caller asks this question once per entry, and
    rebuilding the set per call made the vocabulary walk quadratic on a wide level.
    """
    if entry["kind"] != "file" or entry["ext"] not in ARCHIVE_EXTS:
        return False
    return os.path.splitext(entry["name"])[0].casefold() in directory_names


# `documented` before `tree`: a name a document states is a real maker even when the
# tree demonstrates it only weakly, so it is proposed first.  In the QUEUE this tier
# now fires: `suggest()` passes the document statements the cached fact bags hold
# (`document_statements`), so a maker a PDF names outranks one the tree merely
# repeats - which is what puts a document-named vendor in the list at all.
# `container` next: a folder holding enough drops - immediate child folders holding
# registered models, or registered managed archives sitting directly in it (`Mf-o55s`)
# - is a maker's catalogue, and `Mf-y6hs` REPLACES the retired `ancestor` tier
# with it (a vendor folder above the projects it holds was the rule that proposed
# `marble machine` and `xbox360 shell` from a folder that merely held a project).
# Then `sibling` (two project names sharing the run), then `tree` (the entry IS one
# project). `name` is the no-topology answer - a bare `maker_vocabulary()` call, a
# fresh install - and it ranks exactly where `tree` did before this ticket, so no
# caller that knows no projects sees a reordering.  `tests/test_maker_signposts.py::
# test_a_documented_name_outranks_a_signposted_one` is what keeps the first tier
# honest.
_SUGGESTION_TIER = {"documented": 0, "container": 1, "sibling": 2, "tree": 3, "name": 3}


def container_counts(model_paths: Iterable[str]) -> Dict[str, int]:
    """A container's score: how many DROPS an immediate folder holds.

    A drop is an immediate child FOLDER whose subtree holds a registered model OR a
    registered managed ARCHIVE sitting directly in the folder (a suffix in
    `ARCHIVE_EXTS`, `Mf-o55s`). Loose non-archive files directly in the folder score
    nothing: the rule is about a catalogue of drop folders and downloads, not about a
    folder with `.stl` files in it.

    Pure, and the ONE arithmetic both doors to the queue share: `suggest()` feeds it
    the managed model paths `vocabulary_service._cached_tree()` read out of the
    database, and the CLI's `--root` mode feeds it `scan_model_paths()`'s disk walk.
    A registered model is a row in `asset` with `storage_path IS NOT NULL AND
    source_path IS NULL` - the walk's managed-content predicate, with NO suffix
    filter - so this function adds none either.

    The COUNT is of drops, never of models: `Arid Hills Gaming` holds five drops,
    which is what makes it a container at the measured floor of 5. There is NO twin
    dedupe inside this arithmetic (`Mf-o55s`, an operator decision): a child folder `X`
    and its own archive `X.tar` beside it are TWO immediate children of the folder
    above and both count. Measured on the owner's library one vendor folder scored 80
    (50 drop folders + 30 direct archives; dedupe would have read 55) and another
    scored 6 (3 drop folders + 3 direct archives); dedupe would change 28 scores and
    drop six folders below the floor, so it is deliberately not done here.

    Every proper ancestor directory of a model scores one for its own parent, at ANY
    depth, so a child folder may lie BELOW the walk and a model may lie deeper
    still: the walk's depth bound bounds the CANDIDATES, never the evidence. A
    candidate key is a directory at `PLACEMENT_SCAN_DEPTH` or above, and the library
    root (`""`) is never a key because the root is not a walk entry and can never be
    proposed. Hidden and `APP_OWNED` segments are skipped exactly as
    `_place_visible()` skips them, so a model inside `thumbs` or `.trash` is not
    evidence of a container.
    """
    children: Dict[str, set] = {}
    for path in model_paths:
        cleaned = (path or "").strip("/")
        parts = [part for part in cleaned.split("/") if part]
        if not parts:
            continue
        if any(part.startswith(".") or part in APP_OWNED for part in parts):
            continue
        for size in range(1, len(parts)):
            parent = "/".join(parts[:size - 1])
            if not parent:
                continue
            if parent.count("/") + 1 > PLACEMENT_SCAN_DEPTH:
                continue
            children.setdefault(parent, set()).add("/".join(parts[:size]))
        # `Mf-o55s`: a registered managed ARCHIVE sitting directly in a folder is one of
        # that folder's drops. The path already passed the hidden/`APP_OWNED` skip
        # above, and the depth bound bounds candidates only, exactly as it does for the
        # ancestor loop. The set holds the archive path itself, so a child folder `X`
        # and its own archive `X.tar` beside it are two entries and BOTH count - there
        # is no twin dedupe here on purpose. The library root (`""`) is never a key.
        if os.path.splitext(parts[-1])[1].lower() in ARCHIVE_EXTS:
            parent = "/".join(parts[:-1])
            if parent and parent.count("/") + 1 <= PLACEMENT_SCAN_DEPTH:
                children.setdefault(parent, set()).add(cleaned)
    return {parent: len(kids) for parent, kids in sorted(children.items())}


def scan_model_paths(root: str) -> List[str]:
    """Every visible FILE path under `root`, relative to it, sorted.

    The DISK door onto `container_counts()` for the CLI's `--root` mode, which walks
    a real tree with no database to ask. It applies the same visibility rule as the
    cached walk (`read_dir` skips hidden names and `APP_OWNED` directories) and NO
    suffix filter, because the cached side's managed-content predicate has none
    either: two doors that disagreed about what a model IS would disagree about
    which folders are containers, and agreement is the whole reason the harness
    exists.

    Unbounded in depth on purpose: a container's children and models may lie below
    `PLACEMENT_SCAN_DEPTH`, and `container_counts()` is what bounds the CANDIDATES.
    Read-only, nothing opened, symbolic links not followed.
    """
    paths: List[str] = []
    stack: List[Tuple[str, str]] = [("", root)]
    while stack:
        rel, absolute = stack.pop()
        files, dirs = read_dir(absolute)
        for entry in files:
            paths.append(entry.name if not rel else f"{rel}/{entry.name}")
        for name in dirs:
            stack.append((name if not rel else f"{rel}/{name}", os.path.join(absolute, name)))
    paths.sort()
    return paths


def _suggested_canonical(spellings: Dict[str, int]) -> str:
    """The spelling to show as the name of one collapsed suggestion.

    Most witnesses wins; a tie goes to the spelling that is NOT all caps; a remaining
    tie goes to the FIRST SEEN, because only a strict improvement replaces the current
    best. That order is the operator's ranking, not a machine's: the spelling the tree
    used most often is the name, and when two spellings were used equally the shouty
    one is a formatting accident rather than evidence - `MOTH STUDIOS` three times and
    `moth studios` three times is one name typed two ways, and the lowercase one is
    what a person wrote deliberately.

    Insertion order IS first seen: `spellings` is built by adding each level's
    spellings in walk order, so the earliest spelling of the first level that used it
    is at the front. Mutation: sort by casefold and the first-seen tie-break disappears
    into alphabetical order, which puts `Wave 5` before `wave 5` for no reason at all;
    prefer all caps and every collapsed name is shouted.
    """
    best = ""
    best_count = -1
    for spelling, count in spellings.items():
        if count > best_count:
            best, best_count = spelling, count
            continue
        if count == best_count and _is_all_caps(best) and not _is_all_caps(spelling):
            best, best_count = spelling, count
    return best


def _is_all_caps(spelling: str) -> bool:
    """True when a spelling has at least one letter and is written entirely in caps."""
    return any(char.isalpha() for char in spelling) and spelling == spelling.upper()


def _suggestion_order(item: Tuple[str, dict]) -> tuple:
    key, record = item
    signpost = record["signpost"]
    return (
        _SUGGESTION_TIER[record["tier"]],
        -signpost["points"],
        -record["count"],
        len(key.split()),
        key,
    )


def _sibling_counts(project_roots: AbstractSet[str], signposts) -> Dict[str, int]:
    """How many PROJECT ROOTS spell each gated maker run, by folded key.

    The ticket's A(3) low tier, read strictly: a run shared by TWO OR MORE project
    names is corroboration - one project called `Some Maker - A` is that project's
    name, two called `Some Maker - A` and `Some Maker - B` are a body of work. It
    adds evidence and rank and it does NOT bypass the floor, because two names are
    still two witnesses and the floor exists to keep a coincidence out.

    Counted over the roots' BASENAMES through the same gates as everything else, so
    a project called `Hand L` cannot corroborate a maker by being a component.
    """
    counts: Dict[str, int] = {}
    for root in sorted(project_roots):
        name = os.path.splitext(root.rsplit("/", 1)[-1])[0]
        kept, _refused = suggestion_gate(maker_tokens(name), signposts)
        for run in kept:
            counts[run["key"]] = counts.get(run["key"], 0) + 1
    return counts


def _container_admitted(
    entry: dict,
    name: str,
    qualified: str,
    child_count: int,
    container_floor: int,
    import_area: str,
) -> bool:
    """Whether ONE entry is a CONTAINER at all: the folder-topology half (`Mf-y6hs`).

    The expression is `Mf-y6hs`'s, unchanged - a DIRECTORY holding at least
    `container_floor` drops (`container_counts()`), whose name is not a `SITE_FOLDERS`
    name and which is not the configured import area on its FULL library-relative path
    (`qualified`) - and it lives here so `_suggested_entry()` and
    `explain_suggestion()` read ONE copy of it. The floor is the caller's tunable, not
    a literal here.
    """
    return (
        entry.get("kind") == "dir"
        and child_count >= container_floor
        and name.casefold() not in SITE_FOLDERS
        and not is_import_area(qualified, import_area)
    )


def _container_scope(
    container_admitted: bool,
    tier: Optional[str],
    entry_path: str,
    project_roots: Optional[AbstractSet[str]],
) -> bool:
    """Whether CONTAINER evidence is IN SCOPE for this entry: the ONE shared predicate.

    `_suggested_entry()` asks it to admit a name and `explain_suggestion()` asks it for
    the tier-aware name-shape verdict, so the scan and the explanation cannot disagree
    about whether a name has container evidence behind it. It composes the two answers
    the relaxation needs - `container_admitted` (the folder topology) and the SCOPE:

    * a bare walk (`project_roots is None`) admits a container by its topology alone,
      exactly as the `container` tier always has;
    * with a topology, a project root is `tree` tier and an entry strictly inside a
      project is a component, so NEITHER is container evidence: `Mf-qfok`'s relaxed name
      gates must never reach a project root, a component, a below-floor folder, a
      site-named folder or the configured import area.
    """
    if not container_admitted:
        return False
    if project_roots is None:
        return True
    return tier != "tree" and not _inside_project(entry_path, project_roots)


def _project_tier(
    entry_path: str, project_roots: Optional[AbstractSet[str]]
) -> Tuple[Optional[str], int]:
    """The PROJECT-SCOPE answer for one entry, and how many project roots stand behind it.

    `tree` for an entry that IS a project root (one root behind it) and `name` for a
    bare walk, which is the no-topology answer. `None` for everything else, including
    the two cases that have their own admission now: a folder strictly inside a
    project (refused, see `_inside_project()`) and a container of drops
    (`container_counts()`).

    A bare walk (`projects is None`) is NOT an admission answer by itself: `_suggested_entry()`
    answers `name` for everything it proposes EXCEPT a container, which is admitted as
    `container` by its drop count (immediate child folders holding a registered model,
    or registered managed archives sitting directly in the folder) - a folder's
    topology is not a claim about which projects exist, so a fresh install keeps its
    whole queue rather than losing it to a rule about project scopes.
    """
    tier = suggestion_admission(entry_path, project_roots)
    if tier is None:
        return None, 0
    if project_roots is None:
        # NO TOPOLOGY: this library names no project inside the scope, so the entry is
        # not "one project" and saying so would be a claim the caller cannot make. The
        # tier ranks where `tree` does (`_SUGGESTION_TIER`), so a fresh install keeps
        # exactly the order it had before this ticket.
        return "name", 0
    return "tree", 1


def _evidence_canonical(
    name: str,
    final_tier: str,
    documents: Sequence[dict],
    run_canonical: str,
) -> str:
    """The WHOLE spelling a `container` or `documented` entry is proposed under, or the run.

    `Mf-tysi`, the whole-name rule: a `container` or `documented` admission is a claim
    about a FOLDER or a DOCUMENT, so the name that admission is about is that folder's
    or that document's OWN name, trimmed of surrounding whitespace only - never a token
    window. A container folder's only surviving token run can be half its name when a
    packaging word splits it: `Vexmoor of the Print` mines `Vexmoor of` because `the`
    and `print` are stopwords, so the folder's own name is what the queue proposes. A
    document's own name is the name the document states, so a trailing parenthetical
    (`Grimhollow Atelier (Studio)`) is kept whole.

    Two tiers are exempt on purpose. A `documented` entry with ONLY handle evidence
    keeps the run canonical, because a handle such as `@SomeMaker` is an identity, not
    a display name the document ever spelled out. Every run-mined tier (`tree`,
    `sibling`, `name`) keeps the run too, so a project-root family whose numbers split
    a `_`-separated name stays its prefix run (`Grimhollow Keep`), not a folder name
    nobody should file under. This is the SUGGESTION half only: the whole name is
    queue-only and never reaches `groups`, `makers`, `candidates` or placement.

    The chosen name is deterministic: among the non-handle statements behind this
    entry, the ones whose trimmed name folds to `name` itself win, and otherwise the
    first in folded order does. When the whole name happens to equal the run canonical
    string - a documented `Sablebridge Works` beside the run `Sablebridge Works` - the
    caller's `canonical != run_canonical` test sees nothing to switch, and `best`'s
    own key and display already spell it.
    """
    if final_tier == "documented":
        stated = [
            str(item.get("name") or "").strip()
            for item in documents
            if str(item.get("kind") or "") != "handle"
        ]
        stated = [value for value in stated if value]
        if not stated:
            return run_canonical
        folded = name.strip().casefold()
        matching = sorted(
            (value for value in stated if value.casefold() == folded),
            key=lambda value: (value.casefold(), value),
        )
        if matching:
            return matching[0]
        return sorted(stated, key=lambda value: (value.casefold(), value))[0]
    if final_tier == "container":
        return name.strip()
    return run_canonical


def _confirmed_maker_above(
    qualified: str, library: LibraryVocabulary
) -> Optional[str]:
    """The CONFIRMED maker whose folder this path sits inside, or `None`.

    `qualified` is the FULL library-relative path, so a run scoped to a maker's own
    folder still sees that maker. Only the folders ABOVE the entry count: the maker's
    own folder is not inside itself. A folder is the maker's when its WHOLE name is the
    confirmed spelling or an alias of it, never when it merely starts with one, and
    `maker_display()` answers for confirmed makers only, so a stored suggestion or a
    rejected name confers nothing. The outermost maker is the one named.
    """
    for folder in qualified.split("/")[:-1]:
        display = library.maker_display(_vendor_key(folder))
        if display is not None:
            return display
    return None


def _suggested_entry(
    entry: dict,
    level_path: str,
    *,
    project_roots: Optional[AbstractSet[str]],
    sibling_counts: Mapping[str, int],
    containers: Optional[Mapping[str, int]] = None,
    container_floor: int = DEFAULT_TUNABLES.container_min_children,
    import_area: str = curator_areas.DEFAULT_IMPORT_AREA,
    scope: str = "",
    signposts,
    statements: Sequence[dict],
    library: LibraryVocabulary = EMPTY_VOCABULARY,
) -> Optional[dict]:
    """What ONE entry is allowed to witness on the suggestion half, or `None`.

    The single place every queue rule meets, so the scan, `explain_suggestion()`
    and the CLI cannot disagree about a name: the queue-only app-owned refusal, the
    token-shape gates (`suggestion_gate`), the document statements the cached facts
    state, PROJECT-SCOPE admission (`suggestion_admission`/`_inside_project`) and
    CONTAINER admission (`container_counts`). Everything it decides is returned,
    never appended to a shared structure, because the caller still has to do the
    floor and twin accounting over the whole level.

    The order is part of the answer, and each step is where it is because the one
    after it needs what it decided:

    (a) a `MAKER_APP_OWNED` or `MAKER_LEGACY_APP_BUCKETS` place refuses the entry
        outright, on its FULL library-relative path (`scope` + `entry_path`) - a
        scoped run strips the prefix off every level path, so the app's own area
        would otherwise read as ordinary folders;
    (b) the token gates, the best run and the canonical spelling;
    (c) the DOCUMENTS (`_documented_for`) and whether any of them ADMITS a name -
        evaluated BEFORE any scope refusal, because retiring the `ancestor` tier
        would otherwise kill a document-only name that sits above the projects;
    (d) the SCOPE: a project root is `tree` (or `sibling`), an entry strictly INSIDE
        a project is refused unless a document admits it, a container at or above
        `container_min_children` drops is `container` (with `behind` its drop count),
        a document-admitted entry outside any scope is `documented`, and a bare walk
        (`projects is None`) answers `name` for everything EXCEPT a container, which
        is admitted as `container` by the same drop count - a drop is an immediate
        child folder holding a registered model or a registered managed archive
        sitting directly in the folder - the container tier is a folder-TOPOLOGY
        admission, so a library
        that names no project must not lose its queue to the project-scope rule;
        A container with no surviving token run is admitted at that same `container` tier
        when `Mf-qfok`'s name-shape relaxation reads its name
        (`_container_name_shape()`).
    (e) documents present -> the tier is `documented`.
    (f) INSIDE A CONFIRMED MAKER (`_confirmed_maker_above()`): whatever sits in a
        confirmed maker's folder is that maker's release or a part of one, so it never
        names a NEW maker, not even with a document behind it. A name that is already
        a confirmed maker is still a witness of itself. The operator can add a nested
        maker by hand.

    The canonical spelling is `_suggestion_prefix()` (which is `vendor_prefix()` plus
    one leading numeric token stripped), NOT the best run's display: a container
    called `Vendor Name Here` ranks `Vendor Name` as its best two-token run and
    `best_run` prefers the shorter one, so proposing that would queue half a company
    name.

    `Mf-qfok` adds ONE relaxation for CONTAINER evidence: when no token run survives the
    gates but the entry is a container in scope (`_container_scope()`), a name whose
    shape `_container_name_shape()` reads as `"single"` or `"trailing"` is admitted with
    a SYNTHESIZED `best` - the folder's own trimmed name, position `prefix` - and then
    walks the SAME documents/scope/`_evidence_canonical` path as any other entry, so a
    container beside a document still ends `documented` and is still explained as
    container evidence. The tier-aware refusal
    `suggestion_refusal(name, signposts, tier="container")` is the gate; every other
    name keeps the strict answer, and the floor, the site/import exclusions and the
    project scope are unchanged.

    The WHOLE-NAME rule (`Mf-tysi`) runs last because it needs the final tier: a
    `container` entry is proposed under the folder's own name and a `documented` entry
    under the document's stated name (`_evidence_canonical()`), whitespace trimmed only.
    A container folder `Vexmoor of the Print` therefore keeps its packaging words, and a
    documented creator `Grimhollow Atelier (Studio)` keeps its parenthetical, while
    handle-only documents and the run-mined tiers (`tree`, `sibling`, `name`) keep the
    run canonical - so a project-root family such as `Grimhollow Keep` stays its prefix
    run.
    """
    entry_path = entry["name"] if level_path in ("", ".") else f"{level_path}/{entry['name']}"
    scope_prefix = scope.strip("/")
    qualified = f"{scope_prefix}/{entry_path}" if scope_prefix else entry_path
    # (a) a queue-only refusal, and it comes before everything else: an entry inside a
    # refused place is not evidence about anything, whatever its name spells.
    if _maker_path_refused(entry_path, scope):
        return None
    name = _entry_run_name(entry)
    # The CONTAINER evidence this entry carries, HOISTED above the run gate because
    # `Mf-qfok` lets a container past it: a folder holding the floor's drops is a maker
    # whatever its name spells. `container_admitted` is the `Mf-y6hs` folder-topology
    # answer (the expression is unchanged, one copy shared with `explain_suggestion()`)
    # and `container_scope` is the ONE predicate the scan and the explanation share. A
    # container is admitted by its FOLDER TOPOLOGY, not by which projects the library
    # names, so this is read in the bare walk too: a fresh install has no project rows
    # at all, and losing its whole queue to a rule about project scopes would be the
    # scope rule outranking the evidence.
    child_count = int((containers or {}).get(entry_path, 0) or 0)
    container_admitted = _container_admitted(
        entry, name, qualified, child_count, container_floor, import_area
    )
    tier, projects_behind = _project_tier(entry_path, project_roots)
    container_scope = _container_scope(
        container_admitted, tier, entry_path, project_roots
    )
    # (b) the token gates, the best run and the canonical spelling.
    kept, _refused = suggestion_gate(maker_tokens(name), signposts)
    prefix = _suggestion_prefix(name)
    prefix_key = _vendor_key(prefix) if prefix else ""
    # The PREFIX wins when the tree spells it and the gates let it through: a drop
    # called `Vendor Name Here` ranks `Vendor Name` and `Name Here` above the
    # three-token run on length alone, and proposing half a company name is the defect
    # this ticket exists to remove. When the prefix is not itself a surviving
    # run - a maker that sits in the MIDDLE or at the END of a name, or a project
    # root whose first separator is a `_` - the run's own display is used, so the
    # middle-maker rule `maker_tokens()` documents is not lost.
    chosen = next(
        (run for run in kept if run["key"] == prefix_key), None
    ) if prefix_key else None
    best = chosen or signpost_best_run(kept, signposts)
    if best is None:
        # `Mf-qfok`: a CONTAINER with no surviving token run is still a maker - the
        # folder holds the floor's drops - so it is admitted under its WHOLE name with a
        # synthesized `best`, and the documents/scope/`_evidence_canonical` path below
        # is the same one every other entry walks. The tier-aware refusal is the gate:
        # only the shapes `_container_name_shape()` recognises pass it, and only in
        # container scope.
        if not container_scope or suggestion_refusal(name, signposts, tier="container") is not None:
            return None
        stripped = name.strip()
        best = {"key": _vendor_key(stripped), "display": stripped, "position": "prefix"}
    canonical = prefix if chosen is not None else best["display"]
    # (c) the documents, BEFORE any scope refusal: a handle a PDF states ADMITS its
    # name outright, and that admission is checked before the scope can refuse it.
    documents = _documented_for(best["key"], statements) or _documented_for(canonical, statements)
    document_admits = any(item.get("admits") for item in documents)
    # (d) the scope, and the container that replaced the retired `ancestor` tier. The
    # container facts were read above, before the run gate, because `Mf-qfok` needs
    # them there; `tier` is `_project_tier()`'s answer for this entry and
    # `container_admitted` is the topology answer that admits it at `container` here.
    behind = projects_behind
    if project_roots is None:
        if container_admitted:
            tier = "container"
            behind = child_count
    else:
        if tier == "tree":
            if sibling_counts.get(best["key"], 0) >= 2:
                tier = "sibling"
        elif _inside_project(entry_path, project_roots):
            # A component of a project, unless a document ADMITS the name: `Hand L` is
            # not a maker, and a document that says otherwise is the operator's own
            # evidence and outranks the scope.
            if not document_admits:
                return None
            tier = "documented"
        elif container_admitted:
            tier = "container"
            behind = child_count
        elif document_admits:
            tier = "documented"
        else:
            # Neither a project, nor inside one with a document behind it, nor a
            # container, nor admitted by a document: a level that holds no project at
            # all is not evidence of a maker either.
            return None
    # (e) a document naming the run makes the tier `documented`, admits or not; only
    # an ADMITTING document (`admits`) bypasses the floor with it.
    final_tier = "documented" if documents else tier
    # `Mf-tysi`: the whole-name rule, applied ONCE to the final tier so the canonical,
    # the key and the display cannot disagree about which name this entry proposes. A
    # `container` keeps its folder name and a `documented` its document name, nobody
    # else - and when the whole name equals the run canonical there is nothing to
    # switch, so `best`'s own key and display already spell it.
    run_canonical = canonical
    canonical = _evidence_canonical(name, final_tier, documents, run_canonical)
    whole = canonical != run_canonical
    key = _vendor_key(canonical) if whole else best["key"]
    # (f) asked last because it needs the name this entry would propose.
    if (
        library.maker_display(key) is None
        and _confirmed_maker_above(qualified, library) is not None
    ):
        return None
    return {
        "key": key,
        "display": canonical if whole else best["display"],
        "canonical": canonical,
        "best": best,
        "tier": final_tier,
        "behind": behind if tier == "container" else max(
            behind, sibling_counts.get(best["key"], 0)
        ),
        "documents": documents,
        "bypass": container_admitted or document_admits,
    }


def maker_vocabulary_groups(
    levels: Sequence[dict],
    *,
    documented: frozenset = frozenset(),
    projects: Optional[AbstractSet[str]] = None,
    statements: Sequence[dict] = (),
    containers: Optional[Mapping[str, int]] = None,
    scope: str = "",
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
    signposts: Optional[maker_signposts.Signposts] = None,
) -> Dict[str, object]:
    """The per-LEVEL half of `maker_vocabulary()`: everything that reads `levels`.

    One `for level in levels:` pass, and nothing else - no display spelling and no
    rejection. `library` is read by the SUGGESTED half only, for one question: is this
    entry inside a confirmed maker's folder (`_confirmed_maker_above()`). It has to be
    asked here because the accumulator keeps at most five places per name. An
    accumulator that will be re-resolved against several vocabularies must be built
    without it, which is what `placement_service` does. It returns the ACCUMULATOR a later
    `maker_vocabulary_resolve()` reads, because the two halves can then run at
    different rates: a per-name preview re-RESOLVES against a preview library while
    the tree scan happens once per batch (the split exists so `placement_service`'s
    impact batch does not walk the whole listing for every candidate name, which
    measured ~170 ms per name at library scale).

    `documented` and `statements` are read here because the FLOOR BYPASS they grant
    is a decision about which level runs enter `suggested_groups`, not a display
    question: a documented run keeps its witnesses below `tunables.min_siblings`,
    and that has to be decided while the per-level slots still exist.
    `maker_vocabulary()` passes both to both halves for that reason.

    `projects` is the walk-relative set of PROJECT ROOTS, or `None` when the caller
    knows no topology. It is read by the SUGGESTED half only: `groups` is built
    below from `per_level`, which this argument never touches, so `makers`,
    `candidates` and every placement decision are byte-identical with and without
    it (`test_placement_policy.py` asserts exactly that). `None` therefore turns off
    PROJECT-SOURCE admission and nothing else - the token gates are name rules and
    always run.

    `containers` is `container_counts()`'s map, `{directory: drops}` - drops being
    immediate child folders holding a registered model, or registered managed archives
    sitting directly in the folder (`Mf-o55s`) - and `scope` is the library-relative
    prefix the walk was scoped to. Both
    are QUEUE-ONLY inputs: `containers` admits a folder by its drop count (the tier
    `Mf-y6hs` puts in place of the retired `ancestor` one) and `scope` lets the
    app-owned refusal be asked on the FULL library-relative path rather than the
    scope-stripped one. Neither can touch `groups` - it is built from `per_level`
    above and this loop never reads `containers` or `scope` for it.

    `tunables.effective()` runs ONCE, here, and the clamped object and its floor ride
    the accumulator: a resolve that re-clamped its own argument would let the two
    halves disagree about the floor the records were built with. The container floor
    is carried the same way, and only the SUGGESTED half reads it.
    """
    effective = tunables.effective()
    floor = effective.min_siblings
    resolved_signposts = maker_signposts.DEFAULT_SIGNPOSTS if signposts is None else signposts
    project_roots = None if projects is None else frozenset(projects)
    container_map: Mapping[str, int] = containers if containers is not None else {}
    sibling_counts = _sibling_counts(project_roots or frozenset(), resolved_signposts)
    groups: Dict[str, Dict[str, dict]] = {}
    twins_ignored: Dict[str, int] = {}
    places: Dict[str, List[str]] = {}
    suggested_groups: Dict[str, dict] = {}
    suggested_places: Dict[str, List[str]] = {}
    for level in levels:
        directory_names = {
            entry["name"].casefold() for entry in level["entries"] if entry["kind"] == "dir"
        }
        per_level: Dict[Tuple[str, str], dict] = {}
        suggested_here: Dict[str, dict] = {}
        for entry in level["entries"]:
            # One twin query per ENTRY, not per token: a name can carry several runs
            # and the answer does not depend on the run.
            twin = _twin_archive(entry, directory_names)
            # --- the SUGGESTED half's own reading of this entry (Mf-994l) -------
            # Separate accumulator, separate rules, and the only change to what this
            # loop produced before: `per_level` below is untouched, so `groups` is.
            admitted = _suggested_entry(
                entry, level["path"],
                project_roots=project_roots, sibling_counts=sibling_counts,
                containers=container_map,
                container_floor=effective.container_min_children,
                import_area=effective.import_area,
                scope=scope,
                signposts=resolved_signposts, statements=statements, library=library,
            )
            if admitted is not None:
                slot = suggested_here.setdefault(
                    admitted["key"],
                    {"count": 0, "twins": 0, "spellings": {}, "best": admitted["best"],
                     "canonical": admitted["canonical"], "tier": admitted["tier"],
                     "behind": 0, "documents": [], "bypass": False},
                )
                if admitted["tier"] == "documented":
                    slot["tier"] = "documented"
                elif _SUGGESTION_TIER[admitted["tier"]] < _SUGGESTION_TIER[slot["tier"]]:
                    slot["tier"] = admitted["tier"]
                slot["behind"] = max(slot["behind"], admitted["behind"])
                slot["bypass"] = slot["bypass"] or admitted["bypass"]
                for item in admitted["documents"]:
                    if item not in slot["documents"]:
                        slot["documents"].append(item)
                if twin:
                    slot["twins"] += 1
                else:
                    slot["count"] += 1
                    slot["spellings"][admitted["display"]] = (
                        slot["spellings"].get(admitted["display"], 0) + 1
                    )
            runs = maker_tokens(entry["name"])
            for token in runs:
                slot = per_level.setdefault(
                    (token["key"], token["position"]),
                    {"count": 0, "twins": 0, "spellings": {}},
                )
                if twin:
                    slot["twins"] += 1
                    continue
                slot["count"] += 1
                slot["spellings"][token["display"]] = slot["spellings"].get(token["display"], 0) + 1
        for (key, position), slot in per_level.items():
            if slot["twins"]:
                twins_ignored[key] = twins_ignored.get(key, 0) + slot["twins"]
            # A level only WITNESSES a maker run once that level demonstrates it by
            # `PLACEMENT_MIN_SIBLINGS` distinct drops at this position - the aa2a1bb9
            # counting, kept exactly: a maker container folder alone is one
            # entry at `.` and witnesses nothing, while its three drops do. Counting
            # every level would report 4 witnesses for 3 drops.
            if slot["count"] < floor:
                continue
            record = groups.setdefault(key, {}).setdefault(position, {"count": 0, "spellings": {}})
            record["count"] += slot["count"]
            for spelling, seen in slot["spellings"].items():
                record["spellings"][spelling] = record["spellings"].get(spelling, 0) + seen
            seen_levels = places.setdefault(key, [])
            if level["path"] not in seen_levels and len(seen_levels) < 5:
                seen_levels.append(level["path"])
        # The SAME floor and twin accounting for the collapsed view, in a separate loop
        # so the two accumulators cannot touch: `makers`/`candidates` must stay
        # byte-identical or `placement()` moves a file. A run admitted by a DOCUMENT or
        # by a CONTAINER keeps its witnesses below the floor, because the floor exists
        # to keep a COINCIDENCE out, and a document a PDF states or a folder holding N
        # drops (child folders holding registered models, or direct registered managed
        # archives) is not a coincidence. `sibling` and `tree`
        # deliberately do NOT bypass it: two project names are two witnesses, and one
        # project is one.
        for key, slot in suggested_here.items():
            if slot["count"] < floor and not slot["bypass"] and key not in documented:
                continue
            record = suggested_groups.setdefault(
                key, {"count": 0, "twins": 0, "spellings": {}, "best": slot["best"],
                      "canonical": slot["canonical"], "tier": slot["tier"],
                      "behind": 0, "documents": [], "bypass": False},
            )
            record["count"] += slot["count"]
            record["twins"] += slot["twins"]
            record["behind"] = max(record["behind"], slot["behind"])
            record["bypass"] = record["bypass"] or slot["bypass"]
            if slot["tier"] == "documented" or (
                _SUGGESTION_TIER[slot["tier"]] < _SUGGESTION_TIER[record["tier"]]
            ):
                record["tier"] = slot["tier"]
            for item in slot["documents"]:
                if item not in record["documents"]:
                    record["documents"].append(item)
            for spelling, seen in slot["spellings"].items():
                record["spellings"][spelling] = record["spellings"].get(spelling, 0) + seen
            seen_levels = suggested_places.setdefault(key, [])
            if level["path"] not in seen_levels and len(seen_levels) < 5:
                seen_levels.append(level["path"])
    return {
        "groups": groups,
        "twins_ignored": twins_ignored,
        "places": places,
        "suggested_groups": suggested_groups,
        "suggested_places": suggested_places,
        "floor": floor,
        "tunables": effective,
        "signposts": resolved_signposts,
    }


def _drop_known_names(
    suggestions: Mapping[str, dict], library: LibraryVocabulary
) -> Dict[str, Tuple[int, str]]:
    """Every name the DROP rule already knows: compact spelling -> (precedence, display).

    The authority a `container`-tier suggestion is asked against, and the reason the
    operator stops being shown one drop-shaped row per release (`Mf-qvn9`). A folder
    called `Grimhollow Forge - 2026 - Extra` names a maker the vocabulary already
    knows, so proposing it asks the operator the same question a second time with a
    year attached.

    The map is keyed by `_compact()` - lowercase, non-alphanumerics removed - and NOT
    by `vocab_key`. Compaction is the comparison a DOCUMENT and a FOLDER are already
    matched by, and it is what folds two spellings of one name together while keeping
    the whole token list in the key: `_compact('Vexmoor Guild') ==
    _compact('VexmoorGuild')`. `vocab_key` leet-folds only the tokens that contain a
    letter, so `Wave5` reads `waves`, `Bot1` reads `botl` and `3D` reads `ed`: a
    release number would become a name fragment, which is the opposite of what a
    prefix authority is for.

    THREE sources, in PRECEDENCE order, and the precedence is what makes the answer a
    NAME rather than a key:

    * 0 - this run's own PRE-FILTER `suggestions`, every tier, before the post-pass
      removes anything: each record's `canonical` and every key of its `spellings`,
      displayed as the record's canonical. This is the whole authority a bare walk
      has, and it is what lets a drop see the parent the SAME run proposes;
    * 1 - the operator's CONFIRMED makers: every key and every display spelling of
      `library.makers`, plus every key of `library.aliases` whose OWNER value is a
      key in `library.makers` (displayed as that maker's confirmed spelling). The
      owner check is load-bearing: `vocabulary_service.load()` also files the aliases
      of `suggested` rows into `library.aliases`, so an unguarded read would let a
      stored SUGGESTION confer authority;
    * 2 - the REJECTED keys, `library.rejected`: a name the operator already said no
      to is not a new name either, and a rejected name has no confirmed spelling, so
      the folded key itself is the only display there is.

    Oracle Option B, stated here because the accepted consequence is real: stored
    `suggested` rows confer NO prefix authority. A suggested maker whose own folder
    is outside this run's proposals therefore no longer suppresses its drops, and a
    stale shortened row an older build stored can never drop the whole-name container
    that replaces it (the whole-library rebuild clears the stale row and proposes the
    whole name in one pass).

    Determinism is part of the contract, so a display is never chosen by iterating a
    set: for one compact spelling the better entry wins on `(precedence,
    display.casefold(), display)` and an empty compact is skipped outright. Mutation:
    keep the first entry a rejected-key iteration yielded and the ledger names
    whichever authority the hash seed reached first.
    """
    known: Dict[str, Tuple[int, str]] = {}

    def note(name: str, display: str, precedence: int) -> None:
        """File one spelling under its compact, keeping the better display for it."""
        compact = _compact(name)
        if not compact or not display:
            return
        current = known.get(compact)
        if current is None or (precedence, display.casefold(), display) < (
            current[0], current[1].casefold(), current[1]
        ):
            known[compact] = (precedence, display)

    for name_key in sorted(suggestions):
        record = suggestions[name_key]
        display = str(record.get("canonical") or "")
        if display:
            note(display, display, 0)
        for spelling in sorted(record.get("spellings") or {}):
            note(spelling, display or str(spelling), 0)
    for key in sorted(library.makers):
        display = str(library.makers[key] or key)
        note(key, display, 1)
        note(display, display, 1)
    for alias in sorted(library.aliases):
        owner = library.aliases[alias]
        if owner not in library.makers:
            continue
        note(alias, str(library.makers[owner] or alias), 1)
    for key in sorted(library.rejected):
        note(key, key, 2)
    return known


def _drop_of(
    canonical: str, tier: str, known: Mapping[str, Tuple[int, str]]
) -> Optional[str]:
    """The maker display ONE suggestion record is a DROP of, or `None` (`Mf-qvn9`).

    The predicate behind the queue-only post-pass in `maker_vocabulary_resolve()`: a
    `container`-tier suggestion whose whole-token compact name STARTS WITH a name in
    `_drop_known_names()` is a release of a maker the operator has already been shown,
    not a new one. Nothing here can move a file - `makers`/`candidates` are built
    before the pass runs and are never read again.

    `tier != 'container'` answers first, so a `documented`, `sibling`, `tree` or `name`
    record is never dropped: a `documented` canonical is a document's own statement of
    a name, which is exactly the judgement the operator has already been shown, and a
    project root is a folder the placement rules named.

    The candidate string is the record's `canonical` - what `_derive()` writes as the
    row's `name` - split into `_vendor_key()` tokens. NO SEPARATOR IS ENUMERATED:
    `_vendor_key` maps every run of non-alphanumerics (`' - '`, `-`, `_`, `:`, `.`,
    `,`, `/`, brackets, whitespace) to ONE token boundary, so `'<Maker> - ...'`,
    `'<Maker>: ...'`, `'<Maker> ...'` and `'<Maker>_...'` all match and this rule
    never looks for a dash or for a year. Fewer than two tokens is `None`: a
    one-token name has no proper prefix to look for.

    The match is the LONGEST proper token prefix - `k` runs from `len(tokens) - 1`
    down to 1 and the first compact hit wins - so a confirmed `Grimhollow Forge` is
    named over a rejected `grimhollow` when both stand at the front of the folder.
    EQUALITY IS NEVER A MATCH, structurally: `k < len(tokens)` means a name is never a
    proper prefix of itself, so a maker folder this tree demonstrates is proposed as
    the container it is rather than dropped as a drop of itself.

    An authority name that is ONE token is matched the same way, so a confirmed
    single-token maker does suppress every container whose first token it is. The
    trade is stated rather than hidden: a one-token company name is rare, and only the
    operator's own confirmed and rejected names can be one.

    The leet limitation is deliberate and pinned by a test: `_vendor_key` + `_compact`
    does NOT equate `V3LLM00R Forge` with `Vellmoor Forge`, because the leet fold is
    not part of the prefix authority. `_derive()`'s rejected-spelling filter keeps its
    `vocab_key` fold for its own question; this predicate compares a name to a name.

    ONE PASS IS THE FIXPOINT, which is why the caller runs this once: if X is a drop of
    maker M then M's compact ends at a token boundary of X, so any Y whose name starts
    with X's whole token list already matches M at the same `k`.

    Mutation: compare compact substrings rather than whole-token prefixes and a
    container that merely MENTIONS a maker (`Ruins of Vexmoor`) is dropped too; walk
    `k` upwards and the ledger names the shortest name the folder starts with instead
    of the maker it is a drop of.
    """
    if tier != "container":
        return None
    tokens = _vendor_key(canonical).split()
    if len(tokens) < 2:
        return None
    for size in range(len(tokens) - 1, 0, -1):
        entry = known.get("".join(tokens[:size]))
        if entry is not None:
            return entry[1]
    return None


def maker_vocabulary_resolve(
    groups: Dict[str, object],
    *,
    documented: frozenset = frozenset(),
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
    signposts: Optional[maker_signposts.Signposts] = None,
) -> Dict[str, dict]:
    """The LIBRARY half of `maker_vocabulary()`: the accumulator, rendered for one vocabulary.

    Reads the accumulator `maker_vocabulary_groups()` built and the operator's
    `library`, and nothing else - no `levels`, no walk, no document. That is what makes
    it cheap enough to run per name: re-resolving against a preview vocabulary costs
    the sort, not the tree.

    `tunables` and `signposts` are accepted for signature parity with the un-split
    function, but the ACCUMULATOR is authoritative for both: its floor and lexicon are
    what shaped the scan, so a caller that wants different ones must re-scan rather
    than re-resolve (which is exactly what `maker_vocabulary()` does).

    `_suggestion_order` stays here, not in the scan: it is the OUTPUT ordering of
    `suggestions`, and a resolve is the only place an ordering may exist.

    FOUR keys come back. `makers` and `candidates` are built above in FOLD space and
    nothing after that point reads them again; `suggestions` is the collapsed,
    signpost-ranked view in `_suggestion_order`; and `drops` is the LEDGER of the
    `Mf-qvn9` drop-prefix post-pass - `{dropped canonical: maker display}`, sorted
    deterministically by `(maker casefold, maker, canonical casefold, canonical)`.
    `drops` is additive and is what `explain_suggestion()` answers a missing name
    from; a dropped record is ABSENT from `suggestions`, which is the point, because
    `suggest()` writes rows from that map and from nowhere else.
    """
    scanned: Dict[str, Dict[str, dict]] = groups["groups"]
    twins_ignored: Dict[str, int] = groups["twins_ignored"]
    places: Dict[str, List[str]] = groups["places"]
    suggested_groups: Dict[str, dict] = groups["suggested_groups"]
    suggested_places: Dict[str, List[str]] = groups["suggested_places"]
    # The accumulator's own floor and lexicon: `effective()` ran ONCE, in the
    # scan, and a resolve must not re-clamp into a second answer that the
    # records around it were not built with.
    floor = int(groups["floor"])
    signposts = groups["signposts"]
    makers: Dict[str, dict] = {}
    candidates: Dict[str, dict] = {}
    declared_keys = {library.maker_key(key) for key in set(scanned) | set(library.makers)}
    for key in sorted(declared_keys - set(library.rejected)):
        positions = {
            position: slot["count"]
            for position, slot in sorted(scanned.get(key, {}).items()) if slot["count"]
        }
        spellings: Dict[str, int] = {}
        for slot in scanned.get(key, {}).values():
            for spelling, seen in slot["spellings"].items():
                spellings[spelling] = spellings.get(spelling, 0) + seen
        ranked = sorted(spellings.items(), key=lambda item: (-item[1], item[0].casefold(), item[0]))
        declared = library.maker_display(key) is not None
        mined = (
            not declared
            and key in documented
            and any(count >= floor for count in positions.values())
        )
        record = {
            "canonical": library.maker_display(key) or (ranked[0][0] if ranked else key),
            "count": sum(positions.values()),
            "twins_ignored": twins_ignored.get(key, 0),
            "where": places.get(key, []),
            "source": "declared" if declared else ("mined" if mined else "candidate"),
            "positions": positions,
        }
        if declared or mined:
            makers[key] = record
            continue
        classes = ", ".join(f"{position} {count}" for position, count in positions.items()) or "none"
        record["evidence"] = (
            f"{record['count']} distinct drop(s) at {classes}; a run names a folder only when "
            f"it is confirmed or reaches {floor} drops at one position AND a document states "
            f"it, so this one names nothing"
        )
        candidates[key] = record

    # TWO steps, and the split is the invariant: the first keeps every filter in the
    # FOLD space (`library.rejected` keys placement and `suggest()` writes rows from
    # this list), and only the second collapses into the SUGGESTION space. Nothing
    # here can move a file - `makers`/`candidates` above were built already and are
    # not read again.
    #
    # Step 1: one candidate record per vendor key, exactly as before. ONLY a run the
    # tree actually showed, never a bare key from `documented`: a documented name that
    # no run here matched has no spelling, no witness count and no place, so emitting
    # it would put a folded lowercase key in front of the operator as a name
    # ("grimhollow") with nothing behind it. What `documented` buys instead is the
    # FLOOR BYPASS above: when the document names the run this tree showed two of,
    # that run is proposed under the spelling the tree used.
    suggested_records: Dict[str, dict] = {}
    for key in sorted(suggested_groups):
        if key in library.rejected:
            continue
        # A declared SYSTEM is a catalogue, not a company, so it is never proposed as a
        # maker however many drops spell it (`Mf-994l`: "excluding declared systems").
        if library.system_key(key):
            continue
        record = suggested_groups[key]
        annotation = signpost_annotation(key.split(), signposts)
        if annotation["category"]:
            continue
        suggested_records[key] = {
            "record": record,
            "annotation": annotation,
            "tier": "documented" if key in documented else record.get("tier", "tree"),
        }
    # Step 2: collapse those by `vocab_key`, ONE output record per name a person would
    # call one name. `v3llm00r forge` and `vellmoor forge` are two vendor keys and one
    # suggestion, and the witness counts ADD (6 + 3 -> 9): the operator is being told
    # how many drops stand behind the name, not behind one of its spellings.
    grouped: Dict[str, List[str]] = {}
    for key in sorted(suggested_records):
        grouped.setdefault(vocab_key(key), []).append(key)
    suggestions: Dict[str, dict] = {}
    for name_key, members in grouped.items():
        spellings: Dict[str, int] = {}
        count = 0
        twins = 0
        where: List[str] = []
        documented_member = False
        canonical = ""
        tier = "tree"
        behind = 0
        documents: List[dict] = []
        for key in members:
            item = suggested_records[key]
            record = item["record"]
            count += record["count"]
            twins += record["twins"]
            documented_member = documented_member or item["tier"] == "documented"
            canonical = canonical or str(record.get("canonical") or "")
            if _SUGGESTION_TIER[item["tier"]] < _SUGGESTION_TIER[tier]:
                tier = item["tier"]
            behind = max(behind, int(record.get("behind") or 0))
            for entry in record.get("documents") or []:
                if entry not in documents:
                    documents.append(entry)
            for spelling, seen in record["spellings"].items():
                spellings[spelling] = spellings.get(spelling, 0) + seen
            for path in suggested_places.get(key, []):
                if path not in where and len(where) < 5:
                    where.append(path)
        annotation = signpost_annotation(name_key.split(), signposts)
        # The display name is the FIRST member that resolves: `maker_display` reads the
        # alias map in FOLD space, and a collapsed group's vocab key need not be one of
        # its vendor keys at all, so asking it about `name_key` could resolve nothing
        # while a member resolves fine.
        display = None
        for key in members:
            display = library.maker_display(key)
            if display:
                break
        evidence = (
            f"{count} distinct drop(s) share this run; the signpost score is "
            f"{annotation['points']}"
        )
        if len(members) > 1:
            evidence = (
                f"{count} distinct drop(s) across {len(spellings)} spellings "
                f"({', '.join(name for name, _ in spellings.items())}); the signpost score is "
                f"{annotation['points']}"
            )
        resolved_tier = "documented" if documented_member else tier
        # `Mf-o55s`: a container's honest reason is its DROP COUNT, not the witness
        # count. A container is ONE entry at one level, so the tree sentence would
        # report "1 distinct drop(s)" beside the signpost score while 74 drops stand
        # behind the name. This sentence WINS over the multi-spelling one above when
        # both apply: the drops are what admitted the name, whatever its spellings.
        if resolved_tier == "container" and behind > 0:
            evidence = (
                f"{behind} drops - folders or archives - share this run; "
                f"the signpost score is {annotation['points']}"
            )
        suggestions[name_key] = {
            "canonical": display or canonical or _suggested_canonical(spellings) or name_key,
            "count": count,
            "twins_ignored": twins,
            "where": where,
            "tier": resolved_tier,
            # Which rule ADMITTED this name, and how many project roots stand behind
            # it: the two things the queue row's evidence has to say out loud, because
            # the operator's judgement is the only backstop (`Mf-994l` D). They ride
            # the record, never the accumulator, so placement reads none of this.
            "source": resolved_tier,
            "projects": behind,
            "documents": documents,
            "signpost": annotation,
            "evidence": evidence,
            "vendor_keys": list(members),
            "spellings": dict(spellings),
        }

    # `Mf-qvn9`: the ONE drop-prefix post-pass, over the FINISHED `suggestions` map -
    # after the `vocab_key` collapse, so the record it reads is the one whose `tier`
    # and `canonical` the operator would have been shown, and before the output
    # ordering. `known` is built from that map AS IT STANDS, every record of this run
    # and every tier, so the authority is what the walk proposed plus the operator's
    # confirmed and rejected names - never a stored `suggested` row (Oracle Option B).
    # ONE pass is the fixpoint: a drop's maker's compact ends at a token boundary of
    # the drop, so anything starting with the drop already matches that maker.
    known = _drop_known_names(suggestions, library)
    drops: Dict[str, str] = {}
    kept: Dict[str, dict] = {}
    for name_key in sorted(suggestions):
        record = suggestions[name_key]
        canonical = str(record.get("canonical") or "")
        maker = _drop_of(canonical, str(record.get("tier") or ""), known)
        if maker is None:
            kept[name_key] = record
            continue
        drops[canonical] = maker
    ordered = dict(sorted(kept.items(), key=_suggestion_order))
    return {
        "makers": makers,
        "candidates": candidates,
        "suggestions": ordered,
        "drops": dict(sorted(
            drops.items(),
            key=lambda item: (item[1].casefold(), item[1], item[0].casefold(), item[0]),
        )),
    }


def maker_vocabulary(
    levels: Sequence[dict],
    *,
    documented: frozenset = frozenset(),
    projects: Optional[AbstractSet[str]] = None,
    statements: Sequence[dict] = (),
    containers: Optional[Mapping[str, int]] = None,
    scope: str = "",
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
    signposts: Optional[maker_signposts.Signposts] = None,
) -> Dict[str, dict]:
    """The makers this tree demonstrates, as `{"makers", "candidates", "suggestions", "drops"}`.

    A token run is maker evidence only when it is shared by `tunables.min_siblings`
    DISTINCT DROPS AT ONE POSITION CLASS, or when the operator CONFIRMED it
    (`library.makers`, always present - a confirmed spelling is a known maker whether
    or not this tree shows it). Distinct drops, not entries - a drop that arrived as a
    folder AND its own `.zip`/`.7z` is one drop, so counting entries would let a single
    product satisfy a three-drop floor on its own. The entries excluded that way are
    counted per maker as `twins_ignored`, so the artefact says both how many witnesses
    a maker had and how many entries were dropped as twins; `count` is the witness
    total, never the entry total.

    Mining is deliberately HARD: a run that is not confirmed must also be DOCUMENTED
    before it may name a folder. `documented` is folded keys, and it holds BOTH the
    confirmed makers documents name AND the attribution-anchored names a document
    states that are NOT confirmed (`makers["unlisted"]`, folded by `_vendor_key`). The
    consequence, stated exactly: an unlisted studio that a document attributes AND
    that this tree demonstrates by `tunables.min_siblings` distinct drops at ONE
    position class is promoted to a `mined` maker and MAY name a folder; an unlisted
    name with no such run is reported in `unlisted_makers` and names nothing. Every
    run a level demonstrated but that failed promotion lands in `candidates`, which no
    rule ever reads. Mutation: promote on the sibling count alone and a part-name run
    with 3 siblings becomes a top-level folder.

    A REJECTED name (`library.rejected`) is filtered HERE, at the source: it is not a
    maker, not a candidate, not in `suggest()` and not in `impact()`. Filtering at the
    report instead would leave the name in the one place an operator cannot see it.

    The display spelling is the operator's confirmed one when confirmed, else the most
    common spelling (tie -> the casefold-smallest). Records carry `canonical`, `count`,
    `twins_ignored`, `where` (up to 5 level paths), `source` and `positions` (position
    class -> distinct drops there, which is the per-class count promotion reads).

    `suggestions` is the COLLAPSED, signpost-ranked view of what is worth proposing:
    one record per NAME rather than per overlapping token run, which is what turns
    eleven runs into five names - and a NAME here is `vocab_key`'s idea of one, so the
    leet spelling `v3llm00r forge` and the plain `vellmoor forge` are ONE record whose
    witness counts add. That collapse is OUTPUT-ONLY: `makers` and `candidates` are
    built above, in FOLD space, and never read this list, so `placement()` cannot move
    one row because of it. `suggestions` never replaces `candidates`, which still lists
    every honest run; the ranking lives here and only here, a category run is dropped
    from THIS list and nowhere else, and the order is tier, then signpost points, then
    witnesses, then fewest tokens, then name. `suggest()` writes from this list while
    `placement()` keeps reading `makers`/`candidates` only, so the ranking can never
    move a file. Mutation: rank `candidates` itself and the queue collapses but
    `_container_half`/`placement()` start reading a scored list; collapse in FOLD space
    and a placement key gains a `1 -> l` fold the folder tree does not have.

    `drops` is the additive FOURTH key, the ledger of the queue-only
    drop-prefix post-pass (`Mf-qvn9`): `{dropped canonical: maker display}` for every
    `container`-tier suggestion whose whole-token compact name starts with a maker the
    vocabulary already knows (`_drop_known_names()` / `_drop_of()`). Those records are
    REMOVED from `suggestions` and are ABSENT from it - the operator is not asked
    again whether a `Grimhollow Forge - 2026 - Extra` folder is a new studio - and the
    ledger is what `explain_suggestion()` answers such a name from instead of claiming
    it was never admitted. The rule is QUEUE-ONLY and cannot move a file: it is one
    post-pass over the finished map, `makers`/`candidates` are built before it and
    never read again, and no keyword was added for it - the authority already arrives
    through `library` (`_with_demonstrated_containers()` rebuilds a dict carrying only
    `makers`/`candidates`, so its callers must not assume the `drops` key there).

    The authority is Oracle Option B: this run's own PRE-FILTER `suggestions` (every
    tier, the only source a bare walk has), the operator's CONFIRMED makers and the
    aliases that point at one, and `library.rejected`. Stored `suggested` rows confer
    NO prefix authority; the accepted consequence is that a suggested maker whose own
    folder is outside this run's proposals no longer suppresses its drops, and the
    whole-library rebuild is what clears a stale stored row while proposing the whole
    name.

    `projects`, `statements`, `containers` and `scope` are the SUGGESTION half's
    inputs and reach nothing else. `projects` is the set of walk-relative PROJECT
    ROOTS (or `None` when the caller knows no topology): an entry strictly inside one
    is a component and is not proposed, an entry that IS one is the `tree` tier.
    `statements` is what `document_statements()` read out of cached facts: it makes a
    name `documented`, adds the document to its evidence, and lets a HANDLE bypass the
    floor, while a bare `creator` only corroborates. `containers` is
    `container_counts()`'s map - a folder holding at least `container_min_children`
    drops, where a drop is an immediate child folder holding a registered model
    somewhere in its subtree OR a registered managed archive sitting directly in the
    folder (`Mf-o55s`), is proposed at the `container` tier, which `Mf-y6hs` puts in
    place of the retired `ancestor` tier. `scope` is the library-relative prefix a
    scoped run walked, read only so the queue-only `MAKER_APP_OWNED`/
    `MAKER_LEGACY_APP_BUCKETS` refusal can be asked on the full path. All four
    default to the no-topology answer, so every
    existing caller keeps its old contract, and none can change `makers` or
    `candidates` - `test_placement_policy.py` asserts that equality directly.

    Every suggestion is a run this tree SHOWED, under the spelling the tree used.
    Record fields are `canonical`, `count`, `twins_ignored`, `where`, `tier`
    (`documented`/`container`/`sibling`/`tree`/`name`), `source` (which rule admitted
    it, for the row's own sentence), `projects` (how many project roots - or, for a
    container, drops - immediate child folders holding registered models or direct
    registered managed archives - stand behind it), `documents` (the
    cached document statements that name it), `signpost` (the annotation PARTS, never
    a sentence), `evidence`, `vendor_keys` (the fold-space keys this record collapsed)
    and `spellings` (spelling -> witness count, summed across the group). A run the
    caller's `documented` set names is kept below the floor - one of the two things a
    document buys here, the other being its tier - because the floor keeps a
    COINCIDENCE out and a document is not one.
    """
    return maker_vocabulary_resolve(
        maker_vocabulary_groups(
            levels, documented=documented, projects=projects, statements=statements,
            containers=containers, scope=scope, library=library, tunables=tunables,
            signposts=signposts,
        ),
        documented=documented,
        library=library,
        tunables=tunables,
        signposts=signposts,
    )


def _token_windows(name: str) -> List[dict]:
    """Every 2..4 token window of a name, WITH the filter's verdict on each.

    `maker_tokens()` returns only the windows that survive `_maker_token_ok`, which
    is right for a scan and useless for an explanation: the ticket's acceptance
    requires `Mountain A` to be answerable as "no token window survives the
    packaging filter", and that sentence cannot be printed by a function that has
    already discarded the window. This is the same arithmetic with the verdict
    kept, so the two cannot disagree about a name.
    """
    raw = re.findall(r"[A-Za-z0-9']+", name or "")
    tokens = [token.replace("'", "") for token in raw]
    total = len(tokens)
    windows: List[dict] = []
    for size in range(2, 5):
        for start in range(total - size + 1):
            run = tokens[start:start + size]
            display = " ".join(part for part in raw[start:start + size])
            reason: Optional[str] = None
            for token in run:
                if not any(char.isalpha() for char in token):
                    reason = "numeric-token"
                    break
                if token.lower() in MAKER_STOPWORDS:
                    reason = "packaging-word"
                    break
            windows.append({
                "display": display,
                "key": _vendor_key(display),
                "position": "prefix" if start == 0 else (
                    "suffix" if start + size == total else "middle"
                ),
                "tokens": list(run),
                "refused": reason,
            })
    return windows


def suggestion_evidence(record: dict) -> List[dict]:
    """Where ONE suggestion came from, as the row's evidence entries.

    The ONE implementation, shared by the product's `suggest()` and by the CLI's
    `--root` mode, because the harness and the queue must agree about why a row is
    there - that agreement is the whole reason `Mf-994l` has a harness. `kind`,
    `where` and `detail` are the three fields a stored row already carries, so an
    upgraded row keeps one entry per place; `source` and `projects` are additive and
    the queue merges on `(kind, where)`, which is what stops them duplicating a place
    on the first run after an upgrade.

    The ticket's D is the requirement: "a container of 3 drop folders" vs "a
    document: terms.pdf p2" vs "2 project names share this". The operator's judgement
    is the only backstop there is, and it cannot judge a row that does not say where
    it came from. `source` is the tier that admitted the row - `documented`,
    `container`, `sibling`, `tree` or `name` (a row stored by an older build can still
    say `ancestor`, which is read as the historical fact it is) - and `projects` is
    that tier's own count: project roots for `tree`/`sibling`, drops for `container`
    (immediate child folders holding registered models, or registered managed archives
    sitting directly in the folder).
    """
    source = str(record.get("source") or record.get("tier") or "tree")
    behind = int(record.get("projects") or 0)
    detail = record.get("evidence") or (
        f"{record.get('count', 0)} distinct drop(s) share this name"
    )
    paths = [path for path in (record.get("where") or []) if isinstance(path, str)]
    evidence: List[dict] = []
    seen: List[str] = []
    for path in paths:
        if path in ("", ".") or path in seen:
            continue
        seen.append(path)
        if len(seen) == 3:
            break
    for path in seen:
        evidence.append({"kind": "folder", "where": path, "detail": detail,
                         "source": source, "projects": behind})
    if any(path in ("", ".") for path in paths):
        evidence.insert(0, {"kind": "folder", "where": "the library root", "detail": detail,
                            "source": source, "projects": behind})
    for item in record.get("documents") or []:
        if not isinstance(item, dict):
            continue
        if item.get("kind") == "handle":
            evidence.append({
                "kind": "handle",
                "where": f"@{item.get('name') or ''}",
                "detail": f"a document states this handle, at {item.get('where') or '?'}",
                "source": "document",
                "projects": behind,
            })
        else:
            evidence.append({
                "kind": "document",
                "where": str(item.get("where") or ""),
                "detail": f"the document names the maker '{item.get('name') or ''}'",
                "source": "document",
                "projects": behind,
            })
    return evidence


def explain_suggestion(
    name: str,
    levels: Sequence[dict],
    *,
    projects: Optional[AbstractSet[str]] = None,
    statements: Sequence[dict] = (),
    documented: frozenset = frozenset(),
    containers: Optional[Mapping[str, int]] = None,
    scope: str = "",
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
    signposts: Optional[maker_signposts.Signposts] = None,
) -> dict:
    """Every rule that fired for ONE name, in the order it fired, and why it stopped.

    Diagnostics only: it reads the same helpers the scan reads - `suggestion_admission`,
    `suggestion_gate`, `_suggested_entry`, `suggestion_refusal` - and writes nothing.
    That is the point of putting it here rather than in the CLI: a second
    implementation of a gate would answer a different question the day one of them
    changed, and the operator would have no way to tell which one lied.

    It answers BOTH directions. For a name that is proposed it names the tier that
    admitted it (`container`, `documented`, `sibling`, `tree`, `name`) and the
    documents behind it. For a name that is ABSENT it names the gate that refused it -
    including the pre-gate death the ticket's `Mountain A` needs, which happens before
    any gate runs because `_maker_token_ok` drops the window inside `maker_tokens()`.

    `containers` and `scope` are passed straight through to `_suggested_entry()` and
    `maker_vocabulary()`: an explanation computed with a different container map
    than the scan would be a second opinion, not a diagnostic.

    The name-shape verdict is TIER-AWARE (`Mf-qfok`): when at least one of the entries
    whose windows mention this name carries container evidence in scope
    (`_container_scope()`, the same predicate `_suggested_entry()` admits by), the
    verdict is `suggestion_refusal(name, resolved, tier="container")`; otherwise it is
    the strict default. That is what lets a single-token or short-trailing-number
    container be explained as PASSING while a three-digit tail, two numeric tokens or a
    below-floor folder is still refused `numeric-token` / `no-token-window`. The
    returned keys are unchanged.

    Returned keys: `name`, `folded`, `refusal` (the name-shape verdict),
    `entries` (one block per entry whose windows mention this name, with each window's
    verdict, the admission tier, the gates' own verdicts and `inside_maker`, the
    confirmed maker whose folder holds the entry, or None), `proposed`, `record`
    (the final suggestion, or None), `rank` (its 1-based position in the ordered
    queue, or None) and `drop_of` (the maker display this name is a DROP of, from the
    `drops` ledger of the `Mf-qvn9` post-pass, or None).

    `drop_of` is the one answer a `suggestions` lookup cannot give: a container the
    drop-prefix post-pass REMOVED is absent from the final list, so answering "no
    suggestion is this name" would tell the operator the name was never admitted when
    the truth is that it was admitted and then recognised as a drop of a known maker.
    The lookup is by COMPACT/FOLDED spelling (`_compact` or `_vendor_key`), not exact
    canonical only, because the caller's spelling need not be the record's - and it
    reads the same `maker_vocabulary()` this call already ran with the caller's
    `library`, so no new argument arrives for it. `drop_of` is None for a proposed
    name and for anything that is not a dropped container.
    """
    resolved = maker_signposts.DEFAULT_SIGNPOSTS if signposts is None else signposts
    effective = tunables.effective()
    container_map: Mapping[str, int] = containers if containers is not None else {}
    folded = _vendor_key(name)
    compact = _compact(name)
    project_roots = None if projects is None else frozenset(projects)
    sibling_counts = _sibling_counts(project_roots or frozenset(), resolved)
    entries: List[dict] = []
    container_evidence = False
    for level in levels:
        for entry in level["entries"]:
            windows = _token_windows(_entry_run_name(entry))
            relevant = [window for window in windows if window["key"] == folded]
            if not relevant and _compact(_entry_run_name(entry)) != compact:
                continue
            entry_path = (
                entry["name"] if level["path"] in ("", ".") else f"{level['path']}/{entry['name']}"
            )
            tier, behind = _project_tier(entry_path, project_roots)
            entry_name = _entry_run_name(entry)
            scope_prefix = scope.strip("/")
            qualified = f"{scope_prefix}/{entry_path}" if scope_prefix else entry_path
            child_count = int(container_map.get(entry_path, 0) or 0)
            if _container_scope(
                _container_admitted(
                    entry, entry_name, qualified, child_count,
                    effective.container_min_children, effective.import_area,
                ),
                tier, entry_path, project_roots,
            ):
                container_evidence = True
            runs = maker_tokens(entry_name)
            kept, refused = suggestion_gate(runs, resolved)
            admitted = _suggested_entry(
                entry, level["path"], project_roots=project_roots,
                sibling_counts=sibling_counts, containers=container_map,
                container_floor=effective.container_min_children,
                import_area=effective.import_area, scope=scope,
                signposts=resolved, statements=statements, library=library,
            )
            entries.append({
                "entry": entry_path,
                "kind": entry["kind"],
                "admission": admitted["tier"] if admitted is not None else tier,
                "projects_behind": behind,
                "vendor_prefix": _suggestion_prefix(_entry_run_name(entry)),
                "windows": [
                    {key: value for key, value in window.items() if key != "tokens"}
                    for window in windows
                ],
                "runs": [run["display"] for run in runs],
                "kept": [run["display"] for run in kept],
                "refused": refused,
                "witnesses": admitted is not None,
                "inside_maker": _confirmed_maker_above(qualified, library),
                "tier": admitted["tier"] if admitted else None,
                "documents": admitted["documents"] if admitted else [],
            })
    vocabulary = maker_vocabulary(
        levels, documented=documented, projects=projects, statements=statements,
        containers=container_map, scope=scope, library=library, tunables=tunables,
        signposts=signposts,
    )
    record = None
    rank = None
    for position, (key, item) in enumerate(vocabulary.get("suggestions", {}).items(), start=1):
        if _compact(item.get("canonical") or "") == compact or key == folded:
            record, rank = item, position
            break
    # `Mf-qvn9`: a container the drop-prefix post-pass removed is ABSENT from
    # `suggestions`, and "no suggestion is this name" would be the wrong answer - it
    # was admitted and then recognised as a drop. Read the deterministic ledger by
    # compact/folded spelling rather than exact canonical only, so the caller's
    # spelling of the folder does not have to be the record's.
    drop_of: Optional[str] = None
    if record is None:
        for dropped, maker in (vocabulary.get("drops") or {}).items():
            if _compact(dropped) == compact or _vendor_key(dropped) == folded:
                drop_of = maker
                break
    return {
        "name": name,
        "folded": folded,
        "refusal": suggestion_refusal(
            name, resolved, tier="container" if container_evidence else None
        ),
        "entries": entries,
        "proposed": record is not None,
        "record": record,
        "rank": rank,
        "drop_of": drop_of,
    }


def _edit_distance(left: str, right: str, limit: int = 2) -> int:
    """Bounded Levenshtein distance; `limit + 1` means "further apart than that".

    Bounded because the caller asks a yes/no question ("are these two spellings of
    one maker?") and a full matrix over two long folder names buys nothing past the
    limit. Any row whose best cell already exceeds the limit aborts the pass.
    """
    if left == right:
        return 0
    if abs(len(left) - len(right)) > limit:
        return limit + 1
    previous = list(range(len(right) + 1))
    for row_index, left_char in enumerate(left, 1):
        current = [row_index]
        for column_index, right_char in enumerate(right, 1):
            current.append(min(
                previous[column_index] + 1,
                current[column_index - 1] + 1,
                previous[column_index - 1] + (left_char != right_char),
            ))
        if min(current) > limit:
            return limit + 1
        previous = current
    return previous[-1]


def _variant_reason(left_key: str, right_key: str) -> Optional[str]:
    """Why two folded names are the same folder spelled twice, or None."""
    if left_key == right_key:
        return "the folded names are identical"
    if _token_prefix(left_key, right_key):
        return "one folded name is a token prefix of the other"
    distance = _edit_distance(left_key, right_key, limit=2)
    if distance <= 2:
        return f"the folded names are {distance} edit(s) apart"
    return None


def _system_key(name: str, library: LibraryVocabulary = EMPTY_VOCABULARY) -> Optional[str]:
    """The system key this folder name folds to in THIS library, or None."""
    return library.system_key(_vendor_key(name))


class VariantSizes(dict):
    """`level path -> entry count` for the pair scan, with the top-level NAMES beside it.

    A pair's canonical spelling is decided by its members' SIZES, so the scan needs the
    counts; `placement_variants_with` also has to compare an added name against every
    top-level directory, so the listing's names travel with them. It is a plain dict
    SUBCLASS so every `sizes.get(path, 0)` in `_variant_record()` keeps working
    unchanged: the names are an attribute because a size map is not a second pair map.
    """

    def __init__(self, counts: Mapping[str, int], names: Sequence[str]) -> None:
        super().__init__(counts)
        self.names: Tuple[str, ...] = tuple(names)


def _variant_record(
    level_path: str,
    left: str,
    right: str,
    sizes: Mapping[str, int],
    library: LibraryVocabulary,
) -> Optional[dict]:
    """One ruled pair record for two directory names at ONE level, or None.

    This is the ONLY copy of the pair rules: `placement_variants_index()` calls it for
    the base scan and `placement_service.placement_variants_with()` calls it to
    recompute a SINGLE candidate pair against a PREVIEW vocabulary. A second copy on
    the per-name path would be a rule that drifts silently - the preview would stop
    matching what the pass actually does while every test that compared totals still
    passed.

    None means "not a variant in THIS vocabulary": either name folds to nothing, or
    one of them is a declared SYSTEM (two spellings of a product LINE are system
    containers, never a maker folder - `_system_key` is vocabulary-sensitive, so this
    answer changes when a system is confirmed).

    `table_name` is `maker_display`, which resolves ALIASES FIRST: a member spelled as
    an alias of a confirmed maker still renders that maker's canonical spelling, and a
    pair can therefore re-spell when a name that is not a member is confirmed. That is
    why the pair index is keyed on both the raw fold and the alias-resolved key.
    """
    left_key, right_key = _vendor_key(left), _vendor_key(right)
    if not left_key or not right_key:
        return None
    if _system_key(left_key, library) or _system_key(right_key, library):
        return None
    why = _variant_reason(left_key, right_key)
    if why is None:
        return None
    left_path = left if level_path == "." else f"{level_path}/{left}"
    right_path = right if level_path == "." else f"{level_path}/{right}"
    table_name = library.maker_display(left_key) or library.maker_display(right_key)
    canonical_member = None
    if table_name is not None:
        canonical_member = next(
            (name for name in (left, right) if name == table_name), None
        )
    if canonical_member is None:
        left_size, right_size = sizes.get(left_path, 0), sizes.get(right_path, 0)
        if _token_prefix(left_key, right_key):
            # The prefix IS the maker and the longer name is a tree that
            # belongs under it: the short name is the maker and the
            # longer one is a product line beside it.
            # Mutation: canonicalise the longer name and the report proposes
            # filing the maker under its own product.
            canonical_member = left if len(left_key) < len(right_key) else right
        elif left_size != right_size:
            canonical_member = left if left_size > right_size else right
        else:
            # Both keys fold alike here, so the raw name decides.
            canonical_member = min((left, right), key=lambda name: (name.casefold(), name))
        canonical = canonical_member
    else:
        canonical = table_name
    return {
        "level": level_path,
        "members": [left_path, right_path],
        "canonical": canonical,
        "also": right if canonical_member == left else left,
        "why": why,
    }


def _variant_index_add(index: Dict[str, List[dict]], key: str, record: dict) -> None:
    """Register one pair under one lookup key, ONCE.

    A pair is a dict (unhashable) and one pair can reach one key through both of its
    members - two spellings of one alias, or a member whose raw fold IS the other
    member's resolved key - so identity is the dedupe. Without it a per-name preview
    would recompute the same record twice and the equality test against
    `placement_variants()` would still pass while the work doubled.
    """
    if not key:
        return
    bucket = index.setdefault(key, [])
    if any(item is record for item in bucket):
        return
    bucket.append(record)


def placement_variants_index(
    levels: Sequence[dict],
    *,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
) -> Tuple[List[dict], VariantSizes, Dict[str, List[dict]], Dict[str, List[dict]]]:
    """The pair scan ONCE, plus the incidence index a per-name preview reads.

    `placement_variants()` rebuilds this from scratch, which measured 5.83 s at 1,333
    top-level directories - fine once, impossible per name (the review queue asks
    about ~1,300 names). So the O(n²) walk happens here, once per batch, and returns:

    * `pairs` - exactly what `placement_variants()` returns today, same dicts, same sort;
    * `sizes` - the per-level entry counts the canonical rule reads, with the
      top-level NAMES carried beside them (`VariantSizes`);
    * `by_raw` - folded member spelling -> the pairs it is a member of;
    * `by_resolved` - the SAME pairs under `library.maker_key(raw_fold)` as well as the
      raw fold. The alias-resolved channel is load-bearing rather than tidy: a pair
      suppresses or re-spells against the vocabulary, and `_system_key`/`maker_display`
      resolve aliases FIRST, so confirming `Moth Labs` can suppress or re-spell a pair
      whose member is spelled `Moth Lab` and whose raw fold is therefore not `moth
      labs` at all. Keying only on the raw fold would miss that pair and ship a preview
      that disagrees with the pass.
    """
    sizes = VariantSizes({level["path"]: len(level["entries"]) for level in levels}, ())
    pairs: List[dict] = []
    by_raw: Dict[str, List[dict]] = {}
    by_resolved: Dict[str, List[dict]] = {}
    for level in levels:
        if level["path"] != ".":
            continue
        names = sorted(
            (entry["name"] for entry in level["entries"] if entry["kind"] == "dir"),
            key=lambda name: (name.casefold(), name),
        )
        sizes.names = tuple(names)
        for index, left in enumerate(names):
            for right in names[index + 1:]:
                record = _variant_record(level["path"], left, right, sizes, library)
                if record is None:
                    continue
                pairs.append(record)
                for raw in (_vendor_key(left), _vendor_key(right)):
                    _variant_index_add(by_raw, raw, record)
                    _variant_index_add(by_resolved, raw, record)
                    _variant_index_add(by_resolved, library.maker_key(raw), record)
    pairs.sort(key=lambda pair: (pair["level"], pair["members"][0].casefold(), pair["members"][1].casefold()))
    return pairs, sizes, by_raw, by_resolved


def placement_variants(
    levels: Sequence[dict],
    *,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
) -> List[dict]:
    """Casing-variant TOP-LEVEL folder pairs, never across levels.

    `SOME MAKER`/`Some Maker` and a punctuation variant of one name are one maker
    spelled twice; `Some Maker`/`Some Maker Streets` are two trees whose names
    overlap. All are reported as a PAIR with one canonical spelling - the
    report proposes, it never merges, because merging two folders is a move the
    operator has not approved. Only DIRECTORY entries are members, so an archive
    twin (`Thing.zip` beside `Thing/`) can never pair with the folder it extracted.

    A pair of a declared SYSTEM is NOT a maker variant: two spellings of one product
    LINE are reported as system containers, and a "canonical" there would propose a
    maker folder for a line that is not a maker. Mutation: let the pair through and
    every row inside that line is filed under a folder named after the product line.

    The TOP LEVEL only, because that is the only place a duplicate maker folder can
    appear: the row a casing variant would create is a second top-level folder for a
    maker the tree already has. Deeper listings are part folders, where a one-edit
    name is the numbering (`pose_1`/`pose_2`, `Bot 1`/`Bot 2`, `Wave 2`/`Wave 3`) and
    a token prefix is packaging (`X`/`X Supported`), not a maker spelled twice. On
    the live mount the top-level check finds exactly three pairs and a whole-tree
    check finds several thousand, which is the measurement this bound exists for.
    """
    pairs, _sizes, _by_raw, _by_resolved = placement_variants_index(levels, library=library)
    return pairs


def _variant_member(current: str, variants: Sequence[dict]) -> Tuple[Optional[dict], Optional[str]]:
    """The variant pair (and the member path) an ancestor of this row belongs to."""
    parts = [part for part in (current or "").split("/") if part]
    ancestors = ["/".join(parts[:index]) for index in range(1, len(parts) + 1)]
    for pair in variants:
        for member in pair["members"]:
            if member in ancestors and os.path.basename(member) != pair["canonical"]:
                return pair, member
    return None, None


def _maker_half(vocabulary: Optional[dict], makers: Optional[dict]) -> Dict[str, dict]:
    """The MAKER-grade half of a vocabulary, whichever shape the caller hands in.

    `maker_vocabulary()` returns `{"makers": ..., "candidates": ...}`. A caller that
    supplies the maker map alone (a test, or a caller that wants no candidates) is
    accepted, because only `makers` may INVENT a folder: a candidate is a run that
    FAILED promotion, and naming a new folder after one is exactly the invention the
    promotion floor exists to stop. That is why `name-evidence`, `two-makers` and
    `_named_vendors` read this half only - and why `_container_half()` is a separate
    function: a container is a folder that already exists, which is a different fact.
    """
    if makers is not None:
        return makers
    if not vocabulary:
        return {}
    if "makers" in vocabulary or "candidates" in vocabulary:
        return vocabulary.get("makers") or {}
    return vocabulary


def _container_half(vocabulary: Optional[dict], makers: Optional[dict]) -> Dict[str, dict]:
    """The CONTAINER map: both halves of a vocabulary, whichever shape is handed in.

    A MAKER is a name claim that may INVENT a folder, so the rules that do that
    (`name-evidence`, `two-makers`, `_named_vendors`) read `makers` only. A CONTAINER
    is a different fact: the folder is already on disk and holds drops. That is why
    `candidates` belongs here - a run that failed promotion is still a folder the
    tree demonstrates with `PLACEMENT_MIN_SIBLINGS` distinct drops, and naming an
    EXISTING folder as a destination invents nothing. Measured: reading `makers`
    only collapsed a measured library's vendor folders - 88, 74 and eight more - to
    one row each and lost 299 rows from the artefact.

    Mutation: use this map for a rule that INVENTS a folder and a failed run becomes
    a maker; read `makers` only for ancestor/container evidence and the vendor
    containers disappear from the report.
    """
    if makers is not None:
        return makers
    if not vocabulary:
        return {}
    if "makers" in vocabulary or "candidates" in vocabulary:
        return {
            **(vocabulary.get("candidates") or {}),
            **(vocabulary.get("makers") or {}),
        }
    return vocabulary


def _ancestor_maker(
    current: str,
    containers: Dict[str, dict],
    *,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    split_names: Sequence[str] = (),
) -> Tuple[Optional[str], Optional[dict]]:
    """The nearest folder above the row that the tree demonstrates, and its record.

    `containers` is `_container_half()`: the promoted makers AND the demonstrated
    candidates. An ancestor decides WHERE a row already is, not whether a folder may
    be invented, so a non-promoted container is evidence; `placement()` reports the
    ancestry at `medium` confidence instead of pretending the run is a declared maker,
    and proposes no folder for it - the row stays in the folder it is already in.

    A SYSTEM folder is never container evidence, even if a system key ever shared a
    spelling with a maker: a system is a product LINE, and walking past it is what
    lets the row's own documents decide instead.

    `split_names` is the configured import area (plus any explicit override): an
    ancestor path matching one of those names (top-level only, single component) is
    skipped entirely, so the configured area is NEVER maker/container evidence for a
    row beneath it.
    """
    path = _parent_of(current)
    while path:
        if not _split_name_match(path, split_names):
            key = _vendor_key(os.path.basename(path))
            if _system_key(key, library) is None and key in containers:
                return path, containers[key]
        path = _parent_of(path)
    return None, None


def _nearest_system(
    current: str, *, library: LibraryVocabulary = EMPTY_VOCABULARY
) -> Optional[str]:
    """The folded key of the nearest ancestor folder that is a system THIS library knows."""
    path = _parent_of(current)
    while path:
        key = _system_key(os.path.basename(path), library)
        if key is not None:
            return key
        path = _parent_of(path)
    return None


def _run_position(folded: str, key: str) -> Optional[str]:
    """Where a folded name carries `key` as a whole-token run: prefix/middle/suffix.

    `_key_in` answers yes/no; the position is what the evidence line reports, and a
    suffix is the strongest signpost of a company name (the `Mf-1j77` ranking will
    read it). Returns None when the run is not there at all.
    """
    if not key or not _key_in(folded, key):
        return None
    tokens = folded.split()
    key_tokens = key.split()
    if tokens[:len(key_tokens)] == key_tokens:
        return "prefix"
    if tokens[-len(key_tokens):] == key_tokens:
        return "suffix"
    return "middle"


@dataclass(frozen=True)
class EntryTokens:
    """One level's entries, tokenised once: the evidence `_sibling_run` counts.

    `folded` is `_vendor_key(entry["name"])` and `runs` is `maker_tokens(entry["name"])`
    for every entry, in the listing's own order. Both are read-only and share no state
    with the listing, which is why one build can serve every row decided against it.
    """

    folded: Tuple[str, ...]
    runs: Tuple[Tuple[dict, ...], ...]


def entry_token_index(levels: Sequence[dict]) -> Dict[str, EntryTokens]:
    """Every level's entry tokens, keyed by level path, for many rows and ONE listing.

    `_sibling_run` corroborates a row against the entries BESIDE it, for every row it
    decides. That count is a per-LISTING fact, not a per-row one: a row at the top
    level tokenises all ~1,300 of its siblings, so previewing 1,283 names against one
    unchanged listing called `maker_tokens()` 3.6M times and spent 36 of a pass's 37
    seconds there. A caller that decides many rows against the SAME listing builds this
    ONCE and passes it to `placement(token_index=...)`.

    The index is BUILT BY THE CALLER and passed explicitly: there is no module state, no
    cache keyed by an argument that could be mutated under it, and a caller that passes
    nothing keeps `_sibling_run`'s own lookup byte for byte.

    FIRST path wins, exactly as `_sibling_run`'s `next((record for record in ...))`
    lookup does when two level records name one path, so an index built from a listing
    and a scan of that same listing cannot disagree.
    """
    index: Dict[str, EntryTokens] = {}
    for level in levels:
        path = level["path"]
        if path in index:
            continue
        entries = level["entries"]
        index[path] = EntryTokens(
            folded=tuple(_vendor_key(entry["name"]) for entry in entries),
            runs=tuple(tuple(maker_tokens(entry["name"])) for entry in entries),
        )
    return index


def _sibling_run(
    current: str, name: str, levels: Sequence[dict], makers: Dict[str, dict],
    *, tunables: PlacementTunables = DEFAULT_TUNABLES,
    token_index: Optional[Mapping[str, EntryTokens]] = None,
) -> Tuple[Optional[str], Optional[dict]]:
    """The maker-grade token run in the row's OWN name that its siblings corroborate.

    A name run is evidence only when `tunables.min_siblings` entries in the row's own
    parent share it: a maker's drop arrives beside its siblings. One entry carrying a
    run is a name, not a maker. The run may sit at ANY offset - a numbering prefix
    before it must not hide it - and the count is taken from the same listing
    `scan_levels` produced, so the evidence is auditable.

    `token_index` is `entry_token_index()`'s answer for THIS `levels` listing, passed by
    a caller deciding many rows against it (`placement()` threads it); a parent absent
    from it falls back to the scan, and `None` - every pre-existing caller, and the
    `_impact_reference()` oracle - scans the listing exactly as before. The index
    shortens nothing but the tokenisation: an entry's folded name and runs are the same
    values either way, so the answer is identical.

    Returns `(key, {"canonical", "count", "spelling", "position"})` for the strongest
    corroborated run, or `(None, None)`.
    """
    runs = [token for token in maker_tokens(name) if token["key"] in makers]
    # A CONFIRMED name outranks the generic packaging filter. `maker_tokens` refuses a
    # run carrying a packaging word (`the`, `print`) because that refusal is what stops
    # a mined run inventing a maker; but a name the OPERATOR confirmed is not a guess,
    # and a library really can have a maker whose name carries such a word. Without
    # this second source, confirming one could never place a row - the queue would
    # accept a decision the engine could not honour.
    folded_name = _vendor_key(name)
    for key in sorted(makers):
        if any(token["key"] == key for token in runs):
            continue
        position = _run_position(folded_name, key)
        if position is None:
            continue
        runs.append({"key": key, "display": makers[key]["canonical"], "position": position})
    if not runs:
        return None, None
    parent = _parent_of(current) or "."
    tokens = None if token_index is None else token_index.get(parent)
    if tokens is None:
        level = next((record for record in levels if record["path"] == parent), None)
        if level is None:
            return None, None
        sibling_folded = [_vendor_key(entry["name"]) for entry in level["entries"]]
        sibling_runs = [maker_tokens(entry["name"]) for entry in level["entries"]]
    else:
        sibling_folded, sibling_runs = tokens.folded, tokens.runs
    best: Optional[Tuple[str, dict]] = None
    for token in runs:
        count = sum(
            1 for index, entry_runs in enumerate(sibling_runs)
            if _key_in(sibling_folded[index], token["key"])
            or any(other["key"] == token["key"] for other in entry_runs)
        )
        if count < tunables.effective().min_siblings:
            continue
        candidate = {
            "canonical": makers[token["key"]]["canonical"],
            "count": count,
            "spelling": token["display"],
            "position": token["position"],
        }
        if best is None or (count, len(token["key"])) > (best[1]["count"], len(best[0])):
            best = (token["key"], candidate)
    return best if best is not None else (None, None)


def _named_vendors(name: str, makers: Dict[str, dict]) -> List[str]:
    """The MAKER-grade keys whose folded tokens appear in the row's own name.

    `makers` only, never `candidates`: a candidate is an unpromoted run, and letting
    one demote a row to `undecided` is how a container proof row (55 rows, 0
    moves) would break.
    """
    folded = _vendor_key(name)
    return sorted(key for key in makers if _key_in(folded, key))


# The attribution anchors a document used by a human states its maker beside. Nothing
# else may name a maker: `All rights reserved`, `Adobe InDesign` and `Gorilla Glue`
# are real strings in real instruction sheets, and a bare-noun regex makes all three
# into makers.
#
# A bare `\bby\b` and a bare `(c)` are deliberately NOT anchors (Mf-sfid): they match
# licence boilerplate and the `on Thingiverse` attribution lines that are CREATOR
# evidence already captured by `_parse_vendor_text`, so they turned the live
# `unlisted_makers` list into a legal notice. Mutation: put either back and
# `ACCESSING OR USING THE SITE` is reported as a studio.
_MENTION_ANCHOR = re.compile(
    r"(?:made|created|designed|sculpted|produced|manufactured|modelled|modeled|painted|written)\s+by"
    r"|\u00a9"
    r"|\bcopyright\b",
    re.IGNORECASE,
)

# Packaging, legal and tool words that are never a maker, so a captured attribution
# window cannot carry them into `unlisted`.
_MENTION_NOISE = frozenset({
    "a", "adobe", "adobe indesign", "all", "all rights reserved", "an", "and", "author",
    "click", "default", "email", "gorilla", "gorilla glue", "hand", "handmade",
    "indesign", "itself", "licence", "license", "means", "no one", "permission",
    "request", "reserved", "rights", "rights reserved", "see", "the", "the author",
    "this", "using",
})

# Whole names that are a SITE or a legal phrase, never a maker. A generic word is
# rejected only as the WHOLE captured name: `Trademarks` and `ACCESSING OR USING THE
# SITE` are noise, while a real studio whose name happens to carry one of these words
# is still accepted because the full name is not in this set.
_UNLISTED_GENERIC = frozenset({
    "thingiverse", "printables", "myminifactory", "makerworld", "user", "users",
    "copyright", "all", "rights", "reserved", "terms", "conditions", "designs",
    "trademarks", "accessing", "using", "site", "license", "licence",
})


def _mention_window(body: str, start: int, size: int = 80) -> str:
    """The clause after an attribution anchor: bounded, one line, whitespace collapsed."""
    window = body[start:start + size]
    window = re.split(r"[\r\n]|(?<=[.!?])\s", window)[0]
    return " ".join(window.split()).strip(_TRAILING_JUNK).strip(" -\t:")


def _unlisted_name(window: str) -> Optional[str]:
    """The maker name an attribution window states, when it is not a declared maker.

    Conservatively shaped and NEVER used to name a folder: the window's LEADING run of
    Title-Case / mixed-case tokens (first character upper), at most three, every token
    carrying a letter, no token folding to `_MENTION_NOISE`, the whole name not in
    `_UNLISTED_GENERIC`, and more than one ALL-CAPS token rejected outright - legal
    boilerplate (`ALL RIGHTS RESERVED`, `ACCESSING OR USING THE SITE`) is all caps.
    This is what turns a copyright line naming an unknown studio into an
    `unlisted_makers` entry instead of a folder.

    Mutation: accept arbitrary capitalised runs and `ALL RIGHTS RESERVED` and
    `Thingiverse user Bacon2002` become studios the operator has to read past; accept
    only the first token of a long run and `ACCESSING` survives on its own.
    """
    tokens: List[str] = []
    for token in window.split()[:3]:
        if not token or not token[0].isupper():
            break
        if not any(char.isalpha() for char in token):
            break
        if _vendor_key(token) in _MENTION_NOISE:
            break
        tokens.append(token)
    if not tokens:
        return None
    if len(tokens) > 1 and all(token.isupper() for token in tokens):
        return None
    name = " ".join(tokens).strip(_TRAILING_JUNK).strip(" -\t")
    if not name:
        return None
    folded = _vendor_key(name)
    if folded in _UNLISTED_GENERIC or folded in _MENTION_NOISE:
        return None
    if len(folded) < 3 or not any(char.isalpha() for char in folded):
        return None
    return name


def _maker_mentions(
    text: str, where: str, library: LibraryVocabulary = EMPTY_VOCABULARY
) -> Dict[str, List[dict]]:
    """The makers a document states, as `{"declared": [...], "unlisted": [...]}`.

    A CONFIRMED maker (`library.makers`) matched as a whole-token run beside an
    attribution anchor is `high` - that is a sentence doing the work. The same run
    with no anchor anywhere in the document is `medium`, because a bare mention may be
    a licence or a link. A name an anchor captured that is NOT confirmed is recorded in
    `unlisted` and NEVER names a folder: it is evidence for the operator, not a
    decision for the engine, and on a fresh install (`EMPTY_VOCABULARY`) every
    document-stated name is unlisted.

    Mutation: regex arbitrary capitalised nouns without an anchor and `Adobe InDesign`
    (a tool) and `Gorilla Glue` (a glue) become makers; drop the unlisted list and a
    real but undeclared studio disappears from the report entirely.
    """
    body = (text or "")[:DOC_CHAR_CAP]
    declared: Dict[str, dict] = {}
    unlisted: Dict[str, dict] = {}
    if not body:
        return {"declared": [], "unlisted": []}
    for anchor in _MENTION_ANCHOR.finditer(body):
        window = _mention_window(body, anchor.end())
        if not window:
            continue
        folded = _vendor_key(window)
        matched = [key for key in sorted(library.makers) if _key_in(folded, key)]
        if matched:
            for key in matched:
                declared[key] = {
                    "maker": library.makers[key], "where": where, "confidence": "high",
                }
            continue
        name = _unlisted_name(window)
        if name is not None:
            unlisted.setdefault(_vendor_key(name), {"name": name, "where": where})
    folded_body = _vendor_key(body)
    for key in sorted(library.makers):
        if key in declared:
            continue
        if _key_in(folded_body, key):
            declared[key] = {
                "maker": library.makers[key], "where": where, "confidence": "medium",
            }
    return {
        "declared": [declared[key] for key in sorted(declared)],
        "unlisted": [unlisted[key] for key in sorted(unlisted)],
    }


def _handle_key(
    handle: str, library: LibraryVocabulary = EMPTY_VOCABULARY
) -> Optional[str]:
    """The confirmed maker key a provider handle names, or None.

    A handle is written the way the provider writes it, without spaces:
    a handle written without spaces folds to a compact key that is not the spaced
    one. So the
    comparison runs on the COMPACT form as well - separators removed, case folded -
    and that is still an exact equality: a suffixed handle folds to a suffixed key
    and matches nothing. Mutation: accept a handle by substring and a suffixed one
    becomes the maker it was suffixed from.
    """
    key = _vendor_key(handle)
    if not key:
        return None
    resolved = library.maker_key(key)
    if resolved in library.makers:
        return resolved
    compact = key.replace(" ", "")
    for candidate in sorted(library.makers):
        if candidate.replace(" ", "") == compact:
            return candidate
    return None


def _declared_handle(
    text: str, library: LibraryVocabulary = EMPTY_VOCABULARY
) -> Optional[dict]:
    """The declared-maker handle a piece of text carries, as `{"maker", "handle"}`.

    `myminifactory.com/users/FatesEnd/collection/...` is the only place a drop's maker
    is stated when its README states nothing but a link, so it is a MAKER witness and
    never a site.
    """
    for match in _HANDLE_PATH.finditer(text or ""):
        handle = match.group("handle").strip()
        key = _handle_key(handle, library)
        if key is not None:
            return {"maker": library.makers[key], "handle": handle}
    return None


def maker_from_handle(
    facts: Facts, library: LibraryVocabulary = EMPTY_VOCABULARY
) -> Optional[dict]:
    """A maker name carried by a provider HANDLE, or None.

    `myminifactory.com/users/FatesEnd/collection/...` is a maker witness - it is the
    only place a drop's maker is stated when its README states nothing. `_classify_url`
    refuses that URL as a SITE (correctly: a creator page is not a model), and
    `_offer_provenance` keeps the refused profile path in `provenance["unresolved"]`.
    This reads that ledger and claims a maker ONLY when the handle is a confirmed
    maker key on the compact fold, so `users/erin` never invents a maker called
    "erin".

    It is a MAKER witness, never a site: the handle is not added to
    `provenance["candidates"]` and no `MyMiniFactory/` folder is proposed from it.
    Mutation: accept any handle and every collection URL becomes a maker folder.
    """
    for item in facts.provenance.get("unresolved") or []:
        claimed = _declared_handle(item.get("text"), library)
        if claimed is None:
            continue
        return {
            "maker": claimed["maker"],
            "handle": claimed["handle"],
            "where": item.get("where"),
        }
    return None


# The vocabulary `source` values that MAY name a folder: the operator's declaration
# and the mined promotion. `candidate` is a run the tree demonstrates but no document
# and no declaration promotes, so it is CONTAINER evidence only - a fact about a
# folder that already exists, never a folder the report would invent.
_PROMOTED_SOURCES = frozenset({"declared", "mined"})

# The fixed source rank of a maker claim. Ancestor and document are hard evidence; a
# name is weaker than either (a folder can be named after its product); a creator is
# attribution and needs corroboration; the system default fills a gap and nothing
# else.
_MAKER_RANK = {
    "ancestor": 0,
    "document": 1,
    "name-declared": 2,
    "name-token": 3,
    "creator": 4,
    "system-default": 5,
}


def row_maker(
    facts: Facts,
    *,
    current: Optional[str] = None,
    levels: Sequence[dict],
    makers: Dict[str, dict],
    containers: Optional[Dict[str, dict]] = None,
    creator_rows: int = 0,
    archive_evidence: Optional[dict] = None,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
    token_index: Optional[Mapping[str, EntryTokens]] = None,
) -> dict:
    """Who made this row, as claims ranked `ancestor > document > name > creator`.

    Returns `{"maker", "system", "claims", "agrees", "unlisted"}`. `claims` is the
    artefact's evidence list - one `{"source", "maker", "where", "confidence"}` per
    witness - and `placement()` puts THIS list on the row rather than inventing a
    second one, so a diff can say "the row gained a document" without re-deriving why.

    `agrees` is False when the claims name two different makers. `maker` still reports
    the top-ranked claim, because "the ancestor says X and a PDF says Y" is more useful
    than "unknown" - but the disagreement is on the row for anyone who reads `agrees`.

    A system's DEFAULT maker (`library.system_makers`) FILLS A GAP only: it is
    appended when nothing else claims a maker, at `low` confidence and source
    `system-default`, and `placement()` never places a folder on it (that case is
    `system-hold`, undecided, 0 moves). Mutation: let the default outrank a document
    and every third-party drop inside the system folder is filed under its publisher
    without a document saying so.

    `system` is the nearest system THIS LIBRARY knows as an ancestor, folded key or
    None. It is a fact about the row's container, not a maker.

    `containers` is the CONTAINER map (`_container_half()`: promoted makers plus the
    demonstrated candidates) and is read for the ANCESTOR claim only. An ancestor
    that is not promoted is still exactly where the row already is, so its claim is
    `medium`, not `high`: the run is demonstrated by N drops but nothing declared it,
    and no new folder is being named. Mutation: read `makers` here and every row
    inside a non-promoted vendor container loses its ancestor claim.

    `token_index` is `entry_token_index()`'s answer for this listing, handed to
    `_sibling_run` so a caller deciding many rows tokenises the siblings once; `None`
    scans the listing per row, as every pre-existing caller does.
    """
    rel = facts.rel if current is None else current
    name = facts.name
    claims: List[dict] = []
    unlisted: List[dict] = []
    system = _nearest_system(rel, library=library)
    tunables = tunables.effective()

    container_map = makers if containers is None else containers
    ancestor_path, ancestor_record = _ancestor_maker(
        rel, container_map, library=library,
        split_names=curator_areas.split_containers(tunables.effective().import_area),
    )
    if ancestor_record is not None:
        promoted = ancestor_record.get("source") in _PROMOTED_SOURCES
        claims.append({
            "source": "ancestor", "maker": ancestor_record["canonical"],
            "where": ancestor_path,
            "confidence": "high" if promoted else "medium",
        })

    evidence = archive_evidence or {}
    for mention in (evidence.get("makers") or {}).get("declared") or []:
        claims.append({
            "source": "document",
            "maker": mention.get("maker"),
            "where": mention.get("where"),
            "confidence": mention.get("confidence", "medium"),
        })
    unlisted.extend((evidence.get("makers") or {}).get("unlisted") or [])
    handle = maker_from_handle(facts, library)
    if handle is not None:
        claims.append({
            "source": "document",
            "maker": handle["maker"],
            "where": f"{handle['where']} (handle {handle['handle']})",
            "confidence": "high",
        })

    own_key = _vendor_key(name)
    own_display = library.maker_display(own_key)
    if own_display is not None:
        claims.append({
            "source": "name-declared", "maker": own_display,
            "where": rel, "confidence": "high",
        })

    _run_key, run = _sibling_run(
        rel, name, levels, makers, tunables=tunables, token_index=token_index,
    )
    if run is not None:
        claims.append({
            "source": "name-token", "maker": run["canonical"],
            "where": rel, "confidence": "medium",
        })

    creator_entry = facts.metadata.get("creator") or {}
    creator = creator_entry.get("value")
    if creator:
        creator_key = _vendor_key(creator)
        own_prefix = vendor_prefix(name)
        corroborated = creator_rows >= tunables.creator_corroboration
        overlaps = own_prefix is not None and _token_prefix(creator_key, _vendor_key(own_prefix))
        if corroborated or overlaps:
            claims.append({
                "source": "creator", "maker": creator.strip(),
                "where": creator_entry.get("where"),
                "confidence": "high" if corroborated else "medium",
            })

    if not claims and system is not None:
        default_key = library.system_makers.get(system)
        if default_key:
            claims.append({
                "source": "system-default",
                "maker": library.makers.get(default_key, default_key),
                "where": library.systems.get(system, system),
                "confidence": "low",
            })

    # Ranked, then strongest first within one source: the list is the artefact's
    # evidence ORDER, and `maker` is its leader.
    claims.sort(key=lambda claim: (
        _MAKER_RANK.get(claim["source"], 9), -_CONFIDENCE_RANK[claim["confidence"]],
    ))
    makers_named = {claim["maker"] for claim in claims if claim.get("maker")}
    return {
        "maker": next((claim["maker"] for claim in claims if claim.get("maker")), None),
        "system": system,
        "claims": claims,
        "agrees": len(makers_named) <= 1,
        "unlisted": unlisted,
    }


def _placement_decision(
    facts: Facts,
    *,
    levels: Sequence[dict],
    current: Optional[str] = None,
    walk_vocabulary: Optional[Dict[str, dict]] = None,
    variants: Optional[List[dict]] = None,
    creator_rows: int = 0,
    split_containers: Optional[Sequence[str]] = None,
    makers: Optional[Dict[str, dict]] = None,
    archive_evidence: Optional[dict] = None,
    documented: frozenset = frozenset(),
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
    token_index: Optional[Mapping[str, EntryTokens]] = None,
) -> dict:
    """The ten-rule evidence cascade for one row. `placement()` adds the import lift.

    `levels` is a REQUIRED keyword-only argument with no default on purpose: the
    vocabulary and the casing check are derived from ONE `scan_levels()` walk, and a
    caller that forgets it cannot fall back to a second, different derivation. An
    earlier design derived the top-level names ad hoc and missed the casing pairs;
    the fix is structural, so the failure mode cannot recur.

    `current` defaults to `facts.rel` (the row's storage-relative path).
    `walk_vocabulary` holds `maker_vocabulary()`'s `{"makers", "candidates"}` dict for
    THIS WALK - it is named for what it is, because `library` is the operator's
    confirmed vocabulary and the two are different facts: one is what the tree shows,
    the other is what the operator decided. `makers` overrides the walk's maker half
    for a caller that already has one. `archive_evidence` is a `harvest_documents()`
    result - the row's outermost-first evidence from inside its own archives - and is
    passed IN rather than read here so this function stays pure and a test can decide
    a row without touching a `.zip`. `documented` is the set of folded maker keys
    documents named - the confirmed makers AND the unlisted names they attributed -
    which the vocabulary promotion reads. `library` and `tunables` are the two
    ARGUMENTS this module is built around: nothing library-specific is read from
    source, so a fresh install decides with an empty vocabulary and the default
    thresholds.

    The rule order is FIXED and first-match-wins, and it is `PLACEMENT_RULES` in order
    (the ten evidence rules below; `placement()` applies the eleventh, `import-area`,
    after this cascade): casing-variant, ambiguous-vendor, ancestor-maker, two-makers,
    document-maker, name-evidence, creator, site, system-hold, top-level.
    `two-makers` deliberately
    comes AFTER `ancestor-maker`: moving a collab drop out of its own maker's folder
    because its name mentions two makers would break a container row that already sits
    in the right place, and the folder it already sits in is the stronger fact.
    `system-hold` comes after the evidence rules for the same reason - a document that
    names a maker lifts a system-folder row out of the holding pattern.

    `split_containers` is threaded so the report's container vocabulary reaches the
    evidence line (it explains why a child of the configured import area is lifted to
    the top level); when `None`, the split set is the configured import area of the
    effective `tunables` (`curator_areas.split_containers(tunables.import_area)`).
    The configured import area is a per-library value and is never maker evidence,
    because a landing zone is not a maker.

    `token_index` is `entry_token_index(levels)`'s answer for THIS listing, for a caller
    deciding many rows against it: the sibling corroboration then costs one per-entry
    tokenisation per listing instead of one per row. It changes no answer - the index
    holds the same folded names and runs the scan would compute - and passing nothing
    (every pre-existing caller) keeps the per-row scan, which is why `_impact_reference()`
    stays a true oracle.

    A MAKER and a CONTAINER are two different facts. A maker is a name claim that may
    INVENT a folder, so `name-evidence`, `two-makers` and `_named_vendors` read
    `walk_vocabulary["makers"]` (promoted only). A container is a folder that already
    exists and holds drops, so the ancestor branch reads `_container_half()` - both
    halves - and proposes a destination that depends on whether that folder may NAME
    anything:

    - a PROMOTED container (`declared`/`mined`) proposes
      `os.path.basename(ancestor_path)`, the folder's OWN spelling, because the
      destination is the folder the row is already in. A confirmed spelling never
      silently renames an existing folder (a folder in the library's own casing keeps
      it); the paired-spelling case is `casing-variant`, which runs before this
      branch. `maker` still carries the canonical DISPLAY.
    - an UNPROMOTED container is a run the tree demonstrates and no document and no
      declaration promotes, so it may not name a folder at all. It proposes the row's
      OWN PARENT - the same `parent` the other rules keep - so `proposed == current`,
      `moves == 0`, and an ancestor claim that is `medium` with an evidence line
      saying the run is demonstrated but not confirmed cannot deny the folder it
      proposes: there is none.

    The consequence of both is structural rather than a claim in a sentence: a row
    nested under an unconfirmed container stays where it is (`Mf-1ifv`). Taking the
    folder's own spelling for the unpromoted half turned
    `import/<container>/<drop>` into `<drop>` at the TOP level, a new folder named
    after an unconfirmed name with `moves == 1`, under a sentence saying no new folder
    is named. Routing the unpromoted half to another rule is not an option either:
    `top-level` names the same `''`, and `name-evidence`/`document-maker` would change
    `rule` and `maker` for a row whose container is the stronger fact.
    """
    rel = facts.rel if current is None else current
    tunables = tunables.effective()
    split = (
        tuple(split_containers) if split_containers is not None
        else curator_areas.split_containers(tunables.import_area)
    )
    if walk_vocabulary is None:
        walk_vocabulary = maker_vocabulary(levels, documented=documented,
                                           library=library, tunables=tunables)
    maker_map = _maker_half(walk_vocabulary, makers)
    container_map = _container_half(walk_vocabulary, makers)
    if variants is None:
        variants = placement_variants(levels, library=library)
    name = facts.name
    parent = _parent_of(rel)
    archive_only = os.path.isfile(facts.path) and os.path.splitext(name)[1].lower() in ARCHIVE_EXTS
    who = row_maker(
        facts, current=rel, levels=levels, makers=maker_map,
        containers=container_map,
        creator_rows=creator_rows, archive_evidence=archive_evidence,
        library=library, tunables=tunables, token_index=token_index,
    )
    system = who["system"]

    def row(
        kind: str,
        rule: str,
        evidence: str,
        *,
        parent: str,
        maker: Optional[str] = None,
        site: Optional[str] = None,
        undecided: Optional[str] = None,
        variant: Optional[dict] = None,
    ) -> dict:
        proposed = _rel_join(parent, name)
        # `moves` is a fact about two directories, never a preference: the row moves
        # exactly when the destination directory is not the one it is in now.
        moves = 0 if _parent_of(proposed) == _parent_of(rel) else 1
        return {
            "current": rel,
            "proposed": proposed,
            "parent": parent,
            "kind": kind,
            "rule": rule,
            "evidence": evidence,
            # `vendor` is kept for one release as an ALIAS of `maker`, so a consumer
            # reads the same value under the old name while the diff reports the change
            # once, on `maker`.
            "vendor": maker,
            "maker": maker,
            "site": site,
            "undecided": undecided,
            "variant": variant,
            "moves": moves,
            "name": name,
            "bytes": facts.bytes,
            "models": facts.models,
            "archives": facts.archives,
            "archive_only": archive_only,
            "system": system,
            "claims": who["claims"],
            # Filled by `placement_rows`: the content census, the harvested document
            # list, which pass decided this row, and the harvest record itself. They
            # are declared here so EVERY row carries the same key set.
            "content": None,
            "documents": [],
            "decision_pass": 1,
            "harvest": None,
        }

    # 1. A casing variant that is not the pair's canonical spelling does not move:
    #    the report names the canonical and lists the other, and merging two real
    #    folders is the operator's decision, not a dry run's. A pair of a declared
    #    SYSTEM is skipped outright: two spellings of one product line are a system
    #    holding, not a maker variant, and `placement_variants` does not report it.
    pair, member = _variant_member(rel, variants)
    if pair is not None and not any(
        _system_key(os.path.basename(item)) for item in pair["members"]
    ):
        spelling = os.path.basename(member)
        return row(
            "undecided",
            "casing-variant",
            f"'{spelling}' is a spelling of '{pair['canonical']}' (also listed as "
            f"'{pair['also']}', {pair['why']}): proposed, never merged, so the row stays put",
            parent=parent,
            undecided="casing-variant",
            variant={"member": spelling, "canonical": pair["canonical"], "also": pair["also"]},
        )

    ancestor_path, ancestor_record = _ancestor_maker(
        rel, container_map, library=library, split_names=split,
    )
    ancestor_maker = ancestor_record["canonical"] if ancestor_record is not None else None
    run_key, run = _sibling_run(
        rel, name, levels, maker_map, tunables=tunables, token_index=token_index,
    )

    # 2. The folder above and the rows beside this one disagree: decided BEFORE
    #    anything can move the row, because a row the rules cannot place does not move.
    if ancestor_maker is not None and run is not None and _vendor_key(ancestor_maker) != run_key:
        return row(
            "undecided",
            "ambiguous-vendor",
            f"the folder above names the vendor '{ancestor_maker}' while "
            f"{run['count']} sibling entries name '{run['canonical']}': "
            f"two vendors, one row, so it stays where it is",
            parent=parent,
            undecided="ambiguous-vendor",
        )

    # 2a. The row's own name IS a declared maker, so its folder belongs at the top
    #     level: `System/Studio` proposes `Studio`, never `Studio/Studio`. Then 2a
    #     proper: the row already sits inside
    #     a maker folder. A declared SYSTEM folder is never maker evidence.
    own_key = _vendor_key(name)
    own_record = maker_map.get(own_key)
    if own_record is not None:
        own_maker = own_record.get("canonical") or own_key
        return row(
            "project",
            "ancestor-maker",
            f"the row's own name is the declared maker '{own_maker}', so its folder belongs "
            f"at the top level and not inside a maker or a system folder",
            parent="",
            maker=own_maker,
        )
    if ancestor_maker is not None:
        if ancestor_record.get("source") in _PROMOTED_SOURCES:
            evidence = (
                f"the nearest folder above the row, '{ancestor_path}', names the maker "
                f"'{ancestor_maker}'"
            )
            # The folder's OWN spelling: a declared canonical must never rename a
            # folder that already exists. `casing-variant` handles the pair case.
            destination = os.path.basename(ancestor_path)
        else:
            evidence = (
                f"the nearest folder above the row, '{ancestor_path}', is demonstrated by "
                f"{ancestor_record['count']} drops but is not a declared maker, so no new "
                f"folder is named: the row belongs in the folder it is already in"
            )
            # The row's OWN parent, which is the only destination that agrees with the
            # sentence above. Returning the folder's spelling here moved every row
            # nested under an unconfirmed container ONTO THE TOP LEVEL under that name
            # (`import/Pool/x` -> `Pool/x`, `moves == 1`), which is a new folder named
            # after a name nobody confirmed - the exact thing the sentence denies.
            destination = parent
        return row(
            "project",
            "ancestor-maker",
            evidence,
            parent=destination,
            maker=ancestor_maker,
        )

    # 2b. A name that carries two different makers cannot be filed under either one.
    named = _named_vendors(name, maker_map)
    if len(named) > 1:
        return row(
            "undecided",
            "two-makers",
            "the row's own name names two different makers ("
            + ", ".join(maker_map[key]["canonical"] for key in named)
            + "), so it belongs under neither",
            parent=parent,
            undecided="two-vendors",
        )

    # 2d. A document inside the row's own archives (or a provider handle) names the
    #     maker. Disagreement between documents is `two-vendors`, exactly as the name
    #     case is: two archives naming two makers belong under neither.
    document_claims = [claim for claim in who["claims"] if claim["source"] == "document"]
    if document_claims:
        document_makers = sorted({claim["maker"] for claim in document_claims if claim.get("maker")})
        if len(document_makers) > 1:
            return row(
                "undecided",
                "document-maker",
                "documents inside the row name two different makers ("
                + ", ".join(document_makers)
                + "), so it belongs under neither",
                parent=parent,
                undecided="two-vendors",
            )
        claim = document_claims[0]
        return row(
            "project",
            "document-maker",
            f"'{claim['where']}' inside the row names the maker '{claim['maker']}' "
            f"({claim['confidence']} confidence)",
            parent=claim["maker"],
            maker=claim["maker"],
        )

    # 2b. The row's own name carries a maker run its siblings corroborate.
    if run is not None:
        return row(
            "project",
            "name-evidence",
            f"{run['count']} entries beside this row share the name run '{run['spelling']}' "
            f"(>= {tunables.min_siblings}) at the {run['position']} of the name, which names "
            f"the maker '{run['canonical']}'",
            parent=run["canonical"],
            maker=run["canonical"],
        )

    # 2c. A creator is attribution unless the library corroborates it, or the name
    #     already claims the creator as its prefix.
    creator = (facts.metadata.get("creator") or {}).get("value")
    if creator:
        creator_key = _vendor_key(creator)
        own_prefix = vendor_prefix(name)
        corroborated = creator_rows >= tunables.creator_corroboration
        overlaps = own_prefix is not None and _token_prefix(creator_key, _vendor_key(own_prefix))
        if corroborated or overlaps:
            reason = (
                f"{creator_rows} rows under '{_parent_of(rel) or '.'}' share this creator"
                if corroborated
                else "the row's name prefix names this creator"
            )
            return row(
                "project",
                "creator",
                f"the documents name the creator '{creator}' and {reason}",
                parent=creator.strip(),
                maker=creator.strip(),
            )

    # 3. A site folder is for a download whose only provenance is the site.
    candidates = facts.provenance.get("candidates") or []
    providers = {candidate.get("provider") for candidate in candidates if candidate.get("provider")}
    if len(providers) == 1:
        provider = next(iter(providers))
        site = SITE_FOLDERS.get(provider, provider)
        return row(
            "project",
            "site",
            f"every provenance candidate agrees on {site} ({len(candidates)} candidate(s))",
            parent=site,
            site=site,
        )
    if len(providers) > 1:
        return row(
            "undecided",
            "site",
            "the provenance candidates disagree across providers ("
            + ", ".join(sorted(providers))
            + "), so no site folder is claimed",
            parent="",
            undecided="ambiguous-vendor",
        )

    # 2s. Inside a declared SYSTEM folder and nothing above named a maker: the folder
    #     is a product LINE, not a maker, so the row stays where it is and is listed.
    if system is not None:
        return row(
            "undecided",
            "system-hold",
            f"'{system}' is a system folder this library knows "
            f"({library.systems.get(system, system)}) and not a maker, "
            f"and no document, name or provenance names this row's maker, so it stays where "
            f"it is until one does",
            parent=parent,
            undecided="system-unresolved",
        )

    # 4. No evidence: the top level is where projects without provenance live.
    notes: List[str] = []
    if archive_only:
        notes.append(
            "no document inside the archive names a maker, so the row is placed by name "
            "and ancestor only"
        )
    if parent and _split_name_match(parent, split):
        notes.append(f"'{parent}' is a split container, not a maker")
    notes.append("no maker or site evidence: the top level is where projects without provenance live")
    return row("project", "top-level", "; ".join(notes), parent="")


# --- import-area filing (Mf-snso) ------------------------------------------
#
# The configured import area is a triage zone (Mf-10ov), not a home: a project or an
# undecided directory whose root is STRICTLY INSIDE it is filed out of it. A CONFIRMED
# maker (the library's vocabulary, aliases resolved) sends the folder under the maker
# folder through its own evidence rule; anything else - no evidence, a mined/
# demonstrated/suggested name, an ambiguous row - lifts it to the library top level with
# the confirm-maker note, because an unconfirmed name may never invent a folder. An
# archive row is never turned into a directory move: its evidence only proposes a
# destination, and the planner refuses archive rows before any move is made.

def _strictly_inside_import_area(rel: str, split: Sequence[str]) -> bool:
    """True when the row's path is at least one level BELOW a split/import folder.

    Top component only (an empty `split` never matches, so `import_area=""` disables
    the whole rule). `_split_name_match` compares by `curator_areas.area_key`, strip
    and casefold, never `_vendor_key`'s punctuation folding.
    """
    return "/" in rel and _split_name_match(rel.split("/", 1)[0], split)


def _proposed_inside_area(proposed: str, split: Sequence[str]) -> bool:
    """True when a proposed DESTINATION sits inside the import area.

    `proposed` is the destination path (`<parent>/<name>`, or `<name>` at the top
    level): inside means its TOP component is the area itself (proposed == area) or
    a folder under it. A top-level `proposed = "Name"` is never inside the area.
    """
    cleaned = (proposed or "").strip("/")
    if not cleaned:
        return False
    if "/" in cleaned:
        return _split_name_match(cleaned.split("/", 1)[0], split)
    return _split_name_match(cleaned, split)


def _proposed_under_maker(proposed: str, maker: Optional[str]) -> bool:
    """True when any ANCESTOR component of `proposed` folds to the maker's name.

    Never the basename: `import/Foo -> Foo` is not "under Foo", which is what keeps a
    top-level own-name proposal from reading as the unconfirmed maker's folder.
    """
    if not proposed or not maker:
        return False
    target = fold_name(maker)
    if not target:
        return False
    parts = [part for part in proposed.strip("/").split("/") if part]
    return any(fold_name(component) == target for component in parts[:-1])


def _maker_confirmed(maker: Optional[str], library: LibraryVocabulary) -> bool:
    """True when the library's vocabulary confirms `maker` (aliases resolved)."""
    return bool(maker) and library.maker_display(fold_name(maker)) is not None


def _file_out_of_import(
    record: dict,
    *,
    rel: str,
    split: Sequence[str],
    library: LibraryVocabulary,
) -> dict:
    """The `import-area` filing override, applied AFTER the evidence cascade.

    Only rows STRICTLY inside the configured import area are touched; everything
    outside is returned unchanged. A project row whose destination is already
    outside the area and not under an unconfirmed maker (a site folder, a confirmed
    `<maker>/<name>`, or a top-level `Name`) is left alone - including an
    already-top-level own-name proposal, which must not acquire a false
    confirm-maker note. A project row whose destination would sit inside the area,
    or under an UNCONFIRMED maker, is lifted to the top level and tagged
    `rule="import-area"`, keeping the maker suggestion and appending the reason
    (plus the confirm-maker note when a maker is named). An undecided directory row
    strictly inside the area becomes `kind="project"`, `rule="import-area"`, top
    level (so the invariant holds: no decided directory row inside the area stays
    undecided). An archive row keeps its kind/rule and is only reproposed at the
    top level when its destination would be inside the area, with the archive
    sentence (never `kind="project"`, never a directory move).
    """
    if not _strictly_inside_import_area(rel, split):
        return record
    proposed = record.get("proposed") or ""
    maker = record.get("maker")
    name = record["name"]
    area_top = rel.split("/", 1)[0]
    if record.get("archive_only") or record.get("kind") == "archive":
        if not _proposed_inside_area(proposed, split):
            return record
        new_proposed = _rel_join("", name)
        moves = 0 if _parent_of(new_proposed) == _parent_of(rel) else 1
        evidence = (
            f"{record.get('evidence') or ''}; inside the import area '{area_top}', so the "
            f"archive is proposed at the top level (archives are not moved by relocate)"
        )
        return {
            **record,
            "parent": "",
            "proposed": new_proposed,
            "moves": moves,
            "evidence": evidence,
        }
    kind = record.get("kind")
    if kind == "project":
        under_unconfirmed_maker = (
            bool(maker) and not _maker_confirmed(maker, library)
            and _proposed_under_maker(proposed, maker)
        )
        if not _proposed_inside_area(proposed, split) and not under_unconfirmed_maker:
            return record
    elif kind != "undecided":
        return record
    new_proposed = _rel_join("", name)
    moves = 0 if _parent_of(new_proposed) == _parent_of(rel) else 1
    lifted = {
        **record,
        "kind": "project",
        "rule": "import-area",
        "parent": "",
        "proposed": new_proposed,
        "moves": moves,
    }
    evidence = (
        f"{record.get('evidence') or ''}; inside the import area '{area_top}', so the "
        f"folder moves out to the library top level"
    )
    if maker and not _maker_confirmed(maker, library):
        evidence += f"; confirm '{maker}' and re-run to file it under the maker"
    lifted["evidence"] = evidence
    if kind == "undecided":
        lifted["undecided"] = None
    return lifted


def placement(
    facts: Facts,
    *,
    levels: Sequence[dict],
    current: Optional[str] = None,
    walk_vocabulary: Optional[Dict[str, dict]] = None,
    variants: Optional[List[dict]] = None,
    creator_rows: int = 0,
    split_containers: Optional[Sequence[str]] = None,
    makers: Optional[Dict[str, dict]] = None,
    archive_evidence: Optional[dict] = None,
    documented: frozenset = frozenset(),
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
    token_index: Optional[Mapping[str, EntryTokens]] = None,
) -> dict:
    """Where this row's folder should live, and why. Renames nothing, moves nothing.

    The evidence cascade is `_placement_decision()`, which runs the ten evidence rules
    in `PLACEMENT_RULES` order. This wrapper then applies the import-area filing
    override (`_file_out_of_import()`): a row strictly inside the configured import
    area leaves it for a confirmed maker folder or the library top level, with
    `rule="import-area"` where the cascade's destination would have stayed inside
    the area or under an unconfirmed maker. Rows outside the import area are
    returned byte-for-byte as the cascade decided them.
    """
    rel = facts.rel if current is None else current
    effective = tunables.effective()
    split = (
        tuple(split_containers) if split_containers is not None
        else curator_areas.split_containers(effective.import_area)
    )
    record = _placement_decision(
        facts,
        levels=levels,
        current=current,
        walk_vocabulary=walk_vocabulary,
        variants=variants,
        creator_rows=creator_rows,
        split_containers=split_containers,
        makers=makers,
        archive_evidence=archive_evidence,
        documented=documented,
        library=library,
        tunables=tunables,
        token_index=token_index,
    )
    return _file_out_of_import(record, rel=rel, split=split, library=library)


# --- archive evidence: the census and the harvest (Mf-sfid) ----------------
#
# TWO mechanisms, deliberately separate. The CENSUS is cheap and total: it opens every
# archive at the row's own level and reads the MEMBER LISTING only - no member is
# decompressed, nothing is parsed - so the report can say what a container actually
# holds without paying for it. The HARVEST is expensive and lazy: it opens a bounded
# number of members in filename order and parses them for MAKER evidence. Neither
# touches `facts.models` or anything else on the detect path: a fact added for
# placement that moved `/bundles/detect` would move `RULE_SET_STAMP`.
#
# Mf-s1e4 put BOTH behind one opener (`open_archive`). The census used to read a
# central directory and refuse every other format as `format-unread`; it now asks the
# first backend this BUILD knows and this HOST has, and records the reason per archive
# when there is none. The two mechanisms are still separate in COST - a listing is not
# a parse - and the harvest's caps are still the only bounds a member read gets.

# Which member filenames a harvest reads first. An instruction sheet, a licence or a
# readme states the maker; a `model.stl` never does. Measured: the maker line in the
# a system bundle lives in `Instructions.pdf`.
_HARVEST_FIRST = re.compile(r"(instr|manual|readme|licen|about|guide|info|rule)", re.IGNORECASE)

# The reasons a harvest member is not read, so the artefact states the cost it paid
# instead of silently under-reading. `no-backend`/`time-budget`/`encrypted` arrived
# with the multi-backend opener (`Mf-s1e4`): a `.rar` on a host without `bsdtar` is a
# fact about THIS host, not about the archive, and must not read as `unreadable`.
# `format-unread` is kept and no longer produced: it is what every record written
# before that ticket carries for a container nobody could open, so dropping the word
# would make an older artefact's tally unreadable rather than comparable.
_HARVEST_SKIPS = ("cap-member", "too-large", "no-reader", "disabled", "unreadable",
                  "format-unread", "no-backend", "time-budget", "encrypted")


# --- the archive readers (Mf-s1e4) -----------------------------------------
#
# `.zip` used to be the ONLY container this engine could open, so a `.7z`, `.rar` or
# `.tar` row reported `models: 0` and `format-unread` - true about the central-directory
# reader, false about the archive. `open_archive()` is ONE seam that asks whichever
# backend this build has for the same two answers (a member listing and one bounded
# member read), so the census, `measure_archive()` and the harvest derive their facts
# the same way instead of three times differently.
#
# Two questions are kept apart on purpose. `READER_CAPABILITY` is STATIC: what this
# BUILD knows how to ask, in priority order, so a surface digest can see it. The
# archive rows of `extension_policy` declare it and this table is their projection.
# Whether that backend is PRESENT is probed at call time (`archive_backend_for`),
# because `bsdtar` is a system package while `py7zr` is an optional import: the same
# engine on two hosts must report `no-backend` on one and a real census on the other,
# and only the per-archive record can say which happened.
#
# Subprocess discipline: the ONLY binary this module ever runs is the absolute path
# `shutil.which("bsdtar")` returns. Never `shell=True`, never `7z`, never `unrar` - a
# fallback that guessed at another extractor's flags is how one tarball becomes an
# arbitrary-command surface. `zipfile` and `tarfile` run nothing at all, and `py7zr`
# is imported lazily inside the one class that needs it, so a host without it still
# imports this module.
READER_ZIP = "zipfile"
READER_TAR = "tarfile"
READER_BSDTAR = "bsdtar"
READER_PY7ZR = "py7zr"

# Static capability: the backends this BUILD knows how to ask, in priority order. A
# PROJECTION of the archive rows, not a second hand-written table
# (`extension_policy.ROW_FIELDS` names the column). Whether a backend is PRESENT is
# still a runtime question - see `archive_backend_for` below.
READER_CAPABILITY = {
    row[extension_policy.ROW_FIELDS.index("suffix")]: tuple(
        row[extension_policy.ROW_FIELDS.index("archive_backends")]
    )
    for row in extension_policy.SUFFIX_ROWS
    if row[extension_policy.ROW_FIELDS.index("role")] == extension_policy.ARCHIVE
}
# Formats whose READING ability arrived at a given DOC_READER_VERSION. Used by the
# peek gate so a reader bump re-peeks only archives whose capability changed.
READER_UPGRADES = {2: frozenset({".7z", ".rar", ".tar", ".gz", ".tgz"})}


def reader_capability(ext: str) -> Tuple[str, ...]:
    """The backends this build knows how to ask for one suffix, in priority order."""
    return READER_CAPABILITY.get(str(ext).lower(), ())


@lru_cache(maxsize=1)
def _bsdtar_binary() -> Optional[str]:
    """The absolute path of a `bsdtar` this process may run, or None.

    `shutil.which` is the only place a binary path ever comes from, and the answer is
    cached because a folder row owning 41 archives would otherwise re-stat PATH 41
    times for the same answer. A test simulates a host without it through
    `reset_backend_probe()`.
    """
    return shutil.which("bsdtar")


def reset_backend_probe() -> None:
    """Forget the cached binary probe, so a caller can see a changed host again."""
    clear = getattr(_bsdtar_binary, "cache_clear", None)
    if callable(clear):
        clear()


def _py7zr_available() -> bool:
    """Whether `py7zr` imports in THIS process. Probed, never assumed.

    It is an optional pure-Python dependency the API installs and an offline host may
    not, so an absent reader is a recorded `no-backend` and never an ImportError out
    of a census.
    """
    try:
        import py7zr  # noqa: F401 - the import IS the probe
    except Exception:
        return False
    return True


def archive_backend_available(backend: str) -> bool:
    """Whether THIS host has the one named backend.

    The three availability rules in one place, so a caller can ask about a backend
    by name instead of re-deriving them: `zipfile`/`tarfile` are properties of the
    BUILD and always available, `bsdtar` is a system package found on PATH, and
    `py7zr` an optional import. An unknown ID is not available - a name this build
    knows nothing about cannot be a backend this host has.

    `archive_backend_for` and `archive_stream_backend_for` ask THIS, and so does the
    extract door, which needs the answer per declared backend to name what to
    install rather than the whole declared list.
    """
    if backend in (READER_ZIP, READER_TAR):
        return True
    if backend == READER_BSDTAR:
        return bool(_bsdtar_binary())
    if backend == READER_PY7ZR:
        return _py7zr_available()
    return False


def archive_backend_for(ext: str) -> Optional[str]:
    """First AVAILABLE backend for `ext`, or None.

    `.7z` falls back to `py7zr` only when `bsdtar` is absent, and `.rar` has only
    `bsdtar`, because `py7zr` reads 7z and not RAR. A suffix outside
    `READER_CAPABILITY` has no backend at all, which is what makes a `.zip`'s
    availability a property of the BUILD rather than of the host.
    """
    for backend in reader_capability(ext):
        if archive_backend_available(backend):
            return backend
    return None


def archive_peekable(ext: str) -> bool:
    """Whether this host can open one archive of `ext` at all, without opening one."""
    return archive_backend_for(ext) is not None


def archive_stream_backend_for(ext: str) -> Optional[str]:
    """First AVAILABLE backend that can STREAM one member's bytes for `ext`, or None.

    A SEPARATE question from `archive_backend_for`, because a backend can be able to
    LIST a container without being able to hand out one member as a stream: the
    capability table says which is which (`extension_policy.
    ARCHIVE_BACKEND_CAPABILITIES`). Every backend in `reader_capability(ext)` is
    scanned, not just the first - `.7z` names `bsdtar` then `py7zr` and the second is
    skipped on capability before its presence is even asked - and each surviving
    candidate is availability-probed exactly as `archive_backend_for` does it.
    `zipfile`/`tarfile` are properties of the BUILD and always available; `bsdtar` is
    a system package and `py7zr` an optional import.

    On a host with `py7zr` but no `bsdtar`, `.7z` READS (`archive_backend_for`,
    `archive_peekable`) and does not EXTRACT: `archive_stream_backend_for(".7z")` is
    None because `py7zr` decrypts a member into memory and cannot stream one.
    """
    capabilities = extension_policy.ARCHIVE_BACKEND_CAPABILITIES
    for backend in reader_capability(ext):
        if "stream" not in capabilities.get(backend, ()):
            continue
        if archive_backend_available(backend):
            return backend
    return None


def archive_extractable(ext: str) -> bool:
    """Whether an AVAILABLE backend for `ext` can stream an extract, so a door can exist.

    The reading half and the extracting half are two questions: on a host with
    `py7zr` but no `bsdtar`, `archive_peekable(".7z")` is True (the listing is
    readable) while this is False (there is no door to open), which is why the
    extract route asks THIS one and the census asks the other.
    """
    return archive_stream_backend_for(ext) is not None


def reader_upgrade_exts(recorded, current) -> frozenset:
    """The formats whose READABILITY changed between two reader versions.

    The union of `READER_UPGRADES[v]` over every version in `(recorded, current]`, so
    a host that skipped a release re-peeks everything it missed. Empty when `current`
    is not newer than `recorded`, which makes the peek gate a no-op for a fresh row
    and for a downgrade (a reader that lost a format cannot gain one by re-peeking).
    """
    recorded = int(recorded or 0)
    current = int(current or 0)
    if current <= recorded:
        return frozenset()
    upgraded = set()
    for version in range(recorded + 1, current + 1):
        upgraded.update(READER_UPGRADES.get(version, frozenset()))
    return frozenset(upgraded)


class ArchiveReadError(Exception):
    """One archive, or one member, could not be read. `reason` is a `_HARVEST_SKIPS` word.

    A named reason rather than an exception class per failure, because every caller
    does the same thing with it: record the reason on the archive's own block and in
    the row-wide skip tally. The vocabulary IS `_HARVEST_SKIPS` on purpose - a second
    word list would let a test read "the artefact states every cost" and be wrong.
    """

    def __init__(self, reason: str, detail: str = ""):
        self.reason = reason if reason in _HARVEST_SKIPS else "unreadable"
        self.detail = detail
        super().__init__(f"{self.reason}: {detail}" if detail else self.reason)


class _Member:
    """One entry inside an archive, as that backend's listing reported it.

    `size` is a real number for every backend that states one before the bytes are
    read - `zipfile` and `tarfile` from their own headers, `bsdtar` from the long
    listing (`_parse_long_listing`) - and None only when a backend can state nothing
    at all, so a caller treats unknown as "read it, capped" rather than as zero.
    Only regular files are ever listed: a directory, symlink or device member is
    dropped by the backend's own listing, so no member here hands out somebody
    else's bytes.
    """

    __slots__ = ("filename", "size")

    def __init__(self, filename: str, size: Optional[int] = None):
        self.filename = filename
        self.size = size


class _ArchiveHandle:
    """One open archive: a member listing, a bounded member read, and a close.

    The base class holds the contract and the laziness. A subclass is constructed
    cheaply, `members()` opens and lists on its FIRST call, and `open_archive()` warms
    that call so one `except ArchiveReadError` covers every backend's refusal. `zf` is
    set ONLY by the zipfile handle, because nested-archive inspection needs the open
    `zipfile.ZipFile` rather than a second copy of the same bytes.
    """

    backend = ""

    def __init__(self, path: str, *, deadline: Optional[float] = None):
        self.path = path
        self.deadline = (
            time.monotonic() + PLACEMENT_ARCHIVE_TIME_SECONDS if deadline is None else deadline
        )
        self._members: Optional[List[_Member]] = None

    def members(self) -> List[_Member]:
        """The non-directory entries, listed once and remembered for this handle."""
        if self._members is None:
            self._members = self._list_members()
        return list(self._members)

    def _list_members(self) -> List[_Member]:
        raise NotImplementedError

    def read(self, member: _Member, max_bytes: int) -> bytes:
        raise NotImplementedError

    def close(self) -> None:
        self._members = None

    def remaining(self) -> float:
        """Seconds left before this handle's deadline, never negative."""
        return max(0.0, self.deadline - time.monotonic())


class _ZipHandle(_ArchiveHandle):
    """A `.zip` through the stdlib reader: nothing extracted, nothing run."""

    backend = READER_ZIP

    def __init__(self, path: str, *, deadline: Optional[float] = None):
        super().__init__(path, deadline=deadline)
        try:
            self.zf = zipfile.ZipFile(path)
        except (OSError, zipfile.BadZipFile) as exc:
            raise ArchiveReadError("unreadable", str(exc)) from exc

    def _list_members(self) -> List[_Member]:
        try:
            infos = self.zf.infolist()
        except (OSError, zipfile.BadZipFile) as exc:
            raise ArchiveReadError("unreadable", str(exc)) from exc
        return [
            _Member(info.filename, int(info.file_size))
            for info in infos
            if not info.is_dir() and not info.filename.endswith("/")
        ]

    def read(self, member: _Member, max_bytes: int) -> bytes:
        if member.size is not None and member.size > max_bytes:
            raise ArchiveReadError("too-large", f"{member.filename} states {member.size} bytes")
        try:
            return self.zf.read(member.filename)
        except RuntimeError as exc:
            # zipfile says "File ... is encrypted, password required for extraction".
            raise ArchiveReadError("encrypted", str(exc)) from exc
        except (OSError, KeyError, zipfile.BadZipFile) as exc:
            raise ArchiveReadError("unreadable", str(exc)) from exc

    def close(self) -> None:
        try:
            self.zf.close()
        finally:
            super().close()


class _TarHandle(_ArchiveHandle):
    """A `.tar`/`.tgz`/`.gz` through `tarfile` in mode `r:*`.

    `r:*` lets the reader decide between an uncompressed tar, gzip, bzip2 and xz from
    the bytes themselves, so the three suffixes in `READER_CAPABILITY` need no second
    suffix table and a `.tar.gz` named `.tgz` cannot disagree with it. A plain `.gz`
    that is not a tar fails the open and is recorded `unreadable` rather than guessed
    at. Only REGULAR files are listed: a symlink or device member would make
    `extractfile` answer with somebody else's bytes.
    """

    backend = READER_TAR

    def __init__(self, path: str, *, deadline: Optional[float] = None):
        super().__init__(path, deadline=deadline)
        self._infos: Dict[str, tarfile.TarInfo] = {}
        try:
            self.tar = tarfile.open(path, "r:*")
        except (OSError, tarfile.TarError) as exc:
            raise ArchiveReadError("unreadable", str(exc)) from exc

    def _list_members(self) -> List[_Member]:
        try:
            infos = self.tar.getmembers()
        except (OSError, tarfile.TarError) as exc:
            raise ArchiveReadError("unreadable", str(exc)) from exc
        listed: List[_Member] = []
        for info in infos:
            if not info.isfile():
                continue
            self._infos[info.name] = info
            listed.append(_Member(info.name, int(info.size)))
        return listed

    def read(self, member: _Member, max_bytes: int) -> bytes:
        if member.size is not None and member.size > max_bytes:
            raise ArchiveReadError("too-large", f"{member.filename} states {member.size} bytes")
        info = self._infos.get(member.filename)
        if info is None:
            raise ArchiveReadError("unreadable", f"{member.filename} is not in the listing")
        try:
            handle = self.tar.extractfile(info)
        except (OSError, tarfile.TarError) as exc:
            raise ArchiveReadError("unreadable", str(exc)) from exc
        if handle is None:
            raise ArchiveReadError("unreadable", f"{member.filename} has no payload")
        try:
            return handle.read()
        except (OSError, tarfile.TarError) as exc:
            raise ArchiveReadError("unreadable", str(exc)) from exc

    def close(self) -> None:
        try:
            self.tar.close()
        finally:
            self._infos = {}
            super().close()


def _kill(process: subprocess.Popen) -> None:
    """Stop a child that crossed a bound. Never raises: its reason is already decided."""
    try:
        process.kill()
    except OSError:
        pass
    try:
        process.wait(timeout=1)
    except subprocess.TimeoutExpired:
        pass


def _bsdtar_reason(stderr: bytes) -> str:
    """Map `bsdtar`'s error output onto the skip vocabulary.

    Three answers are possible and the text is the only discriminator, because bsdtar
    reports every failure as exit 1. A password refusal is the one a user can act on;
    a "timed out" line is its own reason so a slow container is not recorded as a
    corrupt one; anything else is `unreadable`. The character-class bound is checked
    on the PROCESS, not read off these words, so this mapping never has to trust it.
    """
    text = stderr.decode("utf-8", errors="replace").lower()
    if "encrypt" in text or "password" in text or "passphrase" in text:
        return "encrypted"
    if "timed out" in text or "timeout" in text:
        return "time-budget"
    return "unreadable"


def _bsdtar_run(path: str, args: Sequence[str], max_bytes: int, deadline: float) -> bytes:
    """Run the one `bsdtar` binary with a byte cap and a hard wall-clock deadline.

    Both bounds are enforced WHILE the child runs, not after: stdout is drained in
    64 KiB chunks and the loop kills the child the moment either bound is crossed, so
    a decompression bomb costs one chunk and a slow container costs the deadline
    rather than the pass. stderr is a separate pipe and is drained once the child has
    ended; bsdtar writes short error lines there, and the residual is that a child
    flooding stderr before we reach EOF could fill that pipe - the deadline bounds
    the damage but cannot interrupt a blocked `read` for certain on every platform.

    Mutation: `subprocess.run(..., capture_output=True)` and a 160 GB member is read
    into memory before any cap is looked at.
    """
    binary = _bsdtar_binary()
    if not binary:
        raise ArchiveReadError("no-backend", "bsdtar is not installed")
    try:
        process = subprocess.Popen(
            [binary, *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=False,
        )
    except OSError as exc:
        raise ArchiveReadError("unreadable", f"{path}: {exc}") from exc
    chunks: List[bytes] = []
    total = 0
    try:
        stream = process.stdout
        if stream is None:
            raise ArchiveReadError("unreadable", "bsdtar produced no stdout pipe")
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                _kill(process)
                raise ArchiveReadError("time-budget", f"bsdtar on {path} outlived its deadline")
            # Wait for bytes with the deadline as the timeout: a child that hangs
            # without printing anything never reaches a blocking `read1`, so the
            # kill has to be driven by readiness, not by the loop's next iteration.
            ready, _writable, _failed = select.select([stream], [], [], remaining)
            if not ready:
                _kill(process)
                raise ArchiveReadError("time-budget", f"bsdtar on {path} outlived its deadline")
            chunk = stream.read1(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                _kill(process)
                raise ArchiveReadError("too-large", f"bsdtar on {path} exceeded {max_bytes} bytes")
            chunks.append(chunk)
        try:
            code = process.wait(timeout=max(0.0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired as exc:
            _kill(process)
            raise ArchiveReadError("time-budget", f"bsdtar on {path} did not exit") from exc
        stderr = b""
        if process.stderr is not None:
            try:
                stderr = process.stderr.read()
            except OSError:
                stderr = b""
        if code != 0:
            detail = stderr.decode("utf-8", errors="replace").strip() or f"exit {code}"
            raise ArchiveReadError(_bsdtar_reason(stderr), detail)
        return b"".join(chunks)
    finally:
        for stream in (process.stdout, process.stderr):
            if stream is None:
                continue
            try:
                stream.close()
            except OSError:
                pass
        if process.poll() is None:
            _kill(process)


def _parse_long_listing(text: str, path: str) -> List[Tuple[str, int]]:
    """`(name, size)` for every REGULAR file in one `bsdtar -tvf` listing, in order.

    The long form is the only one bsdtar prints a size in, and it prints the same
    shape for `.7z` and `.rar`:
    `-rw-r--r--  0 0      0         126 Dec 14 05:19 models/part.stl`. Splitting on
    whitespace with a limit of 8 gives exactly nine fields - mode, links, owner,
    group, size, month, day, time, name - so a name with spaces survives intact.

    Only regular files are kept: `d`/`l`/`b`/`c`/`p`/`s` are dropped, because a
    symlink or device member would hand out somebody else's bytes. A line that does
    not parse is an `ArchiveReadError`, never a zero size and never a silent skip - a
    listing this process cannot read is a listing it must not guess at.

    The residual, stated rather than hidden: a member whose NAME begins with
    whitespace is the one shape a whitespace-split listing cannot round-trip (the
    leading run is consumed by the split). The parse is a text contract with
    libarchive's `-tvf` format, not with an archive header field.
    """
    members: List[Tuple[str, int]] = []
    for line in text.splitlines():
        if not line.strip():
            continue
        fields = line.split(None, 8)
        if (
            len(fields) != 9
            or fields[0][0] not in "-dlbcps"
            or not fields[4].isdigit()
        ):
            raise ArchiveReadError("unreadable", f"{path}: unparsable listing line {line!r}")
        if fields[0][0] != "-":
            continue
        members.append((fields[8], int(fields[4])))
    return members


class _BsdtarHandle(_ArchiveHandle):
    """A `.7z`/`.rar` through the `bsdtar` binary, one subprocess per answer.

    `bsdtar -tvf` prints the LONG listing for both `.7z` and `.rar`, so `_Member.size`
    is a real number here rather than None: `_parse_long_listing` reads it and drops
    every non-regular member on the way. Every invocation uses the resolved absolute
    binary and an argument list, and the member name is passed after `--` so a member
    named `-rf` is a path, not an option (the extract seam adds the measured escaping
    on top - see `_bsdtar_member_pattern`).
    """

    backend = READER_BSDTAR

    def _list_members(self) -> List[_Member]:
        # A listing is bounded by the SPILL cap rather than the member cap: names are
        # small and a container with more listing than a spill could ever hold is not
        # going to be read member by member anyway.
        listing = _bsdtar_run(
            self.path, ["-tvf", self.path], PLACEMENT_ARCHIVE_SPILL_MAX, self.deadline,
        )
        return [
            _Member(name, size)
            for name, size in _parse_long_listing(
                listing.decode("utf-8", errors="replace"), self.path
            )
        ]

    def read(self, member: _Member, max_bytes: int) -> bytes:
        return _bsdtar_run(
            self.path,
            ["-x", "-O", "-f", self.path, "--", member.filename],
            max_bytes,
            self.deadline,
        )


class _Py7zrHandle(_ArchiveHandle):
    """A `.7z` through `py7zr`, the fallback when no `bsdtar` exists.

    The import lives in the constructor, so a host without the package never pays for
    it and its `.7z` is a recorded `no-backend`. `py7zr` decrypts one member in a
    single call and cannot be interrupted mid-member, so the deadline is checked
    BEFORE a read starts and a member that hangs inside it is bounded by the caller's
    patience, not by this class. That residual is the price of a pure-Python fallback
    and is why `bsdtar` is tried first.
    """

    backend = READER_PY7ZR

    def __init__(self, path: str, *, deadline: Optional[float] = None):
        super().__init__(path, deadline=deadline)
        try:
            import py7zr
        except Exception as exc:
            raise ArchiveReadError("no-backend", str(exc)) from exc
        self.py7zr = py7zr
        try:
            self.archive = py7zr.SevenZipFile(path, mode="r")
        except Exception as exc:
            raise ArchiveReadError(self._reason(exc), str(exc)) from exc

    def _reason(self, exc: Exception) -> str:
        """`encrypted` for a password refusal, `too-large` for the factory's overflow.

        `py7zr` writes an over-limit member through its own `BufferOverflow`, which is
        exactly the in-memory cap biting mid-member, so it is reported as the size
        refusal it is rather than as a corrupt archive.
        """
        required = getattr(getattr(self.py7zr, "exceptions", None), "PasswordRequired", None)
        if required is not None and isinstance(exc, required):
            return "encrypted"
        overflow = getattr(getattr(self.py7zr, "io", None), "BufferOverflow", None)
        if overflow is not None and isinstance(exc, overflow):
            return "too-large"
        return "unreadable"

    def _member_bytes(self, name: str, max_bytes: int) -> Optional[bytes]:
        """One member's bytes from either `py7zr` API, and NEVER through the disk.

        `py7zr` 0.x read a member into a dict of buffers (`read([name])`); 1.x removed
        that call in favour of `extract()`, which writes through a `WriterFactory`. Both
        are supported, and the newer one is given an IN-MEMORY factory whose `limit` is
        the caller's byte cap - which is why this class may not fall back to
        `extract(path=...)`: that would make the engine a writer, the one thing it must
        never be.
        """
        reader = getattr(self.archive, "read", None)
        if callable(reader):
            extracted = reader([name]) or {}
            buffer = extracted.get(name)
            return buffer.read() if buffer is not None else None
        factory = self.py7zr.io.BytesIOFactory(max_bytes)
        self.archive.extract(targets=[name], factory=factory)
        buffer = factory.products.get(name)
        if buffer is None and len(factory.products) == 1:
            # py7zr reports the member under its NORMALISED name (`./x` arrives as
            # `x`), so the one product a one-target extract produced IS this member.
            buffer = next(iter(factory.products.values()))
        return buffer.read() if buffer is not None else None

    def _list_members(self) -> List[_Member]:
        try:
            listed = self.archive.list()
        except Exception as exc:
            raise ArchiveReadError(self._reason(exc), str(exc)) from exc
        members: List[_Member] = []
        for info in listed:
            name = str(info.filename)
            if name.endswith("/") or getattr(info, "is_directory", False):
                continue
            members.append(_Member(name, int(getattr(info, "uncompressed", 0) or 0)))
        return members

    def read(self, member: _Member, max_bytes: int) -> bytes:
        if member.size is not None and member.size > max_bytes:
            raise ArchiveReadError("too-large", f"{member.filename} states {member.size} bytes")
        if time.monotonic() > self.deadline:
            raise ArchiveReadError("time-budget", f"py7zr read of {member.filename} started late")
        try:
            data = self._member_bytes(member.filename, max_bytes)
        except Exception as exc:
            raise ArchiveReadError(self._reason(exc), str(exc)) from exc
        if data is None:
            raise ArchiveReadError("unreadable", f"{member.filename} produced no payload")
        if len(data) > max_bytes:
            raise ArchiveReadError("too-large", f"{member.filename} exceeded {max_bytes} bytes")
        return data

    def close(self) -> None:
        try:
            self.archive.close()
        finally:
            super().close()


def open_archive(path: str, *, deadline: Optional[float] = None) -> _ArchiveHandle:
    """Open one archive with the first available backend and warm its member listing.

    Every way this can fail is an `ArchiveReadError`, so a caller has ONE except
    clause: `no-backend` when this build has no reader for the suffix, `unreadable`
    when the backend refuses the bytes, `encrypted` when the container needs a
    password. The listing is warmed HERE on purpose - a caller that only wanted a
    count must not discover a corrupt container halfway through a loop that already
    counted three siblings.

    `deadline` is a `time.monotonic()` instant shared by the listing and every member
    read on the handle; the default is one `PLACEMENT_ARCHIVE_TIME_SECONDS` from now.

    Mutation: skip the warm listing and `archive_census()` counts a broken archive as
    zero members instead of recording `unreadable`.
    """
    ext = os.path.splitext(path)[1].lower()
    backend = archive_backend_for(ext)
    if backend is None:
        raise ArchiveReadError("no-backend", f"no reader for {ext or 'a suffix-less file'}")
    if backend == READER_ZIP:
        handle: _ArchiveHandle = _ZipHandle(path, deadline=deadline)
    elif backend == READER_TAR:
        handle = _TarHandle(path, deadline=deadline)
    elif backend == READER_BSDTAR:
        handle = _BsdtarHandle(path, deadline=deadline)
    elif backend == READER_PY7ZR:
        handle = _Py7zrHandle(path, deadline=deadline)
    else:
        raise ArchiveReadError("no-backend", f"unknown backend {backend!r}")
    try:
        handle.members()
    except ArchiveReadError:
        handle.close()
        raise
    return handle


# --- the extract seam: one archive, listed and STREAMED (Mf-cme8) -----------
#
# `open_archive()` above answers a CENSUS: a member listing and one bounded member
# read, with the bytes in memory because a 16 MiB cap is what the harvest may hold.
# The extract door answers a different question - write this member to disk - and a
# 512 MiB `IMPORT_MAX_MB` member read through `_ArchiveHandle.read()` would be a
# 512 MiB ALLOCATION with the caps checked afterwards. So this seam hands out one
# member at a time as a byte STREAM, and the caps are enforced by the CALLER on the
# bytes as they arrive (`entry_policy.stream_entry`).
#
# A member here answers what `entry_policy.plan_selection`/`stream_entry` ask of a
# `ZipInfo` - `filename`, `file_size`, `is_dir()` - so a `.zip`'s own `ZipInfo` IS the
# member type for the zip backend and nothing is wrapped.


class _StreamMember:
    """One member of one archive, as the EXTRACT seam reports it.

    `filename`, `file_size` and `is_dir()` are the three attributes
    `entry_policy.plan_selection` and `stream_entry` ask a member for, so a `.zip`'s
    own `ZipInfo` satisfies this shape too - which is why `open_archive_stream()`
    hands the `ZipFile` itself back for `.zip` instead of wrapping it.
    """

    __slots__ = ("filename", "file_size")

    def __init__(self, filename: str, file_size: int):
        self.filename = filename
        self.file_size = file_size

    def is_dir(self) -> bool:
        """Always False: a directory member is never listed by this seam."""
        return False


class _TarStreamReader:
    """A `.tar`/`.tgz`/`.gz` opened for STREAMED member reads, through `tarfile`.

    The same `r:*` decision as `_TarHandle`, but the member is handed out as an
    `extractfile` stream rather than read into memory. Only REGULAR files are
    listed: a symlink or device member would make `extractfile` answer with somebody
    else's bytes.

    A plain single-file `.gz` is NOT a tar: `tarfile.open` refuses it and that
    refusal is recorded as `unreadable`, never guessed at as a one-member archive.
    """

    backend = READER_TAR

    def __init__(self, path: str, *, deadline: float):
        self.path = path
        self.deadline = deadline
        self._members: Optional[Dict[str, _StreamMember]] = None
        self._infos: Dict[str, tarfile.TarInfo] = {}
        self.tar: Optional[tarfile.TarFile] = None

    def infolist(self) -> List[_StreamMember]:
        """The regular-file members, read once and remembered for this reader."""
        if self._members is None:
            self._members = self._list_members()
        return list(self._members.values())

    def _list_members(self) -> Dict[str, _StreamMember]:
        try:
            self.tar = tarfile.open(self.path, "r:*")
            infos = self.tar.getmembers()
        except (OSError, tarfile.TarError) as exc:
            raise ArchiveReadError("unreadable", str(exc)) from exc
        members: Dict[str, _StreamMember] = {}
        for info in infos:
            if not info.isfile():
                continue
            self._infos[info.name] = info
            members[info.name] = _StreamMember(info.name, int(info.size))
        return members

    def open(self, member: _StreamMember):
        """A context-managed binary stream of ONE member's bytes."""
        info = self._infos.get(member.filename)
        if info is None:
            raise ArchiveReadError("unreadable", f"{member.filename} is not in the listing")
        try:
            handle = self.tar.extractfile(info)
        except (OSError, tarfile.TarError) as exc:
            raise ArchiveReadError("unreadable", str(exc)) from exc
        if handle is None:
            raise ArchiveReadError("unreadable", f"{member.filename} has no payload")
        return handle

    def close(self) -> None:
        try:
            if self.tar is not None:
                self.tar.close()
        finally:
            self.tar = None
            self._infos = {}
            self._members = None

    def __enter__(self) -> "_TarStreamReader":
        return self

    def __exit__(self, exc_type, exc, traceback) -> bool:
        self.close()
        return False


def _bsdtar_member_pattern(name: str) -> str:
    """A member name as a bsdtar operand that matches ONLY that member.

    Member operands are fnmatch PATTERNS, measured on bsdtar 3.8.11: `-xOf a.7z --
    'star*.txt'` concatenated two members, and `-- 'a[1].stl'` returned `a1.stl`'s
    bytes rather than `a[1].stl`'s. Backslash-escaping makes an operand literal, also
    measured: with a tar holding `a[1].stl`, `a1.stl`, `star*.txt` and `starlight.txt`,
    `-- 'a\\[1\\].stl'` returned only `a[1].stl`'s bytes and `-- 'star\\*.txt'` only
    `star*.txt`'s. So each of `\\`, `*`, `?` and `[` is prefixed by a backslash.

    A name whose escaped form still begins with `-` is REFUSED: `--` ends option
    parsing but does not make the operand literal, and the leading-dash refusal is
    defence in depth behind a rule whose actual bound is `--`.
    """
    pattern = "".join("\\" + char if char in "\\*?[" else char for char in name)
    if pattern.startswith("-"):
        raise ArchiveReadError("unreadable", f"{name!r} looks like an option, not a member")
    return pattern


class _BsdtarStream:
    """ONE member's bytes as a bounded stream, from one `bsdtar -x -O` child.

    Never materialised: the child writes the member to stdout and this class hands
    back `read1` chunks, so a 512 MiB member is 512 MiB written, never 512 MiB held.
    `_ArchiveHandle.read()` must NOT be used for an extract: it is bounded in memory
    for the 16 MiB census cap, so the same member would be one 512 MiB allocation
    with the caps checked afterwards.

    Bounded while it runs, by the caller and by this class: the caller enforces its
    own byte caps on the chunks as they arrive (`entry_policy.stream_entry`), while
    this class bounds the CHILD - a deadline on every wait, a kill on expiry, and a
    `received > declared` stop. A child reaching stdout EOF is not success: `_finish()`
    insists on exit 0 AND the declared byte count, so a member bsdtar could not find
    (exit 1, `Not found in archive`) or a pattern that matched two identically-named
    members (concatenated, so too many bytes) is a refusal rather than a short file.
    """

    CHUNK_MAX = 1024 * 1024

    def __init__(self, path: str, member: _StreamMember, deadline: float):
        self.path = path
        self.member = member
        self.deadline = deadline
        self.process: Optional[subprocess.Popen] = None
        self.received = 0
        self._decided = False

    def __enter__(self) -> "_BsdtarStream":
        binary = _bsdtar_binary()
        if not binary:
            raise ArchiveReadError("no-backend", "bsdtar is not installed")
        try:
            self.process = subprocess.Popen(
                [binary, "-x", "-O", "-f", self.path, "--",
                 _bsdtar_member_pattern(self.member.filename)],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=False,
            )
        except OSError as exc:
            raise ArchiveReadError("unreadable", f"{self.path}: {exc}") from exc
        return self

    def read(self, size: int = -1) -> bytes:
        """The next chunk of this member, `b""` at EOF after the child is validated."""
        if self._decided or self.process is None or self.process.stdout is None:
            return b""
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            self._kill_child()
            raise ArchiveReadError("time-budget", f"bsdtar on {self.path} outlived its deadline")
        ready, _writable, _failed = select.select([self.process.stdout], [], [], remaining)
        if not ready:
            self._kill_child()
            raise ArchiveReadError("time-budget", f"bsdtar on {self.path} outlived its deadline")
        chunk = self.process.stdout.read1(min(size if size and size > 0 else self.CHUNK_MAX,
                                              self.CHUNK_MAX))
        if not chunk:
            self._finish()
            return b""
        self.received += len(chunk)
        if self.received > self.member.file_size:
            self._kill_child()
            raise ArchiveReadError(
                "unreadable",
                f"{self.path}!{self.member.filename} produced more than its declared "
                f"{self.member.file_size} bytes",
            )
        return chunk

    def _finish(self) -> None:
        """Decide the child's answer: exit 0 AND exactly the declared bytes, or raise.

        Called once at stdout EOF and once by a clean early `close()` that has
        already seen every declared byte; `_decided` makes the second call a no-op.
        """
        if self._decided or self.process is None:
            return
        self._decided = True
        try:
            code = self.process.wait(timeout=max(0.0, self.deadline - time.monotonic()))
        except subprocess.TimeoutExpired as exc:
            self._kill_child()
            raise ArchiveReadError(
                "time-budget", f"bsdtar on {self.path} did not exit"
            ) from exc
        stderr = b""
        if self.process.stderr is not None:
            try:
                stderr = self.process.stderr.read()
            except OSError:
                stderr = b""
        if code != 0:
            detail = stderr.decode("utf-8", errors="replace").strip() or f"exit {code}"
            raise ArchiveReadError(_bsdtar_reason(stderr), detail)
        if self.received != self.member.file_size:
            raise ArchiveReadError(
                "unreadable",
                f"{self.path}!{self.member.filename} produced {self.received} bytes, "
                f"its listing declared {self.member.file_size}",
            )

    def _kill_child(self) -> None:
        """Stop the child and close both pipes. Never raises: the reason is decided."""
        if self.process is not None:
            if self.process.poll() is None:
                _kill(self.process)
            for stream in (self.process.stdout, self.process.stderr):
                if stream is None:
                    continue
                try:
                    stream.close()
                except OSError:
                    pass
        self._decided = True

    def close(self) -> None:
        """Close the stream, deciding the child's answer only when fully drained.

        A close BEFORE the last declared byte is an abandonment: the child is
        killed, both pipes are closed and nothing is claimed about the member. A
        close after every declared byte but before the final EOF `read()` asks the
        child's own answer through `_finish()`, so a short exit-0 child cannot be
        closed away silently either.
        """
        try:
            if not self._decided and self.received >= self.member.file_size:
                self._finish()
        finally:
            self._kill_child()

    def __exit__(self, exc_type, exc, traceback) -> bool:
        self._kill_child()
        return False


class _BsdtarStreamReader:
    """A `.7z`/`.rar` opened for STREAMED member reads, through one `bsdtar` child.

    The listing is one `-tvf` run parsed by `_parse_long_listing`, so `file_size` is
    the size bsdtar states; each member then gets a `_BsdtarStream` of its own.

    A name listed TWICE is remembered as such and refused by `open()`: bsdtar's
    operand is a pattern, so both identically-named members are candidates for it and
    an extractor cannot say which bytes it would receive. Refusing up front is the
    only answer that is the same on every bsdtar that might be installed.
    """

    backend = READER_BSDTAR

    def __init__(self, path: str, *, deadline: float):
        self.path = path
        self.deadline = deadline
        self._members: Optional[Dict[str, _StreamMember]] = None
        self._duplicates: set = set()

    def infolist(self) -> List[_StreamMember]:
        """The regular-file members, read once and remembered for this reader."""
        if self._members is None:
            listing = _bsdtar_run(
                self.path, ["-tvf", self.path], PLACEMENT_ARCHIVE_SPILL_MAX, self.deadline,
            )
            text = listing.decode("utf-8", errors="replace")
            members: Dict[str, _StreamMember] = {}
            for name, size in _parse_long_listing(text, self.path):
                if name in members:
                    self._duplicates.add(name)
                members[name] = _StreamMember(name, size)
            self._members = members
        return list(self._members.values())

    def open(self, member: _StreamMember) -> _BsdtarStream:
        """An unentered `_BsdtarStream`: `with` starts the child, `close()` ends it."""
        if member.filename in self._duplicates:
            raise ArchiveReadError(
                "unreadable",
                f"{self.path}!{member.filename} is listed more than once, and an "
                "extract cannot say which member it would receive",
            )
        return _BsdtarStream(self.path, member, self.deadline)

    def close(self) -> None:
        self._members = None
        self._duplicates = set()

    def __enter__(self) -> "_BsdtarStreamReader":
        return self

    def __exit__(self, exc_type, exc, traceback) -> bool:
        self.close()
        return False


def open_archive_stream(path: str, *, deadline: Optional[float] = None):
    """One archive opened for LISTING and STREAMED member reads, for the extract door.

    `.zip` returns the `zipfile.ZipFile` object ITSELF, unwrapped: it is unchanged by
    construction, so its `infolist()`/`open()` ARE the seam for that backend and the
    library archive door's `.zip` behaviour cannot drift from the zip-import door's.
    For that reason `BadZipFile`/`OSError` propagate UNCHANGED rather than becoming an
    `ArchiveReadError`: the door answers `400 "Invalid zip file"` for them, and that
    string must stay byte-identical to the one the zip-import route gives.

    Every other backend answers the same three calls - `infolist()`, `open(member)`,
    `close()` - as a context manager. `no-backend` is this host having no streaming
    reader for the suffix at all (`archive_stream_backend_for` decides), which is a
    fact about the host and not about the archive.

    `deadline` defaults to one `ARCHIVE_STREAM_TIME_SECONDS` from now, and covers the
    listing and every streamed member on this reader.
    """
    ext = os.path.splitext(path)[1].lower()
    backend = archive_stream_backend_for(ext)
    if backend is None:
        raise ArchiveReadError("no-backend", f"no streaming reader for {ext or 'a suffix-less file'}")
    if deadline is None:
        deadline = time.monotonic() + ARCHIVE_STREAM_TIME_SECONDS
    if backend == READER_ZIP:
        return zipfile.ZipFile(path)
    if backend == READER_TAR:
        return _TarStreamReader(path, deadline=deadline)
    if backend == READER_BSDTAR:
        return _BsdtarStreamReader(path, deadline=deadline)
    raise ArchiveReadError("no-backend", f"unknown backend {backend!r}")


def _archive_paths(target: str) -> List[str]:
    """The archive files at a target's OWN level: one level, never a subdirectory.

    A row that is a `.zip` is one archive; a row that is a folder owns the archives
    DIRECTLY inside it. `Drop/.zip` is the row's own evidence, while
    `Drop/models/x.zip` is payload the row's documents say nothing about - and the live
    mount's borderlandkeep case is exactly why the distinction is stated and tested.
    """
    if os.path.isdir(target):
        files, _dirs = read_dir(target)
        return [os.path.join(target, entry.name) for entry in files if entry.ext in ARCHIVE_EXTS]
    if os.path.isfile(target):
        if os.path.splitext(target)[1].lower() in ARCHIVE_EXTS:
            return [target]
    return []


def _harvest_targets(target: str) -> List[str]:
    """The archives a HARVEST may open: the same one-level rule, every readable format.

    The gate is `archive_peekable`, not a `.zip` suffix test (`Mf-s1e4`): the harvest
    reads through `open_archive()` now, so a row whose only container is a `.7z` on a
    host with a reader HAS evidence and pays for it, while the same row on a host
    without one pays nothing and records `no-backend` in its archive block.
    """
    return [
        path for path in _archive_paths(target)
        if archive_peekable(os.path.splitext(path)[1].lower())
    ]


def archive_census(target: str) -> Optional[dict]:
    """What a row's own archives CONTAIN, from their member listings only. No extraction.

    `target` is the row or container path. An archive row is itself; a folder row owns
    the archives directly inside it (one level, non-recursive). Every archive is opened
    through `open_archive()`, so which formats are read is a property of the BUILD and
    of the host, not of this function: a `.zip` is listed by `zipfile`, a `.tar`/`.tgz`
    by `tarfile`, `.7z`/`.rar` by `bsdtar` (or `py7zr` for `.7z` when bsdtar is absent).
    Only the listing is read - no member bytes, nothing decompressed, nothing written.
    A format this build or host cannot read is reported `no-backend` with its count,
    and a container the backend refuses is `unreadable`/`encrypted`, because a census
    that silently omitted them would read as "empty".

    NESTED archives stay ZIP-ONLY on purpose (`Mf-s1e4`): a zip can be read from a
    `BytesIO` copy of one member, while a nested `.7z`/`.rar` would need a SECOND
    decompression budget, a second time deadline and a second spill decision inside a
    member read that already has all three - and the measured yield of a zip-of-7z in
    the live library is zero. An inner archive of any other format is therefore counted
    as `others`, exactly as it was when only zips were read.

    Returns `{"archives": {ext: n}, "members": {"models","docs","images","others"},
    "read": [ext...], "unread": [{"format","archives","reason"}]}`, or None when the
    target holds no archive at all.

    Mutation: feed this into `facts.models` and the detect stamp moves for a placement
    question; drop the unread list and a 160 GB `.7z` container reports `models: 0` as
    if it held nothing.
    """
    paths = _archive_paths(target)
    if not paths:
        return None
    archives: Dict[str, int] = {}
    members = {"models": 0, "docs": 0, "images": 0, "others": 0}
    read_formats = set()
    unread: Dict[Tuple[str, str], int] = {}
    for path in sorted(paths, key=lambda item: os.path.basename(item).casefold()):
        ext = os.path.splitext(path)[1].lower()
        archives[ext] = archives.get(ext, 0) + 1
        try:
            handle = open_archive(path)
        except ArchiveReadError as err:
            unread[(ext, err.reason)] = unread.get((ext, err.reason), 0) + 1
            continue
        try:
            listed = handle.members()
        except ArchiveReadError as err:
            # Unreachable today - `open_archive()` warms the listing - and kept so a
            # backend that lists lazily can never crash a census.
            unread[(ext, err.reason)] = unread.get((ext, err.reason), 0) + 1
            continue
        finally:
            handle.close()
        read_formats.add(ext)
        for info in listed:
            member = info.filename.replace("\\", "/")
            if is_junk_path(member):
                continue
            member_ext = os.path.splitext(member)[1].lower()
            if member_ext in MODEL_EXTS:
                members["models"] += 1
            elif member_ext in DOC_EXTS:
                members["docs"] += 1
            elif member_ext in IMAGE_EXTS:
                members["images"] += 1
            else:
                members["others"] += 1
    return {
        "archives": {ext: archives[ext] for ext in sorted(archives)},
        "members": members,
        "read": sorted(read_formats),
        "unread": [
            {"format": fmt, "archives": count, "reason": reason}
            for (fmt, reason), count in sorted(unread.items())
        ],
    }


def _harvest_rank(info, archive: str = "") -> tuple:
    """Member order for the harvest: maker documents first, then PDFs, then short names.

    Instruction/manual/readme/licence/about/guide/info/rule members come first, then
    PDFs, then shorter names; the ARCHIVE basename is the final tie-break so the
    ranking is TOTAL and two runs over one tree read the same members in the same
    order. `_harvest_documents()` applies it across EVERY archive the row owns, not
    once per archive - mutation: rank per archive and a single archive holding 200+
    PDFs spends the row's whole budget before the instruction sheets elsewhere.
    """
    base = os.path.basename(info.filename.replace("\\", "/"))
    stem = os.path.splitext(base)[0]
    return (
        0 if _HARVEST_FIRST.search(stem) else 1,
        0 if os.path.splitext(base)[1].lower() == ".pdf" else 1,
        len(base),
        base.casefold(),
        archive.casefold(),
        archive,
    )


def _cache_key(target: str, only: Optional[AbstractSet[str]] = None) -> Optional[tuple]:
    """The cache key of one harvest target: absolute path, size, mtime (ns), and `only`.

    `only` is part of the key (`Mf-s1e4`). A partial harvest answers a NARROWER question
    than a full one, so replaying it as a full harvest would report every archive it
    never opened as an archive with no evidence - a wrong answer that looks like a
    cached one. Absent means "the whole row", whose key is the old three-part tuple.
    """
    try:
        stat = os.stat(target)
    except OSError:
        return None
    key = (os.path.abspath(target), stat.st_size, stat.st_mtime_ns)
    if only is None:
        return key
    return key + (tuple(sorted(only)),)


def _archive_block(ext: str) -> dict:
    """One archive's own record inside a harvest: what was asked, and what came back.

    `per_archive` exists (`Mf-s1e4`) because the row-wide `skipped` tally cannot say
    WHICH archive a `.rar` was unreadable for, and the peek gate needs exactly that: a
    container is re-peeked when what prevented the read was a READER CAPABILITY change,
    never when this host has no backend for the format at all. `stamped` is that
    distinction, made per archive instead of per row.
    """
    return {
        "ext": ext,
        "backend": None,
        "members": 0,
        "models": 0,
        "docs": 0,
        "images": 0,
        "others": 0,
        "read": [],
        "skipped": {reason: 0 for reason in _HARVEST_SKIPS},
        "status": "ok",
        "stamped": False,
    }


def _document_text(source: bytes, path: Optional[str]) -> str:
    """One text document's characters, decoded in memory or read back from a spill file.

    A spilled member is no longer in memory, so the only way to feed the EXISTING text
    readers is to open the spill file for reading - which is what a document inside a
    folder gets too. READ is allowed in this module; writing is the caller's
    (`curator_scratch`), and that split is what keeps the engine write-free.
    """
    if path is not None:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            text = handle.read(TEXT_MAX_BYTES)
    else:
        text = source.decode("utf-8", errors="replace")[:TEXT_MAX_BYTES]
    return text[:DOC_CHAR_CAP]


def harvest_documents(
    target: str,
    cache: dict,
    only=None,
    scratch=None,
    *,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
) -> dict:
    """Read a bounded, ranked set of documents from the row's own archives. Cached.

    The lazy half of the archive work: `placement_rows()` calls this ONLY for rows that
    landed on `site`, `top-level` or `system-hold` and only when the row owns an archive
    some backend can open, so a row already decided by its ancestor, its name or its
    creator pays nothing for evidence it does not need.

    `only` (`Mf-s1e4`) narrows the harvest to a set of ABSOLUTE archive paths - exactly
    the strings `_archive_paths(target)` yields - so a nightly pass that has already
    peeked 40 of a row's 41 archives re-reads one, not 41. `None` means the whole row.
    An archive outside `only` is not opened and records nothing at all; a caller that
    passes `only` gets `per_archive` blocks for those archives and no others.

    `scratch` is a duck-typed spill space (`.spill(data) -> path`, `.release(path)`) for
    the one case that cannot stay in memory: a member over `PLACEMENT_ARCHIVE_MEMBER_MAX`
    and under `PLACEMENT_ARCHIVE_SPILL_MAX`. It is `None` for the read-only CLI, where
    the answer stays `too-large`. THE ENGINE ITSELF NEVER WRITES: no file is opened
    for writing, no directory is created and no temp-file module is imported here, so
    the only file this engine can cause is the one the caller's object creates on its
    behalf.

    Every member is read through `open_archive()` (zipfile, tarfile, bsdtar or py7zr,
    whichever this build and host can ask) and handed to the EXISTING readers
    (`_json_suggestions`/`_html_suggestions`/`_parse_vendor_text`, `pypdf` for a PDF at
    `PLACEMENT_MAKER_PDF_PAGES` pages), so nothing is extracted to disk. Parsing goes
    into THROWAWAY dicts: a harvest must never write into `facts.metadata` or
    `facts.provenance`, because those are the served `/bundles/detect` facts and a
    placement read there would move the detect stamp.

    `cache` is ONE dict per `placement_rows()` call, keyed by `_cache_key()`; a hit
    returns the cached result and marks it, so a second decision pass re-decides
    without re-reading the bytes.

    Returns `{"documents", "makers", "archives", "opened", "members_read", "skipped",
    "per_archive", "backend_missing", "cached"}`, where each document is
    `{path: "<archive>!<member>", archive, member, kind, bytes, read, skipped, chars}`,
    `skipped` is the ROW-WIDE tally of `_HARVEST_SKIPS`, and `per_archive` maps an
    archive's basename to `{ext, backend, members, models, docs, images, others,
    read: [where...], skipped, status, stamped}`.

    Mutation: re-derive the harvest in the second pass instead of caching it and the
    live run reads every archive twice; skip `io.BytesIO` for a temp file and the dry
    run writes to disk; open an archive outside `only` (or replay a cached partial
    harvest as a full one) and the "exactly the newly-readable archives were re-peeked"
    proof is false.
    """
    key = _cache_key(target, only)
    if key is not None and key in cache:
        # A COPY, so a second hit cannot retroactively mark the first result cached.
        return dict(cache[key], cached=True)
    record = _harvest_documents(
        target, only=only, scratch=scratch, library=library, tunables=tunables
    )
    if key is not None:
        cache[key] = record
    return record


def _harvest_documents(
    target: str,
    only=None,
    scratch=None,
    *,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
) -> dict:
    """`harvest_documents()`'s uncached body: open, rank GLOBALLY, read, parse, forget.

    The budget is per ROW, not per archive. Every archive the row owns (or only those
    in `only`) is opened through `open_archive()`, its candidate members are ranked with
    `_harvest_rank` (the archive basename is the final tie-break, so the order is
    total), the per-archive candidate cap `PLACEMENT_ARCHIVE_MEMBERS` is applied, and
    then the merged list is ranked again and only the top `PLACEMENT_ARCHIVE_DOCS` are
    read.

    Measured: one real folder row held 49 archives, and its maker line would have sat
    inside
    49 `.zip` files. Reading them in archive-name order spent the 12-document budget
    inside `borderlandkeep_deluxeedition.zip` on `Gate A.pdf`/`Gate B.pdf` and never
    reached any `*_Instr.pdf`, so the row stayed `system-hold` instead of going to
    the right publisher and 227 candidates were dropped as `cap-member`. Mutation: rank
    per archive (or read in archive order) and a single archive holding 200+ PDFs eats
    the row's budget again.

    The documents that lose the global ranking are still RECORDED with
    `skipped: "cap-member"`, so the artefact states the cost instead of under-reading
    silently. `PLACEMENT_ARCHIVE_MEMBERS` stays the per-archive candidate cap: an
    archive cannot contribute 200 members to the global ranking and crowd the others
    out of the candidate list itself.

    A backend that cannot be asked is recorded per archive and NEVER guessed at: an
    archive this host has no reader for is `no-backend` (counted in
    `backend_missing`), one the backend refuses is its `ArchiveReadError.reason`, and
    one whose read crosses the byte or time bound is `too-large`/`time-budget`. The
    member that does not fit in memory is spilled through `scratch` when the caller
    supplied one, parsed from the spill file, and released in a `finally`.
    """
    documents: List[dict] = []
    declared: Dict[str, dict] = {}
    unlisted: Dict[str, dict] = {}
    skipped: Dict[str, int] = {reason: 0 for reason in _HARVEST_SKIPS}
    per_archive: Dict[str, dict] = {}
    archives = 0
    opened = 0
    members_read = 0
    docs_read = 0
    backend_missing = 0
    handles: Dict[str, _ArchiveHandle] = {}
    candidates: List[Tuple[tuple, str, str, _Member]] = []

    def record_skip(record: dict, block: dict, reason: str) -> None:
        """One member the harvest did not read, recorded per archive AND per row."""
        record["skipped"] = reason
        skipped[reason] += 1
        block["skipped"][reason] += 1
        documents.append(record)

    try:
        for path in sorted(_archive_paths(target), key=lambda item: os.path.basename(item).casefold()):
            if only is not None and path not in only:
                continue
            archives += 1
            archive_name = os.path.basename(path)
            ext = os.path.splitext(path)[1].lower()
            block = _archive_block(ext)
            per_archive[archive_name] = block
            if archive_backend_for(ext) is None:
                block["status"] = "no-backend"
                block["skipped"]["no-backend"] += 1
                skipped["no-backend"] += 1
                backend_missing += 1
                continue
            try:
                handle = open_archive(path)
            except ArchiveReadError as err:
                block["status"] = err.reason
                block["skipped"][err.reason] += 1
                skipped[err.reason] += 1
                block["stamped"] = err.reason != "no-backend"
                continue
            opened += 1
            block["backend"] = handle.backend
            block["stamped"] = True
            handles[path] = handle
            listed: List[_Member] = []
            for info in handle.members():
                member = info.filename.replace("\\", "/")
                if is_junk_path(member):
                    continue
                listed.append(info)
                member_ext = os.path.splitext(member)[1].lower()
                if member_ext in MODEL_EXTS:
                    block["models"] += 1
                elif member_ext in DOC_EXTS:
                    block["docs"] += 1
                elif member_ext in IMAGE_EXTS:
                    block["images"] += 1
                else:
                    block["others"] += 1
            block["members"] = len(listed)
            readable = [
                info for info in listed
                if os.path.splitext(info.filename)[1].lower() in (DOC_EXTS | META_EXTS)
            ]
            readable.sort(key=_harvest_rank)
            for info in readable[:PLACEMENT_ARCHIVE_MEMBERS]:
                candidates.append((_harvest_rank(info, archive_name), path, archive_name, info))
        candidates.sort(key=lambda item: item[0])
        for _rank, path, archive_name, info in candidates:
            handle = handles[path]
            block = per_archive[archive_name]
            member = info.filename.replace("\\", "/")
            where = f"{archive_name}!{member}"
            size = info.size
            kind = _document_kind(os.path.splitext(member)[1].lower())
            record = {
                "path": where, "archive": archive_name, "member": member,
                "kind": kind, "bytes": int(size or 0), "read": False,
                "skipped": None, "chars": 0,
            }
            if docs_read >= PLACEMENT_ARCHIVE_DOCS:
                record_skip(record, block, "cap-member")
                continue
            if kind is None:
                record_skip(record, block, "no-reader")
                continue
            if kind == "pdf" and not PDF_DOCUMENTS_ENABLED:
                record_skip(record, block, "disabled")
                continue
            oversize = size is not None and size > PLACEMENT_ARCHIVE_MEMBER_MAX
            if oversize and (scratch is None or size > PLACEMENT_ARCHIVE_SPILL_MAX):
                record_skip(record, block, "too-large")
                continue
            try:
                try:
                    data = handle.read(
                        info,
                        PLACEMENT_ARCHIVE_SPILL_MAX if oversize else PLACEMENT_ARCHIVE_MEMBER_MAX,
                    )
                except ArchiveReadError as err:
                    if err.reason != "too-large" or scratch is None:
                        raise
                    # An unknown or understated size: the in-memory cap bit during the
                    # read, so the member is re-read up to the SPILL bound instead.
                    oversize = True
                    data = handle.read(info, PLACEMENT_ARCHIVE_SPILL_MAX)
            except ArchiveReadError as err:
                record_skip(record, block, err.reason)
                continue
            spilled: Optional[str] = None
            try:
                if oversize:
                    try:
                        spilled = scratch.spill(data)
                    except ValueError:
                        # The caller's scratch space is smaller than this member, so the
                        # bound that bit is the operator's and the answer is still
                        # "too large to read here".
                        record_skip(record, block, "too-large")
                        continue
                meta: dict = {}
                prov = {"candidates": [], "unresolved": [], "confidence": "suggested"}
                texts: List[str] = []
                try:
                    if kind == "pdf":
                        record["chars"] = _pdf_suggestions(
                            spilled or path, where, meta, prov,
                            max_pages=tunables.effective().maker_pdf_pages,
                            stream=None if spilled else io.BytesIO(data),
                            texts=texts,
                        )
                    else:
                        text = _document_text(data, spilled)
                        texts.append(text)
                        if kind == "json":
                            record["chars"] = _json_suggestions(text, where, meta, prov)
                        elif kind == "html":
                            record["chars"] = _html_suggestions(text, where, meta, prov)
                        else:
                            _parse_vendor_text(text, where, meta, prov)
                            record["chars"] = len(text)
                except Exception:
                    record_skip(record, block, "unreadable")
                    continue
            finally:
                if spilled is not None:
                    scratch.release(spilled)
            record["read"] = True
            # The DECLARED size is a header field and may lie (a `.7z` through
            # `py7zr` reports 0), so what the byte budget and the artefact count is
            # what was actually read.
            record["bytes"] = len(data)
            docs_read += 1
            members_read += 1
            block["read"].append(where)
            documents.append(record)
            for text in texts:
                mentions = _maker_mentions(text, where, library)
                # A provider handle in a document is the same witness
                # `maker_from_handle` reads off a measured row; inside an archive
                # `measure()` never sees it, so the harvest claims it here.
                claimed = _declared_handle(text, library)
                if claimed is not None:
                    mentions["declared"].append({
                        "maker": claimed["maker"],
                        "where": f"{where} (handle {claimed['handle']})",
                        "confidence": "high",
                    })
                for mention in mentions["declared"]:
                    existing = declared.get(_vendor_key(mention["maker"]))
                    if existing is None or (
                        _CONFIDENCE_RANK[mention["confidence"]]
                        > _CONFIDENCE_RANK[existing["confidence"]]
                    ):
                        declared[_vendor_key(mention["maker"])] = mention
                for mention in mentions["unlisted"]:
                    unlisted.setdefault(_vendor_key(mention["name"]), mention)
    finally:
        for handle in handles.values():
            handle.close()
    return {
        "documents": documents,
        "makers": {
            "declared": [declared[key] for key in sorted(declared)],
            "unlisted": [unlisted[key] for key in sorted(unlisted)],
        },
        "archives": archives,
        "opened": opened,
        "members_read": members_read,
        "skipped": skipped,
        "per_archive": per_archive,
        "backend_missing": backend_missing,
        "cached": False,
    }

def _demonstrated_containers(
    levels: Sequence[dict],
    names: Sequence[str],
    *,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
) -> Dict[str, dict]:
    """Top-level folders their OWN listing demonstrates as containers, by folded key.

    `maker_tokens()` rejects any run carrying a packaging word (`the`, `print`), which
    is right for a MAKER claim but wrong for a CONTAINER fact: a folder whose drop
    names all carry the folder's own stopword phrase still holds those drops, so the
    folder is a container reporting `models: 0` - and its run can never reach
    `candidates` through `maker_vocabulary()` because of the stopwords. This pass adds
    exactly the folders whose own children demonstrate their own name with
    `tunables.min_siblings` distinct drops at the prefix class (the container
    definition), as `candidate` records, so the `candidates` block and the
    `containers` list stay consistent.

    Mutation: skip this pass and such a folder collapses to one row while the other
    vendor containers expand; put these records in `makers` instead and a stopword run
    may INVENT a folder, which is the one thing promotion guards.
    """
    tunables = tunables.effective()
    level_by_path = {level["path"]: level for level in levels}
    demonstrated: Dict[str, dict] = {}
    for name in names:
        key = _vendor_key(name)
        level = level_by_path.get(name)
        if not key or _system_key(key, library) or key in library.rejected or level is None:
            continue
        directory_names = {
            entry["name"].casefold() for entry in level["entries"] if entry["kind"] == "dir"
        }
        count = 0
        twins = 0
        spellings: Dict[str, int] = {}
        for entry in level["entries"]:
            prefix = vendor_prefix(entry["name"])
            if prefix is None or _vendor_key(prefix) != key:
                continue
            if _twin_archive(entry, directory_names):
                twins += 1
                continue
            count += 1
            spellings[prefix] = spellings.get(prefix, 0) + 1
        if count < tunables.min_siblings:
            continue
        ranked = sorted(spellings.items(), key=lambda item: (-item[1], item[0].casefold(), item[0]))
        demonstrated[key] = {
            "canonical": ranked[0][0],
            "count": count,
            "twins_ignored": twins,
            "where": [name],
            "source": "candidate",
            "positions": {"prefix": count},
            "evidence": (
                f"{count} distinct drop(s) at the prefix of its own listing; a run names a "
                f"folder only when it is confirmed or documented, so this one names nothing "
                f"and is a CONTAINER that already exists"
            ),
        }
    return demonstrated


def _with_demonstrated_containers(
    vocabulary: Dict[str, dict],
    levels: Sequence[dict],
    names: Sequence[str],
    *,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
) -> Dict[str, dict]:
    """The vocabulary plus the containers the top level demonstrates and it lacks."""
    makers = vocabulary.get("makers") or {}
    candidates = vocabulary.get("candidates") or {}
    extra = {
        key: record
        for key, record in _demonstrated_containers(
            levels, names, library=library, tunables=tunables
        ).items()
        if key not in makers and key not in candidates
    }
    if not extra:
        return vocabulary
    return {"makers": makers, "candidates": {**candidates, **extra}}


def _container_children(rel: str, level: Optional[dict], root: str) -> List[str]:
    """The rows a container expands to: child directories, plus non-twin archives.

    A loose model file is never a row: a project is a folder (or a download archive),
    and a `.stl` beside the container is content, not a project boundary. An archive
    whose stem matches a sibling directory is that directory's extracted twin and is
    the SAME project, so it would be a duplicate row.
    """
    if level is None:
        files, dirs = read_dir(os.path.join(root, rel))
        entries = [{"name": entry.name, "kind": "file", "ext": entry.ext} for entry in files]
        entries.extend({"name": name, "kind": "dir", "ext": ""} for name in dirs)
    else:
        entries = level["entries"]
    directory_stems = {entry["name"].casefold() for entry in entries if entry["kind"] == "dir"}
    children = [
        f"{rel}/{entry['name']}" for entry in entries
        if entry["kind"] == "dir"
        or (entry["ext"] in ARCHIVE_EXTS
            and os.path.splitext(entry["name"])[0].casefold() not in directory_stems)
    ]
    return children


def _folders_elsewhere(rel: str, level_by_path: Dict[str, dict]) -> Optional[str]:
    """The directory elsewhere in the scan with this archive's name, if any.

    `import/Thing.zip` beside a top-level `Thing/` is one project in two places. The
    row is reported as spanning two folders instead of being moved: which of the two
    is the project is the operator's call, not a dry run's.
    """
    name = os.path.basename(rel)
    stem, ext = os.path.splitext(name)
    if ext.lower() not in ARCHIVE_EXTS:
        return None
    parent = _parent_of(rel) or "."
    here = level_by_path.get(parent)
    if here is not None and any(
        entry["kind"] == "dir" and entry["name"].casefold() == stem.casefold()
        for entry in here["entries"]
    ):
        return None
    for level in level_by_path.values():
        if level["path"] == parent:
            continue
        for entry in level["entries"]:
            if entry["kind"] == "dir" and entry["name"].casefold() == stem.casefold():
                return entry["name"] if level["path"] == "." else f"{level['path']}/{entry['name']}"
    return None


# The caveat every placement artefact carries and every diff header repeats. The root
# is a LIVE mount: two runs are two observations, not one frozen snapshot.
LIVE_MOUNT_NOTE = (
    "the placement root is a live mount, not a frozen snapshot: two runs taken at "
    "different times can differ because the library changed, not because a rule changed"
)


def _versions_block() -> dict:
    """The two engine versions, as the artefact records them (never served)."""
    return {"curator": CURATOR_VERSION, "doc_reader": DOC_READER_VERSION}


def placement_rows(
    root: str,
    *,
    split_containers: Optional[Sequence[str]] = None,
    max_depth: int = PLACEMENT_SCAN_DEPTH,
    read_documents: bool = True,
    library: LibraryVocabulary = EMPTY_VOCABULARY,
    tunables: PlacementTunables = DEFAULT_TUNABLES,
) -> dict:
    """The placement artefact, in memory. One read-only walk, one row per project.

    Every row carries its own evidence string, so a tree can be diffed and argued
    over row by row: a summary count cannot show that one container needs 0 moves for
    55 drops while its neighbour's drops each need one. `read_documents=False`
    is the same switch `measure` has (no file content is opened), and a row measured
    that way places by name and ancestor only - stated here because a placement that
    read no documents must not look like one that found no evidence.

    TWO PASSES, because archive evidence is expensive and mostly unnecessary
    (Mf-sfid):

    1. one `scan_levels()` walk, one `maker_vocabulary()`, then every row measured
       (documents read as the caller asked) and decided with NO archive evidence -
       `decision_pass == 1`;
    2. only a row that landed on `site`, `top-level` or `system-hold` AND owns a
       `.zip` is harvested. Rows already placed by an ancestor, a document, a name or
       a creator pay NOTHING - on the live mount that is most of them;
    3. the makers those documents named become `documented`, the vocabulary is rebuilt
       with it, and every row is re-decided when that changes anything (or only the
       harvested rows when it does not) - `decision_pass == 2`.

    `documented` is the folded keys of the DECLARED makers the documents name PLUS the
    attribution-anchored names they state that are not declared (`makers["unlisted"]`).
    That second half is what makes promotion reachable: a document that attributes an
    unlisted studio, beside `PLACEMENT_MIN_SIBLINGS` distinct drops at ONE position
    class, promotes that studio to a `mined` maker that MAY name a folder. An unlisted
    name with no such run stays in `unlisted_makers` and names nothing.

    An ARCHIVE row's `bytes` is the archive's own size: `measure` counts a folder's
    contents and a file has none, so leaving the row at 0 would understate every
    group total a download contributes to. `archive_only` marks the row as one whose
    inside was never measured by the DETECT path, whatever the placement harvest read.

    `library` and `tunables` are the caller's: the CONFIRMED makers and systems of
    THIS library and the tunables and import area its operator set. Nothing
    library-specific is read from this module's source, so a fresh install with
    `EMPTY_VOCABULARY` proposes nothing a document or a demonstrated container does
    not support. The artefact always carries `import_area` (the effective configured
    value, `""` when off) and `split_containers` (the list actually used).

    Nothing is written. The caller decides where the artefact goes.
    """
    started = time.perf_counter()
    taken_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    library = library or EMPTY_VOCABULARY
    tunables = tunables.effective()
    split = (
        tuple(split_containers) if split_containers is not None
        else curator_areas.split_containers(tunables.import_area)
    )
    levels = scan_levels(root, max_depth=max_depth)
    level_by_path = {level["path"]: level for level in levels}
    root_files, root_dirs = read_dir(root)
    vocabulary = _with_demonstrated_containers(
        maker_vocabulary(levels, library=library, tunables=tunables),
        levels, root_dirs, library=library, tunables=tunables,
    )
    variants = placement_variants(levels, library=library)
    archive_cache: Dict[tuple, dict] = {}

    specs: List[Tuple[str, Optional[str]]] = []
    containers: List[dict] = []
    system_containers: Dict[str, str] = {}
    # The CONTAINER map is both halves of the vocabulary: a top-level folder that
    # already holds `tunables.min_siblings` drops is a container whether or not a
    # document ever promoted its run. Mutation: read `makers` only and every vendor
    # folder collapses to one row, several hundred rows vanish and the container
    # expansion cannot happen at all.
    container_map = _container_half(vocabulary, None)
    for name in root_dirs:
        key = _vendor_key(name)
        record = container_map.get(key)
        if _split_name_match(name, split):
            role = "split-container"
        elif _system_key(key, library):
            role = "system-container"
            system_containers[key] = name
        elif record is not None:
            role = "vendor-container"
        else:
            role = None
        if role is None:
            specs.append((name, None))
            continue
        children = _container_children(name, level_by_path.get(name), root)
        specs.extend((child, name) for child in children)
        containers.append({
            "path": name,
            "role": role,
            "vendor": record["canonical"] if role == "vendor-container" else None,
            # `promoted` is `True` only for a key in `vocabulary["makers"]`: a
            # container is a fact about the disk, a maker is a name claim. The
            # later loop re-reads both from the FINAL vocabulary, so a candidate a
            # document promoted in pass 2 reports `mined` here too.
            "promoted": bool(
                role == "vendor-container"
                and record.get("source") in _PROMOTED_SOURCES
            ),
            "source": (
                record.get("source") if role == "vendor-container"
                else role.split("-")[0]
            ),
            "system": (
                library.systems.get(_system_key(key, library) or "")
                if role == "system-container"
                else None
            ),
            "rows": len(children),
            "moves": 0,
            "bytes": 0,
            "models": 0,
            "archives": 0,
            "content": None,
        })
    # A top-level ARCHIVE is a download's project; a loose top-level file is not.
    specs.extend((entry.name, None) for entry in root_files if entry.ext in ARCHIVE_EXTS)

    facts_by_rel: Dict[str, Facts] = {}
    for rel, _container in specs:
        facts_by_rel[rel] = measure(
            os.path.join(root, rel), rel,
            read_documents=read_documents,
            archive_cache=archive_cache,
            library=library,
        )

    creator_groups: Dict[Tuple[str, str], int] = {}
    for rel, facts in facts_by_rel.items():
        creator = (facts.metadata.get("creator") or {}).get("value")
        if not creator:
            continue
        group_key = (_parent_of(rel) or ".", _vendor_key(creator))
        creator_groups[group_key] = creator_groups.get(group_key, 0) + 1

    harvest_eligible: Dict[str, bool] = {}

    def decide(rel: str, vocabulary_used: Dict[str, dict],
               archive_evidence: Optional[dict], decision_pass: int) -> dict:
        facts = facts_by_rel[rel]
        creator = (facts.metadata.get("creator") or {}).get("value")
        creator_rows = (
            creator_groups.get((_parent_of(rel) or ".", _vendor_key(creator)), 0) if creator else 0
        )
        record = _placement_decision(
            facts,
            levels=levels,
            current=rel,
            walk_vocabulary=vocabulary_used,
            variants=variants,
            creator_rows=creator_rows,
            split_containers=split,
            archive_evidence=archive_evidence,
            library=library,
            tunables=tunables,
        )
        # Harvest eligibility is the PRE-LIFT rule: the import-area filing override
        # re-tags a lifted row `import-area`, which must not lose the document harvest
        # the cascade's own `site`/`top-level`/`system-hold` decision asked for.
        harvest_eligible[rel] = record["rule"] in ("site", "top-level", "system-hold")
        record = _file_out_of_import(record, rel=rel, split=split, library=library)
        record["decision_pass"] = decision_pass
        record["harvest"] = archive_evidence
        record["documents"] = list((archive_evidence or {}).get("documents") or [])
        if record["archive_only"]:
            try:
                record["bytes"] = os.path.getsize(facts.path)
            except OSError:
                record["bytes"] = 0
        elsewhere = _folders_elsewhere(rel, level_by_path)
        if elsewhere is not None:
            parent = _parent_of(rel)
            proposed = _rel_join(parent, record["name"])
            record.update({
                "kind": "undecided",
                "undecided": "spans-folders",
                "parent": parent,
                "proposed": proposed,
                "moves": 0 if _parent_of(proposed) == _parent_of(rel) else 1,
                "evidence": (
                    f"the archive's folder twin lives at '{elsewhere}': the project spans two "
                    f"folders, so the row does not move until someone decides"
                ),
            })
            # The spans-folders reset re-proposes `parent/name`, which for an archive
            # row inside the import area is back INSIDE the area: lift it again so no
            # draft placement points into the import area (kind/undecided stay, the
            # archive branch of `_file_out_of_import` only re-proposes the top level).
            record = _file_out_of_import(record, rel=rel, split=split, library=library)
        return record

    rows = [decide(rel, vocabulary, None, 1) for rel in facts_by_rel]

    # Pass 2: harvest only the rows the first pass could NOT place on evidence, and
    # only when the row owns an archive some available backend can open.
    harvested: Dict[str, dict] = {}
    for record in rows:
        if not harvest_eligible.get(record["current"]):
            continue
        if not _harvest_targets(facts_by_rel[record["current"]].path):
            continue
        harvested[record["current"]] = harvest_documents(
            facts_by_rel[record["current"]].path,
            # The SAME dict `measure()` was handed (`facts.archive_cache`), so one
            # cache per placement run is a fact about the seam rather than a promise.
            facts_by_rel[record["current"]].archive_cache or {},
            # The OPERATOR'S vocabulary, not just the walk's: a document inside an
            # archive that names a confirmed maker is `declared` evidence, and one
            # that names anything else is `unlisted`. Without this the harvest would
            # mine against an empty vocabulary and a confirmed maker could never be
            # corroborated by the document that states it.
            library=library,
            tunables=tunables,
        )

    # `documented` is what the documents NAMED, folded: the confirmed makers and the
    # attribution-anchored names that are NOT confirmed. The second half is
    # what makes `maker_vocabulary()`'s `mined` branch reachable at all - a document
    # attributing an unlisted studio, beside `PLACEMENT_MIN_SIBLINGS` distinct drops at
    # one position class, is what lets that studio name a folder.
    documented = set()
    for evidence in harvested.values():
        makers_named = evidence.get("makers") or {}
        for mention in makers_named.get("declared") or []:
            key = _vendor_key(mention.get("maker") or "")
            if key:
                documented.add(key)
        for mention in makers_named.get("unlisted") or []:
            key = _vendor_key(mention.get("name") or "")
            if key:
                documented.add(key)
    vocabulary_final = _with_demonstrated_containers(
        maker_vocabulary(levels, documented=frozenset(documented),
                         library=library, tunables=tunables),
        levels, root_dirs, library=library, tunables=tunables,
    )
    if vocabulary_final != vocabulary:
        rows = [decide(rel, vocabulary_final, harvested.get(rel), 2) for rel in facts_by_rel]
    else:
        rows = [
            decide(record["current"], vocabulary_final, harvested[record["current"]], 2)
            if record["current"] in harvested else record
            for record in rows
        ]

    for record in rows:
        record["content"] = archive_census(facts_by_rel[record["current"]].path)
        if record["archive_only"]:
            # An archive-only row MEASURES nothing itself: the detect walk never opens
            # it, so its `models` was 0 however many models it holds. The census the
            # opener just read is where that count lives, so a `.7z`/`.rar` row reports
            # real models instead of an empty container. This is WHY `CURATOR_VERSION`
            # moves: the row's own fact changed, so every decision reading it can.
            record["models"] = int((record["content"] or {}).get("members", {}).get("models", 0))

    for container in containers:
        if container["role"] != "split-container":
            record = _container_half(vocabulary_final, None).get(_vendor_key(container["path"]))
            if record is not None:
                container["promoted"] = record.get("source") in _PROMOTED_SOURCES
                container["source"] = record.get("source")
        facts = measure(
            os.path.join(root, container["path"]), container["path"],
            read_documents=read_documents,
            archive_cache=archive_cache,
            library=library,
        )
        container["bytes"] = facts.bytes
        container["models"] = facts.models
        container["archives"] = facts.archives
        container["content"] = archive_census(os.path.join(root, container["path"]))
        container["moves"] = sum(
            1 for record in rows
            if _parent_of(record["current"]) == container["path"] and record["moves"]
        )

    rows.sort(key=lambda record: record["current"].casefold())

    totals = {
        "rows": len(rows),
        "moves": sum(record["moves"] for record in rows),
        "zero_moves": sum(1 for record in rows if record["moves"] == 0),
        "bytes": sum(record["bytes"] for record in rows),
        "models": sum(record["models"] for record in rows),
        "archives": sum(record["archives"] for record in rows),
        "archive_only": sum(1 for record in rows if record["archive_only"]),
        # How many rows paid for a harvest, and how many of those were cache hits.
        "harvested": sum(1 for record in rows if record["harvest"] is not None),
        "cache_hits": sum(1 for record in rows if (record["harvest"] or {}).get("cached")),
    }
    by_rule: Dict[str, int] = {}
    for record in rows:
        by_rule[record["rule"]] = by_rule.get(record["rule"], 0) + 1
    by_kind = {
        "project": sum(1 for record in rows if record["kind"] == "project"),
        "undecided": sum(1 for record in rows if record["kind"] == "undecided"),
    }

    members: Dict[str, List[str]] = {name: [] for name in UNDECIDED_CLASSES}
    # Rows carrying a class, which is NOT the same number as the paths a class names:
    # a casing pair names two FOLDERS and every row underneath them inherits the
    # class. Both counts are reported so `by_kind["undecided"]` is reconcilable
    # without the reader doing arithmetic on folder paths.
    carried: Dict[str, int] = {name: 0 for name in UNDECIDED_CLASSES}
    for pair in variants:
        members["casing-variant"].extend(pair["members"])
    for record in rows:
        if record["undecided"] in carried:
            carried[record["undecided"]] += 1
        if record["undecided"] in members and record["undecided"] != "casing-variant":
            members[record["undecided"]].append(record["current"])

    archive_reads: Dict[str, object] = {
        "cached": totals["cache_hits"],
        "read": sum((record["harvest"] or {}).get("opened", 0) for record in rows),
        "skipped": {},
    }
    skipped_formats: Dict[str, int] = {}
    for census in [record["content"] for record in rows] + [item["content"] for item in containers]:
        for item in (census or {}).get("unread") or []:
            skipped_formats[item["format"]] = skipped_formats.get(item["format"], 0) + item["archives"]
    archive_reads["skipped"] = {fmt: skipped_formats[fmt] for fmt in sorted(skipped_formats)}

    handle_claims: List[dict] = []
    unlisted: Dict[str, dict] = {}
    for record in rows:
        claim = maker_from_handle(facts_by_rel[record["current"]], library)
        if claim is not None:
            handle_claims.append({
                "current": record["current"],
                "handle": claim["handle"],
                "maker": claim["maker"],
                "where": claim["where"],
            })
        for mention in (record["harvest"] or {}).get("makers", {}).get("unlisted") or []:
            key = f"{_vendor_key(mention['name'])}|{mention.get('where')}"
            unlisted.setdefault(key, {"name": mention["name"], "where": mention.get("where")})

    systems = {
        key: {
            "name": display,
            "default_maker": library.makers.get(
                library.system_makers.get(key, ""), library.system_makers.get(key)
            ),
            "container": system_containers.get(key),
        }
        for key, display in sorted(library.systems.items())
    }

    return {
        "kind": "placement",
        "version": PLACEMENT_VERSION,
        "versions": _versions_block(),
        "root": root,
        "snapshot": {
            "root": root,
            "taken_at": taken_at,
            "live_mount": True,
            "note": LIVE_MOUNT_NOTE,
        },
        "placement_rule_set": placement_rule_set(),
        "rule_set": rule_set(),
        "import_area": tunables.effective().import_area,
        "split_containers": list(split),
        "row_source": {
            "scan_depth": max_depth,
            "directories_scanned": len(levels),
            "entries_seen": sum(len(level["entries"]) for level in levels),
        },
        "scan_seconds": round(time.perf_counter() - started, 3),
        "containers": sorted(containers, key=lambda container: container["path"].casefold()),
        "makers": vocabulary_final["makers"],
        # `vendors` is the same dict under the old name for one release, so a consumer
        # reading the previous key keeps working while the report moves to `makers`.
        "vendors": vocabulary_final["makers"],
        "candidates": vocabulary_final["candidates"],
        "systems": systems,
        "unlisted_makers": sorted(unlisted.values(), key=lambda item: (item["name"].casefold(), item["name"])),
        "system_unresolved": [record["current"] for record in rows
                              if record["undecided"] == "system-unresolved"],
        "handle_claims": sorted(handle_claims, key=lambda item: item["current"].casefold()),
        "archive_reads": archive_reads,
        "rows": rows,
        "totals": totals,
        "by_rule": by_rule,
        "by_kind": by_kind,
        "undecided": [
            {"class": class_name, "count": len(members[class_name]),
             "rows": carried[class_name],
             "members": members[class_name], "why": _UNDECIDED_WHY[class_name]}
            for class_name in UNDECIDED_CLASSES
        ],
    }


def placement_tables() -> dict:
    """Every constant the placement decision and its reader consult, captured BY VALUE.

    Read from the module at call time, so editing a table moves the stamp a test
    pins. `VENDOR_ID` is deliberately absent: placement never consults it, and a
    stamp that claimed otherwise would make two different rule sets look comparable.
    Also absent are the detect tables - placement has its own stamp precisely so the
    served `/bundles/detect` stamp does not move when a placement rule changes.

    `PLACEMENT_RULES` is a LIST, in order: the order is part of the decision (first
    match wins), so sorting it would make two different cascades digest alike. The
    six `PLACEMENT_ARCHIVE_*`/`PLACEMENT_MAKER_PDF_PAGES` caps are the READER half of
    this table (see `READER_PLACEMENT_KEYS`): they decide what gets read, not where a
    row goes, and they are the only reason a reader edit moves this stamp.

    The import area is deliberately absent: it is a per-library setting value
    (`PlacementTunables.import_area`, carried in `vocabulary_service.revision()`),
    not a shipped table, so no folder name appears here.
    """
    return {
        "PLACEMENT_VERSION": PLACEMENT_VERSION,
        # The three DECIDE-time numbers are the DEFAULTS this build ships; the
        # operator's effective values arrive as `PlacementTunables` and are pinned by
        # `vocabulary_service.revision()` instead. They stay here because the stamp
        # answers "which rules shipped", and a changed default is a rule change.
        "PLACEMENT_MIN_SIBLINGS": PLACEMENT_MIN_SIBLINGS,
        "PLACEMENT_CREATOR_CORROBORATION": PLACEMENT_CREATOR_CORROBORATION,
        "PLACEMENT_SCAN_DEPTH": PLACEMENT_SCAN_DEPTH,
        # There is deliberately no MAKER_CANONICAL / SYSTEM_NAMES / SYSTEM_MAKER key
        # here any more: those were one library's contents and are now that library's
        # rows. What is left is generic language knowledge (packaging words, site
        # names) and the mechanism.
        "MAKER_STOPWORDS": sorted(MAKER_STOPWORDS),
        "SITE_FOLDERS": dict(SITE_FOLDERS),
        "PLACEMENT_RULES": list(PLACEMENT_RULES),
        "PLACEMENT_ARCHIVE_DOCS": PLACEMENT_ARCHIVE_DOCS,
        "PLACEMENT_ARCHIVE_MEMBERS": PLACEMENT_ARCHIVE_MEMBERS,
        "PLACEMENT_MAKER_PDF_PAGES": PLACEMENT_MAKER_PDF_PAGES,
        "PLACEMENT_ARCHIVE_MEMBER_MAX": PLACEMENT_ARCHIVE_MEMBER_MAX,
        "PLACEMENT_ARCHIVE_TIME_SECONDS": PLACEMENT_ARCHIVE_TIME_SECONDS,
        "PLACEMENT_ARCHIVE_SPILL_MAX": PLACEMENT_ARCHIVE_SPILL_MAX,
    }


def placement_rule_set_stamp() -> str:
    """The sha256 stamp of the placement tables as they are NOW, not at import.

    Read at call time on purpose: a test can change one constant and re-derive the
    stamp, which is how the pin is proven to cover the tables it claims.
    """
    canonical = json.dumps(placement_tables(), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


# The stamp of the placement tables as this process imported them: what every
# placement artefact records, so two placement reports are comparable by
# construction or explicitly not.
PLACEMENT_RULE_SET_STAMP = placement_rule_set_stamp()


def placement_rule_set() -> dict:
    """The rule set a placement artefact is taken against: version and stamp.

    Shape `{"version", "stamp"}` and nothing else: the engine versions live in the
    artefact's own `versions` block, not in this stamp, so a reader cannot mistake
    "the tables that decided" for "the engine that decided".
    """
    return {"version": PLACEMENT_VERSION, "stamp": placement_rule_set_stamp()}


# --- the classified surfaces (Mf-sfid V-2) --------------------------------
#
# Two surfaces, each a dict of LIVE VALUES read at call time, never source text and
# never a list of names. `CURATOR_SURFACE_PINS` and `DOC_READER_SURFACE_PINS` pin each
# digest per version, so a changed surface with an unbumped version is red and a bump
# with no new pin is red too (contiguity). That makes the ONLY green fix a new version
# and a new pin, which is the bump.

def curator_surface() -> dict:
    """Every live value that could change a DECISION, as one JSON-able dict.

    `placement_tables()` minus its reader caps, plus `PROPOSAL_WEIGHTS`, plus
    `rule_set_tables()` minus the reader keys and minus the bounded-work constants.
    `PLACEMENT_RULES` arrives as an ordered list through `placement_tables()`, so a
    reordering reds the digest.

    What is NOT here, deliberately: comments and formatting, dict/set iteration order
    (sorted at the boundary), `LEGACY_PLACEMENT_RULES` (presentation-only), bundle
    output shapes, `artifact_schema`, and third-party library versions.

    The CATALOGUE vocabulary (`systems.SYSTEMS`/`systems.SYSTEM_ALIASES`) was a
    decision input between `Mf-e2ro` and this ticket; it is GONE from both the module
    and this surface, because a library's systems are its rows now. What remains of
    the catalogue half is `SYSTEM_BANDS`, the evidence ladder a claim is resolved on:
    reordering or re-banding it changes what the review PROPOSES and must move this
    digest.
    """
    surface = {
        key: value for key, value in placement_tables().items()
        if key not in READER_PLACEMENT_KEYS
    }
    surface["PROPOSAL_WEIGHTS"] = dict(PROPOSAL_WEIGHTS)
    for key, value in rule_set_tables().items():
        if key in READER_RULE_SET_KEYS or key in EXCLUDED_RULE_SET_KEYS:
            continue
        surface[key] = value
    surface["SYSTEM_BANDS"] = list(SYSTEM_BANDS)
    return surface


def doc_reader_surface() -> dict:
    """Every live value that decides WHAT IS READ, as one JSON-able dict.

    The six placement reader caps plus the nine detect reader tables. A reader-cap
    edit moves this digest AND both stamps and does NOT move the curator digest: the
    coupling runs in the safe direction, because a moved stamp can only force more
    recomputation, never less. `Mf-s1e4` added the last two keys - the per-archive TIME
    budget and the SPILL cap - because both decide what a row is allowed to read.
    """
    placement = placement_tables()
    detect = rule_set_tables()
    surface = {key: placement[key] for key in sorted(READER_PLACEMENT_KEYS)}
    for key in sorted(READER_RULE_SET_KEYS):
        surface[key] = detect[key]
    return surface


def _surface_digest(surface: dict) -> str:
    """The module's own digest idiom, so a surface hash is comparable to a stamp."""
    canonical = json.dumps(surface, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def curator_surface_digest() -> str:
    """The sha256 of `curator_surface()` as the module reads it NOW."""
    return _surface_digest(curator_surface())


def doc_reader_surface_digest() -> str:
    """The sha256 of `doc_reader_surface()` as the module reads it NOW."""
    return _surface_digest(doc_reader_surface())


# --- the row-level diff ---------------------------------------------------
#
# The old rule ids are GONE from the engine (they collided), so a diff between a
# report taken before Mf-sfid and one taken after would otherwise say "every row
# changed rule" - true, and worthless. This map translates a LEGACY row to its
# decision-equivalent id, disambiguated by the old row's `kind` because the old ids
# named two different decisions each (2a was both the ancestor rule and the
# ambiguous-vendor guard, 2b both the prefix rule and the two-makers guard). A rule
# change in the body therefore means a DIFFERENT DECISION, never a renamed id.
#
# PRESENTATION ONLY: this map does not enter `placement_tables()` and neither surface,
# because interpreting an old report cannot change what the engine decides today.
#
# `3`/UNDECIDED maps to `site`, not to `ambiguous-vendor`: that branch is the SITE
# rule refusing to claim a folder because the providers disagree, and the engine still
# tags it `site` today. Mapping it to the undecided-class name reported a rule change
# for the measured seven rows whose decision never moved.
LEGACY_PLACEMENT_RULES = {
    ("casing-variant", "undecided"): "casing-variant",
    ("2a", "project"): "ancestor-maker",
    ("2a", "undecided"): "ambiguous-vendor",
    ("2b", "project"): "name-evidence",
    ("2b", "undecided"): "two-makers",
    ("2c", "project"): "creator",
    ("3", "project"): "site",
    ("3", "undecided"): "site",
    ("4", "project"): "top-level",
}


def _decision_rule(row: dict) -> Optional[str]:
    """The row's rule, translated from a legacy id when it carries one."""
    rule = row.get("rule")
    return LEGACY_PLACEMENT_RULES.get((rule, row.get("kind")), rule)


def _evidence_items(row: dict) -> List[str]:
    """The evidence a row carries that is comparable ACROSS artefact shapes.

    Only fields both reports record: the maker (under its post-Mf-sfid name or its
    pre-Mf-sfid alias `vendor`), the site and the undecided class. The free-text
    `evidence` sentence is deliberately NOT here - it is prose, and a reworded
    sentence is not a change of evidence (an earlier version of this function
    diffed the sentence and reported 2385 "evidence changed" rows of pure wording
    churn, which is exactly the dishonesty the row-level diff exists to avoid),
    and neither is `claims`, because an artefact taken before this ticket cannot
    have recorded any.
    """
    items: List[str] = []
    maker = row.get("maker") or row.get("vendor")
    if maker:
        items.append(f"maker: {maker}")
    if row.get("site"):
        items.append(f"site: {row['site']}")
    if row.get("undecided"):
        items.append(f"undecided: {row['undecided']}")
    return items


def _claim_items(row: dict) -> Optional[List[str]]:
    """The row's claims as comparable items, or None when that run recorded none.

    `None` means "this artefact shape has no claims", which is NOT the same as "
    this row has no claims": a pre-Mf-sfid row would otherwise read as having
    LOST every claim it never had a field for. Claims are compared only when both
    runs can state them.
    """
    if "claims" not in row:
        return None
    return [
        f"claim: {claim.get('source')} -> {claim.get('maker')} (from {claim.get('where')}"
        f", {claim.get('confidence')})"
        for claim in row.get("claims") or []
    ]


def placement_diff(before: dict, after: dict) -> dict:
    """What changed between two placement artefacts, row by row. Pure; writes nothing.

    Three INDEPENDENT deltas per row, because they answer three different questions:
    `destination` (did the proposed path move), `rule` (did a different rule decide it)
    and `evidence` (did the row learn something). A row that only gained a document
    claim reports evidence and NO destination and NO rule change - that independence
    is the point, since the old report could only say "changed".

    Added and removed rows are reported separately, never as a rule change: a row that
    appeared or vanished is the library moving under a live mount, not a decision
    moving. The header repeats each run's `snapshot`, `row_source`, `versions`, both
    stamps and the live-mount caveat, so two reports are comparable by construction or
    explicitly not.

    The BEFORE row's rule is translated through `LEGACY_PLACEMENT_RULES`, so a body
    rule change means a different decision rather than a rename.
    """
    def index(artifact: dict) -> Dict[str, dict]:
        return {
            row.get("current"): row
            for row in artifact.get("rows") or []
            if row.get("current") is not None
        }

    def run_header(artifact: dict) -> dict:
        return {
            "snapshot": artifact.get("snapshot"),
            "row_source": artifact.get("row_source"),
            "versions": artifact.get("versions"),
            "placement_rule_set": artifact.get("placement_rule_set"),
            "rule_set": artifact.get("rule_set"),
            "import_area": artifact.get("import_area"),
            "split_containers": artifact.get("split_containers"),
        }

    before_rows = index(before)
    after_rows = index(after)
    added = sorted(set(after_rows) - set(before_rows), key=str.casefold)
    removed = sorted(set(before_rows) - set(after_rows), key=str.casefold)
    changed: List[dict] = []
    for current in sorted(set(before_rows) & set(after_rows), key=str.casefold):
        old, new = before_rows[current], after_rows[current]
        old_rule, new_rule = _decision_rule(old), _decision_rule(new)
        destination = None
        if old.get("proposed") != new.get("proposed"):
            destination = {"from": old.get("proposed"), "to": new.get("proposed")}
        rule = None if old_rule == new_rule else {"from": old_rule, "to": new_rule}
        gained = sorted(set(_evidence_items(new)) - set(_evidence_items(old)))
        lost = sorted(set(_evidence_items(old)) - set(_evidence_items(new)))
        old_claims, new_claims = _claim_items(old), _claim_items(new)
        if old_claims is not None and new_claims is not None:
            gained += sorted(set(new_claims) - set(old_claims))
            lost += sorted(set(old_claims) - set(new_claims))
        evidence = {"gained": gained, "lost": lost} if gained or lost else None
        if destination is None and rule is None and evidence is None:
            continue
        changed.append({
            "current": current,
            "destination": destination,
            "rule": rule,
            "evidence": evidence,
        })
    return {
        "header": {
            "before": run_header(before),
            "after": run_header(after),
            "snapshot_note": LIVE_MOUNT_NOTE,
            "legacy_placement_rules": [
                {"from": old, "kind": kind, "to": new}
                for (old, kind), new in sorted(LEGACY_PLACEMENT_RULES.items())
            ],
        },
        "added": added,
        "removed": removed,
        "changed": changed,
    }
