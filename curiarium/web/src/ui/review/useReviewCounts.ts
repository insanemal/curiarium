import React from "react";

import type { AssetCounts } from "../../lib/api/assets";
import type { BundleReport } from "../../lib/api/bundles";
import type { TrashList } from "../../lib/api/trash";
import type { VocabularyList } from "../../lib/api/vocabulary";
import type { ReviewQueueKey } from "../../lib/route";
import { formatCount } from "../primitives/unknown";
import { needsDecision } from "./bundleRows";
import type { BundleDetectState } from "./useBundleDetect";
import type { MountImportState } from "./useMountImport";

/** Closed on purpose: every queue the REVIEW group renders has a key here.
 *  `placement` (Projects to move) and `adoptions` (Files not in their project)
 *  were APPENDED after `vocabulary`: both are fetch-on-entry reads, so their
 *  count is `null` until the queue has been opened - never a fabricated zero. */
export type ReviewCounts = {
  bundles: number | null;
  imports: number | null;
  missing: number | null;
  trash: number | null;
  operations: number | null;
  vocabulary: number | null;
  placement: number | null;
  adoptions: number | null;
};

/**
 * How many bundles still need a decision: undismissed and not already a
 * project. Blocked rows count - they still need someone to decide - and an
 * unknown or untrustworthy report is `null`, which renders as a dash. A zero
 * here must always mean a genuinely empty queue.
 */
export function bundleBadgeCount(report: BundleReport | null): number | null {
  if (report === null) return null;
  // A truncated walk may have withheld a row, so a row count would be a
  // plausible-looking undercount. The Trash precedent is the same
  // `–`-until-known rule.
  if (report.truncated) return null;
  // The list's own predicate, on the list's own array: at the default toggles
  // the badge and the rows cannot drift.
  return report.bundles.filter(needsDecision).length;
}

/**
 * How many imports are running: `1` or `0` once a fetch has succeeded, `null`
 * before that. This is the one place the ticket decides what an unknown means,
 * and it cannot be read off the newest row alone: `status === null` covers both
 * "the first fetch failed" and "the ledger holds no mount import", so `loaded`
 * decides. `status.running` is the derived rule the poll uses too, so the badge
 * and the poll cannot disagree about what a walk in flight is.
 */
export function importsBadgeCount(state: MountImportState): number | null {
  if (!state.loaded) return null;
  return state.status !== null && state.status.running ? 1 : 0;
}

/**
 * How many files the last scan flagged as missing. This costs no request: App
 * already fetches `/assets/counts` for the sidebar, so the badge and the queue
 * header read the same one number. `null` means that counts fetch has not
 * succeeded - it renders as a dash, never `0`.
 */
export function missingBadgeCount(assetCounts: AssetCounts | null): number | null {
  if (assetCounts === null) return null;
  return assetCounts.missing;
}

/**
 * How many entries sit in the trash: `null` until a read has succeeded, then the
 * entry count. `GET /trash` sizes every entry with a recursive walk, so the
 * count is only known once the queue has been opened - it is never painted at
 * app load and never polled.
 */
export function trashBadgeCount(trash: TrashList | null): number | null {
  // `null` is "no read has succeeded yet". Until App passes a listing in, a call
  // can still arrive with nothing at all, which must read as unknown too - never
  // as a zero that claims an empty trash.
  if (trash == null) return null;
  return trash.entries.length;
}

/**
 * How many vocabulary names await a decision: `null` until the queue has been
 * opened once, then the server's own suggested count. The queue is a
 * fetch-on-entry read, so the badge is a dash before that - never a zero.
 */
export function vocabularyBadgeCount(list: VocabularyList | null): number | null {
  if (list === null) return null;
  return list.counts.suggested;
}

/** `null` is "not known yet", never zero. */
export function formatReviewCount(count: number | null): string {
  return formatCount(count);
}

/** The number a tab's pill prints. Every queue but one counts decisions;
 *  Operations counts work in flight, so its pill carries the unit and cannot
 *  be read as a fifth decision count. `null` stays the bare en dash. */
export function tabCountText(key: ReviewQueueKey, count: number | null): string {
  if (key !== "operations") return formatReviewCount(count);
  if (count === null) return formatReviewCount(null);
  return `${formatReviewCount(count)} in flight`;
}

/**
 * The one wording a count uses in a nav label, a tooltip and a queue header, so
 * the badge and the queue cannot describe the same number two ways. Capitalised
 * because every caller starts a sentence with it.
 *
 * `plural` exists for a noun that is a phrase: "project to move" pluralises its
 * HEAD ("projects to move"), which appending an "s" to the tail cannot do. It
 * defaults to `${noun}s`, so the one-word nouns need not spell it.
 */
export function countAwaitingText(
  count: number | null,
  noun: string,
  plural: string = `${noun}s`,
): string {
  if (count === null) return "Count unavailable";
  return `${count} ${count === 1 ? noun : plural} awaiting a decision`;
}

/**
 * What one count means in words, for both the nav row and the queue header.
 * Bundles count decisions; imports count a boolean (running or not), so their
 * zero states the fact instead of counting anything.
 */
export function describeQueueCount(key: ReviewQueueKey, count: number | null): string {
  if (key === "bundles") return countAwaitingText(count, "bundle");
  if (key === "missing") return countAwaitingText(count, "missing file");
  if (key === "vocabulary") return countAwaitingText(count, "name");
  // Projects to move counts decisions outstanding and speaks move: the queue's
  // own verb, never the filing one.
  if (key === "placement") {
    return countAwaitingText(count, "project to move", "projects to move");
  }
  // Files not in their project counts the files an adopt would add; `file` is
  // a NOUN here.
  if (key === "adoptions") return countAwaitingText(count, "file to adopt", "files to adopt");
  // A trashed entry does not await a decision, so the "awaiting a decision"
  // wording would lie, and "The trash is empty" would lie again when a purge
  // just failed and left rows behind. State the count instead.
  if (key === "trash") {
    if (count === null) return "Count unavailable";
    if (count === 0) return "No entries in the trash";
    if (count === 1) return "1 entry in the trash";
    return `${count} entries in the trash`;
  }
  // Operations counts work in flight, not decisions: nothing is awaiting a
  // decision here, so the zero states the fact instead of counting anything.
  if (key === "operations") {
    if (count === null) return "Count unavailable";
    if (count === 0) return "No operation in flight";
    if (count === 1) return "1 operation in flight";
    return `${count} operations in flight`;
  }
  if (count === null) return "Count unavailable";
  if (count === 0) return "No import currently running";
  if (count === 1) return "1 import running";
  return `${count} imports running`;
}

/**
 * The nav's eight counts, from independent sources. `trash` and `operations` are
 * required because those two queues close the set: a caller that has not opened
 * one yet passes `null`, which renders as a dash rather than a fake zero. Both
 * are fetch-on-entry (`GET /trash` walks every entry; `GET /operations` is a
 * ledger read), so the app must not pay either read on load - the badge is a
 * dash until the queue has been opened once, the same `–`-until-known rule the
 * trash badge documents.
 *
 * `placement` and `adoptions` are the two appended queues and default to `null`
 * so a call site that predates them still compiles: the returned object always
 * carries all eight keys, and the two defaulted ones read as a dash, never a
 * zero, until the caller passes what the queue read.
 */
export function useReviewCounts(
  bundle: BundleDetectState,
  imports: MountImportState,
  assetCounts: AssetCounts | null,
  trash: TrashList | null,
  operations: number | null,
  vocabulary: VocabularyList | null,
  placement: number | null = null,
  adoptions: number | null = null,
): ReviewCounts {
  const bundles = React.useMemo(() => bundleBadgeCount(bundle.report), [bundle.report]);
  const importsCount = importsBadgeCount(imports);
  const missing = React.useMemo(() => missingBadgeCount(assetCounts), [assetCounts]);
  // The list object is fresh per fetch, so the entry count is memoised on it and
  // the outer memo still sees only a primitive.
  const trashCount = React.useMemo(() => trashBadgeCount(trash), [trash]);
  const vocabularyCount = React.useMemo(() => vocabularyBadgeCount(vocabulary), [vocabulary]);
  // A fresh object on every render would churn the nav even when no count
  // changed, so memoise the shape on the primitives.
  return React.useMemo(
    () => ({
      bundles,
      imports: importsCount,
      missing,
      trash: trashCount,
      operations,
      vocabulary: vocabularyCount,
      placement,
      adoptions,
    }),
    [
      bundles,
      importsCount,
      missing,
      trashCount,
      operations,
      vocabularyCount,
      placement,
      adoptions,
    ],
  );
}
