// The bundle queue's chrome above the list: the filter chips, the two reveal
// toggles, the selection controls, and the bulk actions.
//
// The bar is where the queue's ONE-kind-of-write rule shows: every button here
// either SELECTS rows or hands them to a door that already exists elsewhere
// (the extract dialog, the enrich pass, the dismiss toggle). There is no bulk
// create - a project is made one row at a time, through the operation surface in
// the detail pane, so the operator always reads the review of what will be
// written.

import React from "react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import Button from "../primitives/Button";
import Checkbox from "../primitives/Checkbox";
import { disabledWithReason } from "../primitives/disabled";
import { BUNDLE_FILTERS, bulkEnrichTitle, enrichSelectionLabel, type BundleFilter } from "./bundleRows";
import { showingLine } from "./bundleQueueCopy";

// The enrich door's look, kept for the one control that stays raw markup (see
// its own comment below): the primitive would have to fold its reason into a
// `title`, which is exactly what that door must not do.
const SECONDARY_BUTTON =
  "text-xs px-2.5 py-1.5 rounded-md border border-panel-strong disabled:opacity-60";

/** One reveal toggle. Its label is its accessible name, so the operator and a
 *  test read the same words. */
export function visibilityToggle(
  label: string,
  checked: boolean,
  setChecked: (value: boolean) => void,
): React.ReactElement {
  return (
    <Checkbox
      label={label}
      checked={checked}
      onChange={event => setChecked(event.target.checked)}
    />
  );
}

type Props = {
  filter: BundleFilter;
  onFilter: (filter: BundleFilter) => void;
  showDismissed: boolean;
  showCreated: boolean;
  onShowDismissed: (value: boolean) => void;
  onShowCreated: (value: boolean) => void;
  /** The rows the chips left on screen, and the rows the toggles left. */
  shown: number;
  visible: number;
  /** The write gate: a viewer gets the chips and the toggles and no bulk write. */
  canContribute: boolean;
  /** The rows the bulk doors would send. */
  selected: BundleDetectItem[];
  extractableCount: number;
  enrichableCount: number;
  /** Why nothing in the selection can be enriched, in the rows' own words. */
  enrichNoneLine: string | null;
  /** A write already owns the queue. */
  actionsLocked: boolean;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onExtract: () => void;
  onEnrich: () => void;
  onDismiss: () => void;
  /** The selection count, spoken once per change. */
  selectionCount: string;
};

export default function BundleBulkBar({
  filter,
  onFilter,
  showDismissed,
  showCreated,
  onShowDismissed,
  onShowCreated,
  shown,
  visible,
  canContribute,
  selected,
  extractableCount,
  enrichableCount,
  enrichNoneLine,
  actionsLocked,
  onSelectAll,
  onClearSelection,
  onExtract,
  onEnrich,
  onDismiss,
  selectionCount,
}: Props): React.ReactElement {
  // Why the dismiss door cannot act, or null when it can. "Nothing selected"
  // outranks the busy state because it is the one the operator can fix.
  const dismissReason =
    selected.length === 0
      ? "Select at least one row to dismiss"
      : actionsLocked
        ? "Another write is in progress"
        : null;
  // Rendered by BOTH arms below, so the actable and the disabled door cannot
  // drift apart.
  const dismissLabel = `Dismiss selected (${selected.length})`;

  return (
    <>
      <div className="review-toolbar">
        {BUNDLE_FILTERS.map(tab => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={filter === tab.id}
            className={filter === tab.id ? "review-filter is-active" : "review-filter"}
            onClick={() => onFilter(tab.id)}
          >
            {tab.label}
          </button>
        ))}
        {visibilityToggle("Show dismissed", showDismissed, onShowDismissed)}
        {visibilityToggle("Show created", showCreated, onShowCreated)}
        {canContribute && (
          <>
            <button type="button" className="review-filter" onClick={onSelectAll}>
              Select all shown
            </button>
            <button
              type="button"
              className="review-filter"
              disabled={selected.length === 0}
              onClick={onClearSelection}
            >
              Clear selection
            </button>
          </>
        )}
        <span className="review-summary">{showingLine(shown, visible)}</span>
      </div>
      {/* Selection and the bulk bar exist only to feed a write, so a read-only
          view gets neither rather than disabled buttons that advertise a
          capability the operator does not have. */}
      {canContribute && (
        <div className="review-bulk" role="group" aria-label="Bundle actions">
          <Button
            size="sm"
            {...disabledWithReason(
              actionsLocked
                ? "Another write is in progress"
                : extractableCount === 0
                  ? "Select at least one row to extract"
                  : null,
            )}
            onClick={onExtract}
          >
            {`Extract selected archives (${extractableCount})`}
          </Button>
          {/* Deliberately still raw markup, and the one place a button class
              survives here: `BundleReviewView.test.tsx` pins (three times) that
              a disabled enrich door carries NO `title`, because its reason is
              rendered as adjacent text (`data-bundle-enrich-none-reason`) and
              the only honest per-row sentence may be absent. `Button`'s disabled
              branch would force that sentence into a `title` and would make
              "Select at least one row to enrich" a lie whenever rows ARE
              selected but none of them can be enriched. Phase 3e owns this
              door. */}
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
              disabled primary is not allowed (§6.1), and this is the loudest
              control on the bar, so it must never be the one that cannot be
              pressed. */}
          {dismissReason === null ? (
            <Button size="sm" variant="primary" onClick={onDismiss}>
              {dismissLabel}
            </Button>
          ) : (
            <Button size="sm" disabled reason={dismissReason} onClick={onDismiss}>
              {dismissLabel}
            </Button>
          )}
          <span className="review-selection" aria-live="polite">
            {selectionCount}
          </span>
          {selected.length > 0 && enrichableCount === 0 && enrichNoneLine !== null && (
            // A disabled control's title is not reliably surfaced as a tooltip,
            // and the control is not focusable, so the button's `title` alone is
            // unreachable and the same sentence is rendered as text. Last in the
            // row, and `basis-full` gives it a line of its own with nothing after
            // it. Deliberately NOT a live region and not `role=alert`: the bar
            // already speaks the count through `.review-selection`, and a polite
            // region here would re-announce this same sentence on every selection
            // change.
            <span className="review-detail-reason basis-full" data-bundle-enrich-none-reason="true">
              {enrichNoneLine}
            </span>
          )}
        </div>
      )}
    </>
  );
}
