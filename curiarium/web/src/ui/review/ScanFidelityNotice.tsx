import React from "react";

import type { BundleReport } from "../../lib/api/bundles";
import { countLabel } from "./bundleRows";
import {
  refusedCount,
  refusedLine,
  ruleSetLine,
  ruleSetStamp,
  showsScanFidelity,
} from "./scanFidelity";
import { formatReviewCount } from "./useReviewCounts";

/** The meta line's link: how many paths the walk refused to offer. `–` stands
 *  where a cut-short walk cannot prove the count. */
export function refusedLinkLabel(report: BundleReport): string {
  const count = refusedCount(report);
  if (count === null) return `${formatReviewCount(null)} paths not considered`;
  return `${countLabel(count, "path", "paths")} not considered`;
}

/**
 * The scan-fidelity notice's BODY: how many paths the walk refused to offer, and
 * the rule set that decided it.
 *
 * A disclosure body, not an always-visible card: the meta line's link expands
 * it, and it renders only while that link is open. Module-level default export
 * on purpose: a parent re-render must not remount this component, and there is
 * no state inside it to lose.
 */
export default function ScanFidelityNotice({
  report,
  open,
}: {
  report: BundleReport;
  open: boolean;
}): React.ReactElement | null {
  // No element at all, not an empty shell: there is nothing to hold while the
  // disclosure is shut or the report has nothing to say.
  //
  // Deliberately no truncation paragraph of its own: `truncated` makes
  // `showsDuplicateReport` true by construction, so the duplicate body is always
  // present above this one whenever a walk was cut short, and it already says
  // so. A second copy would be one claim in two places, free to drift.
  if (!open || !showsScanFidelity(report)) return null;

  const count = refusedCount(report);
  const stamp = ruleSetStamp(report);
  const line = ruleSetLine(report.rule_set);

  // No control of any kind: the notice is a reading aid, and nothing it says
  // acts on a path. The full 64-character stamp must stay reachable by keyboard,
  // touch and screen reader, which is why it rides in a `title` and an
  // `sr-only` span instead of being truncated out of the visible line.
  return (
    <div className="review-panel" data-scan-fidelity="">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium">{refusedLine(count)}</span>
        <span className="text-[11px] opacity-70" title={stamp ?? undefined}>
          {line}
          {stamp !== null && <span className="sr-only">{` Full stamp ${stamp}`}</span>}
        </span>
      </div>
    </div>
  );
}
