// The vocabulary queue's selection bar. Every button either posts a decision
// for the selected names, undoes the last batch, or clears the selection; the
// bar renders NOTHING for a viewer or an empty selection, because a row of
// permanently disabled controls would advertise a capability the screen lacks.

import type { ReactElement } from "react";

import type { VocabularyRow } from "../../lib/api/vocabulary";
import { formatBytes } from "../../lib/format";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import { bulkSummary } from "./vocabularyRows";

type Props = {
  /** The write gate: a viewer gets no bar at all. */
  canContribute: boolean;
  selected: readonly VocabularyRow[];
  /** A decision or undo already owns the queue. */
  actionsLocked: boolean;
  /** The batch the last decision produced; null when there is nothing to undo. */
  lastBatch: string | null;
  onConfirm: () => void;
  onReject: () => void;
  onUndo: () => void;
  onClearSelection: () => void;
  /** The selection count, spoken once per change. */
  selectionCount: string;
};

export default function VocabularyBulkBar({
  canContribute,
  selected,
  actionsLocked,
  lastBatch,
  onConfirm,
  onReject,
  onUndo,
  onClearSelection,
  selectionCount,
}: Props): ReactElement | null {
  // The bar survives an empty selection while a decision can still be undone:
  // Undo is the one door that must stay reachable after its rows left the
  // Suggested filter.
  if (!canContribute || (selected.length === 0 && lastBatch === null)) return null;

  const summary = bulkSummary(selected, selected.map(row => row.id));
  const locked = actionsLocked ? "Another decision is in progress" : null;
  const confirmReason = locked ?? (selected.length === 0 ? "Select at least one name" : null);
  const undoReason = locked ?? (lastBatch === null ? "No decision to undo yet" : null);

  return (
    <div className="review-bulk" role="group" aria-label="Vocabulary actions">
      <Button size="sm" {...disabledWithReason(confirmReason)} onClick={onConfirm}>
        {`Confirm selected (${selected.length})`}
      </Button>
      <Button size="sm" {...disabledWithReason(confirmReason)} onClick={onReject}>
        {`Reject selected (${selected.length})`}
      </Button>
      <Button size="sm" variant="ghost" {...disabledWithReason(undoReason)} onClick={onUndo}>
        Undo last batch
      </Button>
      <Button size="sm" variant="ghost" onClick={onClearSelection}>
        Clear selection
      </Button>
      <span className="review-selection" aria-live="polite">
        {selectionCount}
        {" \u00b7 "}
        {`${summary.moves} moves \u00b7 ${formatBytes(summary.bytes)}`}
      </span>
    </div>
  );
}
