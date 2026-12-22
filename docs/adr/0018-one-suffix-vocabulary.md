# ADR 0018: One suffix vocabulary, with capability as a separate axis

**Status:** Accepted

**Accepted:** 2026-12-08

## Context

Four hand-written tables decided what a file type is, and they disagreed three
different ways. Measured on 6.12.0:

| list | n | members |
|---|---|---|
| `config.IMPORT_ALLOWED_EXTS` | 9 | `.3dm .3mf .lbrn .lbrn2 .obj .step .stl .stp .zip` |
| `config.DEFAULT_MOUNT_IMPORT_EXTS` | 15 | the door plus `.bmp .jpeg .jpg .png .svg .webp` |
| `config.IMPORT_EXT_PRIORITY` | 9 | same set as the door |
| `config.IMPORT_BLOCKED_EXTS` | 20 | the nine images plus eleven web suffixes |
| `file_utils.MODEL_MIME_BY_SUFFIX` | 5 | `.3mf .obj .step .stl .stp` |
| `proposal_engine.MODEL_EXTS` | 15 | the door plus `.ctb .lys .pwma .pwmx .scad .sl1 .sl1s` |
| `library_scan.MODEL_SUFFIXES` | 8 | derived from the door, so it could not see the seven |
| `library_scan.IMAGE_SUFFIXES` | 5 | `png jpg jpeg webp bmp` |

The three disagreements were structural, not cosmetic:

**A. Door vs door.** The mount door accepted six image suffixes the URL door
refused by name, while the supporting-file door took any suffix at all. The same
`.png` was storable by three doors and refused by a fourth, and the eleven-suffix
difference between the door and the mount walk was invisible to an operator.

**B. Role vs door.** The engine counted seven model suffixes no door accepted
(`.ctb .lys .pwma .pwmx .scad .sl1 .sl1s`), so a row's `model_count` included
files the library could not hold and the census called them `other`. This is the
same class of defect as the `.3dm` leg (`Mf-56hi`) and the `.obj` leg
(`Mf-m378`), each of which repaired one suffix by hand.

**C. Role vs capability.** `MODEL_MIME_BY_SUFFIX` carried five of the nine
importable model suffixes. The omission is deliberate for `.3dm` — no slicer in
this tree opens a Rhino document — but it was expressed as *which table holds the
suffix*, so it could not be told apart from `.lbrn`/`.lbrn2` simply having been
forgotten.

## Decision

`curiarium/api/extension_policy.py` declares every known suffix **once**, as one
frozen row of fourteen fields: `suffix`, `role` (`model`/`image`/`text`/`archive`/
`other`), `media_type`, the capabilities `viewer`, `cover_preview`, `thumb`,
`inline`, `importable`, `mime_override`, `wire_rank`, and the four registry columns
`viewer_driver`, `up_axis`, `archive_driver`, `archive_backends`. Forty-seven rows
cover the 25 importable suffixes (15 model + 9 image + 1 archive), the 6 `text`
suffixes, the 11 `other` suffixes and the five further archive suffixes. The two
archive columns, and the importability exception that keeps the archive role out
of the owner's "supported in one place is supported everywhere" rule, are decided
in [ADR 0020](0020-archive-drivers-and-backends.md).

Everything else is a projection of it:

| former table | projection |
|---|---|
| `config.IMPORT_ALLOWED_EXTS` | `importable` (25) |
| `config.DEFAULT_MOUNT_IMPORT_EXTS` | `importable` (25) — the doors agree by construction |
| `config.IMPORT_EXT_PRIORITY` | `wire_rank` order (25) |
| `config.IMPORT_BLOCKED_EXTS` | `role=other` (11) |
| `file_utils.MODEL_MIME_BY_SUFFIX` | rows whose `media_type` is `model/*` (5) |
| `file_utils.MIMETYPE_OVERRIDES` | `mime_override` rows (1) |
| `file_utils.MODEL_SUFFIXES` | `frozenset(MODEL_MIME_BY_SUFFIX)` (5) |
| `library_scan.MODEL_SUFFIXES` | `role=model` (15) |
| `library_scan.IMAGE_SUFFIXES` | `role=image` (9) |
| `library_scan.THUMBNAIL_IMAGE_SUFFIXES` | `role=image` ∧ `thumb` (8) |
| `library_scan.BUNDLE_TEXT_EXTS` | `role=text` (6) |
| `library_scan.NAMING_EXTS` | `frozenset(DEFAULT_MOUNT_IMPORT_EXTS)` (25) |
| `proposal_engine.MODEL_EXTS` / `IMAGE_EXTS` / `PREVIEW_EXTS` | `model` (15) / `image` (9) / `cover_preview` (4) |
| `bundle_service.PREVIEW_SUFFIXES` | `cover_preview` (4) |
| `web/src/generated/extensionTable.ts` | every row, rendered by `scripts/gen_extension_table.py` |
| `web/src/lib/extensionTable.ts` | the web's sets, derived from the artifact |

**By the owner's rule** ("if it's supported in one place it should be supported
everywhere") the seven engine-only suffixes become importable and the six
mount-only image suffixes become importable at the URL door. Importable is now 25
and `role=model` and the door hold the same fifteen.

**Capability is a separate axis, and the one axis that is deliberately not
flattened is rendering.** `viewer` is five suffixes (`ModelViewer` dispatches
`stl|3mf|obj|step|stp`); `cover_preview` is four, because an `.obj` cover would
render with a flat default material — `OBJLoader` has no `MTLLoader` and `.mtl`
is not mount-imported (`Mf-c86d`), so there is no user fix. `.svg`, `.html` and
`.htm` are importable and never inline: serving them as a frame from the API's
own origin is stored XSS (`asset_file_service.MARKUP_MEDIA_TYPES`), and
`thumb` is a fourth flag so that an `.svg` can never become a cover the API
refuses to serve (PIL cannot rasterise SVG).

**Names are not suffixes.** `proposal_engine.JUNK_NAMES`, `library_scan.
IGNORED_FILENAMES`, `entry_policy.JUNK_BASENAMES` and `proposal_engine.
APP_OWNED` answer "what is this *name*", a different question with a different
owner, and they stay outside the vocabulary. A test asserts every vocabulary key
starts with `.` and carries no path separator, and that no dotted vocabulary
suffix appears in those four sets.

**The module imports nothing at all**, not even `os`, because `proposal_engine`
is APP-FREE (its docstring says so and `tests/test_proposal_engine.py` enforces
it) and needs the table for `MODEL_EXTS`/`IMAGE_EXTS`/`PREVIEW_EXTS`. A sibling
the engine may import is one that is pure data with no app module and no
environment read, so the engine's allow-list is the explicit named set
`ALLOWED_APP_MODULES = {"extension_policy"}` and a second AST test proves the
sibling's own imports are empty and that it reads no environment variable.

**The web mirror is one generated artifact, not another regex.** `gen_extension_
table.py` renders `web/src/generated/extensionTable.ts` deterministically from
the policy; `--check` regenerates in memory and exits 1 naming both sides, and
`make verify-version` runs it beside `check_model_table.py`. The artifact is
`.ts` and not `.json` because the web tsconfig has no `resolveJsonModule`, and
the web tree has no `@types/node` and must not gain one, so nothing in it reads a
file at build time.

## Consequences

- A new format is one row, and it becomes importable, countable, namable and
  displayed at once. There is no second place to forget.
- `library_scan.MODEL_SUFFIXES` could no longer be `IMPORT_ALLOWED_EXTS -
  {".zip"}`: with nine images in the door that expression answers 24 and would
  classify every `.png` as a model. It projects `role=model` instead, and the
  equality with `proposal_engine.MODEL_EXTS` is now an assertion rather than a
  coincidence.
- `score_download_url` matches a suffix boundary (`(?![a-z0-9])`) instead of a
  plain substring. With 25 ranked entries the three prefix pairs (`.sl1/.sl1s`,
  `.lbrn/.lbrn2`, `.tif/.tiff`) each double-counted and `.sl1s` scored 290,
  beating `.3mf`. The lookahead can only remove a term; as a side effect the
  pre-existing `.stp`/`.lbrn2` tie at 50 and the `.lbrn2 > .3dm` anomaly are gone.
- The cover and thumbnail legs read `THUMBNAIL_IMAGE_SUFFIXES` (8), not
  `IMAGE_SUFFIXES` (9). `thumb_regenerate` therefore reports an `.svg` as an
  unsupported suffix — a blank with a reason — instead of an `image` row whose
  encode is guaranteed to fail.
- `proposal_engine.PREVIEW_EXTS` stays at four members, so `rule_set_tables()`
  and `RULE_SET_STAMP` do **not** move and stored report rows remain comparable.
  A rule-set digest is the detection equivalent of an applied migration being
  immutable (ADR 0002): the tables it hashes may be *reorganised*, but a value
  it hashed may not change without a deliberate, recorded move.
- Three hand-written `{".png", ".jpg", ".jpeg", ".webp", ".bmp"}` thumbnail gates
  survive outside this decision (`asset_service.py`, `routers/uploads.py`,
  `zip_service.py`): they are affordances on a best-effort write path, and one of
  them runs inside a handler whose `except` deletes the asset, so widening it
  without its own change is a separate decision.
- `NAMING_EXTS` moves 15 → 25, so a duplicate-stem display name now drops the
  extension for the ten new suffixes too.

## Alternatives considered

**One table in `entry_policy.py`.** Rejected: the engine may not import app
modules, and `entry_policy` is an app module with imports of its own.

**Let `proposal_engine` import a sibling app module unconditionally.** Refuted at
the plan gate. The engine's module docstring says APP-FREE and
`test_the_engine_imports_no_app_module` enforces it at every import depth; an
ordinary sibling would drag `config`/`fastapi` in transitively and break the host
tight loop the engine exists to serve. Pure data with zero imports satisfies the
rule honestly, and the allow-list is one explicit named sibling.

**Freeze `RULE_SET_STAMP` by pinning `PREVIEW_EXTS` literally.** Rejected: that
would leave one capability table outside the vocabulary. Deriving `PREVIEW_EXTS`
from a `cover_preview` flag gives the same four members, so the stamp does not
move *and* the table is single-source.

**Generate a `.json` artifact.** Rejected: no `resolveJsonModule`, and adding it
(plus `@types/node`) to satisfy a build step is a dependency the web tree
deliberately does not have.

**Keep a hand-written web mirror and pin it with `import.meta.glob` over the
Python sources.** Rejected: the web image's build context is `curiarium/web`, so
those pins skipped in-container — exactly where drift ships. The artifact is
committed, so the pins run everywhere.

## Rollback

Revert the release commit. The vocabulary is additive data: no schema version,
migration, route, audit action or response shape moved, so a 6.12.0 binary reads
a 6.13.0 database unchanged and the previous behaviour returns by restoring the
literals. Three consequences are caller-visible and would return with it: the
seven suffixes stop being importable, the URL door refuses the nine images again,
and `score_download_url`'s weights return to nine entries.

## Verification

- `curiarium/api/tests/test_extension_vocabulary.py` asserts every projection
  equals its derivation *with its count*, that the three disagreement sets are
  empty, that importable is `25 == 15 + 9 + 1`, that the scan's accept-set is 24,
  that `cover_preview ⊂ viewer`, that no markup suffix is inline, and that the
  vocabulary holds only suffixes.
- `tests/test_proposal_engine.py` asserts the engine's import set is at most
  `{"extension_policy"}`, that the sibling's imports are exactly empty, and that
  it reads no environment.
- `scripts/check_model_table.py` pins the `model/*` projection, the committed
  generated artifact field for field, and the absence of a literal copy in
  `file_utils.py`, `zipUtils.ts`, `assetKinds.ts` and `assetGridMeta.ts`;
  `gen_extension_table.py --check` refuses a stale artifact, and both run in
  `make verify-version`.
- `tests/test_migration_018.py` passes with no edit, so the `.3dm` mime repair is
  untouched, and the measured `RULE_SET_STAMP` is unchanged at
  `426f0e786d1ed62b972457a5b1bda28446c14bc50e78e74040504058f705629b`.
- The web's `assetKinds.test.ts` compares its sets against the generated module
  and pins the vocabulary by literal value, unconditionally, in-container.
- End-to-end on the library copy (`sqlite3 … ".backup"`, fixture holding
  `plate.ctb`, `shell.scad`, `photo.png` and a `.stl`): the URL door answers
  `True` for `.png` and `.ctb` where it answered `False`, `classify_entry` answers
  `model` for `.ctb`/`.scad` where it answered `other`, and the agreement chain
  `row.model_count == Σ plan.groups[].models == plan.by_role["model"]` holds at
  (3, 3, 3) where it read (3, 1, 1).

## Superseding conditions

Revisit this decision before adding a suffix that is **importable and has no
role** (the vocabulary has no such row and should not grow one), before making a
capability drive an accept-set (the axes are independent for a reason), before
adding a second generated web artifact, and before giving the vocabulary any
import at all — the engine's APP-FREE claim depends on it importing nothing.
