#!/usr/bin/env python3
"""Render the web's extension vocabulary from the API's one table (Mf-4yp4).

`curiarium/api/extension_policy.py` is the single suffix vocabulary: one row per
known suffix, saying what role it plays and which capabilities it has.
`curiarium/web/src/generated/extensionTable.ts` is the web's read-only copy of those
rows, and `lib/extensionTable.ts` derives every set this app uses from it. This
script is the only writer of that copy, so the two trees cannot drift:

    python3 curiarium/scripts/gen_extension_table.py

writes the artifact (idempotent: a second run is byte-identical), and

    python3 curiarium/scripts/gen_extension_table.py --check

regenerates it in memory and exits 1 when the committed copy differs, naming both
sides; `make verify-version` runs the `--check` form and refuses a stale copy. It
never writes in that mode.

Both modes first ask the policy's own `viewer_driver_errors()` and
`archive_driver_errors()` whether the declared capabilities can be honoured, and
refuse the whole artifact when they cannot: a viewer suffix with no driver, an
axis outside the pair a rotation can reach, an orphaned driver on a row nothing
opens, an archive with no driver or no backend, a backend the policy does not
know, one driver declared with two different backend lists, or the wrong number of
any of them is a broken build, not a file to render. The complaint names the guard
that spoke, because a row can lie about a loader and a container independently.

Loaded with `importlib.util.spec_from_file_location`, not `import extension_policy`:
the api package is not on this script's path, and importing it would drag a package
`__init__` into a build step. That is safe precisely because the policy module
imports nothing at all - it is frozen data, and a test enforces the zero imports.

WHY `.ts` AND NOT `.json`: `curiarium/web/tsconfig.json` has no `resolveJsonModule`,
and the web tree has no `@types/node` and must not gain one. A JSON artifact would
need either of those, or a `node:fs` read at build time, to be imported. A typed ES
module is read by TypeScript and Vite with no runtime file access at all, and it
keeps the rows trivially machine-readable: one JSON-style object per line, which
`check_model_table.py` can `json.loads` without interpreting TypeScript.

Stdlib only, on purpose: no third-party dependency, no `node`, no api package.
"""

import importlib.util
import json
import sys
from collections.abc import Sequence
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
POLICY = ROOT / "curiarium" / "api" / "extension_policy.py"
ARTIFACT = ROOT / "curiarium" / "web" / "src" / "generated" / "extensionTable.ts"

# The one row layout, read from the policy at load time. Kept here only as the
# fallback name so a missing marker can be reported without guessing.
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

# Python field name -> the TypeScript key, in the row's declared order.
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

HEADER = """// GENERATED FILE - do not edit by hand.
//
// Rendered from curiarium/api/extension_policy.py by
// `curiarium/scripts/gen_extension_table.py`; `make verify-version` runs it with
// `--check` and refuses a stale copy. `.ts` and not `.json` because the web
// tsconfig has no `resolveJsonModule` and the tree has no `@types/node` - nothing
// here reads a file at build time. The table is the single vocabulary: a role, a
// media type, four capabilities, a viewer driver, and an archive driver with its
// backends, per suffix, from which `lib/extensionTable.ts` derives every set this
// app uses. `suffix` carries its leading dot. `viewerDriver` is a STABLE driver ID and not a suffix -
// `.step`/`.stp` share `step` - and `upAxis` is that driver's OWN coordinate
// system, not the world's: a loader and the axis it points up travel together,
// so the two cannot disagree. Those IDs are the keys of the web composition root
// `curiarium/web/src/lib/viewerDrivers.ts`, one explicit map and no second
// handwritten mirror. `archiveDriver` is the same kind of ID for the archive
// reader that opens a container - `.tar`/`.tgz`/`.gz` share `tar` - and
// `archiveBackends` is that driver's ordered backend IDs, highest priority first
// (`[]` when no reader exists). The backend list is STATIC capability: whether a
// backend is installed is a runtime fact about the host, never something this
// artifact can say.

export type ExtensionRole = "model" | "image" | "text" | "archive" | "other";
"""

ROW_INTERFACE = """
export interface ExtensionRow {
  readonly suffix: string;
  readonly role: ExtensionRole;
  readonly mediaType: string | null;
  readonly viewer: boolean;
  readonly coverPreview: boolean;
  readonly thumb: boolean;
  readonly inline: boolean;
  readonly importable: boolean;
  readonly mimeOverride: boolean;
  readonly wireRank: number | null;
  readonly viewerDriver: ViewerDriverId | null;
  readonly upAxis: UpAxis | null;
  readonly archiveDriver: ArchiveDriverId | null;
  readonly archiveBackends: readonly ArchiveBackendId[];
}

export const EXTENSION_ROWS: readonly ExtensionRow[] = [
"""


def label(path: Path) -> str:
    """Repository-relative name, so the output reads the same from any cwd."""
    return str(path.relative_to(ROOT))


def load_policy():
    """The policy module, loaded by path so no package `__init__` is imported."""
    if not POLICY.is_file():
        raise SystemExit(f"{label(POLICY)}: not found - the extension vocabulary is gone")
    spec = importlib.util.spec_from_file_location("_mv_extension_policy", POLICY)
    if spec is None or spec.loader is None:
        raise SystemExit(f"{label(POLICY)}: cannot be loaded by path")
    module = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(module)
    except Exception as exc:  # a policy that cannot load is a failed build, not a skip
        raise SystemExit(f"{label(POLICY)}: failed to load - {exc}") from exc
    if not hasattr(module, "ROW_FIELDS"):
        raise SystemExit(
            f"{label(POLICY)}: ROW_FIELDS is gone - a renamed table is not an agreement"
        )
    if not hasattr(module, "SUFFIX_ROWS"):
        raise SystemExit(
            f"{label(POLICY)}: SUFFIX_ROWS is gone - a renamed table is not an agreement"
        )
    if not hasattr(module, "VIEWER_DRIVER_IDS"):
        raise SystemExit(
            f"{label(POLICY)}: VIEWER_DRIVER_IDS is gone - a renamed projection is not "
            "an agreement"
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


def rows_of(policy) -> list[tuple]:
    """The policy rows, validated as a table this script can render."""
    field_names = tuple(policy.ROW_FIELDS)
    if field_names != ROW_FIELDS:
        raise SystemExit(
            f"{label(POLICY)}: ROW_FIELDS is {field_names!r}, expected {ROW_FIELDS!r}"
        )
    complaints = []
    for guard_name in ("viewer_driver_errors", "archive_driver_errors"):
        complaints.extend(f"{guard_name}: {complaint}" for complaint in getattr(policy, guard_name)())
    if complaints:
        detail = "\n".join(f"  {complaint}" for complaint in complaints)
        raise SystemExit(
            f"{label(POLICY)}: the vocabulary declares a capability it cannot "
            f"honour; {label(ARTIFACT)} is NOT being written:\n{detail}"
        )
    rows = list(policy.SUFFIX_ROWS)
    if not rows:
        raise SystemExit(f"{label(POLICY)}: SUFFIX_ROWS parsed to no rows")
    for index, row in enumerate(rows):
        if len(row) != len(ROW_FIELDS):
            raise SystemExit(
                f"{label(POLICY)}: SUFFIX_ROWS[{index}] has {len(row)} fields, "
                f"expected {len(ROW_FIELDS)}"
            )
        suffix = row[0]
        if not isinstance(suffix, str) or not suffix.startswith(".") or "/" in suffix:
            raise SystemExit(
                f"{label(POLICY)}: SUFFIX_ROWS[{index}] has suffix {suffix!r}, "
                "which is not a dot-prefixed suffix"
            )
    suffixes = [row[0] for row in rows]
    if len(set(suffixes)) != len(suffixes):
        duplicates = sorted({suffix for suffix in suffixes if suffixes.count(suffix) > 1})
        raise SystemExit(f"{label(POLICY)}: SUFFIX_ROWS repeats {duplicates}")
    return sorted(rows, key=lambda row: row[0])


def render_viewer_types(policy) -> str:
    """The driver ID types and their runtime list, sorted so the output never churns."""
    ids = sorted(policy.VIEWER_DRIVER_IDS)
    literals = ", ".join(json.dumps(driver) for driver in ids)
    union = " | ".join(json.dumps(driver) for driver in ids)
    # The axis pair is READ from the policy, not restated here: a second copy of
    # `("y", "z")` in the generator is the drift this artifact exists to stop.
    axes = " | ".join(json.dumps(axis) for axis in policy.UP_AXES)
    return "\n".join(
        (
            "",
            f"export type UpAxis = {axes};",
            "",
            f"export type ViewerDriverId = {union};",
            "",
            f"export const VIEWER_DRIVER_IDS: readonly ViewerDriverId[] = [{literals}];",
        )
    )


def render_archive_types(policy) -> str:
    """The archive driver and backend ID types, sorted so the output never churns."""
    drivers = sorted(policy.ARCHIVE_DRIVER_IDS)
    backends = sorted(policy.ARCHIVE_BACKEND_CAPABILITIES)
    driver_union = " | ".join(json.dumps(driver) for driver in drivers)
    driver_literals = ", ".join(json.dumps(driver) for driver in drivers)
    backend_union = " | ".join(json.dumps(backend) for backend in backends)
    return "\n".join(
        (
            "",
            f"export type ArchiveDriverId = {driver_union};",
            "",
            f"export type ArchiveBackendId = {backend_union};",
            "",
            f"export const ARCHIVE_DRIVER_IDS: readonly ArchiveDriverId[] = [{driver_literals}];",
        )
    )


def render_row(row: tuple) -> str:
    """One JSON-style object per line, keys in `ROW_FIELDS` order."""
    pairs = []
    for key, value in zip(ROW_FIELDS, row):
        pairs.append(f'"{TS_KEYS[key]}": {json.dumps(value)}')
    return "  { " + ", ".join(pairs) + " },"


def render_record(pairs: Sequence[tuple[str, str]], name: str, doc: str) -> str:
    """A suffix -> mime record, one entry per line, sorted by suffix."""
    lines = [f"export const {name}: Readonly<Record<string, string>> = {{"]
    for suffix, media_type in sorted(pairs):
        lines.append(f'  "{suffix}": {json.dumps(media_type)},')
    lines.append("};")
    return f"{doc}\n" + "\n".join(lines)


def render(policy, rows: Sequence[tuple]) -> str:
    """The artifact's full text, with a trailing newline and LF endings."""
    model_mimes = [
        (row[0], row[2])
        for row in rows
        if isinstance(row[2], str) and row[2].startswith("model/")
    ]
    image_mimes = [(row[0], row[2]) for row in rows if row[1] == "image" and row[2]]

    parts = [
        HEADER.rstrip("\n"),
        render_viewer_types(policy),
        render_archive_types(policy),
        ROW_INTERFACE.rstrip("\n"),
        *[render_row(row) for row in rows],
        "];",
        "",
        render_record(
            model_mimes,
            "MODEL_MIME_BY_SUFFIX",
            "/** `model/*` rows, the table `zipUtils` writes into an archive. Emitted rather\n"
            " *  than derived so `check_model_table.py` can pin the VALUES without a JS runtime. */",
        ),
        "",
        render_record(
            image_mimes,
            "IMAGE_MIME_BY_SUFFIX",
            "/** The image rows' media types, for the same reason. */",
        ),
    ]
    return "\n".join(parts) + "\n"


def digest(text: str) -> str:
    """A stable short fingerprint, so a mismatch can name both sides concretely."""
    import hashlib

    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def mismatch(committed: str, rendered: str) -> str:
    """Both sides of a mismatch, naming the first differing line when there is one."""
    committed_lines = committed.splitlines()
    rendered_lines = rendered.splitlines()
    lines = [
        f"committed artifact says {len(committed_lines)} lines, sha256 {digest(committed)}",
        f"extension_policy.py says {len(rendered_lines)} lines, sha256 {digest(rendered)}",
    ]
    for index, (left, right) in enumerate(zip(committed_lines, rendered_lines)):
        if left != right:
            lines.append(f"first difference at line {index + 1}:")
            lines.append(f"  committed artifact says: {left}")
            lines.append(f"  extension_policy.py says: {right}")
            break
    else:
        if len(committed_lines) != len(rendered_lines):
            lines.append(
                f"first difference at line {min(len(committed_lines), len(rendered_lines)) + 1}"
            )
    return "\n".join(lines)


def main(argv: Sequence[str]) -> int:
    if argv not in ([], ["--check"]):
        raise SystemExit("gen_extension_table.py takes no arguments or --check")
    policy = load_policy()
    rendered = render(policy, rows_of(policy))

    if argv == ["--check"]:
        if not ARTIFACT.is_file():
            raise SystemExit(
                f"{label(ARTIFACT)}: not found - the generated copy is gone; run "
                "python3 curiarium/scripts/gen_extension_table.py"
            )
        committed = ARTIFACT.read_text(encoding="utf-8")
        if committed != rendered:
            print(mismatch(committed, rendered), file=sys.stderr)
            return 1
        return 0

    ARTIFACT.parent.mkdir(parents=True, exist_ok=True)
    ARTIFACT.write_text(rendered, encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
