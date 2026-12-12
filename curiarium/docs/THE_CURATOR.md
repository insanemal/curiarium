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

Then the surfaces a person actually meets.

`/review/vocabulary` is where you confirm makers and systems. Its queue is labelled
"Makers & Systems", and it sorts by rank, impact or name —
`rank | impact | name` on the tab's order, with rank the default on the suggested
tab (`VocabularyReviewView.tsx`).

The placement review is an operation, not a page. Its action label is **"File into
folders"**, and its review sentence is generated so the counts and the reason cannot
drift apart: `N projects move, M stay, K refused - each refusal names the path and
the reason it cannot move` (`_relocate_sentence` in `operations_service.py`). When
nothing can be filed, the sentence says so instead, because "nothing to do" and
"nothing permitted" are different facts. A third sentence covers the rows that were
never a question at all: `nothing to file: M row(s) are already where placement
wants them; N row(s) are inside the project's own tree and are not filed separately`.

**A cached row is in one of four states, and only one of them is a fault.**
`placement_service.decisions()` answers every row the Curator has CACHED, and most
rows in a real library carry no facts. `decided` is the ordinary answer. `not-candidate`
is a row that is deliberately not a placement candidate — a member of a bundle's own
tree, the import area, a container rule row, an archive — and it is counted in
`placement.not_candidates`, apart from `refused` and from `stays`. `never-measured` is
a row the pass has not measured, or stopped at a budget before measuring. Only
`unreadable` is broken, and only it carries an error. The review says each of the
three facts-less states in its own words — `inside the project's own tree, so it is
not filed separately`, `the Curator has not measured this yet - run a pass`, and the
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
then fewest tokens, then name. The ordering key does carry a tier
(`_SUGGESTION_TIER = {"documented": 0, "tree": 1}`, `documented` before `tree`),
but that tier is dormant in the queue: `suggest()` passes no `documented=` set, so
every suggestion is tier `tree`, and a documented name is `placement()`'s
business, not the queue's.

**A name that is only signposts is a category, not a maker, and is not proposed.**
`Miniatures` and `Studio Miniatures` are the examples: they are English words doing
the work of a label. `maker_signposts.py` carries two generic English word lists
and three pure functions over an already-folded token list — `points`, `category`
and `annotation` — and a signpost is only ever a hint.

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

**The seven vocabulary decisions** are `confirm`, `rename`, `merge`, `split`,
`reject`, `add` and `reject_pair` (`_DECISIONS` in `vocabulary_service.py`). A
decision moves no file: it changes what the Curator may *propose*, and a proposal
still needs a person to accept it in the queue.

**The ordered rule tuple is `PLACEMENT_RULES`** in `proposal_engine.py` — ten rules,
in this order: `casing-variant`, `ambiguous-vendor`, `ancestor-maker`, `two-makers`,
`document-maker`, `name-evidence`, `creator`, `site`, `system-hold`, `top-level`.
The order is the priority: the first rule that can decide is the one that decides.

`PLACEMENT_MIN_SIBLINGS = 3` is the floor below which a shared name run is a
coincidence rather than evidence (`proposal_engine.py`); an operator can move it
with `CURATOR_PLACEMENT_MIN_SIBLINGS` in `config.py`, alongside the other tunables
listed in [architecture/CONFIGURATION.md](architecture/CONFIGURATION.md).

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

**It will not treat an unconfirmed maker as consent.** The review does not file that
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

`CURATOR_VERSION` and `DOC_READER_VERSION` are internal integers (5 and 2). Neither
appears on a bundle or a placement row; both are exposed only on
`GET /curator/status`. `rule_set_stamp` is a stamp, not a version.

Now the numbers, from one measured warm/cold pair: `Mf-nogz`, a real mount,
read-only, default budget. The cold pass covered 7 paths, opened 60 archives, read
12,119,817 bytes and took 1.056 s. The warm pass was 7 cache hits, 0 measured, 0
archives, 0 bytes, 0.013 s. A `CURATOR_VERSION` bump re-decided 67 rows with 0
archive peeks and 0 bytes read, and a `VOCAB_REVISION` bump was identical. Those
numbers give arithmetic, not expected performance: ≈150.9 ms per measured directory
row and ≈56.8 archives/s, so 722 rows is roughly 109 s of row measurement plus the
peeks. The caveat belongs in the same breath: the sample was 1.8 GB, and a 3 TB
first pass is dominated by I/O and was not measured.

## Limits, plainly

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
`--placement`, `--diff`, `--split` and `--vocabulary`; `--diff` requires
`--placement`, because comparing a placement artefact to nothing is not a question.

It is safe on a live mount because it has no write path by construction: no rename,
no link, no unlink, no mkdir and no write-file. It opens directories for reading,
files only to parse a document, and archives read-only.

The API asks the same engine, so the CLI is not a second opinion.
`GET /bundles/detect` serves that engine's own ranking as `matches`, which is
precisely what the review queue renders. The engine is app-free by rule — it cannot
import `fastapi`, `sqlalchemy`, a database or a settings module — and that rule is
what lets the API process and a host run share one implementation. The audit trail
for the whole feature is in [../../docs/AUDIT.md](../../docs/AUDIT.md), the vendor
detection background is in
[adr/0010-vendor-bundle-detection.md](adr/0010-vendor-bundle-detection.md), and the
operational detail is in [ARCHITECTURE_RUNBOOK.md](ARCHITECTURE_RUNBOOK.md).
