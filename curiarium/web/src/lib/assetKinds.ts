/**
 * Asset-kind classification for the project landing page (Mf-6cxs).
 *
 * Two questions live here and must stay separate. The AFFORDANCE predicates
 * (`isModelAsset`, `isImageAsset`, `is3mfAsset`) answer "what can this browser
 * open or paint?"; they drive the cover fallback, the gallery and the
 * open-in-slicer gate. `classifyMemberRole` answers "what role did the backend
 * give this member?" and mirrors the Python classifier table for table.
 *
 * `AssetGrid` keeps its own extension sets for the same affordance reason; the
 * affordance sets here intentionally agree with it on the model extensions.
 */
import type { Asset } from "./api";
import {
  MEMBER_ARCHIVE_EXTS as MEMBER_ARCHIVE_SUFFIXES,
  MEMBER_IMAGE_EXTS as MEMBER_IMAGE_SUFFIXES,
  MEMBER_MODEL_EXTS as MEMBER_MODEL_SUFFIXES,
  TEXT_SUFFIXES,
  VIEWER_EXTS,
  dotless,
} from "./extensionTable";

/** The fields needed to classify an asset; anything shaped like an Asset works. */
export type AssetKindSource = Pick<Asset, "filename" | "mime">;

/**
 * Lowercase extension without the dot. Returns "" for dotless names
 * ("README"), trailing dots ("backup.") and dotfiles (".gitignore").
 */
export function extOf(name: string): string {
  const base = name.split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Extensions browsers render as `<img>` without plugins. This is a BROWSER
 * CAPABILITY, not an import door: `avif` paints in this browser but is not in the
 * suffix vocabulary (no door accepts it), which is why the list stays literal
 * instead of deriving from `IMAGE_MIME_BY_SUFFIX`.
 */
const IMAGE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "svg",
  "tif",
  "tiff",
]);

/** Slicer-openable model extensions: the vocabulary's `viewer` capability, not
 *  its `model` role. Derived so the affordance and the generated table cannot
 *  disagree about which of the 15 member models a slicer here opens. */
const MODEL_EXTS = new Set(dotless(VIEWER_EXTS));

/** Extensions the role classifier calls TEXT: the PDFs, READMEs and manuals a
 *  project holds as documents. Derived from the vocabulary's `text` role - the
 *  same projection `library_scan`/`config` read from `extension_policy.py`. */
export const DOCUMENT_EXTS: ReadonlySet<string> = new Set(TEXT_SUFFIXES);

/**
 * The backend's member ROLES, derived from the one vocabulary in
 * `extensionTable`: the ROLE tables now mirror `library_scan`/`config`
 * projections of `extension_policy.py`, not copies of their own. These are NOT
 * `MODEL_EXTS` / `IMAGE_EXTS` above, and deliberately so: those two gate slicer
 * and gallery AFFORDANCES (what this browser can open or paint), while the
 * tables below mirror the ROLE the backend stamped on a member. The two
 * questions have different answers - `.lbrn`/`.lbrn2` and `.3dm` are `model`
 * roles no slicer here opens, and `.html`/`.htm` are `text` files the browser
 * paints as pages. Do not "unify" the tables with the affordance sets: a
 * shared table would have to lie to one caller or the other.
 */

/** The vocabulary's `model` role (15): `config.IMPORT_ALLOWED_EXTS` minus `.zip`
 *  plus the engine-only suffix rows. `.3dm` is still role-`model` and not
 *  `viewer`: it is in this ROLE table, never in the slicer AFFORDANCE set
 *  `MODEL_EXTS` above. */
export const MEMBER_MODEL_EXTS: ReadonlySet<string> = new Set(MEMBER_MODEL_SUFFIXES);

/** The vocabulary's `image` role (9): every suffix a browser may paint from the
 *  same vocabulary, narrower than the browser AFFORDANCE set above because
 *  `avif` is not a door-accepted suffix. */
export const MEMBER_IMAGE_EXTS: ReadonlySet<string> = new Set(MEMBER_IMAGE_SUFFIXES);

/** The vocabulary's `archive` role (6): the container suffixes the reader opens,
 *  `.zip` plus the five library archives. The same projection
 *  `library_scan.classify_entry` makes, so a `.7z` member is called an archive on
 *  the page exactly as the row it was created from was. */
export const MEMBER_ARCHIVE_EXTS: ReadonlySet<string> = new Set(MEMBER_ARCHIVE_SUFFIXES);

/** The role `library_scan.classify_entry` gives one member. */
export type MemberRole = "model" | "image" | "text" | "other" | "archive";

/**
 * The backend's role for a member, decided by extension and nothing else.
 *
 * MIRRORS `library_scan.classify_entry`, in its order: archive (the vocabulary's
 * six archive suffixes - `.7z`, `.gz`, `.rar`, `.tar`, `.tgz`, `.zip`), model,
 * image, text, other. Suffix-only on purpose - never the mime type - because
 * that is how the backend decides, and a page that disagreed with the rows the
 * same project was created from would be the one lie this classification exists
 * to prevent.
 */
export function classifyMemberRole(asset: AssetKindSource): MemberRole {
  const ext = extOf(asset.filename);
  if (MEMBER_ARCHIVE_EXTS.has(ext)) return "archive";
  if (MEMBER_MODEL_EXTS.has(ext)) return "model";
  if (MEMBER_IMAGE_EXTS.has(ext)) return "image";
  if (DOCUMENT_EXTS.has(ext)) return "text";
  return "other";
}

/** True for assets that can appear in the gallery strip (mime first, then ext). */
export function isImageAsset(asset: AssetKindSource): boolean {
  const mime = (asset.mime || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  return IMAGE_EXTS.has(extOf(asset.filename));
}

/** True for 3MF containers, which can carry a usable cover thumbnail. */
export function is3mfAsset(asset: AssetKindSource): boolean {
  if (extOf(asset.filename) === "3mf") return true;
  const mime = (asset.mime || "").toLowerCase();
  // Covers both `model/3mf` and the official vendor mime
  // `application/vnd.ms-package.3dmanufacturing-3dmodel+xml`.
  return mime.includes("3mf") || mime.includes("3dmanufacturing");
}

/** True for slicer-openable files by extension; callers OR in `prepared_print`. */
export function isModelAsset(asset: AssetKindSource): boolean {
  return MODEL_EXTS.has(extOf(asset.filename));
}

/** True for the TEXT role, by extension alone - never the mime type. `.pdf` is
 *  served as `application/pdf`, and the backend decides the role by suffix, so
 *  the browser must follow the same rule rather than guessing from mime. */
export function isDocumentAsset(asset: AssetKindSource): boolean {
  return DOCUMENT_EXTS.has(extOf(asset.filename));
}

/**
 * A label table, never a MIME map: a key is an extension and a missing key falls
 * back to `<EXT> file` in `fileKindLabel` below, because a fallback label is
 * still a kind a person reads while `application/octet-stream` is not.
 */
const KIND_LABELS: Readonly<Record<string, string>> = {
  stl: "STL model",
  "3mf": "3MF model",
  "3dm": "Rhino model",
  step: "STEP model",
  stp: "STEP model",
  obj: "OBJ model",
  lbrn: "LightBurn project",
  lbrn2: "LightBurn project",
  ctb: "Chitubox project",
  lys: "Lychee project",
  pwma: "Photon Workshop project",
  pwmx: "Photon Workshop project",
  sl1: "Prusa SL1 project",
  sl1s: "Prusa SL1 project",
  scad: "OpenSCAD model",
  png: "PNG image",
  jpg: "JPEG image",
  jpeg: "JPEG image",
  gif: "GIF image",
  webp: "WebP image",
  avif: "AVIF image",
  bmp: "BMP image",
  svg: "SVG image",
  tif: "TIFF image",
  tiff: "TIFF image",
  pdf: "PDF document",
  txt: "Text file",
  md: "Markdown file",
  html: "Web page",
  htm: "Web page",
  rtf: "Rich text",
  zip: "ZIP archive",
  gcode: "G-code",
  gco: "G-code",
  bgcode: "Binary G-code",
  csv: "CSV file",
  json: "JSON file",
};

/**
 * THE humanised kind: what a person calls this file, never a MIME type.
 * `application/octet-stream` is the API's fallback for anything it does not
 * recognise, and printing that in a fact row tells a reader nothing; the
 * extension is the honest evidence, so the label is derived from it.
 */
export function fileKindLabel(asset: AssetKindSource): string {
  const ext = extOf(asset.filename);
  if (!ext) return "File";
  return KIND_LABELS[ext] ?? `${ext.toUpperCase()} file`;
}

/** Short uppercase type chip for compact file rows ("STL", "PDF", "FILE"). */
export function typeLabelFor(asset: AssetKindSource): string {
  const ext = extOf(asset.filename);
  return ext ? ext.toUpperCase() : "FILE";
}
