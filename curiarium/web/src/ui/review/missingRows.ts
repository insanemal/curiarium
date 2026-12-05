import type { Asset } from "../../lib/api";
import type { Folder } from "../../lib/api/folders";
import { classifyMemberRole } from "../../lib/assetKinds";
import type { SortKey } from "../asset-grid/assetGridMeta";
import type { VirtualTableColumn } from "../asset-grid/VirtualTable";

/** The label a root-level file's folder cell states, and the Re-scan calls it. */
export const ROOT_FOLDER_LABEL = "Library root";

/**
 * The kind word the queue's Kind column states.
 *
 * Deliberately a copy of `AssetRow`'s five-entry table rather than an import:
 * `AssetRow` drags in the grant cache, the thumbnail component and the kebab
 * menu, none of which a missing row may mount.
 */
const KIND_LABEL: Record<string, string> = {
  model: "Model",
  image: "Image",
  text: "Text",
  archive: "Archive",
  other: "File",
};

/** The kind of file, in the same words the Library's list uses. */
export function kindLabel(asset: Asset): string {
  return KIND_LABEL[classifyMemberRole(asset)] ?? "File";
}

/**
 * The folder a row belongs to, by name. A falsy id is the library root; an id
 * whose folder row has not loaded (or no longer exists) is an en dash, never a
 * blank cell that reads as "no folder".
 */
export function folderLabel(
  folderId: string | null | undefined,
  folders: readonly Folder[],
): string {
  if (!folderId) return ROOT_FOLDER_LABEL;
  const folder = folders.find(candidate => candidate.id === folderId);
  return folder?.name ?? "\u2013";
}

/** The folder label for one asset. */
export function folderNameOf(asset: Asset, folders: readonly Folder[]): string {
  return folderLabel(asset.folder_id, folders);
}

/** The row control's accessible name: "Re-scan <folder>". */
export function rescanLabel(asset: Asset, folders: readonly Folder[]): string {
  return `Re-scan ${folderNameOf(asset, folders)}`;
}

/**
 * The queue's columns, in the design's order: Name · Kind · Size · Last known
 * path · Folder · actions. Only Name and Size are server sorts.
 */
export const MISSING_COLUMNS: readonly VirtualTableColumn[] = [
  { key: "name", label: "Name", sortKey: "name", sortLabel: "Name" },
  { key: "kind", label: "Kind", className: "fit" },
  { key: "size", label: "Size", className: "num fit", sortKey: "size", sortLabel: "Size" },
  { key: "path", label: "Last known path" },
  { key: "folder", label: "Folder", className: "fit" },
  { key: "actions", label: "", className: "fit" },
];

/** The server sort a header key asks for; `null` for a column that cannot sort. */
export function missingSortKey(key: string): SortKey | null {
  if (key === "name" || key === "size") return key;
  return null;
}
