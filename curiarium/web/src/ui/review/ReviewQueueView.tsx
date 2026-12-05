import type { ReactNode, RefObject } from "react";

import PageHeader from "../primitives/PageHeader";
import { formatReviewCount } from "./useReviewCounts";

type Props = {
  title: string;
  explanation: string;
  /**
   * The queue's own number: decisions for bundles, `0` or `1` for imports (`1`
   * while a run walks), flagged rows for missing files, entries for trash.
   * `null` = not known yet, rendered as a dash.
   */
  count: number | null;
  /** Suffix inside the count pill, e.g. "awaiting" -> "33 awaiting". */
  countSuffix?: string;
  /** What the count means in words, e.g. "3 bundles awaiting a decision". */
  countTitle: string;
  /**
   * The count is being computed right now, so there is no number yet. The pill
   * says "counting…" instead of printing a zero it does not have; the en dash
   * stays reserved for a count that cannot be known.
   */
  countPending?: boolean;
  /** `null` until the first successful fetch. */
  lastRefreshedAt?: number | null;
  /**
   * Overrides the "Last refreshed" line for a queue that cannot observe when its
   * list settled (the missing queue's rows belong to `AssetGrid`). A string is
   * rendered verbatim; `null` renders no line at all. `undefined` keeps the
   * `lastRefreshedAt` behaviour.
   */
  lastRefreshedLabel?: string | null;
  /** Omitted by a queue that polls instead of offering a refresh. */
  onRefresh?: () => void;
  /** Queue-specific controls rendered in the PageHeader actions slot, beside
   *  the refresh button. Omitted by every queue that needs none. */
  actions?: ReactNode;
  refreshing?: boolean;
  /** The refresh button's idle label ("Detect again"). Its busy label is
   *  `Detecting…` when a custom label is given, and the historic
   *  `Refreshing…`/`Refresh` pair otherwise. */
  refreshLabel?: string;
  /** A queue-specific meta line, rendered before the refreshed stamp. */
  meta?: ReactNode;
  /** Notices that belong to the whole queue: truncation, stale dismissals. */
  notices?: ReactNode;
  /** Aggregate line under the explanation; `undefined` renders nothing. */
  summary?: string;
  /**
   * The queue's own landmark, for a caller that has to return focus to it -
   * an emptied queue renders no row, so the region is the only home left.
   * A plain ref prop, not `forwardRef`: this repo has no `forwardRef` and
   * React 18 does not pass `ref` through a function component.
   */
  rootRef?: RefObject<HTMLElement>;
  children: ReactNode;
};

/** Local wall-clock time for the header; the operator cares when, not a date. */
export function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * The "Last refreshed" line: `null` as the override means no line at all, a
 * string is that line verbatim, and an absent override falls back to the
 * timestamp.
 */
function refreshedText(
  at: number | null,
  override: string | null | undefined,
): string | null {
  if (override === null) return null;
  if (override !== undefined) return override;
  if (at === null) return "Not refreshed yet";
  return `Last refreshed ${formatClock(at)}`;
}

/**
 * The header shell every review queue reuses. Filters, bulk actions and the
 * rows themselves differ per queue, so they arrive through `children`; only
 * what every queue states identically lives in here.
 */
export default function ReviewQueueView({
  title,
  explanation,
  count,
  countSuffix,
  countTitle,
  countPending = false,
  lastRefreshedAt = null,
  lastRefreshedLabel,
  onRefresh,
  actions,
  refreshing = false,
  refreshLabel,
  meta,
  notices,
  summary,
  rootRef,
  children,
}: Props) {
  const refreshed = refreshedText(lastRefreshedAt, lastRefreshedLabel);
  // A running walk has no number yet, so the pill says "counting…" - the same
  // word the tab uses - rather than printing a zero. The en dash stays for a
  // count that cannot be known.
  let countWords: string;
  let countWordsTitle: string;
  if (countPending) {
    countWords = "counting…";
    countWordsTitle = "Counting…";
  } else {
    countWords = formatReviewCount(count);
    if (countSuffix !== undefined) countWords += ` ${countSuffix}`;
    countWordsTitle = countTitle;
  }
  const refreshWords =
    refreshLabel === undefined
      ? refreshing
        ? "Refreshing…"
        : "Refresh"
      : refreshing
        ? "Detecting…"
        : refreshLabel;
  const inMeta =
    meta === undefined && refreshed === null ? undefined : (
      <>
        {meta}
        {refreshed !== null && <span className="review-refreshed">{refreshed}</span>}
      </>
    );

  return (
    <section
      className="review-queue"
      aria-label={title}
      ref={rootRef}
      // Unconditional: a landmark is only a focus target if it accepts
      // programmatic focus, and `tabindex="-1"` keeps it out of the Tab cycle.
      tabIndex={-1}
    >
      {/* No crumbs: `App` renders the Review trail above the tabs, and the
          screen's own title row belongs under them. The three class names are
          the queue's own vocabulary and are selected by seven test files, so
          they stay on the slots they always described. */}
      <PageHeader
        title={title}
        count={
          <span className="review-queue-count" title={countWordsTitle}>
            {countWords}
          </span>
        }
        actions={
          onRefresh === undefined && actions === undefined ? undefined : (
            <>
              {onRefresh !== undefined && (
                <button
                  type="button"
                  className="review-refresh"
                  onClick={onRefresh}
                  disabled={refreshing}
                >
                  {refreshWords}
                </button>
              )}
              {actions}
            </>
          )
        }
        meta={inMeta}
      />
      <p className="review-explanation">{explanation}</p>
      {summary !== undefined && <p className="review-queue-summary">{summary}</p>}
      {notices}
      {children}
    </section>
  );
}
