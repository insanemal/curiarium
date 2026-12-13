// The bundle screen's arithmetic, kept out of the components: ONE total
// assignment of every report row to a row state, and the segments the filter
// bar prints. This module is the single authority that kills the
// "186 found" vs "Showing 33 of 33" pair, so every count is computed over
// `report.bundles` - the rows the list actually shows - and never over
// `report.counts`, whose totals describe the walk rather than these rows.

import type { BundleDetectItem } from "../../lib/api/bundles";
import { isArchiveKeyedRow, isArchiveOnly, refusedButOnDisk, rowStateChip } from "./bundleRows";

/** The five states a report row can be in, and the whole of its state: every
 *  row belongs to exactly one of these. */
export type RowState =
  | "ready"
  | "extract-first"
  | "not-scanned"
  | "already-project"
  | "dismissed";

/** The filter bar's segments. `awaiting` and `all` are aggregations: they are
 *  never the state of a single row, only a way to read several states at once. */
export type SegmentId =
  | "awaiting"
  | "ready"
  | "extract"
  | "not-scanned"
  | "projects"
  | "dismissed"
  | "all";

/**
 * The ONE state assignment every count and every row reads.
 *
 * It is a precedence, not a set of independent tests, because the report's
 * fields overlap on purpose: `blocked_reason` has four server values, and a
 * `refusedButOnDisk` row is simultaneously "awaiting a decision" and "already
 * a project" (its files are in a project, yet the queue shows it for work).
 * Naming the winner once is what makes the assignment TOTAL - every row gets
 * exactly one state - and what makes the counts ADDITIVE: the five state counts
 * sum to `rows.length`, and `awaiting` is exactly the three actionable states.
 *
 * The order is: a dismissal outranks everything (the operator put it away); a
 * project the row's files were NOT matched to by `refusedButOnDisk` was not
 * refused to a create, so it is settled; a ready row is ready; an archive-only
 * row offers extraction; an archive-keyed row the server did not call an archive
 * also offers extraction, because a file can never be "scanned" as a folder;
 * everything else has not been scanned.
 */
export function rowState(row: BundleDetectItem): RowState {
  if (row.dismissed) return "dismissed";
  if (row.existing_project_id && !refusedButOnDisk(row)) return "already-project";
  if (row.status === "ready") return "ready";
  if (isArchiveOnly(row)) return "extract-first";
  if (isArchiveKeyedRow(row)) return "extract-first";
  return "not-scanned";
}

/** The filter bar's segments, in the mockup's order. */
export const SEGMENTS: readonly { id: SegmentId; label: string }[] = [
  { id: "awaiting", label: "Awaiting" },
  { id: "ready", label: "Ready" },
  { id: "extract", label: "Extract first" },
  { id: "not-scanned", label: "Not scanned" },
  { id: "projects", label: "Already projects" },
  { id: "dismissed", label: "Dismissed" },
  { id: "all", label: "All" },
];

/** The state's words, used wherever a state is spoken without a segment. */
export const STATE_LABELS: Record<RowState, string> = {
  ready: "Ready",
  "extract-first": "Extract first",
  "not-scanned": "Not scanned",
  "already-project": "Already a project",
  dismissed: "Dismissed",
};

/** One row's Status words, spelled the same way on every surface that speaks
 *  them: the cells' badge, the inspector's badge and the row's one tooltip.
 *
 *  The chip's short word is canonical because the Status cell is 96px at
 *  390/768 and 106px above that, while `Already a project` wants 109px - the
 *  long phrase would clip inside the cell and, at >=1024, grow the `fit` column
 *  by 23px at the `auto` Contents column's expense, which has 10.81px of slack
 *  at 1440. So `visible` is what both badges print, and the state's own word
 *  rides on `statePhrase`: the panel badge's `title` plus an `sr-only` sibling,
 *  and the row title's parenthetical (`rowStatusLine`). */
export type RowStatusWords = {
  /** The word the Status cell and the panel badge both print. */
  visible: string;
  /** The state's own word, when it says more than `visible` does. */
  statePhrase: string | null;
  /** The sentence `visible` abbreviates, for a hover `title`. */
  title: string | null;
};

export function rowStatusWords(row: BundleDetectItem): RowStatusWords {
  if (rowState(row) !== "already-project") {
    return { visible: STATE_LABELS[rowState(row)], statePhrase: null, title: null };
  }
  const chip = rowStateChip(row);
  return {
    visible: chip.label,
    statePhrase: STATE_LABELS["already-project"],
    title: chip.title,
  };
}

/** The row's status clause inside its one tooltip/accessible label: the visible
 *  word, with the state's own word in parentheses when the two differ. */
export function rowStatusLine(row: BundleDetectItem): string {
  const words = rowStatusWords(row);
  return words.statePhrase ? `${words.visible} (${words.statePhrase})` : words.visible;
}

/** The single-state segment a row belongs to. Never `awaiting` or `all`, which
 *  are the two aggregations rather than row states. */
export function segmentOf(row: BundleDetectItem): SegmentId {
  switch (rowState(row)) {
    case "ready":
      return "ready";
    case "extract-first":
      return "extract";
    case "not-scanned":
      return "not-scanned";
    case "already-project":
      return "projects";
    case "dismissed":
      return "dismissed";
  }
}

/** How many rows each segment holds. `all` is the ARRAY's length, not
 *  `counts.total`: the report's total excludes dismissed rows (the wire does not
 *  carry them unless asked) while `report.bundles` includes every row the list
 *  shows. `awaiting` is the three actionable states, so it is the number the tab
 *  badge prints. */
export function segmentCounts(
  rows: readonly BundleDetectItem[],
): Record<SegmentId, number> {
  const counts: Record<SegmentId, number> = {
    awaiting: 0,
    ready: 0,
    extract: 0,
    "not-scanned": 0,
    projects: 0,
    dismissed: 0,
    all: rows.length,
  };
  for (const row of rows) counts[segmentOf(row)] += 1;
  counts.awaiting = counts.ready + counts.extract + counts["not-scanned"];
  return counts;
}

/** The rows a segment shows. `all` is the report's own order; `awaiting` is the
 *  three actionable states in that same queue order; every other segment is its
 *  single mapped state. */
export function rowsInSegment(
  rows: readonly BundleDetectItem[],
  segment: SegmentId,
): BundleDetectItem[] {
  if (segment === "all") return [...rows];
  if (segment === "awaiting") {
    return rows.filter(row => {
      const state = rowState(row);
      return state === "ready" || state === "extract-first" || state === "not-scanned";
    });
  }
  return rows.filter(row => segmentOf(row) === segment);
}

/** The confidence filter beside the segments. `any` is the default and the way
 *  back from a chosen band; the three bands are the detector's own vocabulary. */
export type ConfidenceFilter = "any" | "high" | "medium" | "low";

/** Whether a row survives the confidence select. `any` keeps every row, and a
 *  value the client has never heard of reads as the lowest band - the same
 *  fallback `confidenceWord`/`confidenceLabel` make, so the filter and the
 *  word beside the bars cannot disagree. */
export function matchesConfidence(
  row: BundleDetectItem,
  filter: ConfidenceFilter,
): boolean {
  if (filter === "any") return true;
  if (filter === "low") return row.confidence !== "high" && row.confidence !== "medium";
  return row.confidence === filter;
}

/** Whether a row matches the free-text filter. Case-insensitive and trimmed;
 *  an empty query matches everything. The title, the suggested name and the
 *  path are searched, because the path is no longer a column of its own and
 *  the only way to find a row by folder now is this field. */
export function matchesQuery(row: BundleDetectItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return [row.title, row.name_suggestion, row.rel_path].some(value =>
    (value ?? "").toLowerCase().includes(needle),
  );
}

/** The screen's headline numbers, all derived from the same rows as the
 *  segments so the summary and the filter bar cannot disagree. */
export function summaryFromRows(
  rows: readonly BundleDetectItem[],
): { found: number; awaiting: number; projects: number; dismissed: number } {
  const counts = segmentCounts(rows);
  return {
    found: rows.length,
    awaiting: counts.awaiting,
    projects: counts.projects,
    dismissed: counts.dismissed,
  };
}
