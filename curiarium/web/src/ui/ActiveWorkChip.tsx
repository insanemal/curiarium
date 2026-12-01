import type { ReactElement } from "react";

import { reviewHref } from "../lib/route";
import Link from "./Link";
import { queueRows, stateLine, stepLine, type QueueRow } from "./operations/operationView";
import type { ActiveWorkState } from "./operations/useActiveWork";

/**
 * The bar's read-only status chip for work that is still moving, plus the
 * non-modal disclosure its details panel lives in. Read-only and navigational:
 * the chip carries no Cancel, no Undo, no percentage, no ETA and no count of
 * finished work, because it is a status, not an authority. The queue is where
 * an operator acts; this only says the work exists and links there.
 */

/** The disclosure's panel id, exported so the button's `aria-controls` and the
 *  shell's panel cannot drift - two literals would name different elements. */
export const ACTIVE_WORK_PANEL_ID = "active-work-panel";

const CHIP_CLASS =
  "inline-flex items-center gap-1 rounded-full border border-panel-strong bg-panel-soft px-2.5 py-0.5 text-xs font-medium";
const LINK_CLASS = `${CHIP_CLASS} hover:bg-panel`;
const DISCLOSURE_CLASS =
  "text-xs px-2.5 py-1.5 rounded-md border border-panel-strong bg-panel-soft";

/**
 * Whether there is work worth a status: a failed read is not an authority on how
 * much work there is, so it shows nothing rather than "0 active". Exported so
 * the chip's own early return and the bar's cluster wrapper cannot drift.
 */
export function showsActiveWork(state: ActiveWorkState): boolean {
  return state.error === null && state.active.length > 0;
}

/** `1 operation` / `3 operations`, so the count of one does not read as a bug.
 *  The workflow and status words come from `queueRows`, so the chip and the
 *  queue cannot word the same row differently. */
function chipLabel(rows: QueueRow[]): string {
  const count = rows.length;
  return `Work: ${count} active ${count === 1 ? "operation" : "operations"} — ${
    rows[0].workflowLabel
  }, ${rows[0].statusLabel.toLowerCase()}. Open the operations queue.`;
}

/**
 * The count of active work, as a link to the queue. Renders NOTHING - with no
 * wrapper element, so the bar's layout does not shift - when there is no active
 * row or when the last read failed: a failed read must not invent a status.
 */
export default function ActiveWorkChip(props: {
  state: ActiveWorkState;
  /** Whether the details panel is open. App owns it (the panel renders after <main>). */
  open: boolean;
  onToggle: () => void;
}): ReactElement | null {
  const { state, open, onToggle } = props;
  if (!showsActiveWork(state)) return null;

  const rows = queueRows(state.active);

  return (
    <div className="flex items-center gap-1.5">
      <Link to={reviewHref("operations")} aria-label={chipLabel(rows)} className={LINK_CLASS}>
        Work · {rows.length}
      </Link>
      <button
        type="button"
        className={DISCLOSURE_CLASS}
        aria-expanded={open}
        aria-controls={ACTIVE_WORK_PANEL_ID}
        onClick={onToggle}
      >
        Work details
      </button>
    </div>
  );
}

/**
 * The chip's details panel: a plain disclosure body, NOT a dialog.
 *
 * `OperationProgress` is deliberately NOT used here, and must not be
 * "restored": it hardcodes `role="dialog"` and cannot be made inert without
 * changing its props, and a non-modal disclosure must be neither a dialog nor a
 * focus trap. So this renders the server's own text and nothing else -
 * `stateLine` for where the runner is, then the operation's `steps` in index
 * order, each line `stepLine(step)`.
 *
 * It carries no role, no `aria-modal` and no focus management: the shell shows
 * and hides it, and the disclosure button stays the only control.
 */
export function ActiveWorkPanel(props: { state: ActiveWorkState; open: boolean }): ReactElement | null {
  const { state, open } = props;
  if (!open) return null;
  if (!showsActiveWork(state)) return null;

  return (
    <div id={ACTIVE_WORK_PANEL_ID} className="active-work-panel">
      <ul className="flex flex-col gap-3">
        {state.active.map(operation => (
          <li key={operation.id} className="flex flex-col gap-1">
            <span className="text-xs text-muted">
              {stateLine(operation.workflow, operation.status)}
            </span>
            <ul className="flex flex-col gap-1 text-xs">
              {[...operation.steps]
                .sort((left, right) => left.index - right.index)
                .map(step => (
                  <li key={step.index}>{stepLine(step)}</li>
                ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
