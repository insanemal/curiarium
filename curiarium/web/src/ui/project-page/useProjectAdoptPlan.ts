import { useEffect, useMemo, useState } from "react";

// The panel reads and writes the domain module directly, as every operations
// door does; this hook is where the PAGE owns the one adopt run.
import type { Operation } from "../../lib/api/operations";
import { useOperationRun, type OperationRun } from "../operations/useOperationRun";
import { useInFlightOperation, wordsFor } from "../operations/OperationPanel";
import { pendingOf, type PendingNumbers } from "./projectPageCounts";

/**
 * The project page's ONE plan object.
 *
 * Before this hook the page had two readers of the same question: the drift
 * panel's own sentence (built from `GET /bundle-drift`, which counts MODELS) and
 * an `AdoptGrownParts` panel that planned `adopt` behind it (which counts
 * FILES). They disagreed on screen - "150 parts" beside "171 files" - and the
 * grouping disagreed too, because one counted the loose bucket as a group and the
 * other did not (CRITIQUE F1, F2). One `useOperationRun` and one `plan.review`
 * is the fix: the banner's sentence, the button's label, the "What will happen"
 * dialog and the tree's pending nodes all read the object this returns.
 *
 * A run is CONSUMED by its own undo: a mount mints one idempotency key and the
 * server refuses that key against a re-planned intent, and once the project holds
 * every file the planner answers 409 "already holds every file". So the way the
 * action comes back after an undo is a fresh MOUNT of the subtree that owns this
 * hook - `ProjectPage` keys it on an epoch and re-creates it. Re-planning inside
 * one mount would keep a spent key and a stale plan.
 *
 * A planner 409 - "already holds every file", or a scan is running - is not a
 * page failure: `run.plan` stays null, the banner falls back to the drift read
 * (or to nothing at all), and the panel's own failure line names the server's
 * sentence. Nothing here dereferences `review` without a plan.
 *
 * ## The resume rule is the HOST's now
 *
 * `AdoptGrownParts` hands this run to `OperationPanel` as `injectedRun`, and an
 * injected panel deliberately issues no in-flight lookup of its own (the host
 * owns the run, so it owns the read). That makes this hook the one place the
 * reload case can be answered: `useInFlightOperation` finds the row the server
 * still has for (adopt, this project) and `useOperationRun`'s `adopt` seeds it,
 * so a reload mid-adopt shows the progress and the undo it would have shown had
 * the operator never left - and offers no second submit over the same paths.
 * Without it the page re-planned and re-offered the action, which is exactly the
 * double-queue the `adopt` prop exists to prevent.
 */
export type ProjectAdoptPlan = {
  run: OperationRun;
  /** The plan in files, or null when no plan has answered. */
  pending: PendingNumbers | null;
  /** Whether a run has something on screen (a submitted row or its undo). */
  active: boolean;
  setActive: (active: boolean) => void;
};

export function useProjectAdoptPlan(options: {
  projectId: string;
  /** A viewer may not plan: `useOperationRun` is told `enabled: false`. */
  canContribute: boolean;
  /** A project with no `_bundle` marker has no folder to compare with. */
  hasMarker: boolean;
  /** App's bump after a membership change: refetches the project and the drift. */
  onChanged?: () => void;
  onUnauthorized?: () => void;
}): ProjectAdoptPlan {
  const { projectId, canContribute, hasMarker, onChanged, onUnauthorized } = options;

  // Whether the adopt control has a run on screen. The banner is keyed on a
  // count the adopt itself drives to zero - so without this the host would close
  // the banner the moment the run finished, destroying the result line and the
  // undo before the operator could read or press them. `AdoptGrownParts` reports
  // `false` again once the run is undone, and the undo's own refetch brings the
  // action back if the folder still holds parts.
  const [active, setActive] = useState(false);

  // The words are the door's, and they are the same four sentences every adopt
  // door has always used (`OperationPanel.wordsFor`), so a page that plans for
  // itself does not reword its failures.
  const words = useMemo(() => wordsFor("adopt"), []);

  // The row the server already has for this project, if any: a viewer neither
  // plans nor resumes, and a project with no marker has nothing to adopt.
  const lookup = useInFlightOperation(
    "adopt",
    projectId,
    canContribute && hasMarker,
    onUnauthorized,
  );

  const run = useOperationRun({
    workflow: "adopt",
    target: projectId,
    enabled: canContribute && hasMarker,
    adopt: lookup.operation,
    onChanged,
    onUnauthorized,
    planFailureFallback: words.planFailure,
    submitFailureFallback: words.submitFailure,
    pollFailureFallback: words.pollFailure,
    undoFailureFallback: words.undoFailure,
  });

  // A different project invalidates the "a run is on screen" flag: it belonged
  // to the previous project's banner.
  useEffect(() => {
    setActive(false);
  }, [projectId]);

  const pending = useMemo(() => pendingOf(run.plan), [run.plan]);

  return { run, pending, active, setActive };
}

/**
 * Whether a reported row still has something on screen.
 *
 * `AdoptGrownParts` reports on every change (and on mount with `null`), so this
 * is the one predicate that decides when the host may close the banner: a run
 * that was undone has nothing left to offer.
 */
export function runIsActive(operation: Operation | null): boolean {
  return operation !== null && operation.undo_state !== "undone";
}
