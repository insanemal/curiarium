/**
 * The web's derivation layer over the generated suffix vocabulary (Mf-4yp4).
 *
 * `../generated/extensionTable.ts` is the one table: one row per suffix, saying
 * what role it plays and which capabilities it has. Every set this app uses is
 * derived from those rows HERE, so there is exactly one hand-written copy of the
 * vocabulary in the web tree and no `node:fs`, no JSON import and no dependency.
 *
 * ORDER IS THE VOCABULARY'S. Every list below is sorted by `wire_rank` and then
 * by suffix, which is the order `score_download_url` weights: a higher weight
 * ranks first, and `wireRank` is `null` for a suffix no door ranks. An accept
 * list and a score list therefore read the same way, and a picker opens on the
 * suffix the server would pick for the same page.
 *
 * The four capability flags are deliberately independent of `role`:
 * `MEMBER_MODEL_EXTS` is the ROLE table (15 suffixes a `.ctb` belongs to) while
 * `VIEWER_EXTS` is the same table's `viewer` column (5 the 3D viewer can load).
 * Capability is not acceptance, and the two questions must stay apart.
 *
 * The archive role is not the payload role. `ARCHIVE_SUFFIXES` is all 6 container
 * suffixes this tree can READ (`.zip` plus the five library archives), while
 * `IMPORTABLE_SUFFIXES` holds only the `.zip` among them: the upload, mount and
 * URL doors unpack exactly a `.zip`, and the rest arrive inside one or through the
 * extract door. `archiveBackends` says what the reader may ask for, in priority
 * order; which of those is installed is a fact about the server, not about the
 * format, so nothing here decides whether an archive can be opened.
 */
import {
  EXTENSION_ROWS,
  IMAGE_MIME_BY_SUFFIX,
  MODEL_MIME_BY_SUFFIX,
  type ExtensionRow,
  type ExtensionRole,
} from "../generated/extensionTable";

export { IMAGE_MIME_BY_SUFFIX, MODEL_MIME_BY_SUFFIX };
export type { ExtensionRow, ExtensionRole };

/** Wire rank first (unranked suffixes last), then suffix, deterministically. */
function byWireRank(a: ExtensionRow, b: ExtensionRow): number {
  const rankA = a.wireRank ?? Number.POSITIVE_INFINITY;
  const rankB = b.wireRank ?? Number.POSITIVE_INFINITY;
  if (rankA !== rankB) return rankA - rankB;
  if (a.suffix === b.suffix) return 0;
  return a.suffix < b.suffix ? -1 : 1;
}

/** The suffix of every row matching `predicate`, in the vocabulary's order. */
export function suffixesWhere(predicate: (row: ExtensionRow) => boolean): readonly string[] {
  return EXTENSION_ROWS.filter(predicate)
    .sort(byWireRank)
    .map(row => row.suffix);
}

/** The same list without its leading dots, for callers that strip them. */
export function dotless(suffixes: readonly string[]): readonly string[] {
  return suffixes.map(suffix => suffix.replace(/^\./, ""));
}

/** Every suffix a door accepts (25), in wire-rank order: `.3mf` ... `.svg`. */
export const IMPORTABLE_SUFFIXES: readonly string[] = suffixesWhere(row => row.importable);

/** The same list, under the name a picker reads as a sentence. */
export const importableSuffixes = IMPORTABLE_SUFFIXES;

/**
 * The folder door's set (24): every importable model and image suffix, in
 * wire-rank order. It excludes `.zip` because the archive door owns that
 * container, so the pickers' 25-suffix list and this 24-suffix list differ by
 * exactly the archive.
 */
export const modelAndImageSuffixes: readonly string[] = suffixesWhere(
  row => row.role === "model" || row.role === "image",
);

/** The 5 suffixes the 3D viewer can load, dotted. */
export const VIEWER_EXTS: readonly string[] = suffixesWhere(row => row.viewer);

/** The 4 suffixes a project's cover may be rendered from, dotted. */
export const COVER_PREVIEW_EXTS: readonly string[] = suffixesWhere(row => row.coverPreview);

/** The 15 member `model` suffixes, dotless for the classifier. */
export const MEMBER_MODEL_EXTS: readonly string[] = dotless(
  suffixesWhere(row => row.role === "model"),
);

/** The 9 member `image` suffixes, dotless for the classifier. */
export const MEMBER_IMAGE_EXTS: readonly string[] = dotless(
  suffixesWhere(row => row.role === "image"),
);

/** The 6 member `text` suffixes, dotless for the classifier. */
export const TEXT_SUFFIXES: readonly string[] = dotless(suffixesWhere(row => row.role === "text"));

/** The 6 member `archive` suffixes, dotted. */
export const ARCHIVE_SUFFIXES: readonly string[] = suffixesWhere(row => row.role === "archive");

/** The same list without its leading dots, for the caller that strips them. */
export const MEMBER_ARCHIVE_EXTS: readonly string[] = dotless(ARCHIVE_SUFFIXES);
