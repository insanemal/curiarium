#!/usr/bin/env python3
"""Fail when the web's suffix vocabulary drifts from the API's one table (Mf-4yp4).

This script used to pin FOUR hand-written copies of the five-suffix model table:
`file_utils.MODEL_MIME_BY_SUFFIX`, two `MODEL_EXTS` sets in the web tree, and the
mime map `zipUtils` writes into an archive. Those copies were the disease, not the
cure. Since Mf-4yp4 there is one vocabulary, `curiarium/api/extension_policy.py`,
and everything else is a projection of it - so what this script pins now is:

* the VOCABULARY: `extension_policy.MODEL_MIME_ROWS`, the `model/*` projection;
* the absence of a second hand-written copy: `file_utils.py` must not name a
  `model/*` value literally (it derives its table), and `zipUtils.ts` must spread
  the generated map rather than repeat its rows;
* the GENERATED ARTIFACT: `web/src/generated/extensionTable.ts` must carry every
  row field for field and the exact model mapping. This is the surviving value
  pin, and the only one a browser reads: the model mime values are pinned where
  the web actually gets them, not in a fourth mirror;
* the DERIVATION in the web tree: `assetKinds.ts` and `assetGridMeta.ts` must
  derive their sets from `extensionTable` rather than hold a literal `new Set`.

    python3 curiarium/scripts/check_model_table.py

Stdlib only, and loads the policy by path: importing it would drag the api package
(or `fastapi`) into a build step. Prints every copy it read, then exits 0 when they
agree and 1 with the offending path and value on stderr otherwise. A missing file
or a renamed marker fails too, naming the path: a table that cannot be found must
not be read as agreement. To fix a mismatch, edit the mirrors to match
curiarium/api/extension_policy.py - or regenerate the artifact with
`python3 curiarium/scripts/gen_extension_table.py`; never bump a copy on its own.

`proposal_engine.MODEL_EXTS` is NOT pinned here: it is derived from the same table,
but the equality that matters lives in the test suite
(`curiarium/docs/DEVELOPMENT.md` says so), and this script deliberately reads only
what a build step can read without a Python runtime for the app.
"""

import importlib.util
import json
import re
import sys
from collections.abc import Sequence
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
POLICY = ROOT / "curiarium" / "api" / "extension_policy.py"
FILE_UTILS = ROOT / "curiarium" / "api" / "file_utils.py"
ARTIFACT = ROOT / "curiarium" / "web" / "src" / "generated" / "extensionTable.ts"
ZIP_UTILS = ROOT / "curiarium" / "web" / "src" / "lib" / "zipUtils.ts"
ASSET_KINDS = ROOT / "curiarium" / "web" / "src" / "lib" / "assetKinds.ts"
GRID_META = ROOT / "curiarium" / "web" / "src" / "ui" / "asset-grid" / "assetGridMeta.ts"

ROW_FIELDS = (
    "suffix",
    "role",
    "media_type",
    "viewer",
    "cover_preview",
    "thumb",
    "inline",
    "importable",
    "mime_override",
    "wire_rank",
    "viewer_driver",
    "up_axis",
    "archive_driver",
    "archive_backends",
)

# The generated artifact's key for each row field, in the row's declared order.
TS_KEYS = {
    "suffix": "suffix",
    "role": "role",
    "media_type": "mediaType",
    "viewer": "viewer",
    "cover_preview": "coverPreview",
    "thumb": "thumb",
    "inline": "inline",
    "importable": "importable",
    "mime_override": "mimeOverride",
    "wire_rank": "wireRank",
    "viewer_driver": "viewerDriver",
    "up_axis": "upAxis",
    "archive_driver": "archiveDriver",
    "archive_backends": "archiveBackends",
}

API_TABLE_MARKER = "MODEL_MIME_BY_SUFFIX"
ARTIFACT_MARKER = "EXTENSION_ROWS"
ZIP_MAP_MARKER = "MIME_BY_EXT"
MODEL_MIME_ROWS_MARKER = "MODEL_MIME_ROWS"

# `MODEL_MIME_BY_SUFFIX` is `model/*`-only by contract. A quoted `model/...` value
# in its body is a hand-written row; the derived table names the projection instead.
QUOTED_MODEL = re.compile(r"""["']model/[^"']*["']""")
SET_LITERAL = re.compile(r"new Set\(\[([^\]]*)\]")
QUOTED = re.compile(r'"([^"]+)"')
ROW_LINE = re.compile(r"EXTENSION_ROWS[^=]*=\s*\[")


def label(path: Path) -> str:
    """Repository-relative name, so the output reads the same from any cwd."""
    return str(path.relative_to(ROOT))


def read_source(path: Path, marker: str) -> str:
    """The file's text, or a loud failure naming it - an absent table is drift."""
    if not path.is_file():
        raise SystemExit(f"{label(path)}: not found - the table it should hold is gone")
    text = path.read_text(encoding="utf-8")
    if marker not in text:
        raise SystemExit(
            f"{label(path)}: no `{marker}` found - a renamed table is not an agreement"
        )
    return text


def marker_body(text: str, marker: str) -> str:
    """The text from `marker` to the next blank line: one declaration, not the file.

    A line-start occurrence wins over a prose mention, so a comment that names the
    table cannot make the body of the NEXT table the thing being checked.
    """
    anchored = re.search(rf"^{re.escape(marker)}\b", text, re.MULTILINE)
    start = anchored.start() if anchored is not None else text.index(marker)
    rest = text[start:]
    end = rest.find("\n\n")
    return rest if end == -1 else rest[:end]


def load_policy():
    """The vocabulary module, loaded by path so no api package is imported."""
    if not POLICY.is_file():
        raise SystemExit(f"{label(POLICY)}: not found - the extension vocabulary is gone")
    spec = importlib.util.spec_from_file_location("_mv_extension_policy", POLICY)
    if spec is None or spec.loader is None:
        raise SystemExit(f"{label(POLICY)}: cannot be loaded by path")
    module = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(module)
    except Exception as exc:
        raise SystemExit(f"{label(POLICY)}: failed to load - {exc}") from exc
    if not hasattr(module, "SUFFIX_ROWS"):
        raise SystemExit(
            f"{label(POLICY)}: SUFFIX_ROWS is gone - a renamed table is not an agreement"
        )
    if not hasattr(module, "MODEL_MIME_ROWS"):
        raise SystemExit(
            f"{label(POLICY)}: MODEL_MIME_ROWS is gone - a renamed table is not an agreement"
        )
    if not hasattr(module, "viewer_driver_errors"):
        raise SystemExit(
            f"{label(POLICY)}: viewer_driver_errors is gone - a renamed guard is not "
            "an agreement"
        )
    if not hasattr(module, "ARCHIVE_DRIVER_IDS"):
        raise SystemExit(
            f"{label(POLICY)}: ARCHIVE_DRIVER_IDS is gone - a renamed projection is not "
            "an agreement"
        )
    if not hasattr(module, "ARCHIVE_BACKEND_CAPABILITIES"):
        raise SystemExit(
            f"{label(POLICY)}: ARCHIVE_BACKEND_CAPABILITIES is gone - a renamed table is "
            "not an agreement"
        )
    if not hasattr(module, "archive_driver_errors"):
        raise SystemExit(
            f"{label(POLICY)}: archive_driver_errors is gone - a renamed guard is not "
            "an agreement"
        )
    return module


def canonical_model_mimes(policy) -> dict[str, str]:
    """The `model/*` projection of the rows, both keys and values."""
    media_index = tuple(policy.ROW_FIELDS).index("media_type")
    suffix_index = tuple(policy.ROW_FIELDS).index("suffix")
    mapping = {
        row[suffix_index]: row[media_index]
        for row in policy.SUFFIX_ROWS
        if isinstance(row[media_index], str) and row[media_index].startswith("model/")
    }
    # The policy also publishes this projection; a checker that read only the
    # cached copy could not tell when the cached copy itself had drifted.
    declared = {suffix: media_type for suffix, media_type in policy.MODEL_MIME_ROWS}
    if declared != mapping:
        raise SystemExit(
            f"{label(POLICY)}: MODEL_MIME_ROWS says {render(declared)} but the rows "
            f"say {render(mapping)}"
        )
    if not mapping:
        raise SystemExit(f"{label(POLICY)}: MODEL_MIME_ROWS parsed to no entries")
    for suffix, media_type in mapping.items():
        if not isinstance(media_type, str) or not media_type.startswith("model/"):
            raise SystemExit(
                f"{label(POLICY)}: MODEL_MIME_ROWS has {suffix}={media_type!r}, "
                "which is not a `model/*` value"
            )
    return mapping


def viewer_driver_report(policy) -> str:
    """The driver IDs and axes the viewer rows declare, read as the guard reads them."""
    fields = tuple(policy.ROW_FIELDS)
    viewer_index = fields.index("viewer")
    driver_index = fields.index("viewer_driver")
    axis_index = fields.index("up_axis")
    drivers = {}
    suffixes = 0
    for row in policy.SUFFIX_ROWS:
        if not row[viewer_index]:
            continue
        suffixes += 1
        if row[driver_index] is not None:
            drivers[row[driver_index]] = row[axis_index]
    pairs = ", ".join(f"{driver}={axis}" for driver, axis in sorted(drivers.items()))
    return f"viewer drivers: {pairs} ({suffixes} viewer suffixes)"


def assert_no_literal(path: Path, text: str, marker: str, what: str) -> None:
    """A derived table must name its projection, not restate a quoted value."""
    body = marker_body(text, marker)
    literal = QUOTED_MODEL.search(body)
    if literal is not None:
        raise SystemExit(
            f"{label(path)}: {marker} still holds the literal {literal.group(0)} - "
            f"{what} must derive from curiarium/api/extension_policy.py"
        )
    if MODEL_MIME_ROWS_MARKER not in body and "extension_policy" not in body:
        raise SystemExit(
            f"{label(path)}: {marker} does not name its projection "
            f"(`{MODEL_MIME_ROWS_MARKER}` or `extension_policy`)"
        )


def _row_value(value):
    """A parsed JSON value in the shape the policy's column holds.

    `archive_backends` is a tuple in the policy and a JSON array in the artifact,
    so the compare is by VALUE and not by container: a list that differs from the
    declared tuple anywhere still reds, and an empty one compares as `()`.
    """
    return tuple(value) if isinstance(value, list) else value


def read_artifact_rows(path: Path) -> list[tuple]:
    """The committed artifact's rows, in `ROW_FIELDS` order, parsed as JSON lines."""
    text = read_source(path, ARTIFACT_MARKER)
    match = ROW_LINE.search(text)
    if match is None:
        raise SystemExit(f"{label(path)}: `{ARTIFACT_MARKER}` has no parseable [...] body")
    opening = match.end() - 1
    closing = text.find("\n];", opening)
    if closing == -1:
        raise SystemExit(f"{label(path)}: `{ARTIFACT_MARKER}` has no closing `];`")
    rows = []
    for line in text[opening + 1 : closing].splitlines():
        entry = line.strip().rstrip(",")
        if not entry:
            continue
        try:
            row = json.loads(entry)
        except json.JSONDecodeError:
            raise SystemExit(f"{label(path)}: a row is not JSON: {entry}") from None
        missing = [field for field in TS_KEYS.values() if field not in row]
        if missing:
            raise SystemExit(f"{label(path)}: a row is missing {missing}: {entry}")
        rows.append(tuple(_row_value(row[TS_KEYS[field]]) for field in ROW_FIELDS))
    if not rows:
        raise SystemExit(f"{label(path)}: `{ARTIFACT_MARKER}` parsed to no rows")
    return rows


def read_ext_set(path: Path) -> set[str]:
    """Every literal `new Set([...])` member in a web source, lowercased."""
    text = read_source(path, "extensionTable")
    members: set[str] = set()
    for body in SET_LITERAL.findall(text):
        members.update(ext.lstrip(".").lower() for ext in QUOTED.findall(body) if ext.strip())
    return members


def render(mapping: dict[str, str]) -> str:
    return ", ".join(f"{suffix}={value}" for suffix, value in sorted(mapping.items()))


def main(argv: Sequence[str]) -> int:
    if argv:
        raise SystemExit("check_model_table.py takes no arguments")
    policy = load_policy()
    canonical = canonical_model_mimes(policy)
    canonical_rows = [tuple(_row_value(value) for value in row) for row in policy.SUFFIX_ROWS]
    if not canonical_rows:
        raise SystemExit(f"{label(POLICY)}: SUFFIX_ROWS parsed to no rows")

    # 1. The API's own table must be derived, not a fourth hand-written copy.
    file_utils_text = read_source(FILE_UTILS, API_TABLE_MARKER)
    assert_no_literal(FILE_UTILS, file_utils_text, API_TABLE_MARKER, "the API table")

    # 2. The generated artifact: the full row list, then the model values.
    artifact_rows = read_artifact_rows(ARTIFACT)
    artifact_model = {
        row[0]: row[2]
        for row in artifact_rows
        if isinstance(row[2], str) and row[2].startswith("model/")
    }

    # 3. The web's zip mime map must SPREAD the generated map, not repeat it.
    zip_text = read_source(ZIP_UTILS, ZIP_MAP_MARKER)
    zip_body = marker_body(zip_text, ZIP_MAP_MARKER)
    literal = QUOTED_MODEL.search(zip_body)
    if literal is not None:
        raise SystemExit(
            f"{label(ZIP_UTILS)}: {ZIP_MAP_MARKER} still holds the literal "
            f"{literal.group(0)} - it must spread MODEL_MIME_BY_SUFFIX"
        )
    if "MODEL_MIME_BY_SUFFIX" not in zip_text:
        raise SystemExit(
            f"{label(ZIP_UTILS)}: {ZIP_MAP_MARKER} does not reference "
            "MODEL_MIME_BY_SUFFIX - the value pin moved to the one committed copy "
            "the browser reads"
        )

    # 4. The web role tables must derive rather than restate model suffixes.
    for path, import_name in (
        (ASSET_KINDS, "./extensionTable"),
        (GRID_META, "../lib/extensionTable"),
    ):
        literal_members = read_ext_set(path)
        model_members = {suffix.lstrip(".") for suffix in canonical}
        stale = sorted(literal_members & model_members)
        if stale:
            raise SystemExit(
                f"{label(path)}: a literal `new Set` still holds the model suffixes "
                f"{stale} - it must derive from `{import_name}`"
            )

    # Report every copy read, in the neighbours' shape.
    print(f"{label(POLICY)} MODEL_MIME_ROWS: {render(canonical)}")
    print(f"{label(FILE_UTILS)} {API_TABLE_MARKER}: derived, no literal model/* values")
    print(
        f"{label(ARTIFACT)} {ARTIFACT_MARKER}: {len(artifact_rows)} rows; "
        f"model rows {render(artifact_model)}"
    )
    print(f"{label(ZIP_UTILS)} {ZIP_MAP_MARKER}: spreads MODEL_MIME_BY_SUFFIX, no literal model/* values")
    print(f"{label(ASSET_KINDS)}: no literal model-suffix `new Set`, derives from ./extensionTable")
    print(f"{label(GRID_META)}: no literal model-suffix `new Set`, derives from ../lib/extensionTable")
    print(f"{label(POLICY)} {viewer_driver_report(policy)}")
    drivers = ", ".join(policy.ARCHIVE_DRIVER_IDS)
    print(
        f"{label(POLICY)} {len(policy.ARCHIVE_SUFFIXES)} archive suffixes over "
        f"{len(policy.ARCHIVE_DRIVER_IDS)} archive drivers: {drivers}"
    )

    # A viewer declaration the tree cannot honour is a broken vocabulary, not a
    # stale mirror: refuse it before comparing copies that would merely agree.
    complaints = policy.viewer_driver_errors()
    if complaints:
        sys.stdout.flush()  # keep the listing above the error when both are piped
        print(
            "extension vocabulary declares a viewer capability it cannot honour: "
            f"{label(POLICY)}",
            file=sys.stderr,
        )
        for complaint in complaints:
            print(f"  {complaint}", file=sys.stderr)
        return 1

    # The same refusal for the archive declarations, as its OWN block: a reader has
    # to be able to tell which guard spoke, and merging the lists would hide that.
    complaints = policy.archive_driver_errors()
    if complaints:
        sys.stdout.flush()  # keep the listing above the error when both are piped
        print(
            "extension vocabulary declares an archive capability it cannot honour: "
            f"{label(POLICY)}",
            file=sys.stderr,
        )
        for complaint in complaints:
            print(f"  {complaint}", file=sys.stderr)
        return 1

    drifted = []
    # The artifact is sorted by suffix; the policy's order is documentary. Compare
    # the rows by suffix, field for field, so a stale or reordered row still reds.
    artifact_by_suffix = {row[0]: row for row in artifact_rows}
    canonical_by_suffix = {row[0]: row for row in canonical_rows}
    if artifact_by_suffix != canonical_by_suffix:
        if set(artifact_by_suffix) != set(canonical_by_suffix):
            detail = (
                f"suffixes {sorted(artifact_by_suffix)} != {sorted(canonical_by_suffix)}"
            )
        else:
            detail = next(
                f"row {artifact_by_suffix[suffix]} != {canonical_by_suffix[suffix]}"
                for suffix in sorted(canonical_by_suffix)
                if artifact_by_suffix[suffix] != canonical_by_suffix[suffix]
            )
        drifted.append((f"{label(ARTIFACT)} {ARTIFACT_MARKER}", detail))
    if artifact_model != canonical:
        drifted.append(
            (
                f"{label(ARTIFACT)} {API_TABLE_MARKER}",
                f"{render(artifact_model)} != {render(canonical)}",
            )
        )

    if drifted:
        sys.stdout.flush()  # keep the listing above the error when both are piped
        print(
            f"extension vocabulary drift: {label(POLICY)} says {render(canonical)}",
            file=sys.stderr,
        )
        for name, detail in drifted:
            print(f"  {name} says {detail}", file=sys.stderr)
        print(
            f"Edit the mirrors to match {label(POLICY)}.",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
