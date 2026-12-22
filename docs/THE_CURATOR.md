# The Curator

A vault of loose files is not a library. A library is a vault where something has
decided what belongs together.

## It helps curate your library

The Curator is the part of Curiarium that reads what is on the shelf — the names,
the structure, and the documents inside archives — and works out which files are
one thing, which things are one series, and which folder is a maker's catalogue.
It ranks the interpretations the evidence supports and it writes nothing. Nothing
happens until you approve it: a proposal becomes a plan (`POST /operations/plan`)
and then an operation (`POST /operations`), with an undo behind it
(`POST /operations/{operation_id}/undo`). That separation is the subject of
[adr/0015-review-is-one-queue-with-no-direct-write-path.md](adr/0015-review-is-one-queue-with-no-direct-write-path.md).

The Curator is one of six staff members; the roster is in
[STAFF.md](STAFF.md). This page is about this member only.

## The two shelves

The thesis in one line: **discovery is the pain, but discovery is impossible
without metadata creation.** A collection has two shelves, and most software only
ever builds one of them.

**The disk is where bytes live.** It is boring on purpose: maker, drop, group —
predictable, browsable by any file manager, with no attempt to encode meaning in a
folder name.

**The catalogue is where meaning lives.** Projects carry a maker, a system or
series, a licence and a source, and those are exactly the fields that make search,
filters and facets possible. Take them away and a "browse by maker" screen has
nothing to browse by.

Folder names are a terrible metadata store. They are truncated, they are
inconsistent, and they are invisible to every facet a person actually wants: "show
me every mini from this maker that I can sell prints of" is not a question a path
can answer. And nobody hand-types metadata for 100,000 files. The Curator is the
metadata step. Because it does that step, discovery becomes possible. That is the
whole argument for the feature.

## The structure we aim for

A library, on disk, looks like this:

```
<library>/Artisan Guild/                                 a maker folder
<library>/Artisan Guild/202412 - Wrath of the Malakim/   one drop, one project
<library>/Artisan Guild/202412 - .../Azarel - Protector/ a group inside it
<library>/Fat Dragon Games/<a DragonLock pack>/          the maker's folder
<library>/Thingiverse/                                   a site folder
<library>/Arvalon 8/                                     a standalone, top level
```

Maker and system names (Artisan Guild, Fat Dragon Games, DragonLock, Aether
Studios, Cast N Play, Fates End, Thingiverse, Printables, MyMiniFactory) are
examples of what a library might contain. The engine ships no names of its own;
which makers and systems a library has is data its operator confirms.

Here is the correction that makes the point. `Fat Dragon Games/` is the folder,
but **`DragonLock` is a system in the catalogue, never a folder** — because
DragonLock ships from two makers, Fat Dragon Games and Aether Studios, so no folder
name could be right even spelled correctly. There is no path under which both sets
of packs sit together, and there never will be.

Two rules follow, and they are plain:

- Folders are where bytes live; projects are what belongs together. The two are
  kept independently, and a folder never moves merely to tidy the tree.
- A maker folder is a container we create, never a product we import.

What the tree does not encode is everything that matters most: the system, the
series, the licence and the source live in the catalogue, not in a path.

## How it turns that into a view

First the extraction half, in plain language. The engine looks at one folder and
returns the interpretations the facts support. Its docstring names them exactly:
"one project", "one project per part folder", and "add these parts to an existing
project" (`proposal_engine.py`). Each row carries the counts the interpretation
would produce and the reasons it is or is not recommended, so "one project over all
of it" and "one project per subfolder" are not a judgement call made in the UI —
they are rows with numbers next to them.

The worked example is Artisan Guild. In a read-only run over the owner's 3.3 TB
library (`Mf-sfid`), Artisan Guild is 55 rows and it plans **zero moves** — 141 GB,
9242 models, and every row's maker evidence is `ancestor-maker`. Follow that
sentence, because it is the whole design in miniature: the Curator proposes a split
and plans no moves, because the vendor folder is where those drops already are. The
split is real and the files stay exactly where they are.

**A demonstrated folder that nobody confirmed may name nothing.** That is the other
half of the same rule, and it is the half that used to be a lie (`Mf-1ifv`). A drop
nested under an unconfirmed container — `import/<container>/<drop>` — is proposed
**where it already is**: `proposed == current`, `moves == 0`, and its evidence line
says the run "is demonstrated by N drops but is not a declared maker, so no new
folder is named: the row belongs in the folder it is already in". Until that fix the
sentence and the destination disagreed: the row was moved to the TOP level under the
unconfirmed name (a folder that did not exist, named after a name nobody confirmed)
while the sentence denied any folder was being named. A **confirmed** container is
the opposite fact and still is: it is the destination, in the folder's own spelling —
the report never renames a folder that is already on disk. Only a move is ever
refused for want of consent; a row that stays put is not a move, so the review shows
it under "stays" with the engine's own sentence instead of "would be moved under X".
Since `Mf-snso` a row strictly inside the configured import area is filed OUT of it
instead (the `import-area` rule below): an unconfirmed maker's row lifts to the
library top level with the confirm-maker note rather than staying put inside the
area, while the in-place rule above still holds for rows outside the area.

Then the surfaces a person actually meets.

`/review/vocabulary` is where you confirm makers and systems. Its queue is labelled
"Makers & Systems", it is **paged** (`limit`/`offset`, with the unpaged `total` on the
wire so the screen can say "Showing 1-100 of 1,283"), and it sorts by rank, impact or
name — `rank | impact | name` on the tab's order, with rank the default on the
suggested tab (`VocabularyReviewView.tsx`). Asking for one `kind` fills one array,
which is what the place dialog's "is there a confirmed maker" question uses.

The impact column is a **stored** number, not one computed for the visit. What
confirming a name would move is measured by the suggestion run and by the refresh it
chains, written onto the row with the four stamps below, and read back by a plain SQL
page; a cold or stale queue shows the last number it has, with its age, instead of
making you wait for a fresh one. `order=impact` and `order=rank` sort in SQL over
those stored columns, so opening the queue costs a page and never a `placement`
preview per name.

The placement review is an operation, not a page. Its action label is **"Move under
makers"**, and its review sentence is generated so the counts and the reason cannot
drift apart: `N projects move, M stay, K refused - each refusal names the path and
the reason it cannot move` (`_relocate_sentence` in `operations_service.py`). When
any move leaves the configured import area the sentence says so: all-out reads `N
project(s) move out of the import area, M stay, K refused - each refusal names the
path and the reason it cannot move`, and a mixed plan reads `N project(s) move (X
out of the import area), M stay, K refused - ...`. The step summary follows: `move N
project folder(s) out of the import area` when every move leaves the area, `move N
project folder(s) under their maker and site folders and out of the import area`
when only some do, and the old summary otherwise. When nothing can be moved, the
sentence says so instead, because "nothing to do" and "nothing permitted" are
different facts. A third sentence covers the rows that were never a question at
all: `nothing to move: M row(s) are already where placement wants them; N row(s)
are inside the project's own tree and are not moved separately`.

**A cached row is in one of four states, and only one of them is a fault.**
`placement_service.decisions()` answers every row the Curator has CACHED, and most
rows in a real library carry no facts. `decided` is the ordinary answer. `not-candidate`
is a row that is deliberately not a placement candidate — a member of a bundle's own
tree, the import area, a container rule row, an archive — and it is counted in
`placement.not_candidates`, apart from `refused` and from `stays`. `never-measured` is
a row the pass has not measured, or stopped at a budget before measuring. Only
`unreadable` is broken, and only it carries an error. The review says each of the
three facts-less states in its own words — `inside the project's own tree, so it is
not moved separately`, `the Curator has not measured this yet - run a pass`, and the
old `the Curator stored facts this row cannot be decided from (…); the plan does not
guess` — and those sentences name no path.

**Identical reasons are one line, with a count.** `excluded[]` entries carry `count`
and `paths`, and `count == len(paths)` always; `path` is the group's first path, so a
group of one still reads `path: reason`. That is why the reasons are path-free: a
sentence that named its own row could never group, and a bundle with six member rows
would print six identical lines claiming the facts were unreadable.

The project page shows the group tree and the file table (`ProjectTreePane`,
`ProjectFilePane`), so you can see the interpretation as a structure and as a
listing of the same thing.

The project page also carries a drift banner: how much of a project's folder
material is not in the project yet. It reads **"1 file in this project's folder
isn't in the project yet"**, or **"<n> files in this project's folder aren't in the
project yet"** for more, and it is silent when there is nothing new.

## Evidence

This is the part worth reading twice. The engine collects evidence and ranks
interpretations; it does not score your files, only the interpretations against
each other, from evidence it can name — and it does not guess. The ladder is
`_MAKER_RANK` in `proposal_engine.py`, and in the reader's language it says:

- `ancestor` (0) — the folder a drop already sits in is the strongest evidence
  there is;
- `document` (1) — next, a document inside the archive that names a maker;
- `name-declared` (2) — then a name you have confirmed;
- `name-token` (3) — then a name the tree demonstrates;
- `creator` (4) — a corroborated creator counts;
- `system-default` (5) — a system's default maker is a gap-filler, and a document
  always outranks it.

**In the decision, a document-named maker outranks any signpost, and a signpost
confirms nothing.** That is a placement claim: `_MAKER_RANK` puts `document` above
`name-token`, and a signpost is only ever a hint. The queue asks a different
question, and the suggestion order there sorts by signpost points, then witnesses,
then fewest tokens, then name. The ordering key carries a tier too — since
`Mf-y6hs` `_SUGGESTION_TIER` is `documented`, `container`, `sibling`, `tree`, `name`
— and in the queue it now fires: `suggest()` passes the document statements the
cached fact bags hold, so a maker a document names is proposed and outranks one the
tree merely repeats. No document is opened for it; the statements are read out of
facts a pass already stored.

**The `ancestor` tier is retired, and `container` replaces it.** The queue used to
propose any folder sitting above a project root, which is how `marble machine`
(`import/OutOfMarbles`) and `xbox360 shell` (`import`) came to be queued as makers.
A folder is now proposed as a maker because it holds enough DROPS: an IMMEDIATE
child folder that holds a registered managed model somewhere in its subtree — an
`asset` row with `storage_path IS NOT NULL AND source_path IS NULL`, no suffix
filter — over the visible cached paths at ANY depth (children and models may lie
deeper than the walk), OR a registered managed archive (suffix `.zip`/`.7z`/`.rar`/
`.tar`/`.gz`/`.tgz`) sitting directly in the folder; a loose non-archive file
directly in the folder is not a drop. There is no twin dedupe: a child folder `X`
and an archive `X.tar` beside it are two drops and both count. Hidden and
app-owned segments are excluded exactly as the placement visibility rule excludes
them. Only folders that appear as walk-level entries (depth <=
`PLACEMENT_SCAN_DEPTH` = 3) are candidates. `suggestion_admission` no longer
answers ancestry (it answers `tree` for
a project root and nothing for a strictly-inside entry), `_strict_ancestors` is gone
from the suggestion path, and document admission is evaluated BEFORE any scope
refusal so a document-only name above the projects is not killed by the retirement.
The `min_siblings` floor is otherwise unchanged and no tier admits on a single
witness. An `ancestor` value survives only as a LEGACY source on rows an older build
stored.

**The container floor is 5, and that is a recorded deviation from the ticket.** The
ticket asked for `container_min_children` default **8**. On the owner's own library
that floor cannot admit the case the rule exists for: `Arid Hills Gaming` is a root
folder with EXACTLY FIVE immediate child folders that each hold managed models —
`Future_Worlds_Alien_Pod` 3, `High_Tech` 19, `Industrial` 20,
`Kickstarter_Stretch_Goals_Part_1` 11 and `Steampunk` 22 — so at N=8 it is never
admitted and the ticket's own acceptance (100-200 names AND `Arid Hills Gaming`
among them) is unsatisfiable. The ticket's own 149/80/53 numbers do not reproduce
either: the fixture has 142 folders at >=8 drops and 409 at >=5,
and the real rebuilt queue at N=8 lands around 48-52, below the band. The default is
**5**, the admit test is INCLUSIVE (`child_count >= container_min_children`), and the
boundary is load-bearing: a floor of eight cannot admit the five-child folder, and
exactly five children admits at five. `PlacementTunables.container_min_children`
clamps at 2 (`effective()`), because one drop is one drop; the
settings key is `curator.placement_container_min_children`, the wire field is
`placement_container_min_children` (`ge=2, le=100`, required), the env var is
`CURATOR_PLACEMENT_CONTAINER_MIN_CHILDREN`, and its evidence sentence names the
measured five. It is QUEUE-ONLY: it changes the next suggest/rebuild queue and moves
no stamp — it is deliberately absent from `placement_tables()`, `rule_set_tables()`,
`curator_surface()`, `doc_reader_surface()` and `_revision_payload()`, so
`vocab_revision` and `maker_revision_number()` do not move when it is edited, and the
decide-time numbers stay at three. Drops are not deduped against twins: on the
Artisan Guild fixture a child folder and its `.tar` beside it both count, so the
folder reads 80 drops (50 folders + 30 archives) where dedupe would report 55, and
Cyber Forge's three folders + three archives read 6. The import area below is the
opposite KIND of per-library value: it changes the walk and placement's pile
treatment, so it IS in
`_revision_payload()` and an edit to it moves `vocab_revision` (a queue-only knob
moves nothing; a decision input must).

**A name the evidence admitted is proposed WHOLE, never a token window.** `Mf-tysi`: a
`container` entry is proposed under the folder's own name (`.strip()`, surrounding
whitespace trimmed only, never a token window), and a `documented` entry is proposed
under the document's stated name (`.strip()` whole, a trailing parenthetical preserved
such as `Grimhollow Atelier (Studio)`), chosen deterministically among the non-handle
statements behind the entry: a statement whose trimmed name casefold-equals the entry
name wins, else the first sorted by `(casefold, name)`. A `documented` entry with only
HANDLE evidence, and every run-mined tier (`tree`, `sibling`, `name`), keep the run
canonical, which may be a sub-run. The reason is that a folder's whole name is not
itself a run: `Lord of the Print` holds 42 direct archives so it is a container, but
its only surviving run is `Lord of` because `the` and `print` are packaging words, and
proposing that would queue half a company name. The consequence is honest: a whole
name may carry packaging words, so `suggestion_refusal()` can report `packaging-word`
for a name the queue still proposes — the admission tier decides, not the name-shape
verdict. This is QUEUE-ONLY: placement, `makers`, `candidates` and every snapshot are
untouched.

**A container of drops is a maker whatever its name spells (`Mf-qfok`).** The name gates
answer "is this a maker's NAME" for a run, and a container folder holding the floor's
five drops (`container_counts()`, `placement_container_min_children`) is a maker
whatever its token count — so exactly two name shapes are admitted for CONTAINER
evidence and no other: ONE token carrying a letter (`single`), and two or more tokens
whose last is a one- or two-digit number with every earlier token carrying a letter
(`trailing`). `_container_name_shape()` reads those two off the same token extraction
`suggestion_refusal()` uses, and `suggestion_refusal(name, ..., tier="container")` skips
exactly three gates for them — `no-token-window`, `numeric-token` and `no-vendor-prefix`;
`MAKER_STOPWORDS`, `MAKER_CATEGORY_TOKENS` and the negative lexicon are untouched, so a
packaging word (`of`, `the`, `print`), a category word, a single-letter run, a
pure-numeric name, a three-digit tail and two numeric tokens are refused as before. A
container with no surviving run is proposed under its whole folder name with a
synthesized best run, and the relaxation stops at the same boundaries the container tier
always had: the floor of five, a `SITE_FOLDERS` name, the configured import area, a
project root (`tree` tier) and an entry strictly inside a project. The harness's tally
and `suggest()`'s withdrawal of refused stored rows keep the STRICT answer on purpose:
the tier belongs to evidence, not to a name. The consequence is honest — a container
folder whose name is a generic noun (a `Figure` folder holding 40 drops) or a nested
product name is QUEUED as a row the operator can reject, not counted as a real maker
hit; the ticket's measurement artefact names every new row. This is QUEUE-ONLY:
placement, `makers`, `candidates` and every snapshot are untouched, and no stamp, pin or
revision payload moved.

**Nothing inside a confirmed maker's folder is a new maker.** Whatever sits there is one of
that maker's releases, or a part of one, so it is never suggested, not even when a document
names it. The whole folder name has to be the maker's (or one of its other spellings). If
one maker really does live inside another's folder, add the name by hand. Suggestions made
before you confirmed the maker stay until you run **Rebuild suggestions**.

**A folder that starts with a maker you already know is a DROP of that maker, not a new
studio (`Mf-qvn9`).** Taking a container's whole folder name is what makes this
necessary: a release folder that is itself deep enough to be a container used to
collapse to its prefix, and now arrives beside its own maker —
`Grimhollow Forge - 2026-01 - Sunken Abbey` beside `GrimhollowForge`, the two spellings
matched as one name (`_compact` reads `grimhollowforge` for both). One queue-only pass
now removes any `container`-tier suggestion whose name STARTS WITH a name the
vocabulary already knows — a maker you confirmed, a name you rejected, or a name the
same run is proposing — and records it as a drop of that maker rather than asking you
whether it is a new company. The prefix is compared at WHOLE TOKEN boundaries and
never enumerates a separator: `<Maker> - ...`, `<Maker>: ...`, `<Maker> ...` and
`<Maker>_...` all count, and nothing ever looks for a dash or for a year. It is not a
substring rule: `Kestrel Work Bits` is not a drop of `Kestrel Works`, and a maker folder
is never a drop of itself, so the makers you keep stay whole and are still proposed as
the containers they are. A `documented` name is a document's own
statement and is never dropped this way, only a container. `--explain` answers a name
removed for this reason honestly — `not proposed: it is a drop of <Maker>` — instead of
saying no suggestion was ever this name. Stored `suggested` rows confer no authority
here: only what you confirmed, what you rejected and what this run proposes can drop a
folder. This is QUEUE-ONLY: placement, `makers`, `candidates` and every snapshot are
untouched.

**The app's own areas and one legacy bucket are refused by the QUEUE only, so
`import` stays coverable.** `proposal_engine.MAKER_APP_OWNED` is a casefolded,
queue-only set of the SEVEN live app areas — `thumbs`, `.incoming`, `.trash`,
`recovered`, `.snapshots`, `bundles`, `_source` — and its sibling
`proposal_engine.MAKER_LEGACY_APP_BUCKETS` holds the ONE historic pre-fork
MakersVault bucket, `unsorted` (deleted folders used to move files there; code gone;
only libraries carried over from that era have one). A suggestion entry whose FULL
library-relative path (scope prefix plus entry path) has a segment in either set is
refused outright, and the legacy bucket refuses its whole SUBTREE as well: the tree
under `Unsorted/` is not library evidence. `import` is in NEITHER set — it is the
owner's own folder, ordinary library content, refused only as a generic queue WORD
(see the category-word section below), so a run scoped to `import` mines it
normally. Neither table is `APP_OWNED`: `APP_OWNED`,
`library_scan.RESERVED_DIRS`, `rule_set_tables()`, `placement_tables()` and the
placement visibility/coverability rules are untouched, so `import` stays visible AND
coverable and the whole-library rebuild DELETES stale rows under it instead of
reporting them `skipped_uncovered`.

**The queue says WHERE each name came from, because your judgement is the only
backstop.** Every row's evidence carries a `source` and a count of the project roots
behind it, so a row you cannot place is a row you can question:

| `source` | what it means | what the row shows you |
| --- | --- | --- |
| `documented` | a document a pass already read names it | the file, its page, and its `@handle` if it states one |
| `container` | the entry is a folder holding enough drops (immediate child folders each holding a registered model, or registered managed archives sitting directly in the folder) | a container of N drops - folders or archives |
| `ancestor` (legacy) | a row stored by an older build: the entry is a folder ABOVE the projects it holds | an ancestor folder of N projects |
| `sibling` | N project names spell the same run | N project names share this run |
| `tree` | the entry IS a project folder | that project's own name |

That is a deliberate check on the queue's own cleverness. The suggestion run admits
names per ENTRY, so an entry strictly inside a project is a component of that project
— `Hand L` and `Mountain A` are parts of the collection above them, not companies —
and it is dropped silently rather than queued for you to reject. A name above a
project, or in a document, is the other case. The two keys were added to evidence
entries without changing their identity: a stored row keeps one entry per place, so
the first run of a new build refreshes the reason and adds no second copy of a folder.
A row queued by an older build carries neither key, and a blank means "older row",
never `tree`.

**A name that is only signposts is a category, not a maker, and is not proposed.**
`Miniatures` and `Studio Miniatures` are the examples: they are English words doing
the work of a label. `maker_signposts.py` carries two generic English word lists
and three pure functions over an already-folded token list — `points`, `category`
and `annotation` — and a signpost is only ever a hint.

**A category word or phrase is a HARD drop, not a rank penalty.** `themes`, `themed`,
`modifications`, `papercraft`, `appendix` and `misc` joined
`maker_signposts.MAKER_NEGATIVE_SIGNPOSTS` (queue-only: never `MAKER_STOPWORDS`,
never in `placement_tables()`/`rule_set_tables()`), and a hard queue-only gate lives
in `proposal_engine.py` beside the suggestion gates: `MAKER_CATEGORY_TOKENS` — SEVEN
words, those six plus `import` — and `MAKER_CATEGORY_PHRASES` (`unknown origin`),
with the reason codes `category-word` and `category-phrase` in `SUGGESTION_GATES`
before `no-vendor-prefix`. A run CARRYING one is refused hard — dropped, not merely
rank-lowered — because the negative list alone only lowers the rank of a mixed run
(`suggestion_gate`'s part-word rule fires only when EVERY token is negative, which
`Misc Creatures` and `Themed Latches` are not). The seven words are of TWO kinds:
the six categories are in the lexicon, so they also steer a mixed run's rank, while
`import` is NOT a category and NOT in `MAKER_NEGATIVE_SIGNPOSTS` — a generic English
word, hard-drop-only and stamp-neutral, moving no rank and no stamp. `unsorted` is
NOT a category word at all: it is the legacy bucket place above. Neither list
reaches `_maker_token_ok` or `placement()`.

**Spellings fold.** "V3LLM00R Forge" and "Vellmoor Forge" are one name: the key
normaliser lowercases, splits on punctuation, and folds digits (`3`→`e`, `0`→`o`,
`1`→`l`, `5`→`s`, `7`→`t`, `4`→`a`, `8`→`b`, `9`→`g`) on any token that also
contains a letter (`_LEET_FOLD` in `proposal_engine.py`). There are two key spaces
on purpose: the placement key folds case and punctuation only, while the suggestion
key adds the digit fold, so a decision taken in one space cannot quietly rewrite the
other.

**Similarity only ever PROPOSES a merge; it never performs one.** `name_similarity.py`
calls itself a hint generator, and a merge happens only when an operator posts a
`merge` decision.

**A rejected name is not proposed again.** It is filtered at the source in the
engine, so it is not a maker, not a candidate and not suggested. There is one
exception and it is worth stating honestly: rejected *pairs*. That list is capped
(`REJECTED_PAIRS_MAX = 1000` in `vocabulary_service.py`) and pruned first-in,
first-out, so on a library that accumulates more than a thousand refusals the
oldest ones can be asked about once more.

**A suggestion run is upsert-only — but the Mf-994l withdrawal and the new rebuild
re-derive, and they change the queue.** A normal `vocabulary-suggest` run still
upserts `suggested` rows and never rewrites a name the rules already queued: a rule
change re-ranks, and a name the run stops proposing keeps its `suggested` row until
you decide it. Two things move that: the Mf-994l withdrawal, and the whole-library
`vocabulary-rebuild` operation.

**Retiring the `ancestor` tier needs no migration — and `suggest()` will not clean
up after it.** The schema stays 24. Stale rows an older build stored with source
`ancestor` are removed by the whole-library rebuild's delete pass, and because
`suggest()` is upsert-only it does NOT withdraw them: only a `--rebuild` clears them.
Run the rebuild, not a suggestion, after upgrading.

**An upgraded library keeps its old shortened rows beside the new whole-named ones
(`Mf-tysi`).** Because `suggest()` is upsert-only and the withdrawal guard exempts a
row whose stored evidence carries a `container` or `documented` source, an upgraded
library that already stored `Lord of` keeps it beside the new `Lord of the Print`
row, and a plain suggest withdraws nothing. Run `vocabulary-rebuild` after upgrading:
its delete pass clears the stale shortened rows.

**An upgraded library also keeps its old drop-shaped rows until you rebuild
(`Mf-qvn9`).** The drop-of rule stops PROPOSING a container that is a release of a maker
you already know; it deletes nothing. A `suggested` drop-shaped row already stored whose
stored evidence `source` is `container` or `documented` is NOT withdrawn by `suggest()`
— that evidence is what the `Mf-tysi` exemption above protects from the withdrawal pass
— so a plain suggest leaves it queued. Run `vocabulary-rebuild` after upgrading: its
delete pass clears such a row in one pass while the parent maker is proposed. Legacy
rows whose stored evidence carries no such `source` are still withdrawn by the existing
`Mf-994l` rules.

The withdrawal is still a deletion you did not ask for, so it has four guards. It
runs WHOLE-LIBRARY (no scope), because "no token window survives" is a claim about
every level. It SAW THE ROW: every FOLDER that row's own stored evidence names must
be a level the run covered, tested by the shared `_place_coverable` predicate — a
folder is coverable when it is visible and no deeper than the scan's depth bound, so
a shallow visible stale path IS coverable. (A document witness names a file and a
handle witness an identity; neither is a place the scan visits, so neither counts
against the row.) Only UNDECIDED rows are touched; a confirmed or rejected row is
yours. And a row a system points at is kept. It is reversible — the withdrawal is
journalled like any other batch, so undo puts the rows back — and the next run
withdraws them again, because the name is still a part.

**A `container` or `documented` row is exempt from the withdrawal (`Mf-tysi`).** A
`suggested` row whose stored evidence has any entry with `source` in
`{"container", "documented"}` is SKIPPED by the withdrawal, because its whole name may
carry a packaging word that `suggestion_refusal()` reports (the refusal is about token
shape only; the admission tier admitted the whole name). Legacy rows with no `source`,
and a row whose evidence is document-only or handle-only, keep the old behaviour.

`vocabulary-rebuild` is the wider door, submitted through the same
`POST /operations/plan` + `POST /operations` as any other operation (no new HTTP
route). It re-derives the whole suggestion queue under the current rules AND the full
admission rules (not only the name gates), clearing `suggested` rows the rules no
longer propose, renaming/absorbing/refreshing the ones they do, and keeping every
confirmed and rejected row untouched. It skips a `system.maker_id` target and rows
whose stored folder evidence the walk cannot cover. It computes a pre-confirm
sentence of the counts before you confirm once, and it is undoable through both
`POST /operations/{id}/undo` and `POST /curator/vocabulary/undo`. It also writes the
`curator.suggestion_run` completion marker, so the queue's empty state says the run
happened.

**The eight vocabulary decisions** are `confirm`, `rename`, `merge`, `split`,
`reject`, `add`, `add_list` and `reject_pair` (`_DECISIONS` in
`vocabulary_service.py`), where `add_list` is the bulk door beside `add`: many typed
names in one paste, one batch and one undo. A decision moves no file: it changes what
the Curator may *propose*, and a proposal still needs a person to accept it in the
queue.

**The ordered rule tuple is `PLACEMENT_RULES`** in `proposal_engine.py` — eleven
rules, in this order: `casing-variant`, `ambiguous-vendor`, `ancestor-maker`,
`two-makers`, `document-maker`, `name-evidence`, `creator`, `site`, `system-hold`,
`top-level`, `import-area`. The order is the priority: the first rule that can
decide is the one that decides. `import-area` is appended LAST and applied after
the ten evidence rules as the filing override for rows strictly inside the
configured import area.

`PLACEMENT_MIN_SIBLINGS = 3` is the floor below which a shared name run is a
coincidence rather than evidence (`proposal_engine.py`); an operator can move it
with `CURATOR_PLACEMENT_MIN_SIBLINGS` in `config.py`, alongside the other tunables
listed in [architecture/CONFIGURATION.md](architecture/CONFIGURATION.md). There are
FIVE tunables: three decide-time numbers (`min_siblings`, `creator_corroboration`,
`dominance_threshold`), one evidence-time cap (`maker_pdf_pages`), and the
QUEUE-ONLY container drops floor `container_min_children` (`Mf-y6hs`), which counts
drops (immediate child folders holding a model or direct registered managed
archives) and changes the next suggest/rebuild queue and nothing already placed.
Beside those five numbers is
the per-library import area folder name (`Mf-10ov`): key `curator.import_area`,
default `import`, `""` off, ONE folder name at the library root (nesting is refused),
and NOT an env var — a per-library value like the vocabulary, edited in
Settings → Curator or `POST /settings/curator`. It is deliberately absent from
`placement_tables()`/`rule_set_tables()`/`curator_surface()`/`doc_reader_surface()`, and
PRESENT in `_revision_payload()` so a change to it moves `vocab_revision`.

**The import area is transparent to the queue walk, a pile to placement, and
emptied of projects by the `import-area` rule (`Mf-snso`).** One setting, three
consequences: the configured folder is transparent to the bundle queue walk — never
a row itself, its children walked normally — and placement treats it as a
pile/split container, never a maker (split-container precedence over system/vendor,
skipped as ancestor evidence for a row beneath it, and the note `'<parent>' is a
split container, not a maker`). The refusal the queue records follows the folder's
shape: a LEAF transparent folder (no offered children) reads `import-area`, while
one with offered children reads `container-rule` by the existing ancestor precedence
in both the live and the cached ledger. With the default `import` the walk/pile
behaviour is unchanged; with a renamed area the old `import` folder becomes
ordinary, and with `""` no folder is special.

**Filing out of the import area is the eleventh rule, applied LAST.** Any decided
directory row strictly inside the configured import area (top component matched by
`curator_areas.area_key`; `""` disables the rule; rows outside are byte-identical
to before) is filed OUT of it by `_file_out_of_import()` after the ten evidence
rules:

- a **confirmed** maker (`library.maker_display` — an operator-confirmed vocabulary
  row or an alias of one, never a suggestion) keeps its visible destination
  `<maker>/<name>`;
- an **unconfirmed** maker (mined, demonstrated or suggested), or an undecided
  directory row (ambiguous vendor/site, two makers, casing variant, system hold),
  becomes `kind="project"`, `rule="import-area"`, and lifts to the **library top
  level** (`<name>`), keeping the maker suggestion; its evidence appends `confirm
  '<maker>' and re-run to file it under the maker` (no confirm note for a
  conflicting-evidence undecided row); no folder is created from a suggestion;
- **no evidence** files to the top level (`rule top-level` unchanged); a site
  destination outside the area (e.g. `Thingiverse/X`) is kept — a site folder is a
  placement folder, not a maker folder;
- **archive rows** (`archive_only` or `kind="archive"`) are never made `kind
  "project"` and never directory-moved by relocate; one whose destination would sit
  inside the area is proposed at the top level with the archive sentence appended
  (`archives are not moved by relocate`).

The invariant: every decided directory row strictly inside the area is `kind
"project"`, `moves == 1`, with `proposed` outside the area. Nothing moves
without the confirmed `relocate` operation (or bundle-create's prepended move): the
engine, cache and suggestion/impact paths write no files, so there is NO auto-move.
On the review, `placement.unconfirmed` carries the rows BEHIND an unconfirmed maker,
sorted by path: refused rows (`disposition: "refused"`, `note: ""`, rendered as
before) and rows lifted to the top level (`disposition: "top-level"`, `note` =
`confirm '<maker>' and re-run to file it under the maker`). It is not every refused
row — collisions, unreadables and archives have no maker. The planner refuses for
want of consent only when the destination is actually UNDER the unconfirmed maker
(an ancestor component, never the basename), so a top-level lift MOVES. Two
plan-time intra-plan refusals are named with both paths: a nested source (`a project
whose folder holds another project is never moved separately`) and a duplicate or
casefold-equal target (`two projects cannot share one destination folder`). The
move cap is `MAX_RELOCATE_MOVES = 400` and there is NO setting that raises it;
above it a plan is a plan-time 409 naming the count and the cap, and the remedy is
narrowing the scope or `params.paths` as separate operations, each independently
undoable. The owner fixture's 151 projects plan 157 moves, which fits under 400 in
one run.

## What it will never do

Each of these is a promise the code keeps, not a policy statement.

**It will not invent a licence.** A licence is what a document states, and nothing
else.

**It will not fetch a vendor's image to use as a cover.** The engine has no HTTP
client at all — its only URL import is `urlparse`, for reading a parsed source —
so covers are candidates it measures from what is already in the library.

**It will not present a parsed suggestion as a fact.** A maker taken from a
document is evidence with a rank and a stated source, which is why every row can
explain itself: that is what `--explain` prints.

**It will not move a file without an approved operation and an undo.** The engine
has no rename, link, unlink, mkdir or write-file path at all. This is the property
that lets it run against a live mount.

**It will not treat an unconfirmed maker as consent.** The review does not move that
row; it says **"confirm the maker first at /review/vocabulary"**.

## What it costs, and why that is now fine

Reading archives is the expensive part, so a pass is budgeted. The budget is three
numbers, all in `config.py`: `CURATOR_PASS_SECONDS` 300,
`CURATOR_PASS_ARCHIVES` 200, and `CURATOR_PASS_PEEK_BYTES` 1073741824 — one GiB of
archive bytes peeked.

A pass stops **before starting the next row** when any of those budgets is spent,
and writes what it covered and what is left to the `curator_pass_state` table. It
stops cleanly at a row boundary and records its coverage and backlog, and the rows
it already measured are served from cache next time. The continuation is the cache,
not a cursor: there is no stored walk position to resume from. One honest caveat:
a single row's archive harvest can overshoot the archive and byte budgets, because
the counters are bumped after the work rather than before it.

What it reads inside an archive is capped too, in `proposal_engine.py`: at most 12
documents per row across every archive the row owns (`PLACEMENT_ARCHIVE_DOCS`), 24
candidate members per archive (`PLACEMENT_ARCHIVE_MEMBERS`), 16 MiB for one member
read into memory (`PLACEMENT_ARCHIVE_MEMBER_MAX`, 16 * 1024 * 1024 — over that it
is not parsed unless a caller supplies a scratch directory to spill it to), and 48
pages from one PDF while harvesting maker evidence
(`PLACEMENT_MAKER_PDF_PAGES`). The detect reader is tighter for loose documents:
`PDF_MAX_PAGES = 4` and `DOCS_MAX_PER_FOLDER = 32`.

A cached row records a path fingerprint and five stamps (`_stamps()` in
`curator_cache.py`): `curator_version`, `doc_reader_version`, `rule_set_stamp`,
`vocab_revision`, `system_vocab_revision`. The fingerprint is a separate check from
the five, and the invalidation matrix follows from that:

- A **decision** change — `CURATOR_VERSION`, or the rules, which is
  `RULE_SET_STAMP` — re-decides from the cached facts with **zero archive reads**.
- A **reader** change (`DOC_READER_VERSION`) re-peeks.
- A **vocabulary** edit splits in two: a maker edit (`vocab_revision`) re-decides
  only, while a system edit (`system_vocab_revision`) re-derives the row's facts
  from its loose documents and then re-decides — a document read, never an archive
  peek.
- A **path fingerprint** change re-measures and re-peeks.

`CURATOR_VERSION` and `DOC_READER_VERSION` are internal integers (8 and 2). Neither
appears on a bundle or a placement row; both are exposed only on
`GET /curator/status`. `rule_set_stamp` is a stamp, not a version.

That is the cache a MEASURED row lives in. The impact number the review queue shows is
a second cache with its own stamps, and it is the one that decides whether opening the
queue re-decides anything (it does not — see below).

## The four stamps under a stored impact number

A row's impact — what confirming that name would move — is measured once and STORED on
the row (`impact_rows`, `impact_moves`, `impact_bytes`), together with the moment it
was measured (`impact_as_of`, `NULL` for never) and four stamps. The number still
holds only while all four still hold, and each one keys on something different:

| stamp | what it keys on | which writer moves it |
| --- | --- | --- |
| `impact_vocab_revision` | the maker revision, `maker_revision_number()` — a sha256 over every `maker` row plus the three decide-time tunables (`min_siblings`, `creator_corroboration`, `dominance_threshold`) and the per-library import area folder name (`curator.import_area`), a per-library DECISION input, NOT queue-only like the container floor: they move `maker_vocabulary`'s promotion floor, the dominance/sibling rules and the walk/placement pile treatment | any maker write — a confirm, rename, merge, split, reject, add, undo, or a suggestion run that adds a row — and an edit to those three tunables or the import area |
| `impact_system_vocab_revision` | the system revision, `system_revision_number()` — a **separate** key, because `load()` builds makers, aliases, rejected names and `system_makers` from BOTH tables, and a system's spelling or `maker_id` moves `_system_key`, `_nearest_system` and the system-default maker claim; its payload folds the same decide-time tunables and import area | any `system` write, and an edit to the three decide-time tunables or the import area |
| `impact_rule_stamp` | `f"{CURATOR_VERSION}:{PLACEMENT_RULE_SET_STAMP}"` | an engine or rule change: identical facts re-decided by different rules, which no revision covers |
| `impact_facts_fingerprint` | a sha256 over the sorted `(path, decision_digest)` pairs of every `curator_measure` row with `decision_json NOT NULL` — exactly the set the run reads | any measurement: a pass that measures, re-decides or prunes a cached row |

Four things are deliberately **not** stamps, each for a stated reason. The signpost
lexicon is out because it ranks suggestions and never reaches `placement()`: a queue
that went stale on a word edit would re-measure every name to reorder a list.
`decided_at` and `decided_by` are out because when a person decided changes no
decision. `placement_maker_pdf_pages` is out because it is evidence-time — it changes
what a pass READS, and the impact answer is computed from facts already read. The
container drops floor `placement_container_min_children` is out for the same reason
the signpost lexicon is (`Mf-y6hs`): it shapes the next suggest/rebuild queue
and no placement decision, so it enters no stamp and no `revision()`. The import area
`curator.import_area` is IN by contrast: it is a per-library decision input that
changes the walk and placement's evidence/pile treatment, so an edit to it moves both
revisions and every stamp that folds them. An edit to the import area moves BOTH
`vocab_revision` and `system_vocab_revision`; freshness checks `curator_version`, then
`rule_set_stamp`, then `vocab_revision` before `system_vocab_revision`, so a plain
setting change reports `STALE_VOCAB` (and the 6.38.0 upgrade, bumping
`CURATOR_VERSION` 6 → 7, and the 6.39.0 upgrade, bumping it 7 → 8, report
`STALE_CURATOR` first). Stored impact numbers are untouched and marked stale until
recomputed; facts-None stubs are re-measured rather than re-decided. `Mf-snso` moved
`CURATOR_VERSION` 7 → 8 with `CURATOR_SURFACE_PINS[8] =
92ba1cdf1878682d472aa3a18931b01d589cc900d4641eb65b3de5dea69cb666` (`PINS[1..7]` kept
historical), `PLACEMENT_VERSION` "5" → "6", and `PLACEMENT_RULE_SET_STAMP` to
`bec11a3f8a3c7b990b70214b604f6204e0479be5cc6579caf17971e8ee6b5f58` because
`PLACEMENT_RULES` gained `import-area`; `RULE_SET_STAMP`, `RULE_SET_VERSION` "2",
`DOC_READER_VERSION` 2 + `DOC_READER_SURFACE_PINS[2]` and the signpost/rank stamps
were untouched because the detect rules and reader caps did not move, and
`curator.import_area` was already in both revision payloads (`Mf-10ov`), so no new
revision key was added. `Mf-qfok` (6.48.0) moved NONE of them: its container-tier name
relaxation is queue-only and changes no decision, so `CURATOR_VERSION` stays 8,
`PLACEMENT_VERSION` "6", `RULE_SET_VERSION` "2", `DOC_READER_VERSION` 2 and all four
stamps and both pin sets are unchanged.

**These four stamps do not move when the queue's vocabulary widens, but the queue's
own stamp does.** The signpost lexicon is out of the four for the reason above, and
`Mf-994l` is the case that proves it: sixteen part words joined
`MAKER_NEGATIVE_SIGNPOSTS`, every stamp above still held, and no cached row was
re-measured. `Mf-y6hs` is the second case: six category words joined the same
negative lexicon and `rank_stamp` moved with them (`88aedbd959ee1827` →
`9a404138a372dc8b`), while the five pinned stamp/version literals did not move at all.
The queue keeps a stamp of its own, `rank_stamp` — the `signpost_stamp()`
digest of the effective positive and negative lexicon — and that one MOVES when the
lexicon widens. So the first suggestion run after an upgrade re-ranks every row; until it has
run, `order=rank` serves the stored `rank_points` and the rank envelope says so
(`computed: 0` against the new stamp). Ranking is the only thing a word edit touches,
by design: none of this reaches `placement()`.

The rule that makes this a cache instead of a promise: **the read path never repairs a
stamp.** A row whose stamps no longer match is served with the number it last measured,
the moment it measured it (`computed_at`, and `as_of` for the page) and `stale: true`,
and the next run refreshes it. Nothing on `GET /curator/vocabulary` calls
`placement_service` at all, which `tests/test_z_vocabulary_scale.py` proves by
replacing all four impact doors with functions that raise and paging the queue anyway —
then moving a stamp and watching `stale` flip with nothing computed.

**The possible-duplicates panel obeys the same rule, one pair at a time.** A pair's
`would_move` and `would_move_rows` are the two rows' STORED impact numbers summed —
read, never measured on the read path — so opening the panel costs two row reads,
one settings list and one stamp instead of a `prepare_impact` batch. The sum is dated
conservatively: `would_move_as_of` is the EARLIER of the two rows' `impact_as_of`,
because a sum is only as current as its oldest half, and it is null while either row
is unmeasured, because a sum containing a placeholder zero cannot be dated.
`would_move_stale` is true when either row's four stamps no longer hold, or when
either row was never measured at all. So a pair whose rows were never measured
answers `0`/`0` with a null date, which is "not measured" and not "moves nothing":
the integers are never nulled or sentinelled, and the panel reads its three states
from the two flags beside them — not measured yet, last measured at a date it names,
or current.

**The review queue's own numbers, measured at library scale.** A stored impact number
is what makes the queue affordable, and `curiarium/scripts/queue_bench.py` measures it
over HTTP against a real single-worker uvicorn process and a real SQLite database at
the shape of the box this was reported from — 1,283 suggested + 50 confirmed makers,
8,600 measured rows, 55,178 assets, 7,323 folders, 808 bundle candidates, a 50 ms
`/health` poller:

- cold queue open (nothing measured yet): **297 s → 0.151 s**
- warm queue open (`impact.as_of` set, `stale: false`): **0.080 s**
- `/health` max during that cold open: **0.041 s**
- `/health` max during a refresh: **0.156 s**, over 383 samples
- `/bundles/detect?limit=200`: **28.9 s → 0.749 s**
- the full 1,333-name impact refresh, now off the request path: **19.1 s in one
  operation**
- per-name marginal cost of an impact preview: **0.23 s → ~4.8 ms**
- the possible-duplicates panel, 2 pairs: **13.182 s → 0.125 s**

The 297 s is the number that made two panels hang at once. The API is ONE uvicorn
worker, so a sync CPU-bound endpoint that recomputes a quarter of the library
saturates the interpreter and every other request — `/health`, the bundles report, the
shell's own reads — queues behind it. Moving the work off the request path is what
fixed both panels; the 0.156 s is the same measurement taken while it runs. The
proposals probe records the pair count beside the clock and refuses to report a
timing it took over zero pairs, which is why the bench fixture seeds two documented
spelling-variant pairs instead of leaving its generated names, which are all
distinct: a timing over zero pairs is not a measurement.

One computing preview door is deliberately still open, and it is named rather than
implied. `GET /curator/vocabulary/impact` still builds a preview from cached facts on
the request thread; it is a one-name, explicitly requested, `hypothetical` preview
that is never stored, and it is out of scope for the proposals read. Everything else
above — the queue, the impact column, the possible-duplicates panel — is a read of
stored numbers.

Now the numbers from the measurement cache, from one measured warm/cold pair:
`Mf-nogz`, a real mount, read-only, default budget. The cold pass covered 7 paths,
opened 60 archives, read 12,119,817 bytes and took 1.056 s. The warm pass was 7 cache
hits, 0 measured, 0 archives, 0 bytes, 0.013 s. A `CURATOR_VERSION` bump re-decided
67 rows with 0 archive peeks and 0 bytes read, and a `VOCAB_REVISION` bump was
identical. Those numbers give arithmetic, not expected performance: ≈150.9 ms per measured directory
row and ≈56.8 archives/s, so 722 rows is roughly 109 s of row measurement plus the
peeks. The caveat belongs in the same breath: the sample was 1.8 GB, and a 3 TB
first pass is dominated by I/O and was not measured.

## Limits, plainly

**A refresh costs about 19 s at 1.3 thousand names, and it runs in chunks of 25 rows.**
That is what keeps `/health` answering while it works, and the chunk boundary is the
cancel granularity: a cancel finishes the chunk it is in and stops. A library with far
more names pays proportionally, and it is the suggestion run that pays — not your
screen. The queue serves what it has while the refresh runs.

**A cold or stale queue shows the LAST measured number, with its age.** Migration 23
backfills nothing, so every row of an upgraded library reads "never computed"
(`as_of: null`, `stale: true`, reason `never-computed`) until the next suggestion run
measures it. It is not a zero dressed up as a measurement, and the screen says which
of the two it is.

**`order=rank` sorts by the stored rank, and it drops two tie-breaks.** The stored
`rank_points` is the score the page was sorted by, while the `signpost` annotation
beside it stays live — so a lexicon edit reorders the queue at the next run, not on the
next read. Rank order also drops `_suggestion_order`'s tier and "fewest tokens"
tie-breaks: those are PROPOSAL-SELECTION rules (which run the engine would propose as
a name) and were never a queue order.

**`.3dm` has no viewer at all.** It is importable and listed, and that is it.

**`.obj` opens in the 3D viewer but never becomes a cover.** `OBJLoader` is what
renders it; there is no `MTLLoader` and `.mtl` is not mount-imported, so an `.obj`
cover would render with a flat default material and there is no user fix. The
policy says so in `extension_policy.py`: `.obj` is `viewer=True` with no
`cover_preview`, and `.3dm` has neither.

**Thumbnails can be missing without anything looking broken.** A restored library
keeps whatever thumbs it brought; the Conservator's `fill-gaps` fills the rest. Until
it does, a tile says **"Not rendered yet"** — or "No preview for <EXT>" for kinds that
never render — rather than showing a hole.

**There is no maker evidence sometimes, and the honest answer is to wait.**
`system-hold` is a real outcome: in the measured corpus run (`Mf-sfid`) one
DragonLock row was held because no maker evidence exists for it. `ambiguous-vendor`
likewise decides nothing when an ancestor maker and the row's siblings disagree. You
get a row with no move and a reason, which is the correct output.

**The walk is shallow on purpose.** The placement scan measures
`PLACEMENT_SCAN_DEPTH = 3` levels below the scope, and the report's group tree is
capped at `GROUPS_MAX_DEPTH = 8` deep and `GROUPS_MAX_CHILDREN = 64` children per
node, with a node past the child cap marked `truncated` rather than silently looking
complete (all `proposal_engine.py`). Deeper oddities are not measured. If a
collection hides its structure four levels down, this pass will not see it.

The corpus run also says what the shape of the answer is at scale: 2998 directories
and 31614 entries scanned, 811 rows, 224 moves and 587 zero-move rows, over 39922
models and 1095 archives (`Mf-sfid`). Most rows, in other words, are already where
they should be — which is what a well-kept vault looks like once the catalogue can
see it. The DragonLock rows are the exception that proves the rule: 6 rows move to
`Fat Dragon Games/` because the documents inside the archives say so, 1 goes to
`Aether Studios/`, 1 is held with `system-hold`, and no proposed path starts with
`DragonLock/`.

## Appendix: measuring the rules yourself

The read-only CLI `curiarium/scripts/propose_import.py` is a power tool for
measuring the rules against your own mount rather than taking this page's word for
them. It takes `--root`, `--only`, `--top`, `--json`, `--facts`, `--explain`,
`--projects`, `--archives`, `--labels`, `--validate`, `--max-children`,
`--placement`, `--diff`, `--split`, `--import-area` and `--vocabulary`; `--diff`
requires `--placement`, because comparing a placement artefact to nothing is not a
question. `--import-area NAME` selects the configured import area folder name — one
folder name at the library root, `""` disables the concept, and an invalid name exits
2; `--split` lists containers whose children are projects and its default is the
configured area. The flag is on all three offline CLIs (`propose_import.py`,
`suggest_vocabulary.py` and `bundle_serialize.py`), and the precedence is flag >
stored setting > shipped default `import`.

It is safe on a live mount because it has no write path by construction: no rename,
no link, no unlink, no mkdir and no write-file. It opens directories for reading,
files only to parse a document, and archives read-only.

The API asks the same engine, so the CLI is not a second opinion.
`GET /bundles/detect` serves that engine's own ranking as `matches`, which is
precisely what the review queue renders. The engine is app-free by rule — it cannot
import `fastapi`, `sqlalchemy`, a database or a settings module — and that rule is
what lets the API process and a host run share one implementation. The audit trail
for the whole feature is in [AUDIT.md](AUDIT.md), the vendor
detection background is in
[adr/0010-vendor-bundle-detection.md](adr/0010-vendor-bundle-detection.md), and the
wider system is described in [ARCHITECTURE.md](ARCHITECTURE.md).
