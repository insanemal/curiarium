// The bundle queue's sentences that are not markup: what an empty queue says,
// what a shape would import, what the queue says while a scan registers an
// extraction, and the words each door wears. Pure and React-free, so a sentence
// can be unit-tested without mounting anything and two doors cannot word the
// same state differently.

import type { BundleDetectItem, BundleMatch } from "../../lib/api/bundles";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import { canOfferEnrich, canOfferRecheck, countLabel, rowBucket } from "./bundleRows";
import { formatReviewCount } from "./useReviewCounts";

/** Why a report with rows shows none of them. A project outranks a dismissal,
 *  exactly as `rowBucket` says, so a queue of one kind is never confused with a
 *  queue of the other. */
export type HiddenReason = "created" | "dismissed" | "mixed";

export function hiddenReason(rows: BundleDetectItem[]): HiddenReason {
  if (rows.every(row => rowBucket(row) === "created")) return "created";
  if (rows.every(row => rowBucket(row) === "dismissed")) return "dismissed";
  return "mixed";
}

/** What an empty queue says when the rows exist but are hidden. The mixed state
 *  is not either named one: folding it into one of them would make that branch
 *  lie, so it names both. */
export const HIDDEN_COPY: Record<HiddenReason, string> = {
  created: "Every detected bundle has a project.",
  dismissed: "Every detected bundle is dismissed.",
  mixed: "Every detected bundle is dismissed or already has a project.",
};

/** The instruction that names the way out; the mixed state names none, so it
 *  shows both toggles instead. */
export const HIDDEN_HINT: Partial<Record<HiddenReason, string>> = {
  created: "Turn on Show created to see them.",
  dismissed: "Turn on Show dismissed to see them.",
};

/** What the queue says while the scan is still registering an extraction. */
export function settlingLine(results: ArchiveExtractResult[]): string {
  const label = results.length === 1 ? results[0].path : `${results.length} archives`;
  return `Extracting ${label} - waiting for the library scan to register the files. This queue updates itself.`;
}

/** The sentence a settle that ran out of patience leaves behind. It names the one
 *  action that clears it, so acting on the advice also dismisses the notice. */
export const SETTLE_TIMEOUT_LINE =
  "The library scan is taking longer than expected. Refresh the queue when it finishes.";

/** The counts one offered shape would import, said with the one count formatter
 *  so an unknown number is the en dash rather than a plausible-looking zero. */
export function shapeCountsLine(match: BundleMatch): string {
  return [
    `${formatReviewCount(match.model_count)} models`,
    `${formatReviewCount(match.image_count)} images`,
    `${formatReviewCount(match.text_count)} texts`,
    `${formatReviewCount(match.other_count)} other`,
  ].join(", ");
}

/** The detail pane's one enrichment door: a row with a gap gets the first pass,
 *  and a row the page already answered can only be re-checked. Returns null when
 *  neither applies, so the button is not rendered at all. */
export function enrichActionLabel(row: BundleDetectItem): string | null {
  if (canOfferEnrich(row)) return "Enrich from source page";
  if (canOfferRecheck(row)) return "Re-check source page";
  return null;
}

/** The truncated report's line. The report's own counts, never the filtered
 *  view: the shortfall it names is the server's `limit`, and the filter chips are
 *  the operator's choice, already said by the summary beside the list. */
export function truncationLine(shown: number, offered: number, withheld: number): string {
  return `Showing ${shown} of ${offered} \u2014 ${withheld} bundles are not in this list.`;
}

/** The stale-dismissal notice: how many remembered dismissals no longer match a
 *  bundle on disk. */
export function staleDismissalsLine(count: number): string {
  return `${countLabel(count, "dismissal", "dismissals")} no longer match a bundle on disk.`;
}

/** The bulk bar's live count, so the operator hears a selection change once. */
export function selectionCountLine(count: number): string {
  if (count === 0) return "No bundles selected";
  return `${countLabel(count, "bundle", "bundles")} selected`;
}

/** The list and the badge both read the same "Showing X of Y" line. */
export function showingLine(shown: number, visible: number): string {
  return `Showing ${shown} of ${visible}`;
}

/** The detail pane's create door, said as the OUTCOME rather than as the
 *  subsystem: the operator is about to make a project out of this row's match. */
export const CREATE_TRIGGER_LABEL = "Create project from this match";
