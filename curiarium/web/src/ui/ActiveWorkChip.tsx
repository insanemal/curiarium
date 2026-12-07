import type { ReactElement } from "react";

import { reviewHref } from "../lib/route";
import Link from "./Link";
import {
  queueRows,
  resultLine,
  stateLine,
  stepLine,
  workChipText,
  workChipTone,
} from "./operations/operationView";
import type { ActiveWorkState } from "./operations/useActiveWork";

/**
 * The bar's one work control: a stateful chip that says what is happening now,
 * and the non-modal disclosure its details panel lives in. Read-only and
 * navigational: the chip carries no Cancel, no Undo, no percentage, no ETA and
 * no count of finished work, because it is a status, not an authority. The
 * queue is where an operator acts; this says the work exists and opens there.
 */

/** The disclosure's panel id, exported so the button's `aria-controls` and the
 *  shell's panel cannot drift - two literals would name different elements. */
export const ACTIVE_WORK_PANEL_ID = "active-work-panel";

/**
 * Whether there is work worth a status: a failed read is not an authority on how
 * much work there is, so it shows nothing rather than "0 active". Exported so
 * the chip's own early return and the bar's cluster wrapper cannot drift.
 */
export function showsActiveWork(state: ActiveWorkState): boolean {
  return state.error === null && state.active.length > 0;
}

/**
 * The work chip. It renders whenever the read succeeded - idle included, because
 * the Operations queue is always a door - and renders NOTHING when the read
 * failed: a failed read must not invent a status.
 *
 * The visible text IS the accessible name (`No work running`,
 * `Extracting · 2 of 4`, `1 failed`), so there is no `aria-label` on top of it.
 * The button opens the panel in the same wrapper; the panel is `fixed`, so the
 * wrapper needs no positioning.
 */
export default function ActiveWorkChip(props: {
  state: ActiveWorkState;
  /** Whether the details panel is open; the shell owns the toggle. */
  open: boolean;
  onToggle: () => void;
}): ReactElement | null {
  const { state, open, onToggle } = props;
  if (state.error !== null) return null;

  const operation = state.active[0] ?? null;
  const tone = workChipTone(operation, state.failedCount);
  const chipClass = tone === "idle" ? "work-chip" : `work-chip is-${tone}`;

  return (
    <div className="work-cluster">
      <button
        type="button"
        className={chipClass}
        aria-expanded={open}
        aria-controls={ACTIVE_WORK_PANEL_ID}
        onClick={onToggle}
      >
        <span className="dot" aria-hidden="true" />
        {workChipText(operation, state.failedCount)}
      </button>
      {open && <ActiveWorkPanel state={state} open={open} />}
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
 * Its first child is the one door to the queue: the chip is the Operations entry,
 * so the door lives in the panel it opens. It carries no role, no `aria-modal`
 * and no focus management.
 *
 * A finished run may be narrated here as the last-known finish, and the panel
 * still carries no control: the queue is where an operator acts.
 *
 * `data-side="above"` is the honest side for the entry animation (§7 row 2): the
 * box is pinned to the bottom of the viewport, above the bar's chip, so it always
 * arrives from below - the stylesheet's `.active-work-panel[data-side="above"]`
 * is what starts it 4px low.
 */
export function ActiveWorkPanel(props: {
  state: ActiveWorkState;
  open: boolean;
}): ReactElement | null {
  const { state, open } = props;
  if (!open) return null;
  if (state.error !== null) return null;

  // The hook always answers this; a state that predates the read may omit it.
  const lastDone = state.lastDone ?? null;

  return (
    <div id={ACTIVE_WORK_PANEL_ID} className="active-work-panel" data-side="above">
      <Link to={reviewHref("operations")} className="work-panel-link">
        Open Operations queue
      </Link>
      {state.active.length > 0 && (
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
      )}
      {lastDone !== null && (
        <div className="flex flex-col gap-1" data-work-finished>
          <span className="text-xs text-muted">
            Last finished · {stateLine(lastDone.workflow, lastDone.status)}
          </span>
          <span className="text-xs text-muted">{resultLine(queueRows([lastDone])[0])}</span>
        </div>
      )}
    </div>
  );
}
