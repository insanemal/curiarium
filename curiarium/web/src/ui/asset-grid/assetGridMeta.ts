import { Archive, Box, File, FileText, Image, type LucideIcon } from "lucide-react";

import {
  Asset,
  ListAssetsResult,
  listAssets,
  listProjectAssets,
} from "../../lib/api";
import { isImageAsset } from "../../lib/assetKinds";
import { ARCHIVE_SUFFIXES, VIEWER_EXTS, dotless } from "../../lib/extensionTable";
import type { FolderPathSegment } from "../../lib/folderTree";
import { colsForWidth } from "../../lib/virtualGrid";

/** Sort modes offered by the toolbar; the grouped sorts render section buckets. */
export type SortKey = "name" | "size" | "creator" | "type" | "folder";
export type SortDir = "asc" | "desc";

/** Keys the server orders the whole listing by; `type`/`folder` stay client-side. */
export const SERVER_SORT_KEYS: readonly SortKey[] = ["name", "size", "creator"];

export function serverSortKey(key: SortKey): "name" | "size" | "creator" | null {
  return SERVER_SORT_KEYS.includes(key) ? (key as "name" | "size" | "creator") : null;
}

/**
 * The missing-files pin is deliberately absent from this type: a per-call
 * override is a droppable pin, and this scope must not be droppable.
 */
export type RefreshOpts = {
  tags?: string[];
  search?: string;
  keepLoadedPages?: boolean;
  notInProject?: boolean;
  /** One call's override of the files-mode Unfiled pile. */
  unfiled?: boolean;
  creator?: string | null;
  sortKey?: SortKey;
  sortDir?: SortDir;
};
/**
 * What the last storage scan said about the flag set. `unknown` covers both "no
 * scan has completed in this session" and "the advisory status read failed",
 * and it must never be rendered as "everything is on disk". `clean` may only be
 * claimed by a finished, failure-free run that declared the WHOLE library; a
 * folder-scoped run is `partial` even when it failed nothing, because files
 * outside that folder were never checked. The four states are four different
 * sentences.
 */
export type MissingScanOutcome = "unknown" | "clean" | "failed" | "partial";

/**
 * One bucket of a grouped sort (a folder or a file type). `path` is the
 * root→leaf folder trail for a folder bucket, built by `useAssetSorting`.
 * Absent for type buckets and the unassigned pile.
 *
 * Nothing reads `path` any more: the deleted path-derived project view was its
 * only consumer, and the project page's structure now comes from the server's
 * group tree. It stays because `useAssetSorting` still builds it (that hook is
 * outside this change), and a field a caller may still want is not worth a
 * half-migrated type.
 */
export type GroupBucket = {
  id: string;
  title: string;
  items: Asset[];
  path?: FolderPathSegment[];
};
export type PreviewVariant = "card" | "modal";

export function extOf(name: string) {
  const m = /\.([^.]+)$/.exec(name);
  return (m?.[1] || "").toLowerCase();
}

/** The suffixes the 3D viewer can load: the vocabulary's `viewer` capability. */
export const MODEL_EXTS = new Set(dotless(VIEWER_EXTS));

/** The vocabulary's `archive` role, dotless: the six containers the reader opens
 *  (`7z`, `gz`, `rar`, `tar`, `tgz`, `zip`). Derived from the generated table so
 *  an archive's own glyph cannot fall behind the formats the server can open - a
 *  `.7z` reads as an archive here exactly as `classifyMemberRole` calls it one. */
const ARCHIVE_EXTS = new Set(dotless(ARCHIVE_SUFFIXES));

/** A LightBurn PREVIEW affordance, not a vocabulary capability: `.lbrn`/`.lbrn2`
 *  are role-`model` rows with no `viewer`/`cover_preview` flag, and this set
 *  exists so the tile can say a render is pending. Keep it literal; deriving it
 *  from `role === "model"` would claim a preview for `.ctb` and `.sl1` too. */
export const LIGHTBURN_EXTS = new Set(["lbrn", "lbrn2"]);

/** What `<TypeTile>` needs to say why a preview is not there. */
export type PreviewTileSpec = {
  ext: string | null;
  icon: LucideIcon;
  line: string;
};

/**
 * THE one decision about what a missing preview says.
 *
 * The rule, in full: a kind that COULD have a preview (a model, a LightBurn
 * file, an image) says "Not rendered yet"; any other kind says "No preview for
 * <EXT>", naming the extension that will never render - or "No preview for this
 * file" when the name carries no extension at all.
 *
 * Three older spellings retired into this one (F8): two of them told the same
 * "a render is merely pending" story in different words, and the third claimed
 * no preview was possible at all without ever naming the kind of file, so a
 * reader could not tell which of the two situations they were looking at.
 *
 * The icon is the kind's own glyph rather than one "missing image" symbol
 * (DESIGN-SYSTEM §6.9's one-icon-per-concept table, and the mockup's
 * `KIND_ICON`): a ZIP that says "No preview for ZIP" should look like an
 * archive, not like a broken picture.
 *
 * It lives in this feature folder rather than in the primitive because it reads
 * `MODEL_EXTS`/`LIGHTBURN_EXTS`, and a primitive must not import from a feature.
 */
export function previewTile(asset: Asset): PreviewTileSpec {
  const ext = extOf(asset.filename);
  const couldHave = MODEL_EXTS.has(ext) || LIGHTBURN_EXTS.has(ext) || isImageAsset(asset);
  return {
    ext: ext || null,
    icon: kindIcon(ext, couldHave),
    line: couldHave ? "Not rendered yet" : neverRendersLine(ext),
  };
}

/** DESIGN-SYSTEM §6.9: model → box, image → image, archive → archive, document → file-text. */
function kindIcon(ext: string, couldHave: boolean): LucideIcon {
  if (MODEL_EXTS.has(ext) || LIGHTBURN_EXTS.has(ext)) return Box;
  if (couldHave) return Image;
  if (ARCHIVE_EXTS.has(ext)) return Archive;
  return ext ? FileText : File;
}

/** "No preview for SKP", or "No preview for this file" when the name has none. */
function neverRendersLine(ext: string): string {
  if (!ext) return "No preview for this file";
  return `No preview for ${ext.toUpperCase()}`;
}

export const ENGRAVING_EXTS = new Set([
  "svg",
  "dxf",
  "ai",
  "eps",
  "pdf",
  "plt",
  "hpgl",
  "png",
  "jpg",
  "jpeg",
  "bmp",
  "gif",
  "tif",
  "tiff",
  "lbrn",
  "lbrn2",
  "ezd",
]);

export const ROWS_PER_BATCH = 5;
/**
 * First-load page size in project mode: `MEMBER_PAGE_SIZE` in `ProjectLanding`
 * asks for the same ceiling, and it is `MAX_ASSET_PAGE_LIMIT` (1000). Every part
 * of a project must arrive in one page, because the sectioned view counts the
 * loaded rows: a 60-part project split across pages would under-report every
 * section count on the first page.
 */
export const PROJECT_PAGE_SIZE = 1000;
/** Cards rendered per group before the "Show all" affordance is offered. */
export const GROUP_CARD_CAP = 24;
/** Upper bound on how long a re-scan triggered from a card is polled. */
export const RESCAN_TIMEOUT_MS = 10 * 60 * 1000;
export const RESCAN_POLL_INTERVAL_MS = 1000;

export function formatMissingSince(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

/**
 * First-load page size: a handful of card rows. Uses the same `colsForWidth`
 * as the virtualization so the page size and the rendered row width can never
 * disagree.
 */
export function rowsBatchSizeForWidth(width: number) {
  return colsForWidth(width) * ROWS_PER_BATCH;
}

/** Placeholder so the folder nav props stay non-optional inside the grid. */
export function noop(): void {}

/**
 * The one place that decides between the folder-scoped and project-scoped asset
 * listing. A project listing takes no folder scope because membership IS the
 * scope; the folder tree is fetched separately and used only for presentation
 * (the sectioned view), never to narrow the listing. So `folderId` and `unfiled`
 * are ignored on the project branch. `notInProject` is files-only: a project
 * listing is already scoped by membership. `unfiled` narrows the files listing
 * to the library root and is mutually exclusive with `folderId`.
 */
export function fetchAssetPage(opts: {
  projectId?: string | null;
  q?: string;
  tags?: string[];
  folderId?: string;
  unfiled?: boolean;
  missing?: boolean;
  notInProject?: boolean;
  creator?: string;
  sort?: "name" | "size" | "creator";
  order?: "asc" | "desc";
  limit?: number;
  offset?: number;
}): Promise<ListAssetsResult> {
  if (opts.projectId) {
    return listProjectAssets({
      projectId: opts.projectId,
      q: opts.q,
      tags: opts.tags,
      creator: opts.creator,
      sort: opts.sort,
      order: opts.order,
      limit: opts.limit,
      offset: opts.offset,
    });
  }
  return listAssets({
    q: opts.q,
    tags: opts.tags,
    // Never both: the server rejects an unfiled listing that names a folder.
    folder_id: opts.unfiled ? undefined : opts.folderId,
    unfiled: opts.unfiled,
    // A project has no missing queue, so `missing` is ignored on that branch.
    missing: opts.missing,
    not_in_project: opts.notInProject,
    creator: opts.creator,
    sort: opts.sort,
    order: opts.order,
    limit: opts.limit,
    offset: opts.offset,
  });
}
