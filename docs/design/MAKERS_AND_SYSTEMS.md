# Design: Makers & Systems

**Status:** proposed. The sections marked *Today* describe the code as of 6.48.0. Slice 1
is built; the rest is not.

Serves [the direction](../DIRECTION.md): the app proposes, you approve, and every answer is
reused.

## What it is for

Makers & Systems is a **list you curate and the app drafts**. It does two jobs:

- **It is worth having in itself.** Makers and systems are how you find things later.
- **It drives the sorting.** Each confirmed entry tells the app where more of the mess
  belongs, which makes the remaining mess easier to read.

| | Maker | System |
|---|---|---|
| Means | who made it | what it is made to work with or be played in |
| Example | Vellmoor Forge | OpenLOCK, HeroQuest, Gridfinity |
| Lives | a folder on disk | the catalogue, on the project |
| How many | one per project | any number per project |

A system is never a destination folder: several makers release for the same system.

## The loop

1. **Draft.** The app suggests entries, each with its reason.
2. **Curate.** You confirm, rename, merge, reject, or type your own.
3. **Apply.** Confirmed makers produce move plans; confirmed systems produce project tags.
   You approve those too.
4. **Look again.** What is left is re-read using everything now known.

The loop is finished when the remaining items have no evidence worth asking about, not when
every file has a maker.

## What is wrong today

- **Position was ignored** (fixed by slice 1). A folder inside a confirmed maker is that maker's release or a
  part of it, yet it could be suggested as a new maker. In the library this was measured on,
  that was 76 of 132 suggestions.
- **Tuning has been about spelling.** Stop-words, token counts and trailing digits have been
  adjusted release after release. Spelling cannot tell a two-word maker from a two-word
  product.
- **Systems cannot start.** Only systems already declared are recognised, and only systems
  already recorded on a project are suggested, so an empty list stays empty.
- **A maker is not something you can filter by.** Projects can be narrowed by system,
  licence and source. The maker is only a folder; the project's `creator` is the author or
  uploader, which may be someone else.

## Makers

### Ask what a folder is

For each top-level folder, the app guesses one role and shows why. You correct it if needed.

| Role | Effect |
|---|---|
| **Maker** | Its children are releases. Never suggest a maker from inside it. |
| **Collection** | A mixed bag. Look inside for makers. |
| **System** | Look inside for makers; offer the system as a tag for what is found. |
| **Project** | One thing. Nothing inside it is a maker. |

Folders inside a collection or a system get the same question. Folders inside a maker or a
project never do. A download site's folder (Thingiverse, Printables) and the configured
import area behave as collections.

An explicit answer always beats a rule, so a maker nested inside another maker's folder can
still be added by hand.

### Evidence, strongest first

1. **You said so.**
2. **A document names the maker:** a licence, readme or PDF, or a profile link.
3. **The children look like releases:** several carry a release date (`2024-05`,
   `March 2024`) or repeat the parent's name. Dates are the more reliable of the two; a
   single product can repeat its own name.
4. **Neighbours share a prefix:** `Vellmoor Forge - Crypt`, `Vellmoor Forge - Harbour`. One
   answer should cover them all. The prefix may be a category (`Bookend - …`), so this
   asks and never assumes.
5. **The wording hints at it:** Studio, Forge, Miniatures. This affects order only.

Junk folders such as `__MACOSX` are ignored before counting children.

### Order and size

- Sort by **how much one answer settles**, and show it: "covers 13 folders".
- Group spellings and shared prefixes into one row.
- Do not pad the queue. Weak evidence stays out of it and is available on request.
- A rejection is permanent for that name, and its reason (it is a collection, a system, a
  project) is kept as the folder's role.

## Systems

### A starter catalogue

The app ships a small list of well-known systems. **An entry appears only when the library
contains evidence of it, and only as a suggestion.** Nothing is confirmed for you, and you
can add, rename or reject freely.

| Group | Starter entries |
|---|---|
| Wargames | Warhammer 40,000, Age of Sigmar, The Old World, Horus Heresy, Kill Team, Necromunda, Blood Bowl, Mordheim, One Page Rules, Kings of War, Bolt Action, BattleTech, Star Wars: Legion, Frostgrave, Stargrave, Infinity, Malifaux, Trench Crusade, Gaslands |
| RPGs and board games | Dungeons & Dragons, Pathfinder, Starfinder, HeroQuest, Gloomhaven, Zombicide, Star Wars: X-Wing |
| Terrain | OpenLOCK, DragonLock, OpenForge |
| Workshop and storage | Gridfinity, Multiboard, Honeycomb Storage Wall, openGrid, IKEA Skådis |

This changes an earlier rule that the engine ships no system names. The reason for that rule
was to avoid presenting one library's contents as everybody's. A catalogue of public systems
that stays silent without evidence keeps the intent. **Makers stay out of it:** there are too
many, and they are what the library itself can tell us.

### Matching

- Each entry has a name, its common spellings (`40k`, `OPR`, `Hero Quest`) and a group.
- **Generic words need company.** Infinity, Legion, Conquest or Saga alone match nothing.
  They need the full name, another word from the same game, or a document that says so.
- Match whole words in folder, archive and file names, and in document text already read.
- "Compatible with" and "proxy for" both count: the question is what it is used with.
- Evidence found inside a project tags that project, not every sibling under the maker.

## Things with no maker

One-off prints often have no findable maker. **They stay at the top level**, as projects in
their own right. There is no "Unknown maker" folder.

## Slices

Each one is useful alone, and they are in order.

1. **Stop looking inside confirmed makers.** *Built, not yet released.* Run **Rebuild
   suggestions** once to clear the old ones; they are withdrawn, not rejected.
2. **Starter systems,** including the generic-word rule.
3. **Release dates and repeated parent names** as evidence; rank by what an answer settles.
4. **Folder roles,** with a one-screen first pass over the top level.
5. **Look again** automatically after decisions are applied.
6. **Maker on the project,** shown and filterable, so the curated list pays off in search.
7. **Remove spelling exceptions** that the slices above have made unnecessary.

## How we know it worked

Measured on more than one library, including an invented messy one kept as a test fixture:

- No suggestion comes from inside a confirmed maker or project.
- At least 8 in 10 suggestions in the first screenful are accepted.
- A library with recognisable systems and an empty list gets system suggestions on its
  first run.
- A generic word on its own never suggests a system.
- After each round of confirmations, the number of unplaced top-level items goes down.
- Nothing moves on disk without an approved plan.

Record the rows, not only the counts. Do not add a rule to fix one library's name: add the
name by hand and leave the rule alone.
