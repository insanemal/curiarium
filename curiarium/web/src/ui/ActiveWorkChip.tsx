import type { ReactElement } from "react";

import { reviewHref } from "../lib/route";
import Link from "./Link";
import { workChipText, workChipTone } from "./operations/operationView";
import type { ActiveWorkState } from "./operations/useActiveWork";

/**
 * The bar's one work control: a stateful chip that says what is happening now
 * and IS the door to the Operations queue. Read-only and navigational: no
 * Cancel, no Undo, no percentage, no ETA, no count of finished work and no
 * disclosure of its own, because it is a status, not an authority.
 */

/**
 * Whether there is work worth a status: a failed read is not an authority on how
 * much work there is, so it shows nothing rather than "0 active". Exported so
 * the chip's own early return and the bar's cluster wrapper cannot drift.
 */
export function showsActiveWork(state: ActiveWorkState): boolean {
  return state.error === null && state.active.length > 0;
}

/**
 * The chip. It renders whenever the read succeeded - idle included, because the
 * Operations queue is always a door - and renders NOTHING when the read failed:
 * a failed read must not invent a status.
 *
 * The visible text IS the accessible name (`No work running`,
 * `Extracting · 2 of 4`, `1 failed`), so there is no `aria-label` on top of it.
 *
 * It is a `Link` to `reviewHref("operations")`: one click from any destination
 * lands on the queue, which is where work is actioned. It carries no
 * `aria-expanded`/`aria-controls` and opens nothing, because there is nothing
 * left to open.
 */
export default function ActiveWorkChip(props: { state: ActiveWorkState }): ReactElement | null {
  const { state } = props;
  if (state.error !== null) return null;

  const operation = state.active[0] ?? null;
  const tone = workChipTone(operation, state.failedCount);
  const chipClass = tone === "idle" ? "work-chip" : `work-chip is-${tone}`;

  return (
    <Link to={reviewHref("operations")} className={chipClass}>
      <span className="dot" aria-hidden="true" />
      {workChipText(operation, state.failedCount)}
    </Link>
  );
}
