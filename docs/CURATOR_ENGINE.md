# Inside the Curator's engine

Reference notes for anyone changing the rules in `curiarium/api/proposal_engine.py`: how to
run it from the command line, what each stage decides, and why. For what the Curator does
for a user, read [THE_CURATOR.md](THE_CURATOR.md). Where the makers and systems half is
going is in [design/MAKERS_AND_SYSTEMS.md](design/MAKERS_AND_SYSTEMS.md).

The tools below read the library and never write to it. Replace `/path/to/library` with
your own storage folder.

## The proposal engine (one implementation behind the CLI and the API)

`curiarium/api/proposal_engine.py` is the only copy of the rules that answer "what
could this folder become": `measure()` walks a folder read-only, `propose()` ranks
the interpretations the facts support, `arrange_proposal()` returns the lines
describing what arranging one would cost (text only - it moves nothing), and
`validate()` scores the rules against the operator's labelled folders and returns
rows instead of printing them.
`curiarium/scripts/propose_import.py` is now argv plus rendering: it bootstraps
`sys.path` to `curiarium/api` and calls everything as `proposal_engine.X`.

That module is stdlib-only, and the constraint is load-bearing rather than tidy.
The operator's tight loop is a bare host python pointed at a live CephFS mount; a
`fastapi` or `sqlalchemy` import anywhere in the engine would make that loop need
the whole app environment to start, so
`curiarium/api/tests/test_proposal_engine.py` audits the engine's imports instead
of trusting a comment. The same module pins the split itself: it asserts the shim
and the test import the SAME module object (`sys.modules["proposal_engine"]`,
resolved to `curiarium/api/proposal_engine.py`) and that the shim defines no
`propose`, `measure` or `MODEL_EXTS` of its own. Copy the rules back into the
script and the suite reds on module identity, not on wording drift.

The two host-only proofs are the operator's, run against the real library:

```bash
python3 curiarium/scripts/propose_import.py --root /path/to/library --only Vault --only import/Stagetop
python3 curiarium/scripts/propose_import.py --root /path/to/library \
    --projects /tmp/project-keys.json \
    --labels curiarium/scripts/fixtures/proposal-labels.json --validate
```

`--projects` is a local export of the live project keys and is NOT committed: it
names the owner's whole library. The labelled fixtures ARE the regression gate -
they are the projects the owner confirmed by creating them, so a rule change that
would split a confirmed product or merge a confirmed collection fails the run.
[`curiarium/scripts/fixtures/README.md`](../curiarium/scripts/fixtures/README.md) describes
the fixture and its `expect` vocabulary. `curiarium/api/tests/test_proposal_engine.py`
replays six of those labels over synthetic trees, so a rule change cannot silently
start fragmenting a library on CI. The endorphin SHAPE is replayed in the image
too: `curiarium/api/tests/test_git_image.py` builds a synthetic checkout with the
matrix's own `new_repo`/`git` helpers and asserts `git-project` at `high` with a
note-free creatable row, because a git shape that only the host CLI can score is
a shape CI cannot defend. The real library's labels stay host-CLI-only: that
replay needs the mounted library, so it is unchanged.

### The suggestion queue's own harness

`curiarium/scripts/suggest_vocabulary.py` (`Mf-994l`) is the same tight loop for the
SUGGESTION half: it prints the queue `maker_vocabulary()` produces, one row per name,
with each row's evidence and the record's own sentence. It has two modes, and they
answer one question from two sides.

`--root PATH` is app-free — argparse plus `proposal_engine`, no FastAPI, no database —
so it needs nothing but the tree. It walks with `scan_levels()`, derives the project
scopes from the engine's own `placement_rows()` report, measures a live fact bag per
project for document evidence, and prints the queue. `--db` is the live read-only
half: it copies the source database into a temp directory through SQLite's own
`.backup()` (the source opened `mode=ro`, through `as_uri()` so a `#` or `?` in a path
cannot truncate the URI and open a writable file at the truncated path), points
`DB_URL` and `FILE_STORAGE` at the copy, and runs `vocabulary_service.suggest()`
against the COPY, so every write lands in the temp directory. It then proves the
source did not move by comparing a sha256 over the main database and its `-wal`
before and after — never the `-shm`, which SQLite maps and may touch on a read-only
open — prints `source unchanged: yes`, and exits 1 when it changed.

```bash
python3 curiarium/scripts/suggest_vocabulary.py --root /path/to/library --top 20
python3 curiarium/scripts/suggest_vocabulary.py --root /path/to/library --top 20 --facts-limit 500
python3 curiarium/scripts/suggest_vocabulary.py --db --source /srv/curiarium/app.db
python3 curiarium/scripts/suggest_vocabulary.py --db --source /srv/curiarium/app.db --rebuild
python3 curiarium/scripts/suggest_vocabulary.py --root /path/to/library --json --diff .plans/measurements/Mf-994l/suggestions-before.json
python3 curiarium/scripts/suggest_vocabulary.py --root /path/to/library --explain "Some Name"
```

`--json` writes `{source, count, rows[]}`, the same shape the owner's before-artefact
has, and `--diff PATH` compares a run with such an artefact and prints what APPEARED
and what DISAPPEARED, matched by name; it reads that file and never writes one.
`--explain NAME` dumps every stage for one name — the entries whose token runs yield
it, every run of those entries, why each run was refused, and its rank in the final
list — and it EXITS 0 whether the name is proposed or absent. That is deliberate: a
name that cannot be explained is the next invisible bug, and a non-zero exit would
turn the answer into a usage error. `--no-projects` passes `projects=None`, which
turns project-scope admission off and leaves the token gates running, because the two
switches are separate on purpose.

**The whole-name rule (`Mf-tysi`) is the queue's one departure from token windows.** An
entry admitted at `container` or `documented` tier is proposed under the WHOLE name
via `proposal_engine._evidence_canonical(name, final_tier, documents, run_canonical)`,
called at the end of `_suggested_entry()` once the tier is known: a container folder
keeps its own name (`.strip()`, surrounding whitespace only, never a token window),
and a documented entry whose matched `documents` hold a non-handle statement keeps that
statement's name whole (trailing parenthetical preserved; deterministic: trimmed name
casefold-equal to the entry name first, else first sorted by `(casefold, name)`). A
handle-only `documented` entry and the run-mined tiers (`tree`, `sibling`, `name`) keep
the run canonical, which may be a sub-run. When the whole name is chosen,
`key = _vendor_key(canonical)` and `display = canonical`; otherwise
key/display/canonical are unchanged. Because a whole name may carry a packaging word, `suggestion_refusal()`
reports `packaging-word` for a name the queue legitimately proposes: `suggest()`'s
withdrawal loop SKIPS any `suggested` row whose stored evidence has an entry with
`source` in `{"container", "documented"}` (legacy rows with no `source` and
document-only/handle-only rows are unchanged), and `--explain` prints a note beside a
refused `name-shape verdict` saying the verdict is about the TOKEN SHAPE only. The
upgrade caveat is the same one `suggest()` has always had: it is upsert-only, so old
shortened rows such as `Lord of` remain beside the new whole-named rows until
`vocabulary-rebuild` clears them. Acceptance fixtures live in
`test_placement_vocabulary.py`, `test_maker_signposts.py`,
`test_vocabulary_service.py` and `test_suggest_vocabulary_cli.py`.

**The drop-of rule (`Mf-qvn9`) is one queue-only post-pass over the FINISHED queue.**
`maker_vocabulary_resolve()` runs `proposal_engine._drop_known_names(suggestions,
library)` and `_drop_of(canonical, tier, known)` once, AFTER the `vocab_key` collapse
(so the record it reads is the one the operator would have been shown) and BEFORE
`_suggestion_order`: a `container`-tier suggestion whose whole-token compact name starts
with a name the vocabulary already knows is a release of that maker, so it is REMOVED
from `suggestions` and recorded in the additive fourth return key `drops` =
`{dropped canonical: maker display}`, sorted by `(maker casefold, maker, canonical
casefold, canonical)`. The predicate, exactly: the candidate string is the record's
`canonical` (what `_derive()` writes as the row's `name`); `tier` must be `container` (a
`documented`, `sibling`, `tree` or `name` record is a document's statement or a
placement verdict and is never dropped); `tokens = _vendor_key(canonical).split()`, at
least two; a match is the LONGEST `k` with `1 <= k <= len(tokens) - 1` and
`"".join(tokens[:k])` in the known compact set. Both sides fold with `_vendor_key` (one
space between words, no case) plus `_compact` (lowercase, non-alphanumerics removed) and
compare only at the candidate's whole-TOKEN boundaries — NOT `vocab_key`, which leet-folds
only tokens that contain a letter (`Wave5`→`waves`, `Bot1`→`botl`, `3D`→`ed`) so a
release number would become a name fragment, and which does not unify the ticket's folded
pair either (`vocab_key('CA 3D Studios')` = `ca ed studios` vs `vocab_key('CA3d Studios')`
= `caed studios`, while `_compact` reads `ca3dstudios` for both). NO separator is
enumerated: `_vendor_key` maps every run of non-alphanumerics (`' - '`, `-`, `_`, `:`,
`.`, `,`, `/`, brackets, whitespace) to ONE token boundary, so `'<Maker> - ...'`,
`'<Maker>: ...'`, `'<Maker> ...'` and `'<Maker>_...'` all match and the rule never looks
for a dash or for a year. Self-match is excluded STRUCTURALLY: `k < len(tokens)`, so
equality is never a match and a maker folder is still proposed as the container it is.
ONE pass is the fixpoint: if X is a drop of M then M's compact ends at a token boundary of
X, so any Y starting with X's whole token list already matches M at the same `k`. The
leet limitation is deliberate and pinned by a test: `_vendor_key` + `_compact` does NOT
equate `V3LLM00R Forge` with `Vellmoor Forge`, because the leet fold is not part of the
prefix authority (`_derive()`'s rejected-spelling filter keeps its own `vocab_key` fold
for its own question). The one-token authority trade is stated honestly: a confirmed
single-token maker name would suppress every container whose first token it is; no
authority name on the fixture is single-token.

**Authority is Oracle Option B: this run's proposals, the confirmed rows and the rejected
keys — never a stored suggestion.** (0) this run's own PRE-FILTER `suggestions`, every
tier, each record's `canonical` and its `spellings` — the only authority a bare walk has,
and what lets a drop see the parent the SAME run proposes; (1) `library.makers` keys and
displays (confirmed), plus `library.aliases` keys ONLY where the alias's OWNER value is a
key in `library.makers` (`vocabulary_service.load()` also files the aliases of
`suggested` rows into `library.aliases`, so the owner check is load-bearing and pinned by
a test); (2) `library.rejected` keys. Stored `suggested` rows confer NO prefix authority.
The accepted consequence is real: a suggested maker whose own folder is outside this run's
proposals no longer suppresses its drops, and a stale pre-6.46.0 shortened stored row (the
`Lord of the` shape) can never drop the whole-name container that replaces it — the
batch's one-pass rebuild clears the stale row and keeps or creates the whole name. TWO
DOORS, one predicate: `--db` passes `library = load(session)`, so its known set is
confirmed + confirmed-owned aliases + rejected + this run's proposals, while `--root`
passes NO library, so its known set is this run's proposals only; they can differ only
where the database holds a confirmed or rejected name the tree does not show.

**The rule cannot move a file, a stamp or a keyword.** `makers` and `candidates` are
byte-identical with and without the rule (built earlier in `maker_vocabulary_resolve()`
and never reread), `maker_vocabulary()` keeps its exact signature (no new keyword: the
authority already arrives through `library`), and `_suggested_entry()`,
`maker_vocabulary_groups()` and `_with_demonstrated_containers()` are unedited — note
that `_with_demonstrated_containers()` rebuilds a dict carrying only `makers`/`candidates`,
so no caller may assume the `drops` key there. NO new `SUGGESTION_GATES` code exists: the
omission is a post-pass, not a `suggestion_refusal` verdict, and no constant joins
`rule_set_tables()` or `placement_tables()`. `explain_suggestion()` gained the additive
key `drop_of` (the maker display a name is a drop of, else `None`), looked up in `drops`
by compact or folded spelling rather than exact canonical only, and the CLI `--explain`
prints one line for it — `    not proposed: it is a drop of <Maker> - a container whose
name starts with a maker the vocabulary already knows` — instead of claiming the name was
never admitted. `--explain` is still `--root` only (`--db` is a `parser.error`). No stamp
moves: `CURATOR_VERSION` 8, `PLACEMENT_VERSION` "6", `DOC_READER_VERSION` 2,
`RULE_SET_VERSION` "2", `RULE_SET_STAMP`, `PLACEMENT_RULE_SET_STAMP`, the
`CURATOR_SURFACE_PINS`/`DOC_READER_SURFACE_PINS`, `_revision_payload`/`maker_revision_number`/
`impact_rule_stamp` and `container_min_children` 5 are all unchanged; schema stays 24,
no migration. `vocabulary_service.py` changed DOCSTRINGS ONLY.

**The upgrade caveat, precisely.** The rule changes what is PROPOSED and nothing about
what is STORED, and it adds no deletion path: only stored drop-shaped rows whose stored
evidence `source` is `container` or `documented` are exempt from `suggest()`'s withdrawal
(the `Mf-tysi` exemption), so a plain suggest leaves them queued; `vocabulary-rebuild`
clears them in one pass while the parent maker is proposed. Legacy rows with no such
`source` are still withdrawn by the existing `Mf-994l` rules. Measured on the owner's
read-only fixture (`--db --source /tmp/fixture-owner.db`, sha256
`57ca5ff275b35fcb2e6e09ad293b151ce9f382516aaf1624f088b1d100745018` unchanged): queue
191 → 131 rows, container 183 → 123 (documented 3, tree 2, ancestor 2 legacy, sibling 1),
so 60 removed — 50 `CA 3D Studios - <date> - <product>` rows at k=3, 5 `Station Forge`
rows at k=2, plus `DM Stash - 01_2024 - Adventure Calls`, `Lost Hobbyist 2022-04`,
`Faldorn Hobgoblins (Adventurers)`, `Slathaai of House Mora (Presupported)` and
`Svartwood Trolls (Presupported)` — and 20 drop-shaped rows kept (the regex-drop-shaped
count is 77; 57 of those 77 plus 3 parenthetical-variant drops are the 60 removed, so 20
stay). Genuine containers keep their whole names: `Lord of the Print`, `Loot Studios`,
`Titan Forge`, `Cyber Forge`, `Arid Hills Gaming`, `Artisan Guild`. A second `suggest()`
on the fixture copy withdraws 0 and a `--db --rebuild` undo is byte-identical. The
red-before run on the unfixed tree is recorded in
`.plans/archive/plans-before-2026-12-23/batch-135/red-before-Mf-qvn9.log` (11 failed, 262 passed; the 11 RED tests are
`test_maker_signposts.py::test_a_drop_shaped_container_of_a_known_maker_is_removed_whatever_the_separator`,
`::test_a_container_starting_with_a_rejected_maker_is_suppressed_too`,
`::test_a_documented_container_survives_the_drop_pass_while_a_container_does_not`,
`::test_the_longest_known_prefix_wins_over_a_shorter_rejected_one`,
`test_placement_vocabulary.py::test_a_drop_shaped_container_is_not_proposed_while_the_makers_it_names_stay_whole`,
`test_vocabulary_service.py::test_a_confirmed_row_suppresses_the_drop_shaped_container`,
`::test_a_rejected_row_suppresses_the_drop_shaped_container`,
`::test_a_confirmed_rows_alias_suppresses_the_drop_shaped_container`,
`test_vocabulary_rebuild.py::test_suggest_leaves_a_stored_drop_row_and_rebuild_clears_it_while_the_parent_is_proposed`,
`test_suggest_vocabulary_cli.py::test_root_and_db_doors_agree_on_a_drop_of_a_known_container_and_explain_says_so`
and `test_placement_policy.py::test_the_suggestion_inputs_cannot_change_a_placement_decision`;
the guards that cannot red on HEAD because HEAD has no drop rule — a maker never
suppressing its own container, the leet limitation, a stored or suggested-row alias
conferring no authority, a stored suggested drop row surviving a second suggest, and the
stale shortened row conferring no authority — are labelled GREEN-BEFORE in that log).

**The container-tier name relaxation (`Mf-qfok`) reads a NAME SHAPE off a CONTAINER, and
nothing else.** `proposal_engine._container_name_shape(tokens)` is pure and takes
`suggestion_refusal()`'s OWN token list (`[A-Za-z0-9']+` runs with the apostrophes
stripped, so a second extraction can never answer a different question from the gate it
relaxes): `"single"` iff `len(tokens) == 1` and the token carries a letter; `"trailing"`
iff `len(tokens) >= 2`, `tokens[-1]` full-matches `\d{1,2}` and every earlier token
carries a letter; `None` for everything else — a pure-numeric single token, a three-digit
tail, two numeric tokens and an ordinary multi-token name. `suggestion_refusal(name,
signposts=None, *, tier=None)` is byte-identical to 6.47.0 at the default `tier=None`
(guarded by a test that also checks the signature); `tier="container"` skips exactly
three gates — `no-token-window` when the shape is `"single"`, `numeric-token` when it is
`"trailing"`, `no-vendor-prefix` whenever a shape was recognised — with every other gate
and the ORDER of all of them unchanged, no new `SUGGESTION_GATES` reason and no new named
constant. `_container_admitted()` is the `Mf-y6hs` folder-topology expression, UNCHANGED
and in ONE copy (`kind == "dir"`, `child_count >= container_floor`, not a `SITE_FOLDERS`
name, not the import area on the qualified path); `_container_scope(container_admitted,
tier, entry_path, project_roots)` is the ONE shared container-evidence predicate —
`container_admitted` and (`project_roots is None` or (`tier != "tree"` and not
`_inside_project(...)`)) — read by BOTH `_suggested_entry()` (the admission) and
`explain_suggestion()`'s tier-aware top-level refusal. `_suggested_entry()` hoists
`child_count`/`container_admitted`/`_project_tier()` above the run gate and, when no
token run survives while `container_scope` is true and
`suggestion_refusal(name, signposts, tier="container")` is `None`, synthesizes `best =
{"key": _vendor_key(name.strip()), "display": name.strip(), "position": "prefix"}` and
falls through the UNCHANGED documents/scope/`_evidence_canonical` path — so a container
beside a document still ends `documented` and is still explainable as container
evidence, and the whole-name rule proposes the folder's trimmed name. The floor is still
5 and the relaxation reaches no project root, no entry inside a project, no below-floor
folder, no site-named folder and not the import area. `gate_verdict()`/`gate_tally()` and
`suggest()`'s withdrawal pass keep the strict default: a run-mined or legacy single-token
stored row IS still withdrawn (`vocabulary_service.py` changed one comment only). The CLI
changed DOCSTRINGS, `--explain` help and ONE rendered line in stage (c) —
`      a container with no surviving run is admitted under its own name by the container
name gates (proposal_engine.suggestion_refusal(..., tier='container'))` — so an empty
`kept` list beside `admission container` no longer reads as a contradiction; no rule was
added to the harness. Queue-only isolation: `makers`, `candidates`, `groups` and
`placement_rows()` decision tuples are byte-identical with and without the container map,
`maker_vocabulary()`'s signature is unchanged, no constant joined `rule_set_tables()`,
`placement_tables()`, `curator_surface()` or `doc_reader_surface()`, and NO stamp, pin,
revision payload or schema moved (`CURATOR_VERSION` 8, `PLACEMENT_VERSION` "6",
`DOC_READER_VERSION` 2, `RULE_SET_VERSION` "2", `RULE_SET_STAMP`,
`PLACEMENT_RULE_SET_STAMP`, `CURATOR_SURFACE_PINS`, `DOC_READER_SURFACE_PINS`,
`_revision_payload`, `maker_revision_number`, `impact_rule_stamp`, schema 24, no
migration). Measured on a fresh read-only `.backup()` of the owner's fixture (source
sha256 `c37d20bb…` unchanged, artefacts under `.plans/measurements/`): stored queue
124 → 154 (+30, 0 removed; container 122 → 152, tree 2), post-drop 121 → 151, `drops`
ledger 67 unchanged, Artisan Guild row 55/0/0 unchanged, second `suggest()` withdraws 0;
all 30 new rows are named in `.plans/measurements/batch-136-fixture-summary-Mf-qfok.txt`.
Owner scorecard on the EMPTY-library run against the 21 confirmed rows (a confirmed row
is hidden from the stored queue by design, so recall is the rules' output with
`library=EMPTY_VOCABULARY`): 19 hits (the same 19, five manual adds included — four hits,
one miss), 2 named misses, 110 → 140 queue rows that are not confirmed (the operator's
queue, not noise), all 8 rejected rows absent from the stored queue. No sibling-folder
rule ships: `Mf-sxmi` stays deferred with its re-measurement (root-only 8 names / 5 new
product families, whole-prefix 1 hit / 0 new; all-levels 106 names / 83 extra / 2
suppressed / 81 after, whole-prefix 20 / 8 extra — all product lines). The red-before run
on the unfixed tree is `.plans/archive/plans-before-2026-12-23/batch-136/red-before-Mf-qfok.log` (11 failed, 0 passed; no
green-before guards — every new test has a red assertion on HEAD).

`--top N` bounds only what is PRINTED — the queue and the `--diff` lists — so the
document evidence is measured over every project scope and a documented maker cannot
vanish because someone asked for one screen of text. `--facts-limit N` is the only
bound on MEASUREMENT: it is off by default (0 measures every scope) and it warns on
stderr that document evidence beyond N scopes is not seen — but be honest about what it
buys: `placement_rows()` has already read every scope's documents before that loop
runs, so the limit only skips the second measurement and halves the document work at
best. The scopes it keeps are also the first N by ALPHABETICAL path, not by relevance,
so a big live-mount run is an A–Z sample of the tree. That is why the live-mount recipe
pairs `--top 20` with `--facts-limit 500`: it cuts the document work at best in half,
and the `--facts-limit` line says on stderr what it did not see.

`--rebuild` turns the `--db` mode into the whole-library re-derivation:
`python3 curiarium/scripts/suggest_vocabulary.py --db --source <PATH> --rebuild` runs
`vocabulary_service.rebuild()` against the temp copy and reports the counts, the
`by_tier` breakdown, 20 disappeared rows and 20 surviving rows, and the same sha256
proof that the source did not move. It requires `--db` (there is no tree-only rebuild,
because the rebuild replays cached queue rows), and its reconstruction has no project
rows and no cached fact bags, so its proposal set is a LOWER BOUND: with project-scope
admission off and no document evidence, it cannot see what a live pass would.

**The harness and the product must agree, and that is what makes it worth running.**
Both modes print the same row shape and both take their evidence from
`proposal_engine.suggestion_evidence()` — the one implementation `suggest()` writes
with, not a second copy in the script — so the `--diff` of a `--root` run and a `--db`
run over the same tree should be EMPTY in names, even though one walks a tree and the
other reads cached rows. A name that appears on one side only is the bug, not a
difference of opinion between two implementations.

Host development needs `bsdtar` (Debian/Ubuntu: `apt install libarchive-tools`) for
`.7z`/`.rar` fixtures and real-archive work. The `.7z` reader falls back to the
pip-installed `py7zr`, but `py7zr` can only LIST and read one member into memory:
it cannot stream an extract, so a py7zr-only host has no `.7z` door, records
`no-backend` for it and still boots and still declares the format. `bsdtar` is what
makes `.7z`/`.rar` EXTRACTABLE as well as readable, and `.rar` has no fallback at
all. A plain single-file `.gz` that is not a tar is refused as `unreadable` rather
than guessed at: it was never a container this library could unpack. The API image
ships `libarchive-tools` in its `base` stage, next to `git`, so the test stages see
it (`curiarium/api/tests/test_archive_readers_image.py`).

The engine's `MODEL_EXTS` used to be a DELIBERATE superset of the API's table: a
proposal may name a payload no importer accepts, which is what these proposals
are for. Since `Mf-4yp4` the app imports every suffix the engine counts, so the
engine's set and `library_scan.MODEL_SUFFIXES` are the same fifteen and the two
are both projections of `curiarium/api/extension_policy.py`. `check_model_table.py`
is still not pointed at `proposal_engine.MODEL_EXTS` - that script pins the
vocabulary, the generated web artifact and the absence of a second hand-written
copy - so the equality lives in the test
(`curiarium/api/tests/test_extension_vocabulary.py`). That sentence - a new format
is one row in `extension_policy.py` and nothing else - is true only for a format
whose DRIVER already exists. When no existing driver can open it - the archive
case - the row is the first of six things: a driver ID, an ORDERED backend list, a
row in `ARCHIVE_BACKEND_CAPABILITIES` saying whether each backend can `list` and
`stream`, an implementation behind `proposal_engine.open_archive` and
`open_archive_stream`, and the extract door's own backend, because every format
this host can read is not automatically one it can extract.
`docs/adr/0020-archive-drivers-and-backends.md` is the long form of that
recipe. `MODEL_EXTS` is
no longer where an engine-only suffix is expressed: `viewer`, `cover_preview`,
`thumb` and `inline` are the capability flags, and a suffix can be importable,
counted a model and drawable by none of them.

Since `Mf-1agz` the engine is also the ONLY thing that ranks the review queue:
`bundle_detect` is deleted, `bundle_service` asks `proposal_engine.propose()` about
every row (folder or archive) and serves its option list as `matches`, and the
invariant is pinned by `curiarium/api/tests/test_bundle_report_engine.py` - for
every synthetic row the report's recommendation must equal
`propose(...)[0].shape`, with `engine:<shape>` as every match's rule. Three things
about that seam are easy to break and are named here rather than found later: the
report passes `git_timeout=5.0` (it DOES probe git - the label corpus needs it -
but never unbounded), it passes `project_keys` in STORAGE-relative spelling,
because `Facts.rel` is storage-relative and an `add-to-project` reading is
impossible without them. The third is the fallback contract: when a `.git` is
present and the probe cannot run, `git_state` returns a dict carrying `git_error`
rather than `None`, `propose()` withholds both split shapes and recommends
`one-project` at `medium` with a note naming the cause, and `None` now means
exactly "not a repo" - the image ships `git`, so that path is the exception
rather than the normal case (`Mf-ky16`).

### Placement: where a project's folder should live

`proposal_engine.placement_rows()` (`Mf-dkny`, extended by `Mf-sfid`) answers the
owner's grouping question as a READ-ONLY dry run: a maker drop belongs under a
top-level MAKER folder, a download whose only provenance is one provider belongs
under that provider's SITE folder, and anything with no evidence belongs at the top
level. `placement()` renames nothing - `proposed` is the parent joined with the row's
own name byte for byte, so `moves == 0` exactly when the destination directory is the
one the row is already in - and the engine has no write path at all. The CLI flags
are `--placement`, with `--split KEY` naming a container whose children are projects
(default: the configured import area), `--import-area NAME` naming the configured
import area folder (one folder name at the library root, `""` disables the concept,
an invalid name exits 2; precedence flag > stored setting > shipped default
`import`), `--diff PATH` loading a previous artefact to report what
changed, and `--vocabulary PATH` loading THIS library's confirmed makers and systems
from a JSON file - because since `Mf-im8f` the engine ships no names of its own. Placement carries its OWN rule set (`PLACEMENT_RULE_SET_STAMP`) and
adds nothing to `rule_set_tables()`, so the detect stamp that the served
`/bundles/detect` reports does not move when a placement rule changes. The import
area is a per-library value, NOT a shipped rule table key: it is absent from
`placement_tables()` and `rule_set_tables()` (there is no `PLACEMENT_SPLIT_CONTAINERS`
key any more), so no folder name ships in a rule table.

**The `import-area` rule empties the import area (`Mf-snso`).** It is the eleventh
`PLACEMENT_RULES` entry, applied AFTER the ten evidence rules by
`proposal_engine._file_out_of_import()` for rows where
`_strictly_inside_import_area(rel, split)` holds (top component matched by
`curator_areas.area_key`; `""` disables it; outside rows unchanged): a confirmed
maker keeps `<maker>/<name>`, an unconfirmed maker or undecided directory row lifts
to the library top level (`kind="project"`, `rule="import-area"`) with the
confirm-maker note `confirm '<maker>' and re-run to file it under the maker`, no
evidence files top level (`top-level` unchanged), site folders are kept, and archive
rows are never made `kind="project"` or directory-moved. No auto-move: only the
confirmed `relocate` (or bundle-create's prepended move) moves bytes. The planner
(`operations_service._plan_relocate`) owns `_proposed_under_maker` (consent refused
only when the destination is UNDER the unconfirmed maker), the two intra-plan
refusals (nested source, duplicate/casefold-equal target, each naming both paths),
the out-of-import review sentence and step summary, and `unconfirmed[]` entries
carrying `disposition` (`refused` | `top-level`) and `note` sorted by path; the
engine owns `_file_out_of_import` and `_strictly_inside_import_area`. The move cap
is `MAX_RELOCATE_MOVES = 400` and no setting raises it - above the cap is a
plan-time 409 naming the count and the cap; the remedy is narrowing the scope or
`params.paths` as separate undoable operations (the owner fixture's 151 projects plan
157 moves, under 400 in one run).

A MAKER is a folder; a SYSTEM is catalogue metadata and is NEVER a folder. That
distinction is why a product line can never become a maker folder.

**The vocabulary is per-library DATA and it arrives as an ARGUMENT (`Mf-im8f`).**
Earlier revisions of this engine carried one operator's maker names and one system
name as module constants. For every other install those were meaningless and
invisible: a maker the code did not know could never be confirmed, and a maker it did
know was asserted without that operator's consent. The engine now knows how to LOOK
and never what is THERE:

* `proposal_engine.LibraryVocabulary(makers, aliases, rejected, systems,
  system_makers)` - folded key -> the operator's spelling. CONFIRMED names only, so a
  suggestion can never invent a folder; `rejected` is filtered at the SOURCE so a
  refused name cannot reappear in a suggestion, and since `Mf-qvn9` `makers` (with the
  aliases whose owner value is one of its keys) and `rejected` are also the queue's
  drop-prefix authority;
* `proposal_engine.PlacementTunables(min_siblings, creator_corroboration,
  dominance_threshold, maker_pdf_pages, container_min_children, import_area)` - the
  five numbers a library may move plus the per-library import area folder name. The
  first three decide WHERE a row goes (a re-decide),
  `maker_pdf_pages` decides what is READ (the peek axis), and the fifth,
  `container_min_children` (`curator.placement_container_min_children` in the
  settings, `CURATOR_PLACEMENT_CONTAINER_MIN_CHILDREN` in `config.py`, default 5,
  clamping at 2), is QUEUE-ONLY: it shapes the next suggest/rebuild queue (a folder
  with at least this many drops - immediate child folders holding a registered model
  or direct registered managed archives) and moves no stamp
  and no `revision()` - it is deliberately absent from `placement_tables()`,
  `rule_set_tables()`, `curator_surface()`, `doc_reader_surface()` and
  `_revision_payload()`, so the decide-time numbers stay at three. The SIXTH field,
  `import_area` (`Mf-10ov`), is a per-library value like the vocabulary (key
  `curator.import_area`, default `curator_areas.DEFAULT_IMPORT_AREA` = `import`,
  `""` off, NO env var), NOT a shipped rule: it is absent from `placement_tables()`,
  `rule_set_tables()`, `curator_surface()` and `doc_reader_surface()`, and PRESENT in
  `_revision_payload()` because it changes the walk and placement's evidence/pile
  treatment, so an edit to it moves `revision()`. Its literal, normalisation,
  validator and split-container helper live in the zero-import sibling
  `curiarium/api/curator_areas.py`;
* `proposal_engine.EMPTY_VOCABULARY` is a fresh install: no makers, no systems.

The rows live in `maker` and `system` (migration 22, seeded with NOTHING) and are
owned by `curiarium/api/vocabulary_service.py`: `load`, `revision`, `suggest`, and the
eight decisions `confirm`/`rename`/`merge`/`split`/`reject`/`add`/`add_list`/
`reject_pair`, each one an audited batch with a `before`/`after` per row so `undo` is
a replay (`add_list` is the bulk door beside `add`: many typed names in one paste,
one batch and one undo). The review queue is `GET /curator/vocabulary` (since
`Mf-hzk7` a PAGED SQL read of STORED impact numbers — `limit`/`offset`/`total`,
`order` in rank/impact/name — plus `.../impact`, the one-name preview computed from
CACHED facts, marked `hypothetical`, never handed to a pass) + `.../proposals` (pairs
of suggested names that look like one name, each a QUESTION with both spellings and
both witness counts) + the three mutating doors.

What stays in the engine, because it is generic LANGUAGE knowledge rather than a
library's contents: `MAKER_STOPWORDS` (packaging words like `Supported`, `Bonus Set`,
`Pack 1`, `Crew Base`), `SITE_FOLDERS` (the provider hosts), `SYSTEM_BANDS` (the
evidence ladder), `_MAKER_RANK` (the fixed strength of each claim kind),
`PROVIDER_HOSTS`, `_MENTION_ANCHOR`/`_MENTION_NOISE`/`_UNLISTED_GENERIC` (English
attribution phrasing and legal boilerplate) and `LICENCE_TABLE` (licence spellings).

The SIGNPOST lexicon is the newest member of that group and lives in its own
zero-import sibling, `curiarium/api/maker_signposts.py`: `forge`/`studios`/`works` are
English words about what companies are called, so the DEFAULTS belong in source, while
the words a particular library adds are that library's data (`curator.signpost_words`
and `curator.signpost_anti_words`, edited on the Curator settings screen). The module imports
nothing on purpose: `tests/test_proposal_engine.py` proves both halves - that the
lexicon imports nothing and that the engine's only app imports are `extension_policy`,
`curator_areas`, `maker_signposts`, `name_similarity` and `systems`. It ranks and annotates ONLY: `maker_vocabulary()`
emits a third accumulator, `suggestions`, beside `makers` and `candidates`, and
`placement()` never reads it. `suggest()` writes from the collapsed list and is
upsert-only, so a name it stops proposing keeps its `suggested` row until the operator
rejects it. Two things move that. Since `Mf-994l`, a stored `suggested` row whose name
the queue's gates refuse is withdrawn on a whole-library run only if every folder place
its evidence names is `_place_coverable` — not hidden and not deeper than the scan's
depth bound, so a shallow visible stale path IS coverable — reversibly, and never if a
system points at it or if the row has been decided. Document witnesses name a file and
handle witnesses an identity, not a place the scan visits. Since `Mf-zlfy` the
whole-library `vocabulary-rebuild` operation re-derives the queue under the current
rules AND the full admission rules, clearing `suggested` rows the rules no longer
propose and keeping every confirmed or rejected row untouched. Since `Mf-tysi`, a
`container` or `documented` suggestion takes its WHOLE folder or document name rather
than a token window, and the withdrawal SKIPS a row whose stored evidence has a
`container` or `documented` source because its whole name may carry a packaging word;
the run-mined tiers and handle-only documents keep the run canonical. Since `Mf-qvn9`
the same `library` argument is ALSO the queue's drop-prefix authority: one post-pass over
the finished `suggestions` map removes a `container`-tier suggestion whose whole-token
compact name starts with a name the vocabulary already knows — a confirmed maker, an
alias whose owner is a confirmed maker key, a rejected key, or a name this run itself
proposes — and records it in the additive `drops` ledger (`{dropped canonical: maker
display}`), from which `explain_suggestion()` answers `drop_of`. A stored `suggested` row
confers no prefix authority, so a suggestion can neither become a folder nor drop one.

The similarity arithmetic is the second zero-import sibling, `curiarium/api/name_similarity.py`:
Jaro-Winkler, token overlap, the structural prefix test and the blocked pair walk are
arithmetic and shape, not policy, so they live beside `maker_signposts` and import
nothing at all (proven mechanically in `tests/test_name_similarity.py`). The third is
`curiarium/api/curator_areas.py` (`Mf-10ov`), the ONE home of the shipped import-area
folder name and its normalisation: `DEFAULT_IMPORT_AREA = "import"`, `MAX_LENGTH = 255`,
`area_key` (strip + casefold; no punctuation folding), `validate_import_area(value,
reserved)` and `split_containers(area)`. It is pure data, imports nothing (an AST test
in `tests/test_proposal_engine.py` proves it, and it is in `ALLOWED_APP_MODULES`), and
is not a rule table: the configured area is a per-library value, so no folder name
ships in `placement_tables()`/`rule_set_tables()`. The engine owns
every RULE that reads it - which pairs are proposed, the part-word veto, the operator's
spelling - because a threshold is a decision about this application's names. And the
fold it compares is `vocab_key`, the SUGGESTION key, never `fold_name`: the leet fold
would collide `Bot 1` with `Bot L` inside every placement rule.

A confirmed name outranks the packaging filter: `_sibling_run` reads a confirmed key
as a run even when `maker_tokens` would refuse it (a maker whose name carries `the` or
`print`), because a name the operator confirmed is not a guess. Without that, the
queue would accept a decision the engine could not honour.

The evidence for a maker is ranked, strongest first: the folder the row already sits
in (`ancestor`), a document inside the row (`document`, including a provider HANDLE),
the row's own name spelling a declared maker (`name-declared`), a name run the
siblings corroborate (`name-token`), a creator (`creator`), and finally a system
default that FILLS A GAP and never places a folder. The cascade over that evidence is
an ORDERED table of ids - `PLACEMENT_RULES`, first match wins - and the order is part
of the decision, which is why it enters the stamp as a LIST: `casing-variant`,
`ambiguous-vendor`, `ancestor-maker`, `two-makers`, `document-maker`, `name-evidence`,
`creator`, `site`, `system-hold`, `top-level`. A system's DEFAULT maker
(`system_makers`) fills a gap only. The numeric labels the rules used to
carry (`1`, `2a`, `2b`, `2c`, `2d`, `2s`, `3`, `4`) COLLIDED - `2a` named both the
ancestor rule and the ambiguous-vendor guard, `2b` both the prefix rule and the
two-makers guard - and a cascade whose ids collide cannot be diffed or versioned
honestly. `two-makers` deliberately sits AFTER `ancestor-maker`: moving a
collaboration drop out of its own maker's folder because its name mentions two makers
would break the Artisan Guild proof row (55 rows, 0 moves), and the folder a row
already sits in is the stronger fact. `system-hold` comes after the evidence rules
for the mirror-image reason: a document that names a maker lifts a DragonLock row out
of the holding pattern.

A NAME is a token run at ANY offset - prefix, middle or suffix. `23_Fates End -
Centuar` keeps its maker in the MIDDLE and a prefix-only reader missed the whole live
Fates End family. A run is a witness only as DISTINCT DROPS: a drop that arrived as a
folder AND its own `.zip`/`.7z` is one drop, so the twin archive beside its extracted
folder is counted as `twins_ignored` rather than as a second sibling. Mining is hard
on purpose (risk list): a run that is not declared must also be DOCUMENTED - named by
a document inside the row's archives - and must reach `PLACEMENT_MIN_SIBLINGS` (3)
distinct drops at ONE position class before it may name a folder. An unlisted studio
that a document attributes and that the tree demonstrates that way is promoted to a
`mined` maker and MAY name a folder; an unlisted name with no such run is reported in
`unlisted_makers` and names nothing. Every run a level demonstrated but that failed
promotion lives in `candidates`, which no rule ever reads, because promoting on the
sibling count alone is how `Orkaz Boss Rider` (3 siblings, no maker) becomes a
top-level folder.

Archive work is TWO mechanisms, deliberately separate. The CONTENT CENSUS is cheap
and total: it opens every archive at the row's or container's own level through
`open_archive()` and reads the MEMBER LISTING only - no member is decompressed,
nothing is parsed - so the report can say what a container actually holds. The
backend is whatever this host has for the format, so `.zip` is read from its
central directory, `.tar`/`.tgz`/`.gz` through `tarfile`, and `.7z`/`.rar` through
`bsdtar` (with the pip-installed `py7zr` as the `.7z` fallback). A host with no
reader for a format records `no-backend` per archive with its count, so a container
whose `models` is 0 can print the reason right beside the zero: a measurement gap
must never read as measured emptiness. `format-unread` survives in the recorded
vocabulary and is no longer produced. The census must NOT feed `facts.models` or the
detect stamp. The RECORDED DOCUMENT HARVEST is expensive and lazy: one level only,
filename-ranked (`instr`/`readme`/`licen`/`manual` first, then PDFs, then short
names), at most 12 documents per row and 24 candidates per archive, 48 pages per PDF
(`PLACEMENT_MAKER_PDF_PAGES`, INDEPENDENT of and not alongside `PDF_MAX_PAGES == 4`),
16 MiB per member in memory and a member up to 64 MiB spilled to the curator's
scratch directory instead of held whole (`Mf-s1e4`). Every member read is recorded
with what it cost, and a skipped member says why. The measured yield of a `.7z` is
zero and the live `.7z` containers are already `ancestor-maker` with 0 moves, which
is why that format was reported and never opened before `Mf-s1e4` gave it a reader.

The policy is TWO PASSES. Pass 1 walks once, builds one vocabulary, measures every
row and decides with NO archive evidence. Pass 2 harvests only the rows that landed
on `site`, `top-level` or `system-hold` AND own an archive; rows already placed by an
ancestor, a document, a name or a creator pay NOTHING for evidence they do not need.
The makers those documents named become `documented`, the vocabulary is rebuilt with
it, and every row is re-decided when that changes anything (or only the harvested
rows when it does not). One cache dict per run, keyed
`(absolute path, size, mtime_ns)`, is the same dict `measure()` was handed through
`facts.archive_cache`, so "one cache per placement run" is a fact about the seam
rather than a promise, and a second peek is a hit that re-decides without re-reading.

The report is a ROW-LEVEL artefact: `snapshot` (`taken_at`, `root`, the live-mount
caveat), `versions`, `row_source` (`directories_scanned`/`entries_seen`), the two rule
sets, `makers` (with `vendors` kept as an alias for one release), `systems`,
`candidates`, `unlisted_makers`, `system_unresolved`, `archive_reads`, `handle_claims`
and one row per project carrying its own evidence sentence, `decision_pass`, `content`
census, `documents` and `harvest` record. A summary count cannot show that one maker
needs 0 moves for 55 drops while another's drops each need one. `--diff PATH` loads a
previous artefact and reports the three INDEPENDENT deltas per row - destination, rule
and evidence - plus added and removed rows, and its header repeats both runs'
`taken_at`, `root`, `row_source`, `versions` and stamps. Two runs over a LIVE mount
are two observations, not a frozen snapshot: a difference can be the library changing,
which is exactly why the header states it and why the legacy rule ids are printed as
an OLD -> NEW map - a rule change in the body means a DIFFERENT DECISION, not a
renamed id. Artefacts are LOCAL files under `.plans/` (gitignored), so a row-level
report naming the owner's library is never committed.

`CURATOR_VERSION` and `DOC_READER_VERSION` are two small integers, and the bump policy
has THREE columns: a change to a DECISION (a rule, a threshold, a scoring weight, the
option set, the ordering) bumps `CURATOR_VERSION`; a change to WHAT IS READ (which
document kinds, PDF text extraction, the `info.json`/HTML card keys, any cap that
changes what is read) bumps `DOC_READER_VERSION`; a change to HOW A FACT IS DERIVED
(`measure()`, twin verification, dominance, provenance classification, a new fact
field) bumps `CURATOR_VERSION` because the decisions read that fact, and ALSO
`DOC_READER_VERSION` when what is read moved with it. An app release that touches no
rule bumps neither. FIVE CACHE TRIGGERS, with dominance made explicit: a cached result
is valid under `{path fingerprint, DOC_READER_VERSION, CURATOR_VERSION,
RULE_SET_STAMP, VOCAB_REVISION, SYSTEM_VOCAB_REVISION}` (plus the walk's
`max_entries`), and the most severe move decides what is redone - a path fingerprint
or a reader move means re-peek + re-decide (the bytes, or what would be extracted from
them, changed), a curator, rule-set or MAKER-vocabulary move means re-decide only
(the cached facts are still true, so a re-decision never re-reads a 160 GB `.7z`), a
SYSTEM-vocabulary move re-reads local documents and still peeks zero archives, and a
`max_entries` move re-measures while reusing the peeks. `VOCAB_REVISION` is real since
`Mf-im8f`: `vocabulary_service.revision()` is a sha256 over every decision-affecting
row PLUS the three decide-time tunables AND the import area (`Mf-10ov`), which is a
per-library decision input, NOT queue-only; `curator_cache.vocab_revision()` memoises it
and every vocabulary/tunables writer invalidates the memo, and the tests prove
`archives_opened == 0` and `bytes_read == 0` after a bump. The page cap still rides the
PEEK axis instead, so raising it cannot silently do nothing, and the container drops
floor `container_min_children` is still queue-only and absent from
`_revision_payload()`. A reader-cap edit moves
`PLACEMENT_RULE_SET_STAMP` and `DOC_READER_VERSION` and not `CURATOR_VERSION`, which
is the safe direction: a moved stamp can force more recomputation, never less.

**A stored impact number is its own cache, with its own four stamps (`Mf-hzk7`).** The
`maker` and `system` rows carry what confirming the name would move
(`impact_rows`/`impact_moves`/`impact_bytes`), when it was measured (`impact_as_of`,
NULL = never) and the four stamps it was measured under, all appended by migration 23:
`impact_vocab_revision` (the maker revision, the three decide-time tunables AND the
per-library import area folded in),
`impact_system_vocab_revision` (a SEPARATE key, because `load()` builds the alias map,
the rejected set and `system_makers` from BOTH tables; its payload folds the same
three tunables and import area), `impact_rule_stamp`
(`f"{CURATOR_VERSION}:{PLACEMENT_RULE_SET_STAMP}"`) and `impact_facts_fingerprint`
(a sha256 over the sorted `(path, decision_digest)` pairs of every `curator_measure`
row carrying a decision). The reader never repairs one: a mismatch serves the last
number with its `computed_at` and `stale`, and `tests/test_z_vocabulary_scale.py` is
that rule made executable — it replaces `impact`/`impact_map`/`prepare_impact`/
`_impact_reference` with functions that raise, pages the queue anyway, then moves a
stamp and watches `stale` flip with nothing computed.

NO writer recomputes anything itself. The refresh is ONE `vocabulary-impact` operation
— contribute level, no undo, one step, an integer `cursor` into the work list and a
`retry_depth` the planner refuses above 1 — submitted by the suggestion run's own step
body (`_vocabulary_suggest`), by the `vocabulary-rebuild` step body on a committed
batch, by the manual `POST /curator/vocabulary/suggest` route,
and by every decision and undo (`_refresh_impact` in `routers/curator.py`). When an
invocation stops on its budget, or finds the stamps moved while it worked,
`_curator_after_finish` submits the next cursor (or the single retry) exactly the way
the measure -> suggest chain already does. The step body builds the batch ONCE per
invocation — levels, baseline decisions, pair index — then processes chunks of 25 rows,
committing each and yielding the interpreter between them so `/health` is still
scheduled; every row is stamped with the era captured at the start, so a vocabulary or
facts move DURING a run is detected and retried once rather than half-applied. A writer
that moves the vocabulary therefore does NOT re-measure anything and does not block:
it commits its own rows and asks for the run.

**Who may supersede whom is one rule, in `supersede_after`.** Only the nine workflows
with an undo leg (`create-project`, `split-and-create`, `relocate`, `adopt`,
`extract-and-create`, `extract`, `import-link`, `import-zip`, `enrich`) supersede
another operation's undo over overlapping paths; a vocabulary rebuild supersedes only
older vocabulary rebuilds, and `vocabulary-suggest`, `vocabulary-impact`,
`curator-measure`, `library-scan`, `regenerate-thumbs` and `mount-import` supersede
nothing. No non-vocabulary operation ever supersedes a rebuild, so the chained
`vocabulary-impact` (and `curator-measure`) a rebuild submits never retires the
operator's other undos.

`RULE_SET_STAMP` is, and remains, an INCOMPLETE digest of the detect decision surface
- it is NOT "the tables half of `CURATOR_VERSION`", because `rule_set_tables()` also
holds the reader caps (`DOC_EXTS`, `PDF_MAX_PAGES`, `DOCS_MAX_PER_FOLDER`,
`TEXT_MAX_BYTES`...), so it straddles both halves. Neither version is in any
API-served payload: not in `rule_set()`, which keeps exactly `{version, stamp}`, not
in `rule_set_tables()`, not in any `Bundle*Out`. They live in the artefact's `versions`
block and in the CLI header (`computed by Curator N / reader M`), so a report can say
which engine decided it and a cache row can carry all of them.

Those rows live in the measurement cache (`curiarium/api/curator_cache.py`,
migration 20) and are written by the pass (`curiarium/api/curator_pass.py`), never by
the report. `GET /bundles/detect` reads `curator_measure` and calls the engine zero
times; the pass is the `curator-measure` operations workflow, budgeted and resumable,
and `POST /curator/measure` is a scoped Refresh. A scope no pass has covered renders
as NOT MEASURED with a banner, never as an empty library; the read door never walks,
and the suite's mutation guard proves it still answers with `measure()` disabled.

```bash
.venv/bin/python curiarium/scripts/propose_import.py --root /path/to/library --placement --split import --json > .plans/measurements/Mf-sfid/placement-$(git rev-parse --short HEAD).json
.venv/bin/python curiarium/scripts/propose_import.py --root /path/to/library --placement --split import --diff .plans/measurements/Mf-dkny/placement-4efb2a1.json
```

The second command reads the earlier artefact and writes nothing: it prints the
header (both `taken_at`s, both stamps, both engine versions, the OLD -> NEW rule-id
map) and then `added rows`, `removed rows`, `destination changed`, `rule changed` and
`evidence changed`, each with `(none)` when it is empty.

### Systems: the catalogue half of a project's identity

A MAKER, a SYSTEM and a TAG are three different questions with three different
lifetimes, and keeping them apart is the whole point of `Mf-e2ro`. The MAKER is
`Project.creator`: who ships it, and literally the folder the row lives under on
disk (`Fat Dragon Games`, `Artisan Guild`). One value, chosen by the operator,
and it does not usually change - it is what the library is organised by. The
SYSTEM is `Project.systems_json` (migration 019): what the contents are
COMPATIBLE with, as CATALOGUE metadata - the lines THIS LIBRARY confirmed, in its
`system` table. It is MULTI-VALUED because it is a claim about compatibility and
not about an owner, and it can be added to without touching who made the files.
The TAG is `tags_json`: the operator's own free-form shorthand ("dungeon",
"resin"), a person's vocabulary with no table behind it. One system shipped by two
makers is the case that proves the need: the only way to say both with tags was an
invented `<system>:<maker>` convention that nothing could fold, count or validate.

The storage is `project.systems_json`, `TEXT NOT NULL DEFAULT '[]'`
(`migrations.py:965`, `models.py:152`), and it is deliberately NOT a key in
`metadata_json`: that column documents itself as the print-settings object and
carries the `_bundle` marker, so a multi-valued catalogue claim stored beside it
would give one JSON blob two vocabularies and two sets of rules. `'[]'` rather
than NULL because a pre-019 row is a project with no system claimed, and an
empty array spells that sentence once, so no reader branches on NULL versus
empty. `curiarium/api/systems.py` is pure MECHANISM now: `tidy`,
`canonicalise_systems(values, *, aliases=None)` and the two JSON helpers. It carries
NO vocabulary - since `Mf-im8f` the alias map is an ARGUMENT, built by
`vocabulary_service.load(session).system_terms()` from the operator's confirmed rows,
and a fresh install folds nothing. It is imported by the write path
(`project_service.py`), the read path (`presenters.py`) and the review door
(`routers/projects.py`). It still imports nothing but the stdlib (`json`, and
`Mapping`/`Optional` from `typing`), which is why the read-only engine can import it,
and `tests/test_system_names.py` proves that import list mechanically rather than
trusting this sentence.

Canonicalisation happens on the WRITE path and only there. `systems_to_json`
calls `canonicalise_systems`: fold over DECLARED aliases only, case-insensitive,
dedupe case-insensitively keeping the first occurrence, order preserved, and an
UNKNOWN name kept exactly as typed (trimmed and single-spaced) so a homebrew
system can never be merged into a declared one or mangled into a name it might
not be. The READ path, `systems_from_json`, never rewrites: it returns the
stored spelling verbatim, and a malformed or non-list column reads as `[]`
rather than a 500 - a reader of a project is not taken down by a row something
else wrote. `GET /systems` (`routers/projects.py:53`, `SystemsOut`) serves that
table as `{canonical, aliases}` so the edit dialog's suggestions cannot drift
from the writer's fold; there is deliberately no "systems in this library"
route, because `GET /projects` already carries every project's `systems` and a
second query would only be able to disagree with it.

The Curator PROPOSES a system and never invents one. `Facts.systems`
(`proposal_engine.py:668`) is filled only from the declared canonical names and
aliases, matched WHOLE-TOKEN (a split into alphanumeric runs, so `DragonLocked`
and `OpenForgery` name nothing) in evidence the walk already had: the text the
reader already extracts from PDF pages, text documents, JSON and HTML, the
document names, the candidate's own directory name, and the ENTRY names the walk
already listed. Nothing new is opened. The ranking is a confidence ladder, not a
vote, in three tiers: a document's text or NAME is `high`; the candidate FOLDER's
own name is `medium`, so a PDF that says `OpenForge` beats a directory called
`DragonLock`; and an ENTRY name is `low` - a file or subdirectory inside the
folder, or an archive's OWN filename - mined from the listing the walk already
took, so nothing is opened and no member is read. That lowest band is what makes
`Arvalon 8/Modular Building Columns` (32 × `Dragon Lock Col_01_B1.stl`, and no
document) and an `EC3D/OpenForge - …zip` archive row propose at all. Only the top
band PRESENT counts, and a tie at that band between two DIFFERENT systems
proposes NOTHING and is recorded in `Facts.systems_unresolved` for the artefact
and the CLI only - it is NOT on the wire, because a reviewer cannot act on "the
documents disagree" any better than on silence. The approval write rides the
create-project step as its own `BundleCreateItem.systems` field, never a
`metadata` key (that map is the five scalar provenance strings and refuses
anything else): guided writes exactly what was accepted, `auto` writes only the
`high`-confidence evidence (so a name-only claim is always a suggestion), and an
untouched row writes nothing at all. The value lands in the same commit as the
project row, which is what makes undo remove both.

The version answer is the bump policy's own column numbering, applied. A NEW
FACT FIELD is the third column - a change to how a fact is DERIVED, which the
decisions read - so `CURATOR_VERSION` moved 1 -> 2: the review now proposes
something it did not propose before. The fix-forward moved it again, 2 -> 3, on
the same column but for a slightly different reason: it adds no new FIELD - the
field already existed - it adds a new TIER of evidence, which changes what the
review PROPOSES just the same, and `SYSTEM_BANDS` (the evidence ladder itself)
enters the curator surface.
`DOC_READER_VERSION` stayed 1 both times because nothing about WHAT IS READ
changed - no document kind, no page cap, no extractor, no size or character cap -
since the systems evidence is mined out of text the reader was already extracting
(the page loop in `_pdf_suggestions`, the buffer `_read_text_suggestions` already
holds, the names the walk already listed), and the entry names come from a
directory listing the walk had already taken, so a reader bump would re-peek every
archive for an unchanged answer.
`CURATOR_SURFACE_PINS` (`proposal_engine.py:3563`) now holds eight entries, keys
contiguous `1`..`8`, each published surface kept and never rewritten: `1` with the
old digest, `2` with the v2 surface
`946825d0cb17301c0e6dcaadba59cec4088de42a3649359caadc75f4d948036c` (unchanged: a
published surface is never rewritten), `3` with
`d189c169ac80a672306516ce14aac1a24245aa09afc865f340add42775b2203a`, `4` and `5` their
historical digests, `6` the `Mf-1ifv` surface (`880130ce...`), `7` the `Mf-10ov`
surface `b749b21ae21da6cb0665f51b2275d60e384f7b74cc4d94c6af45e47f3b6e4939`, and `8`
the `Mf-snso` surface
`92ba1cdf1878682d472aa3a18931b01d589cc900d4641eb65b3de5dea69cb666`; contiguity
is the guard: a moved surface with an unbumped version is red, and a bump with
no new pin is red too, so the only green fix is the bump.
`curator_surface()` carries `SYSTEM_BANDS` - the evidence ladder - and nothing
else from the catalogue: the catalogue's three tables left this surface (and the
module) at `Mf-im8f`, because a library's systems are its ROWS now and a surface
cannot pin one operator's data. Reordering the ladder still moves the digest and
needs a version; confirming or rejecting a system does not, because that is a
`VOCAB_REVISION` change (a re-decide) rather than a rules change. `CURATOR_VERSION`
is 8 and `PLACEMENT_VERSION` is 6, each with a pin under its new version - the
only green fix a moved surface has. `Mf-10ov` moved `CURATOR_VERSION` 6 -> 7 and
`PLACEMENT_VERSION` 4 -> 5 because the hardcoded split-container name left
`placement_tables()` (`PLACEMENT_SPLIT_CONTAINERS` deleted; the import area is
per-library, not a shipped rule). `Mf-snso` is why both moved again:
`PLACEMENT_RULES` gained the `import-area` rule (`CURATOR_VERSION` 7 -> 8,
`PLACEMENT_VERSION` 5 -> 6), which moved `PLACEMENT_RULE_SET_STAMP` to
`bec11a3f8a3c7b990b70214b604f6204e0479be5cc6579caf17971e8ee6b5f58` (previously
`66516da19dab675bf81d4fe7e1deeefac07ba4ece1b437e4e59eb091ef45b915`); `RULE_SET_STAMP`,
`RULE_SET_VERSION` "2", `DOC_READER_VERSION` 2 and the signpost stamps were
untouched because the detect rules and reader caps did not move, and
`curator.import_area` was already in both revision payloads from `Mf-10ov`. `Mf-qfok` moved
none of these literals: the container-tier name relaxation is queue-only, so
`CURATOR_VERSION` 8, `PLACEMENT_VERSION` 6, `RULE_SET_VERSION` "2", `DOC_READER_VERSION`
2, both rule-set stamps and both pin sets are unchanged and no new pin was added.

**A change to a CODE path moves no table, so it has to move BOTH numbers.** The
stamps above are built out of tables: `placement_rule_set_stamp()` hashes
`placement_tables()`, and `impact_rule_stamp` is
`f"{CURATOR_VERSION}:{PLACEMENT_RULE_SET_STAMP}"`. A fix inside `placement()` itself
therefore moves neither digest on its own - which is fine for a comment and wrong for
a decision, because stored `impact_rows`/`impact_moves` would keep being served with
`stale: false` while describing a decision the engine no longer makes. `Mf-1ifv` is
the worked example: the `ancestor-maker` branch stopped proposing a folder for an
unpromoted container, `PLACEMENT_VERSION` went 3 -> 4 (it is a key of the placement
tables, so the stamp and the curator digest both moved) and `CURATOR_VERSION` went
5 -> 6 (a changed decision, and the half of the era stamp a table digest cannot
carry). The rule to carry forward: if a fix changes what a row WOULD decide and no
constant moved, bump `PLACEMENT_VERSION` and `CURATOR_VERSION` together and add the
curator pin; a stored number measured under the old branch must read `rules-changed`
at read time, and a test should make a pre-fix era stamp read exactly that.

