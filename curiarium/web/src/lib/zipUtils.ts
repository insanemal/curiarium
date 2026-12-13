import { IMAGE_MIME_BY_SUFFIX, MODEL_MIME_BY_SUFFIX } from "./extensionTable";
import type { UploadEntry } from "./uploadTree";
import { isJunkZipPath } from "./zipJunk";

export type ZipEntry = {
  path: string;
  size: number;
  junk: boolean;
};

/** The mime type an archive member is written with, from the one vocabulary.
 *  Spreading the generated records keeps exactly one copy of these values in the
 *  web tree: `check_model_table.py` pins that copy, not this map. */
const MIME_BY_EXT: Record<string, string> = {
  ...MODEL_MIME_BY_SUFFIX,
  ...IMAGE_MIME_BY_SUFFIX,
};

function normalizePath(path: string) {
  return (path || "").replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

export function normalizeZipPath(path: string): string | null {
  const raw = (path || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!raw || raw.endsWith("/")) return null;
  const cleaned = normalizePath(raw);
  if (!cleaned) return null;
  const parts = cleaned.split("/").filter(Boolean);
  if (!parts.length || parts.some(part => part === "..")) return null;
  return parts.join("/");
}

export function guessMimeType(name: string) {
  const lower = (name || "").toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot === -1) return "";
  const ext = lower.slice(dot);
  return MIME_BY_EXT[ext] || "";
}

/** Whether a picked FILE's name is a zip. DELIBERATELY ZIP-ONLY, and not the
 *  vocabulary's archive role: this answers the upload/download-import door, which
 *  unpacks a zip and nothing else. A library archive (`.7z`, `.rar`, `.tar`, `.gz`,
 *  `.tgz`) reaches the library through the queue's extract door, never through
 *  this one, so widening this predicate would promise an unpack the door cannot
 *  do. The archive role question lives in `extensionTable.ARCHIVE_SUFFIXES`. */
export function isZipFile(name: string) {
  return (name || "").toLowerCase().endsWith(".zip");
}

export async function readZipEntries(file: File): Promise<{ entries: ZipEntry[]; data: Record<string, Uint8Array> }> {
  const { unzipSync } = await import("fflate");
  const raw = new Uint8Array(await file.arrayBuffer());
  const zipEntries = unzipSync(raw);
  const data: Record<string, Uint8Array> = {};
  for (const [rawPath, content] of Object.entries(zipEntries)) {
    const normalized = normalizeZipPath(rawPath);
    if (!normalized) continue;
    data[normalized] = content;
  }
  // A locally picked zip is never listed server-side, so the prompt has no
  // `junk` flag to read and has to derive it here.
  const entries = Object.keys(data)
    .sort((a, b) => a.localeCompare(b))
    .map(path => ({ path, size: data[path].length, junk: isJunkZipPath(path) }));
  return { entries, data };
}

export function buildUploadEntriesFromZip(
  data: Record<string, Uint8Array>,
  selected: string[],
  basePath = ""
): UploadEntry[] {
  const entries: UploadEntry[] = [];
  const normalizedBase = normalizePath(basePath);
  const seen = new Set<string>();
  for (const raw of selected) {
    const path = normalizeZipPath(raw);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    // The local door's half of the refusal the server does for a linked zip:
    // these files go out through the plain upload route, so nothing downstream
    // would stop OS metadata becoming an asset (and, from the project attacher,
    // a member) along with the `__MACOSX` folder its path would create.
    if (isJunkZipPath(path)) continue;
    const content = data[path];
    if (!content) continue;
    const parts = path.split("/");
    const filename = parts[parts.length - 1];
    const type = guessMimeType(filename);
    const file = new File([content], filename, type ? { type } : undefined);
    const relativePath = normalizedBase ? `${normalizedBase}/${path}` : path;
    entries.push({ file, relativePath });
  }
  return entries;
}
