import { IMPORTABLE_SUFFIXES, dotless, modelAndImageSuffixes } from "../../lib/extensionTable";
import type { UploadEntry } from "../../lib/uploadTree";

/** Everything the library accepts, in one place: the pickers' `accept` list
 *  used to be duplicated between the header bar and the project attacher. Now
 *  it is every importable suffix (25), in `wire_rank` order - the order the
 *  server weights a download URL by - so the picker starts `.3mf` and ends
 *  `.svg`. */
export const UPLOAD_ACCEPT = IMPORTABLE_SUFFIXES.join(",");

/** A zip-only picker: the member choice happens in the shared prompt. Zip-only
 *  and not the vocabulary's archive role: this is the upload door, which unpacks a
 *  zip and nothing else. A library archive (`.7z`, `.rar`, `.tar`, `.gz`, `.tgz`)
 *  arrives through the queue's extract door instead, so listing those here would
 *  offer a file this picker cannot read. */
export const ZIP_ACCEPT = ".zip";

/**
 * `webkitdirectory`/`directory` are not React props, so the folder picker is
 * turned into a directory browser on the node itself.
 */
export function applyDirectoryAttributes(input: HTMLInputElement | null): void {
  if (!input) return;
  input.setAttribute("webkitdirectory", "");
  input.setAttribute("directory", "");
}

/** The extensions the local-folder door accepts; other files are skipped.
 *  24 and not 25: this is the model ∪ image rows only, because `.zip` is a
 *  container the archive door owns, and `role=text`/`role=other` are never
 *  importable. Dotless because the folder filter reads the name without its dot. */
export const SCAN_EXTS: readonly string[] = dotless(modelAndImageSuffixes);
export const SCAN_EXT_SET = new Set(SCAN_EXTS);

function normalizeRelativePath(path: string): string {
  return (path || "").replace(/\\/g, "/").replace(/^\/+/, "");
}

/** The directory name a whole picked tree shares, or "" when there is none. */
export function findRootSegment(entries: UploadEntry[]): string {
  if (!entries.length) return "";
  const first = normalizeRelativePath(entries[0].relativePath || entries[0].file.name);
  const parts = first.split("/").filter(Boolean);
  if (parts.length < 2) return "";
  const root = parts[0];
  if (!root) return "";
  for (const entry of entries) {
    const normalized = normalizeRelativePath(entry.relativePath || entry.file.name);
    if (!normalized.startsWith(`${root}/`)) {
      return "";
    }
  }
  return root;
}

/** Filter to supported files and optionally strip the shared root segment. */
export function prepareScanEntries(
  entries: UploadEntry[],
  rootSegment: string,
  stripRoot: boolean,
): { entries: UploadEntry[]; skipped: number } {
  const filtered: UploadEntry[] = [];
  let skipped = 0;
  for (const entry of entries) {
    const match = /\.([^.]+)$/.exec(entry.file.name || "");
    const ext = (match?.[1] || "").toLowerCase();
    if (!SCAN_EXT_SET.has(ext)) {
      skipped += 1;
      continue;
    }
    let relativePath = normalizeRelativePath(entry.relativePath || entry.file.name);
    if (stripRoot && rootSegment) {
      const parts = relativePath.split("/").filter(Boolean);
      if (parts[0] === rootSegment) {
        parts.shift();
        relativePath = parts.join("/");
      }
    }
    if (!relativePath) {
      relativePath = entry.file.name;
    }
    filtered.push({ ...entry, relativePath });
  }
  return { entries: filtered, skipped };
}
