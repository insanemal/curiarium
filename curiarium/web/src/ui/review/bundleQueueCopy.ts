// The bundle queue's sentences that are not markup: what an empty queue says,
// what a shape would import, what the queue says while a scan registers an
// extraction, and the words each door wears. Pure and React-free, so a sentence
// can be unit-tested without mounting anything and two doors cannot word the
// same state differently.

import type { BundleDetectItem, BundleMatch } from "../../lib/api/bundles";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import {
  canOfferEnrich,
  canOfferRecheck,
  countLabel,
  createdProjectLine,
} from "./bundleRows";
import { rowState, type RowState } from "./bundleSegments";
import { formatClock } from "./ReviewQueueView";
import { formatReviewCount } from "./useReviewCounts";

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

/** The screen's one detection sentence: when the walk ran and what it found, in
 *  the row-state vocabulary the segments use. The counts are the caller's
 *  `summaryFromRows` answer, so this line and the filter bar can never describe
 *  the same report two ways. Without a timestamp the sentence starts at the
 *  found count - there is no clock to claim. */
export function detectedLine(args: {
  at: number | null;
  found: number;
  awaiting: number;
  projects: number;
  dismissed: number;
}): string {
  const body = `${args.found} found: ${args.awaiting} awaiting, ${args.projects} already projects, ${args.dismissed} dismissed`;
  if (args.at === null) return body;
  return `Detected ${formatClock(args.at)} \u00b7 ${body}`;
}

/** How much of the list the DOM is holding. This counts the ROWS THE VIRTUALISER
 *  PAINTED, not a filtered total: the segments own which rows exist, and this
 *  only says the DOM is a window over them. It deliberately contains neither
 *  "Showing" nor "of N shown" - the retired sentence that made the painted count
 *  read as a total. */
export function rowsLine(rendered: number, total: number): string {
  if (rendered >= total) return countLabel(total, "row", "rows");
  return `${rendered} of ${total} rows \u00b7 scroll for more`;
}

/** The one door each row state offers, or null for the two states that offer
 *  none. The segment bar and the row's primary button read the same map, so a
 *  state cannot be named one door in the filter and another beside the row. */
export const PRIMARY_LABELS: Record<RowState, string | null> = {
  ready: "Create project",
  "extract-first": "Extract and create project",
  "not-scanned": "Scan this folder",
  "already-project": null,
  dismissed: null,
};

/** The state's door, with the row's file count when it has one. A zero or an
 *  unknown count adds nothing: the label then says only what pressing it does. */
export function primaryLabelFor(state: RowState, files?: number | null): string | null {
  const label = PRIMARY_LABELS[state];
  if (label === null) return null;
  if (typeof files === "number" && files > 0) {
    return `${label} \u00b7 ${countLabel(files, "file", "files")}`;
  }
  return label;
}

/** The one sentence that stands where a row with no primary door would have had
 *  one. An already-project row says which project it is (the same sentence the
 *  detail pane speaks); a dismissed row says what dismiss did and how to undo
 *  it. The three actionable states return null, because their door is the
 *  sentence and the caller renders nothing else. */
export function stateSentence(row: BundleDetectItem): string | null {
  const state = rowState(row);
  if (state === "already-project") {
    return createdProjectLine(row) ?? "This bundle already belongs to a project.";
  }
  if (state === "dismissed") {
    return "This bundle is dismissed. Undo dismiss puts it back in the queue.";
  }
  return null;
}

/** The scope-level banner a never-measured scope MUST show (Mf-nogz). Rendering
 *  an empty list here would say "no projects", which the cache cannot know. */
export const NEVER_MEASURED_LINE =
  "This scope has not been measured yet. A Curator pass is pending; the queue fills in as it runs.";

/** The pass's honest coverage sentence, with the four buckets and the in-flight
 *  qualifier the server already wrote. `message` is the server's own wording, so
 *  two formatters cannot disagree. */
export function coverageLine(coverage?: {
  message?: string;
  in_flight?: boolean;
  opened?: number;
  archives_total?: number;
  not_yet_visited?: number;
  unpeekable?: number;
}): string | null {
  if (!coverage) return null;
  if (coverage.message) return coverage.message;
  if (typeof coverage.opened !== "number" || typeof coverage.archives_total !== "number") return null;
  return `${coverage.opened} of ${coverage.archives_total} archive(s) peeked`;
}

/** One row's freshness, in the words a reviewer needs: a stale row shows the
 *  cached answer MARKED stale, never silently as the current truth. */
export function freshnessLine(row: BundleDetectItem): string | null {
  switch (row.freshness) {
    case "stale-fingerprint":
      return "This row changed on disk since it was measured.";
    case "stale-reader":
      return "A document reader changed; this row's archives will be peeked again.";
    case "stale-curator":
      return "A decision rule changed; this row will be re-decided.";
    case "stale-rules":
      return "The rule tables changed; this row will be re-decided.";
    case "stale-vocab":
      return "The catalogue vocabulary changed; this row will be re-decided.";
    case "stale-options":
      return "The measurement budget changed; this row will be re-measured.";
    case "never-measured":
      return "This row has not been measured yet.";
    default:
      return null;
  }
}

/** The moment a decision flipped is the moment a person wants to look. */
export function changedSinceLastPassLine(row: BundleDetectItem): string | null {
  if (!row.changed_since_last_pass) return null;
  return "This decision changed since the last pass.";
}
