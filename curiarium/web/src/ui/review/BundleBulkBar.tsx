// The bundle queue's selection bar: what the selected rows can be sent to.
//
// The bar is where the queue's ONE-kind-of-write rule shows: every button here
// either hands the selection to a door that already exists elsewhere (the
// extract dialog, the enrich pass, the dismiss toggle) or clears it. There is no
// bulk create - a project is made one row at a time, through the operation
// surface in the inspector.
//
// It renders NOTHING until there is something to act on: a bar of permanently
// disabled "(0)" buttons advertises a capability the screen does not have.

import React from "react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import { bulkEnrichTitle, enrichSelectionLabel } from "./bundleRows";

// The enrich door's look, kept for the one control that stays raw markup (see
// its own comment below): the primitive would have to fold its reason into a
// `title`, which is exactly what that door must not do.
const SECONDARY_BUTTON =
  "text-xs px-2.5 py-1.5 rounded-md border border-panel-strong disabled:opacity-60";

type Props = {
  /** The write gate: a viewer gets no bar at all. */
  canContribute: boolean;
  /** The rows the bulk doors would send. */
  selected: BundleDetectItem[];
  extractableCount: number;
  enrichableCount: number;
  /** Why nothing in the selection can be enriched, in the rows' own words. */
  enrichNoneLine: string | null;
  /** A write already owns the queue. */
  actionsLocked: boolean;
  onClearSelection: () => void;
  onExtract: () => void;
  onEnrich: () => void;
  onDismiss: () => void;
  /** The selection count, spoken once per change. */
  selectionCount: string;
};

export default function BundleBulkBar({
  canContribute,
  selected,
  extractableCount,
  enrichableCount,
  enrichNoneLine,
  actionsLocked,
  onClearSelection,
  onExtract,
  onEnrich,
  onDismiss,
  selectionCount,
}: Props): React.ReactElement | null {
  // Selection and the bulk bar exist only to feed a write, and an empty
  // selection has nothing to feed, so neither is rendered rather than shipped
  // as a row of dead controls.
  if (!canContribute || selected.length === 0) return null;

  // Why the extract door cannot act, or null when it can. `actionsLocked`
  // outranks the selection because it is the one the operator cannot fix here.
  const extractReason = actionsLocked
    ? "Another write is in progress"
    : extractableCount === 0
      ? "None of the selected rows is an archive"
      : null;
  // The dismiss door's one refusal is the run's write lock: a selection is
  // already made, so "nothing selected" cannot be its reason.
  const dismissReason = actionsLocked ? "Another write is in progress" : null;
  const dismissLabel = `Dismiss selected (${selected.length})`;

  return (
    <div className="review-bulk" role="group" aria-label="Bundle actions">
      <Button size="sm" {...disabledWithReason(extractReason)} onClick={onExtract}>
        {`Extract selected archives (${extractableCount})`}
      </Button>
      {/* Deliberately still raw markup, and the one place a button class
          survives here: `BundleReviewView.test.tsx` pins that a disabled enrich
          door carries NO `title`, because its reason is rendered as adjacent
          text (`data-bundle-enrich-none-reason`) and the only honest per-row
          sentence may be absent. `Button`'s disabled branch would force that
          sentence into a `title` and would make "Select at least one row to
          enrich" a lie whenever rows ARE selected but none of them can be
          enriched. */}
      <button
        type="button"
        className={SECONDARY_BUTTON}
        data-bundle-enrich-selected="true"
        title={bulkEnrichTitle(enrichableCount, selected.length)}
        disabled={actionsLocked || enrichableCount === 0}
        onClick={onEnrich}
      >
        {enrichSelectionLabel(enrichableCount, selected.length)}
      </button>
      {/* Primary while it can act, secondary-with-reason while it cannot: a
          disabled primary is not allowed (§6.1), and this is the loudest control
          on the bar, so it must never be the one that cannot be pressed. */}
      {dismissReason === null ? (
        <Button size="sm" variant="primary" onClick={onDismiss}>
          {dismissLabel}
        </Button>
      ) : (
        <Button size="sm" disabled reason={dismissReason} onClick={onDismiss}>
          {dismissLabel}
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={onClearSelection}>
        Clear selection
      </Button>
      <span className="review-selection" aria-live="polite">
        {selectionCount}
      </span>
      {enrichableCount === 0 && enrichNoneLine !== null && (
        // A disabled control's title is not reliably surfaced as a tooltip, and
        // the control is not focusable, so the same sentence is rendered as
        // text. Last in the row, with a line of its own. Deliberately NOT a live
        // region: the bar already speaks the count through `.review-selection`.
        <span className="review-detail-reason basis-full" data-bundle-enrich-none-reason="true">
          {enrichNoneLine}
        </span>
      )}
    </div>
  );
}
