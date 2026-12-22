# Changelog

Notable changes to Curiarium. The product version lives in `curiarium/api/version.py`
and its mirrors are checked by `make verify-version`, so this file is a record rather
than a source of truth.

## [6.49.0] — 2026-12-23

**Before you upgrade:** the API now refuses to start if `AUTH_PASSWORD` is one of the
example passwords from this project's own files, including `password`. Choose another one
first.

- **Makers & Systems stops suggesting things from inside a maker you have confirmed.** They
  are that maker's releases. Run **Rebuild suggestions** once to clear the old ones.
- **A subfolder you leave out of a new project comes back to Review** (`Mf-cmff`) the next time
  the Curator runs, and can become a project of its own.
- A finished library scan no longer offers an Undo that always failed (`Mf-lgfm`).
- An administrator's password must be at least 12 characters, not a common one, and not
  contain the username (`Mf-mvwf`). Existing passwords keep working. A weak `AUTH_PASSWORD`
  is reported in the startup log.
- **An import that stores nothing now fails**, says what it refused, and leaves no empty
  project (`Mf-u0p6`). The finished message counts what was stored.
- A link to a model page no longer takes a picture on that page as the model. A link straight
  to a picture still imports it.
- **One documentation folder.** `curiarium/docs/` has moved into `docs/`. New pages cover the
  project's direction, the architecture, and backup and restore. Papers from before the fork
  were removed; they are in git history.
- The guides no longer tell you to delete `AUTH_PASSWORD`, which could stop the API starting.
- The command-line tools need `--root` or `CURIARIUM_STORAGE`; they no longer guess a path.
- API tests run in parallel, in about a minute.

## [6.48.0] — 2026-12-19

`Mf-qfok` — **a `container` of drops is a maker whatever its name spells: the queue's
name gates are relaxed for CONTAINER-TIER evidence only, and only for two name shapes.**

**Root cause.** The coverage scan of the owner's live library (2026-12-18, read-only)
found the queue refusing names that are makers: `BigMrTong` is a one-token maker name
refused by `no-token-window`, and five folders were refused by `numeric-token` for a
trailing digit (a real maker folder of 112 drops among them). A folder holding the
floor's five drops is a maker whatever its token count; the gates that were built to stop
a PRODUCT being called a maker were also stopping a CONTAINER being called one.

**The rule.** Two pure helpers in `proposal_engine`: `_container_name_shape(tokens)`
reads exactly two shapes off `suggestion_refusal()`'s own token extraction
(`[A-Za-z0-9']+` runs, apostrophes stripped) — `"single"` for ONE token carrying a
letter, and `"trailing"` for two or more tokens whose LAST is a one- or two-digit number
and whose earlier tokens all carry a letter; everything else is `None` (a pure-numeric
single token, a three-digit tail, two numeric tokens, an ordinary multi-token name).
`suggestion_refusal(name, signposts=None, *, tier=None)` gained the keyword-only `tier`:
the default is byte-identical to 6.47.0, and `tier="container"` skips exactly three gates
— `no-token-window` for `"single"`, `numeric-token` for `"trailing"`, and
`no-vendor-prefix` whenever a shape was recognised. No new `SUGGESTION_GATES` reason, no
new named constant, and `MAKER_STOPWORDS`, `MAKER_CATEGORY_TOKENS` and
`MAKER_NEGATIVE_SIGNPOSTS` are untouched. In `_suggested_entry()` the container facts are
hoisted above the run gate (`_container_admitted()` is the unchanged `Mf-y6hs`
folder-topology expression; `_container_scope()` is the ONE shared predicate —
`container_admitted` and (`project_roots is None` or (`tier != "tree"` and not
`_inside_project(...)`))), and when no token run survives but the entry is a container in
scope whose tier-aware refusal is `None`, a `best` is SYNTHESIZED from the folder's own
trimmed name and the entry walks the unchanged documents/scope/`_evidence_canonical`
path — so a container beside a document still ends `documented` and is still explained as
container evidence. `explain_suggestion()`'s top-level refusal is the same predicate's
tier-aware answer, and `--explain` prints one stage-(c) line explaining the synthesized
admission. The floor stays 5, and a project root, an entry inside a project, a
below-floor folder, a site-named folder and the configured import area get no relaxation.
`gate_verdict()`, `gate_tally()` and `suggest()`'s withdrawal pass keep the strict
default, so a run-mined single-token stored row is still withdrawn.

**Measured on a fresh read-only `.backup()` of the owner's fixture** (source sha256
`c37d20bb…` unchanged; artefacts `.plans/measurements/batch-136-fixture-after.json` and
`.plans/measurements/batch-136-fixture-summary-Mf-qfok.txt`, which names all 30 new
rows): the stored suggested queue goes **124 → 154** (+30, 0 removed; container 122 →
152, tree 2), post-drop 121 → 151, the `drops` ledger unchanged at 67, the Artisan Guild
row unchanged at 55 witnesses / 0 impact rows / 0 moves, and a second `suggest()`
withdraws nothing. All 30 new rows are single-token or short-trailing-number containers
with at least five drops; nested product/category rows (for example a generic noun
`Figure`, admitted explicitly as a queue row the operator can reject and never counted as
a real maker hit) are queue additions under the existing level-agnostic container rule.
Two named findings stay: a real maker refused by the `print` packaging-word stopword, and
a one-drop maker folder below the container floor. Owner scorecard on the empty-library
run against the 21 confirmed rows: 19 hits (the same 19, the five manual adds included —
four of them are hits, one is a miss), 2 named misses, 110 → 140 queue rows that are not
confirmed (the operator's queue, not noise), and all 8 rejected rows excluded. No
sibling-folder rule ships: the re-measurement (root-only 8 names / 5 new product
families; all-levels 106 names / 81 after the drop rule, all product lines) is recorded
on `Mf-sxmi`, which stays deferred. Queue-only: `makers`, `candidates`, `groups` and
every placement decision are byte-identical with and without the container map,
`maker_vocabulary()`'s signature is unchanged, no new constant reached
`rule_set_tables()`, `placement_tables()`, `curator_surface()` or `doc_reader_surface()`,
and no stamp, pin, revision payload or schema moved (`CURATOR_VERSION` 8,
`PLACEMENT_VERSION` "6", `DOC_READER_VERSION` 2, `RULE_SET_VERSION` "2", schema 24, no
migration).

## [6.47.0] — 2026-12-18

`Mf-qvn9` — **a `container`-tier suggestion whose name starts with a maker the
vocabulary already knows is a DROP of that maker and is no longer proposed.**

**Root cause.** `Mf-tysi` took a container's whole folder name, so a release folder that
is itself deep enough to be a container now arrives whole instead of collapsing to its
prefix: on the owner's fixture (measured on `/tmp/fixture-owner.db`, read-only copy)
**76 of the 183 container suggestions are drop-shaped** as the ticket counted them (a
`' - '` or a year in the name; the regex below scores 77 of 183) and most start with a
maker name that is already a suggestion or a confirmed row
— `CA 3D Studios - 2023-12 - Beast Samurai` (7) … 15+ like it, `Station Forge - 202211`
(34), `Station Forge - 202210` (31), `Dragonlock - Terrain & Minis` (49), `OMC- Portal
of Horrors` (31). Before `Mf-tysi` those collapsed to the prefix (`CA 3D Studios`,
`Station Forge`) or were cut; now the whole folder name is the suggestion, so a drop
folder that has >= 5 child drops itself is proposed as its own maker.

**The drop-of rule.** One QUEUE-ONLY POST-PASS in `proposal_engine.maker_vocabulary_resolve()`,
AFTER the `vocab_key` collapse and BEFORE `_suggestion_order`, over the FINISHED
`suggestions` map: helpers `_drop_known_names(suggestions, library)` and `_drop_of(canonical,
tier, known)` sit just above it. A matching record is REMOVED from `suggestions` and
recorded in the additive FOURTH return key `drops` = `{dropped canonical: maker
display}`, sorted deterministically by `(maker casefold, maker, canonical casefold,
canonical)`. **The predicate, exactly:** the candidate string is the record's
`canonical` (what `_derive()` writes as the row's `name`); `tier` must be `container`
(a `documented`, `sibling`, `tree` or `name` record is a document's statement or a
placement verdict and is never dropped); `tokens = _vendor_key(canonical).split()`, at
least two tokens; a match iff some `1 <= k <= len(tokens) - 1` has
`"".join(tokens[:k])` in the known compact set, and the LONGEST `k` wins. **Fold:**
`_vendor_key` (one space between words, no case) plus `_compact` (lowercase,
non-alphanumerics removed), compared only at the candidate's whole-TOKEN boundaries — and
NOT `vocab_key`, which leet-folds only tokens that contain a letter (`Wave5`→`waves`,
`Bot1`→`botl`, `3D`→`ed`), so a release number would become a name fragment, and which
does not unify the ticket's folded pair either (`vocab_key('CA 3D Studios')` =
`ca ed studios` vs `vocab_key('CA3d Studios')` = `caed studios`) while `_compact` unifies
both as `ca3dstudios`. **Separators:** none are enumerated — `_vendor_key` maps every run
of non-alphanumerics (`' - '`, `-`, `_`, `:`, `.`, `,`, `/`, brackets, whitespace) to ONE
token boundary, so `'<Maker> - ...'`, `'<Maker>: ...'`, `'<Maker> ...'` and `'<Maker>_...'`
all match, and the rule never looks for a dash or for a year. **Self-match is excluded
structurally:** `k < len(tokens)`, equality is never a match, so a maker folder is still
proposed as the container it is. **One pass is the fixpoint:** if X is a drop of M, M's
compact ends at a token boundary of X, so any Y starting with X's whole token list
already matches M at the same `k`. **Leet limitation, deliberate and pinned by a test:**
`_vendor_key` + `_compact` does NOT equate `V3LLM00R Forge` with `Vellmoor Forge`; the
leet fold is not part of the prefix authority (`_derive()`'s rejected-spelling filter
keeps its own `vocab_key` fold). **One-token authority trade, stated honestly:** a
confirmed single-token maker name would suppress every container whose first token it
is; no authority name on the fixture is single-token.

**Authority — Oracle Option B: this run's proposals, the confirmed rows and the rejected
keys; stored `suggested` rows confer NO prefix authority.** Three sources, in precedence
order: (0) this run's own PRE-FILTER `suggestions` (every tier: each record's `canonical`
and its `spellings`); (1) `library.makers` keys and displays (CONFIRMED), plus
`library.aliases` keys ONLY where the alias's owner value is a key in `library.makers`
(`vocabulary_service.load()` also stores the aliases of `suggested` rows into
`library.aliases`, so the owner check is load-bearing and pinned by a test); (2)
`library.rejected` keys. Accepted consequence: a suggested maker whose own folder is
outside this run's proposals no longer suppresses its drops, and a stale pre-6.46.0
shortened stored row (the `Lord of the` shape) can never drop the whole-name container
that replaces it — the batch's one-pass rebuild clears the stale row and keeps/creates
the whole name. **Two doors, one predicate:** `--db` passes `library = load(session)`, so
its known set is confirmed + confirmed-owned aliases + rejected + this run's proposals;
`--root` passes NO library, so its known set is this run's proposals only; they can
differ only where the database holds a confirmed or rejected name the tree does not
show. `vocabulary_service.py` changed DOCSTRINGS ONLY.

**The rule is queue-only and cannot move a file.** `makers` and `candidates` are
byte-identical with and without it; `maker_vocabulary()` keeps its exact signature (no
new keyword — the authority already arrives through `library`); `_suggested_entry()`,
`maker_vocabulary_groups()` and `_with_demonstrated_containers()` are unedited (note:
`_with_demonstrated_containers()` rebuilds a dict carrying only `makers`/`candidates`, so
no caller may assume the 4th key there); NO new `SUGGESTION_GATES` code exists (the
omission is a post-pass, not a `suggestion_refusal` verdict) and no new constant joins
`rule_set_tables()`/`placement_tables()`.

**The ledger, and `--explain`.** `explain_suggestion()` gained the additive key `drop_of`
(the maker display a name is a drop of, else `None`), looked up in `drops` by
compact/folded spelling rather than exact canonical only, and the CLI `--explain` prints
one honest line — `    not proposed: it is a drop of <Maker> - a container whose name
starts with a maker the vocabulary already knows` — instead of claiming the name was
never admitted. `--explain` is still `--root` only (`--db` is a `parser.error`,
unchanged).

**Acceptance tests (red-before recorded in `.plans/batch-135/red-before-Mf-qvn9.log`:
11 failed, 262 passed).** RED tests: `test_maker_signposts.py::test_a_drop_shaped_container_of_a_known_maker_is_removed_whatever_the_separator`,
`::test_a_container_starting_with_a_rejected_maker_is_suppressed_too`,
`::test_a_documented_container_survives_the_drop_pass_while_a_container_does_not`,
`::test_the_longest_known_prefix_wins_over_a_shorter_rejected_one`;
`test_placement_vocabulary.py::test_a_drop_shaped_container_is_not_proposed_while_the_makers_it_names_stay_whole`;
`test_vocabulary_service.py::test_a_confirmed_row_suppresses_the_drop_shaped_container`,
`::test_a_rejected_row_suppresses_the_drop_shaped_container`,
`::test_a_confirmed_rows_alias_suppresses_the_drop_shaped_container`;
`test_vocabulary_rebuild.py::test_suggest_leaves_a_stored_drop_row_and_rebuild_clears_it_while_the_parent_is_proposed`;
`test_suggest_vocabulary_cli.py::test_root_and_db_doors_agree_on_a_drop_of_a_known_container_and_explain_says_so`;
`test_placement_policy.py::test_the_suggestion_inputs_cannot_change_a_placement_decision`
(extended). GREEN-BEFORE guards — labelled honestly, they cannot red on HEAD because HEAD
has no drop rule: `test_maker_signposts.py::test_a_maker_never_suppresses_its_own_container_name`
and `::test_the_leet_spelling_is_not_part_of_the_prefix_authority`;
`test_vocabulary_service.py::test_a_stored_suggested_row_confers_no_prefix_authority`,
`::test_a_suggested_rows_alias_confers_no_prefix_authority`,
`::test_a_stored_suggested_drop_row_survives_a_second_suggest`;
`test_vocabulary_rebuild.py::test_a_stale_shortened_row_confers_no_authority_and_the_whole_name_is_proposed`.

**Fixture measurements on the owner's read-only database** (`--db --source
/tmp/fixture-owner.db`, source sha256
`57ca5ff275b35fcb2e6e09ad293b151ce9f382516aaf1624f088b1d100745018` unchanged before and
after): queue **191 → 131** rows; container **183 → 123** (documented 3, tree 2, ancestor
2 legacy, sibling 1) — inside the owner's 100-200 band and above 100. **60 removed:** 50
`CA 3D Studios - <date> - <product>` rows at k=3 (e.g. `CA 3D Studios - 2023-12 - Beast
Samurai`, dropped as a release of `CA3d Studios` — one compact spelling, `ca3dstudios`),
5 `Station Forge` rows at k=2 (`Station Forge - 202209` … `- 202301`), plus
`DM Stash - 01_2024 - Adventure Calls`, `Lost Hobbyist 2022-04`, `Faldorn Hobgoblins
(Adventurers)`, `Slathaai of House Mora (Presupported)` and `Svartwood Trolls
(Presupported)`. **20 drop-shaped rows kept** (the regex-drop-shaped count is 77; 57 of
those 77 plus 3 parenthetical-variant drops are the 60 removed, so 20 stay). Genuine
containers kept whole: `Lord of the Print`, `Loot Studios`, `Titan Forge`, `Cyber Forge`,
`Arid Hills Gaming`, `Artisan Guild`. A second `suggest()` on the fixture copy withdraws
0, and `--db --rebuild` undo is byte-identical.

**Upgrade caveat.** The rule changes what is PROPOSED and nothing about what is STORED,
and it adds NO deletion path: only stored drop-shaped rows whose stored evidence `source`
is `container` or `documented` are exempt from `suggest()`'s withdrawal (the `Mf-tysi`
exemption), so a plain suggest leaves them queued — run `vocabulary-rebuild` after
upgrading (its delete pass clears them in one pass while the parent maker is proposed).
Legacy rows with no such source are still withdrawn by the existing `Mf-994l` rules.
`THE_CURATOR.md` and `DEVELOPMENT.md` say the same.

**No internal stamp moves.** `CURATOR_VERSION` stays 8, `PLACEMENT_VERSION` stays "6",
`DOC_READER_VERSION` stays 2, `RULE_SET_VERSION` stays "2", `RULE_SET_STAMP` and
`PLACEMENT_RULE_SET_STAMP` are unchanged, `CURATOR_SURFACE_PINS` and
`DOC_READER_SURFACE_PINS` are unchanged, `_revision_payload()`/`maker_revision_number()`/
`impact_rule_stamp` are unchanged, `container_min_children` stays 5 (queue-only, absent
from `_revision_payload()`), and schema stays 24 with no migration. OpenAPI fixture
`curiarium/api/tests/fixtures/openapi/document.json` `info.version` regenerated to
6.47.0 (only that field changed; `paths.json` and `components/` untouched).

## [6.46.0] — 2026-12-18

`Mf-tysi` — **a suggestion admitted as a `container` or a `documented` maker now takes
the WHOLE folder or document name, never a token window.**

**Root cause.** `_suggested_entry()` picked the canonical spelling from the TOKEN
WINDOWS (`canonical = prefix if chosen is not None else best["display"]`). A folder's
name is mined into 2..4-token runs that reject any window containing a
`MAKER_STOPWORDS` word, and the whole name is not itself a run: `Lord of the Print`
holds 42 direct archives so `container_counts()` admits the folder, but its only
surviving run is `Lord of` (`the` and `print` are packaging words; `of` is not),
`chosen` is None, and the canonical fell back to `best["display"]` — half a company
name. The shortened row then passed `suggestion_refusal()` (it contains no packaging
word), so nothing flagged it.

**The whole-name rule.** New queue-only helper `_evidence_canonical(name, final_tier,
documents, run_canonical)` in `proposal_engine.py`, called at the end of
`_suggested_entry()` once the final tier is known. The predicate, exactly: (1)
`final_tier == "documented"` and the already-matched `documents` list holds a
non-handle statement (`kind != "handle"`) → the statement's own name `.strip()` whole,
deterministic: a statement whose trimmed name casefold-equals the entry's trimmed name
wins, else the first sorted by `(casefold, name)`; a trailing parenthetical is
preserved (`Grimhollow Atelier (Studio)`); (2) else `final_tier == "container"` → the
folder's own name `.strip()` whole (surrounding whitespace only, never a token window);
(3) else — run-mined `tree`/`sibling`/`name`, or a HANDLE-only `documented` entry — the
run canonical is unchanged, because a handle (`@SomeMaker`) is an identity, not a
display name, and a project-root family such as `Grimhollow Keep_ 3D-Printable Card
Filing System 1..3` stays its prefix run `Grimhollow Keep`. When the whole name is
chosen the admitted record takes `key = _vendor_key(canonical)`, `display = canonical`,
`canonical = canonical`; otherwise key/display/canonical are unchanged. Placement,
`makers`, `candidates` and every snapshot are untouched — this is the suggestion half
only.

**Withdrawal guard.** A whole name may carry packaging words, so
`suggestion_refusal()` reports `packaging-word` for a name the queue legitimately
proposes; without a guard the next `suggest()` would delete it. `suggest()`'s
withdrawal loop now SKIPS any `suggested` row whose stored evidence has an entry with
`source` in `{"container", "documented"}`. Legacy rows with no `source` and
document-only/handle-only rows are unchanged, and every existing withdrawal test stays
green. `_derive()`'s rejected-spelling filter also checks `vocab_key(canonical)`
beside `vocab_key(key)`.

**CLI.** `curiarium/scripts/suggest_vocabulary.py`'s docstring states the rule, and
`--explain` prints an honest note beside a refused `name-shape verdict`: the verdict is
about the TOKEN SHAPE only, a `container` or `documented` admission proposes its
folder/document name WHOLE, so a proposed name may carry packaging words.

**Acceptance tests (red-before recorded).** `test_placement_vocabulary.py`: folder
`Lord of the Print` holding 42 direct archives, bare walk (`projects=None`),
`container_counts` == `{"Lord of the Print": 42}`, canonical `Lord of the Print`, key
`lord of the print`, tier/source `container`, `projects` 42, `count` 1 (red-before:
canonical `Lord of`, key `lord of`). `test_maker_signposts.py`: stopword container
`Vexmoor of the Print` (5 direct archives) keeps the whole name (red-before `Vexmoor
of`); documented creator `Grimhollow Atelier (Studio)` with a three-root project
family (`Grimhollow Atelier Studio - <product>`) keeps the trailing parenthetical —
the creator `admits: False`, so the three roots clear the floor honestly (red-before
`Grimhollow Atelier Studio`); project-root run-mined family `Grimhollow Keep_
3D-Printable Card Filing System 1..3` stays `Grimhollow Keep`.
`test_vocabulary_service.py`: 5 direct managed archives under `Vexmoor of the Print`
store the whole name, `witness_rows` 1, evidence `source` `container` and `projects`
5, and the second `suggest()` returns `withdrawn` 0 with the row still present.
`test_suggest_vocabulary_cli.py`: `--root --no-projects` and `--db` agree on the
stopword container (whole name, tier/source `container`, projects 5), and `--explain`
prints `packaging-word` plus the note (a project-root container without
`--no-projects` is `tree` tier/run-mined).

**Fixture measurements on the owner's read-only database** (`--db --source
/tmp/fixture-owner.db --json`, source sha256
`57ca5ff275b35fcb2e6e09ad293b151ce9f382516aaf1624f088b1d100745018` unchanged): queue
131 → 191 rows (+60): 100 appeared, 40 disappeared, 4 changed. `Lord of` → `Lord of the
Print` (container, 42 drops, projects 42). Loot Studios 74, Titan Forge 48, Cyber Forge
6 unchanged; Artisan Guild documented 80/55 unchanged. The 40 disappeared are
shortened token-window rows whose containers now propose whole folder names: `CA 3D
Studios` → 50 per-product `CA 3D Studios - <date> - <product>` rows, `H3LL Creator` →
three `H3LL Creator - 2025-0x` rows, `DM Stash` 14 → `DM Stash` 5 + `DM Stash - 01_2024
- Adventure Calls` 14, `Station Forge` 34 → six whole-name rows (5/9/31/34/15/12
drops), and the like. `--db --rebuild --json` derive 129 → 189 (`by_tier` container
183, documented 3, sibling 1, tree 2, name 0, unjudged 0), clears the 2 legacy
`ancestor` rows (`marble machine`, `xbox360 shell`), creates 189, undo byte-identical
(`restored` 191); `Lord of` is not among the surviving names and `Lord of the Print`
is.

**Upgrade caveat.** `suggest()` is upsert-only: an upgraded library that already
stored a shortened container row (e.g. `Lord of`) keeps it beside the new whole-named
row, and the withdrawal guard deliberately exempts it (its stored evidence carries a
`container` source), so a plain suggest withdraws nothing. Run `vocabulary-rebuild`
after upgrading: its delete pass clears the stale shortened row (simulated on a seeded
DB: `Vexmoor of` + `Vexmoor of the Print` both present after two suggest runs with
`withdrawn` 0; `_plan_rebuild` clears 1 and keeps 1). `THE_CURATOR.md` and
`DEVELOPMENT.md` say the same.

**No internal stamp moves.** `CURATOR_VERSION` stays 8, `PLACEMENT_VERSION` stays 6,
`DOC_READER_VERSION` stays 2, `CURATOR_SURFACE_PINS`, the `DOC_READER` pins,
`RULE_SET_VERSION`/`RULE_SET_STAMP` and `PLACEMENT_RULE_SET_STAMP` are unchanged;
schema stays 24 with no migration; `container_min_children` stays 5 and queue-only,
absent from `_revision_payload()`. OpenAPI fixture
`curiarium/api/tests/fixtures/openapi/document.json` `info.version` regenerated to
6.46.0 (only that field changed; `paths.json` and `components/` untouched).

## [6.45.0] — 2026-12-18

`Mf-o55s` — **a container of drops now counts registered managed archives sitting directly in the folder beside child folders that hold registered models.**

**Fix A: one folder, two kinds of drop.** `container_counts()` still scores every
immediate child folder whose subtree holds a registered model, and now also scores a
registered managed archive sitting directly in the folder (`.zip`, `.7z`, `.rar`,
`.tar`, `.gz`, `.tgz` — `ARCHIVE_EXTS`). A loose direct `.stl` still scores nothing:
the rule is still about a catalogue of drops and downloads, not a folder with files in
it. The root is never a key (`""`), the floor stays `container_min_children = 5`
(inclusive, clamped at 2), and the depth bound (`PLACEMENT_SCAN_DEPTH`), hidden-segment
skip and `APP_OWNED` skip are unchanged. **There is no twin dedupe** — a child folder
`X` and its own archive `X.tar` beside it are two immediate children and both count.
Measured on the owner's library that is Artisan Guild = 50 drop folders + 30 direct
archives = 80 (dedupe would have read 55) and Cyber Forge = 3 drop folders + 3 direct
archives = 6; dedupe would change 28 scores and drop 6 folders below the floor, so it
is deliberately not done.

**Evidence sentence.** A container-tier record's `detail` now reads
`${behind} drops - folders or archives - share this run; the signpost score is ...`
(one wording for the server, `--explain` and the web copy); the tree-tier sentence is
unchanged. Both doors agree: `vocabulary_service._derive()` reads `_cached_tree()`'s
managed assets and `suggest_vocabulary.py` walks `scan_model_paths()`, and CLI `--json`
carries the additive admission fields (`tier`/`source`/`projects` on rows and
`evidence[].{source,projects}`), with the `--explain` container line and headline
updated to say drops — folders or archives.

**Fixture measurements on the owner's read-only database.** Derive 105 -> 129
(+24, 0 removed); the queue 107 -> 131 (including 2 legacy rows). Loot Studios 74,
Titan Forge 48, folder `Lord of the Print` -> canonical suggestion `Lord of` 42, Cyber
Forge 6 — all admitted with tier/source `container` — plus 20 other archive vendors
(EmanG 117, Epic Miniatures 88, Cast N Play 56, Dave Graffam 11, Dragonlock 49, etc.).

**Fix B decision: Arcanum Workshop is still NOT auto-suggested in 6.45.0.** A gated
vendor-prefix rule measured root-only +4 extra names (total 133), all-levels +44
(total 173) and ANY-run +198 (total 327, past the 100-200 band) with noise such as
`ca 3d`, `crippled god`, `universal guard`, `tempest legion`, `creality ender`,
`trash can`, `slathaai of` and `archvillain games`. Only 1 of the 44 all-levels extras
is the wanted `Arcanum Workshop`, so this is deferred to a follow-up ticket for a
narrower top-level sibling-folder rule. Veto condition: if the ticket's acceptance
criteria were read as requiring all five vendors to be auto-proposed, the root-only
variant (total 133) would ship instead — never all-levels or ANY-run.

**No internal stamp moves.** `CURATOR_VERSION` stays 8 (with an `Mf-o55s` note),
`PLACEMENT_VERSION` stays 6, `PLACEMENT_RULE_SET_STAMP` and `RULE_SET_*` are unchanged,
`DOC_READER_VERSION` stays 2, the surface pins are unchanged, and the schema stays 24
with no migration. `container_min_children` stays queue-only and absent from
`_revision_payload()`: `container_counts()` is suggestion-only and no placement
decision moved. Docs and web copy were updated to "folders or archives", and the three
OpenAPI fixtures were regenerated (`document.json` `info.version` 6.45.0, plus the
`components/vocabulary.json` and `paths.json` docstring drift).

## [6.44.0] — 2026-12-18

`Mf-88az` — **`API_WORKERS` lets the API serve on more than one worker, behind a flock
leader gate.**

**`API_WORKERS` defaults to `1`, which is today's behaviour bit for bit.** At `1` the one
process leads, serves and runs every singleton exactly as before. Above `1` the worker
processes elect one leader by a lock file (`curiarium-leader.lock` in the database
directory) and only that leader runs the boot and the migrations and every per-process
singleton: the operations dispatcher (including the nightly Curator due-check), the
snapshot scheduler, the mount import, the thumbnail and metadata backfills, the session
prune, and, on a clean start, the `.incoming` staging sweep (a leader replacing a dead
one skips that sweep while its siblings serve; see `CONFIGURATION.md`). The other
workers serve requests only, and open their readiness gate when the leader publishes
`curiarium-leader.ready`. A dead
leader is replaced without a human: the kernel releases the flock, uvicorn respawns the
worker, and the followers retry the lock every 5 s. A worker that cannot become leader
still serves.

**The container starts through `curiarium/api/serve.py`.** The new module is the
entrypoint (`CMD ["python", "serve.py"]`) and the one place `API_WORKERS` becomes
uvicorn's `--workers`; a bad value — `0` or a non-integer — refuses loudly rather than
starting something else. The variable is forwarded through both compose manifests
(`${API_WORKERS:-1}`) and `.env.example`, and documented in
`docs/architecture/CONFIGURATION.md` with the honest caveat: SQLite still serialises
WRITES across processes, so this buys request isolation and CPU headroom for reads, not
write throughput — and it must never be set above the box's cores.

**Above `1` it is refused with `OIDC_ENABLED`.** The SSO pending-state and handoff
stores are in-process, so the combination is refused at the launcher before any worker
spawns, and again in the lifespan guard. The login throttle buckets and the library-scan
status remain per-process, and nothing here changes that.

**The ticket's GIL-starvation premise was not reproducible, and no yield was added.** On
a 175-pair relocate fixture the `/health` p95 while the relocate ran in the same uvicorn
worker was ~1.5 ms, and a DB read ~4 ms. 66% of the move step's measured time was 176
per-pair `_close()` Session-open+commit cycles and the rest per-file filesystem work.
The owner's 11 s for 175 moves is most likely filesystem latency on his disk — and that
is an INFERENCE from a tmpfs fixture, not a measurement on his hardware or filesystem.
No behaviour in the relocate code changed, and those commits are not batched here; the
batching is recorded as a follow-up, not done in this release.

**Nothing else moved.** NO API change, NO schema change (schema stays 24, no migration),
NO route and NO permission change, NO OpenAPI contract change (the fixture's
`info.version` mirrors the app version), and NO new dependency.

## [6.43.0] — 2026-12-18

`Mf-lx7x` — **the Adoptions queue adopts every ticked project in one dialog.**

**One dialog, one confirm, N adopt plans.** Ticking more than one project and pressing
the bulk bar's button now opens a single dialog that lists every selected project in
the queue's own row order: its name and, once its plan has been read, the files and
groups it will add and the files it leaves out with the server's reasons. A project the
server refuses — a group excluded from the project, or a folder whose files are all
already in the project — is named in the dialog with the server's sentence verbatim
before anything is confirmed, and is left out of the confirm's file and project count,
so the label states what the click will actually do. One outcome-labelled primary button
(`Add all 47 files to 6 projects`) submits one adopt operation per eligible project, each
with its own plan id and its own idempotency key, so a second click in the same gesture
sends nothing further, and every plan lands as its own row in the Operations queue and
stays individually undoable. There is no batch undo, no Next/Skip step and no
per-project confirm.

**A failure names the project; the rest still ran.** A refused submit is folded into that
project's own state rather than rejecting, so one failure does not stop the others: the
failed project's row carries the server's sentence verbatim, and the dialog states how
many projects did not queue and that the rest still ran with nothing rolled back. A
project that already has an adopt in flight is named and not queued a second time, and
closing the dialog mid-round still lets every captured submit run. The single-project
flow is unchanged: one target opens the old wizard with its `Project 1 of 1 - ...`
heading, its `Finish` button and its own `OperationPanel`.

**Nothing else moved.** NO API change, NO schema change (schema stays 24), NO route and
NO permission change, NO OpenAPI contract change (the fixture's `info.version` mirrors
the app version), and NO new dependency.

## [6.42.0] — 2026-12-18

`Mf-l2sf` — **the two Review queues move onto the shared table grammar.**

`Mf-vopu` — **the project card shell fills its cell and the tick overlays the corner.**

**Projects to move and Files not in their project are tables now.** Both queues were a
loose `<ul>` of run-together spans, so a row's destination, its rule and its action had
no column to sit under and a reader could not scan the queue by heading. Both are the
same `VirtualTable` shell the Library and the bundle queue already use: a native
`<table>` with `scope="col"` headers - no `role="grid"` and no row tab stop - inside the
queue's `.review-list`. The Project header is the one sort control (first click
ascending, second descending); the sort is render-only, so every tick, the bulk payload
and the batch dialog still walk the queue's own row order, and a descending sort
reverses the name tie-break with it (two roots or two projects can share a display
name). The header checkbox is now the select-all control - reachable before the first
tick, exact in its indeterminate state, and no longer a loose div above the list - and
the bulk bar sits below the table, where its button is joined by a `N selected` live
region so a screen reader hears the selection change without the button being re-read.
The dialog stays the queue's last child.

Each row now owns its cells: the checkbox (contributors, and never on a blocked
Placement row), the name as a link when a project owns the row and a plain `span.n` when
none does, the destination - or, for a blocked row, the same sentence as before in the
Moves-to cell - the rule (an en dash when the cache named none) and the action. A ticked
row is painted `.is-selected` on the row itself. A Placement row carries a `title` with
its name, its destination or refusal and its rule, because the Rule column is hidden at
768px; an Adoptions row carries its project name and its sample paths.

**Seven of the eight ruleless class names are gone; the eighth gained a rule.**
`.placement-rows`, `.adoption-rows`, `.placement-bulk`, `.adoption-bulk`,
`.placement-select-all`, `.adoption-select-all` and `.review-select-all` were hooks no
stylesheet ever styled, and the table's own grammar replaces them. `.review-note` stays
on the adoptions footnote and gained a real rule of its own, so no class name the two
queues render does nothing. The two queue tables take their row air from the same
`--mv-density-row-pad-y` token the bundle table uses, scoped to
`[data-placement-table]` / `[data-adoption-table]` so no other table inherits it.

**Narrow widths budget the columns instead of squeezing them.** Inside the existing 768px
block - no new media query - the Placement queue drops Rule and hands its width to Moves
to, the Adoptions queue hands the remainder to Files, and Project and Action take fixed
shares (34% and 6.5rem). Hiding a column without an absorbing neighbour leaves a dead band
at the table's right edge, so the absorber takes `width: 100%` in the same edit. The move
door's label is a whole sentence, so `.btn` in the Action cell stays on one ellipsised
line rather than wrapping the row three lines tall. Both views accept an optional
`scrollElementRef`, which `App` now threads from `<main>` the way it already did for the
Library and the bundle queue, so the windows virtualise against the real scroller.

**The project card shell fills its cell and its tick overlays the corner.** `Mf-jj3f`
added the tick wrapper without a stylesheet rule, so the shell became the grid item and
the card button shrink-wrapped its content: a one-character name painted 72x147 beside a
sixty-character name at 460x467, and the in-flow tick pushed the card down 27px.
`.project-card-shell` is a relative flex column at 100% width with `min-width: 0`, its
button fills it (`flex: 1 1 auto`, not `flex: 1`, whose 0% basis would collapse a
content-sized shell), and the tick is the asset grid's out-of-flow corner overlay,
revealed on hover, `:focus-within` and `:checked`. Its fade joins the shared motion
ledger rather than declaring a transition of its own, `motion.test.ts` pins the tick in
the `HOVER_COLOUR` selector, and the new `noRulelessComponentClass` guard fails any
component-shaped class used in `ui/projects` with no rule in `index.css`.

**Nothing else moved.** NO API change, NO schema change (schema stays 24), NO route and
NO permission change, NO OpenAPI contract change (the fixture's `info.version` mirrors
the app version), and NO new dependency.

## [6.41.0] — 2026-12-17

`Mf-aq7q` — **the rows kebab Merge picks a target name and posts both ids.**

`Mf-qi0u` — **Makers & Systems takes a list of names, one per line.**

**The row Merge no longer sends the row on its own.** Per-row **Merge** posted
`ids: [row.id]` and the server needs two ids, so Save was always a 422 while the
inline field sat prefilled with the row's own name. Merge now opens a target picker
that reads the existing `GET /curator/vocabulary` route (confirmed then suggested,
`order=name`, at most 1000 per status and at most four reads), filters the names in
memory, resolves an exact then case-insensitive match against a canonical name or an
alias, and posts `{"action": "merge", "kind": <kind>, "ids": [row.id, target.id],
"canonical_name": target.canonical_name}`. Rejected rows are never offered as a
target.

**Before Save the form says what the merge will do.** The server's rule is that the
survivor is the first confirmed row in `ids`, so the form mirrors it: which row
survives and under what name, the spelling kept as an alias, and that the survivor
keeps its own count and evidence - the witness rows are NOT summed, so the 50-vs-1
pair leaves the survivor at 1 rather than at 51. When the row with fewer rows is the
one that survives, the form says so as a note and never as a refusal. Save is
disabled with a reason until a different, resolved target is chosen: the row's own
name or one of its aliases says a row cannot merge into itself, and an unknown name
says there is no such name to merge into, with the read window it searched, and
never advises adding it first (add refuses an existing canonical or alias). The
`(suggested as ...)` hint is now gated on a suggested row. Bulk merging is unchanged:
the bulk bar still offers Confirm, Reject, Undo and Clear only, and no bulk merge
door was added. No new route, no new param, no new permission, and no OpenAPI or
schema move - the API contract is what it was and the tests now pin it.

**One paste adds a list of names.** `Mf-qi0u` adds one action to the EXISTING
`POST /curator/vocabulary/decision`, so there is no new route, no new permission, no
new audit action and no new request field: `names` and `maker` already existed, and
`add_list` reads them as a list (one element is one line, at most 500 of them) with
an optional `maker` linking a system's rows. One paste is one `batch`, one
`vocabulary.decision` audit event and one undo, so a list of thirty names is
reversed by the same single Undo as one. The server answers line by line, in a fixed
order: a blank line is ignored, then the line is validated, then it is checked
against the lines already seen in this paste, then against the names the library
already holds, and only then created. A refused line is reported before the
duplicate check, so a repeated bad line counts twice as invalid rather than once as
a duplicate.

The response carries a report beside the batch and the changed rows:
`{lines, added, already_exist, duplicates_in_paste, blanks, invalid: [{line,
reason}]}`. `lines` is how many elements were posted and the other four numbers plus
`len(invalid)` partition it, so an operator can read that every line was accounted
for exactly once. `reason` is one of `too_long` or `control_character` and `line` is
the 1-based number of the element - the refused text is NEVER echoed, so a paste
cannot reflect a long or control-laden line back onto the screen, and the screen
words the sentence from the token (`Line 4: longer than 200 characters`). An empty
`names` is refused with `names must name at least one line`.

**Two caps, and a paste over the cap is refused whole.** `ADD_LIST_MAX_LINES = 500`
and `NAME_MAX_LENGTH = 200`. A paste naming more than 500 lines is refused with a
422 rather than chunked into two writes, because a paste is one bounded decision and
not an unbounded import - the sentence is `one paste can name at most 500 lines; this
one named 501`, and it is the server's own wording, so the dialog's closed door and a
returned 422 read the same. `VocabularyAddListInvalidOut` and
`VocabularyAddListReportOut` are the two new OpenAPI components, and
`VocabularyDecisionOut` gains `add_list`.

**Every decision response now also carries `"add_list": null`.** The field is always
on the wire and is null for every action but `add_list`, so there is still ONE
response shape and a client does not have to ask which decision it read. That is the
only change to the existing answer, and it is additive.

**The single `add` action gained the same two refusals.** A behaviour change: a name
over 200 characters, or one holding a control character, is now a 422 on `add` too,
with `a name can be at most 200 characters` or `a name cannot contain control
characters`. The rule is one function, `vocabulary_service.name_problem`, read by
both doors, with length checked first - a 201-character line that also carries a tab
is reported once, as `too_long`.

**In the client, a door and a dialog that stays open.** The Makers and Systems queues
each gain a second door beside **Add a name**, labelled for the kind on screen: `Add
a list of makers...` and `Add a list of systems...`. The dialog takes the paste (one
name per line, blank lines ignored, a systems-only optional maker box), splits it into
physical lines on CRLF, CR and LF, and posts the lines raw rather than trimming them -
the web is not a normaliser and the server's report is the one account of what
happened. A paste is never all-or-nothing, so the dialog STAYS OPEN after a send and
shows the counts line and one entry per refused line by its number. A failure is
reported inside the dialog, because the queue's own notice sits behind the scrim
where the operator cannot see it. An `add_list` that added nothing (every line
already known, blank or refused) leaves NO Undo door, rather than offering to undo a
decision that never wrote a row. A viewer still gets neither the door nor the dialog.

**Nothing else moved.** NO migration (schema stays 24), NO new route and NO new
permission, NO new audit action, NO new setting and NO new env var, NO new dependency,
and NO change to the audit tally or the route matrix: the two tickets are one web form
that gains a target picker and one existing decision action that takes a list.

## [6.40.0] — 2026-12-17

`Mf-jj3f` — **Review gains two queues: Projects to move and Files not in their
project.**

**Two READ routes, and nothing else on the matrix.** `GET /projects/placement` (the
Projects-to-move queue) and `GET /projects/adoptions` (the Files-not-in-their-project
queue) are both READ, so the matrix moves 112 → 114 (read 41 → 43, `GET` 46 → 48). The
audit tally does not move at all: 62 actions, 50 audited route keys, 16 exempt keys -
a `GET` is exempt by construction, so `docs/AUDIT.md`'s "remaining 66 split into 50
audited keys and 16 exempt keys" still holds, with the two new routes counted among
the 48 `GET`s.

**Projects to move (`GET /projects/placement`).** One row per cached folder placement
would MOVE: `path`, `name`, the destination `proposed`, the `maker` it was read as, the
`rule` that fired, whether the row sits strictly inside the configured import area
(`import_area`, answered beside the response's own `import_area` name so a per-library
area (`Mf-10ov`) is what both follow), the owning `project_id`, and `blocked`. An
in-place row, a never-measured row, a not-candidate row, an unreadable row and an
`undecided` decision are COUNTS, never rows - `counts` carries `moves`, `blocked`, `decided`, `in_place`,
`never_measured`, `not_candidate` and `unreadable` - which is what lets the client tell
"run a pass" apart from "nothing to move". A row whose only obstacle is an unconfirmed
maker is listed with `blocked: {"maker", "href"}` pointing at `/review/vocabulary`, and
it is counted in `blocked`, never in `moves`: the consent rule is
`placement_service.unconfirmed_maker_blocker`, the same function the `relocate` and
bundle-create planners call, so the queue and the plan cannot disagree about the
maker - one rule, two readers. The queue reads the CACHED proposal, not a promise the
plan will accept it: the plan re-checks every pair before it moves anything and can
still refuse a row (a destination already taken, a folder inside another project).
`?project=<id>` answers that project's own root alone (its subfolders are never offered
there; an unknown id is a 404); a
marker that names no walkable folder answers an empty queue with every count zero and
no placement read at all. The bulk action opens the SAME `relocate` workflow through
`params.paths` - nothing new in the planner (`RELOCATE_PARAMS` already carried
`paths`), one move per named queue row whose target is the row's own `proposed`.

**Files not in their project (`GET /projects/adoptions`).** One row per project whose
adopt plan would add files, with `project_id`, `name`, `root`, `count` and `sample` (the
first three adoptable files' storage paths). The count IS the adopt plan's own census,
not a second opinion: the registered index under the marker's walk root, minus the
groups the marker records as excluded, minus the three member rules (a group that is
already its own project, a file the last scan flagged missing, a file another project
already holds), minus the files the project already holds - exactly what
`POST /operations/plan {"workflow":"adopt","target":<id>}` answers as
`review.members`. The whole library costs FOUR reads (five statements with the session
read: registered index, project rows, flagged-missing ids, memberships) however many
projects it holds, and the census
touches no file: ZERO `os.stat`/`os.path.isfile` calls and ZERO folder reads. A project
with nothing to add is not a row; a marker naming no walkable folder is counted in
`counts.unreadable`, and `counts.projects`/`counts.files` are always the rows' own
totals. The count is the plan's census, not a promise it will run: the plan still
refuses when a scan is running or when a file on disk is not registered in the library.

**One owner for the placement consent rule.** `proposed_under_maker` and
`inside_import_area` moved into `placement_service` (verbatim) and now have ONE
implementation each; `placement_service.unconfirmed_maker_blocker` is the shared
refusal, read by the relocate planner, the bundle-create planner and the new queue.
`placement_service.decisions_with_area`/`decide_with_area` thread the effective import
area out of the ONE tunables read the answers already made, so the queue's area costs
no extra statement; `decisions`/`decide` keep their signatures and behaviour. The
member rule split into the pure `operations_service.excluded_members` (importable, no
session) beside its session wrapper, ordered by storage path (asset id as tie-break) so
the planner and the batched census agree on the sample. The placement queue costs 11
statements for the whole library and 11 scoped (2 when the marker names no walkable
root), and the adopt census 5 - all of them constant however large the library grows.

**In the client.** The per-project placement button now renders only when placement
would actually MOVE the project: an in-place, not-candidate, never-measured or blocked
row shows no button, and a row blocked only by an unconfirmed maker shows the
`Confirm '<maker>' first` link to the vocabulary queue instead. The owner's rename is
applied throughout: the queue is **Projects to move**, never "Projects to file", while
the adoption queue stays **Files not in their project** because `file` is the noun
there; the web copy guard (`noFilingVoice`) is strengthened to read the same voice.

**Nothing else moved.** NO migration (schema stays 24), NO new setting and NO new env
var, NO stamp moves - the engine's placement/detect rules, reader caps and surface pins
are untouched - and NO new workflow: both queues open the existing `relocate` and
`adopt` plans.

## [6.39.0] — 2026-12-16

`Mf-snso` — **the import area is emptied of projects: existing projects inside it
are filed out to maker folders or the library top level.**

**The owner's words, quoted verbatim.** "if it's not apparent, the import folder
should be emptied of projects over time. Currently there are projects in the import
folder, we should want to move even those existing projects out of that import
folder into either maker folders or the parent folder." The import area declared by
`curator.import_area` (`Mf-10ov`) is a triage pile; this release stops it being the
home of 99% of the library.

**The `import-area` filing rule (the ELEVENTH placement rule).** Appended to
`PLACEMENT_RULES` after the ten evidence rules, applied as the filing override for
any row strictly inside the configured import area (`curator.import_area`, default
`import`; `""` disables it):

- a **confirmed** maker (`library.maker_display`) files the project under its maker
  folder `<maker>/<name>` as before;
- an **unconfirmed** maker (mined, demonstrated or suggested) or an **undecided**
  directory row is lifted to the **library top level** (`<name>`), `rule
  import-area`, with the confirm-maker note `confirm '<maker>' and re-run to file it
  under the maker` - no folder is created from a suggestion;
- **no evidence** files to the top level (`rule top-level` unchanged);
- **site folders are kept** (e.g. `import/X -> Thingiverse/X`: a site folder is a
  placement folder, not a maker folder);
- **archive rows are never directory-moved** by relocate; one whose destination
  would sit inside the area is proposed at the top level with the archive sentence.

**Same relocate workflow, no auto-move.** Nothing moves without the confirmed
`relocate` operation (plan -> review -> confirm -> execute -> undo); the placement
engine, cache and suggestion/impact paths still write no files. The review sentence
and step summary say so when moves leave the area: all-out reads `N project(s) move
out of the import area, M stay, K refused - each refusal names the path and the
reason it cannot move` (mixed reads `N project(s) move (X out of the import area),
M stay, K refused - ...`; the step summary becomes `move N project folder(s) out of
the import area` or `move N project folder(s) under their maker and site folders and
out of the import area`). `placement.unconfirmed` now carries `disposition
("refused" | "top-level")` and `note`, sorted by path: the refused rows (disposition
`refused`, `note ""`) and the top-level lifts (disposition `top-level` with the
confirm-maker note) - not every refused row has a maker. The consent guard now
refuses only when the destination is actually UNDER the unconfirmed maker (ancestor
components, never the basename), so a top-level lift MOVES. Two new plan-time
intra-plan refusals, each naming both paths: a project whose folder holds another
project is never moved separately (nested source), and two projects cannot share
one destination folder (duplicate or casefold-equal target). The bundle-create
filing uses the same destination-aware consent boundary and carries the same
disposition/note into the create-project `placement` block.

**The move cap did NOT change, and there is NO setting that raises it.**
`MAX_RELOCATE_MOVES = 400` stands; above it a plan is a plan-time 409 naming the
count and the cap. No setting raises it and this release adds none - the remedy is
narrowing the scope or `params.paths` as separate operations, each independently
undoable. Measured: 151 projects in the import area plan 157 moves, which fits under
400 in one run.

**What moved, and why.** `PLACEMENT_RULE_SET_STAMP`
`66516da19dab675bf81d4fe7e1deeefac07ba4ece1b437e4e59eb091ef45b915` →
`bec11a3f8a3c7b990b70214b604f6204e0479be5cc6579caf17971e8ee6b5f58` because
`PLACEMENT_RULES` gained `import-area`; `PLACEMENT_VERSION` "5" → "6";
`CURATOR_VERSION` 7 → 8 with a new
`CURATOR_SURFACE_PINS[8] = 92ba1cdf1878682d472aa3a18931b01d589cc900d4641eb65b3de5dea69cb666`
(`PINS[1..7]` kept historical; keys contiguous 1..8); `impact_rule_stamp` moves with
`CURATOR_VERSION:PLACEMENT_RULE_SET_STAMP`, so stored impacts read rules-changed
until recomputed. UNCHANGED because the detect rules and reader caps did not move:
`RULE_SET_STAMP`
`426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b`,
`RULE_SET_VERSION` "2", `DOC_READER_VERSION` 2 +
`DOC_READER_SURFACE_PINS[2] = b834ba875baad843ad4315a287d2070584c41cedb239ccee29cf1cb9e6a4e478`,
and `signpost_stamp`/`rank_stamp`. `curator.import_area` was already in
`vocabulary_service._revision_payload()` (`Mf-10ov`), so both revision axes still
move on a plain area edit and there is no new revision key; the 6.38.0 → 6.39.0
upgrade reports `STALE_CURATOR` first. No new route (112 stays), no migration (schema
stays 24), no new setting or env var.

**The owner-fixture acceptance, measured read-only.** Source
`/tmp/fixture-owner.db`, sha256
`57ca5ff275b35fcb2e6e09ad293b151ce9f382516aaf1624f088b1d100745018` unchanged; opened
read-only and copied with `.backup()`; execution on a synthetic temp storage tree:

* before: **153 projects, 151 rooted inside `import/`** (144 direct project roots +
  7 nested roots carried by three moving containers: 1 each in
  `import/OutOfMarbles` and `import/xbox360_shell`, 5 in `import/endorphin`);
* after the relocate plan+execute with target `import`: **0 projects left inside
  `import/`**; **moves 157** = **61 top level** (51 top-level cascade rows + 10
  lifted out of import: the 7 undecided rows and 3 creator-corroborated `Zemistr`
  rows, which appear in `placement.unconfirmed` as `top-level` lifts with the
  confirm-maker note) / **96 site folders** (92 Thingiverse + 4 Printables) / **0
  confirmed-maker folders** (the fixture has 0 confirmed makers); stays 0;
* refused **2** - the two unreadable loose zips
  `import/Playstation_Eye_Mount_for_Ender_3__4092667(1).zip` and
  `import/Playstation_Eye_Mount_for_Ender_3__4092667.zip`, named; `not_candidates`
  306;
* **Artisan Guild** outside the import area: unchanged, 0 moves;
* **undo byte-identical** (file digest, folder rows, asset rows, parsed project
  markers and project/bundle-drift answers all identical).

## [6.38.0] — 2026-12-16

`Mf-10ov` — **one per-library `import_area` setting replaces the hardcoded `import`
folder name: a folder the bundle queue walks through and placement treats as a pile,
never a maker.**

**The owner's design decision, quoted verbatim.** "I think the last two serve a
purpose. For example the user downloading in a different app dropping things somewhere
for this app to pick up. BUT it should be configurable. In this case both the
'transparent' folder and the pile idea are both good. But are, probably tied to each
other (so one config option for both) and should be configurable. Does that make
sense?" The provenance matters here: `import` was the owner's own accidentally-created
folder (never app-owned — "the fact the folder exists at all was an accident"), while
`unsorted` stays a historic pre-fork MakersVault bucket. Neither is the app's; the
behaviour those two constants served is a real one — a folder where downloads are
dropped to triage later — so instead of removing the behaviour this release makes it
one per-library setting.

**What the setting IS.** Key `curator.import_area`, default `"import"`, and `""`
turns the concept off. The value is ONE folder NAME at the library root: nesting is
refused explicitly (`/` or `\`, leading/trailing whitespace, a leading dot, `.`/`..`,
control characters, more than 255 UTF-8 bytes, and the reserved app areas `thumbs`,
`.incoming`, `.trash`, `recovered`, `.snapshots`, `bundles`, `_source`, `unsorted`
compared case-insensitively — `"UNSORTED"` is refused, `"unsorted!"` is allowed
because the comparison is `curator_areas.area_key` (strip + casefold), with no
punctuation folding). There is NO env var (it is a per-library value like the
vocabulary, not a deployment default), NO migration (schema stays 24) and NO new route
(112 stays). A tolerated bad stored row falls back to `"import"` rather than breaking
a pass.

**Where it is surfaced.** Settings → Curator has a text field labelled "Import area —
downloads you drop here are triaged, not treated as a project or a maker", empty =
off. On the API, `GET /settings/curator` always returns `import_area`, plus
`defaults.import_area` and `evidence.import_area`; `POST /settings/curator` accepts
`import_area` optionally — a five-field save still returns 200 and leaves it
unchanged, and an invalid value is a 422. The audit event `settings.curator.update`
carries `from`/`to` with `import_area` included only when the request provided it.

**ONE source, and the three consumers.** NEW `curiarium/api/curator_areas.py` is the
only home of the literal, the default, the matcher and the validator — zero imports,
listed in `ALLOWED_APP_MODULES` with an AST test that proves it imports nothing.
`proposal_engine.PLACEMENT_SPLIT_CONTAINERS` and the pair
`bundle_service.IMPORT_AREA`/`TRANSPARENT_DIRS` are DELETED;
`MAKER_CATEGORY_TOKENS` keeps `"import"` (a generic word gate, intended) and
`bundle_service.REFUSAL_IMPORT_AREA == "import-area"` is kept. The three consumers
read the one setting: (a) **bundle queue transparency** — no row for the area, rows
for its children; a LEAF transparent folder refuses `import-area`, while one with
offered children refuses `container-rule` by ancestor precedence in both the live and
the cached ledger; (b) **placement pile/split container** — never a maker:
split-container precedence over system/vendor, the ancestor-maker skip for a row
beneath the area, and the evidence note `'<parent>' is a split container, not a
maker`; (c) **`bundle_serialize`** — `library.import_area`, the `dirs_not_offered`
prefix, and the walk override — and the offline CLIs `--import-area NAME` on
`propose_import.py`, `suggest_vocabulary.py` and `bundle_serialize.py` (invalid →
exit 2; precedence flag > stored setting > shipped default).

**Invalidation: the area rides `vocab_revision`.** `import_area` enters
`vocabulary_service._revision_payload()`, so a change moves `revision()`,
`maker_revision_number()`, `system_revision_number()` and `current_stamps()`; cached
rows report `STALE_CURATOR` after the 6.38.0 version bump and `STALE_VOCAB` after a
plain setting change (freshness order is curator_version → rule_set_stamp →
vocab_revision → system_vocab_revision). Stored impact numbers are untouched and
marked stale until recomputed; facts-None stubs are re-measured (not re-decided).

**What moved, and why.** `PLACEMENT_RULE_SET_STAMP`
`d5af5770cd88816576f4d47575df16a78db2e4cbee8b3c7b8b328d3bda487394` →
`66516da19dab675bf81d4fe7e1deeefac07ba4ece1b437e4e59eb091ef45b915` because the
`PLACEMENT_SPLIT_CONTAINERS` key left `placement_tables()`; `PLACEMENT_VERSION` "4"
→ "5"; `CURATOR_VERSION` 6 → 7 with a new
`CURATOR_SURFACE_PINS[7] = b749b21ae21da6cb0665f51b2275d60e384f7b74cc4d94c6af45e47f3b6e4939`
(`PINS[6]` kept historical; keys contiguous 1..7); `impact_rule_stamp` moves with
`CURATOR_VERSION:PLACEMENT_RULE_SET_STAMP`. UNCHANGED because the detect rules and
reader caps did not move: `RULE_SET_STAMP`
`426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b`,
`RULE_SET_VERSION` "2", `DOC_READER_VERSION` 2 +
`DOC_READER_SURFACE_PINS[2] = b834ba875baad843ad4315a287d2070584c41cedb239ccee29cf1cb9e6a4e478`,
and `signpost_stamp`/`rank_stamp`.

**The owner-fixture acceptance, measured read-only.** Source `/tmp/fixture-owner.db`,
sha256 `57ca5ff275b35fcb2e6e09ad293b151ce9f382516aaf1624f088b1d100745018` identical
before and after every run; opened SQLite `mode=ro` and copied with `.backup()` into a
temporary directory each time.

* **Suggestion rebuild** (`suggest_vocabulary.py --db --source ... --rebuild --json`)
  for the default `"import"`, `""` and `"inbox"`: IDENTICAL across the three — before
  2 → after 105 suggested makers; `names` 105; `by_tier` documented 3, container 99,
  sibling 1, tree 2; `gone` `["marble machine", "xbox360 shell"]`; undo restored 107
  / skipped `[]` / byte-identical true; source unchanged yes. Why identical:
  `suggest()`/rebuild read the CACHED tree (`curator_measure`), which already carries
  the measured `import` subtree (no pass re-walks the disk in these runs); `import` is
  a single token the ≥2-token gate refuses; transparency is a pass-time walk property.
  The behaviour difference is proven by the synthetic/behaviour tests and by the
  placement evidence note.
* **`_derive`** count 105 with the same tiers for all three; `tunables().import_area`
  and `get_import_area()` equal `"import"` / `""` / `"inbox"` respectively; the
  vocabulary revisions MOVE on the setting: `revision()`
  `1491210060515289ab4be9c7efc3ea2da4fc75d166d7c86b0cf9370fac9f895c` (default) vs
  `50c9e9f42c94f922…` (empty) vs `3c87e4044195afc1…` (inbox);
  `maker_revision_number()` 92625127367578920 / 363840076767645586 /
  272606591941434108; `system_revision_number()` 458586114566374615 /
  866731032008937617 / 967756961810778705; `impact_rule_stamp` is
  `7:66516da19dab675bf81d4fe7e1deeefac07ba4ece1b437e4e59eb091ef45b915` for all three
  (it carries the version/rule stamp, not the value).
* **Placement** over the cached fixture rows (`placement_service.decisions`, the app's
  own code): all 8596 cached rows identical across the three settings EXCEPT the
  split-container evidence note — rows under `import/` carrying `'<parent>' is a split
  container, not a maker`: 51 under default `"import"`, 0 under `""`, 0 under
  `"inbox"`. `import/` subtree: 464 rows, 157 decided, 157 moves, rules site 106 /
  top-level 51, states decided 157 / not-candidate 305 / unreadable 2. All cached
  rows: 254 decided, 172 moves, rules casing-variant 1 / creator 1 / site 110 /
  top-level 142, states decided 254 / never-measured 1272 / not-candidate 7058 /
  unreadable 12. The cached `import` row itself is `not-candidate` /
  `container-rule`.
* **Fixture cache facts:** 8597 `curator_measure` rows (8596 with a decision); 124
  named top-level folders (plus the root row) including `import` and `Artisan Guild`; `import` 465 cached
  rows including itself / 328 immediate children; `Artisan Guild` 1261 including
  itself / 80 immediate children; zero `inbox` paths. Cached rows still carry the
  pre-6.38.0 stamps (sample: curator_version 5, rule_set_stamp `426f0e78…`,
  vocab_revision 737454918399608045, system_vocab_revision 105418818800798568) and
  the fixture carries no stored impact numbers, so stored-impact staleness
  (`vocabulary-changed` / `system-vocabulary-changed` / `rules-changed`) is proven by
  the new tests, not the fixture.
* **Artisan Guild 55 rows / 0 moves:** the synthetic fixture test
  `test_fifty_five_drops_under_one_container_are_fifty_five_rows_and_no_moves` green
  unchanged, and a synthetic 55-drop tree measures 55 rows / 0 moves / rule
  ancestor-maker / maker "Artisan Guild" under all three settings.
* **Synthetic tree** (`Maker Works`, `import`, `inbox` with drops + Artisan Guild):
  area `"import"` → `import` container role `split-container`, source `split`,
  promoted false, its children `import/Drop 1..3` lifted, `inbox` an ordinary row;
  area `"inbox"` → `inbox` split-container, `import` ordinary; area `""` → both
  ordinary rows, artefact `split_containers: []`.

**Sweep report (plan §8).** Fixed in scope here: `bundle_service.IMPORT_AREA` and
`TRANSPARENT_DIRS`, `proposal_engine.PLACEMENT_SPLIT_CONTAINERS`, the
`bundle_serialize` literal, the `propose_import` default, the `placement_tables()`
key, CLI area threading, and stale prose in touched files; `import` stays in
`MAKER_CATEGORY_TOKENS`. Out of scope, REPORTED to the scheduler for follow-up and
NOT fixed here: (1) `Artisan Guild` comments in `move_service.py:438-439` and
`operations_service.py:1168,1530` escape the ban-list audit
(`tests/test_proposal_engine_matrix.py:747` scans only 4 modules;
`tests/fixtures/no_library_vocabulary.json`); (2) `Vault` example/witness in ~27
comment/docstring lines and not in `no_library_vocabulary.json`; (3) the owner mount
default `/mnt/ceph/3D_models` in `suggest_vocabulary.py:111` and `propose_import.py:574`;
(4) `import` in witness/example prose outside rules (`archive_service.py:3-4`,
`bundle_drift.py:150,163`, `marker_paths.py:76-77`, `operations_service.py` prose,
`proposal_engine.py` witness lines, `queue_bench.py:59,78`, fixtures/docs); (5)
`folder_service.py:200,209` docstring examples still spell `elecrow`/`elecrow-files`;
`elecrow` otherwise only in test fixtures; `Card Archive` appears only in
tickets/measurements — no action. (Also note historical ADR 0010 prose still names the
deleted `bundle_service.TRANSPARENT_DIRS`; ADRs are historical records and were not
edited.)

**Release 6.38.0** bumps `curiarium/api/version.py`, the web `package.json` and
`package-lock.json`, README's three anchored claims, and regenerates the OpenAPI
fixtures (`info.version`, the `/settings/curator` descriptions and the
`CuratorTunablesIn`/`Out` component).

## [6.37.0] — 2026-12-15

`Mf-csfr` — **`import` and `unsorted` were REMOVED from `MAKER_APP_OWNED`: neither was
EVER app-owned, and refusing them as PLACES refused the library's own content —
`Fates End` (24 projects) could never be suggested.**

**The provenance, in the owner's words.** `import` is not app-owned: "the fact the
folder exists at all was an accident" — it is his own folder of untriaged downloads.
`unsorted` is older still: "unsorted is even older than that. Before I decided to fork
the project and make it good. It didn't have the 1:1 relationship with the filesystem.
So I imported some stuff via the web interface and then 'deleted' the folders and it
moved it all into the 'unsorted' folder. I doubt any of that code exists anymore." The
app-owned list had over-fitted itself to two names that are not the app's.

**The place tables, split in two.** `proposal_engine.MAKER_APP_OWNED` now holds the
SEVEN app areas the owner ruled app-owned — `thumbs`, `.incoming`, `.trash`,
`recovered`, `.snapshots`, `bundles`, `_source`. A NEW sibling constant beside it,
`MAKER_LEGACY_APP_BUCKETS = frozenset({"unsorted"})`, holds the ONE legacy bucket: a
historic pre-fork MakersVault bucket (deleted folders used to move files there); code
gone; only libraries carried over from that era have one. It is a PLACE refusal — the
bucket AND its contents are refused, because the tree under `Unsorted/` is not the
owner's own structure and is not library evidence. `import` is NOT in either set: it is
the owner's own folder, so everything under `import/` is ordinary library content.
`_maker_path_refused(entry_path, scope)` keeps its shape — the
FULL library-relative path (`scope` prefix plus entry path) is tested against
`MAKER_APP_OWNED | MAKER_LEGACY_APP_BUCKETS`, any casefolded segment refuses — so the
scoped-run guard survives: `scope="thumbs"` still mines nothing, and `scope="import"`
is now an ORDINARY scope whose contents ARE library evidence. `APP_OWNED`,
`_place_visible` and `_place_coverable` are untouched, so `import` stays visible and
coverable and the rebuild still CLEARS stale rows under it.

**`import` joins the word gate instead — hard drop only, stamp-neutral.**
`MAKER_CATEGORY_TOKENS` grows from six words to SEVEN: `themes`, `themed`,
`modifications`, `papercraft`, `appendix`, `misc` and `import`. The first six are
categories and are in `maker_signposts.MAKER_NEGATIVE_SIGNPOSTS`, so they both rank a
mixed run down and hard-drop it; `import` is NOT a category and is NOT in the lexicon —
a generic English word, queue-only, hard-drop only, moving no rank and no stamp. It is
NOT added to `MAKER_STOPWORDS` (placement-visible, hashed into `placement_tables()`)
and NOT added to `MAKER_NEGATIVE_SIGNPOSTS` (the 77-word lexicon is pinned UNCHANGED;
widening it would move `signpost_stamp` and every row's `rank_stamp`). `unsorted` is in
NO word table: the owner ruled it a place, and the place refusal is the stricter one
because it refuses the whole subtree. A one-token folder named `import` is unproposable
by the 2-token window anyway (`maker_tokens('import') == []`); the word gate is what
drops a RUN carrying the word (`Import Pile` -> `category-word`), and the fixture
measures zero names decided by it in either direction.

**The ticket's premise was false: the sibling tier needed a queue-only numeric-prefix
helper.** Admitting `import/` alone gave 104 names with the sibling tier EMPTY and
`Fates End` ABSENT: the 24 witnessing roots (`import/01_Fates End - ...`) are admitted
at tier `tree`, but `vendor_prefix('01_Fates End - Wizard Tower')` cuts at the `_` to
the single token `01` and answers None, so every root's run was witnessed once and all
24 fell to the per-level floor (`min_siblings` 3). NEW queue-only helper
`_suggestion_prefix(name)` beside the suggestion gates returns `vendor_prefix(name)`,
retried ONCE with one leading numeric-only token and its separator stripped; it is
used at `_suggested_entry` AND in `explain_suggestion`'s `vendor_prefix` field, so the
scan, `--explain` and the CLI cannot disagree. `vendor_prefix()` itself is UNCHANGED
byte for byte: it also decides placement (`proposal_engine.py` 6427, 6757, 8405), so
every placement decision stays put — `vendor_prefix('01_Some Maker - Wizard Tower')`
is still None and `test_placement_policy.py` proves `groups`/`makers`/`candidates`
byte-identical with the helper in play. Bounded only for undocumented, non-container
families, so the +1 is a fixture observation, not a structural guarantee.

**Nothing else moved.** The two pre-existing library-specific `import` constants stay
UNTOUCHED — `PLACEMENT_SPLIT_CONTAINERS = ('import',)` and
`bundle_service.IMPORT_AREA = 'import'` — and `Mf-10ov` owns them. Neither is what
excludes the folder named `import` from the queue. NO stamp moved: `RULE_SET_STAMP`
`426f0e78...`, `PLACEMENT_RULE_SET_STAMP` `d5af5770...`, `CURATOR_SURFACE_PINS[6]`
`880130ce...`, `CURATOR_VERSION` 6, `DOC_READER_VERSION` 2, `PLACEMENT_VERSION` '4',
`RULE_SET_VERSION` '2' and `signpost_stamp` `9a404138a372dc8b` are all unchanged, and
`MAKER_LEGACY_APP_BUCKETS` is in neither `rule_set_tables()` nor `placement_tables()`.
No migration (schema stays 24) and no new route.

**The owner-fixture acceptance, measured read-only.** Against `/tmp/fixture-owner.db`
(`mode=ro` plus SQLite `.backup()` into a `TemporaryDirectory`, source sha256
`57ca5ff2...` identical before and after, `source unchanged: yes`): the queue goes
from **2** rows to **105** — inside the 100-200 band. Per tier: `container` 99,
`documented` 3, `sibling` 1, `tree` 2, `name` 0, `unjudged` 0. `Fates End` is PRESENT
at tier `sibling` with 24 witnesses (`behind` 24) and evidence place `import`; the six
required names stay present — `Arid Hills Gaming` (container, 1), `Artisan Guild`
(documented, 55), `Aether Studios` (container, 1), `CA3d Studios` (container, 1),
`Axolote Gaming` (container, 1), `Crippled God Foundry` (documented, 54) — and the two
stale names are ABSENT: `marble machine` and `xbox360 shell` are the 2 rows the rebuild
CLEARS (`clear` 2, `skipped_uncovered` 0, `skipped_pointed_at` 0, `gone` exactly
those two). `import` and `unsorted` are ABSENT from the queue, no surviving row's
evidence `where` carries an `unsorted` segment, no stored row's `canonical_name`
carries the `import` token (so `suggest()`'s refusal-withdrawal path cannot fire), and
nor reappear on a second rebuild. Undo is `byte_identical: true`
(`before_sha256` == `after_undo_sha256` ==
`1cc0d7657ae165c525378b84a0b1caa4ef305ab0a9a0cb2d5495794e7ba04347`, restored 107,
skipped none). DELTA versus the 6.36.0 queue (102 names): +3, all `import`-sourced —
`Fates End` (sibling, 24 witnesses), `RepRap MultiFilament` (container, 1 witness) and
`Rocket Filement` (tree) — and nothing disappeared; versus the plan-gate-1 run (which
still had `unsorted` as a WORD) the delta is 0: the same 105 names, same tiers, same
order.

**Placement is untouched; Artisan Guild still plans 55 rows and 0 moves.**

**Release 6.37.0** bumps the product version, the web package version and README's
three anchored claims, and regenerates the OpenAPI fixtures (only `info.version`).

## [6.36.0] — 2026-12-15

`Mf-y6hs` — **the `ancestor` tier is retired: a folder is proposed as a maker because
its own child folders each hold models, not because it happens to sit above a project
— and the eight-child floor the ticket asked for is superseded by the measured five.**

**The threshold deviation, recorded rather than absorbed.** The ticket asked for
`container_min_children` default **8**. On the owner's own library that floor cannot
admit the case the rule exists for: `Arid Hills Gaming` is a root folder with EXACTLY
FIVE immediate child folders that each hold managed models —
`Future_Worlds_Alien_Pod` 3, `High_Tech` 19, `Industrial` 20,
`Kickstarter_Stretch_Goals_Part_1` 11 and `Steampunk` 22 — so at N=8 it is never
admitted and the ticket's own acceptance (a queue of 100-200 names AND `Arid Hills
Gaming` among them) is unsatisfiable. The ticket's own 149/80/53 container numbers do
not reproduce either: measured on the fixture, 142 folders have at least 8
model-bearing children and 409 have at least 5, and the real rebuilt queue at N=8
lands around 48-52 names, below the band. The default is therefore **5**, the admit
test is INCLUSIVE (`child_count >= container_min_children`), and the boundary is
load-bearing: a floor of eight cannot admit the five-child folder, and exactly five
children admits at five. This is a recorded deviation from the ticket, not a silent
retune.

**The `ancestor` tier is gone and `container` replaces it.** The queue used to propose
any folder sitting above a project root; that is what let `marble machine`
(`import/OutOfMarbles`) and `xbox360 shell` (`import`) be queued as makers in the
2026-12-15 regression. `_SUGGESTION_TIER` is now `{documented: 0, container: 1,
sibling: 2, tree: 3, name: 3}` — `ancestor` is removed — and
`_REBUILD_TIER_ORDER` is
`(documented, container, sibling, tree, name, unjudged)`. `suggestion_admission` no
longer answers ancestry — it answers `'tree'` for a project root and nothing for a
strictly-inside entry — and `_strict_ancestors` is removed from the suggestion path.
Admission order in `_suggested_entry` is: (a) the queue-only app-owned refusal;
(b) the token gates, best run and canonical spelling; (c) the document statements and
`document_admits`, evaluated BEFORE any scope refusal so retiring `ancestor` cannot
kill a document-only name above the projects; (d) the scope — project root to
`tree`/`sibling`, strictly inside a project refused unless document-admitted, a
container at or above the floor to `container` with `behind` its child count, a
document-admitted entry outside scope to `documented`, and a bare walk (`projects is
None`) to `name` except a container, which is still admitted as `container`; and (e)
documents present to `documented`. `bypass = container_admitted or document_admits`,
and the `min_siblings` floor is otherwise unchanged, so no tier admits on a single
witness.

**What a container IS, exactly.** Its score is the number of its IMMEDIATE child
folders whose SUBTREE — any depth, over all visible cached paths, with hidden and
app-owned segments excluded exactly as the placement visibility rule excludes them —
holds at least one REGISTERED MANAGED MODEL: an `asset` row with `storage_path IS NOT
NULL AND source_path IS NULL`, with NO suffix filter. Candidates are bounded to walk
depth <= `PLACEMENT_SCAN_DEPTH` (3), while children and models may lie deeper than
the walk. The engine gained two pure helpers, `container_counts(model_paths)` and
`scan_model_paths(root)` for the CLI, and `vocabulary_service._cached_tree(session,
scope)` was factored out of `_cached_levels` so the container map and the levels come
from ONE read. `suggestion_evidence` writes source `container` with `projects` = the
child count, and the web's `evidenceSourceSentence` words it "a container of N
drop-shaped folders"; `ancestor` survives only as a LEGACY value for rows an older
build stored.

**The fifth tunable is queue-only, and the decide-time numbers stay three.**
`PlacementTunables.container_min_children: int = 5` (`effective()` clamps `max(2,
int(...))` — one model-bearing child is one drop, so a floor of 1 would make every
folder a container), `CURATOR_PLACEMENT_CONTAINER_MIN_CHILDREN` default 5 in
`config.py`, settings key `curator.placement_container_min_children`, wire field
`placement_container_min_children` (required, `ge=2, le=100`), and a `TunableSpec`
with minimum 2, maximum 100, integral, label "Container child folders" and an
evidence sentence naming the measured five. It changes the next suggest/rebuild queue
and moves NO stamp: it is deliberately absent from `placement_tables()`,
`rule_set_tables()`, `curator_surface()`, `doc_reader_surface()` and
`_revision_payload()`, so `vocab_revision` and `maker_revision_number()` do not move
when it is edited.

**App-owned areas are refused by the queue only, so `import` stays coverable.**
`proposal_engine.MAKER_APP_OWNED` is a NEW casefolded, queue-only set — `thumbs`,
`.incoming`, `.trash`, `recovered`, `.snapshots`, `bundles`, `import`, `_source`,
`unsorted` — and any suggestion entry whose FULL library-relative path (scope prefix
plus entry path) has a segment in it is refused. It is NOT `APP_OWNED`:
`APP_OWNED`, `library_scan.RESERVED_DIRS`, `rule_set_tables()`, `placement_tables()`
and the placement visibility/coverability rules are UNTOUCHED, so `import` stays
visible and COVERABLE and the rebuild DELETES the stale rows under it instead of
reporting them `skipped_uncovered`. Widening `APP_OWNED` would have moved
`RULE_SET_STAMP` and left the two stale rows undeletable — that is why the set lives
beside the suggestion gates instead.

**Category words are a hard drop, not a rank penalty.** `themes`, `themed`,
`modifications`, `papercraft`, `appendix` and `misc` joined
`maker_signposts.MAKER_NEGATIVE_SIGNPOSTS` (queue-only: never `MAKER_STOPWORDS`,
never in `placement_tables()`/`rule_set_tables()`), and a hard queue-only gate now
lives in `proposal_engine.py` beside the suggestion gates: `MAKER_CATEGORY_TOKENS`
(the six words) and `MAKER_CATEGORY_PHRASES` (`unknown origin`), with new reason
codes `category-word` and `category-phrase` in `SUGGESTION_GATES` before
`no-vendor-prefix`. A run carrying one is REFUSED HARD — dropped, not merely
rank-lowered — because the negative list alone only lowers the rank of a mixed run
(`suggestion_gate`'s part-word rule fires only when EVERY token is negative, which
`Misc Creatures` and `Themed Latches` are not). Both tokens and phrase are
queue-only: they never reach `_maker_token_ok` or placement.

**The harness and the queue now agree.** `suggest_vocabulary.py --root` computes the
container map exactly as `suggest()` does (`scan_model_paths` + `container_counts`)
and passes `containers` and `scope`, `--explain` prints container admission, and
`--db --rebuild --json` gained an ADDITIVE `names` list — every surviving suggested
maker name in rank order — so acceptance can assert over the whole queue without
relying on the 20-row `surviving` sample, which stays capped at 20.

**The owner-fixture acceptance, measured read-only.** Against the owner's library
fixture (the CLI opens it `mode=ro` and takes a SQLite `.backup()` into a
`tempfile.TemporaryDirectory()`, never a copy), the source sha256 was byte-identical
before and after (`57ca5ff275b35fcb2e6e09ad293b151ce9f382516aaf1624f088b1d100745018`,
`-wal` empty, `-shm` unchanged), `source_unchanged: true`, and the queue went from
**2** rows to **102** — inside the required 100-200 band. Per tier: `container` 98,
`documented` 3, `tree` 1, `sibling` 0, `name` 0, `unjudged` 0 — `container` present,
`ancestor` absent. The 2 stale rows the old tier had stored are GONE: `marble
machine` (`import/OutOfMarbles`) and `xbox360 shell` (`import`). All six required
names are PRESENT — `Arid Hills Gaming`, `Artisan Guild`, `Aether Studios`, `CA3d
Studios`, `Axolote Gaming`, `Crippled God Foundry` — and both stale names are ABSENT.
Undo is `byte_identical: true` (restored 104, skipped none).

**Placement is untouched; Artisan Guild still plans 55 rows and 0 moves**, every row's
`parent == 'Artisan Guild'` and `rule == 'ancestor-maker'` — 55 drops under one
container, which is what a maker folder is meant to look like.

**No migration, no new route, and the five pinned literals did not move.** Schema
stays 24 and no route was added (route counts unchanged). `CURATOR_VERSION` 6,
`DOC_READER_VERSION` 2, `PLACEMENT_VERSION` '4', `RULE_SET_VERSION` '2',
`PLACEMENT_RULE_SET_STAMP`
`d5af5770cd88816576f4d47575df16a78db2e4cbee8b3c7b8b328d3bda487394`, `RULE_SET_STAMP`
`426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b` and
`CURATOR_SURFACE_PINS[6]`
`880130ce2c0c408f24d5f4dd3605107af9709381224aaabc59b91807cfac479d` are all unchanged.
Only the queue's own stamps moved, `signpost_stamp` / `rank_stamp`
`88aedbd959ee1827` → `9a404138a372dc8b`, because the lexicon widened. **There is no
migration for the retired tier**: stale `ancestor` rows are removed by the
whole-library rebuild's delete pass, and `suggest()` is upsert-only so it will NOT
withdraw them — only `--rebuild` clears them.

**Release 6.36.0** bumps the product version, the web package version and README's
three anchored claims, and regenerates the OpenAPI fixtures for the fifth tunable.

## [6.35.0] — 2026-12-15

`Mf-769p` — **an acknowledgement is a fact, not a deletion: a failed operation can be
acknowledged so it leaves the work chip, and the row that records the failure stays
where it is.**

**The failure is never rewritten.** Migration 24 appends `operation.acknowledged_at`
and `operation.acknowledged_by` (`TEXT NULL`) through the same PRAGMA-guarded
`_add_column` helper migration 019 established. A 6.34.0/v23 database upgrades in
place on first boot; there is no down-migration — restore from the pre-upgrade backup
to go back. Acknowledging clears neither the status, nor the error, nor the step
ledger: the row (and every step's `result_json`) is byte-identical afterwards, and
pruning still keeps the ledger to the newest 200 rows plus the last 30 days.

**Three routes, CONTRIBUTE, and no workflow escalation.** `POST
/operations/{operation_id}/acknowledge`, `POST /operations/{operation_id}/unacknowledge`
and the bulk `POST /operations/acknowledge` (which takes either `{"ids": [...]}` or
`{"all_failed": true}`) are declared CONTRIBUTE because they remove nothing and touch
only the ledger row — there is no `authorize_workflow` step to climb. Acknowledging a
`queued` or `running` operation is a 409 naming why; acknowledging twice is one fact,
one stamp and one audit row. `all_failed` is bounded by the same limit the web chip
reads (50), newest first, so a bulk acknowledge takes exactly the failures the chip
counted. `operation.acknowledge` and `operation.unacknowledge` join the audit
taxonomy — an unacknowledge row carries the previous stamps, so the reversal is
audited rather than silent, and a mis-click is reversible from the screen that
showed it.

**Acknowledged rows stay in the queue.** `GET /operations` gains an `acknowledged`
filter (`false`, `true` or `both`; absent means `both`, so no existing reader loses an
acknowledged failed row, and an empty value is dropped before the vocabulary check).
The queue asks for `both` explicitly and marks an acknowledged row with when and by
whom (`Acknowledged <time> by <user>`, or `Acknowledged <time>` when the actor is
NULL); the work chip asks `acknowledged=false` and counts UNACKNOWLEDGED failures
only, so it says "No work running" the moment the last one is acknowledged. An
unacknowledged failure still outranks a running operation, the chip's read set is
still four reads on the same cadence, and nothing is acknowledged on read, on a poll,
on a filter change or on navigation. A viewer sees no checkbox, no Acknowledge and no
bulk bar, and gets a 403 on all three routes.

**Release 6.35.0** also moves the tallies: 112 routes (11 public, 41 read, 28
contribute, 12 write, 20 admin), 62 audit actions and 50 route-carried keys, and
regenerates the OpenAPI fixtures for the `acknowledged` query parameter, the
`OperationAcknowledgeRequest`/`OperationAcknowledgeOut` schemas and the two
`OperationOut` fields.

## [6.34.0] — 2026-12-15

`Mf-zlfy` — **a whole-library `vocabulary-rebuild` operation that re-derives the
suggestion queue under the current rules, undoably.**

**One door, no new route.** `vocabulary-rebuild` is an OPERATION workflow in
`operations_service.WORKFLOWS`, planned by `_plan_vocabulary_rebuild` and executed by
`_vocabulary_rebuild` in the runner's step table, submitted through the generic
`POST /operations/plan` + `POST /operations`. There is no `POST
/curator/vocabulary/rebuild` route; the permission-matrix route count stays 109. The
workflow is CONTRIBUTE level (it runs on the whole library and clears only undecided
`suggested` rows the rules no longer propose, never a confirmed or rejected name, and
is undoable) and is not in `NO_UNDO_WORKFLOWS`.

**What it re-derives.** `_plan_rebuild(session)` is the one source of both the counts
and the decisions — it mirrors `suggest()` over the whole queue under the current
rules AND full admission rules (evidence tiers, not only the name gates) — and
`rebuild()` executes those exact decisions. It clears every `suggested` maker row the
rules no longer propose, renames/absorbs/refreshes the ones they do, and never
touches a confirmed or rejected row. It skips a `system.maker_id` target
(`skipped_pointed_at`) and a row whose stored folder evidence the walk cannot cover
(`skipped_uncovered`). `sum(by_tier) == keep_makers`, and `keep == keep_makers +
keep_systems`. Placement rows on the same tree are byte-for-byte unchanged, and
Artisan Guild still plans 55 rows / 0 moves.

**Undoable through both doors.** The rebuild writes one audit batch with full
`before`/`after` snapshots. `_snapshot`/`_apply_snapshot` now carry the ten derived
columns (`impact_*`/`rank_*`), written only when the snapshot has them, so an older
event still replays and a rebuild's undo is byte-for-byte. `undo()` replays a rebuild
with the real `COLLATE NOCASE` collision guard; the operations door
(`POST /operations/{id}/undo`) delegates to the same batch and reports
`restored`/`skipped`. A batch already undone through one door refuses the other.

**The supersession rule is fixed.** Only the nine workflows with an undo leg
(`create-project`, `split-and-create`, `relocate`, `adopt`, `extract-and-create`,
`extract`, `import-link`, `import-zip`, `enrich`) supersede another operation's undo
over overlapping paths; a rebuild supersedes only older rebuilds, and
`vocabulary-suggest`, `vocabulary-impact`, `curator-measure`, `library-scan`,
`regenerate-thumbs` and `mount-import` supersede nothing. The chained
`vocabulary-impact` (and `curator-measure`) a rebuild submits therefore never retires
the operator's other undos, and no non-vocabulary operation ever retires a rebuild's.

**The sentence, computed before the confirm.** `review.rebuild.sentence` renders
verbatim before the single confirm: *"This would clear {clear} suggestions the current
rules no longer propose and keep {keep}; confirmed and rejected names are untouched."*
with the merge, create and updated clauses appended when non-zero. One confirm, then
undo; there is no preview-then-apply second step.

**Cancel is honest.** `should_stop` is checked after the derivation and before the
journal/marker/commit; on stop the run rolls back with no journal and no marker, and a
committed batch always gets `undo_state=available`. A batchless rebuild (cancelled or
failed) never advertises undo. The completion marker `curator.suggestion_run` is
written on every whole-library rebuild, including a no-op, so the queue's empty state
says the run happened.

**Two false claims corrected.** The audit log is append-only and never pruned (the old
"200 rows / 30 days" retention sentence for it was false — 200/30 is the operations
ledger's window, not the audit log's). And a suggestion run is not simply "removes
nothing": since `Mf-994l` it withdraws a refused `suggested` row, and now the rebuild
re-derives the queue under the current rules.

**Release 6.34.0** also regenerates the OpenAPI fixtures for the new
`OperationRebuildOut`, `OperationReviewOut.rebuild` and `OperationUndoOut`
`restored`/`skipped` fields.

## [6.33.0] — 2026-12-14

The maker suggester mines project scopes and documents instead of every level of the folder tree, and
the dev harness that made it fast to iterate ships with it.

**What `Mf-994l` changed.** Evidence now has four tiers: a **document** inside a project (a handle
like `@AridHillsGaming` may admit, a bare creator may only corroborate, and matching is compacted both
sides so `AridHillsGaming` finds `Arid Hills Gaming`); an **ancestor folder of project roots** that is
not itself a project; an entry that **is** a project root; and sibling **project-root** names sharing a
gated run. Strictly inside a project's own subtree is a **component**, never a maker. Project scopes
come from the Curator's own bundle markers, not a new heuristic.

Token gates, in order, before the best run is chosen: no-token-window, numeric-token, packaging-word,
**single-letter**, **bare-qualifier** (`left`/`right`/`v1`/`a`–`d`), **part-words** (silent — `hand`,
`base`, `lid`, `top`, `bottom`, `inner`, `outer`, `front`, `back`, `side`, `spine`, `insert`, `tray`,
`plate`), no-vendor-prefix. `MAKER_STOPWORDS` is untouched: the new words are queue-only signposts, so
no placement decision can move — `CURATOR_VERSION`, `DOC_READER_VERSION`, `PLACEMENT_VERSION` and both
rule-set stamps stay where they were, and only `rank_stamp` moves.

**What it does to the owner's 1,283-row queue, measured against a captured artefact:** **143 disappear**
(11.1%) — 109 single-letter, 33 bare-qualifier, 1 part-word — and **1,140 survive**. Both numbers are
reported because the second is the honest one: the gates are conservative by design (a digit-leading
gate would have killed `3D Studios`), and a stored row is only withdrawn when no token window survives,
so most of the old noise stays until the queue is rebuilt under the new rules.

**New names the corpus implies:** 38 ancestor names, 28 of them above at least two witnessed levels —
`Aether Studios` (33 levels), `Crippled God Foundry` (20), `Axolote Gaming` (13), `Helms Deep` (12) —
and **`Arid Hills Gaming`**, the case the owner pointed at: a top-level folder with five drops whose
PDFs state the maker, which the token-run rule could never find.

**`curiarium/scripts/suggest_vocabulary.py`** — the harness, read-only by construction: `--root` over a
live tree (app-free tight loop), `--db` against a `mode=ro` copy of the database running the product's
own `suggest()`, `--json`, `--diff`, `--explain <name>` (including the gate that rejected it), `--top`,
`--only`. An AST no-write audit and a shim-imports-the-one-engine test, both modelled on
`propose_import.py`.

**Artisan Guild does not regress:** 55 rows, 0 moves, each row's parent equal to its current folder.

## [6.32.0] — 2026-12-14

`Mf-1ifv` — **the Curator's `ancestor-maker` sentence denied the folder it was
proposing.** For a drop nested under a container nobody had confirmed
(`import/<container>/<drop>`), the engine proposed the container's own spelling as the
destination, so `proposed` was `<container>/<drop>` — a NEW top-level folder named
after an unconfirmed name, `moves == 1` — while its evidence line said the run "is
demonstrated by N drops but is not a declared maker, so no new folder is named: the
row belongs in the folder it is already in". Both could not be true. The Artisan
Guild measurement (55 rows, 0 moves) never showed it because a TOP-LEVEL ancestor
gives `proposed == current`; only a nested row exposed it.

**The pair now agrees by making the sentence true, not by rewording it.** An
unpromoted container is a fact about a folder that already exists, so it may name
nothing: the branch proposes THE ROW'S OWN PARENT — the same `parent` the other rules
keep — which makes `proposed == current` and `moves == 0` by construction. The
promoted branch is untouched and still proposes the folder's own spelling, so a
confirmed maker remains the destination. The ticket's own alternative — `parent=''`
with the top-level story — was measured and refused: for a nested row it proposes
`<drop>` at the top level, `moves == 1`, which would have turned Artisan Guild's 55
rows into 55 moves and made the ticket's "measurement unaffected" claim false. The
sentence is pinned to the destination by one test that asserts the biconditional
(`"no new folder is named"` iff `parent_of(proposed) != parent_of(current)`) plus both
tuples from a single `placement()` call, because a test of either value alone is what
let them drift.

**The consent guard MOVED; it did not die.** `relocate` and a bundle create refused
any row whose maker was not confirmed, and that refusal was what held the vocabulary
boundary while the engine was wrong. It is now asked of a MOVE (`not answer.in_place`):
a row the engine leaves where it is has nothing to refuse, so it reaches the review's
"stays" list carrying the engine's own sentence instead of a fresh falsehood ("would
be moved under X if X were confirmed"). The guard still fires on the leg that needs it
and a test drives that leg through the real engine rather than a synthetic answer: the
`creator` rule proposes a metadata creator as a folder (`parent=creator.strip()`) for a
name that need not be a vocabulary member at all, with a real move.

**Both curator versions moved, because no table did.** `impact_rule_stamp` is
`f"{CURATOR_VERSION}:{PLACEMENT_RULE_SET_STAMP}"` and the placement stamp hashes
`placement_tables()` — constants — so a fix inside `placement()` would have left every
stored `impact_rows`/`impact_moves` served with `stale: false` while describing a
decision the engine no longer makes. `PLACEMENT_VERSION` went 3 → 4 and
`CURATOR_VERSION` 5 → 6 with a new `CURATOR_SURFACE_PINS[6]`; a pre-fix era stamp now
reads `rules-changed` at read time. No migration: the columns and the read-time
comparison already exist, and nothing is repaired on a read.

`Mf-gbur` — **the possible-duplicates panel built a whole-library `prepare_impact`
batch on the request thread to say what confirming each pair would move, and that
batch was 13.182 s for 2 pairs — the last on-read compute on the Curator's review
surface.** It is the same shape `Mf-hzk7` removed from the queue, still waiting inside
a `GET`: the panel only had to read two rows, and it decided the library rather than
reading them. The claim being refuted is the handler's own docstring: "opening the
panel costs one query per kind plus ONE `prepare_impact` batch for both kinds, on any
size of library, because the batch decides the library once and previews every name
against it." The batch was irrelevant to the answer, because both rows of a pair are
`suggested` rows the `vocabulary-impact` operation had already measured and stamped,
so their previews were sitting on them.

**The fix reads, and never measures.** `vocabulary_service.proposals()` now sums the
two rows' stored `impact_moves` / `impact_rows` — the numbers the `vocabulary-impact`
operation writes onto every row with its four stamps — so the route computes nothing
at any size of library. Two fields were added to the pair schema so the sum cannot be
mistaken for a measurement: `would_move_as_of` is the EARLIER of the two rows'
`impact_as_of`, because a sum is only as current as its oldest half, and it is null
while either row is unmeasured, because a sum containing a placeholder zero cannot be
dated; `would_move_stale` is true when either row's four stamps no longer hold, or
when either row was never measured. The integers are never nulled or sentinelled:
they stay the last stored sum, and `as_of: null` plus `stale: true` is what says
"this is not a measurement".

**The panel has three states instead of treating `0 / 0` as "nothing would change".**
`VocabularyProposals.tsx` answers a pair with no date with "Not measured yet: the
next suggestion run measures these names.", shows the numbers plus "Last measured
<when>; it is not current any more." when they are stale, and keeps the existing
sentence when the pair is current. A merge that would genuinely move nothing and a
pair nothing has measured no longer read identically, which is the point of the
ticket.

**The bench fixture had to change for the measurement to exist.** The default
fixture's maker names are all distinct — each generated spelling is one or two edits
from nothing — and the pair walk stops at `name_similarity.PAIR_CAP` after 5,000
comparisons, so the unfixed route was measured over ZERO pairs: a timing over zero
pairs is not a measurement, it is the cost of a question with no subject. The fixture
now seeds a small, documented cluster of two spelling-variant pairs — `Aardenmoor
Studio` / `AARDENMOOR Studios` and `Aarwold Forge` / `Aarwold Forges`, the
prefix/plural shape the vocabulary tests pin — REPLACING four generated names so the
suggested count stays exactly 1,283 and the live box's 2 pairs are mirrored, and each
cluster name is measured and stamped like any other row. Its stored `would_move` is 0
while its `impact_rows` is not — this fixture's makers already sit in their own
`<Maker>/` folder with their parts beneath it, so a confirm proposes rows and moves no
file — which the probe prints (`state.proposals_moving_pairs`) rather than elides: it
needs PAIRS to measure, not big numbers. The `proposals_open` probe also records the
pair count beside the clock and RAISES when it is zero, because the run would
otherwise quote a number about nothing.

Measured with `curiarium/scripts/queue_bench.py`, both runs the same command —
`.venv/bin/python curiarium/scripts/queue_bench.py --keep` — against a real
single-worker uvicorn process and a real SQLite database at the live box's shape:
1,283 suggested + 50 confirmed makers, 8,600 measured rows, 55,178 assets, 7,323
folders, 808 bundle candidates, a 50 ms `/health` poller.

- `proposals_open`, 2 pairs: **13.182 s → 0.125 s**
- for context from the same two runs: cold queue open **0.154 s → 0.172 s**, warm
  open **0.031 s → 0.034 s**, `/health` max during the refresh **0.146 s → 0.169 s**,
  and the full 1,333-name impact refresh **19.289 s → 20.079 s**, unchanged as
  expected because nothing about the writer moved

**Two tests were pinning the bug.** `test_vocabulary_routes.py` asserted
`would_move == 6` on rows whose impact had never been stored, and 6 could only come
from the request-thread compute this ticket deletes, so the test pinned the defect as
the contract. Each of the two now runs the real `vocabulary-impact` operation first
and asserts 6 PLUS a non-null `would_move_as_of` and `would_move_stale == false`; a
third test in `test_vocabulary_impact_workflow.py` pins the cold state — `0`/`0`,
`as_of` null, `stale: true` — so "unknown" is pinned as loudly as the number. The
proposals-panel test in that file that used to count ONE `prepare_impact` batch
(`Mf-hzk7`'s shape) now expects NO call at all, because the batch is gone.

**One computing preview door is deliberately still open, and it is named rather than
implied.** `GET /curator/vocabulary/impact` still builds a preview from cached facts
on the request thread. It is a one-name, explicitly requested, `hypothetical` preview
that is never stored, and it is OUT OF SCOPE for this ticket: this entry says the
proposals panel reads stored numbers, not that the Curator's read surface no longer
computes anywhere.

**Exactness is proved, not argued.** `tests/test_vocabulary_proposals_impact.py`
drives the real writer and compares each row's stored `(rows, moves, bytes)` against
`placement_service._impact_reference()` item for item, then arms all four
`placement_service` impact doors to raise and shows the route still answers the
correct sums — so a red names which half, writer or reader, broke.

`curiarium/api/tests/fixtures/openapi/paths.json` changed only because the handler
docstring is served as the OpenAPI operation description: it is one line, no route or
schema of the path itself changed.

`Mf-8iq2` — **the README advertised 6.24.0 at six sites while the product was 6.31.0,
and nothing failed on the drift.** `curiarium/scripts/check_version.py` read the web
manifest and its lockfile and never opened the README, so the badge, the `/health`
sample, the tag list and the "current release" sentence were free to rot — and had.
The six sites are split by whether a reader needs a literal. Three keep one and are now
bumped to 6.32.0: the `img.shields.io` badge, the `/health` JSON sample, and the
"The current release is [6.32.0](CHANGELOG.md)" sentence. Three are de-literaled,
because a shape teaches better than a number that dates: the tag list shows
`<major>.<minor>.<patch>`, `<major>.<minor>`, `<major>` and `latest`, the `-zfs` twin
example reads `<version>-zfs` beside `sha-<short>-zfs`, and the project-status block
now names `make verify-fast` as the gate that certifies the suites instead of copying
its counts (**3740** API tests, **4428** web tests) into prose that cannot follow them.

**The guard is anchored, not a scan, and it has two failure modes.** `README_CLAIMS`
lists three patterns that must each match the README **exactly once**, compared
verbatim to `curiarium/api/version.py`; the report grew from four lines to seven. A
claim that matches but reads another version is DRIFT and joins the npm mirrors in one
report (`README.md badge says 6.24.0`). A claim that cannot be anchored at all — zero
matches or more than one — is UNANCHORED and exits 1 on its own message (`cannot find
the README.md badge claim`), with a hint naming `README_CLAIMS`: otherwise deleting a
sentence would silently unguard it, which is exactly how this ticket was born. The
naive alternative — "the README contains no version literal but the current one" — is
refused **in the script's own docstring**, because it reds on history: published tags
and "since X" prose are legitimate.

**The accepted residual is written down rather than implied.** Because the guard names
three sentences instead of policing every literal, re-adding a stale version to the
tag-example line would go unnoticed. `curiarium/api/tests/test_check_version.py` pins
the behaviour that makes that trade visible: every RED case runs against a throwaway
tree with a copied script — so `ROOT = Path(__file__).resolve().parents[2]` needs no
monkeypatching and the real README is never mutated — and one test appends `6.31.0`
tags, a `6.31.0-zfs` twin and "since 6.24.0" prose to prove history stays green while
another bumps the source to show all three rows read the README at all. The module
skips itself when the host-only script or README is absent, with a guarded
`parents[3]` so the API test image cannot trip an `IndexError` first.

The OpenAPI fixture was **regenerated, not hand-edited** —
`CURIARIUM_WRITE_OPENAPI_FIXTURES=1 python -m pytest tests/test_openapi_contract.py`
(skips the byte-compare by design), then the same test re-run without the variable and
green. It is deliberately not part of `check_version.py`: `document.json` is a generated
artifact whose `info.version` follows `version.py`, and adding it to the guard would
fail the gate before anyone could regenerate it.

`Mf-994l` — **the maker suggester proposed PARTS as companies — `Hand L` and `Hand R`,
`Mountain A` through `Mountain D` — and never proposed the one maker a document in the
library actually named.** A suggestion run walks NAMES, and a name walk cannot tell a
vendor folder from a part folder: `Hand L` and `Hand R` are two drops inside one
project, `Mountain A`..`D` four more, and every 2..4 token window of both is a run the
tree demonstrated, so the queue ranked them like companies. The other half is the
worse one, because noise at the top of a list is visible and a real vendor is not: the
PDF that stated a maker, its name and its `@handle` on page 2, was proposed by
nothing. The queue's `documented` tier was dormant by construction — `suggest()`
passed no `documented=` set — so a documented name was `placement()`'s business and
never the queue's.

**The repair is admission by PROJECT SCOPE, per ENTRY, on the suggested half only.**
`suggestion_admission()` answers with a tier or with NOTHING, and the nothing is the
new part: an entry strictly INSIDE a project root is a component of that project and
is admitted by nothing (which is what `Hand L` and `Mountain A` are); an entry that IS
a project root is the `tree` tier; a strict ANCESTOR of one or more project roots is
the `ancestor` tier. The ancestor tier is load-bearing, because it is the only rule here
that can find a maker whose drops share no token with each other:
`Artisan Guild - Arverian Woodkeepers` and `Artisan Guild - Sunken Kingdom` share
`Artisan Guild` and nothing else, and a vendor folder above its drops is a fact about
the folder rather than about any one drop's name. A run shared by two or more project
roots is `sibling` evidence: it adds rank and a project count and does NOT bypass the
witness floor, because two project names are still two witnesses and the floor exists
to keep a coincidence out. The floor bypass belongs to `ancestor` — whose acceptance
case has exactly ONE witness — and to a document HANDLE.

The project scopes come from `bundle_service.project_walk_roots()`, which reads each
project's marker through `project_service.bundle_marker_of` and its folder through
`bundle_drift.walk_root` — the ONE marker reader and the ONE walk-root rule — so the
queue cannot decide a folder is a project while the drift banner an operator is
looking at says there is no walk root at all. `projects=None` (no project names a
subtree in this scope) turns scope admission OFF rather than refusing every entry: a
fresh install, or one whose projects were all made by hand, must not lose its whole
queue to a rule about project scopes.

**Document evidence reaches the queue now, and from CACHED FACTS ONLY.**
`_cached_maker_statements()` reads `curator_measure.facts_json` and restores each bag
through `curator_cache.facts_from_json`; `document_statements()` then reads `metadata`
and `provenance`, the two fields the readers already fill. So a suggestion run opens
no document, parses nothing and cannot fail on a mount that went away — and
`tests/test_vocabulary_service.py`'s monkeypatched readers fail the run if one is
touched. A maker a PDF names is proposed with its FILE, its PAGE and its `@handle` as
the row's evidence. A handle may ADMIT a name below the floor; a bare `creator` may
only CORROBORATE, because one PDF's Author must not become a maker the library does
not have. The `@name` and the provider profile URL are mined from text the reader
already held, inside the page loop that was already running (the `_note_systems`
precedent, `Mf-e2ro`), so nothing is read twice and `DOC_READER_VERSION` does not
move.

**The ticket's part words went into the signpost lexicon and NOT into the stopword
table, and that choice is this ticket's safety argument.** Sixteen words joined
`maker_signposts.MAKER_NEGATIVE_SIGNPOSTS` — `hand`, `hands`, `lid`, `top`, `bottom`,
`inner`, `outer`, `left`, `right`, `front`, `back`, `side`, `spine`, `insert`, `tray`,
`plate`; the ticket's other three, `arm`, `arms` and `base`, were already there.
`MAKER_STOPWORDS` looked like the tidier home and is the wrong one: the stopword table
is captured in `placement_tables()` and reaches placement through `_maker_token_ok` →
`_sibling_run`/`_ancestor_maker`, so ONE word there would move
`PLACEMENT_RULE_SET_STAMP`, the parent, the rule and the moves of every cached row —
for a tidier list. The signpost list is in no stamp, which is why it is the only place
a queue word can go.

**The gates are name-shaped, they run in a stated order, and they run BEFORE the best
run is picked.** `SUGGESTION_GATES` is `no-token-window`, `numeric-token`,
`packaging-word`, `single-letter`, `bare-qualifier`, `part-words`, `no-vendor-prefix`,
in that order, because a report counting "how many went by which gate" has to be
reproducible. `part-words` is the silent drop the ticket asked for: recorded in the
ledger the harness prints, and queued for nobody's rejection. The gate is applied to
EVERY run of an entry before `best_run`, and that ordering is the repair rather than a
detail — `best_run` prefers the SHORTER run, so gating afterwards would degrade a
three-token company name to the two-token run inside it, which ends in a single
letter, exactly the shape the gate refuses. `_entry_run_name()` mines a FILE's STEM,
so `Chosen.zip` is no longer a maker called `Chosen Zip`. There is deliberately no
digit-LEADING gate: `3D Studios` is a name and `28mm Gaming` is not, and no rule on
the shape of the first token tells them apart, so that family stays in the queue and
is recorded as a refused-by-decision residual. A name that IS a declared system is
never proposed as a maker either: a system is a catalogue, not a company.

**The queue the owner sees WILL shrink, and this is the ONE exception to upsert-only —
stated here, not only in the ticket.** Every rule change before this one re-ranked: a
name the run stopped proposing kept its `suggested` row until a person decided it, and
that is why a run was safe on every pass. A stored `suggested` row whose own NAME the
current gates refuse is now WITHDRAWN, and the deletion is guarded four ways. The run
must be WHOLE-LIBRARY (`scope == ""`), because "no token window survives" is a claim
about every level and a scoped run makes no such claim. Every FOLDER the ROW'S OWN
stored evidence names must be a level that run covered (a document witness names a
file and a handle witness an identity, neither a place the scan visits): asked per row, not as one "did
the walk finish" flag, because `PLACEMENT_SCAN_DEPTH` drops a deeper directory from
every real library - a flag would mean the withdrawal never fired at all - and because
a run may only refuse a name it can speak for. Only UNDECIDED rows are touched
(`status == "suggested"`; a confirmed or rejected row is the operator's). And a row a
SYSTEM points at is kept, because `system.maker_id` has no `ON DELETE` and the batch
would fail rather than the row. It is reversible: the withdrawal is journalled as
ordinary `before` snapshots under its own batch id, so `POST /curator/vocabulary/undo`
puts the rows back with no new code — and the next run withdraws them again, which is
the honest behaviour rather than a bug, since the name is still a part. The API's
answer says so: `VocabularySuggestOut` gained `withdrawn` and `withdrawn_batch`,
because an upgrade that shrinks the queue must say it in the answer and not in a log
nobody opens.

**The size of that shrink was measured before it shipped.** Offline, from the stored
artefact and the new engine's own predicate, over the 1,283 suggested rows:
**143 are refused by name (11.1%)** and 1,140 survive — 109 by `single-letter`
(`Arbalest R`, `Axe L`), 33 by `bare-qualifier` (`AFAM LEFT`, `Behir right`), 1 by
`part-words` (`Outer Wall`). The empty buckets are information rather than an
omission: `numeric-token` and `packaging-word` are PRE-gates that `maker_tokens()`
already applies, so no stored suggestion can reach them. No `--db` run had been made
when that was written, so the live-first shrink is the one number this entry does not
quote.

**`curiarium/scripts/suggest_vocabulary.py` is new, because "the harness and the
product agree" should be a command.** `--root PATH` is app-free — argparse plus the
engine, no FastAPI and no database — and walks a tree to print the queue with each
row's evidence. `--db` copies a database into a temp directory through SQLite's own
`.backup()` with the source opened `mode=ro`, runs the product's own `suggest()`
against the COPY, and proves the source did not move with a sha256 over the main
database and its `-wal`. `--diff PATH` compares a run with a previous `--json`
artefact and prints what appeared and disappeared by name, and that `--json` shape —
`{source, count, rows[]}` with `name`, `witness_rows`, `spellings` and
`evidence[].{kind,where,detail}` — is the same one the owner's before-artefact has, so
a `--diff` against it is a real before/after rather than a fresh baseline. `--explain
NAME` dumps every gate for one name and exits 0 whether the name is proposed or
absent: a name that cannot be explained is the next invisible bug.

**`rank_stamp` moved and the versions did not.** The lexicon widened, so
`signpost_stamp()`'s digest of the effective positive+negative lists changed and the
first suggestion run after this build re-ranks every row; until it does, `order=rank`
serves the stored `rank_points` and the rank envelope reports `computed: 0` for the
new stamp. `CURATOR_VERSION`, `DOC_READER_VERSION`, `PLACEMENT_VERSION`,
`PLACEMENT_RULE_SET_STAMP` and `RULE_SET_STAMP` are all unchanged, because none of
this reaches `placement()`: `groups`, `makers` and `candidates` are byte-identical
with and without `projects=`, `statements=` and the wider lexicon, which
`tests/test_placement_policy.py` asserts as three equalities rather than a claim. The
four impact stamps therefore still hold and no cached row is re-measured.

**Evidence entries gained `source` and `projects` as ADDITIVE keys, and the queue now
merges on the PLACE.** `source` names the rule that admitted a name (`documented`,
`ancestor`, `sibling`, `tree`) and `projects` counts the project roots behind it,
because the operator's judgement is the only backstop there is and it cannot judge a
row that does not say where it came from. `_merge_evidence()` merges on
`(kind, where)`: merging on the whole dict, as the queue did before these keys
existed, would append a duplicate of every place on the FIRST run of this build (the
stored entry has no `source`, the incoming one does) and a second run would not
repair it. The newer `detail`/`source` overwrite, `projects` keeps the larger count,
and the stored order is preserved so a re-run cannot reshuffle what the operator is
reading.

**The guided panel's field list became an allowlist for a related reason.** The engine
now records `handle` — a maker handle a document states — and that is evidence for the
queue, not a field a create can write: `METADATA_FIELDS` would refuse it.
`_LABEL_METADATA_FIELDS` offers `title`, `creator`, `source_url`, `description`,
`licence` and `licence_url` and nothing else, as an allowlist rather than a denylist,
so the next evidence-only field the engine adds is not silently offered either.

**Tests.** The ticket's own tree is a fixture: `test_maker_signposts.py` builds
`Arid Hills Gaming` with five drops and a PDF stating the maker and its `@handle`,
asserts that name is proposed with the document in its evidence, and asserts the
reported components (`Hand L`, `Hand R`, `Mountain A`..`D`) are absent AND explained —
plus the pair that keeps the rule honest: the same name below a project is a component
and above it is a maker. `test_placement_policy.py` pins the byte-identities above and
makes the Artisan Guild 55-rows/0-moves figure executable instead of prose.
`test_vocabulary_service.py` withdraws a refused row and undoes it, and pins that an
upgraded row gains the reason and never a second place. `test_suggest_vocabulary_cli.py`
pins that the shim contains no write call, imports the one engine module, and leaves
the `--db` source byte-identical.

The OpenAPI component fixture was **regenerated, not hand-edited** —
`CURIARIUM_WRITE_OPENAPI_FIXTURES=1 python -m pytest tests/test_openapi_contract.py`
(which skips the byte-compare by design), then the same test re-run WITHOUT the
variable and green. `components/vocabulary.json` changed because `VocabularyEvidenceOut`
gained `source`/`projects` and `VocabularySuggestOut` gained
`withdrawn`/`withdrawn_batch`: additive keys with defaults, so no client breaks.

## [6.31.0] — 2026-12-14

`Mf-hzk7` — **the vocabulary queue computed what confirming each name would move,
for every name, on every open, and that number was ~297 s at 1,283 suggestions, so
the panel never returned and every other request in the process queued behind it.**
This is a hotfix for a release-blocking regression in 6.30.0, and the operator's
report names both halves of it: "Now Makers & Systems just says 'Loading the
Curator's vocabulary' and never returns. Bundles to confirm just has a constant
spinner and never returns… It looks like it goes haywire when the Makers & Systems
count is >0." The 6.30.0 claim being refuted is written in `routers/curator.py`:
"The queue's DEFAULT order is by impact, so the number has to be on the row before
anything sorts it; it is computed from the cached facts in one batch (one baseline
decision, one preview per name)… which is what makes this affordable on every queue
open." It was not affordable. The measured marginal cost was ~0.23 s per name, so
the "one batch" was a quarter of an hour's work spread over a four-minute request,
and a `GET` that recomputes a quarter of the queue is not a batch — it is the same
O(N) work the read path was supposed to stop doing.

**Both hung panels were ONE cause plus one slow thing.** The API is a single uvicorn
worker, and `GET /curator/vocabulary` is a sync, CPU-bound endpoint: while it burned
297 s of one core the GIL was saturated, so `/bundles/detect` (28.9 s of its own at
808 candidates), `/health`, and the shell's active-work reads all queued behind it.
The Bundles spinner was not a second defect; it was the same one. And "it worked,
then everything stopped" is exactly right: the suggestion run is what created the
1,283 rows whose impact the queue then insisted on computing, which is why the
symptom appeared when the count was > 0.

**The shape of the fix is the shape the rest of the system already uses: compute
once, store, and serve honestly.** Impact is now computed INSIDE the suggestion run
and its chained refresh, and STORED on the vocabulary row together with the four
stamps it was computed under (`impact_vocab_revision`,
`impact_system_vocab_revision`, `impact_rule_stamp`, `impact_facts_fingerprint`).
`GET /curator/vocabulary` is a plain SQL read — `limit`/`offset`/`total`, with the
`ORDER BY` in the database over three new per-table indexes — so opening the queue
costs one page, never one `placement()` preview per name. A cold or stale queue
serves the last number it has, with `as_of` and `stale` saying so; the read path
never repairs a stamp and never computes inline. The refresh is a
`vocabulary-impact` operation (contribute level, no undo, one step, an integer
cursor, at most one retry), which is what keeps it off the request path.

**The per-name cost itself is gone, not hidden.** `proposal_engine.maker_vocabulary`
split into `maker_vocabulary_groups` + `maker_vocabulary_resolve` (one levels walk,
per-name resolve) and `placement_variants_index`/`placement_variants_with` replace a
full pair scan per name with one index and one name's incidence, so a full refresh
makes 50,208 `maker_tokens()` calls where 6.30.0 made 3,720,688. Exactness is proved
rather than argued: 6.30.0's per-name implementation is kept verbatim as
`_impact_reference()`, and `tests/test_placement_vocabulary.py` compares the batch
with it ITEM FOR ITEM across thirteen fixture names, including a top-level casing pair
whose partner owns a subtree, a pair suppressed by a new system name, a canonical
flip whose members are neither the added key, an alias-to-existing-key, a rejected
maker, a rejected system, a handle-only row, a one-token maker, a leet twin and a
three-level subtree. `/bundles/detect`'s two per-candidate full-table scans are also
gone: the report-wide asset index is bucketised as a SUBTREE index (a dict lookup
where `registered_assets()` used to be a scan per candidate) and the two Project
walks per candidate hoist into one prebuilt marker/source index, so the report is
O(candidates + assets + projects).

Measured with `curiarium/scripts/queue_bench.py` against a real single-worker uvicorn
process and a real SQLite database at the live box's shape — 1,283 suggested + 50
confirmed makers, 8,600 `curator_measure` rows, 55,178 assets, 7,323 folders, 808
bundle candidates, a 50 ms `/health` poller:

- cold queue open: **297 s → 0.151 s**
- warm queue open: **n/a → 0.080 s** (`impact.as_of` set, `stale: false`)
- `/health` max during the cold open: **n/a → 0.041 s**
- `/health` max during the refresh: **n/a → 0.156 s** (383 samples; the old panel
  hang was this number being minutes)
- `/bundles/detect?limit=200`: **28.9 s → 0.749 s**
- the full 1,333-name impact refresh, now off the request path: **19.1 s in ONE
  operation**
- per-name marginal cost of an impact preview: **0.23 s → ~4.8 ms**

The schema goes **22 → 23**: migration 23 appends `impact_cache` columns and the
three order indexes to `maker` and `system`. There is deliberately NO BACKFILL —
every existing row reads "never computed" (`impact_as_of IS NULL`) and is refreshed
by the next suggestion run, the same honest stale-exactly-once answer migration 22
gave `system_vocab_revision`. Three INTEGER scalars rather than a JSON blob, because
a blob cannot be ordered or paged in SQL without loading and parsing every row, which
is the read this release deletes.

Two consequences are stated rather than discovered later. `order=rank` sorts by the
STORED `rank_points`, so it drops `_suggestion_order`'s tier and "fewest tokens"
tie-breaks: those are PROPOSAL-SELECTION rules (which run the engine would propose as
a name) and were never a queue order. And a lexicon edit reorders at the next run,
not on the next read — the `signpost` annotation stays live while the stored rank is
the one the page was sorted by. A queue whose stamps no longer hold says so with
`stale`, and its rows keep the age of the number beside them.

## [6.30.0] — 2026-12-14

`Mf-cme8` — **a `.7z` reached the review queue as a folder with a "Scan this
folder" door that could not plan, because the web app decided "is this an archive"
with a `.zip` literal.** Five sites across the API had been making that same
decision with the same literal — `bundle_service`'s archive passes,
`library_scan.classify_entry`, `proposal_engine.twin_key` and `_zip_payload`,
`curator_pass._reconcile`, and `archive_service`'s door — which is the third time
this vocabulary was forked, after the import allow-list, the role census and the
bundle rows. The operator's row came from the WEB half, though, and the server was
right: it shipped `blocked_reason: "archive_only"`, `archive: null` and
`rel_path: "… Bandits (44-59).7z"`, and `bundleRows.isArchivePath()` was
`endsWith(".zip")`, so the row fell through to "not scanned" and drew the folder
door over an archive. A cache row that had just been decided afresh rendered the
same way, which is what proved the defect was in the wire mapping and not in a
stale cache.

**There is one table for this now.** `curiarium/api/extension_policy.py` declares
all six archive suffixes — `.zip`, `.7z`, `.rar`, `.tar`, `.gz`, `.tgz` — with two
columns that had no analogue before: `archive_driver`, the stable logical ID of the
reader, and `archive_backends`, an ORDERED tuple of the backends that driver may
run. There are four drivers: `zipfile` for `.zip`, `sevenzip` for `.7z`
(`bsdtar` then `py7zr`), `rar` for `.rar` (`bsdtar`), and `tar` for `.tar`,
`.tgz` and `.gz` (`tarfile`). The three tar suffixes share one driver for the same
reason `.step` and `.stp` share `step`: the ID names the reader, and a suffix is
only how the file happened to be named. `ARCHIVE_BACKEND_CAPABILITIES` declares
which backends can `list` and which can `stream`, and `py7zr` can list but not
stream — which is why `.7z` EXTRACTION depends on `bsdtar` while `.7z` READING
does not. `IMPORTABLE_SUFFIXES` is still 25 (15 model, 9 image and `.zip`): the
upload, mount and URL doors unpack exactly a zip and were deliberately not
widened, so the six archive rows are read by the detector and the extract door
without any door accepting them as a payload. `proposal_engine.ARCHIVE_EXTS` and
`READER_CAPABILITY` became projections rather than their own copies, so
`sorted(ARCHIVE_EXTS)` and `rule_set_tables()` are byte-identical to before and no
digest moved.

**A missing backend is a runtime state, never a boot failure.** A host with no
backend still boots, still declares `.7z`, and records `no-backend` — never
`unreadable` and never absent. An archive row's only door is extract-based, so a
row is offered only for a format this host can extract (`archive_extractable`); a
readable-but-not-extractable archive is a `no-backend` ledger refusal — the ledger
carries a rule, not prose — and the door answers 415 naming the format and the
backend an operator would install. Both
candidate paths are gated — the live walk and the Curator pass — and a cached
candidate whose streaming backend has disappeared is invalidated rather than
replayed.

**The extract door was widened, and the cost is measured.** The decision was to
widen rather than keep it zip-only, because the ticket's evidence requires a
`.7z`, a `.rar` and a `.tar` row each to have a door whose plan is produced.
`.zip` behaviour is unchanged BY CONSTRUCTION: the seam hands the existing
`zipfile.ZipFile` object itself to the caller, same `infolist()`, same `open()`,
same `400 "Invalid zip file"`, and zero subprocesses. `.tar`, `.tgz` and `.gz` go
through one `tarfile` adapter. `.7z` and `.rar` run ONE `bsdtar` child per member
(`-x -O -f <archive> -- <member>`) and one `-tvf` per listing, in 1 MiB chunks,
with the child killed on close, on any exception and when a byte cap trips, and
with the member accepted only on exit 0 AND exactly the declared byte count.
`_ArchiveHandle.read()` is deliberately NOT used: it is bounded in memory for the
16 MiB census cap, so routing a 512 MiB `IMPORT_MAX_MB` member through it would be
a 512 MiB allocation with the caps checked afterwards. Two measured facts made the
`.7z` path safe. `bsdtar` member operands are fnmatch PATTERNS, so an unescaped
`star*.txt` concatenated two members and an unescaped `a[1].stl` returned a1.stl's
bytes; backslash-escaping makes them literal. The three defences are therefore the
escaping, a refusal of an option-looking name, and the
streamed-length-equals-declared-size check.

**Every clause of the new guard has a red-then-green.**
`extension_policy.archive_driver_errors()` is pure and zero-import and reports
EVERY complaint it finds — an archive row with no driver, an archive row with no
backends, an orphan driver, orphan backends, one driver declared with two different
(including reordered) backend lists, a backend outside the capability table, a
backend repeated in one list, and both cardinalities (six suffixes, four drivers).
`gen_extension_table.py` refuses to render in both its write and `--check` modes and
`check_model_table.py` exits 1 on the same say-so, exactly as
`viewer_driver_errors` already was, so `make verify-version` is where a lie reds.

Some gaps remain, and they are named rather than papered over. A plain single-file
`.gz` that is not a tar is still refused by the reader as `unreadable`: it was never a
container this library could unpack, and guessing at it would be a new format. What
changed about it is only that the census now classifies it, so the walk records that
refusal where before it said nothing at all. `.7z` and
`.rar` extraction needs `bsdtar`, so a py7zr-only host can read a `.7z` and has no
door for it. Duplicate detection is deliberately zip-only on both paths — the
cached identity is a central-directory digest and a non-zip equivalent would be a
second digest design — so an identical `.7z` twice is offered twice. A cache row
written on a host that could extract, then served where the backend is gone, still
shows the door; the door then refuses with a 415 naming the format and the missing
backend, and closing that would need a sixth row state, which would change the
queue's arithmetic. Text extraction (`.rtf`, `.doc` and `.docx` are selectable
documents with no reader) is a separate gap and stays one. Three web archive
mirrors stay zip-only or were moved only where the server's own classifier claims
to be mirrored: `ui/archive/archivePlan.ts` still counts only zips as nested
archives, because that is a displayed count this slice did not measure.
`entry_policy`'s two 413 sentences still say "zip entries", deliberately: existing
clients depend on those strings. The schema stays 22 — no migration, no route and
no permission change — so a 6.29.0 database is read as it was written.

## [6.29.0] — 2026-12-13

`Mf-akdr` — **a viewer format now names the loader that opens it and the way that
loader's own coordinates point up.** This is registry phase 1: the five viewer
suffixes (`.stl`, `.3mf`, `.step`, `.stp`, `.obj`) declare a stable `viewer_driver`
ID and an `up_axis` in the one zero-import vocabulary, so the driver is a fact of
the table rather than a second list somewhere in the web tree. The ID names the
driver and not the suffix: `.step` and `.stp` share `step`, because one loader
opens both and a suffix is only how the file happened to be named. Orientation is
a property of the driver for the same reason — a loader and the axis its own
coordinates point up travel together, so the two cannot disagree about which way
is up. The generated artifact now carries `ViewerDriverId`, `UpAxis` and
`VIEWER_DRIVER_IDS`, so `curiarium/web/src/lib/viewerDrivers.ts` has one explicit
key set to implement, with no second handwritten mirror to drift from it.

A false capability now reds `make verify-version` instead of quietly rendering a
table that promises what no code can deliver. The pure guard in
`extension_policy.viewer_driver_errors` reports every lie it can find — a viewer
suffix with no driver, an up-axis outside `y`/`z`, an orphaned driver on a row the
viewer never opens, a viewer row whose role is not a model, one driver declared
with two different axes, and a wrong count of suffixes or driver IDs — and both
`gen_extension_table.py` and `check_model_table.py` refuse the vocabulary on its
say-so. `.step`/`.stp` at one axis stays legal and silent: the conflict is what
duplicate means here, not the repetition. The expected counts are literals rather
than derivations for the same reason the guard exists at all: a projection that
silently shrinks is not an error to any consumer, it just loses a format quietly.
The `curiarium/docs/DEVELOPMENT.md` recipe for adding a format — declare it, add
a driver ID, implement the driver, run the generator — belongs to phase 3, when
the registry itself lands; the archive half of that registry is 6.30.0
(`Mf-cme8`), and that release rewrites the recipe to name the backend list and
the extract door's own backend as well.

## [6.28.0] — 2026-12-13

`Mf-97xo` — **a saved model preview wore a white square in the dark theme.**
A generated preview is a transparent canvas render, and JPEG has no alpha channel, so
the writer flattened it onto `(248, 250, 252)` before encoding. Every card and cover
that showed a stored preview carried that light square in the dark theme. Compositing
the current theme instead was rejected: it bakes ONE theme into the stored file, and
the library offers five palettes. PNG always is the owner's decision — no
JPEG, no theme compositing, no size exception — so the alpha is kept and the card's
own surface shows through in all five palettes.

`Mf-argm` — **a booting API and a dead API looked the same from the shell.**
The API now has a readiness state. `/health` answers **503** with a reason while the
process is booting, and every other route answers 503 with `Retry-After` until it is
ready; a ready API answers 200 as before. A shell that is **already open** renders a
`starting up: <reason>` line and retries `/health` on a single-flight ~2.5 s GET poll,
so it recovers on its own without a reload. A **fresh** browser during boot is still
served the shell by the web image, as always; every `/api` call but `/api/health`
answers 503, so an already-signed-in shell opens on the `starting up: <reason>` line and
a signed-out one is told the API is starting (the sign-in screen states that, without
the reason), and either recovers without a reload. A boot that
fails still exits the process rather than answering "starting" forever. The copy rule
is unchanged where it matters: a 500 stays "we made a mistake" (the caller's message),
a 503 means "not now" and shows the server's own sentence.

### API readiness

- **`apiHealth()` no longer collapses both failures to `null`.** `unreachable` means no
  usable answer (nothing is listening, or `/health` answered something that is neither
  the ready 200 nor the not-ready 503); `starting` means the API answered 503 with a
  reason. The busy 503 (an exhausted SQLite write lock) is unchanged, byte for byte.
- **The starting 503 is recognised by its own header, not by `Retry-After`.** The
  readiness gate mirrors its state and sentence into `X-API-State` / `X-API-Reason`,
  because `assertOk` is synchronous and cannot read a body — and the busy path sends
  `Retry-After` too, so that header cannot tell them apart. `ServerStartingError` is its
  own class with its own sentence; the busy message and the one-shot busy retry are
  untouched.
- **The bar, the login screen and the main-area banner state the three states apart.**
  `API unreachable` / the danger banner only when nothing answered; `API starting up` /
  the warning `starting up: <reason>` only for the 503; nothing once ready. The poll
  lives in `App`, not in the API client, because the App-level suites replace the API
  barrel wholesale.

### Fixed

- **The writer publishes `THUMBS/<asset_id>.png`** (`asset_service.save_thumb_image`).
  `RGBA`/`LA` and palette-with-`transparency` stay `RGBA` with alpha preserved;
  `RGB`/`L` are already storable; a mode PNG cannot carry becomes `RGB`. Encoding is
  PNG at `compress_level=6`, `optimize=False`, published atomically — a temp file
  inside `THUMBS/` then `Path.replace` — and only then is `thumb_version` bumped. The
  legacy JPEG is unlinked best-effort afterwards: PNG always wins, a successful
  cleanup normally leaves exactly one artifact, and an unlink failure leaves two, never
  zero. `THUMB_JPEG_QUALITY` is gone; `THUMB_PNG_COMPRESS_LEVEL = 6` replaces it.
- **One route serves both suffixes: `GET /thumb/{asset_id}.{ext}`.** `ext` must be
  `png` or `jpg`; anything else — `.webp`, an uppercase `.PNG`, a bare `/thumb/<id>` —
  is a 404. Resolution is PNG-first **regardless of the requested extension**, then
  JPEG, so an old client's cached `/thumb/<id>.jpg` keeps working. `Content-Type`,
  `ETag` and `Last-Modified` all come from the file actually opened through an
  explicit suffix map, never from the requested extension and never from a byte sniff.
  The file-grant template is `^/thumb/(?P<asset_id>[^/]+)\.(?:jpg|png)$`.
- **Every sweep is PNG-first and both-extension**, deduped by asset id:
  `ensure_model_thumbnail`, `backfill_embedded_thumbnails`,
  `reconcile_thumb_versions`, `thumb_regenerate.thumb_path` / `thumb_exists` /
  `stored_thumbs`, both `trash_service` delete paths, `cleanup_asset`, and
  `routers/uploads.py::delete_asset_row_only`.
- **`docs/THUMBNAILS.md` is new**, writing down the media type, the reason for PNG,
  the legacy-JPEG story and the measurement below.

### Storage cost

Measured on 100 synthetic representative previews (transparent-background RGBA, a
model-like silhouette with hard facets, soft feathered edges and a drop shadow,
downsampled once to the 1024 px ceiling with identical pixels handed to both arms;
mean subject coverage 58.3%):

| Arm | Mean | Total |
|---|---|---|
| PNG, `compress_level=6`, `optimize=False`, alpha kept | 40.66 KiB | 3.97 MiB (4065.52 KiB) |
| legacy JPEG@90 of the same pixels, composited onto `(248, 250, 252)` | 21.50 KiB | 2.10 MiB (2150.43 KiB) |

That is **1.89×** / **+89.1%** (+1915.1 KiB, +1.87 MiB per 100 previews), and mean
encode time goes from 1.73 ms to 16.58 ms (+14.85 ms per preview). The ratio depends on
how smooth the render is: an earlier variant with smoother shading measured 2.63×, so it
is about 1.9× on this mix and rises toward about 2.6× with smoother gradients.

These are synthetic renders, not the library. A separate N=689 photographic pairing
against the recorded reference baseline was **not reproduced here** — this checkout's
`storage/thumbs/` is empty and no library bytes are present — and that baseline
(512/q88 = 19.14 MiB → 1024/q90 = 40.55 MiB, mean 60.3 KiB) is a JPEG → JPEG comparison,
not comparable to PNG vs JPEG.

### Not a migration

Re-encoding a stored JPEG as PNG would yield a PNG with the white square still in its
pixels: the flattened background is unrecoverable. An image or 3MF preview re-encodes
from the source bytes and gains alpha the next time it is generated; a browser-generated
model preview needs a **fresh browser render**. Existing previews therefore keep serving
as `image/jpeg` with no rename and no rewrite on read — a GET must never write — until
each asset's next write, which publishes the PNG and best-effort unlinks the JPEG.

**No schema change: schema stays 22, no migration.** The route total stays 109 and the
level counts are unchanged; the OpenAPI fixtures carry the new path and `info.version`,
which is 6.28.0 across the source and its four mirrors.

### Upgrade notes

Nothing on disk is rewritten by the upgrade. A restored library whose `THUMBS/` holds
only JPEGs keeps serving them through `GET /thumb/{asset_id}.{ext}` (PNG-first resolution
falls through to the JPEG) until each asset's next write publishes `<id>.png` and removes
the `.jpg` best-effort. A browser-generated preview stays white-squared until it is
re-rendered; an image or 3MF preview regains alpha when it is next generated.

## [6.27.0] — 2026-12-13

`Mf-hjl5` — **Makers & Systems had no way to ask for suggestions.** `GET
/curator/vocabulary/suggest` computes nothing: the queue only populated when something
POSTed the endpoint, which until now was a human with `curl`. A fresh install opened the
queue to "nothing suggested", which reads as "the Curator found nothing" rather than "you
have not asked it yet" — the same class of lie as an empty placement scope that does not
say which empty it is. There are now three answers instead of one, and they are different
facts: a **`vocabulary-suggest` operation** (CONTRIBUTE, `NO_UNDO_WORKFLOWS`, one step,
`declared_paths` = the scope) that a contributor can start from the queue with "Find
makers and systems"; a durable whole-library completion marker in the one settings row
`curator.suggestion_run`, surfaced to the client as `suggestion_run` and never written by
a scoped run; and **two sentences** where there used to be one — "The Curator has not
completed a whole-library suggestion run yet." beside the action, and "The Curator has
looked; no suggestions are waiting." when a run finished and proposed nothing. The marker
is `{"completed_at": <iso8601>}` and nothing else; a row that will not parse reads as
UNRUN, because a malformed blob cannot mean a run finished and a read-only screen must
not 500 over it.

The run reads **cached facts only**. `vocabulary_service._cached_levels` rebuilds the
exact records `proposal_engine.scan_levels` produces — same depth bound (`"."` is the
root, depth 3), same `(name.casefold(), name, kind)` entry order, same path order — from
the folder tree, the managed asset and supporting-file paths, and the Curator's own
`curator_measure` rows, so a suggestion lists no directory, reads no document and opens
no archive. The witness rule is the one mount import already keeps: `Asset.source_path IS
NULL` is managed content, and a row that merely points out of the library is not evidence
about this one. The cost is stated on the screen, not just here: "Reads cached folder,
file and project names. It does not scan storage or open archives." The proof is a golden
input whose live directory, document and archive readers all raise — `scan_levels`,
`read_dir`, `_read_text_suggestions`, `_pdf_suggestions` and `open_archive` — so an
uncached tree cannot quietly become sufficient again, and it pins the parts that are easy
to lose: hidden and app-owned names are invisible, a mount reference is not a witness, an
archive counted in both `asset` and `curator_measure` is one entry, and a drop's `.zip`
twin does not become a sixth drop.

**A finished Curator pass asks for one.** `operations_runner._curator_after_finish` now
submits exactly one suggestion run per FINAL pass, at that pass's own scope, submitted by
`system`, keyed deterministically on the pass id — so a repeated terminal delivery is the
same row and the next pass is a new one. Two things are deliberately excluded: an
EXHAUSTED pass (it submits its continuation and returns, because a suggestion drawn from
a half-seen library proposes half a library) and a pass that did not end `done`. A hook
that fails is logged and the pass is untouched, which is asserted rather than assumed:
the finished row is still `done` with its step result byte-identical. And the failure is
real spend avoided — this is why the marker is a marker and not a re-walk.

**Also recorded, and deliberate.** Three test fixtures that seeded a bare directory tree
now seed the folder rows a scan leaves behind (`_cache_the_tree` in the service suite,
`_cache_the_dirs` in the routes suite, the same block in the folding and signpost
suites): the assertions are unchanged, and the seed had to follow the input contract the
golden test pins. The pinned `WORKFLOWS`/`WORKFLOW_LEVELS` enumerations in four suites and
`docs/PERMISSIONS.md` gained the new workflow row, and the OpenAPI fixture was
regenerated. The in-flight `useOperationRun.ts` change from the interrupted run was
**reverted** to the contract the other three operation doors pin: a double click posts
twice with ONE idempotency key and the server answers the operation the first click
queued. Only the key ROTATION on a terminal reset was kept, because a second suggestion
run from the same mount is a new intent and the old "one key per mount" would have made
it answer the first run forever.

**No schema change: schema stays 22, no migration.** No new route either: the queue's
existing `POST /curator/vocabulary/suggest` is what the operation's step body calls, so a
run asked for by a person and a run asked for by a pass are the same code path. Product
version 6.27.0 across the source and its four mirrors.

## [6.26.0] — 2026-12-13

`Mf-gy8w` — **model previews were drawn Y-up while the printing ecosystem exports Z-up,**
so a correctly-authored STL, 3MF or STEP could lie on its side in the viewer and in every
card that had not stored a thumbnail. STL and STEP carry no readable global up-axis
metadata at all, and 3MF mandates +Z by spec — the app ignored even that. The convention
now has one home, `curiarium/web/src/lib/modelOrientation.ts`: `stl`, `3mf`, `step` and
`stp` are read as Z-up and get `rotation.x = -PI/2`, which is an ASSIGNMENT and not
`rotateX`, so a second application is a no-op rather than a second quarter turn; `obj`
keeps its own Y-up convention and is deliberately left unrotated; an unknown extension is
left exactly as the loader produced it. It is a documented DEFAULT and not a claim about
a file — right for the common case and knowingly wrong for a minority, and the minority
is named rather than discovered. 3MF is the only format here whose spec mandates +Z.
SolidWorks and Inventor write STL and STEP Y-up by default, so those exports will now lie
on their side where they happened to be upright before; 3ds Max writes OBJ Z-up, and
those files were already sideways and still are, because OBJ has never been turned here.
Telling the three apart would need per-file metadata that STL, OBJ and STEP do not carry.
Loading goes through one funnel, `loadObjectFromAsset`, so the live viewer and every newly
generated persisted snapshot use the same orientation; there is no server-side model
renderer to keep in step, the persisted preview being the client's own
`generateModelSnapshot`. The proof is a fixture with three distinct extents — an
anisotropic 8 x 2 x 20 wedge holding the vertex (0, 0, 10) — and never a sphere, because
a sphere's bounding box is unchanged by any rotation and would satisfy an extent
assertion either way up. Only the 20-unit axis can land on Y here, and the assertions go
past dimensions: the STL case requires the tracked vertex at (0, 0, 10) to arrive at
(0, 10, 0), the 3MF case requires its world CENTRE at (0, 10, 0) because its build item
translates +10 in Z and so proves the whole build item turned with the root, and the OBJ
case is the unrotated negative control that holds both the size and that same vertex
still at (0, 0, 10).

`Mf-6xue` — **the browser rendered every preview and saved none of them.** The client
rendered the model, produced a `data:` URL, and then tried to `fetch` that URL to get the
bytes back; `connect-src 'self'` refuses a `data:` fetch, so the request never left the
browser, the persist `catch` swallowed the refusal with a `console.warn`, and every
session re-rendered every model it was about to show. The decode now happens in-process —
`curiarium/web/src/lib/snapshotDataUrl.ts` parses the data URL, `atob`s the payload and
fills a `Uint8Array` into `Blob([bytes], {type: "image/png"})` — so no transport is
involved and there is nothing left for a CSP directive to refuse. The bytes are POSTed to
`/asset/<id>/thumbnail-generated`, and the MIME is load-bearing rather than incidental:
the endpoint refuses a part whose declared type is outside png/jpeg/webp with a 415, so
the decoder returns an `image/png` Blob and not an untyped one. The decoder throws rather
than return a zero-byte Blob — on a non-`data:` URL, a missing or wrong MIME, a
percent-encoded payload, invalid base64, and a payload that is only whitespace. The CSP
is **unchanged**: `connect-src` is still `'self'`, and the fix is the client's, not the
policy's. Measured in a browser with a CSP violation listener installed before any
render: 3 renders produced 3 `securitypolicyviolation` events and left `thumb_version` at
0 with no thumbs on disk; after the fix, 3 renders produced 3 generation POSTs, 0
violations and `thumb_version` 1 on all three assets, and a fresh second session loaded
the stored thumbnails with zero canvases. The old suite was green with the bug present,
because the test net guard classifies a `data:` URL as local and the suites already
stubbed `fetch` on top of it; reintroducing `fetch(image)` now fails three of the new
tests.

**No schema change: schema stays 22, no migration, no new route.** There is not one line
of API code in this batch — the persisted preview rides the
`POST /asset/{asset_id}/thumbnail-generated` route that already existed, and the stored
`thumb_version` that proves the save is the column migration 013 added. The changed
surfaces are web-side: `modelOrientation.ts`, `snapshotDataUrl.ts`, `ModelViewer.tsx`,
`review/bundleCovers.ts`, their tests, the two README preview-table rows that state the
convention and the save, and the removal of the two known-gap bullets that said previews
are drawn Y-up and are never kept — both of which this release falsifies. The CSP is
byte-identical: `security-headers.conf`, `frame-headers.conf` and the header script were
not touched.

**Also recorded.** `Mg-xmzu` was FILED rather than folded in: a preview persisted by an
older build keeps the old Y-up orientation until it is re-rendered. The v5.1 lineage
posted its worker Blob straight to the thumbnail endpoint, so an installation upgraded
from that lineage can hold browser-rendered previews made with the old orientation. A
stored thumb carries no provenance discriminator and there is no DELETE-thumb route, and
a blanket clear would also delete 3MF embedded publisher artwork, so the ticket is linked
to `Mf-19zj`, which owns re-rendering an existing preview. One `make verify-fast`
followed each integrated-`main` merge: after `98bee044`, API 3740 passed / 8 skipped and
web 287 files / 4486 tests; after `bc5c3b88`, API 3740 passed / 8 skipped and web 288
files / 4498 tests. The batch's single full `make verify` follows this commit.

## [6.25.0] — 2026-12-13

`Mf-5i2v` — **the chip's clock could stop for good.** The idle cadence added in 6.19.0
re-armed itself from inside an effect whose only trigger was a `pollTick` state that
advanced when a read SETTLED, and the `inFlight` early return in `read()` advanced
neither, so the first tick that landed while a read was in flight armed no further
timer and the chip sat on stale text for the rest of the session. It bit exactly when
work was running, because the shell's own submit-time forced read fires at the exact
moment a scan starts walking — the API's slowest window — and that correlation is why
three separate reports of one defect read as a rendering bug. The cadence is now a
`window.setInterval` armed by its own effect and cleared by that effect's cleanup;
`pollTick` is deleted, the state and both setters with it, so nothing inside `read()`
can stop the clock: not an early return, not a pending request, not a failure. The one
thing that still stops it early is a 401, which clears the interval, nulls the stored
id and disarms the hook so no later render can re-arm it. `inFlight` becomes
`inFlightSince`, a DEADLINE stamped at issue: an ambient trigger is dropped only while
the newest set is younger than `READ_SET_DEADLINE_MS`, which is derived from
`ACTIVE_WORK_IDLE_POLL_MS` rather than declared as a second tunable, because a status
read unanswered for one whole idle interval is a lost request and not an in-flight one.
Two sets can now be outstanding at once, so painting is a MONOTONE watermark
(`paintedSeq`): a superseded-but-alive answer is still the freshest truth the hook
holds, so it paints, and only an answer at or below the watermark is stale. Measured in
a browser before the fix: 45 s — 3.75 idle intervals — of "No work running" with a
running row in the ledger and zero further `/operations` requests after the first.

`Mf-509l` — **a busy database blinded the bar.** `Mf-znzp` made an exhausted write
retry answer 503 with `ServerBusyError` and `Mf-ciwr` gave the chip an idle cadence;
neither owned the seam, and the seam was the hole. `useActiveWork.ts` tested only
`UnauthorizedError`, so a busy answer fell into the generic catch, set `error`, and
`showsActiveWork()` went false — measured on 6.24.0 as the chip disappearing at +22.1 s
while a `running` row sat in the ledger. The rows were never the problem: the generic
catch already keeps `active`, and `setError` is what withheld the chip. A
`ServerBusyError` now keeps the last-known rows and the failed count and marks the chip
stale instead, in a branch below the 401 check (a revoked session outranks a busy
server) that touches no field the clock reads. The mark is in the visible text, which
is the accessible name — `Extracting · 2 of 4 (stale)`, `1 failed (stale)`,
`No work running (stale)` — and in a dashed, 65 % opacity tone class, so freshness is
never carried by colour alone. The next good read clears it. A 401 still signs the
operator out, a plain 5xx still withholds the chip, and a busy answer with no earlier
paint renders nothing rather than inventing a status out of a read that never landed.

`Mf-ali3` — **"Scanning · 0 of 1" was not a fraction.** The chip counts operation STEPS,
and a library scan is one step, so the run read as a job count the owner then had to
decode. `steps.length <= 1` now prints the verb alone and more than one step keeps the
fraction, `Extracting · 2 of 4`. The rule is on the count and never on a workflow list,
and the measured planner counts say why: extract is 2 steps, relocate and
regenerate-thumbs are data-dependently 0 or 1, so no static name list could classify
them. A one-step run now reads the same before, during and after its only step, so the
wording never flips mid-run, and a failed count still outranks it.

`Mf-6olg` — **the Scan button stopped exploding the library header.** `ScanStorageAction`
mounted `OperationPanel` inline in the page head's `.page-actions`, a flex row with no
width of its own, so pressing the trigger rendered the whole plan there: measured in a
browser, the head went 46 px to 226 px with one review node in the action row. The review
is now a `ScanDialog`, mounted by the host as a SIBLING of the page head and titled
`Scan the library` or `Scan '<scope>'`, whose body is the operation review, whose foot is
Cancel, and whose confirmation stays the review's own action. It closes on the panel's
`onSubmitted` only, so a refusal stays readable in the dialog that asked for it, and
focus returns to the control that opened it. The title row holds one
control and at most one line of status in four states: idle shows the surface's own
label, planning keeps it `loading`, the running state is an inactive `Scanning` (disabled
AND `aria-busy`, never a disabled primary without a reason), and the 600 s whole-root
cooldown is a disabled state whose visible reason names when it frees up — "the next one
is allowed at HH:MM:SS" — rather than a refusal discovered after the press. The client
mirrors `whole_root_scan_blocker` from one bounded read,
`GET /operations?workflow=library-scan&target=`, and the server's 429 stays
authoritative: it now lands inside the dialog.

**No schema change: schema stays 22, no migration, no new route.** All four commits are
web-side — `useActiveWork.ts`, `ActiveWorkChip.tsx`, `operationView.ts`, `ScanDialog.tsx`,
`useScanDoor.ts` and `LibraryPageHead.tsx` — and the one request the scan door adds rides
the `GET /operations` read the ledger already answered.

**Also recorded.** `Mf-e1jc` was FILED rather than folded in: `useOperationsQueue`,
`useMountImport` and `useLibraryScan` share the settle-keyed re-arm and carry no
in-flight latch, so none of them can freeze the way this chip did, but a status read
that never settles still stalls all three loops that re-arm on settle — the fix is a
transport deadline on those reads, not another counter. The batch pays the full gate
once and not twice: the fast gate on integrated `main` reported API 3740 passed / 8
skipped and web 285 files / 4470 tests (154 s and 53 s of test time), and the batch's
single full `make verify` and its one CI dispatch follow this commit.

## [6.24.0] — 2026-12-12

`Mf-5uvj` — **placement says MOVED, never FILED.** "File projects into their folders"
was a button whose verb and its noun were the same word: in a product whose entire
subject matter is files on a disk, "file" reads as the object as readily as the act, and
the action it actually performs — a project FOLDER moving under the folder of the maker
who made it — was nowhere in the sentence. Every placement verb is now move / moved /
moved under, and "under" is the preposition throughout: placement names a folder's
PARENT, so a project is moved *under* `Thingiverse/`, never *into* it. The noun is
untouched — a file is still a file, "Add files" is still right, and the person is still
a **maker**. The counted outcome counts **destination folders**, not makers: **"Move 8
projects under 3 folders"**. A placement destination can be a site folder
(`Thingiverse/`) as well as a maker folder, and calling a site a maker would be a new
mistake in place of the old one. The action keeps its own name — **Move projects under
their makers** — and so does the workflow's short name, **Move under makers**.

**One constant, so the chip and the dialog cannot drift.** `operationView.ts` owns
`PLACEMENT_ACTION_LABEL` (`Move projects under their makers`, the dialog title), and the
toolbar chip is `PLACEMENT_ACTION_OPEN_LABEL` — that string plus the ellipsis that
promises a dialog — while the project page's per-project button is its own
`PLACEMENT_PROJECT_ACTION_LABEL` (`Move this project under its maker…`). No surface
hand-types the sentence beside another surface's copy. The panel's own nouns followed:
the subject is "the move", a cancelled run says `Move cancelled. Nothing moved.`, the
fold is `Undo this move`, and the progress region is announced as `Move projects under
their makers`.

**The server's sentences moved with it**, because a review the operator reads verbatim
is copy: `will be moved under {destination}/`, `will be moved to the top level of the
library`, `would be moved under "X" if "X" were confirmed`, `nothing can be moved: N
row(s) are refused`, `nothing to move: … and are not moved separately`, and the bundle
create's shape refusals (`nothing is moved - the folder stays where it is`). One sentence
is the owner's own vocabulary rather than the ticket's first draft: a row already at its
destination reads `already in place: "{key}" is where placement wants it`, because
"already moved" would describe a move that did not happen. `_bundle_filing` and its
`filing` local keep their names: a private name is not copy, and renaming a helper this
module's own tests read buys nothing. The one local that did carry the verb,
`filed_under`, is now `placement_sentence`.

**Two guards, both proved to bite.** `curiarium/web/src/lib/noFilingVoice.test.ts` scans
every non-test `.ts`/`.tsx` under `src/ui` and `src/lib/api` for the seven retired
placement phrases and prints `file:line` for a hit; it allows the noun, allows `unfiled`
(the library-root asset scope — a place a file is NOT, not an act performed on one) and
allows the wire tokens `file-archive` and `kind: "file"`, which no screen says aloud.
`curiarium/api/tests/test_copy_voice.py` calls `_relocate_sentence` in all four of its
shapes and `_bundle_filing` on each of its eight refusal branches, and greps the service
source as a second assertion so a docstring cannot drift back.

**The docs say the word the button says**, because a README that links to a page naming a
retired label is worse than no link: `README.md`, `THE_CURATOR.md` ("Its action label is
**Move under makers**") and `docs/PERMISSIONS.md` (the bundle create's `will be moved
under <Maker>/`, the `relocate` row, and the browser's door).

**A cost, accepted and named.** A bundle create's `plan_digest` moves, because the
sentences it hashes moved — the same consequence `Mf-94h6` recorded when the placement
block first reached that digest. No schema change, no migration, no new route: schema
stays 22.

**The README got the copy-edit the rename exposed.** Twenty passages whose sentences were
wrong or whose alt text quoted the retired label are applied as written, including the
cold open ("Finding a model again is the pain, and you cannot find what has no metadata"),
the secrets table that contradicted its own five rows, and the absolute "remote fetches
are the link imports you start", which ignored the IdP token exchange. Three passages are
not applied as written, because the note's replacements were themselves untrue:

**The CephFS gap said the gated test had never been exercised against a real mount, and
that is false.** It has been run there and passed (`Mf-yzts`), and several operation
workflows have run end-to-end on a Ceph-backed test library. What has not is the whole
chain — scan → Curator → snapshot → restore → place → undo — so the bullet now says that,
and that it is ticketed, instead of claiming nothing has been tried.

**The OIDC bullet's replacement implied a locally created admin can sign in through SSO.
It cannot**: identity binds on `(issuer, subject)` and the only identity insert path is
`provision_or_link`, so a local admin's first SSO login mints a NEW account at the
default role. What is true, and what the bullet now says, is that no claim can grant
admin, SSO cannot create the first administrator, and a claim never rewrites a role set
locally — so an SSO account promoted to admin keeps it.

**The group-tree gap is gone, not renamed.** It said placement left a project page
without its group tree; `Mf-g0ut` fixed exactly that in 6.23.0, so the bullet described a
bug the previous release had already closed, and a fixed bug under "Known gaps" is the
worse failure. The selling point it was hiding — the group tree travels with the project
— is now in the Curator paragraph that describes the move.

Verified on the host: **API 3740 passed / 8 skipped**, **web 282 files / 4428 tests**.

## [6.23.0] — 2026-12-12

`Mf-g0ut` — **filing a project now carries its recorded folder, and a stale root
heals on the read that needs it.** Moving a project's folder used to leave the
`_bundle` marker naming where the project no longer was, so the next read
described a project that had walked away from its own marker.
`curiarium/api/marker_paths.py` is the one projection that fixes it, and
`move_service` calls it once per move: it rewrites exactly the marker fields that
NAME the project's own folder — `key` when it holds a path (an identity such as
`zip-project:` or `archive:` is not a path and is left alone), `rel_dir`,
`cover.rel_path`, `archive_extract.twin`, `archive_extract.archive` and the
top-level `archive` — and only for a directory equal to the moved folder or below
it on a segment boundary, or an exact file match. It deliberately touches nothing
group-relative (`groups` is read from the walk root, so projecting it would turn
`Group A` into `Thingiverse/Alpha/Group A`), nothing archive-relative
(`common_root`, the listing's `groups`, `planned`, `resolved`, `fingerprint`),
nothing id-valued (`cover.asset_id`), nothing provenance, and nothing legacy: the
`_archive_project` block and the print settings come out byte-identical. Undo
restores what it can by replaying the reversal through the same projection — a
path inversion, not a saved copy.

**`/project/{id}/bundle-drift` answers from the project's CURRENT root.** When the
recorded root holds no asset row, the read re-derives the root from the project's
own member paths — the recorded root's leaf is what a filing preserves, so
`import/Alpha` becomes `Thingiverse/Alpha` — asks presence once more at the healed
root, and answers there. Rows written by 6.21.0 with a stale `rel_dir` are
answered correctly with no migration, and the GET writes nothing: the marker stays
stale on the server and only the read heals, so nothing beneath a reader changes
under a request that only asked to read.

**Two costs are accepted and named rather than hidden.** A folder that was
RENAMED as well as moved cannot heal from the leaf alone, so it keeps the en dash
— as does a project with two same-named candidate folders, or one holding a
member from outside its only candidate: unknown, never a guessed root and never a
false `0`. And a healing read costs 5 statements where a healthy one costs 3 (the
stale-root SELECT, the membership SELECT the heal needs, and the SELECT at the
healed root), because the heal is computed per request instead of stored.

`Mf-5u29` — **a cached placement row with no facts is no longer called
"unreadable", and one reason is one line.** The classifier put every facts-less
row in one bucket, so an absent facts payload — a refusal a pass wrote on purpose
— was indistinguishable from a corrupt one, and a library-wide review listed
every group subfolder and every `_source` folder as refused with "the cached facts
are unreadable". `placement_service` now names four states: `decided`,
`not-candidate`, `never-measured` and `unreadable`. Only the last is a fault, and
only it sets `error`; a row inside the project's own tree is simply not a
placement candidate, and a row the Curator has not measured yet says so. Which
refusal reading lands in which state is pinned exhaustive against the engine's own
`REFUSAL_RULES`, so a new refusal rule cannot fall silently into the fault bucket.

**The sentences are path-free on purpose, and that is what lets them group.**
`"inside the project's own tree, so it is not filed separately"`, `"the Curator
has not measured this yet - run a pass"` and the unreadable sentence (which
interpolates the error text and nothing else) carry no path, so identical reasons
collapse into one counted line instead of one line per row. The wire carries the
count twice over: `placement.not_candidates` counts the rows that are deliberately
not placement candidates, which is a different fact from `refused` and from
`stays`, and each excluded entry carries `count` and `paths` beside its `path` and
`reason`, filled by a model validator so a workflow that does not group still
satisfies the invariant. The review renders ONE span per grouped reason — `7 rows:
inside the project's own tree, so it is not filed separately` — and puts the
group's members in a `data-*-excluded-paths` attribute (`data-review-excluded-paths`
under the review's own prefix) rather than in the sentence.

`Mf-4nqm` — **a browser that never held a credential is never told its session
expired.** A fresh browser's shell reads answer `401` with nothing stored, which is
not an expiry; the sign-in screen, or the first-run setup screen, is already the
answer to it. The classification is one witness read before the credential is
cleared: whether an access OR refresh token existed when the `401` arrived. With
no witness the dead credential is still cleared and the request still fails, but
no toast is raised at all. A session that WAS valid and is now refused still says
so — "Your session has expired. Please sign in again." — exactly once.

**"Exactly once" is a latch set before the emit, which is why the burst stops
stacking.** The old guard was React state read inside the callback that closed
over it, so every `401` in one commit read `false` before React had committed and
each announced the same expiry: several concurrent readers, several identical
toasts over the sign-in screen. The latch is a ref now, set before `notifyError`,
and the callback's dependencies are empty, so the first `401` of a burst wins and
the rest are silent; a new sign-in re-arms it, so a second expiry in one mount is
not swallowed. The toast was already dismissible — an X wired to `dismissToast`,
untouched by this change — and nothing re-raised it, so the stacking was the only
defect, and the fix sits at the source of the emit rather than in the toast store.

`Mf-oglq` was filed during this batch's own review: `_relocate_sentence`'s moves
clause still promises "each refusal names the path and the reason it cannot move",
which a grouped exclusion list no longer literally does, and `THE_CURATOR.md`
quotes that sentence verbatim. It is a wording debt owed, not a behaviour change,
and it is recorded rather than quietly re-worded inside a release that already
changes the shape of the list it describes.

**No schema change: schema stays 22, no migration, no new route.** The last
migration is still `library_vocabulary`, and every change here rides a route that
already existed. Verified on the host: **API 3737 passed / 8 skipped**, **web 281
files / 4422 tests**. The product version moves to 6.23.0 in
`curiarium/api/version.py`, its three npm mirrors (`curiarium/web/package.json`
and both `version` fields of `curiarium/web/package-lock.json`), and
`info.version` in the OpenAPI fixture, which is regenerated rather than
hand-edited.

## [6.22.0] — 2026-12-12

`Mf-e0gt` — **the place is now documented, and its staff have names.** Three
reader-facing artefacts. `curiarium/docs/THE_CURATOR.md` is the canonical feature
page, and `curiarium/docs/STAFF.md` is the roster: The Curator, The Registrar, The
Porter, The Archivist, The Conservator and The Auditor, each mapped to code that
already existed and each given the one thing it will not do. This is documentation
only — no module, route, `data-*` attribute or test was renamed for the metaphor,
and the engine still answers to `curiarium/api/proposal_engine.py`.

**The feature page is written as the argument for the feature, because discovery
does not exist without it.** A collection has two shelves. The disk is where bytes
live and stays boring on purpose — maker, drop, group, browsable by any file
manager, with no meaning smuggled into a folder name — and the catalogue is where
meaning lives: the project carries the maker, the system or series, the licence and
the source, which is what makes search and facets possible. Folder names are a
terrible metadata store, and nobody hand-types metadata for 100,000 files, so the
Curator is the metadata step that makes discovery possible at all.

**The structure section names the case that decides the design: `Fat Dragon Games/`
is the folder, but `DragonLock` is a system in the catalogue, never a folder.**
DragonLock ships from two makers, so no folder name could be right even spelled
correctly. Disk gets the maker, the catalogue gets the system, the series and the
licence, and a folder never moves merely to tidy the tree. The evidence section
writes the engine's own ladder — `_MAKER_RANK`, ancestor then document then
name-declared then name-token then creator then system-default — in a reader's
language, and the cost section carries the measured `Mf-nogz` warm/cold pair and
the `Mf-sfid` corpus figures with the 1.8 GB sample size stated in the same
paragraph as the arithmetic derived from it.

**The top-level README now opens with the place and its staff, above the product
paragraph rather than buried under Features**, and its version badge says 6.22.0
where it had been left at 6.2.0. Both pages are rows in the README's documentation
map, in `curiarium/docs/README.md`'s authoritative table, and in the "Where to read
next" tables in `AGENTS.md` and `CONTRIBUTING.md`. The README has no such table —
its map is the guard-pinned documentation map — so that is where its rows went.

The product version moves to 6.22.0 in `curiarium/api/version.py`, its three npm
mirrors (`curiarium/web/package.json` and both `version` fields of
`curiarium/web/package-lock.json`), and `info.version` in the OpenAPI fixture,
which is regenerated rather than hand-edited.

## [6.21.0] — 2026-12-12

`Mf-94h6` — **filing a project folder under the maker or site folder placement
already proposed is an approved operation.** `relocate` was a `WORKFLOW_LEVELS` row
with no planner, documented as something a client could not start; it is a workflow
now, with one door and three targets: `""` files the whole library, a directory files
what sits below it, and `params={"paths": [...]}` names an explicit selection. The
destination is the Curator's own `proposed`, whether a row moves is the engine's own
`moves`/`in_place`, and every question about a PAIR is `move_service.preflight_refusals`'
answer, so this module owns no second copy of a rule another module already holds.

**The selection is a FILTER over the library-wide answer, never a re-scope.** A
destination is a top-level folder, so deciding a row inside a scope would propose
`import/Pool/Artisan Guild/x` rather than `Artisan Guild/Pool`. `_plan_relocate`
therefore asks `placement_service.decisions` at scope `""` and filters the returned
paths, and an explicitly named path that no pass has measured is still selected — then
refused by name, because the operator asked about that path and silence would be a lie.

**The review carries ONE sentence, so its counts and its reasons cannot disagree.**
`_relocate_sentence` builds it: with moves it reads `"{moves} project(s) move, {stays}
stay, {refused} refused - each refusal names the path and the reason it cannot move"`,
with the noun singular at one; zero moves with refusals reads `"nothing can be filed:
{refused} row(s) are refused, each with its reason below"`; and zero of both reads
`"nothing to file: {stays} row(s) are already where placement wants them"`. The two
zeros are two different facts, and the sentence is the server's — the web client
renders it verbatim rather than composing a paraphrase.

**A row already where placement wants it plans zero moves and says why in the
engine's own words.** The `answer.in_place` branch puts the decision's `evidence` into
the review's `stay` reason verbatim, because "no evidence" is never a silent move. A
zero-move plan is served `200` WITH its review: the review is what the operator needs
to read, and a `409` could not carry it. On the web side `operationView.planOutcome`
returns `{kind: "nothing", reason: placementNothingReason(review)}` when
`review.moves === 0`, and that reason is the SERVER's — a client that invented one
could disagree with the plan it describes.

**A maker who is only a SUGGESTION does not get to name a folder.** The refusal reads
`"{path}" would be filed under "{maker}" if "{maker}" were confirmed, but it is only a
suggestion, so nothing moves - confirm the maker first at /review/vocabulary`, and it
carries `{"path", "name", "href"}` with `href: "/review/vocabulary"`, so the review
renders the server's own door to the queue instead of inventing one. The same boundary
holds in `_bundle_filing` for the import path. This refusal is load-bearing rather
than belt-and-braces, for the reason the next paragraph records.

**The engine's consent boundary turned out not to be structural, and the round-1
oracle refuted the assumption that it was.** `ancestor-maker` reads an existing folder
as container evidence and returns that folder's OWN spelling for an unconfirmed
container, so a row nested under an unconfirmed folder gets `proposed` naming that
container with `moves == 1` — while the same decision's evidence line says the name is
demonstrated by the drops "but is not a declared maker, so no new folder is named".
Trusting that answer would have made the planner create a folder named after an
unconfirmed name. The planner's refusal in `_plan_relocate` (and `_bundle_filing`) is
what actually holds the boundary, and the test asserts the engine really does answer
`moves == 1` before it asserts the planner refuses it — so the boundary is pinned at
the point of action, where it really lives.

**Placement never renames an existing folder.** The `ancestor-maker` branch proposes
`os.path.basename(ancestor_path)` — the existing folder's own spelling — so a confirmed
spelling never silently re-cases a folder on disk; `maker` still carries the canonical
display, and the paired-spelling case is `casing-variant`, which runs before this
branch.

**Every pair question is `move_service.preflight_refusals`' answer, asked one pair at
a time so each refusal keeps its own path and its own sentence.** New in this release
is `case_only_collision`: two folders whose paths differ only by case cannot both exist
on a case-insensitive filesystem, so it is refused at plan time, and it deliberately
does not shadow the existing `destination_exists` verdict, which keeps its precedence
and its status. Beside it are a destination already taken (`destination_exists`), the
`MAX_RELOCATE_MOVES = 400` cap (a `409` naming the count and telling the operator to
narrow the scope), and `_project_root_above`'s refusal, which names the project the
destination would land inside and states that "a project is never filed inside another
project". Every exclusion also lands in `review.excluded` with the same reason, so the
list the operator reads and the sentence the review states cannot drift.

**A bundle create files at import time, before the operator approves.**
`_plan_create_project_from_bundle` gained an import-time move step: a bundle that knows
its destination says `will be filed under <Maker>/` BEFORE the click, via
`_bundle_filing`, and prepends a `move` step whose shifted indices every later step
reads. When it does not file it states why in the same block — already exists, not
measured, stored facts it cannot decide from, archive-only, undecided, a suggested
maker, or already filed — because a review that shows no move step and no reason is the
false state this shape exists to prevent. `_move_path`'s `dir` branch was extended so
`path == source` reads sanely.

**Undo folds the run back through the move ledger, in an order that is load-bearing.**
`_undo_relocate` restores the folder rows the move step retired FIRST — the row rewrite
takes `parent_id` from the row at the old parent path, so restoring later would leave
children pointing at the grandparent — then folds the landed pairs back through
`move_service.undo_ledger`, staging the `operation.undo` audit row INTO that
transaction; then it retires the folder rows for the directories the move created (only
ones gone or empty, via `retire_gone_folders`), and stamps `undo_state = undone` LAST.
It is resumable, not atomic, and `AlreadyUndone` is tolerated so a run that folded and
died leaves a retry to finish the rest.

**A plan opens no archive and reads no bytes.** It answers from the `curator_measure`
facts a Curator pass already stored, and `review.placement.archive_reads` is `{"read":
0, "cached": N}` on the wire, so "this plan opened nothing" is a fact the operator can
check rather than a promise in a comment. The `cached` count is deliberately not read
off the decision's own `harvest` key: `proposal_engine.placement()` declares that key
as `None` and only `placement_rows` fills it, so reading it would be a counter that is
structurally always zero.

**The web surface opens one panel and no second render path.** `ProjectsToolbar`
carries the "File projects into their folders…" control, `ProjectsIndex` and
`ProjectPageHeader` mount `PlaceDialog`, and the dialog hosts `OperationPanel
workflow="relocate"` — so the panel decides the outcome and there is no second plan
over one intent. `relocate` was added to `OPERATION_WORKFLOWS` (the twelve workflows
the ledger carries), `actionLabel`, `planOutcome`, `workflowLabel` and `WORD_SHAPES`,
and the panel's coverage test runs in both directions, so a workflow added without a
case fails.

**No schema change (22 stays 22), no migration, no new route.** The `placement` block
rides the existing `POST /operations/plan` review and is `Optional` on
`OperationReviewOut`, so every workflow that does not answer from the cache has a
byte-identical review and an unmoved plan digest; a bundle create gains the block, and
its digest moves — which is stated here rather than left to surprise anyone.

**Undoing a batch that CREATED a pointed-at maker is a skip, not a 500.** The mirror
of the merge case: when a later batch adds a system naming a maker an earlier batch
created, undoing that earlier batch deletes the maker under a row that still
references it. `system.maker_id` carries no `ON DELETE`, and the failure lands at the
undo's own commit — outside every per-entry guard — so the whole report was lost to
`sqlalchemy.exc.IntegrityError (sqlite3.IntegrityError) FOREIGN KEY constraint failed`
on `DELETE FROM maker`, and `POST /curator/vocabulary/undo` answered 500 instead of
the documented skip. The undo now asks which systems point at a maker before removing
it, and reports exactly one skipped entry instead: the maker stays, `restored` is 0,
and that entry's reason names the systems holding it — `the system 'Kestrel Grid'
still points at it, so the maker cannot be removed` — because `VocabularyUndoSkipOut`
carries only `id` and `reason` and a field of its own would be dropped on the wire.
The block is a fact about the library at that moment, not a permanent one: undoing the
system's batch first lets the maker's batch undo cleanly afterwards. A created SYSTEM
row stays unguarded, because nothing in the schema references `system.id`.

## [6.20.0] — 2026-12-11

`Mf-1j77` — **a signpost lexicon: the engine knows what an English company name
looks like, and that is only ever a HINT.** The review queue proposed every token run
the tree demonstrated, so one three-drop family arrived as six overlapping rows and
the name worth confirming sat below four that were substrings of it. A new
zero-import sibling, `curiarium/api/maker_signposts.py`, carries two generic English
word lists and three pure functions over an already-folded token list — `points`,
`category`, `annotation` — and `maker_vocabulary()` now emits a third accumulator,
`suggestions`, beside `makers` and `candidates`.

**What the ranking is.** A positive word scores `+1`, and `+2` when it ENDS the run
(`… Forge`, `… Studios`): a company suffix is the strongest signpost English has. A
negative word scores `-2`, and `-3` when it ends the run (`… Rider`, `… Terrain`),
because a part word at the end says the whole name is a piece of a set. Only one end
bonus can ever apply, so a longer run cannot buy rank. `suggestions` is ordered by
tier (`documented` before `tree`), then points, then witness count, then fewest
tokens, then name — the collapsed list is one record per NAME, which is what turns
eleven runs into five. `candidates` is unchanged and still reports every honest run.

**`suggest()` writes from `suggestions` and is UPSERT-ONLY.** A name the collapsed
list stops proposing keeps the `suggested` row it already had until the operator
REJECTS it, so an upgrade does not silently shrink the queue. If a name you expected
to see is now ranked below the fold rather than absent, it is still there; if a noise
row persists after this release, reject it once and it stays gone.

**The negative list's job is not a filter, and this release does not claim it is.**
The ticket assumed `supported rider` and `crew 1..9` were being proposed because no
negative list existed. Measured: `maker_tokens()` already returns `[]` for every one
of them — `MAKER_STOPWORDS` refuses any run containing `supported`, `crew`, `base`,
`pack`, `set`, `model`, `vol` or `bundle`, and a one-token run is never mined at all.
The two jobs the negatives really do are (1) **winner-steering** — a
`Grimhollow Forge - Dragon Rider` drop also mines `dragon rider` and
`forge dragon rider`, and the negative words send those to the bottom — and (2)
**annotation**, which tells the operator *why* a name looks like a part.
`MAKER_STOPWORDS` is untouched.

**A name of nothing but vocabulary is a category, not a maker.** `Miniatures`,
`Models` and `Studio Miniatures` are dropped from `suggestions` and nowhere else: they
remain candidates and containers, so no placement decision changed. `placement()`
still reads `makers`/`candidates` only, and a document that NAMES a maker still
outranks any signpost.

**Per-library additions are settings, not source.** `GET`/`POST /settings/curator`
sit beside the four numbers, they are JSON-encoded lists on two appconfig keys
(`curator.signpost_words`, `curator.signpost_anti_words`), and they are folded,
stripped, deduped and capped (200 words, 40 characters each) on the way in. A word in
BOTH lists is a `422`, not a stored contradiction; a comma-joined string is refused
because a comma string cannot survive a word containing a comma. Additions EXTEND the
built-ins — they never replace them — and the API serves the built-ins under
`signpost_defaults` so the screen can say whose word is whose. A signpost save
re-ranks and re-annotates but re-decides nothing: it is deliberately not a
`vocab_revision` reason, so it does not throw away a cached decision or open an
archive.

**The annotation is a row FIELD, not a sixth evidence kind.** Every `GET
/curator/vocabulary` row now carries `signpost` — `points`, `ends_with`,
`starts_with`, `part_words`, `operator_words`, `category` — computed on READ from the
row's suggestion key (`vocab_key` of the canonical name) and the effective lexicon, so
there is no column, no migration (schema
stays 22) and no walk. The closed evidence enum stays closed: it says where a name was
SEEN, and a hint is not a sighting. The web client composes the English
(`signpostHint`), so the API and the screen cannot disagree about wording.

**The queue ranks by hint by default.** The Suggested tab opens in a new `Rank` order
(the same control offers `Impact` and `Name`); the operator's explicit choice then
sticks. Each row shows its hint under the impact sentence.

`Mf-qkkg` — **two spellings of one name are one suggestion, and two names that look
alike are a question, never an action.** `V3LLM00R Forge` and `Vellmoor Forge` are
one maker; `Grimhollow` and `Grim Hollow Forge` are two names a person should be
shown side by side before anyone decides. Those are two DIFFERENT mechanisms and this
release keeps them apart: a fold may apply at write time, similarity may never apply
at all.

**TWO KEY SPACES, and the leet fold lives in exactly one of them.**
`proposal_engine.vocab_key()` is `_vendor_key` plus a digit fold (`3→e`, `0→o`,
`1→l`, `5→s`, `7→t`, `4→a`, `8→b`, `9→g`) applied ONLY inside a token that also
contains a letter, so `v3llm00r` becomes `vellmoor` while `Bot 1`, `Wave 5` and
`Set 0` keep their numbers. `_vendor_key`, `fold_name`,
`vocabulary_service.fold()` and `maker_signposts.fold_word()` are unchanged byte for
byte. That is deliberate: `_vendor_key` keys placement — `LibraryVocabulary.makers`
/`systems`/`rejected`/`aliases`, `_variant_reason`, `placement_variants`,
`placement()` — and a `1→l` there would collide `Bot 1` with `Bot L` and `Wave 5`
with `Wave S` inside product and part names, across every placement rule. The fold
is used by four things, all of them on the suggestion surface: the
`suggestions` collapse, the suggestion ROW identity (which is also where the
duplicate checks and a refused pair's key come from), the similarity keys, and the
`signpost` annotation a row is read with. That fourth one is what keeps ONE name to ONE
score: a row's identity IS its vocab key, so ranking it in fold space gave `W0RKS
Lantern` a `0` on the wire while the engine ranked the same name `starts_with: works`,
and the queue's default `Rank` order sorts on the served number. `makers` and `candidates` are built in fold space
and are byte-identical to before, so `placement()` cannot move a row because of this
release.

**The ticket's own example was measured, and the measurement wins.** It claimed
three spellings of one name produce three candidates. They do not: case and
whitespace already fold in `_vendor_key`, so `V3LLM00R Forge` / `Vellmoor Forge` /
`vellmoor  forge` are TWO suggestion keys today and the only missing piece was the
digit substitution. After this release they are ONE, and the witness counts ADD (6 + 3 → 9)
rather than one spelling winning — the operator is told how many drops stand behind
the name, not behind one of its spellings. The winner's spelling is the one with the
most witnesses, ties going to the spelling that is not all caps and then to the first
one seen; the other spellings are kept as ALIASES on the same row (no column, no
migration, schema stays 22), which is what lets `GET /curator/vocabulary` say
`Moth Studio (2 spellings)` while still serving one row.

**A name an operator typed as a leet twin cannot recreate the duplicate.** The
rename and add duplicate checks now compare in `vocab_key` space against the
canonical name AND the aliases, because an alias already means "this spelling
resolves to that row". Existing `suggested` rows that the old upsert-only path left
as twins are ABSORBED by the same key on the next suggestion run — but only when
every one of them is still `suggested`: a row somebody already confirmed or rejected
is never absorbed, renamed or reset, and the candidate is skipped instead. A rejected
spelling suppresses its folded twin too, in a parallel vocab-key set that lives only
on the suggestion surface: `LibraryVocabulary.rejected` stays in fold space so a
rejected `Vell 5` can never drop a confirmed `Vell S` from placement.

**Similarity is advisory and it is a SEPARATE sibling.**
`curiarium/api/name_similarity.py` is a second zero-import module beside
`maker_signposts` (Jaro-Winkler, token overlap, a structural prefix test and a
blocked pair walk) and the engine owns every rule that reads it. A pair is proposed
when it is structurally one name grown by words (a whole-token or spaceless prefix)
or when the score is at least **0.93** AND the token overlap is at least **0.5**;
the overlap is `|A ∩ B| / max(|A|, |B|)` — deliberately not Jaccard, which scores
`moth studios` / `moth studio` at 1/3 and would suppress a pair a person must see.
The part-word veto drops a pair whose only extra tokens are signpost negatives, so
`Grimhollow` / `Grimhollow Terrain` is not a question. The numbers are measured:
`kestrel works` / `kestrel forge` is 0.9077 and must NOT be proposed,
`grimhollow` / `grim hollow forge` is 0.9176 and is caught by the prefix branch, and
`moth studios` / `moth studio` is 0.9833 — which is why 0.93 sits where it does. No
single score separates the first two, so the structural branch is load-bearing rather
than decoration. The blocking is a stated ceiling, not a claim: pairs are only
compared inside a bucket keyed on the first four characters of the spaceless key
(200 keys per bucket, 5000 pairs in total), so two names that differ inside their
first four characters are never proposed at all. A proposal always shows BOTH
spellings, BOTH witness counts and what confirming them would move, and it is
accepted by a person or not at all.

**One new read route, `GET /curator/vocabulary/proposals`.** It computes from stored
rows and one settings list and walks nothing, so opening the panel costs one query per
kind plus one batched impact per kind on a library of any size. The matrix moves 108 → 109
routes and read 40 → 41, with `docs/PERMISSIONS.md` updated in the same commit.

**A refused pair is remembered, with a stated cap.** `reject_pair` is the seventh
decision on the existing `POST /curator/vocabulary/decision`, and it moves no row: it
appends `kind|key_a|key_b` (both keys sorted) to one appconfig row,
`curator.rejected_name_pairs`. That list is capped at **1000** and **FIFO-pruned**, so
on a library that accumulates more than a thousand refusals the very oldest ones can
be proposed again — the one place "never proposed again" does not hold absolutely, and
it is written here and in the route docstring rather than promised away. Undo restores
the whole previous list from the batch journal, so a refusal is reversible like every
other decision.

**A maker merge no longer 500s on an associated system.** `system.maker_id
REFERENCES maker(id)` carries no `ON DELETE` and the connection runs with
`PRAGMA foreign_keys=ON`, so deleting a maker that a confirmed system pointed at
failed the whole batch with `FOREIGN KEY constraint failed` — measured, not
theorised: Accept was a 500 for any library that had associated a system with a
publisher. The merge now re-points every such system at the winner and journals each
one INSIDE the same batch, so "a merge records which rows it re-pointed" is literally
true and undo puts the association back where it was. Those two halves meet in one
case: a merge that keeps the LOSER's spelling leaves undo unable to re-create the row
it was aimed at, and an undo that re-pointed the system anyway would sail past its own
skip report and die on the foreign key at the commit. So an association whose maker
this undo could not restore is skipped and reported beside it, and the system keeps
pointing at the winner that still exists. The same branch now also deletes
the rows holding a spelling before the winner takes it, because choosing the loser's
spelling as the surviving name used to collide on the unique `canonical_name` index in
one flush.

**The review screen states both.** The Name cell reads `Moth Studio (2 spellings)`,
and the Suggested tab carries a "Possible duplicate names" panel with both spellings,
both witness counts, the server's reason, what a confirm would propose, and `Accept`
(one merge, undoable) / `Never` (a refusal). A pair where each spelling has its own
folders behind it says so, because that is precisely why the panel asks instead of
merging on its own.

## [6.19.0] — 2026-12-11

`Mf-znzp` — **no write transaction spans filesystem I/O, and a busy database is a
retry, not a crash.** The Curator held its SQLite write transaction open across its
archive I/O - a `stat`, a zip central directory, and a `harvest_documents` that runs
pypdf for seconds to minutes - so every other writer spent `busy_timeout=10000`
waiting and then failed with `database is locked`. That one lock produced several
symptoms: `POST /operations` answered 500, and a login that looked successful said
the session had expired the moment the next request read the tokens. It is one bug
with one cause, not a handful.

**The pass commits at every filesystem boundary and never across one.** Ten I/O
sites were audited, and each is now preceded by a checkpoint; before this change
there was one commit, at the end of the walk, which left `_prepare_archives` and
`_stamp_archive_versions` with no commit point at all and their writes open across
the archive survey. A lock taken at a checkpoint costs one batch: the pass drops
it, rebuilds its in-memory mirrors from committed rows, and the next pass
re-measures those rows. It never costs a wrong decision.

**`db_retry` retries the unit of work, never a bare `commit()`.** After a
`database is locked` at the flush, SQLAlchemy has already discarded the pending
rows - measured: `session.new` is empty - so rolling back and committing again
persists nothing and reports success. `db_retry.retry(profile, unit)` therefore
re-runs the whole unit under one of two bounded budgets: 2 attempts and 0.25 s on
the `request` profile, 7 attempts and 3.15 s on `background`. An exhausted budget
is a `503` with a sentence and `Retry-After: 2`, never a 500 with a traceback, and
a backstop handler covers every writer that was not wrapped.

**The web client tells "server busy" from "not authenticated".** A `503` keeps
the tokens and retries once on its own; a `401` clears them and says "Your session
has expired." Before this release a bare 500 had no CORS headers either, so the
browser could not even read the status - which is why the fix had to originate on
the server.

**Version pins.** `busy_timeout=10000` is unchanged and stays the first defence,
just not the only one. Product 6.19.0, schema 22, no migration.

**Upgrade note.** Nothing on disk moves and no database changes shape. The first
pass after upgrading commits more often - more of its work is durable sooner -
and an operator whose database is briefly busy sees a `503` with a wait instead of
a broken login.

## [6.18.0] — 2026-12-11

`Mf-im8f` — **a library's makers and systems are its own data, and the Curator asks
before it acts.** Before this release the engine carried one operator's maker names
and one operator's system name as module constants, measured on one mount. For every
other install those names were meaningless and invisible: a maker the code did not
know could never be confirmed, and a maker it did know was asserted without that
operator's consent. This release deletes them.

**The engine takes the vocabulary as an ARGUMENT.** `proposal_engine` gains two frozen
value objects - `LibraryVocabulary(makers, aliases, rejected, systems,
system_makers)` and `PlacementTunables(min_siblings, creator_corroboration,
dominance_threshold, maker_pdf_pages)` - threaded as keyword arguments through every
decision point (`measure`, `mount`, `proposal`, `placement`, the archive harvest).
`EMPTY_VOCABULARY` is a fresh install: **no makers and no systems**, and a test proves
it. What stays in code is generic language knowledge only - packaging words, provider
hosts, the attribution anchors, the licence table - and each one says so in a comment.

**Migration 22 (`schema 21 -> 22`) creates `maker` and `system` and seeds NOTHING.**
Each row is a decision: `suggested`, `confirmed` or `rejected` (a CHECK closes the
list), with the spelling as first seen, the operator's canonical spelling (unique
NOCASE), its aliases, WHERE it was seen, how many rows witness it, and who decided.
`system.maker_id` records which maker publishes a line when the operator says so.
`curator_measure` gains `system_vocab_revision`.

**The Curator proposes; the operator confirms.** `GET /curator/vocabulary` is the
review queue, `GET /curator/vocabulary/impact` says what confirming would change
(rows, moves, bytes, computed from CACHED facts - no document read, no archive
opened), and `POST .../suggest`, `.../decision` and `.../undo` are the three mutating
doors. Six decisions: confirm, rename, merge, split, reject, add a name the engine
never proposed. Bulk actions carry a batch id, and the audit journal is the undo
record: every row's `before` and `after` is in the `vocabulary.decision` event, so an
undo replays a record instead of guessing, and reports any row it could not restore.
**A rejected name is never proposed again** - it is filtered at the source, not at
the report. **A suggestion is never in `load()`**, so nothing unconfirmed can move a
file. The Settings screen gains a Makers & Systems section whose default order is by
IMPACT ("would change the most"), because reviewing has to be cheap.

**Thresholds are settings, not laws.** The sibling floor, the creator-corroboration
floor, the dominance ratio and the maker document page cap are `GET/POST
/settings/curator` (ADMIN, audited), each echoing its value, its default and an
evidence sentence. The engine never reads a setting - the caller builds the tunables.
The first three ride `vocab_revision`, so changing one re-decides every cached row and
opens no archive; the page cap rides the PEEK axis, so raising it re-peeks (budgeted,
resumable) rather than silently doing nothing.

**A vocabulary edit is a re-DECIDE, not a re-scan.** `curator_cache.vocab_revision()`
is real: a sha256 over every decision-affecting row plus the three decide-time
tunables, memoised per process and invalidated by every writer. A maker edit marks
every row `STALE_VOCAB` (decide only, zero archives opened, zero bytes read); a
SYSTEM edit re-reads local documents (measure only) and still peeks zero archives.
Measured on a fixture with archives: `redecided > 0`, `archives_opened == 0`,
`peek_bytes == 0`.

**`Mf-53i2` fixed.** A SCOPED curator pass stored an archive's `candidate.rel`
scope-qualified while the measure path stored it walk-relative, so a curator-only bump
changed `/candidate/rel` - and only that - in every archive's decision JSON of a
scoped pass: 70 of 70 digests moved on the real library, each appending a spurious
assessment row. The scoped path now keeps `rel` walk-relative, and a regression test
pins a byte-identical decision for an unchanged archive.

**Version pins.** `PLACEMENT_VERSION` 2 -> 3, `CURATOR_VERSION` 4 -> 5 with a new
surface pin, `DOC_READER_VERSION` unchanged at 2 (no reader cap moved; the page cap
became a setting with the same default). Product 6.18.0, schema 22.

**Upgrade note.** The first pass after upgrading re-decides every cached row once,
because the vocabulary revision is real for the first time. Nothing on disk moves:
the Curator proposes, and a proposal still needs a person to accept it in the bundle
queue. An operator who wants today's answers on an existing library confirms the
makers they already organise by - in their own database, through the UI.

## [6.17.0] — 2026-12-11

`Mf-s1e4` — the Curator can read `.7z`, `.rar` and `.tar`, and it no longer treats a
row as the unit of archive evidence. Two changes with one cause: what an archive IS
must be recorded per archive, and what this host can READ is a property of the
format, not of the row it happens to sit in.

**Readers: libarchive first, one LGPL fallback.** `.zip`/`.tar` stay stdlib. `.7z` and
`.rar` are read through libarchive's `bsdtar`, shipped as Debian's `libarchive-tools`
in the API image's `base` stage beside `git` (the test stages are siblings of
`runtime`, so a `runtime`-only install could never pass an in-image capability
assertion). A host without libarchive falls back to the pip-installed `py7zr` for
`.7z` only; `.rar` has no fallback, so such a host records `no-backend` for RAR
instead of failing. Nested archive inspection stays zip-only.

RAR and 7z reading is provided by libarchive (`bsdtar`, BSD-2-Clause, Debian `libarchive-tools`). 7z falls back to py7zr (LGPL-2.1-or-later), used as an unmodified pip-installed library. `unrar`/`unRAR` (non-free) and the p7zip/7-Zip RAR decoder (derived from licence-restricted unRAR source) are deliberately not used.

**Migration 21 makes the record per archive.** `curator_archive` gains
`doc_reader_version` (`INTEGER NOT NULL DEFAULT 0`), `backend` (`TEXT`, NULL until a
peek names one) and `counts_json` (members / models / docs / images / others, the
census `docs_json` and `skipped_json` cannot carry without changing what they mean).
There is NO backfill, and that is the design: every existing archive row becomes
stale-under-v2 exactly once, and that set IS the first pass's re-peek set.

**It is also a live bug fix.** A mixed `.zip`+`.7z` row used to share one
`docs_json`/`skipped_json` write, so the `.7z` claimed the `.zip`'s skip block and
carried a `read_at` that was really a zip peek's stamp: it was never read but looked
read. Each archive now records its own backend, counts, skips and stamp.

**The peek gate is per archive.** A `DOC_READER_VERSION` bump re-peeks exactly the
formats whose readability changed (`reader_upgrade_exts`), and never a `.zip`: an
archive whose own capability did not move gets its version stamp written without a
peek - no docs, no skips, no `read_at` - so `.zip` re-peeks on the 1 → 2 bump are
exactly zero. A moved directory row still re-peeks all of its archives, and the
harvest is narrowed with `only`, so bytes this pass does not need are not opened at
all.

**Failure taxonomy, per archive.** A parse failure is stamped (version + `read_at`),
so it is not retried every night. `no-backend` is NOT stamped, so the next pass
retries it at ~zero cost and counts it in `backend_missing`; the row-wide skip tally
stays for the artefact, and `per_archive` says which archive caused it.

**Bounded scratch space.** A harvest parses members in memory and spills only the one
member too large for that: under a generated `uuid4().hex` name, so a member's name
never becomes a path and zip-slip has nothing to traverse; deleted in a `finally`;
the directory is swept at pass start; `CURATOR_SCRATCH_MAX_MB` caps live bytes; and
the boot refuses a directory inside the library or its thumbs, because a spill there
would be indexed as content. Both Compose manifests forward
`CURATOR_SCRATCH_DIR`/`CURATOR_SCRATCH_MAX_MB` and mount a tmpfs, the deploy one with
fallbacks that match the code defaults string-for-string.

**The six zero-model vendors get real counts.** The per-archive census means a vendor
folder whose model files were all skipped now reports the models it holds instead of
`models: 0`, without a single extra archive open.

`DOC_READER_VERSION` moves 1 → 2 and `CURATOR_VERSION` 3 → 4, because what is read
and how the decision reads it both changed; schema moves 20 → 21. The product version
moves to 6.17.0 in its three copies, and the pass's own cost report gains
`repeeked`, `backend_missing`, `scratch_bytes_written` and `scratch_peak_bytes`.

## [6.16.0] — 2026-12-10

`Mf-nogz` — the Curator becomes a resident: a measurement cache in the database, a
budgeted and resumable pass scheduled through the operations ledger, and a scoped
Refresh. Detection stops asking the engine about every row on every ask.

**The cache is four tables (migration 20).** `curator_measure` (one row per visited
path, with its fingerprint and all five freshness keys), `curator_archive` (one row
per archive peeked), `curator_assessment` (append-only history, one row per decision
that CHANGED, per-path newest-20-or-30-days) and `curator_pass_state` (resume point,
backlog and coverage for a scope). A stat-walk stub is a row with no decision, which
is how a never-measured scope says so instead of rendering as "no projects here".

**Five freshness keys, each with its own work.** A fingerprint change re-measures and
re-peeks; `CURATOR_VERSION` re-decides only (zero archive reads); a
`DOC_READER_VERSION` change re-peeks and re-decides; `RULE_SET_STAMP` re-decides only;
`VOCAB_REVISION` (the fifth key, `vocab_revision() == 0` today) re-decides every row
because a decision is a pure function over cached facts; a `MAX_ENTRIES` change
re-measures only and reuses the peeks; nothing changed is a stat.

**The pass is the job system.** `curator-measure` is a workflow on the operations
ledger: `POST /operations` runs it, `GET /curator/status` reports its cost, and
`POST /curator/measure` is a scoped Refresh. It runs after a DONE `library-scan` and
on a nightly due check. It stops at a ROW boundary when `CURATOR_PASS_SECONDS`,
`CURATOR_PASS_ARCHIVES` or `CURATOR_PASS_PEEK_BYTES` is spent, commits each batch as a
crash checkpoint, and continues as a new operation on a deterministic resume key. A
root pass adopts a sub-scope Refresh; a root request while a sub-scope runs queues
behind the path lock.

**`GET /bundles/detect` reads the cache and calls the engine zero times.** Rows carry
`as_of`, `freshness` and the changed-since-last-pass flag, and the report carries four
honest coverage buckets (opened / skipped by budget / not yet visited / unpeekable -
only `.zip` is readable) plus an in-flight sentence. `bundle_lookup` rebuilds its
one-owner map from cached rows and live re-measures only its target row, structurally
and with no document or archive read.

The product version moves to 6.16.0 in its three copies and the OpenAPI fixture.
Deeper file invalidation, the killed-and-resumed pass, the coverage buckets, the
never-measured banner and the cache-bypass mutation guard are all pinned in tests.

## [6.15.0] — 2026-12-09

`Mf-e2ro` — a project can now say what its contents are COMPATIBLE with, which is
a different fact from who made them and from any tag anyone typed. The library
already held the proof: DragonLock tiles plug into each other whether they came
from Fat Dragon Games or from a homebrew set, so "who made it" and "what it plugs
into" cannot be one column.

**The field is a list, and no existing field was renamed.** Schema 19 adds
`project.systems_json`, `TEXT NOT NULL DEFAULT '[]'`. MAKER is `Project.creator` —
who ships it, and literally the folder the row lives under on disk (`Fat Dragon
Games`, `Artisan Guild`). SYSTEM is the new field — catalogue compatibility
(`DragonLock`, `OpenForge`, `TerraTiles`). TAG is `tags_json` — the operator's own
free-form shorthand. Three questions with three lifetimes: the maker does not
usually change; a system is a claim about compatibility and is MULTI-VALUED,
because one system can carry two makers. DragonLock is exactly the case tags could
only express by an invented convention, and it is why this field could not be a
column on the maker.

**One canonicaliser, and the read and write paths are deliberately
asymmetric.** `api/systems.py` holds the single vocabulary. It imports nothing but
the stdlib `json`, because the read-only Curator engine imports it and an app
import here would drag fastapi/sqlalchemy into a walk that runs on a bare host
python; `tests/test_system_names.py` proves that import list mechanically rather
than trusting the docstring. The WRITE path folds over DECLARED aliases only,
case-insensitively, deduping case-insensitively and keeping the first, preserving
the operator's order, and keeping an UNKNOWN name exactly as typed (trimmed and
single-spaced) so a homebrew system can never be merged into a declared one. The
READ path returns the stored spelling verbatim and reads a malformed column as
`[]` rather than a 500: a serialiser may not rewrite the data it was asked to
describe.

**The new route, and what the matrix did not do.** `GET /systems` serves
`{canonical, aliases}` from that same table, so the edit dialog's suggestions cannot
drift from the table the writer folds over. The matrix moved 98 → 99 routes, read
36 → 37, `GET` 40 → 41. `audit.ACTIONS`, `ROUTE_ACTIONS` and `EXEMPT_ROUTES` did
NOT move: the route reads a static table, writes nothing, and is out of audit scope
by construction. A `PATCH` that only touches systems still stages no event — it
rides the existing `project.rename` classification exactly as `licence` and
`creator` do, and only a real name change stages one.

**The Curator proposes a system, never invents one.** `Facts.systems` is filled
only from declared canonical names and aliases found WHOLE-TOKEN in evidence the
walk already had: the text the reader already extracts from PDF pages, text
documents, JSON and HTML, the document names, the candidate's own directory name,
and the ENTRY names the walk already listed. The ranking is a confidence ladder,
not a vote, in three tiers: a document's text or name outranks the folder's name,
because a maker folder can carry the word without the contents being that system,
and a folder's name outranks an entry name — a file or subdirectory inside the
folder, or an archive's own filename, mined from the listing the walk already
took. That lowest band is what lets `Arvalon 8/Modular Building Columns` (32
`Dragon Lock Col_01_B1.stl` files, no document) and an `EC3D/OpenForge - …zip`
archive row propose at all. A tie at the top band between two different systems
proposes nothing and is recorded in `Facts.systems_unresolved` for the artefact
and the CLI only — it is not on the wire, because a reviewer cannot act on "the
documents disagree" better than on silence. The approval writes through the
create-project step's own `systems` field, never through `metadata`, which is a
five-string map and refuses anything else: guided writes exactly what was
accepted, `auto` writes only `high`-confidence evidence (so a name-only claim is
always a suggestion), an untouched row writes nothing, and the value lands in the
same commit as the project row so undo removes both.

**The engine versions answer the bump policy's own columns.** `CURATOR_VERSION`
moved 1 → 2 → 3, because a new fact field — and then a new TIER of evidence — is
the policy's third column, a change to how a fact is derived that the decisions
read, so the review now proposes something it did not propose before. The third
bump also brings `SYSTEM_BANDS`, the evidence ladder itself, into the surface.
`DOC_READER_VERSION` stayed 1 both times, because nothing about what is read
changed: no document kind, no page cap, no extractor, no size or character cap,
since the systems evidence is mined out of text the reader was already extracting
and the entry names come from a directory listing the walk had already taken — a
reader bump would re-peek every archive for an unchanged answer.
`CURATOR_SURFACE_PINS` gained its `2` then its `3` entry, keeping `1` and `2`
exactly (a published surface is never rewritten), and `curator_surface()` now
carries `SYSTEMS`/`SYSTEM_ALIASES`/`SYSTEM_BANDS` as a live decision input, so
adding or re-spelling a system moves the digest. `PLACEMENT_VERSION`,
`RULE_SET_STAMP`, `PLACEMENT_RULE_SET_STAMP` and `rule_set_tables()` did not move:
placement's own `SYSTEM_NAMES` answers where a folder goes, not what a project is
compatible with, and merging the two tables would have moved a stamp this ticket
does not own.

**The web reads the vocabulary rather than a copy of it.** The systems facet sits
beside Licence and Source, and it offers only systems the library actually holds;
its counts are computed by the same `filterProjects` predicate the grid renders
with, so a count can never disagree with the rows beside it: `total = none +
sum(named)` on a library where no project holds two systems, and a project
holding two is counted in each option it genuinely holds.
A project with no systems prints an en dash, not "0" and not "Unknown" — none is
a complete answer, not a missing one. The systems show as chips on a project card,
as a column in the table, and as chips in the project page header, and the search
box matches system names alongside name, description and creator. The edit dialog
keeps the stored order, offers the served names and aliases as suggestions, and
prints "Stored as:" whenever the fold would change what was typed — so the
normalisation is visible before it is saved, and the server still folds again on
write because it is the authority.

## [6.14.0] — 2026-12-08

`Mf-u9qa` — the projects index now opens on the grid, and a project card's cover is a
frame instead of a fixed 128px strip. The owner's words: "Project view needs to default
to grid. And the preview images need to be bigger vertically. They are fine
horizontally. They just feel a tad squished." So the grid became the index's first view,
and the cover became a 4:3 box rather than the fixed height it was.

**The default moved; the preference did not.** The projects index calls
`useViewMode("grid")` instead of `("list")`. `AssetGrid.tsx` still passes
`isProject ? "list" : "grid"`, so a project's CONTENTS listing still opens as the
table — "which of these 249 files is the 446 MB ZIP" is a row question. ONE session key
(`mv.library.view`) is unchanged, so a stored preference still wins on every screen; the
fallback only decides a fresh session. The table is one keystroke away through the
toolbar's view switch.

**The cover frame is a token, declared once.** `--mv-project-cover-aspect: 4 / 3` lives
in the `html` token block and is consumed by one rule,
`.project-card-cover { aspect-ratio: var(--mv-project-cover-aspect) }`, which replaces
the fixed `h-32`. `object-cover` is kept, so a cover crops rather than letterboxes.
Measured on the merged bundle at 1440, the grid's
`repeat(auto-fill, minmax(260px, 1fr))` spreads its 1144px across 4 tracks of 272px each,
so the cover is 204px tall (272 × 4/3) and 272 × 204px in total at 1.333:1, inside a card
314px tall on a 330px row pitch. For whoever retunes the column width, the floor
arithmetic is a bare 260px track: 195px of cover there, against the 204px the 272px track
gives. Against the 128px `h-32` it replaced, the shipped cover is +76px / +59% at 1440,
and +67px / +52% at the 260px floor.

**The cost is density, stated plainly.** At a 900px viewport, 2 card rows are fully
visible, not 2.9, because the page's heading and toolbar put the first card's top edge at
y=176; the 2.9 was grid-relative arithmetic, 900 ÷ the old ~311px stride with nothing
above the grid, and it is not what the owner sees. The three-variant capture has been
taken on the merged bundle, so the next frame can be chosen without re-running anything:
B, 3:4 at the same 260px floor, keeps 4 columns with a 362.66px cover in a 472.66px card
and 1 row fully visible; C, 4:3 with the track floor raised to 300px, drops to 3 columns
with a 276.48px cover in a 386.5px card and 1 row. Whole cards on the first screen: 8
(A, shipped) against 3 (C) and 4 (B).

**What did NOT move.** The Library's asset cards stay square - `.card .preview` still
declares `aspect-ratio: 1 / 1`; the `ProjectsTable` row thumb stays the fixed 28px
`.rowthumb` box sized from `--mv-row-thumb`; the toolbar, the licence chip and the
source chip are untouched.

**Blast radius: the stylesheet, one component, one default.** No schema change, no
migration, no route, no audit action, no response shape, no new storage key.

**Owner decision.** 4:3 was chosen over the requested 3:4 portrait after the owner saw
the density trade: a portrait frame is taller still, and the grid is a scan.

## [6.13.0] — 2026-12-08

`Mf-4yp4` — one vocabulary, four doors, and the end of the by-hand suffix tables. The
`.3dm` and `.obj` releases each repaired ONE disagreement between the tables that decide
what a file type is; this one removes the reason there were four tables. On 6.12.0 they
read: import door 9 suffixes, mount door 15, `IMPORT_EXT_PRIORITY` 9, URL-door deny-list
20, `MODEL_MIME_BY_SUFFIX` 5, `proposal_engine.MODEL_EXTS` 15,
`library_scan.MODEL_SUFFIXES` 8, `library_scan.IMAGE_SUFFIXES` 5 — disagreeing three
different ways. **(A) door vs door:** the mount door accepted six image suffixes the URL
door refused by name, so the same `.png` was storable by three doors and refused by a
fourth. **(B) role vs door:** seven model suffixes (`.ctb .lys .pwma .pwmx .scad .sl1
.sl1s`) were payload to a detection row that no door could hold, so a row's
`model_count` counted files the library could not store and the census called them
`other` — the `.3dm` signature, unrepaired for seven suffixes. **(C) role vs
capability:** `MODEL_MIME_BY_SUFFIX` carried five of the nine importable model suffixes,
and the `.3dm` omission that is *deliberate* could not be told apart from
`.lbrn`/`.lbrn2` having been forgotten.

**The fix is one leaf module, not four corrected tables.**
`curiarium/api/extension_policy.py` declares 42 suffixes ONCE — role, media type and
the capabilities `viewer`, `cover_preview`, `thumb`, `inline`, `importable`,
`mime_override`, `wire_rank` — and every table elsewhere is a projection of it (the full
mapping is ADR 0018). Importable is now 25 = 15 model + 9 image + 1 archive; the seven
engine-only suffixes join the door by the owner's rule ("if it's supported in one place
it should be supported everywhere") and the six mount-only images join the URL door, so
`IMPORT_BLOCKED_EXTS` is exactly `role=other` (11) and the door and the mount walk are
the same set by construction. `library_scan.MODEL_SUFFIXES` could no longer be
`IMPORT_ALLOWED_EXTS - {".zip"}` — with nine images in the door that expression answers
24 and, because `classify_entry` asks models first, would have called every `.png` a
model. It projects `role=model` instead, and its equality with
`proposal_engine.MODEL_EXTS` is an assertion rather than a coincidence.

**The axis that is NOT flattened is rendering.** Importable says nothing about what a
browser may draw. `viewer` is 5 (the Loaders `ModelViewer` dispatches); `cover_preview`
is 4, because an `.obj` cover renders with a flat default material — `OBJLoader` has no
`MTLLoader` and `.mtl` is not mount-imported (`Mf-c86d`), so there is no user fix — and
`.obj` stays a suffix a user can OPEN and never one a cover is rendered from. `.svg`,
`.html` and `.htm` are importable and never inline (same-origin stored XSS,
`asset_file_service.MARKUP_MEDIA_TYPES`), and `thumb` is its own flag so an `.svg` can
never become a cover the API refuses to serve: PIL cannot rasterise SVG, so
`library_scan.THUMBNAIL_IMAGE_SUFFIXES` is 8 of the 9 images and **every cover and
thumbnail leg reads that set, not `IMAGE_SUFFIXES`** (`library_scan` registration,
`bundle_service.cover_for_registered`, `bundle_service._images`,
`thumb_regenerate.classify`). A `role=text`/`role=other` suffix is never importable,
which is why the folder door's accept-set is 24 and the Files picker's is 25: `.zip` is
a container the archive door owns.

**`RULE_SET_STAMP` did not move.** `proposal_engine.PREVIEW_EXTS` derives from
`cover_preview`, which is the same four members it held literally, so
`rule_set_tables()` and its digest are unchanged (`426f0e78…5629b`, pinned by a test) —
the tables were reorganised, not changed. That is the detection equivalent of ADR 0002's
immutability: a stored report row still means what it meant.

**`score_download_url` now matches a suffix boundary.** With 25 ranked entries the three
prefix pairs (`.sl1/.sl1s`, `.lbrn/.lbrn2`, `.tif/.tiff`) each double-counted and
`.sl1s` scored 290, beating `.3mf` at 250. The match is `re.escape(ext) +
r"(?![a-z0-9])"`, which can only ever remove a term; as a **side effect** — approved,
but not the goal — the pre-existing `.stp`/`.lbrn2` tie at 50 and the `.lbrn2 > .3dm`
anomaly are gone. `.png` still ranks below `.zip` (the image weights start below the
archive) and `.ctb` above it.

**The web mirror is one generated artifact.** `scripts/gen_extension_table.py` renders
`web/src/generated/extensionTable.ts` from the policy, and `--check` regenerates in
memory and exits 1 naming both sides; `make verify-version` runs it beside
`check_model_table.py`. The artifact is `.ts` and not `.json` because the web tsconfig
has no `resolveJsonModule` and the tree has no `@types/node` — nothing in the web tree
reads a file at build time. `scripts/check_model_table.py` was **repointed, not
deleted**: it pins the `model/*` projection, the committed artifact field for field, and
the absence of a literal copy in `file_utils.py`, `zipUtils.ts`, `assetKinds.ts` and
`assetGridMeta.ts` — a renamed marker still fails loudly. **`assetKinds.test.ts` lost
its `import.meta.glob` Python parsers and its three `it.skipIf` cross-tree pins** and now
compares against the generated module unconditionally, which flips those pins from
skipping in-container to running there; that is the fix, so the in-container suite
changes with it.

**Web consequences, all derived now:** `MEMBER_MODEL_EXTS` 8 → 15, `MEMBER_IMAGE_EXTS`
5 → 9 (`.gif .svg .tif .tiff` stop being `other`), `UPLOAD_ACCEPT` 16 → 25 in `wire_rank`
order, `SCAN_EXTS` 8 → 24, `MODEL_EXTS` (the slicer affordance) still 5 and now derived
from `viewer`, `zipUtils.MIME_BY_EXT` 11 → 14 (it spreads the generated mime maps), and
`KIND_LABELS` names the seven new formats ("Chitubox project", "OpenSCAD model", …)
instead of falling back to "CTB file". `UPLOAD_ACCEPT` is wire-rank ordered so it now
starts `.3mf`; the structural picker selector moved with it.

No schema change (18), no migration, no route, no audit action and no response shape.
`MIMETYPE_OVERRIDES` stays exactly `{".3dm": "application/octet-stream"}` and
`tests/test_migration_018.py` passes **with no edit** — the mime repair is not
re-opened. Three thumbnail gates outside this release still hold a hand-written
five-suffix image set (`asset_service.py`, `routers/uploads.py`, `zip_service.py`); they
are filed separately rather than widened here, because one of them runs inside a handler
whose `except` deletes the asset.

Measured on the library copy (DB seeded with `sqlite3 … ".backup"`, a fixture holding
`plate.ctb`, `shell.scad`, `photo.png` and a `.stl` control): the URL door answered
`False` for `.png` and `.ctb` and answers `True`; `build_import_filename` answered 415
for both and now renders `photo.png`; `classify_entry` answered `other` for `.ctb` and
`.scad` and answers `model`; and the agreement chain `row.model_count ==
Σ plan.groups[].models == plan.by_role["model"]` reads (3, 3, 3) where it read
(3, 1, 1) — the before is the `.3dm` signature exactly, with the row counting two
suffixes the plan called `other`.

## [6.12.0] — 2026-12-08

`Mf-m378` — the mirror image of the previous release, one suffix. A Wavefront `.obj`
was a model to the detection row and `other` to the role census, for the same reason a
Rhino `.3dm` had been: the import door refused the suffix and
`library_scan.MODEL_SUFFIXES` is derived from that allow-list, so the role table could
not see it while `proposal_engine.MODEL_EXTS` could. Nothing about the row was ever
wrong — the engine's table had carried `.obj` from the start, and a `.obj` in a folder
has always moved `model_count` — only the role lagged. `.obj` is now in
`config.IMPORT_ALLOWED_EXTS` and in `IMPORT_EXT_PRIORITY` at index 2 (weight 70, between
`.stl` at 80 and `.step` at 60), and so in `MODEL_SUFFIXES`, `classify_entry`, a create
plan's `groups[].models` and its `by_role` at once. **Why index 2:** the priority list
is what `import_resolvers.score_download_url` awards a link, so a mesh belongs above the
CAD interchange formats and below the two print-native ones — appended last it would
score 10 and lose to a `.zip` that merely *contains* a model.

**What did NOT move, and why that is the point.** `.obj` was already in
`DEFAULT_MOUNT_IMPORT_EXTS` (so `NAMING_EXTS` is unchanged and a display name still
loses the extension), already a row in `file_utils.MODEL_MIME_BY_SUFFIX` (so
`scripts/check_model_table.py`'s EQUALITY pin and the web slicer AFFORDANCE sets stay
as they are), and already in `proposal_engine.MODEL_EXTS`. No `MIMETYPE_OVERRIDES` row
was added for it either: `MODEL_MIME_BY_SUFFIX` answers for `.obj` before the stdlib is
asked, so the model table picks the suffix up through the ordinary path. The claim that
the stdlib is "honest about this one" was measured wrongly at the time and corrected in
`Mf-2x6s`: `mimetypes.init(files=[])` does **not** isolate the built-in table (CPython
prepends its `knownfiles`, so `/etc/mime.types` is still read), and the slim image's
built-in map has no `.obj` row at all. `.obj` is therefore the one suffix in BOTH
`file_utils.MODEL_MIME_BY_SUFFIX` and `library_scan.MODEL_SUFFIXES`: a slicer format and
an imported model, the two questions answering the same way. No schema migration,
route, audit action or rule-set digest moved.

On the web the role mirror (`MEMBER_MODEL_EXTS`) gained `obj`, and `UPLOAD_ACCEPT`
gained the suffix — `SCAN_EXTS` already had it, which is the exact inverse of the `.3dm`
picker finding in 6.11.0: this time the folder door accepted a file the Files picker
did not. The Files picker is now pinned by NAME rather than structurally, so a missing
suffix reds instead of drifting.

**This supersedes the "Report-only, not fixed here: `.obj` ..." paragraph at the end of
the 6.11.0 section.** That paragraph stays in place as history — it was true when it
was written — and its other two observations still stand: `proposal_engine.MODEL_EXTS`
keeps its deliberate wider set (`.scad`, `.lys`), and `archive_service.listing_groups`
still counts `models` with `is_model_path` while the plan counts roles with
`classify_entry`, which is the shape of disagreement this release closed for one more
suffix.

`Mf-8knv` — the rows, not the rule. 6.11.0 corrected how a `.3dm` mime is COMPUTED from
the name, and that could not reach a `mime` column already stored: `library_scan` writes
the column once and a re-scan never rewrites it, so every Rhino row registered before
6.11.0 still carried the stdlib's `text/vnd.in3d.3dml`, and `routers/asset_files.py`
served it as the `Content-Type` — a Rhino binary framed as 3DML markup in the app's own
origin. **Migration 18 is a numbered DATA migration, not a scan.** The wrong value is a
column derived from the filename, so the repair is one bounded, exact, guarded
`UPDATE ... WHERE lower(filename) LIKE '%.3dm' AND lower(mime) = 'text/vnd.in3d.3dml'`;
a filesystem walk could not repair a row whose file is `missing_since` — the row is what
is wrong — and it would re-read the whole library at boot to fix a column. It runs on
BOTH `asset.mime` and `assetfile.mime`, because the route serves `AssetFile.mime` for
supporting and prepared files and those carried the same derived value and the same
pre-6.11.0 fallthrough. **The guard is the exact wrong value, on a name lowercased on
both sides,** so a row whose mime came from a declared `Content-Type` — or one a future
release types better, such as `model/vnd.rhino` — is never touched, and a second pass
matches nothing. **Schema 17 → 18; the ledger is append-only,** so 1-17 are untouched
and a re-applied 18 rewrites nothing. **`library_scan` is deliberately not changed:** a
re-scan never rewrites `mime`, and 3 of the 5 `mime` writers store a declared
`Content-Type` that a recompute would clobber.

## [6.11.0] — 2026-12-08

`Mf-56hi` — one suffix, measured end to end. A Rhino `.3dm` had been a model to the
detection row since the proposal engine learned its table, and `other` to the role
census: the measured Vault tree read `model_count` 794 with a create plan of 793
models / 793 by role / 78 other, and the one
`Vault/Rhino models/FINAL RHINO MODELS_14.11.2027.3dm` sat in a group whose models
count was 0. The cause was three tables disagreeing about the suffix — the import
door refused it, `library_scan.MODEL_SUFFIXES` is derived from that allow-list so the
role table called it `other`, and `proposal_engine.MODEL_EXTS` counted it. `.3dm` is
now in `config.IMPORT_ALLOWED_EXTS` and `IMPORT_EXT_PRIORITY` (after `.stp`; the index
is the score an import resolver awards), in `DEFAULT_MOUNT_IMPORT_EXTS`, and so in
`MODEL_SUFFIXES`, `classify_entry`, a create plan's `groups[].models` and its
`by_role` at once — one derivation, four answers, no second table. The web role
mirror (`MEMBER_MODEL_EXTS`) gained `3dm`, `KIND_LABELS` now says "Rhino model"
instead of falling back to "3DM file", and both pickers accept the suffix
(`UPLOAD_ACCEPT`, and `SCAN_EXTS`, which had been silently skipping a file the
server now takes).

**The item-4 decision, and why.** `.3dm` is deliberately NOT a row in
`file_utils.MODEL_MIME_BY_SUFFIX`. That table is `model/*`-only by contract, it is
what `is_model_path` answers with, and it is mirrored into the web's slicer
AFFORDANCE sets — a row there would claim a loader no slicer in this tree has
(`ModelViewer` dispatches stl|3mf|obj|step|stp), and would pull `3dm` into
`zipUtils` and the cover/`KIND_MODEL` gates. So a `.3dm` is a model for the import
door and the role census, never for that predicate. The suffix does need an honest
media type, because the stdlib is wrong about it: `mimetypes.init(files=[])` answers
`text/vnd.in3d.3dml` on both 3.12 and 3.14 (3DML markup is a different format that
merely shares the extension, and it comes from the built-in `types_map`, so the slim
image with no `/etc/mime.types` answers the same). `file_utils.MIMETYPE_OVERRIDES`
now holds the one honest answer, `application/octet-stream`, read through
`stdlib_mime_for_path` by `guess_mime_from_path`, `mime_from_content_type` and
`asset_file_service.declared_media_type`. A scanned or extracted `.3dm` row therefore
stores, downloads and serves as `application/octet-stream` instead of the 3DML lie,
and `?inline=1` refuses it rather than downgrading the false `text/*` to `text/plain`
in a frame. **Correction (Mf-2x6s):** the provenance in the sentences above is wrong.
That `text/vnd.in3d.3dml` answer comes from the measuring host's `/etc/mime.types`,
not from the built-in table, and `mimetypes.init(files=[])` is not an isolation idiom
— it prepends the built-in `knownfiles`, so it still reads `/etc/mime.types`; the
idiom that reads no files is `mimetypes.MimeTypes()`. The published image has no
`.3dm` mapping at all and its stdlib would fall to the `application/octet-stream`
default. The shipped behaviour is unchanged and `MIMETYPE_OVERRIDES` is still right:
it is what makes the answer host-independent.

Two consequences a reader should know: a `.3dm` display name loses its extension
like `.stl`, because `library_scan.NAMING_EXTS` is `DEFAULT_MOUNT_IMPORT_EXTS` and
follows that set; and no schema (17), migration, route, audit action or rule-set
digest moved — reports stamped before this release stay comparable.

Report-only, not fixed here: `.obj` is in `MODEL_MIME_BY_SUFFIX` and
`DEFAULT_MOUNT_IMPORT_EXTS` but not in `IMPORT_ALLOWED_EXTS`, so the import door
refuses a suffix the library claims to know; `proposal_engine.MODEL_EXTS` still
carries `.obj`/`.scad`/`.lys`, which is its deliberate wider-set contract and not a
drift to "fix"; and `archive_service.listing_groups` counts `models` with
`is_model_path` while the create plan it previews counts roles with `classify_entry`
— two predicates over the same files, which is the shape of disagreement this
ticket closed for one suffix.

## [6.10.0] — 2026-12-07

Batch 93 — nine measured layout defects, driven serially to closure: `Mf-i6as` (the structured project at
390), `Mf-36k9` (the 1181 cliff), `Mf-5fx6` (Light's chips), `Mf-lmc2` (the Contents cell), `Mf-pc80` (the
Status cell), `Mf-vtgg` (one state, one word), `Mf-jawk` (the thumbnail's flex), `Mf-k7mh` (a comment that
had gone false) and `Mf-1wjo` (a question, answered with measurements). Every product file this batch touches
is under `curiarium/web/src`, and its eight commits change no route, no schema (17), no migration, no new web
dependency, no API contract and no rule-set digest, so reports stamped before this release stay comparable
with later ones. The batch ran serially
because five of the nine tickets rewrite `index.css`'s media blocks and four rewrite the same queue table — and it did one thing a reader must be told up front: **`index.css` now has a fourth width
value, 1280**, which the 1181 section below owns and justifies.

A tenth ticket was filed the same day and is deliberately **not** in this batch: `Mf-rxtr` asks whether
cards and panels should wear `--mv-shadow-pop`, which is an owner decision rather than a layout defect —
`Mf-vx7e`'s gate ruled the shadow out of scope for exactly that reason, and nothing here pre-empts it.

Five of the nine tickets arrived with a number that a fresh measurement contradicted. In every case the
measurement won and the ticket was corrected in place rather than quietly satisfied — the files pane at 390
was 70px, not ~102px; the thumbnail crush was live in four of eight rows, not latent; the Contents column's
widest point is 1180 but its *tightest* desktop budget is 1440's 184.81px; the Status cell paints 96px
because a `6rem` cap, not because of `COL_WIDTHS`; and the 1181 cliff's "600px aside" is a 352px aside plus
a 264px rail plus a 12px gap. Three more defects were found and filed rather than fixed: a dead
`position: static`, the dark half of the chip contrast, and three four-sided edges still drawn with the
divider token.

### A structured project at 390 stacks the tree over its table

`Mf-i6as` was the worst of the nine and the only one with no evidence either way, because the capture rig had
only ever measured a *tree-less* project. With a structured fixture in place, the shipping 6.9.0 build at
390px measured `.project-body` as `288px 70px` — a **70px** files pane (the ticket said ~102px) holding a
260.34px table that hung out of it, with `<main>` overflowing **640 against 390**. The 288px rail is 80% of
the 358px box it splits, so no column budget could save it.

Three rule-sets now land **inside the existing 768 block** — no new block, no new width:
`.project-body { grid-template-columns: minmax(0, 1fr) }`, the tree becomes a band above the table
(divider moved from the right edge to the bottom, `max-height: 40vh`, `overflow-y: auto`,
`overscroll-behavior: contain`), and the files pane gives up its horizontal inset. At 390 that gives the
files pane **358px**, the table **358px**, a column budget of 36/162/44/75/41 with a dead band of 0, Name
usable **104px**, and `<main>` **390/390**. At 768 the files pane goes 448 → **736** and Name 212 → **540**
with every name whole. 1024/1180/1440 measure byte-identically to before. The tree keeps its rows, its
`role="tree"` and its roving tab stop — a design that bought 0px less but took the tab stop away was
measured and rejected, as was every rail narrow enough to fit. A narrower rail is not the fix either:
`main.scrollWidth = 32 + rail + 320`, so any non-zero rail still overflows at 390.

The `640` was the page's real floor, and it came from the rail pushing the 320px search field, not from
`.project-body` itself: the `.project-body` fix alone takes `<main>` to 390/390, while `width: auto` on the
search alone leaves it at 580. One residual is filed rather than fixed — at a 320px viewport 16 + 320 > 320,
which is pre-existing on every screen including a tree-less one and sits below the capture grid's narrowest
width.

`projectBodyLayout.test.ts` pins the three declarations, the intact base rules, the sheet's width set and
the existence of exactly **one** 768 block (`mediaBlock()`'s `.find()` takes the first, so a second block
would silently retarget `Mf-hszy`'s column-drop assertion), and `ProjectPage.test.tsx` pins that the tree
precedes the files pane in document order — the precondition that lets the stack come from source order
rather than a CSS `order`.

### The 1181 cliff: the queue's aside docks at 1280, and that is the fourth width

`Mf-36k9` reported that the bundle queue's table fell from 1148px at 1180 to 521px at 1181, and blamed a
600px aside. There is no 600px rule: the aside is exactly the `22rem` it declares, and the 627px loss is
**264 (the rail returning to the flex row) + 352 (the aside) + 12 (the gap) − 1 (the pixel gained)**.

The fix is one declaration **relocated**, not added: `.review-layout`'s single-column
`grid-template-columns` moves out of the 1180 block into a new `@media (max-width: 1280px)` block above it.
1181/1200/1280 now measure **885 / 904 / 984**, Contents 65.77 → **263.61**, Name 223.23 → **389.39**, with
`main.scrollWidth == clientWidth` at all three; 1024, 1180 and 1440 are untouched, so every other ticket's
recorded column measurement still holds. The 1280 is the arithmetic the rail and the aside require
(264 + 32 + 352 + 12 + 620), and it is admissible because it arrives owning the declaration it took — the
condition `Mf-1wjo` set. A residual cliff remains at 1281 (**984 → 621**, 363px instead of 627, floor 621
instead of 521) and is stated rather than smoothed over.

The same probe found a dead rule: `.review-detail { position: static }` inside the 1180 block has never had
an effect, because the base `position: sticky` at `index.css:1771` wins on source order (this batch's own 1280
block pushed it down from 1748). Computed `position`
is `sticky` at 390, 768, 1024, 1180 and 1181 — the block's own comment describes a promise the cascade
breaks. Filed as its own defect rather than fixed here, because a `max-width` reset after the base rule
would also fire at ≤1180 and change three tickets' tiers.

### Light's chips take #87848c — and the dark half is measured debt, stated

`Mf-5fx6` measured three chips drawing a four-sided edge with the *divider* token: `.badge-neutral`, `.tag`
and `.status-bar-api` sat at **1.257:1** on Light's white surface and **1.0821:1** against the API chip's
own fill. The owner's principle — a rule the system passes everywhere is not broken in one place — decided
it: chips take `--mv-border-strong`, the same `#87848c` the card edges took in 6.9.0. They now measure
**3.6782:1** and **3.1664:1**.

The instruction also asked for the pair to be asserted "per theme selector", and that clause **cannot be
made true**: across the five themes, `--mv-border-strong` against the chip fills passes in Light (3.6782 /
3.1664) and fails in all four dark themes — 1.3148 / 1.5514, 1.3885 / 1.5937, 1.2557 / 1.4324 and
1.3663 / 1.5824 — because dark elevates by a lighter surface, which is exactly the asymmetry that made
`Mf-vx7e`'s `:root`-only gating correct for cards. Chips have no such elevation. An Oracle veto caught the
first plan quietly choosing the convenient half of that contradiction; the plan that shipped asserts the
pair for `:root` only (`CHIP_EDGE_CHECKS`, two pairs at `NON_TEXT_MINIMUM`, `:root` 31 → **33** checks, each
dark block unchanged at 29) and records the dark gap as an **open owner decision** with its numbers, in the
comment and in the ticket. The two paths are a chip-specific outline token or lighter dark chip fills, and
raising `--mv-border-strong` is rejected because it would repaint every dark card edge. Filed as `Mf-b1nl`.

That enumeration also found **six** four-sided `--mv-border` edges, not three: `.border-panel`, `.rowthumb`
and `.seg` still draw a boundary with the divider token. Filed as `Mf-hl7w`, with the seventeen sites that
correctly stay named — of the twenty `var(--mv-border)` uses at 6.10.0, three are the filed edges.

### The Contents cell says what fits: "8 assets · 3m 5i 2d –a"

`Mf-lmc2` measured the counts sentence at **447px** of `nowrap` text in a column that is 323.53px at 1024
and 204.81px at 1440 — clipped at every desktop width, not only on a phone. The cell now renders
`countsCompactLine(row)`: a leading total plus only the non-zero-or-unknown roles as count+letter
(`8 assets · 3m 5i 2d –a`, `0 assets` for an empty row, `–a` because a missing archive count is an en dash
and not a zero, and the total never a sum of the roles). It paints **174px** in the **184.81px** content box
at 1440 — 10.81px of slack — and nothing overflows at 390/768/1024/1180/1181/1280/1440.

`countsLine` is untouched: it has five call sites, so changing it would have rewritten a tooltip, an
inspector fact and a sentence in one edit. The full sentence still reaches the reader **three ways from that
one call** — the cell's `title`, an `sr-only` span inside the cell (so Ctrl-F, copy, `textContent` and
assistive tech all still get it), and the row's `title`/`aria-label`. The letter codes are published on the
Contents header as `COUNTS_LEGEND`, because a cell that abbreviates without a legend is a cell that guesses.
Both of the ticket's own suggested forms were measured dead: non-zero roles in full words paints 198px and
`3 models · 1 img · 4 assets` paints 317px on the widest plausible row.

`Mf-k7mh` repaired the figure the argument rested on: "364.5px at 1024" appears nowhere in the probe and was
wrong in three places (a cell comment, a test comment and the `Mf-lmc2` ticket). The measured triple —
323.53 at 1024, **410.89 at 1180 (its widest)**, 204.81 at 1440 — is now in all three, with `CHANGELOG`'s
own quotation of the bad figure deliberately left intact because it is the defect's name.

### The Status cell: 96px was a 6rem cap, and the badge was eating its own padding

`Mf-pc80` reported a 96px cell against 108px of content. The 96 comes from the existing narrow block's
`.table td.fit { max-width: 6rem }` — a cap that exists for the project table's unbounded folder token — and
`COL_WIDTHS` never had a say at all: 108px is *Confidence's* budget, Status declares 124px, and both `<col>`
hints are dead because `.table td.fit { width: 1% }` on the cells outranks them under `table-layout: auto`.
The visible fault was subtler than clipped glyphs: no badge's text was ellipsised, but the badge ate the
cell's entire 10px right padding, so its right gap measured **0.00** with `scrollWidth` 116 against
`clientWidth` 96.

One new hook (`col-status`, on the header *and* the cell so the two cannot disagree) and one rule inside the
same 768 block exempts that cell from the cap. At 390 and 768 the Status cell goes 96 → **106** with a
**10px** right gap on every row, name-took-the-remainder holds (Name 226 → 216 at 390, 604 → 594 at 768) and
the dead band stays 0. Above 768 the rule is inert: Contents keeps its 204.81px column and its 10.81px of
slack at 1440, byte-identical. With every badge rewritten to the 109px `Already a project`, Status reaches
131px and still clips nothing — so the short word is load-bearing, which is the next section's contract.

### One state, one word

`Mf-vtgg` found the queue describing one state twice: the row's Status cell said `Created` while the detail
panel said `Already a project`. The cell's short word is now canonical and the **panel badge adopts it
verbatim**, by construction rather than by convention: one new authority,
`rowStatusWords(row) → { visible, statePhrase, title }`, feeds the cell, the row's one title/aria-label
string and the panel, and `stateLabel` is deleted so no component holds a status literal. The state phrase
is not lost — it is the panel badge's `title`, an `sr-only` sibling, and the parenthetical in the row title
(`… · Created (Already a project)`), so a reader who filtered by "Already projects" finds that word on every
row in it. The long phrase cannot be the cell's: it wants 109px where the cell meets 96, and at ≥1024 it
would grow the `fit` Status column by 23px and re-clip the Contents cell that has 10.81px of slack.

The regression test is an equality, not a sample: `stateCell.textContent === panelBadge(k).textContent`,
which fails on 6.9.0 with `expected 'Created' to be 'Already a project'`. The panel badge row's painted
width is unchanged at 390/768/1024/1440 (delta 0.00), because the short word only shrinks the badge inside
it.

### The review thumbnail stops being the thing that shrinks

`Mf-jawk` said the 40px `.review-thumb` was crushed to 12.92px but called it latent. It was not: with no
injection at all, `/review/bundles` at 390 painted `[40, 31.25, 40, 36.94, 27.78, 29.81, 40, 40]` — four of
eight below the declared size, worst 27.78px, computed `flex: 0 1 auto`. The crush is title-dependent rather
than width-dependent: `.n` reaches its `min-content` floor and the deficit lands on the flex item with no
floor of its own. `flex: none` — one declaration, the one `.rowthumb` already carries — takes every row to
exactly 40px (and to 32px in compact density, so it follows the token), with the name column absorbing the
squeeze by design. `coverThumb.test.tsx` pins the declaration for both siblings inside the base slice, so
relocating either into a media block fails the test.

### Is a fourth breakpoint warranted? No — and the answer is measured

`Mf-1wjo` asked whether the `<=768` tier was over-generous at 736. It closes as answered with **no** new
value, and with no source change at all. Its "736" is a *table* width equal to viewport 768 (at 736 the Name
cell is 572/502, not 604/534). A 480 tier does not buy the space back: force-showing both hidden columns at
481 pins Contents at **65.77px against a 447px want** at *every* width from 390 to 768, while Confidence
costs a flat 90px and is not width-bound at all, and the one crossover that matters — where Confidence and an
untruncated Name first coexist — is viewport **572**. Names clip 8/8 at 480–481, 4/8 at 560 and only fit from
638, so a 480 tier would be mis-thresholded by ~92px. The design-system price settles it: at 6.9.0
the 768 block held five rules — four documented 390 rules plus one unmeasured one — so nothing was stealable
and a new value would have owned a single selector. (This batch adds four more to that block — three from
`Mf-i6as`, one from `Mf-pc80` — which is a different claim: those rules belong to the tier that already
existed.) The over-generosity is a *contents* defect, which is why it routes to
`Mf-lmc2`, `Mf-pc80` and `Mf-vtgg` rather than to a new tier.

### Also in this release

This checkout is shared with concurrent batches, and their lanes merged while this batch ran: `Mf-jgza`
(the create doors end in an action or a stated reason, never in silence), `Mf-93wp` (the guided import
shows the name the operator typed rather than the server's suggestion, and the title box and the project
name are one value) and any further lane of theirs that lands before this release is pushed. Each is owned
by its own batch's record; they are named here because a release note that omitted them would be
incomplete, and enumerated by name because a reader of this section deserves to know that 6.10.0 is not
only batch 93's work.

## [6.9.0] — 2026-12-07

Batch 92 — the two phone budgets, the page heading's focus ring, and the Light-outline decision 6.8.0
filed rather than invented — ships as 6.9.0: `Mf-vx7e` (the card and panel edge), `Mf-hszy` (the project
file table at 390), `Mf-94u6` (the bundle queue at 390), `Mf-2cwf` (the heading's ring) and `Mf-econ`
(a comment that had gone false). Every file the batch touched is under `curiarium/web/src`: no route, no
schema (17), no migration, no new web dependency, no API contract change, and no rule-set digest, so
reports stamped before this release stay comparable with later ones. Ten defects and questions were found
here and filed rather than fixed; they are listed at the end, and the two side effects of the Light decision
are stated where they happen rather than summarised away.

### Light's card edge is #87848c, and the five rules that draw one now use it

`Mf-vx7e` was not a defect report but a question for the owner: Light's `--mv-border-strong` measured
1.471:1 on white and 1.267:1 on the sunken well, and the five rules that draw a card or a panel edge were
painting `--mv-border` — 1.257:1 — while `DESIGN-SYSTEM.md` §2.1's own table says `--mv-border-strong` *is*
the card and panel edge. The owner decided: darken it. It is `#87848c` at both declarations — `:root` and the
`[data-preview-theme="light"]` mirror that `ThemeTiles.test.tsx` parses, so the copy cannot drift from the
token — and Light's outline now measures **3.678:1** on surface-1 and **3.166:1** on the sunken surface,
clearing WCAG 1.4.11's 3:1 floor for a non-text boundary. The pair was proven red before the token moved
(1.4713:1 and 1.2666:1) and green after.

Exactly five border declarations moved to `var(--mv-border-strong)`: `.card`, `.preview-frame`,
`.inspector`, `.panel`, `.settings-rows`. The other 22 `var(--mv-border)` sites deliberately keep it —
row and table rules, section separators, hairlines, chrome seams, and the boundaries of fills that sit on a
sunken or disabled surface — because none of them outlines a raised surface, and that is why `--mv-border`
itself stayed `#e7e4ec`. The token is not Light-only, so the same five rules' edges strengthened in the four
dark themes too, where they still sit at 1.34–1.59:1 by design: those themes elevate by a lighter surface
rather than by an outline, which is exactly why 3:1 cannot be asked of them.

`palette.test.ts` gains the `borderStrong` token and a `CARD_EDGE_CHECKS` of exactly two pairs — the outline
against surface-1 and against the sunken well — at the existing `NON_TEXT_MINIMUM` (3, never a 1.0 floor).
Both are gated to `:root` by `checksFor()`, so `:root` runs 31 checks and each dark block 29, and a new pin
asserts exactly those two counts so a typo in the selector fails by name instead of silently skipping the
pair. The gate is not decoration: a naive `CONTRAST_CHECKS` entry would have red four of the five theme
blocks for a Light-only rule. The duplicate-label check spans both arrays, so the two new pairs cannot
collide with an existing label.

Cards did **not** gain a shadow. The owner decided the outline and not the shadow, and it would clobber
`.card.is-selected`'s accent ring; the question is filed (`Mf-rxtr`), not smuggled in.

Two side effects, stated because they are real and this release caused the first:

- `--mv-border-strong` `#87848c` and `--mv-border-control` `#8b8597` are now **1.033:1** apart (2.42:1
  before), so every rule that swaps the strong outline for the control colour on hover is a no-op on
  Light: `.card:hover`, `.btn-secondary:hover` and `.theme-tile:hover`. The card loses nothing a pointer
  was reading — its hover cue is `.card:hover .over`, the checkbox and kebab fading in — but the other two
  had that border as their only hover signal on Light, `.btn-secondary`'s background move being white to
  white there, and it is now gone. In the four dark themes the pair still differs (2.3–2.6:1), so the
  effect is Light-only.
- `.badge-neutral`, `.tag` and `.status-bar-api` take their boundary from `--mv-border` on Light's white
  surface at **1.257:1** and remain effectively invisible there. This batch changed nothing about them —
  the defect predates it — but the capture pass that framed the `Mf-vx7e` question is what makes it
  visible, and no check covers it: `palette.test.ts` has never carried `--mv-border` as a contrast
  subject, only as a required token. Filed as `Mf-5fx6`.

### The page heading is a landmark, so its ring is suppressed, and only its ring

`h1[data-page-heading]` takes focus on every route change so a screen reader announces the new page, and
that focus *did* match `:focus-visible` in Chromium — which is why the title wore the 2px accent ring in
**all 125** of 6.8.0's phase-4 captures. The evidence settled it, after two comments in the tree had
asserted the opposite. The focus stays; the visible ring goes, through one rule in `@layer base` keyed on
the focus contract's own marker:

    h1[data-page-heading]:focus { outline: none; }

`:focus`, not `:focus-visible`, because the modality heuristic is the thing that failed: a programmatic
focus is not a pointer interaction and the engine still counts it as visible. A
`:not(h1[data-page-heading])` carve-out in the ring rule was considered and **rejected**: Chromium and
Firefox paint their own UA `:focus-visible { outline: auto }` and Tailwind v3's preflight re-adds
`:-moz-focusring { outline: auto }`, so a carve-out hands the heading back to the engine, in the engine's
colour. The `outline: none` is load-bearing, not belt and braces. The focus call and `tabIndex={-1}` are
untouched: the heading still receives focus, it simply does not draw a ring for it.

The two comments that claimed "a programmatic focus does not match `:focus-visible`" were false and are
corrected rather than merely deleted — `index.css`'s page-header block and `PageHeader.tsx` now say what
was measured, and when — and the two comments in `index.css` that counted the app's outline suppressions
as *one* now say two, naming each other.

`noPrivateFocusRing.test.ts` goes from a one-entry deny to a two-entry whitelist rather than being
weakened: the count stays exact at 2, the three field selectors are byte-identical, the heading rule is
required by predicate so deleting it fails by name, its selector is pinned combinator-free and its body
pinned to exactly `outline: none;`, the ring rule's four selectors are pinned verbatim, and the detector is
widened to `outline: 0` and `outline-style: none` so the count cannot be evaded by spelling.
`App.keyboard.test.tsx` needed no change: it already asserts `document.activeElement`, which is the
behaviour that matters and the behaviour this commit preserved.

Browser probe, 5 themes x 390/1440 x library/project/settings: 30/30 headings measure
`outline-style: none`, and a 20/20 positive control of focused controls still paints `solid 2px` in
`--mv-focus-ring`. Deleting the rule flips exactly the ten headings no pointer had touched back to solid,
which is the mutation that proves the rule is what does the work.

### The project file table gives up Group at 768

At 390 the project page's file table gave Name 90px of a 358px table — 32px of usable width once the 20px
of cell padding, the 28px thumbnail and the 10px gap are paid, about five characters of a filename —
because Group, Ext and Size held fixed budgets. Group is the column the folder tree above already answers,
so it is the one that goes: at 768px and below a `col-group` class hides the header and the cell together,
on the `<th>` and on the hand-written `<td>` both, so the two cannot disagree about which column went. Ext
and Size stay.

Name recovers Group's measured 72px. The before is measured, and so is the 72px; the after is the plan's
approved budget, not a result: 162px of cell, 104px usable, about 16 characters. This change shipped
without a post-change browser pass — dist was not rebuilt, the capture rig was left alone and no headless
browser was installed — so the 390 before/after captures and the AC-7 evidence are still owed. What is
measured is 90px of cell and 32px of usable width before, 72px recovered, and no page scroll at 390 when
the column goes.

The dropped value is not lost from the table's own data. Each project row's `<tr title>` now reads
name · filename · group · ext · size, built by one helper so that the tooltip and the cells share their
fallbacks, and the anchor under the pointer carries the same string — the innermost `title` wins, so a
filename-only anchor title would mask the row tooltip exactly where the pointer lands. Library rows keep
the filename and no row tooltip, which a test pins so the project variant cannot leak into them. The
tooltip is hover-only and the project page has no inspector, so on touch the dropped Group is gone *from
the table*: a structured project still has the tree pane beside it, a tree-less one has nothing.

A latent bug fell out of the same edit: `groupLabel`'s `??` became `||`, because `groupOf` can answer `""`
and an empty cell is not a fallback. The cell and the tooltip now share one en dash.

The tests pin the th/td class pair — a header-only edit keeps every cell count equal and silently shifts
every heading one column, so no count catches it — the exact title string, both anchor titles, the
empty-group fallback, and, parsing `index.css?raw` through a brace-matched media-block slice, that
`.col-group` really sits inside the 768 block with `display: none`, where a rule in a differently numbered
block cannot satisfy the assertion. The same pin was added for `Mf-dg5u`'s `col-creator` and `col-source`
(1024) and `col-licence` (768), which had shipped untested, with the 1024 slice doubling as the negative
control for the phone one.

### The bundle queue gives up Contents and Confidence at 768

At 390 the review bundles queue left the Name cell 70.23px — 27px of text once the thumbnail and gap were
paid, enough for "The …" — because `COL_WIDTHS` paid Contents, Confidence and Status their fixed widths
first. At 768px and below the queue drops Contents and Confidence and moves the remainder to Name: the
Name cell goes **70.23px → 226px** and `span.n`'s client width **27.31px** (68px of the string clipped)
→ 95px, at which four of the eight fixture names fit whole; the usable budget goes from about four
characters to about 27. The mechanism is CSS `col-*` classes and never a JS width array, because `<col>`
has no `className` hook: the classes ride the `<th>` and the `<td>`, and `COL_WIDTHS` is untouched.

The finding that made this non-trivial is one line of arithmetic. The colgroup is
`36px / 44% / auto / 108px / 124px`, so Contents' `auto` column is the only one that absorbs the table's
remainder. Hiding it alone leaves every survivor painting its declared width and drops a dead band exactly
as wide as the hidden columns at the table's right edge — measured 190.2px at table 736 and 333.5px at
992 — while `table.scrollWidth == clientWidth` stays true, so the no-page-scroll assertion goes green on a
visibly broken table. The `display: none` is therefore paired, in the same block, with
`.col-name { width: 100% }`: a cell width outranks a col width in auto layout, which is what puts the
remainder back. With both rules the measured dead band is 0 at 390, 768, 1024, 1180, 1181 and 1440.

No DOM changes: `COL_WIDTHS`, `cellCount` and the `<colgroup>` are untouched, and the spacer's `colspan`
still describes the wide table.

Each row gains a `title` and an identical `aria-label` built from the cells' own functions — `countsLine`,
`confidenceLabel`, `stateLabel`, plus the title and `rel_path` — so the tooltip cannot contradict a cell
still on screen; `span.n` loses its path-only title for the same innermost-title reason. `aria-hidden` was
considered on the dropped cells and **rejected**: `display: none` already removes them from the
accessibility tree, and a statically authored `aria-hidden` would hide them at 1440 too. A test asserts no
cell carries one. The dropped facts are also all four in the detail panel, so on touch they are reachable
there — which is what makes the phone budget safe here and not on the project page.

Two things this run found and filed rather than fixed. `Contents` is clipped at *every* desktop width — a
447px `nowrap` sentence against a column that never exceeds **410.89px** (323.53 at 1024, 410.89 at 1180,
204.81 at 1440) — so the cell carries its own title and the compact form is `Mf-lmc2`. And the table drops
from 1148px to 521px one pixel above the 1180 breakpoint, when the aside takes its 600px back: `Mf-36k9`.
Neither is a regression — the first predates this batch, the second is the layout's own breakpoint — and
the UI is honest at both.

### A comment that had gone false

`web/src/lib/licence.ts`'s doc block said the backend's `LICENCE_TABLE` "knows only three" of the 11
distinct non-null licence values the reference library holds. That was true when it was written at 6.7.0 —
three is exactly what it resolved — and false the moment `Mf-er33` widened the table to 20 keys for 6.8.0.
`Mf-econ` is comment-only, no code change: the block now states the 6.8.0 measurement (all eleven resolved),
names `curiarium/api/tests/test_licence_table_mirror.py` as the thing that keeps the two hand-maintained
tables honest in both directions, and names the mirror test's two exception sets — API-only is `{cczero}`,
and eight spellings in the web table are display-only on purpose, because widening the enrichment door's
vocabulary past the eleven values the library actually holds is out of scope. Nothing else in the web app
described the API's table, so no other file moved.

### The evidence pass refuted three things: two are corrected here, one is filed

A fix-forward after the release is what made the record true, and it moved one attribute and one comment.
`Mf-hszy` gave its project rows a `title` and no `aria-label`, so at 768px and below — where `.col-group` is
`display: none` and the Group cell therefore leaves the accessibility tree — a screen-reader user got no
group at all, while the queue's rows, which `Mf-94u6` had deliberately given both attributes from one
string, still carried it. `AssetRow` now hands the same `projectRowTitle` string to `aria-label` as to
`title`, from one variable, because two separately authored strings drift exactly as the two tables in the
same app already had. And `index.css`'s dead-band comment quantified its (correct) mechanism with
"190.2px at table 736 and 333.5px at 992" — one-column figures for Contents alone, never the state the
comment describes. With both columns hidden and Name not stretched the measured band is **280.17px at table
736** and **413.53px at 992**, so the comment now carries those numbers and names that state: the same class
of correction as `Mf-econ`, a false measurement inside a comment, and corrected rather than left.
The third thing the pass refuted is the queue's Status badge ellipsizing at 390 — a design decision about
badge text or width, so it is `Mf-pc80` and the list below is ten tickets.

### Filed, not fixed

Ten tickets came out of this batch. None of them is a regression this release introduced, and none blocks
it; they are written down because a phone budget and a contrast decision both produce questions faster
than they answer them.

- `Mf-i6as` — `.project-body` keeps its `288px minmax(0,1fr)` grid at every width, so a structured project
  at 390 gives the files pane about 102px. No column budget can save that pane; the grid has to change.
- `Mf-36k9` — the 1181px cliff: the bundle queue's table drops 1148px → 521px one pixel above the 1180
  breakpoint, when the aside takes its width back.
- `Mf-lmc2` — `Contents` is clipped at every desktop width: a 447px sentence in a column that never
  exceeds 410.89px. Needs a compact form in the shared formatter, not a width.
- `Mf-jawk` — `.review-thumb` has no `flex: none`, unlike `.rowthumb`, so the thumbnail can be squeezed by
  the text beside it.
- `Mf-1wjo` — is a fourth breakpoint value warranted, or should the three that exist absorb the phone
  budgets?
- `Mf-vtgg` — the detail panel's Status word diverges from the row badge's on rows that are already
  projects.
- `Mf-5fx6` — Light's `.badge-neutral`, `.tag` and `.status-bar-api` are invisible at 1.257:1, and no
  palette check covers `--mv-border` at all.
- `Mf-rxtr` — cards and panels still carry no `--mv-shadow-pop`, so `DESIGN-SYSTEM.md` §2.1's elevation
  rule is half applied; it needs the owner's eye because of `.card.is-selected`'s ring.
- `Mf-k7mh` — the `Contents` comment's "364.5px at 1024" is wrong in three places: the probe printed
  323.53 at 1024 and 410.89 at 1180, so the defect above is argued from a number nobody measured.
- `Mf-pc80` — the bundle queue's Status cell is 96px at 390 against 108px of content, so an "Extract first"
  badge ellipsizes on the phone. `Mf-94u6` handed the freed Contents and Confidence width to Name and left
  Status at 96; the badge's text or its width is the owner's decision. Recoverable from the row title.

### Upgrading

Nothing to do beyond pulling: no route, no schema (17), no migration, no new dependency, no API contract
change and no data touch. No rule-set digest moved, so reports stamped before this release remain
comparable with later ones.

The version moves to 6.9.0 in `curiarium/api/version.py` and its three mirrors — `curiarium/web/package.json`
and the two places `package-lock.json` carries it, which is exactly what `check_version.py` compares. The
OpenAPI fixture's `info.version` moves with it, and that is the only change in the contract fixture.

The capture rig and the probes stay local tooling: `.plans/` is gitignored and the rig borrows
`npx playwright` from the cache, so no dependency moved and no lockfile line changed except the version.
That also means the 390 measurements quoted above are working-tree evidence, not shipped history — the
commit that made each change, and its tests, are what the repository keeps.

## [6.8.0] — 2026-12-05

Phase 4 — the polish phase, and the last — of the interface redesign ships as 6.8.0: `Mf-hvud` (4a, the
motion, the copy pass and the states audit across the ten screens) and `Mf-dg5u` (4b, narrow widths and
the five-theme capture pass), with one API fix riding alongside, `Mf-er33`, the licence write path. Phase 4
adds no screen; the ten screens are the ones phase 3 completed, `3a` through `3j`. Nothing below the
interface moved for 4a and 4b: no route, no schema (17), no migration, no new web dependency. The one API
change in this release is the licence table plus its tests.

### The seven transitions, and all seven of them exist

`.plans/ui-redesign/DESIGN-SYSTEM.md` §7 names seven transitions and nothing else may have motion. All
seven now exist and are tested in `web/src/lib/motion.test.ts` — 11 cases: the seven transitions, a case
proving the stylesheet parser reaches inside `@layer` and `@media` so a passing assertion means something,
and three asserting nothing else gets motion.

Hover and press are colour at 120ms, on colour properties only. A menu opens over 160ms as opacity plus a
4px slide from the side it opened. Both disclosure chevrons rotate over the same 160ms. A dialog runs over
220ms with the scrim fading and the card settling from 98%. The selection bar replaces the toolbar with one
160ms opacity cross-fade. A just-finished row fades the selection wash out once over 1.2s. The skeleton's
shimmer is 1.4s and linear.

Two new duration tokens joined the three that existed: `--mv-dur-fade` (1.2s) and `--mv-dur-skel` (1.4s)
beside `--mv-dur-fast` (120ms), `--mv-dur-med` (160ms) and `--mv-dur-slow` (220ms). The
`prefers-reduced-motion` block zeroes all five. `.skel` additionally sets `animation: none` under reduce,
because a 0 ms infinite loop is still a loop, and `.spinner` stops there too — a rotation is the one motion
§7 does not name, and it was the one motion the media query did not cover.

Transition #5 was implemented rather than deferred: `ui/asset-grid/LibraryToolbar.tsx` keeps both surfaces
always mounted in one 40px grid cell, and the muted one carries `inert` and `aria-hidden`, so the bar
genuinely cross-fades into the toolbar's place and there is no second tab stop.
`LibraryToolbar.test.tsx` proves the tab stops move with the visible surface by modelling the `[inert]`
rule by hand, since jsdom implements none.

### The copy pass and the states audit

The copy table in `SCREENS.md` was applied to the screens in this phase's set. UI text that described the
machinery rather than the thing — engine terminology, "walk", "registers it", "reverse read" — keeps the
fact and drops the machinery. Four rows of the table render from files outside that set — the Sessions
error line, the asset page's licence and facts, the `No preview` placeholder and the plan result — and are
left for a later pass; the last needs a design call rather than a copy edit, because it is the only place
a zero-step plan names the blocking project.

A new ratchet, `web/src/lib/noImplementationVoice.test.ts`, greps the ban list in the style of
`noRawStatusColor`. Its `EXEMPTIONS` table is empty and a test asserts it is empty; it ships at zero
exemptions, and four files were widened beyond the declared set so that no exemption was needed.

Every screen's loading, empty, filtered-empty, error and unknown states were checked against
`SCREENS.md`, and the matrix (`.plans/ui-redesign/evidence/phase4-states.md`, 70 cells) has no cell reading
"not checked". The Projects index no longer hangs on "Loading projects…" forever: a failed read is a danger
banner with Retry, and a later failure keeps the rows and says when they were last read. Operations carry
the same Retry and a last-read time. The grid's error banner survives a failed refresh instead of being
hidden by rows already on screen. The filtered-empty state names the query ("Nothing matched …") and proves
its hidden count, which is never 0 and never a guess, and its `Clear search and filters` also clears the
query ref — the old Reset left the search applied, which was a real bug.

`Skeleton` has zero production call sites: the primitive and its unit test exist and no production code
imports them, so every loading state in the app is a text line. The matrix says so plainly rather than
implying otherwise.

### The licence write path

`proposal_engine.LICENCE_TABLE` resolved three of the eleven distinct non-null `licence` values the
152-project reference library stores, so the other eight fell through `licence_from_token` to the echo
path: the enrichment door wrote the vendor's token back verbatim and offered no display. It now resolves
all eleven, with eight keys added in the spelling `_TOKEN_SEPARATORS` produces and no others. The display
side, `web/src/lib/licence.ts`, was already right in 6.7.0.

`cc` gets a display, `CC (version not given)`, and no URL: a token naming the licence family but no version
is not a legal claim, so linking a 4.0 deed would assert a version the uploader never stated, and 41 rows
say only "some Creative Commons licence". `cc-sa` and the long Thingiverse forms still get their 4.0 deeds,
and `pd0` is CC0, not by/4.0.

The door now says per row which of the two things happened: `fields == ("licence",)` when it normalised the
token, and `fields == ("licence","licence_url")` when it also linked. An unrecognised token such as `WTFPL`
is still echoed verbatim with no URL and is not mapped to "CC".

A frozen fixture, `api/tests/fixtures/licences/measured_library.json`, holds the eleven measured values
with their row counts (sum 90; the other 62 projects record nothing), so the test cannot drift from the
measurement. `api/tests/test_licence_table_mirror.py` parses `licence.ts`'s `CANONICAL` map with the
standard library, folds both sides the way `foldLicence` does, and pins the API against the web in both
directions with the exception sets asserted exactly: API-only is `{cczero}`, web-only is the eight
display-only spellings.

The `rule_set_tables` digest moved in the same commit (`061c9b96…` to `426f0e78…`) because the table is
inside the stamp, so reports stamped before it are not comparable.

### 125 captures, and the overflows they found

4b closed two evidence gaps: nothing had been captured below 1440px, and only two of the five palettes had
been looked at. The capture rig took 125 screenshots — 5 screens (library, asset, project, review bundles,
audit) × 5 themes (Neon Purple, Neon Green, Neon Blue, Dark, Light) × 5 widths (1440, 1180, 1024, 768,
390) — and asserts horizontal fit by machine in every one rather than by eye: both `documentElement` and
`main` scroll extents, the second being the real signal because `<main>` is the scroller. The first passes
by construction in this shell, and the script prints it as such.

It found 15 real overflows, all at 390 and identical across the five themes: the project page at 764px,
review bundles at 669px, audit at 435px. All are fixed. The projects table drops Creator and Source at
1024 and Licence too at 768, leaving Name · Files · Size · Updated, with all seven values still carried in
the row's `title`. The audit table keeps a declared inner scroll at 768, inside its own overflow container,
so the page still does not scroll.

Light was captured first, and the elevation question was settled by looking rather than by moving a ratio:
the outline plus `--mv-shadow-pop` carry elevation on the white-on-white surfaces, so no palette value
changed and no contrast minimum moved.

Two narrow-width defects and one design question were filed rather than invented: `Mf-hszy` (the project
page's file table clips Name to one character at 390; the column set is outside 4b's touch-set), `Mf-94u6`
(the review bundles queue squeezes Name to 30px at 390; its widths are fixed and the wrapper cannot become
an overflow container, because the queue is virtualised with the page as scroller), and `Mf-vx7e` for the
owner (does Light's outline need to be darker, and should cards and panels wear `--mv-border-strong`).

### Upgrading

Nothing to do beyond pulling: no route, no schema (17), no migration, no new dependency, and no API
contract change. The capture rig is a local script that borrows `npx playwright@1.65.2` from the cache,
deliberately not a dependency.

The version moves to 6.8.0 in `curiarium/api/version.py` and its three mirrors — `curiarium/web/package.json`
and the two places `package-lock.json` carries it, which is exactly what `check_version.py` compares. The
OpenAPI fixture's `info.version` moves with it, and that is the only change in the contract fixture.

Database reports stamped before this release are not comparable with later ones, because the rule-set
digest moved with the licence table.

## [6.7.0] — 2026-12-05

Phase 3 (sixth slice, and the last) of the interface redesign: the Projects index (`3i`) and Audit
with Not found (`3j`). Phase 3 is complete — all ten screens, `3a` through `3j` — and
`.plans/ui-redesign/evidence/phase3-all-screens.jpg` is the ten-screen contact sheet. The information
architecture is untouched — the same destinations, the same URLs, the same Operations-inside-Review —
and nothing below the interface moved: no API module, no route, no schema (17), no migration, no new
dependency and no API contract change.

### The Projects index is a list, with the card grid as the alternate view

152 projects on the reference library are a table now — Name · Files · Size · Creator · Licence ·
Source · Updated — mounted on `asset-grid/VirtualTable.tsx`, the one virtualised shell the Library, the
project page, Missing and the bundle queue already ride. The card grid survives as the other view
behind the same Grid/List `Segmented` control the Library uses, and a fresh session opens the list; the
preference is the session's, kept in the same `sessionStorage` slot as the Library's, so the two screens
answer the same question the same way.

Sorting is Name · Updated · Files · Size, and it is client-side because `GET /projects` takes no `sort`
parameter to honour: `routers/projects.py::list_projects` declares only the read dependency and
`project_service.list_projects` hardcodes `order_by(lower(name), id)`. The `sort`/`order` parameters
live on the asset route. Creator, Licence and Source are not sortable, and their headers do not pretend
to be.

### One licence rule, and it is display only

`web/src/lib/licence.ts` is the single verdict the UI renders — one rule, one place, called by the
Projects index and by the project page's header through `LicenceChip` alike. Every spelling of
"nothing" collapses to one unknown answer instead of a handful of different blanks: `null`, blank,
`unknown`, `licence unknown`, `n/a`, `none` and the rest of the folded set all read as unknown. The
recognised Creative Commons spellings canonicalise — `cc` reads as `CC (version not given)`; `cc-sa`
and the long Thingiverse sentences as `CC BY-SA` / `CC BY-NC` / `CC BY-NC-SA` / `CC BY-ND` /
`CC BY-NC-ND`; `pd0` and `cc0` as `CC0`. Anything else that is not blank is printed as stored, its
whitespace tidied but never blanked, and the stored value is never rewritten: the library's data is
not this screen's to correct. Measured on the reference library: 152 rows, 62 with no licence, and 11
distinct stored non-null values resolving to 8 labels.

Cards and rows also stop repeating the boilerplate "This thing was created by Thingiverse user…"
description: no description line is rendered on a card or in a row at all, rather than a sentence being
matched and hidden.

### Audit: the app's table grammar, and a table that stops lying about itself

The audit table keeps every filter it had — Actor, Action, Target, Since, Until, Clear — and wears the
app's own table grammar with explicit column widths. What changed is that its cells tell the truth:

- **Action** is the human label with the machine code kept in `title`, and `ui/audit/auditActions.ts`
  is the single table behind both the label and the filter's options — so the filter can name every
  action the API emits: 60 codes, including the three retired ones real logs still hold. `bundle.create`
  alone is 126 of the 455 rows on the reference log and had no option before.
- **Detail** is the key facts as one line — "count 2", "steps 1 · target import · workflow library-scan"
  — with the raw JSON in an expandable row beneath it.
- **An empty Request id is an en dash**, never a blank: 56 of 455 rows are background work with no
  request id.
- **The paging line never claims a range it does not hold**: `Showing 1–50 of 455` for a loaded page,
  `No entries` for a loaded empty one, and an en dash while nothing has loaded — it used to print
  "Showing 0–0 of 0" straight after a failed request. A failed request now keeps the last good page
  under a danger banner with Retry instead of wiping it.
- **The actor's role sits under the name** in subtle text and is said once; the kind appears only when
  it differs from the role, so `system system · system` is no longer a thing.

The sentence "Administrator access is enforced by the API, not by this page" is gone — it explained the
page rather than the log. The 403 notice stays, because that one tells the reader what to do:
"Administrator access required."

### Not found is the shell's Empty, and the page head keeps its width

The Not found page is the shell's `Empty` inside the standard `PageHeader`: "Nothing at `/wibble`", the
pathname verbatim as text, one sentence after it saying the address is not a page in Curiarium, and one
way back to the library. The asset-page hint appears only for an address that actually meant an asset
page — `/asset`, `/assets`, `/assets/…` — so a typo is not told about assets it never asked for. The
page head keeps the full content width and the reading measure sits on the prose, which is the only
part of the page that is read.

### Upgrading

Nothing to do beyond pulling: no schema change (17), no migration, no new route, no new dependency. The
version moves to 6.7.0 in `curiarium/api/version.py` and its three mirrors, and the OpenAPI fixture's
`info.version` moves with it — the only change in the contract fixture.

## [6.6.0] — 2026-12-05

Phase 3 (fifth slice) of the interface redesign: the work queues' tables (`3g`: Missing, Trash and
Imports) and Settings (`3h`). The information architecture is untouched — the same destinations, the
same URLs, the same Operations-inside-Review — and nothing below the interface moved: no API module,
no route, no schema (17), no migration, no new dependency and no API contract change.

### The missing queue is the shared virtualised table

`review/MissingTable.tsx` mounts `asset-grid/VirtualTable.tsx` — the shell the Library and the project
page already use, with its own `data-missing-table` marker — and `missingRows.ts` gives the columns in
the design's order: Name · Kind · Size · Last known path · Folder, then the row's actions. Only Name and
Size are server sorts; the path is a cell of its own in mono, an en dash where the row knows none.

Each row offers two doors and no more: a `Re-scan` scoped to that row's own folder (its accessible name
is `Re-scan <folder>`, and it starts the existing scan with `scopeOf(storage_path)`), and a danger-ghost
`Forget…` that opens the shared `AssetDeleteDialog` and deletes through the same `deleteAsset` call the
asset page uses. The header states its scan once — when, the counters and what was walked in one
sentence, with `ScanStorageAction`'s `showStatus={false}` so the new/known/missing/failed numbers are not
printed a second time — and its own `Rescan storage folder` remains the library-wide door that names no
scope.

### Trash: the empty state loses the purge button

The empty trash renders one `Empty` — "Trash is empty" and "Folders you delete wait here until the
trash is emptied." — and nothing else: no toolbar, no table and no disabled button (SCREENS §6a, F11).
The purge exists only when there are entries, only for an admin, and only as a danger ghost beside the
snapshot paragraph that says what emptying it will do; the list itself is a plain table of Name ·
Deleted · Size, because the trash is bounded by the purge.

### Imports: one line, and the folder upload joins Add files

The never-ran state is one line of text — "No mounted import has run. Imports from mounted folders
appear here while they walk." — with no card around it: a state that owes no facts owes no container,
and the panel's box is kept for a walk that ran and for the running, loading and failed states. The
running walk still says the counters are reported when it finishes, because the ledger records a run's
totals with its result.

`FolderScanPanel.tsx`, `useFolderScan.ts` and `folderScan.ts` are deleted (−474 lines). The local-folder
upload is the second door of `Add files` now (`Folder…`, offered for a library destination), and it
still only STAGES: the hint keeps the rule — "The folder name becomes a top-level folder; subfolders
stay nested." — and the `Skip the top-level folder name` option is still there for a folder the operator
wants flattened.

### Settings: an index that answers "what is set now?"

The index is one list 720px wide in four groups — This browser · Library & imports · Account ·
Administration — and every row says icon · title · description · current value · chevron, so a value is
read without opening anything. `settingsValues.ts` holds the rule: a row prints only what the client
already holds, so the two values that live on the server (the mount path and the storage template) read
as an en dash with a `title` saying where to read them, never as a plausible-looking guess. Below the
index, a footer states the deployment facts no single row owns: `Curiarium 6.6.0`, whether the API
answered (reachable, unreachable, unknown), and whether this deployment asks anyone to sign in.

### A section list beside every section

`SectionHeader.tsx` and its Back button are gone. Every section now has the same 200px sticky list
beside it, grouped exactly as the index is (`visibleGroups`, so it can offer neither a section the index
does not nor one in a different order), with the current section marked `aria-current="page"` rather
than linked to itself. Movement between sections still goes through `Settings`' `requestExit`, so a
draft raises the `Discard unsaved changes?` dialog exactly as the Back button did.

### Theme: six tiles painted from each theme's own tokens

The theme is a 3×2 grid of swatch tiles, each a miniature of the app painted with that theme's OWN
tokens — the palette is mirrored from the `html.dark` / `html.theme-*` blocks onto
`[data-preview-theme]` subtree scopes, and a test parses both spellings out of `index.css` and fails on
any disagreement, so the previews cannot rot into a second, prettier palette. The grid is a named
`radiogroup`: `role="radiogroup"` with `aria-labelledby` at the visible Theme heading, so a screen
reader announces the question as well as the answer. The radios themselves are still the browser's —
one tab stop, arrow keys select, no `tabindex` and no keydown handler of ours.

### Sign-in off is a neutral Empty, not an error

On a deployment whose `/health` reports `auth_required: false`, Sessions, Two-factor and Users each
render one neutral `Empty` saying sign-in is off and how to turn it on, instead of an error blaming the
operator for a 503. The section body is not mounted in that state, so no request is issued at all.

### Upgrading

Nothing to do beyond pulling: no schema change (17), no migration, no new route, no new dependency. The
version moves to 6.6.0 in `curiarium/api/version.py` and its three mirrors, and the OpenAPI fixture's
`info.version` moves with it — the only change in the contract fixture.

## [6.5.0] — 2026-12-05

Phase 3 (third slice) of the interface redesign: the Review bundles screen (`3e`). The information
architecture is untouched — the same destinations, the same URLs, the same Operations-inside-Review —
and nothing below the interface moved: no API module, no route, no schema (17), no migration, no new
dependency and no API contract change.

### One segmented filter whose counts partition the report

`review/bundleSegments.ts` owns the screen's arithmetic: `rowState` is ONE total assignment of every
report row to exactly one of `ready`, `extract-first`, `not-scanned`, `already-project` and `dismissed`
(a precedence, because `blocked_reason` has four server values and a `refusedButOnDisk` row is
simultaneously awaiting and already-a-project), and `segmentCounts`/`rowsInSegment` read that one
answer. The segments — Awaiting · Ready · Extract first · Not scanned · Already projects · Dismissed ·
All — print numbers that add up to `report.bundles.length`, which is what kills the "186 found" beside
"Showing 33 of 33" pair: every count on the screen, including the h1's and the tab's, comes from the
rows the table actually holds. The two visibility checkboxes (`Show dismissed`, `Show created`) are
gone; those rows are reached as the Dismissed and Already projects segments, whose counts match the
rows they reveal.

### The rows are the shared virtualised table

`AssetListBody`'s table was extracted into `asset-grid/VirtualTable.tsx`, and the bundle queue mounts
it as a `role="grid"` of `role="row"`s. The Library and the project page keep the same shell and the
same DOM (`data-asset-table`, `data-virtual-list`, the two `aria-hidden` spacer rows); only the columns
and the row component differ. The queue keeps its one-tab-stop contract: exactly one data row is
tabbable, nothing focusable lives inside a row, j/k are the ArrowDown/ArrowUp aliases, Space is the
selection glyph and Enter is the archive door. The path is no longer a column — it is in the Name
cell's tooltip and in the inspector, and the search field reaches it.

### One outcome-named primary per row state

`review/BundlePrimaryAction.tsx` is the one door the pane renders, chosen by `rowState`: "Create
project", "Extract and create project · N files", "Scan this folder". A row that cannot act renders **no**
primary and one adjacent sentence instead, never a disabled button. The retired
"Create project from this match" trigger and the duplicate "Extract" door are gone; the archive door
survives only as the Status cell's badge (and Enter), where the row that offers it is named.

### One detection line, and the notice cards are links

The h1's meta line now carries the whole detection story once — `Detected 14:32 · 33 found: 12
awaiting, 18 already projects, 3 dismissed` — replacing the "33 bundles found · N high confidence"
headline and the "Showing X of Y" footer. The duplicates panel and the scan-fidelity notice stop being
two full-width cards above the rows: each is a link on that same meta line that opens its disclosure,
and both close again from the link that opened them.

### The inspector: labelled sections, and what is in the archive versus what would be extracted

The detail pane is `.inspector-sec` sections with a `dl` of labelled facts (`Source`, `In the archive`,
`Cover`, `Archive`, `Creator`, `Licence`, `Excerpt`), a state badge whose title names the detector and
the shape, the "In the archive" counts, and — beside the shape chooser — the counts the chosen shape
would import, so the row's contents and the extraction's promise are read as two different numbers in
two different places. Dismiss is a ghost action below the pane's one primary.

### One walk, armed by entering Review

`useBundleDetect` holds the report and nothing else: the segment the operator is looking at is view
state in `BundleReviewView`, so re-entering the queue starts on Awaiting again. The hook lost its two
reveal toggles and its persistence paragraph, and the walk is now armed by the DESTINATION —
`enabled: canContribute && reviewOpen` — because `useReviewCounts` reads that one report and there is no
second count endpoint. Still never on app load, never polled, and exactly one walk per activation, so
the Bundles tab's count is a spinner and then a number (`ReviewQueueTabs` grew a pending set) whichever
queue the URL opened.

Phase 3 (fourth slice) of the interface redesign: the Review operations queue (`3f`). The
information architecture, the routes and the Operations-inside-Review nesting are untouched, and
nothing below the interface moved: no API module, no route, no schema (17), no migration, no new
dependency and no API contract change.

### The ledger is a table with nine columns

`operations/OperationsTable.tsx` is new and renders a plain semantic `<table class="table">` — chevron ·
Status (badge) · Operation · Target (mono) · By · Started · Took · Result · Undo — sharing the Library's
table grammar (`.fit`, `.num`, the sticky header, the density token's row air). It deliberately does NOT
mount `VirtualTable`: that shell's height cache keys one row per item, so the sibling `<tr>` an expanded
row appends would be unmeasured and every offset below it would drift. The queue still pages 50 at a
time by hand. `operationView.ts` grew `targetLabel` (the server's `""` reads "The whole library") and
`tookLine` (seconds under a minute, `m:ss` above, `–` when there is no parsable start), and the
`library-scan` done line now prints the scan step's own census — `0 new · 2684 known · 417 missing · 78
ignored`, plain numerals — instead of the generic "the scan finished". A failed row shows the server's
error as a danger sentence; the mockup's **Retry** is not built, because the ledger exposes no
`args_json` and a client cannot re-plan a failed row without an API change.

### The filters name themselves

Status and Type are labelled `Select`s whose first option is **Any**, Type listing all eleven workflows
the ledger carries (the old hand-written list omitted `mount-import`, the boot-submitted walk). "Only
mine" is a pressed `Chip` sending `submitted_by`, and it is omitted entirely when the session has no
username to narrow by. The summary sits at the toolbar's right edge and says what the table HOLDS —
`3 shown · 2 in flight · 1 failed`, or `N shown (so far)` when a full page says there is more. There is
no exact total: `GET /operations` returns rows and no count, so the summary never says "3 of 3".

### An expanded row is a disclosure, not a dialog

The chevron is a real disclosure button carrying `aria-expanded` and `aria-controls`, and expanding
appends a SIBLING `<tr>` whose one wide cell holds the Submitted/Started/Finished/Operation ID facts and
the server's steps in `index` order, each with a Badge and the step narration `ActiveWorkPanel` already
speaks. No `role="dialog"` is created anywhere in the queue: the narration is the row's own detail, not
a modal, and its cell opts out of the table's one-line ellipsis so two lists can render inside it.

### One action per row, and the rows stay tabbable

The row's single write lives in the LAST cell, exactly as the mockup draws it: **Undo** while the server
still says `available`, **Cancel** while the operation is in flight, the words **Superseded** / **Undone**
for a folded row, and nothing for a viewer. `busyId` makes only the acted row's button busy. Each data
row therefore exposes exactly one tab stop (the chevron) when it offers no write and exactly two
(chevron + its one action) when it does; the detail row contributes none. That is why this table is a
plain table and not a `role="grid"`: a grid's one-tab-stop model would need cell navigation for the
Cancel/Undo button the row must expose, and those are planned controls, not accidental ones.

### One in-flight number in three places

The tab pill now reads its unit — `1 in flight` — via `useReviewCounts.tabCountText`, so Operations'
count cannot be mistaken for a fifth decision count; an unknown count stays the bare en dash. The h1
pill (`countSuffix`), the tab and the summary all count `isActiveStatus` (queued + running + cancelling),
never "running", because narrowing to running would hide queued work. The badge's read moved out of its
own `rows.length` effect and into `load()`, after a settled page: it no longer freezes while work starts
and finishes. Above one page (or on a full first page) it still answers `null` and the three places read
the dash — an exact in-flight count needs a field the route drops, so it is a follow-up ticket, not an
invented query.

### Upgrading

Nothing to do beyond pulling: no schema change (17), no migration, no new dependency, no new route.

## [6.4.0] — 2026-12-05

Phase 3 (second half) of the interface redesign: the asset page (`3c`) and the project page (`3d`).
`3c` did not bump the mirrors, so both land under this one version. The information architecture is
untouched — the same destinations, URLs and Operations-inside-Review — and nothing below the interface
moved: no API module, no route, no schema (17), no migration, no new dependency and no API contract
change.

### The asset page: two columns, one inspector, Download in the header

`AssetPage` is a two-column layout: the file's viewer and facts on the left, one inspector on the
right. "Download" is a header action rather than the last control on a 1,964px page (CRITIQUE F17), and
the three Save buttons (name / tags / details) became one form with one `Save`. The "licence and source
are recorded on a project, not on a file" engineering note is gone from the screen; the inspector states
what it knows and `Not set` for the rest.

### The project page: one header, one plan, a tree and a table

`ProjectLanding.tsx` (1,322 lines) is gone, split into `ui/project-page/`:

- `ProjectPage` — the controller: three reads, the one plan, the dialogs, the two layouts;
- `ProjectPageHeader` — `PageHeader` with the `← All projects` opener (accessible name
  "Back to projects"), Projects › name crumbs, a 56px cover, the object `h1` and a meta line that states
  each fact once: files · size · origin · licence · source · updated · Add description;
- `ProjectDriftBanner` — one banner, fed by the plan;
- `ProjectPlanDialog` — "What will happen", the server's plan read-only over the shared `OperationReview`;
- `ProjectTreePane` — the 288px group pane, present only when the folder has two or more top-level groups;
- `ProjectFilePane` — the selected node's trail and totals, then the shared list table;
- `ProjectEditDialog` — the one edit surface: name, creator, licence, licence URL, source URL, markdown
  description, the cover strip and the parsed print settings, in one dialog with one Save;
- `ProjectDescription` — two clamped lines with `More`;
- `projectPageCounts.ts` — the page's arithmetic, pure and React-free;
- the four hooks: `useProjectMembers`, `useProjectDrift`, `useProjectAdoptPlan`, `useProjectUploader`.

**One plan object.** Before this, the page told the same story three times with three numbers: the
drift read counted *models* ("150 parts"), the adopt plan counted *files* ("171 files") and its button
counted one of them as a group ("in 8 groups" against a plan with 9). `useProjectAdoptPlan` is the page's
single `useOperationRun({ workflow: "adopt", target: project.id })` and its `plan.review` now feeds the
banner's sentence, the button's label, the "What will happen" dialog and the tree's pending nodes.
`review.groups` is keyed by the bundle-relative first path segment with `""` for the files at the folder's
root, so the loose bucket is named as loose files and is never counted as a group. `drift.count` and
`drift.groups[].members` remain models-only and appear only in a sentence that says "parts"; an unknown
number renders `–`, never a guess.

**The table is the shared grammar.** `AssetListBody` gained `variant: "library" | "project"` — Name ·
Group · Ext · Size — and the Group cell reads the deepest declared node from the same
`attributeMembers` attribution the tree's counts come from (`Top level` at the walk root, `Not in this
folder` for members whose bytes live elsewhere). There is still exactly one
`useVirtualRows({ mode: "list" })` call site, in `AssetGrid.tsx`.

**One Add files.** `AttachFilesControl` is deleted; `AddFilesDialog` gained a fifth source, "From the
library…", backed by the extracted `library/LibraryPickerPanel`, offered for a project destination. The
project page's attach flow (`useAttachToProject`) is adapted to the `Uploader` shape that dialog
consumes, so there is one dialog, one zip prompt and one upload queue.

`OperationPanel` gained an `injectedRun` seam (it still calls its own `useOperationRun`, with
`enabled: false`, so the hook order never changes) and a `variant: "one-click"` that draws the action
alone for a host that owns the review. `AdoptGrownParts` is that host's door and submits the page's run.

Deleted: `ProjectLanding.tsx`, `project-attach/AttachFilesControl.tsx`, and `ProjectContents`'s own group
tree (the project's structure now has exactly one renderer). `ProjectGroupTree` was retargeted from a
card disclosure to an APG `role="tree"` nav tree with a selection contract; `PageHeader` gained `leading`
and `className` slots and nothing else.

## [6.3.0] — 2026-12-05

Phase 3 (first half) of the interface redesign: the shell (`3a`) and the Library (`3b`), landed as
`a2a6cf5c` and `b1aaa7b1`. The information architecture is untouched — the same destinations, the same
URLs, the same Operations-inside-Review — and nothing below the interface moved: no API module, no
route, no schema (17), no migration and no new dependency.

### The shell: a wordmark, one work chip, one account menu, a 264px rail

The five per-theme logo PNGs and `logoForTheme` are gone; `Wordmark` draws the mark and the name from
text, so it cannot depend on a webfont and the theme cannot swap a bitmap out from under it. The
standalone Operations link became a stateful work chip — "No work running" / "Extracting · 2 of 4" /
"1 failed" — whose panel holds the one door to the queue, backed by a fourth `state=failed` read. The
account control holds the six theme radios, density and Log out (hidden when sign-in is off), and the
rail is a 264px column with no header block: `DestinationNav` owns the destination rows, `Sidebar`
keeps the "Folders N +" section, the filter and the All files / Unfiled rows. `NotFound` and
`NotPermitted` take their title from `PageHeader`, so every destination renders exactly one `h1` and
focus lands on it.

### The Library: an auto-fill grid, a new card, a list view, a selection bar

The grid packs `minmax(var(--mv-card-min), 1fr)` tracks (176 comfortable, 140 compact, 12 gap). The
card is a square preview with an overlay select box and kebab, a name and one fact line; the list is a
real virtualised table on the same `useVirtualRows` hook. A selection replaces the filter row in place
— the tri-state select-all box, the count, Select all N, Clear, then the verbs with `Delete…` pushed
to the far end — and the card kebab and the account panel share one menu surface. "Add files" is a
split button whose dialog has four sources and one focus trap. Deleted in the same ticket:
`AssetToolbar.tsx`, `FolderTiles`, the old card's filename/attribution/tag/No-tags/Select-label/
File-missing/prepared-summary blocks, the bar's inline folder picker and tag field, and
`bulkAddTags`/`bulkRemoveTags`. The `h1` count, the rail's All files row and the toolbar's
"1–N of TOTAL" denominator all read the same `counts.total`, so the three cannot disagree.

### The row estimate is derived, not measured

`estimatedRowHeight(density, columnWidth) = round(columnWidth) + 2 * --mv-card-pad + 38`, rounded up
to a multiple of 4: 38 is the name line plus the fact line's 2px margin plus the fact line, and
`virtualGrid.test.ts` parses `--mv-lh-sm` and the card tokens to keep the terms honest. That is 236 at
1440 comfortable and 208 at 1144 compact; a measured row replaces the estimate once it exists.

### Upgrading

Nothing to do beyond pulling: no schema change (17), no migration, no new dependency, no new route.

## [6.2.0] — 2026-12-04

Phase 2 of the interface redesign: the repeated class strings and hard-coded colours became
components, in three tickets that each landed on their own (`2a` form primitives, `2b`
surfaces and status, `2c` the three structural primitives below). Screens keep their layout;
what changed is that they now share one vocabulary. No API module, no route, no schema (17),
no migration and no new dependency.

### One page header, and focus that follows the page

Every destination rendered its own title: an `h1` here, a `text-lg` div there, nothing at all
on the Library's three scopes. `PageHeader` is now the one header — crumb row, title, count,
meta line, actions — and seven screen components render it (Library, Projects index, Review's
five queues, Settings index and section, Audit, the asset page).

It also owns the app's **route-change focus contract**, which is the reason it exists rather
than being a class string. A route change is a new screen, so focus now lands on the page's
`h1` (`tabindex="-1"`, marked `data-page-heading`), once. Before this, two screens focused
their own **Back button** on mount, which took a keyboard user straight off the title of the
page they had just opened; both `.focus()` calls are gone and the shell's rail-link fallback
is demoted to the destinations that render no header (`NotFound`, `NotPermitted`).

Nothing suppresses the focus ring: a programmatic focus does not match `:focus-visible`, so
the header adds no second ring and `lib/noPrivateFocusRing.test.ts` is unchanged.

Depth-1 trails are gone (a trail is for depth >= 2), and Project detail deliberately stops at
the crumb row plus a marked `h1`: its title lives in the two-column cover header that phase 3d
rebuilds.

### One dialog, and Escape/Tab that cannot be forgotten

Eleven modals hand-built the same full-screen overlay — `fixed inset-0`, a 70 % black wash, a
blur, the z-index, the centring, the padding — eight of them with the identical class string
and three with its tokens reordered. Each owned its own Escape, five trapped no Tab at all,
and three had neither, so Tab walked out of an `aria-modal` surface into the page behind it.

`Dialog` is now the only overlay: a scrim and a card built from `--mv-scrim`,
`--mv-surface-2` and `--mv-shadow-pop` with **no blur**, one Escape implementation
(`preventDefault` + `stopPropagation`, consumed but ignored while a request is in flight) and
one Tab ring from `lib/focusTrap.ts`. Each caller keeps its own subject — heading,
consequences, buttons, initial focus — and `role="dialog"`, never `alertdialog`. The
`fixed inset-0` count in `src/ui` is 11 → 0, and `lib/noRawOverlay.test.ts` keeps it there.
It does not ban `bg-black/` (a black chip is not a scrim) or `backdrop-blur` (a card may be
a material).

One behaviour change, and it is the safe direction: a **destructive** confirmation now opens
with focus on Cancel instead of Confirm, so a stray Enter cannot confirm a deletion.

### One menu surface, two kinds of disclosure

The card kebab and the account panel now share the menu box and its item markup, the
`MenuItem`/`MenuSection` model, one keyboard engine (arrows, Home/End, the typeahead
repeat-letter rule, Escape) and one outside-click rule. They do **not** share one JSX
element, because they are not the same thing: the kebab is an APG menu with a roving tab stop,
while the account panel holds a native `<select>` and a button and therefore has two tab stops
while open. What stays local to the kebab is its measured `position: fixed` placement, its
portal, close-on-scroll/resize and its commit path.

### Status, state and the rest of phase 2

145 raw status utilities (`text-red-400`, `bg-emerald-400`, …) in 88 lines across 36 files
became `--mv-danger|warning|success`: `Badge` for a state word, `Banner` for a notice,
`Button variant="danger"`, and the token utilities for prose. A disabled control is
`surface-sunken` / `text-subtle` / `not-allowed` and never an opacity trick, and a disabled
primary button will not type-check without a `reason` that renders as a `title`. Three
ratchets fail the build if any of it comes back: `noRawStatusColor`, `noAdHocControlClasses`,
`noRawOverlay`.

### Upgrading

Nothing to do beyond pulling: no schema change (17), no migration, no new dependency, no new
route.

## [6.1.0] — 2026-12-04

Phase 1 of the interface redesign: the colour system, one type face and one type scale. Every screen
keeps the DOM it had in 6.0.2 — the diff contains no `.tsx` change at all — and nothing below the
interface moved: no API module, no route, no schema (17), no migration, no dependency.

### A palette that can be checked

The five theme blocks were replaced with the redesign's values. The radial-gradient canvases and the
translucent ("glassy") panels are gone: every surface is now opaque, and elevation comes from the
surface ramp plus one outline instead of a blur. New semantic roles sit beside the legacy tokens —
`--mv-surface-0/1/2/sunken`, `--mv-hover`, `--mv-selected`, `--mv-border-control`, `--mv-danger*`,
`--mv-warning*`, `--mv-success*`, `--mv-scrim`, `--mv-shadow-pop` — so components can ask for a role
rather than a shade.

The legacy names still resolve: `--mv-panel-soft` now aliases `--mv-surface-sunken` (the eleven
places that painted an input or a panel with it are unchanged by construction) and the sixteen
`:hover` rules were re-pointed at `--mv-hover`, because one alias cannot serve both a surface and a
wash. `--mv-panel-overlay` aliases `--mv-surface-2` for `.bg-panel-overlay`'s consumers; the two real
scrims paint `--mv-scrim` directly.

### Contrast is now measured where it was only asserted

`src/lib/palette.test.ts` checked eight accent/focus pairs. It now checks twenty-nine, covering the
text tiers, the status colours, a selected row, a hovered row and the WCAG 1.4.11 3:1 for a control
outline, each with its own minimum (`TEXT_MINIMUM` 4.5, `NON_TEXT_MINIMUM` 3.0) instead of one
blanket 4.5. The eight original checks are unchanged, labels and measures both. `REQUIRED_TOKENS`
grew from 8 to 29.

Measured before and after with `tools/contrast.py`, over the same 25 pairs and the same five themes:
**19 failures → 0**, and the eight shipped checks pass on the new values unchanged. Every theme's
smallest margin now clears its minimum (Light was worst, at 2.45:1 for `text-subtle` on the canvas).

### One type face, one scale

IBM Plex Sans (400/500/600) and IBM Plex Mono (400/500) are self-hosted from
`public/fonts/` — five Latin-subset woff2 files, 100,620 bytes, OFL 1.1, licence text beside the
binaries and recorded in `NOTICE`. No CDN and no runtime request. The UI text is 13px/18px; the
seven-step scale (`2xs` → `2xl`) is in `index.css` as tokens and in `tailwind.config.js` as
`fontSize`, so `text-sm` is now 13px rather than 14px and `text-lg` 16px rather than 18px. Numbers
are tabular (`.num`). Radii are 4/6/10px. Inputs go to 16px under `@media (pointer: coarse)` so a
phone does not zoom a field on focus.

### Density keeps its old names until the card moves

The nine redesign density tokens (`--mv-control-h`, `--mv-row-h`, `--mv-gutter`, …) are added beside
the eight `--mv-density-*` names, which keep today's literal values. They are separate literals, not
aliases: `virtualGrid.ts` derives its row estimate from those eight, so nothing moves until phase 3
changes the card geometry in one commit with its tests.

### Flatter chrome

`.library-rail` and `.sidebar-shell` lost their accent gradient (and the shell its colour-mix
shadow); `.sidebar-new-button` lost its glow and its hover lift. A button that moves when you point
at it is the opposite of calm.

### Upgrading

Nothing to do beyond pulling: no schema change (17), no migration, no new dependency. The image
carries about 100 KB more in fonts.

## [6.0.2] — 2026-12-01

Two interface-level corrections and one that only affects people building this repo. No API
module, route, schema, dependency or migration changed.

### The status bar

It carried nine controls — brand, an API warning, Scan library, a theme picker, the username,
the role, an Operations link, an active-work chip and Log out — each defensible alone, and a
row of nine that was not. It now carries three: **brand**, **work that is happening** (the
chip and the Operations link) and **one account control** opening a panel with the identity
line, the appearance control and Log out. `Scan library` moved to the Library toolbar beside
`Add files`, where the scope it will walk is visible, with its permission and its
plan-to-review flow unchanged.

The rule is written into the component: a bar is for state and work, not for commands;
commands live where their object is. That sentence is why the theme picker and the scan
button should never have been there.

### The test environment has no network

A web suite was reaching a **real API on `localhost:8000`**, so the fast gate went red
whenever the app was running locally — the normal state while working on it. Measured: 51
requests escaped from three call sites across eight files; with a listener up the suite
failed 2 files, and with the port free it passed while making those 51 requests to nothing.

The test environment now refuses every network request and **fails the test that made it**,
naming the method, the URL and the fix. Deny-all rather than a `localhost` allow-list,
because the API base derives from a configured public URL. Two tests had been passing only
because the leaked read failed; both are re-pointed and now assert what they meant.

A race the in-image gate caught is also fixed: a deferred grant mint could land after its
test unstubbed the transport (1 in 6 runs); it is answered at the module seam instead, proven
across 16 uncached in-container runs.

### Upgrading

Nothing to do beyond pulling: no schema change (17), no migration, no new dependency.
## [6.0.1] — 2026-12-01

A polish release: six tickets over the interface 6.0.0 shipped — one owner where there had
been several, a surface given the ring it never had, a gap closed, and a wrong premise
corrected. No capability was added, and nothing below the interface changed: no API
module, no route, no schema, no dependency, no migration.

### The interface

- **One focus treatment.** `--mv-focus-ring` is declared in all five theme blocks and one
  `:focus-visible` rule draws every ring, so the keyboard indicator no longer depends on
  which component you are in. Six private CSS rings and twelve copy-pasted Tailwind focus
  strings are deleted, and two surfaces that had never owned a ring — the sidebar tree rows
  and most buttons — now get the same one. `lib/noPrivateFocusRing.test.ts` fails the build
  if a private ring reappears. Ring contrast is measured at or above 4.5:1 on the
  background, the panel and the card in every theme.
- **One location line.** The status bar carries no destination text. A destination states
  its own location through `ui/Breadcrumbs.tsx`, mounted by Library (through
  `FolderBreadcrumbs`, now a props-to-crumbs adapter), the asset page (through `AssetNav`),
  the Projects index and detail, Review once naming the resolved queue, Settings once above
  the section, and Audit. The two other trail implementations that existed are folded into
  it.
- **Operations is reachable from anywhere.** The status bar carries an always-present
  `Operations` link beside the active-work chip, gated by the same queue resolution the
  route uses: a viewer sees it, an unresolved session does not. It stays a Review tab — a
  link, not a second queue.
- **Density is a preference.** Appearance offers comfortable or compact, implemented as
  eight `--mv-density-*` length tokens consumed by the grid card, the review rows and the
  rail, and persisted in `localStorage` under `curiarium_density`. The virtual grid's row
  estimate is derived per density (344 px comfortable, 292 px compact), and the
  measured-height cache is invalidated and re-anchored when the density changes, so the
  scroll height stays honest. Every hit target stays at or above the 32 px floor.

### Fixed

- **Text documents preview inline.** The asset page renders them in a `<pre>` through the
  existing signed `?inline=1` grant, capped at the existing 1 MB text cap, with a named
  download above it. Markup documents keep their download notice, and no HTML is ever
  parsed.
- **The two "Generate preview" chips** (model and LightBurn) use the app's existing
  secondary-button string instead of the pre-6.0 one. The ticket's premise was wrong: the
  viewer has no toolbar of controls — a canvas or an SVG, and one on-demand chip — so
  there was nothing to restyle but those two strings.

### Verification

One full `make verify` on integrated `main` and one CI dispatch are this batch's shape, per
the batch policy.

## [6.0.0] — 2026-11-30

A product-model release. Two changes define it: **every action is an operation** the server
plans, reviews, runs, narrates and can undo, and **the interface is a set of real
destinations** rather than one screen switching modes. Everything below is the work between
`v5.2.1` and this tag.

Numbers that appear here are measurements on one reference library or on the repository's
own test suite; none is a promise about another installation.

### The operation model

- **One submission surface.** `POST /operations/plan` returns the exact steps, the counts
  and what is excluded with reasons; `POST /operations` submits that plan with an
  idempotency key; `GET /operations` is the shared queue. Operations and their steps are
  persisted, so a restart mid-operation resumes: a finished step is not repeated, an
  unfinished one resumes or fails naming the remainder.
- **Nine workflows**: `create-project`, `split-and-create`, `adopt`, `extract-and-create`,
  `extract`, `import-link`, `import-zip`, `library-scan`, `enrich`.
- **Primitives with one owner each**: `move`, `create-project`, `adopt`, `extract`,
  `register`, `scan`. A workflow sequences them and nothing else; a fat endpoint that
  survives as one opaque call has not been reworked.
- **Path locking** — overlapping operations queue, disjoint ones run in parallel. **Cancel
  between steps**, undoing what ran. **Undo until superseded**: a later operation touching
  the same paths makes the earlier ledger answer 409 with the reason.
- **Permissions follow one rubric**: an operation is `contribute` unless it can REMOVE data.
  Uploading and organising are a contributor's job; destruction is not.
- Eight fat endpoints were **deleted**, not deprecated: `POST /bundles/arrange`,
  `POST /bundles/create`, `POST /import/archive/project`, `POST /library/scan`, the four
  import doors, and `import_run` with migration 17.

### The interface

- **Destinations with URLs**: `/library`, `/projects`, `/assets/:id` — singular, because
  `location /assets/` is the bundle's own prefix — `/review/:queue`, `/settings/:section`,
  `/audit`. Deep links, browser back, and a rail that states where you are. "Back to
  library" is gone.
- **One status bar** owns identity, logout, theme, the library scan and an active-work chip
  that reads the server's operation. Page headers no longer duplicate them.
- **Library** is one destination with All files / Unfiled / Folders and a single **Add
  files** entry accepting a file, a folder, a ZIP or a URL, labelled with its destination
  and the count before it submits.
- **Asset detail is a page**: metadata, model and images at page scale, documents with
  **in-browser PDF viewing through the existing signed file grant**, provenance, files.
- **A project's contents are the engine's group tree** — nested, counted, keyboard
  navigable — with file-kind sections, and flat projects stay flat.
- **Review is a queue and a panel**, not a 2,015-line view: six modules, one review
  component for every workflow, and no direct-write path left in it.
- **Settings is an index of nine sections** in five groups; identity appears once, in the
  status bar.

### Fixed

- **The app was unusable on any plain-HTTP origin**: `crypto.randomUUID` exists only in
  secure contexts, and four call sites depended on it, so Review, operation submission and
  any drifted project crashed on a LAN deployment. One helper now falls back to
  `getRandomValues`, and a grep guard keeps a fifth call site from appearing.
- **The operations queue was always empty**: the client sent an empty `submitted_by`
  filter that matched nothing. An empty filter is now absent for the vocabulary filters,
  while `target=""` keeps meaning the library root.
- **The file route ignored `?inline=1`** and named every download by its index. It now
  honours an allowlist — PDFs, images, plain text inline; **HTML and SVG never**, because
  inline markup in the API's origin is stored XSS — and names the file, RFC 5987-safe.
- **A same-origin `/api` deployment blanked PDF frames** with `X-Frame-Options: DENY`;
  `SAMEORIGIN` is now scoped to the two framed routes and nothing else.
- **Broken-image icons** are gone: a placeholder says "no preview yet" in the same box,
  with contrast measured rather than assumed.
- **Thumbnails** are re-encoded at a 1024 ceiling (storage measured: 19.1 → 40.6 MiB on
  689 rows) and a restored library can **fill the thumbs it is missing** through one
  operation, with a dry run and a per-kind report.
- A scan that only walked part of the library can no longer report a clean disk; the
  operation says what it walked and answers `partial`.

### Upgrade notes

Schema 17. Migrations run at start; `import_run` is dropped in 17 and its history lives in
operations. **Rebuild the web image** if you deploy with the bundled nginx — the frame
headers are in it — and if you front the app with your own proxy, its `X-Frame-Options` or
`frame-ancestors` must permit the file route or PDFs will not render inline. Nothing on
disk is rewritten by the upgrade: rescan to refresh the tree, then review and adopt as you
please. Auth-disabled deployments remain first-class.

## [5.2.1] — 2026-11-27

Corrective release: the detection engine is replaced, and the behaviour changes are
those corrections — not new capability.

Every number below is a measurement **on one reference library** (151 projects, ~2,800
assets, ~190 detected rows). No count is a promise about another installation: another
library has different junk, different duplicates and a different number of projects.
Behaviour is stated as behaviour.

### Changed

- **One detector.** `bundle_detect.py` is deleted (2,038 lines, 78 definitions) and
  `proposal_engine` now owns both the ranking and the facts — metadata, provenance,
  hierarchical groups, twin verification, cover selection and documents. The engine runs
  app-free and offline, and is scored outside the app by `curiarium/scripts/propose_import.py`
  against real trees and a committed label fixture. On the reference library it agrees with
  every confirmed label and returns identical answers for eight archetypes under renamed
  copies, which is what proves the rules are shape-based rather than name-based.
- **Import is a visible decision.** Every row lists the shapes that fit, recommended first,
  with counts, and `manual` is always available. High-confidence rows create in one click
  and land on the project; everything else opens a guided panel where the cover, the
  metadata source and every value parsed from a document (with its source) is yours to
  accept, edit or dismiss. A licence is never written without an explicit accept.
- **Arranging.** Preview → apply → undo, from a review row and from a project page, with
  moves shown as moves and a stale plan refused rather than re-planned silently.
- **Adopting.** A project whose folder grew can take on the new files: the preview names
  them by group, and adopting turns new subfolders into real groups. Undo removes exactly
  what it added.
- **PDFs are read.** `pypdf` mines document info and text; on the reference library this
  gained a fact for 14 of 160 rows (licence +8, source_url +11, description +11) and 34
  provenance candidates across 13 rows, for 0.67 s over the whole tree.
- **Uploads land in your folder**, not in a private per-file directory, and a filename that
  carries a path is honoured or refused — never flattened into underscores.
- **A checked-out repository is a project boundary.** The API image ships git; when git
  cannot read a checkout the row says so and is offered as one project, never split.

### Fixed

- git was missing from the API image, so repository detection was silently dead in
  production and a git project was split into its parts. CI could not see it because eight
  git tests skipped, and a skipped test is indistinguishable from a passing one. The image
  now ships git and a test that runs **in the image** reds if it disappears.
- `sanitize_filename` flattened `/` into `_`, so `Folder/file.stl` became `Folder_file.stl`
  and named a directory that no folder row described — the disk and the tree disagreed.
- A path already inside an offered row is no longer offered again; duplicates become
  members instead of invitations to fragment a product. Print output (a folder of `.gcode`)
  is not a project.
- `add_assets` / `remove_assets` / `_extend_project` bound whole member lists into one SQL
  `IN`; adopting chunks at 500, so a large adopt cannot fail on its own size.
- `.dockerignore` did not exclude `.venv`, so the build context depended on the builder's
  machine and could shadow the packages the image installs. Both image contexts are pinned
  by a test that plants files and asserts they are absent from the built image.
- A finished rescan refreshes the folder tree from every door, and only when it changed
  something.
- ADR 0010's stale mechanics are marked rather than rewritten (83 unmarked blocks → 0);
  superseded decisions stay on the record and Decision 18 is untouched.

### Upgrade notes

Schema 14, no migration. Auth-disabled deployments are unchanged. Nothing on disk is
rewritten by the upgrade: rescan to refresh the tree, then review and adopt as you please.
Arranging is opt-in and undoable.

## [5.2.0] — 2026-11-10

The first tagged release of the fork. Everything below landed between `v5.2.0-rc.1`
(2026-10-29) and this tag — 300 commits.

### Added

- **Bundle detection engine** — seven rules identify an importable product from what
  is on disk: a Thingiverse readme, sibling vendor documents, the model/image/text
  trio, an id in the directory name, a title-shaped name, a single-root archive, and
  compound multi-part bundles. Each report carries the rule set's version and stamp,
  and an append-only ledger names every path a rule declined and which rule refused it.
- **Extract and create** — an archive becomes a project from the entries it planned:
  the listing is read before a byte is written, members resolve by storage path, the
  project and its members are committed in one transaction, and a second run on the
  same archive answers "already created" instead of making a second project. Archives
  that are already extracted are creatable too — nothing is re-extracted or overwritten.
  "Extract and create" works on a selection: one project per archive, per-archive
  verdicts, one queue refresh.
- **Identity** — OIDC SSO (Cosmos Cloud and generic providers), TOTP MFA, session
  revocation on password change, admin password reset, and first-run admin setup
  (`AUTH_FIRST_RUN_SETUP`) for a deployment with no local account yet.
- **Access control** — every route classified in one permission matrix and every
  mutating route mapped to an audit action, with boot guards that refuse to start on
  an unclassified route or an unaudited mutation. Users and roles admin screen.
- **Storage safety** — snapshots through CephFS `.snap`, ZFS, a BTRFS sidecar or
  nothing at all; signed file grants; no-redirect IP-pinned HTTP for outbound fetches;
  uploads streamed straight to storage with no `/tmp` spool.
- **Review queue** — one queue per job, APG keyboard patterns (single tab stop listbox,
  roving tabindex, manual activation), drift notices instead of silent attachment, and
  a per-row reason whenever a row is blocked.
- **Operations** — multi-arch GHCR images, an API variant with the ZFS userspace
  (`-zfs`), Cosmos and TrueNAS deployment guides, a docs reachability guard, and a
  publish-time assertion that the image names the commit it was built from.

### Changed

- Folders are 1:1 with disk. Deletes go to trash, and restore is a copy-back into
  `recovered/` — never a revert in place.
- Zip entries keep their original filenames. Provenance beats tidiness; the archive's
  title names the project and nothing is prettified.
- **A row's status comes from disk**: it is creatable when its key resolves to a
  registered folder holding registered models, not because a particular detection
  branch produced it. Blocked reasons are explanations now, not gates.
- A project created from a bundle carries its **images** as members, so a cover is
  chosen from the archive's own previews instead of being added by hand.
- Creating a project anywhere — review queue, files view, bulk — updates the Projects
  list and lands you on the new project.
- One project dedupe across every creation door, so a project made from a bundle is
  visible to the archive door and vice versa.
- Purple is the default theme, with contrast enforced by a test rather than reviewed
  by eye.

### Fixed

- An extracted archive reported as *"zip only — extract the archive in place"* and
  impossible to import as a project, because the row described a directory as a zip.
- A verified twin's own payload directory losing its row, leaving nothing that owned
  the files.
- Rows titled after a nested archive's filename instead of the product it belongs to.
- Blank covers and blank cards on deployments whose base image ships no mime database.
- Duplicate projects when two creation doors examined the same files.
- A stale Projects list after creating a project from Review or the Files view.
- A selection bar whose only live action was metadata enrichment on rows that had no
  source page — and which then refused with a paragraph of causes the API never sent.
- The bulk bar offering "Extract" but not "Extract and create", so a multi-selection
  had to be walked through detection a second time.

### Upgrade notes

- Schema 14. Migrations run automatically at start; take a snapshot first anyway.
- Deployments with auth disabled keep working: `/health` reports `auth_required:false`,
  routes stay open, and `/login` answers 503.
- No manual data migration. Bundles detected by an older rule set are re-detected;
  refuse-and-explain is preferred to guessing.
