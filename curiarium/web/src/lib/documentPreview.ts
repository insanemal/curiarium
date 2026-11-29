/**
 * One predicate for "what will the browser show me for this file, and is it too
 * big to show at all", plus the caps that belong to it.
 *
 * It lives in `lib/` because BOTH readers ask it: the supporting-file preview
 * modal and the asset detail page a `/asset/<id>` deep link opens. A PDF's own
 * file and a supporting PDF must answer the same question the same way, so
 * `documentPreviewState` takes a STRUCTURAL `{filename, mime, size}` - `AssetFile`
 * and `Asset` both satisfy it, which is what makes "the same predicate"
 * literally true rather than two copies that agree today.
 */

import { formatBytes } from "./format";

/**
 * The most text the modal will fetch and render. Past this the UI offers the
 * download instead: a megabyte of text is already more than a screen can use,
 * and the point of the inline read is skimming, not paging through a log.
 */
export const MAX_INLINE_TEXT_BYTES = 1_000_000;

/**
 * The largest PDF the browser is asked to render inline: 32 MiB.
 *
 * The ticket's own example was a 12 MB Prusa manual, and the browser's built-in
 * viewer is the renderer - there is no pdf.js in this bundle and installing one
 * is a dependency this page does not need. 32 MiB sits above any real manual we
 * have and still far below the size at which a browser tab stalls on a PDF; over
 * the cap the UI shows a named download instead of an iframe.
 *
 * This is NOT `IMPORT_MAX_BYTES`: that one is a storage budget (512 MiB by
 * default, and operator-raisable), orders of magnitude too large to hand to a
 * renderer - it says what may be kept, not what may be drawn.
 */
export const PDF_INLINE_MAX_BYTES = 32 * 1024 * 1024;

export type DocumentPreviewKind = "pdf" | "image" | "text" | "unsupported";

/**
 * What one file is, and whether its kind's cap lets this instance render inline.
 * `limitBytes` is the cap that applied (null when the kind has none), so a caller
 * can say WHY it is too large instead of implying every file has the same one.
 */
export type DocumentPreviewState = {
  kind: DocumentPreviewKind;
  tooLarge: boolean;
  limitBytes: number | null;
};

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);
const TEXT_EXTS = new Set([
  "txt",
  "md",
  "markdown",
  "csv",
  "log",
  "json",
  "html",
  "htm",
  "xml",
  "yaml",
  "yml",
]);

/**
 * Lowercased text after the last dot, or "" when the name has none.
 *
 * A local copy on purpose: `extOf` already exists in
 * `ui/asset-grid/assetGridMeta`, but `lib/` is the layer the UI imports FROM -
 * a `lib/` module reaching back into `ui/` would invert that and drag the grid's
 * module graph into any page that asks this predicate. Two lines beat the wrong
 * dependency.
 */
function extOf(name: string): string {
  const match = /\.([^.]+)$/.exec(name);
  return (match?.[1] || "").toLowerCase();
}

/** Mime first, then the extension: servers often report `application/octet-stream`. */
function previewKind(file: { filename: string; mime: string }): DocumentPreviewKind {
  const mime = file.mime.toLowerCase();
  if (mime === "application/pdf") return "pdf";
  if (IMAGE_MIMES.has(mime)) return "image";
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/yaml" ||
    mime === "application/x-yaml"
  ) {
    return "text";
  }

  const ext = extOf(file.filename);
  if (ext === "pdf") return "pdf";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (TEXT_EXTS.has(ext)) return "text";
  return "unsupported";
}

/** The cap a kind renders under, or null when it has none. */
function limitFor(kind: DocumentPreviewKind): number | null {
  if (kind === "pdf") return PDF_INLINE_MAX_BYTES;
  if (kind === "text") return MAX_INLINE_TEXT_BYTES;
  return null;
}

export function documentPreviewState(file: {
  filename: string;
  mime: string;
  size: number;
}): DocumentPreviewState {
  const kind = previewKind(file);
  const limitBytes = limitFor(kind);
  return { kind, tooLarge: limitBytes !== null && file.size > limitBytes, limitBytes };
}

/** How each kind is NAMED in link text: an operator reads "PDF", not "pdf". */
const KIND_LABELS: Record<DocumentPreviewKind, string> = {
  pdf: "PDF",
  image: "Image",
  text: "Text",
  unsupported: "File",
};

/**
 * The link text for a download: the name, its size and what it is, e.g.
 * `Instructions Manual_14.11.26.pdf (12.0 MB, PDF)`.
 *
 * Descriptive on purpose - never "click here": the link is what a screen reader
 * announces out of context, and the file name is the only part of it that says
 * which of several attachments this one is.
 */
export function documentPreviewLabel(
  file: { filename: string; size: number },
  kind: DocumentPreviewKind,
): string {
  return `${file.filename} (${formatBytes(file.size)}, ${KIND_LABELS[kind]})`;
}
