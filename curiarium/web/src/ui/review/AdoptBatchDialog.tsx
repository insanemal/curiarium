import { useId, useState, type ReactElement } from "react";

// The type comes from the domain module, not the `../../lib/api` barrel: several
// suites replace that barrel with a fixed object, so a named import from it
// would throw "No export is defined on the mock" (`useAdoptionQueue` sets the
// same precedent).
import type { Operation } from "../../lib/api/operations";
import OperationPanel from "../operations/OperationPanel";
import { isTerminal } from "../operations/useOperationRun";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import Dialog from "../primitives/Dialog";
import { adoptDoorLabel, bulkAdoptLabel } from "./adoptionRows";

/** One project's adopt door: the plan takes a single `Project.id`. */
export type AdoptTarget = { projectId: string; name: string; count: number };

type Props = {
  /** One target for a row's door, several for the bulk bar. Never empty. */
  targets: readonly AdoptTarget[];
  canContribute: boolean;
  /** Refresh the queue once a queued adopt completes (forwarded to the panel). */
  onChanged: () => void;
  onClose: () => void;
};

/** Why Next and Skip cannot act while the current adopt is still running. */
const IN_FLIGHT_REASON = "Wait for this project's adopt to finish";

/**
 * The confirmation surface for adopting one project's grown files, or a queue
 * of projects' - one at a time, never two in flight.
 *
 * An adopt plan cannot cover two projects: `_plan_adopt` takes ONE `Project.id`
 * and ignores params. So for a batch this dialog only walks the targets: the
 * keyed `OperationPanel` below remounts per project (`useOperationRun` does not
 * clear `operation` when `target` changes, so the key is what makes each target
 * its own plan), and Next/Skip stay disabled while the current adopt is queued
 * or running, so the next target is never planned under a live one. The wait is
 * `pending || inFlight`: `onOperation` reports the row a render after the submit,
 * so `onSubmitted` closes that one-frame window until the row is terminal.
 *
 * Nothing auto-advances. The footer is ALWAYS rendered - it is the escape hatch
 * when a plan is refused (a 409 leaves `operation` null, so no progress stage
 * ever appears to carry the operator onward).
 */
export default function AdoptBatchDialog({
  targets,
  canContribute,
  onChanged,
  onClose,
}: Props): ReactElement {
  // A row's door and the bulk bar can both open this dialog, so the ids naming
  // it must be per-instance.
  const id = useId();
  const headingId = `${id}-heading`;
  const [index, setIndex] = useState(0);
  // The current target's row, reported by the panel's own runner. Null until a
  // submit queues one, or after a refused plan.
  const [operation, setOperation] = useState<Operation | null>(null);
  // Set when the panel reports that it queued a row. `onOperation` lands a render
  // after the submit, so `operation` alone leaves Next and Skip clickable for one
  // frame after the operator presses confirm; cleared when the row is terminal.
  const [pending, setPending] = useState(false);

  const current = targets[index];
  const terminal = operation !== null && isTerminal(operation.status);
  const inFlight = !terminal && (pending || operation !== null);
  const batch = targets.length > 1;
  // One target wears the row's own door label; a batch names the project count.
  const heading = batch ? bulkAdoptLabel(targets.length) : adoptDoorLabel(current.count);

  /** The panel's row as it changes; a terminal one ends the wait. */
  function watch(next: Operation | null): void {
    setOperation(next);
    if (next !== null && isTerminal(next.status)) setPending(false);
  }

  /** Moving on clears the row we were watching so the next target starts fresh. */
  function advance(): void {
    // A disabled control already refuses the click; this keeps a queued event
    // from walking past the last target if one ever slips through.
    if (inFlight) return;
    setPending(false);
    setOperation(null);
    setIndex(previous => Math.min(previous + 1, targets.length - 1));
  }

  return (
    <Dialog
      labelledBy={headingId}
      size="l"
      onClose={onClose}
      head={
        <div className="flex items-center justify-between gap-3">
          <h2 id={headingId}>{heading}</h2>
          <button
            type="button"
            className="px-3 py-1 rounded-md border border-panel-strong text-sm"
            onClick={onClose}
          >
            Close
          </button>
        </div>
      }
      bodyClassName="flex min-h-0 flex-col gap-3 overflow-auto"
      foot={
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" data-adopt-batch-finish onClick={onClose}>
            Finish
          </Button>
          {index < targets.length - 1 && (
            <Button
              variant="secondary"
              data-adopt-batch-skip
              {...disabledWithReason(inFlight ? IN_FLIGHT_REASON : null)}
              onClick={advance}
            >
              Skip this project
            </Button>
          )}
          {/* A disabled primary is not allowed (§6.1), so the disabled half
              wears the secondary look with its reason instead. */}
          {index < targets.length - 1 &&
            (inFlight ? (
              <Button
                variant="secondary"
                data-adopt-batch-next
                {...disabledWithReason(IN_FLIGHT_REASON)}
              >
                Next project
              </Button>
            ) : (
              <Button variant="primary" data-adopt-batch-next onClick={advance}>
                Next project
              </Button>
            ))}
        </div>
      }
    >
      <p role="status" data-adopt-progress>
        {`Project ${index + 1} of ${targets.length} - ${current.name}`}
      </p>
      <OperationPanel
        key={current.projectId}
        workflow="adopt"
        target={current.projectId}
        canContribute={canContribute}
        variant="always"
        dataPrefix="adopt-batch"
        onOperation={watch}
        onSubmitted={() => setPending(true)}
        onChanged={onChanged}
      />
    </Dialog>
  );
}
