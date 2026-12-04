import { type Asset, type PreparedPrint } from "../../lib/api";
import { classifyMemberRole, type MemberRole } from "../../lib/assetKinds";
import { formatBytes } from "../../lib/format";
import { extOf } from "./assetGridMeta";

/**
 * The ONE fact line a card shows under its name, as ordered segments the card
 * joins with a separator. Returning segments rather than a joined string is what
 * lets the card style each one and lets a test assert the parts.
 *
 * `Asset` has no `created_at`/`added_at` column and no bbox/volume/dimensions
 * field (geometry exists only transiently inside Three.js), so an added-date
 * or dimensions segment would have to be invented. It is deliberately absent.
 * The facts here are the ones the row actually carries: what kind of file it is,
 * how big it is, and - when present - how many supporting files ride along.
 */

/**
 * The kind word DESIGN-SYSTEM §6.4 puts before the extension ("Model · 3MF").
 * It is `classifyMemberRole`'s answer, not the mime type, so the card cannot
 * disagree with the project sections that partition the same assets.
 */
const KIND_LABEL: Record<MemberRole, string> = {
  model: "Model",
  image: "Image",
  text: "Text",
  archive: "Archive",
  other: "File",
};

/** "Model · 3MF", or just "File" for a name carrying no extension at all. */
export function kindSegment(item: Asset): string {
  const kind = KIND_LABEL[classifyMemberRole(item)];
  const ext = extOf(item.filename);
  return ext ? `${kind} · ${ext.toUpperCase()}` : kind;
}

export function cardFactSegments(item: Asset): string[] {
  const segments = [kindSegment(item), formatBytes(item.size)];
  if (item.supporting_file_count > 0) {
    segments.push(
      item.supporting_file_count === 1
        ? "1 supporting file"
        : `${item.supporting_file_count} supporting files`,
    );
  }
  return segments;
}

/** Mirrors the backend's literal marker for an undetected slicer. */
const UNKNOWN_SLICER = "unknown";

function nonEmptyString(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  return value.trim() || null;
}

function formatPreparedDuration(totalSeconds?: number | null): string | null {
  if (!totalSeconds || totalSeconds < 1) return null;
  const roundedMinutes = Math.max(1, Math.round(totalSeconds / 60));
  const days = Math.floor(roundedMinutes / 1440);
  const hours = Math.floor((roundedMinutes % 1440) / 60);
  const minutes = roundedMinutes % 60;
  return [
    days ? `${days}d` : "",
    hours ? `${hours}h` : "",
    minutes ? `${minutes}m` : "",
  ].filter(Boolean).join(" ");
}

/**
 * The whole prepared-print line as one string, for a badge's `title` and its
 * accessible name.
 *
 * The card used to spend five lines and a nested box on this - a title span
 * plus four facts plus a Clear button - which is what made a prepared card
 * three times the height of an ordinary one. The design keeps ONE neutral badge
 * that says the file was prepared, with the full line in `title`, and moves the
 * clear action to the card menu where every other destructive action already
 * lives.
 *
 * The four slots are fixed and in this order, and a missing one renders its
 * placeholder rather than vanishing, so the line never reflows into a different
 * sentence when a payload is partly populated. The vocabulary is the same one
 * `PreparedPrintSummary` speaks on the asset page: the two must never describe
 * one payload in two different ways.
 */
export function preparedBadgeLine(prepared: PreparedPrint): string {
  const printer = nonEmptyString(prepared.printer);
  const slicer = nonEmptyString(prepared.slicer);
  const nozzle = prepared.nozzle_mm;
  return [
    printer ? `Prepared for ${printer}` : "Prepared print",
    !slicer || slicer === UNKNOWN_SLICER ? "Unknown slicer" : slicer,
    nonEmptyString(prepared.material) ?? "Unknown material",
    typeof nozzle === "number" && Number.isFinite(nozzle) ? `${nozzle} mm` : "Unknown nozzle",
    formatPreparedDuration(prepared.estimated_seconds) ?? "Unknown time",
  ].join(" · ");
}
